"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import { select } from "d3-selection";
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import type { Feature, FeatureCollection, Geometry } from "geojson";

import worldTopology from "world-atlas/countries-110m.json";

import { useTheme } from "@/lib/theme-context";
import type { MarkerStyle } from "@/lib/themes";
import type { ConfidenceTier, StoredValidator } from "@/lib/types";
import { DEFAULT_BANDS_KM } from "@/lib/stats";

const WIDTH = 960;
const HEIGHT = 480;

const TIER_VAR: Record<ConfidenceTier, string> = {
  datacenter: "var(--confidence-datacenter)",
  city: "var(--confidence-city)",
  country: "var(--confidence-country)",
  unknown: "var(--confidence-unknown)",
};

const projection = geoNaturalEarth1().fitSize([WIDTH, HEIGHT], { type: "Sphere" } as never);
const pathGen = geoPath(projection);

// Generate a closed polyline of `points` lat/lon pairs around (lat,lon) at
// great-circle radius `radiusKm`. Used to visualise colocation reach bands on
// top of the projection.
function geodesicCircle(lat: number, lon: number, radiusKm: number, points = 96): [number, number][] {
  const R = 6371;
  const angularRadius = radiusKm / R;
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const out: [number, number][] = [];
  for (let i = 0; i < points; i++) {
    const bearing = (i / points) * 2 * Math.PI;
    const sinLat =
      Math.sin(latRad) * Math.cos(angularRadius) +
      Math.cos(latRad) * Math.sin(angularRadius) * Math.cos(bearing);
    const lat2 = Math.asin(sinLat);
    const y = Math.sin(bearing) * Math.sin(angularRadius) * Math.cos(latRad);
    const x = Math.cos(angularRadius) - Math.sin(latRad) * sinLat;
    const lon2 = lonRad + Math.atan2(y, x);
    out.push([(lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI]);
  }
  return out;
}

interface MapMarker {
  pubkey: string;
  baseLat: number;
  baseLon: number;
  jitterLat: number;
  jitterLon: number;
  jitterMagnitude: number;
  stakeLamports: number;
  stakeShare: number;
  tier: ConfidenceTier;
  validator: StoredValidator;
}

function jitterFor(pubkey: string, magnitude: number): [number, number] {
  let h = 2166136261;
  for (let i = 0; i < pubkey.length; i++) {
    h ^= pubkey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const x = ((h >>> 0) % 10000) / 10000 - 0.5;
  const y = (((h * 7919) >>> 0) % 10000) / 10000 - 0.5;
  return [x * magnitude, y * magnitude];
}

function buildMarkers(validators: StoredValidator[], totalLamports: number): MapMarker[] {
  return validators
    .filter(
      (v): v is StoredValidator & { location: { latitude: number; longitude: number } } =>
        typeof v.location.latitude === "number" && typeof v.location.longitude === "number"
    )
    .map((v) => {
      const tier = v.confidence.tier;
      const magnitude = tier === "datacenter" ? 0.6 : tier === "city" ? 1.5 : tier === "country" ? 6 : 8;
      const [dx, dy] = jitterFor(v.pubkey, magnitude);
      return {
        pubkey: v.pubkey,
        baseLat: v.location.latitude as number,
        baseLon: v.location.longitude as number,
        jitterLat: dy,
        jitterLon: dx,
        jitterMagnitude: magnitude,
        stakeLamports: v.stake_lamports,
        stakeShare: totalLamports > 0 ? v.stake_lamports / totalLamports : 0,
        tier,
        validator: v,
      };
    });
}

// Stake-share-weighted radius. We want HFT-relevant validators (the heavy
// stakers — they get more leader slots) to dominate the visual. Radius ranges
// from ~2.5 to ~16 px in unscaled space.
function markerRadius(stakeShare: number): number {
  const base = Math.sqrt(Math.max(stakeShare, 0));
  // 1% share → 4.5 px, 5% share → ~10 px, 10% → ~14 px
  return 2.5 + base * 45;
}

interface WorldMapProps {
  validators: StoredValidator[];
  onSelect: (v: StoredValidator) => void;
  selectedPubkey: string | null;
  candidate: { lat: number; lon: number } | null;
  onCandidateChange: (c: { lat: number; lon: number } | null) => void;
}

export function WorldMap({
  validators,
  onSelect,
  selectedPubkey,
  candidate,
  onCandidateChange,
}: WorldMapProps) {
  const { theme } = useTheme();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);

  // Track drag-vs-click distinction so dragging the map doesn't drop a pin.
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const topology = worldTopology as unknown as Topology;
  const countries = feature(topology, topology.objects.countries) as unknown as FeatureCollection<Geometry>;

  const totalLamports = useMemo(
    () => validators.reduce((s, v) => s + v.stake_lamports, 0),
    [validators]
  );
  const markers = useMemo(() => buildMarkers(validators, totalLamports), [validators, totalLamports]);

  useEffect(() => {
    if (!svgRef.current) return;
    const svg = select(svgRef.current);
    const zoomBehavior = d3Zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, 24])
      .on("zoom", (event) => {
        setTransform(event.transform);
      });
    zoomRef.current = zoomBehavior;
    svg.call(zoomBehavior);
    return () => {
      svg.on(".zoom", null);
    };
  }, []);

  function zoomBy(factor: number) {
    if (!svgRef.current || !zoomRef.current) return;
    select(svgRef.current).call(zoomRef.current.scaleBy, factor);
  }
  function resetZoom() {
    if (!svgRef.current || !zoomRef.current) return;
    select(svgRef.current).call(zoomRef.current.transform, zoomIdentity);
  }

  function onMouseDown(e: React.MouseEvent) {
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  }

  // Click on empty map area drops or moves the colocation candidate.
  function onMapClick(e: React.MouseEvent<SVGSVGElement>) {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;

    const target = e.target as Element;
    // Only background (rect) or svg root — markers and their groups stop propagation.
    if (target.tagName !== "rect" && target.tagName !== "svg" && target.tagName !== "path") return;
    if (!svgRef.current) return;

    const rect = svgRef.current.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const vbX = (cssX / rect.width) * WIDTH;
    const vbY = (cssY / rect.height) * HEIGHT;
    const [unX, unY] = transform.invert([vbX, vbY]);
    const lonLat = projection.invert?.([unX, unY]);
    if (!lonLat) return;
    onCandidateChange({ lat: lonLat[1], lon: lonLat[0] });
  }

  const jitterDamp = Math.max(0, 1 - (transform.k - 1) / 8);

  // Candidate projection in viewBox coords (pre-zoom transform)
  const candidateProjected = candidate ? projection([candidate.lon, candidate.lat]) : null;

  return (
    <div
      className="relative overflow-hidden border"
      style={{
        background: "var(--bg-elevated)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius-lg)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="Interactive world map of Solana validator locations"
        className="block h-auto w-full cursor-crosshair active:cursor-grabbing"
        style={{ touchAction: "none" }}
        onMouseDown={onMouseDown}
        onClick={onMapClick}
      >
        <defs>
          <filter id="marker-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect width={WIDTH} height={HEIGHT} fill="var(--map-water)" />

        <g transform={transform.toString()}>
          {/* Continents */}
          <g>
            {countries.features.map((f: Feature, idx: number) => {
              const d = pathGen(f);
              if (!d) return null;
              return (
                <path
                  key={idx}
                  d={d}
                  fill="var(--map-land)"
                  stroke="var(--map-stroke)"
                  strokeWidth={0.5 / transform.k}
                />
              );
            })}
          </g>

          {/* Colocation reach bands */}
          {candidate
            ? DEFAULT_BANDS_KM.map((km, idx) => {
                const ring = geodesicCircle(candidate.lat, candidate.lon, km);
                const projected = ring
                  .map((pt) => projection(pt))
                  .filter((p): p is [number, number] => Array.isArray(p));
                if (projected.length < 3) return null;
                const points = projected.map((p) => p.join(",")).join(" ");
                const opacity = 0.06 + 0.06 * (DEFAULT_BANDS_KM.length - idx);
                return (
                  <polygon
                    key={km}
                    points={points}
                    fill="var(--accent)"
                    fillOpacity={opacity}
                    stroke="var(--accent)"
                    strokeWidth={1.2 / transform.k}
                    strokeDasharray={`${4 / transform.k} ${4 / transform.k}`}
                    strokeOpacity={0.55}
                    pointerEvents="none"
                    style={{ animation: "vm-radius-pulse 4s ease-in-out infinite" }}
                  />
                );
              })
            : null}

          {/* Markers */}
          <g>
            {markers.map((m) => {
              const lon = m.baseLon + m.jitterLon * jitterDamp;
              const lat = m.baseLat + m.jitterLat * jitterDamp;
              const projected = projection([lon, lat]);
              if (!projected) return null;
              const [cx, cy] = projected;
              const r = markerRadius(m.stakeShare) / Math.sqrt(transform.k);
              const isSelected = selectedPubkey === m.pubkey;
              return (
                <Marker
                  key={m.pubkey}
                  cx={cx}
                  cy={cy}
                  r={r}
                  tier={m.tier}
                  style={theme.markerStyle}
                  selected={isSelected}
                  pubkey={m.pubkey}
                  stakeShare={m.stakeShare}
                  validator={m.validator}
                  onPick={() => onSelect(m.validator)}
                />
              );
            })}
          </g>

          {/* Candidate crosshair on top of everything */}
          {candidateProjected ? (
            <g pointerEvents="none">
              <circle
                cx={candidateProjected[0]}
                cy={candidateProjected[1]}
                r={5 / transform.k}
                fill="var(--accent)"
                stroke="var(--bg-elevated)"
                strokeWidth={1.5 / transform.k}
              />
              <line
                x1={candidateProjected[0] - 12 / transform.k}
                x2={candidateProjected[0] + 12 / transform.k}
                y1={candidateProjected[1]}
                y2={candidateProjected[1]}
                stroke="var(--accent)"
                strokeWidth={1.4 / transform.k}
              />
              <line
                x1={candidateProjected[0]}
                x2={candidateProjected[0]}
                y1={candidateProjected[1] - 12 / transform.k}
                y2={candidateProjected[1] + 12 / transform.k}
                stroke="var(--accent)"
                strokeWidth={1.4 / transform.k}
              />
            </g>
          ) : null}
        </g>
      </svg>

      {/* Map controls */}
      <div className="absolute bottom-3 right-3 z-10 flex flex-col gap-1">
        <ZoomBtn label="+" onClick={() => zoomBy(1.5)} />
        <ZoomBtn label="−" onClick={() => zoomBy(1 / 1.5)} />
        <ZoomBtn label="⟳" onClick={resetZoom} />
        {candidate ? (
          <ZoomBtn
            label="✕"
            onClick={() => onCandidateChange(null)}
            title="Remove colocation pin"
          />
        ) : null}
      </div>

      {/* Hint when no pin yet */}
      {!candidate ? (
        <div
          className="pointer-events-none absolute left-3 top-3 z-10 max-w-[260px] border px-3 py-2 text-xs"
          style={{
            background: "var(--bg-overlay)",
            borderColor: "var(--accent)",
            borderRadius: "var(--radius)",
            color: "var(--fg)",
            backdropFilter: "blur(6px)",
          }}
        >
          <span className="vm-display font-semibold" style={{ color: "var(--accent)" }}>
            Click any spot
          </span>{" "}
          to test it as a colocation site. Stake-weighted reach within 100 / 500 / 1000 / 3000 km is computed instantly.
        </div>
      ) : (
        <div
          className="pointer-events-none absolute left-3 top-3 z-10 max-w-[260px] border px-3 py-2 text-xs"
          style={{
            background: "var(--bg-overlay)",
            borderColor: "var(--accent)",
            borderRadius: "var(--radius)",
            color: "var(--fg)",
            backdropFilter: "blur(6px)",
          }}
        >
          <span className="vm-display font-semibold" style={{ color: "var(--accent)" }}>
            Candidate site
          </span>
          <br />
          <span style={{ fontFamily: "var(--font-mono)" }}>
            {candidate.lat.toFixed(2)}, {candidate.lon.toFixed(2)}
          </span>
          <br />
          <span style={{ color: "var(--fg-muted)" }}>
            Click elsewhere to move · ✕ to clear
          </span>
        </div>
      )}

      {/* Legend */}
      <div
        className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs"
        style={{ color: "var(--fg-muted)", borderTop: "1px solid var(--border)" }}
      >
        <span className="vm-display font-medium" style={{ color: "var(--fg)" }}>
          Confidence
        </span>
        {(["datacenter", "city", "country", "unknown"] as ConfidenceTier[]).map((tier) => (
          <span key={tier} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5"
              style={{ background: TIER_VAR[tier], borderRadius: "var(--radius-pill)" }}
            />
            <span className="capitalize">{tier}</span>
          </span>
        ))}
        <span className="ml-auto" style={{ color: "var(--fg-subtle)" }}>
          {markers.length}/{validators.length} positioned · marker size = stake share · zoom {transform.k.toFixed(1)}×
        </span>
      </div>
    </div>
  );
}

function ZoomBtn({
  label,
  onClick,
  title,
}: {
  label: string;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title ?? (label === "+" ? "Zoom in" : label === "−" ? "Zoom out" : label === "⟳" ? "Reset zoom" : "Action")}
      className="grid h-8 w-8 place-items-center border text-base font-bold transition hover:opacity-80"
      style={{
        background: "var(--bg-elevated)",
        color: "var(--fg)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      {label}
    </button>
  );
}

interface MarkerProps {
  cx: number;
  cy: number;
  r: number;
  tier: ConfidenceTier;
  style: MarkerStyle;
  selected: boolean;
  pubkey: string;
  stakeShare: number;
  validator: StoredValidator;
  onPick: () => void;
}

function Marker({ cx, cy, r, tier, style, selected, pubkey, stakeShare, validator, onPick }: MarkerProps) {
  const fill = TIER_VAR[tier];
  const place =
    validator.location.datacenter?.name ??
    [validator.location.city, validator.location.country].filter(Boolean).join(", ") ??
    "";
  const sol = validator.stake_lamports / 1e9;
  const titleText = `${pubkey.slice(0, 6)}…${pubkey.slice(-4)} · ${tier}${place ? " · " + place : ""} · ${(stakeShare * 100).toFixed(2)}% stake (${sol.toFixed(0)} SOL)`;
  const stroke = selected ? "var(--fg)" : "var(--bg-elevated)";
  const strokeWidth = selected ? 1.6 : 0.6;
  const handler = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    onPick();
  };

  if (style === "star") {
    const pts = starPoints(cx, cy, r * 1.4, r * 0.7, 5);
    return (
      <g onClick={handler} style={{ cursor: "pointer" }}>
        <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} opacity={0.95} />
        <title>{titleText}</title>
      </g>
    );
  }

  if (style === "circle-fill") {
    return (
      <g onClick={handler} style={{ cursor: "pointer" }}>
        {/* soft halo */}
        <circle cx={cx} cy={cy} r={r * 1.9} fill={fill} fillOpacity={0.15} />
        {/* solid disc */}
        <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
        <title>{titleText}</title>
      </g>
    );
  }

  if (style === "outline") {
    return (
      <g onClick={handler} style={{ cursor: "pointer" }}>
        <circle cx={cx} cy={cy} r={r} fill="transparent" stroke={fill} strokeWidth={1.4} />
        <circle cx={cx} cy={cy} r={r * 0.35} fill={fill} />
        <title>{titleText}</title>
      </g>
    );
  }

  if (style === "ring-pulse") {
    return (
      <g onClick={handler} style={{ cursor: "pointer" }}>
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke={fill}
          strokeWidth={2}
          opacity={0.8}
          style={{ animation: "vm-pulse-ring 2.4s ease-out infinite" }}
        />
        <circle cx={cx} cy={cy} r={r * 0.65} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
        <title>{titleText}</title>
      </g>
    );
  }

  // fallback (shouldn't happen with the 4 themes)
  return (
    <g onClick={handler} style={{ cursor: "pointer" }}>
      <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} fillOpacity={0.92} />
      <title>{titleText}</title>
    </g>
  );
}

function starPoints(cx: number, cy: number, outer: number, inner: number, points: number): string {
  const step = Math.PI / points;
  const out: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = i * step - Math.PI / 2;
    out.push(`${cx + Math.cos(a) * r},${cy + Math.sin(a) * r}`);
  }
  return out.join(" ");
}
