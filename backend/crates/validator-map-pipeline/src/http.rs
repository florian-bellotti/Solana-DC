use std::time::Duration;

use reqwest::header::HeaderMap;
use serde::de::DeserializeOwned;
use validator_map_common::{Error, Result};

const USER_AGENT: &str = concat!("validator-map/", env!("CARGO_PKG_VERSION"));

pub fn build_client(headers: HeaderMap, timeout: Option<Duration>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder().user_agent(USER_AGENT).default_headers(headers);
    if let Some(t) = timeout {
        builder = builder.timeout(t);
    }
    builder.build().map_err(|e| Error::Internal(format!("reqwest client build: {e}")))
}

/// GET `url` and decode the JSON body. Returns `None` on any network or
/// decode failure, logging the cause at trace level — callers that want to
/// surface errors should use `reqwest` directly.
pub async fn fetch_json<T: DeserializeOwned>(client: &reqwest::Client, url: &str, ctx: &str) -> Option<T> {
    let response = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => {
            tracing::trace!(ctx, %url, error = %e, "request failed");
            return None;
        },
    };
    if !response.status().is_success() {
        tracing::trace!(ctx, %url, status = %response.status(), "non-success");
        return None;
    }
    match response.json::<T>().await {
        Ok(t) => Some(t),
        Err(e) => {
            tracing::trace!(ctx, %url, error = %e, "decode failed");
            None
        },
    }
}
