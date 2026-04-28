use validator_map_common::{Confidence, ConfidenceTier, Facility, Location, Signal, Validator};

mod country_centroids;
use country_centroids::centroid;

#[derive(Default)]
pub struct Resolver;

impl Resolver {
    pub fn new() -> Self {
        Self
    }

    pub fn resolve(&self, _validator: &Validator, signals: &[Signal]) -> (Location, Confidence) {
        let mut location = Location {
            datacenter: None,
            city: None,
            country: None,
            asn: None,
            latitude: None,
            longitude: None,
        };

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
            } => Some((city.clone(), country.clone(), *latitude, *longitude)),
            _ => None,
        });
        if let Some((city, country, lat, lon)) = geoip {
            location.city = city;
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
            Signal::Rdns { hostname } => detect_datacenter_from_hostname(hostname),
            _ => None,
        });

        let mut tier = ConfidenceTier::Unknown;
        let mut score: f32 = 0.05;

        if let Some((provider, region)) = cloud_hit {
            location.datacenter = Some(synthetic_cloud_facility(&provider, &region));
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

        // RIPE Atlas active measurement: if the smallest RTT is small enough
        // to fit inside one metro and we don't already have a city pinned by
        // a stronger signal (datacenter, single-facility), promote to City
        // tier using the closest probe's location.
        if !matches!(tier, ConfidenceTier::Datacenter) {
            if let Some(closest) = closest_ripe_probe(signals) {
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

        (location, Confidence { score, tier })
    }
}

/// Holds the smallest RTT we have for a validator alongside the probe it
/// came from — used by the resolver to promote country/unknown tier to city
/// when a probe was geographically close enough.
struct ClosestProbe<'a> {
    rtt_ms: f64,
    probe_city: &'a Option<String>,
    probe_country: &'a Option<String>,
    probe_latitude: Option<f64>,
    probe_longitude: Option<f64>,
}

fn closest_ripe_probe(signals: &[Signal]) -> Option<ClosestProbe<'_>> {
    let mut best: Option<ClosestProbe<'_>> = None;
    for s in signals {
        if let Signal::RipeAtlasLatency {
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
/// signals "not a peeringdb facility".
fn synthetic_cloud_facility(provider: &str, region: &str) -> Facility {
    Facility {
        peeringdb_id: 0,
        name: format!("{provider} {region}"),
        city: String::new(),
        country: String::new(),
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
            // Given
            let host = "static.123.45.67.89.clients.your-server.de";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert!(hint.is_some());
            assert_eq!(hint.unwrap().family, "hetzner");
        }

        #[test]
        fn should_detect_teraswitch_when_ip_dash_net() {
            // Given — Teraswitch reverse-DNS scheme
            let host = "ns5041846.ip-72-251-11.net";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert_eq!(hint.unwrap().family, "teraswitch");
        }

        #[test]
        fn should_detect_ovh_when_ip_dash_eu() {
            // Given
            let host = "ns3060158.ip-198-244-253.eu";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert_eq!(hint.unwrap().family, "ovh");
        }

        #[test]
        fn should_detect_cherry_when_cherryservers_net() {
            // Given
            let host = "ip-88-216-222-158.005.ptr.cherryservers.net";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert_eq!(hint.unwrap().family, "cherry");
        }

        #[test]
        fn should_detect_latitude_when_lsh_cloud() {
            // Given
            let host = "c-fra-001-2.lsh.cloud";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert_eq!(hint.unwrap().family, "latitude");
        }

        #[test]
        fn should_detect_webnx_and_dedicatednodes() {
            // When/Then
            assert_eq!(detect_datacenter_from_hostname("107.182.163.250.static.webnx.com").unwrap().family, "webnx");
            assert_eq!(detect_datacenter_from_hostname("hosted-by.dedicatednodes.io").unwrap().family, "dedicatednodes");
        }

        #[test]
        fn should_return_none_when_unknown_host() {
            // Given
            let host = "node.example.org";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert!(hint.is_none());
        }

        #[test]
        fn should_not_match_ip_dash_pattern_when_segments_non_numeric() {
            // Given — looks similar but has letters in IP segments
            let host = "ns1.ip-foo-bar-baz.eu";
            // When
            let hint = detect_datacenter_from_hostname(host);
            // Then
            assert!(hint.is_none());
        }
    }

    mod resolve {
        use super::*;

        #[test]
        fn should_pick_datacenter_when_cloud_range_hit() {
            // Given
            let signals = vec![Signal::CloudRange {
                provider: "AWS".into(),
                region: "us-east-1".into(),
                cidr: "1.0.0.0/8".parse::<IpNet>().unwrap(),
            }];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert!(confidence.score >= 0.85);
            assert!(location.datacenter.is_some());
            assert_eq!(location.datacenter.unwrap().name, "AWS us-east-1");
        }

        #[test]
        fn should_match_facility_when_hostname_hint_and_single_facility() {
            // Given
            let signals = vec![
                Signal::Rdns {
                    hostname: "static.123.your-server.de".into(),
                },
                Signal::PeeringdbFacility(facility("Hetzner FSN1-DC1", "Falkenstein", "DE", Some(50.5), Some(12.4))),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.city.as_deref(), Some("Falkenstein"));
            assert_eq!(location.country.as_deref(), Some("DE"));
            assert_eq!(location.latitude, Some(50.5));
            assert_eq!(location.longitude, Some(12.4));
        }

        #[test]
        fn should_stay_unknown_when_facilities_disagree_on_country() {
            // Given — hint matches no facility name, and facilities span two countries
            let signals = vec![
                Signal::Rdns {
                    hostname: "ip-1-2-3.equinix.com".into(),
                },
                Signal::PeeringdbFacility(facility("Provider FSN1", "Falkenstein", "DE", None, None)),
                Signal::PeeringdbFacility(facility("Provider HEL1", "Helsinki", "FI", None, None)),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Unknown);
            assert!(location.datacenter.is_none());
        }

        #[test]
        fn should_resolve_country_when_hostname_hint_and_facilities_share_country() {
            // Given — hint matches no facility name, but all facilities are in the same country
            let signals = vec![
                Signal::Rdns {
                    hostname: "ip-1-2-3.equinix.com".into(),
                },
                Signal::PeeringdbFacility(facility("Provider A", "Frankfurt", "DE", None, None)),
                Signal::PeeringdbFacility(facility("Provider B", "Munich", "DE", None, None)),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("DE"));
        }

        #[test]
        fn should_prefer_geoip_country_over_asn_country() {
            // Given — Iptoasn says US (registrar), GeoIP says JP (where the IP is)
            let signals = vec![
                Signal::Iptoasn(asn(20326, Some("US"))),
                Signal::GeoIpCity {
                    city: Some("Tokyo".into()),
                    country: "JP".into(),
                    latitude: Some(35.6),
                    longitude: Some(139.7),
                },
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(location.country.as_deref(), Some("JP"));
            assert_eq!(location.city.as_deref(), Some("Tokyo"));
            // GeoIP-resolved city promotes us to City tier via the fallthrough.
            assert_eq!(confidence.tier, ConfidenceTier::City);
        }

        fn ripe(probe_id: u64, city: &str, country: &str, lat: f64, lon: f64, rtt: f64) -> Signal {
            Signal::RipeAtlasLatency {
                probe_id,
                probe_city: Some(city.into()),
                probe_country: Some(country.into()),
                probe_latitude: Some(lat),
                probe_longitude: Some(lon),
                rtt_ms: rtt,
            }
        }

        #[test]
        fn should_promote_to_city_when_ripe_probe_under_3ms() {
            // Given — only ASN-derived country, plus a RIPE probe at 1.2 ms in Frankfurt.
            let signals = vec![
                Signal::Iptoasn(asn(0, Some("DE"))),
                ripe(6151, "Frankfurt am Main", "DE", 50.11, 8.68, 1.2),
                ripe(6207, "Amsterdam", "NL", 52.37, 4.89, 7.5),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then — sub-3ms wins, promotes to City
            assert_eq!(confidence.tier, ConfidenceTier::City);
            assert_eq!(location.city.as_deref(), Some("Frankfurt am Main"));
            assert_eq!(location.country.as_deref(), Some("DE"));
            assert_eq!(location.latitude, Some(50.11));
        }

        #[test]
        fn should_keep_country_tier_when_all_ripe_rtts_above_3ms() {
            // Given — closest probe is 5.5 ms (same continent, not same metro)
            let signals = vec![Signal::Iptoasn(asn(0, Some("DE"))), ripe(6151, "Frankfurt am Main", "DE", 50.11, 8.68, 5.5)];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then — too far for city promotion; stays Country (already had country from iptoasn)
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert!(location.city.is_none());
        }

        #[test]
        fn should_not_overwrite_city_with_ripe_when_geoip_already_known() {
            // Given — GeoIP already pinned Berlin; a RIPE hit in Frankfurt should not overwrite.
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("Berlin".into()),
                    country: "DE".into(),
                    latitude: Some(52.52),
                    longitude: Some(13.40),
                },
                ripe(6151, "Frankfurt am Main", "DE", 50.11, 8.68, 0.8),
            ];
            // When
            let (location, _) = Resolver::new().resolve(&validator(), &signals);
            // Then — Berlin stays
            assert_eq!(location.city.as_deref(), Some("Berlin"));
        }

        #[test]
        fn should_resolve_datacenter_when_single_facility_no_hostname_hint() {
            // Given — no rDNS, single PeeringDB facility for the ASN.
            let signals = vec![
                Signal::Iptoasn(asn(16125, Some("LT"))),
                Signal::PeeringdbFacility(facility("Cherry Servers Vilnius", "Vilnius", "LT", Some(54.7), Some(25.3))),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.city.as_deref(), Some("Vilnius"));
            assert_eq!(location.country.as_deref(), Some("LT"));
        }

        #[test]
        fn should_prefer_datacenter_coords_over_geoip() {
            // Given — single facility resolves to datacenter; its coords override GeoIP's
            let signals = vec![
                Signal::GeoIpCity {
                    city: Some("New York".into()),
                    country: "US".into(),
                    latitude: Some(40.7),
                    longitude: Some(-74.0),
                },
                Signal::PeeringdbFacility(facility("Equinix CH2", "Chicago", "US", Some(41.85), Some(-87.65))),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Datacenter);
            assert_eq!(location.latitude, Some(41.85));
            assert_eq!(location.longitude, Some(-87.65));
            assert_eq!(location.city.as_deref(), Some("Chicago"));
        }

        #[test]
        fn should_fall_back_to_country_when_hostname_hint_matches_no_facility() {
            // Given — hostname identifies OVH but the ASN's facilities span many
            // countries, so neither facility-match nor pick_facility_country
            // narrows. Without the fallthrough we'd stay Unknown despite knowing
            // the country from iptoasn.
            let signals = vec![
                Signal::Rdns {
                    hostname: "ns3060158.ip-198-244-253.eu".into(),
                },
                Signal::Iptoasn(asn(16276, Some("FR"))),
                Signal::PeeringdbFacility(facility("Equinix FR5", "Pantin", "FR", None, None)),
                Signal::PeeringdbFacility(facility("Equinix LD8", "London", "GB", None, None)),
            ];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("FR"));
        }

        #[test]
        fn should_fall_back_to_country_centroid_when_only_country_known() {
            // Given — only ASN-derived country
            let signals = vec![Signal::Iptoasn(asn(16276, Some("FR")))];
            // When
            let (location, confidence) = Resolver::new().resolve(&validator(), &signals);
            // Then
            assert_eq!(confidence.tier, ConfidenceTier::Country);
            assert_eq!(location.country.as_deref(), Some("FR"));
            assert!(location.latitude.is_some());
            assert!(location.longitude.is_some());
        }
    }
}
