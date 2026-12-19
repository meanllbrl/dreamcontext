import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './PhoneSheet.css';
import { setScrollTop } from '../../../hooks/useChatScroller';

const FOCUSABLE = 'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
/** A finger must travel this far before the sheet decides it is a drag (a tap stays a tap). */
const DRAG_SLOP_PX = 6;
/** Released past this share of its height, the sheet goes. */
const CLOSE_SHARE = 0.25;
/** …or past this many pixels, whichever is less (a tall sheet needs no half-screen pull). */
const CLOSE_MAX_PX = 140;
/** A flick this fast downward (px/ms) closes it from any distance. */
const FLICK_PX_PER_MS = 0.5;
/** How long the slide out takes (the CSS `--sheet-out` below matches it). */
export const SHEET_OUT_MS = 280;
/** The iOS sheet curve: a fast start that settles softly (the phone's token, tokens.css). */
export const SHEET_EASE = 'var(--pg-ease-spring)';

/**
 * Where a released drag goes (pure, tested): `close` slides the sheet out, `back` springs it to rest.
 * `dy` is how far below its rest the sheet is, `vy` the finger's speed at release (px/ms, down > 0).
 */
export function sheetRelease(dy: number, vy: number, height: number): 'close' | 'back' {
  if (dy <= 0) return 'back';
  if (vy >= FLICK_PX_PER_MS && dy > DRAG_SLOP_PX) return 'close';
  return dy >= Math.min(CLOSE_MAX_PX, Math.max(1, height) * CLOSE_SHARE) ? 'close' : 'back';
}

/** An upward pull past rest gives a little and stops (the iOS rubber band), never a gap under it. */
export function sheetOffset(dy: number): number {
  return dy >= 0 ? dy : -Math.min(24, Math.sqrt(-dy) * 2);
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** The open sheet's own close: slides it out, then runs `then` (the caller's close). */
const DismissCtx = createContext<((then?: () => void) => void) | null>(null);

/**
 * A close button inside a sheet's body ("Not now", "Done") that should slide the sheet out like
 * the ✕ does. Outside a sheet it just runs the handler.
 */
export function usePhoneSheetDismiss(): (then?: () => void) => void {
  const ctx = useContext(DismissCtx);
  return useCallback((then?: () => void) => { if (ctx) ctx(then); else then?.(); }, [ctx]);
}

/**
 * The one bottom sheet of the phone (Your Mac, the chat's info, the install and reorder sheets,
 * the agenda, the running agents, one agent). It behaves like an iOS sheet: it slides up from the
 * bottom, follows the finger when dragged down (from its top, or from its body once that is
 * scrolled to the top), goes on a long pull or a flick and springs back otherwise, and slides out
 * on every close (✕, the scrim, Escape, the phone's back gesture). One history entry of its own,
 * so back closes the sheet and never leaves the chat. Drawn on the body: the scrim covers the whole
 * page, title bar and tab bar too, so nothing can change under an open sheet. The caller's
 * `handle` is its top.
 */
export function PhoneSheet({ testId, label, labelledBy, className, focusKey, handle, onClose, children }: {
  testId: string;
  label?: string;
  labelledBy?: string;
  className?: string;
  /** A new value moves the focus to the close button again (a new view in the same sheet). */
  focusKey?: string;
  handle: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaving = useRef(false);
  /** The slide-out's timer: cleared if the sheet goes first, so a close never runs twice. */
  const outTimer = useRef<number | null>(null);
  useEffect(() => () => { if (outTimer.current !== null) window.clearTimeout(outTimer.current); }, []);

  /** Put the sheet `dy` below its rest; `ms` > 0 animates there. */
  const place = useCallback((dy: number, ms: number) => {
    const sheet = sheetRef.current;
    const scrim = scrimRef.current;
    if (!sheet) return;
    const h = sheet.offsetHeight || 1;
    const tr = ms > 0 ? `transform ${ms}ms ${SHEET_EASE}` : 'none';
    sheet.style.transition = tr;
    sheet.style.transform = dy === 0 ? '' : `translate3d(0, ${dy}px, 0)`;
    if (scrim) {
      scrim.style.transition = ms > 0 ? `opacity ${ms}ms ${SHEET_EASE}` : 'none';
      scrim.style.opacity = String(Math.max(0, Math.min(1, 1 - Math.max(0, dy) / h)));
    }
  }, []);

  /** Slide out, then close. A second call while it slides is ignored. */
  const dismiss = useCallback((then?: () => void) => {
    if (leaving.current) return;
    leaving.current = true;
    const finish = () => { (then ?? closeRef.current)(); };
    const sheet = sheetRef.current;
    if (!sheet || reducedMotion()) { finish(); return; }
    // The entrance must not fight the exit (a close tapped mid-slide-in).
    sheet.style.animation = 'none';
    if (scrimRef.current) scrimRef.current.style.animation = 'none';
    place(sheet.offsetHeight + 16, SHEET_OUT_MS);
    outTimer.current = window.setTimeout(finish, SHEET_OUT_MS);
  }, [place]);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  // Open: focus the close button. A new view in the same sheet starts at its top.
  useEffect(() => {
    sheetRef.current?.querySelector<HTMLElement>('.phone-agenda-close:not(.phone-job-back)')?.focus({ preventScroll: true });
    const body = sheetRef.current?.querySelector<HTMLElement>(':scope > .phone-sheet-body');
    if (body) setScrollTop(body, 0);
  }, [focusKey]);

  // Escape closes; Tab stays inside (aria-modal). The surface's own Esc yields to the layer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const sheet = sheetRef.current;
      if (e.key === 'Escape') { e.preventDefault(); dismissRef.current(); return; }
      if (e.key !== 'Tab' || !sheet) return;
      const all = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!all.length) return;
      const first = all[0];
      const last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Back closes it. Closed any other way, its entry is unwound, so no back press is wasted later.
  useEffect(() => {
    const mark = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // A tick late: an effect run twice in development must not push and unwind in a race.
    // The entry carries the state under it (the chat's own back mark, WindowChrome.tsx): a layer
    // over the sheet going lands here, and the chat must still find its mark, not read a step back.
    const pushed = setTimeout(() => window.history.pushState({ ...(window.history.state ?? {}), phoneSheet: mark }, ''), 0);
    const onPop = () => { if (window.history.state?.phoneSheet !== mark) dismissRef.current(); };
    window.addEventListener('popstate', onPop);
    return () => {
      clearTimeout(pushed);
      window.removeEventListener('popstate', onPop);
      if (window.history.state?.phoneSheet === mark) window.history.back();
    };
  }, []);

  // The drag: native listeners, so a pull can stop the page's own scroll (passive: false).
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return undefined;
    let startY = 0;
    let startX = 0;
    let lastY = 0;
    let lastT = 0;
    let vy = 0;
    /** null: not decided yet; true: the sheet follows the finger; false: this touch scrolls. */
    let dragging: boolean | null = null;
    let tracking = false;
    /** This touch has nothing to scroll: every move of it is kept from the page under the sheet. */
    let holding = false;
    /** The scroller the touch began in (its top decides whether a downward pull is a drag). */
    let scroller: HTMLElement | null = null;

    const scrollerOf = (el: EventTarget | null): HTMLElement | null => {
      let n = el instanceof HTMLElement ? el : null;
      while (n && n !== sheet) {
        if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
        n = n.parentElement;
      }
      return null;
    };
    const onStart = (e: TouchEvent) => {
      holding = false;
      if (leaving.current || e.touches.length !== 1) { tracking = false; return; }
      const t = e.touches[0];
      startY = lastY = t.clientY;
      startX = t.clientX;
      lastT = e.timeStamp || performance.now();
      vy = 0;
      dragging = null;
      tracking = true;
      const inGrip = !!(e.target instanceof Element && e.target.closest('.phone-agenda-grip'));
      scroller = inGrip ? null : scrollerOf(e.target);
    };
    const onMove = (e: TouchEvent) => {
      if (holding) { if (e.cancelable) e.preventDefault(); return; }
      if (!tracking) return;
      const t = e.touches[0];
      if (!t) return;
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;
      if (dragging === null) {
        if (Math.abs(dy) < DRAG_SLOP_PX && Math.abs(dx) < DRAG_SLOP_PX) return;
        // A sideways swipe (a segmented control, a carousel) and an upward scroll are the body's.
        const vertical = Math.abs(dy) > Math.abs(dx);
        const atTop = !scroller || scroller.scrollTop <= 0;
        dragging = vertical && dy > 0 && atTop;
        if (!dragging) {
          tracking = false;
          // An upward push with nothing to scroll would reach the page under the sheet and bounce
          // it: the sheet keeps it (a list that scrolls keeps its own bounce, `overscroll-behavior`).
          if (vertical && !scroller && e.cancelable) { e.preventDefault(); holding = true; }
          return;
        }
        sheet.style.animation = 'none';
        if (scrimRef.current) scrimRef.current.style.animation = 'none';
      }
      if (e.cancelable) e.preventDefault();
      const now = e.timeStamp || performance.now();
      const dt = Math.max(1, now - lastT);
      vy = 0.7 * ((t.clientY - lastY) / dt) + 0.3 * vy;
      lastY = t.clientY;
      lastT = now;
      place(sheetOffset(dy - DRAG_SLOP_PX), 0);
    };
    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = null;
      const dy = lastY - startY - DRAG_SLOP_PX;
      if (sheetRelease(dy, vy, sheet.offsetHeight) === 'close') {
        if (reducedMotion()) { leaving.current = true; closeRef.current(); return; }
        leaving.current = true;
        // A flick keeps its speed: the faster the finger, the shorter the slide.
        const rest = Math.max(0, sheet.offsetHeight + 16 - Math.max(0, dy));
        const ms = Math.round(Math.max(140, Math.min(SHEET_OUT_MS, vy > 0 ? rest / (vy * 1.4) : SHEET_OUT_MS)));
        place(sheet.offsetHeight + 16, ms);
        outTimer.current = window.setTimeout(() => closeRef.current(), ms);
      } else {
        place(0, 300);
      }
    };
    sheet.addEventListener('touchstart', onStart, { passive: true });
    sheet.addEventListener('touchmove', onMove, { passive: false });
    sheet.addEventListener('touchend', onEnd, { passive: true });
    sheet.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      sheet.removeEventListener('touchstart', onStart);
      sheet.removeEventListener('touchmove', onMove);
      sheet.removeEventListener('touchend', onEnd);
      sheet.removeEventListener('touchcancel', onEnd);
    };
  }, [place]);

  return createPortal(
    <DismissCtx.Provider value={dismiss}>
      <div className="phone-agenda-layer">
        <div ref={scrimRef} className="phone-agenda-backdrop" data-testid={`${testId}-backdrop`} onClick={() => dismiss()} aria-hidden />
        <div
          ref={sheetRef}
          className={`phone-agenda-sheet${className ? ` ${className}` : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          aria-labelledby={labelledBy}
          data-testid={testId}
        >
          <div className="phone-agenda-grip" data-testid={`${testId}-grip`}>
            <span className="phone-agenda-grip-bar" aria-hidden />
            {handle}
          </div>
          {/* The sheet's ONE scroller (owner 2026-12-11): it runs to the sheet's bottom edge and its
              content ends above the home bar, so no screen adds a scroller or a dead strip of its own. */}
          <div className="phone-sheet-body" data-testid={`${testId}-body`}>{children}</div>
        </div>
      </div>
    </DismissCtx.Provider>,
    document.body,
  );
}

/** The sheet's ✕: inside a sheet it slides the sheet out first, then runs `onClick`. */
export function PhoneSheetClose({ testId, label, onClick }: { testId: string; label: string; onClick: () => void }) {
  const dismiss = usePhoneSheetDismiss();
  return (
    <button type="button" className="phone-agenda-close" data-testid={testId} aria-label={label} onClick={() => dismiss(onClick)}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
        <path d="M5 5l10 10M15 5L5 15" />
      </svg>
    </button>
  );
}
