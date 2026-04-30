import { formatNumber, formatPct, formatSolShort } from "@/lib/stats";
import type { ProviderStake } from "@/lib/types";

import { Cell } from "./Cell";
import { SectionHeader } from "./SectionHeader";
import { LAMPORTS_PER_SOL, SWATCHES } from "./tones";

/// Single-provider stake share above which the section renders an explicit
/// chain-halt warning banner. 50 % is the Byzantine-fault threshold for
/// availability — past it, one operator's outage takes the network with it.
const OVER_CONCENTRATED_THRESHOLD = 0.5;

/**
 * Stake share per hosting provider. Surfaces concentration risk: on Solana
 * mainnet the top provider currently hosts a majority of stake — a single
 * point of failure worth knowing whether you're staking, operating a node,
 * or planning where to put neighbouring infrastructure.
 *
 * When the largest provider crosses {@link OVER_CONCENTRATED_THRESHOLD},
 * an explicit warning banner is rendered above the section so the risk
 * doesn't read as a stylistic colour change alone.
 */
export function ProviderConcentration({
  index,
  providers,
  totalStakeLamports,
}: {
  index: number;
  providers: ProviderStake[];
  totalStakeLamports: number;
}) {
  const top = providers[0];
  const topShare = top ? top.stake_lamports / totalStakeLamports : 0;
  const overConcentrated = topShare > OVER_CONCENTRATED_THRESHOLD;
  return (
    <section>
      <SectionHeader
        index={index}
        label="Hosting concentration"
        sub={`Stake share by provider, attributed by TPU IP · top ${providers.length} of many`}
      />
      {overConcentrated && top ? (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border px-4 py-3 text-xs sm:text-sm"
          style={{
            borderColor: "var(--danger)",
            background: "color-mix(in srgb, var(--danger) 10%, var(--bg-elevated))",
            color: "var(--fg)",
            borderRadius: "var(--radius)",
          }}
        >
          <span
            className="vm-display text-[10px] font-bold uppercase tracking-[0.22em]"
            style={{ color: "var(--danger)" }}
          >
            ⚠ Single-operator chain-halt risk
          </span>
          <span style={{ color: "var(--fg)" }}>
            <span className="font-semibold" style={{ fontFamily: "var(--font-mono)" }}>
              {top.provider}
            </span>{" "}
            hosts{" "}
            <span className="vm-display font-semibold" style={{ color: "var(--danger)" }}>
              {formatPct(topShare)}
            </span>{" "}
            of staked validators — outage or coordinated action at this provider would stall finality.
          </span>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
        <Cell tone={overConcentrated ? "yellow" : "white"} pad>
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: overConcentrated ? "rgba(0,0,0,0.65)" : "var(--fg-subtle)" }}>
              Largest provider
            </span>
            <span className="vm-display text-3xl tabular-nums" style={{ letterSpacing: "-0.025em", fontWeight: 800 }}>
              {top ? formatPct(topShare) : "—"}
            </span>
            <span className="text-sm font-semibold" style={{ fontFamily: "var(--font-mono)" }}>
              {top?.provider ?? "—"}
            </span>
            <span className="text-xs" style={{ color: overConcentrated ? "rgba(0,0,0,0.65)" : "var(--fg-muted)" }}>
              {top ? `${formatNumber(top.validators)} validators · ${formatSolShort(top.stake_lamports / LAMPORTS_PER_SOL)} SOL` : ""}
            </span>
          </div>
        </Cell>
        <Cell tone="white" pad={false}>
          <ul className="flex flex-col">
            {providers.map((p, idx) => (
              <ProviderRow
                key={p.provider}
                rank={idx + 1}
                provider={p}
                share={p.stake_lamports / totalStakeLamports}
                swatch={SWATCHES[idx % SWATCHES.length]}
              />
            ))}
          </ul>
        </Cell>
      </div>
    </section>
  );
}

function ProviderRow({
  rank,
  provider,
  share,
  swatch,
}: {
  rank: number;
  provider: ProviderStake;
  share: number;
  swatch: { bg: string; fg: string };
}) {
  const sol = provider.stake_lamports / LAMPORTS_PER_SOL;
  const widthPct = Math.max(0, Math.min(100, share * 100));
  return (
    <li className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
      <div className="grid grid-cols-[36px_1fr_auto] items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:grid-cols-[44px_1fr_120px_72px_84px] sm:gap-3">
        <span
          className="row-span-2 grid h-7 place-items-center px-1 text-[11px] font-bold sm:row-span-1"
          style={{ background: swatch.bg, color: swatch.fg, borderRadius: "6px" }}
        >
          {String(rank).padStart(2, "0")}
        </span>
        <div className="flex min-w-0 flex-col">
          <span
            className="vm-display truncate text-sm font-bold"
            style={{ color: "var(--fg)", letterSpacing: "-0.015em", fontFamily: "var(--font-mono)" }}
          >
            {provider.provider}
          </span>
          <span
            className="text-[10px] font-bold uppercase tracking-[0.18em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            {formatNumber(provider.validators)} validators
          </span>
        </div>
        <span
          className="vm-display whitespace-nowrap text-right tabular-nums"
          style={{ color: "var(--accent-2)", letterSpacing: "-0.025em", fontWeight: 800, fontSize: 16 }}
        >
          {formatPct(share)}
        </span>
        {/* Inline bar — full row on mobile, dedicated column on sm+ */}
        <div
          className="col-start-2 col-end-4 h-2 w-full sm:col-start-3 sm:col-end-4 sm:h-2.5"
          style={{ background: "var(--border)", borderRadius: "999px", order: 0 }}
        >
          <div
            className="h-full"
            style={{ width: `${widthPct}%`, background: swatch.bg, borderRadius: "999px" }}
          />
        </div>
        <span
          className="hidden whitespace-nowrap text-right text-xs font-semibold tabular-nums sm:inline"
          style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
        >
          {formatSolShort(sol)} SOL
        </span>
      </div>
    </li>
  );
}
