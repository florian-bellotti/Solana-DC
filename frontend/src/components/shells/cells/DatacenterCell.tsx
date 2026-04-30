import { formatPct, type DatacenterRollup } from "@/lib/stats";

import { DotPattern } from "./Decorations";

export function DatacenterCell({
  rank,
  dc,
  cumulative,
  span,
  swatch,
  onPick,
}: {
  rank: number;
  dc: DatacenterRollup;
  cumulative: number;
  span: string;
  swatch: { bg: string; fg: string };
  onPick: () => void;
}) {
  return (
    <button type="button" onClick={onPick} className={`group ${span} h-full text-left`}>
      <div
        className="relative h-full overflow-hidden transition-transform group-hover:-translate-y-1"
        style={{
          background: swatch.bg,
          color: swatch.fg,
          borderRadius: "var(--radius-lg)",
          padding: "clamp(20px, 2.2vw, 28px)",
          minHeight: rank <= 2 ? 240 : 180,
        }}
      >
        {rank <= 4 ? <DotPattern color={swatch.fg} opacity={0.12} corner="br" size={100} /> : null}
        <div className="relative z-10 flex h-full flex-col justify-between gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <span
              className="text-[10px] font-bold uppercase tracking-[0.2em]"
              style={{ opacity: 0.7 }}
            >
              #{String(rank).padStart(2, "0")} · {dc.validators} val
            </span>
            <span
              className="text-[10px] font-bold uppercase tracking-[0.2em]"
              style={{ opacity: 0.7 }}
              title={`Top ${rank} facilities together hold ${formatPct(cumulative)} of stake`}
            >
              top {rank} = {formatPct(cumulative)}
            </span>
          </div>
          <div>
            <div
              className="vm-display"
              style={{
                fontSize: "clamp(22px, 2.6vw, 34px)",
                lineHeight: 1.05,
                fontWeight: 800,
                letterSpacing: "-0.03em",
              }}
            >
              {dc.name}
            </div>
            <div className="mt-1 text-xs font-semibold" style={{ opacity: 0.85 }}>
              {[dc.city, dc.country].filter(Boolean).join(", ") || "—"}
            </div>
          </div>
          <div
            className="vm-display"
            style={{
              fontSize: rank <= 2 ? "clamp(48px, 5.5vw, 76px)" : "clamp(32px, 4vw, 48px)",
              lineHeight: 0.95,
              fontWeight: 800,
              letterSpacing: "-0.045em",
            }}
          >
            {formatPct(dc.stakeShare)}
          </div>
        </div>
      </div>
    </button>
  );
}
