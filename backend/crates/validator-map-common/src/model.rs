use std::fmt;
use std::net::IpAddr;
use std::str::FromStr;

use chrono::{DateTime, Utc};
use ipnet::IpNet;
use serde::{Deserialize, Serialize};

use crate::Error;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Validator {
    pub pubkey: String,
    /// Lamports serialize as JSON strings — top mainnet validators (~10^16
    /// lamports) exceed JS's safe-integer range and would otherwise drift in
    /// the Next.js consumer.
    #[serde(with = "crate::serde_helpers::u64_as_string")]
    pub stake_lamports: u64,
    pub delinquent: bool,
    pub gossip: Option<IpAddr>,
    pub tpu: Option<IpAddr>,
    pub rpc: Option<IpAddr>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asn {
    pub number: u32,
    pub org: String,
    pub country: Option<String>,
    pub cidr: Option<IpNet>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Facility {
    pub peeringdb_id: u64,
    pub name: String,
    pub city: String,
    pub country: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Signal {
    Rdns {
        hostname: String,
    },
    Rdap(Asn),
    Iptoasn(Asn),
    PeeringdbFacility(Facility),
    CloudRange {
        provider: String,
        region: String,
        cidr: IpNet,
    },
    GeoIpCity {
        city: Option<String>,
        country: String,
        latitude: Option<f64>,
        longitude: Option<f64>,
    },
    GeoIpAsn(Asn),
    /// One ping measurement from a RIPE Atlas probe. Multiple of these on the
    /// same validator are produced by a single `ripe-disambiguate` run.
    RipeAtlasLatency {
        probe_id: u64,
        probe_city: Option<String>,
        probe_country: Option<String>,
        probe_latitude: Option<f64>,
        probe_longitude: Option<f64>,
        rtt_ms: f64,
    },
}

impl Signal {
    pub fn as_asn(&self) -> Option<&Asn> {
        match self {
            Signal::Rdap(a) | Signal::Iptoasn(a) | Signal::GeoIpAsn(a) => Some(a),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConfidenceTier {
    Datacenter,
    City,
    Country,
    Unknown,
}

impl fmt::Display for ConfidenceTier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = match self {
            Self::Datacenter => "datacenter",
            Self::City => "city",
            Self::Country => "country",
            Self::Unknown => "unknown",
        };
        f.write_str(s)
    }
}

impl FromStr for ConfidenceTier {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "datacenter" => Ok(Self::Datacenter),
            "city" => Ok(Self::City),
            "country" => Ok(Self::Country),
            "unknown" => Ok(Self::Unknown),
            other => Err(Error::InvalidInput(format!("unknown confidence tier {other}"))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Confidence {
    pub score: f32,
    pub tier: ConfidenceTier,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Location {
    pub datacenter: Option<Facility>,
    pub city: Option<String>,
    pub country: Option<String>,
    pub asn: Option<Asn>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resolution {
    pub validator: Validator,
    pub location: Location,
    pub confidence: Confidence,
    pub signals: Vec<Signal>,
    pub resolved_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanRun {
    pub id: i64,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub status: ScanStatus,
    pub validators_count: Option<i64>,
    pub error_count: Option<i64>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ScanStatus {
    Running,
    Success,
    Failed,
}

impl fmt::Display for ScanStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = match self {
            Self::Running => "running",
            Self::Success => "success",
            Self::Failed => "failed",
        };
        f.write_str(s)
    }
}

impl FromStr for ScanStatus {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "running" => Ok(Self::Running),
            "success" => Ok(Self::Success),
            "failed" => Ok(Self::Failed),
            other => Err(Error::InvalidInput(format!("unknown scan status {other}"))),
        }
    }
}
