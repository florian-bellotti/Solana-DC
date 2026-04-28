use std::io::Read;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use async_trait::async_trait;
use flate2::read::GzDecoder;
use reqwest::header::HeaderMap;
use validator_map_common::{Asn, Error, Result, Signal};

use super::Enricher;
use crate::http;

const SOURCE_URL: &str = "https://iptoasn.com/data/ip2asn-v4.tsv.gz";
const FILE_NAME: &str = "ip2asn-v4.tsv";
const STALE_AFTER_SECONDS: u64 = 60 * 60 * 24 * 14; // 14 days

/// Bulk IP → (ASN, country, org) lookup using the public iptoasn dataset.
/// Loaded into memory once at startup; per-IP lookup is a binary search over
/// ~500k sorted IPv4 ranges. IPv6 deferred until we need it.
pub struct IptoasnEnricher {
    ranges: Vec<Range>,
}

#[derive(Debug, Clone)]
struct Range {
    start: u32,
    end: u32,
    asn: u32,
    country: String,
    org: String,
}

impl IptoasnEnricher {
    /// Loads the dataset, downloading and caching it under `<cache_dir>/iptoasn/`
    /// if missing or older than `STALE_AFTER_SECONDS`. Network errors during
    /// refresh are non-fatal if a stale copy is still present.
    pub async fn load(cache_dir: &Path) -> Result<Self> {
        let dir: PathBuf = cache_dir.join("iptoasn");
        std::fs::create_dir_all(&dir).map_err(Error::Io)?;
        let tsv_path = dir.join(FILE_NAME);

        let needs_refresh = match std::fs::metadata(&tsv_path).and_then(|m| m.modified()) {
            Ok(modified) => SystemTime::now().duration_since(modified).map(|d| d.as_secs() > STALE_AFTER_SECONDS).unwrap_or(true),
            Err(_) => true,
        };

        if needs_refresh {
            match download_and_decompress(&tsv_path).await {
                Ok(()) => tracing::info!(path = ?tsv_path, "iptoasn dataset refreshed"),
                Err(e) => {
                    if tsv_path.exists() {
                        tracing::warn!(error = %e, "iptoasn refresh failed; using stale copy");
                    } else {
                        return Err(e);
                    }
                },
            }
        }

        let ranges = parse_tsv(&tsv_path)?;
        tracing::info!(count = ranges.len(), "iptoasn loaded");
        Ok(Self { ranges })
    }

    fn lookup(&self, ip: Ipv4Addr) -> Option<&Range> {
        let n = u32::from(ip);
        // Binary search for the first range whose start > n; the candidate is the one before.
        let idx = self.ranges.partition_point(|r| r.start <= n);
        if idx == 0 {
            return None;
        }
        let candidate = &self.ranges[idx - 1];
        if candidate.start <= n && n <= candidate.end {
            // Filter out "Not routed" placeholder rows that iptoasn ships.
            if candidate.asn == 0 || candidate.org == "Not routed" || candidate.org == "None" {
                return None;
            }
            return Some(candidate);
        }
        None
    }
}

#[async_trait]
impl Enricher for IptoasnEnricher {
    fn name(&self) -> &'static str {
        "iptoasn"
    }

    async fn enrich(&self, ip: IpAddr) -> Vec<Signal> {
        let v4 = match ip {
            IpAddr::V4(v) => v,
            IpAddr::V6(_) => return Vec::new(),
        };
        match self.lookup(v4) {
            Some(r) => vec![Signal::Iptoasn(Asn {
                number: r.asn,
                org: r.org.clone(),
                country: if r.country.is_empty() || r.country == "None" {
                    None
                } else {
                    Some(r.country.clone())
                },
                cidr: None,
            })],
            None => Vec::new(),
        }
    }
}

async fn download_and_decompress(out_path: &Path) -> Result<()> {
    let client = http::build_client(HeaderMap::new(), None)?;
    let body = client
        .get(SOURCE_URL)
        .send()
        .await
        .map_err(|e| Error::Enrichment(format!("iptoasn download: {e}")))?
        .error_for_status()
        .map_err(|e| Error::Enrichment(format!("iptoasn status: {e}")))?
        .bytes()
        .await
        .map_err(|e| Error::Enrichment(format!("iptoasn read body: {e}")))?;

    let mut decoder = GzDecoder::new(&body[..]);
    let mut decompressed = Vec::new();
    decoder.read_to_end(&mut decompressed).map_err(|e| Error::Enrichment(format!("iptoasn gunzip: {e}")))?;
    std::fs::write(out_path, decompressed).map_err(Error::Io)?;
    Ok(())
}

fn parse_tsv(path: &Path) -> Result<Vec<Range>> {
    let bytes = std::fs::read(path).map_err(Error::Io)?;
    let text = std::str::from_utf8(&bytes).map_err(|e| Error::Enrichment(format!("iptoasn utf8: {e}")))?;

    let mut ranges = Vec::with_capacity(500_000);
    for line in text.lines() {
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split('\t');
        let Some(start) = parts.next().and_then(|s| s.parse::<Ipv4Addr>().ok()) else {
            continue;
        };
        let Some(end) = parts.next().and_then(|s| s.parse::<Ipv4Addr>().ok()) else {
            continue;
        };
        let Some(asn) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let country = parts.next().unwrap_or("").to_string();
        let org = parts.next().unwrap_or("").to_string();
        ranges.push(Range {
            start: u32::from(start),
            end: u32::from(end),
            asn,
            country,
            org,
        });
    }
    ranges.sort_by_key(|r| r.start);
    Ok(ranges)
}
