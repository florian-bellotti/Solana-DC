use validator_map_common::{Confidence, ConfidenceTier, Facility, Location, Signal, SplitDeployment, Validator};

mod city_centroids;
mod country_centroids;
use city_centroids::nearest_city;
use country_centroids::centroid;

use crate::enrichment::EnrichmentByRole;

#[derive(Default)]
pub struct Resolver;

impl Resolver {
    pub fn new() -> Self {
        Self
    }

    /// Single-IP resolve. Used by the disambiguate paths that re-resolve
    /// a stored validator after appending fresh `ActivePingLatency` signals
    /// — those flows don't have per-role buckets to begin with.
    pub fn resolve(&self, _validator: &Validator, signals: &[Signal]) -> (Location, Confidence) {
        let resolved = resolve_single(signals);
        (resolved.location, resolved.confidence)
    }

    /// Per-role resolve: enriches each (gossip / TPU / RPC) IP independently,
    /// picks the **TPU**-derived location as primary (gossip is the fallback),
    /// and surfaces a `SplitDeployment` record when roles diverge across
    /// cities. For HFT this matters because the TPU IP is the colocation
    /// target — a validator with gossip on AWS Ashburn but TPU in NYC should
    /// be reported as NYC.
    pub fn resolve_by_role(&self, _validator: &Validator, by_role: &EnrichmentByRole) -> (Location, Confidence) {
        let g = if by_role.gossip.is_empty() {
            None
        } else {
            Some(resolve_single(&by_role.gossip))
        };
        let t = if by_role.tpu.is_empty() { None } else { Some(resolve_single(&by_role.tpu)) };
        let r = if by_role.rpc.is_empty() { None } else { Some(resolve_single(&by_role.rpc)) };

        // Primary: prefer TPU (HFT-relevant) > gossip > rpc.
        let primary = t.clone().or_else(|| g.clone()).or_else(|| r.clone()).unwrap_or_else(|| Resolved {
            location: empty_location(),
            confidence: Confidence {
                score: 0.05,
                tier: ConfidenceTier::Unknown,
            },
        });

        let mut location = primary.location;
        let confidence = primary.confidence;

        if let Some(split) = build_split(g.as_ref(), t.as_ref(), r.as_ref()) {
            location.split_deployment = Some(split);
        }

        (location, confidence)
    }
}

#[derive(Debug, Clone)]
struct Resolved {
    location: Location,
    confidence: Confidence,
}

fn empty_location() -> Location {
    Location {
        datacenter: None,
        city: None,
        country: None,
        asn: None,
        latitude: None,
        longitude: None,
        split_deployment: None,
    }
}

/// Returns Some(SplitDeployment) when at least two of the three role
/// resolutions disagree on the city. We tolerate (a) all three agreeing,
/// (b) some roles missing entirely, and (c) one role at city-tier and
/// another at country-tier as long as the country matches.
fn build_split(g: Option<&Resolved>, t: Option<&Resolved>, r: Option<&Resolved>) -> Option<SplitDeployment> {
    let cities: Vec<&str> = [g, t, r].into_iter().flatten().filter_map(|res| res.location.city.as_deref()).collect();
    let mut distinct: Vec<&str> = Vec::new();
    for c in &cities {
        if !distinct.iter().any(|d| d.eq_ignore_ascii_case(c)) {
            distinct.push(c);
        }
    }
    if distinct.len() < 2 {
        return None;
    }
    Some(SplitDeployment {
        gossip_city: g.and_then(|res| res.location.city.clone()),
        gossip_country: g.and_then(|res| res.location.country.clone()),
        tpu_city: t.and_then(|res| res.location.city.clone()),
        tpu_country: t.and_then(|res| res.location.country.clone()),
        rpc_city: r.and_then(|res| res.location.city.clone()),
        rpc_country: r.and_then(|res| res.location.country.clone()),
    })
}

fn resolve_single(signals: &[Signal]) -> Resolved {
    let mut location = empty_location();

    for s in signals {
        if let Some(asn) = s.as_asn() {
            location.asn = Some(asn.clone());
            break;
        }
    }

    // GeoIP wins over the ASN's registrar country. The IP is physically
    // wherever GeoIP places it; an ASN's country is just where the org
    // is registered (Teraswitch and RETN host globally from a single ASN).
    let geoip = signals.iter().find_map(|s| match s {
        Signal::GeoIpCity {
            city,
            country,
            latitude,
            longitude,
            ..
        } => Some((city.clone(), country.clone(), *latitude, *longitude)),
        _ => None,
    });
    if let Some((city, country, lat, lon)) = geoip {
        // Fix #2: when MaxMind has precise lat/lon but no city name (block
        // is registered to a country / region without a specific city in
        // their table), reverse-geocode to the nearest known metro within
        // 75 km. Keeps the city tier alive for IPs that geographic
        // databases place imprecisely.
        let resolved_city = match (city, &lat, &lon) {
            (Some(c), _, _) => Some(c),
            (None, Some(la), Some(lo)) => nearest_city(*la, *lo, Some(country.as_str()), 75.0).map(|(name, _)| name.to_string()),
            _ => None,
        };
        location.city = resolved_city;
        if !country.is_empty() {
            location.country = Some(country);
        }
        location.latitude = lat;
        location.longitude = lon;
    }

    if location.country.is_none() {
        if let Some(asn) = location.asn.as_ref() {
            location.country.clone_from(&asn.country);
        }
    }

    let cloud_hit = signals.iter().find_map(|s| match s {
        Signal::CloudRange { provider, region, .. } => Some((provider.clone(), region.clone())),
        _ => None,
    });
    let facilities: Vec<&Facility> = signals
        .iter()
        .filter_map(|s| match s {
            Signal::PeeringdbFacility(f) => Some(f),
            _ => None,
        })
        .collect();
    let hostname_dc = signals.iter().find_map(|s| match s {
        Signal::Rdns { hostname, .. } => detect_datacenter_from_hostname(hostname),
        _ => None,
    });

    let mut tier = ConfidenceTier::Unknown;
    let mut score: f32 = 0.05;

    if let Some((provider, region)) = cloud_hit {
        // Use the already-resolved Location city/country so the synthetic
        // cloud-range Facility carries readable geography (was empty
        // strings, which produced "AWS us-west-2 ," top-facility rows).
        location.datacenter = Some(synthetic_cloud_facility(
            &provider,
            &region,
            location.city.as_deref().unwrap_or(""),
            location.country.as_deref().unwrap_or(""),
        ));
        tier = ConfidenceTier::Datacenter;
        score = 0.9;
    } else if let Some(hint) = hostname_dc.as_ref() {
        let matched = facilities.iter().find(|f| hint.matches_facility(f));
        if let Some(f) = matched {
            location.datacenter = Some((*f).clone());
            location.city = Some(f.city.clone());
            location.country = Some(f.country.clone());
            tier = ConfidenceTier::Datacenter;
            score = 0.85;
        } else if facilities.len() == 1 {
            location.datacenter = Some(facilities[0].clone());
            location.city = Some(facilities[0].city.clone());
            location.country = Some(facilities[0].country.clone());
            tier = ConfidenceTier::Datacenter;
            score = 0.8;
        } else if let Some(country) = pick_facility_country(&facilities) {
            location.country = Some(country);
            tier = ConfidenceTier::Country;
            score = 0.45;
        }
    } else if facilities.len() == 1 {
        // Single facility wins over the IP-derived country (sub-leased
        // blocks routinely geolocate wrong).
        let f = facilities[0];
        location.datacenter = Some(f.clone());
        location.city = Some(f.city.clone());
        location.country = Some(f.country.clone());
        tier = ConfidenceTier::Datacenter;
        score = 0.8;
    }

    // Active ping (RIPE Atlas / Globalping). Three roles:
    //
    // 1. **Override** GeoIP city when active ping disagrees materially. If
    //    the closest probe at <3 ms is >500 km from where GeoIP placed us,
    //    GeoIP is lying (Galaxy Digital's "London" IP block actually pings
    //    at 1.2 ms from NYC). Trust the active measurement.
    //
    // 2. **Fill in** city when no signal had pinned one. (Was the original
    //    use case — country/unknown → city promotion.)
    //
    // 3. **Refine** lat/lon via weighted-centroid trilateration when 3+
    //    probes responded, instead of snapping to the closest probe alone.
    if !matches!(tier, ConfidenceTier::Datacenter) {
        let closest = closest_active_probe(signals);

        if let Some(closest) = &closest {
            // Case 1: active ping disagrees with GeoIP — override.
            //
            // Trust an active probe at <3 ms RTT in a city different from
            // GeoIP's claim, **but only when the cities are far apart**.
            // Newark / New York are 16 km, same metro for HFT, so a NY
            // probe shouldn't displace a Newark GeoIP pin (that flipped
            // DRpbCBMx away from "165 Halsey, Newark"). Threshold at
            // 200 km cleanly catches inter-metro errors (Amsterdam vs
            // Frankfurt = 360 km, London vs NYC = 5570 km) without
            // false-firing on metro-area variants.
            let same_city_or_near = match (
                &location.city,
                closest.probe_city,
                location.latitude,
                location.longitude,
                closest.probe_latitude,
                closest.probe_longitude,
            ) {
                (Some(have), Some(probe), _, _, _, _) if cities_match(have, probe) => true,
                (_, _, Some(la), Some(lo), Some(pla), Some(plo)) => haversine_km(la, lo, pla, plo) <= 200.0,
                _ => false,
            };
            if closest.rtt_ms < 3.0 && location.city.is_some() && !same_city_or_near {
                tracing::debug!(
                    old_city = ?location.city,
                    new_city = ?closest.probe_city,
                    rtt_ms = closest.rtt_ms,
                    "active ping override: GeoIP city was wrong"
                );
                location.city = closest.probe_city.clone();
                if let Some(c) = &closest.probe_country {
                    location.country = Some(c.clone());
                }
                location.latitude = closest.probe_latitude;
                location.longitude = closest.probe_longitude;
                tier = ConfidenceTier::City;
                score = 0.7; // higher than plain GeoIP-city — measurement-confirmed
            }
            // Case 2: fill in when no city yet.
            if location.city.is_none() && closest.rtt_ms < 3.0 {
                location.city = closest.probe_city.clone();
                if let Some(c) = &closest.probe_country {
                    location.country = Some(c.clone());
                }
                location.latitude = closest.probe_latitude;
                location.longitude = closest.probe_longitude;
                tier = ConfidenceTier::City;
                score = 0.65;
            } else if location.country.is_none() && closest.rtt_ms < 10.0 {
                if let Some(c) = &closest.probe_country {
                    location.country = Some(c.clone());
                    tier = ConfidenceTier::Country;
                    score = 0.4;
                }
            }
        }

        // Case 3: refine lat/lon via weighted centroid when we have ≥3
        // probes within a tight RTT window. Only applies once we're at
        // City tier — if the resolver picked a datacenter we keep that
        // facility's coords. Skipped when active ping wasn't the source
        // of the city (we don't want to drift a GeoIP-pinned point).
        if matches!(tier, ConfidenceTier::City) {
            if let Some((cen_lat, cen_lon)) = weighted_active_centroid(signals, 25.0) {
                location.latitude = Some(cen_lat);
                location.longitude = Some(cen_lon);
            }
        }

        let _ = closest; // keep variable in scope without unused warning
    }

    // Fallback: if nothing above raised the tier, fall back to whatever
    // we know from GeoIP/ASN. This catches the case where hostname_dc is
    // Some but the ASN has many facilities across countries — without
    // this, those validators stayed Unknown.
    if tier == ConfidenceTier::Unknown {
        if location.city.is_some() {
            tier = ConfidenceTier::City;
            score = 0.55;
        } else if location.country.is_some() {
            tier = ConfidenceTier::Country;
            score = 0.3;
        }
    }

    // Precision improvement: if we landed at City tier and the ASN has
    // **exactly one** PeeringDB facility in that city, promote to
    // Datacenter — we know the city, the ASN, and there's only one
    // candidate facility in town.
    if matches!(tier, ConfidenceTier::City) {
        if let Some(city_name) = location.city.as_deref() {
            let in_city: Vec<&Facility> = facilities.iter().filter(|f| f.city.eq_ignore_ascii_case(city_name)).copied().collect();
            if in_city.len() == 1 {
                let f = in_city[0];
                location.datacenter = Some(f.clone());
                location.country = Some(f.country.clone());
                tier = ConfidenceTier::Datacenter;
                score = score.max(0.75);
            }
        }
    }

    // Coordinates: if a datacenter is set with explicit coords, prefer those over GeoIP.
    if let Some(dc) = &location.datacenter {
        if let (Some(lat), Some(lon)) = (dc.latitude, dc.longitude) {
            location.latitude = Some(lat);
            location.longitude = Some(lon);
        }
    }

    // Country-only fallback: drop the country centroid in so the marker can render.
    if location.latitude.is_none() || location.longitude.is_none() {
        if let Some(country) = location.country.as_deref() {
            if let Some((lon, lat)) = centroid(country) {
                location.latitude = Some(lat);
                location.longitude = Some(lon);
            }
        }
    }

    Resolved {
        location,
        confidence: Confidence { score, tier },
    }
}

/// Holds the smallest RTT we have for a validator alongside the probe it
/// came from — used by the resolver to promote country/unknown tier to city
/// when a probe was geographically close enough. Source-agnostic
/// (RIPE Atlas / Globalping both produce ActivePingLatency signals).
struct ClosestProbe<'a> {
    rtt_ms: f64,
    probe_city: &'a Option<String>,
    probe_country: &'a Option<String>,
    probe_latitude: Option<f64>,
    probe_longitude: Option<f64>,
}

/// Great-circle distance in km. Used to decide whether an active-ping
/// override has actually moved meaningfully — Newark / NYC at 16 km is
/// the same metro for HFT and shouldn't displace each other.
fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R: f64 = 6_371.0;
    let to_rad = std::f64::consts::PI / 180.0;
    let dlat = (lat2 - lat1) * to_rad;
    let dlon = (lon2 - lon1) * to_rad;
    let a = (dlat / 2.0).sin().powi(2) + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    2.0 * R * a.sqrt().asin()
}

/// Loose-equality check for city names. Tolerates "Frankfurt am Main" vs
/// "Frankfurt", "São Paulo" vs "Sao Paulo", "New York City" vs "New York"
/// — Globalping and MaxMind don't always use the same form. Returns true
/// when one is a prefix of the other (case-insensitive, ASCII-folded).
fn cities_match(a: &str, b: &str) -> bool {
    let na = normalize_city(a);
    let nb = normalize_city(b);
    if na.is_empty() || nb.is_empty() {
        return false;
    }
    na == nb || na.starts_with(&nb) || nb.starts_with(&na)
}

fn normalize_city(s: &str) -> String {
    s.chars()
        .filter_map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => Some('a'),
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' => Some('a'),
            'è' | 'é' | 'ê' | 'ë' => Some('e'),
            'È' | 'É' | 'Ê' | 'Ë' => Some('e'),
            'ì' | 'í' | 'î' | 'ï' => Some('i'),
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => Some('o'),
            'ù' | 'ú' | 'û' | 'ü' => Some('u'),
            c if c.is_ascii_alphanumeric() => Some(c.to_ascii_lowercase()),
            _ => None, // strip spaces/punct so "São Paulo" == "Sao Paulo"
        })
        .collect()
}

/// RTT²-weighted centroid of active-ping probes whose RTT is within
/// `rtt_window_ms` of the minimum. Excluding far probes prevents a global
/// pass-1 spread of "Singapore: 250 ms, NY: 1.5 ms" from dragging the
/// centroid off the actual location. Returns None when fewer than 3
/// probes pass the filter.
fn weighted_active_centroid(signals: &[Signal], rtt_window_ms: f64) -> Option<(f64, f64)> {
    let mut points: Vec<(f64, f64, f64)> = Vec::new(); // (lat, lon, rtt)
    for s in signals {
        if let Signal::ActivePingLatency {
            rtt_ms,
            probe_latitude: Some(lat),
            probe_longitude: Some(lon),
            ..
        } = s
        {
            points.push((*lat, *lon, *rtt_ms));
        }
    }
    if points.len() < 3 {
        return None;
    }
    let min_rtt = points.iter().map(|(_, _, r)| *r).fold(f64::INFINITY, f64::min);
    let cutoff = min_rtt + rtt_window_ms;
    let close: Vec<&(f64, f64, f64)> = points.iter().filter(|(_, _, r)| *r <= cutoff).collect();
    if close.len() < 3 {
        return None;
    }
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut sw = 0.0;
    for (lat, lon, rtt) in &close {
        let w = 1.0 / rtt.max(0.5).powi(2);
        sx += lat * w;
        sy += lon * w;
        sw += w;
    }
    if sw <= 0.0 {
        None
    } else {
        Some((sx / sw, sy / sw))
    }
}

fn closest_active_probe(signals: &[Signal]) -> Option<ClosestProbe<'_>> {
    let mut best: Option<ClosestProbe<'_>> = None;
    for s in signals {
        if let Signal::ActivePingLatency {
            probe_city,
            probe_country,
            probe_latitude,
            probe_longitude,
            rtt_ms,
            ..
        } = s
        {
            let candidate = ClosestProbe {
                rtt_ms: *rtt_ms,
                probe_city,
                probe_country,
                probe_latitude: *probe_latitude,
                probe_longitude: *probe_longitude,
            };
            best = Some(match best {
                Some(b) if b.rtt_ms <= candidate.rtt_ms => b,
                _ => candidate,
            });
        }
    }
    best
}

/// If every facility for an ASN sits in the same country, return that country.
/// Otherwise None — too ambiguous to assert.
fn pick_facility_country(facilities: &[&Facility]) -> Option<String> {
    let first = facilities.first()?.country.clone();
    if facilities.iter().all(|f| f.country == first) {
        Some(first)
    } else {
        None
    }
}

/// Returns a synthetic Facility describing a cloud region. peeringdb_id=0
/// signals "not a peeringdb facility". `city` / `country` come from the
/// already-resolved `Location` so a downstream consumer iterating only on
/// `location.datacenter` still sees correct geography (e.g. AWS us-west-2
/// + Boardman, US rather than the previous empty strings).
fn synthetic_cloud_facility(provider: &str, region: &str, city: &str, country: &str) -> Facility {
    Facility {
        peeringdb_id: 0,
        name: format!("{provider} {region}"),
        city: city.to_string(),
        country: country.to_string(),
        latitude: None,
        longitude: None,
    }
}

#[derive(Debug, Clone)]
pub struct DatacenterHint {
    pub family: &'static str,
    pub city_keyword: Option<&'static str>,
}

impl DatacenterHint {
    fn matches_facility(&self, f: &Facility) -> bool {
        let name_lc = f.name.to_lowercase();
        let city_lc = f.city.to_lowercase();
        let family_match = name_lc.contains(self.family);
        let city_match = self.city_keyword.is_none_or(|c| city_lc.contains(c) || name_lc.contains(c));
        family_match && city_match
    }
}

/// Heuristic mapping from rDNS hostname → DC family (and optional city
/// keyword). Patterns are matched in order; first hit wins.
///
/// In practice most providers expose only the IP-as-subdomain (`ip-N-N-N.tld`,
/// `static.IP.host.tld`) without a city code, so this rarely promotes a
/// validator past country tier on its own. The value is feeding `family` to
/// the PeeringDB facility matcher in cases where the ASN has a single
/// facility, or when a future signal narrows further.
pub fn detect_datacenter_from_hostname(hostname: &str) -> Option<DatacenterHint> {
    let h = hostname.to_lowercase();

    if h.contains("equinix") {
        return Some(DatacenterHint {
            family: "equinix",
            city_keyword: None,
        });
    }
    if h.contains("hetzner") || h.ends_with(".your-server.de") || h.ends_with(".hetzner.com") {
        return Some(DatacenterHint {
            family: "hetzner",
            city_keyword: None,
        });
    }
    if h.contains(".ovh.") || h.contains("ovh.net") || h.contains("ovh.ca") || matches_ip_dash_pattern(&h, "eu") {
        return Some(DatacenterHint {
            family: "ovh",
            city_keyword: None,
        });
    }
    if h.contains("teraswitch") || matches_ip_dash_pattern(&h, "net") {
        return Some(DatacenterHint {
            family: "teraswitch",
            city_keyword: None,
        });
    }
    if h.contains("latitude.sh") || h.ends_with(".lsh.cloud") {
        return Some(DatacenterHint {
            family: "latitude",
            city_keyword: None,
        });
    }
    if h.contains(".edgevana.") || h.ends_with(".edgevana.io") || h.ends_with(".edgevana.net") {
        return Some(DatacenterHint {
            family: "edgevana",
            city_keyword: None,
        });
    }
    if h.ends_with(".cherryservers.net") || h.contains(".cherryservers.") {
        return Some(DatacenterHint {
            family: "cherry",
            city_keyword: None,
        });
    }
    if h.ends_with(".webnx.com") || h.contains(".static.webnx.com") {
        return Some(DatacenterHint {
            family: "webnx",
            city_keyword: None,
        });
    }
    if h.contains("dedicatednodes.io") {
        return Some(DatacenterHint {
            family: "dedicatednodes",
            city_keyword: None,
        });
    }
    None
}

/// Matches the `*.ip-N-N-N.<tld>` reverse-DNS scheme used by OVH (`.eu`) and
/// Teraswitch (`.net`). Returns true when there's a sub-label of the form
/// `ip-<digits>-<digits>-<digits>` immediately preceding the requested TLD.
fn matches_ip_dash_pattern(host: &str, tld: &str) -> bool {
    let suffix = format!(".{tld}");
    let Some(stripped) = host.strip_suffix(&suffix) else { return false };
    // The label just before the TLD should be "ip-N-N-N".
    let label = stripped.rsplit('.').next().unwrap_or(stripped);
    let Some(rest) = label.strip_prefix("ip-") else { return false };
    let parts: Vec<&str> = rest.split('-').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use ipnet::IpNet;
    use validator_map_common::Asn;

    use super::*;

    fn validator() -> Validator {
        Validator {
            pubkey: "p".into(),
            stake_lamports: 1,
            delinquent: false,
            gossip: None,
            tpu: None,
            rpc: None,
            version: None,
        }
    }

    fn asn(number: u32, country: Option<&str>) -> Asn {
        Asn {
            number,
            org: format!("ORG{number}"),
            country: country.map(|c| c.into()),
            cidr: None,
        }
    }

    fn facility(name: &str, city: &str, country: &str, lat: Option<f64>, lon: Option<f64>) -> Facility {
        Facility {
            peeringdb_id: 1,
            name: name.into(),
            city: city.into(),
            country: country.into(),
            latitude: lat,
            longitude: lon,
        }
    }

    mod detect_datacenter_from_hostname {
        use super::*;

        #[test]
        fn should_detect_hetzner_when_your_server_de() {
            let host = "static.123.45.67.89.clients.your-server.de";
            let hint = detect_datacenter_from_hostname(host);
            assert!(hint.is_some());
            assert_eq!(hint.unwrap().family, "hetzner");
        }

        #[test]
        fn should_detect_teraswitch_when_ip_dash_net() {
            let host = "ns5041846.ip-72-251-11.net";
            let hint = detect_datacenter_from_hostname(host);
            assert_eq!(hint.unwrap().family, "teraswitch");
        }

        #[test]
        fn should_detect_ovh_when_ip_dash_eu() {
            let host = "ns3060158.ip-198-244-253.eu";
            let hint = detect_datacenter_from_hostname(host);
            assert_eq!(hint.unwrap().family, "ovh");
        }

        #[test]
        fn should_detect_cherry_when_cherryservers_net() {
            let host = "ip-88-216-222-158.005.ptr.cherryservers.net";
            let hint = detect_datacenter_from_hostname(host);
            assert_eq!(hint.unwrap().family, "cherry");
        }

        #[test]
        fn should_detect_latitude_when_lsh_cloud() {
            let host = "c-fra-001-2.lsh.cloud";
            let hint = detect_datacenter_from_hostname(host);
            assert_eq!(hint.unwrap().family, "latitude");
        }

        #[test]
        fn should_detect_webnx_and_dedicatednodes() {
            assert_eq!(detect_datacenter_from_hostname("107.182.163.250.static.webnx.com").unwrap().family, "webnx");
            assert_eq!(detect_datacenter_from_hostname("hosted-by.dedicatednodes.io").unwrap().family, "dedicatednodes");
        }

        #[test]
        fn should_return_none_when_unknown_host() {
            let host = "node.example.org";
            let hint = detect_datacenter_from_hostname(host);
            assert!(hint.is_none());
        }

        #[test]
        fn should_not_match_ip_dash_pattern_when_segments_non_numeric() {
            let host = "ns1.ip-foo-bar-baz.eu";
            let hint = detect_datacenter_from_hostname(host);
            assert!(hint.is_none());
        }
    }

    mod resolve {
        use super::*;

        #[test]
        fn should_pick_datacenter_when_cloud_range_hit() {
            let signals = vec![Signal::CloudRange {
                provider: "AWS".into(),
                region: "us-east-1".into(),
                cidr: "1.0.0.0/8".parse::<IpNet>().unwrap(),
                ip_role: None,
            }];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert!(confidence.score >= 0.85);
            assert!(location.datacenter.is_some());
            assert_eq!(location.datacenter.unwrap().name, "AWS us-east-1");
        }

        #[test]
        fn should_match_facility_when_hostname_hint_and_single_facility() {
            let signals = vec![
                Signal::Rdns {
                    hostname: "static.123.your-server.de".into(),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Hetzner FSN1-DC1", "Falkenstein", "DE", Some(50.5), Some(12.4))),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.city.as_deref(), Some("Falkenstein"));
            assert_eq!(location.country.as_deref(), Some("DE"));
            assert_eq!(location.latitude, Some(50.5));
            assert_eq!(location.longitude, Some(12.4));
        }

        #[test]
        fn should_stay_unknown_when_facilities_disagree_on_country() {
            let signals = vec![
                Signal::Rdns {
                    hostname: "ip-1-2-3.equinix.com".into(),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Provider FSN1", "Falkenstein", "DE", None, None)),
                Signal::PeeringdbFacility(facility("Provider HEL1", "Helsinki", "FI", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Unknown);
            assert!(location.datacenter.is_none());
        }

        #[test]
        fn should_resolve_country_when_hostname_hint_and_facilities_share_country() {
            let signals = vec![
                Signal::Rdns {
                    hostname: "ip-1-2-3.equinix.com".into(),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Provider A", "Frankfurt", "DE", None, None)),
                Signal::PeeringdbFacility(facility("Provider B", "Munich", "DE", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("DE"));
        }

        #[test]
        fn should_prefer_geoip_country_over_asn_country() {
            let signals = vec![
                Signal::Iptoasn(asn(20326, Some("US"))),
                Signal::GeoIpCity {
                    city: Some("Tokyo".into()),
                    country: "JP".into(),
                    latitude: Some(35.6),
                    longitude: Some(139.7),
                    ip_role: None,
                },
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.country.as_deref(), Some("JP"));
            assert_eq!(location.city.as_deref(), Some("Tokyo"));
            assert_eq!(confidence.tier, ConfidenceTier::City);
        }

        #[test]
        fn should_promote_to_city_when_geoip_has_lat_lon_but_null_city() {
            // Fix #2: GeoIP returned city=None but precise lat/lon at Toronto.
            // Reverse-geocoding to nearest known metro within 75 km should
            // pull us up to City tier.
            let signals = vec![
                Signal::Iptoasn(asn(16276, Some("FR"))),
                Signal::GeoIpCity {
                    city: None,
                    country: "CA".into(),
                    latitude: Some(43.6319),
                    longitude: Some(-79.3716),
                    ip_role: None,
                },
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::City);
            assert_eq!(location.city.as_deref(), Some("Toronto"));
            assert_eq!(location.country.as_deref(), Some("CA"));
        }

        #[test]
        fn should_stay_country_when_geoip_lat_lon_far_from_any_known_city() {
            let signals = vec![Signal::GeoIpCity {
                city: None,
                country: "GL".into(), // Greenland
                latitude: Some(72.0),
                longitude: Some(-40.0),
                ip_role: None,
            }];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert!(location.city.is_none());
        }

        fn active_ping(probe_id: u64, city: &str, country: &str, lat: f64, lon: f64, rtt: f64) -> Signal {
            Signal::ActivePingLatency {
                source: "ripe_atlas".into(),
                probe_id,
                probe_city: Some(city.into()),
                probe_country: Some(country.into()),
                probe_latitude: Some(lat),
                probe_longitude: Some(lon),
                rtt_ms: rtt,
            }
        }

        #[test]
        fn should_promote_to_city_when_active_probe_under_3ms() {
            let signals = vec![
                Signal::Iptoasn(asn(0, Some("DE"))),
                active_ping(6151, "Frankfurt am Main", "DE", 50.11, 8.68, 1.2),
                active_ping(6207, "Amsterdam", "NL", 52.37, 4.89, 7.5),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::City);
            assert_eq!(location.city.as_deref(), Some("Frankfurt am Main"));
            assert_eq!(location.country.as_deref(), Some("DE"));
            assert_eq!(location.latitude, Some(50.11));
        }

        #[test]
        fn should_keep_country_tier_when_all_active_rtts_above_3ms() {
            let signals = vec![
                Signal::Iptoasn(asn(0, Some("DE"))),
                active_ping(6151, "Frankfurt am Main", "DE", 50.11, 8.68, 5.5),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert!(location.city.is_none());
        }

        #[test]
        fn should_not_overwrite_city_with_active_probe_when_same_metro() {
            // GeoIP and active ping both say Berlin → no override needed,
            // GeoIP's choice stays.
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Berlin".into()),
                    country: "DE".into(),
                    latitude: Some(52.52),
                    longitude: Some(13.40),
                    ip_role: None,
                },
                active_ping(6555, "Berlin", "DE", 52.52, 13.40, 0.9),
            ];
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.city.as_deref(), Some("Berlin"));
        }

        #[test]
        fn should_override_geoip_city_when_active_probe_in_different_city_under_3ms() {
            // GeoIP claims Amsterdam but the only fast probe is Frankfurt
            // (the JupmVLmA case from the audit). Even though they're
            // both in NL/DE western EU, the city names differ — override.
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Amsterdam".into()),
                    country: "NL".into(),
                    latitude: Some(52.37),
                    longitude: Some(4.89),
                    ip_role: None,
                },
                active_ping(6151, "Frankfurt", "DE", 50.11, 8.68, 0.78),
            ];
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.city.as_deref(), Some("Frankfurt"));
            assert_eq!(location.country.as_deref(), Some("DE"));
        }

        #[test]
        fn should_not_override_newark_with_new_york_when_same_metro() {
            // 16 km apart — no override (DRpbCBMx case where active-ping
            // returned a NY probe but GeoIP/PeeringDB had pinned Newark).
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Newark".into()),
                    country: "US".into(),
                    latitude: Some(40.7265),
                    longitude: Some(-74.1782),
                    ip_role: None,
                },
                active_ping(6024, "New York", "US", 40.7128, -74.0060, 1.69),
            ];
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.city.as_deref(), Some("Newark"), "Newark should survive a same-metro NY probe");
        }

        #[test]
        fn should_treat_frankfurt_am_main_and_frankfurt_as_same_city() {
            // Don't override "Frankfurt am Main" with "Frankfurt" — same metro.
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Frankfurt am Main".into()),
                    country: "DE".into(),
                    latitude: Some(50.11),
                    longitude: Some(8.68),
                    ip_role: None,
                },
                active_ping(6151, "Frankfurt", "DE", 50.11, 8.68, 0.78),
            ];
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.city.as_deref(), Some("Frankfurt am Main"));
        }

        #[test]
        fn should_override_geoip_city_when_active_probe_far_and_fast() {
            // GeoIP claims London (51.50, -0.13) but active ping shows the
            // server is 1.2 ms from NYC (40.71, -74.01) — ~5500 km away.
            // GeoIP is wrong; trust the measurement. (JD549Hsb / 9eGrDohd
            // case from the top-10 audit.)
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("London".into()),
                    country: "GB".into(),
                    latitude: Some(51.50),
                    longitude: Some(-0.13),
                    ip_role: None,
                },
                active_ping(6024, "New York", "US", 40.71, -74.01, 1.2),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(location.city.as_deref(), Some("New York"));
            assert_eq!(location.country.as_deref(), Some("US"));
            assert!(confidence.score >= 0.65);
        }

        #[test]
        fn should_use_weighted_centroid_when_three_probes_close() {
            // Three probes within 25 ms of each other — centroid sits
            // between them rather than snapping to the closest one.
            let signals = vec![
                active_ping(1, "Toronto", "CA", 43.65, -79.38, 1.0),
                active_ping(2, "New York", "US", 40.71, -74.01, 16.0),
                active_ping(3, "Atlanta", "US", 33.75, -84.39, 25.0),
            ];
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            // Closest probe is Toronto (1ms). Lat/lon should be near
            // Toronto but slightly pulled south by NY/Atlanta — so latitude
            // should be just under 43.65.
            assert!(location.latitude.unwrap() < 43.65);
            assert!(location.latitude.unwrap() > 40.0);
        }

        #[test]
        fn should_promote_drpbcbmx_tpu_to_datacenter_via_165_halsey_newark() {
            // Repro of the DRpbCBMx top-3 validator's TPU role: TeraSwitch
            // ASN with 50+ facilities globally, but only ONE in Newark
            // (165 Halsey Meet-Me Room). GeoIP places the TPU IP in Newark.
            // Should promote to datacenter via the PeeringDB-in-city
            // intersection. The full scan currently leaves it at city
            // tier — find out why.
            let signals = vec![
                Signal::Iptoasn(asn(20326, Some("US"))),
                Signal::GeoIpCity {
                    city: Some("Newark".into()),
                    country: "US".into(),
                    latitude: Some(40.7265),
                    longitude: Some(-74.1782),
                    ip_role: Some(validator_map_common::IpRole::Tpu),
                },
                Signal::PeeringdbFacility(facility("Equinix DC1-DC15,DC21-DC22 - Ashburn", "Ashburn", "US", None, None)),
                Signal::PeeringdbFacility(facility("Equinix SV1/SV5/SV10 - Silicon Valley, San Jose", "San Jose", "US", None, None)),
                Signal::PeeringdbFacility(facility("Equinix MI1 - Miami, NOTA", "Miami", "US", None, None)),
                Signal::PeeringdbFacility(facility("NIKHEF Amsterdam", "Amsterdam", "NL", None, None)),
                Signal::PeeringdbFacility(facility("Equinix FR5 - Frankfurt, KleyerStrasse", "Frankfurt", "DE", None, None)),
                Signal::PeeringdbFacility(facility("Digital Realty Amsterdam AMS17", "Amsterdam", "NL", None, None)),
                Signal::PeeringdbFacility(facility("Digital Realty Seattle SEA10", "Seattle", "US", None, None)),
                Signal::PeeringdbFacility(facility("165 Halsey Meet-Me Room", "Newark", "US", None, None)),
                Signal::PeeringdbFacility(facility("CoreSite - Los Angeles (LA2)", "Los Angeles", "US", None, None)),
                Signal::PeeringdbFacility(facility("Equinix LD4 - London, Slough", "Slough", "GB", None, None)),
                Signal::PeeringdbFacility(facility("Equinix TY2 - Tokyo", "Tokyo", "JP", None, None)),
                Signal::PeeringdbFacility(facility("QTS Piscataway (PNJ1)", "Piscataway", "US", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter, "should promote via single Newark facility");
            assert_eq!(location.datacenter.as_ref().unwrap().name, "165 Halsey Meet-Me Room");
            assert_eq!(location.city.as_deref(), Some("Newark"));
        }

        #[test]
        fn should_promote_to_datacenter_when_single_peeringdb_in_resolved_city() {
            // GeoIP gives Tokyo. ASN has 3 facilities total but only
            // 1 in Tokyo — that's the datacenter.
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Tokyo".into()),
                    country: "JP".into(),
                    latitude: Some(35.68),
                    longitude: Some(139.69),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Equinix TY7", "Tokyo", "JP", Some(35.6), Some(139.7))),
                Signal::PeeringdbFacility(facility("Equinix LA1", "Los Angeles", "US", None, None)),
                Signal::PeeringdbFacility(facility("Equinix FR5", "Frankfurt", "DE", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.datacenter.unwrap().name, "Equinix TY7");
        }

        #[test]
        fn should_not_promote_to_datacenter_when_multiple_peeringdb_in_resolved_city() {
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Tokyo".into()),
                    country: "JP".into(),
                    latitude: Some(35.68),
                    longitude: Some(139.69),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Equinix TY2", "Tokyo", "JP", None, None)),
                Signal::PeeringdbFacility(facility("Equinix TY7", "Tokyo", "JP", None, None)),
                Signal::PeeringdbFacility(facility("Equinix TY10", "Tokyo", "JP", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Multiple Tokyo facilities — can't disambiguate, stay at City.
            assert_eq!(confidence.tier, ConfidenceTier::City);
            assert!(location.datacenter.is_none());
        }

        #[test]
        fn should_resolve_datacenter_when_single_facility_no_hostname_hint() {
            let signals = vec![
                Signal::Iptoasn(asn(16125, Some("LT"))),
                Signal::PeeringdbFacility(facility("Cherry Servers Vilnius", "Vilnius", "LT", Some(54.7), Some(25.3))),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.city.as_deref(), Some("Vilnius"));
            assert_eq!(location.country.as_deref(), Some("LT"));
        }

        #[test]
        fn should_prefer_datacenter_coords_over_geoip() {
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("New York".into()),
                    country: "US".into(),
                    latitude: Some(40.7),
                    longitude: Some(-74.0),
                    ip_role: None,
                },
                Signal::PeeringdbFacility(facility("Equinix CH2", "Chicago", "US", Some(41.85), Some(-87.65))),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.latitude, Some(41.85));
            assert_eq!(location.longitude, Some(-87.65));
            assert_eq!(location.city.as_deref(), Some("Chicago"));
        }

        #[test]
        fn should_fall_back_to_country_when_hostname_hint_matches_no_facility() {
            let signals = vec![
                Signal::Rdns {
                    hostname: "ns3060158.ip-198-244-253.eu".into(),
                    ip_role: None,
                },
                Signal::Iptoasn(asn(16276, Some("FR"))),
                Signal::PeeringdbFacility(facility("Equinix FR5", "Pantin", "FR", None, None)),
                Signal::PeeringdbFacility(facility("Equinix LD8", "London", "GB", None, None)),
            ];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("FR"));
        }

        #[test]
        fn should_fall_back_to_country_centroid_when_only_country_known() {
            let signals = vec![Signal::Iptoasn(asn(16276, Some("FR")))];
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("FR"));
            assert!(location.latitude.is_some());
            assert!(location.longitude.is_some());
        }
    }

    mod resolve_by_role {
        use validator_map_common::IpRole;

        use super::*;

        fn role_signals(role: IpRole, city: &str, country: &str, lat: f64, lon: f64) -> Vec<Signal> {
            vec![Signal::GeoIpCity {
                city: Some(city.into()),
                country: country.into(),
                latitude: Some(lat),
                longitude: Some(lon),
                ip_role: Some(role),
            }]
        }

        #[test]
        fn should_prefer_tpu_location_over_gossip_when_both_resolve() {
            // Gossip resolves to Ashburn; TPU resolves to NYC. Primary should be NYC.
            let by_role = EnrichmentByRole {
                gossip: role_signals(IpRole::Gossip, "Ashburn", "US", 39.04, -77.49),
                tpu: role_signals(IpRole::Tpu, "New York", "US", 40.71, -74.01),
                rpc: Vec::new(),
            };
            let (location, _) = Resolver::new().resolve_by_role(&validator(), &by_role);
            assert_eq!(location.city.as_deref(), Some("New York"));
            assert!(location.split_deployment.is_some());
            let split = location.split_deployment.unwrap();
            assert_eq!(split.gossip_city.as_deref(), Some("Ashburn"));
            assert_eq!(split.tpu_city.as_deref(), Some("New York"));
        }

        #[test]
        fn should_not_set_split_when_gossip_and_tpu_agree() {
            let by_role = EnrichmentByRole {
                gossip: role_signals(IpRole::Gossip, "Tokyo", "JP", 35.68, 139.69),
                tpu: role_signals(IpRole::Tpu, "Tokyo", "JP", 35.68, 139.69),
                rpc: Vec::new(),
            };
            let (location, _) = Resolver::new().resolve_by_role(&validator(), &by_role);
            assert_eq!(location.city.as_deref(), Some("Tokyo"));
            assert!(location.split_deployment.is_none());
        }

        #[test]
        fn should_promote_drpbcbmx_via_resolve_by_role() {
            // Same as the resolve_single test but goes through resolve_by_role
            // — the path actually used by --once scans. Reproduces what should
            // happen for DRpbCBMx when its TPU bucket carries the TeraSwitch
            // PeeringDB facilities.
            let by_role = EnrichmentByRole {
                gossip: vec![
                    Signal::CloudRange {
                        provider: "AWS".into(),
                        region: "us-east-1".into(),
                        cidr: "67.202.0.0/18".parse::<ipnet::IpNet>().unwrap(),
                        ip_role: Some(IpRole::Gossip),
                    },
                    Signal::Iptoasn(asn(14618, Some("US"))),
                    Signal::GeoIpCity {
                        city: Some("Ashburn".into()),
                        country: "US".into(),
                        latitude: Some(39.0469),
                        longitude: Some(-77.4903),
                        ip_role: Some(IpRole::Gossip),
                    },
                ],
                tpu: vec![
                    Signal::Iptoasn(asn(20326, Some("US"))),
                    Signal::GeoIpCity {
                        city: Some("Newark".into()),
                        country: "US".into(),
                        latitude: Some(40.7265),
                        longitude: Some(-74.1782),
                        ip_role: Some(IpRole::Tpu),
                    },
                    Signal::PeeringdbFacility(facility("165 Halsey Meet-Me Room", "Newark", "US", None, None)),
                    Signal::PeeringdbFacility(facility("Equinix TY2 - Tokyo", "Tokyo", "JP", None, None)),
                    Signal::PeeringdbFacility(facility("Equinix DC1 - Ashburn", "Ashburn", "US", None, None)),
                ],
                rpc: Vec::new(),
            };
            let (location, confidence) = Resolver::new().resolve_by_role(&validator(), &by_role);
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.datacenter.as_ref().unwrap().name, "165 Halsey Meet-Me Room");
            assert_eq!(location.city.as_deref(), Some("Newark"));
            // Split: gossip in Ashburn vs TPU in Newark
            assert!(location.split_deployment.is_some());
        }

        #[test]
        fn should_fall_back_to_gossip_when_no_tpu() {
            let by_role = EnrichmentByRole {
                gossip: role_signals(IpRole::Gossip, "Frankfurt", "DE", 50.11, 8.68),
                tpu: Vec::new(),
                rpc: Vec::new(),
            };
            let (location, _) = Resolver::new().resolve_by_role(&validator(), &by_role);
            assert_eq!(location.city.as_deref(), Some("Frankfurt"));
            assert!(location.split_deployment.is_none());
        }
    }
}
