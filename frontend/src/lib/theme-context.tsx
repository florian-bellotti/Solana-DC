"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { DEFAULT_THEME_SLUG, getTheme, THEMES, THEME_STORAGE_KEY, type ThemeDef } from "./themes";

interface ThemeContextValue {
  theme: ThemeDef;
  themes: ThemeDef[];
  setTheme: (slug: string) => void;
  cycleTheme: (direction?: 1 | -1) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [slug, setSlug] = useState<string>(DEFAULT_THEME_SLUG);

  // Hydrate from localStorage / live <html data-theme> on mount. The inline
  // no-flash script in layout.tsx has already set the attribute by this point;
  // we just sync React state to it. Reading storage during render would cause
  // a hydration mismatch (SSR has no localStorage), so the on-mount sync is
  // intentional.
  useEffect(() => {
    const fromAttr = typeof document !== "undefined" ? document.documentElement.dataset.theme : null;
    const fromStorage = typeof window !== "undefined" ? window.localStorage.getItem(THEME_STORAGE_KEY) : null;
    const initial = fromStorage || fromAttr || DEFAULT_THEME_SLUG;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional one-shot hydration sync
    setSlug(initial);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = initial;
    }
  }, []);

  const setTheme = useCallback((next: string) => {
    setSlug(next);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = next;
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    }
  }, []);

  const cycleTheme = useCallback(
    (direction: 1 | -1 = 1) => {
      const idx = THEMES.findIndex((t) => t.slug === slug);
      const nextIdx = (idx + direction + THEMES.length) % THEMES.length;
      setTheme(THEMES[nextIdx].slug);
    },
    [slug, setTheme]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ theme: getTheme(slug), themes: THEMES, setTheme, cycleTheme }),
    [slug, setTheme, cycleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}

// Inline script that runs synchronously in <head> before React hydrates,
// so the page paints with the user's saved theme (no white→dark flash).
// Supports ?theme=<slug> as a one-shot override that also persists.
export const NO_FLASH_SCRIPT = `(function(){try{var k='${THEME_STORAGE_KEY}';var p=new URLSearchParams(location.search).get('theme');var t=p||localStorage.getItem(k)||'${DEFAULT_THEME_SLUG}';if(p){localStorage.setItem(k,p);}document.documentElement.setAttribute('data-theme',t);}catch(e){document.documentElement.setAttribute('data-theme','${DEFAULT_THEME_SLUG}');}})();`;
