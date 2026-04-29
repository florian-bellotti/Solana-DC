//! Globalping-flavored adaptive narrowing. Same passes-and-radius logic as
//! the RIPE Atlas variant in `adaptive.rs`, but probes are selected by
//! `(city, country)` location queries because Globalping doesn't expose a
//! stable probe-id concept.

use std::net::IpAddr;

use validator_map_common::{Result, Signal};

use super::adaptive::{select_pass0_probes, AdaptiveResult, Pass, MAX_NARROW_RADIUS_KM};
use super::globalping::{GlobalpingClient, PingResult};
use super::probes::{Anchor, AnchorRegistry};
use crate::GlobalpingConfig;

/// Speed-of-light upper bound for one-way RTT-derived distance, in km/ms.
/// Mirrors the RIPE Atlas variant.
const KM_PER_MS_ONE_WAY: f64 = 100.0;

pub async fn globalping_adaptive_locate(
    client: &GlobalpingClient,
    registry: &AnchorRegistry,
    target: IpAddr,
    config: &GlobalpingConfig,
    probe_budget: u64,
    prior_location: Option<(f64, f64)>,
) -> Result<AdaptiveResult> {
    let mut passes: Vec<Pass> = Vec::new();
    let mut probes_used: u64 = 0;
    let mut best_rtt_so_far: Option<f64> = None;
    let mut center: Option<(f64, f64)> = None;
    let mut used_cities: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

    for pass_idx in 0..config.max_passes {
        let probes: Vec<Anchor> = if pass_idx == 0 {
            select_pass0_probes(registry, prior_location, config.probes_per_pass)
        } else {
            let Some((lat, lon)) = center else { break };
            let Some(rtt) = best_rtt_so_far else { break };
            let radius_km = (rtt * KM_PER_MS_ONE_WAY * config.narrow_safety_factor).clamp(50.0, MAX_NARROW_RADIUS_KM);
            registry.select_for_narrowing(lat, lon, radius_km, config.probes_per_pass, &used_cities).into_iter().cloned().collect()
        };

        if probes.is_empty() {
            tracing::debug!(pass = pass_idx, "no anchors selected; stopping");
            break;
        }

        let pass_cost = probes.len() as u64;
        if probes_used + pass_cost > probe_budget {
            tracing::debug!(pass = pass_idx, probes_used, pass_cost, probe_budget, "would exceed budget; stopping");
            break;
        }

        let locations: Vec<(String, String)> = probes.iter().map(|p| (p.city.clone(), p.country.clone())).collect();
        let msm_id = client.create_ping(target, &locations).await?;
        let raw = client.wait_for_results(&msm_id).await?;
        probes_used += pass_cost;

        let signals = build_signals(&probes, &raw);
        let (best_rtt, _, best_lat, best_lon) = best_in_signals(&signals);

        tracing::debug!(
            pass = pass_idx,
            probes_used,
            best_rtt_ms = ?best_rtt,
            "pass complete"
        );

        for p in &probes {
            used_cities.insert(p.city.to_lowercase());
        }

        let pass = Pass {
            probes,
            signals,
            best_rtt_ms: best_rtt,
            // Globalping has no stable probe-id; we use a synthetic 0.
            best_probe_id: best_rtt.map(|_| 0),
        };
        passes.push(pass);

        let Some(rtt) = best_rtt else { break };
        if rtt < config.min_rtt_to_stop_ms {
            break;
        }
        if let Some(prev) = best_rtt_so_far {
            if rtt >= prev * 0.95 {
                break;
            }
        }
        best_rtt_so_far = Some(rtt);
        if let (Some(lat), Some(lon)) = (best_lat, best_lon) {
            center = Some((lat, lon));
        } else {
            break;
        }
    }

    Ok(AdaptiveResult {
        passes,
        // The `credits_used` field on AdaptiveResult is RIPE-Atlas-flavored;
        // for Globalping we report the number of probe-pings consumed. The
        // caller (scanner) interprets this as "probe units" not "credits".
        credits_used: probes_used,
    })
}

/// Match Globalping's probe results back to the requested registry anchors
/// by city+country. Globalping returns probe metadata that doesn't always
/// match exactly (eg. "Sao Paulo" vs "São Paulo"), so we fall back to the
/// requested anchor's city when the response city is empty.
fn build_signals(requested: &[Anchor], results: &[PingResult]) -> Vec<Signal> {
    let mut out = Vec::with_capacity(results.len());
    for (idx, r) in results.iter().enumerate() {
        let Some(rtt) = r.rtt_ms else { continue };
        // Pair requested[i] with results[i] — Globalping returns results in
        // the same order as the locations array we sent. Probe metadata in
        // the response gives more accurate lat/lon if available.
        let requested_anchor = requested.get(idx);
        let probe_city = if r.probe_city.is_empty() {
            requested_anchor.map(|a| a.city.clone()).unwrap_or_default()
        } else {
            r.probe_city.clone()
        };
        let probe_country = if r.probe_country.is_empty() {
            requested_anchor.map(|a| a.country.clone()).unwrap_or_default()
        } else {
            r.probe_country.clone()
        };
        let probe_lat = r.probe_latitude.or_else(|| requested_anchor.map(|a| a.latitude));
        let probe_lon = r.probe_longitude.or_else(|| requested_anchor.map(|a| a.longitude));
        out.push(Signal::ActivePingLatency {
            source: "globalping".into(),
            probe_id: 0,
            probe_city: Some(probe_city),
            probe_country: Some(probe_country),
            probe_latitude: probe_lat,
            probe_longitude: probe_lon,
            rtt_ms: rtt,
        });
    }
    out
}

fn best_in_signals(signals: &[Signal]) -> (Option<f64>, Option<u64>, Option<f64>, Option<f64>) {
    signals
        .iter()
        .filter_map(|s| match s {
            Signal::ActivePingLatency {
                rtt_ms,
                probe_id,
                probe_latitude,
                probe_longitude,
                ..
            } => Some((*rtt_ms, *probe_id, *probe_latitude, *probe_longitude)),
            _ => None,
        })
        .fold((None, None, None, None), |acc, (rtt, id, lat, lon)| match acc {
            (Some(prev), _, _, _) if prev <= rtt => acc,
            _ => (Some(rtt), Some(id), lat, lon),
        })
}
