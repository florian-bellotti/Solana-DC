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
    /// charges ~10 credits per ping result; e.g. 5 probes × 100 validators
    /// ≈ 5 000 credits.
    pub max_credits_per_run: u64,
    /// How many probes to use per validator. More = better triangulation,
    /// proportionally more credits.
    pub probes_per_validator: usize,
    /// How long to wait for measurement results before giving up (seconds).
    pub measurement_timeout_seconds: u64,
}

impl Configuration {
    pub fn load(path: &std::path::Path) -> Result<Self, validator_map_common::Error> {
        let bytes = std::fs::read(path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }
}
