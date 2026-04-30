use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

use serde::de::DeserializeOwned;
use serde::Serialize;
use validator_map_common::Result;

/// Best-effort filesystem cache for enrichment lookups.
///
/// Keys are namespaced by enricher: `cache/<namespace>/<key>.json`.
/// Reads return `None` when the file is missing or older than `ttl_seconds`.
/// Writes never fail loudly — disk errors are logged and the lookup just
/// runs without the cache next time.
///
/// All I/O goes through `tokio::fs` so the call stays cooperative under the
/// async runtime; the entries are tiny JSON blobs and never block measurably,
/// but using `std::fs` here would still serialise the per-IP enrichment work
/// on a slow disk.
#[derive(Clone)]
pub struct DiskCache {
    root: Arc<PathBuf>,
}

impl DiskCache {
    pub fn new(root: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        Ok(Self { root: Arc::new(root) })
    }

    pub async fn get<T: DeserializeOwned>(&self, namespace: &str, key: &str, ttl_seconds: u64) -> Option<T> {
        let path = self.path_for(namespace, key);
        let metadata = match tokio::fs::metadata(&path).await {
            Ok(m) => m,
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    tracing::warn!(error = %e, ?path, "cache: failed to stat (treating as miss)");
                }
                return None;
            },
        };
        let modified = match metadata.modified() {
            Ok(t) => t,
            Err(e) => {
                tracing::warn!(error = %e, ?path, "cache: filesystem has no mtime; treating as miss");
                return None;
            },
        };
        let age = SystemTime::now().duration_since(modified).ok()?.as_secs();
        if age > ttl_seconds {
            return None;
        }
        let bytes = match tokio::fs::read(&path).await {
            Ok(b) => b,
            Err(e) => {
                tracing::warn!(error = %e, ?path, "cache: failed to read");
                return None;
            },
        };
        match serde_json::from_slice(&bytes) {
            Ok(v) => Some(v),
            Err(e) => {
                tracing::warn!(error = %e, ?path, "cache: corrupt entry; will re-fetch");
                None
            },
        }
    }

    pub async fn set<T: Serialize>(&self, namespace: &str, key: &str, value: &T) {
        let path = self.path_for(namespace, key);
        if let Some(parent) = path.parent() {
            if let Err(e) = tokio::fs::create_dir_all(parent).await {
                tracing::warn!(error = %e, ?path, "cache: failed to create dir");
                return;
            }
        }
        match serde_json::to_vec(value) {
            Ok(bytes) => {
                if let Err(e) = tokio::fs::write(&path, bytes).await {
                    tracing::warn!(error = %e, ?path, "cache: failed to write");
                }
            },
            Err(e) => tracing::warn!(error = %e, "cache: failed to serialize"),
        }
    }

    fn path_for(&self, namespace: &str, key: &str) -> PathBuf {
        let safe_key = key.replace(['/', ':'], "_");
        self.root.join(namespace).join(format!("{safe_key}.json"))
    }
}
