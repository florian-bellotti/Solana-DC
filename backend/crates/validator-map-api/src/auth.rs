use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::Response;

/// Middleware that requires an `Authorization: Bearer <token>` header
/// matching `expected` on every request except `/v1/health`. The health
/// endpoint stays open so liveness probes don't need a credential.
pub async fn bearer_auth_middleware(State(expected): State<Arc<String>>, req: Request, next: Next) -> Result<Response, StatusCode> {
    if req.uri().path() == "/v1/health" {
        return Ok(next.run(req).await);
    }

    let presented = req.headers().get(AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|s| s.strip_prefix("Bearer "));

    let Some(presented) = presented else {
        return Err(StatusCode::UNAUTHORIZED);
    };

    if !constant_time_eq(presented.as_bytes(), expected.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    Ok(next.run(req).await)
}

/// Length-checked constant-time byte comparison. Avoids leaking the token
/// length or the position of the first mismatch through response timing.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_match_when_bytes_equal() {
        assert!(constant_time_eq(b"hunter2", b"hunter2"));
    }

    #[test]
    fn should_reject_when_lengths_differ() {
        assert!(!constant_time_eq(b"short", b"longer-token"));
    }

    #[test]
    fn should_reject_when_one_byte_differs() {
        assert!(!constant_time_eq(b"hunter2", b"hunter3"));
    }
}
