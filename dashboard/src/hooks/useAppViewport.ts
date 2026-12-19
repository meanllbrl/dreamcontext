import { useLayoutEffect } from 'react';
import { keyboardOrientation, keyboardShown, readKeyboard } from './useKeyboardUp';

/**
 * The phone app's box, MEASURED instead of guessed in CSS (owner, 2026-12-06: "üst taraf blurlu
 * alt taraf sığmıyor", "klavye açılınca composer ile klavye arasında gereksiz bir boşluk var").
 *
 * The root cause of both: the window's height came from a CSS guess (`100vh` on an iOS Home
 * Screen app). Which guess is right depends on how the app was ADDED: under the old
 * `black-translucent` status bar iOS reports the viewport short by the top safe area (and `vh` is
 * right), under `default` `vh` is taller than the screen by that same strip, so the tab bar and
 * the composer hung 62 px below the glass. And with the keyboard up nothing in CSS follows the
 * visual viewport, so the composer floated above the keyboard by whatever iOS panned.
 *
 * So the window now writes three numbers on `<html>` on every visual-viewport change:
 *   `--app-h`      the visible height: above the keyboard when it is up; otherwise the layout
 *                  height, plus the top safe area iOS left out (never past the screen);
 *   `--app-top`    where the visible area starts (iOS pans the page when the keyboard opens);
 *   `--app-bottom` how far the visible area's bottom sits above the layout viewport's (negative
 *                  in the short-viewport case). Kept for reading only: no layer is pinned by
 *                  it. Every fixed full-screen layer is `top: --app-top; height: --app-h`
 *                  (ProjectTabs.css), since `innerHeight` lags the keyboard on a Home Screen app
 *                  and a layer pinned by its bottom ran under the keyboard (Threads, 2026-12-15).
 *
 * THE DOCUMENT NEVER SCROLLS (owner, 2026-12-07 23:18, klavye.mp4: "klavye sorunu devam ediyor";
 * on a tap in the composer the whole window slid up past the top of the screen and left a black
 * page above the keyboard). When the keyboard comes up iOS does TWO things: it shrinks the visual
 * viewport, and it scrolls the DOCUMENT by up to the keyboard's height to reveal the field, even
 * though nothing in this app scrolls at the document level. The box above followed only the
 * first, and while the keyboard is up iOS places `position: fixed` against the scrolled document,
 * so the window landed `scrollY` px above the visible area. The window is always the visible
 * area and the composer already sits on the keyboard, so there is nothing for that scroll to
 * reveal: it is undone the moment it happens (`window.scrollTo(0, 0)`), and the box is computed
 * against an unscrolled document, where `visualViewport.offsetTop` is the whole pan.
 */
export interface AppBox { h: number; top: number; bottom: number }

/** The box, pure. `screenH` is the screen's height in the current orientation (0: unknown). */
export function appBox(input: {
  innerH: number;
  vvH: number;
  vvTop: number;
  safeTop: number;
  screenH: number;
  standalone: boolean;
  /** The height the keyboard is measured against (`readKeyboard`): the tallest layout height this
   *  orientation has had, since iOS may shrink `innerH` with the keyboard too. Default `innerH`. */
  keyboardBase?: number;
  /** How far the visible area really reaches below what the visual viewport reports while the
   *  keyboard is up (`keyboardGapOf`): the strip above iOS 26's floating form bar. Default 0. */
  keyboardGap?: number;
}): AppBox {
  const { innerH, vvH, vvTop, safeTop, screenH, standalone } = input;
  if (keyboardShown(Math.max(innerH, input.keyboardBase ?? 0), vvH)) {
    const top = Math.max(0, vvTop);
    const h = vvH + Math.max(0, input.keyboardGap ?? 0);
    return { h, top, bottom: innerH - (top + h) };
  }
  // No keyboard: the layout viewport, plus the top strip a Home Screen app may be reported short by.
  let h = innerH;
  if (standalone && safeTop > 0) h = screenH > 0 ? Math.min(screenH, innerH + safeTop) : innerH + safeTop;
  return { h, top: 0, bottom: innerH - h };
}

/**
 * THE GAP ABOVE THE KEYBOARD (owner 2026-12-12, phone-1797081203986: "2 boşluğu görebilirsin
 * klavye ile şey arasında"). On iOS 26 a Home Screen app's keyboard carries a floating form bar
 * (the ^ v and check pill), and the visual viewport ends 10 pt ABOVE that pill, not on it:
 * measured in the iOS 26.5 Simulator, the strip between paints the page's background, so a window
 * cut at the viewport's bottom left a bare band under the composer and then the pill. The pill
 * itself is the system's and a page cannot remove it, so the window reaches down over the band
 * and the composer sits on the pill. Earlier iOS, Safari's own tab and every other browser: 0.
 */
export const IOS26_FORM_BAR_GAP = 10;
export function keyboardGapOf(ua: string, standalone: boolean): number {
  if (!standalone || !/iPhone|iPad|iPod/.test(ua)) return 0;
  const v = /Version\/(\d+)/.exec(ua);
  return v && Number(v[1]) >= 26 ? IOS26_FORM_BAR_GAP : 0;
}

/** How much taller the window's box is once the keyboard is gone (pure). `appH`: the box as it is
 *  drawn now (`--app-h`, mid-glide too); 0 with no keyboard, or where no box is kept (a computer). */
export function boxShrinkOf(appH: number, innerH: number, keyboardBase: number): number {
  if (!(appH > 0)) return 0;
  return Math.max(0, Math.round(Math.max(innerH, keyboardBase) - appH));
}
/** The keyboard's bite out of the window right now: what a list's height gets back when it closes.
 *  Reads the inline `--app-h` this hook writes and two window numbers, no layout. */
export function keyboardShrink(win: Window = window): number {
  const appH = parseFloat(win.document.documentElement.style.getPropertyValue('--app-h'));
  return boxShrinkOf(appH, win.innerHeight, readKeyboard(win).base);
}

/** Undo a scroll of the document (iOS's reveal scroll, see the header). Answers whether it moved. */
export function undoPageScroll(win: Pick<Window, 'scrollX' | 'scrollY' | 'scrollTo'>): boolean {
  if (win.scrollY === 0 && win.scrollX === 0) return false;
  win.scrollTo(0, 0);
  return true;
}

/** How long the window takes to follow the keyboard down, and its curve (iOS's keyboard: a gentle
 *  start, then most of the way, then a soft landing). Measured on the owner's iPhone (iOS 26,
 *  2026-12-12 16:12 recording): the keys vanish in one frame and the form bar slides down in about
 *  170-200 ms; at 280 ms the composer trailed the bar and a blank band showed under it. */
export const KEYBOARD_CLOSE_MS = 220;
/** A cubic-bezier(x1, y1, x2, y2) easing as a function of time (0..1), solved by bisection. */
export function bezierEase(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let lo = 0; let hi = 1; let s = t;
    for (let i = 0; i < 24; i++) { s = (lo + hi) / 2; if (at(x1, x2, s) < t) lo = s; else hi = s; }
    return at(y1, y2, s);
  };
}
const keyboardCurve = bezierEase(0.35, 0, 0.35, 1);

/** The send commit can consume an entire animation before its first paint.
 * Start at that paint, and do not skip a large part of the slide on a busy frame. */
export function keyboardProgress(elapsed: number, delta: number): number {
  return Math.min(KEYBOARD_CLOSE_MS, elapsed + Math.max(0, Math.min(delta, 1000 / 30)));
}

/** A text field the keyboard is up for. */
function typesText(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(el.type);
}

function readSafeTop(): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)';
  document.body.appendChild(probe);
  const v = parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return v;
}

/** Keep `--app-h`, `--app-top` and `--app-bottom` on `<html>` while `enabled` (the phone). */
export function useAppViewport(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const root = document.documentElement;
    // The closing flag sits on <body>, beside `data-phone-glass`, so the phone CSS reading it stays
    // under that scope (phone-glass-scope.test.ts).
    const flags = document.body;
    const vv = window.visualViewport;
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const keyboardGap = keyboardGapOf(navigator.userAgent, standalone);
    let safeTop = readSafeTop();
    let raf = 0;
    const measure = (keyboardDown: boolean): AppBox => {
      const kb = readKeyboard(window);
      const innerH = keyboardDown ? Math.max(window.innerHeight, kb.base) : window.innerHeight;
      const landscape = keyboardOrientation(window) === 'landscape';
      const sw = window.screen?.width ?? 0;
      const sh = window.screen?.height ?? 0;
      return appBox({
        innerH,
        vvH: keyboardDown ? innerH : vv?.height ?? innerH,
        vvTop: keyboardDown ? 0 : vv?.offsetTop ?? 0,
        safeTop,
        screenH: landscape ? Math.min(sw, sh) : Math.max(sw, sh),
        standalone,
        keyboardBase: kb.base,
        keyboardGap,
      });
    };
    const put = (box: AppBox) => {
      root.style.setProperty('--app-h', `${Math.round(box.h)}px`);
      root.style.setProperty('--app-top', `${Math.round(box.top)}px`);
      root.style.setProperty('--app-bottom', `${Math.round(box.bottom)}px`);
    };
    let shown: AppBox | null = null;
    // THE KEYBOARD'S CLOSE (owner 2026-12-11, "klavye küt diye kapanıyor"): iOS slides the keyboard
    // down but reports the visual viewport's new height only once the slide is OVER, so the window
    // stood at the old height over a blank strip for the whole slide and then dropped in one frame.
    // The field losing the focus is the slide's start: from there the window glides to the
    // keyboard-down box on the keyboard's own timing, and holds it until the viewport agrees.
    let closing: { from: AppBox; to: AppBox; last?: number; elapsed: number; frame: number; until: number } | null = null;
    let holdTimer = 0;
    let flagTimer = 0;
    /** `settled`: the viewport agreed. The flag then stays a moment longer: `data-keyboard` drops
     *  in a React commit after this frame, and the composer's gap must not be 0 for a frame between. */
    const endClose = (settled = false) => {
      if (!closing) return;
      cancelAnimationFrame(closing.frame);
      window.clearTimeout(holdTimer);
      closing = null;
      window.clearTimeout(flagTimer);
      if (settled) flagTimer = window.setTimeout(() => { if (!closing) delete flags.dataset.kbClosing; }, 300);
      else delete flags.dataset.kbClosing;
    };
    const write = () => {
      raf = 0;
      if (closing) {
        const now = performance.now();
        // The glide runs to its end whatever the viewport reports meanwhile (an early report would
        // drop the window mid-slide); after it, a viewport still saying "keyboard up" is its late
        // report, and the glide's box stands until it agrees.
        if (closing.elapsed < KEYBOARD_CLOSE_MS && now < closing.until) return;
        const stillUp = readKeyboard(window).up;
        if (stillUp && now < closing.until) return;
        // Settled down: the flag outlives data-keyboard. Still up (it came back): drop it now.
        endClose(!stillUp);
      }
      shown = measure(false);
      put(shown);
    };
    const glide = (now: number) => {
      if (!closing) return;
      closing.elapsed = keyboardProgress(closing.elapsed, now - (closing.last ?? now));
      closing.last = now;
      const p = keyboardCurve(closing.elapsed / KEYBOARD_CLOSE_MS);
      const { from, to } = closing;
      const h = from.h + (to.h - from.h) * p;
      const top = from.top + (to.top - from.top) * p;
      // `--app-bottom` places a fixed layer against the layout viewport AS IT IS NOW: on a Home
      // Screen app iOS keeps it short by the keyboard until its late report, so it is read per frame.
      const box = { h, top, bottom: window.innerHeight - (top + h) };
      put(box);
      if (p < 1) closing.frame = requestAnimationFrame(glide);
      else { shown = box; schedule(); }
    };
    const onFocusOut = (e: FocusEvent) => {
      // Focus moving to another field keeps the keyboard; only a real close glides.
      if (!typesText(e.target) || typesText(e.relatedTarget) || !shown || !readKeyboard(window).up) return;
      endClose();
      const to = measure(true);
      if (Math.abs(to.h - shown.h) < 1 && Math.abs(to.top - shown.top) < 1) return;
      flags.dataset.kbClosing = '';
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      closing = { from: shown, to, elapsed: reduced ? KEYBOARD_CLOSE_MS : 0, frame: 0, until: performance.now() + 1200 };
      closing.frame = requestAnimationFrame(glide);
      // A viewport that never reports the close (no event comes) is read again once the hold ends.
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(schedule, 1250);
    };
    // Back in a field before the keyboard was gone: the viewport's own numbers again.
    const onFocusIn = (e: FocusEvent) => {
      if (!typesText(e.target)) return;
      if (closing) { endClose(); schedule(); }
      // A field again inside the flag's tail: the keyboard is coming up, its gap is 0 from now.
      window.clearTimeout(flagTimer);
      delete flags.dataset.kbClosing;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(write); };
    // iOS's reveal scroll of the document, undone at once (see the header): the window is fixed
    // to the visible area, so a scrolled document only carries it off the screen.
    const unscroll = () => { undoPageScroll(window); schedule(); };
    const onRotate = () => { safeTop = readSafeTop(); unscroll(); };
    unscroll();
    write();
    vv?.addEventListener('resize', unscroll);
    vv?.addEventListener('scroll', unscroll);
    window.addEventListener('scroll', unscroll, { passive: true });
    window.addEventListener('resize', onRotate);
    window.addEventListener('orientationchange', onRotate);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      endClose();
      window.clearTimeout(holdTimer);
      window.clearTimeout(flagTimer);
      delete flags.dataset.kbClosing;
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('focusin', onFocusIn);
      vv?.removeEventListener('resize', unscroll);
      vv?.removeEventListener('scroll', unscroll);
      window.removeEventListener('scroll', unscroll);
      window.removeEventListener('resize', onRotate);
      window.removeEventListener('orientationchange', onRotate);
      root.style.removeProperty('--app-h');
      root.style.removeProperty('--app-top');
      root.style.removeProperty('--app-bottom');
    };
  }, [enabled]);
}
