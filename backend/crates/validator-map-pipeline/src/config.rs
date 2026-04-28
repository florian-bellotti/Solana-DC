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
    /// Hard cap on credits consumed in one `ripe-disambiguate` run. RIPE Atlas
    /// charges 10 credits per ping result. With default 5 probes × 3 passes
    /// = 150 credits per validator in the worst case (most converge in 1–2
    /// passes, ≈80–100 credits average).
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

impl Configuration {
    pub fn load(path: &std::path::Path) -> Result<Self, validator_map_common::Error> {
        let bytes = std::fs::read(path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }
}
