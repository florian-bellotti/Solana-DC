use std::net::IpAddr;

use async_trait::async_trait;
use ipnet::IpNet;
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use validator_map_common::{Asn, Signal};

use super::{DiskCache, Enricher};
use crate::{http, RdapConfig};

const NAMESPACE: &str = "rdap";

pub struct RdapEnricher {
    client: reqwest::Client,
    bootstrap_url: String,
    cache: DiskCache,
    cache_ttl_seconds: u64,
}

impl RdapEnricher {
    pub fn new(config: &RdapConfig, cache: DiskCache) -> validator_map_common::Result<Self> {
        let client = http::build_client(HeaderMap::new(), None)?;
        Ok(Self {
            client,
            bootstrap_url: config.bootstrap_url.trim_end_matches('/').to_string(),
            cache,
            cache_ttl_seconds: config.cache_ttl_seconds,
        })
    }

    async fn lookup(&self, ip: IpAddr) -> Option<RdapResponse> {
        let key = ip.to_string();
        if let Some(cached) = self.cache.get::<RdapResponse>(NAMESPACE, &key, self.cache_ttl_seconds) {
            return Some(cached);
        }

        let url = format!("{}/ip/{}", self.bootstrap_url, ip);
        let parsed: RdapResponse = http::fetch_json(&self.client, &url, "rdap").await?;
        self.cache.set(NAMESPACE, &key, &parsed);
        Some(parsed)
    }
}

#[async_trait]
impl Enricher for RdapEnricher {
    fn name(&self) -> &'static str {
        "rdap"
    }

    async fn enrich(&self, ip: IpAddr) -> Vec<Signal> {
        let Some(rdap) = self.lookup(ip).await else {
            return Vec::new();
        };
        let asn = rdap.to_asn();
        match asn {
            Some(a) => vec![Signal::Rdap(a)],
            None => Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RdapResponse {
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default, rename = "startAddress")]
    pub start_address: Option<String>,
    #[serde(default, rename = "endAddress")]
    pub end_address: Option<String>,
    #[serde(default)]
    pub cidr0_cidrs: Option<Vec<Cidr0Block>>,
    #[serde(default)]
    pub entities: Option<Vec<Entity>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cidr0Block {
    #[serde(rename = "v4prefix", default)]
    pub v4_prefix: Option<String>,
    #[serde(rename = "v6prefix", default)]
    pub v6_prefix: Option<String>,
    #[serde(default)]
    pub length: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entity {
    #[serde(default)]
    pub roles: Option<Vec<String>>,
    #[serde(default, rename = "vcardArray")]
    pub vcard_array: Option<serde_json::Value>,
    #[serde(default)]
    pub handle: Option<String>,
}

impl RdapResponse {
    /// RDAP IP responses don't expose the ASN; we surface the registered org
    /// instead with a sentinel ASN number of 0 so downstream stages can still
    /// consume the org/country pair.
    pub fn to_asn(&self) -> Option<Asn> {
        let org = self.org_name()?;
        Some(Asn {
            number: 0,
            org,
            country: self.country.clone(),
            cidr: self.cidr(),
        })
    }

    fn org_name(&self) -> Option<String> {
        if let Some(name) = &self.name {
            if !name.is_empty() {
                return Some(name.clone());
            }
        }
        // Fallback: first registrant entity handle
        let entities = self.entities.as_ref()?;
        for e in entities {
            if let Some(roles) = &e.roles {
                if roles.iter().any(|r| r == "registrant") {
                    return e.handle.clone();
                }
            }
        }
        entities.first().and_then(|e| e.handle.clone())
    }

    fn cidr(&self) -> Option<IpNet> {
        let cidr0 = self.cidr0_cidrs.as_ref()?.first()?;
        let length = cidr0.length?;
        if let Some(p) = &cidr0.v4_prefix {
            return format!("{p}/{length}").parse().ok();
        }
        if let Some(p) = &cidr0.v6_prefix {
            return format!("{p}/{length}").parse().ok();
        }
        None
    }
}
