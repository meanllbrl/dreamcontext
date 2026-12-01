import { INSPECT_CORE } from '../lib/super/inspect-core.js';

/**
 * Inspect on the agent's live browser (the right panel's Browser tab: the Super panel's Chrome and
 * a chat's or member's own Playwright Chrome). The owner turns Inspect on in the tab's toolbar; his
 * pointer over the picture becomes page points (PanelBrowser's `mapPoint`), and each one comes here
 * as `{ op: 'inspect', do: 'hover' | 'pick' | 'off', x, y }`.
 *
 * The page side is the web card's own (`inspect-core.ts`), run through CDP `Runtime.evaluate`: the
 * same outline and label are drawn IN the page (so the screencast shows them), and a pick is
 * described the same way. Its picture is Chrome's own screenshot of the element's box (outline
 * hidden first), so it is exactly what the owner saw. The page never receives his pointer while
 * Inspect is on (the panel sends no input then), so a pick never clicks anything.
 *
 * The expression is ours alone: the owner sends only the verb and two integers, never script.
 */

export type InspectVerb = 'hover' | 'pick' | 'off';
type Command = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;

/** The crop's longest side, CSS px times scale (the web card's capture keeps the same ceiling). */
const CROP_MAX = 1600;
/** Larger than this, a PNG becomes a JPEG; larger still, no picture (webPick's MAX_CROP_CHARS). */
const PNG_MAX_CHARS = 1_500_000;

/**
 * The expression for one verb. It installs the core once per document (a navigation drops it
 * with the page), then runs the verb. `pick` hides the outline so the screenshot that follows is
 * the element alone; `picked` then flashes it green, as the web card does.
 */
export function inspectExpression(verb: InspectVerb | 'picked', x: number, y: number): string {
  return `(function () {
  'use strict';
  var w = window;
  if (!w.__dreamInspectCdp) {
    w.__dreamInspectCdp = (function () {
${INSPECT_CORE}
      var hoverEl = null, lastPick = null;
      function at(x, y) {
        var el = document.elementFromPoint(x, y);
        return el && el !== host && el.nodeType === 1 ? el : null;
      }
      function show(on) { overlay(); host.style.display = on ? '' : 'none'; }
      return {
        hover: function (x, y) { var el = at(x, y); if (!el) return false; show(true); if (el !== hoverEl) { hoverEl = el; draw(el, false); } return true; },
        pick: function (x, y) {
          var el = at(x, y) || hoverEl;
          if (!el) return null;
          lastPick = el;
          show(false);
          var d = describe(el);
          d.scroll = { x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) };
          return d;
        },
        picked: function () {
          var el = lastPick;
          if (!el) return false;
          show(true);
          draw(el, true);
          setTimeout(function () { if (host && host.style.display !== 'none') draw(hoverEl || el, false); }, 600);
          return true;
        },
        off: function () { if (host) host.style.display = 'none'; hoverEl = null; lastPick = null; return true; }
      };
    })();
  }
  return w.__dreamInspectCdp[${JSON.stringify(verb)}](${Math.round(x)}, ${Math.round(y)});
})()`;
}

async function evaluate(command: Command, verb: InspectVerb | 'picked', x: number, y: number): Promise<unknown> {
  const r = await command('Runtime.evaluate', { expression: inspectExpression(verb, x, y), returnByValue: true, awaitPromise: false, userGesture: false, silent: true });
  const result = (r?.result ?? null) as { value?: unknown } | null;
  if (!r || r.exceptionDetails) return null;
  return result?.value ?? null;
}

interface Box { x: number; y: number; width: number; height: number }

/** The element's box clipped to the viewport, in page (document) CSS px for Page.captureScreenshot. */
export function cropClip(box: Box, viewport: { width: number; height: number }, scroll: { x: number; y: number }): { x: number; y: number; width: number; height: number; scale: number } | null {
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const right = Math.min(viewport.width || box.x + box.width, box.x + box.width);
  const bottom = Math.min(viewport.height || box.y + box.height, box.y + box.height);
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  const scale = Math.min(2, CROP_MAX / width, CROP_MAX / height);
  return { x: left + scroll.x, y: top + scroll.y, width, height, scale: Math.round(scale * 1000) / 1000 };
}

async function crop(command: Command, d: Record<string, unknown>): Promise<string | null> {
  const box = d.box as Box | undefined;
  const viewport = d.viewport as { width: number; height: number } | undefined;
  const scroll = (d.scroll as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  if (!box || !viewport) return null;
  const clip = cropClip(box, viewport, scroll);
  if (!clip) return null;
  const shot = async (format: 'png' | 'jpeg') => {
    const r = await command('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 82 } : {}), clip, captureBeyondViewport: false, fromSurface: true });
    return typeof r?.data === 'string' ? r.data : null;
  };
  const png = await shot('png');
  if (png && png.length + 22 <= PNG_MAX_CHARS) return `data:image/png;base64,${png}`;
  const jpg = await shot('jpeg');
  return jpg && jpg.length + 23 <= PNG_MAX_CHARS ? `data:image/jpeg;base64,${jpg}` : null;
}

const point = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 20000 ? Math.round(v) : null);

/**
 * One inspect request on a page reached through `command` (a mirror's allowlisted CDP call).
 * `{ status, body }` for the route: hover answers `{ ok, hit }`, pick `{ ok, pick }` (the
 * window validates the pick with `readWebPick` before it stages a chip), off `{ ok }`.
 */
export async function inspectOnPage(command: Command, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const verb = b.do;
  if (verb !== 'hover' && verb !== 'pick' && verb !== 'off') return { status: 400, body: { ok: false, error: 'invalid_args', op: 'inspect', field: 'do' } };
  if (verb === 'off') {
    await evaluate(command, 'off', 0, 0);
    return { status: 200, body: { ok: true } };
  }
  const x = point(b.x);
  const y = point(b.y);
  if (x === null || y === null) return { status: 400, body: { ok: false, error: 'invalid_args', op: 'inspect', field: x === null ? 'x' : 'y' } };
  if (verb === 'hover') {
    const hit = await evaluate(command, 'hover', x, y);
    return { status: 200, body: { ok: true, hit: hit === true } };
  }
  const d = await evaluate(command, 'pick', x, y);
  if (!d || typeof d !== 'object') return { status: 200, body: { ok: false, error: 'no_element' } };
  const desc = d as Record<string, unknown>;
  const picture = await crop(command, desc).catch(() => null);
  await evaluate(command, 'picked', x, y);
  delete desc.scroll;
  return { status: 200, body: { ok: true, pick: { ...desc, crop: picture } } };
}
