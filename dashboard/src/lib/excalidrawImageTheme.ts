/**
 * A picture on a board keeps its own pixels in dark mode, in every engine.
 *
 * WHY this exists: `@excalidraw/excalidraw` 0.18 draws dark mode by putting a CSS filter,
 * `invert(93%) hue-rotate(180deg)`, on the whole canvas. To keep a picture from being
 * inverted with everything else, it pre-inverts each raster image while drawing it, by setting
 * `context.filter = "invert(100%) hue-rotate(180deg) saturate(1.25)"` on the 2D context.
 * WebKit — the desktop app's engine — has no `CanvasRenderingContext2D.filter`: the assignment
 * is a silent no-op, so every screenshot on a board came out inverted in dark mode (a dark
 * UI shot turned light, a light one turned dark) while Chromium looked fine (2026-10-30).
 *
 * Fix, only in an engine without `context.filter`: own that one filter value. When Excalidraw
 * sets its image pre-inversion filter, the picture is drawn from a COPY of its source whose
 * pixels were rewritten once to counter the canvas's dark-mode CSS filter (see the limit below), in
 * plain JS. The map is per channel and linear, so compensating the source and then scaling it
 * shows the same pixels as scaling and then compensating. An engine that has `context.filter`
 * (Chromium) keeps Excalidraw's own GPU path untouched: it is already right to the eye and far
 * cheaper.
 *
 * WHY the source and not the drawn pixels (2026-11-12, measured in WKWebView, dark mode): the
 * first version rewrote the pixels just painted, which are the picture's cached element bitmap.
 * Excalidraw rebuilds that bitmap at every zoom settle at element size × zoom × screen density,
 * up to 16.7 MP, so between 200 % and 800 % each settle read, rewrote and wrote back up to
 * 16.7 MP on the main thread: a 250-320 ms freeze per pinch on a picture. The copy costs the
 * source's size once (a preview, or a full picture while it is held) and then nothing per zoom.
 *
 * The limit, and WHY the map is linear (2026-11-26, owner: a calendar screenshot lost every
 * pale fill in dark mode): the canvas filter can only output 7 %–93 % of each channel. The first
 * versions solved for the EXACT original and clamped what fell outside, so every channel above
 * 93 % (237) landed on the same value: white, cream cards, a tinted "today" column and pale
 * green events all became one grey, and a UI screenshot keeps most of its fills in exactly that
 * band. No compensation can show those values, so the map is now injective instead: the picture
 * is pre-inverted with the plain `invert(100%) hue-rotate(180deg)` (hue-rotate 180° is its own
 * inverse), and the canvas's invert(93%) then shows `7 % + 86 % × original` per channel. Every
 * colour of the picture stays distinct and keeps its hue, at 86 % contrast; white shows as
 * #ededed and black as #121212, exactly the canvas's own white and black. Only a very saturated
 * colour whose hue-rotated value leaves 0..255 is clamped (the same limit Chromium's
 * GPU path has). Transparent pixels stay transparent: a picture's own see-through corners and
 * backgrounds show the board behind them, as in light. Every other filter value, and every
 * other canvas in the app, is passed through untouched.
 */

/** The value Excalidraw 0.18 assigns before drawing a raster image in dark mode. */
export const EXCALIDRAW_IMAGE_FILTER = 'invert(100%) hue-rotate(180deg) saturate(1.25)';

/**
 * `hue-rotate(180deg)` as the Filter Effects spec defines it (cos = -1, sin = 0). It equals
 * 2·L - I, L the luminance projection, so it is its own inverse.
 */
const HUE_ROTATE_180: readonly (readonly number[])[] = [
  [0.213 - 0.787, 0.715 + 0.715, 0.072 + 0.072],
  [0.213 + 0.213, 0.715 - 0.285, 0.072 + 0.072],
  [0.213 + 0.213, 0.715 + 0.715, 0.072 - 0.928],
];

/**
 * Rewrite RGBA pixels in place so the dark-mode canvas filter shows every colour of the picture
 * distinct and in its own hue: p = 255 - hueRotate180(o). The canvas's `invert(93%)
 * hue-rotate(180deg)` then shows 7 % + 86 % × o per channel (see the header: never an exact
 * inverse that clamps the pale band into one grey).
 */
export function compensateForDarkCanvas(data: Uint8ClampedArray): void {
  const [h0, h1, h2] = HUE_ROTATE_180;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // Uint8ClampedArray rounds and clamps on write.
    data[i] = 255 - (h0[0] * r + h0[1] * g + h0[2] * b);
    data[i + 1] = 255 - (h1[0] * r + h1[1] * g + h1[2] * b);
    data[i + 2] = 255 - (h2[0] * r + h2[1] * g + h2[2] * b);
  }
}

interface CtxState { on: boolean; stack: boolean[] }
type Ctx = CanvasRenderingContext2D;
type Draw = (...args: unknown[]) => void;

const INSTALLED = Symbol.for('dreamcontext.excalidrawImageTheme');

/** The pixel size of an image source, or null when it has none yet (an unloaded image). */
export function sourceSize(src: { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }): { w: number; h: number } | null {
  const w = src.naturalWidth || src.width || 0;
  const h = src.naturalHeight || src.height || 0;
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * Make a dark-compensated copy of `src` at its own pixel size, drawn with the engine's own
 * `drawImage` (never a patched one, so no picture swaps in a smaller copy). Null when it cannot
 * be read back: a cross-origin picture taints the canvas.
 */
export type CompensatedCopyMaker = (src: object, rawDraw: Draw) => CanvasImageSource | null;

const canvasCopy: CompensatedCopyMaker = (src, rawDraw) => {
  const size = sourceSize(src as never);
  if (!size || typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  try {
    rawDraw.call(ctx, src, 0, 0);
    const img = ctx.getImageData(0, 0, size.w, size.h);
    compensateForDarkCanvas(img.data);
    ctx.putImageData(img, 0, 0);
    return canvas;
  } catch {
    return null;
  }
};

/**
 * Patch a 2D-context prototype (the real one in the app, a stand-in in tests) when its engine
 * has no `filter`. Idempotent; a no-op where `filter` exists. Only the exact
 * EXCALIDRAW_IMAGE_FILTER value changes behaviour.
 */
export function installImageThemeShim(
  proto: Ctx = globalThis.CanvasRenderingContext2D?.prototype,
  makeCopy: CompensatedCopyMaker = canvasCopy,
): void {
  if (!proto || (proto as unknown as Record<symbol, boolean>)[INSTALLED]) return;
  if (Object.getOwnPropertyDescriptor(proto, 'filter')?.set) return; // the engine does it itself
  (proto as unknown as Record<symbol, boolean>)[INSTALLED] = true;

  const states = new WeakMap<Ctx, CtxState>();
  const stateOf = (ctx: Ctx): CtxState => {
    let s = states.get(ctx);
    if (!s) { s = { on: false, stack: [] }; states.set(ctx, s); }
    return s;
  };
  // Without a native accessor a plain assignment only ever made an expando on the instance;
  // `plain` keeps any other value readable back the same way.
  const plain = new WeakMap<Ctx, string>();

  Object.defineProperty(proto, 'filter', {
    configurable: true,
    enumerable: true,
    get(this: Ctx) {
      return stateOf(this).on ? EXCALIDRAW_IMAGE_FILTER : (plain.get(this) ?? 'none');
    },
    set(this: Ctx, value: string) {
      const s = stateOf(this);
      s.on = value === EXCALIDRAW_IMAGE_FILTER;
      plain.set(this, s.on ? 'none' : value);
    },
  });

  const save = proto.save;
  const restore = proto.restore;
  proto.save = function (this: Ctx) {
    const s = stateOf(this);
    s.stack.push(s.on);
    return save.call(this);
  };
  proto.restore = function (this: Ctx) {
    const s = stateOf(this);
    if (s.stack.length) s.on = s.stack.pop()!;
    return restore.call(this);
  };

  // One copy per source object, let go with it: a full picture the sharpener releases takes its
  // copy along. `null` = it could not be made (tainted), so it is never tried again.
  const copies = new WeakMap<object, CanvasImageSource | null>();
  const drawImage = proto.drawImage as Draw;
  proto.drawImage = function (this: Ctx, ...args: unknown[]) {
    if (!stateOf(this).on) { drawImage.apply(this, args); return; }
    const src = args[0] as object;
    let copy = copies.get(src);
    if (copy === undefined) {
      copy = sourceSize(src as never) ? makeCopy(src, drawImage) : null;
      // An unloaded image has no size yet: ask again on its next draw rather than remember a miss.
      if (copy || sourceSize(src as never)) copies.set(src, copy);
    }
    // The copy has the source's own pixel size, so every call shape (3, 5 or 9 arguments, a
    // source rect included) means the same pixels on it.
    if (copy) { drawImage.apply(this, [copy, ...args.slice(1)]); return; }
    drawImage.apply(this, args); // a tainted picture is left as drawn rather than break the board
  } as Ctx['drawImage'];
}
