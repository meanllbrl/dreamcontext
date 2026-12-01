/**
 * Where on the page the agent acts, for the agent cursor on a child's browser card (plan
 * tarayici-anlasilir B).
 *
 * Playwright drives the page over its own pipe and its element `ref`s mean nothing to a second
 * CDP client, so the mirror cannot ask "where is the button it clicked". The page can say it:
 * a small listener, added by the mirror on the shown page, hears the TRUSTED `pointerdown` and
 * `input` events Playwright's clicks and typing produce (a page's own synthetic events are not
 * trusted and are ignored) and reports the point and the element's box through a CDP binding.
 *
 * It only reads: it never changes the page, never cancels an event, and never reports what was
 * typed (the card never shows typed text at all, owner 2026-11-28). `secret` marks a field that
 * is not positively plain text; nothing reads it as permission to show anything. It runs in the
 * top document only: an iframe's coordinates are not the page's.
 * The binding is internal: it is not in `MIRROR_COMMANDS`, the owner's route cannot call it.
 */

/** The page's binding name. Unusual on purpose, so a page's own globals never collide with it. */
export const POINTER_BINDING = '__dcAgentPointer';

/** What the card draws: a point and the acted element's box, in the page's CSS pixels. */
export type BrowserPointer = {
  kind: 'click' | 'type';
  x: number;
  y: number;
  /** The acted element's box (x, y, width, height), or null when the page gave none. */
  box: [number, number, number, number] | null;
  /** The page's viewport, so the card maps the point onto the picture as fractions. */
  vw: number;
  vh: number;
  /** Typing into a field not known to be plain text (a password among them): the text stays hidden. */
  secret: boolean;
};

/**
 * The listener. Runs in the page (added for new documents and evaluated on the current one);
 * a second run on the same document is a no-op. Typing reports at most every 100 ms, from the
 * caret's place at the end of the text (measured on a canvas from the field's own font).
 */
export const POINTER_SCRIPT = `(() => {
  if (window.__dcAgentPointerOn || window !== window.top) return;
  const B = window.${POINTER_BINDING};
  if (typeof B !== 'function') return;
  Object.defineProperty(window, '__dcAgentPointerOn', { value: true });
  const box = (el) => { try { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; } catch { return null; } };
  const send = (k, x, y, b, s) => { try { B(JSON.stringify({ k, x, y, b, vw: innerWidth, vh: innerHeight, s })); } catch {} };
  const PICK = 'button,a,input,textarea,select,label,summary,[role],[onclick],[tabindex]';
  addEventListener('pointerdown', (e) => {
    if (!e.isTrusted) return;
    const t = e.target && e.target.closest ? (e.target.closest(PICK) || e.target) : null;
    send('click', e.clientX, e.clientY, t ? box(t) : null, false);
  }, true);
  let last = 0;
  let canvas = null;
  // The field typed into, through an open shadow root too (the event is retargeted to its host).
  const fieldOf = (e) => (e.composedPath && e.composedPath()[0]) || e.target;
  addEventListener('input', (e) => {
    const t = fieldOf(e);
    if (!e.isTrusted || !t || !t.getBoundingClientRect) return;
    const now = Date.now();
    if (now - last < 100) return;
    last = now;
    const b = box(t);
    if (!b) return;
    // Not secret only when the field is positively a plain text one; a password, a one-time
    // code, a card field, or anything it cannot tell (a closed shadow root's host) is secret.
    const tag = t.tagName;
    const plain = (tag === 'INPUT' && t.type !== 'password') || tag === 'TEXTAREA' || t.isContentEditable === true;
    const secret = !plain || /password|one-time-code|cc-/.test(String(t.autocomplete || ''));
    let w = 0;
    try {
      const cs = getComputedStyle(t);
      canvas = canvas || document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = cs.font;
      const v = typeof t.value === 'string' ? t.value : (t.textContent || '');
      const line = v.split('\\n').pop() || '';
      w = ctx.measureText(secret ? '\\u2022'.repeat(line.length) : line).width + (parseFloat(cs.paddingLeft) || 0);
    } catch {}
    const x = b[0] + Math.max(4, Math.min(b[2] - 4, w));
    send('type', x, b[1] + b[3] / 2, b, secret);
  }, true);
})();`;

/** Bindings carry little: anything longer is not ours. */
const MAX_PAYLOAD = 1024;
/** No page is wider or taller than this many CSS pixels; a bigger number is not a real one. */
const MAX_COORD = 100_000;

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD ? v : null;
}

/**
 * The binding's payload, read strictly: the page is not trusted, so a malformed or oversized
 * one is dropped, and the numbers are bounded.
 */
export function readPointerPayload(payload: unknown): BrowserPointer | null {
  if (typeof payload !== 'string' || payload.length > MAX_PAYLOAD) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(payload) as Record<string, unknown>; } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const kind = o.k === 'click' || o.k === 'type' ? o.k : null;
  const x = num(o.x);
  const y = num(o.y);
  const vw = num(o.vw);
  const vh = num(o.vh);
  if (!kind || x === null || y === null || vw === null || vh === null || vw <= 0 || vh <= 0) return null;
  let box: BrowserPointer['box'] = null;
  if (Array.isArray(o.b) && o.b.length === 4) {
    const b = o.b.map(num);
    if (b.every((n) => n !== null) && (b[2] as number) >= 0 && (b[3] as number) >= 0) box = b as [number, number, number, number];
  }
  return { kind, x, y, box, vw, vh, secret: o.s === true };
}
