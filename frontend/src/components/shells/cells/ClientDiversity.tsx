"use client";

import { useRouter, useSearchParams } from "next/navigation";

import { formatNumber, formatPct, formatSolShort, type ClientRollup, type ClientVersionRollup } from "@/lib/stats";

import { Cell } from "./Cell";
import { SWATCHES } from "./tones";

/**
 * Stake share per validator client. The toggle flips between two slicings
 * of the same data:
 *
 *  - **Client** — Agave / Frankendancer / Firedancer / Unknown. Solana
 *    finalises with ⅔ stake, so a client above 66 % is a chain-halt risk
 *    if a critical bug ships in that codebase.
 *  - **Version** — each `(client, semver)` pair is its own bucket. Surfaces
 *    upgrade-cycle risk: a single release with > 33 % share means a bad
 *    upgrade can cripple finality before the network drains the version.
 *
 * The headline cell tracks whichever grouping is selected so the
 * concentration callout matches what's listed underneath. Version mode
 * caps at 15 rows + a "rest" rollup so a long-tail of one-off versions
 * doesn't dominate the section.
 */
type ClientGrouping = "client" | "version";

const VERSION_ROW_LIMIT = 15;

export function ClientDiversity({
  index,
  clients,
  clientVersions,
  identifiedShare,
}: {
  index: number;
  clients: ClientRollup[];
  clientVersions: ClientVersionRollup[];
  identifiedShare: number;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const grouping: ClientGrouping = searchParams.get("grouping") === "version" ? "version" : "client";
  const setGrouping = (next: ClientGrouping) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "client") {
      params.delete("grouping");
    } else {
      params.set("grouping", next);
    }
    const qs = params.toString();
    router.push(qs ? `?${qs}` : "?", { scroll: false });
  };

  // Truncate the version list and roll the tail into a single "Other …"
  // line so the section stays scannable even when ~50 distinct versions
  // are reported.
  const visibleVersions = clientVersions.slice(0, VERSION_ROW_LIMIT);
  const tailVersions = clientVersions.slice(VERSION_ROW_LIMIT);
  const tailValidators = tailVersions.reduce((acc, v) => acc + v.validators, 0);
  const tailSol = tailVersions.reduce((acc, v) => acc + v.totalSol, 0);
  const tailShare = tailVersions.reduce((acc, v) => acc + v.stakeShare, 0);

  const top: { primary: string; secondary?: string; validators: number; totalSol: number; stakeShare: number } | null =
    grouping === "client"
      ? clients[0]
        ? {
            primary: clients[0].client,
            validators: clients[0].validators,
            totalSol: clients[0].totalSol,
            stakeShare: clients[0].stakeShare,
          }
        : null
      : clientVersions[0]
        ? {
            primary: clientVersions[0].version ? `v${clientVersions[0].version}` : "no version reported",
            secondary: clientVersions[0].client,
            validators: clientVersions[0].validators,
            totalSol: clientVersions[0].totalSol,
            stakeShare: clientVersions[0].stakeShare,
          }
        : null;

  // Client mode warns at the supermajority threshold (⅔, chain-halt).
  // Version mode warns at the safety threshold (⅓, the share that can
  // stall finality if it goes bad). Different risks, different bars.
  const overConcentrated = top
    ? grouping === "client"
      ? top.stakeShare > 0.66
      : top.stakeShare > 0.33
    : false;

  const sub =
    grouping === "client"
      ? `Stake by validator client · ${formatPct(identifiedShare)} of stake runs an identified client`
      : `Stake by client + version · ${formatNumber(clientVersions.length)} distinct versions in flight`;

  return (
    <section>
      <div className="mb-3 flex flex-col gap-2 px-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3">
          <div className="flex items-baseline gap-3">
            <span
              className="grid h-7 min-w-[28px] place-items-center px-2 text-[11px] font-bold"
              style={{ background: "#0a0a0a", color: "var(--accent)", borderRadius: "6px" }}
            >
              {String(index).padStart(2, "0")}
            </span>
            <h2
              className="vm-display text-xl sm:text-2xl"
              style={{ color: "var(--fg)", letterSpacing: "-0.03em", fontWeight: 800 }}
            >
              Client diversity
            </h2>
          </div>
          <span className="text-xs font-medium" style={{ color: "var(--fg-muted)" }}>
            <span className="hidden sm:inline">— </span>
            {sub}
          </span>
        </div>
        <ClientGroupingToggle grouping={grouping} onChange={setGrouping} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
        <Cell tone={overConcentrated ? "yellow" : "white"} pad>
          <div className="flex flex-col gap-1">
            <span
              className="text-[10px] font-bold uppercase tracking-[0.18em]"
              style={{ color: overConcentrated ? "rgba(0,0,0,0.65)" : "var(--fg-subtle)" }}
            >
              {grouping === "client" ? "Dominant client" : "Dominant version"}
            </span>
            <span
              className="vm-display text-3xl tabular-nums"
              style={{ letterSpacing: "-0.025em", fontWeight: 800 }}
            >
              {top ? formatPct(top.stakeShare) : "—"}
            </span>
            <span className="text-sm font-semibold" style={{ fontFamily: "var(--font-mono)" }}>
              {top?.primary ?? "—"}
            </span>
            {top?.secondary ? (
              <span
                className="text-[10px] font-bold uppercase tracking-[0.18em]"
                style={{ color: overConcentrated ? "rgba(0,0,0,0.65)" : "var(--fg-subtle)" }}
              >
                {top.secondary}
              </span>
            ) : null}
            <span
              className="text-xs"
              style={{ color: overConcentrated ? "rgba(0,0,0,0.65)" : "var(--fg-muted)" }}
            >
              {top
                ? `${formatNumber(top.validators)} validators · ${formatSolShort(top.totalSol)} SOL`
                : ""}
            </span>
            {overConcentrated ? (
              <span
                className="mt-2 text-[10px] font-bold uppercase tracking-[0.18em]"
                style={{ color: "rgba(0,0,0,0.75)" }}
              >
                {grouping === "client"
                  ? "Above ⅔ supermajority — single-client bug = chain halt risk"
                  : "Above ⅓ — bad upgrade in this version can stall finality"}
              </span>
            ) : null}
          </div>
        </Cell>
        <Cell tone="white" pad={false}>
          <ul className="flex flex-col">
            {grouping === "client"
              ? clients.map((c, idx) => (
                  <ClientRow
                    key={c.client}
                    rank={idx + 1}
                    primary={c.client}
                    secondary={`${formatNumber(c.validators)} validators`}
                    stakeShare={c.stakeShare}
                    totalSol={c.totalSol}
                    swatch={SWATCHES[idx % SWATCHES.length]}
                  />
                ))
              : (
                  <>
                    {visibleVersions.map((cv, idx) => (
                      <ClientRow
                        key={`${cv.client}|${cv.version ?? ""}`}
                        rank={idx + 1}
                        primary={cv.version ? `v${cv.version}` : "no version reported"}
                        secondary={`${cv.client} · ${formatNumber(cv.validators)} validators`}
                        stakeShare={cv.stakeShare}
                        totalSol={cv.totalSol}
                        swatch={SWATCHES[idx % SWATCHES.length]}
                      />
                    ))}
                    {tailVersions.length > 0 ? (
                      <ClientRow
                        key="__tail__"
                        rank={visibleVersions.length + 1}
                        primary={`${tailVersions.length} more versions`}
                        secondary={`combined · ${formatNumber(tailValidators)} validators`}
                        stakeShare={tailShare}
                        totalSol={tailSol}
                        swatch={SWATCHES[visibleVersions.length % SWATCHES.length]}
                        muted
                      />
                    ) : null}
                  </>
                )}
          </ul>
        </Cell>
      </div>
    </section>
  );
}

function ClientGroupingToggle({
  grouping,
  onChange,
}: {
  grouping: ClientGrouping;
  onChange: (next: ClientGrouping) => void;
}) {
  const options: { value: ClientGrouping; label: string }[] = [
    { value: "client", label: "Client" },
    { value: "version", label: "Version" },
  ];
  return (
    <div
      role="group"
      aria-label="Client grouping"
      className="inline-flex items-stretch gap-1 self-start rounded-[var(--radius)] border p-0.5"
      style={{ borderColor: "var(--border)", background: "var(--bg-elevated)" }}
    >
      {options.map((opt) => {
        const active = opt.value === grouping;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className="px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] transition-colors"
            style={{
              background: active ? "#0a0a0a" : "transparent",
              color: active ? "var(--accent)" : "var(--fg-muted)",
              borderRadius: "calc(var(--radius) - 2px)",
              cursor: "pointer",
              WebkitTapHighlightColor: "transparent",
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function ClientRow({
  rank,
  primary,
  secondary,
  stakeShare,
  totalSol,
  swatch,
  muted = false,
}: {
  rank: number;
  primary: string;
  secondary: string;
  stakeShare: number;
  totalSol: number;
  swatch: { bg: string; fg: string };
  muted?: boolean;
}) {
  const widthPct = Math.max(0, Math.min(100, stakeShare * 100));
  return (
    <li className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
      <div className="grid grid-cols-[36px_1fr_auto] items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:grid-cols-[44px_1fr_120px_72px_84px] sm:gap-3">
        <span
          className="row-span-2 grid h-7 place-items-center px-1 text-[11px] font-bold sm:row-span-1"
          style={{
            background: muted ? "var(--border)" : swatch.bg,
            color: muted ? "var(--fg-muted)" : swatch.fg,
            borderRadius: "6px",
          }}
        >
          {String(rank).padStart(2, "0")}
        </span>
        <div className="flex min-w-0 flex-col">
          <span
            className="vm-display truncate text-sm font-bold"
            style={{
              color: muted ? "var(--fg-muted)" : "var(--fg)",
              letterSpacing: "-0.015em",
              fontFamily: "var(--font-mono)",
            }}
          >
            {primary}
          </span>
          <span
            className="text-[10px] font-bold uppercase tracking-[0.18em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            {secondary}
          </span>
        </div>
        <span
          className="vm-display whitespace-nowrap text-right tabular-nums"
          style={{
            color: muted ? "var(--fg-muted)" : "var(--accent-2)",
            letterSpacing: "-0.025em",
            fontWeight: 800,
            fontSize: 16,
          }}
        >
          {formatPct(stakeShare)}
        </span>
        <div
          className="col-start-2 col-end-4 h-2 w-full sm:col-start-3 sm:col-end-4 sm:h-2.5"
          style={{ background: "var(--border)", borderRadius: "999px", order: 0 }}
        >
          <div
            className="h-full"
            style={{
              width: `${widthPct}%`,
              background: muted ? "var(--fg-muted)" : swatch.bg,
              borderRadius: "999px",
            }}
          />
        </div>
        <span
          className="hidden whitespace-nowrap text-right text-xs font-semibold tabular-nums sm:inline"
          style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
        >
          {formatSolShort(totalSol)} SOL
        </span>
      </div>
    </li>
  );
}
