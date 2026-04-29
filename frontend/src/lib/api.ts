import "server-only";

import type { CountryListResponse, ProviderListResponse, ScanRun, StoredValidator, ValidatorListResponse } from "./types";

const backendUrl = process.env.BACKEND_URL ?? "http://127.0.0.1:8080";
const revalidate = Number(process.env.BACKEND_REVALIDATE_SECONDS ?? "300");

interface ListParams {
  limit?: number;
  offset?: number;
  minConfidence?: number;
  tier?: string;
  country?: string;
  city?: string;
}

async function fetchJson<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
  const url = new URL(path, backendUrl);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  const response = await fetch(url, {
    next: { revalidate },
    headers: { "accept": "application/json" },
  });
  if (!response.ok) {
    throw new Error(`backend ${path} returned ${response.status}`);
  }
  return (await response.json()) as T;
}

// Backend serializes stake_lamports as a JSON string (top validators exceed
// JS's safe-integer range). Convert at the boundary so downstream code sees a
// number and works as before — for display purposes the f64 round-trip is
// invisible (lamports → SOL division collapses any drift far below the
// formatter's resolution).
function normalizeValidator(raw: StoredValidator): StoredValidator {
  const stake = raw.stake_lamports as unknown;
  if (typeof stake === "string") {
    return { ...raw, stake_lamports: Number(stake) };
  }
  return raw;
}

export async function listValidators(params: ListParams = {}): Promise<ValidatorListResponse> {
  const resp = await fetchJson<ValidatorListResponse>("/v1/validators", {
    limit: params.limit,
    offset: params.offset,
    min_confidence: params.minConfidence,
    tier: params.tier,
    country: params.country,
    city: params.city,
  });
  return { ...resp, items: resp.items.map(normalizeValidator) };
}

export async function listCountries(): Promise<CountryListResponse> {
  return fetchJson<CountryListResponse>("/v1/locations/countries");
}

export async function listProviders(): Promise<ProviderListResponse> {
  const resp = await fetchJson<ProviderListResponse>("/v1/locations/providers");
  // stake_lamports is a JSON string at the wire boundary (u64 doesn't fit in
  // JS Number safely for total mainnet stake). Convert to Number here so
  // downstream code works as expected — division to SOL collapses any drift.
  const items = resp.items.map((p) => ({ ...p, stake_lamports: Number(p.stake_lamports as unknown as string) }));
  return {
    items,
    total_stake_lamports: Number(resp.total_stake_lamports as unknown as string),
  };
}

export async function getValidator(pubkey: string): Promise<StoredValidator | null> {
  // Always-fresh — the drawer surfaces ping latencies that are mutated by
  // ad-hoc `disambiguate` runs; serving the cached copy here would show
  // stale RTTs after a re-verify pass.
  try {
    const url = new URL(`/v1/validators/${encodeURIComponent(pubkey)}`, backendUrl);
    const response = await fetch(url, {
      cache: "no-store",
      headers: { "accept": "application/json" },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`backend /v1/validators/${pubkey} returned ${response.status}`);
    const v = (await response.json()) as StoredValidator;
    return normalizeValidator(v);
  } catch (e) {
    if (e instanceof Error && e.message.includes("404")) return null;
    throw e;
  }
}

export async function getLatestScan(): Promise<ScanRun | null> {
  try {
    return await fetchJson<ScanRun>("/v1/scans/latest");
  } catch (e) {
    if (e instanceof Error && e.message.includes("404")) return null;
    throw e;
  }
}
