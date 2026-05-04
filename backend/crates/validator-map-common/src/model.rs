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
    /// Operator-published display name. Sourced from Stakewiz at scan time;
    /// `None` when the validator has not registered one (small operators
    /// frequently haven't).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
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

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum IpRole {
    Gossip,
    Tpu,
    Rpc,
}

impl fmt::Display for IpRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = match self {
            Self::Gossip => "gossip",
            Self::Tpu => "tpu",
            Self::Rpc => "rpc",
        };
        f.write_str(s)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Signal {
    Rdns {
        hostname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ip_role: Option<IpRole>,
    },
    Rdap(Asn),
    Iptoasn(Asn),
    PeeringdbFacility(Facility),
    CloudRange {
        provider: String,
        region: String,
        cidr: IpNet,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ip_role: Option<IpRole>,
    },
    GeoIpCity {
        city: Option<String>,
        country: String,
        latitude: Option<f64>,
        longitude: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ip_role: Option<IpRole>,
    },
    GeoIpAsn(Asn),
    /// One ping measurement from an active-measurement probe (RIPE Atlas or
    /// Globalping). Multiple of these on the same validator are produced by
    /// a single disambiguation run. The `source` field distinguishes the
    /// backend; older rows that predate the rename deserialize via the
    /// `ripe_atlas_latency` alias and default `source = "ripe_atlas"`.
    #[serde(alias = "ripe_atlas_latency")]
    ActivePingLatency {
        #[serde(default = "default_active_ping_source")]
        source: String,
        probe_id: u64,
        probe_city: Option<String>,
        probe_country: Option<String>,
        probe_latitude: Option<f64>,
        probe_longitude: Option<f64>,
        rtt_ms: f64,
    },
}

fn default_active_ping_source() -> String {
    "ripe_atlas".to_string()
}

impl Signal {
    pub fn as_asn(&self) -> Option<&Asn> {
        match self {
            Signal::Rdap(a) | Signal::Iptoasn(a) | Signal::GeoIpAsn(a) => Some(a),
            _ => None,
        }
    }

    /// Origin IP role for signals that carry one (rDNS, cloud-range, GeoIP-city).
    /// ASN-based signals are role-agnostic since ASN lookups depend only on the
    /// IP and don't change semantics across roles.
    pub fn ip_role(&self) -> Option<IpRole> {
        match self {
            Signal::Rdns { ip_role, .. } | Signal::CloudRange { ip_role, .. } | Signal::GeoIpCity { ip_role, .. } => *ip_role,
            _ => None,
        }
    }

    /// Returns a copy of the signal with `ip_role` set to the given value.
    /// No-op for variants that don't carry a role.
    pub fn with_ip_role(mut self, role: IpRole) -> Self {
        match &mut self {
            Signal::Rdns { ip_role, .. } | Signal::CloudRange { ip_role, .. } | Signal::GeoIpCity { ip_role, .. } => {
                *ip_role = Some(role);
            },
            _ => {},
        }
        self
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
    /// Set when the validator's gossip / TPU / RPC IPs resolve to materially
    /// different cities. Important for HFT colocation: the TPU IP is the one
    /// that matters for ingress latency. When this is set, `city` and
    /// `datacenter` reflect the **TPU** location (or gossip if TPU absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_deployment: Option<SplitDeployment>,
}

/// Per-role city snapshots when a validator runs across multiple datacenters.
/// Built only when at least two roles resolve to different cities.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SplitDeployment {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gossip_city: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gossip_country: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tpu_city: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tpu_country: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rpc_city: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rpc_country: Option<String>,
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
