// Country / continent helpers used by the Decentralization view. The backend
// serves ISO 3166-1 alpha-2 country codes; this module groups them into
// continents and exposes a curated "key markets" list that the Foundation
// pitch flags as under-represented when they hold ≤ 1 validator.

export type Continent = "NA" | "SA" | "EU" | "AF" | "AS" | "OC" | "AN";

export const CONTINENT_LABEL: Record<Continent, string> = {
  NA: "North America",
  SA: "South America",
  EU: "Europe",
  AF: "Africa",
  AS: "Asia",
  OC: "Oceania",
  AN: "Antarctica",
};

// ISO-3166 alpha-2 → continent. Comprehensive enough to cover anything the
// scanner is likely to surface (mainnet validators come from ~50 distinct
// countries today; the full table futureproofs against new sites).
const COUNTRY_TO_CONTINENT: Record<string, Continent> = {
  // North America
  US: "NA", CA: "NA", MX: "NA", GT: "NA", BZ: "NA", SV: "NA", HN: "NA", NI: "NA",
  CR: "NA", PA: "NA", CU: "NA", JM: "NA", HT: "NA", DO: "NA", PR: "NA", BS: "NA",
  BB: "NA", TT: "NA", GD: "NA", LC: "NA", VC: "NA", AG: "NA", DM: "NA", KN: "NA",
  GL: "NA", BM: "NA",
  // South America
  BR: "SA", AR: "SA", CL: "SA", CO: "SA", PE: "SA", VE: "SA", EC: "SA", BO: "SA",
  PY: "SA", UY: "SA", GY: "SA", SR: "SA", GF: "SA", FK: "SA",
  // Europe
  GB: "EU", IE: "EU", FR: "EU", DE: "EU", IT: "EU", ES: "EU", PT: "EU", NL: "EU",
  BE: "EU", LU: "EU", CH: "EU", AT: "EU", DK: "EU", SE: "EU", NO: "EU", FI: "EU",
  IS: "EU", PL: "EU", CZ: "EU", SK: "EU", HU: "EU", RO: "EU", BG: "EU", GR: "EU",
  HR: "EU", SI: "EU", RS: "EU", BA: "EU", ME: "EU", MK: "EU", AL: "EU", XK: "EU",
  EE: "EU", LV: "EU", LT: "EU", BY: "EU", UA: "EU", MD: "EU", RU: "EU", MT: "EU",
  CY: "EU", LI: "EU", MC: "EU", AD: "EU", SM: "EU", VA: "EU", FO: "EU", GI: "EU",
  IM: "EU", JE: "EU", GG: "EU",
  // Africa
  NG: "AF", ZA: "AF", EG: "AF", DZ: "AF", MA: "AF", KE: "AF", ET: "AF", GH: "AF",
  TN: "AF", LY: "AF", SD: "AF", AO: "AF", MZ: "AF", UG: "AF", ZW: "AF", ZM: "AF",
  CI: "AF", SN: "AF", CM: "AF", TZ: "AF", MG: "AF", RW: "AF", BJ: "AF", BF: "AF",
  ML: "AF", NE: "AF", TD: "AF", SL: "AF", LR: "AF", TG: "AF", MR: "AF", GM: "AF",
  GN: "AF", GW: "AF", CV: "AF", ST: "AF", GQ: "AF", GA: "AF", CG: "AF", CD: "AF",
  CF: "AF", BI: "AF", DJ: "AF", ER: "AF", SO: "AF", SS: "AF", BW: "AF", NA: "AF",
  SZ: "AF", LS: "AF", MW: "AF", KM: "AF", MU: "AF", SC: "AF", RE: "AF", YT: "AF",
  EH: "AF", SH: "AF",
  // Asia
  CN: "AS", JP: "AS", KR: "AS", IN: "AS", SG: "AS", HK: "AS", TW: "AS", TH: "AS",
  VN: "AS", MY: "AS", ID: "AS", PH: "AS", LA: "AS", KH: "AS", MM: "AS", BD: "AS",
  PK: "AS", LK: "AS", NP: "AS", BT: "AS", MV: "AS", AF: "AS", IR: "AS", IQ: "AS",
  SY: "AS", JO: "AS", LB: "AS", IL: "AS", PS: "AS", SA: "AS", AE: "AS", QA: "AS",
  BH: "AS", KW: "AS", OM: "AS", YE: "AS", TR: "AS", GE: "AS", AM: "AS", AZ: "AS",
  KZ: "AS", UZ: "AS", TM: "AS", KG: "AS", TJ: "AS", MN: "AS", KP: "AS", BN: "AS",
  TL: "AS", MO: "AS",
  // Oceania
  AU: "OC", NZ: "OC", PG: "OC", FJ: "OC", SB: "OC", VU: "OC", NC: "OC", PF: "OC",
  WS: "OC", TO: "OC", KI: "OC", FM: "OC", PW: "OC", MH: "OC", TV: "OC", NR: "OC",
  CK: "OC", NU: "OC", AS: "OC", GU: "OC", MP: "OC", WF: "OC",
  // Antarctica
  AQ: "AN",
};

export function continentOf(countryCode: string | null | undefined): Continent | null {
  if (!countryCode) return null;
  return COUNTRY_TO_CONTINENT[countryCode.toUpperCase()] ?? null;
}

const REGION_NAMES =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

export function countryName(code: string | null | undefined): string {
  if (!code) return "—";
  if (REGION_NAMES) {
    try {
      return REGION_NAMES.of(code.toUpperCase()) ?? code;
    } catch {
      return code;
    }
  }
  return code;
}

/// Curated list of high-population / high-economic-activity countries that
/// the Foundation pitch wants to flag if they're under-represented (≤ 1
/// validator). Population in millions for "stake per capita" framing.
export interface KeyMarket {
  code: string;
  population_m: number;
}

export const KEY_MARKETS: KeyMarket[] = [
  // Asia
  { code: "IN", population_m: 1428 },
  { code: "CN", population_m: 1411 },
  { code: "ID", population_m: 277 },
  { code: "PK", population_m: 240 },
  { code: "BD", population_m: 173 },
  { code: "VN", population_m: 100 },
  { code: "PH", population_m: 117 },
  { code: "TH", population_m: 71 },
  { code: "MY", population_m: 34 },
  { code: "KR", population_m: 51 },
  { code: "TR", population_m: 86 },
  { code: "SA", population_m: 36 },
  { code: "AE", population_m: 10 },
  // Latin America
  { code: "BR", population_m: 216 },
  { code: "MX", population_m: 128 },
  { code: "CO", population_m: 52 },
  { code: "AR", population_m: 46 },
  { code: "PE", population_m: 34 },
  { code: "CL", population_m: 19 },
  // Africa
  { code: "NG", population_m: 224 },
  { code: "ET", population_m: 127 },
  { code: "EG", population_m: 113 },
  { code: "ZA", population_m: 60 },
  { code: "KE", population_m: 55 },
  { code: "GH", population_m: 34 },
];
