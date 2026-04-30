use std::net::SocketAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{middleware, Json, Router};
use clap::Parser;
use serde::{Deserialize, Serialize};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;
use validator_map_common::{ConfidenceTier, ScanRun};
use validator_map_pipeline::{ApiConfig, Configuration};
use validator_map_storage::{Database, ProviderStake, ScanRunRepo, StoredValidator, ValidatorListQuery, ValidatorRepo};

mod auth;
mod rate_limit;

use rate_limit::RateLimiter;

#[derive(Parser, Debug)]
#[command(name = "validator-map-api", about = "Internal HTTP API consumed by the Next.js server")]
struct Cli {
    #[arg(long, env = "APP_PROFILE", default_value = "profiles/mainnet.json")]
    profile: PathBuf,
}

#[derive(Clone)]
struct AppState {
    db: Database,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,validator_map=debug,sqlx=warn,tower_http=debug")))
        .init();

    let cli = Cli::parse();
    let mut config = Configuration::load(&cli.profile)?;

    // The bearer token must never be checked into git, so an env var override
    // is the only sanctioned way to wire it in production. Profile values are
    // accepted for local experimentation but the env wins when both are set.
    if let Ok(token) = std::env::var("APP_API_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            config.api.api_token = Some(trimmed.to_owned());
        }
    }
    // Rate-limit knobs accept env-var overrides so the docker-compose deployment
    // can tune them without rebuilding the image / editing the profile JSON.
    if let Ok(v) = std::env::var("APP_RATE_LIMIT_PER_SECOND").map(|s| s.parse::<f64>()) {
        match v {
            Ok(rps) if rps >= 0.0 => config.api.rate_limit_per_second = rps,
            Ok(_) => anyhow::bail!("APP_RATE_LIMIT_PER_SECOND must be non-negative"),
            Err(e) => anyhow::bail!("APP_RATE_LIMIT_PER_SECOND parse error: {e}"),
        }
    }
    if let Ok(v) = std::env::var("APP_RATE_LIMIT_BURST").map(|s| s.parse::<f64>()) {
        match v {
            Ok(burst) if burst >= 0.0 => config.api.rate_limit_burst = burst,
            Ok(_) => anyhow::bail!("APP_RATE_LIMIT_BURST must be non-negative"),
            Err(e) => anyhow::bail!("APP_RATE_LIMIT_BURST parse error: {e}"),
        }
    }

    let db = Database::connect(&config.database_url).await?;
    db.migrate().await?;

    let bind = config.api.bind.clone();
    let app = build_app(db, &config.api);

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!(
        %bind,
        auth = config.api.api_token.is_some(),
        rate_limit_rps = config.api.rate_limit_per_second,
        "api listening",
    );
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

fn build_app(db: Database, api: &ApiConfig) -> Router {
    let state = AppState { db };
    let mut app = Router::new()
        .route("/v1/health", get(health))
        .route("/v1/validators", get(list_validators))
        .route("/v1/validators/:pubkey", get(get_validator))
        .route("/v1/scans/latest", get(latest_scan))
        .route("/v1/locations/providers", get(list_providers))
        .with_state(Arc::new(state));

    // Bearer-token gate. The middleware lets `/v1/health` through so a
    // liveness probe doesn't need a credential.
    if let Some(token) = api.api_token.as_deref().filter(|s| !s.is_empty()) {
        let token = Arc::new(token.to_owned());
        app = app.layer(middleware::from_fn_with_state(token, auth::bearer_auth_middleware));
    }

    // Per-IP rate limiter. `0.0` means disabled; production sets a positive
    // rate via the profile or env. Layered after auth so 401s aren't counted
    // against legitimate clients' buckets.
    if api.rate_limit_per_second > 0.0 {
        let burst = api.rate_limit_burst.max(1.0);
        let limiter = Arc::new(RateLimiter::new(api.rate_limit_per_second, burst));
        app = app.layer(middleware::from_fn_with_state(limiter, rate_limit::rate_limit_middleware));
    }

    app.layer(TraceLayer::new_for_http())
}

async fn shutdown_signal() {
    if let Err(e) = tokio::signal::ctrl_c().await {
        tracing::warn!(error = %e, "failed to install ctrl-c handler; shutting down anyway");
        return;
    }
    tracing::info!("ctrl-c received, shutting down");
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    status: &'static str,
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { status: "ok" })
}

#[derive(Debug, Deserialize)]
struct ListValidatorsParams {
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    offset: Option<u64>,
    #[serde(default)]
    min_confidence: Option<f32>,
    #[serde(default)]
    tier: Option<String>,
    #[serde(default)]
    country: Option<String>,
    #[serde(default)]
    city: Option<String>,
}

#[derive(Debug, Serialize)]
struct ValidatorListResponse {
    total: i64,
    items: Vec<StoredValidator>,
}

#[derive(Debug, Serialize)]
struct ProviderListResponse {
    items: Vec<ProviderStake>,
    /// Total staked lamports across all (delinquent=0) validators with a
    /// known provider. Lets the frontend compute share-of-stake without
    /// re-summing the items.
    #[serde(with = "validator_map_common::serde_helpers::u64_as_string")]
    total_stake_lamports: u64,
}

async fn list_validators(State(state): State<Arc<AppState>>, Query(params): Query<ListValidatorsParams>) -> Result<Json<ValidatorListResponse>, ApiError> {
    let tier = match params.tier.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => Some(
            ConfidenceTier::from_str(s).map_err(|_| ApiError::BadRequest(format!("invalid tier {s:?}; expected one of datacenter|city|country|unknown")))?,
        ),
        None => None,
    };
    let query = ValidatorListQuery {
        // Mainnet has ~5k cluster nodes; cap at 20k to leave headroom but
        // still bound the response size.
        limit: params.limit.unwrap_or(20_000).min(20_000),
        offset: params.offset.unwrap_or(0),
        min_confidence: params.min_confidence,
        tier,
        country: params.country.filter(|s| !s.is_empty()),
        city: params.city.filter(|s| !s.is_empty()),
    };

    let repo = ValidatorRepo::new(&state.db);
    let items = repo.list(&query).await.map_err(ApiError::from_internal)?;
    let total = repo.count(&query).await.map_err(ApiError::from_internal)?;
    Ok(Json(ValidatorListResponse { total, items }))
}

async fn list_providers(State(state): State<Arc<AppState>>) -> Result<Json<ProviderListResponse>, ApiError> {
    let repo = ValidatorRepo::new(&state.db);
    let items = repo.providers().await.map_err(ApiError::from_internal)?;
    let total_stake_lamports = items.iter().map(|p| p.stake_lamports).sum();
    Ok(Json(ProviderListResponse { items, total_stake_lamports }))
}

async fn get_validator(State(state): State<Arc<AppState>>, Path(pubkey): Path<String>) -> Result<Json<StoredValidator>, ApiError> {
    let repo = ValidatorRepo::new(&state.db);
    let v = repo.by_pubkey(&pubkey).await.map_err(ApiError::from_internal)?;
    v.map(Json).ok_or(ApiError::NotFound)
}

async fn latest_scan(State(state): State<Arc<AppState>>) -> Result<Json<ScanRun>, ApiError> {
    let repo = ScanRunRepo::new(&state.db);
    let run = repo.latest().await.map_err(ApiError::from_internal)?;
    run.map(Json).ok_or(ApiError::NotFound)
}

#[derive(Debug)]
enum ApiError {
    NotFound,
    BadRequest(String),
    Internal,
}

impl ApiError {
    fn from_internal(e: validator_map_common::Error) -> Self {
        tracing::error!(error = %e, "api internal error");
        Self::Internal
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message): (StatusCode, String) = match self {
            Self::NotFound => (StatusCode::NOT_FOUND, "not found".into()),
            Self::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg),
            Self::Internal => (StatusCode::INTERNAL_SERVER_ERROR, "internal error".into()),
        };
        (status, Json(serde_json::json!({ "error": message }))).into_response()
    }
}

#[cfg(test)]
mod tests {
    use std::net::IpAddr;

    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use chrono::Utc;
    use serde_json::Value;
    use tower::ServiceExt;
    use validator_map_common::{Asn, Confidence, ConfidenceTier, Location, Resolution, Signal, Validator};
    use validator_map_storage::ValidatorRepo;

    use super::*;

    fn test_api_config() -> ApiConfig {
        ApiConfig {
            bind: "127.0.0.1:0".into(),
            api_token: None,
            rate_limit_per_second: 0.0,
            rate_limit_burst: 0.0,
        }
    }

    async fn temp_app() -> (Router, Database, tempfile::TempDir) {
        temp_app_with(test_api_config()).await
    }

    async fn temp_app_with(api: ApiConfig) -> (Router, Database, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("api-test.sqlite");
        let url = format!("sqlite:{}?mode=rwc", path.display());
        let db = Database::connect(&url).await.unwrap();
        db.migrate().await.unwrap();
        let app = build_app(db.clone(), &api);
        (app, db, dir)
    }

    fn resolution(pubkey: &str, stake: u64, country: Option<&str>, city: Option<&str>, tier: ConfidenceTier) -> Resolution {
        Resolution {
            validator: Validator {
                pubkey: pubkey.into(),
                stake_lamports: stake,
                delinquent: false,
                gossip: Some("1.2.3.4".parse::<IpAddr>().unwrap()),
                tpu: None,
                rpc: None,
                version: Some("3.0.0".into()),
            },
            location: Location {
                datacenter: None,
                city: city.map(Into::into),
                country: country.map(Into::into),
                asn: Some(Asn {
                    number: 14618,
                    org: "AMAZON-AES".into(),
                    country: Some("US".into()),
                    cidr: None,
                }),
                latitude: None,
                longitude: None,
                split_deployment: None,
            },
            confidence: Confidence {
                score: match tier {
                    ConfidenceTier::Datacenter => 0.9,
                    ConfidenceTier::City => 0.55,
                    ConfidenceTier::Country => 0.3,
                    ConfidenceTier::Unknown => 0.05,
                },
                tier,
            },
            signals: vec![Signal::Iptoasn(Asn {
                number: 14618,
                org: "AMAZON-AES".into(),
                country: Some("US".into()),
                cidr: None,
            })],
            resolved_at: Utc::now(),
        }
    }

    async fn json_body(body: Body) -> Value {
        let bytes = to_bytes(body, 1 << 20).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn should_return_ok_when_health_called() {
        let (app, _db, _dir) = temp_app().await;
        let resp = app.oneshot(Request::builder().uri("/v1/health").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp.into_body()).await;
        assert_eq!(body["status"], "ok");
    }

    #[tokio::test]
    async fn should_list_validators_when_seeded() {
        let (app, db, _dir) = temp_app().await;
        let repo = ValidatorRepo::new(&db);
        repo.upsert(&resolution("AAA", 1_000, Some("US"), Some("Ashburn"), ConfidenceTier::Datacenter)).await.unwrap();
        repo.upsert(&resolution("BBB", 500, Some("DE"), Some("Frankfurt"), ConfidenceTier::City)).await.unwrap();

        let resp = app.oneshot(Request::builder().uri("/v1/validators").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp.into_body()).await;
        assert_eq!(body["total"], 2);
        let items = body["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        // Sorted by stake desc — AAA first.
        assert_eq!(items[0]["pubkey"], "AAA");
        // List endpoint strips the heavy signals payload — signals_json is
        // selected as NULL and deserializes back as an empty array.
        assert_eq!(items[0]["signals"].as_array().map(|a| a.len()), Some(0));
    }

    #[tokio::test]
    async fn should_filter_by_country_when_query_param_set() {
        let (app, db, _dir) = temp_app().await;
        let repo = ValidatorRepo::new(&db);
        repo.upsert(&resolution("US1", 100, Some("US"), None, ConfidenceTier::Country)).await.unwrap();
        repo.upsert(&resolution("DE1", 200, Some("DE"), None, ConfidenceTier::Country)).await.unwrap();

        let resp = app.oneshot(Request::builder().uri("/v1/validators?country=DE").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp.into_body()).await;
        assert_eq!(body["total"], 1);
        assert_eq!(body["items"][0]["pubkey"], "DE1");
    }

    #[tokio::test]
    async fn should_reject_unknown_tier_with_400() {
        let (app, _db, _dir) = temp_app().await;
        let resp = app.oneshot(Request::builder().uri("/v1/validators?tier=bogus").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = json_body(resp.into_body()).await;
        assert!(body["error"].as_str().unwrap_or("").contains("invalid tier"));
    }

    #[tokio::test]
    async fn should_ignore_empty_tier_value() {
        // Empty `?tier=` is treated as "no filter" — exercised by URLs the
        // frontend builds when a select is reset to its default.
        let (app, db, _dir) = temp_app().await;
        let repo = ValidatorRepo::new(&db);
        repo.upsert(&resolution("X", 1, Some("US"), None, ConfidenceTier::Country)).await.unwrap();

        let resp = app.oneshot(Request::builder().uri("/v1/validators?tier=").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn should_clamp_limit_to_20k() {
        // Even when the caller asks for 1_000_000, the repo never sees more
        // than 20_000 — bounds the response size.
        let (app, _db, _dir) = temp_app().await;
        let resp = app.oneshot(Request::builder().uri("/v1/validators?limit=1000000").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn should_return_404_for_unknown_pubkey() {
        let (app, _db, _dir) = temp_app().await;
        let resp = app.oneshot(Request::builder().uri("/v1/validators/UNKNOWN").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn should_return_full_record_with_signals_for_known_pubkey() {
        let (app, db, _dir) = temp_app().await;
        let repo = ValidatorRepo::new(&db);
        repo.upsert(&resolution("ZZZ", 42, Some("US"), Some("Ashburn"), ConfidenceTier::City)).await.unwrap();

        let resp = app.oneshot(Request::builder().uri("/v1/validators/ZZZ").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp.into_body()).await;
        assert_eq!(body["pubkey"], "ZZZ");
        // Single-validator endpoint retains the audit trail.
        assert!(body["signals"].is_array());
        assert!(!body["signals"].as_array().unwrap().is_empty());
        // Stake serialises as a string (top mainnet validators exceed JS
        // Number.MAX_SAFE_INTEGER — see the storage round-trip test).
        assert!(body["stake_lamports"].is_string());
    }

    #[tokio::test]
    async fn should_sum_provider_stake_when_listed() {
        let (app, db, _dir) = temp_app().await;
        let repo = ValidatorRepo::new(&db);
        repo.upsert(&resolution("A", 1_000, Some("US"), None, ConfidenceTier::Country)).await.unwrap();
        repo.upsert(&resolution("B", 2_500, Some("US"), None, ConfidenceTier::Country)).await.unwrap();

        let resp = app.oneshot(Request::builder().uri("/v1/locations/providers").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = json_body(resp.into_body()).await;
        // total_stake_lamports is u64-as-string per the wire contract.
        assert_eq!(body["total_stake_lamports"], "3500");
        assert!(!body["items"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn should_return_404_when_no_scans_yet() {
        let (app, _db, _dir) = temp_app().await;
        let resp = app.oneshot(Request::builder().uri("/v1/scans/latest").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn should_reject_when_token_required_and_missing() {
        let (app, _db, _dir) = temp_app_with(ApiConfig {
            api_token: Some("s3cret".into()),
            ..test_api_config()
        })
        .await;

        let resp = app.oneshot(Request::builder().uri("/v1/validators").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn should_reject_when_token_wrong() {
        let (app, _db, _dir) = temp_app_with(ApiConfig {
            api_token: Some("s3cret".into()),
            ..test_api_config()
        })
        .await;

        let resp = app
            .oneshot(Request::builder().uri("/v1/validators").header("authorization", "Bearer wrong").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn should_admit_when_token_correct() {
        let (app, _db, _dir) = temp_app_with(ApiConfig {
            api_token: Some("s3cret".into()),
            ..test_api_config()
        })
        .await;

        let resp = app
            .oneshot(Request::builder().uri("/v1/validators").header("authorization", "Bearer s3cret").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn should_admit_health_when_token_required() {
        // Liveness probes don't carry the token; the middleware skips
        // `/v1/health` so monitoring stays unauthenticated.
        let (app, _db, _dir) = temp_app_with(ApiConfig {
            api_token: Some("s3cret".into()),
            ..test_api_config()
        })
        .await;

        let resp = app.oneshot(Request::builder().uri("/v1/health").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }
}
