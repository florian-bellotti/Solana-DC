use std::net::IpAddr;

use async_trait::async_trait;
use hickory_resolver::config::{ResolverConfig, ResolverOpts};
use hickory_resolver::TokioAsyncResolver;
use validator_map_common::Signal;

use super::Enricher;

pub struct RdnsEnricher {
    resolver: TokioAsyncResolver,
}

impl RdnsEnricher {
    pub fn new() -> Self {
        let resolver = TokioAsyncResolver::tokio(ResolverConfig::cloudflare(), ResolverOpts::default());
        Self { resolver }
    }
}

impl Default for RdnsEnricher {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl Enricher for RdnsEnricher {
    fn name(&self) -> &'static str {
        "rdns"
    }

    async fn enrich(&self, ip: IpAddr) -> Vec<Signal> {
        match self.resolver.reverse_lookup(ip).await {
            Ok(lookup) => lookup
                .iter()
                .map(|name| Signal::Rdns {
                    hostname: name.to_string().trim_end_matches('.').to_string(),
                    ip_role: None,
                })
                .collect(),
            Err(e) => {
                tracing::trace!(?ip, error = %e, "rdns lookup failed");
                Vec::new()
            },
        }
    }
}
