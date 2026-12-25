/**
 * Paints a live browser picture without React, without blocking the page and without keeping it.
 *
 * The owner's Browser tab stuttered on a playing video (2026-11-28: about 6 pictures a second
 * with freezes up to 3 s, Smooth on), because every frame went through React state into an
 * `<img src="data:…">`, decoded on the main thread. And the pictures piled up (2026-12-24, his
 * window held 1.9 GB): WebKit keeps every address an `<img>` was ever given, a `blob:` one
 * included. Measured over 1,200 frames: 417 MB with `data:`, 487 MB with `blob:`, 20 MB here.
 *
 * So a frame has no address at all: its bytes become a bitmap (`createImageBitmap`, off the main
 * thread), the bitmap is drawn into one canvas and closed. Latest wins: while one decodes, newer
 * frames replace the waiting one, so a slow moment drops stale pictures instead of queueing them.
 *
 * The canvas carries `data-frame` (how many pictures it drew) once it shows one; CSS hides it before.
 * `data-page` is the frame's own size, which the canvas has too unless it is shown much smaller.
 */

export interface FramePainter {
  /** A new frame's base64 JPEG. */
  paint: (data: string) => void;
  /** The canvas to draw into (null when it unmounts); a new one gets the last picture. */
  attach: (canvas: HTMLCanvasElement | null) => void;
  dispose: () => void;
}

export interface FramePainterDeps {
  decode?: (data: string) => Promise<ImageBitmap>;
}

/**
 * How much of a frame's size to draw. WebKit shrinks an `<img>` smoothly but a canvas roughly (the
 * Super's small tile had jagged text), so a frame shown well under its size is drawn at the size
 * shown, in the browser's best quality. `box`: the canvas on screen, in device pixels.
 */
export function drawScale(frame: { width: number; height: number }, box: { width: number; height: number } | null): number {
  if (!box || box.width <= 0 || box.height <= 0) return 1;
  const scale = Math.max(box.width / frame.width, box.height / frame.height);
  return scale < 0.75 ? scale : 1;
}

function jpegBytes(data: string): Uint8Array<ArrayBuffer> {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const defaultDecode = async (data: string): Promise<ImageBitmap> =>
  createImageBitmap(new Blob([jpegBytes(data)], { type: 'image/jpeg' }));

export function createFramePainter(deps: FramePainterDeps = {}): FramePainter {
  const decode = deps.decode ?? defaultDecode;
  let canvas: HTMLCanvasElement | null = null;
  /** The last frame given, for a canvas that mounts after it. */
  let last: string | null = null;
  let pending: string | null = null;
  let drawn = 0;
  let box: { width: number; height: number } | null = null;
  let sizes: ResizeObserver | null = null;
  let busy = false;
  let disposed = false;

  const draw = (bitmap: ImageBitmap): void => {
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    // Setting a size clears the canvas, so only a page that changed shape pays for it.
    // The frame's own shape, never the drawn size's rounded one: where the height follows the width,
    // a pixel of rounding would change the box, and the box would ask for another drawing, for ever.
    const shape = `${bitmap.width} / ${bitmap.height}`;
    if (canvas.style.aspectRatio !== shape) canvas.style.aspectRatio = shape;
    const scale = drawScale(bitmap, box);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    canvas.dataset.page = `${bitmap.width}x${bitmap.height}`;
    canvas.dataset.frame = String(++drawn);
  };

  const run = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      while (pending !== null && canvas && !disposed) {
        const data = pending;
        pending = null;
        let bitmap: ImageBitmap;
        try { bitmap = await decode(data); } catch { continue; } // a broken frame is skipped; the next one paints
        try { if (!disposed) draw(bitmap); } finally { bitmap.close(); }
      }
    } finally {
      busy = false;
    }
  };

  return {
    paint: (data) => {
      if (disposed) return;
      last = data;
      pending = data;
      void run();
    },
    attach: (el) => {
      if (el === canvas) return;
      sizes?.disconnect();
      sizes = null;
      box = null;
      canvas = el;
      if (!el || disposed) return;
      const again = (): void => { if (pending === null) pending = last; void run(); };
      if (typeof ResizeObserver !== 'undefined') {
        // Its size on screen, without a layout read per frame; a still picture is drawn again for it.
        sizes = new ResizeObserver((entries) => {
          const r = entries[entries.length - 1].contentRect;
          const dpr = window.devicePixelRatio || 1;
          const was = box;
          box = { width: r.width * dpr, height: r.height * dpr };
          const page = /^(\d+)x(\d+)$/.exec(el.dataset.page ?? '');
          const frame = page && { width: Number(page[1]), height: Number(page[2]) };
          if (frame && drawScale(frame, was) !== drawScale(frame, box)) again();
        });
        sizes.observe(el);
      }
      again();
    },
    dispose: () => {
      disposed = true;
      pending = null;
      last = null;
      // The canvas may outlive this painter (a chat or project switch): it must not keep showing
      // this browser's picture until the next painter's first frame (hidden while it has none).
      sizes?.disconnect();
      sizes = null;
      if (canvas) { delete canvas.dataset.frame; delete canvas.dataset.page; canvas.style.aspectRatio = ''; canvas.width = 0; canvas.height = 0; }
      canvas = null;
    },
  };
}
