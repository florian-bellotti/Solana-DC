"use client";

import { useEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";

import type { StoredValidator } from "@/lib/types";

import { Cell } from "./Cell";
import { ValidatorRow } from "./ValidatorRow";

// All-validators panel. Mainnet ships ~750 entries; rendering them inline
// (~48 000 px page height, ~770 buttons in DOM) made every interaction
// downstream pay the cost. A window-scoped virtualizer keeps the DOM ≤ 30
// rows while letting the list flow with the page, so users don't miss it
// behind a hidden inner scrollbar. Row height is the resolved height of
// `ValidatorRow` on `sm:` (60 px); the mobile breakpoint shifts to a
// stacked layout that can grow taller, but @tanstack/react-virtual
// measures + adapts on mount, so the estimate only matters for first paint.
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
  const [scrollMargin, setScrollMargin] = useState(0);

  // The window virtualizer needs to know how far down the page the list
  // starts so it can translate window scroll → row offsets. Re-measure on
  // resize because surrounding Bento cells reflow at every breakpoint.
  useEffect(() => {
    const measure = () => {
      const node = parentRef.current;
      if (!node) return;
      setScrollMargin(node.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: validators.length,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: OVERSCAN,
    scrollMargin,
  });

  return (
    <Cell tone="white" pad={false}>
      <div ref={parentRef}>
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
                style={{ transform: `translateY(${vi.start - scrollMargin}px)` }}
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
