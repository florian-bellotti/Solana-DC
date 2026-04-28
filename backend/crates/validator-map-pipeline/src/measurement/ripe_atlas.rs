use std::net::IpAddr;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde::Deserialize;
use tokio::time::sleep;
use validator_map_common::{Error, Result};

use crate::{http, RipeAtlasConfig};

pub struct RipeAtlasClient {
    pub(crate) client: reqwest::Client,
    pub(crate) base_url: String,
    pub timeout: Duration,
}

impl RipeAtlasClient {
    /// Returns `None` when no API key is configured — callers that need RIPE
    /// Atlas should treat that as "feature disabled" and skip cleanly.
    pub fn from_config(config: &RipeAtlasConfig) -> Result<Option<Self>> {
        let api_key = match config.api_key.as_deref().filter(|s| !s.is_empty()) {
            Some(k) => k,
            None => return Ok(None),
        };
        let mut headers = HeaderMap::new();
        let value = HeaderValue::from_str(&format!("Key {api_key}")).map_err(|e| Error::Internal(format!("ripe atlas auth header: {e}")))?;
        headers.insert(AUTHORIZATION, value);
        let client = http::build_client(headers, Some(Duration::from_secs(60)))?;
        Ok(Some(Self {
            client,
            base_url: config.base_url.trim_end_matches('/').to_string(),
            timeout: Duration::from_secs(config.measurement_timeout_seconds),
        }))
    }

    /// An unauthenticated client — used when fetching the public anchor list,
    /// which doesn't require an API key.
    pub fn unauthenticated(base_url: &str) -> Result<Self> {
        let client = http::build_client(HeaderMap::new(), Some(Duration::from_secs(60)))?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            timeout: Duration::from_secs(120),
        })
    }

    /// Schedules a one-off ping measurement and returns the measurement id.
    /// `probe_ids` is the explicit set of probes — we control the cost
    /// upstream by limiting that list.
    pub async fn create_one_off_ping(&self, target: IpAddr, probe_ids: &[u64]) -> Result<u64> {
        let probe_value = probe_ids.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",");
        let body = serde_json::json!({
            "definitions": [{
                "target": target.to_string(),
                "type": "ping",
                "af": if target.is_ipv4() { 4 } else { 6 },
                "is_oneoff": true,
                "packets": 3,
                "description": format!("validator-map ping {target}"),
            }],
            "probes": [{
                "type": "probes",
                "value": probe_value,
                "requested": probe_ids.len(),
            }],
        });

        let url = format!("{}/measurements/", self.base_url);
        let response = self.client.post(&url).json(&body).send().await.map_err(|e| Error::Measurement(format!("create measurement: {e}")))?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Error::Measurement(format!("create measurement {status}: {text}")));
        }
        let parsed: CreateMeasurementResponse = serde_json::from_str(&text).map_err(|e| Error::Measurement(format!("decode {e}: {text}")))?;
        parsed.measurements.first().copied().ok_or_else(|| Error::Measurement("create measurement: no id returned".into()))
    }

    /// Polls the result endpoint until at least one result is present or the
    /// timeout elapses.
    pub async fn wait_for_results(&self, msm_id: u64) -> Result<Vec<PingResult>> {
        let url = format!("{}/measurements/{msm_id}/results/", self.base_url);
        let deadline = std::time::Instant::now() + self.timeout;
        loop {
            let response = self.client.get(&url).send().await.map_err(|e| Error::Measurement(format!("fetch results: {e}")))?;
            let status = response.status();
            if status.is_success() {
                let raw: Vec<RawPingResult> = response.json().await.map_err(|e| Error::Measurement(format!("decode results: {e}")))?;
                if !raw.is_empty() {
                    return Ok(raw.into_iter().map(PingResult::from).collect());
                }
            } else if status.as_u16() != 404 {
                let text = response.text().await.unwrap_or_default();
                return Err(Error::Measurement(format!("fetch results {status}: {text}")));
            }
            if std::time::Instant::now() >= deadline {
                return Err(Error::Measurement(format!("measurement {msm_id} timed out after {:?}", self.timeout)));
            }
            sleep(Duration::from_secs(5)).await;
        }
    }

    /// Stop a still-running measurement to release reserved budget. We
    /// schedule one-offs so this is rarely needed.
    pub async fn stop(&self, msm_id: u64) -> Result<()> {
        let url = format!("{}/measurements/{msm_id}/", self.base_url);
        self.client.delete(&url).send().await.map_err(|e| Error::Measurement(format!("stop measurement: {e}")))?;
        Ok(())
    }
}

#[derive(Debug, Deserialize)]
struct CreateMeasurementResponse {
    measurements: Vec<u64>,
}

#[derive(Debug, Clone)]
pub struct PingResult {
    pub probe_id: u64,
    /// Best (minimum) RTT across the packets. None when every packet was lost.
    pub rtt_ms: Option<f64>,
}

impl From<RawPingResult> for PingResult {
    fn from(raw: RawPingResult) -> Self {
        let rtt_ms = raw
            .result
            .iter()
            .filter_map(|p| p.rtt)
            .filter(|r| *r >= 0.0)
            .fold(None, |acc, x| Some(acc.map_or(x, |a: f64| a.min(x))));
        Self { probe_id: raw.prb_id, rtt_ms }
    }
}

#[derive(Debug, Deserialize)]
struct RawPingResult {
    prb_id: u64,
    #[serde(default)]
    result: Vec<RawRtt>,
}

#[derive(Debug, Deserialize)]
struct RawRtt {
    #[serde(default)]
    rtt: Option<f64>,
}
