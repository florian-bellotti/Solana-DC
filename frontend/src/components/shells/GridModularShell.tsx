"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { ChoroplethWorldMap } from "../ChoroplethWorldMap";
import { ClusterWorldMap } from "../ClusterWorldMap";
import {
  approxLatencyMs,
  formatKm,
  formatNumber,
  formatPct,
  formatPlace,
  formatSolShort,
} from "@/lib/stats";
import type {
  ClientRollup,
  ClientVersionRollup,
  ContinentRollup,
  CoverageBand,
  DatacenterRollup,
  DecentralizationStats,
  NakamotoLevel,
  NearestValidator,
  UnderRepresentedMarket,
} from "@/lib/stats";
import { countryName } from "@/lib/geo";
import type { DashboardView, ShellProps } from "./types";
import type { ProviderStake, StoredValidator } from "@/lib/types";

const LAMPORTS_PER_SOL = 1_000_000_000;

// 5 swatches that recur across the bento. Order matters — the first cell of any
// list gets index 0.
const SWATCHES = [
  { bg: "var(--accent)",   fg: "#0a0a0a" }, // bright yellow
  { bg: "var(--accent-2)", fg: "#ffffff" }, // cobalt blue
  { bg: "var(--accent-3)", fg: "#0a0a0a" }, // mint
  { bg: "var(--accent-4)", fg: "#0a0a0a" }, // tangerine
  { bg: "#0a0a0a",         fg: "#facc15" }, // black-on-yellow
] as const;

export function GridModularShell({
  validators,
  total,
  providers,
  totalProviderStakeLamports,
  latestScan,
  backendError,
  stats,
  decentralization,
  candidate,
  onCandidateChange,
  analysis,
  onSelect,
  selectedPubkey,
  view,
}: ShellProps) {
  const topDC = stats.topDatacenters.slice(0, 9);
  const topProviders = providers.slice(0, 6);
  const cumulativeAt: number[] = [];
  topDC.reduce((acc, d) => {
    const next = acc + d.stakeShare;
    cumulativeAt.push(next);
    return next;
  }, 0);
  const topCum = cumulativeAt[cumulativeAt.length - 1] ?? 0;

  const allSorted = [...validators].sort((a, b) => b.stake_lamports - a.stake_lamports);

  const date = latestScan
    ? new Date(latestScan.finished_at ?? latestScan.started_at).toISOString().slice(0, 10)
    : "—";

  // Section numbering re-flows per view. The toggle isn't numbered; the
  // first numbered band is always Geography (the map). The decentralization
  // view drops Top facilities + Hosting concentration + All validators in
  // favour of Continental rollup + Underserved markets, and re-uses the
  // same Cell / SectionHeader primitives.
  const isDecentralization = view === "decentralization";

  return (
    <main
      className="mx-auto flex w-full max-w-[1240px] flex-col gap-5 px-4 pb-24 pt-6 sm:px-6 sm:pt-10"
      style={{ color: "var(--fg)" }}
    >
      {backendError ? (
        <div
          className="flex items-center gap-2 border px-3 py-2 text-xs font-semibold"
          style={{ borderColor: "var(--danger)", color: "var(--danger)", borderRadius: "var(--radius)" }}
        >
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--danger)" }} />
          Backend error: {backendError}
        </div>
      ) : null}

      <ViewToggle view={view} />

      {/* ───── HERO BENTO ─────
          Two columns at md+: headline on the left (full height), and a
          stack of two stat cells on the right. Hero text + the two side
          cells reframe per view. */}
      <section className="grid grid-cols-12 grid-rows-[auto] gap-4 md:grid-rows-[1fr_1fr]">
        {/* Headline — left column, spans both rows on md+. */}
        <Cell className="col-span-12 md:col-span-7 md:row-span-2 min-h-[320px] sm:min-h-[400px] md:min-h-[460px]" tone="cream">
          <DotPattern color="var(--fg)" opacity={0.08} corner="br" size={220} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <HeroHeadline view={view} />
          </div>
        </Cell>

        {/* SOL total — yellow cell */}
        <Cell className="col-span-12 sm:col-span-6 md:col-span-5" tone="yellow">
          <DotPattern color="#0a0a0a" opacity={0.12} corner="br" size={140} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: "var(--accent-fg)" }}>
              SOL staked
            </span>
            <div>
              <span
                className="vm-display"
                style={{
                  fontSize: "clamp(56px, 7vw, 96px)",
                  lineHeight: 0.95,
                  fontWeight: 800,
                  letterSpacing: "-0.05em",
                  color: "var(--accent-fg)",
                  whiteSpace: "nowrap",
                }}
              >
                {formatSolShort(stats.totalSol)}
              </span>
              <div className="mt-1 text-xs font-semibold" style={{ color: "var(--accent-fg)" }}>
                across {formatNumber(stats.total)} validators
              </div>
            </div>
          </div>
        </Cell>

        {/* Right column #2 — reframed per view. */}
        {isDecentralization ? (
          <Cell className="col-span-12 sm:col-span-6 md:col-span-5" tone="cobalt">
            <RingChart value={decentralization.continents[0]?.stakeShare ?? 0} color="#ffffff" />
            <div className="relative z-10 flex h-full flex-col justify-between">
              <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: "rgba(255,255,255,0.8)" }}>
                Stake on the leading continent
              </span>
              <div>
                <span
                  className="vm-display"
                  style={{
                    fontSize: "clamp(48px, 6vw, 80px)",
                    lineHeight: 0.95,
                    fontWeight: 800,
                    letterSpacing: "-0.04em",
                    color: "#ffffff",
                    whiteSpace: "nowrap",
                  }}
                >
                  {decentralization.continents[0]
                    ? formatPct(decentralization.continents[0].stakeShare)
                    : "—"}
                </span>
                <div className="mt-1 text-xs font-semibold" style={{ color: "rgba(255,255,255,0.85)" }}>
                  {decentralization.continents[0]
                    ? `${decentralization.continents[0].label} · ${decentralization.continents[0].uniqueCountries} countries`
                    : "no validators located"}
                </div>
              </div>
            </div>
          </Cell>
        ) : (
          <Cell className="col-span-12 sm:col-span-6 md:col-span-5" tone="cobalt">
            <RingChart value={stats.stakeShareByTier.datacenter} color="#ffffff" />
            <div className="relative z-10 flex h-full flex-col justify-between">
              <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: "rgba(255,255,255,0.8)" }}>
                Stake located to a facility
              </span>
              <div>
                <span
                  className="vm-display"
                  style={{
                    fontSize: "clamp(48px, 6vw, 80px)",
                    lineHeight: 0.95,
                    fontWeight: 800,
                    letterSpacing: "-0.04em",
                    color: "#ffffff",
                    whiteSpace: "nowrap",
                  }}
                >
                  {formatPct(stats.stakeShareByTier.datacenter)}
                </span>
                <div className="mt-1 text-xs font-semibold" style={{ color: "rgba(255,255,255,0.85)" }}>
                  pinned to a specific datacenter
                </div>
              </div>
            </div>
          </Cell>
        )}
      </section>

      {/* Smaller stat strip — reframed per view. */}
      {isDecentralization ? (
        <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <SmallStat
            label="Continents"
            value={formatNumber(decentralization.continents.length)}
            subLabel="with ≥ 1 validator"
            tone="white"
          />
          <SmallStat
            label="Countries"
            value={formatNumber(decentralization.countriesWithStake)}
            subLabel={`${decentralization.singleNodeCountries} hold a single node`}
            tone="white"
          />
          <SmallStat
            label="Top country holds"
            value={decentralization.topCountry ? formatPct(decentralization.topCountry.stakeShare) : "—"}
            subLabel={
              decentralization.topCountry
                ? `${countryName(decentralization.topCountry.code)} · ${formatNumber(decentralization.topCountry.validators)} val`
                : "of stake"
            }
            tone="tangerine"
          />
          <SmallStat
            label="Underserved markets"
            value={formatNumber(decentralization.underRepresented.length)}
            subLabel="major economies with no real footprint"
            tone="black"
          />
        </section>
      ) : (
        <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <SmallStat
            label="Distinct datacenters"
            value={formatNumber(stats.uniqueDatacenters)}
            subLabel="hosting validators"
            tone="white"
          />
          <SmallStat
            label="Countries"
            value={formatNumber(stats.uniqueCountries)}
            subLabel="with at least one validator"
            tone="white"
          />
          <SmallStat
            label="Top facility holds"
            value={topDC[0] ? formatPct(topDC[0].stakeShare) : "—"}
            subLabel={topDC[0]?.city ? `of stake · ${topDC[0].city}` : "of stake"}
            tone="mint"
          />
          <SmallStat
            label={`Top ${topDC.length} facilities hold`}
            value={formatPct(topCum)}
            subLabel="of stake combined"
            tone="black"
          />
        </section>
      )}

      {/* ───── MAP ───── */}
      <section>
        <SectionHeader
          index={1}
          label="Geography"
          sub={
            isDecentralization
              ? "Country shading reflects share of stake (or validator count). Hover for details."
              : "Click a cluster to drill in · click empty space to drop a deployment pin"
          }
        />
        <Cell tone="white" pad={false}>
          {isDecentralization ? (
            <ChoroplethWorldMap validators={validators} />
          ) : (
            <ClusterWorldMap
              validators={validators}
              onSelect={onSelect}
              selectedPubkey={selectedPubkey}
              candidate={candidate}
              onCandidateChange={onCandidateChange}
            />
          )}
        </Cell>
      </section>

      {/* ───── COVERAGE BANDS (when pin set) ───── */}
      {analysis ? (
        <section>
          <SectionHeader
            index={2}
            label="Reach"
            sub={`Stake reachable from ${analysis.candidate.lat.toFixed(2)}, ${analysis.candidate.lon.toFixed(2)}`}
          />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {analysis.bands.map((band, idx) => (
              <BandCell key={band.km} band={band} swatch={SWATCHES[idx % SWATCHES.length]} />
            ))}
          </div>

          <div className="mt-4">
            <Cell tone="white" pad={false}>
              <div className="px-5 pt-4 pb-2 text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: "var(--fg-muted)" }}>
                Nearest 12 validators by stake
              </div>
              <ul>
                {analysis.nearest.map((n, idx) => (
                  <NearestRow
                    key={n.validator.pubkey}
                    rank={idx + 1}
                    nearest={n}
                    isSelected={selectedPubkey === n.validator.pubkey}
                    onPick={() => onSelect(n.validator)}
                  />
                ))}
              </ul>
            </Cell>
          </div>
        </section>
      ) : null}

      {isDecentralization ? (
        <>
          {/* ───── CONTINENTAL ROLLUP ───── */}
          <section>
            <SectionHeader
              index={analysis ? 3 : 2}
              label="Stake by continent"
              sub={`Where the ${formatSolShort(stats.totalSol)} SOL of stake actually lives`}
            />
            <div className="grid grid-cols-12 gap-4">
              {decentralization.continents.map((c, idx) => (
                <ContinentCell
                  key={c.code}
                  rank={idx + 1}
                  continent={c}
                  // Row 1: Europe + NA share the headline split (7/5).
                  // Row 2+: every other continent gets an even 4-col slot so
                  // the row always closes to a clean 12 — no orphan trailing
                  // cell when there are 5 continents (Asia / SA / Africa).
                  span={
                    idx === 0
                      ? "col-span-12 md:col-span-7"
                      : idx === 1
                      ? "col-span-12 md:col-span-5"
                      : "col-span-12 md:col-span-4"
                  }
                  swatch={SWATCHES[idx % SWATCHES.length]}
                />
              ))}
            </div>
          </section>

          {/* ───── CONCENTRATION THRESHOLDS (Nakamoto + diversity indices) ───── */}
          <ConcentrationThresholds
            index={analysis ? 4 : 3}
            decentralization={decentralization}
          />

          {/* ───── CLIENT DIVERSITY ───── */}
          {decentralization.clients.length > 0 ? (
            <ClientDiversity
              index={analysis ? 5 : 4}
              clients={decentralization.clients}
              clientVersions={decentralization.clientVersions}
              identifiedShare={decentralization.identifiedClientStakeShare}
            />
          ) : null}

          {/* ───── KEY MARKETS GAP ───── */}
          {decentralization.underRepresented.length > 0 ? (
            <UnderRepresented
              index={
                (analysis ? 5 : 4) +
                (decentralization.clients.length > 0 ? 1 : 0)
              }
              markets={decentralization.underRepresented}
            />
          ) : null}
        </>
      ) : (
        <>
          {/* ───── TOP FACILITIES ───── */}
          <section>
            <SectionHeader
              index={analysis ? 3 : 2}
              label="Top facilities"
              sub={`${topDC.length} datacenters concentrate ${formatPct(topCum)} of stake`}
            />
            <div className="grid grid-cols-12 gap-4">
              {topDC.map((dc, idx) => {
                const span =
                  idx === 0
                    ? "col-span-12 md:col-span-7"
                    : idx === 1
                    ? "col-span-12 md:col-span-5"
                    : idx === 2
                    ? "col-span-12 md:col-span-4"
                    : idx < 5
                    ? "col-span-12 md:col-span-4"
                    : "col-span-6 md:col-span-3";
                const swatch = SWATCHES[idx % SWATCHES.length];
                return (
                  <DatacenterCell
                    key={dc.key}
                    rank={idx + 1}
                    dc={dc}
                    cumulative={cumulativeAt[idx]}
                    span={span}
                    swatch={swatch}
                    onPick={() => {
                      if (dc.latitude != null && dc.longitude != null) {
                        onCandidateChange({ lat: dc.latitude, lon: dc.longitude });
                        if (typeof window !== "undefined") {
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }
                      }
                    }}
                  />
                );
              })}
            </div>
          </section>

          {topProviders.length > 0 && totalProviderStakeLamports > 0 ? (
            <ProviderConcentration
              index={analysis ? 4 : 3}
              providers={topProviders}
              totalStakeLamports={totalProviderStakeLamports}
            />
          ) : null}

          {/* ───── INDEX (full) ───── */}
          <section>
            <SectionHeader
              index={
                (analysis ? 4 : 3) +
                (topProviders.length > 0 && totalProviderStakeLamports > 0 ? 1 : 0)
              }
              label="All validators"
              sub={`${formatNumber(allSorted.length)} of ${formatNumber(total)}, sorted by stake`}
            />
            <div className="mt-3">
              <Cell tone="white" pad={false}>
                <ul>
                  {allSorted.map((v, idx) => (
                    <ValidatorRow
                      key={v.pubkey}
                      rank={idx + 1}
                      validator={v}
                      totalSol={stats.totalSol}
                      isSelected={selectedPubkey === v.pubkey}
                      onPick={() => onSelect(v)}
                    />
                  ))}
                </ul>
              </Cell>
            </div>
          </section>
        </>
      )}

      <footer
        className="mt-4 flex flex-wrap items-baseline justify-between gap-3 px-1 text-[10px] font-bold uppercase tracking-[0.2em]"
        style={{ color: "var(--fg-muted)" }}
      >
        <span>validator-map</span>
        <span>1 ms ≈ 200 km of fiber, one-way</span>
        <span>scanned {date}</span>
      </footer>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Cells
// ─────────────────────────────────────────────────────────────────────────────

type CellTone = "cream" | "white" | "yellow" | "cobalt" | "mint" | "tangerine" | "black";

const TONE_BG: Record<CellTone, string> = {
  cream: "var(--bg)",
  white: "var(--bg-elevated)",
  yellow: "var(--accent)",
  cobalt: "var(--accent-2)",
  mint: "var(--accent-3)",
  tangerine: "var(--accent-4)",
  black: "#0a0a0a",
};

const TONE_FG: Record<CellTone, string> = {
  cream: "var(--fg)",
  white: "var(--fg)",
  yellow: "#0a0a0a",
  cobalt: "#ffffff",
  mint: "#0a0a0a",
  tangerine: "#0a0a0a",
  black: "var(--accent)",
};

function Cell({
  className = "",
  tone = "white",
  minH,
  pad = true,
  children,
}: {
  className?: string;
  tone?: CellTone;
  minH?: number;
  pad?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{
        background: TONE_BG[tone],
        color: TONE_FG[tone],
        borderRadius: "var(--radius-lg)",
        border: tone === "white" || tone === "cream" ? "1px solid var(--border)" : "none",
        padding: pad ? "clamp(20px, 2.4vw, 32px)" : 0,
        minHeight: minH,
      }}
    >
      {children}
    </div>
  );
}

function SectionHeader({ index, label, sub }: { index: number; label: string; sub: string }) {
  return (
    <div className="mb-3 flex flex-col gap-1 px-1 sm:flex-row sm:items-baseline sm:gap-3">
      <div className="flex items-baseline gap-3">
        <span
          className="grid h-7 min-w-[28px] place-items-center px-2 text-[11px] font-bold"
          style={{
            background: "#0a0a0a",
            color: "var(--accent)",
            borderRadius: "6px",
          }}
        >
          {String(index).padStart(2, "0")}
        </span>
        <h2
          className="vm-display text-xl sm:text-2xl"
          style={{ color: "var(--fg)", letterSpacing: "-0.03em", fontWeight: 800 }}
        >
          {label}
        </h2>
      </div>
      <span className="text-xs font-medium" style={{ color: "var(--fg-muted)" }}>
        <span className="hidden sm:inline">— </span>{sub}
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Decorations
// ─────────────────────────────────────────────────────────────────────────────

function DotPattern({
  size = 160,
  color,
  opacity = 0.15,
  corner,
}: {
  size?: number;
  color: string;
  opacity?: number;
  corner: "tl" | "tr" | "bl" | "br";
}) {
  const positions: Record<typeof corner, React.CSSProperties> = {
    tl: { top: 0, left: 0 },
    tr: { top: 0, right: 0 },
    bl: { bottom: 0, left: 0 },
    br: { bottom: 0, right: 0 },
  };
  // Generate a tight grid of dots — 8 cols × 6 rows
  const cols = 8;
  const rows = 6;
  const stepX = size / (cols - 1);
  const stepY = (size * 0.75) / (rows - 1);
  const r = Math.max(2, size / 60);
  const dots: React.ReactElement[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      dots.push(
        <circle
          key={`${row}-${col}`}
          cx={col * stepX}
          cy={row * stepY}
          r={r}
          fill={color}
        />
      );
    }
  }
  return (
    <svg
      width={size}
      height={size * 0.75}
      viewBox={`0 0 ${(cols - 1) * stepX} ${(rows - 1) * stepY}`}
      aria-hidden
      className="absolute"
      style={{ ...positions[corner], opacity, pointerEvents: "none" }}
    >
      {dots}
    </svg>
  );
}

function RingChart({ value, color }: { value: number; color: string }) {
  const size = 140;
  const stroke = 14;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = c * Math.min(1, Math.max(0, value));
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="absolute"
      style={{ bottom: 16, right: 16, opacity: 0.55, pointerEvents: "none" }}
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeOpacity={0.25} strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeDasharray={`${dash} ${c}`}
        strokeLinecap="butt"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-components
// ─────────────────────────────────────────────────────────────────────────────

function SmallStat({
  label,
  value,
  subLabel,
  tone,
}: {
  label: string;
  value: string;
  subLabel?: string;
  tone: CellTone;
}) {
  // Three text-color regimes:
  //  - light backgrounds (cream / white) → muted dark
  //  - bright tinted backgrounds (yellow / mint / tangerine) → dark on tint
  //  - dark background (black) → light on dark
  const isDark = tone === "black";
  const isLight = tone === "cream" || tone === "white";
  const labelColor = isDark ? "rgba(255,255,255,0.7)" : isLight ? "var(--fg-muted)" : "rgba(0,0,0,0.65)";
  const subColor = labelColor;
  const valueColor = isDark ? "var(--accent)" : undefined;
  return (
    <Cell tone={tone} minH={140}>
      {tone === "yellow" || tone === "mint" || tone === "tangerine" ? (
        <DotPattern color="#0a0a0a" opacity={0.1} corner="br" size={100} />
      ) : null}
      <div className="relative z-10 flex h-full flex-col justify-between">
        <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: labelColor }}>
          {label}
        </span>
        <div>
          <div
            className="vm-display"
            style={{
              fontSize: "clamp(32px, 4vw, 48px)",
              fontWeight: 800,
              letterSpacing: "-0.04em",
              lineHeight: 1,
              whiteSpace: "nowrap",
              color: valueColor,
            }}
          >
            {value}
          </div>
          {subLabel ? (
            <div className="mt-1 text-xs font-semibold" style={{ color: subColor }}>
              {subLabel}
            </div>
          ) : null}
        </div>
      </div>
    </Cell>
  );
}

function BandCell({ band, swatch }: { band: CoverageBand; swatch: { bg: string; fg: string } }) {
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

function DatacenterCell({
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

function NearestRow({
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

function ValidatorRow({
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

  return (
    <li>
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
          >
            {place}
          </span>
          <span
            className="truncate text-[10px] font-bold uppercase tracking-[0.18em]"
            style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
          >
            <span className="sm:hidden">{shortPK} · </span>
            {validator.confidence.tier}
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
    </li>
  );
}

/**
 * Stake share per hosting provider. Surfaces concentration risk: on Solana
 * mainnet the top provider currently hosts a majority of stake — a single
 * point of failure worth knowing whether you're staking, operating a node,
 * or planning where to put neighbouring infrastructure.
 */
function ProviderConcentration({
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
  const overConcentrated = topShare > 0.5;
  return (
    <section>
      <SectionHeader
        index={index}
        label="Hosting concentration"
        sub={`Stake share by provider, attributed by TPU IP · top ${providers.length} of many`}
      />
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

// ─────────────────────────────────────────────────────────────────────────────
// View toggle + hero variants
// ─────────────────────────────────────────────────────────────────────────────

// Toggle is a `role="group"` of buttons rather than a tablist — activating
// an option mutates the URL and triggers a full re-render rather than
// swapping a tabpanel, so the tab/tabpanel ARIA contract doesn't apply
// cleanly. `aria-pressed` carries the on/off semantic for the active button.
function ViewToggle({ view }: { view: DashboardView }) {
  const router = useRouter();
  const params = useSearchParams();

  const setView = (next: DashboardView) => {
    if (next === view) return;
    const sp = new URLSearchParams(params?.toString() ?? "");
    if (next === "latency") sp.delete("view");
    else sp.set("view", next);
    const qs = sp.toString();
    // `replace` rather than `push` — the user toggles between sibling views;
    // they don't expect the back button to undo the toggle.
    router.replace(qs ? `/?${qs}` : "/", { scroll: false });
  };

  const labels: Record<DashboardView, { label: string; sub: string }> = {
    latency: { label: "Latency", sub: "for HFT colocation" },
    decentralization: { label: "Decentralization", sub: "for the Solana Foundation" },
  };

  return (
    <div
      role="group"
      aria-label="Dashboard view"
      className="flex flex-wrap items-stretch gap-2"
    >
      {(["latency", "decentralization"] as DashboardView[]).map((v) => {
        const active = v === view;
        return (
          <button
            key={v}
            type="button"
            aria-pressed={active}
            onClick={() => setView(v)}
            className={`group flex flex-col items-start px-4 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
              active
                ? "hover:bg-[#1a1a1a]"
                : "hover:bg-[var(--accent-5)]"
            }`}
            style={{
              background: active ? "#0a0a0a" : "var(--bg-elevated)",
              color: active ? "var(--accent)" : "var(--fg)",
              border: active ? "1px solid #0a0a0a" : "1px solid var(--border)",
              borderRadius: "var(--radius)",
              cursor: "pointer",
              outlineColor: "var(--fg)",
              WebkitTapHighlightColor: "transparent",
            }}
          >
            <span
              className="vm-display text-sm font-bold"
              style={{ letterSpacing: "-0.015em" }}
            >
              {labels[v].label}
            </span>
            <span
              className="text-[10px] font-bold uppercase tracking-[0.18em]"
              style={{
                color: active ? "rgba(250,204,21,0.75)" : "var(--fg-muted)",
              }}
            >
              {labels[v].sub}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// Both views render the same headline geometry — 4 lines, third one
// highlighted. Identical typography (clamp range, line-height, letter-
// spacing) so the hero cell reflows to the exact same height when the
// user toggles views.
const HEADLINE_STYLE: React.CSSProperties = {
  fontSize: "clamp(44px, 8.4vw, 124px)",
  lineHeight: 0.88,
  fontWeight: 800,
  letterSpacing: "-0.05em",
  color: "var(--fg)",
};

const HIGHLIGHT_STYLE: React.CSSProperties = {
  background: "var(--accent)",
  color: "var(--accent-fg)",
  marginLeft: "-0.5rem",
  paddingLeft: "0.5rem",
  paddingRight: "0.5rem",
};

function HeroHeadline({ view }: { view: DashboardView }) {
  if (view === "decentralization") {
    return (
      <h1 className="vm-display" style={HEADLINE_STYLE}>
        Where<br />
        stake<br />
        <span className="inline-block px-2" style={HIGHLIGHT_STYLE}>
          actually
        </span>
        <br />
        lives
      </h1>
    );
  }
  return (
    <h1 className="vm-display" style={HEADLINE_STYLE}>
      Find<br />
      your spot<br />
      <span className="inline-block px-2" style={HIGHLIGHT_STYLE}>
        next to
      </span>
      <br />
      the stake
    </h1>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Decentralization view — section components
// ─────────────────────────────────────────────────────────────────────────────

function ContinentCell({
  rank,
  continent,
  span,
  swatch,
}: {
  rank: number;
  continent: ContinentRollup;
  span: string;
  swatch: { bg: string; fg: string };
}) {
  return (
    <div className={`${span} h-full`}>
      <div
        className="relative h-full overflow-hidden"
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
            <span className="text-[10px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.7 }}>
              #{String(rank).padStart(2, "0")} · {continent.validators} val
            </span>
            <span className="text-[10px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.7 }}>
              {continent.uniqueCountries} {continent.uniqueCountries === 1 ? "country" : "countries"}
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
              {continent.label}
            </div>
            <div className="mt-1 text-xs font-semibold" style={{ opacity: 0.85 }}>
              {formatSolShort(continent.totalSol)} SOL staked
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
            {formatPct(continent.stakeShare)}
          </div>
        </div>
      </div>
    </div>
  );
}

function UnderRepresented({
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

function ClientDiversity({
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
  const [grouping, setGrouping] = useState<ClientGrouping>("client");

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

// ─────────────────────────────────────────────────────────────────────────────
// Concentration thresholds — Nakamoto coefficient by infra layer + the
// Gini / effective-count panel that sits beside it. Mirrors the framework
// in Ju et al. (CACM 2025) "Are Crypto Ecosystems (De)centralizing?":
// Nakamoto for the headline ("how few would need to collude?"), and a
// diversity-indices panel because no single index captures the picture
// — Gini summarises skew in the long tail, effective-count summarises
// concentration at the top. Both are read-only views of the snapshot,
// so no historisation is needed for the panel to be informative.
// ─────────────────────────────────────────────────────────────────────────────

function ConcentrationThresholds({
  index,
  decentralization,
}: {
  index: number;
  decentralization: DecentralizationStats;
}) {
  const { nakamoto, giniValidators, effective, countriesWithStake } = decentralization;
  const headlineHalt = nakamoto.validators.halt;
  // Datacenter Nakamoto is intentionally omitted: only ~20–25 % of stake
  // resolves to a specific facility today, so any Nakamoto count there
  // would describe ⅓ of a partial sub-population, not ⅓ of total stake —
  // misleading at best for a halt-threshold framing. The Top facilities
  // section in the Latency view already shows the raw concentration on the
  // pinpointed slice; this view stays at strictly comparable layers.
  return (
    <section>
      <SectionHeader
        index={index}
        label="Concentration thresholds"
        sub={`Smallest group whose collusion could halt the chain (⅓ of stake) or fork it (⅔). Today ${formatNumber(headlineHalt)} validators is enough`}
      />
      <div className="grid grid-cols-12 gap-4">
        <NakamotoCell
          level={nakamoto.validators}
          unit="validator"
          unitPlural="validators"
          span="col-span-12 sm:col-span-6 md:col-span-3"
          swatch={SWATCHES[0]}
          showLeader={false}
        />
        <NakamotoCell
          level={nakamoto.hosting}
          unit="provider"
          unitPlural="hosting providers"
          span="col-span-12 sm:col-span-6 md:col-span-3"
          swatch={SWATCHES[1]}
        />
        <NakamotoCell
          level={nakamoto.countries}
          unit="country"
          unitPlural="countries"
          span="col-span-6 md:col-span-3"
          swatch={SWATCHES[2]}
        />
        <NakamotoCell
          level={nakamoto.continents}
          unit="continent"
          unitPlural="continents"
          span="col-span-6 md:col-span-3"
          swatch={SWATCHES[3]}
        />
        <DiversityIndicesCell
          gini={giniValidators}
          effective={effective}
          countriesTotal={countriesWithStake}
          hostingTotal={nakamoto.hosting.total}
          span="col-span-12"
        />
      </div>
    </section>
  );
}

/// One halt-threshold card. The hero number is the count of entities
/// whose collusion would halt finality; below it sits a horizontal scale
/// where the fill ratio = halt / total, anchored by "concentrated" /
/// "spread out" captions so the bare integer lands with context. Fork (⅔)
/// and the layer leader sit in the foot. The "Nakamoto" jargon is
/// intentionally absent from the card — readers who don't know the term
/// don't need to learn it to read the picture.
function NakamotoCell({
  level,
  unit,
  unitPlural,
  span,
  swatch,
  showLeader = true,
}: {
  level: NakamotoLevel;
  unit: string;
  unitPlural: string;
  span: string;
  swatch: { bg: string; fg: string };
  showLeader?: boolean;
}) {
  const haltLabel = `${level.halt === 1 ? unit : unitPlural} to halt`;
  return (
    <div className={`${span} h-full`}>
      <div
        className="relative h-full overflow-hidden"
        style={{
          background: swatch.bg,
          color: swatch.fg,
          borderRadius: "var(--radius-lg)",
          padding: "clamp(20px, 2.2vw, 28px)",
          minHeight: 220,
        }}
      >
        <DotPattern color={swatch.fg} opacity={0.12} corner="br" size={90} />
        <div className="relative z-10 flex h-full flex-col justify-between gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[10px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.7 }}>
              {unitPlural}
            </span>
            <span className="text-[10px] font-bold uppercase tracking-[0.2em]" style={{ opacity: 0.7 }}>
              {formatNumber(level.total)} total
            </span>
          </div>
          <div>
            <div
              className="vm-display"
              style={{
                fontSize: "clamp(48px, 6vw, 80px)",
                lineHeight: 0.9,
                fontWeight: 800,
                letterSpacing: "-0.05em",
              }}
            >
              {formatNumber(level.halt)}
            </div>
            <div className="mt-1 text-xs font-semibold" style={{ opacity: 0.85 }}>
              {haltLabel} · ⅓ of stake
            </div>
          </div>
          <div className="flex flex-col gap-0.5 text-[11px] font-semibold" style={{ opacity: 0.85 }}>
            <span>
              {formatNumber(level.fork)} {level.fork === 1 ? unit : unitPlural} to fork · ⅔ of stake
            </span>
            {showLeader && level.leadName ? (
              <span className="truncate" title={level.leadName}>
                Largest: {level.leadName} · {formatPct(level.leadShare)}
              </span>
            ) : null}
            {level.coverage < 0.99 ? (
              <span style={{ opacity: 0.7 }}>
                Covers {formatPct(level.coverage)} of stake · within-layer share
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/// Horizontal scale with a single marker. Differs from a progress bar —
/// nothing is "filled in." The two ends carry plain-language captions
/// (the metric's two extremes), and a dot sits at the current value. The
/// reader's job is just to read where the dot lands between the captions;
/// no direction convention to memorise.
function ScaleMarker({
  position,
  trackColor,
  markerColor,
  leftLabel,
  rightLabel,
}: {
  /** 0..1 — fraction of the track from left to right. */
  position: number;
  trackColor: string;
  markerColor: string;
  leftLabel: string;
  rightLabel: string;
}) {
  const clamped = Math.max(0, Math.min(1, position));
  return (
    <div className="flex w-full flex-col gap-1.5">
      <div
        className="relative h-1 w-full"
        style={{ background: trackColor, borderRadius: 999 }}
      >
        <div
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2"
          style={{
            left: `${clamped * 100}%`,
            background: markerColor,
            // ring matches the panel background so the dot reads as "lifted"
            // off the track, not painted on it.
            boxShadow: "0 0 0 3px var(--bg-elevated)",
          }}
        />
      </div>
      <div
        className="flex items-center justify-between text-[9px] font-bold uppercase tracking-[0.18em]"
        style={{ color: "var(--fg-subtle)" }}
      >
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
      </div>
    </div>
  );
}

/// Companion panel for `ConcentrationThresholds`. Each row pairs a big
/// number, a plain-language sentence, and a horizontal scale with a marker
/// showing where the metric lands between its two extremes. Each metric
/// keeps its natural orientation — Gini reads 0 → 1 (equal → unequal),
/// effective counts read 1 → total (one entity dominates → fully spread).
/// The captions on the scale tell the reader what each end means, so no
/// direction convention has to be memorised.
function DiversityIndicesCell({
  gini,
  effective,
  countriesTotal,
  hostingTotal,
  span,
}: {
  gini: number;
  effective: { countries: number; datacenters: number; hosting: number; clients: number };
  countriesTotal: number;
  hostingTotal: number;
  span: string;
}) {
  // Effective datacenters is deliberately omitted — datacenter pinpointing
  // covers only ~⅕ of stake, so the entropy of that slice doesn't describe
  // the network as a whole.
  const rows: {
    label: string;
    value: string;
    plainWords: string;
    footnote: string;
    /// 0..1 — where the dot sits between the two captions.
    position: number;
    leftLabel: string;
    rightLabel: string;
  }[] = [
    {
      label: "Stake inequality",
      value: gini.toFixed(2),
      plainWords:
        gini >= 0.7
          ? "Heavily skewed: a small number of validators hold most of the stake, the long tail holds very little."
          : gini >= 0.4
            ? "Moderately skewed: stake leans toward the top validators, but the middle still carries weight."
            : "Fairly even: stake is spread across most validators.",
      footnote: "Gini coefficient — 0 means everyone holds the same, 1 means a single validator holds it all.",
      position: gini,
      leftLabel: "everyone equal",
      rightLabel: "one validator holds all",
    },
    {
      label: "Countries that matter",
      value: `${effective.countries.toFixed(1)} of ${formatNumber(countriesTotal)}`,
      plainWords: `Stake is reported in ${formatNumber(countriesTotal)} countries, but the skew makes it behave like only ${effective.countries.toFixed(1)} equally-weighted ones — the rest are tail.`,
      footnote: "Effective count = exp(Shannon entropy). Equals the raw count when stake is perfectly even, drops as concentration grows.",
      // The natural domain is [1, total]: 1 = one country has it all, total
      // = perfectly even. Map onto [0..1] so the marker glides predictably.
      position: countriesTotal > 1 ? (effective.countries - 1) / (countriesTotal - 1) : 0,
      leftLabel: "1 country dominates",
      rightLabel: `all ${formatNumber(countriesTotal)} equal`,
    },
    {
      label: "Providers that matter",
      value: `${effective.hosting.toFixed(1)} of ${formatNumber(hostingTotal)}`,
      plainWords: `${formatNumber(hostingTotal)} hosting providers run validators, but the skew makes it behave like only ${effective.hosting.toFixed(1)} equally-weighted ones.`,
      footnote: "Same entropy-based effective count, applied to ASN-level hosting concentration.",
      position: hostingTotal > 1 ? (effective.hosting - 1) / (hostingTotal - 1) : 0,
      leftLabel: "1 provider dominates",
      rightLabel: `all ${formatNumber(hostingTotal)} equal`,
    },
  ];
  return (
    <div className={`${span} h-full`}>
      <div
        className="relative h-full overflow-hidden"
        style={{
          background: "var(--bg-elevated)",
          color: "var(--fg)",
          borderRadius: "var(--radius-lg)",
          border: "1px solid var(--border)",
          padding: "clamp(20px, 2.2vw, 28px)",
          minHeight: 180,
        }}
      >
        <div className="flex h-full flex-col gap-4">
          <span
            className="text-[10px] font-bold uppercase tracking-[0.2em]"
            style={{ color: "var(--fg-muted)" }}
          >
            Distribution shape
          </span>
          <div className="grid grid-cols-1 gap-y-8 md:grid-cols-3 md:gap-x-8">
            {rows.map((r, idx) => (
              <div
                key={r.label}
                className={`flex flex-col gap-3 ${idx > 0 ? "md:border-l md:pl-8" : ""}`}
                style={{ borderColor: "var(--border)" }}
              >
                <span
                  className="text-[10px] font-bold uppercase tracking-[0.2em] whitespace-nowrap"
                  style={{ color: "var(--fg-muted)" }}
                >
                  {r.label}
                </span>
                <div
                  className="vm-display tabular-nums"
                  style={{
                    color: "var(--accent-2)",
                    letterSpacing: "-0.04em",
                    fontWeight: 800,
                    fontSize: "clamp(36px, 4vw, 52px)",
                    lineHeight: 1,
                  }}
                >
                  {r.value}
                </div>
                <p
                  className="text-xs font-medium leading-snug"
                  style={{ color: "var(--fg-muted)" }}
                >
                  {r.plainWords}
                </p>
                <ScaleMarker
                  position={r.position}
                  trackColor="var(--border)"
                  markerColor="var(--accent-2)"
                  leftLabel={r.leftLabel}
                  rightLabel={r.rightLabel}
                />
                <span
                  className="mt-auto text-[10px] font-semibold leading-snug"
                  style={{ color: "var(--fg-subtle)", fontStyle: "italic" }}
                >
                  {r.footnote}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
