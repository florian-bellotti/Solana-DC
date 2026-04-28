// Theme registry — 4 deep-dive designs that fully rework layout & content
// for the HFT colocation use case. Each has a dedicated shell under
// src/components/shells/.

// Decorations are now embedded directly in shells where they fit the design.
// Kept as a type alias for forward-compatibility.
export type DecorationKey = never;

export type MarkerStyle =
  | "outline"      // crimson-mono: minimal red ring
  | "ring-pulse"   // validator-vinny: soft animated halo
  | "star"         // hyper-pop: pop-art star
  | "circle-fill"; // grid-modular: solid disc with halo ring

export type ThemeCategory =
  | "Monochromatic Minimalism"
  | "Playful Friendliness"
  | "Expressive Chromatype"
  | "Digital Geometry";

export interface ThemeDef {
  slug: string;
  label: string;
  category: ThemeCategory;
  tagline: string;
  swatch: [string, string, string];
  decorations: DecorationKey[];
  markerStyle: MarkerStyle;
  isLight: boolean;
}

export const THEMES: ThemeDef[] = [
  {
    slug: "grid-modular",
    label: "Modular",
    category: "Digital Geometry",
    tagline: "Bento of bold colored cells with geometric decorations.",
    swatch: ["#7c75ff", "#ff5e3a", "#ffd84d"],
    decorations: [],
    markerStyle: "circle-fill",
    isLight: true,
  },
  {
    slug: "crimson-mono",
    label: "Crimson Mono",
    category: "Monochromatic Minimalism",
    tagline: "Editorial atlas, oversized typography, one bold red.",
    swatch: ["#ffffff", "#dc2626", "#0a0a0a"],
    decorations: [],
    markerStyle: "outline",
    isLight: true,
  },
  {
    slug: "companion",
    label: "Companion",
    category: "Playful Friendliness",
    tagline: "Phantom-style: serif headlines, ghost watermarks, lavender + gold.",
    swatch: ["#f3e8ff", "#7c3aed", "#f59e0b"],
    decorations: [],
    markerStyle: "ring-pulse",
    isLight: true,
  },
  {
    slug: "hyper-pop",
    label: "Hyper Pop",
    category: "Expressive Chromatype",
    tagline: "Electric cyan + acid lime + tangerine, brutalist 96pt headlines.",
    swatch: ["#fff7ed", "#06b6d4", "#84cc16"],
    decorations: [],
    markerStyle: "star",
    isLight: true,
  },
];

export const DEFAULT_THEME_SLUG = "grid-modular";

export function getTheme(slug: string | null | undefined): ThemeDef {
  if (!slug) return THEMES[0];
  return THEMES.find((t) => t.slug === slug) ?? THEMES[0];
}

export const THEME_STORAGE_KEY = "validator-map-theme";
