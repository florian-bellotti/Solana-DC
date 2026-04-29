import type { ValidatorStats, NearestValidator, CoverageBand } from "@/lib/stats";
import type { ProviderStake, ScanRun, StoredValidator } from "@/lib/types";

export interface ColocationCandidate {
  lat: number;
  lon: number;
}

export interface ColocationAnalysis {
  candidate: ColocationCandidate;
  bands: CoverageBand[];
  nearest: NearestValidator[];
}

export interface ShellProps {
  validators: StoredValidator[];
  total: number;
  providers: ProviderStake[];
  totalProviderStakeLamports: number;
  latestScan: ScanRun | null;
  backendError: string | null;
  stats: ValidatorStats;
  candidate: ColocationCandidate | null;
  onCandidateChange: (c: ColocationCandidate | null) => void;
  analysis: ColocationAnalysis | null;
  onSelect: (v: StoredValidator) => void;
  selectedPubkey: string | null;
}
