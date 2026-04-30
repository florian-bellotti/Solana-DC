//! Globalping client — a free-tier alternative to RIPE Atlas for active
//! ping measurement. Globalping doesn't expose stable probe IDs the way
//! RIPE Atlas anchors do; you select probes by location query
//! (`{magic: "city+country"}`). We adapt the same `Anchor` registry by
//! treating each (city, country, lat, lon) tuple as a virtual anchor.
//! Globalping picks an actually-online probe at request time.

use std::net::IpAddr;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde::Deserialize;
use tokio::time::sleep;
use validator_map_common::{Error, Result};

use super::probes::{haversine_km, NearbyProbe};
use crate::{http, GlobalpingConfig};

/// Globalping's measurement API is much faster than RIPE Atlas — most
/// measurements finish within a couple of seconds — so we poll roughly every
/// second. Polling faster wouldn't help and would just waste rate-limit
/// headroom.
const RESULT_POLL_INTERVAL: Duration = Duration::from_secs(1);

pub struct GlobalpingClient {
    client: reqwest::Client,
    base_url: String,
    pub timeout: Duration,
    pub packets: u8,
}

impl GlobalpingClient {
    /// Returns `None` when no API key is configured. The free anonymous tier
    /// also works (250 probes/hour) but we require a key here so credit
    /// accounting and rate-limit headers stay coherent.
    pub fn from_config(config: &GlobalpingConfig) -> Result<Option<Self>> {
        let api_key = match config.api_key.as_deref().filter(|s| !s.is_empty()) {
            Some(k) => k,
            None => return Ok(None),
        };
        let mut headers = HeaderMap::new();
        let value = HeaderValue::from_str(&format!("Bearer {api_key}")).map_err(|e| Error::Internal(format!("globalping auth header: {e}")))?;
        headers.insert(AUTHORIZATION, value);
        let client = http::build_client(headers, Some(Duration::from_secs(60)))?;
        Ok(Some(Self {
            client,
            base_url: config.base_url.trim_end_matches('/').to_string(),
            timeout: Duration::from_secs(config.measurement_timeout_seconds),
            packets: config.packets,
        }))
    }

    /// Submits a ping measurement targeting `target` from one probe per
    /// `locations` entry. Each location is encoded as
    /// `{city: "...", country: "..."}` — explicit fields are more reliable
    /// than `magic` for cities with multi-word names ("Frankfurt am Main",
    /// "São Paulo"). Returns the measurement id.
    pub async fn create_ping(&self, target: IpAddr, locations: &[(String, String)]) -> Result<String> {
        let body = serde_json::json!({
            "type": "ping",
            "target": target.to_string(),
            "limit": locations.len(),
            "locations": locations.iter().map(|(city, country)| {
                // Use the simple city name when the registry stored a
                // longer form ("Frankfurt am Main" → "Frankfurt") — Globalping's
                // probe metadata uses the short form.
                let city_short = simplify_city(city);
                serde_json::json!({ "city": city_short, "country": country })
            }).collect::<Vec<_>>(),
            "measurementOptions": { "packets": self.packets },
        });

        let url = format!("{}/measurements", self.base_url);
        let response = self.client.post(&url).json(&body).send().await.map_err(|e| Error::Measurement(format!("globalping create: {e}")))?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Error::Measurement(format!("globalping create {status}: {text}")));
        }
        let parsed: CreateResponse = serde_json::from_str(&text).map_err(|e| Error::Measurement(format!("globalping decode: {e}: {text}")))?;
        Ok(parsed.id)
    }

    /// Like `create_ping` but routes each request to a specific probe by
    /// `(city, country, asn)` triplet — the ASN narrows the location
    /// filter from "any probe in this city" to "the probe on this network
    /// in this city", so the closest-by-haversine probe we picked is the
    /// one that actually pings. Globalping doesn't accept stable probe
    /// ids, so the (city, country, asn) tuple is the closest we can get.
    pub async fn create_ping_targeted(&self, target: IpAddr, probes: &[NearbyProbe]) -> Result<String> {
        let body = serde_json::json!({
            "type": "ping",
            "target": target.to_string(),
            "limit": probes.len(),
            "locations": probes.iter().map(|p| {
                serde_json::json!({
                    "city": simplify_city(&p.city),
                    "country": p.country,
                    "asn": p.asn,
                })
            }).collect::<Vec<_>>(),
            "measurementOptions": { "packets": self.packets },
        });

        let url = format!("{}/measurements", self.base_url);
        let response = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| Error::Measurement(format!("globalping create-targeted: {e}")))?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Error::Measurement(format!("globalping create-targeted {status}: {text}")));
        }
        let parsed: CreateResponse = serde_json::from_str(&text).map_err(|e| Error::Measurement(format!("globalping decode: {e}: {text}")))?;
        Ok(parsed.id)
    }

    /// Look up the closest live Globalping probes around `(lat, lon)`.
    /// Hits the public `/probes` endpoint (no auth required), filters by
    /// haversine distance, and returns up to `n` closest. Empty when no
    /// probes are within `radius_km`.
    pub async fn find_nearby_probes(&self, lat: f64, lon: f64, radius_km: f64, n: usize) -> Result<Vec<NearbyProbe>> {
        let url = format!("{}/probes", self.base_url);
        let response = self.client.get(&url).send().await.map_err(|e| Error::Measurement(format!("globalping probes: {e}")))?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(Error::Measurement(format!("globalping probes {status}: {text}")));
        }
        let raw: Vec<RawProbeListEntry> = response.json().await.map_err(|e| Error::Measurement(format!("globalping probes decode: {e}")))?;

        let mut found: Vec<(f64, NearbyProbe)> = raw
            .into_iter()
            .filter_map(|p| {
                let loc = p.location;
                let plat = loc.latitude?;
                let plon = loc.longitude?;
                let d = haversine_km(lat, lon, plat, plon);
                if d > radius_km {
                    return None;
                }
                Some((
                    d,
                    NearbyProbe {
                        city: loc.city.unwrap_or_default(),
                        country: loc.country.unwrap_or_default(),
                        asn: loc.asn.unwrap_or(0),
                        latitude: plat,
                        longitude: plon,
                    },
                ))
            })
            .filter(|(_, p)| p.asn != 0 && !p.city.is_empty() && !p.country.is_empty())
            .collect();
        found.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        Ok(found.into_iter().take(n).map(|(_, p)| p).collect())
    }

    /// Polls until the measurement reaches `finished` status. Globalping's
    /// per-call payload already contains the per-probe results, so a single
    /// successful read is enough — no separate results endpoint.
    pub async fn wait_for_results(&self, msm_id: &str) -> Result<Vec<PingResult>> {
        let url = format!("{}/measurements/{msm_id}", self.base_url);
        let deadline = std::time::Instant::now() + self.timeout;
        loop {
            let response = self.client.get(&url).send().await.map_err(|e| Error::Measurement(format!("globalping fetch: {e}")))?;
            let status = response.status();
            if !status.is_success() {
                let text = response.text().await.unwrap_or_default();
                return Err(Error::Measurement(format!("globalping fetch {status}: {text}")));
            }
            let raw: RawMeasurement = response.json().await.map_err(|e| Error::Measurement(format!("globalping decode results: {e}")))?;
            if raw.status == "finished" {
                return Ok(raw.results.into_iter().map(PingResult::from).collect());
            }
            if std::time::Instant::now() >= deadline {
                return Err(Error::Measurement(format!("globalping {msm_id} timed out after {:?}", self.timeout)));
            }
            sleep(RESULT_POLL_INTERVAL).await;
        }
    }
}

#[derive(Debug, Clone)]
pub struct PingResult {
    /// City reported by Globalping for the chosen probe. Used to match the
    /// result back to the registry "virtual anchor" that requested it.
    pub probe_city: String,
    pub probe_country: String,
    pub probe_latitude: Option<f64>,
    pub probe_longitude: Option<f64>,
    /// Best (minimum) RTT across the packets. None when every packet was lost.
    pub rtt_ms: Option<f64>,
}

impl From<RawProbeResult> for PingResult {
    fn from(raw: RawProbeResult) -> Self {
        let stats_min = raw.result.as_ref().and_then(|r| r.stats.as_ref()).and_then(|s| s.min);
        let probe = raw.probe;
        Self {
            probe_city: probe.city.unwrap_or_default(),
            probe_country: probe.country.unwrap_or_default(),
            probe_latitude: probe.latitude,
            probe_longitude: probe.longitude,
            rtt_ms: stats_min,
        }
    }
}

/// Maps the curated registry's "long form" city names to the short form
/// Globalping uses in probe metadata. Without this, "Frankfurt am Main"
/// returns no probes because Globalping's probes are tagged "Frankfurt".
fn simplify_city(city: &str) -> &str {
    match city {
        "Frankfurt am Main" => "Frankfurt",
        "São Paulo" => "Sao Paulo",
        other => other,
    }
}

#[derive(Debug, Deserialize)]
struct CreateResponse {
    id: String,
}

#[derive(Debug, Deserialize)]
struct RawMeasurement {
    status: String,
    #[serde(default)]
    results: Vec<RawProbeResult>,
}

#[derive(Debug, Deserialize)]
struct RawProbeResult {
    probe: RawProbe,
    #[serde(default)]
    result: Option<RawResult>,
}

#[derive(Debug, Deserialize)]
struct RawProbe {
    #[serde(default)]
    city: Option<String>,
    #[serde(default)]
    country: Option<String>,
    #[serde(default)]
    latitude: Option<f64>,
    #[serde(default)]
    longitude: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct RawResult {
    #[serde(default)]
    stats: Option<RawStats>,
}

#[derive(Debug, Deserialize)]
struct RawStats {
    #[serde(default)]
    min: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct RawProbeListEntry {
    location: RawProbeLocation,
}

#[derive(Debug, Deserialize)]
struct RawProbeLocation {
    #[serde(default)]
    city: Option<String>,
    #[serde(default)]
    country: Option<String>,
    #[serde(default)]
    asn: Option<u32>,
    #[serde(default)]
    latitude: Option<f64>,
    #[serde(default)]
    longitude: Option<f64>,
}
