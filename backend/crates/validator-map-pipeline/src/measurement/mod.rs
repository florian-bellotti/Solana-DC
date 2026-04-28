//! Active measurement (Phase 2). Today the only stage is RIPE Atlas ping
//! disambiguation, triggered on demand via `validator-map-scanner
//! ripe-disambiguate` for validators stuck at country/unknown tier.

mod ripe_atlas;
pub use ripe_atlas::*;
