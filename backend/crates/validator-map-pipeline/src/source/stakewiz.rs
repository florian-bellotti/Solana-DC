use std::collections::HashMap;
use std::time::Duration;

use reqwest::header::HeaderMap;
use serde::Deserialize;
use validator_map_common::Result;

use crate::http;

const STAKEWIZ_VALIDATORS_URL: &str = "https://api.stakewiz.com/validators";

/// Fetches operator-published validator names from the Stakewiz public API.
/// Names are nice-to-have UI labels; failure to fetch is downgraded to an
/// empty map by the scanner so a Stakewiz outage never blocks a scan.
pub struct StakewizClient {
    client: reqwest::Client,
    url: String,
}

impl StakewizClient {
    pub fn new(timeout_seconds: u64) -> Result<Self> {
        let client = http::build_client(HeaderMap::new(), Some(Duration::from_secs(timeout_seconds)))?;
        Ok(Self {
            client,
            url: STAKEWIZ_VALIDATORS_URL.to_string(),
        })
    }

    /// Returns `identity_pubkey -> name`. Empty / whitespace-only names are
    /// dropped so callers can treat presence in the map as "real label".
    pub async fn fetch_names(&self) -> Option<HashMap<String, String>> {
        let entries: Vec<StakewizValidator> = http::fetch_json(&self.client, &self.url, "stakewiz").await?;
        let mut out = HashMap::with_capacity(entries.len());
        for e in entries {
            let name = e.name.trim();
            if !name.is_empty() {
                out.insert(e.identity, name.to_string());
            }
        }
        Some(out)
    }
}

#[derive(Debug, Deserialize)]
struct StakewizValidator {
    identity: String,
    #[serde(default)]
    name: String,
}
