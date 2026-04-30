use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::Response;

/// Per-client-IP token-bucket limiter. Tokens refill at `per_second` and
/// the bucket cap is `burst`. Memory is bounded by the eviction sweep —
/// idle entries older than `IDLE_EVICTION` are dropped on the next probe.
#[derive(Debug)]
pub struct RateLimiter {
    per_second: f64,
    burst: f64,
    buckets: Mutex<HashMap<IpAddr, Bucket>>,
}

#[derive(Debug)]
struct Bucket {
    tokens: f64,
    last_seen: Instant,
}

const IDLE_EVICTION: Duration = Duration::from_secs(300);
const EVICTION_PROBE_EVERY: usize = 1024;

impl RateLimiter {
    pub fn new(per_second: f64, burst: f64) -> Self {
        debug_assert!(per_second > 0.0 && burst >= 1.0);
        Self {
            per_second,
            burst,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Returns `true` if the request is admitted (one token consumed) and
    /// `false` if the bucket is empty for this IP.
    pub fn try_acquire(&self, ip: IpAddr) -> bool {
        let now = Instant::now();
        let mut buckets = self.buckets.lock().expect("rate-limit mutex poisoned");

        // Cheap stale-entry sweep — runs once the map crosses the probe
        // threshold, bounding memory at O(active-clients) without a
        // separate evictor task.
        if buckets.len() >= EVICTION_PROBE_EVERY {
            buckets.retain(|_, b| now.duration_since(b.last_seen) < IDLE_EVICTION);
        }

        let bucket = buckets.entry(ip).or_insert(Bucket {
            tokens: self.burst,
            last_seen: now,
        });
        let elapsed = now.duration_since(bucket.last_seen).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * self.per_second).min(self.burst);
        bucket.last_seen = now;
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

/// Middleware that admits or rejects requests via [`RateLimiter`]. Skips
/// `/v1/health` so a monitoring liveness probe can't be limited out.
/// Requests without a known client IP (e.g. tests using `oneshot()` that
/// don't populate `ConnectInfo`) are admitted unconditionally.
pub async fn rate_limit_middleware(State(limiter): State<Arc<RateLimiter>>, req: Request, next: Next) -> Result<Response, StatusCode> {
    if req.uri().path() == "/v1/health" {
        return Ok(next.run(req).await);
    }
    let ip = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    match ip {
        Some(ip) if !limiter.try_acquire(ip) => Err(StatusCode::TOO_MANY_REQUESTS),
        _ => Ok(next.run(req).await),
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    #[test]
    fn should_admit_when_tokens_available() {
        let l = RateLimiter::new(1.0, 3.0);
        let ip = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1));
        assert!(l.try_acquire(ip));
        assert!(l.try_acquire(ip));
        assert!(l.try_acquire(ip));
    }

    #[test]
    fn should_reject_when_burst_exhausted() {
        let l = RateLimiter::new(0.001, 2.0);
        let ip = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 2));
        assert!(l.try_acquire(ip));
        assert!(l.try_acquire(ip));
        // 0.001 rps refill is too slow to top up within the test window.
        assert!(!l.try_acquire(ip));
    }

    #[test]
    fn should_track_ips_independently() {
        let l = RateLimiter::new(0.001, 1.0);
        let a = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 3));
        let b = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 4));
        assert!(l.try_acquire(a));
        // a is now empty, but b's bucket is independent.
        assert!(!l.try_acquire(a));
        assert!(l.try_acquire(b));
    }
}
