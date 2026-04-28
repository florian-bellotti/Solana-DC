use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use serde::de::DeserializeOwned;
use serde::Serialize;
use validator_map_common::{Error, Result};

/// Best-effort filesystem cache for enrichment lookups.
///
/// Keys are namespaced by enricher: `cache/<namespace>/<key>.json`.
/// Reads return `None` when the file is missing or older than `ttl_seconds`.
/// Writes never fail loudly — disk errors are logged and the lookup just
/// runs without the cache next time.
#[derive(Clone)]
pub struct DiskCache {
    root: Arc<PathBuf>,
}

impl DiskCache {
    pub fn new(root: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        Ok(Self { root: Arc::new(root) })
    }

    pub fn get<T: DeserializeOwned>(&self, namespace: &str, key: &str, ttl_seconds: u64) -> Option<T> {
        let path = self.path_for(namespace, key);
        let metadata = std::fs::metadata(&path).ok()?;
        let modified = metadata.modified().ok()?;
        let age = SystemTime::now().duration_since(modified).ok()?.as_secs();
        if age > ttl_seconds {
            return None;
        }
        let bytes = std::fs::read(&path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn set<T: Serialize>(&self, namespace: &str, key: &str, value: &T) {
        let path = self.path_for(namespace, key);
        if let Some(parent) = path.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                tracing::warn!(error = %e, ?path, "cache: failed to create dir");
                return;
            }
        }
        match serde_json::to_vec(value) {
            Ok(bytes) => {
                if let Err(e) = std::fs::write(&path, bytes) {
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

pub fn ensure_dir(path: &Path) -> Result<()> {
    std::fs::create_dir_all(path).map_err(Error::Io)
}
