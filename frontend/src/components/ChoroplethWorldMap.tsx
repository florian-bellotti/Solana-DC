"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { Map as MlMap, Popup as MlPopup } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { feature } from "topojson-client";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import type { Topology, GeometryCollection } from "topojson-specification";

import type { StoredValidator } from "@/lib/types";
import { countryName } from "@/lib/geo";
import { NUMERIC_TO_ALPHA2, NAME_TO_ALPHA2 } from "@/lib/countryNumeric";
import { formatNumber, formatPct } from "@/lib/stats";
import worldTopoJson from "world-atlas/countries-50m.json";

// Cast once. world-atlas ships a single TopoJSON with a `countries`
// GeometryCollection; the rest of the file walks that collection.
const WORLD_TOPO = worldTopoJson as unknown as Topology<{
  countries: GeometryCollection<{ name: string }>;
}>;

// Same OpenFreeMap basemap as the latency map — light positron. We render
// the choropleth fills above the basemap's land but below its labels.
const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const NO_DATA_FILL = "#e3e2d7";
const BORDER = "#b9b8ad";
const HOVER_BORDER = "#0a0a0a";

// Sequential cobalt scale — light to deep, matches the brand --accent-2.
// Stops below assume the per-feature normalized value is in [0, 1].
const COLOR_STOPS: [number, string][] = [
  [0.0001, "#dde6f5"],
  [0.15, "#b6c8eb"],
  [0.35, "#7c9cdb"],
  [0.6, "#3f6cc4"],
  [1.0, "#1d3fa3"],
];

type Metric = "stake" | "validators";

interface CountryAgg {
  code: string;
  validators: number;
  stakeShare: number;
}

interface FeatureProps {
  code: string | null;
  name: string;
  stakeShare: number;
  validators: number;
}

function aggregate(validators: StoredValidator[]): {
  byCountry: Map<string, CountryAgg>;
  maxValidators: number;
  maxStakeShare: number;
} {
  const totalLamports = validators.reduce((s, v) => s + v.stake_lamports, 0);
  const byCountry = new Map<string, CountryAgg>();
  for (const v of validators) {
    const code = v.location.country?.toUpperCase();
    if (!code) continue;
    const cur = byCountry.get(code) ?? { code, validators: 0, stakeShare: 0 };
    cur.validators++;
    cur.stakeShare += totalLamports > 0 ? v.stake_lamports / totalLamports : 0;
    byCountry.set(code, cur);
  }
  let maxValidators = 0;
  let maxStakeShare = 0;
  for (const a of byCountry.values()) {
    if (a.validators > maxValidators) maxValidators = a.validators;
    if (a.stakeShare > maxStakeShare) maxStakeShare = a.stakeShare;
  }
  return { byCountry, maxValidators, maxStakeShare };
}

// Walks a polygon ring and unwraps longitudes so consecutive points never
// jump by more than 180°. Without this, polygons that cross the antimeridian
// (Russia, Fiji, …) get filled "the long way around" by maplibre, producing
// huge artifact bands across the map.
type Position = [number, number] | number[];
function unwrapRing(ring: Position[]): Position[] {
  if (ring.length === 0) return ring;
  const out: Position[] = [[...ring[0]]];
  for (let i = 1; i < ring.length; i++) {
    const prev = out[i - 1] as number[];
    const cur = [...(ring[i] as number[])];
    while (cur[0] - prev[0] > 180) cur[0] -= 360;
    while (cur[0] - prev[0] < -180) cur[0] += 360;
    out.push(cur);
  }
  return out;
}

function unwrapGeometry(g: Geometry): Geometry {
  if (g.type === "Polygon") {
    return { type: "Polygon", coordinates: g.coordinates.map(unwrapRing) as number[][][] };
  }
  if (g.type === "MultiPolygon") {
    return {
      type: "MultiPolygon",
      coordinates: g.coordinates.map((poly) => poly.map(unwrapRing) as number[][][]) as number[][][][],
    };
  }
  return g;
}

function buildGeoJson(byCountry: Map<string, CountryAgg>): FeatureCollection<Geometry, FeatureProps> {
  const fc = feature(WORLD_TOPO, WORLD_TOPO.objects.countries) as FeatureCollection<
    Geometry,
    { name: string }
  >;
  const features: Feature<Geometry, FeatureProps>[] = fc.features.map((f) => {
    const rawId = f.id != null ? String(f.id).padStart(3, "0") : null;
    const alpha2 =
      (rawId && NUMERIC_TO_ALPHA2[rawId]) ||
      NAME_TO_ALPHA2[f.properties?.name ?? ""] ||
      null;
    const a = alpha2 ? byCountry.get(alpha2) : undefined;
    const name = alpha2 ? countryName(alpha2) : f.properties?.name ?? "—";
    return {
      ...f,
      id: alpha2 ?? f.id,
      geometry: unwrapGeometry(f.geometry),
      properties: {
        code: alpha2,
        name,
        stakeShare: a?.stakeShare ?? 0,
        validators: a?.validators ?? 0,
      },
    };
  });
  return { type: "FeatureCollection", features };
}

// MapLibre paint expression: per-feature normalized value → colour stop.
function fillPaintExpression(metric: Metric, maxStake: number, maxVal: number): maplibregl.DataDrivenPropertyValueSpecification<string> {
  const denom = metric === "stake" ? Math.max(maxStake, 1e-9) : Math.max(maxVal, 1);
  const valueExpr =
    metric === "stake"
      ? ["/", ["get", "stakeShare"], denom]
      : ["/", ["to-number", ["get", "validators"]], denom];
  const stops: (number | string)[] = [];
  // Hard zero gets the no-data colour; everything else interpolates.
  stops.push(0, NO_DATA_FILL);
  for (const [t, color] of COLOR_STOPS) stops.push(t, color);
  return ["interpolate", ["linear"], valueExpr, ...stops] as maplibregl.DataDrivenPropertyValueSpecification<string>;
}

export function ChoroplethWorldMap({ validators }: { validators: StoredValidator[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const popupRef = useRef<MlPopup | null>(null);
  const hoveredRef = useRef<string | number | null>(null);
  const [styleReady, setStyleReady] = useState(false);
  const [metric, setMetric] = useState<Metric>("stake");

  const agg = useMemo(() => aggregate(validators), [validators]);
  const geojson = useMemo(() => buildGeoJson(agg.byCountry), [agg]);

  // Init map once.
  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE_URL,
      center: [10, 25],
      zoom: 0.9,
      minZoom: 0.6,
      maxZoom: 5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      cooperativeGestures: false,
      renderWorldCopies: true,
    });
    mapRef.current = map;
    map.on("load", () => setStyleReady(true));
    return () => {
      popupRef.current?.remove();
      popupRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Add (or refresh) the source + layers once style is ready.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return;

    const SRC = "countries";
    const FILL = "country-fill";
    const LINE = "country-line";
    const HOVER = "country-hover";

    if (map.getSource(SRC)) {
      (map.getSource(SRC) as maplibregl.GeoJSONSource).setData(geojson);
    } else {
      // Insert choropleth layers below the first symbol (label) layer so
      // positron's place names stay readable on top of the fills.
      const labelLayerId = map
        .getStyle()
        .layers.find((l) => l.type === "symbol")?.id;

      map.addSource(SRC, {
        type: "geojson",
        data: geojson,
        promoteId: "code",
      });
      // Initial paint expression. The repaint effect below overrides this
      // when `metric` or `agg` change later — so we don't take them as deps
      // here (the source/layers are created exactly once per styleReady).
      map.addLayer(
        {
          id: FILL,
          type: "fill",
          source: SRC,
          paint: {
            "fill-color": fillPaintExpression(metric, agg.maxStakeShare, agg.maxValidators),
            "fill-opacity": 0.92,
          },
        },
        labelLayerId,
      );
      map.addLayer(
        {
          id: LINE,
          type: "line",
          source: SRC,
          paint: {
            "line-color": BORDER,
            "line-width": 0.5,
          },
        },
        labelLayerId,
      );
      map.addLayer(
        {
          id: HOVER,
          type: "line",
          source: SRC,
          paint: {
            "line-color": HOVER_BORDER,
            "line-width": [
              "case",
              ["boolean", ["feature-state", "hover"], false],
              1.5,
              0,
            ],
          },
        },
        labelLayerId,
      );

      // Hover popup
      const popup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 8,
        className: "vm-choropleth-popup",
      });
      popupRef.current = popup;

      map.on("mousemove", FILL, (e) => {
        if (!e.features?.length) return;
        map.getCanvas().style.cursor = "pointer";
        const f = e.features[0];
        const props = f.properties as FeatureProps;
        // Reset previous hover
        if (hoveredRef.current != null && hoveredRef.current !== f.id) {
          map.setFeatureState({ source: SRC, id: hoveredRef.current }, { hover: false });
        }
        if (f.id != null) {
          hoveredRef.current = f.id;
          map.setFeatureState({ source: SRC, id: f.id }, { hover: true });
        }
        const html = `
          <div class="px-3 py-2" style="font-family:var(--font-sans, ui-sans-serif);">
            <div style="font-size:12px; font-weight:700; letter-spacing:-0.01em; color:#0a0a0a;">${escapeHtml(props.name ?? "—")}</div>
            <div style="margin-top:2px; font-size:11px; color:#525148; font-weight:600;">
              ${formatNumber(props.validators ?? 0)} validator${(props.validators ?? 0) === 1 ? "" : "s"} · ${formatPct(props.stakeShare ?? 0)} of stake
            </div>
          </div>`;
        popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
      });
      map.on("mouseleave", FILL, () => {
        map.getCanvas().style.cursor = "";
        if (hoveredRef.current != null) {
          map.setFeatureState({ source: SRC, id: hoveredRef.current }, { hover: false });
          hoveredRef.current = null;
        }
        popup.remove();
      });
    }
    // metric / agg.maxStakeShare / agg.maxValidators are intentionally
    // excluded — the source/layers are created once and the repaint effect
    // below handles paint changes. Including them would just call
    // `setData(geojson)` redundantly on every toggle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleReady, geojson]);

  // Re-paint when metric or maxima change.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return;
    if (!map.getLayer("country-fill")) return;
    map.setPaintProperty(
      "country-fill",
      "fill-color",
      fillPaintExpression(metric, agg.maxStakeShare, agg.maxValidators),
    );
  }, [metric, agg.maxStakeShare, agg.maxValidators, styleReady]);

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
      <Legend metric={metric} max={metric === "stake" ? agg.maxStakeShare : agg.maxValidators} />
    </div>
  );
}

function MetricToggle({ metric, onChange }: { metric: Metric; onChange: (m: Metric) => void }) {
  const labels: Record<Metric, string> = { stake: "Stake %", validators: "Count" };
  return (
    <div
      className="absolute right-3 top-3 z-10 inline-flex items-center gap-1 border p-1"
      role="group"
      aria-label="Choropleth metric"
      style={{
        background: "var(--bg-overlay)",
        borderColor: "var(--border)",
        borderRadius: "var(--radius-pill)",
        backdropFilter: "blur(6px)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      {(["stake", "validators"] as Metric[]).map((m) => {
        const active = m === metric;
        return (
          <button
            key={m}
            type="button"
            aria-pressed={active}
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

function Legend({ metric, max }: { metric: Metric; max: number }) {
  const stops = [0, ...COLOR_STOPS.map(([t]) => t)];
  const colors = [NO_DATA_FILL, ...COLOR_STOPS.map(([, c]) => c)];
  const formatTick = (t: number) =>
    metric === "stake" ? formatPct(t * Math.max(max, 0)) : formatNumber(Math.round(t * Math.max(max, 0)));

  return (
    <div
      className="absolute bottom-3 left-3 z-10 flex flex-col gap-1 border bg-[var(--bg-elevated)] px-3 py-2"
      style={{ borderColor: "var(--border)", borderRadius: "var(--radius)", boxShadow: "var(--shadow-sm)" }}
    >
      <span className="text-[10px] font-bold uppercase tracking-[0.2em]" style={{ color: "var(--fg-muted)" }}>
        {metric === "stake" ? "Stake share" : "Validators"}
      </span>
      <div className="flex items-center gap-1">
        {colors.map((c, idx) => (
          <span
            key={idx}
            className="inline-block h-2 w-6"
            style={{ background: c, border: idx === 0 ? "1px solid var(--border)" : "none" }}
            aria-hidden="true"
          />
        ))}
      </div>
      <div className="flex items-center justify-between text-[10px] font-semibold tabular-nums" style={{ color: "var(--fg-muted)" }}>
        <span>{metric === "stake" ? "0%" : "0"}</span>
        <span>{formatTick(stops[stops.length - 1] ?? 1)}</span>
      </div>
    </div>
  );
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
