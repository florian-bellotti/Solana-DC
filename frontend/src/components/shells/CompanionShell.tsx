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

export function CompanionShell({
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
  const topDC = stats.topDatacenters.slice(0, 8);
  const cumulativeAt: number[] = [];
  topDC.reduce((acc, d) => {
    const next = acc + d.stakeShare;
    cumulativeAt.push(next);
    return next;
  }, 0);
  const topCum = cumulativeAt[cumulativeAt.length - 1] ?? 0;

  const top10 = [...validators]
    .sort((a, b) => b.stake_lamports - a.stake_lamports)
    .slice(0, 10);

  return (
    <main
      className="relative mx-auto flex w-full max-w-[1180px] flex-col gap-12 px-6 pb-24 pt-12"
      style={{ color: "var(--fg)" }}
    >
      {/* ───── Hero ───── */}
      <section className="relative grid grid-cols-12 gap-6">
        {/* Floating ghost watermarks behind the hero */}
        <div aria-hidden className="pointer-events-none absolute -left-12 -top-6 -z-0 opacity-25">
          <Ghost size={180} />
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute right-4 top-32 -z-0 opacity-20"
          style={{ transform: "rotate(8deg)" }}
        >
          <Ghost size={120} />
        </div>

        <div className="relative z-10 col-span-12 md:col-span-9">
          <div className="mb-4 flex items-center gap-3">
            <span
              className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em]"
              style={{
                borderColor: "var(--border-strong)",
                background: "var(--bg-elevated)",
                color: "var(--accent)",
              }}
            >
              <Pip color="var(--accent)" /> The colocation companion
            </span>
            {backendError ? (
              <span className="text-xs" style={{ color: "var(--danger)" }}>
                · backend offline
              </span>
            ) : null}
          </div>
          <h1
            className="vm-display"
            style={{
              fontSize: "clamp(56px, 8vw, 116px)",
              lineHeight: 0.96,
              fontWeight: 400,
              letterSpacing: "-0.02em",
              fontFamily: "var(--font-instrument-serif)",
            }}
          >
            Your trusted{" "}
            <em
              style={{
                fontStyle: "italic",
                color: "var(--accent)",
              }}
            >
              colocation
            </em>{" "}
            companion.
          </h1>
          <p
            className="mt-6 max-w-[58ch] text-base md:text-lg"
            style={{ color: "var(--fg-muted)", lineHeight: 1.55 }}
          >
            More stake means more leader slots, which means more blocks. Tap a spot on the map
            and we&apos;ll tell you exactly how much stake you&apos;d catch within 100, 500,
            1000 and 3000 km — block-by-block.
          </p>
        </div>
      </section>

      {/* ───── Stat cards ───── */}
      <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          variant="purple"
          label="Validators tracked"
          value={formatNumber(stats.total)}
          sub={`${formatNumber(stats.uniqueDatacenters)} datacenters pinpointed`}
        />
        <StatCard
          variant="lavender"
          label="SOL staked · total"
          value={formatSolShort(stats.totalSol)}
          sub={`across ${formatNumber(stats.uniqueCountries)} countries`}
        />
        <StatCard
          variant="gold"
          label="Stake @ datacenter"
          value={formatPct(stats.stakeShareByTier.datacenter)}
          sub="resolved to a real rack"
        />
        <StatCard
          variant="white"
          label="Top facility"
          value={topDC[0] ? formatPct(topDC[0].stakeShare) : "—"}
          sub={topDC[0]?.name ?? "—"}
        />
      </section>

      {/* ───── Filters ───── */}
      <section
        className="rounded-3xl border px-5 py-4"
        style={{
          background: "var(--bg-elevated)",
          borderColor: "var(--border)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <h3
          className="vm-display mb-2 text-xl"
          style={{
            color: "var(--fg)",
            fontFamily: "var(--font-instrument-serif)",
            fontStyle: "italic",
          }}
        >
          Filter the field
        </h3>
        <Filters countries={countries} initial={{ country: filters.country, tier: filters.tier }} />
      </section>

      {/* ───── Map ───── */}
      <section>
        <div className="mb-4 flex items-baseline justify-between gap-3 px-1">
          <h2
            className="vm-display text-3xl md:text-4xl"
            style={{
              color: "var(--fg)",
              fontFamily: "var(--font-instrument-serif)",
              fontStyle: "italic",
            }}
          >
            The atlas
          </h2>
          <span className="text-xs" style={{ color: "var(--fg-muted)" }}>
            Click anywhere · drag to pan · scroll to zoom
          </span>
        </div>
        <div
          className="overflow-hidden border"
          style={{
            background: "var(--bg-elevated)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius-lg)",
            boxShadow: "var(--shadow-lg)",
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

      {/* ───── Reach panel (when pin set) ───── */}
      {analysis ? (
        <section className="relative">
          <div aria-hidden className="pointer-events-none absolute -right-4 -top-4 -z-0 opacity-30">
            <Ghost size={120} flip />
          </div>
          <div className="relative z-10">
            <h2
              className="vm-display mb-2 text-3xl md:text-4xl"
              style={{
                color: "var(--fg)",
                fontFamily: "var(--font-instrument-serif)",
                fontStyle: "italic",
              }}
            >
              From here, you&apos;d reach —
            </h2>
            <p className="mb-6 text-sm" style={{ color: "var(--fg-muted)" }}>
              Pin at{" "}
              <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg)" }}>
                {analysis.candidate.lat.toFixed(2)}, {analysis.candidate.lon.toFixed(2)}
              </span>
              . Each ring is a latency budget.
            </p>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {analysis.bands.map((band, idx) => (
                <BandCard key={band.km} band={band} variant={["purple", "lavender", "gold", "white"][idx % 4] as Variant} />
              ))}
            </div>

            <h3
              className="vm-display mt-10 mb-4 text-2xl"
              style={{
                color: "var(--fg)",
                fontFamily: "var(--font-instrument-serif)",
                fontStyle: "italic",
              }}
            >
              Closest big stakers
            </h3>
            <ul
              className="overflow-hidden rounded-3xl border"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border)",
                boxShadow: "var(--shadow-sm)",
              }}
            >
              {analysis.nearest.slice(0, 8).map((n, idx) => (
                <NearestRow
                  key={n.validator.pubkey}
                  rank={idx + 1}
                  nearest={n}
                  isSelected={selectedPubkey === n.validator.pubkey}
                  onPick={() => onSelect(n.validator)}
                />
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* ───── Targets ───── */}
      <section>
        <h2
          className="vm-display mb-1 text-3xl md:text-4xl"
          style={{
            color: "var(--fg)",
            fontFamily: "var(--font-instrument-serif)",
            fontStyle: "italic",
          }}
        >
          Where the stake actually sits
        </h2>
        <p className="mb-6 text-sm" style={{ color: "var(--fg-muted)" }}>
          The {topDC.length} densest datacenters together hold{" "}
          <strong style={{ color: "var(--accent)" }}>{formatPct(topCum)}</strong> of mainnet stake.
          Tap one to drop your pin there.
        </p>
        <ul className="grid gap-3 md:grid-cols-2">
          {topDC.map((dc, idx) => (
            <DCCard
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
        </ul>
      </section>

      {/* ───── Index ───── */}
      <section>
        <h2
          className="vm-display mb-1 text-3xl md:text-4xl"
          style={{
            color: "var(--fg)",
            fontFamily: "var(--font-instrument-serif)",
            fontStyle: "italic",
          }}
        >
          Top {top10.length} stakers
        </h2>
        <p className="mb-6 text-sm" style={{ color: "var(--fg-muted)" }}>
          Of {formatNumber(total)} validators, these get the most leader slots.
        </p>
        <ul
          className="overflow-hidden rounded-3xl border"
          style={{
            background: "var(--bg-elevated)",
            borderColor: "var(--border)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          {top10.map((v, idx) => (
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
      </section>

      <footer
        className="mt-4 flex flex-wrap items-baseline justify-between gap-3 px-2 text-xs"
        style={{ color: "var(--fg-muted)" }}
      >
        <span>
          Made with attention by{" "}
          <em style={{ color: "var(--accent)", fontFamily: "var(--font-instrument-serif)" }}>Companion</em>
        </span>
        <span>1 ms ≈ 200 km fiber one-way</span>
        <span>
          {latestScan
            ? `Last sync ${new Date(latestScan.finished_at ?? latestScan.started_at).toUTCString().slice(5, 22)}`
            : "Awaiting first sync"}
        </span>
      </footer>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Components
// ─────────────────────────────────────────────────────────────────────────────

type Variant = "purple" | "lavender" | "gold" | "white";

const VARIANT_BG: Record<Variant, string> = {
  purple: "var(--accent)",
  lavender: "#ede9fe",
  gold: "var(--accent-2)",
  white: "var(--bg-elevated)",
};

const VARIANT_FG: Record<Variant, string> = {
  purple: "#ffffff",
  lavender: "var(--fg)",
  gold: "#1a0b2e",
  white: "var(--fg)",
};

function StatCard({
  variant,
  label,
  value,
  sub,
}: {
  variant: Variant;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div
      className="relative overflow-hidden rounded-3xl px-5 py-5"
      style={{
        background: VARIANT_BG[variant],
        color: VARIANT_FG[variant],
        border: variant === "white" ? "1px solid var(--border)" : "none",
        boxShadow: variant === "white" ? "var(--shadow-sm)" : undefined,
        minHeight: 160,
      }}
    >
      {variant === "purple" || variant === "gold" ? (
        <div aria-hidden className="absolute -bottom-4 -right-3 opacity-25">
          <Ghost size={70} />
        </div>
      ) : null}
      <div
        className="text-[11px] uppercase tracking-[0.2em]"
        style={{ opacity: 0.7 }}
      >
        {label}
      </div>
      <div
        className="vm-display mt-3"
        style={{
          fontSize: "clamp(34px, 4vw, 52px)",
          lineHeight: 0.95,
          fontWeight: 400,
          letterSpacing: "-0.025em",
          fontFamily: "var(--font-instrument-serif)",
          whiteSpace: "nowrap",
        }}
      >
        {value}
      </div>
      <div className="mt-2 text-xs" style={{ opacity: 0.85 }}>
        {sub}
      </div>
    </div>
  );
}

function BandCard({ band, variant }: { band: CoverageBand; variant: Variant }) {
  return (
    <div
      className="relative overflow-hidden rounded-3xl px-5 py-5"
      style={{
        background: VARIANT_BG[variant],
        color: VARIANT_FG[variant],
        border: variant === "white" ? "1px solid var(--border)" : "none",
        boxShadow: variant === "white" ? "var(--shadow-sm)" : undefined,
        minHeight: 200,
      }}
    >
      <div
        className="text-[11px] uppercase tracking-[0.2em]"
        style={{ opacity: 0.7 }}
      >
        Within {formatKm(band.km)} · ≈ {band.approxLatencyMs.toFixed(0)} ms
      </div>
      <div
        className="vm-display mt-4"
        style={{
          fontSize: "clamp(40px, 5vw, 64px)",
          lineHeight: 0.95,
          fontWeight: 400,
          letterSpacing: "-0.03em",
          fontFamily: "var(--font-instrument-serif)",
        }}
      >
        {formatPct(band.stakeShare)}
      </div>
      <div className="mt-2 text-xs" style={{ opacity: 0.85 }}>
        {formatNumber(band.validators)} validators · {formatSolShort(band.totalSol)} SOL
      </div>
    </div>
  );
}

function DCCard({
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
        className="group flex w-full items-center gap-4 rounded-3xl border px-5 py-4 text-left transition hover:-translate-y-0.5"
        style={{
          background: "var(--bg-elevated)",
          borderColor: "var(--border)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div
          className="grid h-14 w-14 shrink-0 place-items-center rounded-full text-base font-bold"
          style={{
            background: rank <= 3 ? "var(--accent)" : rank <= 5 ? "var(--accent-2)" : "var(--bg)",
            color: rank <= 5 ? "#ffffff" : "var(--fg)",
          }}
        >
          {String(rank).padStart(2, "0")}
        </div>
        <div className="min-w-0 flex-1">
          <div
            className="vm-display truncate text-lg"
            style={{
              color: "var(--fg)",
              fontFamily: "var(--font-instrument-serif)",
              fontStyle: "italic",
              fontWeight: 400,
            }}
          >
            {dc.name}
          </div>
          <div className="truncate text-xs" style={{ color: "var(--fg-muted)" }}>
            {dc.city}, {dc.country} · {dc.validators} validators
          </div>
        </div>
        <div className="text-right">
          <div
            className="vm-display"
            style={{
              fontSize: 28,
              lineHeight: 1,
              color: "var(--accent)",
              letterSpacing: "-0.02em",
              fontFamily: "var(--font-instrument-serif)",
              fontWeight: 400,
            }}
          >
            {formatPct(dc.stakeShare)}
          </div>
          <div className="mt-0.5 text-[10px] uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
            cum {formatPct(cumulative)}
          </div>
        </div>
      </button>
    </li>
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
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[40px_1fr_120px_120px] items-center gap-4 border-b px-5 py-3 text-left transition hover:opacity-80"
        style={{
          borderColor: "var(--border)",
          background: isSelected ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent",
        }}
      >
        <span
          className="grid h-7 w-7 place-items-center rounded-full text-[11px] font-bold"
          style={{ background: "var(--accent)", color: "#fff" }}
        >
          {rank}
        </span>
        <div className="min-w-0 flex flex-col">
          <span
            className="vm-display truncate text-sm"
            style={{
              color: "var(--fg)",
              fontFamily: "var(--font-instrument-serif)",
              fontStyle: "italic",
            }}
          >
            {place}
          </span>
          <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
            {v.confidence.tier}
          </span>
        </div>
        <span className="text-xs tabular-nums" style={{ color: "var(--fg-muted)" }}>
          {formatKm(nearest.distanceKm)} · {approxLatencyMs(nearest.distanceKm).toFixed(1)} ms
        </span>
        <span
          className="vm-display text-right tabular-nums"
          style={{
            color: "var(--accent)",
            fontFamily: "var(--font-instrument-serif)",
            fontSize: 22,
          }}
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
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="grid w-full grid-cols-[40px_1fr_120px_120px] items-center gap-4 border-b px-5 py-3 text-left transition hover:opacity-80"
        style={{
          borderColor: "var(--border)",
          background: isSelected ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent",
        }}
      >
        <span
          className="grid h-7 w-7 place-items-center rounded-full text-[11px] font-bold"
          style={{ background: rank <= 3 ? "var(--accent-2)" : "var(--accent)", color: "#fff" }}
        >
          {rank}
        </span>
        <div className="min-w-0 flex flex-col">
          <span
            className="vm-display truncate text-sm"
            style={{
              color: "var(--fg)",
              fontFamily: "var(--font-instrument-serif)",
              fontStyle: "italic",
            }}
          >
            {place}
          </span>
          <span className="text-[10px] uppercase tracking-[0.2em]" style={{ color: "var(--fg-subtle)" }}>
            {validator.confidence.tier}
            {validator.location.asn ? ` · AS${validator.location.asn.number}` : ""}
            {validator.delinquent ? " · delinquent" : ""}
          </span>
        </div>
        <span className="text-xs tabular-nums" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
          {formatSolShort(sol)} SOL
        </span>
        <span
          className="vm-display text-right tabular-nums"
          style={{
            color: "var(--accent)",
            fontFamily: "var(--font-instrument-serif)",
            fontSize: 22,
          }}
        >
          {formatPct(share)}
        </span>
      </button>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Ghost SVG — Phantom-inspired, abstract not cartoon. No mouth, no smile.
// Just a wavy-bottom blob with two oval eyes.
// ─────────────────────────────────────────────────────────────────────────────

function Ghost({ size = 100, flip = false }: { size?: number; flip?: boolean }) {
  return (
    <svg
      width={size}
      height={size * 1.2}
      viewBox="0 0 100 120"
      aria-hidden
      style={flip ? { transform: "scaleX(-1)" } : undefined}
    >
      <defs>
        <linearGradient id="ghost-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#e9d5ff" />
        </linearGradient>
      </defs>
      <path
        d="M 10,60 Q 10,8 50,8 Q 90,8 90,60 V 108 Q 82,118 74,108 Q 66,118 58,108 Q 50,118 42,108 Q 34,118 26,108 Q 18,118 10,108 Z"
        fill="url(#ghost-grad)"
        stroke="var(--accent)"
        strokeWidth="2"
      />
      <ellipse cx="36" cy="52" rx="6" ry="9" fill="#1a0b2e" />
      <ellipse cx="64" cy="52" rx="6" ry="9" fill="#1a0b2e" />
      {/* tiny gold cheek pip — subtle, non-cartoon */}
      <circle cx="78" cy="62" r="3" fill="var(--accent-2)" opacity="0.7" />
    </svg>
  );
}

function Pip({ color }: { color: string }) {
  return <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />;
}
