import type { ConfidenceTier, Location, ProviderStake, StoredValidator } from "./types";
import { CONTINENT_LABEL, continentOf, countryName, KEY_MARKETS, type Continent } from "./geo";

const LAMPORTS_PER_SOL = 1_000_000_000;
// Solana mainnet epoch length in slots. ~432,000 slots per epoch (~2 days at
// 400ms target slot time). A validator's expected leader slots per epoch is
// approximately stake_share × SLOTS_PER_EPOCH.
export const SLOTS_PER_EPOCH = 432_000;
export const SECONDS_PER_SLOT = 0.4;

export interface DatacenterRollup {
  key: string; // peeringdb_id|name fallback
  name: string;
  city: string;
  country: string;
  validators: number;
  totalSol: number;
  stakeShare: number; // 0..1 of total stake on the network
  latitude: number | null;
  longitude: number | null;
}

export interface CityRollup {
  key: string; // city|country
  city: string;
  country: string;
  validators: number;
  totalSol: number;
  stakeShare: number;
  latitude: number | null;
  longitude: number | null;
}

export interface ValidatorStats {
  total: number;
  positioned: number;
  uniqueCountries: number;
  uniqueDatacenters: number;
  tierBreakdown: Record<ConfidenceTier, number>;
  totalSol: number;
  delinquent: number;
  topStake: { validator: StoredValidator; sol: number; stakeShare: number } | null;
  // Tier-weighted stake share (0..1) — how much of the stake is pinpointable
  // to a real datacenter vs only known to a country.
  stakeShareByTier: Record<ConfidenceTier, number>;
  topDatacenters: DatacenterRollup[];
  topCities: CityRollup[];
}

export function computeStats(validators: StoredValidator[]): ValidatorStats {
  const tierBreakdown: Record<ConfidenceTier, number> = {
    datacenter: 0,
    city: 0,
    country: 0,
    unknown: 0,
  };
  const stakeLamportsByTier: Record<ConfidenceTier, number> = {
    datacenter: 0,
    city: 0,
    country: 0,
    unknown: 0,
  };
  const countries = new Set<string>();
  const dcMap = new Map<string, DatacenterRollup>();
  const cityMap = new Map<string, CityRollup>();
  let positioned = 0;
  let totalLamports = 0;
  let topValidator: StoredValidator | null = null;
  let delinquent = 0;

  for (const v of validators) {
    tierBreakdown[v.confidence.tier]++;
    stakeLamportsByTier[v.confidence.tier] += v.stake_lamports;
    if (typeof v.location.latitude === "number" && typeof v.location.longitude === "number") {
      positioned++;
    }
    if (v.location.country) countries.add(v.location.country);
    totalLamports += v.stake_lamports;
    if (!topValidator || v.stake_lamports > topValidator.stake_lamports) topValidator = v;
    if (v.delinquent) delinquent++;

    // datacenter rollup
    const f = v.location.datacenter;
    if (f && f.name) {
      const k = `${f.peeringdb_id}|${f.name}`;
      const cur = dcMap.get(k);
      if (cur) {
        cur.validators++;
        cur.totalSol += v.stake_lamports / LAMPORTS_PER_SOL;
      } else {
        dcMap.set(k, {
          key: k,
          name: f.name,
          city: f.city,
          country: f.country,
          validators: 1,
          totalSol: v.stake_lamports / LAMPORTS_PER_SOL,
          stakeShare: 0,
          latitude: f.latitude ?? v.location.latitude,
          longitude: f.longitude ?? v.location.longitude,
        });
      }
    }

    // city rollup (only when city is known — country-only validators are
    // useless for colocation decisions)
    if (v.location.city && v.location.country) {
      const k = `${v.location.city}|${v.location.country}`;
      const cur = cityMap.get(k);
      if (cur) {
        cur.validators++;
        cur.totalSol += v.stake_lamports / LAMPORTS_PER_SOL;
      } else {
        cityMap.set(k, {
          key: k,
          city: v.location.city,
          country: v.location.country,
          validators: 1,
          totalSol: v.stake_lamports / LAMPORTS_PER_SOL,
          stakeShare: 0,
          latitude: v.location.latitude,
          longitude: v.location.longitude,
        });
      }
    }
  }

  const totalSol = totalLamports / LAMPORTS_PER_SOL;

  // populate stake shares
  for (const dc of dcMap.values()) {
    dc.stakeShare = totalSol > 0 ? dc.totalSol / totalSol : 0;
  }
  for (const c of cityMap.values()) {
    c.stakeShare = totalSol > 0 ? c.totalSol / totalSol : 0;
  }

  const topDatacenters = Array.from(dcMap.values()).sort((a, b) => b.totalSol - a.totalSol);
  const topCities = Array.from(cityMap.values()).sort((a, b) => b.totalSol - a.totalSol);

  return {
    total: validators.length,
    positioned,
    uniqueCountries: countries.size,
    uniqueDatacenters: dcMap.size,
    tierBreakdown,
    totalSol,
    delinquent,
    topStake: topValidator
      ? {
          validator: topValidator,
          sol: topValidator.stake_lamports / LAMPORTS_PER_SOL,
          stakeShare: totalSol > 0 ? topValidator.stake_lamports / LAMPORTS_PER_SOL / totalSol : 0,
        }
      : null,
    stakeShareByTier: {
      datacenter: totalLamports > 0 ? stakeLamportsByTier.datacenter / totalLamports : 0,
      city: totalLamports > 0 ? stakeLamportsByTier.city / totalLamports : 0,
      country: totalLamports > 0 ? stakeLamportsByTier.country / totalLamports : 0,
      unknown: totalLamports > 0 ? stakeLamportsByTier.unknown / totalLamports : 0,
    },
    topDatacenters,
    topCities,
  };
}

// ---------------------------------------------------------------------------
// Distance / colocation helpers — the meat of the HFT use case.
// ---------------------------------------------------------------------------

const EARTH_RADIUS_KM = 6371;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Approximate fiber latency: speed of light in fiber ≈ 200,000 km/s, plus ~0.7
// "wiggle factor" for non-great-circle routing → a useful rule of thumb is
// 1 ms per 100 km RTT. We use the simpler 1 ms / 200 km one-way figure here.
export function approxLatencyMs(km: number): number {
  return km / 200; // one-way in fiber
}

export interface CoverageBand {
  km: number;
  validators: number;
  totalSol: number;
  stakeShare: number; // 0..1 of total stake within this radius
  approxLatencyMs: number;
}

export interface NearestValidator {
  validator: StoredValidator;
  distanceKm: number;
  sol: number;
  stakeShare: number;
}

export const DEFAULT_BANDS_KM = [100, 500, 1000, 3000];

export function colocationCoverage(
  validators: StoredValidator[],
  candidate: { lat: number; lon: number },
  totalSol: number,
  bandsKm: number[] = DEFAULT_BANDS_KM
): CoverageBand[] {
  return bandsKm.map((km) => {
    let count = 0;
    let solInBand = 0;
    for (const v of validators) {
      const lat = v.location.latitude;
      const lon = v.location.longitude;
      if (typeof lat !== "number" || typeof lon !== "number") continue;
      if (haversineKm(candidate.lat, candidate.lon, lat, lon) <= km) {
        count++;
        solInBand += v.stake_lamports / LAMPORTS_PER_SOL;
      }
    }
    return {
      km,
      validators: count,
      totalSol: solInBand,
      stakeShare: totalSol > 0 ? solInBand / totalSol : 0,
      approxLatencyMs: approxLatencyMs(km),
    };
  });
}

export function nearestValidators(
  validators: StoredValidator[],
  candidate: { lat: number; lon: number },
  totalSol: number,
  limit = 12
): NearestValidator[] {
  const out: NearestValidator[] = [];
  for (const v of validators) {
    const lat = v.location.latitude;
    const lon = v.location.longitude;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    const d = haversineKm(candidate.lat, candidate.lon, lat, lon);
    const sol = v.stake_lamports / LAMPORTS_PER_SOL;
    out.push({
      validator: v,
      distanceKm: d,
      sol,
      stakeShare: totalSol > 0 ? sol / totalSol : 0,
    });
  }
  out.sort((a, b) => a.distanceKm - b.distanceKm);
  return out.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatSolShort(sol: number): string {
  if (sol >= 1_000_000) return `${(sol / 1_000_000).toFixed(2)}M`;
  if (sol >= 1_000) return `${(sol / 1_000).toFixed(1)}k`;
  return sol.toFixed(0);
}

// Locale-locked to en-US so the SSR output (server has no locale) matches the
// client (which would otherwise use the browser locale and break hydration —
// e.g. "1,428" vs "1 428").
export function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

export function formatPct(share: number, digits = 2): string {
  return `${(share * 100).toFixed(digits)}%`;
}

export function formatKm(km: number): string {
  if (km < 10) return `${km.toFixed(1)} km`;
  if (km < 1000) return `${km.toFixed(0)} km`;
  return `${(km / 1000).toFixed(1)}k km`;
}

export function expectedSlotsPerEpoch(stakeShare: number): number {
  return Math.round(stakeShare * SLOTS_PER_EPOCH);
}

export function expectedBlocksPerDay(stakeShare: number): number {
  // 1 epoch ≈ 2 days — half of slots/epoch is per day.
  return Math.round(stakeShare * SLOTS_PER_EPOCH * 0.5);
}

// ---------------------------------------------------------------------------
// Decentralization view: per-continent rollups + under-represented markets
// ---------------------------------------------------------------------------

export interface ContinentRollup {
  code: Continent;
  label: string;
  validators: number;
  totalSol: number;
  stakeShare: number;
  uniqueCountries: number;
}

export interface UnderRepresentedMarket {
  code: string;
  population_m: number;
  validators: number;
  stakeShare: number;
}

// Heuristic mapping from the bare semver `getClusterNodes` returns to a
// validator client. Solana RPC never names the client; we infer it from
// the prefix:
//   3.x / 4.x         → Agave (Anza)
//   0.8xx.xxxxx       → Frankendancer (Firedancer/Agave consensus hybrid)
//   0.9xx.0-{rc,beta} → Firedancer (full Jump rewrite)
// Anything else falls through to `null` (rendered as "Unknown" in rollups).
export function clientFromVersion(version: string | null | undefined): string | null {
  if (!version) return null;
  if (/^[34]\./.test(version)) return "Agave";
  if (/^0\.8\d{2}\./.test(version)) return "Frankendancer";
  if (/^0\.9\d{2}\./.test(version)) return "Firedancer";
  return null;
}

export const CLIENT_UNKNOWN = "Unknown";

export interface ClientRollup {
  client: string; // "Agave" | "Frankendancer" | "Firedancer" | CLIENT_UNKNOWN
  validators: number;
  totalSol: number;
  stakeShare: number;
}

export interface ClientVersionRollup {
  client: string; // same labels as `ClientRollup.client`
  /// Raw version string from `getClusterNodes`, or `null` when the validator
  /// reported no version (rolled up under the `Unknown` client).
  version: string | null;
  validators: number;
  totalSol: number;
  stakeShare: number;
}

export interface DecentralizationStats {
  continents: ContinentRollup[];
  underRepresented: UnderRepresentedMarket[];
  /// Country code with the highest stake share + its share. The "winner".
  topCountry: { code: string; stakeShare: number; validators: number } | null;
  /// Number of countries holding ≥ 1 validator.
  countriesWithStake: number;
  /// Validator count and stake share of countries that have only one validator.
  /// Useful for a "X countries hold their entire footprint on a single node" callout.
  singleNodeCountries: number;
  /// Stake + validator counts grouped by validator client, sorted by stake
  /// share desc. Always includes an `Unknown` bucket when at least one
  /// validator reports a version we can't classify.
  clients: ClientRollup[];
  /// Same data sliced by `(client, raw version string)` instead of just
  /// `client`. Lets the UI show single-version concentration — a single
  /// release with > 33 % share is the version of "single-client risk" that
  /// actually drives upgrade-cycle decisions.
  clientVersions: ClientVersionRollup[];
  /// Share of stake on validators whose client we could identify (i.e. not
  /// `Unknown`). Useful for "X% of stake runs identifiable client Y" framing.
  identifiedClientStakeShare: number;
}

export function computeDecentralization(
  validators: StoredValidator[],
  totalSol: number,
): DecentralizationStats {
  const byContinent = new Map<Continent, { count: number; sol: number; countries: Set<string> }>();
  const byCountry = new Map<string, { count: number; sol: number }>();
  const byClient = new Map<string, { count: number; sol: number }>();
  const byClientVersion = new Map<string, { client: string; version: string | null; count: number; sol: number }>();

  for (const v of validators) {
    const code = v.location.country?.toUpperCase() ?? null;
    const sol = v.stake_lamports / LAMPORTS_PER_SOL;
    if (code) {
      const cur = byCountry.get(code) ?? { count: 0, sol: 0 };
      cur.count++;
      cur.sol += sol;
      byCountry.set(code, cur);
    }
    const continent = continentOf(code);
    if (continent) {
      const cur = byContinent.get(continent) ?? { count: 0, sol: 0, countries: new Set<string>() };
      cur.count++;
      cur.sol += sol;
      if (code) cur.countries.add(code);
      byContinent.set(continent, cur);
    }
    const client = clientFromVersion(v.version) ?? CLIENT_UNKNOWN;
    const clientCur = byClient.get(client) ?? { count: 0, sol: 0 };
    clientCur.count++;
    clientCur.sol += sol;
    byClient.set(client, clientCur);

    const versionKey = `${client}|${v.version ?? ""}`;
    const versionCur = byClientVersion.get(versionKey) ?? {
      client,
      version: v.version,
      count: 0,
      sol: 0,
    };
    versionCur.count++;
    versionCur.sol += sol;
    byClientVersion.set(versionKey, versionCur);
  }

  const continents: ContinentRollup[] = Array.from(byContinent.entries())
    .map(([code, agg]) => ({
      code,
      label: CONTINENT_LABEL[code],
      validators: agg.count,
      totalSol: agg.sol,
      stakeShare: totalSol > 0 ? agg.sol / totalSol : 0,
      uniqueCountries: agg.countries.size,
    }))
    .sort((a, b) => b.stakeShare - a.stakeShare);

  const underRepresented: UnderRepresentedMarket[] = KEY_MARKETS
    .map((m) => {
      const agg = byCountry.get(m.code);
      const sol = agg?.sol ?? 0;
      return {
        code: m.code,
        population_m: m.population_m,
        validators: agg?.count ?? 0,
        stakeShare: totalSol > 0 ? sol / totalSol : 0,
      };
    })
    // Flag markets with ≤ 1 validator. The Foundation lever is precisely
    // these gaps — large addressable population, ~zero validator footprint.
    .filter((m) => m.validators <= 1)
    .sort((a, b) => b.population_m - a.population_m);

  let topCountry: DecentralizationStats["topCountry"] = null;
  for (const [code, agg] of byCountry) {
    const share = totalSol > 0 ? agg.sol / totalSol : 0;
    if (!topCountry || share > topCountry.stakeShare) {
      topCountry = { code, stakeShare: share, validators: agg.count };
    }
  }

  const singleNodeCountries = Array.from(byCountry.values()).filter((a) => a.count === 1).length;

  const clients: ClientRollup[] = Array.from(byClient.entries())
    .map(([client, agg]) => ({
      client,
      validators: agg.count,
      totalSol: agg.sol,
      stakeShare: totalSol > 0 ? agg.sol / totalSol : 0,
    }))
    .sort((a, b) => b.stakeShare - a.stakeShare);

  const identifiedClientStakeShare = clients
    .filter((c) => c.client !== CLIENT_UNKNOWN)
    .reduce((acc, c) => acc + c.stakeShare, 0);

  const clientVersions: ClientVersionRollup[] = Array.from(byClientVersion.values())
    .map((agg) => ({
      client: agg.client,
      version: agg.version,
      validators: agg.count,
      totalSol: agg.sol,
      stakeShare: totalSol > 0 ? agg.sol / totalSol : 0,
    }))
    .sort((a, b) => b.stakeShare - a.stakeShare);

  return {
    continents,
    underRepresented,
    topCountry,
    countriesWithStake: byCountry.size,
    singleNodeCountries,
    clients,
    clientVersions,
    identifiedClientStakeShare,
  };
}

/**
 * Compact one-line place label for list rows: datacenter (when known) +
 * city + country. Drops a city that's already mentioned in the datacenter
 * name (case-insensitive substring) to avoid "Equinix TR1 - Toronto,
 * Toronto, CA" — just "Equinix TR1 - Toronto, CA". Falls back to
 * "city, country" then country alone then "—".
 */
export function formatPlace(loc: Location): string {
  const country = loc.country ?? "";
  const dcName = loc.datacenter?.name;
  if (dcName) {
    const city = loc.city ?? loc.datacenter?.city ?? "";
    // Match by the first whitespace-separated token of the city — handles
    // "Frankfurt am Main" vs "Frankfurt" inside the facility name.
    const cityHead = city.split(/\s+/)[0] ?? "";
    const cityInName = cityHead.length > 0 && dcName.toLowerCase().includes(cityHead.toLowerCase());
    const parts = [dcName];
    if (city && !cityInName) parts.push(city);
    if (country) parts.push(country);
    return parts.join(", ");
  }
  const fallback = [loc.city, country].filter(Boolean).join(", ");
  return fallback || country || "—";
}
