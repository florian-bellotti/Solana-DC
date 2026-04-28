use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use futures::stream::{self, StreamExt};
use tokio::time::sleep;
use tracing_subscriber::EnvFilter;
use validator_map_common::{ConfidenceTier, Result, ScanStatus};
use validator_map_pipeline::enrichment::refresh_cache;
use validator_map_pipeline::{Configuration, Pipeline};
use validator_map_storage::{Database, ScanRunRepo, ValidatorRepo};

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
