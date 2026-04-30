"use client";

import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import type { StoredValidator } from "@/lib/types";

import { Cell } from "./Cell";
import { ValidatorRow } from "./ValidatorRow";

// All-validators panel. Mainnet ships ~750 entries; rendering them inline
// (~48 000 px page height, ~770 buttons in DOM) made every interaction
// downstream pay the cost. The virtualizer keeps the DOM ≤ 30 rows at any
// scroll position. Row height is the resolved height of `ValidatorRow` on
// `sm:` (60 px); the mobile breakpoint shifts to a stacked layout that
// can grow taller, but @tanstack/react-virtual measures + adapts on mount,
// so the estimate only matters for first paint.
const ROW_HEIGHT_ESTIMATE = 60;
const OVERSCAN = 8;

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
  const parentRef = useRef<HTMLDivElement>(null);
  // `useVirtualizer` returns functions React Compiler can't memoize; the
  // outputs we read (getTotalSize, getVirtualItems, measureElement) are
  // consumed inline within this component and the ValidatorRowItem wrapper
  // below re-creates props each render, so stale memoized values can't leak
  // to a memoized child.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: validators.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: OVERSCAN,
  });

  return (
    <Cell tone="white" pad={false}>
      <div
        ref={parentRef}
        // Fixed height — `contain: strict` requires the element to size
        // itself; `max-h-` alone collapses to 0 and the virtualizer renders
        // nothing. 720 px ≈ 12 rows at desktop, which is enough to scan
        // without dominating the page.
        className="h-[720px] overflow-y-auto"
        style={{ contain: "strict" }}
      >
        <ul
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((vi) => {
            const v = validators[vi.index];
            return (
              <li
                key={v.pubkey}
                ref={virtualizer.measureElement}
                data-index={vi.index}
                className="absolute inset-x-0"
                style={{ transform: `translateY(${vi.start}px)` }}
              >
                <ValidatorRowItem
                  rank={vi.index + 1}
                  validator={v}
                  totalSol={totalSol}
                  isSelected={selectedPubkey === v.pubkey}
                  onPick={() => onSelect(v)}
                />
              </li>
            );
          })}
        </ul>
      </div>
    </Cell>
  );
}

function ValidatorRowItem(props: React.ComponentProps<typeof ValidatorRow>) {
  return <ValidatorRow {...props} />;
}
