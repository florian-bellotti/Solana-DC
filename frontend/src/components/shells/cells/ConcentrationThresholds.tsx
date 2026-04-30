import { formatNumber, formatPct, type DecentralizationStats, type NakamotoLevel } from "@/lib/stats";

import { DotPattern } from "./Decorations";
import { SectionHeader } from "./SectionHeader";
import { SWATCHES } from "./tones";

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

export function ConcentrationThresholds({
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
