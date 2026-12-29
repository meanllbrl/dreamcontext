import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { haptic } from '../../lib/haptics';

/** A folded message shows this many lines. */
export const FOLD_LINES = 6;
/** Fewer hidden lines than this are simply shown: "Show more" always opens something worth a press. */
export const FOLD_MIN_HIDDEN = 3;
/** A drawing the cut would run through shows this much of its top: it can be screens tall. */
export const FOLD_DRAWING_PX = 320;

/**
 * Where a message is cut, in px from its top, or null when it is shown whole (pure). A picture or a
 * clip the cut would run through is shown to its end.
 */
export function foldCut(height: number, line: number, media: readonly { top: number; bottom: number }[] = []): number | null {
  if (!(height > 0) || !(line > 0)) return null;
  let cut = FOLD_LINES * line;
  for (const m of media) if (m.top < cut && m.bottom > cut) cut = m.bottom;
  return height - cut >= FOLD_MIN_HIDDEN * line ? Math.round(cut) : null;
}

/** The messages he opened, by their words: a row drawn again (its thread, the way back, the lifted
 *  copy of a long press) is as he left it. */
const opened = new Set<string>();

/**
 * A long message on the phone, folded as Slack folds it (owner 2026-12-26: one message filled the
 * whole screen): its first lines, a fade, "Show more" / "Show less". On a computer the words are
 * whole, as before.
 *
 * The cut is written to the element itself in the layout effect, never kept in state: the list above
 * lands on its "New" line or its end in ITS layout effect, which runs next and must measure the rows
 * already folded.
 */
export function LongMessage({ words, drawing = false, children }: {
  words: string;
  /** The message holds a drawing: the button says so, since the fold may hide it. */
  drawing?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement | null>(null);
  const inner = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(() => opened.has(words));
  const pressed = useRef(false);

  const measure = useCallback(() => {
    const el = root.current;
    const box = inner.current;
    if (!el || !box || box.offsetHeight === 0) return;
    const prose = box.querySelector('.markdown-body p, .markdown-body li') ?? box;
    const top = box.getBoundingClientRect().top;
    const media = Array.from(box.querySelectorAll('img, video'), (m) => {
      const r = m.getBoundingClientRect();
      return { top: r.top - top, bottom: r.bottom - top };
    });
    for (const d of box.querySelectorAll('.th-drawing')) {
      const r = d.getBoundingClientRect();
      media.push({ top: r.top - top, bottom: Math.min(r.bottom, r.top + FOLD_DRAWING_PX) - top });
    }
    const cut = foldCut(box.offsetHeight, parseFloat(getComputedStyle(prose).lineHeight), media);
    if (cut === null) { el.removeAttribute('data-long'); return; }
    el.style.setProperty('--th-fold', `${cut}px`);
    el.setAttribute('data-long', '');
  }, []);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el?.closest('.threads-window[data-phone]')) return undefined;
    measure();
    if (!inner.current || typeof ResizeObserver === 'undefined') return undefined;
    // A picture that loads, a turned phone, a bigger text size.
    const ro = new ResizeObserver(measure);
    ro.observe(inner.current);
    return () => ro.disconnect();
  }, [measure, words]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!pressed.current || !el) return;
    pressed.current = false;
    const list = el.closest<HTMLElement>('.th-stream, .th-pchat-stream, .th-tbody');
    if (!list) return;
    // Closed from its end, its start may be far above: the list goes back to it.
    const above = (el.closest('.th-msg') ?? el).getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (!open && above < 0) list.scrollTop += above;
    // The list notes where he is now: one that stood at its end must not follow the end away from
    // the words he just opened.
    list.dispatchEvent(new Event('scroll'));
  }, [open]);

  const toggle = () => {
    haptic('selection');
    if (open) opened.delete(words); else opened.add(words);
    pressed.current = true;
    setOpen(!open);
  };
  return (
    <div className="th-long" ref={root} data-open={open ? '' : undefined}>
      <div className="th-long-clip"><div className="th-long-in" ref={inner}>{children}</div></div>
      <button type="button" className="th-long-btn" aria-expanded={open} onClick={toggle} data-testid="threads-long-toggle">
        {t(open ? 'threads.msg.less' : drawing ? 'threads.msg.moreDrawing' : 'threads.msg.more')}
      </button>
    </div>
  );
}
