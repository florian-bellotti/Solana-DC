import type React from "react";

import type { DashboardView } from "../types";

// Both views render the same headline geometry — 4 lines, third one
// highlighted. Identical typography (clamp range, line-height, letter-
// spacing) so the hero cell reflows to the exact same height when the
// user toggles views.
const HEADLINE_STYLE: React.CSSProperties = {
  fontSize: "clamp(44px, 8.4vw, 124px)",
  lineHeight: 0.88,
  fontWeight: 800,
  letterSpacing: "-0.05em",
  color: "var(--fg)",
};

const HIGHLIGHT_STYLE: React.CSSProperties = {
  background: "var(--accent)",
  color: "var(--accent-fg)",
  marginLeft: "-0.5rem",
  paddingLeft: "0.5rem",
  paddingRight: "0.5rem",
};

export function HeroHeadline({ view }: { view: DashboardView }) {
  if (view === "decentralization") {
    return (
      <h1 className="vm-display" style={HEADLINE_STYLE}>
        Where<br />
        stake<br />
        <span className="inline-block px-2" style={HIGHLIGHT_STYLE}>
          actually
        </span>
        <br />
        lives
      </h1>
    );
  }
  return (
    <h1 className="vm-display" style={HEADLINE_STYLE}>
      Find<br />
      your spot<br />
      <span className="inline-block px-2" style={HIGHLIGHT_STYLE}>
        next to
      </span>
      <br />
      the stake
    </h1>
  );
}
