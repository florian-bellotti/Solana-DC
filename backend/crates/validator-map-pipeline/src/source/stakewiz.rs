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

    /// Returns `identity_pubkey -> name`. Names that fail [`sanitize_name`]
    /// are dropped so callers can treat presence in the map as "real label".
    pub async fn fetch_names(&self) -> Option<HashMap<String, String>> {
        let entries: Vec<StakewizValidator> = http::fetch_json(&self.client, &self.url, "stakewiz").await?;
        let mut out = HashMap::with_capacity(entries.len());
        for e in entries {
            if let Some(name) = sanitize_name(&e.name) {
                out.insert(e.identity, name);
            }
        }
        Some(out)
    }
}

/// Operator names are attacker-controlled free text (anyone can register any
/// string on Stakewiz) and several validators carry XSS probes as names
/// (`<img onerror=…>`, `<iframe srcdoc=…>`). The UI falls back to the
/// truncated pubkey when no name is present, so a hostile or garbage name is
/// strictly worse than none — reject rather than try to clean:
/// - `<` / `>`: opening markup is impossible without them, and no legitimate
///   operator name uses them (`&` stays allowed — "Hodl & Hodl LLLP" is real)
/// - control characters: break terminals and logs
/// - over `MAX_NAME_CHARS`: real names top out at 60 chars today; longer
///   means junk or a payload
fn sanitize_name(raw: &str) -> Option<String> {
    const MAX_NAME_CHARS: usize = 80;
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS || name.chars().any(|c| c.is_control() || c == '<' || c == '>') {
        return None;
    }
    Some(name.to_string())
}

#[derive(Debug, Deserialize)]
struct StakewizValidator {
    identity: String,
    #[serde(default)]
    name: String,
}

#[cfg(test)]
mod tests {
    use super::sanitize_name;

    #[test]
    fn should_keep_ordinary_operator_names() {
        assert_eq!(sanitize_name("  Hodl & Hodl LLLP  "), Some("Hodl & Hodl LLLP".to_string()));
        assert_eq!(sanitize_name("Haus – Best APY & No Fees"), Some("Haus – Best APY & No Fees".to_string()));
    }

    #[test]
    fn should_reject_markup_control_chars_and_junk() {
        assert_eq!(sanitize_name(""), None);
        assert_eq!(sanitize_name("   "), None);
        assert_eq!(sanitize_name(r#"<img src=x onerror="window.__pocVal=1">"#), None);
        assert_eq!(sanitize_name(r#"</a><iframe srcdoc="&lt;script&gt;">"#), None);
        assert_eq!(sanitize_name("name\u{0007}bell"), None);
        assert_eq!(sanitize_name(&"x".repeat(81)), None);
        assert_eq!(sanitize_name(&"x".repeat(80)), Some("x".repeat(80)));
    }
}
