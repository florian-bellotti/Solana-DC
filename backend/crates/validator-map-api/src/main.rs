use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use clap::Parser;
use serde::{Deserialize, Serialize};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;
use validator_map_common::{ConfidenceTier, ScanRun};
use validator_map_pipeline::Configuration;
use validator_map_storage::{CountryCount, Database, ProviderStake, ScanRunRepo, StoredValidator, ValidatorListQuery, ValidatorRepo};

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
    let config = Configuration::load(&cli.profile)?;

    let db = Database::connect(&config.database_url).await?;
    db.migrate().await?;

    let bind = config.api.bind.clone();
    let state = AppState { db };

    let app = Router::new()
        .route("/v1/health", get(health))
        .route("/v1/validators", get(list_validators))
        .route("/v1/validators/:pubkey", get(get_validator))
        .route("/v1/scans/latest", get(latest_scan))
        .route("/v1/locations/countries", get(list_countries))
        .route("/v1/locations/providers", get(list_providers))
        .with_state(Arc::new(state))
        .layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!(%bind, "api listening");
    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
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
struct CountryListResponse {
    items: Vec<CountryCount>,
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

async fn list_countries(State(state): State<Arc<AppState>>) -> Result<Json<CountryListResponse>, ApiError> {
    let repo = ValidatorRepo::new(&state.db);
    let items = repo.countries().await.map_err(ApiError::from_internal)?;
    Ok(Json(CountryListResponse { items }))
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
