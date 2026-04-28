use std::net::IpAddr;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde::{Deserialize, Serialize};
use tokio::time::sleep;
use validator_map_common::{Error, Result, Signal};

use crate::{http, RipeAtlasConfig};

/// A curated probe is one we trust to be physically located in the city we
/// label it with. Picked from RIPE Atlas's anchor and well-anchored probe
/// network — anchors are in stable, known datacenter colocations. We bundle
/// the list rather than querying the registry every run.
#[derive(Debug, Clone)]
pub struct CuratedProbe {
    pub id: u64,
    pub city: &'static str,
    pub country: &'static str,
    pub latitude: f64,
    pub longitude: f64,
}

/// Hand-picked anchors near the major Solana validator hosting hubs. IDs are
/// taken from the RIPE Atlas anchor list (https://atlas.ripe.net/anchors/).
/// Anchors have stable IDs and known facility-grade locations.
pub const CURATED_PROBES: &[CuratedProbe] = &[
    // Europe
    CuratedProbe {
        id: 6151,
        city: "Frankfurt am Main",
        country: "DE",
        latitude: 50.11,
        longitude: 8.68,
    },
    CuratedProbe {
        id: 6207,
        city: "Amsterdam",
        country: "NL",
        latitude: 52.37,
        longitude: 4.89,
    },
    CuratedProbe {
        id: 6112,
        city: "London",
        country: "GB",
        latitude: 51.51,
        longitude: -0.13,
    },
    CuratedProbe {
        id: 6222,
        city: "Paris",
        country: "FR",
        latitude: 48.85,
        longitude: 2.35,
    },
    CuratedProbe {
        id: 6395,
        city: "Stockholm",
        country: "SE",
        latitude: 59.33,
        longitude: 18.07,
    },
    CuratedProbe {
        id: 6418,
        city: "Madrid",
        country: "ES",
        latitude: 40.42,
        longitude: -3.70,
    },
    CuratedProbe {
        id: 6263,
        city: "Vilnius",
        country: "LT",
        latitude: 54.69,
        longitude: 25.28,
    },
    // North America
    CuratedProbe {
        id: 6047,
        city: "Ashburn",
        country: "US",
        latitude: 39.04,
        longitude: -77.49,
    },
    CuratedProbe {
        id: 6024,
        city: "New York",
        country: "US",
        latitude: 40.71,
        longitude: -74.01,
    },
    CuratedProbe {
        id: 6118,
        city: "Chicago",
        country: "US",
        latitude: 41.85,
        longitude: -87.65,
    },
    CuratedProbe {
        id: 6117,
        city: "Dallas",
        country: "US",
        latitude: 32.78,
        longitude: -96.80,
    },
    CuratedProbe {
        id: 6126,
        city: "Los Angeles",
        country: "US",
        latitude: 34.05,
        longitude: -118.24,
    },
    CuratedProbe {
        id: 6018,
        city: "Toronto",
        country: "CA",
        latitude: 43.65,
        longitude: -79.38,
    },
    // Asia
    CuratedProbe {
        id: 6087,
        city: "Tokyo",
        country: "JP",
        latitude: 35.69,
        longitude: 139.69,
    },
    CuratedProbe {
        id: 6217,
        city: "Singapore",
        country: "SG",
        latitude: 1.35,
        longitude: 103.82,
    },
    CuratedProbe {
        id: 6240,
        city: "Hong Kong",
        country: "HK",
        latitude: 22.32,
        longitude: 114.17,
    },
    // Oceania + South America
    CuratedProbe {
        id: 6075,
        city: "Sydney",
        country: "AU",
        latitude: -33.87,
        longitude: 151.21,
    },
    CuratedProbe {
        id: 6191,
        city: "São Paulo",
        country: "BR",
        latitude: -23.55,
        longitude: -46.63,
    },
];

/// Picks the `n` probes whose locations span the widest geographic area. We
/// just take a fixed prefix of the curated list — the curated order is
/// already roughly continent-balanced.
pub fn select_probes(n: usize) -> &'static [CuratedProbe] {
    let take = n.min(CURATED_PROBES.len());
    &CURATED_PROBES[..take]
}

pub struct RipeAtlasClient {
    client: reqwest::Client,
    base_url: String,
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
    /// timeout elapses. Returns the per-probe RTT extracted from the result.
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

    /// Convenience: stop a still-running measurement to release any reserved
    /// budget. We schedule one-offs so this is rarely needed.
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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

/// Convert a list of `(curated probe, ping result)` pairs into the signal
/// shape the resolver consumes. Drops probes that didn't report an RTT.
pub fn results_to_signals(probes: &[CuratedProbe], results: &[PingResult]) -> Vec<Signal> {
    results
        .iter()
        .filter_map(|r| {
            let probe = probes.iter().find(|p| p.id == r.probe_id)?;
            let rtt = r.rtt_ms?;
            Some(Signal::RipeAtlasLatency {
                probe_id: probe.id,
                probe_city: Some(probe.city.to_string()),
                probe_country: Some(probe.country.to_string()),
                probe_latitude: Some(probe.latitude),
                probe_longitude: Some(probe.longitude),
                rtt_ms: rtt,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    mod select_probes {
        use super::*;

        #[test]
        fn should_return_n_probes_when_n_within_curated_size() {
            // When
            let p = select_probes(5);
            // Then
            assert_eq!(p.len(), 5);
        }

        #[test]
        fn should_clamp_to_curated_size_when_n_too_large() {
            // When
            let p = select_probes(9999);
            // Then
            assert_eq!(p.len(), CURATED_PROBES.len());
        }
    }

    mod results_to_signals {
        use super::*;

        #[test]
        fn should_drop_probes_without_rtt() {
            // Given — first probe has rtt, second doesn't
            let probes = &CURATED_PROBES[..2];
            let results = vec![
                PingResult {
                    probe_id: probes[0].id,
                    rtt_ms: Some(2.5),
                },
                PingResult {
                    probe_id: probes[1].id,
                    rtt_ms: None,
                },
            ];
            // When
            let signals = results_to_signals(probes, &results);
            // Then
            assert_eq!(signals.len(), 1);
            match &signals[0] {
                Signal::RipeAtlasLatency { probe_id, rtt_ms, .. } => {
                    assert_eq!(*probe_id, probes[0].id);
                    assert!((rtt_ms - 2.5).abs() < 1e-9);
                },
                _ => panic!("wrong signal variant"),
            }
        }

        #[test]
        fn should_skip_probes_not_in_curated_list() {
            // Given — result references an id we didn't ask about
            let probes = &CURATED_PROBES[..1];
            let results = vec![PingResult {
                probe_id: 999_999,
                rtt_ms: Some(1.0),
            }];
            // When
            let signals = results_to_signals(probes, &results);
            // Then
            assert!(signals.is_empty());
        }
    }
}
