use std::net::IpAddr;

use validator_map_common::{Result, Signal};

use super::probes::{Anchor, AnchorRegistry};
use super::ripe_atlas::RipeAtlasClient;
use crate::RipeAtlasConfig;

/// One round of measurement: which anchors were used, what came back, and
/// the best (min-RTT) anchor among those that responded. Returned by
/// `adaptive_locate` so the scanner can audit credit usage and the resolver
/// can see all signals collected across passes.
#[derive(Debug, Clone)]
pub struct Pass {
    pub probes: Vec<Anchor>,
    pub signals: Vec<Signal>,
    pub best_rtt_ms: Option<f64>,
    pub best_probe_id: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct AdaptiveResult {
    pub passes: Vec<Pass>,
    pub credits_used: u64,
}

impl AdaptiveResult {
    /// Convenience: every signal across every pass, in order. Pass into the
    /// resolver — it picks the global minimum RTT internally.
    pub fn all_signals(&self) -> Vec<Signal> {
        self.passes.iter().flat_map(|p| p.signals.iter().cloned()).collect()
    }
}

/// Speed-of-light upper bound for one-way RTT-derived distance, in km/ms.
/// Light in fibre travels at ~⅔c. RTT covers a round-trip, so dividing by 2
/// gives the one-way; we then multiply by speed.
const KM_PER_MS_ONE_WAY: f64 = 100.0;

/// Hard cap on the narrowing radius. Without this, a pass-0 best of e.g.
/// 60 ms × 100 × 2 safety = 12000 km radius covers the whole planet, so
/// `select_for_narrowing` re-picks the same globally-spread set as pass 0
/// and the loop converges in place. Capping at 5000 km (~one continent
/// span) forces meaningful narrowing even when pass 0 found no nearby
/// probe.
pub const MAX_NARROW_RADIUS_KM: f64 = 5_000.0;
/// Credits charged per probe for a one-off ping with 3 packets. RIPE bills
/// 2 credits per packet per probe-result; our `create_one_off_ping` requests
/// 3 packets, so 6 credits per probe. (Confirmed against the live API:
/// `5 probes × 3 packets = 30 cr` reported in the schedule response.)
const PING_CREDITS_PER_PROBE: u64 = 6;

/// Iteratively narrow down a target's location: start with a globally-diverse
/// pass, then refocus around the closest probe each subsequent pass. Stops
/// when RTT drops below `min_rtt_to_stop_ms`, when no further improvement is
/// achieved, or when `max_passes` is reached.
///
/// `credit_budget` caps the total credits (10 per ping result) — any pass
/// that would push past it is skipped.
pub async fn adaptive_locate(
    client: &RipeAtlasClient,
    registry: &AnchorRegistry,
    target: IpAddr,
    config: &RipeAtlasConfig,
    credit_budget: u64,
) -> Result<AdaptiveResult> {
    let mut passes: Vec<Pass> = Vec::new();
    let mut credits_used: u64 = 0;
    let mut best_rtt_so_far: Option<f64> = None;
    let mut center: Option<(f64, f64)> = None;
    // Cities already pinged across previous passes — excluded from
    // subsequent selections so we don't waste a probe re-pinging the same
    // metro that we already have an RTT for.
    let mut used_cities: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

    for pass_idx in 0..config.max_passes {
        let probes: Vec<Anchor> = if pass_idx == 0 {
            registry.select_diverse(config.probes_per_pass).into_iter().cloned().collect()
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

        let pass_cost = probes.len() as u64 * PING_CREDITS_PER_PROBE;
        if credits_used + pass_cost > credit_budget {
            tracing::debug!(pass = pass_idx, credits_used, pass_cost, credit_budget, "would exceed budget; stopping");
            break;
        }

        let probe_ids: Vec<u64> = probes.iter().map(|p| p.probe_id).collect();
        let msm_id = client.create_one_off_ping(target, &probe_ids).await?;
        let raw = client.wait_for_results(msm_id).await?;
        credits_used += pass_cost;

        let signals = build_signals(&probes, &raw);
        let (best_rtt, best_id, best_lat, best_lon) = best_in_signals(&signals);

        tracing::debug!(
            pass = pass_idx,
            probes_used = probe_ids.len(),
            credits_used,
            best_rtt_ms = ?best_rtt,
            best_probe = ?best_id,
            "pass complete"
        );

        // Track cities used so the next pass excludes them. Use lowercase
        // to match the exclusion comparison in `select_for_narrowing`.
        for p in &probes {
            used_cities.insert(p.city.to_lowercase());
        }

        let pass = Pass {
            probes,
            signals,
            best_rtt_ms: best_rtt,
            best_probe_id: best_id,
        };
        passes.push(pass);

        let Some(rtt) = best_rtt else { break };
        if rtt < config.min_rtt_to_stop_ms {
            break;
        }
        if let Some(prev) = best_rtt_so_far {
            if rtt >= prev * 0.95 {
                // Less than 5 % improvement — refining further likely won't help.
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

    Ok(AdaptiveResult { passes, credits_used })
}

fn build_signals(probes: &[Anchor], results: &[super::ripe_atlas::PingResult]) -> Vec<Signal> {
    results
        .iter()
        .filter_map(|r| {
            let probe = probes.iter().find(|p| p.probe_id == r.probe_id)?;
            let rtt = r.rtt_ms?;
            Some(Signal::ActivePingLatency {
                source: "ripe_atlas".into(),
                probe_id: probe.probe_id,
                probe_city: Some(probe.city.clone()),
                probe_country: Some(probe.country.clone()),
                probe_latitude: Some(probe.latitude),
                probe_longitude: Some(probe.longitude),
                rtt_ms: rtt,
            })
        })
        .collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn make_anchor(id: u64) -> Anchor {
        Anchor {
            probe_id: id,
            city: format!("city-{id}"),
            country: "FR".into(),
            latitude: 48.0,
            longitude: 2.0,
        }
    }

    fn make_signal(id: u64, rtt: f64) -> Signal {
        let a = make_anchor(id);
        Signal::ActivePingLatency {
            source: "ripe_atlas".into(),
            probe_id: a.probe_id,
            probe_city: Some(a.city),
            probe_country: Some(a.country),
            probe_latitude: Some(a.latitude),
            probe_longitude: Some(a.longitude),
            rtt_ms: rtt,
        }
    }

    mod best_in_signals {
        use super::*;

        #[test]
        fn should_return_minimum_rtt_when_several_signals() {
            // Given
            let signals = vec![make_signal(1, 5.0), make_signal(2, 1.2), make_signal(3, 3.4)];
            // When
            let (rtt, id, _, _) = best_in_signals(&signals);
            // Then
            assert_eq!(id, Some(2));
            assert!((rtt.unwrap() - 1.2).abs() < 1e-9);
        }

        #[test]
        fn should_return_none_when_no_active_ping_signals() {
            // Given
            let signals = vec![Signal::Rdns {
                hostname: "x".into(),
                ip_role: None,
            }];
            // When
            let (rtt, id, _, _) = best_in_signals(&signals);
            // Then
            assert!(rtt.is_none());
            assert!(id.is_none());
        }
    }
}
