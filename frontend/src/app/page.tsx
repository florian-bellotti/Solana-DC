import { DesignShell } from "@/components/DesignShell";
import { getLatestScan, listProviders, listValidators } from "@/lib/api";
import type { ProviderStake, ScanRun, StoredValidator } from "@/lib/types";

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

export default async function Home() {
  const { items, total, providers, totalProviderStakeLamports, latestScan, backendError } = await loadPageData();

  return (
    <DesignShell
      validators={items}
      total={total}
      providers={providers}
      totalProviderStakeLamports={totalProviderStakeLamports}
      latestScan={latestScan}
      backendError={backendError}
    />
  );
}
