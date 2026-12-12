import { useEffect, useRef, type RefObject } from 'react';

/** A touch that starts this close to the left edge can take the screen back. */
export const EDGE_BACK_START_PX = 28;
/** Sideways this far, and clearly more than up or down, before the edge drag takes the touch. */
const EDGE_BACK_LOCK_PX = 10;
/** Let go past this share of the width (or flicked) and the chat goes back to the list. */
export const EDGE_BACK_COMMIT = 0.33;
const EDGE_BACK_FLICK_PX_PER_MS = 0.5;
/** How long the settle back or forward runs (the CSS transition on the host). */
const EDGE_BACK_SETTLE_MS = 280;

/** Where an edge drag ends, pure: back to the list, or the chat stays. */
export function edgeBackCommits(dx: number, width: number, pxPerMs: number): boolean {
  if (!(width > 0) || dx <= 0) return false;
  return dx / width >= EDGE_BACK_COMMIT || (pxPerMs >= EDGE_BACK_FLICK_PX_PER_MS && dx > 40);
}

/** Overlays with gestures of their own: an edge drag never starts on one. */
const OWN_GESTURES = '.pg-present, .phone-sheet, .phone-sheet-layer, [role="dialog"], pre, table, textarea, input';

/**
 * The phone's way back from a chat, as iOS and Telegram do it (owner 2026-12-06, his Telegram
 * comparison): a finger from the left edge pulls the list back over the chat and the list follows
 * it; let go past a third (or flick) and it is the list, else the chat stays. It replaces the old
 * whole-screen swipe that jumped to ANOTHER chat (it fired while he paged through a presentation:
 * "kaydırırken başka bir super agent'a geçiyor").
 *
 * The host is the list's own layer: the drag writes `--pg-pull` (0 hidden, 1 on screen) and
 * `data-pull` on it; CSS draws the rest. Going back is `onBack` (the window's history step).
 */
export function usePhoneEdgeBack(o: { enabled: boolean; hostRef: RefObject<HTMLElement | null>; onBack: () => void }): void {
  const onBack = useRef(o.onBack);
  onBack.current = o.onBack;
  useEffect(() => {
    if (!o.enabled) return undefined;
    let drag: { x: number; y: number; at: number; lastX: number; lastAt: number; v: number; locked: boolean } | null = null;
    let settleTimer: number | null = null;
    const host = () => o.hostRef.current;
    const clear = () => {
      const el = host();
      if (!el) return;
      el.removeAttribute('data-pull');
      el.style.removeProperty('--pg-pull');
    };
    const start = (e: TouchEvent) => {
      drag = null;
      const t = e.touches[0];
      if (e.touches.length !== 1 || !t || t.clientX > EDGE_BACK_START_PX) return;
      if ((e.target as Element | null)?.closest?.(OWN_GESTURES)) return;
      drag = { x: t.clientX, y: t.clientY, at: e.timeStamp, lastX: t.clientX, lastAt: e.timeStamp, v: 0, locked: false };
    };
    const move = (e: TouchEvent) => {
      const d = drag;
      const t = e.touches[0];
      if (!d || !t) return;
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.locked) {
        if (Math.abs(dy) > EDGE_BACK_LOCK_PX && Math.abs(dy) >= Math.abs(dx)) { drag = null; return; }
        if (dx < EDGE_BACK_LOCK_PX || dx < Math.abs(dy) * 1.2) return;
        d.locked = true;
        if (settleTimer !== null) { window.clearTimeout(settleTimer); settleTimer = null; }
        // The page under the finger holds still for the rest of the drag (CSS on this flag), in
        // place of a preventDefault: see PASSIVE below.
        document.documentElement.setAttribute('data-edge-pull', '');
      }
      const dt = e.timeStamp - d.lastAt;
      if (dt > 0) d.v = (t.clientX - d.lastX) / dt;
      d.lastX = t.clientX;
      d.lastAt = e.timeStamp;
      const el = host();
      if (!el) return;
      const w = window.innerWidth || 1;
      el.setAttribute('data-pull', 'drag');
      el.style.setProperty('--pg-pull', String(Math.max(0, Math.min(1, dx / w))));
    };
    const end = (e: TouchEvent) => {
      const d = drag;
      // A cancelled touch (iOS took it) never goes back: the list returns to where it was.
      const cancelled = e.type === 'touchcancel';
      drag = null;
      if (!d?.locked) return;
      document.documentElement.removeAttribute('data-edge-pull');
      const t = e.changedTouches[0];
      const dx = (t?.clientX ?? d.lastX) - d.x;
      const el = host();
      const back = !cancelled && edgeBackCommits(dx, window.innerWidth || 1, d.v);
      if (el) {
        el.setAttribute('data-pull', 'settle');
        el.style.setProperty('--pg-pull', back ? '1' : '0');
      }
      if (back) onBack.current();
      settleTimer = window.setTimeout(() => { settleTimer = null; clear(); }, EDGE_BACK_SETTLE_MS);
    };
    // PASSIVE (owner 2026-12-12, "kayarken aşağı dönmeye karar veriyorum ... 3-4 kere aşağı
    // kaydırma yapıyorum sonra tepki veriyor"): a non-passive touchmove on the DOCUMENT makes iOS
    // hand every finger move in the whole app to the page's script and wait for its answer before
    // it scrolls. While the main thread was busy (a streaming answer, a scroll's re-render) a new
    // finger on the chat waited for it, so reversing a fling did nothing for a while. The drag
    // never needs to cancel the scroll: once it locks sideways, `data-edge-pull` stops the page's
    // scrollers in CSS instead.
    document.addEventListener('touchstart', start, { passive: true, capture: true });
    document.addEventListener('touchmove', move, { passive: true, capture: true });
    document.addEventListener('touchend', end, { passive: true, capture: true });
    document.addEventListener('touchcancel', end, { passive: true, capture: true });
    return () => {
      document.removeEventListener('touchstart', start, true);
      document.removeEventListener('touchmove', move, true);
      document.removeEventListener('touchend', end, true);
      document.removeEventListener('touchcancel', end, true);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      document.documentElement.removeAttribute('data-edge-pull');
      clear();
    };
  }, [o.enabled, o.hostRef]);
}
