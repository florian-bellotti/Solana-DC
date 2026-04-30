import type React from "react";

import { TONE_BG, TONE_FG, type CellTone } from "./tones";

export function Cell({
  className = "",
  tone = "white",
  minH,
  pad = true,
  children,
}: {
  className?: string;
  tone?: CellTone;
  minH?: number;
  pad?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{
        background: TONE_BG[tone],
        color: TONE_FG[tone],
        borderRadius: "var(--radius-lg)",
        border: tone === "white" || tone === "cream" ? "1px solid var(--border)" : "none",
        padding: pad ? "clamp(20px, 2.4vw, 32px)" : 0,
        minHeight: minH,
      }}
    >
      {children}
    </div>
  );
}
