import { approxLatencyMs, formatKm, formatPct, formatPlace, type NearestValidator } from "@/lib/stats";

import { SWATCHES } from "./tones";

export function NearestRow({
  rank,
  nearest,
  isSelected,
  onPick,
}: {
  rank: number;
  nearest: NearestValidator;
  isSelected: boolean;
  onPick: () => void;
}) {
  const v = nearest.validator;
  const place = formatPlace(v.location);
  const swatch = SWATCHES[(rank - 1) % SWATCHES.length];
  const shortPK = `${v.pubkey.slice(0, 6)}…${v.pubkey.slice(-4)}`;
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[36px_1fr_auto] items-center gap-x-3 gap-y-1 border-b px-4 py-3 text-left transition hover:opacity-80 sm:grid-cols-[40px_140px_1fr_140px_100px] sm:gap-4 sm:px-5"
        style={{
          borderColor: "var(--border)",
          background: isSelected ? "color-mix(in srgb, var(--accent) 25%, transparent)" : "transparent",
        }}
      >
        <span
          className="row-span-2 grid h-7 min-w-[28px] place-items-center px-2 text-[11px] font-bold sm:row-span-1"
          style={{ background: swatch.bg, color: swatch.fg, borderRadius: "6px" }}
        >
          {String(rank).padStart(2, "0")}
        </span>
        <span
          className="hidden text-xs tabular-nums sm:inline"
          style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
          title={v.pubkey}
        >
          {shortPK}
        </span>
        <div className="flex flex-col">
          <span
            className="vm-display text-sm font-bold"
            style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
          >
            {place}
          </span>
          <span
            className="text-[10px] font-bold uppercase tracking-[0.18em]"
            style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
          >
            <span className="sm:hidden">{shortPK} · </span>
            {v.confidence.tier}
          </span>
        </div>
        <span
          className="vm-display whitespace-nowrap text-right tabular-nums sm:order-last"
          style={{ color: "var(--accent-2)", letterSpacing: "-0.025em", fontWeight: 800, fontSize: 18 }}
        >
          {formatPct(nearest.stakeShare, 4)}
        </span>
        <span
          className="col-start-2 col-end-4 text-xs font-semibold tabular-nums sm:col-auto"
          style={{ color: "var(--fg-muted)" }}
        >
          {formatKm(nearest.distanceKm)} · {approxLatencyMs(nearest.distanceKm).toFixed(1)} ms
        </span>
      </button>
    </li>
  );
}
