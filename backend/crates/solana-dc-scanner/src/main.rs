use std::net::IpAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use clap::{Parser, Subcommand, ValueEnum};
use futures::stream::{self, StreamExt};
use solana_dc_common::{ConfidenceTier, Resolution, Result, ScanStatus, Validator};
use solana_dc_pipeline::enrichment::{refresh_cache, EnrichmentByRole};
use solana_dc_pipeline::measurement::{
    adaptive_locate, globalping_adaptive_locate, AnchorRegistry, GlobalpingClient, PriorLocation, RipeAtlasClient, PING_CREDITS_PER_PROBE,
    PRIOR_RADIUS_CITY_KM, PRIOR_RADIUS_COUNTRY_KM,
};
use solana_dc_pipeline::resolver::Resolver;
use solana_dc_pipeline::{Configuration, Pipeline};
use solana_dc_storage::{Database, ScanRunRepo, StoredValidator, ValidatorListQuery, ValidatorRepo};
use tokio::time::sleep;
use tracing_subscriber::EnvFilter;

#[derive(Parser, Debug)]
#[command(name = "solana-dc-scanner", about = "Resolve and persist Solana validator locations on a schedule")]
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
        /// Iterate over **every** validator (sorted by stake desc),
        /// skipping any that already carry an `ActivePingLatency` signal.
        /// The run is therefore resumable on interrupt: re-launching picks
        /// up where the last run stopped. Overrides --tier and
        /// --verify-city.
        #[arg(long, default_value_t = false)]
        all: bool,
        /// Minimum sleep in seconds between validators. Globalping runs also
        /// self-pace from actual probe consumption (7.2 s per probe keeps the
        /// run under the 500 probes/hr free tier), so this is only a floor.
        #[arg(long, default_value_t = 0)]
        throttle_secs: u64,
        /// Re-run the sweep every N seconds instead of exiting after one
        /// pass. Combined with --all this keeps the active-measurement
        /// coverage alive forever: each iteration only measures validators
        /// that lost their ActivePingLatency signals (TPU IP changed, node
        /// evicted and re-joined, new validator). 0 = one-shot (default).
        #[arg(long, default_value_t = 0)]
        loop_interval_secs: u64,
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
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,solana_dc=debug,sqlx=warn")))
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
            all,
            throttle_secs,
            loop_interval_secs,
        }) => Some((
            *backend,
            *limit,
            tier.clone(),
            *verify_city,
            pubkey.clone(),
            *all,
            *throttle_secs,
            *loop_interval_secs,
        )),
        Some(Command::RipeDisambiguate { limit, tier }) => Some((MeasurementBackend::RipeAtlas, *limit, tier.clone(), false, None, false, 0, 0)),
        _ => None,
    };
    if let Some((backend, limit, tier, verify_city, pubkey, all, throttle_secs, loop_interval_secs)) = disambiguate {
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
        let selection = match (pubkey.as_deref(), all, verify_city) {
            (Some(pk), _, _) => CandidateSelection::Pubkey(pk.to_string()),
            (None, true, _) => CandidateSelection::AllResumable,
            (None, false, true) => CandidateSelection::VerifyCity,
            (None, false, false) => CandidateSelection::Tier(parsed_tier),
        };
        // `--all` says "process every unpinged validator". The per-run budget
        // cap exists to prevent accidental over-spend when running with a
        // tier filter; in --all mode the rate-limit protection comes from
        // --throttle-secs instead, so we lift the cap here.
        let mut effective_limit = limit;
        if matches!(selection, CandidateSelection::AllResumable) {
            config.ripe_atlas.max_credits_per_run = u64::MAX;
            config.globalping.max_probes_per_run = u64::MAX;
            // Default --limit is 50 — too low for "all". Treat unset/low limit
            // as unlimited so the loop ends only when there are no more
            // unpinged candidates.
            effective_limit = effective_limit.max(ALL_MODE_UNCAPPED_LIMIT as usize);
        }
        loop {
            // In loop mode a transient failure (registry fetch, network) must
            // not kill the long-running service — log and retry next tick.
            match run_disambiguate(&config, &database, effective_limit, selection.clone(), throttle_secs, backend).await {
                Ok(()) if loop_interval_secs == 0 => return Ok(()),
                Ok(()) => {},
                Err(e) if loop_interval_secs == 0 => return Err(e.into()),
                Err(e) => tracing::error!(error = %e, "disambiguate sweep failed; retrying next interval"),
            }
            tracing::info!(loop_interval_secs, "disambiguate sleeping until next sweep");
            sleep(Duration::from_secs(loop_interval_secs)).await;
        }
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

/// Tier + split-deployment counters surfaced at the end of a scan. Pulled
/// out of `run_one_scan` so its bookkeeping is integration-testable without
/// constructing a live `Pipeline`.
#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScanCounters {
    pub success: i64,
    pub errors: i64,
    pub datacenter: usize,
    pub city: usize,
    pub country: usize,
    pub unknown: usize,
    pub split: usize,
}

#[cfg(test)]
impl ScanCounters {
    /// Test-only mirror of the atomic counters' increment path. Lets unit
    /// tests assert the counter wiring without spinning up an
    /// `Arc<ScanCountersAtomic>`.
    fn record_resolution(&mut self, resolution: &Resolution) {
        match resolution.confidence.tier {
            ConfidenceTier::Datacenter => self.datacenter += 1,
            ConfidenceTier::City => self.city += 1,
            ConfidenceTier::Country => self.country += 1,
            ConfidenceTier::Unknown => self.unknown += 1,
        }
        if resolution.location.split_deployment.is_some() {
            self.split += 1;
        }
    }
}

/// Persist a single resolution and update the in-flight counters. Extracted
/// from `run_one_scan` so the per-validator step is unit-testable end-to-end.
pub(crate) async fn apply_resolution(repo: &ValidatorRepo<'_>, resolution: &Resolution, counters: &ScanCountersAtomic) {
    counters.record_tier(resolution.confidence.tier);
    if resolution.location.split_deployment.is_some() {
        counters.split.fetch_add(1, Ordering::Relaxed);
    }
    match repo.upsert(resolution).await {
        Ok(_) => {
            counters.success.fetch_add(1, Ordering::Relaxed);
        },
        Err(e) => {
            counters.errors.fetch_add(1, Ordering::Relaxed);
            tracing::warn!(pubkey = %resolution.validator.pubkey, error = %e, "upsert failed");
        },
    }
}

/// Atomic counterpart used inside the concurrent scan loop. `record_tier`
/// is a single-step primitive that maps the enum to the matching atomic.
#[derive(Default)]
pub(crate) struct ScanCountersAtomic {
    pub success: AtomicUsize,
    pub errors: AtomicUsize,
    pub datacenter: AtomicUsize,
    pub city: AtomicUsize,
    pub country: AtomicUsize,
    pub unknown: AtomicUsize,
    pub split: AtomicUsize,
}

impl ScanCountersAtomic {
    fn record_tier(&self, tier: ConfidenceTier) {
        let counter = match tier {
            ConfidenceTier::Datacenter => &self.datacenter,
            ConfidenceTier::City => &self.city,
            ConfidenceTier::Country => &self.country,
            ConfidenceTier::Unknown => &self.unknown,
        };
        counter.fetch_add(1, Ordering::Relaxed);
    }

    fn snapshot(&self) -> ScanCounters {
        ScanCounters {
            success: self.success.load(Ordering::Relaxed) as i64,
            errors: self.errors.load(Ordering::Relaxed) as i64,
            datacenter: self.datacenter.load(Ordering::Relaxed),
            city: self.city.load(Ordering::Relaxed),
            country: self.country.load(Ordering::Relaxed),
            unknown: self.unknown.load(Ordering::Relaxed),
            split: self.split.load(Ordering::Relaxed),
        }
    }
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

    // Stakewiz publishes operator-set display names. The fetch is best-effort
    // — a Stakewiz outage drops names but never blocks the scan, since the
    // UI falls back to the truncated pubkey when name is missing.
    let names = pipeline.stakewiz.fetch_names().await.unwrap_or_default();
    tracing::info!(scan_id, named = names.len(), "stakewiz names fetched");
    let names = Arc::new(names);

    let counters = Arc::new(ScanCountersAtomic::default());
    let concurrency = pipeline.config.scanner.concurrency.max(1);

    stream::iter(validators)
        .for_each_concurrent(concurrency, |mut validator| {
            let pipeline = Arc::clone(pipeline);
            let database = database.clone();
            let counters = Arc::clone(&counters);
            let names = Arc::clone(&names);
            async move {
                let repo = ValidatorRepo::new(&database);
                validator.name = names.get(&validator.pubkey).cloned();

                // Preserve active-ping signals from the prior record when
                // the measured IP is unchanged. Without this every regular
                // scan would silently overwrite the
                // `Signal::ActivePingLatency` entries that disambiguate
                // earned at the cost of Globalping / RIPE Atlas credits.
                let prior_pings = match repo.by_pubkey(&validator.pubkey).await {
                    Ok(Some(existing)) if measured_ip_matches(&existing, &validator) => existing
                        .signals
                        .into_iter()
                        .filter(|s| matches!(s, solana_dc_common::Signal::ActivePingLatency { .. }))
                        .collect::<Vec<_>>(),
                    _ => Vec::new(),
                };

                let resolution = pipeline.resolve_with_preserved(validator, &prior_pings).await;
                apply_resolution(&repo, &resolution, &counters).await;
            }
        })
        .await;

    let elapsed = started.elapsed();
    let summary = counters.snapshot();

    let evicted = match ValidatorRepo::new(database).delete_stale_since(started_at).await {
        Ok(n) => n,
        Err(e) => {
            tracing::warn!(error = %e, "failed to evict stale validators; reporting 0");
            0
        },
    };

    runs.finish(scan_id, ScanStatus::Success, summary.success, summary.errors, None).await?;

    tracing::info!(
        scan_id,
        elapsed_seconds = elapsed.as_secs(),
        total,
        success_count = summary.success,
        error_count = summary.errors,
        evicted,
        datacenter = summary.datacenter,
        city = summary.city,
        country = summary.country,
        unknown = summary.unknown,
        split_deployments = summary.split,
        "scan complete"
    );

    Ok(())
}

/// Cap on the city-tier candidate pool that `--verify-city` materialises in
/// memory before filtering by registrar/GeoIP mismatch. Mainnet has ~700
/// city-tier validators today; the cap leaves an order of magnitude of
/// headroom while preventing pathological growth from blowing up memory.
const VERIFY_CITY_POOL_CAP: u64 = 5_000;

/// Sentinel `--limit` for `--all` runs, treated as "no cap" — the loop ends
/// when the unpinged-candidates pool is empty. SQLite happily handles this
/// upper bound; mainnet has ~750 validators today.
const ALL_MODE_UNCAPPED_LIMIT: u64 = 100_000;

/// Globalping free tier allows 500 probe-measurements per hour per
/// authenticated user. Self-pacing from actual consumption (3600 s / 500
/// = 7.2 s per probe) keeps a sweep under the cap regardless of how many
/// passes each validator needs — a fixed per-validator throttle cannot,
/// since consumption varies 5–15× between early-stop and worst case.
const GLOBALPING_SECS_PER_PROBE: f64 = 3600.0 / 500.0;

/// When the backend answers 429 the hourly quota is already gone; hammering
/// the remaining candidates just converts them all into errors (the June
/// 2026 run burned 647 errors this way). Back off long enough for a
/// meaningful share of the quota window to roll over.
const RATE_LIMIT_BACKOFF_SECS: u64 = 900;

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
    /// `--all` mode: every validator (sorted by stake desc) that does
    /// not yet have an `ActivePingLatency` signal. The signal acts as a
    /// per-row "already pinged" flag, so re-running after a kill resumes
    /// from the first unpinged validator.
    AllResumable,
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
                    limit: VERIFY_CITY_POOL_CAP,
                    offset: 0,
                    tier: Some(ConfidenceTier::City),
                    ..Default::default()
                })
                .await?;
            let mismatched: Vec<StoredValidator> = pool.into_iter().filter(has_registrar_geoip_mismatch).take(limit).collect();
            Ok(mismatched)
        },
        CandidateSelection::AllResumable => {
            // Pull every validator with signals so we can filter out
            // already-pinged rows without a second round-trip. ~756 rows
            // with their signal arrays is small enough to keep in memory.
            // The presence of *any* `ActivePingLatency` signal is our
            // resume flag — once a validator has been pinged, the next
            // run's filter drops it and the loop continues from the
            // first unpinged peer.
            let pool = repo
                .list_with_signals(&ValidatorListQuery {
                    limit: ALL_MODE_UNCAPPED_LIMIT,
                    offset: 0,
                    ..Default::default()
                })
                .await?;
            let pending: Vec<StoredValidator> = pool.into_iter().filter(|v| !already_active_pinged(v)).take(limit).collect();
            Ok(pending)
        },
    }
}

/// Resume guard for `--all`: true if the validator already carries at least
/// one `ActivePingLatency` signal from a previous (Globalping or RIPE Atlas)
/// disambiguate run. Lets a re-launch after a kill skip past the work that
/// was already persisted.
fn already_active_pinged(v: &StoredValidator) -> bool {
    v.signals.iter().any(|s| matches!(s, solana_dc_common::Signal::ActivePingLatency { .. }))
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
            solana_dc_common::Signal::Iptoasn(asn) | solana_dc_common::Signal::Rdap(asn) => {
                if let Some(c) = asn.country.as_deref() {
                    if registrar_country.is_none() && !c.is_empty() {
                        registrar_country = Some(c);
                    }
                }
            },
            solana_dc_common::Signal::GeoIpCity { country, .. } => {
                if geoip_country.is_none() && !country.is_empty() {
                    geoip_country = Some(country);
                }
            },
            _ => {},
        }
    }
    matches!((registrar_country, geoip_country), (Some(a), Some(b)) if !a.eq_ignore_ascii_case(b))
}

/// Per-validator cost / locate dispatch for the active-measurement backends.
/// The shared `run_disambiguate` loop only sees this enum — both backends
/// expose the same per-pass cost contract (RIPE bills credits, Globalping
/// bills probes; the loop just calls them "units") and the same locate
/// signature once dispatched.
enum Backend<'a> {
    RipeAtlas {
        client: &'a RipeAtlasClient,
        config: &'a solana_dc_pipeline::RipeAtlasConfig,
    },
    Globalping {
        client: &'a GlobalpingClient,
        config: &'a solana_dc_pipeline::GlobalpingConfig,
    },
}

impl<'a> Backend<'a> {
    fn name(&self) -> &'static str {
        match self {
            Backend::RipeAtlas { .. } => "ripe_atlas",
            Backend::Globalping { .. } => "globalping",
        }
    }

    /// Display label for the per-pass billable unit ("credits" for RIPE
    /// Atlas, "probes" for Globalping). Used in log fields only.
    fn unit_label(&self) -> &'static str {
        match self {
            Backend::RipeAtlas { .. } => "credits",
            Backend::Globalping { .. } => "probes",
        }
    }

    /// Minimum cost the next pass could possibly charge — used to decide
    /// whether the remaining budget can fund another validator.
    fn min_pass_cost(&self) -> u64 {
        match self {
            Backend::RipeAtlas { config, .. } => PING_CREDITS_PER_PROBE * config.probes_per_pass as u64,
            Backend::Globalping { config, .. } => config.probes_per_pass as u64,
        }
    }

    fn worst_case_per_validator(&self) -> u64 {
        match self {
            Backend::RipeAtlas { config, .. } => (config.probes_per_pass as u64) * (config.max_passes as u64) * PING_CREDITS_PER_PROBE,
            Backend::Globalping { config, .. } => (config.probes_per_pass as u64) * (config.max_passes as u64),
        }
    }

    fn budget(&self) -> u64 {
        match self {
            Backend::RipeAtlas { config, .. } => config.max_credits_per_run,
            Backend::Globalping { config, .. } => config.max_probes_per_run,
        }
    }

    fn probes_per_pass(&self) -> usize {
        match self {
            Backend::RipeAtlas { config, .. } => config.probes_per_pass,
            Backend::Globalping { config, .. } => config.probes_per_pass,
        }
    }

    /// Seconds to sleep after a validator that consumed `used` units, so the
    /// sweep stays under the backend's hourly rate limit. RIPE Atlas bills
    /// from a credit balance with no hourly window, so it needs no pacing
    /// beyond the explicit --throttle-secs floor.
    fn pace_secs(&self, used: u64) -> u64 {
        match self {
            Backend::RipeAtlas { .. } => 0,
            Backend::Globalping { .. } => (used as f64 * GLOBALPING_SECS_PER_PROBE).ceil() as u64,
        }
    }

    fn max_passes(&self) -> usize {
        match self {
            Backend::RipeAtlas { config, .. } => config.max_passes,
            Backend::Globalping { config, .. } => config.max_passes,
        }
    }

    async fn locate(
        &self,
        registry: &AnchorRegistry,
        target: IpAddr,
        budget: u64,
        prior: Option<PriorLocation>,
    ) -> Result<solana_dc_pipeline::measurement::AdaptiveResult> {
        match self {
            Backend::RipeAtlas { client, config } => adaptive_locate(client, registry, target, config, budget, prior).await,
            Backend::Globalping { client, config } => globalping_adaptive_locate(client, registry, target, config, budget, prior).await,
        }
    }
}

async fn run_disambiguate(
    config: &Configuration,
    database: &Database,
    limit: usize,
    selection: CandidateSelection,
    throttle_secs: u64,
    backend_kind: MeasurementBackend,
) -> Result<()> {
    if limit == 0 {
        tracing::info!("--limit 0; nothing to do");
        return Ok(());
    }

    // Pipeline gives us the per-role Enrichers — needed so we can re-bucket
    // signals before resolve_by_role. Without this, resolve_single on the
    // flat signal list flips DRpbCBMx-style split deployments back to the
    // gossip-side cloud_range hit.
    let pipeline = Pipeline::load(config.clone()).await?;

    // Per-backend client + registry preflight. RIPE has a fetchable anchor
    // list (cached on disk); Globalping's pool is the curated city list.
    let ripe_client;
    let globalping_client;
    let registry: AnchorRegistry;
    let backend = match backend_kind {
        MeasurementBackend::RipeAtlas => {
            let Some(c) = RipeAtlasClient::from_config(&config.ripe_atlas)? else {
                tracing::error!("RIPE Atlas API key not configured (set ripe_atlas.api_key in profile or APP_RIPE_ATLAS_API_KEY env)");
                return Ok(());
            };
            ripe_client = c;
            let anchor_client = RipeAtlasClient::unauthenticated(&config.ripe_atlas.base_url)?;
            registry = AnchorRegistry::load_or_refresh(&anchor_client, &config.cache_dir, config.ripe_atlas.anchors_cache_ttl_seconds).await?;
            if registry.anchors.is_empty() {
                return Err(solana_dc_common::Error::Measurement("no RIPE Atlas anchors available".into()));
            }
            Backend::RipeAtlas {
                client: &ripe_client,
                config: &config.ripe_atlas,
            }
        },
        MeasurementBackend::Globalping => {
            let Some(c) = GlobalpingClient::from_config(&config.globalping)? else {
                tracing::error!("Globalping API key not configured (set globalping.api_key in profile or APP_GLOBALPING_API_KEY env)");
                return Ok(());
            };
            globalping_client = c;
            registry = AnchorRegistry::curated();
            Backend::Globalping {
                client: &globalping_client,
                config: &config.globalping,
            }
        },
    };

    let worst_case = backend.worst_case_per_validator();
    if worst_case == 0 {
        return Err(solana_dc_common::Error::Measurement("probes_per_pass × max_passes is zero".into()));
    }
    if backend.budget() < worst_case {
        tracing::warn!(
            budget = backend.budget(),
            worst_case_per_validator = worst_case,
            unit = backend.unit_label(),
            "budget < worst-case per validator (still fine if early-stopping kicks in)"
        );
    }

    let repo = ValidatorRepo::new(database);
    let candidates = select_candidates(&repo, &selection, limit).await?;

    tracing::info!(
        backend = backend.name(),
        selection = ?selection,
        candidates = candidates.len(),
        probe_pool = registry.anchors.len(),
        probes_per_pass = backend.probes_per_pass(),
        max_passes = backend.max_passes(),
        budget = backend.budget(),
        unit = backend.unit_label(),
        "disambiguate starting"
    );

    let resolver = Resolver::new();
    let mut total_used = 0u64;
    let mut total_passes = 0u64;
    let mut promoted = 0u64;
    let mut unchanged = 0u64;
    let mut errors = 0u64;
    let total_candidates = candidates.len();
    let min_pass_cost = backend.min_pass_cost();

    for (idx, candidate) in candidates.into_iter().enumerate() {
        let remaining = backend.budget().saturating_sub(total_used);
        if remaining < min_pass_cost {
            tracing::info!(remaining, unit = backend.unit_label(), "budget exhausted; stopping");
            break;
        }

        tracing::info!(
            backend = backend.name(),
            progress = format!("{}/{}", idx + 1, total_candidates),
            pubkey = %candidate.pubkey,
            used = total_used,
            unit = backend.unit_label(),
            promoted,
            errors,
            "disambiguating"
        );

        let Some(ip) = pick_ip(&candidate) else {
            tracing::trace!(pubkey = %candidate.pubkey, "skip (no IP)");
            continue;
        };

        let prior = prior_location(&candidate);
        let result = match backend.locate(&registry, ip, remaining, prior).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(pubkey = %candidate.pubkey, backend = backend.name(), error = %e, "adaptive locate failed");
                errors += 1;
                // A 429 means the hourly quota is spent — pushing on turns
                // every remaining candidate into another error. Wait for the
                // window to roll over instead. (Failed candidates carry no
                // ActivePingLatency signal, so a later --all sweep retries
                // them anyway.)
                if e.to_string().contains("429") {
                    tracing::warn!(backoff_secs = RATE_LIMIT_BACKOFF_SECS, "rate limited; backing off");
                    sleep(Duration::from_secs(RATE_LIMIT_BACKOFF_SECS)).await;
                }
                continue;
            },
        };
        total_used += result.credits_used;
        total_passes += result.passes.len() as u64;

        // Labelled block instead of `continue` so every exit path still runs
        // the pacing sleep below — the probes were consumed either way.
        'process: {
            let new_signals = result.all_signals();
            if new_signals.is_empty() {
                tracing::debug!(pubkey = %candidate.pubkey, "no usable RTTs from any pass");
                break 'process;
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
                solana_dc_common::IpRole::Tpu
            } else if validator.gossip == Some(ip) {
                solana_dc_common::IpRole::Gossip
            } else {
                solana_dc_common::IpRole::Rpc
            };
            let bucket = match role {
                solana_dc_common::IpRole::Gossip => &mut by_role.gossip,
                solana_dc_common::IpRole::Tpu => &mut by_role.tpu,
                solana_dc_common::IpRole::Rpc => &mut by_role.rpc,
            };
            bucket.extend(new_signals);

            let (location, confidence) = resolver.resolve_by_role(&by_role);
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
                break 'process;
            }

            if matches!(new_tier, ConfidenceTier::City | ConfidenceTier::Datacenter) {
                promoted += 1;
            } else {
                unchanged += 1;
            }
        }

        if idx + 1 < total_candidates {
            let pace = backend.pace_secs(result.credits_used).max(throttle_secs);
            if pace > 0 {
                sleep(Duration::from_secs(pace)).await;
            }
        }
    }

    tracing::info!(
        backend = backend.name(),
        used = total_used,
        unit = backend.unit_label(),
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

/// Already-known coordinates from passive enrichment (GeoIP, ASN registrar
/// country centroid, …). Used to seed pass 0 of adaptive narrowing on the
/// region the validator is already believed to live on, instead of burning
/// the first pass on a globally-spread set that may miss it entirely.
///
/// The pass-0 search radius depends on how trustworthy the prior is: a
/// city/datacenter tier prior comes from MaxMind GeoIP at sub-block
/// resolution, so we tighten to ~100 km and let the nearby-probe lookup
/// (`/probes/?radius=`) pinpoint a probe in the same metro. A country-tier
/// prior is just a centroid — widen to 3000 km so the picked probes still
/// have a chance of being on the right continent.
fn prior_location(v: &StoredValidator) -> Option<PriorLocation> {
    let lat = v.location.latitude?;
    let lon = v.location.longitude?;
    let radius_km = match v.confidence.tier {
        ConfidenceTier::Datacenter | ConfidenceTier::City => PRIOR_RADIUS_CITY_KM,
        ConfidenceTier::Country | ConfidenceTier::Unknown => PRIOR_RADIUS_COUNTRY_KM,
    };
    Some(PriorLocation { lat, lon, radius_km })
}

/// Active-ping signals describe the IP that `pick_ip` selected when the
/// measurement ran (TPU, falling back to gossip then RPC). Preserving them
/// across a regular scan is only safe when that same selection still lands on
/// the same address; otherwise the RTT readings describe the wrong host.
/// Comparing only the TPU IP is not enough: mainnet reported `tpu: null` for
/// every node after the QUIC migration, which made the old TPU-only check
/// permanently false — every 6 h scan silently erased all active pings.
fn measured_ip_matches(existing: &StoredValidator, current: &Validator) -> bool {
    let now = current.tpu.or(current.gossip).or(current.rpc);
    match (pick_ip(existing), now) {
        (Some(prior), Some(now)) => prior == now,
        _ => false,
    }
}

fn stored_to_validator(v: &StoredValidator) -> Validator {
    Validator {
        pubkey: v.pubkey.clone(),
        name: v.name.clone(),
        stake_lamports: v.stake_lamports,
        delinquent: v.delinquent,
        gossip: v.gossip_ip.as_deref().and_then(|s| s.parse().ok()),
        tpu: v.tpu_ip.as_deref().and_then(|s| s.parse().ok()),
        rpc: v.rpc_ip.as_deref().and_then(|s| s.parse().ok()),
        version: v.version.clone(),
    }
}

#[cfg(test)]
mod tests {
    use chrono::Utc;
    use solana_dc_common::{Asn, Confidence, ConfidenceTier, IpRole, Location, Signal};

    use super::*;

    fn stored(
        pubkey: &str,
        gossip: Option<&str>,
        tpu: Option<&str>,
        rpc: Option<&str>,
        signals: Vec<Signal>,
        tier: ConfidenceTier,
        lat_lon: Option<(f64, f64)>,
    ) -> StoredValidator {
        StoredValidator {
            pubkey: pubkey.into(),
            name: None,
            stake_lamports: 1_000,
            delinquent: false,
            gossip_ip: gossip.map(Into::into),
            tpu_ip: tpu.map(Into::into),
            rpc_ip: rpc.map(Into::into),
            version: Some("3.0.0".into()),
            location: Location {
                datacenter: None,
                city: None,
                country: None,
                asn: None,
                latitude: lat_lon.map(|(la, _)| la),
                longitude: lat_lon.map(|(_, lo)| lo),
                split_deployment: None,
            },
            confidence: Confidence { score: 0.5, tier },
            signals,
            last_scanned_at: Some(Utc::now()),
            last_seen_at: Utc::now(),
        }
    }

    fn ping_signal() -> Signal {
        Signal::ActivePingLatency {
            source: "globalping".into(),
            probe_id: 1,
            probe_city: Some("Paris".into()),
            probe_country: Some("FR".into()),
            probe_latitude: Some(48.85),
            probe_longitude: Some(2.35),
            rtt_ms: 1.2,
        }
    }

    fn iptoasn(country: &str) -> Signal {
        Signal::Iptoasn(Asn {
            number: 14618,
            org: "AMAZON-AES".into(),
            country: Some(country.into()),
            cidr: None,
        })
    }

    fn geoip(country: &str) -> Signal {
        Signal::GeoIpCity {
            city: Some("Ashburn".into()),
            country: country.into(),
            latitude: Some(39.0),
            longitude: Some(-77.5),
            ip_role: Some(IpRole::Tpu),
        }
    }

    mod pick_ip {
        use super::*;

        #[test]
        fn should_prefer_tpu_over_gossip_and_rpc() {
            // TPU IP is the active-measurement target — colocation latency
            // hinges on it.
            let v = stored("p", Some("1.1.1.1"), Some("2.2.2.2"), Some("3.3.3.3"), vec![], ConfidenceTier::City, None);
            assert_eq!(pick_ip(&v).map(|ip| ip.to_string()), Some("2.2.2.2".into()));
        }

        #[test]
        fn should_fall_back_to_gossip_when_no_tpu() {
            let v = stored("p", Some("1.1.1.1"), None, Some("3.3.3.3"), vec![], ConfidenceTier::City, None);
            assert_eq!(pick_ip(&v).map(|ip| ip.to_string()), Some("1.1.1.1".into()));
        }

        #[test]
        fn should_fall_back_to_rpc_when_no_tpu_or_gossip() {
            let v = stored("p", None, None, Some("3.3.3.3"), vec![], ConfidenceTier::City, None);
            assert_eq!(pick_ip(&v).map(|ip| ip.to_string()), Some("3.3.3.3".into()));
        }

        #[test]
        fn should_return_none_when_no_ips() {
            let v = stored("p", None, None, None, vec![], ConfidenceTier::Unknown, None);
            assert!(pick_ip(&v).is_none());
        }

        #[test]
        fn should_return_none_when_ip_unparseable() {
            let v = stored("p", None, Some("not-an-ip"), None, vec![], ConfidenceTier::Unknown, None);
            assert!(pick_ip(&v).is_none());
        }
    }

    mod prior_location {
        use super::*;

        #[test]
        fn should_use_city_radius_when_city_tier() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![], ConfidenceTier::City, Some((48.85, 2.35)));
            let prior = prior_location(&v).unwrap();
            assert!((prior.lat - 48.85).abs() < 1e-9);
            assert!((prior.radius_km - PRIOR_RADIUS_CITY_KM).abs() < 1e-9);
        }

        #[test]
        fn should_use_country_radius_when_country_tier() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![], ConfidenceTier::Country, Some((48.85, 2.35)));
            let prior = prior_location(&v).unwrap();
            assert!((prior.radius_km - PRIOR_RADIUS_COUNTRY_KM).abs() < 1e-9);
        }

        #[test]
        fn should_return_none_when_no_coords() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![], ConfidenceTier::City, None);
            assert!(prior_location(&v).is_none());
        }
    }

    mod already_active_pinged {
        use super::*;

        #[test]
        fn should_return_true_when_active_ping_signal_present() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![ping_signal()], ConfidenceTier::City, None);
            assert!(already_active_pinged(&v));
        }

        #[test]
        fn should_return_false_when_only_passive_signals() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![iptoasn("US")], ConfidenceTier::Country, None);
            assert!(!already_active_pinged(&v));
        }

        #[test]
        fn should_return_false_when_no_signals() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![], ConfidenceTier::Unknown, None);
            assert!(!already_active_pinged(&v));
        }
    }

    mod has_registrar_geoip_mismatch {
        use super::*;

        #[test]
        fn should_return_true_when_iptoasn_country_differs_from_geoip_country() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![iptoasn("US"), geoip("DE")], ConfidenceTier::City, None);
            assert!(has_registrar_geoip_mismatch(&v));
        }

        #[test]
        fn should_return_false_when_countries_agree() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![iptoasn("US"), geoip("US")], ConfidenceTier::City, None);
            assert!(!has_registrar_geoip_mismatch(&v));
        }

        #[test]
        fn should_be_case_insensitive() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![iptoasn("us"), geoip("US")], ConfidenceTier::City, None);
            assert!(!has_registrar_geoip_mismatch(&v));
        }

        #[test]
        fn should_return_false_when_only_one_signal_kind() {
            let v = stored("p", None, Some("1.1.1.1"), None, vec![iptoasn("US")], ConfidenceTier::Country, None);
            assert!(!has_registrar_geoip_mismatch(&v));
        }
    }

    mod measured_ip_matches {
        use super::*;

        #[test]
        fn should_return_true_when_stored_tpu_matches_current() {
            let stored_v = stored("p", None, Some("1.2.3.4"), None, vec![], ConfidenceTier::City, None);
            let current = stored_to_validator(&stored_v);
            assert!(measured_ip_matches(&stored_v, &current));
        }

        #[test]
        fn should_return_false_when_tpu_changed() {
            let stored_v = stored("p", None, Some("1.2.3.4"), None, vec![], ConfidenceTier::City, None);
            let mut current = stored_to_validator(&stored_v);
            current.tpu = Some("9.9.9.9".parse().unwrap());
            assert!(!measured_ip_matches(&stored_v, &current));
        }

        #[test]
        fn should_fall_back_to_gossip_when_tpu_missing_on_both_sides() {
            // QUIC-era regression: mainnet reports `tpu: null` for every node,
            // so a TPU-only comparison erased all active pings each scan. The
            // measurement targeted the gossip IP (pick_ip fallback) — an
            // unchanged gossip IP must preserve.
            let stored_v = stored("p", Some("1.1.1.1"), None, None, vec![], ConfidenceTier::Unknown, None);
            let current = stored_to_validator(&stored_v);
            assert!(measured_ip_matches(&stored_v, &current));
        }

        #[test]
        fn should_return_false_when_fallback_ip_changed_or_absent() {
            let stored_v = stored("p", Some("1.1.1.1"), None, None, vec![], ConfidenceTier::Unknown, None);
            let mut current = stored_to_validator(&stored_v);
            current.gossip = Some("9.9.9.9".parse().unwrap());
            assert!(!measured_ip_matches(&stored_v, &current));

            let empty = stored("p", None, None, None, vec![], ConfidenceTier::Unknown, None);
            assert!(!measured_ip_matches(&empty, &stored_to_validator(&empty)));
        }

        #[test]
        fn should_return_false_when_tpu_appears_on_a_different_ip() {
            // The old measurement targeted gossip (no TPU then); if the node
            // now advertises a TPU elsewhere, pick_ip targets that new IP and
            // the old RTTs describe the wrong host.
            let stored_v = stored("p", Some("1.1.1.1"), None, None, vec![], ConfidenceTier::Unknown, None);
            let mut current = stored_to_validator(&stored_v);
            current.tpu = Some("9.9.9.9".parse().unwrap());
            assert!(!measured_ip_matches(&stored_v, &current));
        }
    }

    mod stored_to_validator {
        use super::*;

        #[test]
        fn should_parse_ip_strings_when_well_formed() {
            let s = stored("p", Some("1.2.3.4"), Some("5.6.7.8"), Some("9.10.11.12"), vec![], ConfidenceTier::City, None);
            let v = stored_to_validator(&s);
            assert_eq!(v.pubkey, "p");
            assert_eq!(v.gossip.unwrap().to_string(), "1.2.3.4");
            assert_eq!(v.tpu.unwrap().to_string(), "5.6.7.8");
            assert_eq!(v.rpc.unwrap().to_string(), "9.10.11.12");
        }

        #[test]
        fn should_drop_unparseable_ip_to_none() {
            let s = stored("p", Some("not-an-ip"), None, None, vec![], ConfidenceTier::Unknown, None);
            assert!(stored_to_validator(&s).gossip.is_none());
        }
    }

    mod scan_counters {
        use super::*;

        fn make_resolution(pubkey: &str, tier: ConfidenceTier, split: bool) -> Resolution {
            let split_deployment = if split {
                Some(solana_dc_common::SplitDeployment {
                    gossip_city: Some("Ashburn".into()),
                    gossip_country: Some("US".into()),
                    tpu_city: Some("New York".into()),
                    tpu_country: Some("US".into()),
                    rpc_city: None,
                    rpc_country: None,
                })
            } else {
                None
            };
            Resolution {
                validator: Validator {
                    pubkey: pubkey.into(),
                    name: None,
                    stake_lamports: 1_000_000,
                    delinquent: false,
                    gossip: Some("1.2.3.4".parse().unwrap()),
                    tpu: Some("1.2.3.4".parse().unwrap()),
                    rpc: None,
                    version: Some("3.0.0".into()),
                },
                location: Location {
                    datacenter: None,
                    city: None,
                    country: Some("US".into()),
                    asn: None,
                    latitude: None,
                    longitude: None,
                    split_deployment,
                },
                confidence: Confidence { score: 0.8, tier },
                signals: vec![],
                resolved_at: Utc::now(),
            }
        }

        #[test]
        fn should_record_each_tier_into_its_own_bucket() {
            let mut c = ScanCounters::default();
            c.record_resolution(&make_resolution("d", ConfidenceTier::Datacenter, false));
            c.record_resolution(&make_resolution("c", ConfidenceTier::City, false));
            c.record_resolution(&make_resolution("k", ConfidenceTier::Country, false));
            c.record_resolution(&make_resolution("u", ConfidenceTier::Unknown, false));

            assert_eq!(c.datacenter, 1);
            assert_eq!(c.city, 1);
            assert_eq!(c.country, 1);
            assert_eq!(c.unknown, 1);
            assert_eq!(c.split, 0);
        }

        #[test]
        fn should_count_split_deployments_separately_from_tier() {
            let mut c = ScanCounters::default();
            c.record_resolution(&make_resolution("a", ConfidenceTier::Datacenter, true));
            c.record_resolution(&make_resolution("b", ConfidenceTier::Datacenter, false));
            // Split is orthogonal — both counters move for the split row.
            assert_eq!(c.datacenter, 2);
            assert_eq!(c.split, 1);
        }

        #[tokio::test]
        async fn should_persist_resolutions_and_aggregate_atomic_counters() {
            // End-to-end exercise of the per-validator path inside `run_one_scan`:
            // upsert into a real SQLite DB, increment atomic counters by tier,
            // then assert both sides match.
            let dir = tempfile::tempdir().unwrap();
            let url = format!("sqlite:{}?mode=rwc", dir.path().join("scan.sqlite").display());
            let db = Database::connect(&url).await.unwrap();
            db.migrate().await.unwrap();
            let repo = ValidatorRepo::new(&db);

            let counters = ScanCountersAtomic::default();
            let resolutions = vec![
                make_resolution("DC", ConfidenceTier::Datacenter, false),
                make_resolution("CT", ConfidenceTier::City, false),
                make_resolution("CO", ConfidenceTier::Country, false),
                make_resolution("UN", ConfidenceTier::Unknown, false),
                make_resolution("SP", ConfidenceTier::Datacenter, true),
            ];
            for r in &resolutions {
                apply_resolution(&repo, r, &counters).await;
            }

            let snap = counters.snapshot();
            assert_eq!(snap.success, 5);
            assert_eq!(snap.errors, 0);
            assert_eq!(snap.datacenter, 2);
            assert_eq!(snap.city, 1);
            assert_eq!(snap.country, 1);
            assert_eq!(snap.unknown, 1);
            assert_eq!(snap.split, 1);

            // The DB ought to reflect every resolution we applied.
            let listed = repo
                .list(&ValidatorListQuery {
                    limit: 100,
                    offset: 0,
                    ..Default::default()
                })
                .await
                .unwrap();
            assert_eq!(listed.len(), 5);
        }

        #[tokio::test]
        async fn should_preserve_active_ping_signals_across_a_simulated_scan() {
            // Regression: a scheduled scan must not wipe ActivePingLatency
            // signals collected by a manual `disambiguate` run when the TPU
            // IP hasn't changed. The scanner reads the prior row, filters
            // active-ping entries, and feeds them back through the pipeline.
            // Below mirrors that path end-to-end (storage side) without the
            // pipeline so the contract stays under test even if the inner
            // loop is refactored.
            let dir = tempfile::tempdir().unwrap();
            let url = format!("sqlite:{}?mode=rwc", dir.path().join("scan.sqlite").display());
            let db = Database::connect(&url).await.unwrap();
            db.migrate().await.unwrap();
            let repo = ValidatorRepo::new(&db);

            let mut original = make_resolution("PINGED", ConfidenceTier::City, false);
            original.signals = vec![ping_signal()];
            repo.upsert(&original).await.unwrap();

            // Re-scan: load prior row, extract active pings, then upsert a
            // fresh resolution with those preserved alongside fresh signals.
            let prior = repo.by_pubkey("PINGED").await.unwrap().unwrap();
            assert!(measured_ip_matches(&prior, &stored_to_validator(&prior)));
            let preserved: Vec<_> = prior.signals.into_iter().filter(|s| matches!(s, Signal::ActivePingLatency { .. })).collect();
            assert_eq!(preserved.len(), 1);

            let mut next = make_resolution("PINGED", ConfidenceTier::Datacenter, false);
            next.signals = preserved;
            let counters = ScanCountersAtomic::default();
            apply_resolution(&repo, &next, &counters).await;

            // Tier promotion was recorded in counters
            assert_eq!(counters.snapshot().datacenter, 1);
            // And the ping survived the round-trip
            let after = repo.by_pubkey("PINGED").await.unwrap().unwrap();
            let ping_count = after.signals.iter().filter(|s| matches!(s, Signal::ActivePingLatency { .. })).count();
            assert_eq!(ping_count, 1);
        }
    }
}
