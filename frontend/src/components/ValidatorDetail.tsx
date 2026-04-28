"use client";

import { useEffect, useState } from "react";

import { ConfidenceBadge } from "./ConfidenceBadge";
import {
  expectedBlocksPerDay,
  expectedSlotsPerEpoch,
  formatNumber,
  formatPct,
  formatSolShort,
  haversineKm,
  approxLatencyMs,
  formatKm,
} from "@/lib/stats";
import type { StoredValidator } from "@/lib/types";

const LAMPORTS_PER_SOL = 1_000_000_000;

function shortPubkey(pk: string): string {
  return `${pk.slice(0, 6)}…${pk.slice(-6)}`;
}

interface SignalLike {
  type?: string;
  [k: string]: unknown;
}

function describeSignal(signal: SignalLike): { label: string; detail: string } {
  const t = (signal.type as string) ?? "signal";
  switch (t) {
    case "rdns":
      return { label: "rDNS", detail: String(signal.hostname ?? "") };
    case "rdap":
      return { label: "RDAP", detail: `AS${signal.number} · ${signal.org}` };
    case "iptoasn":
      return { label: "iptoasn", detail: `AS${signal.number} · ${signal.org}` };
    case "peeringdb_facility":
      return { label: "PeeringDB", detail: `${signal.name} · ${signal.city}, ${signal.country}` };
    case "cloud_range":
      return { label: "Cloud range", detail: `${signal.provider} · ${signal.region} · ${signal.cidr}` };
    case "geoip_city":
      return { label: "GeoIP city", detail: `${signal.city ?? "—"}, ${signal.country}` };
    case "geoip_asn":
      return { label: "GeoIP ASN", detail: `AS${signal.number} · ${signal.org}` };
    default:
      return { label: t, detail: JSON.stringify(signal) };
  }
}

interface Props {
  validator: StoredValidator | null;
  onClose: () => void;
  totalSol: number;
  candidate: { lat: number; lon: number } | null;
}

export function ValidatorDetail({ validator, onClose, totalSol, candidate }: Props) {
  const [copied, setCopied] = useState(false);
  const [trackedPubkey, setTrackedPubkey] = useState<string | null>(null);

  // Reset the "Copied!" badge when a different validator is selected. Both
  // sides normalized to null so we don't loop on `undefined !== null`.
  const currentPubkey = validator?.pubkey ?? null;
  if (currentPubkey !== trackedPubkey) {
    setTrackedPubkey(currentPubkey);
    setCopied(false);
  }

  useEffect(() => {
    if (!validator) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [validator, onClose]);

  if (!validator) return null;

  const { location, confidence, signals } = validator;
  const sol = validator.stake_lamports / LAMPORTS_PER_SOL;
  const stakeShare = totalSol > 0 ? sol / totalSol : 0;
  const slotsPerEpoch = expectedSlotsPerEpoch(stakeShare);
  const blocksPerDay = expectedBlocksPerDay(stakeShare);

  const distanceKm =
    candidate && typeof location.latitude === "number" && typeof location.longitude === "number"
      ? haversineKm(candidate.lat, candidate.lon, location.latitude, location.longitude)
      : null;

  function copy(text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  const v = validator;
  const facility = location.datacenter;
  const locationLine = facility?.name
    ? `${facility.name} · ${facility.city}, ${facility.country}`
    : [location.city, location.country].filter(Boolean).join(", ") || "Unknown";

  return (
    <div className="fixed inset-0 z-40">
      <div
        className="absolute inset-0"
        style={{ background: "rgba(0,0,0,0.45)", backdropFilter: "blur(4px)" }}
        onClick={onClose}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-label="Validator details"
        className="absolute right-0 top-0 flex h-full w-full max-w-[480px] flex-col gap-4 overflow-y-auto border-l p-5"
        style={{
          background: "var(--bg-overlay)",
          borderColor: "var(--border)",
          color: "var(--fg)",
          backdropFilter: "blur(12px)",
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
              Validator
            </span>
            <h2 className="vm-display text-xl" style={{ color: "var(--fg)" }}>
              {shortPubkey(v.pubkey)}
            </h2>
            <button
              type="button"
              onClick={() => copy(v.pubkey)}
              className="self-start text-xs underline-offset-2 hover:underline"
              style={{ color: "var(--accent)", fontFamily: "var(--font-mono)" }}
            >
              {copied ? "Copied!" : "Copy full pubkey"}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center border text-base transition hover:opacity-80"
            style={{
              background: "var(--bg-elevated)",
              color: "var(--fg)",
              borderColor: "var(--border)",
              borderRadius: "var(--radius)",
            }}
          >
            ×
          </button>
        </div>

        {/* HFT-relevant headline metrics */}
        <div className="grid grid-cols-3 gap-2">
          <BigStat value={formatPct(stakeShare)} label="Stake share" accent />
          <BigStat value={formatNumber(slotsPerEpoch)} label="Slots / epoch" />
          <BigStat value={formatNumber(blocksPerDay)} label="Blocks / day" />
        </div>

        <p
          className="text-xs leading-relaxed"
          style={{ color: "var(--fg-muted)" }}
        >
          With {formatPct(stakeShare)} of mainnet stake this validator produces an
          expected <strong>{formatNumber(blocksPerDay)} blocks/day</strong>. Co-locating close
          to it shaves the round-trip on those blocks.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <ConfidenceBadge tier={confidence.tier} score={confidence.score} />
          {v.delinquent ? (
            <span
              className="rounded-full border px-2 py-0.5 text-xs font-semibold"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
            >
              DELINQUENT
            </span>
          ) : (
            <span
              className="rounded-full border px-2 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", color: "var(--fg-muted)" }}
            >
              active
            </span>
          )}
          {v.version ? (
            <span className="text-xs" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
              v{v.version}
            </span>
          ) : null}
        </div>

        {distanceKm !== null ? (
          <div
            className="border px-3 py-2 text-xs"
            style={{
              borderColor: "var(--accent)",
              background: "color-mix(in srgb, var(--accent) 6%, transparent)",
              borderRadius: "var(--radius)",
              color: "var(--fg)",
            }}
          >
            <span className="vm-display font-semibold" style={{ color: "var(--accent)" }}>
              {formatKm(distanceKm)}
            </span>{" "}
            from your candidate site · ≈ {approxLatencyMs(distanceKm).toFixed(1)} ms one-way fiber
          </div>
        ) : null}

        <DetailGrid
          rows={[
            { label: "Stake", value: `${formatSolShort(sol)} SOL`, mono: true },
            { label: "Location", value: locationLine },
            {
              label: "Coordinates",
              value:
                typeof location.latitude === "number" && typeof location.longitude === "number"
                  ? `${location.latitude.toFixed(3)}, ${location.longitude.toFixed(3)}`
                  : "—",
              mono: true,
            },
            {
              label: "ASN",
              value: location.asn
                ? `AS${location.asn.number} · ${location.asn.org}${
                    location.asn.country ? ` (${location.asn.country})` : ""
                  }`
                : "—",
              mono: !!location.asn,
            },
            { label: "CIDR", value: location.asn?.cidr ?? "—", mono: !!location.asn?.cidr },
            { label: "Gossip IP", value: v.gossip_ip ?? "—", mono: true },
            { label: "TPU IP", value: v.tpu_ip ?? "—", mono: true },
            { label: "RPC IP", value: v.rpc_ip ?? "—", mono: true },
            { label: "Last seen", value: new Date(v.last_seen_at).toUTCString(), mono: true },
          ]}
        />

        <section className="flex flex-col gap-2">
          <h3
            className="vm-display text-xs uppercase tracking-wider"
            style={{ color: "var(--fg-subtle)" }}
          >
            Enrichment audit trail
          </h3>
          {Array.isArray(signals) && signals.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {signals.map((sig, idx) => {
                const { label, detail } = describeSignal(sig as SignalLike);
                return (
                  <li
                    key={idx}
                    className="flex flex-col gap-0.5 border px-3 py-2 text-xs"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border)",
                      borderRadius: "var(--radius)",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    <span className="font-semibold" style={{ color: "var(--accent)" }}>
                      {label}
                    </span>
                    <span style={{ color: "var(--fg-muted)" }}>{detail}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs" style={{ color: "var(--fg-subtle)" }}>
              No enrichment signals recorded.
            </p>
          )}
        </section>

        <section className="flex flex-wrap gap-2 pt-2">
          <ExternalLink href={`https://solscan.io/account/${v.pubkey}`} label="Solscan" />
          <ExternalLink href={`https://www.validators.app/validators/${v.pubkey}?network=mainnet`} label="ValidatorsApp" />
          {typeof location.latitude === "number" && typeof location.longitude === "number" ? (
            <ExternalLink
              href={`https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}&zoom=10`}
              label="Open in map"
            />
          ) : null}
        </section>
      </aside>
    </div>
  );
}

function BigStat({ value, label, accent }: { value: string; label: string; accent?: boolean }) {
  return (
    <div
      className="border px-3 py-2"
      style={{
        background: accent ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "var(--bg-elevated)",
        borderColor: accent ? "var(--accent)" : "var(--border)",
        borderRadius: "var(--radius)",
      }}
    >
      <div
        className="vm-display text-xl"
        style={{ color: accent ? "var(--accent)" : "var(--fg)", letterSpacing: "-0.02em", fontWeight: 700 }}
      >
        {value}
      </div>
      <div className="mt-1 text-[9px] uppercase tracking-[0.15em]" style={{ color: "var(--fg-muted)" }}>
        {label}
      </div>
    </div>
  );
}

function DetailGrid({ rows }: { rows: { label: string; value: string; mono?: boolean }[] }) {
  return (
    <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-sm">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="py-1 text-xs uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
            {row.label}
          </dt>
          <dd
            className="py-1 break-words"
            style={{
              color: "var(--fg)",
              fontFamily: row.mono ? "var(--font-mono)" : "var(--font-body)",
              fontSize: row.mono ? "0.8rem" : undefined,
            }}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ExternalLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="border px-3 py-1.5 text-xs font-medium transition hover:opacity-80"
      style={{
        background: "var(--accent)",
        color: "var(--accent-fg)",
        borderColor: "var(--accent)",
        borderRadius: "var(--radius)",
      }}
    >
      {label} ↗
    </a>
  );
}
