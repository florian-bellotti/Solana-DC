import type { ConfidenceTier } from "@/lib/types";

const TIER_VAR: Record<ConfidenceTier, string> = {
  datacenter: "var(--confidence-datacenter)",
  city: "var(--confidence-city)",
  country: "var(--confidence-country)",
  unknown: "var(--confidence-unknown)",
};

const LABELS: Record<ConfidenceTier, string> = {
  datacenter: "Datacenter",
  city: "City",
  country: "Country",
  unknown: "Unknown",
};

export function ConfidenceBadge({ tier, score }: { tier: ConfidenceTier; score: number }) {
  const color = TIER_VAR[tier];
  return (
    <span
      className="inline-flex items-center gap-1 border px-2 py-0.5 text-xs font-medium"
      style={{
        borderColor: color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        color: color,
        borderRadius: "var(--radius-pill)",
      }}
    >
      <span>{LABELS[tier]}</span>
      <span style={{ fontFamily: "var(--font-mono)", opacity: 0.75 }}>{score.toFixed(2)}</span>
    </span>
  );
}
