/**
 * A video chip's first frame and its length (owner 2026-12-12: a video on the composer's row shows
 * its first frame with ▶ and "0:12", never the grey page icon). Drawn in the page from the bytes he
 * picked or pasted (a blob URL), or, for a path picked on the Mac, from the same-origin file route
 * the picture chips load: never another origin, so the canvas is never tainted.
 *
 * A codec the WebView cannot decode, or a load that fails or takes too long, gives no frame: the
 * chip then wears a film glyph (never the page icon). Best effort, never throws.
 */

/** How long a frame may take before the chip settles for its glyph. */
const FRAME_TIMEOUT_MS = 8000;
/** The thumbnail's side, in pixels: the chip draws it at 24 px, a sharp 3x is 72. */
const FRAME_SIDE = 96;

export interface VideoFrame {
  /** An object URL of a small JPEG of the first frame (the caller revokes it), or undefined. */
  poster?: string;
  /** Its length in ms, or undefined when it could not be read. */
  ms?: number;
}

export function drawVideoFrame(src: Blob | string): Promise<VideoFrame> {
  if (typeof document === 'undefined') return Promise.resolve({});
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const own = typeof src === 'string' ? null : safeObjectUrl(src);
    let done = false;
    let ms: number | undefined;
    const finish = (out: VideoFrame) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      try { video.load(); } catch { /* detached */ }
      if (own) { try { URL.revokeObjectURL(own); } catch { /* gone */ } }
      resolve(out);
    };
    const timer = setTimeout(() => finish(ms !== undefined ? { ms } : {}), FRAME_TIMEOUT_MS);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.crossOrigin = 'anonymous';
    video.onerror = () => finish(ms !== undefined ? { ms } : {});
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) ms = Math.round(video.duration * 1000);
      // A frame a little in (a black first frame is common); never past the middle of a short clip.
      try { video.currentTime = Math.min(0.1, (video.duration || 0.2) / 2); } catch { /* not seekable */ }
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = FRAME_SIDE;
        canvas.height = FRAME_SIDE;
        const ctx = canvas.getContext('2d');
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!ctx || !w || !h) { finish(ms !== undefined ? { ms } : {}); return; }
        // Cover: the middle square of the frame.
        const side = Math.min(w, h);
        ctx.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, FRAME_SIDE, FRAME_SIDE);
        canvas.toBlob((b) => {
          // Settled meanwhile (the time ran out): nobody would free this picture.
          if (done) return;
          const poster = b ? safeObjectUrl(b) : null;
          finish({ ...(poster ? { poster } : {}), ...(ms !== undefined ? { ms } : {}) });
        }, 'image/jpeg', 0.8);
      } catch {
        finish(ms !== undefined ? { ms } : {});
      }
    };
    video.src = own ?? (typeof src === 'string' ? src : '');
    if (!video.src) finish({});
  });
}

function safeObjectUrl(b: Blob): string | null {
  try { return URL.createObjectURL(b); } catch { return null; }
}
