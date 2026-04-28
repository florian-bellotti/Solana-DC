use std::net::IpAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use clap::{Parser, Subcommand};
use futures::stream::{self, StreamExt};
use tokio::time::sleep;
use tracing_subscriber::EnvFilter;
use validator_map_common::{ConfidenceTier, Resolution, Result, ScanStatus, Validator};
use validator_map_pipeline::enrichment::refresh_cache;
use validator_map_pipeline::measurement::{results_to_signals, select_probes, RipeAtlasClient};
use validator_map_pipeline::resolver::Resolver;
use validator_map_pipeline::{Configuration, Pipeline};
use validator_map_storage::{Database, ScanRunRepo, StoredValidator, ValidatorListQuery, ValidatorRepo};

#[derive(Parser, Debug)]
#[command(name = "validator-map-scanner", about = "Resolve and persist Solana validator locations on a schedule")]
struct Cli {
    #[arg(long, env = "APP_PROFILE", default_value = "profiles/mainnet.json")]
    profile: PathBuf,

    /// Run a single scan and exit (CLI mode). Ignored when a subcommand is given.
    #[arg(long)]
    once: bool,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Pull fresh cloud IP-range snapshots into <cache_dir>/cloud-ranges/.
    /// Run before the next scan to enable provider+region detection.
    RefreshCache,
    /// Disambiguate validators stuck at country/unknown tier by running
    /// RIPE Atlas ping measurements from a curated probe set. Requires
    /// `ripe_atlas.api_key` in the profile (or `APP_RIPE_ATLAS_API_KEY` env).
    RipeDisambiguate {
        /// Maximum validators to disambiguate this run. Capped further by
        /// the credit budget in `ripe_atlas.max_credits_per_run`.
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Tier filter — only validators currently at this tier are touched.
        #[arg(long, default_value = "country")]
        tier: String,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,validator_map=debug,sqlx=warn")))
        .init();

    let cli = Cli::parse();
    let config = Configuration::load(&cli.profile)?;

    if let Some(Command::RefreshCache) = cli.command {
        let summary = refresh_cache(&config.cache_dir).await?;
        for p in &summary.providers {
            match &p.result {
                Ok(count) => tracing::info!(provider = p.provider, count, "refreshed"),
                Err(e) => tracing::error!(provider = p.provider, error = %e, "refresh failed"),
            }
        }
        return Ok(());
    }

    if let Some(Command::RipeDisambiguate { limit, tier }) = &cli.command {
        let database = Database::connect(&config.database_url).await?;
        database.migrate().await?;
        let parsed_tier = ConfidenceTier::from_str(tier).map_err(|e| anyhow::anyhow!("invalid --tier: {e}"))?;
        // Env var override — keeps the API key out of git-tracked profiles.
        let mut config = config;
        if config.ripe_atlas.api_key.as_deref().filter(|s| !s.is_empty()).is_none() {
            if let Ok(env_key) = std::env::var("APP_RIPE_ATLAS_API_KEY") {
                if !env_key.is_empty() {
                    config.ripe_atlas.api_key = Some(env_key);
                }
            }
        }
        run_ripe_disambiguate(&config, &database, *limit, parsed_tier).await?;
        return Ok(());
    }

    let scan_interval = Duration::from_secs(config.scanner.scan_interval_seconds);

    let database = Database::connect(&config.database_url).await?;
    database.migrate().await?;

    let pipeline = Arc::new(Pipeline::load(config).await?);

    if cli.once {
        run_one_scan(&pipeline, &database).await?;
        return Ok(());
    }

    loop {
        if let Err(e) = run_one_scan(&pipeline, &database).await {
            tracing::error!(error = %e, "scan failed");
        }
        tracing::info!(?scan_interval, "scanner sleeping until next run");
        tokio::select! {
            _ = sleep(scan_interval) => {},
            _ = tokio::signal::ctrl_c() => {
                tracing::info!("ctrl-c received, exiting");
                break;
            },
        }
    }

    Ok(())
}

async fn run_one_scan(pipeline: &Arc<Pipeline>, database: &Database) -> Result<()> {
    let runs = ScanRunRepo::new(database);

    let scan_id = runs.start().await?;
    let started_at = chrono::Utc::now();
    let started = std::time::Instant::now();
    tracing::info!(scan_id, "scan started");

    let validators = match pipeline.fetch_validators().await {
        Ok(v) => v,
        Err(e) => {
            runs.finish(scan_id, ScanStatus::Failed, 0, 0, Some(&e.to_string())).await?;
            return Err(e);
        },
    };

    let total = validators.len();
    tracing::info!(scan_id, total, "fetched validator set");

    let success_counter = Arc::new(AtomicUsize::new(0));
    let error_counter = Arc::new(AtomicUsize::new(0));
    let datacenter_counter = Arc::new(AtomicUsize::new(0));
    let city_counter = Arc::new(AtomicUsize::new(0));
    let country_counter = Arc::new(AtomicUsize::new(0));
    let unknown_counter = Arc::new(AtomicUsize::new(0));

    let concurrency = pipeline.config.scanner.concurrency.max(1);

    stream::iter(validators)
        .for_each_concurrent(concurrency, |validator| {
            let pipeline = Arc::clone(pipeline);
            let database = database.clone();
            let success = Arc::clone(&success_counter);
            let errors = Arc::clone(&error_counter);
            let dc = Arc::clone(&datacenter_counter);
            let ct = Arc::clone(&city_counter);
            let co = Arc::clone(&country_counter);
            let un = Arc::clone(&unknown_counter);
            async move {
                let resolution = pipeline.resolve(validator).await;
                match resolution.confidence.tier {
                    ConfidenceTier::Datacenter => dc.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::City => ct.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::Country => co.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::Unknown => un.fetch_add(1, Ordering::Relaxed),
                };
                let repo = ValidatorRepo::new(&database);
                match repo.upsert(&resolution).await {
                    Ok(_) => {
                        success.fetch_add(1, Ordering::Relaxed);
                    },
                    Err(e) => {
                        errors.fetch_add(1, Ordering::Relaxed);
                        tracing::warn!(pubkey = %resolution.validator.pubkey, error = %e, "upsert failed");
                    },
                }
            }
        })
        .await;

    let elapsed = started.elapsed();
    let success_count = success_counter.load(Ordering::Relaxed) as i64;
    let error_count = error_counter.load(Ordering::Relaxed) as i64;
    let dc = datacenter_counter.load(Ordering::Relaxed);
    let ct = city_counter.load(Ordering::Relaxed);
    let co = country_counter.load(Ordering::Relaxed);
    let un = unknown_counter.load(Ordering::Relaxed);

    let evicted = ValidatorRepo::new(database).delete_stale_since(started_at).await.unwrap_or(0);

    runs.finish(scan_id, ScanStatus::Success, success_count, error_count, None).await?;

    tracing::info!(
        scan_id,
        elapsed_seconds = elapsed.as_secs(),
        total,
        success_count,
        error_count,
        evicted,
        datacenter = dc,
        city = ct,
        country = co,
        unknown = un,
        "scan complete"
    );

    Ok(())
}

const RIPE_PING_CREDITS_PER_RESULT: u64 = 10;

async fn run_ripe_disambiguate(config: &Configuration, database: &Database, limit: usize, tier: ConfidenceTier) -> Result<()> {
    let Some(client) = RipeAtlasClient::from_config(&config.ripe_atlas)? else {
        tracing::error!("RIPE Atlas API key not configured (set ripe_atlas.api_key in profile or APP_RIPE_ATLAS_API_KEY env)");
        return Ok(());
    };

    let probes = select_probes(config.ripe_atlas.probes_per_validator);
    let probe_ids: Vec<u64> = probes.iter().map(|p| p.id).collect();
    if probe_ids.is_empty() {
        return Err(validator_map_common::Error::Measurement("no probes selected".into()));
    }
    let credits_per_validator = (probe_ids.len() as u64) * RIPE_PING_CREDITS_PER_RESULT;
    let max_validators = (config.ripe_atlas.max_credits_per_run / credits_per_validator) as usize;

    if limit == 0 {
        tracing::info!("--limit 0; nothing to do");
        return Ok(());
    }
    if max_validators == 0 {
        tracing::warn!(
            max_credits = config.ripe_atlas.max_credits_per_run,
            credits_per_validator,
            "credit budget too small for even one validator"
        );
        return Ok(());
    }
    let to_run = limit.min(max_validators);

    let repo = ValidatorRepo::new(database);
    let candidates = repo
        .list(&ValidatorListQuery {
            limit: to_run as u64,
            offset: 0,
            tier: Some(tier),
            ..Default::default()
        })
        .await?;

    tracing::info!(
        candidates = candidates.len(),
        probes = probe_ids.len(),
        credits_per_validator,
        budget = config.ripe_atlas.max_credits_per_run,
        "ripe-disambiguate starting"
    );

    let resolver = Resolver::new();
    let mut credits_used = 0u64;
    let mut promoted_to_city = 0u64;
    let mut still_country = 0u64;
    let mut errors = 0u64;

    for candidate in candidates {
        let Some(ip) = pick_ip(&candidate) else {
            tracing::trace!(pubkey = %candidate.pubkey, "skip (no IP)");
            continue;
        };

        let msm_id = match client.create_one_off_ping(ip, &probe_ids).await {
            Ok(id) => id,
            Err(e) => {
                tracing::warn!(pubkey = %candidate.pubkey, error = %e, "ripe schedule failed");
                errors += 1;
                continue;
            },
        };
        credits_used += credits_per_validator;

        let results = match client.wait_for_results(msm_id).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(pubkey = %candidate.pubkey, msm_id, error = %e, "ripe results failed");
                errors += 1;
                continue;
            },
        };

        let new_signals = results_to_signals(probes, &results);
        if new_signals.is_empty() {
            tracing::debug!(pubkey = %candidate.pubkey, msm_id, "ripe returned no usable RTTs");
            continue;
        }

        let mut all_signals = candidate.signals.clone();
        all_signals.extend(new_signals);

        let validator = stored_to_validator(&candidate);
        let (location, confidence) = resolver.resolve(&validator, &all_signals);
        let new_tier = confidence.tier;
        let resolution = Resolution {
            validator,
            location,
            confidence,
            signals: all_signals,
            resolved_at: Utc::now(),
        };

        if let Err(e) = repo.upsert(&resolution).await {
            tracing::warn!(pubkey = %resolution.validator.pubkey, error = %e, "upsert failed");
            errors += 1;
            continue;
        }

        match new_tier {
            ConfidenceTier::City | ConfidenceTier::Datacenter => promoted_to_city += 1,
            _ => still_country += 1,
        }
    }

    tracing::info!(credits_used, promoted_to_city, still_country, errors, "ripe-disambiguate complete");
    Ok(())
}

fn pick_ip(v: &StoredValidator) -> Option<IpAddr> {
    v.gossip_ip.as_deref().or(v.tpu_ip.as_deref()).or(v.rpc_ip.as_deref()).and_then(|s| s.parse().ok())
}

fn stored_to_validator(v: &StoredValidator) -> Validator {
    Validator {
        pubkey: v.pubkey.clone(),
        stake_lamports: v.stake_lamports,
        delinquent: v.delinquent,
        gossip: v.gossip_ip.as_deref().and_then(|s| s.parse().ok()),
        tpu: v.tpu_ip.as_deref().and_then(|s| s.parse().ok()),
        rpc: v.rpc_ip.as_deref().and_then(|s| s.parse().ok()),
        version: v.version.clone(),
    }
}
