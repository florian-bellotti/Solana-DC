use std::net::IpAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use clap::{Parser, Subcommand, ValueEnum};
use futures::stream::{self, StreamExt};
use tokio::time::sleep;
use tracing_subscriber::EnvFilter;
use validator_map_common::{ConfidenceTier, Resolution, Result, ScanStatus, Validator};
use validator_map_pipeline::enrichment::{refresh_cache, EnrichmentByRole};
use validator_map_pipeline::measurement::{adaptive_locate, globalping_adaptive_locate, AnchorRegistry, GlobalpingClient, RipeAtlasClient};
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
    /// active ping measurements. Backend selectable: RIPE Atlas (credits
    /// from earned-host pool) or Globalping (free tier, 500 measurements/hr).
    Disambiguate {
        /// Active-measurement backend to use.
        #[arg(long, value_enum, default_value_t = MeasurementBackend::RipeAtlas)]
        backend: MeasurementBackend,
        /// Maximum validators to disambiguate this run. Capped further by
        /// the per-run probe / credit budget in the chosen backend's config.
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Tier filter — only validators currently at this tier are touched.
        /// Ignored when --verify-city is set.
        #[arg(long, default_value = "country")]
        tier: String,
        /// Re-verify city-tier validators where iptoasn.country disagrees
        /// with geo_ip_city.country (registrar mismatch — strong signal
        /// MaxMind's city is wrong). Picks top-N by stake from this set
        /// and runs active ping on the TPU IP. Resolver overrides the
        /// claimed city when measurement disagrees by >500 km.
        #[arg(long, default_value_t = false)]
        verify_city: bool,
        /// Target one specific validator by pubkey, ignoring all other
        /// filters (tier, verify-city). Useful for debugging the narrowing
        /// algorithm on a known case where you want to inspect the new
        /// active-ping signals it produces.
        #[arg(long)]
        pubkey: Option<String>,
    },
    /// Deprecated alias for `disambiguate --backend ripe-atlas`. Kept so any
    /// existing scripts / cron entries keep working.
    RipeDisambiguate {
        #[arg(long, default_value_t = 50)]
        limit: usize,
        #[arg(long, default_value = "country")]
        tier: String,
    },
}

#[derive(ValueEnum, Debug, Clone, Copy, PartialEq, Eq)]
enum MeasurementBackend {
    RipeAtlas,
    Globalping,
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

    let disambiguate = match &cli.command {
        Some(Command::Disambiguate {
            backend,
            limit,
            tier,
            verify_city,
            pubkey,
        }) => Some((*backend, *limit, tier.clone(), *verify_city, pubkey.clone())),
        Some(Command::RipeDisambiguate { limit, tier }) => Some((MeasurementBackend::RipeAtlas, *limit, tier.clone(), false, None)),
        _ => None,
    };
    if let Some((backend, limit, tier, verify_city, pubkey)) = disambiguate {
        let database = Database::connect(&config.database_url).await?;
        database.migrate().await?;
        let parsed_tier = ConfidenceTier::from_str(&tier).map_err(|e| anyhow::anyhow!("invalid --tier: {e}"))?;
        // Env var overrides keep API keys out of git-tracked profiles.
        let mut config = config;
        if config.ripe_atlas.api_key.as_deref().filter(|s| !s.is_empty()).is_none() {
            if let Ok(env_key) = std::env::var("APP_RIPE_ATLAS_API_KEY") {
                if !env_key.is_empty() {
                    config.ripe_atlas.api_key = Some(env_key);
                }
            }
        }
        if config.globalping.api_key.as_deref().filter(|s| !s.is_empty()).is_none() {
            if let Ok(env_key) = std::env::var("APP_GLOBALPING_API_KEY") {
                if !env_key.is_empty() {
                    config.globalping.api_key = Some(env_key);
                }
            }
        }
        let selection = match (pubkey.as_deref(), verify_city) {
            (Some(pk), _) => CandidateSelection::Pubkey(pk.to_string()),
            (None, true) => CandidateSelection::VerifyCity,
            (None, false) => CandidateSelection::Tier(parsed_tier),
        };
        match backend {
            MeasurementBackend::RipeAtlas => run_ripe_disambiguate(&config, &database, limit, selection).await?,
            MeasurementBackend::Globalping => run_globalping_disambiguate(&config, &database, limit, selection).await?,
        }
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
    let split_counter = Arc::new(AtomicUsize::new(0));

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
            let split = Arc::clone(&split_counter);
            async move {
                let resolution = pipeline.resolve(validator).await;
                match resolution.confidence.tier {
                    ConfidenceTier::Datacenter => dc.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::City => ct.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::Country => co.fetch_add(1, Ordering::Relaxed),
                    ConfidenceTier::Unknown => un.fetch_add(1, Ordering::Relaxed),
                };
                if resolution.location.split_deployment.is_some() {
                    split.fetch_add(1, Ordering::Relaxed);
                }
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
    let split = split_counter.load(Ordering::Relaxed);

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
        split_deployments = split,
        "scan complete"
    );

    Ok(())
}

/// Mirrors the constant in `pipeline::measurement::adaptive` — RIPE Atlas
/// charges 2 credits per packet per probe; with our 3-packet pings that's
/// 6 credits per probe per pass.
const PING_CREDITS_PER_PROBE: u64 = 6;

/// Which validators to feed into the disambiguate loop.
#[derive(Debug, Clone)]
enum CandidateSelection {
    /// Original behaviour — pull validators currently at the given tier.
    Tier(ConfidenceTier),
    /// `--verify-city` mode — pull city-tier validators whose iptoasn
    /// registrar country disagrees with their GeoIP-resolved country.
    /// Registrar mismatch is the cheapest pre-active-ping signal that
    /// MaxMind probably got the city wrong.
    VerifyCity,
    /// Target a single validator by pubkey, ignoring tier filters. Used
    /// for debugging — not exposed to scheduled runs.
    Pubkey(String),
}

async fn select_candidates(repo: &ValidatorRepo<'_>, selection: &CandidateSelection, limit: usize) -> Result<Vec<StoredValidator>> {
    match selection {
        CandidateSelection::Tier(tier) => {
            repo.list(&ValidatorListQuery {
                limit: limit as u64,
                offset: 0,
                tier: Some(*tier),
                ..Default::default()
            })
            .await
        },
        CandidateSelection::Pubkey(pk) => {
            // Single-target debug path — bypasses tier and registrar filters.
            match repo.by_pubkey(pk).await? {
                Some(v) => Ok(vec![v]),
                None => Ok(Vec::new()),
            }
        },
        CandidateSelection::VerifyCity => {
            // Pull a wide net of city-tier rows (the JSON1-extension filter
            // on signals_json would be ugly), then filter in code by
            // registrar-vs-GeoIP country mismatch. With ~700 city-tier
            // validators this is cheap. Note: needs signals, so use
            // list_with_signals.
            let pool = repo
                .list_with_signals(&ValidatorListQuery {
                    limit: 5000,
                    offset: 0,
                    tier: Some(ConfidenceTier::City),
                    ..Default::default()
                })
                .await?;
            let mismatched: Vec<StoredValidator> = pool.into_iter().filter(has_registrar_geoip_mismatch).take(limit).collect();
            Ok(mismatched)
        },
    }
}

/// True when an iptoasn or rdap (registrar) signal claims one country and
/// a geo_ip_city signal claims a different one. Strong heuristic for
/// "MaxMind's city is wrong" — sub-leased blocks routinely keep registrar
/// metadata while the actual server sits elsewhere.
fn has_registrar_geoip_mismatch(v: &StoredValidator) -> bool {
    let mut registrar_country: Option<&str> = None;
    let mut geoip_country: Option<&str> = None;
    for s in &v.signals {
        match s {
            validator_map_common::Signal::Iptoasn(asn) | validator_map_common::Signal::Rdap(asn) => {
                if let Some(c) = asn.country.as_deref() {
                    if registrar_country.is_none() && !c.is_empty() {
                        registrar_country = Some(c);
                    }
                }
            },
            validator_map_common::Signal::GeoIpCity { country, .. } => {
                if geoip_country.is_none() && !country.is_empty() {
                    geoip_country = Some(country);
                }
            },
            _ => {},
        }
    }
    matches!((registrar_country, geoip_country), (Some(a), Some(b)) if !a.eq_ignore_ascii_case(b))
}

async fn run_ripe_disambiguate(config: &Configuration, database: &Database, limit: usize, selection: CandidateSelection) -> Result<()> {
    if limit == 0 {
        tracing::info!("--limit 0; nothing to do");
        return Ok(());
    }

    // Pipeline gives us the per-role Enrichers — needed so we can re-bucket
    // signals before resolve_by_role. Without this, resolve_single on the
    // flat signal list flips DRpbCBMx-style split deployments back to the
    // gossip-side cloud_range hit.
    let pipeline = Pipeline::load(config.clone()).await?;

    let Some(client) = RipeAtlasClient::from_config(&config.ripe_atlas)? else {
        tracing::error!("RIPE Atlas API key not configured (set ripe_atlas.api_key in profile or APP_RIPE_ATLAS_API_KEY env)");
        return Ok(());
    };

    let anchor_client = RipeAtlasClient::unauthenticated(&config.ripe_atlas.base_url)?;
    let registry = AnchorRegistry::load_or_refresh(&anchor_client, &config.cache_dir, config.ripe_atlas.anchors_cache_ttl_seconds).await?;
    if registry.anchors.is_empty() {
        return Err(validator_map_common::Error::Measurement("no RIPE Atlas anchors available".into()));
    }

    let max_credits_per_validator = (config.ripe_atlas.probes_per_pass as u64) * (config.ripe_atlas.max_passes as u64) * PING_CREDITS_PER_PROBE;
    if max_credits_per_validator == 0 {
        return Err(validator_map_common::Error::Measurement("probes_per_pass × max_passes is zero".into()));
    }
    if config.ripe_atlas.max_credits_per_run < max_credits_per_validator {
        tracing::warn!(
            max_credits = config.ripe_atlas.max_credits_per_run,
            max_credits_per_validator,
            "budget < worst-case per validator (still fine if early-stopping kicks in)"
        );
    }

    let repo = ValidatorRepo::new(database);
    let candidates = select_candidates(&repo, &selection, limit).await?;

    tracing::info!(
        backend = "ripe_atlas",
        selection = ?selection,
        candidates = candidates.len(),
        anchors = registry.anchors.len(),
        probes_per_pass = config.ripe_atlas.probes_per_pass,
        max_passes = config.ripe_atlas.max_passes,
        budget = config.ripe_atlas.max_credits_per_run,
        "disambiguate starting"
    );

    let resolver = Resolver::new();
    let mut total_credits_used = 0u64;
    let mut total_passes = 0u64;
    let mut promoted = 0u64;
    let mut unchanged = 0u64;
    let mut errors = 0u64;

    for candidate in candidates {
        let remaining = config.ripe_atlas.max_credits_per_run.saturating_sub(total_credits_used);
        if remaining < PING_CREDITS_PER_PROBE * config.ripe_atlas.probes_per_pass as u64 {
            tracing::info!(remaining, "credit budget exhausted; stopping");
            break;
        }

        let Some(ip) = pick_ip(&candidate) else {
            tracing::trace!(pubkey = %candidate.pubkey, "skip (no IP)");
            continue;
        };

        let result = match adaptive_locate(&client, &registry, ip, &config.ripe_atlas, remaining).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(pubkey = %candidate.pubkey, error = %e, "adaptive_locate failed");
                errors += 1;
                continue;
            },
        };
        total_credits_used += result.credits_used;
        total_passes += result.passes.len() as u64;

        let new_signals = result.all_signals();
        if new_signals.is_empty() {
            tracing::debug!(pubkey = %candidate.pubkey, "no usable RTTs from any pass");
            continue;
        }

        // Re-enrich per-role so we can call resolve_by_role and keep the
        // split-deployment logic intact. Resolving on the flattened signal
        // list (the previous behaviour) caused gossip-side cloud_range hits
        // to override TPU-derived primary locations after a disambiguate
        // pass — DRpbCBMx flipped from "Newark/165 Halsey" back to
        // "Ashburn/AWS us-east-1". Re-enrichment is cheap because PeeringDB,
        // RDAP and iptoasn lookups are disk-cached.
        let validator = stored_to_validator(&candidate);
        let mut by_role: EnrichmentByRole = pipeline.enrichers.run_per_role(&validator).await;
        let role = if validator.tpu == Some(ip) {
            validator_map_common::IpRole::Tpu
        } else if validator.gossip == Some(ip) {
            validator_map_common::IpRole::Gossip
        } else {
            validator_map_common::IpRole::Rpc
        };
        let bucket = match role {
            validator_map_common::IpRole::Gossip => &mut by_role.gossip,
            validator_map_common::IpRole::Tpu => &mut by_role.tpu,
            validator_map_common::IpRole::Rpc => &mut by_role.rpc,
        };
        bucket.extend(new_signals);

        let (location, confidence) = resolver.resolve_by_role(&validator, &by_role);
        let new_tier = confidence.tier;
        let resolution = Resolution {
            validator,
            location,
            confidence,
            signals: by_role.flatten(),
            resolved_at: Utc::now(),
        };

        if let Err(e) = repo.upsert(&resolution).await {
            tracing::warn!(pubkey = %resolution.validator.pubkey, error = %e, "upsert failed");
            errors += 1;
            continue;
        }

        if matches!(new_tier, ConfidenceTier::City | ConfidenceTier::Datacenter) {
            promoted += 1;
        } else {
            unchanged += 1;
        }
    }

    tracing::info!(
        backend = "ripe_atlas",
        credits_used = total_credits_used,
        total_passes,
        promoted,
        unchanged,
        errors,
        "disambiguate complete"
    );
    Ok(())
}

async fn run_globalping_disambiguate(config: &Configuration, database: &Database, limit: usize, selection: CandidateSelection) -> Result<()> {
    if limit == 0 {
        tracing::info!("--limit 0; nothing to do");
        return Ok(());
    }

    let pipeline = Pipeline::load(config.clone()).await?;

    let Some(client) = GlobalpingClient::from_config(&config.globalping)? else {
        tracing::error!("Globalping API key not configured (set globalping.api_key in profile or APP_GLOBALPING_API_KEY env)");
        return Ok(());
    };

    // Globalping has no fetchable anchor list; we use the embedded curated
    // metro list as the candidate pool. Adaptive narrowing then asks
    // Globalping for an actually-online probe in each chosen city.
    let registry = AnchorRegistry::curated();
    let max_probes_per_validator = (config.globalping.probes_per_pass as u64) * (config.globalping.max_passes as u64);
    if max_probes_per_validator == 0 {
        return Err(validator_map_common::Error::Measurement("probes_per_pass × max_passes is zero".into()));
    }
    if config.globalping.max_probes_per_run < max_probes_per_validator {
        tracing::warn!(
            max_probes = config.globalping.max_probes_per_run,
            max_probes_per_validator,
            "budget < worst-case per validator (still fine if early-stopping kicks in)"
        );
    }

    let repo = ValidatorRepo::new(database);
    let candidates = select_candidates(&repo, &selection, limit).await?;

    tracing::info!(
        backend = "globalping",
        selection = ?selection,
        candidates = candidates.len(),
        probe_pool = registry.anchors.len(),
        probes_per_pass = config.globalping.probes_per_pass,
        max_passes = config.globalping.max_passes,
        budget = config.globalping.max_probes_per_run,
        "disambiguate starting"
    );

    let resolver = Resolver::new();
    let mut total_probes_used = 0u64;
    let mut total_passes = 0u64;
    let mut promoted = 0u64;
    let mut unchanged = 0u64;
    let mut errors = 0u64;

    for candidate in candidates {
        let remaining = config.globalping.max_probes_per_run.saturating_sub(total_probes_used);
        if remaining < config.globalping.probes_per_pass as u64 {
            tracing::info!(remaining, "probe budget exhausted; stopping");
            break;
        }

        let Some(ip) = pick_ip(&candidate) else {
            tracing::trace!(pubkey = %candidate.pubkey, "skip (no IP)");
            continue;
        };

        let result = match globalping_adaptive_locate(&client, &registry, ip, &config.globalping, remaining).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(pubkey = %candidate.pubkey, error = %e, "globalping_adaptive_locate failed");
                errors += 1;
                continue;
            },
        };
        total_probes_used += result.credits_used;
        total_passes += result.passes.len() as u64;

        let new_signals = result.all_signals();
        if new_signals.is_empty() {
            tracing::debug!(pubkey = %candidate.pubkey, "no usable RTTs from any pass");
            continue;
        }

        // Re-enrich per-role so we can call resolve_by_role and keep the
        // split-deployment logic intact. Resolving on the flattened signal
        // list (the previous behaviour) caused gossip-side cloud_range hits
        // to override TPU-derived primary locations after a disambiguate
        // pass — DRpbCBMx flipped from "Newark/165 Halsey" back to
        // "Ashburn/AWS us-east-1". Re-enrichment is cheap because PeeringDB,
        // RDAP and iptoasn lookups are disk-cached.
        let validator = stored_to_validator(&candidate);
        let mut by_role: EnrichmentByRole = pipeline.enrichers.run_per_role(&validator).await;
        let role = if validator.tpu == Some(ip) {
            validator_map_common::IpRole::Tpu
        } else if validator.gossip == Some(ip) {
            validator_map_common::IpRole::Gossip
        } else {
            validator_map_common::IpRole::Rpc
        };
        let bucket = match role {
            validator_map_common::IpRole::Gossip => &mut by_role.gossip,
            validator_map_common::IpRole::Tpu => &mut by_role.tpu,
            validator_map_common::IpRole::Rpc => &mut by_role.rpc,
        };
        bucket.extend(new_signals);

        let (location, confidence) = resolver.resolve_by_role(&validator, &by_role);
        let new_tier = confidence.tier;
        let resolution = Resolution {
            validator,
            location,
            confidence,
            signals: by_role.flatten(),
            resolved_at: Utc::now(),
        };

        if let Err(e) = repo.upsert(&resolution).await {
            tracing::warn!(pubkey = %resolution.validator.pubkey, error = %e, "upsert failed");
            errors += 1;
            continue;
        }

        if matches!(new_tier, ConfidenceTier::City | ConfidenceTier::Datacenter) {
            promoted += 1;
        } else {
            unchanged += 1;
        }
    }

    tracing::info!(
        backend = "globalping",
        probes_used = total_probes_used,
        total_passes,
        promoted,
        unchanged,
        errors,
        "disambiguate complete"
    );
    Ok(())
}

/// For Phase-2 active measurement we ping the **TPU** IP first — that's the
/// service whose latency matters for HFT customers picking colocation. Falls
/// back to gossip then RPC if TPU isn't set.
fn pick_ip(v: &StoredValidator) -> Option<IpAddr> {
    v.tpu_ip.as_deref().or(v.gossip_ip.as_deref()).or(v.rpc_ip.as_deref()).and_then(|s| s.parse().ok())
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
