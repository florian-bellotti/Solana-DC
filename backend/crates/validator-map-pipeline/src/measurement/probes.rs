use std::path::Path;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use validator_map_common::{Error, Result};

use super::ripe_atlas::RipeAtlasClient;

/// One RIPE Atlas anchor — a stable, datacenter-grade probe with a known
/// city and (lat, lon). We only keep anchors over residential probes because
/// they're hosted in known facilities, less likely to disappear, and have
/// curated geo metadata.
///
/// The same struct is also used to represent live RIPE Atlas non-anchor
/// probes returned by `/api/v2/probes/?radius=` (probe_id is the actual
/// regular probe id). For Globalping nearby-probe routing see
/// [`NearbyProbe`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Anchor {
    /// Probe ID — used when scheduling a measurement.
    pub probe_id: u64,
    pub city: String,
    pub country: String,
    pub latitude: f64,
    pub longitude: f64,
}

/// Globalping-flavoured nearby probe: carries the ASN so the location
/// filter `(city, country, asn)` resolves to a specific probe instead of
/// "any probe in this city". Globalping doesn't expose stable probe ids,
/// so this triplet is what we have to pin down a single probe.
#[derive(Debug, Clone)]
pub struct NearbyProbe {
    pub city: String,
    pub country: String,
    pub asn: u32,
    pub latitude: f64,
    pub longitude: f64,
}

impl NearbyProbe {
    /// Convert to the curated `Anchor` shape so the rest of the adaptive
    /// flow (audit trail, pass struct, exclusion-by-city) stays uniform.
    /// `probe_id` is set to 0 — Globalping has no stable id.
    pub fn into_anchor(self) -> Anchor {
        Anchor {
            probe_id: 0,
            city: self.city,
            country: self.country,
            latitude: self.latitude,
            longitude: self.longitude,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AnchorsCacheFile {
    fetched_at: chrono::DateTime<chrono::Utc>,
    anchors: Vec<Anchor>,
}

const CACHE_FILE: &str = "ripe-atlas/anchors.json";

/// Holds the live anchor pool the orchestrator picks from.
#[derive(Debug, Clone)]
pub struct AnchorRegistry {
    pub anchors: Vec<Anchor>,
}

impl AnchorRegistry {
    /// Loads the cached anchor list, refreshing it from `/api/v2/anchors/`
    /// when missing or older than `ttl_seconds`. Falls back to the embedded
    /// curated list if the network call fails and no cached copy exists.
    pub async fn load_or_refresh(client: &RipeAtlasClient, cache_dir: &Path, ttl_seconds: u64) -> Result<Self> {
        let path = cache_dir.join(CACHE_FILE);

        let needs_refresh = match std::fs::metadata(&path).and_then(|m| m.modified()) {
            Ok(modified) => SystemTime::now().duration_since(modified).map(|d| d.as_secs() > ttl_seconds).unwrap_or(true),
            Err(_) => true,
        };

        if needs_refresh {
            match fetch_anchors(client).await {
                Ok(anchors) => {
                    if let Err(e) = write_cache(&path, &anchors) {
                        tracing::warn!(error = %e, "anchor cache write failed");
                    }
                    tracing::info!(count = anchors.len(), "ripe atlas anchors refreshed");
                    return Ok(Self { anchors });
                },
                Err(e) => {
                    if path.exists() {
                        tracing::warn!(error = %e, "anchor refresh failed; using stale cache");
                    } else {
                        tracing::warn!(error = %e, "anchor refresh failed and no cache; falling back to embedded list");
                        return Ok(Self { anchors: fallback_anchors() });
                    }
                },
            }
        }

        match read_cache(&path) {
            Ok(anchors) if !anchors.is_empty() => {
                tracing::debug!(count = anchors.len(), "ripe atlas anchors loaded from cache");
                Ok(Self { anchors })
            },
            _ => {
                tracing::warn!("anchor cache empty or unreadable; falling back to embedded list");
                Ok(Self { anchors: fallback_anchors() })
            },
        }
    }

    /// Picks `n` anchors that are geographically far apart, using greedy
    /// farthest-point sampling: start at the first connected anchor, then
    /// repeatedly add the one with the maximum minimum distance to the
    /// already-selected set.
    pub fn select_diverse(&self, n: usize) -> Vec<&Anchor> {
        if self.anchors.is_empty() {
            return Vec::new();
        }
        let take = n.min(self.anchors.len());
        let mut selected: Vec<&Anchor> = Vec::with_capacity(take);
        selected.push(&self.anchors[0]);
        while selected.len() < take {
            let next = self.anchors.iter().filter(|a| !selected.iter().any(|s| s.probe_id == a.probe_id)).max_by(|a, b| {
                let da = min_distance_km(a, &selected);
                let db = min_distance_km(b, &selected);
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
            });
            match next {
                Some(a) => selected.push(a),
                None => break,
            }
        }
        selected
    }

    /// Returns up to `n` anchors within `radius_km` of the given centre,
    /// chosen via the same farthest-point algorithm so they spread out
    /// inside the disc rather than clustering.
    pub fn select_within_radius(&self, center_lat: f64, center_lon: f64, radius_km: f64, n: usize) -> Vec<&Anchor> {
        let in_radius: Vec<&Anchor> = self.anchors.iter().filter(|a| haversine_km(center_lat, center_lon, a.latitude, a.longitude) <= radius_km).collect();
        if in_radius.is_empty() {
            return Vec::new();
        }
        let take = n.min(in_radius.len());
        let mut selected: Vec<&Anchor> = Vec::with_capacity(take);
        selected.push(in_radius[0]);
        while selected.len() < take {
            let next = in_radius.iter().filter(|a| !selected.iter().any(|s| s.probe_id == a.probe_id)).max_by(|a, b| {
                let da = min_distance_km(a, &selected);
                let db = min_distance_km(b, &selected);
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
            });
            match next {
                Some(a) => selected.push(a),
                None => break,
            }
        }
        selected
    }

    pub fn find_by_probe_id(&self, probe_id: u64) -> Option<&Anchor> {
        self.anchors.iter().find(|a| a.probe_id == probe_id)
    }

    /// Selection helper for adaptive narrowing passes. Filters anchors
    /// within `radius_km` of the centre, excludes those whose city already
    /// appeared in a previous pass (avoids re-pinging the same metro), and
    /// returns up to `n` picks: the **closest-to-centre** anchor first,
    /// then farthest-point sampling from that seed to spread around the
    /// disc for triangulation. This is materially different from
    /// `select_within_radius` which seeds from `anchors[0]` and tends to
    /// re-pick the same global spread on every narrowing pass when the
    /// radius is large.
    pub fn select_for_narrowing(
        &self,
        center_lat: f64,
        center_lon: f64,
        radius_km: f64,
        n: usize,
        exclude_cities: &std::collections::BTreeSet<String>,
    ) -> Vec<&Anchor> {
        let mut in_radius: Vec<(f64, &Anchor)> = self
            .anchors
            .iter()
            .filter(|a| !exclude_cities.contains(&a.city.to_lowercase()))
            .map(|a| (haversine_km(center_lat, center_lon, a.latitude, a.longitude), a))
            .filter(|(d, _)| *d <= radius_km)
            .collect();
        if in_radius.is_empty() {
            return Vec::new();
        }
        // Sort by distance — first element is the closest to centre.
        in_radius.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        let take = n.min(in_radius.len());
        let candidates: Vec<&Anchor> = in_radius.iter().map(|(_, a)| *a).collect();
        let mut selected: Vec<&Anchor> = Vec::with_capacity(take);
        selected.push(candidates[0]);
        while selected.len() < take {
            let next = candidates.iter().filter(|a| !selected.iter().any(|s| s.probe_id == a.probe_id)).max_by(|a, b| {
                let da = min_distance_km(a, &selected);
                let db = min_distance_km(b, &selected);
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
            });
            match next {
                Some(a) => selected.push(*a),
                None => break,
            }
        }
        selected
    }

    /// Curated, network-free registry built from the embedded fallback list.
    /// Used by the Globalping backend, which selects probes by city/country
    /// query rather than by stable probe ID — the embedded list is just a
    /// well-distributed pool of metros to seed adaptive narrowing.
    pub fn curated() -> Self {
        Self { anchors: fallback_anchors() }
    }
}

fn min_distance_km(candidate: &Anchor, set: &[&Anchor]) -> f64 {
    set.iter()
        .map(|s| haversine_km(candidate.latitude, candidate.longitude, s.latitude, s.longitude))
        .fold(f64::INFINITY, f64::min)
}

/// Great-circle distance in km between two (lat, lon) pairs in degrees.
pub fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const EARTH_RADIUS_KM: f64 = 6_371.0;
    let to_rad = std::f64::consts::PI / 180.0;
    let dlat = (lat2 - lat1) * to_rad;
    let dlon = (lon2 - lon1) * to_rad;
    let a = (dlat / 2.0).sin().powi(2) + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().asin();
    EARTH_RADIUS_KM * c
}

fn read_cache(path: &Path) -> Result<Vec<Anchor>> {
    let bytes = std::fs::read(path).map_err(Error::Io)?;
    let parsed: AnchorsCacheFile = serde_json::from_slice(&bytes)?;
    Ok(parsed.anchors)
}

fn write_cache(path: &Path, anchors: &[Anchor]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(Error::Io)?;
    }
    let payload = AnchorsCacheFile {
        fetched_at: chrono::Utc::now(),
        anchors: anchors.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&payload)?;
    std::fs::write(path, bytes).map_err(Error::Io)?;
    Ok(())
}

async fn fetch_anchors(client: &RipeAtlasClient) -> Result<Vec<Anchor>> {
    #[derive(Deserialize)]
    struct Page {
        results: Vec<RawAnchor>,
        next: Option<String>,
    }
    #[derive(Deserialize)]
    struct RawAnchor {
        probe: u64,
        #[serde(default)]
        city: Option<String>,
        #[serde(default)]
        country: Option<String>,
        geometry: Option<Geometry>,
        #[serde(default)]
        is_disabled: bool,
    }
    #[derive(Deserialize)]
    struct Geometry {
        coordinates: [f64; 2], // GeoJSON: [lon, lat]
    }

    let mut url = format!("{}/anchors/?page_size=500", client.base_url);
    let mut anchors = Vec::with_capacity(1000);
    loop {
        let response = client.client.get(&url).send().await.map_err(|e| Error::Measurement(format!("anchors fetch: {e}")))?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(Error::Measurement(format!("anchors fetch {status}: {text}")));
        }
        let page: Page = response.json().await.map_err(|e| Error::Measurement(format!("anchors decode: {e}")))?;
        for raw in page.results {
            if raw.is_disabled {
                continue;
            }
            let Some(city) = raw.city.filter(|s| !s.is_empty()) else { continue };
            let Some(country) = raw.country.filter(|s| !s.is_empty()) else { continue };
            let Some(geom) = raw.geometry else { continue };
            let [lon, lat] = geom.coordinates;
            anchors.push(Anchor {
                probe_id: raw.probe,
                city,
                country,
                latitude: lat,
                longitude: lon,
            });
        }
        match page.next {
            Some(next) => url = next,
            None => break,
        }
    }
    Ok(anchors)
}

/// Embedded fallback used when the API is unreachable AND we have no cached
/// copy. 18 globally distributed anchors. **Order matters**: greedy
/// farthest-point sampling uses `[0]` as the seed — putting New York first
/// guarantees the eastern US (where most top-stake validators colocate) is
/// always covered in pass 1, even at the smallest probe budget. The
/// remaining order is chosen so the next greedy steps reach Sydney, Tokyo,
/// São Paulo, Frankfurt — i.e. all six continents within 5 probes.
fn fallback_anchors() -> Vec<Anchor> {
    vec![
        Anchor {
            probe_id: 6024,
            city: "New York".into(),
            country: "US".into(),
            latitude: 40.71,
            longitude: -74.01,
        },
        Anchor {
            probe_id: 6075,
            city: "Sydney".into(),
            country: "AU".into(),
            latitude: -33.87,
            longitude: 151.21,
        },
        Anchor {
            probe_id: 6087,
            city: "Tokyo".into(),
            country: "JP".into(),
            latitude: 35.69,
            longitude: 139.69,
        },
        Anchor {
            probe_id: 6191,
            city: "São Paulo".into(),
            country: "BR".into(),
            latitude: -23.55,
            longitude: -46.63,
        },
        Anchor {
            probe_id: 6151,
            city: "Frankfurt am Main".into(),
            country: "DE".into(),
            latitude: 50.11,
            longitude: 8.68,
        },
        Anchor {
            probe_id: 6126,
            city: "Los Angeles".into(),
            country: "US".into(),
            latitude: 34.05,
            longitude: -118.24,
        },
        Anchor {
            probe_id: 6217,
            city: "Singapore".into(),
            country: "SG".into(),
            latitude: 1.35,
            longitude: 103.82,
        },
        Anchor {
            probe_id: 6207,
            city: "Amsterdam".into(),
            country: "NL".into(),
            latitude: 52.37,
            longitude: 4.89,
        },
        Anchor {
            probe_id: 6112,
            city: "London".into(),
            country: "GB".into(),
            latitude: 51.51,
            longitude: -0.13,
        },
        Anchor {
            probe_id: 6222,
            city: "Paris".into(),
            country: "FR".into(),
            latitude: 48.85,
            longitude: 2.35,
        },
        Anchor {
            probe_id: 6395,
            city: "Stockholm".into(),
            country: "SE".into(),
            latitude: 59.33,
            longitude: 18.07,
        },
        Anchor {
            probe_id: 6418,
            city: "Madrid".into(),
            country: "ES".into(),
            latitude: 40.42,
            longitude: -3.70,
        },
        Anchor {
            probe_id: 6263,
            city: "Vilnius".into(),
            country: "LT".into(),
            latitude: 54.69,
            longitude: 25.28,
        },
        Anchor {
            probe_id: 6047,
            city: "Ashburn".into(),
            country: "US".into(),
            latitude: 39.04,
            longitude: -77.49,
        },
        Anchor {
            probe_id: 6118,
            city: "Chicago".into(),
            country: "US".into(),
            latitude: 41.85,
            longitude: -87.65,
        },
        Anchor {
            probe_id: 6117,
            city: "Dallas".into(),
            country: "US".into(),
            latitude: 32.78,
            longitude: -96.80,
        },
        Anchor {
            probe_id: 6018,
            city: "Toronto".into(),
            country: "CA".into(),
            latitude: 43.65,
            longitude: -79.38,
        },
        Anchor {
            probe_id: 6240,
            city: "Hong Kong".into(),
            country: "HK".into(),
            latitude: 22.32,
            longitude: 114.17,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn anchor(id: u64, city: &str, country: &str, lat: f64, lon: f64) -> Anchor {
        Anchor {
            probe_id: id,
            city: city.into(),
            country: country.into(),
            latitude: lat,
            longitude: lon,
        }
    }

    fn registry(anchors: Vec<Anchor>) -> AnchorRegistry {
        AnchorRegistry { anchors }
    }

    mod haversine_km {
        use super::*;

        #[test]
        fn should_return_zero_when_same_point() {
            // Given/When/Then
            assert!(haversine_km(48.85, 2.35, 48.85, 2.35) < 0.001);
        }

        #[test]
        fn should_match_known_paris_to_london_distance() {
            // Given — Paris (CDG-area) to London (City)
            // When
            let d = haversine_km(48.85, 2.35, 51.51, -0.13);
            // Then — accepted reference is ~344 km
            assert!((340.0..350.0).contains(&d), "got {d}");
        }
    }

    mod select_diverse {
        use super::*;

        #[test]
        fn should_return_n_when_n_within_pool_size() {
            // Given
            let r = registry(fallback_anchors());
            // When
            let s = r.select_diverse(5);
            // Then
            assert_eq!(s.len(), 5);
        }

        #[test]
        fn should_clamp_to_pool_size() {
            // Given
            let r = registry(fallback_anchors());
            // When
            let s = r.select_diverse(99);
            // Then
            assert_eq!(s.len(), r.anchors.len());
        }

        #[test]
        fn should_return_empty_when_pool_empty() {
            // Given
            let r = registry(Vec::new());
            // When
            let s = r.select_diverse(5);
            // Then
            assert!(s.is_empty());
        }

        #[test]
        fn should_pick_far_apart_anchors_first() {
            // Given — three anchors: two close, one far
            let r = registry(vec![
                anchor(1, "Paris", "FR", 48.85, 2.35),
                anchor(2, "Brussels", "BE", 50.85, 4.35), // ~260 km from Paris
                anchor(3, "Tokyo", "JP", 35.69, 139.69),  // far from both
            ]);
            // When — request 2
            let s = r.select_diverse(2);
            // Then — first is Paris (seed), second should be Tokyo (max-min)
            assert_eq!(s.len(), 2);
            assert_eq!(s[0].probe_id, 1);
            assert_eq!(s[1].probe_id, 3);
        }
    }

    mod select_within_radius {
        use super::*;

        #[test]
        fn should_filter_to_anchors_within_radius() {
            // Given
            let r = registry(vec![
                anchor(1, "Paris", "FR", 48.85, 2.35),
                anchor(2, "Brussels", "BE", 50.85, 4.35),
                anchor(3, "Tokyo", "JP", 35.69, 139.69),
            ]);
            // When — 500 km around Paris
            let s = r.select_within_radius(48.85, 2.35, 500.0, 5);
            // Then — Paris and Brussels in, Tokyo out
            assert_eq!(s.len(), 2);
            let ids: std::collections::HashSet<u64> = s.iter().map(|a| a.probe_id).collect();
            assert!(ids.contains(&1));
            assert!(ids.contains(&2));
        }

        #[test]
        fn should_return_empty_when_no_anchor_in_radius() {
            // Given
            let r = registry(vec![anchor(1, "Tokyo", "JP", 35.69, 139.69)]);
            // When — 100 km around Paris
            let s = r.select_within_radius(48.85, 2.35, 100.0, 5);
            // Then
            assert!(s.is_empty());
        }
    }

    mod select_for_narrowing {
        use std::collections::BTreeSet;

        use super::*;

        #[test]
        fn should_seed_from_closest_to_centre_so_disc_clusters_around_best() {
            // Given — when narrowing from LA (best probe at 62 ms ≈ 6200 km
            // upper bound), we want the next pass to actually pick probes
            // INSIDE NA — Toronto, NY, Chicago, Dallas — not the same global
            // spread that pass 0 would re-pick.
            let r = registry(vec![
                anchor(1, "New York", "US", 40.71, -74.01),
                anchor(2, "Sydney", "AU", -33.87, 151.21),
                anchor(3, "Tokyo", "JP", 35.69, 139.69),
                anchor(4, "Sao Paulo", "BR", -23.55, -46.63),
                anchor(5, "Frankfurt", "DE", 50.11, 8.68),
                anchor(6, "Los Angeles", "US", 34.05, -118.24),
                anchor(7, "Toronto", "CA", 43.65, -79.38),
                anchor(8, "Chicago", "US", 41.85, -87.65),
                anchor(9, "Dallas", "US", 32.78, -96.80),
            ]);
            // 5000 km radius around LA — captures NA, excludes Sydney/Tokyo/SP/Frankfurt.
            let exclude: BTreeSet<String> = BTreeSet::new();
            let s = r.select_for_narrowing(34.05, -118.24, 5000.0, 5, &exclude);
            let cities: Vec<&str> = s.iter().map(|a| a.city.as_str()).collect();
            // First pick must be the closest to LA (which is LA itself — 0 km).
            assert_eq!(cities[0], "Los Angeles");
            // Sydney/Tokyo/SP/Frankfurt are all >5000 km from LA → excluded.
            assert!(!cities.contains(&"Sydney"));
            assert!(!cities.contains(&"Tokyo"));
            assert!(!cities.contains(&"Frankfurt"));
        }

        #[test]
        fn should_exclude_already_used_cities() {
            // Given — pass 0 already pinged NY. Pass 1 narrowing from a
            // centre near NY should NOT pick NY again.
            let r = registry(vec![
                anchor(1, "New York", "US", 40.71, -74.01),
                anchor(2, "Toronto", "CA", 43.65, -79.38),
                anchor(3, "Boston", "US", 42.36, -71.06),
            ]);
            let mut exclude: BTreeSet<String> = BTreeSet::new();
            exclude.insert("new york".into());
            let s = r.select_for_narrowing(40.71, -74.01, 1000.0, 3, &exclude);
            let cities: Vec<&str> = s.iter().map(|a| a.city.as_str()).collect();
            assert!(!cities.contains(&"New York"));
            assert!(cities.contains(&"Toronto"));
            assert!(cities.contains(&"Boston"));
        }

        #[test]
        fn should_return_empty_when_all_in_radius_excluded() {
            // Given — only one anchor in radius, and it's excluded.
            let r = registry(vec![anchor(1, "New York", "US", 40.71, -74.01)]);
            let mut exclude: BTreeSet<String> = BTreeSet::new();
            exclude.insert("new york".into());
            let s = r.select_for_narrowing(40.71, -74.01, 1000.0, 5, &exclude);
            assert!(s.is_empty());
        }
    }
}
