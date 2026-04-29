//! Active measurement (Phase 2). Triggered on demand via
//! `validator-map-scanner disambiguate --backend ripe-atlas|globalping` for
//! validators stuck at country/unknown tier. Two backends with the same
//! adaptive narrowing flow:
//!
//! - **RIPE Atlas**: probe selection by stable probe IDs (`AnchorRegistry`
//!   refreshed from `/api/v2/anchors/`).
//! - **Globalping**: probe selection by location query (`{magic: city+country}`).
//!   We reuse the same `AnchorRegistry` as a curated city list — Globalping
//!   picks an actually-online probe in that metro at request time.

mod adaptive;
mod adaptive_globalping;
mod globalping;
mod probes;
mod ripe_atlas;

pub use adaptive::*;
pub use adaptive_globalping::*;
pub use globalping::GlobalpingClient;
pub use probes::*;
pub use ripe_atlas::*;
