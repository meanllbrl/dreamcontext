/**
 * Paints the panel browser's live picture without React and without blocking the page.
 *
 * The owner's Browser tab stuttered on a playing video (2026-11-28: about 6 pictures a second
 * with freezes up to 3 s, Smooth on). Every frame (a base64 JPEG) went into React state, so the
 * whole PanelBrowser re-rendered, and then into `<img src="data:…">`, which WebKit parses and
 * decodes on the main thread: at 30 frames a second that is most of the page's time, and his
 * clicks waited behind it.
 *
 * Here a frame is decoded OFF the main thread (`fetch` of the data URL to a Blob, then
 * `Image.decode()`), and only a decoded picture is swapped into the `<img>`. Latest wins: while
 * one decodes, newer frames replace the waiting one, so a slow moment drops stale pictures
 * instead of queueing them up.
 */

export interface FramePainter {
  /** A new frame's base64 JPEG. */
  paint: (data: string) => void;
  /** The `<img>` to draw into (null when it unmounts); it gets the last picture at once. */
  attach: (img: HTMLImageElement | null) => void;
  dispose: () => void;
}

export interface FramePainterDeps {
  toBlob?: (data: string) => Promise<Blob>;
  decode?: (url: string) => Promise<void>;
  createUrl?: (blob: Blob) => string;
  revokeUrl?: (url: string) => void;
}

async function defaultToBlob(data: string): Promise<Blob> {
  try {
    return await (await fetch(`data:image/jpeg;base64,${data}`)).blob();
  } catch {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/jpeg' });
  }
}

async function defaultDecode(url: string): Promise<void> {
  const probe = new Image();
  probe.src = url;
  await probe.decode();
}

export function createFramePainter(deps: FramePainterDeps = {}): FramePainter {
  const toBlob = deps.toBlob ?? defaultToBlob;
  const decode = deps.decode ?? defaultDecode;
  const createUrl = deps.createUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeUrl = deps.revokeUrl ?? ((u: string) => URL.revokeObjectURL(u));
  let img: HTMLImageElement | null = null;
  let shown: string | null = null;
  let pending: string | null = null;
  let busy = false;
  let disposed = false;

  const run = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      while (pending !== null && !disposed) {
        const data = pending;
        pending = null;
        let url: string | null = null;
        try {
          url = createUrl(await toBlob(data));
          await decode(url);
        } catch {
          if (url) revokeUrl(url);
          continue; // a broken frame is skipped; the next one paints
        }
        if (disposed) { revokeUrl(url); break; }
        const old = shown;
        shown = url;
        if (img) img.src = url;
        if (old) revokeUrl(old);
      }
    } finally {
      busy = false;
    }
  };

  return {
    paint: (data) => {
      if (disposed) return;
      pending = data;
      void run();
    },
    attach: (el) => {
      img = el;
      if (el && shown && el.src !== shown) el.src = shown;
    },
    dispose: () => {
      disposed = true;
      pending = null;
      // The <img> may outlive this painter (a chat or project switch): it must not keep showing
      // this browser's picture until the next painter's first frame (hidden while it has no src).
      if (img && shown && img.src === shown) img.removeAttribute('src');
      img = null;
      if (shown) revokeUrl(shown);
      shown = null;
    },
  };
}
