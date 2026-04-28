//! Active measurement (Phase 2). Triggered on demand via
//! `validator-map-scanner ripe-disambiguate` for validators stuck at
//! country/unknown tier. Two-stage:
//!
//! 1. `AnchorRegistry::load_or_refresh` pulls the live RIPE Atlas anchor
//!    list (~1000 anchors with curated city/lat-lon) into a disk cache.
//! 2. `adaptive_locate` runs 1–3 ping passes per validator, narrowing each
//!    pass to anchors within an RTT-derived radius of the previous best.

mod adaptive;
mod probes;
mod ripe_atlas;

pub use adaptive::*;
pub use probes::*;
pub use ripe_atlas::*;
