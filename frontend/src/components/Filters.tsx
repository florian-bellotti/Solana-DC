"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import type { ConfidenceTier, CountryCount } from "@/lib/types";

interface FiltersProps {
  countries: CountryCount[];
  initial: { country?: string; tier?: ConfidenceTier | "" };
}

const TIER_OPTIONS: { value: ConfidenceTier | ""; label: string }[] = [
  { value: "", label: "All tiers" },
  { value: "datacenter", label: "Datacenter" },
  { value: "city", label: "City" },
  { value: "country", label: "Country" },
  { value: "unknown", label: "Unknown" },
];

const selectStyle: React.CSSProperties = {
  background: "var(--bg-elevated)",
  color: "var(--fg)",
  borderColor: "var(--border)",
  borderRadius: "var(--radius)",
  fontFamily: "var(--font-body)",
};

export function Filters({ countries, initial }: FiltersProps) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();

  function update(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    startTransition(() => router.push(`/?${next.toString()}`));
  }

  function reset() {
    startTransition(() => router.push("/"));
  }

  const activeCountry = initial.country ?? "";
  const activeTier = initial.tier ?? "";

  return (
    <div className={`flex flex-wrap items-end gap-3 ${pending ? "opacity-60" : ""}`}>
      <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--fg-muted)" }}>
        <span className="vm-display font-medium">Country</span>
        <select
          name="country"
          value={activeCountry}
          onChange={(e) => update("country", e.target.value)}
          autoComplete="off"
          className="border px-3 py-1.5 text-sm"
          style={selectStyle}
        >
          <option value="">All countries</option>
          {countries.map((c) => (
            <option key={c.country} value={c.country}>
              {c.country} ({c.count})
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--fg-muted)" }}>
        <span className="vm-display font-medium">Confidence</span>
        <select
          name="tier"
          value={activeTier}
          onChange={(e) => update("tier", e.target.value)}
          autoComplete="off"
          className="border px-3 py-1.5 text-sm"
          style={selectStyle}
        >
          {TIER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>

      {(activeCountry || activeTier) && (
        <button
          type="button"
          onClick={reset}
          className="border px-3 py-1.5 text-sm transition hover:opacity-80"
          style={{
            background: "var(--bg-elevated)",
            color: "var(--fg)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius)",
          }}
        >
          Reset
        </button>
      )}
    </div>
  );
}
