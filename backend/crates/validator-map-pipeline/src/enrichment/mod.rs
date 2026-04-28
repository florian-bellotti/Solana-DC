use std::net::IpAddr;
use std::sync::Arc;

use async_trait::async_trait;
use futures::future::join_all;
use validator_map_common::{Result, Signal, Validator};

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

    pub async fn run(&self, validator: &Validator) -> Vec<Signal> {
        let Some(ip) = validator.gossip.or(validator.tpu).or(validator.rpc) else {
            return Vec::new();
        };

        let primary_futures = self.primary.iter().map(|e| {
            let e = Arc::clone(e);
            async move { e.enrich(ip).await }
        });
        let mut signals: Vec<Signal> = join_all(primary_futures).await.into_iter().flatten().collect();

        // PeeringDB depends on ASNs surfaced by the primary phase, so it runs in a second wave.
        if let Some(pdb) = &self.peeringdb {
            let asns: std::collections::BTreeSet<u32> = signals.iter().filter_map(Signal::as_asn).map(|asn| asn.number).filter(|n| *n != 0).collect();

            let extras = join_all(asns.into_iter().map(|asn| pdb.lookup_asn(asn))).await;
            signals.extend(extras.into_iter().flatten());
        }

        signals
    }
}
