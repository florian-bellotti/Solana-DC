"use client";

import { useMemo, useState } from "react";

import { ThemeSwitcher } from "./ThemeSwitcher";
import { ValidatorDetail } from "./ValidatorDetail";
import { CompanionShell } from "./shells/CompanionShell";
import { CrimsonMonoShell } from "./shells/CrimsonMonoShell";
import { GridModularShell } from "./shells/GridModularShell";
import { HyperPopShell } from "./shells/HyperPopShell";
import type { ColocationAnalysis, ColocationCandidate, ShellProps } from "./shells/types";
import { useTheme } from "@/lib/theme-context";
import { colocationCoverage, computeStats, nearestValidators } from "@/lib/stats";
import type { ConfidenceTier, CountryCount, ScanRun, StoredValidator } from "@/lib/types";

interface DesignShellProps {
  validators: StoredValidator[];
  total: number;
  countries: CountryCount[];
  latestScan: ScanRun | null;
  backendError: string | null;
  filters: { country?: string; tier?: ConfidenceTier };
}

export function DesignShell(props: DesignShellProps) {
  const { theme } = useTheme();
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

  const Shell =
    theme.slug === "companion"
      ? CompanionShell
      : theme.slug === "hyper-pop"
      ? HyperPopShell
      : theme.slug === "crimson-mono"
      ? CrimsonMonoShell
      : GridModularShell;

  return (
    <div className="relative flex min-h-screen flex-col">
      <ThemeSwitcher />
      <Shell {...shellProps} />
      <ValidatorDetail
        validator={selected}
        onClose={() => setSelected(null)}
        totalSol={stats.totalSol}
        candidate={candidate}
      />
    </div>
  );
}
