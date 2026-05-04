import { formatPct, formatPlace, formatSolShort } from "@/lib/stats";
import type { StoredValidator } from "@/lib/types";

import { LAMPORTS_PER_SOL, SWATCHES } from "./tones";

export function ValidatorRow({
  rank,
  validator,
  totalSol,
  isSelected,
  onPick,
}: {
  rank: number;
  validator: StoredValidator;
  totalSol: number;
  isSelected: boolean;
  onPick: () => void;
}) {
  const sol = validator.stake_lamports / LAMPORTS_PER_SOL;
  const share = totalSol > 0 ? sol / totalSol : 0;
  const place = formatPlace(validator.location);
  const swatch = SWATCHES[(rank - 1) % SWATCHES.length];
  const shortPK = `${validator.pubkey.slice(0, 6)}…${validator.pubkey.slice(-4)}`;
  // Stakewiz name when registered; truncated pubkey otherwise. Most
  // top-stake operators publish a name; long-tail unstaked / private
  // validators commonly don't.
  const primaryLabel = validator.name?.trim() || shortPK;

  // Renders just the `<button>` — the consumer (ValidatorList for the
  // virtualised case, or any future plain `<ul>`) wraps in the appropriate
  // semantic element.
  return (
    <button
      type="button"
      onClick={onPick}
      className="grid w-full grid-cols-[36px_1fr_auto] items-center gap-x-3 gap-y-1 border-b px-4 py-3 text-left transition hover:opacity-80 sm:grid-cols-[40px_140px_1fr_120px_100px] sm:gap-4 sm:px-5"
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
        title={validator.pubkey}
      >
        {shortPK}
      </span>
      <div className="flex min-w-0 flex-col">
        <span
          className="vm-display truncate text-sm font-bold"
          style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
          title={validator.name ? `${validator.name} · ${validator.pubkey}` : validator.pubkey}
        >
          {primaryLabel}
        </span>
        <span
          className="truncate text-[10px] font-bold uppercase tracking-[0.18em]"
          style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
        >
          <span className="sm:hidden">{shortPK} · </span>
          {place}
          {` · ${validator.confidence.tier}`}
          {validator.location.asn ? ` · AS${validator.location.asn.number}` : ""}
          {validator.delinquent ? " · delinquent" : ""}
        </span>
      </div>
      <span
        className="vm-display whitespace-nowrap text-right tabular-nums"
        style={{ color: "var(--accent-2)", letterSpacing: "-0.025em", fontWeight: 800, fontSize: 18 }}
      >
        {formatPct(share, 4)}
      </span>
      <span
        className="col-start-2 col-end-4 whitespace-nowrap text-xs font-semibold tabular-nums sm:col-auto sm:text-right"
        style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
      >
        {formatSolShort(sol)} SOL
      </span>
    </button>
  );
}
