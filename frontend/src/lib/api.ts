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
const backendToken = process.env.BACKEND_API_TOKEN?.trim() || undefined;

// Bearer token is injected on every backend call when configured. The server
// rejects (401) requests without it once `APP_API_TOKEN` is set on the API
// side. Local dev runs without a token on either end and stays unauthenticated.
function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (backendToken) headers.authorization = `Bearer ${backendToken}`;
  return headers;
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
    headers: authHeaders(),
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
  const url = new URL(`/v1/validators/${encodeURIComponent(pubkey)}`, backendUrl);
  const response = await fetch(url, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`backend /v1/validators/${pubkey} returned ${response.status}`);
  return normalizeValidator((await response.json()) as WireValidator);
}

export async function getLatestScan(): Promise<ScanRun | null> {
  // The backend returns 404 (not an empty body) when no scan has ever run.
  // Treat that one status as "no data yet"; everything else propagates.
  const url = new URL("/v1/scans/latest", backendUrl);
  const response = await fetch(url, {
    next: { revalidate },
    headers: authHeaders(),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`backend /v1/scans/latest returned ${response.status}`);
  return (await response.json()) as ScanRun;
}
