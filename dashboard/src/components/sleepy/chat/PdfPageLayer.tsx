import { memo, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { openExternalUrl } from '../../../lib/desktop';
import type { TextMatch } from './findInChat';

export type PdfMark = TextMatch;

interface LinkBox { left: number; top: number; width: number; height: number; url?: string; dest?: unknown }
interface Rect { left: number; top: number; width: number; height: number; mark: number }

/**
 * What lies over a drawn page on the Mac: its words (transparent, there to select and copy), its
 * links, and the find marks. Everything is sized from `--total-scale-factor` or in percent, so a
 * zoom moves it with no work. Built once a page comes near and then kept: it is only text, and
 * taking it away would tear a selection that runs over several pages.
 */
export const PdfPageLayer = memo(function PdfPageLayer({ doc, index, width, near, marks, activeMark, onMark, onPage }: {
  doc: PDFDocumentProxy;
  index: number;
  width: number;
  near: boolean;
  marks?: PdfMark[];
  activeMark: number;
  onMark: (mark: HTMLElement) => void;
  onPage: (page: number, fy?: number) => void;
}) {
  const textRef = useRef<HTMLDivElement | null>(null);
  const divs = useRef<HTMLElement[]>([]);
  const [wanted, setWanted] = useState(near);
  const [baseW, setBaseW] = useState(0);
  const [ready, setReady] = useState(false);
  const [links, setLinks] = useState<LinkBox[]>([]);
  const [rects, setRects] = useState<Rect[]>([]);
  useEffect(() => { if (near) setWanted(true); }, [near]);

  useEffect(() => {
    const host = textRef.current;
    if (!wanted || !host) return undefined;
    let cancelled = false;
    let layer: { cancel: () => void } | null = null;
    void Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), doc.getPage(index + 1)]).then(async ([pdfjs, page]) => {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      if (cancelled) return;
      setBaseW(viewport.width);
      host.replaceChildren();
      const text = new pdfjs.TextLayer({ textContentSource: content, container: host, viewport });
      layer = text;
      await text.render();
      if (cancelled) return;
      divs.current = text.textDivs;
      // A drag past the last word selects to there, not the whole page (pdf.js's own trick).
      const end = document.createElement('div');
      end.className = 'pdf-text-end';
      host.append(end);
      setReady(true);
      const notes = await page.getAnnotations() as { subtype?: string; rect?: number[]; url?: string; dest?: unknown }[];
      if (cancelled) return;
      setLinks(notes.filter((a) => a.subtype === 'Link' && a.rect && (a.url || a.dest)).map((a) => {
        const [ax, ay, bx, by] = a.rect as number[];
        const [x1, y1] = viewport.convertToViewportPoint(ax, ay) as number[];
        const [x2, y2] = viewport.convertToViewportPoint(bx, by) as number[];
        return {
          left: Math.min(x1, x2) / viewport.width, top: Math.min(y1, y2) / viewport.height,
          width: Math.abs(x2 - x1) / viewport.width, height: Math.abs(y2 - y1) / viewport.height, url: a.url, dest: a.dest,
        };
      }));
    }).catch(() => { /* no text (a scan, a broken page): the picture is still there */ });
    return () => { cancelled = true; layer?.cancel(); };
  }, [doc, index, wanted]);

  // The marks, measured from the words themselves, in shares of the page: they hold at any zoom.
  useEffect(() => {
    const host = textRef.current;
    if (!ready || !host || !marks?.length) { setRects([]); return; }
    const box = host.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const out: Rect[] = [];
    marks.forEach((m, mark) => {
      const from = divs.current[m.start[0]]?.firstChild;
      const to = divs.current[m.end[0]]?.firstChild;
      if (!from || !to) return;
      const range = document.createRange();
      range.setStart(from, Math.min(m.start[1], from.textContent?.length ?? 0));
      range.setEnd(to, Math.min(m.end[1], to.textContent?.length ?? 0));
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1) continue;
        out.push({ mark, left: (r.left - box.left) / box.width, top: (r.top - box.top) / box.height, width: r.width / box.width, height: r.height / box.height });
      }
    });
    setRects(out);
  }, [marks, ready]);

  const activeRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => { if (activeMark >= 0 && activeRef.current) onMark(activeRef.current); }, [activeMark, rects, onMark]);

  const follow = (e: MouseEvent, l: LinkBox) => {
    e.preventDefault();
    if (l.url) { void openExternalUrl(l.url); return; }
    void (async () => {
      const dest = typeof l.dest === 'string' ? await doc.getDestination(l.dest) : l.dest as unknown[];
      const ref = dest?.[0];
      if (ref === undefined || ref === null) return;
      const page = typeof ref === 'number' ? ref : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      onPage(page);
    })().catch(() => { /* a link to nowhere */ });
  };

  // In the capture phase: the reader stops the press on its way up, so the card under it is not grabbed.
  const onDown = () => {
    const host = textRef.current;
    host?.setAttribute('data-selecting', 'true');
    window.addEventListener('pointerup', () => host?.removeAttribute('data-selecting'), { once: true });
  };

  const pct = (r: { left: number; top: number; width: number; height: number }) => ({ left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` });
  const first = rects.findIndex((r) => r.mark === activeMark);
  return (
    <div className="pdf-page-layer" style={{ ['--total-scale-factor' as string]: baseW ? width / baseW : 1 }}>
      {rects.map((r, i) => (
        <span key={i} ref={i === first ? activeRef : undefined} className="pdf-mark" data-active={r.mark === activeMark || undefined} style={pct(r)} aria-hidden="true" />
      ))}
      <div ref={textRef} className="pdf-text" onPointerDownCapture={onDown} />
      {links.map((l, i) => (
        <a key={i} className="pdf-link" href={l.url ?? '#'} title={l.url} aria-label={l.url ?? 'Go to page'} draggable={false} style={pct(l)} onClick={(e) => follow(e, l)} />
      ))}
    </div>
  );
});
