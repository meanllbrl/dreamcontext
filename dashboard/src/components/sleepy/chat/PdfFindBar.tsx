import { useEffect, useRef, type KeyboardEvent } from 'react';
import { findStepOf } from './findInChat';
import type { PdfFind } from './usePdfFind';

/** The find row of the PDF reader's bar: type, Enter for the next, Shift+Enter for the previous. */
export function PdfFindBar({ focusSignal, find, onClose }: { focusSignal: number; find: PdfFind; onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, [focusSignal]);
  const { matches, at, busy, query, setQuery, step } = find;
  const onKeyDown = (e: KeyboardEvent) => {
    const g = findStepOf(e);
    if (g) { e.preventDefault(); step(g); return; }
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  };
  const none = !matches.length;
  return (
    <div className="pdf-find" role="search" onKeyDown={onKeyDown}>
      <input ref={inputRef} className="pdf-find-input" type="text" placeholder="Find in PDF" aria-label="Find in PDF" spellCheck={false}
        value={query} onChange={(e) => setQuery(e.target.value)} />
      <span className="pdf-bar-page" aria-live="polite">
        {!query.trim() ? '' : busy ? 'Searching…' : none ? 'No results' : `${at + 1}/${matches.length}`}
      </span>
      <button type="button" className="viewer-tool" onClick={() => step(-1)} disabled={none} aria-label="Previous match">↑</button>
      <button type="button" className="viewer-tool" onClick={() => step(1)} disabled={none} aria-label="Next match">↓</button>
      <button type="button" className="viewer-tool" onClick={onClose} aria-label="Close find">✕</button>
    </div>
  );
}
