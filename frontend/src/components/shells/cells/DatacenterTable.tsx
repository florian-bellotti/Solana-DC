import { formatPct, type DatacenterRollup } from "@/lib/stats";

import { Cell } from "./Cell";

export function DatacenterTable({
  rows,
  startRank,
  cumulative,
  onPick,
}: {
  rows: DatacenterRollup[];
  startRank: number;
  cumulative: number[];
  onPick: (dc: DatacenterRollup) => void;
}) {
  if (rows.length === 0) return null;

  const maxShare = Math.max(...rows.map((r) => r.stakeShare));

  return (
    <Cell tone="white" pad={false}>
      <div
        className="grid border-b px-5 py-2.5 text-[10px] font-bold uppercase tracking-[0.2em]"
        style={{
          borderColor: "var(--border)",
          color: "var(--fg-muted)",
          gridTemplateColumns: "32px minmax(0,1fr) minmax(0,160px) 60px 90px 90px",
          gap: "16px",
        }}
      >
        <span>#</span>
        <span>Facility</span>
        <span>City · Country</span>
        <span className="text-right">Val</span>
        <span className="text-right">Stake</span>
        <span className="text-right">Cum.</span>
      </div>
      <ul>
        {rows.map((dc, idx) => {
          const rank = startRank + idx;
          const place = [dc.city, dc.country].filter(Boolean).join(", ") || "—";
          const share = dc.stakeShare;
          const cum = cumulative[idx] ?? 0;
          const barWidth = maxShare > 0 ? (share / maxShare) * 100 : 0;
          return (
            <li key={dc.key}>
              <button
                type="button"
                onClick={() => onPick(dc)}
                className="grid w-full items-center border-b px-5 py-3 text-left transition hover:bg-[color:var(--bg)]"
                style={{
                  borderColor: "var(--border)",
                  gridTemplateColumns: "32px minmax(0,1fr) minmax(0,160px) 60px 90px 90px",
                  gap: "16px",
                }}
              >
                <span
                  className="text-[11px] font-bold tabular-nums"
                  style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
                >
                  {String(rank).padStart(2, "0")}
                </span>
                <span
                  className="vm-display truncate text-sm font-bold"
                  style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
                  title={dc.name}
                >
                  {dc.name}
                </span>
                <span
                  className="truncate text-[11px] font-semibold uppercase tracking-[0.14em]"
                  style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                  title={place}
                >
                  {place}
                </span>
                <span
                  className="text-right text-xs tabular-nums"
                  style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                >
                  {dc.validators}
                </span>
                <span className="relative text-right">
                  <span
                    className="absolute inset-y-0 right-0 -z-0"
                    style={{
                      width: `${barWidth}%`,
                      background: "color-mix(in srgb, var(--accent-2) 18%, transparent)",
                      borderRadius: "3px",
                    }}
                  />
                  <span
                    className="vm-display relative z-10 tabular-nums"
                    style={{
                      color: "var(--accent-2)",
                      fontWeight: 800,
                      fontSize: 14,
                      letterSpacing: "-0.02em",
                    }}
                  >
                    {formatPct(share)}
                  </span>
                </span>
                <span
                  className="text-right text-xs font-semibold tabular-nums"
                  style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
                  title={`Top ${rank} facilities together hold ${formatPct(cum)} of stake`}
                >
                  {formatPct(cum)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Cell>
  );
}
