// Shared design tokens for the bento cells. Kept in a single module so the
// background / foreground tables stay in lock-step with the swatch list.

export type CellTone = "cream" | "white" | "yellow" | "cobalt" | "mint" | "tangerine" | "black";

export const TONE_BG: Record<CellTone, string> = {
  cream: "var(--bg)",
  white: "var(--bg-elevated)",
  yellow: "var(--accent)",
  cobalt: "var(--accent-2)",
  mint: "var(--accent-3)",
  tangerine: "var(--accent-4)",
  black: "#0a0a0a",
};

export const TONE_FG: Record<CellTone, string> = {
  cream: "var(--fg)",
  white: "var(--fg)",
  yellow: "#0a0a0a",
  cobalt: "#ffffff",
  mint: "#0a0a0a",
  tangerine: "#0a0a0a",
  black: "var(--accent)",
};

// 5 swatches that recur across the bento. Order matters — the first cell of
// any list gets index 0.
export const SWATCHES = [
  { bg: "var(--accent)",   fg: "#0a0a0a" }, // bright yellow
  { bg: "var(--accent-2)", fg: "#ffffff" }, // cobalt blue
  { bg: "var(--accent-3)", fg: "#0a0a0a" }, // mint
  { bg: "var(--accent-4)", fg: "#0a0a0a" }, // tangerine
  { bg: "#0a0a0a",         fg: "#facc15" }, // black-on-yellow
] as const;

export const LAMPORTS_PER_SOL = 1_000_000_000;
