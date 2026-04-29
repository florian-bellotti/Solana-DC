use std::net::IpAddr;
use std::sync::Arc;

use async_trait::async_trait;
use maxminddb::Reader;
use validator_map_common::{Asn, Error, Result, Signal};

use super::Enricher;
use crate::GeoIpConfig;

pub struct GeoIpEnricher {
    city: Arc<Reader<Vec<u8>>>,
    asn: Arc<Reader<Vec<u8>>>,
}

impl GeoIpEnricher {
    pub fn load(config: &GeoIpConfig) -> Result<Self> {
        let city = Reader::open_readfile(&config.city_mmdb_path).map_err(|e| Error::Enrichment(format!("geoip city open: {e}")))?;
        let asn = Reader::open_readfile(&config.asn_mmdb_path).map_err(|e| Error::Enrichment(format!("geoip asn open: {e}")))?;
        Ok(Self {
            city: Arc::new(city),
            asn: Arc::new(asn),
        })
    }
}

#[async_trait]
impl Enricher for GeoIpEnricher {
    fn name(&self) -> &'static str {
        "geoip"
    }

    async fn enrich(&self, ip: IpAddr) -> Vec<Signal> {
        let mut signals = Vec::new();

        if let Ok(city) = self.city.lookup::<maxminddb::geoip2::City>(ip) {
            let country = city.country.as_ref().and_then(|c| c.iso_code.map(|s| s.to_string())).unwrap_or_default();
            let city_name = city.city.as_ref().and_then(|c| c.names.as_ref()).and_then(|names| names.get("en").map(|s| s.to_string()));
            let (latitude, longitude) = city.location.as_ref().map(|loc| (loc.latitude, loc.longitude)).unwrap_or((None, None));
            signals.push(Signal::GeoIpCity {
                city: city_name,
                country,
                latitude,
                longitude,
                ip_role: None,
            });
        }

        if let Ok(asn) = self.asn.lookup::<maxminddb::geoip2::Asn>(ip) {
            if let Some(number) = asn.autonomous_system_number {
                signals.push(Signal::GeoIpAsn(Asn {
                    number,
                    org: asn.autonomous_system_organization.unwrap_or("").to_string(),
                    country: None,
                    cidr: None,
                }));
            }
        }

        signals
    }
}
