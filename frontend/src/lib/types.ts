// Mirrors validator-map-storage::StoredValidator (kept intentionally narrow —
// we ignore the `signals` audit trail in the UI for now).

export type ConfidenceTier = "datacenter" | "city" | "country" | "unknown";

export interface Asn {
  number: number;
  org: string;
  country: string | null;
  cidr: string | null;
}

export interface Facility {
  peeringdb_id: number;
  name: string;
  city: string;
  country: string;
  latitude: number | null;
  longitude: number | null;
}

export interface SplitDeployment {
  gossip_city: string | null;
  gossip_country: string | null;
  tpu_city: string | null;
  tpu_country: string | null;
  rpc_city: string | null;
  rpc_country: string | null;
}

export interface Location {
  datacenter: Facility | null;
  city: string | null;
  country: string | null;
  asn: Asn | null;
  latitude: number | null;
  longitude: number | null;
  split_deployment: SplitDeployment | null;
}

export type IpRole = "gossip" | "tpu" | "rpc";

/// Single active-ping result. Source distinguishes RIPE Atlas vs Globalping.
export interface ActivePingLatency {
  type: "active_ping_latency";
  source: string;
  probe_id: number;
  probe_city: string | null;
  probe_country: string | null;
  probe_latitude: number | null;
  probe_longitude: number | null;
  rtt_ms: number;
}

export interface Confidence {
  score: number;
  tier: ConfidenceTier;
}

export interface StoredValidator {
  pubkey: string;
  /// Operator-published display name (Stakewiz). `null` when the operator
  /// hasn't registered one — UI falls back to a truncated pubkey.
  name: string | null;
  stake_lamports: number;
  delinquent: boolean;
  gossip_ip: string | null;
  tpu_ip: string | null;
  rpc_ip: string | null;
  version: string | null;
  location: Location;
  confidence: Confidence;
  signals: unknown[];
  last_scanned_at: string | null;
  last_seen_at: string;
}

export interface ValidatorListResponse {
  total: number;
  items: StoredValidator[];
}

export interface ScanRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: "running" | "success" | "failed";
  validators_count: number | null;
  error_count: number | null;
  error_message: string | null;
}

export interface ProviderStake {
  provider: string;
  validators: number;
  /// Lamports — backend serializes as a string for JS safe-integer reasons.
  stake_lamports: number;
}

export interface ProviderListResponse {
  items: ProviderStake[];
  total_stake_lamports: number;
}
