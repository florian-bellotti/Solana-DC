use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::Arc;

use async_trait::async_trait;
use futures::future::join_all;
use validator_map_common::{IpRole, Result, Signal, Validator};

use crate::Configuration;

mod cloud_ranges;
pub use cloud_ranges::*;

mod disk_cache;
pub use disk_cache::*;

mod geoip;
pub use geoip::*;

mod iptoasn;
pub use iptoasn::*;

mod peeringdb;
pub use peeringdb::*;

mod rdap;
pub use rdap::*;

mod rdns;
pub use rdns::*;

#[async_trait]
pub trait Enricher: Send + Sync {
    fn name(&self) -> &'static str;
    async fn enrich(&self, ip: IpAddr) -> Vec<Signal>;
}

pub struct Enrichers {
    primary: Vec<Arc<dyn Enricher>>,
    peeringdb: Option<Arc<PeeringdbEnricher>>,
}

/// Per-role enrichment output. Distinct gossip / TPU / RPC IPs are enriched
/// independently so the resolver can detect split deployments (gossip in
/// AWS Ashburn, TPU in NYC colo) and prefer the TPU IP for the primary
/// location — that's the one HFT colocation decisions hinge on.
///
/// `flatten()` produces a deduped union of all signals, intended for storage
/// in `signals_json`. Per-role buckets keep the original `ip_role` tags so
/// downstream consumers can still tell which IP each signal came from.
#[derive(Debug, Default)]
pub struct EnrichmentByRole {
    pub gossip: Vec<Signal>,
    pub tpu: Vec<Signal>,
    pub rpc: Vec<Signal>,
}

impl EnrichmentByRole {
    /// Returns signals for the given role (empty if that role's IP wasn't set).
    pub fn for_role(&self, role: IpRole) -> &[Signal] {
        match role {
            IpRole::Gossip => &self.gossip,
            IpRole::Tpu => &self.tpu,
            IpRole::Rpc => &self.rpc,
        }
    }

    /// Flatten to a single Vec<Signal> for storage. ASN-based signals (Rdap,
    /// Iptoasn, GeoIpAsn, PeeringdbFacility) are deduped by ASN number /
    /// peeringdb_id; per-IP signals (Rdns, CloudRange, GeoIpCity) are kept
    /// once per (role, payload) so the audit trail remains complete.
    pub fn flatten(&self) -> Vec<Signal> {
        let mut out: Vec<Signal> = Vec::new();
        let mut seen_asn: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
        let mut seen_facility: std::collections::BTreeSet<u64> = std::collections::BTreeSet::new();

        for s in self.gossip.iter().chain(self.tpu.iter()).chain(self.rpc.iter()) {
            // Dedup ASN signals — same ASN looked up from gossip and tpu would otherwise duplicate.
            if let Some(asn) = s.as_asn() {
                if !seen_asn.insert(asn.number) {
                    continue;
                }
            }
            if let Signal::PeeringdbFacility(f) = s {
                if !seen_facility.insert(f.peeringdb_id) {
                    continue;
                }
            }
            out.push(s.clone());
        }
        out
    }
}

impl Enrichers {
    pub async fn load(config: &Configuration) -> Result<Self> {
        let cache = DiskCache::new(config.cache_dir.clone())?;

        let mut primary: Vec<Arc<dyn Enricher>> = Vec::new();
        primary.push(Arc::new(RdnsEnricher::new()));
        primary.push(Arc::new(CloudRangesEnricher::load(&config.cache_dir)?));

        match IptoasnEnricher::load(&config.cache_dir).await {
            Ok(e) => primary.push(Arc::new(e)),
            Err(e) => tracing::warn!(error = %e, "iptoasn disabled"),
        }

        match GeoIpEnricher::load(&config.geoip) {
            Ok(g) => primary.push(Arc::new(g)),
            Err(e) => tracing::warn!(error = %e, "geoip disabled (mmdb files missing or invalid)"),
        }

        primary.push(Arc::new(RdapEnricher::new(&config.rdap, cache.clone())?));

        let peeringdb = Some(Arc::new(PeeringdbEnricher::new(&config.peeringdb, cache)?));

        Ok(Self { primary, peeringdb })
    }

    /// Enriches a single IP using all primary enrichers in parallel, plus a
    /// follow-up PeeringDB pass keyed on the surfaced ASNs. Signals are
    /// returned untagged — callers attach `ip_role` if relevant.
    async fn enrich_ip(&self, ip: IpAddr) -> Vec<Signal> {
        let primary_futures = self.primary.iter().map(|e| {
            let e = Arc::clone(e);
            async move { e.enrich(ip).await }
        });
        let mut signals: Vec<Signal> = join_all(primary_futures).await.into_iter().flatten().collect();

        if let Some(pdb) = &self.peeringdb {
            let asns: std::collections::BTreeSet<u32> = signals.iter().filter_map(Signal::as_asn).map(|asn| asn.number).filter(|n| *n != 0).collect();
            let extras = join_all(asns.into_iter().map(|asn| pdb.lookup_asn(asn))).await;
            signals.extend(extras.into_iter().flatten());
        }

        signals
    }

    /// Backwards-compatible single-IP entry point. Kept for the
    /// `ripe-disambiguate` / `globalping-disambiguate` re-resolve paths,
    /// which only operate on whichever IP they pinged.
    pub async fn run(&self, validator: &Validator) -> Vec<Signal> {
        let by_role = self.run_per_role(validator).await;
        by_role.flatten()
    }

    /// Runs enrichment over each unique gossip / TPU / RPC IP in parallel,
    /// tagging the role-bearing signals (rDNS, CloudRange, GeoIpCity) with
    /// the source role. ASN-derived signals don't carry a role since the
    /// lookup is identical across IPs of the same ASN.
    pub async fn run_per_role(&self, validator: &Validator) -> EnrichmentByRole {
        // Group roles by IP so we don't enrich the same IP twice when gossip
        // and TPU share an address (the common case for vanilla deployments).
        let mut roles_by_ip: BTreeMap<IpAddr, Vec<IpRole>> = BTreeMap::new();
        if let Some(ip) = validator.gossip {
            roles_by_ip.entry(ip).or_default().push(IpRole::Gossip);
        }
        if let Some(ip) = validator.tpu {
            roles_by_ip.entry(ip).or_default().push(IpRole::Tpu);
        }
        if let Some(ip) = validator.rpc {
            roles_by_ip.entry(ip).or_default().push(IpRole::Rpc);
        }

        let futures = roles_by_ip.into_iter().map(|(ip, roles)| async move {
            let signals = self.enrich_ip(ip).await;
            (roles, signals)
        });

        let mut out = EnrichmentByRole::default();
        for (roles, signals) in join_all(futures).await {
            for role in roles {
                let bucket = match role {
                    IpRole::Gossip => &mut out.gossip,
                    IpRole::Tpu => &mut out.tpu,
                    IpRole::Rpc => &mut out.rpc,
                };
                bucket.extend(signals.iter().cloned().map(|s| s.with_ip_role(role)));
            }
        }
        out
    }
}
