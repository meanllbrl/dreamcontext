/** The left list: sticky group headers with counts, rows (kind icon, title, "Kind · Topic", a dot when it waits). */
import type { ReactNode } from 'react';
import { Icon } from './icons';
import { rowSub, type ListRow } from './model';

export function ExploreRow({ row, active, narrow, onChoose, children }: {
  row: ListRow;
  active: boolean;
  narrow: boolean;
  onChoose: (row: ListRow) => void;
  /** The inline reader under the row (narrow window). */
  children?: ReactNode;
}) {
  const sub = rowSub(row);
  return (
    <>
      <button type="button" className="cx-row" data-row={row.id} aria-pressed={active} {...(narrow ? { 'aria-expanded': active } : {})} onClick={() => onChoose(row)}>
        <span className="cx-sym"><Icon name={row.kind} /></span>
        <span className="cx-grow"><b>{row.title}</b>{sub && <small>{sub}</small>}</span>
        {row.waiting && <span className="cx-dot" aria-label="Waiting for you" />}
        <span className="cx-next"><Icon name="right" /></span>
      </button>
      {active && children ? <div className="cx-inline">{children}</div> : null}
    </>
  );
}

export function GroupHead({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="cx-group" role="heading" aria-level={3}>
      <span>{title}</span>
      {children}
      {count !== undefined && <span>{count}</span>}
    </div>
  );
}
