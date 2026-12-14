use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("internal error {0}")]
    Internal(String),
    #[error("invalid input {0}")]
    InvalidInput(String),
    #[error("source error {0}")]
    Source(String),
    #[error("enrichment error {0}")]
    Enrichment(String),
    #[error("measurement error {0}")]
    Measurement(String),
    #[error("storage error {0}")]
    Storage(String),
    #[error("io error {0}")]
    Io(#[from] std::io::Error),
    #[error("json error {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, Error>;
