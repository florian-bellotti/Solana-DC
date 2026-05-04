use chrono::Utc;
use validator_map_common::{Resolution, Result, Signal, Validator};

use crate::enrichment::Enrichers;
use crate::resolver::Resolver;
use crate::source::{SolanaRpcSource, StakewizClient};
use crate::Configuration;

pub struct Pipeline {
    pub config: Configuration,
    pub source: SolanaRpcSource,
    pub stakewiz: StakewizClient,
    pub enrichers: Enrichers,
    pub resolver: Resolver,
}

impl Pipeline {
    pub async fn load(config: Configuration) -> Result<Self> {
        let source = SolanaRpcSource::new(config.rpc_url.clone(), config.scanner.rpc_timeout_seconds)?;
        let stakewiz = StakewizClient::new(config.scanner.rpc_timeout_seconds)?;
        let enrichers = Enrichers::load(&config).await?;
        let resolver = Resolver::new();
        Ok(Self {
            config,
            source,
            stakewiz,
            enrichers,
            resolver,
        })
    }

    pub async fn fetch_validators(&self) -> Result<Vec<Validator>> {
        self.source.fetch_validators().await
    }

    pub async fn resolve(&self, validator: Validator) -> Resolution {
        self.resolve_with_preserved(validator, &[]).await
    }

    /// Re-resolve a validator while preserving previously-stored
    /// `Signal::ActivePingLatency` entries so the regular scan loop doesn't
    /// erase data collected by manual `disambiguate` runs. The preserved
    /// signals are bucketed onto the **TPU** role (the active-measurement
    /// target documented in `backend/CLAUDE.md` § Phase 2). Non-active-ping
    /// entries in `prior_signals` are ignored — only `ActivePingLatency` is
    /// preserved, because every other signal is rebuilt from scratch by the
    /// per-role enrichers.
    pub async fn resolve_with_preserved(&self, validator: Validator, prior_signals: &[Signal]) -> Resolution {
        let mut by_role = self.enrichers.run_per_role(&validator).await;
        for s in prior_signals {
            if matches!(s, Signal::ActivePingLatency { .. }) {
                by_role.tpu.push(s.clone());
            }
        }
        let (location, confidence) = self.resolver.resolve_by_role(&by_role);
        Resolution {
            validator,
            location,
            confidence,
            signals: by_role.flatten(),
            resolved_at: Utc::now(),
        }
    }
}
