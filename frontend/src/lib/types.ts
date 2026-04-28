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

export interface Location {
  datacenter: Facility | null;
  city: string | null;
  country: string | null;
  asn: Asn | null;
  latitude: number | null;
  longitude: number | null;
}

export interface Confidence {
  score: number;
  tier: ConfidenceTier;
}

export interface StoredValidator {
  pubkey: string;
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

export interface CountryCount {
  country: string;
  count: number;
}

export interface CountryListResponse {
  items: CountryCount[];
}
