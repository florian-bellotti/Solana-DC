"use client";

import { useRouter, useSearchParams } from "next/navigation";

import type { DashboardView } from "../types";

// Toggle is a `role="group"` of buttons rather than a tablist — activating
// an option mutates the URL and triggers a full re-render rather than
// swapping a tabpanel, so the tab/tabpanel ARIA contract doesn't apply
// cleanly. `aria-pressed` carries the on/off semantic for the active button.
export function ViewToggle({ view }: { view: DashboardView }) {
  const router = useRouter();
  const params = useSearchParams();

  const setView = (next: DashboardView) => {
    if (next === view) return;
    const sp = new URLSearchParams(params?.toString() ?? "");
    if (next === "latency") sp.delete("view");
    else sp.set("view", next);
    const qs = sp.toString();
    // `replace` rather than `push` — the user toggles between sibling views;
    // they don't expect the back button to undo the toggle.
    router.replace(qs ? `/?${qs}` : "/", { scroll: false });
  };

  const labels: Record<DashboardView, { label: string; sub: string }> = {
    latency: { label: "Latency", sub: "for HFT colocation" },
    decentralization: { label: "Decentralization", sub: "for the Solana Foundation" },
  };

  return (
    <div
      role="group"
      aria-label="Dashboard view"
      className="flex flex-wrap items-stretch gap-2"
    >
      {(["latency", "decentralization"] as DashboardView[]).map((v) => {
        const active = v === view;
        return (
          <button
            key={v}
            type="button"
            aria-pressed={active}
            onClick={() => setView(v)}
            className={`group flex flex-col items-start px-4 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
              active
                ? "hover:bg-[#1a1a1a]"
                : "hover:bg-[var(--accent-5)]"
            }`}
            style={{
              background: active ? "#0a0a0a" : "var(--bg-elevated)",
              color: active ? "var(--accent)" : "var(--fg)",
              border: active ? "1px solid #0a0a0a" : "1px solid var(--border)",
              borderRadius: "var(--radius)",
              cursor: "pointer",
              outlineColor: "var(--fg)",
              WebkitTapHighlightColor: "transparent",
            }}
          >
            <span
              className="vm-display text-sm font-bold"
              style={{ letterSpacing: "-0.015em" }}
            >
              {labels[v].label}
            </span>
            <span
              className="text-[10px] font-bold uppercase tracking-[0.18em]"
              style={{
                color: active ? "rgba(250,204,21,0.75)" : "var(--fg-muted)",
              }}
            >
              {labels[v].sub}
            </span>
          </button>
        );
      })}
    </div>
  );
}
