export function SectionHeader({ index, label, sub }: { index: number; label: string; sub: string }) {
  return (
    <div className="mb-3 flex flex-col gap-1 px-1 sm:flex-row sm:items-baseline sm:gap-3">
      <div className="flex items-baseline gap-3">
        <span
          className="grid h-7 min-w-[28px] place-items-center px-2 text-[11px] font-bold"
          style={{
            background: "#0a0a0a",
            color: "var(--accent)",
            borderRadius: "6px",
          }}
        >
          {String(index).padStart(2, "0")}
        </span>
        <h2
          className="vm-display text-xl sm:text-2xl"
          style={{ color: "var(--fg)", letterSpacing: "-0.03em", fontWeight: 800 }}
        >
          {label}
        </h2>
      </div>
      <span className="text-xs font-medium" style={{ color: "var(--fg-muted)" }}>
        <span className="hidden sm:inline">— </span>{sub}
      </span>
    </div>
  );
}
