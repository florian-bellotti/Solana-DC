import { DesignShell } from "@/components/DesignShell";
import { getLatestScan, listProviders, listValidators } from "@/lib/api";
import type { ProviderStake, ScanRun, StoredValidator } from "@/lib/types";
import type { DashboardView } from "@/components/shells/types";

export const dynamic = "force-dynamic";

interface PageData {
  items: StoredValidator[];
  total: number;
  providers: ProviderStake[];
  totalProviderStakeLamports: number;
  latestScan: ScanRun | null;
  backendError: string | null;
}

async function loadPageData(): Promise<PageData> {
  try {
    const [list, providersResp, latestScan] = await Promise.all([
      listValidators(),
      listProviders(),
      getLatestScan(),
    ]);
    return {
      items: list.items,
      total: list.total,
      providers: providersResp.items,
      totalProviderStakeLamports: providersResp.total_stake_lamports,
      latestScan,
      backendError: null,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { items: [], total: 0, providers: [], totalProviderStakeLamports: 0, latestScan: null, backendError: message };
  }
}

function parseView(raw: string | string[] | undefined): DashboardView {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "decentralization" ? "decentralization" : "latency";
}

function parseValidatorPubkey(raw: string | string[] | undefined): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && v.length > 0 ? v : null;
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { items, total, providers, totalProviderStakeLamports, latestScan, backendError } = await loadPageData();
  const params = await searchParams;
  const view = parseView(params.view);
  const initialValidatorPubkey = parseValidatorPubkey(params.validator);

  return (
    <DesignShell
      validators={items}
      total={total}
      providers={providers}
      totalProviderStakeLamports={totalProviderStakeLamports}
      latestScan={latestScan}
      backendError={backendError}
      view={view}
      initialValidatorPubkey={initialValidatorPubkey}
    />
  );
}
