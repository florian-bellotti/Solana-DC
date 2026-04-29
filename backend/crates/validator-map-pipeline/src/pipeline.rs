use chrono::Utc;
use validator_map_common::{Resolution, Result, Validator};

use crate::enrichment::Enrichers;
use crate::resolver::Resolver;
use crate::source::SolanaRpcSource;
use crate::Configuration;

pub struct Pipeline {
    pub config: Configuration,
    pub source: SolanaRpcSource,
    pub enrichers: Enrichers,
    pub resolver: Resolver,
}

impl Pipeline {
    pub async fn load(config: Configuration) -> Result<Self> {
        let source = SolanaRpcSource::new(config.rpc_url.clone(), config.scanner.rpc_timeout_seconds)?;
        let enrichers = Enrichers::load(&config).await?;
        let resolver = Resolver::new();
        Ok(Self {
            config,
            source,
            enrichers,
            resolver,
        })
    }

    pub async fn fetch_validators(&self) -> Result<Vec<Validator>> {
        self.source.fetch_validators().await
    }

    pub async fn resolve(&self, validator: Validator) -> Resolution {
        let by_role = self.enrichers.run_per_role(&validator).await;
        let (location, confidence) = self.resolver.resolve_by_role(&validator, &by_role);
        Resolution {
            validator,
            location,
            confidence,
            signals: by_role.flatten(),
            resolved_at: Utc::now(),
        }
    }
}
