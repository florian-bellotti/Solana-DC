use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Configuration {
    pub cluster: String,
    pub rpc_url: String,
    pub database_url: String,
    pub cache_dir: PathBuf,
    pub scanner: ScannerConfig,
    pub api: ApiConfig,
    pub peeringdb: PeeringDbConfig,
    pub rdap: RdapConfig,
    pub geoip: GeoIpConfig,
    pub ripe_atlas: RipeAtlasConfig,
    #[serde(default)]
    pub globalping: GlobalpingConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannerConfig {
    pub scan_interval_seconds: u64,
    pub concurrency: usize,
    pub rpc_timeout_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiConfig {
    pub bind: String,
    /// Bearer token required on every request except `/v1/health`. When
    /// `None` or empty, the API runs unauthenticated (local-dev default).
    /// Always override from the env via `APP_API_TOKEN` so the secret stays
    /// out of the profile JSON.
    #[serde(default)]
    pub api_token: Option<String>,
    /// Per-client-IP token-bucket refill rate (requests per second). `0.0`
    /// disables the limiter entirely; useful for local dev. The public
    /// docker-compose deployment sets this in the profile.
    #[serde(default)]
    pub rate_limit_per_second: f64,
    /// Burst size for the per-IP token bucket. Ignored when
    /// `rate_limit_per_second == 0.0`.
    #[serde(default)]
    pub rate_limit_burst: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeeringDbConfig {
    pub base_url: String,
    pub api_key: Option<String>,
    pub cache_ttl_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RdapConfig {
    pub bootstrap_url: String,
    pub cache_ttl_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeoIpConfig {
    pub city_mmdb_path: PathBuf,
    pub asn_mmdb_path: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RipeAtlasConfig {
    pub base_url: String,
    /// Override via env var `APP_RIPE_ATLAS_API_KEY` if you don't want it on disk.
    pub api_key: Option<String>,
    /// Hard cap on credits consumed in one `disambiguate --backend ripe-atlas`
    /// run. RIPE Atlas charges 2 credits per packet per probe, and we send
    /// `RIPE_PACKETS_PER_PING = 3` packets (`PING_CREDITS_PER_PROBE = 6`).
    /// With the default 5 probes × 3 passes that's 90 credits per validator in
    /// the worst case; most converge in 1–2 passes (≈30–60 credits average).
    /// Globalping has its own independent budget (`GlobalpingConfig`) and
    /// packet count (`GlobalpingConfig::packets`).
    pub max_credits_per_run: u64,
    /// How many anchors to ping per pass.
    pub probes_per_pass: usize,
    /// How many adaptive narrowing passes to attempt before giving up.
    /// 1 = no refinement, just one shot from globally-diverse anchors.
    pub max_passes: usize,
    /// Stop refining when the closest anchor RTT drops under this threshold —
    /// at <0.5 ms we're already inside the same metro/DC.
    pub min_rtt_to_stop_ms: f64,
    /// Multiplier applied to the RTT-derived max-distance when computing the
    /// pass-N+1 search radius. RTT × 100 km/ms gives a one-way speed-of-light
    /// upper bound; the safety factor accounts for non-direct fiber routing.
    pub narrow_safety_factor: f64,
    /// How long to wait for measurement results before giving up (seconds).
    pub measurement_timeout_seconds: u64,
    /// TTL on the cached anchor list (seconds). Anchors don't move daily;
    /// 7 days is a sensible default.
    pub anchors_cache_ttl_seconds: u64,
}

/// Globalping is an alternative active-ping backend (https://globalping.io).
/// Free, no per-measurement credits required for the volumes we ping at —
/// the rate limit is 500 measurements/hr per authenticated user. Probe
/// selection is by location query, not by stable probe ID, so we reuse the
/// `AnchorRegistry` purely as a curated list of cities to query against.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalpingConfig {
    pub base_url: String,
    /// Override via env var `APP_GLOBALPING_API_KEY`.
    pub api_key: Option<String>,
    /// Hard cap on probe-pings consumed in one disambiguate run. Globalping
    /// doesn't bill credits the way RIPE Atlas does, but rate-limits at
    /// 500/hr — keeping a budget protects us from accidentally blowing
    /// through it on a large `--limit`.
    pub max_probes_per_run: u64,
    pub probes_per_pass: usize,
    pub max_passes: usize,
    pub min_rtt_to_stop_ms: f64,
    pub narrow_safety_factor: f64,
    pub measurement_timeout_seconds: u64,
    pub packets: u8,
}

impl Default for GlobalpingConfig {
    fn default() -> Self {
        Self {
            base_url: "https://api.globalping.io/v1".into(),
            api_key: None,
            max_probes_per_run: 500,
            probes_per_pass: 5,
            max_passes: 3,
            min_rtt_to_stop_ms: 0.5,
            narrow_safety_factor: 2.0,
            measurement_timeout_seconds: 60,
            packets: 4,
        }
    }
}

impl Configuration {
    pub fn load(path: &std::path::Path) -> Result<Self, validator_map_common::Error> {
        let bytes = std::fs::read(path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }
}
