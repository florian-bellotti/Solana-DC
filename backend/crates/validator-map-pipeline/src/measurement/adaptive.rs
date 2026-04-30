use std::net::IpAddr;

use validator_map_common::{Result, Signal};

use super::probes::{Anchor, AnchorRegistry};
use super::ripe_atlas::RipeAtlasClient;
use crate::RipeAtlasConfig;

/// Validator location prior fed into pass 0 of adaptive narrowing. Carries
/// both the coordinates and a tier-derived search radius: city/datacenter
/// priors stay tight (~100 km) so all five pass-0 probes land in the same
/// metro and at least one almost-certainly responds, while country/unknown
/// priors widen out (~3000 km) so under-anchored regions aren't skipped.
#[derive(Debug, Clone, Copy)]
pub struct PriorLocation {
    pub lat: f64,
    pub lon: f64,
    pub radius_km: f64,
}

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
pub const KM_PER_MS_ONE_WAY: f64 = 100.0;

/// Hard cap on the narrowing radius. Without this, a pass-0 best of e.g.
/// 60 ms × 100 × 2 safety = 12000 km radius covers the whole planet, so
/// `select_for_narrowing` re-picks the same globally-spread set as pass 0
/// and the loop converges in place. Capping at 5000 km (~one continent
/// span) forces meaningful narrowing even when pass 0 found no nearby
/// probe.
pub const MAX_NARROW_RADIUS_KM: f64 = 5_000.0;
/// Default pass-0 search radius for **country-tier** priors. Wide enough
/// to catch a country-tier prior that might be off by a thousand kilometres
/// (the lat/lon comes from a country centroid); tight enough to avoid the
/// global-spread default that loses validators in under-anchored regions
/// (Africa, parts of South America) when no anchor lands in their hemisphere.
pub const PRIOR_RADIUS_COUNTRY_KM: f64 = 3_000.0;
/// Pass-0 radius for **city / datacenter-tier** priors. The MaxMind / RDAP
/// city is already pinpoint-accurate; we want every pass-0 probe in the
/// same metro so the closest in-DC probe almost always responds. 100 km
/// covers Frankfurt + Offenbach + Mainz + Wiesbaden, etc.
pub const PRIOR_RADIUS_CITY_KM: f64 = 100.0;
/// RIPE Atlas packets per one-off ping. Hard-coded — RIPE charges per packet
/// and the schedule heuristics in this module assume this exact value.
/// Globalping is independent and configurable via `GlobalpingConfig::packets`.
pub const RIPE_PACKETS_PER_PING: u8 = 3;
/// Credits charged per probe for a one-off ping. RIPE bills 2 credits per
/// packet per probe-result; with `RIPE_PACKETS_PER_PING = 3` that's 6.
/// (Confirmed against the live API: `5 probes × 3 packets = 30 cr` reported
/// in the schedule response.)
pub const PING_CREDITS_PER_PROBE: u64 = 2 * RIPE_PACKETS_PER_PING as u64;

/// Iteratively narrow down a target's location: start with a globally-diverse
/// pass (or a prior-biased pass if `prior_location` is supplied), then refocus
/// around the closest probe each subsequent pass. Stops when RTT drops below
/// `min_rtt_to_stop_ms`, when no further improvement is achieved, or when
/// `max_passes` is reached.
///
/// `prior_location` is the validator's already-known `(lat, lon)` from passive
/// enrichment. When supplied, pass 0 selects probes within
/// `PRIOR_INITIAL_RADIUS_KM` of that point — the algorithm never wastes pass 0
/// on a hemisphere away from the validator. Falls back to globally-diverse
/// sampling when the prior is missing or the radius is empty of anchors.
///
/// `credit_budget` caps the total credits (10 per ping result) — any pass
/// that would push past it is skipped.
pub async fn adaptive_locate(
    client: &RipeAtlasClient,
    registry: &AnchorRegistry,
    target: IpAddr,
    config: &RipeAtlasConfig,
    credit_budget: u64,
    prior: Option<PriorLocation>,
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
            // For city/datacenter-tier priors (small radius), reach into
            // the broader probe pool via /api/v2/probes/?radius= — the
            // ~12k regular probes blow past the ~1.2k anchor list and
            // typically include a probe within a few km of the validator.
            // Fall back to anchor selection if the network call fails or
            // returns nothing (offline, exotic regions).
            match prior {
                Some(p) if p.radius_km <= PRIOR_RADIUS_CITY_KM * 2.0 => {
                    match client.find_nearby_probes(p.lat, p.lon, p.radius_km, config.probes_per_pass).await {
                        Ok(nearby) if !nearby.is_empty() => nearby,
                        Ok(_) => {
                            tracing::debug!("nearby-probe lookup empty; falling back to anchor pool");
                            select_pass0_probes(registry, prior, config.probes_per_pass)
                        },
                        Err(e) => {
                            tracing::warn!(error = %e, "nearby-probe lookup failed; falling back to anchor pool");
                            select_pass0_probes(registry, prior, config.probes_per_pass)
                        },
                    }
                },
                _ => select_pass0_probes(registry, prior, config.probes_per_pass),
            }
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

/// Picks the probes for pass 0. With a known prior, sorts by distance to the
/// prior + farthest-point sampling within `prior.radius_km`; without (or
/// when the prior radius is empty of anchors — extreme ocean / pole
/// scenarios), falls back to the globally-diverse default.
pub fn select_pass0_probes(registry: &AnchorRegistry, prior: Option<PriorLocation>, n: usize) -> Vec<Anchor> {
    if let Some(p) = prior {
        let near = registry.select_for_narrowing(p.lat, p.lon, p.radius_km, n, &std::collections::BTreeSet::new());
        if !near.is_empty() {
            return near.into_iter().cloned().collect();
        }
    }
    registry.select_diverse(n).into_iter().cloned().collect()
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

/// Returns the lowest-RTT `ActivePingLatency` signal in the list as
/// `(rtt_ms, probe_id, lat, lon)`. Used by both adaptive backends to pick
/// the next pass's centre. All-`None` when no active-ping signals are
/// present.
pub fn best_in_signals(signals: &[Signal]) -> (Option<f64>, Option<u64>, Option<f64>, Option<f64>) {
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

    mod select_pass0_probes {
        use super::*;

        fn anchor_at(id: u64, city: &str, lat: f64, lon: f64) -> Anchor {
            Anchor {
                probe_id: id,
                city: city.into(),
                country: "X".into(),
                latitude: lat,
                longitude: lon,
            }
        }

        #[test]
        fn should_pick_probes_near_prior_when_supplied() {
            // Given — the registry is order-biased toward the northern
            // hemisphere (anchors[0] is in NY), but the validator's prior
            // is Pretoria. Without the prior fix, `select_diverse` seeded
            // from NY would return the global spread and miss Africa
            // entirely. With the prior, pass 0 should grab probes near
            // Pretoria first.
            let registry = AnchorRegistry {
                anchors: vec![
                    anchor_at(1, "New York", 40.71, -74.01),
                    anchor_at(2, "Sydney", -33.87, 151.21),
                    anchor_at(3, "Tokyo", 35.69, 139.69),
                    anchor_at(4, "Sao Paulo", -23.55, -46.63),
                    anchor_at(5, "Frankfurt", 50.11, 8.68),
                    anchor_at(6, "Johannesburg", -26.20, 28.04),
                    anchor_at(7, "Cape Town", -33.92, 18.42),
                    anchor_at(8, "Nairobi", -1.29, 36.82),
                ],
            };
            // When — pass 0 with prior at Pretoria.
            let probes = select_pass0_probes(
                &registry,
                Some(PriorLocation {
                    lat: -25.7570,
                    lon: 28.1443,
                    radius_km: PRIOR_RADIUS_COUNTRY_KM,
                }),
                3,
            );
            let cities: Vec<&str> = probes.iter().map(|a| a.city.as_str()).collect();
            // Then — Johannesburg (~70 km from Pretoria) must be first.
            // Cape Town (~1 250 km) and Nairobi (~3 000 km) are within the
            // 3 000 km radius and should also make the cut. NY/Sydney/Tokyo
            // are all >7 000 km from Pretoria → excluded.
            assert_eq!(cities[0], "Johannesburg");
            assert!(cities.contains(&"Johannesburg"));
            assert!(!cities.contains(&"New York"));
            assert!(!cities.contains(&"Sydney"));
            assert!(!cities.contains(&"Tokyo"));
        }

        #[test]
        fn should_fall_back_to_diverse_when_prior_radius_empty() {
            // Given — only northern-hemisphere anchors, prior at the South
            // Pole. Nothing is within 3 000 km. We mustn't return empty —
            // a globally-diverse fallback is better than skipping the
            // validator.
            let registry = AnchorRegistry {
                anchors: vec![
                    anchor_at(1, "New York", 40.71, -74.01),
                    anchor_at(2, "Frankfurt", 50.11, 8.68),
                    anchor_at(3, "Tokyo", 35.69, 139.69),
                ],
            };
            let probes = select_pass0_probes(
                &registry,
                Some(PriorLocation {
                    lat: -89.0,
                    lon: 0.0,
                    radius_km: PRIOR_RADIUS_COUNTRY_KM,
                }),
                3,
            );
            assert_eq!(probes.len(), 3);
        }

        #[test]
        fn should_pick_only_local_probes_when_city_radius() {
            // Given — a registry with one anchor right at the prior plus
            // distant ones. With city-tier radius (100 km), only the local
            // anchor should be picked; the remote ones must not slip in even
            // though `n=3` is requested. The pass 0 probe count is therefore
            // bounded by what is actually inside the small disc.
            let registry = AnchorRegistry {
                anchors: vec![
                    anchor_at(1, "Frankfurt", 50.11, 8.68),
                    anchor_at(2, "Paris", 48.85, 2.35), // ~480 km from FR
                    anchor_at(3, "London", 51.51, -0.13),
                ],
            };
            let probes = select_pass0_probes(
                &registry,
                Some(PriorLocation {
                    lat: 50.121,
                    lon: 8.747,
                    radius_km: PRIOR_RADIUS_CITY_KM,
                }),
                3,
            );
            assert_eq!(probes.len(), 1);
            assert_eq!(probes[0].city, "Frankfurt");
        }

        #[test]
        fn should_use_diverse_default_when_no_prior() {
            // Given — no prior; algorithm reverts to legacy
            // globally-diverse sampling (seeded from anchors[0]).
            let registry = AnchorRegistry {
                anchors: vec![anchor_at(1, "New York", 40.71, -74.01), anchor_at(2, "Sydney", -33.87, 151.21)],
            };
            let probes = select_pass0_probes(&registry, None, 2);
            assert_eq!(probes[0].city, "New York");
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
