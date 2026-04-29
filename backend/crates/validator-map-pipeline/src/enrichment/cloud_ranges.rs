use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use async_trait::async_trait;
use ipnet::IpNet;
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use validator_map_common::{Error, Result, Signal};

use super::Enricher;
use crate::http;

/// CloudRangesEnricher matches an IP against a set of provider ranges loaded
/// from `<cache_dir>/cloud-ranges/<provider>.json`. Each provider file is a
/// list of `{cidr, region}` records produced by the `refresh-cache` command.
///
/// Missing files are not an error — the enricher silently contributes
/// nothing for providers we haven't snapshotted yet.
pub struct CloudRangesEnricher {
    entries: Vec<RangeEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderSnapshot {
    pub provider: String,
    pub fetched_at: chrono::DateTime<chrono::Utc>,
    pub entries: Vec<RangeEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RangeEntry {
    pub provider: String,
    pub region: String,
    pub cidr: IpNet,
}

impl CloudRangesEnricher {
    pub fn load(cache_dir: &Path) -> Result<Self> {
        let dir: PathBuf = cache_dir.join("cloud-ranges");
        if !dir.exists() {
            tracing::info!(?dir, "cloud-ranges cache empty; enricher will return no signals");
            return Ok(Self { entries: Vec::new() });
        }

        let mut entries = Vec::new();
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            if entry.path().extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let bytes = match std::fs::read(entry.path()) {
                Ok(b) => b,
                Err(e) => {
                    tracing::warn!(path = ?entry.path(), error = %e, "cloud-ranges: read failed");
                    continue;
                },
            };
            match serde_json::from_slice::<ProviderSnapshot>(&bytes) {
                Ok(snapshot) => entries.extend(snapshot.entries),
                Err(e) => tracing::warn!(path = ?entry.path(), error = %e, "cloud-ranges: parse failed"),
            }
        }

        tracing::info!(count = entries.len(), "cloud-ranges loaded");
        Ok(Self { entries })
    }
}

#[async_trait]
impl Enricher for CloudRangesEnricher {
    fn name(&self) -> &'static str {
        "cloud_ranges"
    }

    async fn enrich(&self, ip: IpAddr) -> Vec<Signal> {
        self.entries
            .iter()
            .filter(|e| e.cidr.contains(&ip))
            .map(|e| Signal::CloudRange {
                provider: e.provider.clone(),
                region: e.region.clone(),
                cidr: e.cidr,
                ip_role: None,
            })
            .collect()
    }
}

#[derive(Debug, Default)]
pub struct RefreshSummary {
    pub providers: Vec<ProviderRefresh>,
}

#[derive(Debug)]
pub struct ProviderRefresh {
    pub provider: &'static str,
    pub result: std::result::Result<usize, String>,
}

/// Pull fresh cloud IP-range snapshots from each public source and write them
/// to `<cache_dir>/cloud-ranges/<provider>.json`. Failures for one provider
/// don't abort the others — each is reported in the returned summary.
pub async fn refresh_cache(cache_dir: &Path) -> Result<RefreshSummary> {
    let dir = cache_dir.join("cloud-ranges");
    std::fs::create_dir_all(&dir).map_err(Error::Io)?;
    let client = http::build_client(HeaderMap::new(), Some(Duration::from_secs(60)))?;

    let providers = [
        ("AWS", fetch_aws(&client).await),
        ("GCP", fetch_gcp(&client).await),
        ("DigitalOcean", fetch_digitalocean(&client).await),
        ("Cloudflare", fetch_cloudflare(&client).await),
    ];

    let mut summary = RefreshSummary::default();
    for (provider, fetched) in providers {
        let result = match fetched {
            Ok(entries) => write_snapshot(&dir, provider, &entries).map(|_| entries.len()).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };
        summary.providers.push(ProviderRefresh { provider, result });
    }
    Ok(summary)
}

fn write_snapshot(dir: &Path, provider: &str, entries: &[RangeEntry]) -> Result<()> {
    let path = dir.join(format!("{}.json", provider.to_lowercase()));
    let snapshot = ProviderSnapshot {
        provider: provider.to_string(),
        fetched_at: chrono::Utc::now(),
        entries: entries.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&snapshot)?;
    std::fs::write(&path, bytes).map_err(Error::Io)?;
    Ok(())
}

async fn fetch_aws(client: &reqwest::Client) -> Result<Vec<RangeEntry>> {
    #[derive(Deserialize)]
    struct Response {
        prefixes: Vec<V4Prefix>,
        ipv6_prefixes: Vec<V6Prefix>,
    }
    #[derive(Deserialize)]
    struct V4Prefix {
        ip_prefix: String,
        region: String,
        service: String,
    }
    #[derive(Deserialize)]
    struct V6Prefix {
        ipv6_prefix: String,
        region: String,
        service: String,
    }

    let resp: Response = client
        .get("https://ip-ranges.amazonaws.com/ip-ranges.json")
        .send()
        .await
        .map_err(|e| Error::Enrichment(format!("aws fetch: {e}")))?
        .error_for_status()
        .map_err(|e| Error::Enrichment(format!("aws status: {e}")))?
        .json()
        .await
        .map_err(|e| Error::Enrichment(format!("aws decode: {e}")))?;

    // EC2 = compute. Skips CloudFront, S3, route53 etc. — none of which host validators.
    let mut out = Vec::with_capacity(resp.prefixes.len() / 4);
    for p in resp.prefixes {
        if p.service != "EC2" {
            continue;
        }
        if let Ok(cidr) = p.ip_prefix.parse() {
            out.push(RangeEntry {
                provider: "AWS".into(),
                region: p.region,
                cidr,
            });
        }
    }
    for p in resp.ipv6_prefixes {
        if p.service != "EC2" {
            continue;
        }
        if let Ok(cidr) = p.ipv6_prefix.parse() {
            out.push(RangeEntry {
                provider: "AWS".into(),
                region: p.region,
                cidr,
            });
        }
    }
    Ok(out)
}

async fn fetch_gcp(client: &reqwest::Client) -> Result<Vec<RangeEntry>> {
    #[derive(Deserialize)]
    struct Response {
        prefixes: Vec<Prefix>,
    }
    #[derive(Deserialize)]
    struct Prefix {
        #[serde(default, rename = "ipv4Prefix")]
        ipv4: Option<String>,
        #[serde(default, rename = "ipv6Prefix")]
        ipv6: Option<String>,
        #[serde(default)]
        scope: String,
    }

    let resp: Response = client
        .get("https://www.gstatic.com/ipranges/cloud.json")
        .send()
        .await
        .map_err(|e| Error::Enrichment(format!("gcp fetch: {e}")))?
        .error_for_status()
        .map_err(|e| Error::Enrichment(format!("gcp status: {e}")))?
        .json()
        .await
        .map_err(|e| Error::Enrichment(format!("gcp decode: {e}")))?;

    let mut out = Vec::with_capacity(resp.prefixes.len());
    for p in resp.prefixes {
        let raw = p.ipv4.or(p.ipv6);
        let region = if p.scope.is_empty() { "global".to_string() } else { p.scope };
        if let Some(s) = raw {
            if let Ok(cidr) = s.parse() {
                out.push(RangeEntry {
                    provider: "GCP".into(),
                    region,
                    cidr,
                });
            }
        }
    }
    Ok(out)
}

async fn fetch_digitalocean(client: &reqwest::Client) -> Result<Vec<RangeEntry>> {
    let text = client
        .get("https://digitalocean.com/geo/google.csv")
        .send()
        .await
        .map_err(|e| Error::Enrichment(format!("digitalocean fetch: {e}")))?
        .error_for_status()
        .map_err(|e| Error::Enrichment(format!("digitalocean status: {e}")))?
        .text()
        .await
        .map_err(|e| Error::Enrichment(format!("digitalocean read: {e}")))?;

    let mut out = Vec::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split(',').collect();
        if parts.len() < 3 {
            continue;
        }
        let cidr_str = parts[0].trim();
        let country = parts[1].trim();
        let region_subdiv = parts[2].trim();
        let region = if region_subdiv.is_empty() {
            country.to_string()
        } else {
            format!("{country}-{region_subdiv}")
        };
        if let Ok(cidr) = cidr_str.parse() {
            out.push(RangeEntry {
                provider: "DigitalOcean".into(),
                region,
                cidr,
            });
        }
    }
    Ok(out)
}

async fn fetch_cloudflare(client: &reqwest::Client) -> Result<Vec<RangeEntry>> {
    let mut out = Vec::new();
    for url in ["https://www.cloudflare.com/ips-v4/", "https://www.cloudflare.com/ips-v6/"] {
        let text = client
            .get(url)
            .send()
            .await
            .map_err(|e| Error::Enrichment(format!("cloudflare fetch {url}: {e}")))?
            .error_for_status()
            .map_err(|e| Error::Enrichment(format!("cloudflare status {url}: {e}")))?
            .text()
            .await
            .map_err(|e| Error::Enrichment(format!("cloudflare read {url}: {e}")))?;
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Ok(cidr) = line.parse() {
                out.push(RangeEntry {
                    provider: "Cloudflare".into(),
                    region: "global".into(),
                    cidr,
                });
            }
        }
    }
    Ok(out)
}
