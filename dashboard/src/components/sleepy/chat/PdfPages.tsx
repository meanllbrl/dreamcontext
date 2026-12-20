import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

/**
 * The phone's own PDF reader (owner 2026-12-18, an iPhone screen recording of a report PDF).
 *
 * The root: on a touch phone the PDF went into an `<iframe>` and was left to the engine's viewer.
 * iOS WebKit has no PDF viewer inside a frame: it draws the document as one flat picture at its
 * natural size. So the page never fit the screen (cut off on the right), only the start of the
 * document could be reached, nothing showed until the whole file had downloaded (a blank grey box
 * for seconds), and a pinch over it zoomed the whole app (header and all) instead of the page.
 * Telegram, Slack and the Claude app all draw the pages themselves; so does this, on touch phones
 * only (the Mac's WKWebView and Chromium keep their real built-in viewer).
 *
 * What it does, the way those apps do:
 *  - pages fit the width and stack in one native scroll (momentum, rubber band), a small gap
 *    between them; the first page shows as soon as its bytes arrive (ranged loading, the file
 *    route serves ranges), the rest as they scroll near;
 *  - a pinch zooms the PAGES around the fingers (1x to 5x), never the app; while the fingers move
 *    the column is scaled on the GPU, on lift it is laid out at the new width (sharp text, native
 *    scroll both ways) with the point under the fingers kept where it was;
 *  - no double-tap zoom (owner rule: the phone never zooms on a double tap), as in the picture viewer;
 *  - a page number pill shows while scrolling.
 *
 * Only pages near the screen hold a canvas; one far off is released (iOS kills a tab that holds
 * too much canvas memory). A canvas is capped at `MAX_CANVAS_PX` pixels: past that a deep zoom is
 * drawn a little soft rather than not at all.
 */

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
const PAD = 8;
const MAX_CANVAS_PX = 6_000_000;

type PdfJs = typeof import('pdfjs-dist');
let pdfjsPromise: Promise<PdfJs> | null = null;
/** pdf.js and its worker, fetched the first time a phone opens a PDF (never in the main bundle). */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
    return lib;
  }).catch((err) => { pdfjsPromise = null; throw err; });
  return pdfjsPromise;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The scroll offset that keeps a content point under the same screen point after a zoom by `k`
 *  (pure, for the tests). `content` and `screen` are measured from the scroller's content origin
 *  and its visible top-left; `pad` is the column's fixed padding, which does not scale. */
export function scrollAfterZoom(content: number, screen: number, k: number, pad: number): number {
  return Math.max(0, pad + (content - pad) * k - screen);
}

/** The pixel ratio a page is drawn at: the screen's, lowered so the canvas stays under the cap. */
export function renderRatio(cssW: number, cssH: number, dpr: number, maxPx = MAX_CANVAS_PX): number {
  const area = cssW * cssH * dpr * dpr;
  return area <= maxPx ? dpr : Math.sqrt(maxPx / (cssW * cssH));
}

export function PdfPages({ src, label, onError }: { src: string; label: string; onError: (message: string) => void }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  /** Each page's size in PDF points; until a page is read it borrows the first page's. */
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [fitW, setFitW] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [near, setNear] = useState<Set<number>>(() => new Set([0]));
  const [current, setCurrent] = useState(1);
  const [pillOn, setPillOn] = useState(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  /** A zoom just committed: where to put the scroll once the column is laid out at it. */
  const anchor = useRef<{ left: number; top: number } | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Open the document; read page 1 first so it draws at once, then the others' sizes.
  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    void loadPdfJs().then(async (pdfjs) => {
      if (cancelled) return;
      const loading = pdfjs.getDocument({ url: src, disableAutoFetch: true, rangeChunkSize: 256 * 1024 });
      task = loading;
      const d = await loading.promise;
      if (cancelled) return;
      const first = await d.getPage(1);
      if (cancelled) return;
      const v = first.getViewport({ scale: 1 });
      const base = { w: v.width, h: v.height };
      setSizes(Array.from({ length: d.numPages }, () => base));
      setDoc(d);
      for (let i = 2; i <= d.numPages; i++) {
        const p = await d.getPage(i);
        if (cancelled) return;
        const pv = p.getViewport({ scale: 1 });
        if (pv.width !== base.w || pv.height !== base.h) {
          setSizes((s) => s.map((x, j) => (j === i - 1 ? { w: pv.width, h: pv.height } : x)));
        }
      }
    }).catch((err: unknown) => {
      if (cancelled) return;
      const name = (err as { name?: string } | null)?.name;
      onErrorRef.current(name === 'PasswordException' ? 'it is password protected' : 'this file couldn’t be loaded');
    });
    return () => {
      cancelled = true;
      // The loading task owns the document: destroying it closes the document and its worker.
      void task?.destroy();
    };
  }, [src]);

  // The width a page fits at zoom 1.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setFitW(Math.max(0, el.clientWidth - PAD * 2));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A committed zoom: keep the point under the fingers where it was.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollLeft = a.left;
    el.scrollTop = a.top;
  }, [zoom]);

  // Which pages are near the screen (drawn), and which one is current (the pill).
  useEffect(() => {
    const root = scrollRef.current;
    const column = columnRef.current;
    if (!root || !column || !doc || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      setNear((prev) => {
        const next = new Set(prev);
        for (const e of entries) {
          const i = Number((e.target as HTMLElement).dataset.page);
          if (e.isIntersecting) next.add(i); else next.delete(i);
        }
        return next;
      });
    }, { root, rootMargin: '100% 50% 100% 50%' });
    column.querySelectorAll('[data-page]').forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [doc, sizes.length]);

  const hidePill = useRef<number | undefined>(undefined);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column) return;
    const mid = el.scrollTop + el.clientHeight / 2;
    let page = 1;
    for (const n of Array.from(column.children) as HTMLElement[]) {
      if (n.offsetTop <= mid) page = Number(n.dataset.page) + 1; else break;
    }
    // At the very end the last page is the current one, however short it is.
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) page = column.children.length;
    setCurrent(page);
    setPillOn(true);
    window.clearTimeout(hidePill.current);
    hidePill.current = window.setTimeout(() => setPillOn(false), 1200);
  }, []);
  useEffect(() => () => window.clearTimeout(hidePill.current), []);

  /** Zoom to `next`, putting the content point (contentX, contentY) at (screenX, screenY), both
   *  scroller-relative (the content point measured at the current zoom). */
  const commitZoom = useCallback((next: number, contentX: number, contentY: number, screenX: number, screenY: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const from = zoomRef.current;
    const to = clamp(next, MIN_ZOOM, MAX_ZOOM);
    const k = to / from;
    anchor.current = {
      left: scrollAfterZoom(contentX, screenX, k, PAD),
      top: scrollAfterZoom(contentY, screenY, k, PAD),
    };
    if (Math.abs(to - from) < 1e-3) {
      // Same zoom (a pinch that ended where it began, or past a limit): only the pan applies.
      el.scrollLeft = anchor.current.left;
      el.scrollTop = anchor.current.top;
      anchor.current = null;
      return;
    }
    setZoom(to);
  }, []);

  // Pinch. The fingers are read as touches on the scroller: a pointer stream is cancelled by the
  // native scroll. The non-passive touchmove is there from the start (WebKit decides a touch
  // sequence's passivity when it begins, so one added mid-gesture could not stop the scroll); it
  // returns at once for one finger, and the drawing runs in pdf.js's short slices, so a scroll
  // never waits long on it.
  useEffect(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column) return undefined;
    let pinch: { d0: number; ox: number; oy: number; sx: number; sy: number; k: number; dx: number; dy: number } | null = null;

    const local = (t: Touch) => {
      const r = el.getBoundingClientRect();
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    };
    const span = (ts: TouchList) => {
      const a = local(ts[0]);
      const b = local(ts[1]);
      return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length < 2) return;
      e.preventDefault();
      const s = span(e.touches);
      if (!(s.d > 0)) return;
      pinch.k = clamp(s.d / pinch.d0, MIN_ZOOM / zoomRef.current * 0.6, MAX_ZOOM / zoomRef.current * 1.15);
      pinch.dx = s.x - pinch.sx;
      pinch.dy = s.y - pinch.sy;
      column.style.transform = `translate(${pinch.dx}px, ${pinch.dy}px) scale(${pinch.k})`;
    };
    const endPinch = () => {
      if (!pinch) return;
      const p = pinch;
      pinch = null;
      column.style.transform = '';
      column.style.transformOrigin = '';
      column.removeAttribute('data-pinching');
      commitZoom(zoomRef.current * p.k, p.ox, p.oy, p.sx + p.dx, p.sy + p.dy);
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 2 || pinch) return;
      const s = span(e.touches);
      pinch = { d0: s.d || 1, ox: el.scrollLeft + s.x, oy: el.scrollTop + s.y, sx: s.x, sy: s.y, k: 1, dx: 0, dy: 0 };
      column.style.transformOrigin = `${pinch.ox}px ${pinch.oy}px`;
      column.setAttribute('data-pinching', 'true');
    };
    const onEnd = (e: TouchEvent) => { if (pinch && e.touches.length < 2) endPinch(); };
    // WebKit's own gesture events: this surface zooms itself, the app never does.
    const stopGesture = (e: Event) => { if (e.cancelable) e.preventDefault(); };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', endPinch);
    el.addEventListener('gesturestart', stopGesture, { passive: false });
    el.addEventListener('gesturechange', stopGesture, { passive: false });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', endPinch);
      el.removeEventListener('gesturestart', stopGesture);
      el.removeEventListener('gesturechange', stopGesture);
    };
  }, [commitZoom]);

  const pageW = fitW * zoom;
  const total = sizes.length;
  const loading = !doc || fitW === 0;
  return (
    <div className="pdf-pages" data-testid="pdf-pages">
      <div
        ref={scrollRef}
        className="pdf-pages-scroll"
        data-pinch-owner="true"
        data-zoomed={zoom > MIN_ZOOM + 1e-3 || undefined}
        onScroll={onScroll}
        role="document"
        aria-label={label}
        aria-busy={loading || undefined}
      >
        <div ref={columnRef} className="pdf-pages-column" style={{ width: pageW + PAD * 2, padding: PAD }}>
          {loading ? (
            <div className="pdf-page pdf-page--skeleton" style={{ width: fitW || '100%', aspectRatio: '1 / 1.414' }} aria-hidden />
          ) : sizes.map((s, i) => (
            <PdfPage
              key={i}
              doc={doc}
              index={i}
              width={pageW}
              height={pageW * (s.h / s.w)}
              draw={near.has(i)}
            />
          ))}
        </div>
      </div>
      {total > 1 && (
        <div className="pdf-pages-pill" data-on={pillOn || undefined} aria-live="polite">{current} / {total}</div>
      )}
    </div>
  );
}

function PdfPage({ doc, index, width, height, draw }: { doc: PDFDocumentProxy; index: number; width: number; height: number; draw: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    if (!draw) {
      // Far off screen: give the memory back.
      canvas.width = 0;
      canvas.height = 0;
      setDrawn(false);
      return undefined;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    let off: HTMLCanvasElement | null = null;
    let held: PDFPageProxy | null = null;
    // A zoom just changed: wait a beat, so a burst of commits draws once.
    const timer = window.setTimeout(() => {
      void doc.getPage(index + 1).then((page) => {
        if (cancelled) return;
        held = page;
        const base = page.getViewport({ scale: 1 });
        const ratio = renderRatio(width, height, window.devicePixelRatio || 1);
        const viewport = page.getViewport({ scale: (width / base.width) * ratio });
        // Draw off screen, then swap: the old picture stays up while the sharper one is made.
        off = document.createElement('canvas');
        off.width = Math.floor(viewport.width);
        off.height = Math.floor(viewport.height);
        task = page.render({ canvas: off, viewport });
        return task.promise.then(() => {
          if (cancelled || !off) return;
          canvas.width = off.width;
          canvas.height = off.height;
          canvas.getContext('2d')?.drawImage(off, 0, 0);
          setDrawn(true);
        });
      }).catch(() => { /* cancelled or a broken page: it stays blank, the rest still draw */ }).finally(() => {
        release(off);
        off = null;
        // The decoded images and operator list stay in pdf.js until the page is cleaned up: a
        // scanned PDF would grow without bound as it scrolls (iOS closes a tab that holds too much).
        held?.cleanup();
      });
    }, drawnOnce(canvas) ? 120 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
      release(off);
    };
  }, [doc, index, width, height, draw]);

  return (
    <div className="pdf-page" data-page={index} data-drawn={drawn || undefined} style={{ width, height }}>
      <canvas ref={canvasRef} className="pdf-page-canvas" aria-hidden />
    </div>
  );
}

function release(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function drawnOnce(canvas: HTMLCanvasElement): boolean {
  return canvas.width > 0;
}
