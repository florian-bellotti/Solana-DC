"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ConfidenceBadge } from "./ConfidenceBadge";
import {
  approxLatencyMs,
  clientFromVersion,
  expectedBlocksPerDay,
  expectedSlotsPerEpoch,
  formatKm,
  formatNumber,
  formatPct,
  formatSolShort,
  haversineKm,
} from "@/lib/stats";
import type { ActivePingLatency, IpRole, StoredValidator } from "@/lib/types";

const LAMPORTS_PER_SOL = 1_000_000_000;

function shortPubkey(pk: string): string {
  return `${pk.slice(0, 6)}…${pk.slice(-6)}`;
}

interface PeeringDbSignal {
  type: "peeringdb_facility";
  peeringdb_id: number;
  name: string;
  city: string;
  country: string;
}

function isPeeringDbSignal(s: SignalLike): s is SignalLike & PeeringDbSignal {
  return s.type === "peeringdb_facility" && typeof s.peeringdb_id === "number";
}

interface SignalLike {
  type?: string;
  ip_role?: IpRole;
  [k: string]: unknown;
}

function describeSignal(signal: SignalLike): { label: string; detail: string } {
  const t = (signal.type as string) ?? "signal";
  const role = signal.ip_role ? ` [${signal.ip_role}]` : "";
  switch (t) {
    case "rdns":
      return { label: `rDNS${role}`, detail: String(signal.hostname ?? "") };
    case "rdap":
      // RDAP IP queries don't expose an ASN; the backend stores 0 as a
      // sentinel so the org/country still surface. Hide the bogus AS0
      // prefix in the user-facing audit trail.
      return {
        label: "RDAP",
        detail: signal.number === 0 ? String(signal.org ?? "") : `AS${signal.number} · ${signal.org}`,
      };
    case "iptoasn":
      return { label: "iptoasn", detail: `AS${signal.number} · ${signal.org}` };
    case "peeringdb_facility":
      return { label: "PeeringDB", detail: `${signal.name} · ${signal.city}, ${signal.country}` };
    case "cloud_range":
      return {
        label: `Cloud range${role}`,
        detail: `${signal.provider} · ${signal.region} · ${signal.cidr}`,
      };
    case "geo_ip_city":
    case "geoip_city":
      return {
        label: `GeoIP city${role}`,
        detail: `${signal.city ?? "—"}, ${signal.country}`,
      };
    case "geo_ip_asn":
    case "geoip_asn":
      return { label: "GeoIP ASN", detail: `AS${signal.number} · ${signal.org}` };
    case "active_ping_latency":
    case "ripe_atlas_latency":
      // Active-ping signals are rendered in their own table below; here
      // we only return a compact summary in case the audit list is
      // shown without the table for some reason.
      return {
        label: `Ping (${signal.source ?? "ripe_atlas"})`,
        detail: `${signal.probe_city ?? "?"} · ${(signal.rtt_ms as number).toFixed(2)} ms`,
      };
    default:
      return { label: t, detail: JSON.stringify(signal) };
  }
}

type PingSignal = ActivePingLatency & { ip_role?: IpRole };

function isActivePingSignal(s: SignalLike): s is SignalLike & PingSignal {
  const t = s.type as string | undefined;
  return (t === "active_ping_latency" || t === "ripe_atlas_latency") && typeof s.rtt_ms === "number";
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
  // The list endpoint deliberately strips signals (payload size); when the
  // drawer opens we lazily fetch the full record so the audit trail and
  // active-ping latency table can render. `enriched` shadows the prop.
  const [enriched, setEnriched] = useState<StoredValidator | null>(null);
  const [enriching, setEnriching] = useState(false);

  // Reset transient drawer state during render when a different validator is
  // selected — including the `enriching` flag so the loader shows immediately,
  // before the fetch effect has a chance to run. Setting it inside the effect
  // body would cascade an extra render (and trip
  // `react-hooks/set-state-in-effect`).
  const currentPubkey = validator?.pubkey ?? null;
  if (currentPubkey !== trackedPubkey) {
    setTrackedPubkey(currentPubkey);
    setCopied(false);
    setEnriched(null);
    setEnriching(currentPubkey !== null);
  }

  const [fetchError, setFetchError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!validator) return;
    let cancelled = false;
    fetch(`/api/validators/${encodeURIComponent(validator.pubkey)}`, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((full: StoredValidator | null) => {
        if (cancelled) return;
        setFetchError(null);
        setEnriched(full);
        setEnriching(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setFetchError(e instanceof Error ? e.message : "Failed to load validator details");
        setEnriching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [validator, retryToken]);

  useEffect(() => {
    if (!validator) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [validator, onClose]);

  const dialogRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Focus management for the modal: focus the close button on open so Tab
  // / Shift+Tab keeps the keyboard inside the dialog. Restores the
  // previously focused element on close.
  useEffect(() => {
    if (!validator) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus();
    };
  }, [validator]);

  // Always declared before the early-return so hook ordering stays stable
  // across renders. `effective` falls back to the list-row payload while the
  // signals fetch is in flight.
  const effective: StoredValidator | null = enriched ?? validator;
  // Memoize from the underlying signals array so the `signalsRaw` literal
  // doesn't shift identity on every render.
  const effectiveSignals = effective?.signals;
  const signalsRaw = useMemo<SignalLike[]>(() => (effectiveSignals ?? []) as SignalLike[], [effectiveSignals]);
  const pings = useMemo(() => signalsRaw.filter(isActivePingSignal), [signalsRaw]);
  const sortedPings = useMemo(
    () => [...pings].sort((a, b) => a.rtt_ms - b.rtt_ms),
    [pings],
  );

  if (!validator) return null;
  if (!effective) return null;

  const { location, confidence, signals } = effective;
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

  const v = effective;
  const facility = location.datacenter;
  const split = location.split_deployment ?? null;
  // Headline + sub for the location block. Cloud facilities (AWS us-east-1
  // etc.) often have an empty city, so we don't compose the bad
  // "name · , country" string when that happens.
  const locationHeadline = facility?.name
    ? facility.name
    : location.city || location.country || "Unknown";
  const locationSubBits: string[] = [];
  if (facility?.name) {
    if (facility.city) locationSubBits.push(facility.city);
    if (facility.country) locationSubBits.push(facility.country);
  } else if (location.city && location.country) {
    locationSubBits.push(location.country);
  }
  const locationSub = locationSubBits.join(", ");

  return (
    <div className="fixed inset-0 z-40">
      <div
        className="absolute inset-0"
        style={{ background: "rgba(0,0,0,0.45)", backdropFilter: "blur(4px)" }}
        onClick={onClose}
        aria-hidden
      />

      <aside
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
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
              {v.name?.trim() || shortPubkey(v.pubkey)}
            </h2>
            {v.name?.trim() && (
              <span
                className="text-xs"
                style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                title={v.pubkey}
              >
                {shortPubkey(v.pubkey)}
              </span>
            )}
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
            ref={closeRef}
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

        {/* Headline metrics — leader-slot probability + expected blocks. */}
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
          expected <strong>{formatNumber(blocksPerDay)} blocks/day</strong>. Deploying nearby
          shortens the round-trip to every one of them.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <ConfidenceBadge tier={confidence.tier} />
          {v.delinquent ? (
            <span
              className="rounded-full border px-2 py-0.5 text-xs font-semibold"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
              title="Has not voted on consensus recently"
            >
              DELINQUENT
            </span>
          ) : null}
          {v.version ? (() => {
            const client = clientFromVersion(v.version);
            return (
              <span className="text-xs" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                {client ? `${client} ` : ""}
                v{v.version}
              </span>
            );
          })() : null}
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
            from your deployment pin · ≈ {approxLatencyMs(distanceKm).toFixed(1)} ms one-way over fiber
          </div>
        ) : null}

        {/* Headline location block. Renders cleanly even when cloud-region
            facilities have no city. */}
        <section
          className="flex flex-col gap-2 border p-4"
          style={{
            background: "color-mix(in srgb, var(--accent) 6%, var(--bg-elevated))",
            borderColor: "var(--accent)",
            borderRadius: "var(--radius)",
          }}
        >
          <span
            className="text-[10px] uppercase tracking-[0.2em]"
            style={{ color: "var(--accent)" }}
          >
            Location
          </span>
          <div
            className="vm-display text-xl"
            style={{ color: "var(--fg)", letterSpacing: "-0.02em", fontWeight: 700 }}
          >
            {locationHeadline}
          </div>
          {locationSub ? (
            <div className="text-sm" style={{ color: "var(--fg-muted)" }}>
              {locationSub}
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
            <span style={{ color: "var(--fg-subtle)" }}>
              <span className="uppercase tracking-wider">Lat / Lon</span>{" "}
              <span style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>
                {typeof location.latitude === "number" && typeof location.longitude === "number"
                  ? `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}`
                  : "—"}
              </span>
            </span>
            {facility?.peeringdb_id ? (
              <span style={{ color: "var(--fg-subtle)" }}>
                <span className="uppercase tracking-wider">PeeringDB</span>{" "}
                <a
                  href={`https://www.peeringdb.com/fac/${facility.peeringdb_id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "var(--accent)", fontFamily: "var(--font-mono)" }}
                  className="hover:underline"
                >
                  #{facility.peeringdb_id}
                </a>
              </span>
            ) : null}
          </div>
        </section>

        {split ? <SplitDeploymentBlock split={split} /> : null}

        {sortedPings.length > 0 ? (
          <PingTable pings={sortedPings} />
        ) : enriching ? (
          <p className="text-xs" style={{ color: "var(--fg-subtle)" }}>
            Loading active-ping measurements…
          </p>
        ) : fetchError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 border px-3 py-2 text-xs"
            style={{ borderColor: "var(--border)", color: "var(--fg-muted)", borderRadius: "var(--radius)" }}
          >
            <span>Couldn’t load full validator details ({fetchError}).</span>
            <button
              type="button"
              onClick={() => {
                setEnriching(true);
                setRetryToken((n) => n + 1);
              }}
              className="text-xs underline-offset-2 hover:underline"
              style={{ color: "var(--accent)" }}
            >
              Retry
            </button>
          </div>
        ) : null}

        <DetailGrid
          rows={[
            { label: "Stake", value: `${formatSolShort(sol)} SOL`, mono: true },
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

        <AuditTrail
          signals={(signals as SignalLike[]) ?? []}
          matchedPeeringDbId={facility?.peeringdb_id ?? null}
        />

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

/**
 * Renders the per-validator enrichment trail.
 *
 * PeeringDB returns *every* facility for the validator's ASN — large carriers
 * like Equinix or Telia surface 30–50+ facilities, only one of which is the
 * validator's actual location. We collapse those into a single grouped entry
 * (matched facility surfaced, the rest expandable) so the trail stays
 * scannable.
 */
function AuditTrail({
  signals,
  matchedPeeringDbId,
}: {
  signals: SignalLike[];
  matchedPeeringDbId: number | null;
}) {
  if (signals.length === 0) {
    return (
      <section className="flex flex-col gap-2">
        <h3 className="vm-display text-xs uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
          Enrichment audit trail
        </h3>
        <p className="text-xs" style={{ color: "var(--fg-subtle)" }}>
          No enrichment signals recorded.
        </p>
      </section>
    );
  }

  const peeringDb = signals.filter(isPeeringDbSignal);
  const others = signals.filter((s) => !isPeeringDbSignal(s));

  return (
    <section className="flex flex-col gap-2">
      <h3 className="vm-display text-xs uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
        Enrichment audit trail
      </h3>
      <ul className="flex flex-col gap-1.5">
        {others.map((sig, idx) => {
          const { label, detail } = describeSignal(sig);
          // Signal order can change between scans — derive a content-stable
          // key so React doesn't reuse a DOM node for a different signal.
          const stableKey = `${sig.type ?? "sig"}-${sig.ip_role ?? "_"}-${detail || idx}`;
          return (
            <li
              key={stableKey}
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
        {peeringDb.length > 0 ? (
          <PeeringDbGroup facilities={peeringDb} matchedId={matchedPeeringDbId} />
        ) : null}
      </ul>
    </section>
  );
}

function PeeringDbGroup({
  facilities,
  matchedId,
}: {
  facilities: (SignalLike & PeeringDbSignal)[];
  matchedId: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const matched = matchedId != null ? facilities.find((f) => f.peeringdb_id === matchedId) : undefined;
  const rest = matched ? facilities.filter((f) => f.peeringdb_id !== matched.peeringdb_id) : facilities;

  return (
    <li
      className="flex flex-col gap-1.5 border px-3 py-2 text-xs"
      style={{
        background: "var(--bg-elevated)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius)",
        fontFamily: "var(--font-mono)",
      }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold" style={{ color: "var(--accent)" }}>
          PeeringDB · {facilities.length} {facilities.length === 1 ? "facility" : "facilities"} for ASN
        </span>
        {rest.length > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded((x) => !x)}
            className="hover:underline"
            style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}
          >
            {expanded ? "hide" : `show ${rest.length} more`}
          </button>
        ) : null}
      </div>
      <p style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-body)" }}>
        Every facility this validator&rsquo;s ASN operates from. Only the one matched to the
        resolved location is the actual host; the rest are listed for audit.
      </p>
      {matched ? (
        <div
          className="flex flex-col gap-0.5 border-l-2 pl-2"
          style={{ borderColor: "var(--accent)", color: "var(--fg)" }}
        >
          <span className="font-semibold" style={{ color: "var(--accent)" }}>
            ✓ Matched · #{matched.peeringdb_id}
          </span>
          <span style={{ color: "var(--fg-muted)" }}>
            {matched.name} · {matched.city}, {matched.country}
          </span>
        </div>
      ) : null}
      {expanded && rest.length > 0 ? (
        <ul className="flex flex-col gap-0.5" style={{ color: "var(--fg-muted)" }}>
          {rest.map((f) => (
            <li key={f.peeringdb_id}>
              #{f.peeringdb_id} · {f.name} · {f.city}, {f.country}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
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

function SplitDeploymentBlock({ split }: { split: NonNullable<import("@/lib/types").SplitDeployment> }) {
  const rows: { role: string; city: string | null; country: string | null }[] = [
    { role: "Gossip", city: split.gossip_city, country: split.gossip_country },
    { role: "TPU", city: split.tpu_city, country: split.tpu_country },
    { role: "RPC", city: split.rpc_city, country: split.rpc_country },
  ].filter((r) => r.city || r.country);
  return (
    <section
      className="flex flex-col gap-2 border p-3"
      style={{
        borderColor: "var(--warning, #d4a017)",
        background: "color-mix(in srgb, var(--warning, #d4a017) 8%, var(--bg-elevated))",
        borderRadius: "var(--radius)",
      }}
    >
      <div className="flex items-center gap-2">
        <span
          className="text-[10px] uppercase tracking-[0.2em]"
          style={{ color: "var(--warning, #d4a017)", fontWeight: 700 }}
        >
          Split deployment
        </span>
      </div>
      <p className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>
        Gossip, TPU and RPC IPs resolve to different cities. The headline
        location reflects the <strong>TPU</strong> IP — that&rsquo;s the
        ingress endpoint where transactions arrive when this validator is
        leader, and the right reference for low-latency deployment.
      </p>
      <table className="w-full text-xs" style={{ fontFamily: "var(--font-mono)" }}>
        <tbody>
          {rows.map((r) => (
            <tr key={r.role} className="border-t" style={{ borderColor: "var(--border)" }}>
              <td className="py-1 pr-2 uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
                {r.role}
              </td>
              <td className="py-1" style={{ color: "var(--fg)" }}>
                {r.city ?? "—"}
                {r.country ? `, ${r.country}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function PingTable({ pings }: { pings: PingSignal[] }) {
  const best = pings[0];
  const sources = Array.from(new Set(pings.map((p) => p.source ?? "ripe_atlas")));
  const sourceLabel = sources.length === 1 ? sources[0] : sources.join(" + ");
  return (
    <section
      className="flex flex-col gap-2 border p-3"
      style={{
        background: "var(--bg-elevated)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius)",
      }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3
          className="vm-display text-xs uppercase tracking-wider"
          style={{ color: "var(--fg-subtle)" }}
        >
          Active ping latency
        </h3>
        <span className="text-[10px] uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
          {pings.length} probe{pings.length === 1 ? "" : "s"} · {sourceLabel}
        </span>
      </div>
      <p className="text-xs leading-relaxed" style={{ color: "var(--fg-muted)" }}>
        Round-trip times measured against this validator. Closest probe ={" "}
        <strong style={{ color: "var(--accent)" }}>
          {best.probe_city ?? "?"} {best.rtt_ms.toFixed(2)} ms
        </strong>
        {" — physical location is within ~"}
        {Math.round(best.rtt_ms * 100)} km of that probe (fiber speed-of-light bound).
      </p>
      <div className="max-h-72 overflow-y-auto">
        <table className="w-full text-xs" style={{ fontFamily: "var(--font-mono)" }}>
          <thead className="text-[10px] uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
            <tr>
              <th className="py-1 pr-2 text-left">Probe</th>
              <th className="py-1 pr-2 text-left">Country</th>
              <th className="py-1 pr-2 text-right">RTT (ms)</th>
              <th className="py-1 pr-2 text-left">Src</th>
            </tr>
          </thead>
          <tbody>
            {pings.map((p, idx) => {
              const source = p.source ?? "ripe_atlas";
              const isRipe = source === "ripe_atlas" && p.probe_id > 0;
              const lat = p.probe_latitude;
              const lon = p.probe_longitude;
              const coords = typeof lat === "number" && typeof lon === "number" ? `${lat.toFixed(2)},${lon.toFixed(2)}` : null;
              const fullCoords = typeof lat === "number" && typeof lon === "number" ? `${lat.toFixed(4)}, ${lon.toFixed(4)}` : null;
              const probeRef = isRipe ? `#${p.probe_id}` : null;
              const subtitleParts = [probeRef, coords].filter(Boolean) as string[];
              const tooltipParts = [
                isRipe ? `RIPE Atlas probe ${p.probe_id}` : null,
                p.probe_city && p.probe_country ? `${p.probe_city}, ${p.probe_country}` : null,
                fullCoords,
              ].filter(Boolean) as string[];
              return (
                <tr
                  key={`${p.probe_id}-${idx}`}
                  className="border-t"
                  title={tooltipParts.join(" • ")}
                  style={{
                    borderColor: "var(--border)",
                    background: idx === 0 ? "color-mix(in srgb, var(--accent) 6%, transparent)" : undefined,
                  }}
                >
                  <td className="py-1 pr-2" style={{ color: idx === 0 ? "var(--accent)" : "var(--fg)" }}>
                    <div>{p.probe_city ?? "—"}</div>
                    {subtitleParts.length > 0 && (
                      <div className="text-[10px]" style={{ color: "var(--fg-subtle)" }}>
                        {isRipe ? (
                          <>
                            <a
                              href={`https://atlas.ripe.net/probes/${p.probe_id}/`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:underline"
                            >
                              {probeRef}
                            </a>
                            {coords && <span> · {coords}</span>}
                          </>
                        ) : (
                          subtitleParts.join(" · ")
                        )}
                      </div>
                    )}
                  </td>
                  <td className="py-1 pr-2 align-top" style={{ color: "var(--fg-muted)" }}>
                    {p.probe_country ?? "—"}
                  </td>
                  <td className="py-1 pr-2 text-right align-top" style={{ color: idx === 0 ? "var(--accent)" : "var(--fg)" }}>
                    {p.rtt_ms.toFixed(2)}
                  </td>
                  <td className="py-1 pr-2 align-top" style={{ color: "var(--fg-subtle)" }}>
                    {source.replace(/_/g, " ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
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
