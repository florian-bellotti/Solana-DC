"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import { select } from "d3-selection";
import "d3-transition";
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import type { Feature, FeatureCollection, Geometry } from "geojson";

import worldTopology from "world-atlas/countries-50m.json";

import { useTheme } from "@/lib/theme-context";
import type { MarkerStyle } from "@/lib/themes";
import type { ConfidenceTier, StoredValidator } from "@/lib/types";
import { DEFAULT_BANDS_KM, formatNumber, formatPct } from "@/lib/stats";
import { CITY_LABELS, type CityLabel } from "@/lib/cities";

const WIDTH = 960;
const HEIGHT = 480;

// Bucket cell side in *unprojected × zoom* space. Stable on pan, only zoom
// changes membership.
const CELL_PX = 56;

// "Stacked" = members project to within this many screen pixels of each other.
// Below the threshold, individual rendering would visually merge anyway, so we
// fan them out as a beeswarm grid (only at high enough zoom).
const STACK_SCREEN_PX = 8;

// Geographic-anchored beeswarm: offsets in unprojected space → constant
// ground distance (~1.7 km at the equator). Invisible at low zoom, expands
// naturally as the user zooms in.
const BEESWARM_GEO_SPACING = 0.04;
const MIN_BEESWARM_ZOOM = 12;
const MIN_BEESWARM_SCREEN_SPREAD = 18;
const BEESWARM_R = 4.5;

const TIER_VAR: Record<ConfidenceTier, string> = {
  datacenter: "var(--confidence-datacenter)",
  city: "var(--confidence-city)",
  country: "var(--confidence-country)",
  unknown: "var(--confidence-unknown)",
};

export type ClusterMetric = "count" | "stake";

const projection = geoNaturalEarth1().fitSize([WIDTH, HEIGHT], { type: "Sphere" } as never);
const pathGen = geoPath(projection);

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
  ux: number;
  uy: number;
  stakeLamports: number;
  stakeShare: number;
  tier: ConfidenceTier;
  validator: StoredValidator;
}

function buildMarkers(validators: StoredValidator[], totalLamports: number): MapMarker[] {
  const out: MapMarker[] = [];
  for (const v of validators) {
    const lat = v.location.latitude;
    const lon = v.location.longitude;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    const proj = projection([lon, lat]);
    if (!proj) continue;
    out.push({
      pubkey: v.pubkey,
      baseLat: lat,
      baseLon: lon,
      ux: proj[0],
      uy: proj[1],
      stakeLamports: v.stake_lamports,
      stakeShare: totalLamports > 0 ? v.stake_lamports / totalLamports : 0,
      tier: v.confidence.tier,
      validator: v,
    });
  }
  return out;
}

function pubkeyOrdinal(pubkey: string): number {
  let h = 2166136261;
  for (let i = 0; i < pubkey.length; i++) {
    h ^= pubkey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Square-grid offsets centred on (0,0). Spacing in caller's coordinate space.
// Sorted by distance from centre so the heaviest stake-share member sits
// closest to the cluster anchor.
function beeswarmOffsets(n: number, spacing: number): [number, number][] {
  if (n <= 1) return [[0, 0]];
  const cols = Math.ceil(Math.sqrt(n));
  const numRows = Math.ceil(n / cols);
  const cells: { x: number; y: number; d: number }[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const x = (c - (cols - 1) / 2) * spacing;
    const y = (r - (numRows - 1) / 2) * spacing;
    cells.push({ x, y, d: x * x + y * y });
  }
  cells.sort((a, b) => a.d - b.d);
  return cells.map((p) => [p.x, p.y]);
}

function beeswarmCols(n: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(n)));
}

// ─── Clustering ──────────────────────────────────────────────────────────────

interface Cluster {
  key: string;
  cx: number;
  cy: number;
  screenW: number;
  screenH: number;
  count: number;
  stakeShare: number;
  dominantTier: ConfidenceTier;
  members: MapMarker[];
  isSingleton: boolean;
  member: MapMarker | null;
  bounds: { minLon: number; maxLon: number; minLat: number; maxLat: number };
}

function dominantTier(members: MapMarker[]): ConfidenceTier {
  const totals: Record<ConfidenceTier, number> = {
    datacenter: 0,
    city: 0,
    country: 0,
    unknown: 0,
  };
  for (const m of members) totals[m.tier] += m.stakeLamports;
  let best: ConfidenceTier = "unknown";
  let max = -1;
  (Object.keys(totals) as ConfidenceTier[]).forEach((t) => {
    if (totals[t] > max) {
      max = totals[t];
      best = t;
    }
  });
  return best;
}

function buildClusters(markers: MapMarker[], transform: ZoomTransform): Cluster[] {
  const k = transform.k;
  const buckets = new Map<string, MapMarker[]>();

  for (const m of markers) {
    const cx = Math.floor((m.ux * k) / CELL_PX);
    const cy = Math.floor((m.uy * k) / CELL_PX);
    const key = `${cx}:${cy}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(m);
  }

  const out: Cluster[] = [];
  for (const [key, members] of buckets) {
    // Stake-weighted unprojected centroid → organic, "alive" feel rather than
    // a strict cell-aligned grid.
    let sumW = 0;
    let cuX = 0;
    let cuY = 0;
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    let minSx = Infinity, maxSx = -Infinity, minSy = Infinity, maxSy = -Infinity;
    for (const m of members) {
      const w = Math.max(m.stakeShare, 1e-6);
      sumW += w;
      cuX += m.ux * w;
      cuY += m.uy * w;
      if (m.baseLon < minLon) minLon = m.baseLon;
      if (m.baseLon > maxLon) maxLon = m.baseLon;
      if (m.baseLat < minLat) minLat = m.baseLat;
      if (m.baseLat > maxLat) maxLat = m.baseLat;
      const [px, py] = transform.apply([m.ux, m.uy]) as [number, number];
      if (px < minSx) minSx = px;
      if (px > maxSx) maxSx = px;
      if (py < minSy) minSy = py;
      if (py > maxSy) maxSy = py;
    }
    const centroid = transform.apply([cuX / sumW, cuY / sumW]) as [number, number];
    if (centroid[0] < -120 || centroid[0] > WIDTH + 120 || centroid[1] < -120 || centroid[1] > HEIGHT + 120) {
      continue;
    }
    const count = members.length;
    const stakeShare = members.reduce((s, m) => s + m.stakeShare, 0);
    out.push({
      key,
      cx: centroid[0],
      cy: centroid[1],
      screenW: Math.max(0, maxSx - minSx),
      screenH: Math.max(0, maxSy - minSy),
      count,
      stakeShare,
      dominantTier: dominantTier(members),
      members,
      isSingleton: count === 1,
      member: count === 1 ? members[0] : null,
      bounds: { minLon, maxLon, minLat, maxLat },
    });
  }
  return out;
}

function shouldBeeswarm(c: Cluster, k: number): boolean {
  if (c.isSingleton) return false;
  if (k < MIN_BEESWARM_ZOOM) return false;
  if (c.screenW > STACK_SCREEN_PX || c.screenH > STACK_SCREEN_PX) return false;
  const cols = beeswarmCols(c.count);
  return cols * BEESWARM_GEO_SPACING * k >= MIN_BEESWARM_SCREEN_SPREAD;
}

// ─── Sizing ─────────────────────────────────────────────────────────────────

// Donut outer diameter. Smaller cap (52) so the world view feels less heavy;
// some adjacent overlap is fine with the soft halo style and gives the map a
// more organic feel.
const MAX_DONUT = 52;
const MIN_DONUT = 24;
function donutSize(cluster: Cluster, metric: ClusterMetric): number {
  if (metric === "count") {
    return Math.min(MAX_DONUT, MIN_DONUT + Math.log2(Math.max(2, cluster.count)) * 4.5);
  }
  return Math.min(MAX_DONUT, MIN_DONUT + Math.sqrt(Math.max(cluster.stakeShare, 0)) * 65);
}

function metricLabel(cluster: Cluster, metric: ClusterMetric): string {
  if (metric === "count") {
    if (cluster.count >= 1000) return `${(cluster.count / 1000).toFixed(1)}k`;
    return String(cluster.count);
  }
  return formatPct(cluster.stakeShare);
}

// ─── Component ───────────────────────────────────────────────────────────────

interface ClusterWorldMapProps {
  validators: StoredValidator[];
  onSelect: (v: StoredValidator) => void;
  selectedPubkey: string | null;
  candidate: { lat: number; lon: number } | null;
  onCandidateChange: (c: { lat: number; lon: number } | null) => void;
}

export function ClusterWorldMap({
  validators,
  onSelect,
  selectedPubkey,
  candidate,
  onCandidateChange,
}: ClusterWorldMapProps) {
  const { theme } = useTheme();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);
  const [metric, setMetric] = useState<ClusterMetric>("stake");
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
      .scaleExtent([1, 1024])
      .on("zoom", (event) => setTransform(event.transform));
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

  function zoomToCluster(cluster: Cluster) {
    if (!svgRef.current || !zoomRef.current) return;
    if (cluster.isSingleton && cluster.member) {
      onSelect(cluster.member.validator);
      return;
    }
    const pts = cluster.members
      .map((m) => projection([m.baseLon, m.baseLat]))
      .filter((p): p is [number, number] => Array.isArray(p));
    if (pts.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const w = Math.max(maxX - minX, 8);
    const h = Math.max(maxY - minY, 8);
    const padding = 0.35;
    const scale = Math.min(
      1024,
      Math.max(transform.k * 1.6, Math.min(WIDTH / (w * (1 + padding)), HEIGHT / (h * (1 + padding))))
    );
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const tx = WIDTH / 2 - scale * cx;
    const ty = HEIGHT / 2 - scale * cy;
    select(svgRef.current)
      .transition()
      .duration(450)
      .call(zoomRef.current.transform, zoomIdentity.translate(tx, ty).scale(scale));
  }

  function onMouseDown(e: React.MouseEvent) {
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  }

  function onMapClick(e: React.MouseEvent<SVGSVGElement>) {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;

    const target = e.target as Element;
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

  const clusters = useMemo(
    () => buildClusters(markers, transform),
    [markers, transform]
  );

  const candidateScreen = (() => {
    if (!candidate) return null;
    const projected = projection([candidate.lon, candidate.lat]);
    if (!projected) return null;
    return transform.apply(projected) as [number, number];
  })();

  const singletonCount = clusters.filter((c) => c.isSingleton).length;
  const stackedCount = clusters.filter((c) => shouldBeeswarm(c, transform.k)).length;
  const glyphCount = clusters.length - singletonCount - stackedCount;

  // City labels: choose which to display based on zoom rank.
  const visibleCities = useMemo(() => {
    const k = transform.k;
    const maxRank = k >= 24 ? 3 : k >= 8 ? 2 : k >= 3 ? 1 : 0;
    return CITY_LABELS.filter((c) => c.rank <= maxRank).map((c) => {
      const proj = projection([c.lon, c.lat]);
      if (!proj) return null;
      const [px, py] = transform.apply(proj) as [number, number];
      return { ...c, px, py };
    }).filter((c): c is CityLabel & { px: number; py: number } => c !== null);
  }, [transform]);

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
        aria-label="Interactive clustered world map of Solana validator locations"
        className="block h-auto w-full cursor-crosshair active:cursor-grabbing"
        style={{ touchAction: "none" }}
        onMouseDown={onMouseDown}
        onClick={onMapClick}
      >
        <rect width={WIDTH} height={HEIGHT} fill="var(--map-water)" />

        <g transform={transform.toString()}>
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
                  strokeWidth={0.4 / transform.k}
                />
              );
            })}
          </g>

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
        </g>

        {/* City labels — outside zoomed group so the text stays at constant
            CSS-pixel size regardless of zoom. */}
        <g pointerEvents="none">
          {visibleCities.map((c) => {
            if (c.px < -10 || c.px > WIDTH + 10 || c.py < -10 || c.py > HEIGHT + 10) return null;
            const fontSize = c.rank === 0 ? 11 : c.rank === 1 ? 10 : 9;
            return (
              <g key={c.name} transform={`translate(${c.px}, ${c.py})`}>
                <circle r={1.6} fill="var(--fg-subtle)" opacity={0.6} />
                <text
                  x={4}
                  y={3}
                  fill="var(--fg-muted)"
                  opacity={0.7}
                  style={{
                    fontFamily: "var(--font-display)",
                    fontWeight: 600,
                    fontSize,
                    letterSpacing: "0.01em",
                    paintOrder: "stroke",
                    stroke: "var(--map-water)",
                    strokeWidth: 3,
                  }}
                >
                  {c.name}
                </text>
              </g>
            );
          })}
        </g>

        <g>
          {clusters.flatMap((c) => {
            if (c.isSingleton && c.member) {
              const m = c.member;
              const r = 2.5 + Math.sqrt(Math.max(m.stakeShare, 0)) * 30;
              return [
                <Singleton
                  key={c.key + ":" + m.pubkey}
                  cx={c.cx}
                  cy={c.cy}
                  r={r}
                  tier={m.tier}
                  style={theme.markerStyle}
                  selected={selectedPubkey === m.pubkey}
                  pubkey={m.pubkey}
                  stakeShare={m.stakeShare}
                  validator={m.validator}
                  onPick={() => onSelect(m.validator)}
                />,
              ];
            }
            if (shouldBeeswarm(c, transform.k)) {
              const offsets = beeswarmOffsets(c.count, BEESWARM_GEO_SPACING);
              const sorted = [...c.members].sort(
                (a, b) => b.stakeShare - a.stakeShare || pubkeyOrdinal(a.pubkey) - pubkeyOrdinal(b.pubkey)
              );
              return sorted.map((m, i) => {
                const [ox, oy] = offsets[i];
                const [px, py] = transform.apply([m.ux + ox, m.uy + oy]) as [number, number];
                return (
                  <BeeswarmDot
                    key={c.key + ":" + m.pubkey}
                    cx={px}
                    cy={py}
                    tier={m.tier}
                    stakeShare={m.stakeShare}
                    selected={selectedPubkey === m.pubkey}
                    pubkey={m.pubkey}
                    validator={m.validator}
                    onPick={() => onSelect(m.validator)}
                  />
                );
              });
            }
            const size = donutSize(c, metric);
            return [
              <DonutCluster
                key={c.key}
                cluster={c}
                size={size}
                label={metricLabel(c, metric)}
                onPick={() => zoomToCluster(c)}
              />,
            ];
          })}
        </g>

        {candidateScreen ? (
          <g pointerEvents="none">
            <circle
              cx={candidateScreen[0]}
              cy={candidateScreen[1]}
              r={5}
              fill="var(--accent)"
              stroke="var(--bg-elevated)"
              strokeWidth={1.5}
            />
            <line
              x1={candidateScreen[0] - 12}
              x2={candidateScreen[0] + 12}
              y1={candidateScreen[1]}
              y2={candidateScreen[1]}
              stroke="var(--accent)"
              strokeWidth={1.4}
            />
            <line
              x1={candidateScreen[0]}
              x2={candidateScreen[0]}
              y1={candidateScreen[1] - 12}
              y2={candidateScreen[1] + 12}
              stroke="var(--accent)"
              strokeWidth={1.4}
            />
          </g>
        ) : null}
      </svg>

      {/* Metric toggle — overlay top-right inside the map */}
      <MetricToggle metric={metric} onChange={setMetric} />

      <div className="absolute bottom-3 right-3 z-10 flex flex-col gap-1">
        <ZoomBtn label="+" onClick={() => zoomBy(1.5)} title="Zoom in" />
        <ZoomBtn label="−" onClick={() => zoomBy(1 / 1.5)} title="Zoom out" />
        <ZoomBtn label="⟳" onClick={resetZoom} title="Reset zoom" />
        {candidate ? (
          <ZoomBtn
            label="✕"
            onClick={() => onCandidateChange(null)}
            title="Remove colocation pin"
          />
        ) : null}
      </div>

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
            Click a cluster
          </span>{" "}
          to drill in, or{" "}
          <span className="vm-display font-semibold" style={{ color: "var(--accent)" }}>
            click empty space
          </span>{" "}
          to drop a deployment pin.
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
          {formatNumber(glyphCount)} clusters · {formatNumber(stackedCount)} stacks · {formatNumber(singletonCount)} singletons · zoom {transform.k.toFixed(1)}×
        </span>
      </div>
    </div>
  );
}

// ─── Metric toggle ──────────────────────────────────────────────────────────

function MetricToggle({
  metric,
  onChange,
}: {
  metric: ClusterMetric;
  onChange: (m: ClusterMetric) => void;
}) {
  const labels: Record<ClusterMetric, string> = { stake: "Stake %", count: "Count" };
  return (
    <div
      className="absolute right-3 top-3 z-10 inline-flex items-center gap-1 border p-1"
      role="tablist"
      aria-label="Cluster metric"
      style={{
        background: "var(--bg-overlay)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius-pill)",
        backdropFilter: "blur(6px)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      {(["stake", "count"] as ClusterMetric[]).map((m) => {
        const active = m === metric;
        return (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(m)}
            className="px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] transition"
            style={{
              background: active ? "var(--fg)" : "transparent",
              color: active ? "var(--bg-elevated)" : "var(--fg-muted)",
              borderRadius: "var(--radius-pill)",
            }}
          >
            {labels[m]}
          </button>
        );
      })}
    </div>
  );
}

// ─── Donut glyph ────────────────────────────────────────────────────────────

interface DonutClusterProps {
  cluster: Cluster;
  size: number;
  label: string;
  onPick: () => void;
}

function DonutCluster({ cluster, size, label, onPick }: DonutClusterProps) {
  const outer = size / 2;
  // Thicker stroke than before — closer to the user's reference image.
  const stroke = Math.max(7, size * 0.22);
  const r = outer - stroke / 2;
  const c = 2 * Math.PI * r;
  // Stake share encoded as ring fill; clamp visually at 100%.
  const dash = c * Math.min(1, cluster.stakeShare * 1.5);
  const fontSize = Math.max(11, size * 0.34);
  const tierColor = TIER_VAR[cluster.dominantTier];
  const trackOpacity = 0.18;
  const strongStakeShare = cluster.stakeShare >= 0.02;
  return (
    <g
      transform={`translate(${cluster.cx}, ${cluster.cy})`}
      style={{ cursor: "pointer" }}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
    >
      {/* Soft yellow halo for the heavy-stake clusters, like the reference. */}
      {strongStakeShare ? (
        <circle r={outer * 1.18} fill="var(--accent)" opacity={0.18} />
      ) : null}
      {/* White disc background so the donut reads cleanly against any
          basemap tone. */}
      <circle r={outer} fill="var(--bg-elevated)" stroke="var(--border)" strokeWidth={1} />
      {/* Track */}
      <circle r={r} fill="none" stroke={tierColor} strokeOpacity={trackOpacity} strokeWidth={stroke} />
      {/* Progress fill */}
      <circle
        r={r}
        fill="none"
        stroke={tierColor}
        strokeWidth={stroke}
        strokeDasharray={`${dash} ${c}`}
        strokeLinecap="butt"
        transform="rotate(-90)"
      />
      <text
        x={0}
        y={1}
        textAnchor="middle"
        dominantBaseline="middle"
        fill="var(--fg)"
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 800,
          letterSpacing: "-0.04em",
          fontSize,
        }}
      >
        {label}
      </text>
      <title>
        {`${cluster.count} validators · ${formatPct(cluster.stakeShare)} stake · ${cluster.dominantTier}`}
      </title>
    </g>
  );
}

// ─── Beeswarm dot (used at deep zoom for tight stacks) ──────────────────────

interface BeeswarmDotProps {
  cx: number;
  cy: number;
  tier: ConfidenceTier;
  stakeShare: number;
  selected: boolean;
  pubkey: string;
  validator: StoredValidator;
  onPick: () => void;
}

function BeeswarmDot({ cx, cy, tier, stakeShare, selected, pubkey, validator, onPick }: BeeswarmDotProps) {
  const r = BEESWARM_R + Math.sqrt(Math.max(stakeShare, 0)) * 18;
  const fill = TIER_VAR[tier];
  const stroke = selected ? "var(--fg)" : "var(--bg-elevated)";
  const strokeWidth = selected ? 2.2 : 1.4;
  const place =
    validator.location.datacenter?.name ??
    [validator.location.city, validator.location.country].filter(Boolean).join(", ") ??
    "";
  const sol = validator.stake_lamports / 1e9;
  const titleText = `${pubkey.slice(0, 6)}…${pubkey.slice(-4)} · ${tier}${place ? " · " + place : ""} · ${(stakeShare * 100).toFixed(2)}% stake (${sol.toFixed(0)} SOL)`;
  return (
    <g
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
      style={{ cursor: "pointer" }}
    >
      <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
      <title>{titleText}</title>
    </g>
  );
}

// ─── Singleton (validator-level marker) ──────────────────────────────────────

interface SingletonProps {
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

function Singleton({
  cx,
  cy,
  r,
  tier,
  style,
  selected,
  pubkey,
  stakeShare,
  validator,
  onPick,
}: SingletonProps) {
  const fill = TIER_VAR[tier];
  const place =
    validator.location.datacenter?.name ??
    [validator.location.city, validator.location.country].filter(Boolean).join(", ") ??
    "";
  const sol = validator.stake_lamports / 1e9;
  const titleText = `${pubkey.slice(0, 6)}…${pubkey.slice(-4)} · ${tier}${place ? " · " + place : ""} · ${(stakeShare * 100).toFixed(2)}% stake (${sol.toFixed(0)} SOL)`;
  const stroke = selected ? "var(--fg)" : "var(--bg-elevated)";
  const strokeWidth = selected ? 1.8 : 0.8;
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

  // circle-fill — Bento default
  return (
    <g onClick={handler} style={{ cursor: "pointer" }}>
      <circle cx={cx} cy={cy} r={r * 1.9} fill={fill} fillOpacity={0.15} />
      <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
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
      aria-label={title ?? label}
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
