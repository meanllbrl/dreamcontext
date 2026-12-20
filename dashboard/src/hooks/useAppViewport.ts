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
export const KEYBOARD_CLOSE_EASE = 'cubic-bezier(0.35, 0, 0.35, 1)';
const KB_CLOSE_ANIM = 'kb-close';

/**
 * THE CLOSE IS A MOVE, NOT A RESIZE PER FRAME (owner 2026-12-19 23:02, ScreenRecording: "açılış
 * mükemmel, kapanış takılıyor"). The close used to grow `--app-h` on <html> every frame for 220 ms.
 * A custom property on the root restyles the whole page, every frame resized the window and the
 * chat list (its observer re-pinned the scroll each time), and on his iPhone each such frame took
 * ~130 ms: the composer stood still while the keys left, then came down in six visible steps over
 * ~0.8 s with the list jumping under it. The open never had this: it writes the box ONCE.
 * So the close does the same: the box is written once, at its keyboard-down size, and what that
 * moved (the composer here, the chat list in ChatPane) is drawn back where it was and slides into
 * its new place by `transform`, which the compositor runs off the main thread.
 *
 * `glideFrom(el, dy)`: `el` has just been laid out `dy` px lower than it was painted; it is shown
 * where it was, then slides home. The inline transform holds that first pose even if the first
 * paint is late; the animation overrides it, and it is cleared once the animation is running.
 */
export function glideFrom(el: HTMLElement, dy: number): void {
  if (Math.abs(dy) < 1 || typeof el.animate !== 'function') return;
  // Reduced motion: everything lands in its new place at once, the composer and the rows alike.
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const from = `translateY(${Math.round(-dy)}px)`;
  el.style.transform = from;
  const a = el.animate([{ transform: from }, { transform: 'none' }], { duration: KEYBOARD_CLOSE_MS, easing: KEYBOARD_CLOSE_EASE });
  a.id = KB_CLOSE_ANIM;
  requestAnimationFrame(() => { if (el.style.transform === from) el.style.transform = ''; });
}
/** The keyboard came back mid-close: every close slide stops where the layout already is. */
function stopCloseGlides(): void {
  const all = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
  for (const a of all) if (a.id === KB_CLOSE_ANIM) a.cancel();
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
    // The field losing the focus is the slide's start: there the window takes its keyboard-down box
    // in ONE write (as the open does), what moved slides home by transform (`glideFrom`, 2026-12-19),
    // and the box is held until the viewport agrees.
    let closing: { until: number } | null = null;
    let holdTimer = 0;
    let flagTimer = 0;
    /** `settled`: the viewport agreed. The flag then stays a moment longer: `data-keyboard` drops
     *  in a React commit after this frame, and the composer's gap must not be 0 for a frame between. */
    const endClose = (settled = false) => {
      if (!closing) return;
      window.clearTimeout(holdTimer);
      closing = null;
      window.clearTimeout(flagTimer);
      if (settled) flagTimer = window.setTimeout(() => { if (!closing) delete flags.dataset.kbClosing; }, 300);
      else { stopCloseGlides(); delete flags.dataset.kbClosing; }
    };
    const write = () => {
      raf = 0;
      if (closing) {
        // A viewport still saying "keyboard up" is its late report: the keyboard-down box stands
        // until it agrees (an early write would lift the window back over the sliding keys).
        const stillUp = readKeyboard(window).up;
        if (stillUp && performance.now() < closing.until) return;
        // Settled down: the flag outlives data-keyboard. Still up (it came back): drop it now.
        endClose(!stillUp);
      }
      shown = measure(false);
      put(shown);
    };
    const onFocusOut = (e: FocusEvent) => {
      // Focus moving to another field keeps the keyboard; only a real close glides.
      if (!typesText(e.target) || typesText(e.relatedTarget) || !shown || !readKeyboard(window).up) return;
      endClose();
      const to = measure(true);
      if (Math.abs(to.h - shown.h) < 1 && Math.abs(to.top - shown.top) < 1) return;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      // Where each visible composer card is painted now, read before the one write moves it.
      const cards = reduced ? [] : Array.from(document.querySelectorAll<HTMLElement>('.chat-cmp-card'))
        .filter((c) => c.getClientRects().length > 0);
      const before = cards.map((c) => c.getBoundingClientRect().top);
      flags.dataset.kbClosing = '';
      shown = to;
      put(to);
      closing = { until: performance.now() + 1200 };
      cards.forEach((c, i) => glideFrom(c, c.getBoundingClientRect().top - before[i]));
      // A viewport that never reports the close (no event comes) is read again once the hold ends.
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(schedule, 1250);
    };
    // Back in a field before the keyboard was gone: the viewport's own numbers again.
    const onFocusIn = (e: FocusEvent) => {
      if (!typesText(e.target)) return;
      if (closing) { endClose(); schedule(); }
      // The keyboard is coming back: a close slide still running (the viewport agreed early) stops.
      stopCloseGlides();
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
