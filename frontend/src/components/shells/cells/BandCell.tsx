import { formatKm, formatNumber, formatPct, type CoverageBand } from "@/lib/stats";

import { DotPattern } from "./Decorations";

export function BandCell({ band, swatch }: { band: CoverageBand; swatch: { bg: string; fg: string } }) {
  const ring = 80;
  const stroke = 8;
  const r = (ring - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = c * Math.min(1, band.stakeShare);
  return (
    <div
      className="relative overflow-hidden p-5"
      style={{
        background: swatch.bg,
        color: swatch.fg,
        borderRadius: "var(--radius-lg)",
        minHeight: 200,
      }}
    >
      <DotPattern color={swatch.fg} opacity={0.12} corner="tl" size={90} />
      <div className="relative z-10 flex items-baseline justify-between">
        <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.85 }}>
          Within
        </span>
        <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.85 }}>
          {formatKm(band.km)}
        </span>
      </div>
      <div className="relative z-10 mt-4 flex items-end justify-between gap-3">
        <div>
          <div
            className="vm-display"
            style={{
              fontSize: "clamp(36px, 5vw, 56px)",
              lineHeight: 0.95,
              fontWeight: 800,
              letterSpacing: "-0.045em",
            }}
          >
            {formatPct(band.stakeShare)}
          </div>
          <div className="mt-1 text-xs font-semibold" style={{ opacity: 0.85 }}>
            {formatNumber(band.validators)} val · ≈ {band.approxLatencyMs.toFixed(0)} ms
          </div>
        </div>
        <svg width={ring} height={ring} viewBox={`0 0 ${ring} ${ring}`} aria-hidden style={{ flexShrink: 0 }}>
          <circle cx={ring / 2} cy={ring / 2} r={r} fill="none" stroke={swatch.fg} strokeOpacity={0.25} strokeWidth={stroke} />
          <circle
            cx={ring / 2}
            cy={ring / 2}
            r={r}
            fill="none"
            stroke={swatch.fg}
            strokeWidth={stroke}
            strokeDasharray={`${dash} ${c}`}
            strokeLinecap="butt"
            transform={`rotate(-90 ${ring / 2} ${ring / 2})`}
          />
        </svg>
      </div>
    </div>
  );
}
