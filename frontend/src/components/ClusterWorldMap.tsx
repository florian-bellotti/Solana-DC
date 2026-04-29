"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { Map as MlMap, Marker as MlMarker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import type { ConfidenceTier, StoredValidator } from "@/lib/types";
import { DEFAULT_BANDS_KM } from "@/lib/stats";

// OpenFreeMap "positron" style — light-grey, country borders + city labels.
// Free, no API key, no signup. Same provider as RIPE Atlas's root-instances map.
const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

// Bucket cell side, in *Mercator tile pixels at the current zoom*. This
// coordinate space is pan-invariant: cluster identity depends only on lat/lon
// and the zoom level, never on the map's centre.
const CELL_PX = 64;

// "Stacked" — members project to within this many tile pixels of each other.
const STACK_SCREEN_PX = 8;

// Geographic-anchored beeswarm: offsets in degrees so the spacing equates to
// a constant ground distance (~1.7 km at the equator). At low zoom the dots
// stack into one point; they only spread visibly at street-level zoom.
const BEESWARM_GEO_DEG = 0.015;
const MIN_BEESWARM_ZOOM = 11;
const MIN_BEESWARM_SCREEN_SPREAD = 18;

const TIER_VAR: Record<ConfidenceTier, string> = {
  datacenter: "var(--confidence-datacenter)",
  city: "var(--confidence-city)",
  country: "var(--confidence-country)",
  unknown: "var(--confidence-unknown)",
};

export type ClusterMetric = "count" | "stake";

interface MapMarker {
  pubkey: string;
  lat: number;
  lon: number;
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
    out.push({
      pubkey: v.pubkey,
      lat,
      lon,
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

// Web-Mercator pixel space at a given zoom — pan-invariant. At zoom Z the
// world is 256 × 2^Z pixels wide. Bucketing here is stable on pan.
function mercatorPx(lng: number, lat: number, z: number): [number, number] {
  const worldPx = 256 * Math.pow(2, z);
  const x = ((lng + 180) / 360) * worldPx;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldPx;
  return [x, y];
}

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

interface Cluster {
  key: string;
  centroidLng: number;
  centroidLat: number;
  screenW: number;
  screenH: number;
  count: number;
  /** Cluster validators / total validators on the map. Used as the fill
   *  proportion when the user toggles the donut metric to "count". */
  countShare: number;
  stakeShare: number;
  dominantTier: ConfidenceTier;
  members: MapMarker[];
  isSingleton: boolean;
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

function buildClusters(markers: MapMarker[], zoom: number): Cluster[] {
  const buckets = new Map<string, MapMarker[]>();
  for (const m of markers) {
    const [px, py] = mercatorPx(m.lon, m.lat, zoom);
    const cx = Math.floor(px / CELL_PX);
    const cy = Math.floor(py / CELL_PX);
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
    let sumW = 0;
    let cuLng = 0;
    let cuLat = 0;
    let minSx = Infinity, maxSx = -Infinity, minSy = Infinity, maxSy = -Infinity;
    for (const m of members) {
      const w = Math.max(m.stakeShare, 1e-6);
      sumW += w;
      cuLng += m.lon * w;
      cuLat += m.lat * w;
      const [px, py] = mercatorPx(m.lon, m.lat, zoom);
      if (px < minSx) minSx = px;
      if (px > maxSx) maxSx = px;
      if (py < minSy) minSy = py;
      if (py > maxSy) maxSy = py;
    }
    const count = members.length;
    const stakeShare = members.reduce((s, m) => s + m.stakeShare, 0);
    out.push({
      key,
      centroidLng: cuLng / sumW,
      centroidLat: cuLat / sumW,
      screenW: Math.max(0, maxSx - minSx),
      screenH: Math.max(0, maxSy - minSy),
      count,
      countShare: 0, // back-filled below once we know the grand total
      stakeShare,
      dominantTier: dominantTier(members),
      members,
      isSingleton: count === 1,
    });
  }
  // countShare is meaningful only against the visible-marker grand total —
  // populate it once after every cluster has been built.
  const total = markers.length;
  if (total > 0) for (const c of out) c.countShare = c.count / total;
  return out;
}

function shouldBeeswarm(c: Cluster, zoom: number): boolean {
  if (c.isSingleton) return false;
  if (zoom < MIN_BEESWARM_ZOOM) return false;
  if (c.screenW > STACK_SCREEN_PX || c.screenH > STACK_SCREEN_PX) return false;
  const cols = beeswarmCols(c.count);
  const pxPerDeg = (256 * Math.pow(2, zoom)) / 360;
  return cols * BEESWARM_GEO_DEG * pxPerDeg >= MIN_BEESWARM_SCREEN_SPREAD;
}

// Floor bumped so small-stake donuts (sub-1%) still fit a 4-character label
// like "0.71%" comfortably. Ceiling unchanged.
const MIN_DONUT = 30;
const MAX_DONUT = 78;
// Donut diameter is **always** stake-share-based so the spatial layout stays
// stable when the user toggles the metric — only the fill arc and label
// switch. Resizing a marker on toggle made the map "jump" and obscured
// whether a cluster was actually denser or just toggled into a count regime.
function donutSize(cluster: Cluster): number {
  return Math.min(MAX_DONUT, MIN_DONUT + Math.sqrt(Math.max(cluster.stakeShare, 0)) * 70);
}

function metricLabel(cluster: Cluster, metric: ClusterMetric): string {
  if (metric === "count") {
    if (cluster.count >= 1000) return `${(cluster.count / 1000).toFixed(1)}k`;
    return String(cluster.count);
  }
  const pct = cluster.stakeShare * 100;
  if (pct >= 10) return `${Math.round(pct)}%`;
  if (pct >= 1) return `${pct.toFixed(1)}%`;
  return `${pct.toFixed(2)}%`;
}

// SVG markup as a string — MapLibre's Marker takes a raw HTMLElement.
function donutSVG(cluster: Cluster, metric: ClusterMetric): string {
  const size = donutSize(cluster);
  const label = metricLabel(cluster, metric);
  const half = size / 2;
  const stroke = Math.max(7, size * 0.22);
  const r = half - stroke / 2;
  const c = 2 * Math.PI * r;
  // Fill arc tracks the active metric's share — stake share when toggled to
  // "stake", count share when toggled to "count". Same 1.5× boost in both
  // cases so sub-percent clusters still register visually.
  const share = metric === "count" ? cluster.countShare : cluster.stakeShare;
  const dash = c * Math.min(1, share * 1.5);
  const fontSize = Math.max(11, size * 0.34);
  const tierColor = `var(--confidence-${cluster.dominantTier})`;
  const total = size * 1.4;
  const cx = total / 2;
  const cy = total / 2;
  const halo =
    cluster.stakeShare >= 0.02
      ? `<circle cx="${cx}" cy="${cy}" r="${half * 1.18}" fill="var(--accent)" opacity="0.18" />`
      : "";
  return `
    <svg width="${total}" height="${total}" viewBox="0 0 ${total} ${total}"
         style="overflow:visible; filter: drop-shadow(0 2px 4px rgba(10,10,10,0.30))">
      ${halo}
      <circle cx="${cx}" cy="${cy}" r="${half}" fill="var(--bg-elevated)" stroke="rgba(10,10,10,0.45)" stroke-width="1.2" />
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${tierColor}" stroke-opacity="0.20" stroke-width="${stroke}" />
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${tierColor}" stroke-width="${stroke}"
              stroke-dasharray="${dash} ${c}" stroke-linecap="butt" transform="rotate(-90 ${cx} ${cy})" />
      <text x="${cx}" y="${cy + 1}" text-anchor="middle" dominant-baseline="middle" fill="var(--fg)"
            style="font-family: var(--font-display); font-weight: 800; letter-spacing: -0.04em; font-size: ${fontSize}px">
        ${label}
      </text>
    </svg>
  `;
}

function singletonSVG(m: MapMarker, selected: boolean): string {
  // ~13px diameter base, modest growth for heavy stakers. White stroke for
  // contrast on the light basemap.
  const r = 6.5 + Math.sqrt(Math.max(m.stakeShare, 0)) * 14;
  const fill = `var(--confidence-${m.tier})`;
  const stroke = selected ? "var(--fg)" : "#ffffff";
  const strokeWidth = selected ? 2.6 : 1.8;
  const total = r * 2 + strokeWidth * 2 + 4;
  const cx = total / 2;
  return `
    <svg width="${total}" height="${total}" viewBox="0 0 ${total} ${total}" style="overflow:visible; filter: drop-shadow(0 1px 2px rgba(10,10,10,0.35))">
      <circle cx="${cx}" cy="${cx}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" />
    </svg>
  `;
}

function beeswarmSVG(m: MapMarker, selected: boolean): string {
  const r = 6.5 + Math.sqrt(Math.max(m.stakeShare, 0)) * 14;
  const fill = `var(--confidence-${m.tier})`;
  const stroke = selected ? "var(--fg)" : "#ffffff";
  const strokeWidth = selected ? 2.6 : 1.8;
  const total = r * 2 + strokeWidth * 2 + 4;
  const cx = total / 2;
  return `
    <svg width="${total}" height="${total}" viewBox="0 0 ${total} ${total}" style="overflow:visible; filter: drop-shadow(0 1px 2px rgba(10,10,10,0.35))">
      <circle cx="${cx}" cy="${cx}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" />
    </svg>
  `;
}

// Closed polyline of `points` [lon,lat] pairs around (lat,lon) at great-circle
// radius `radiusKm` — for the colocation reach bands.
function geodesicCircle(lat: number, lon: number, radiusKm: number, points = 96): [number, number][] {
  const R = 6371;
  const angularRadius = radiusKm / R;
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const out: [number, number][] = [];
  for (let i = 0; i <= points; i++) {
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
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markersRef = useRef<MlMarker[]>([]);
  const candidateMarkerRef = useRef<MlMarker | null>(null);
  const [zoom, setZoom] = useState(1.4);
  const [metric, setMetric] = useState<ClusterMetric>("stake");
  const [styleReady, setStyleReady] = useState(false);

  // Stable refs for callbacks used inside long-lived map handlers (init effect
  // wires them once, then we sync the latest closures here so an in-flight
  // click after a re-render still calls the freshest callback).
  const onSelectRef = useRef(onSelect);
  const onCandidateChangeRef = useRef(onCandidateChange);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    onCandidateChangeRef.current = onCandidateChange;
  }, [onCandidateChange]);

  const totalLamports = useMemo(
    () => validators.reduce((s, v) => s + v.stake_lamports, 0),
    [validators]
  );
  const markers = useMemo(
    () => buildMarkers(validators, totalLamports),
    [validators, totalLamports]
  );

  // Initialise MapLibre once.
  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE_URL,
      center: [10, 25],
      zoom: 1.4,
      attributionControl: { compact: true },
      cooperativeGestures: false,
    });
    mapRef.current = map;
    map.on("load", () => setStyleReady(true));
    map.on("move", () => setZoom(map.getZoom()));
    map.on("click", (e) => {
      onCandidateChangeRef.current({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });
    return () => {
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      candidateMarkerRef.current?.remove();
      candidateMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Round zoom to half-integer steps for clustering. MapLibre fires `move`
  // continuously during a wheel zoom; if we re-bucket on every micro-zoom
  // the cluster centroids drift and the donuts appear to "jump". Half-integer
  // bucketing keeps the same cluster set across most of a zoom step → markers
  // stay anchored at stable lat/lon while MapLibre smoothly reprojects them.
  const zoomBucket = Math.round(zoom * 2) / 2;

  const clusters = useMemo(() => {
    const all = buildClusters(markers, zoomBucket);
    all.sort((a, b) => {
      if (metric === "count") return a.count - b.count;
      return a.stakeShare - b.stakeShare;
    });
    return all;
  }, [markers, zoomBucket, metric]);

  const zoomToCluster = useCallback((cluster: Cluster) => {
    const map = mapRef.current;
    if (!map) return;
    if (cluster.isSingleton) {
      onSelectRef.current(cluster.members[0].validator);
      return;
    }
    let minLng = Infinity,
      maxLng = -Infinity,
      minLat = Infinity,
      maxLat = -Infinity;
    for (const m of cluster.members) {
      if (m.lon < minLng) minLng = m.lon;
      if (m.lon > maxLng) maxLng = m.lon;
      if (m.lat < minLat) minLat = m.lat;
      if (m.lat > maxLat) maxLat = m.lat;
    }
    const span = Math.max(maxLng - minLng, maxLat - minLat);
    if (span < 0.001) {
      map.flyTo({
        center: [cluster.centroidLng, cluster.centroidLat],
        zoom: Math.min(15, map.getZoom() + 2),
        duration: 600,
      });
    } else {
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        { padding: 60, duration: 600, maxZoom: 16 },
      );
    }
  }, []);

  // Sync MapLibre Markers with the cluster array. Markers self-position on
  // pan/zoom — we only re-create them when the cluster set changes (zoom
  // bucket change, metric switch, or selection change for outline).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    for (const c of clusters) {
      if (c.isSingleton) {
        const m = c.members[0];
        const el = document.createElement("div");
        el.style.cursor = "pointer";
        el.innerHTML = singletonSVG(m, selectedPubkey === m.pubkey);
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          onSelectRef.current(m.validator);
        });
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat([m.lon, m.lat])
          .addTo(map);
        markersRef.current.push(marker);
        continue;
      }

      if (shouldBeeswarm(c, zoomBucket)) {
        const offsets = beeswarmOffsets(c.count, BEESWARM_GEO_DEG);
        const sorted = [...c.members].sort(
          (a, b) =>
            b.stakeShare - a.stakeShare || pubkeyOrdinal(a.pubkey) - pubkeyOrdinal(b.pubkey),
        );
        sorted.forEach((m, i) => {
          const [ox, oy] = offsets[i];
          const el = document.createElement("div");
          el.style.cursor = "pointer";
          el.innerHTML = beeswarmSVG(m, selectedPubkey === m.pubkey);
          el.addEventListener("click", (e) => {
            e.stopPropagation();
            onSelectRef.current(m.validator);
          });
          const marker = new maplibregl.Marker({ element: el })
            .setLngLat([c.centroidLng + ox, c.centroidLat - oy])
            .addTo(map);
          markersRef.current.push(marker);
        });
        continue;
      }

      const el = document.createElement("div");
      el.style.cursor = "pointer";
      el.innerHTML = donutSVG(c, metric);
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        zoomToCluster(c);
      });
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([c.centroidLng, c.centroidLat])
        .addTo(map);
      markersRef.current.push(marker);
    }
  }, [clusters, metric, zoomBucket, selectedPubkey, zoomToCluster]);

  // Candidate pin marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    candidateMarkerRef.current?.remove();
    candidateMarkerRef.current = null;
    if (!candidate) return;
    const el = document.createElement("div");
    el.innerHTML = `
      <svg width="34" height="34" viewBox="0 0 34 34" style="overflow:visible">
        <circle cx="17" cy="17" r="5" fill="var(--accent)" stroke="var(--bg-elevated)" stroke-width="1.5" />
        <line x1="3" x2="31" y1="17" y2="17" stroke="var(--accent)" stroke-width="1.6" />
        <line x1="17" x2="17" y1="3" y2="31" stroke="var(--accent)" stroke-width="1.6" />
      </svg>
    `;
    el.style.pointerEvents = "none";
    const marker = new maplibregl.Marker({ element: el })
      .setLngLat([candidate.lon, candidate.lat])
      .addTo(map);
    candidateMarkerRef.current = marker;
  }, [candidate]);

  // Reach bands as a GeoJSON layer — added after style loads, updated when
  // candidate moves.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return;
    const sourceId = "reach-bands";
    const data = {
      type: "FeatureCollection" as const,
      features: candidate
        ? DEFAULT_BANDS_KM.map((km, idx) => ({
            type: "Feature" as const,
            geometry: {
              type: "Polygon" as const,
              coordinates: [geodesicCircle(candidate.lat, candidate.lon, km)],
            },
            properties: { km, opacity: 0.06 + 0.06 * (DEFAULT_BANDS_KM.length - idx) },
          }))
        : [],
    };

    const existing = map.getSource(sourceId);
    if (existing) {
      (existing as maplibregl.GeoJSONSource).setData(data);
      return;
    }
    map.addSource(sourceId, { type: "geojson", data });
    map.addLayer({
      id: "reach-bands-fill",
      type: "fill",
      source: sourceId,
      paint: {
        "fill-color": "#facc15",
        "fill-opacity": ["get", "opacity"],
      },
    });
    map.addLayer({
      id: "reach-bands-stroke",
      type: "line",
      source: sourceId,
      paint: {
        "line-color": "#facc15",
        "line-width": 1.4,
        "line-dasharray": [2, 2],
        "line-opacity": 0.55,
      },
    });
  }, [candidate, styleReady]);

  const singletonCount = clusters.filter((c) => c.isSingleton).length;
  const stackedCount = clusters.filter((c) => shouldBeeswarm(c, zoomBucket)).length;
  const glyphCount = clusters.length - singletonCount - stackedCount;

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
      <div ref={containerRef} className="block h-[clamp(360px,55vh,560px)] w-full" />

      <MetricToggle metric={metric} onChange={setMetric} />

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
          className="absolute left-3 top-3 z-10 max-w-[260px] border px-3 py-2 text-xs"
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
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCandidateChange(null);
            }}
            style={{
              color: "var(--fg-muted)",
              textDecoration: "underline",
              cursor: "pointer",
              background: "transparent",
              border: 0,
              padding: 0,
              fontSize: 11,
            }}
          >
            Clear pin
          </button>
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
          {glyphCount} clusters · {stackedCount} stacks · {singletonCount} singletons · zoom{" "}
          {zoom.toFixed(1)}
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
              border: 0,
              cursor: "pointer",
            }}
          >
            {labels[m]}
          </button>
        );
      })}
    </div>
  );
}
