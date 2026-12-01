import { useEffect, useRef } from 'react';
import { useWbText } from './whiteboardHost';

/** A web address pasted on the board, waiting for how it should land (rapor d3). */
export interface PasteState {
  url: string;
  /** The landing point, in the canvas wrapper's pixel space and in the scene. */
  left: number;
  top: number;
  scene: { x: number; y: number };
}

export type PasteAs = 'embed' | 'card' | 'text';

/**
 * "Pasted a link · Embed | Link card | Text" by where the card will land, with a dashed outline
 * of it. Enter takes Embed; Escape or a press elsewhere drops the paste (nothing was added yet).
 */
export function LinkPaste({ state, box, onChoose, onCancel }: {
  state: PasteState;
  /** The new card's size on screen (the web card's default box at the board's zoom). */
  box: { width: number; height: number };
  onChoose: (as: PasteAs) => void;
  onCancel: () => void;
}) {
  const tx = useWbText();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onChoose('embed'); }
    };
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onCancel(); };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [onChoose, onCancel]);
  let shown = state.url;
  try { const u = new URL(state.url); shown = `${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { /* as pasted */ }
  const opt = (as: PasteAs, label: string) => (
    <button type="button" className={`wb-paste-opt${as === 'embed' ? ' is-default' : ''}`} data-testid={`wb-paste-${as}`} onClick={() => onChoose(as)}>{label}</button>
  );
  return (
    <div className="wb-paste" ref={ref} style={{ left: state.left - box.width / 2, top: state.top - box.height / 2 - 48 }} data-testid="wb-paste">
      <div className="wb-paste-chip" role="group" aria-label={tx('whiteboard.paste.label', 'Pasted a link')}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><path d="M6.5 9.5 9.5 6.5M7 4.5l1.2-1.2a2.8 2.8 0 0 1 4 4L11 8.5M9 11.5l-1.2 1.2a2.8 2.8 0 0 1-4-4L5 7.5" /></svg>
        <span>{tx('whiteboard.paste.label', 'Pasted a link')}</span>
        <span className="wb-paste-opts">
          {opt('embed', tx('whiteboard.paste.embed', 'Embed'))}
          {opt('card', tx('whiteboard.paste.card', 'Link card'))}
          {opt('text', tx('whiteboard.paste.text', 'Text'))}
        </span>
      </div>
      <div className="wb-paste-ghost" style={{ width: box.width, height: box.height, marginTop: 8 }} aria-hidden>
        <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.6 2.2 3.4 2.2 5.5S9.6 11.9 8 13.5C6.4 11.9 5.8 10.1 5.8 8S6.4 4.1 8 2.5" /></svg>
        <span>{shown}</span>
      </div>
    </div>
  );
}
