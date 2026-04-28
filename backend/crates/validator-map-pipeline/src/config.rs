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

impl Configuration {
    pub fn load(path: &std::path::Path) -> Result<Self, validator_map_common::Error> {
        let bytes = std::fs::read(path)?;
        Ok(serde_json::from_slice(&bytes)?)
    }
}
