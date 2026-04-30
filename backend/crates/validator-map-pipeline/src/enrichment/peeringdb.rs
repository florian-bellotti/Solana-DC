use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde::{Deserialize, Serialize};
use validator_map_common::{Facility, Signal};

use super::DiskCache;
use crate::{http, PeeringDbConfig};

const NAMESPACE: &str = "peeringdb";

pub struct PeeringdbEnricher {
    client: reqwest::Client,
    base_url: String,
    cache: DiskCache,
    cache_ttl_seconds: u64,
}

impl PeeringdbEnricher {
    pub fn new(config: &PeeringDbConfig, cache: DiskCache) -> validator_map_common::Result<Self> {
        let mut headers = HeaderMap::new();
        if let Some(key) = &config.api_key {
            if let Ok(value) = HeaderValue::from_str(&format!("Api-Key {key}")) {
                headers.insert(AUTHORIZATION, value);
            }
        }
        let client = http::build_client(headers, None)?;
        Ok(Self {
            client,
            base_url: config.base_url.trim_end_matches('/').to_string(),
            cache,
            cache_ttl_seconds: config.cache_ttl_seconds,
        })
    }

    /// Returns `PeeringdbFacility` signals for every facility the ASN is present in.
    /// Returns an empty Vec on errors / cache misses we couldn't recover.
    pub async fn lookup_asn(&self, asn: u32) -> Vec<Signal> {
        if asn == 0 {
            return Vec::new();
        }
        let key = asn.to_string();

        if let Some(cached) = self.cache.get::<Vec<Facility>>(NAMESPACE, &key, self.cache_ttl_seconds).await {
            return cached.into_iter().map(Signal::PeeringdbFacility).collect();
        }

        let facilities = match self.fetch_asn(asn).await {
            Some(f) => f,
            None => return Vec::new(),
        };
        self.cache.set(NAMESPACE, &key, &facilities).await;
        facilities.into_iter().map(Signal::PeeringdbFacility).collect()
    }

    async fn fetch_asn(&self, asn: u32) -> Option<Vec<Facility>> {
        let net_url = format!("{}/net?asn={asn}", self.base_url);
        let net: ListResponse<Network> = http::fetch_json(&self.client, &net_url, "peeringdb_net").await?;
        let net_id = net.data.first()?.id;

        let netfac_url = format!("{}/netfac?net_id={net_id}", self.base_url);
        let netfac: ListResponse<NetFac> = http::fetch_json(&self.client, &netfac_url, "peeringdb_netfac").await?;

        Some(
            netfac
                .data
                .into_iter()
                .map(|f| Facility {
                    peeringdb_id: f.fac_id,
                    name: f.name,
                    city: f.city,
                    country: f.country,
                    latitude: f.latitude,
                    longitude: f.longitude,
                })
                .collect(),
        )
    }
}

#[derive(Debug, Deserialize)]
struct ListResponse<T> {
    data: Vec<T>,
}

#[derive(Debug, Deserialize)]
struct Network {
    id: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct NetFac {
    fac_id: u64,
    name: String,
    city: String,
    country: String,
    #[serde(default)]
    latitude: Option<f64>,
    #[serde(default)]
    longitude: Option<f64>,
}
