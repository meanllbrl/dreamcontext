import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { SearchIcon } from '../TypeIcons';
import { PdfFindBar } from './PdfFindBar';
import { PdfPageLayer, type PdfMark } from './PdfPageLayer';
import { isFindChord } from './findInChat';
import { usePdfFind } from './usePdfFind';
import {
  clamp, layoutPages, pageAt, PDF_CSS_SCALE, pointAt, renderRatio, scrollFor, stepLevel, visiblePart, wheelFactor, zoomKeyOf,
  type PdfBox, type PdfSize,
} from './pdfLayout';
import '../../layout/ImageViewer.css';

/**
 * The app's ONE PDF reader: it draws the pages itself (pdf.js), on the phone and on the Mac.
 *
 * Why not the engine's viewer in an `<iframe>`:
 *  - iOS WebKit has none inside a frame: one flat picture at natural size (owner 2026-12-18).
 *  - The Mac's WKWebView draws the document in a frame but swallows the pinch over it: the page
 *    does not zoom and the app never hears the gesture (measured in a real WKWebView, 2026-12-23:
 *    the same pinch beside the frame reaches the app, over the frame nothing happens). So no fix
 *    of ours could reach it (owner 2026-12-23, "it cannot be zoomed").
 *
 * What it does:
 *  - pages stack in one native scroll; the first shows as soon as its bytes arrive (ranged loading);
 *    on the phone a page fits the width, on the Mac it opens at 100% or the width, the smaller;
 *  - a pinch zooms the PAGES around the fingers or the pointer, never the app: while it moves the
 *    column is scaled on the GPU, at its end it is laid out at the new width, sharp;
 *  - the Mac also has Cmd/Ctrl + wheel, Cmd + / - / 0, a bar with - 100% + and find (Cmd+F), text
 *    to select and copy, and the document's links;
 *  - no double-tap zoom (owner rule: the phone never zooms on a double tap).
 *
 * Only pages near the screen hold a canvas; one far off is released. A page's canvas is capped at
 * `MAX_CANVAS_PX`; zoomed past it, the Mac draws the part on screen once more at the full ratio.
 */

/** The phone's numbers, and the Mac's (`foot`: room under the last page for the bar). */
const TOUCH = { pad: 8, gap: 8, foot: 0 };
const DESK = { pad: 16, gap: 12, foot: 48 };
const MAX_ZOOM = 5;
const MAX_CANVAS_PX = 6_000_000;
/** Extra page drawn around the visible part of a deep zoom, so a small scroll stays sharp. */
const DETAIL_MARGIN = 160;
/** Cmd/Ctrl + wheel has no end event: this long after its last step the zoom is laid out. */
const WHEEL_SETTLE_MS = 140;

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsPromise: Promise<PdfJs> | null = null;
/** pdf.js and its worker, fetched the first time a PDF opens (never in the main bundle). The legacy
 *  build: the modern one needs an engine newer than the WebKit of a Mac one or two systems back. */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
    return lib;
  }).catch((err) => { pdfjsPromise = null; throw err; });
  return pdfjsPromise;
}

/** What pdf.js reads on demand: scanned pictures' decoders, CJK maps, the standard fonts
 *  (vite.config.ts copies them beside the build). */
const PDFJS_ASSETS = import.meta.env?.DEV ? '/node_modules/pdfjs-dist/' : '/pdfjs-assets/';

export function PdfPages({ src, label, onError, touch, full = false }: {
  src: string; label: string; onError: (message: string) => void;
  /** A touch phone: fingers only, no bar. Off: the Mac or a desktop browser. */
  touch: boolean;
  /** The reader has the window: its keys work wherever the focus is. */
  full?: boolean;
}) {
  const { pad, gap, foot } = touch ? TOUCH : DESK;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  /** Each page's size in PDF points; until a page is read it borrows the first page's. */
  const [sizes, setSizes] = useState<PdfSize[]>([]);
  const [clientW, setClientW] = useState(0);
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

  // The width of a page at zoom 1: the phone's full width; on the Mac never past 100%.
  const naturalW = sizes.length ? sizes[0].w * PDF_CSS_SCALE : 0;
  const room = Math.max(0, clientW - pad * 2);
  const fitW = touch || !naturalW ? room : Math.min(room, naturalW);
  const minZoom = touch ? 1 : Math.min(1, fitW ? (naturalW * 0.25) / fitW : 1);
  const maxZoom = touch || !fitW ? MAX_ZOOM : Math.max(MAX_ZOOM, (naturalW * MAX_ZOOM) / fitW);
  const pageW = fitW * zoom;
  /** The pages' places at a zoom, from what is on screen now. */
  const layoutAt = useCallback(
    (z: number) => layoutPages(sizes, fitW * z, clientW, pad, gap, foot),
    [sizes, fitW, clientW, pad, gap, foot],
  );

  // Open the document; read page 1 first so it draws at once, then the others' sizes.
  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    void loadPdfJs().then(async (pdfjs) => {
      if (cancelled) return;
      const loading = pdfjs.getDocument({
        url: src, disableAutoFetch: true, rangeChunkSize: 256 * 1024,
        cMapUrl: `${PDFJS_ASSETS}cmaps/`, cMapPacked: true, standardFontDataUrl: `${PDFJS_ASSETS}standard_fonts/`, wasmUrl: `${PDFJS_ASSETS}wasm/`,
      });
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

  // The room there is, for the width a page takes at zoom 1.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setClientW(el.clientWidth);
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

  const settleRef = useRef(() => {});
  const hidePill = useRef<number | undefined>(undefined);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column) return;
    let page = sizes.length ? pageAt(layoutAt(zoomRef.current), el.scrollTop + el.clientHeight / 2) + 1 : 1;
    // At the very end the last page is the current one, however short it is.
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) page = column.children.length;
    setCurrent(page);
    setPillOn(true);
    window.clearTimeout(hidePill.current);
    hidePill.current = window.setTimeout(() => setPillOn(false), 1200);
    if (!touch) settleRef.current();
  }, [layoutAt, sizes.length, touch]);
  useEffect(() => () => window.clearTimeout(hidePill.current), []);

  /** Zoom to `next`, putting the content point (contentX, contentY) at (screenX, screenY), both
   *  scroller-relative (the content point measured at the current zoom). */
  const commitZoom = useCallback((next: number, contentX: number, contentY: number, screenX: number, screenY: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const from = zoomRef.current;
    const to = clamp(next, minZoom, maxZoom);
    const same = Math.abs(to - from) < 1e-3;
    const point = pointAt(layoutAt(from), contentX, contentY);
    const at = scrollFor(layoutAt(same ? from : to), point, screenX, screenY, el.clientWidth, el.clientHeight);
    if (same) {
      // Same zoom (a pinch that ended where it began, or past a limit): only the pan applies.
      el.scrollLeft = at.left;
      el.scrollTop = at.top;
      return;
    }
    anchor.current = at;
    setZoom(to);
  }, [layoutAt, minZoom, maxZoom]);

  // Pinch. The fingers are read as touches on the scroller: a pointer stream is cancelled by the
  // native scroll. The non-passive touchmove is there from the start (WebKit decides a touch
  // sequence's passivity when it begins, so one added mid-gesture could not stop the scroll); it
  // returns at once for one finger, and the drawing runs in pdf.js's short slices, so a scroll
  // never waits long on it.
  useEffect(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!touch || !el || !column) return undefined;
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
      pinch.k = clamp(s.d / pinch.d0, minZoom / zoomRef.current * 0.6, maxZoom / zoomRef.current * 1.15);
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
  }, [commitZoom, touch, minZoom, maxZoom]);

  // ── The Mac: the trackpad's pinch (WebKit's gesture events), Cmd/Ctrl + wheel, the keys ────
  const live = useRef<{ k: number; x: number; y: number; sx: number; sy: number } | null>(null);
  /** The zoom while it moves: the column scaled so the point stays put and the pages sit where the
   *  laid-out ones will, so nothing jumps when the gesture ends. */
  const moveLive = useCallback((k: number, clientX: number, clientY: number) => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column || !sizes.length) return;
    if (!live.current) {
      const r = el.getBoundingClientRect();
      // Inside a card drawn scaled (a board, a stage tile) a screen pixel is not one of ours.
      const scale = el.offsetWidth ? r.width / el.offsetWidth || 1 : 1;
      const sx = (clientX - r.left) / scale;
      const sy = (clientY - r.top) / scale;
      live.current = { k: 1, sx, sy, x: el.scrollLeft + sx, y: el.scrollTop + sy };
      column.style.transformOrigin = '0 0';
      column.setAttribute('data-pinching', 'true');
    }
    const l = live.current;
    l.k = clamp(k, minZoom / zoomRef.current, maxZoom / zoomRef.current);
    const before = layoutAt(zoomRef.current);
    const after = layoutAt(zoomRef.current * l.k);
    const p = pointAt(before, l.x, l.y);
    const to = scrollFor(after, p, l.sx, l.sy, el.clientWidth, el.clientHeight);
    const tx = (after.left + pad - to.left) - (before.left + pad * l.k - el.scrollLeft);
    const ty = (after.tops[p.page] - to.top) - (before.tops[p.page] * l.k - el.scrollTop);
    column.style.transform = `translate(${tx}px, ${ty}px) scale(${l.k})`;
  }, [layoutAt, maxZoom, minZoom, pad, sizes.length]);
  const endLive = useCallback(() => {
    const l = live.current;
    const column = columnRef.current;
    live.current = null;
    if (!l || !column) return;
    column.style.transform = '';
    column.style.transformOrigin = '';
    column.removeAttribute('data-pinching');
    commitZoom(zoomRef.current * l.k, l.x, l.y, l.sx, l.sy);
  }, [commitZoom]);
  const liveFns = useRef({ moveLive, endLive });
  liveFns.current = { moveLive, endLive };

  useEffect(() => {
    const el = scrollRef.current;
    if (touch || !el) return undefined;
    let gesturing = false;
    let quietUntil = 0;
    let settle: number | undefined;
    const flush = () => { window.clearTimeout(settle); settle = undefined; liveFns.current.endLive(); };
    const onGesture = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (e.type === 'gesturestart') { flush(); gesturing = true; return; }
      if (e.type === 'gestureend') { gesturing = false; quietUntil = performance.now() + 60; flush(); return; }
      if (gesturing && typeof g.scale === 'number' && g.scale > 0) liveFns.current.moveLive(g.scale, g.clientX ?? 0, g.clientY ?? 0);
    };
    const onWheel = (e: WheelEvent) => {
      // The reader scrolls itself: the board or the stage a card sits on must not move with it.
      e.stopPropagation();
      // WebKit sends the same pinch as wheel events too: it was counted once already.
      if (gesturing || (performance.now() < quietUntil && (e.ctrlKey || e.metaKey))) { e.preventDefault(); return; }
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      liveFns.current.moveLive((live.current?.k ?? 1) * wheelFactor(e.deltaY), e.clientX, e.clientY);
      window.clearTimeout(settle);
      settle = window.setTimeout(flush, WHEEL_SETTLE_MS);
    };
    // A drag here selects text; it is never the card's grab or the zoomed card's pan.
    const onDown = (e: PointerEvent) => e.stopPropagation();
    const gestures = ['gesturestart', 'gesturechange', 'gestureend'];
    for (const t of gestures) el.addEventListener(t, onGesture, { passive: false });
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onDown);
    return () => {
      window.clearTimeout(settle);
      for (const t of gestures) el.removeEventListener(t, onGesture);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onDown);
    };
  }, [touch]);

  /** 1 = the document's own size (what the bar reads as 100%). */
  const level = naturalW ? pageW / naturalW : 1;
  const zoomTo = useCallback((nextLevel: number | null) => {
    const el = scrollRef.current;
    if (!el || !fitW || !naturalW) return;
    const next = nextLevel === null ? 1 : (nextLevel * naturalW) / fitW;
    const cx = el.clientWidth / 2;
    const cy = el.clientHeight / 2;
    commitZoom(next, el.scrollLeft + cx, el.scrollTop + cy, cx, cy);
  }, [commitZoom, fitW, naturalW]);

  /** Brings a page (and a place on it, `fy` down) near the top of the view. */
  const goTo = useCallback((page: number, fy = 0) => {
    const el = scrollRef.current;
    if (!el) return;
    const l = layoutAt(zoomRef.current);
    if (l.tops[page] === undefined) return;
    el.scrollTop = scrollFor(l, { page, fx: 0, fy }, 0, fy ? el.clientHeight / 3 : pad, el.clientWidth, el.clientHeight).top;
  }, [layoutAt, pad]);

  const [findOpen, setFindOpen] = useState(0);
  const find = usePdfFind(doc, findOpen > 0, current - 1);
  const { allText, loadAll } = find;
  // The match being shown: its page first, then (once its text is drawn) the word itself.
  const shown = find.at >= 0 ? find.matches[find.at] : null;
  useEffect(() => {
    const el = scrollRef.current;
    if (!shown || !el) return;
    const l = layoutAt(zoomRef.current);
    const top = l.tops[shown.page] - el.scrollTop;
    if (top + l.heights[shown.page] < 0 || top > el.clientHeight) goTo(shown.page);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const showMark = useCallback((mark: HTMLElement) => {
    const el = scrollRef.current;
    if (!el) return;
    const m = mark.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (m.top < r.top + 40 || m.bottom > r.bottom - 72) el.scrollTop += m.top - r.top - r.height / 3;
    if (m.left < r.left || m.right > r.right) el.scrollLeft += m.left - r.left - r.width / 3;
  }, []);

  // Cmd + / - / 0, Cmd+F, Cmd+A. Full window: always. In a card: the pointer over it, or the focus in it.
  const over = useRef(false);
  const copyAll = useRef(false);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const root = rootRef.current;
    if (!root) return;
    const active = document.activeElement;
    const inside = !!active && root.contains(active);
    const typing = !!active?.closest('input, textarea, [contenteditable="true"]');
    if (!full && !inside && !(over.current && !typing)) return;
    const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    const zoomKey = zoomKeyOf(e);
    if (zoomKey) { take(); zoomTo(zoomKey === 'reset' ? null : stepLevel(level, zoomKey === 'in' ? 1 : -1)); return; }
    if (isFindChord(e)) { take(); setFindOpen((n) => n + 1); return; }
    if (e.key === 'Escape' && findOpen) { take(); setFindOpen(0); scrollRef.current?.focus({ preventScroll: true }); return; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a' && !typing && columnRef.current) {
      take();
      window.getSelection()?.selectAllChildren(columnRef.current);
      copyAll.current = true;
      void loadAll();
    }
  };
  useEffect(() => {
    if (touch) return undefined;
    const onKey = (e: KeyboardEvent) => keys.current(e);
    // Select all, then copy: the whole document, though only the pages near the screen are drawn.
    const onCopy = (e: ClipboardEvent) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !columnRef.current?.contains(sel.anchorNode)) return;
      // On a board, Excalidraw would answer this copy with its own shapes.
      e.stopPropagation();
      if (!copyAll.current) return;
      e.preventDefault();
      const text = allText();
      if (text !== null) { e.clipboardData?.setData('text/plain', text); return; }
      // Copied before every page was read: the clipboard waits for the rest, never a part of it.
      const whole = loadAll().then(() => {
        const all = allText();
        if (all === null) throw new Error('closed before it was read');
        return new Blob([all], { type: 'text/plain' });
      });
      void navigator.clipboard?.write([new ClipboardItem({ 'text/plain': whole })]).catch(() => { /* refused: the clipboard keeps what it had */ });
    };
    const onDown = () => { copyAll.current = false; };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('copy', onCopy, true);
    window.addEventListener('mousedown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('copy', onCopy, true);
      window.removeEventListener('mousedown', onDown, true);
    };
  }, [touch, allText, loadAll]);
  // Space, the arrows and Page Down scroll the document from the start.
  useEffect(() => { if (full && !touch) scrollRef.current?.focus({ preventScroll: true }); }, [full, touch]);

  // Where the view rests, for the sharp part of a deep zoom.
  const [rest, setRest] = useState(0);
  const restTimer = useRef<number | undefined>(undefined);
  const settleView = useCallback(() => {
    window.clearTimeout(restTimer.current);
    restTimer.current = window.setTimeout(() => setRest((n) => n + 1), 120);
  }, []);
  settleRef.current = settleView;
  useEffect(() => () => window.clearTimeout(restTimer.current), []);

  const total = sizes.length;
  const loading = !doc || fitW === 0;
  return (
    <div
      ref={rootRef}
      className="pdf-pages"
      data-testid="pdf-pages"
      data-desk={touch ? undefined : 'true'}
      data-full={full || undefined}
      onPointerEnter={() => { over.current = true; }}
      onPointerLeave={() => { over.current = false; }}
      // In a card, a plain key typed here (Space, an arrow, a letter in find) is the reader's, not
      // a shortcut of the board or the stage around it.
      onKeyDown={touch || full ? undefined : (e) => { if (e.key !== 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation(); }}
    >
      <div
        ref={scrollRef}
        className="pdf-pages-scroll"
        data-pinch-owner="true"
        data-zoomed={zoom > 1 + 1e-3 || undefined}
        tabIndex={touch ? undefined : 0}
        onScroll={onScroll}
        role="document"
        aria-label={label}
        aria-busy={loading || undefined}
      >
        <div ref={columnRef} className="pdf-pages-column" style={{ width: pageW + pad * 2, padding: pad, paddingBottom: pad + foot, gap }}>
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
              desk={touch ? undefined : { scroller: scrollRef, rest, marks: find.byPage.get(i), activeMark: shown?.page === i ? shown.index : -1, onMark: showMark, onPage: goTo }}
            />
          ))}
        </div>
      </div>
      {touch && total > 1 && (
        <div className="pdf-pages-pill" data-on={pillOn || undefined} aria-live="polite">{current} / {total}</div>
      )}
      {!touch && !loading && (
        <div className="pdf-bar" role="toolbar" aria-label="PDF" data-open={findOpen ? 'true' : undefined}>
          {findOpen > 0 && <PdfFindBar focusSignal={findOpen} find={find} onClose={() => { setFindOpen(0); scrollRef.current?.focus({ preventScroll: true }); }} />}
          <div className="pdf-bar-row">
            <span className="pdf-bar-page" aria-live="polite">{current} / {total}</span>
            <span className="image-viewer-toolbar-divider" aria-hidden="true" />
            <button type="button" className="viewer-tool" onClick={() => zoomTo(stepLevel(level, -1))} disabled={zoom <= minZoom + 1e-3} aria-label="Zoom out" title="Zoom out (⌘−)"><Glyph d="M6 12h12" /></button>
            <button type="button" className="viewer-tool viewer-tool--level" onClick={() => zoomTo(null)} aria-label={`Zoom ${Math.round(level * 100)}%, reset`} title="Reset zoom (⌘0)">{Math.round(level * 100)}%</button>
            <button type="button" className="viewer-tool" onClick={() => zoomTo(stepLevel(level, 1))} disabled={zoom >= maxZoom - 1e-3} aria-label="Zoom in" title="Zoom in (⌘+)"><Glyph d="M6 12h12M12 6v12" /></button>
            <span className="image-viewer-toolbar-divider" aria-hidden="true" />
            <button type="button" className="viewer-tool" onClick={() => setFindOpen((n) => (n ? 0 : 1))} aria-pressed={findOpen > 0} aria-label="Find" title="Find (⌘F)"><SearchIcon size={16} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A − or + drawn in the picture viewer's hand (24 grid, 1.75 stroke). */
function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true" focusable="false"><path d={d} /></svg>
  );
}

interface DeskPage {
  scroller: RefObject<HTMLDivElement | null>;
  /** Bumped when the scroll comes to rest. */
  rest: number;
  marks?: PdfMark[];
  activeMark: number;
  onMark: (mark: HTMLElement) => void;
  onPage: (page: number, fy?: number) => void;
}

function PdfPage({ doc, index, width, height, draw, desk }: { doc: PDFDocumentProxy; index: number; width: number; height: number; draw: boolean; desk?: DeskPage }) {
  const pageRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLCanvasElement | null>(null);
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
        const ratio = renderRatio(width, height, window.devicePixelRatio || 1, MAX_CANVAS_PX);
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

  // Zoomed past the canvas cap (the Mac): the part on screen, drawn once more at the full ratio.
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const deep = !!desk && draw && drawn && renderRatio(width, height, dpr, MAX_CANVAS_PX) < dpr;
  const covered = useRef<(PdfBox & { at: number }) | null>(null);
  const scroller = desk?.scroller;
  const rest = desk?.rest ?? 0;
  useEffect(() => {
    const canvas = detailRef.current;
    const el = pageRef.current;
    const view = scroller?.current;
    if (!canvas) return undefined;
    const drop = () => { release(canvas); covered.current = null; };
    if (!deep || !el || !view) { drop(); return undefined; }
    // Laid-out places, not screen rectangles: a card drawn scaled reports those scaled.
    const pageBox = { x: el.offsetLeft - view.scrollLeft, y: el.offsetTop - view.scrollTop, w: width, h: height };
    const seen = { x: 0, y: 0, w: view.clientWidth, h: view.clientHeight };
    const need = visiblePart(pageBox, seen, 0);
    if (!need) { drop(); return undefined; }
    const c = covered.current;
    if (c && c.at === width && c.x <= need.x && c.y <= need.y && c.x + c.w >= need.x + need.w && c.y + c.h >= need.y + need.h) return undefined;
    const part = visiblePart(pageBox, seen, DETAIL_MARGIN) ?? need;
    let cancelled = false;
    let task: RenderTask | null = null;
    let off: HTMLCanvasElement | null = null;
    let held: PDFPageProxy | null = null;
    void doc.getPage(index + 1).then((page) => {
      if (cancelled) return undefined;
      held = page;
      const scale = (width / page.getViewport({ scale: 1 }).width) * dpr;
      off = document.createElement('canvas');
      off.width = Math.ceil(part.w * dpr);
      off.height = Math.ceil(part.h * dpr);
      task = page.render({ canvas: off, viewport: page.getViewport({ scale, offsetX: -part.x * dpr, offsetY: -part.y * dpr }) });
      return task.promise.then(() => {
        if (cancelled || !off) return;
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext('2d')?.drawImage(off, 0, 0);
        const pct = (n: number, of: number) => `${(n / of) * 100}%`;
        Object.assign(canvas.style, { left: pct(part.x, width), top: pct(part.y, height), width: pct(off.width / dpr, width), height: pct(off.height / dpr, height) });
        covered.current = { ...part, at: width };
      });
    }).catch(() => { /* cancelled: the page's own canvas stays */ }).finally(() => {
      release(off);
      off = null;
      held?.cleanup(); // as after the page's own draw: its decoded pictures must not pile up
    });
    return () => { cancelled = true; task?.cancel(); };
  }, [deep, doc, index, width, height, dpr, scroller, rest]);

  return (
    <div ref={pageRef} className="pdf-page" data-page={index} data-drawn={drawn || undefined} style={{ width, height }}>
      <canvas ref={canvasRef} className="pdf-page-canvas" aria-hidden />
      {desk && (
        <>
          <canvas ref={detailRef} className="pdf-page-detail" width={0} height={0} aria-hidden />
          <PdfPageLayer doc={doc} index={index} width={width} near={draw} marks={desk.marks} activeMark={desk.activeMark} onMark={desk.onMark} onPage={desk.onPage} />
        </>
      )}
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
