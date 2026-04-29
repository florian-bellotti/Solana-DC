"use client";

import { Filters } from "../Filters";
import { WorldMap } from "../WorldMap";
import {
  approxLatencyMs,
  formatKm,
  formatNumber,
  formatPct,
  formatSolShort,
} from "@/lib/stats";
import type { DatacenterRollup } from "@/lib/stats";
import type { ShellProps } from "./types";

export function HyperPopShell({
  validators,
  total,
  countries,
  filters,
  latestScan,
  stats,
  candidate,
  onCandidateChange,
  analysis,
  onSelect,
  selectedPubkey,
}: ShellProps) {
  const topDC = stats.topDatacenters.slice(0, 8);
  const topCum = topDC.reduce((s, d) => s + d.stakeShare, 0);
  const allSorted = [...validators].sort((a, b) => b.stake_lamports - a.stake_lamports);
  const date = latestScan
    ? new Date(latestScan.finished_at ?? latestScan.started_at).toUTCString().slice(5, 16)
    : "LIVE";

  return (
    <main className="relative w-full overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none fixed left-2 top-1/2 z-30 hidden -translate-y-1/2 -rotate-90 origin-center md:block"
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 800,
          color: "var(--accent-2)",
          letterSpacing: "0.4em",
          fontSize: 12,
        }}
      >
        SOLANA VALIDATOR ATLAS · SCANNED {date}
      </div>

      <div className="mx-auto flex max-w-[1280px] flex-col gap-12 px-6 pb-32 pt-20">
        {/* Hero */}
        <section className="relative">
          <span
            className="vm-display absolute -top-6 left-0 inline-block rotate-[-4deg] rounded-full border-4 px-4 py-1 text-sm font-black uppercase"
            style={{
              background: "var(--accent)",
              color: "var(--accent-fg)",
              borderColor: "var(--fg)",
            }}
          >
            Validator infrastructure · {date}
          </span>
          <h1
            className="vm-display"
            style={{
              fontSize: "clamp(72px, 14vw, 220px)",
              lineHeight: 0.82,
              fontWeight: 900,
              letterSpacing: "-0.06em",
              color: "var(--fg)",
            }}
          >
            <span style={{ color: "var(--accent)" }}>EVERY</span>
            <br />
            VALIDATOR.<br />
            <span
              className="inline-block rotate-[-2deg]"
              style={{ background: "var(--accent-2)", color: "var(--fg)", padding: "0 .12em" }}
            >
              LOCATED.
            </span>
          </h1>
          <p
            className="mt-8 max-w-[60ch] text-base md:text-lg"
            style={{ color: "var(--fg-muted)" }}
          >
            Solana mainnet validators, traced to their physical datacenter.
            Stake share equals leader-slot probability — drop a pin on the
            map and see how much stake sits within 100, 500, 1 000 and 3 000
            km of your point.
          </p>
        </section>

        {/* Tilted stat-stack */}
        <section className="grid grid-cols-2 gap-6 md:grid-cols-4">
          <PopCard
            rotate={-3}
            bg="var(--accent)"
            fg="var(--accent-fg)"
            headline={formatPct(stats.stakeShareByTier.datacenter)}
            label="RACK-PRECISE %"
          />
          <PopCard
            rotate={2}
            bg="var(--accent-2)"
            fg="var(--fg)"
            headline={formatSolShort(stats.totalSol)}
            label="SOL STAKED"
          />
          <PopCard
            rotate={-2}
            bg="var(--fg)"
            fg="var(--bg)"
            headline={formatNumber(stats.uniqueDatacenters)}
            label="DATACENTERS"
          />
          <PopCard
            rotate={3}
            bg="var(--accent)"
            fg="var(--accent-fg)"
            headline={topDC[0] ? formatPct(topDC[0].stakeShare) : "—"}
            label={topDC[0]?.city?.toUpperCase() ?? "LARGEST FACILITY"}
          />
        </section>

        {/* Filters */}
        <section
          className="rounded-[28px] border-4 px-6 py-5"
          style={{
            background: "var(--bg-elevated)",
            borderColor: "var(--fg)",
            boxShadow: "12px 12px 0 var(--accent)",
          }}
        >
          <h3
            className="vm-display mb-3 text-2xl font-black uppercase"
            style={{ color: "var(--fg)", letterSpacing: "-0.03em" }}
          >
            Filter validators
          </h3>
          <Filters countries={countries} initial={{ country: filters.country, tier: filters.tier }} />
        </section>

        {/* Map */}
        <section className="relative">
          <span
            className="vm-display absolute -top-6 right-4 z-10 inline-block rotate-[6deg] border-4 px-4 py-1 text-lg font-black uppercase"
            style={{
              background: "var(--accent-2)",
              color: "var(--fg)",
              borderColor: "var(--fg)",
            }}
          >
★ DROP A PIN ★
          </span>
          <div
            className="overflow-hidden rounded-[32px] border-[6px]"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--accent)",
              boxShadow: "16px 16px 0 var(--accent-2)",
            }}
          >
            <WorldMap
              validators={validators}
              onSelect={onSelect}
              selectedPubkey={selectedPubkey}
              candidate={candidate}
              onCandidateChange={onCandidateChange}
            />
          </div>
        </section>

        {/* Reach panel */}
        {analysis ? (
          <section>
            <h2
              className="vm-display mb-6"
              style={{
                fontSize: "clamp(48px, 8vw, 96px)",
                lineHeight: 0.92,
                fontWeight: 900,
                letterSpacing: "-0.05em",
                color: "var(--fg)",
              }}
            >
              <span style={{ color: "var(--accent)" }}>FROM HERE.</span>
              <br />
              STAKE WITHIN —
            </h2>
            <div className="grid grid-cols-2 gap-6 md:grid-cols-4">
              {analysis.bands.map((band, idx) => (
                <div
                  key={band.km}
                  className="rounded-[24px] border-4 p-5"
                  style={{
                    background: idx % 2 ? "var(--accent-2)" : "var(--accent)",
                    color: idx % 2 ? "var(--fg)" : "var(--accent-fg)",
                    borderColor: "var(--fg)",
                    boxShadow: "8px 8px 0 var(--fg)",
                    transform: `rotate(${idx % 2 ? -2 : 2}deg)`,
                  }}
                >
                  <div className="text-xs font-black uppercase tracking-[0.15em]">
                    {formatKm(band.km)} · {band.approxLatencyMs.toFixed(0)} ms
                  </div>
                  <div
                    className="vm-display mt-3"
                    style={{
                      fontSize: "clamp(40px, 5vw, 64px)",
                      lineHeight: 0.95,
                      letterSpacing: "-0.04em",
                      fontWeight: 900,
                    }}
                  >
                    {formatPct(band.stakeShare)}
                  </div>
                  <div className="mt-2 text-xs font-bold uppercase">
                    {formatNumber(band.validators)} validators
                  </div>
                </div>
              ))}
            </div>

            <h3
              className="vm-display mt-10 mb-4"
              style={{
                fontSize: "clamp(32px, 5vw, 56px)",
                lineHeight: 0.95,
                fontWeight: 900,
                letterSpacing: "-0.04em",
                color: "var(--fg)",
              }}
            >
              <span style={{ color: "var(--accent-2)" }}>NEAREST.</span> 8 VALIDATORS.
            </h3>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {analysis.nearest.slice(0, 8).map((n, idx) => {
                const v = n.validator;
                const tilt = ((idx * 7919) % 6) - 3;
                const place =
                  (v.location.datacenter?.name ??
                    [v.location.city, v.location.country].filter(Boolean).join(", ")) ||
                  "???";
                return (
                  <button
                    key={v.pubkey}
                    type="button"
                    onClick={() => onSelect(v)}
                    className="rounded-[20px] border-4 p-4 text-left transition hover:rotate-0 hover:translate-y-[-4px]"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--fg)",
                      boxShadow:
                        selectedPubkey === v.pubkey
                          ? "12px 12px 0 var(--accent)"
                          : "6px 6px 0 var(--fg)",
                      transform: `rotate(${tilt}deg)`,
                    }}
                  >
                    <div className="flex items-baseline justify-between">
                      <span
                        className="vm-display"
                        style={{ fontSize: 40, lineHeight: 1, fontWeight: 900, letterSpacing: "-0.04em", color: "var(--fg)" }}
                      >
                        #{String(idx + 1).padStart(2, "0")}
                      </span>
                      <span className="text-xs font-black uppercase" style={{ color: "var(--accent-2)" }}>
                        {formatKm(n.distanceKm)} · {approxLatencyMs(n.distanceKm).toFixed(1)} ms
                      </span>
                    </div>
                    <div
                      className="vm-display mt-2 text-lg font-black uppercase"
                      style={{ color: "var(--fg)", letterSpacing: "-0.03em" }}
                    >
                      {place}
                    </div>
                    <div
                      className="vm-display mt-2 text-2xl"
                      style={{ color: "var(--accent)", letterSpacing: "-0.04em", fontWeight: 900 }}
                    >
                      {formatPct(n.stakeShare)} · {formatSolShort(n.sol)} SOL
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Targets */}
        <section>
          <h2
            className="vm-display mb-6"
            style={{
              fontSize: "clamp(48px, 8vw, 96px)",
              lineHeight: 0.92,
              fontWeight: 900,
              letterSpacing: "-0.05em",
              color: "var(--fg)",
            }}
          >
            <span style={{ color: "var(--accent)" }}>{topDC.length} ROOMS.</span>
            <br />
            {formatPct(topCum)} OF STAKE.
          </h2>
          <p className="mb-6 text-base" style={{ color: "var(--fg-muted)" }}>
            These are the rooms. Tap one to teleport your candidate pin there.
          </p>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {topDC.map((dc, idx) => (
              <PopDCCard
                key={dc.key}
                rank={idx + 1}
                dc={dc}
                onPick={() => {
                  if (dc.latitude != null && dc.longitude != null) {
                    onCandidateChange({ lat: dc.latitude, lon: dc.longitude });
                    if (typeof window !== "undefined") {
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }
                  }
                }}
              />
            ))}
          </div>
          <p className="mt-6 text-sm" style={{ color: "var(--fg-muted)" }}>
            of {formatNumber(total)} validators · sniffed {date}
          </p>
        </section>

        {/* ───── ALL VALIDATORS — full ranked list ───── */}
        <section>
          <h2
            className="vm-display mb-6"
            style={{
              fontSize: "clamp(48px, 8vw, 96px)",
              lineHeight: 0.92,
              fontWeight: 900,
              letterSpacing: "-0.05em",
              color: "var(--fg)",
            }}
          >
            <span style={{ color: "var(--accent)" }}>ALL.</span>
            <br />
            {formatNumber(allSorted.length)} STAKERS.
          </h2>
          <p className="mb-5 text-base" style={{ color: "var(--fg-muted)" }}>
            Every mainnet validator, sorted by stake share. Click one to crack its card.
          </p>
          <div
            className="overflow-hidden rounded-[28px] border-4"
            style={{
              background: "var(--bg-elevated)",
              borderColor: "var(--fg)",
              boxShadow: "8px 8px 0 var(--accent-2)",
            }}
          >
            <ul>
              {allSorted.map((v, idx) => (
                <PopValidatorRow
                  key={v.pubkey}
                  rank={idx + 1}
                  validator={v}
                  totalSol={stats.totalSol}
                  isSelected={selectedPubkey === v.pubkey}
                  onPick={() => onSelect(v)}
                />
              ))}
            </ul>
          </div>
        </section>
      </div>
    </main>
  );
}

function PopValidatorRow({
  rank,
  validator,
  totalSol,
  isSelected,
  onPick,
}: {
  rank: number;
  validator: import("@/lib/types").StoredValidator;
  totalSol: number;
  isSelected: boolean;
  onPick: () => void;
}) {
  const sol = validator.stake_lamports / 1_000_000_000;
  const share = totalSol > 0 ? sol / totalSol : 0;
  const place =
    (validator.location.datacenter?.name ??
      [validator.location.city, validator.location.country].filter(Boolean).join(", ")) ||
    "???";
  const shortPK = `${validator.pubkey.slice(0, 6)}…${validator.pubkey.slice(-4)}`;
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[56px_140px_1fr_120px_120px] items-center gap-4 border-b-2 px-5 py-3 text-left transition hover:opacity-80"
        style={{
          borderColor: "var(--fg)",
          background: isSelected ? "var(--accent)" : "transparent",
          color: isSelected ? "var(--accent-fg)" : "var(--fg)",
        }}
      >
        <span
          className="vm-display"
          style={{
            fontSize: 22,
            lineHeight: 1,
            fontWeight: 900,
            letterSpacing: "-0.03em",
            color: "var(--fg)",
          }}
        >
          #{String(rank).padStart(3, "0")}
        </span>
        <span
          className="text-xs tabular-nums"
          style={{ fontFamily: "var(--font-mono)", opacity: 0.85 }}
          title={validator.pubkey}
        >
          {shortPK}
        </span>
        <div className="min-w-0 flex flex-col">
          <span
            className="vm-display truncate text-base font-black uppercase"
            style={{ letterSpacing: "-0.025em" }}
          >
            {place}
          </span>
          <span className="text-[10px] font-black uppercase" style={{ opacity: 0.6 }}>
            {validator.confidence.tier}
            {validator.location.asn ? ` · AS${validator.location.asn.number}` : ""}
            {validator.delinquent ? " · DEAD" : ""}
          </span>
        </div>
        <span
          className="vm-display text-right tabular-nums"
          style={{
            color: isSelected ? "var(--accent-fg)" : "var(--accent)",
            fontSize: 22,
            letterSpacing: "-0.04em",
            fontWeight: 900,
          }}
        >
          {`${(share * 100).toFixed(4)}%`}
        </span>
        <span
          className="text-xs font-bold tabular-nums"
          style={{ fontFamily: "var(--font-mono)", opacity: 0.85 }}
        >
          {sol >= 1_000_000 ? `${(sol / 1_000_000).toFixed(2)}M` : sol >= 1_000 ? `${(sol / 1_000).toFixed(1)}k` : sol.toFixed(0)} SOL
        </span>
      </button>
    </li>
  );
}

function PopCard({
  rotate,
  bg,
  fg,
  headline,
  label,
}: {
  rotate: number;
  bg: string;
  fg: string;
  headline: string;
  label: string;
}) {
  return (
    <div
      className="rounded-[24px] border-4 p-5 transition hover:rotate-0 hover:translate-y-[-4px]"
      style={{
        background: bg,
        color: fg,
        borderColor: "var(--fg)",
        boxShadow: "8px 8px 0 var(--fg)",
        transform: `rotate(${rotate}deg)`,
      }}
    >
      <div
        className="vm-display"
        style={{ fontSize: "clamp(36px, 4vw, 56px)", lineHeight: 0.95, letterSpacing: "-0.04em", fontWeight: 900 }}
      >
        {headline}
      </div>
      <div className="mt-2 text-[11px] font-black uppercase tracking-[0.15em]">{label}</div>
    </div>
  );
}

function PopDCCard({
  rank,
  dc,
  onPick,
}: {
  rank: number;
  dc: DatacenterRollup;
  onPick: () => void;
}) {
  const tilt = ((rank * 7919) % 6) - 3;
  return (
    <button
      type="button"
      onClick={onPick}
      className="block text-left transition hover:rotate-0 hover:translate-y-[-6px]"
      style={{ transform: `rotate(${tilt}deg)` }}
    >
      <div
        className="rounded-[24px] border-4 p-5"
        style={{
          background: rank % 2 ? "var(--accent)" : "var(--accent-2)",
          color: rank % 2 ? "var(--accent-fg)" : "var(--fg)",
          borderColor: "var(--fg)",
          boxShadow: "8px 8px 0 var(--fg)",
        }}
      >
        <div className="flex items-baseline justify-between">
          <span
            className="vm-display"
            style={{ fontSize: 56, lineHeight: 1, fontWeight: 900, letterSpacing: "-0.05em" }}
          >
            #{String(rank).padStart(2, "0")}
          </span>
          <span className="text-xs font-black uppercase">{dc.validators} val</span>
        </div>
        <div
          className="vm-display mt-3 text-2xl font-black uppercase"
          style={{ letterSpacing: "-0.03em" }}
        >
          {dc.name}
        </div>
        <div className="mt-1 text-xs font-bold uppercase" style={{ opacity: 0.85 }}>
          {dc.city} · {dc.country}
        </div>
        <div
          className="vm-display mt-4 text-3xl font-black"
          style={{ letterSpacing: "-0.04em" }}
        >
          {formatPct(dc.stakeShare)} <span className="text-sm">stake</span>
        </div>
        <div className="mt-1 text-xs font-bold uppercase" style={{ opacity: 0.7 }}>
          {formatSolShort(dc.totalSol)} SOL
        </div>
      </div>
    </button>
  );
}
