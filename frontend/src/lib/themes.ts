// Theme registry — 4 deep-dive designs that fully rework layout & content
// for the HFT colocation use case. Each has a dedicated shell under
// src/components/shells/.

// Decorations are now embedded directly in shells where they fit the design.
// Kept as a type alias for forward-compatibility.
export type DecorationKey = never;

export type MarkerStyle =
  | "star"         // hyper-pop: pop-art star
  | "circle-fill"; // grid-modular: solid disc with halo ring

export type ThemeCategory = "Expressive Chromatype" | "Digital Geometry";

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
    label: "Bento",
    category: "Digital Geometry",
    tagline: "Bright yellow + cobalt + mint, dot textures, bold black bento.",
    swatch: ["#facc15", "#1e40af", "#10b981"],
    decorations: [],
    markerStyle: "circle-fill",
    isLight: true,
  },
  {
    slug: "hyper-pop",
    label: "Hyper Pop",
    category: "Expressive Chromatype",
    tagline: "Brat lime + butter yellow + ink black, brutalist 96pt headlines.",
    swatch: ["#84cc16", "#fde047", "#0a0a0a"],
    decorations: [],
    markerStyle: "star",
    isLight: true,
  },
  {
    slug: "solana",
    label: "Solana",
    category: "Expressive Chromatype",
    tagline: "Foundation brand purple + mint + ink black, Hyper Pop layout.",
    swatch: ["#9945ff", "#14f195", "#dc1fff"],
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
