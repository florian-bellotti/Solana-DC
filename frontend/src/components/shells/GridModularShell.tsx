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
import type { CoverageBand, DatacenterRollup, NearestValidator } from "@/lib/stats";
import type { ShellProps } from "./types";
import type { StoredValidator } from "@/lib/types";

const LAMPORTS_PER_SOL = 1_000_000_000;

const ACCENTS = [
  "var(--accent)",   // lilac
  "var(--accent-2)", // peach
  "var(--accent-3)", // butter
  "var(--accent-4)", // sky
  "var(--accent-5)", // mint
] as const;

const ACCENT_FG = ["#ffffff", "#ffffff", "#0f1023", "#0f1023", "#0f1023"] as const;

export function GridModularShell({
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
  const topDC = stats.topDatacenters.slice(0, 9);
  const cumulativeAt: number[] = [];
  topDC.reduce((acc, d) => {
    const next = acc + d.stakeShare;
    cumulativeAt.push(next);
    return next;
  }, 0);
  const topCum = cumulativeAt[cumulativeAt.length - 1] ?? 0;

  const top12Validators = [...validators]
    .sort((a, b) => b.stake_lamports - a.stake_lamports)
    .slice(0, 12);

  const date = latestScan
    ? new Date(latestScan.finished_at ?? latestScan.started_at).toISOString().slice(0, 10)
    : "—";

  return (
    <main
      className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-6 pb-24 pt-10"
      style={{ color: "var(--fg)" }}
    >
      {/* Top bar */}
      <div className="flex flex-wrap items-baseline justify-between gap-3 px-1 text-[11px] uppercase tracking-[0.2em]">
        <span style={{ color: "var(--fg)", fontWeight: 600 }}>validator-map</span>
        <span style={{ color: "var(--fg-muted)" }}>HFT colocation atlas · {date}</span>
        <span style={{ color: backendError ? "var(--danger)" : "var(--accent-5)" }}>
          {backendError ? "BACKEND ERR" : "● live"}
        </span>
      </div>

      {/* ───── HERO BENTO ───── */}
      <section className="grid grid-cols-12 gap-4">
        {/* Headline cell — spans 7 cols on desktop */}
        <Cell className="col-span-12 md:col-span-7 md:row-span-2" tone="cream" minH={420}>
          <Arc corner="br" size={260} color="var(--accent)" opacity={0.25} />
          <Arc corner="tl" size={120} color="var(--accent-2)" opacity={0.55} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.25em]" style={{ color: "var(--fg-muted)" }}>
              <Pip color="var(--accent-2)" />
              <span>Solana mainnet · stake-weighted</span>
            </div>
            <h1
              className="vm-display"
              style={{
                fontSize: "clamp(48px, 7vw, 92px)",
                lineHeight: 0.92,
                fontWeight: 700,
                letterSpacing: "-0.045em",
              }}
            >
              Pinpoint the<br />
              <span style={{ color: "var(--accent)" }}>blocks</span>.<br />
              Sit in the room.
            </h1>
            <p className="max-w-[40ch] text-sm" style={{ color: "var(--fg-muted)" }}>
              Stake share is the probability of producing the next block. Pick a colocation
              and we measure what you reach within 100, 500, 1000, 3000 km.
            </p>
          </div>
        </Cell>

        {/* SOL total */}
        <Cell className="col-span-6 md:col-span-5" tone="peach" minH={200}>
          <Arc corner="br" size={140} color="#ffffff" opacity={0.3} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <span className="text-[11px] uppercase tracking-[0.25em]" style={{ color: "rgba(255,255,255,0.85)" }}>
              SOL staked
            </span>
            <div>
              <span
                className="vm-display"
                style={{
                  fontSize: "clamp(56px, 7vw, 96px)",
                  lineHeight: 0.95,
                  fontWeight: 700,
                  letterSpacing: "-0.05em",
                  color: "#ffffff",
                  whiteSpace: "nowrap",
                }}
              >
                {formatSolShort(stats.totalSol)}
              </span>
              <div className="mt-1 text-xs" style={{ color: "rgba(255,255,255,0.85)" }}>
                across {formatNumber(stats.total)} validators
              </div>
            </div>
          </div>
        </Cell>

        {/* Pinpointable stake */}
        <Cell className="col-span-6 md:col-span-5" tone="lilac" minH={200}>
          <RingAccent value={stats.stakeShareByTier.datacenter} color="#ffffff" />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <span className="text-[11px] uppercase tracking-[0.25em]" style={{ color: "rgba(255,255,255,0.85)" }}>
              Pinpointable stake
            </span>
            <div>
              <span
                className="vm-display"
                style={{
                  fontSize: "clamp(48px, 6vw, 80px)",
                  lineHeight: 0.95,
                  fontWeight: 700,
                  letterSpacing: "-0.04em",
                  color: "#ffffff",
                  whiteSpace: "nowrap",
                }}
              >
                {formatPct(stats.stakeShareByTier.datacenter)}
              </span>
              <div className="mt-1 text-xs" style={{ color: "rgba(255,255,255,0.85)" }}>
                resolved to a datacenter
              </div>
            </div>
          </div>
        </Cell>
      </section>

      {/* Smaller stat strip */}
      <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <SmallStat
          label="Datacenters"
          value={formatNumber(stats.uniqueDatacenters)}
          tone="butter"
        />
        <SmallStat
          label="Countries"
          value={formatNumber(stats.uniqueCountries)}
          tone="sky"
        />
        <SmallStat
          label="Top facility"
          value={topDC[0] ? formatPct(topDC[0].stakeShare) : "—"}
          subLabel={topDC[0]?.city ?? "—"}
          tone="mint"
        />
        <SmallStat
          label="Top 9 cumulative"
          value={formatPct(topCum)}
          subLabel={`${topDC.length} sites`}
          tone="cream"
        />
      </section>

      {/* ───── MAP CELL ───── */}
      <section>
        <SectionHeader index={1} label="Geography" sub="Click anywhere to test as a colocation" />
        <Cell tone="white" pad={false}>
          <div className="border-b p-4" style={{ borderColor: "var(--border)" }}>
            <Filters countries={countries} initial={{ country: filters.country, tier: filters.tier }} />
          </div>
          <WorldMap
            validators={validators}
            onSelect={onSelect}
            selectedPubkey={selectedPubkey}
            candidate={candidate}
            onCandidateChange={onCandidateChange}
          />
        </Cell>
      </section>

      {/* ───── CANDIDATE COVERAGE BENTO ───── */}
      {analysis ? (
        <section>
          <SectionHeader
            index={2}
            label="Reach"
            sub={`From ${analysis.candidate.lat.toFixed(2)}, ${analysis.candidate.lon.toFixed(2)}`}
            accentColor="var(--accent-2)"
          />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {analysis.bands.map((band, idx) => (
              <BandCell key={band.km} band={band} tone={ACCENTS[idx % ACCENTS.length]} fg={ACCENT_FG[idx % ACCENT_FG.length]} />
            ))}
          </div>

          <div className="mt-4">
            <Cell tone="white" pad={false}>
              <div className="px-5 pt-4 pb-2 text-[11px] uppercase tracking-[0.25em]" style={{ color: "var(--fg-muted)" }}>
                Nearest top-12 stakers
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

      {/* ───── TARGETS BENTO ───── */}
      <section>
        <SectionHeader
          index={analysis ? 3 : 2}
          label="Targets"
          sub={`Top ${topDC.length} datacenters · ${formatPct(topCum)} of stake`}
        />
        <div className="grid grid-cols-12 gap-4">
          {topDC.map((dc, idx) => {
            // Top 3 get larger cells
            const span =
              idx === 0
                ? "col-span-12 md:col-span-6"
                : idx === 1
                ? "col-span-12 md:col-span-6"
                : idx === 2
                ? "col-span-12 md:col-span-4"
                : idx < 5
                ? "col-span-12 md:col-span-4"
                : "col-span-6 md:col-span-3";
            const tone = idx === 0 ? "lilac" : idx === 1 ? "peach" : idx === 2 ? "butter" : idx === 3 ? "sky" : idx === 4 ? "mint" : "cream";
            return (
              <DatacenterCell
                key={dc.key}
                rank={idx + 1}
                dc={dc}
                cumulative={cumulativeAt[idx]}
                span={span}
                tone={tone}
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

      {/* ───── INDEX ───── */}
      <section>
        <SectionHeader
          index={analysis ? 4 : 3}
          label="Index"
          sub={`Top 12 of ${formatNumber(total)} validators by stake`}
        />
        <Cell tone="white" pad={false}>
          <ul>
            {top12Validators.map((v, idx) => (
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
      </section>

      <footer
        className="mt-4 flex flex-wrap items-baseline justify-between gap-3 px-1 text-[10px] uppercase tracking-[0.25em]"
        style={{ color: "var(--fg-muted)" }}
      >
        <span>validator-map</span>
        <span>1 ms ≈ 200 km fiber one-way</span>
        <span>{date} · rev 2.0</span>
      </footer>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Cells & decorations
// ─────────────────────────────────────────────────────────────────────────────

type CellTone = "cream" | "white" | "lilac" | "peach" | "butter" | "sky" | "mint";

const TONE_BG: Record<CellTone, string> = {
  cream: "#f5f3ed",
  white: "#ffffff",
  lilac: "var(--accent)",
  peach: "var(--accent-2)",
  butter: "var(--accent-3)",
  sky: "var(--accent-4)",
  mint: "var(--accent-5)",
};

const TONE_FG: Record<CellTone, string> = {
  cream: "var(--fg)",
  white: "var(--fg)",
  lilac: "#ffffff",
  peach: "#ffffff",
  butter: "#0f1023",
  sky: "#0f1023",
  mint: "#0f1023",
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
        padding: pad ? "clamp(20px, 2.5vw, 32px)" : 0,
        minHeight: minH,
      }}
    >
      {children}
    </div>
  );
}

function SectionHeader({
  index,
  label,
  sub,
  accentColor = "var(--accent)",
}: {
  index: number;
  label: string;
  sub: string;
  accentColor?: string;
}) {
  return (
    <div className="mb-3 flex items-baseline gap-3 px-1">
      <span
        className="grid h-7 w-7 place-items-center text-[11px] font-bold"
        style={{
          background: accentColor,
          color: "#ffffff",
          borderRadius: "9999px",
        }}
      >
        {String(index).padStart(2, "0")}
      </span>
      <h2
        className="vm-display text-2xl"
        style={{ color: "var(--fg)", letterSpacing: "-0.025em", fontWeight: 700 }}
      >
        {label}
      </h2>
      <span className="text-xs" style={{ color: "var(--fg-muted)" }}>
        — {sub}
      </span>
    </div>
  );
}

function Arc({
  corner,
  size = 160,
  color,
  opacity = 1,
}: {
  corner: "tl" | "tr" | "bl" | "br";
  size?: number;
  color: string;
  opacity?: number;
}) {
  const paths: Record<typeof corner, string> = {
    tl: `M ${size},0 A ${size},${size} 0 0 0 0,${size} L 0,0 Z`,
    tr: `M 0,0 A ${size},${size} 0 0 1 ${size},${size} L ${size},0 Z`,
    bl: `M ${size},${size} A ${size},${size} 0 0 1 0,0 L 0,${size} Z`,
    br: `M 0,${size} A ${size},${size} 0 0 1 ${size},0 L ${size},${size} Z`,
  };
  const positions: Record<typeof corner, React.CSSProperties> = {
    tl: { top: 0, left: 0 },
    tr: { top: 0, right: 0 },
    bl: { bottom: 0, left: 0 },
    br: { bottom: 0, right: 0 },
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden
      className="absolute"
      style={{ ...positions[corner], opacity, pointerEvents: "none" }}
    >
      <path d={paths[corner]} fill={color} />
    </svg>
  );
}

function Pip({ color }: { color: string }) {
  return <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />;
}

function RingAccent({ value, color }: { value: number; color: string }) {
  // Decorative ring chart anchored to bottom-right of the cell.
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
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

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
  const onColor = tone !== "cream" && tone !== "white";
  return (
    <Cell tone={tone} minH={140}>
      <div className="flex h-full flex-col justify-between">
        <span
          className="text-[11px] uppercase tracking-[0.25em]"
          style={{ color: onColor ? "rgba(0,0,0,0.65)" : "var(--fg-muted)" }}
        >
          {label}
        </span>
        <div>
          <div
            className="vm-display"
            style={{
              fontSize: "clamp(32px, 4vw, 48px)",
              fontWeight: 700,
              letterSpacing: "-0.035em",
              lineHeight: 1,
              whiteSpace: "nowrap",
            }}
          >
            {value}
          </div>
          {subLabel ? (
            <div
              className="mt-1 text-xs"
              style={{ color: onColor ? "rgba(0,0,0,0.65)" : "var(--fg-muted)" }}
            >
              {subLabel}
            </div>
          ) : null}
        </div>
      </div>
    </Cell>
  );
}

function BandCell({ band, tone, fg }: { band: CoverageBand; tone: string; fg: string }) {
  // Inline radial-progress ring + stat
  const ring = 86;
  const stroke = 10;
  const r = (ring - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = c * Math.min(1, band.stakeShare);
  return (
    <div
      className="relative overflow-hidden p-5"
      style={{
        background: tone,
        color: fg,
        borderRadius: "var(--radius-lg)",
        minHeight: 200,
      }}
    >
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] uppercase tracking-[0.25em]" style={{ opacity: 0.85 }}>
          Within
        </span>
        <span className="text-[11px] uppercase tracking-[0.25em]" style={{ opacity: 0.85 }}>
          {formatKm(band.km)}
        </span>
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <div
            className="vm-display"
            style={{
              fontSize: "clamp(36px, 5vw, 56px)",
              lineHeight: 0.95,
              fontWeight: 700,
              letterSpacing: "-0.04em",
            }}
          >
            {formatPct(band.stakeShare)}
          </div>
          <div className="mt-1 text-xs" style={{ opacity: 0.85 }}>
            {formatNumber(band.validators)} val · ≈ {band.approxLatencyMs.toFixed(0)} ms
          </div>
        </div>
        <svg width={ring} height={ring} viewBox={`0 0 ${ring} ${ring}`} aria-hidden style={{ flexShrink: 0 }}>
          <circle cx={ring / 2} cy={ring / 2} r={r} fill="none" stroke={fg} strokeOpacity={0.25} strokeWidth={stroke} />
          <circle
            cx={ring / 2}
            cy={ring / 2}
            r={r}
            fill="none"
            stroke={fg}
            strokeWidth={stroke}
            strokeDasharray={`${dash} ${c}`}
            strokeLinecap="round"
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
  tone,
  onPick,
}: {
  rank: number;
  dc: DatacenterRollup;
  cumulative: number;
  span: string;
  tone: CellTone;
  onPick: () => void;
}) {
  const onColor = tone !== "cream" && tone !== "white";
  return (
    <button
      type="button"
      onClick={onPick}
      className={`group ${span} text-left`}
    >
      <div
        className="relative overflow-hidden transition-transform group-hover:-translate-y-1"
        style={{
          background: TONE_BG[tone],
          color: TONE_FG[tone],
          borderRadius: "var(--radius-lg)",
          border: tone === "white" || tone === "cream" ? "1px solid var(--border)" : "none",
          padding: "clamp(20px, 2.2vw, 28px)",
          minHeight: rank <= 2 ? 240 : 180,
        }}
      >
        {/* Decorative arc — only on the bigger cards */}
        {rank <= 3 ? <Arc corner="br" size={120} color="#ffffff" opacity={0.2} /> : null}

        <div className="relative z-10 flex h-full flex-col justify-between gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <span
              className="text-[10px] uppercase tracking-[0.25em]"
              style={{ color: onColor ? "rgba(0,0,0,0.65)" : "var(--fg-muted)" }}
            >
              #{String(rank).padStart(2, "0")} · {dc.validators} val
            </span>
            <span
              className="text-[10px] uppercase tracking-[0.25em]"
              style={{ color: onColor ? "rgba(0,0,0,0.65)" : "var(--fg-subtle)" }}
            >
              ↳ {formatPct(cumulative)} cum
            </span>
          </div>
          <div>
            <div
              className="vm-display"
              style={{
                fontSize: rank === 0 ? "clamp(28px, 3vw, 40px)" : "clamp(22px, 2.5vw, 32px)",
                lineHeight: 1.05,
                fontWeight: 700,
                letterSpacing: "-0.025em",
              }}
            >
              {dc.name}
            </div>
            <div
              className="mt-1 text-xs"
              style={{ color: onColor ? "rgba(0,0,0,0.7)" : "var(--fg-muted)" }}
            >
              {dc.city}, {dc.country}
            </div>
          </div>
          <div
            className="vm-display"
            style={{
              fontSize: rank <= 2 ? "clamp(48px, 5.5vw, 72px)" : "clamp(32px, 4vw, 48px)",
              lineHeight: 0.95,
              fontWeight: 700,
              letterSpacing: "-0.04em",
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
  const place =
    v.location.datacenter?.name ??
    [v.location.city, v.location.country].filter(Boolean).join(", ") ??
    "—";
  const tone = ACCENTS[(rank - 1) % ACCENTS.length];
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[40px_1fr_120px_120px_100px] items-center gap-4 border-b px-5 py-3 text-left transition hover:opacity-80"
        style={{
          borderColor: "var(--border)",
          background: isSelected ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent",
        }}
      >
        <span
          className="grid h-7 w-7 place-items-center text-[11px] font-bold"
          style={{ background: tone, color: "#fff", borderRadius: "9999px" }}
        >
          {rank}
        </span>
        <div className="flex flex-col">
          <span className="vm-display text-sm font-semibold" style={{ color: "var(--fg)" }}>
            {place}
          </span>
          <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
            {v.confidence.tier}
          </span>
        </div>
        <span className="text-xs tabular-nums" style={{ color: "var(--fg-muted)" }}>
          {formatKm(nearest.distanceKm)}
        </span>
        <span className="text-xs tabular-nums" style={{ color: "var(--fg-muted)" }}>
          ≈ {approxLatencyMs(nearest.distanceKm).toFixed(1)} ms
        </span>
        <span
          className="vm-display text-right tabular-nums"
          style={{ color: "var(--accent)", letterSpacing: "-0.02em", fontWeight: 700, fontSize: 18 }}
        >
          {formatPct(nearest.stakeShare)}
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
  const place =
    validator.location.datacenter?.name ??
    [validator.location.city, validator.location.country].filter(Boolean).join(", ") ??
    "—";
  const tone = ACCENTS[(rank - 1) % ACCENTS.length];

  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[40px_1fr_120px_120px_100px] items-center gap-4 border-b px-5 py-3 text-left transition hover:opacity-80"
        style={{
          borderColor: "var(--border)",
          background: isSelected ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent",
        }}
      >
        <span
          className="grid h-7 w-7 place-items-center text-[11px] font-bold"
          style={{ background: tone, color: "#fff", borderRadius: "9999px" }}
        >
          {rank}
        </span>
        <div className="flex flex-col">
          <span className="vm-display text-sm font-semibold" style={{ color: "var(--fg)" }}>
            {place}
          </span>
          <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
            {validator.confidence.tier}
            {validator.location.asn ? ` · AS${validator.location.asn.number}` : ""}
            {validator.delinquent ? " · delinquent" : ""}
          </span>
        </div>
        <span
          className="text-xs tabular-nums"
          style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
        >
          {formatSolShort(sol)} SOL
        </span>
        {/* stake share bar */}
        <div className="h-2 w-full overflow-hidden" style={{ background: "var(--border)", borderRadius: 9999 }}>
          <div
            style={{
              width: `${Math.min(100, share * 100 * 20)}%`,
              height: "100%",
              background: tone,
            }}
          />
        </div>
        <span
          className="vm-display text-right tabular-nums"
          style={{ color: "var(--accent)", letterSpacing: "-0.02em", fontWeight: 700, fontSize: 18 }}
        >
          {formatPct(share)}
        </span>
      </button>
    </li>
  );
}
