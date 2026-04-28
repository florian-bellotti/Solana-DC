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

const LAMPORTS_PER_SOL = 1_000_000_000;

export function CrimsonMonoShell({
  validators,
  total,
  countries,
  filters,
  latestScan,
  backendError,
  stats,
  candidate,
  onCandidateChange,
  analysis,
  onSelect,
  selectedPubkey,
}: ShellProps) {
  const topDC = stats.topDatacenters.slice(0, 10);
  const topCum = topDC.reduce((s, d) => s + d.stakeShare, 0);
  const cumulativeAt: number[] = [];
  topDC.reduce((acc, d) => {
    const next = acc + d.stakeShare;
    cumulativeAt.push(next);
    return next;
  }, 0);
  const top16Validators = [...validators]
    .sort((a, b) => b.stake_lamports - a.stake_lamports)
    .slice(0, 16);

  const issue = latestScan
    ? new Date(latestScan.finished_at ?? latestScan.started_at).toISOString().slice(0, 10).replace(/-/g, ".")
    : "—";

  return (
    <main
      className="mx-auto flex w-full max-w-[1080px] flex-col gap-20 px-8 pb-24 pt-10"
      style={{ color: "var(--fg)" }}
    >
      {/* Masthead */}
      <header
        className="flex items-baseline justify-between gap-4 border-t-2 border-b pt-4 text-[10px] uppercase tracking-[0.3em]"
        style={{ borderColor: "var(--border-strong)", color: "var(--fg)" }}
      >
        <span style={{ color: "var(--accent)" }}>Validator-Map</span>
        <span style={{ color: "var(--fg-muted)" }}>The HFT colocation atlas</span>
        <span style={{ color: "var(--fg-muted)" }}>No. 01 · {issue}</span>
      </header>

      {/* §01 Hero */}
      <section className="grid grid-cols-12 gap-6">
        <div className="col-span-12 md:col-span-2">
          <span
            className="vm-display text-[11px] uppercase tracking-[0.3em]"
            style={{ color: "var(--accent)" }}
          >
            §01 · Thesis
          </span>
        </div>
        <div className="col-span-12 md:col-span-9">
          <h1
            className="vm-display text-[clamp(56px,9vw,128px)] leading-[0.92]"
            style={{ color: "var(--fg)", letterSpacing: "-0.045em", fontWeight: 700 }}
          >
            Win the next<br />
            <span style={{ color: "var(--accent)" }}>{topDC[0]?.city ?? "block"}</span><br />
            by sitting<br />
            inside it.
          </h1>
          <p className="mt-8 max-w-[52ch] text-[15px] leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            Validators with more stake produce more leader slots. Co-locate close to where the
            heaviest stake actually sits and you cut the round-trip on the blocks that matter.
            Drop a pin on the map; this issue tells you what you&apos;d reach.
          </p>
          {backendError ? (
            <p className="mt-4 text-xs" style={{ color: "var(--danger)" }}>
              Backend unreachable: <code style={{ fontFamily: "var(--font-mono)" }}>{backendError}</code>
            </p>
          ) : null}
        </div>
      </section>

      {/* Stat strip — 4 cells with breathing room so big numbers never collide */}
      <section
        className="grid grid-cols-2 gap-x-10 gap-y-10 border-y py-8 md:grid-cols-4"
        style={{ borderColor: "var(--border-strong)" }}
      >
        <Stat label="Validators" value={formatNumber(stats.total)} />
        <Stat label="SOL staked" value={formatSolShort(stats.totalSol)} />
        <Stat label="Stake @ DC tier" value={formatPct(stats.stakeShareByTier.datacenter)} accent />
        <Stat label="Top facility share" value={topDC[0] ? formatPct(topDC[0].stakeShare) : "—"} />
      </section>

      {/* §02 Geography */}
      <section className="grid grid-cols-12 gap-6">
        <div className="col-span-12 md:col-span-2">
          <span
            className="vm-display text-[11px] uppercase tracking-[0.3em]"
            style={{ color: "var(--accent)" }}
          >
            §02 · Geography
          </span>
        </div>
        <div className="col-span-12 md:col-span-10">
          <h2
            className="vm-display text-3xl md:text-4xl"
            style={{ color: "var(--fg)", letterSpacing: "-0.025em" }}
          >
            Drop a pin. We&apos;ll measure the reach.
          </h2>
          <p className="mt-3 max-w-[60ch] text-sm" style={{ color: "var(--fg-muted)" }}>
            Click any spot on the map. The four concentric rings show how much mainnet stake
            sits within 100, 500, 1000, 3000 km of that point — i.e. how many leader slots you
            could reach with that latency budget.
          </p>

          <div className="mt-6">
            <Filters countries={countries} initial={{ country: filters.country, tier: filters.tier }} />
          </div>

          <div className="mt-6 -mx-6 md:-mx-10">
            <WorldMap
              validators={validators}
              onSelect={onSelect}
              selectedPubkey={selectedPubkey}
              candidate={candidate}
              onCandidateChange={onCandidateChange}
            />
          </div>
        </div>
      </section>

      {/* §03 Candidate analysis */}
      {analysis ? (
        <section className="grid grid-cols-12 gap-6">
          <div className="col-span-12 md:col-span-2">
            <span
              className="vm-display text-[11px] uppercase tracking-[0.3em]"
              style={{ color: "var(--accent)" }}
            >
              §03 · Reach
            </span>
          </div>
          <div className="col-span-12 md:col-span-10">
            <h2
              className="vm-display text-3xl md:text-4xl"
              style={{ color: "var(--fg)", letterSpacing: "-0.025em" }}
            >
              From {analysis.candidate.lat.toFixed(2)}, {analysis.candidate.lon.toFixed(2)} —
              within reach.
            </h2>

            <div
              className="mt-8 grid grid-cols-2 gap-y-6 border-y py-8 md:grid-cols-4"
              style={{ borderColor: "var(--border-strong)" }}
            >
              {analysis.bands.map((band) => (
                <div key={band.km} className="flex flex-col gap-1.5">
                  <span
                    className="text-[10px] uppercase tracking-[0.3em]"
                    style={{ color: "var(--fg-muted)" }}
                  >
                    Within {formatKm(band.km)} · ≈ {band.approxLatencyMs.toFixed(0)} ms
                  </span>
                  <span
                    className="vm-display text-[44px] leading-none md:text-[56px]"
                    style={{ color: "var(--accent)", letterSpacing: "-0.04em", fontWeight: 700 }}
                  >
                    {formatPct(band.stakeShare)}
                  </span>
                  <span className="text-xs" style={{ color: "var(--fg-muted)" }}>
                    {formatNumber(band.validators)} validators · {formatSolShort(band.totalSol)} SOL
                  </span>
                </div>
              ))}
            </div>

            <h3 className="vm-display mt-10 text-xl" style={{ color: "var(--fg)" }}>
              Nearest top-12 stakers
            </h3>
            <ul
              className="mt-4 divide-y"
              style={{ borderColor: "var(--border)", borderTopWidth: 1, borderBottomWidth: 1 }}
            >
              {analysis.nearest.map((n, idx) => (
                <li key={n.validator.pubkey}>
                  <button
                    type="button"
                    onClick={() => onSelect(n.validator)}
                    className="grid w-full grid-cols-[44px_1fr_120px_120px] items-baseline gap-4 px-1 py-3 text-left transition hover:opacity-70"
                    style={{
                      background:
                        selectedPubkey === n.validator.pubkey
                          ? "color-mix(in srgb, var(--accent) 8%, transparent)"
                          : "transparent",
                    }}
                  >
                    <span
                      className="vm-display text-[10px] uppercase tracking-[0.3em]"
                      style={{ color: "var(--accent)" }}
                    >
                      N{String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="flex flex-col">
                      <span className="vm-display text-base" style={{ color: "var(--fg)" }}>
                        {(n.validator.location.datacenter?.name ??
                          [n.validator.location.city, n.validator.location.country]
                            .filter(Boolean)
                            .join(", ")) ||
                          "Unknown"}
                      </span>
                      <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
                        {n.validator.confidence.tier} · ≈ {approxLatencyMs(n.distanceKm).toFixed(1)} ms
                      </span>
                    </span>
                    <span className="text-xs tabular-nums" style={{ color: "var(--fg-muted)" }}>
                      {formatKm(n.distanceKm)}
                    </span>
                    <span
                      className="vm-display text-right tabular-nums"
                      style={{ color: "var(--accent)", letterSpacing: "-0.02em", fontWeight: 700 }}
                    >
                      {formatPct(n.stakeShare)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* §03/04 Targets */}
      <section className="grid grid-cols-12 gap-6">
        <div className="col-span-12 md:col-span-2">
          <span
            className="vm-display text-[11px] uppercase tracking-[0.3em]"
            style={{ color: "var(--accent)" }}
          >
            {analysis ? "§04" : "§03"} · Targets
          </span>
        </div>
        <div className="col-span-12 md:col-span-10">
          <h2
            className="vm-display text-3xl md:text-4xl"
            style={{ color: "var(--fg)", letterSpacing: "-0.025em" }}
          >
            Top {topDC.length} datacenters cover {formatPct(topCum)} of stake.
          </h2>
          <p className="mt-3 max-w-[60ch] text-sm" style={{ color: "var(--fg-muted)" }}>
            Co-locate at any of these and you&apos;re inside the building with a meaningful
            slice of mainnet leader slots. Click a row to test it as a candidate.
          </p>

          <ol className="mt-6 flex flex-col gap-0">
            {topDC.map((dc, idx) => (
              <DCRow
                key={dc.key}
                rank={idx + 1}
                dc={dc}
                cumulative={cumulativeAt[idx]}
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
          </ol>
        </div>
      </section>

      {/* §05 Index */}
      <section className="grid grid-cols-12 gap-6">
        <div className="col-span-12 md:col-span-2">
          <span
            className="vm-display text-[11px] uppercase tracking-[0.3em]"
            style={{ color: "var(--accent)" }}
          >
            {analysis ? "§05" : "§04"} · Index
          </span>
        </div>
        <div className="col-span-12 md:col-span-10">
          <h2
            className="vm-display text-3xl md:text-4xl"
            style={{ color: "var(--fg)", letterSpacing: "-0.025em" }}
          >
            The {top16Validators.length} heaviest stakers, ranked.
          </h2>

          <ul
            className="mt-8 divide-y"
            style={{ borderColor: "var(--border)", borderTopWidth: 1, borderBottomWidth: 1 }}
          >
            {top16Validators.map((v, idx) => {
              const sol = v.stake_lamports / LAMPORTS_PER_SOL;
              const share = stats.totalSol > 0 ? sol / stats.totalSol : 0;
              const facility = v.location.datacenter;
              const place = facility?.name
                ? facility.name
                : [v.location.city, v.location.country].filter(Boolean).join(", ") || "Unknown";
              return (
                <li key={v.pubkey}>
                  <button
                    type="button"
                    onClick={() => onSelect(v)}
                    className="grid w-full grid-cols-[44px_1fr_120px_120px] items-baseline gap-4 px-1 py-4 text-left transition hover:opacity-70"
                    style={{
                      background:
                        selectedPubkey === v.pubkey
                          ? "color-mix(in srgb, var(--accent) 8%, transparent)"
                          : "transparent",
                      color: "var(--fg)",
                    }}
                  >
                    <span
                      className="vm-display text-[10px] uppercase tracking-[0.3em]"
                      style={{ color: "var(--accent)" }}
                    >
                      N{String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="flex flex-col">
                      <span
                        className="vm-display text-base md:text-lg"
                        style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
                      >
                        {place}
                      </span>
                      <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
                        {v.confidence.tier}
                        {v.delinquent ? " · delinquent" : ""}
                      </span>
                    </span>
                    <span
                      className="vm-display text-right tabular-nums"
                      style={{ color: "var(--accent)", letterSpacing: "-0.02em", fontWeight: 700 }}
                    >
                      {formatPct(share)}
                    </span>
                    <span
                      className="vm-display text-right tabular-nums"
                      style={{ color: "var(--fg)", letterSpacing: "-0.02em", fontWeight: 600 }}
                    >
                      {formatSolShort(sol)}{" "}
                      <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
                        SOL
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <p className="mt-6 text-xs" style={{ color: "var(--fg-subtle)" }}>
            Showing the top {top16Validators.length} of {formatNumber(total)} validators
            {filters.country ? ` · country=${filters.country}` : ""}
            {filters.tier ? ` · tier=${filters.tier}` : ""}.
          </p>
        </div>
      </section>

      {/* Colophon */}
      <footer
        className="mt-8 flex flex-wrap items-baseline justify-between gap-3 border-t-2 pt-4 text-[10px] uppercase tracking-[0.3em]"
        style={{ borderColor: "var(--border-strong)", color: "var(--fg-muted)" }}
      >
        <span>Validator-Map · The HFT colocation atlas</span>
        <span>1 ms ≈ 200 km fiber one-way</span>
        <span style={{ color: "var(--accent)" }}>Mainnet-Beta · {issue}</span>
      </footer>
    </main>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span
        className="vm-display leading-none"
        style={{
          color: accent ? "var(--accent)" : "var(--fg)",
          letterSpacing: "-0.04em",
          fontWeight: 700,
          fontSize: "clamp(32px, 4.2vw, 56px)",
          whiteSpace: "nowrap",
        }}
      >
        {value}
      </span>
      <span
        className="text-[10px] uppercase tracking-[0.25em]"
        style={{ color: "var(--fg-muted)" }}
      >
        {label}
      </span>
    </div>
  );
}

function DCRow({
  rank,
  dc,
  cumulative,
  onPick,
}: {
  rank: number;
  dc: DatacenterRollup;
  cumulative: number;
  onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[44px_1fr_120px_120px] items-baseline gap-4 border-b px-1 py-4 text-left transition hover:opacity-70"
        style={{ borderColor: "var(--border)", color: "var(--fg)" }}
      >
        <span
          className="vm-display text-[10px] uppercase tracking-[0.3em]"
          style={{ color: "var(--accent)" }}
        >
          N{String(rank).padStart(2, "0")}
        </span>
        <span className="flex flex-col">
          <span
            className="vm-display text-base md:text-lg"
            style={{ color: "var(--fg)", letterSpacing: "-0.015em" }}
          >
            {dc.name}
          </span>
          <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
            {dc.city}, {dc.country} · {dc.validators} validators
          </span>
        </span>
        <span
          className="vm-display text-right tabular-nums"
          style={{ color: "var(--accent)", letterSpacing: "-0.02em", fontWeight: 700 }}
        >
          {formatPct(dc.stakeShare)}
        </span>
        <span className="vm-display text-right tabular-nums" style={{ color: "var(--fg-muted)" }}>
          ↳ {formatPct(cumulative)} cum
        </span>
      </button>
    </li>
  );
}
