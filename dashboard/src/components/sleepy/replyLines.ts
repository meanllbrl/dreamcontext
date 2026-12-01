/**
 * The answer groups' lines in the Super chat (ChatPane.drawReplyLines), as a pure function.
 *
 * A line joins the pieces of one answer group that sit NEXT TO EACH OTHER in the transcript
 * (owner 2026-11-26, "soldaki şerit çok yakın": a line drawn from a group's first piece to its
 * last ran down the side of a question card drawn between them). So one span per run of
 * consecutive pieces of one group:
 *   • a run of one piece joins nothing and draws nothing;
 *   • any other child (a card, another group's piece) ends the run;
 *   • a zero-height child (a hidden row, an empty slot) neither counts nor splits.
 */
export interface ReplyPiece {
  /** The answer group the child belongs to; none = not part of any group. */
  grp?: string;
  top: number;
  bottom: number;
  height: number;
}

export interface ReplySpan { grp: string; top: number; bottom: number }

export function replyLineSpans(pieces: readonly ReplyPiece[]): ReplySpan[] {
  const out: ReplySpan[] = [];
  let run: { grp: string; top: number; bottom: number; n: number } | null = null;
  const close = () => {
    if (run && run.n > 1) out.push({ grp: run.grp, top: run.top, bottom: run.bottom });
    run = null;
  };
  for (const p of pieces) {
    if (p.height === 0) continue;
    if (!p.grp) { close(); continue; }
    if (run && run.grp === p.grp) {
      run.top = Math.min(run.top, p.top);
      run.bottom = Math.max(run.bottom, p.bottom);
      run.n += 1;
      continue;
    }
    close();
    run = { grp: p.grp, top: p.top, bottom: p.bottom, n: 1 };
  }
  close();
  return out;
}

/**
 * Draws the lines of `inner`'s direct children into `layer` (one of those children, out of flow).
 * DOM only: the layer's children are never React's. The window's "Show earlier" button and
 * hidden children are skipped, as the layer itself is.
 */
export function paintReplyLines(inner: HTMLElement, layer: HTMLElement): void {
  const base = inner.getBoundingClientRect().top;
  const pieces: ReplyPiece[] = [];
  for (const el of Array.from(inner.children) as HTMLElement[]) {
    if (el === layer || el.classList.contains('chat-window-more') || el.hidden) continue;
    const r = el.getBoundingClientRect();
    const grp = el.dataset.replyStrip ?? el.dataset.replyGrp;
    pieces.push({ ...(grp ? { grp } : {}), top: r.top - base, bottom: r.bottom - base, height: r.height });
  }
  const lines = replyLineSpans(pieces);
  while (layer.childElementCount > lines.length) layer.lastElementChild?.remove();
  while (layer.childElementCount < lines.length) layer.appendChild(document.createElement('div')).className = 'chat-reply-line';
  lines.forEach((l, i) => {
    const el = layer.children[i] as HTMLElement;
    el.style.top = `${Math.round(l.top)}px`;
    el.style.height = `${Math.round(l.bottom - l.top)}px`;
  });
}

/** What a plain click in the transcript leaves alone instead of handing the caret to the
 *  composer (ChatPane's click-to-focus): real controls, a run card's terminal, and an OPEN
 *  question card, whose number keys must reach it (soru-karti C3). */
export const CLICK_KEEPS_FOCUS = 'button, select, textarea, input, a, .chat-runterm, .chat-surveycard:not([data-state="submitted"])';
