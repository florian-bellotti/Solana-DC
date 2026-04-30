import "server-only";

import type {
  ProviderListResponse,
  ProviderStake,
  ScanRun,
  StoredValidator,
  ValidatorListResponse,
} from "./types";

// Wire shape for fields that cross the JSON boundary as a string because their
// u64 lamport value exceeds JS's Number.MAX_SAFE_INTEGER. Downstream we coerce
// to number; the f64 round-trip is invisible at SOL display resolution.
type WireValidator = Omit<StoredValidator, "stake_lamports"> & { stake_lamports: string };
type WireProviderStake = Omit<ProviderStake, "stake_lamports"> & { stake_lamports: string };
interface WireValidatorList {
  total: number;
  items: WireValidator[];
}
interface WireProviderList {
  items: WireProviderStake[];
  total_stake_lamports: string;
}

const backendUrl = process.env.BACKEND_URL ?? "http://127.0.0.1:8080";
const revalidate = Number(process.env.BACKEND_REVALIDATE_SECONDS ?? "300");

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

function normalizeValidator(raw: WireValidator): StoredValidator {
  return { ...raw, stake_lamports: Number(raw.stake_lamports) };
}

export async function listValidators(): Promise<ValidatorListResponse> {
  const resp = await fetchJson<WireValidatorList>("/v1/validators");
  return { total: resp.total, items: resp.items.map(normalizeValidator) };
}

export async function listProviders(): Promise<ProviderListResponse> {
  const resp = await fetchJson<WireProviderList>("/v1/locations/providers");
  return {
    items: resp.items.map((p) => ({ ...p, stake_lamports: Number(p.stake_lamports) })),
    total_stake_lamports: Number(resp.total_stake_lamports),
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
    return normalizeValidator((await response.json()) as WireValidator);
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
