import { DesignShell } from "@/components/DesignShell";
import { getLatestScan, listCountries, listValidators } from "@/lib/api";
import type { ConfidenceTier, CountryCount, ScanRun, StoredValidator } from "@/lib/types";

export const dynamic = "force-dynamic";

const VALID_TIERS: ConfidenceTier[] = ["datacenter", "city", "country", "unknown"];

interface PageData {
  items: StoredValidator[];
  total: number;
  countries: CountryCount[];
  latestScan: ScanRun | null;
  backendError: string | null;
}

interface AppliedFilters {
  country?: string;
  tier?: ConfidenceTier;
}

function parseFilters(searchParams: Record<string, string | string[] | undefined>): AppliedFilters {
  const raw = (key: string) => {
    const v = searchParams[key];
    return Array.isArray(v) ? v[0] : v;
  };
  const country = raw("country") || undefined;
  const tierRaw = raw("tier") || "";
  const tier = (VALID_TIERS as string[]).includes(tierRaw) ? (tierRaw as ConfidenceTier) : undefined;
  return { country, tier };
}

async function loadPageData(filters: AppliedFilters): Promise<PageData> {
  try {
    const [list, countriesResp, latestScan] = await Promise.all([
      listValidators({ country: filters.country, tier: filters.tier }),
      listCountries(),
      getLatestScan(),
    ]);
    return {
      items: list.items,
      total: list.total,
      countries: countriesResp.items,
      latestScan,
      backendError: null,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { items: [], total: 0, countries: [], latestScan: null, backendError: message };
  }
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = parseFilters(params);
  const { items, total, countries, latestScan, backendError } = await loadPageData(filters);

  return (
    <DesignShell
      validators={items}
      total={total}
      countries={countries}
      latestScan={latestScan}
      backendError={backendError}
      filters={filters}
    />
  );
}
