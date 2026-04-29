"use client";

import { ClusterWorldMap } from "../ClusterWorldMap";
import { Filters } from "../Filters";
import {
  approxLatencyMs,
  formatKm,
  formatNumber,
  formatPct,
  formatPlace,
  formatSolShort,
} from "@/lib/stats";
import type { CoverageBand, DatacenterRollup, NearestValidator } from "@/lib/stats";
import type { ShellProps } from "./types";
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
  countries,
  providers,
  totalProviderStakeLamports,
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

      {/* ───── HERO BENTO ─────
          Two columns at md+: headline on the left (full height), and a
          stack of "SOL staked" + "Stake located" on the right. Headline
          row-spans 2 so the right column splits evenly. */}
      <section className="grid grid-cols-12 grid-rows-[auto] gap-4 md:grid-rows-[1fr_1fr]">
        {/* Headline — left column, spans both rows on md+. Its minH drives
            the row heights, so the right column lands flush at the bottom. */}
        <Cell className="col-span-12 md:col-span-7 md:row-span-2 min-h-[320px] sm:min-h-[400px] md:min-h-[460px]" tone="cream">
          <DotPattern color="var(--fg)" opacity={0.08} corner="br" size={220} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <h1
              className="vm-display"
              style={{
                fontSize: "clamp(44px, 8.4vw, 124px)",
                lineHeight: 0.88,
                fontWeight: 800,
                letterSpacing: "-0.05em",
                color: "var(--fg)",
              }}
            >
              Find<br />
              your spot<br />
              <span
                className="inline-block px-2"
                style={{
                  background: "var(--accent)",
                  color: "var(--accent-fg)",
                  marginLeft: "-0.5rem",
                  paddingLeft: "0.5rem",
                  paddingRight: "0.5rem",
                }}
              >
                next to
              </span>
              <br />
              the stake
            </h1>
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

        {/* Pinpointable — cobalt cell */}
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
      </section>

      {/* Smaller stat strip — two coverage tiles, two concentration tiles. */}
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

      {/* ───── MAP ───── */}
      <section>
        <SectionHeader index={1} label="Geography" sub="Click a cluster to drill in · click empty space to drop a deployment pin" />
        <Cell tone="white" pad={false}>
          <ClusterWorldMap
            validators={validators}
            onSelect={onSelect}
            selectedPubkey={selectedPubkey}
            candidate={candidate}
            onCandidateChange={onCandidateChange}
          />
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
        <ProviderConcentration providers={topProviders} totalStakeLamports={totalProviderStakeLamports} />
      ) : null}

      {/* ───── INDEX (full) ───── */}
      <section>
        <SectionHeader
          index={analysis ? 4 : 3}
          label="All validators"
          sub={`${formatNumber(allSorted.length)} of ${formatNumber(total)}, sorted by stake`}
        />
        <Cell tone="white">
          <Filters countries={countries} initial={filters} />
        </Cell>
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
    <button type="button" onClick={onPick} className={`group ${span} text-left`}>
      <div
        className="relative overflow-hidden transition-transform group-hover:-translate-y-1"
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
            >
              ↳ {formatPct(cumulative)} cum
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
  providers,
  totalStakeLamports,
}: {
  providers: ProviderStake[];
  totalStakeLamports: number;
}) {
  const top = providers[0];
  const topShare = top ? top.stake_lamports / totalStakeLamports : 0;
  const overConcentrated = topShare > 0.5;
  return (
    <section>
      <SectionHeader
        index={0}
        label="Hosting concentration"
        sub={`Stake share by provider, attributed by TPU IP · top ${providers.length} of many`}
      />
      {overConcentrated && top ? (
        <div
          role="alert"
          aria-live="polite"
          className="mb-4 flex items-start gap-3 px-4 py-3"
          style={{
            background: "var(--accent)",
            color: "rgba(0,0,0,0.85)",
            borderRadius: "var(--radius)",
            border: "1px solid rgba(0,0,0,0.18)",
          }}
        >
          <span
            aria-hidden
            className="mt-0.5 grid h-6 w-6 flex-shrink-0 place-items-center rounded-full"
            style={{ background: "rgba(0,0,0,0.85)", color: "var(--accent)" }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path d="M12 3 L22 21 L2 21 Z" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
              <line x1="12" y1="10" x2="12" y2="15" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
              <circle cx="12" cy="18" r="1.2" fill="currentColor" />
            </svg>
          </span>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-bold uppercase tracking-[0.18em]">Concentration risk</span>
            <span className="vm-display text-base font-bold leading-snug" style={{ letterSpacing: "-0.01em" }}>
              {top.provider} hosts {formatPct(topShare)} of all staked SOL — single point of operational failure
            </span>
          </div>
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
