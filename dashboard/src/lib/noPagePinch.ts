// The phone never zooms the PAGE with two fingers (owner 2026-12-16, a screen recording: "yaklaştırdığım
// zaman ve yaklaştırdıktan sonra kaydırdığım zaman bir şeyler oluyor, kötü şeyler oluyor").
//
// The root: the phone's picture viewer had no zoom of its own and leaned on the browser's page
// zoom. A page zoom on iOS scales EVERY layer at once: the full-screen viewer, its glass bar and
// the chat under it. Panning that zoomed page then moves the layout viewport, the fixed viewer and
// the chat drift apart, and the chat (its composer, the scroll arrow, a toast) shows through and
// over the picture. Telegram and the Claude app never zoom their page: only a picture zooms, in its
// own viewer. So does this app now: the page refuses the pinch, and a surface that zooms on its own
// (the picture viewer, a board) says so with `data-pinch-owner` (or is an Excalidraw board) and
// gets the fingers.
//
// Touch phones only (iOS, or any coarse pointer without hover): the Mac app's trackpad pinch is
// untouched. A double tap was never a zoom (touch-action: manipulation, global.css).

/** Where two fingers are the surface's own zoom, never the page's. */
export const PINCH_OWNER_SELECTOR = '[data-pinch-owner], .excalidraw';

type Nav = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>;

/** A touch phone or tablet: iOS (iPad reports MacIntel with touch points), or a coarse pointer without hover. */
export function isTouchPhone(nav: Nav, coarse: boolean): boolean {
  return /iPhone|iPad|iPod|Android/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1) || coarse;
}

/** Whether this event's target sits inside a surface that zooms on its own. */
export function ownsPinch(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return !!el?.closest?.(PINCH_OWNER_SELECTOR);
}

export function installNoPagePinch(doc: Document = document, nav: Nav = navigator, win: Pick<Window, 'matchMedia'> | undefined = typeof window !== 'undefined' ? window : undefined): void {
  const coarse = !!win?.matchMedia?.('(hover: none) and (pointer: coarse)').matches;
  if (!isTouchPhone(nav, coarse)) return;
  // The CSS (phoneGlass.css: every element `pan-x pan-y`) already takes the pinch from the
  // browser on every engine. WebKit also fires its own gesture events: refused unless a zooming
  // surface took them. Never a non-passive touchmove on the document: that makes every scroll wait
  // for the main thread (measured stalls on the iPhone, knowledge ios-simulator-phone-verification).
  // The phone face only (body[data-phone-glass]): the desktop dashboard on an iPad keeps its zoom.
  const gesture = (e: Event) => { if (doc.body?.hasAttribute?.('data-phone-glass') && !ownsPinch(e.target)) e.preventDefault(); };
  for (const t of ['gesturestart', 'gesturechange']) doc.addEventListener(t, gesture, { passive: false });
}

/**
 * The same refusal inside every sandboxed frame (`buildSandboxSrcdoc`: chat blocks, the reader's
 * pages, Lab blocks, boards' widgets). A pinch that starts inside a frame never reaches the page's
 * CSS or listeners, so the frame refuses it itself: every element `pan-x pan-y` at zero specificity
 * (an author's own touch-action still wins) and WebKit's gesture events stopped. Nothing leaves the
 * frame. Touch devices only: the Mac's frames are untouched.
 */
export const FRAME_NO_PAGE_PINCH = `(function () {
  var n = navigator;
  var touch = /iPhone|iPad|iPod|Android/.test(n.userAgent) || (n.platform === 'MacIntel' && n.maxTouchPoints > 1)
    || !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
  if (!touch) return;
  var css = document.createElement('style');
  css.textContent = ':where(html, html *) { touch-action: pan-x pan-y; }';
  document.head.appendChild(css);
  var stop = function (e) { if (e.cancelable) e.preventDefault(); };
  document.addEventListener('gesturestart', stop, { passive: false });
  document.addEventListener('gesturechange', stop, { passive: false });
})();`;
