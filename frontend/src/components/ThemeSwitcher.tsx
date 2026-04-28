"use client";

import { useEffect, useRef, useState } from "react";

import { useTheme } from "@/lib/theme-context";
import type { ThemeDef } from "@/lib/themes";

export function ThemeSwitcher() {
  const { theme, themes, setTheme, cycleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "ArrowRight") cycleTheme(1);
      if (e.key === "ArrowLeft") cycleTheme(-1);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, cycleTheme]);

  return (
    <div ref={popRef} className="fixed right-4 top-4 z-50 flex flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Previous theme"
          onClick={() => cycleTheme(-1)}
          className="grid h-9 w-9 place-items-center border text-sm font-medium transition hover:opacity-80"
          style={{
            background: "var(--bg-elevated)",
            color: "var(--fg)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          ‹
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex items-center gap-2 border px-3 py-1.5 text-sm font-medium transition hover:opacity-90"
          style={{
            background: "var(--bg-elevated)",
            color: "var(--fg)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius)",
            boxShadow: "var(--shadow-sm)",
            fontFamily: "var(--font-display)",
          }}
        >
          <Swatch swatch={theme.swatch} />
          <span className="vm-display">{theme.label}</span>
          <span style={{ color: "var(--fg-subtle)" }} className="text-xs">
            {open ? "▴" : "▾"}
          </span>
        </button>
        <button
          type="button"
          aria-label="Next theme"
          onClick={() => cycleTheme(1)}
          className="grid h-9 w-9 place-items-center border text-sm font-medium transition hover:opacity-80"
          style={{
            background: "var(--bg-elevated)",
            color: "var(--fg)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          ›
        </button>
      </div>

      {open ? (
        <div
          className="grid w-[min(92vw,560px)] gap-2 border p-3 sm:grid-cols-2"
          style={{
            background: "var(--bg-overlay)",
            borderColor: "var(--border)",
            borderRadius: "var(--radius-lg)",
            boxShadow: "var(--shadow-lg)",
            backdropFilter: "blur(12px)",
          }}
        >
          <div className="col-span-full flex items-center justify-between px-1 pb-1">
            <span className="vm-display text-sm" style={{ color: "var(--fg-muted)" }}>
              Choose a design — {themes.length} variants
            </span>
            <span className="text-[10px]" style={{ color: "var(--fg-subtle)" }}>
              ←/→ to cycle • Esc to close
            </span>
          </div>
          {themes.map((t) => (
            <ThemeCard
              key={t.slug}
              theme={t}
              active={t.slug === theme.slug}
              onPick={() => {
                setTheme(t.slug);
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Swatch({ swatch }: { swatch: ThemeDef["swatch"] }) {
  return (
    <span className="flex h-5 w-9 overflow-hidden" style={{ borderRadius: "var(--radius-pill)" }}>
      {swatch.map((c, i) => (
        <span key={i} className="flex-1" style={{ background: c }} />
      ))}
    </span>
  );
}

function ThemeCard({
  theme,
  active,
  onPick,
}: {
  theme: ThemeDef;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="flex flex-col items-start gap-2 border p-3 text-left transition hover:opacity-90"
      style={{
        background: active ? "var(--bg)" : "var(--bg-elevated)",
        borderColor: active ? "var(--accent)" : "var(--border)",
        borderRadius: "var(--radius)",
        outline: active ? "1px solid var(--accent)" : undefined,
      }}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="vm-display text-sm" style={{ color: "var(--fg)" }}>
          {theme.label}
        </span>
        <Swatch swatch={theme.swatch} />
      </div>
      <span className="text-[10px] uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>
        {theme.category}
      </span>
      <span className="text-xs" style={{ color: "var(--fg-muted)" }}>
        {theme.tagline}
      </span>
    </button>
  );
}
