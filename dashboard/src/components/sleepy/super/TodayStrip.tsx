import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { fitRow, watchRow } from './tabRowOverflow';

/** Today's strip of tabs. `fitKey` names what changes the tabs' widths (the counts, the language). */
export function TodayStrip({ label, fitKey, children }: { label: string; fitKey: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    // The column's width decides, not the strip's own: a closer strip is narrower than its room.
    return row ? watchRow(row, fitRow, row.parentElement ?? row) : undefined;
  }, [fitKey]);
  return <div ref={ref} className="today-seg" role="group" aria-label={label}>{children}</div>;
}
