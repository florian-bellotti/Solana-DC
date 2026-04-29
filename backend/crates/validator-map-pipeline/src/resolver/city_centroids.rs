//! Reverse-geocode helper: GeoIP sometimes returns precise lat/lon with a
//! null city name (the IP block is registered to a region but not to a
//! specific city in MaxMind's table). Snapping to the nearest known metro
//! within ~75 km lets us still resolve at City tier instead of falling
//! back to Country.
//!
//! The list covers the top global metros where Solana validators
//! concentrate — heavy on US/EU/East Asia. Extend as ground-truth
//! evidence accumulates.

/// (city name, country ISO-2, lat, lon)
const CITIES: &[(&str, &str, f64, f64)] = &[
    // North America
    ("New York", "US", 40.7128, -74.0060),
    ("Newark", "US", 40.7357, -74.1724),
    ("Secaucus", "US", 40.7895, -74.0565),
    ("Ashburn", "US", 39.0438, -77.4874),
    ("Reston", "US", 38.9586, -77.3570),
    ("Boston", "US", 42.3601, -71.0589),
    ("Atlanta", "US", 33.7490, -84.3880),
    ("Miami", "US", 25.7617, -80.1918),
    ("Chicago", "US", 41.8781, -87.6298),
    ("Dallas", "US", 32.7767, -96.7970),
    ("Houston", "US", 29.7604, -95.3698),
    ("Denver", "US", 39.7392, -104.9903),
    ("Phoenix", "US", 33.4484, -112.0740),
    ("Salt Lake City", "US", 40.7608, -111.8910),
    ("Seattle", "US", 47.6062, -122.3321),
    ("Portland", "US", 45.5152, -122.6784),
    ("San Francisco", "US", 37.7749, -122.4194),
    ("San Jose", "US", 37.3382, -121.8863),
    ("Los Angeles", "US", 34.0522, -118.2437),
    ("Las Vegas", "US", 36.1699, -115.1398),
    ("Toronto", "CA", 43.6532, -79.3832),
    ("Montreal", "CA", 45.5017, -73.5673),
    ("Vancouver", "CA", 49.2827, -123.1207),
    ("Calgary", "CA", 51.0447, -114.0719),
    // Europe
    ("London", "GB", 51.5074, -0.1278),
    ("Manchester", "GB", 53.4808, -2.2426),
    ("Dublin", "IE", 53.3498, -6.2603),
    ("Paris", "FR", 48.8566, 2.3522),
    ("Marseille", "FR", 43.2965, 5.3698),
    ("Amsterdam", "NL", 52.3676, 4.9041),
    ("Brussels", "BE", 50.8503, 4.3517),
    ("Frankfurt", "DE", 50.1109, 8.6821),
    ("Munich", "DE", 48.1351, 11.5820),
    ("Berlin", "DE", 52.5200, 13.4050),
    ("Hamburg", "DE", 53.5511, 9.9937),
    ("Falkenstein", "DE", 50.4783, 12.3658),
    ("Vienna", "AT", 48.2082, 16.3738),
    ("Zurich", "CH", 47.3769, 8.5417),
    ("Geneva", "CH", 46.2044, 6.1432),
    ("Madrid", "ES", 40.4168, -3.7038),
    ("Barcelona", "ES", 41.3851, 2.1734),
    ("Lisbon", "PT", 38.7223, -9.1393),
    ("Milan", "IT", 45.4642, 9.1900),
    ("Rome", "IT", 41.9028, 12.4964),
    ("Stockholm", "SE", 59.3293, 18.0686),
    ("Copenhagen", "DK", 55.6761, 12.5683),
    ("Oslo", "NO", 59.9139, 10.7522),
    ("Helsinki", "FI", 60.1699, 24.9384),
    ("Warsaw", "PL", 52.2297, 21.0122),
    ("Prague", "CZ", 50.0755, 14.4378),
    ("Bucharest", "RO", 44.4268, 26.1025),
    ("Sofia", "BG", 42.6977, 23.3219),
    ("Vilnius", "LT", 54.6872, 25.2797),
    ("Tallinn", "EE", 59.4370, 24.7536),
    ("Riga", "LV", 56.9496, 24.1052),
    ("Moscow", "RU", 55.7558, 37.6173),
    ("Saint Petersburg", "RU", 59.9311, 30.3609),
    ("Kyiv", "UA", 50.4501, 30.5234),
    // Asia
    ("Tokyo", "JP", 35.6762, 139.6503),
    ("Osaka", "JP", 34.6937, 135.5023),
    ("Seoul", "KR", 37.5665, 126.9780),
    ("Hong Kong", "HK", 22.3193, 114.1694),
    ("Singapore", "SG", 1.3521, 103.8198),
    ("Bangkok", "TH", 13.7563, 100.5018),
    ("Kuala Lumpur", "MY", 3.1390, 101.6869),
    ("Jakarta", "ID", -6.2088, 106.8456),
    ("Manila", "PH", 14.5995, 120.9842),
    ("Mumbai", "IN", 19.0760, 72.8777),
    ("Delhi", "IN", 28.7041, 77.1025),
    ("Bangalore", "IN", 12.9716, 77.5946),
    ("Chennai", "IN", 13.0827, 80.2707),
    ("Dubai", "AE", 25.2048, 55.2708),
    ("Tel Aviv", "IL", 32.0853, 34.7818),
    ("Istanbul", "TR", 41.0082, 28.9784),
    ("Beijing", "CN", 39.9042, 116.4074),
    ("Shanghai", "CN", 31.2304, 121.4737),
    ("Taipei", "TW", 25.0330, 121.5654),
    // Oceania / Africa / South America
    ("Sydney", "AU", -33.8688, 151.2093),
    ("Melbourne", "AU", -37.8136, 144.9631),
    ("Auckland", "NZ", -36.8485, 174.7633),
    ("Cape Town", "ZA", -33.9249, 18.4241),
    ("Johannesburg", "ZA", -26.2041, 28.0473),
    ("São Paulo", "BR", -23.5505, -46.6333),
    ("Rio de Janeiro", "BR", -22.9068, -43.1729),
    ("Buenos Aires", "AR", -34.6037, -58.3816),
    ("Mexico City", "MX", 19.4326, -99.1332),
    ("Santiago", "CL", -33.4489, -70.6693),
];

/// Returns the nearest known city to the given (lat, lon) **within** the
/// given radius (km). Optionally filtered to a country code so we don't
/// snap a Toronto-area lat/lon to "Buffalo, US" because of slight bias.
pub fn nearest_city(lat: f64, lon: f64, country: Option<&str>, max_km: f64) -> Option<(&'static str, &'static str)> {
    let mut best: Option<(f64, &'static str, &'static str)> = None;
    for &(name, cc, clat, clon) in CITIES {
        if let Some(filter) = country {
            if !filter.is_empty() && !cc.eq_ignore_ascii_case(filter) {
                continue;
            }
        }
        let d = haversine_km(lat, lon, clat, clon);
        if d > max_km {
            continue;
        }
        match best {
            Some((prev, _, _)) if prev <= d => {},
            _ => best = Some((d, name, cc)),
        }
    }
    best.map(|(_, name, cc)| (name, cc))
}

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const EARTH_RADIUS_KM: f64 = 6_371.0;
    let to_rad = std::f64::consts::PI / 180.0;
    let dlat = (lat2 - lat1) * to_rad;
    let dlon = (lon2 - lon1) * to_rad;
    let a = (dlat / 2.0).sin().powi(2) + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().asin();
    EARTH_RADIUS_KM * c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_snap_toronto_geoip_centroid_to_toronto() {
        // Given — MaxMind's "GTA centroid" for the 72.251.11.x range
        let (lat, lon) = (43.6319, -79.3716);
        // When
        let hit = nearest_city(lat, lon, Some("CA"), 75.0);
        // Then
        assert_eq!(hit, Some(("Toronto", "CA")));
    }

    #[test]
    fn should_return_none_when_outside_radius() {
        // Given — middle of the Atlantic
        let hit = nearest_city(40.0, -40.0, None, 75.0);
        // Then
        assert!(hit.is_none());
    }

    #[test]
    fn should_filter_by_country_when_set() {
        // Given — lat/lon near Niagara Falls, sandwiched between Buffalo (US)
        // and Toronto (CA). With country=US set, we should snap to a US city
        // rather than the closer Toronto.
        let (lat, lon) = (43.10, -79.05);
        let us_hit = nearest_city(lat, lon, Some("US"), 500.0);
        let ca_hit = nearest_city(lat, lon, Some("CA"), 500.0);
        assert!(matches!(us_hit, Some((_, "US"))), "expected US hit, got {:?}", us_hit);
        assert_eq!(ca_hit, Some(("Toronto", "CA")));
    }
}
