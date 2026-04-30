import { formatNumber, formatPct, type UnderRepresentedMarket } from "@/lib/stats";
import { countryName } from "@/lib/geo";

import { Cell } from "./Cell";
import { SectionHeader } from "./SectionHeader";
import { SWATCHES } from "./tones";

export function UnderRepresented({
  index,
  markets,
}: {
  index: number;
  markets: UnderRepresentedMarket[];
}) {
  return (
    <section>
      <SectionHeader
        index={index}
        label="Underserved markets"
        sub={`${markets.length} major economies have no real validator footprint`}
      />
      <Cell tone="white" pad={false}>
        <ul className="flex flex-col">
          {markets.map((m, idx) => (
            <UnderRepresentedRow key={m.code} rank={idx + 1} market={m} />
          ))}
        </ul>
      </Cell>
    </section>
  );
}

function UnderRepresentedRow({
  rank,
  market,
}: {
  rank: number;
  market: UnderRepresentedMarket;
}) {
  const swatch = SWATCHES[(rank - 1) % SWATCHES.length];
  const isZero = market.validators === 0;
  return (
    <li className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
      <div className="grid grid-cols-[36px_1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 sm:grid-cols-[40px_1fr_120px_120px] sm:gap-4 sm:px-5">
        <span
          className="grid h-7 min-w-[28px] place-items-center px-2 text-[11px] font-bold"
          style={{ background: swatch.bg, color: swatch.fg, borderRadius: "6px" }}
        >
          {String(rank).padStart(2, "0")}
        </span>
        <div className="flex min-w-0 flex-col">
          <span
            className="vm-display truncate text-sm font-bold"
            style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
          >
            {countryName(market.code)}
          </span>
          <span
            className="truncate text-[10px] font-bold uppercase tracking-[0.18em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            {market.code} · {formatNumber(market.population_m)}M people
          </span>
        </div>
        <span
          className="hidden whitespace-nowrap text-right tabular-nums sm:inline"
          style={{
            color: isZero ? "var(--danger)" : "var(--accent-2)",
            fontFamily: "var(--font-mono)",
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {market.validators === 0 ? "0 validators" : `${market.validators} validator`}
        </span>
        <span
          className="col-start-2 col-end-4 whitespace-nowrap text-right tabular-nums sm:col-auto"
          style={{ color: "var(--fg-muted)", fontSize: 12, fontWeight: 600 }}
        >
          {formatPct(market.stakeShare)} of stake
        </span>
      </div>
    </li>
  );
}
