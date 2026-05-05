"use client";

import { useMemo } from "react";

import { ChoroplethWorldMap } from "../ChoroplethWorldMap";
import { ClusterWorldMap } from "../ClusterWorldMap";
import { formatNumber, formatPct, formatSolShort, SOL_TOTAL_SUPPLY } from "@/lib/stats";
import { countryName } from "@/lib/geo";

import { BandCell } from "./cells/BandCell";
import { Cell } from "./cells/Cell";
import { ClientDiversity } from "./cells/ClientDiversity";
import { ConcentrationThresholds } from "./cells/ConcentrationThresholds";
import { ContinentCell } from "./cells/ContinentCell";
import { DatacenterCell } from "./cells/DatacenterCell";
import { DatacenterTable } from "./cells/DatacenterTable";
import { DotPattern, RingChart } from "./cells/Decorations";
import { HeroHeadline } from "./cells/HeroHeadline";
import { NearestRow } from "./cells/NearestRow";
import { ProviderConcentration } from "./cells/ProviderConcentration";
import { SectionHeader } from "./cells/SectionHeader";
import { SmallStat } from "./cells/SmallStat";
import { SWATCHES } from "./cells/tones";
import { UnderRepresented } from "./cells/UnderRepresented";
import { ValidatorList } from "./cells/ValidatorList";
import { ViewToggle } from "./cells/ViewToggle";
import type { ShellProps } from "./types";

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
  const topDC = stats.topDatacenters.slice(0, 12);
  const topProviders = providers.slice(0, 6);
  const { cumulativeAt, topCum } = useMemo(() => {
    const acc: number[] = [];
    let running = 0;
    for (const d of topDC) {
      running += d.stakeShare;
      acc.push(running);
    }
    return { cumulativeAt: acc, topCum: acc[acc.length - 1] ?? 0 };
  }, [topDC]);

  const allSorted = useMemo(
    () => [...validators].sort((a, b) => b.stake_lamports - a.stake_lamports),
    [validators],
  );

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
        <Cell className="col-span-12 md:col-span-7 md:row-span-2 min-h-[320px] sm:min-h-[400px] md:min-h-[460px]" tone="cream">
          <DotPattern color="var(--fg)" opacity={0.08} corner="br" size={220} />
          <div className="relative z-10 flex h-full flex-col justify-between">
            <HeroHeadline view={view} />
          </div>
        </Cell>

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
                across {formatNumber(stats.total)} validators ·{" "}
                {formatPct(stats.totalSol / SOL_TOTAL_SUPPLY, 1)} of supply
              </div>
            </div>
          </div>
        </Cell>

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

      {/* ───── METHOD ───── */}
      <section>
        <SectionHeader
          index={0}
          label="Method"
          sub="How locations get pinned down"
        />
        <Cell tone="white">
          <p
            className="text-sm leading-relaxed"
            style={{ color: "var(--fg)" }}
          >
            We pull the full validator list from on-chain data and aggregate
            every signal we can find on each one: reverse DNS, IP ownership,
            registry geolocation, datacenter rosters. To nail down the exact
            location, we send latency probes from anchors around the world. A
            round-trip under 3 ms means the server sits in the same metro as
            the probe, so we keep narrowing in pass by pass until we hit it.
            Every result is tagged with how confident we are.
          </p>
        </Cell>
      </section>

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

          <ConcentrationThresholds
            index={analysis ? 4 : 3}
            decentralization={decentralization}
          />

          {decentralization.clients.length > 0 ? (
            <ClientDiversity
              index={analysis ? 5 : 4}
              clients={decentralization.clients}
              clientVersions={decentralization.clientVersions}
              identifiedShare={decentralization.identifiedClientStakeShare}
            />
          ) : null}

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
          {/* ───── TOP FACILITIES ─────
              Top 3 stay as colored hero cards (the visual anchor); ranks
              4+ flow into a compact monochrome table — too many color
              boxes flatten the hierarchy. */}
          <section>
            <SectionHeader
              index={analysis ? 3 : 2}
              label="Top facilities"
              sub={`${topDC.length} datacenters concentrate ${formatPct(topCum)} of stake`}
            />
            <div className="grid grid-cols-12 gap-4">
              {topDC.slice(0, 3).map((dc, idx) => {
                const span =
                  idx === 0
                    ? "col-span-12 md:col-span-7"
                    : idx === 1
                    ? "col-span-12 md:col-span-5"
                    : "col-span-12 md:col-span-12";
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
            {topDC.length > 3 ? (
              <div className="mt-4">
                <DatacenterTable
                  rows={topDC.slice(3)}
                  startRank={4}
                  cumulative={cumulativeAt.slice(3)}
                  onPick={(dc) => {
                    if (dc.latitude != null && dc.longitude != null) {
                      onCandidateChange({ lat: dc.latitude, lon: dc.longitude });
                      if (typeof window !== "undefined") {
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }
                    }
                  }}
                />
              </div>
            ) : null}
          </section>

          {topProviders.length > 0 && totalProviderStakeLamports > 0 ? (
            <ProviderConcentration
              index={analysis ? 4 : 3}
              providers={topProviders}
              totalStakeLamports={totalProviderStakeLamports}
            />
          ) : null}

          {/* ───── INDEX (full, virtualised) ───── */}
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
              <ValidatorList
                validators={allSorted}
                totalSol={stats.totalSol}
                selectedPubkey={selectedPubkey}
                onSelect={onSelect}
              />
            </div>
          </section>
        </>
      )}

      <footer
        className="mt-4 flex flex-col gap-3 px-1 text-[10px] font-bold uppercase tracking-[0.2em] sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between"
        style={{ color: "var(--fg-muted)" }}
      >
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span>Solana DC</span>
          <span style={{ color: "var(--fg-subtle)" }}>·</span>
          <span>
            built by{" "}
            <a
              href="https://x.com/avnu_fi"
              target="_blank"
              rel="noopener noreferrer"
              className="underline-offset-4 transition hover:underline"
              style={{ color: "var(--fg)" }}
            >
              avnu
            </a>
          </span>
        </span>
        <span>1 ms ≈ 200 km of fiber, one-way</span>
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <a
            href="https://stakewiz.com/validator/avnu2RYyQbLL4LQnwi7ismwDNaegnXeUEzvZb2FUptF"
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 transition hover:underline"
            style={{ color: "var(--accent-2)" }}
          >
            ★ Stake with avnu to support this
          </a>
          <span style={{ color: "var(--fg-subtle)" }}>·</span>
          <span>scanned {date}</span>
        </span>
      </footer>
    </main>
  );
}
