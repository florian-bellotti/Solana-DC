import type { ValidatorStats, NearestValidator, CoverageBand } from "@/lib/stats";
import type { ConfidenceTier, CountryCount, ScanRun, StoredValidator } from "@/lib/types";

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
  countries: CountryCount[];
  latestScan: ScanRun | null;
  backendError: string | null;
  filters: { country?: string; tier?: ConfidenceTier };
  stats: ValidatorStats;
  candidate: ColocationCandidate | null;
  onCandidateChange: (c: ColocationCandidate | null) => void;
  analysis: ColocationAnalysis | null;
  onSelect: (v: StoredValidator) => void;
  selectedPubkey: string | null;
}
