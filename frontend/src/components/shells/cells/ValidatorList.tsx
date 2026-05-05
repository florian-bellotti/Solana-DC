"use client";

import { useMemo, useState } from "react";

import type { StoredValidator } from "@/lib/types";

import { Cell } from "./Cell";
import { ValidatorRow } from "./ValidatorRow";

const PAGE_SIZE = 25;

export function ValidatorList({
  validators,
  totalSol,
  selectedPubkey,
  onSelect,
}: {
  validators: StoredValidator[];
  totalSol: number;
  selectedPubkey: string | null;
  onSelect: (validator: StoredValidator) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return validators.map((v, i) => ({ v, rank: i + 1 }));
    return validators
      .map((v, i) => ({ v, rank: i + 1 }))
      .filter(({ v }) =>
        (v.name?.toLowerCase().includes(q) ?? false) ||
        v.pubkey.toLowerCase().includes(q),
      );
  }, [validators, query]);

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = visible.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const rangeStart = visible.length === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const rangeEnd = Math.min(visible.length, safePage * PAGE_SIZE + PAGE_SIZE);

  return (
    <Cell tone="white" pad={false}>
      <div
        className="border-b px-4 py-2 sm:px-5"
        style={{ borderColor: "var(--border)" }}
      >
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          placeholder="Search by name or pubkey…"
          aria-label="Filter validators"
          className="w-full bg-transparent text-sm outline-none placeholder:text-[color:var(--fg-subtle)]"
          style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}
        />
      </div>
      {visible.length === 0 ? (
        <div
          className="px-4 py-6 text-sm sm:px-5"
          style={{ color: "var(--fg-muted)" }}
        >
          No validators match “{query}”.
        </div>
      ) : (
        <ul>
          {pageRows.map(({ v, rank }) => (
            <li key={v.pubkey}>
              <ValidatorRow
                rank={rank}
                validator={v}
                totalSol={totalSol}
                isSelected={selectedPubkey === v.pubkey}
                onPick={() => onSelect(v)}
              />
            </li>
          ))}
        </ul>
      )}
      <div
        className="flex items-center justify-between gap-3 border-t px-4 py-3 text-xs sm:px-5"
        style={{ borderColor: "var(--border)", color: "var(--fg-muted)" }}
      >
        <span
          className="font-bold uppercase tracking-[0.18em]"
          style={{ fontFamily: "var(--font-mono)" }}
        >
          {rangeStart}–{rangeEnd} of {visible.length}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
            className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.18em] transition disabled:opacity-30"
            style={{
              border: "1px solid var(--border)",
              borderRadius: "6px",
              color: "var(--fg)",
              cursor: safePage === 0 ? "not-allowed" : "pointer",
            }}
          >
            ← Prev
          </button>
          <span
            className="tabular-nums"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {safePage + 1} / {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={safePage >= pageCount - 1}
            className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.18em] transition disabled:opacity-30"
            style={{
              border: "1px solid var(--border)",
              borderRadius: "6px",
              color: "var(--fg)",
              cursor: safePage >= pageCount - 1 ? "not-allowed" : "pointer",
            }}
          >
            Next →
          </button>
        </div>
      </div>
    </Cell>
  );
}
