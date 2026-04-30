import type React from "react";

export function DotPattern({
  size = 160,
  color,
  opacity = 0.15,
  corner,
}: {
  size?: number;
  color: string;
  opacity?: number;
  corner: "tl" | "tr" | "bl" | "br";
}) {
  const positions: Record<typeof corner, React.CSSProperties> = {
    tl: { top: 0, left: 0 },
    tr: { top: 0, right: 0 },
    bl: { bottom: 0, left: 0 },
    br: { bottom: 0, right: 0 },
  };
  // Generate a tight grid of dots — 8 cols × 6 rows
  const cols = 8;
  const rows = 6;
  const stepX = size / (cols - 1);
  const stepY = (size * 0.75) / (rows - 1);
  const r = Math.max(2, size / 60);
  const dots: React.ReactElement[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      dots.push(
        <circle
          key={`${row}-${col}`}
          cx={col * stepX}
          cy={row * stepY}
          r={r}
          fill={color}
        />
      );
    }
  }
  return (
    <svg
      width={size}
      height={size * 0.75}
      viewBox={`0 0 ${(cols - 1) * stepX} ${(rows - 1) * stepY}`}
      aria-hidden
      className="absolute"
      style={{ ...positions[corner], opacity, pointerEvents: "none" }}
    >
      {dots}
    </svg>
  );
}

export function RingChart({ value, color }: { value: number; color: string }) {
  const size = 140;
  const stroke = 14;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const dash = c * Math.min(1, Math.max(0, value));
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="absolute"
      style={{ bottom: 16, right: 16, opacity: 0.55, pointerEvents: "none" }}
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeOpacity={0.25} strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeDasharray={`${dash} ${c}`}
        strokeLinecap="butt"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}
