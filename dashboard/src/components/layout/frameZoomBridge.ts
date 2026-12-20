/**
 * The page viewer's zoom bridge (FrameViewer, 2026-10-22): while the owner clicks INSIDE a page
 * shown full screen ("Click" mode), its wheel and its trackpad pinch land in the page's own
 * document, out of the viewer's reach. This script, run in the sandboxed page, posts them to the
 * parent so the viewer still scrolls and zooms; it stops the page itself zooming on ctrl+wheel.
 * Esc pressed inside the page (its focus is in the page after a click) closes the viewer too.
 * A ctrl+wheel the page already took (the kit's dc-graph zooms itself) is not posted: the card
 * and the drawing would zoom together.
 * Two fingers on a touch screen are posted as the same gesture (the phone viewer zooms a report
 * by them, owner 2026-12-16). A double click is posted as well: a card zoomed in place (the Super stage's ZoomPane) fits on it.
 * So are cmd/ctrl + `+`, `-` and `0` pressed inside the page (focus sits in it after a click):
 * the host zooms, zooms out and fits, as a browser's own keys do, and the page does not see them.
 *
 * One message goes the other way (owner 2026-11-26, "zoomed in, it no longer scrolls"): a card
 * zoomed in place takes the wheel itself to pan, and the pan its edges refuse comes in as a scroll
 * (`SCROLL_MESSAGE_KEY`, in the page's px, at a point in it). The page scrolls the innermost box
 * under that point that can still move that way, else the document. Only the parent window is
 * heard, and the numbers are clamped; all it can do is scroll the page.
 *
 * The page's own scripts can read this script and post the same messages, so the parent trusts
 * none of it beyond "a zoom or a scroll was asked": it accepts only messages from that frame's
 * own window (`event.source`), of the shapes below, with finite numbers it clamps itself.
 */
export const ZOOM_MESSAGE_KEY = '__dreamFrameZoom';
/** The host's scroll into the page: `{ [SCROLL_MESSAGE_KEY]: { dx, dy, x, y } }`. */
export const SCROLL_MESSAGE_KEY = '__dreamFrameScroll';
/** The most one scroll message moves the page, per axis (a wheel event is far below it). */
export const MAX_SCROLL_STEP = 4000;

export const ZOOM_BRIDGE = `(function () {
  function post(m) { parent.postMessage({ ${ZOOM_MESSAGE_KEY}: m }, '*'); }
  function fin(v, lim) { return typeof v === 'number' && isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0; }
  function room(el, dx, dy) {
    var s = getComputedStyle(el);
    var y = dy && /(auto|scroll|overlay)/.test(s.overflowY) && (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0);
    var x = dx && /(auto|scroll|overlay)/.test(s.overflowX) && (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0);
    return !!(x || y);
  }
  window.addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || typeof e.data !== 'object') return;
    var d = e.data.${SCROLL_MESSAGE_KEY};
    if (!d || typeof d !== 'object') return;
    var dx = fin(d.dx, ${MAX_SCROLL_STEP}), dy = fin(d.dy, ${MAX_SCROLL_STEP});
    if (!dx && !dy) return;
    var el = document.elementFromPoint(fin(d.x, 100000), fin(d.y, 100000));
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (room(el, dx, dy)) { el.scrollBy(dx, dy); return; }
    }
    window.scrollBy(dx, dy);
  });
  window.addEventListener('wheel', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey) e.preventDefault();
    post({ kind: 'wheel', dx: e.deltaX, dy: e.deltaY, ctrl: !!(e.ctrlKey || e.metaKey), x: e.clientX, y: e.clientY });
  }, { passive: false });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') post({ kind: 'escape' });
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.defaultPrevented) {
      var k = e.key === '=' || e.key === '+' ? 'in' : e.key === '-' || e.key === '_' ? 'out' : e.key === '0' ? 'fit' : null;
      if (k) { e.preventDefault(); post({ kind: 'key', key: k }); }
    }
  });
  window.addEventListener('dblclick', function (e) {
    post({ kind: 'dblclick', x: e.clientX, y: e.clientY });
  });
  // Two fingers on a touch screen where the engine has no gesture events (WebKit has them and keeps
  // posting them as before). Posted as 'touchpinch', measured in SCREEN px (screenX/Y), which a host
  // zooming this frame never changes: the scale is the fingers' own. Its start carries the midpoint
  // in this frame's px; each change carries the midpoint's screen offset from that start. Only the
  // phone viewer reads it. Passive: the page's own one-finger scroll never waits on it.
  var pinch = null;
  if (!('ongesturestart' in window)) {
  function two(e) {
    var a = e.touches[0], b = e.touches[1];
    return { d: Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY), sx: (a.screenX + b.screenX) / 2, sy: (a.screenY + b.screenY) / 2,
      x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  }
  window.addEventListener('touchstart', function (e) {
    if (e.touches.length !== 2) return;
    var t = two(e);
    if (!(t.d > 0)) return;
    pinch = t;
    post({ kind: 'touchpinch', phase: 'start', scale: 1, x: t.x, y: t.y });
  }, { passive: true });
  window.addEventListener('touchmove', function (e) {
    if (pinch === null || e.touches.length !== 2) return;
    var t = two(e);
    post({ kind: 'touchpinch', phase: 'change', scale: t.d / pinch.d, x: t.sx - pinch.sx, y: t.sy - pinch.sy });
  }, { passive: true });
  function lift(e) {
    if (pinch === null || e.touches.length >= 2) return;
    pinch = null;
    post({ kind: 'touchpinch', phase: 'end', scale: 1, x: 0, y: 0 });
  }
  window.addEventListener('touchend', lift, { passive: true });
  window.addEventListener('touchcancel', lift, { passive: true });
  }
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (t) {
    window.addEventListener(t, function (e) {
      e.preventDefault();
      post({ kind: 'gesture', phase: t.slice(7), scale: e.scale, x: e.clientX, y: e.clientY });
    });
  });
})();`;

export type ZoomMessage =
  | { kind: 'escape' }
  | { kind: 'key'; key: 'in' | 'out' | 'fit' }
  | { kind: 'dblclick'; x: number; y: number }
  | { kind: 'wheel'; dx: number; dy: number; ctrl: boolean; x: number; y: number }
  | { kind: 'gesture' | 'touchpinch'; phase: 'start' | 'change' | 'end'; scale: number; x: number; y: number };

const BIG = 100_000;
const num = (v: unknown, lo: number, hi: number): number | null =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);

/** A bridge message, or null for anything else (an unknown shape, a non-finite number). */
export function readZoomMessage(data: unknown): ZoomMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = (data as Record<string, unknown>)[ZOOM_MESSAGE_KEY];
  if (!m || typeof m !== 'object') return null;
  const r = m as Record<string, unknown>;
  if (r.kind === 'escape') return { kind: 'escape' };
  if (r.kind === 'key') return r.key === 'in' || r.key === 'out' || r.key === 'fit' ? { kind: 'key', key: r.key } : null;
  const x = num(r.x, -BIG, BIG);
  const y = num(r.y, -BIG, BIG);
  if (x === null || y === null) return null;
  if (r.kind === 'dblclick') return { kind: 'dblclick', x, y };
  if (r.kind === 'wheel') {
    const dx = num(r.dx, -BIG, BIG);
    const dy = num(r.dy, -BIG, BIG);
    if (dx === null || dy === null || typeof r.ctrl !== 'boolean') return null;
    return { kind: 'wheel', dx, dy, ctrl: r.ctrl, x, y };
  }
  if ((r.kind === 'gesture' || r.kind === 'touchpinch') && (r.phase === 'start' || r.phase === 'change' || r.phase === 'end')) {
    // A pinch's own scale: 1/10 to 10 times where it started.
    const scale = num(r.scale, 0.1, 10);
    if (scale === null || scale <= 0) return null;
    return { kind: r.kind, phase: r.phase, scale, x, y };
  }
  return null;
}

/** The host's scroll into a bridged page: page px to scroll by, at a point in the page. */
export function scrollMessage(dx: number, dy: number, x: number, y: number): Record<string, { dx: number; dy: number; x: number; y: number }> {
  return { [SCROLL_MESSAGE_KEY]: { dx, dy, x, y } };
}
