"use client";

import { useEffect, useMemo, useState } from "react";

import { ValidatorDetail } from "./ValidatorDetail";
import { GridModularShell } from "./shells/GridModularShell";
import type { ColocationAnalysis, ColocationCandidate, DashboardView, ShellProps } from "./shells/types";
import { colocationCoverage, computeDecentralization, computeStats, nearestValidators } from "@/lib/stats";
import type { ProviderStake, ScanRun, StoredValidator } from "@/lib/types";

interface DesignShellProps {
  validators: StoredValidator[];
  total: number;
  providers: ProviderStake[];
  totalProviderStakeLamports: number;
  latestScan: ScanRun | null;
  backendError: string | null;
  view: DashboardView;
  initialValidatorPubkey: string | null;
}

const VALIDATOR_PARAM = "validator";

/**
 * Top-level page shell. Holds the two pieces of cross-cutting state — the
 * currently selected validator (drawer) and the candidate deployment pin —
 * and threads them into the single `GridModularShell` (Bento) layout.
 */
export function DesignShell(props: DesignShellProps) {
  const initialSelected = useMemo<StoredValidator | null>(() => {
    if (!props.initialValidatorPubkey) return null;
    return props.validators.find((v) => v.pubkey === props.initialValidatorPubkey) ?? null;
    // Initial-mount lookup only; subsequent navigations are driven by user
    // clicks via setSelected, which writes the URL through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [selected, setSelected] = useState<StoredValidator | null>(initialSelected);
  const [candidate, setCandidate] = useState<ColocationCandidate | null>(null);

  // Mirror `selected` into the URL so the drawer is shareable. Uses the
  // History API directly rather than `router.replace` — the page is
  // `force-dynamic`, and a router push would re-fetch the entire validator
  // list just to open or close a drawer.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (selected) url.searchParams.set(VALIDATOR_PARAM, selected.pubkey);
    else url.searchParams.delete(VALIDATOR_PARAM);
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(null, "", next);
    }
  }, [selected]);

  // The deployment pin (and its "Reach" section) only makes sense in the
  // latency view, so clear it when the user toggles. Done during render via
  // the previous-prop pattern so React can restart cleanly without a wasted
  // commit + cascading effect.
  const [prevView, setPrevView] = useState(props.view);
  if (prevView !== props.view) {
    setPrevView(props.view);
    setCandidate(null);
    setSelected(null);
  }

  const stats = useMemo(() => computeStats(props.validators), [props.validators]);
  const decentralization = useMemo(
    () => computeDecentralization(props.validators, stats.totalSol, stats.topDatacenters, props.providers),
    [props.validators, stats.totalSol, stats.topDatacenters, props.providers],
  );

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
    decentralization,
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
