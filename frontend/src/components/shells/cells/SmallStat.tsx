import { Cell } from "./Cell";
import { DotPattern } from "./Decorations";
import type { CellTone } from "./tones";

export function SmallStat({
  label,
  value,
  subLabel,
  tone,
}: {
  label: string;
  value: string;
  subLabel?: string;
  tone: CellTone;
}) {
  // Three text-color regimes:
  //  - light backgrounds (cream / white) → muted dark
  //  - bright tinted backgrounds (yellow / mint / tangerine) → dark on tint
  //  - dark background (black) → light on dark
  const isDark = tone === "black";
  const isLight = tone === "cream" || tone === "white";
  const labelColor = isDark ? "rgba(255,255,255,0.7)" : isLight ? "var(--fg-muted)" : "rgba(0,0,0,0.65)";
  const subColor = labelColor;
  const valueColor = isDark ? "var(--accent)" : undefined;
  return (
    <Cell tone={tone} minH={140}>
      {tone === "yellow" || tone === "mint" || tone === "tangerine" ? (
        <DotPattern color="#0a0a0a" opacity={0.1} corner="br" size={100} />
      ) : null}
      <div className="relative z-10 flex h-full flex-col justify-between">
        <span className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: labelColor }}>
          {label}
        </span>
        <div>
          <div
            className="vm-display"
            style={{
              fontSize: "clamp(32px, 4vw, 48px)",
              fontWeight: 800,
              letterSpacing: "-0.04em",
              lineHeight: 1,
              whiteSpace: "nowrap",
              color: valueColor,
            }}
          >
            {value}
          </div>
          {subLabel ? (
            <div className="mt-1 text-xs font-semibold" style={{ color: subColor }}>
              {subLabel}
            </div>
          ) : null}
        </div>
      </div>
    </Cell>
  );
}
