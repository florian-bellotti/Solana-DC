"use client";

import { useMemo, useState } from "react";

import { ValidatorDetail } from "./ValidatorDetail";
import { GridModularShell } from "./shells/GridModularShell";
import type { ColocationAnalysis, ColocationCandidate, ShellProps } from "./shells/types";
import { colocationCoverage, computeStats, nearestValidators } from "@/lib/stats";
import type { ConfidenceTier, CountryCount, ProviderStake, ScanRun, StoredValidator } from "@/lib/types";

interface DesignShellProps {
  validators: StoredValidator[];
  total: number;
  countries: CountryCount[];
  providers: ProviderStake[];
  totalProviderStakeLamports: number;
  latestScan: ScanRun | null;
  backendError: string | null;
  filters: { country?: string; tier?: ConfidenceTier };
}

/**
 * Top-level page shell. Holds the two pieces of cross-cutting state — the
 * currently selected validator (drawer) and the candidate deployment pin —
 * and threads them into the single `GridModularShell` (Bento) layout.
 */
export function DesignShell(props: DesignShellProps) {
  const [selected, setSelected] = useState<StoredValidator | null>(null);
  const [candidate, setCandidate] = useState<ColocationCandidate | null>(null);

  const stats = useMemo(() => computeStats(props.validators), [props.validators]);

  const analysis: ColocationAnalysis | null = useMemo(() => {
    if (!candidate) return null;
    return {
      candidate,
      bands: colocationCoverage(props.validators, candidate, stats.totalSol),
      nearest: nearestValidators(props.validators, candidate, stats.totalSol, 12),
    };
  }, [candidate, props.validators, stats.totalSol]);

  const shellProps: ShellProps = {
    ...props,
    stats,
    candidate,
    onCandidateChange: setCandidate,
    analysis,
    onSelect: setSelected,
    selectedPubkey: selected?.pubkey ?? null,
  };

  return (
    <div className="relative flex min-h-screen flex-col">
      <GridModularShell {...shellProps} />
      <ValidatorDetail
        validator={selected}
        onClose={() => setSelected(null)}
        totalSol={stats.totalSol}
        candidate={candidate}
      />
    </div>
  );
}
