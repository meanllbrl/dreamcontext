import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { locateMatches, MAX_MATCHES, type TextMatch } from './findInChat';
import type { PdfMark } from './PdfPageLayer';

/** A match in the document: its page, and which of that page's matches it is. */
export interface PdfMatch { page: number; index: number }

export interface PdfFind {
  query: string;
  setQuery: (q: string) => void;
  matches: PdfMatch[];
  /** The one shown, or -1. */
  at: number;
  step: (dir: 1 | -1) => void;
  /** Still reading pages: a count is not final, an empty one is not "No results". */
  busy: boolean;
  byPage: Map<number, PdfMark[]>;
  loadAll: () => Promise<void>;
  /** The whole document's text once every page is read, else null. */
  allText: () => string | null;
}

interface PageText { items: string[]; text: string }

/** A page's words as the text layer draws them (one string per item, so an offset is a DOM place);
 *  a line's end counts as a space, so a phrase broken over two lines is still found. */
export function pageText(items: readonly { str?: string; hasEOL?: boolean }[]): PageText {
  const drawn = items.filter((i): i is { str: string; hasEOL?: boolean } => typeof i.str === 'string');
  return {
    items: drawn.map((i) => (i.hasEOL ? `${i.str} ` : i.str)),
    text: drawn.map((i) => (i.hasEOL ? `${i.str}\n` : i.str)).join(''),
  };
}

/** Find in a PDF, over ALL its pages: the ones far off have no text on screen, so their text is
 *  read from the document. */
export function usePdfFind(doc: PDFDocumentProxy | null, open: boolean, currentPage: number): PdfFind {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Map<number, TextMatch[]>>(new Map());
  const [at, setAt] = useState(-1);
  const [busy, setBusy] = useState(false);
  const texts = useRef<{ doc: PDFDocumentProxy | null; pages: Map<number, PageText> }>({ doc: null, pages: new Map() });
  const pageRef = useRef(currentPage);
  pageRef.current = currentPage;

  const read = useCallback(async (page: number): Promise<PageText> => {
    if (!doc) return { items: [], text: '' };
    if (texts.current.doc !== doc) texts.current = { doc, pages: new Map() };
    const { pages } = texts.current;
    const have = pages.get(page);
    if (have) return have;
    const content = await (await doc.getPage(page + 1)).getTextContent();
    const made = pageText(content.items as TextItem[]);
    pages.set(page, made);
    return made;
  }, [doc]);

  const matches = useMemo(() => [...hits.entries()].sort((a, b) => a[0] - b[0])
    .flatMap(([page, list]) => list.map((_, index) => ({ page, index }))), [hits]);

  useEffect(() => {
    setHits(new Map());
    setAt(-1);
    if (!doc || !open || !query.trim()) { setBusy(false); return undefined; }
    let cancelled = false;
    setBusy(true);
    const timer = window.setTimeout(async () => {
      const found = new Map<number, TextMatch[]>();
      const from = pageRef.current;
      let count = 0;
      for (let page = 0; page < doc.numPages && count < MAX_MATCHES; page++) {
        const { items } = await read(page).catch(() => ({ items: [] as string[] }));
        if (cancelled) return;
        const list = locateMatches(items, query, MAX_MATCHES - count);
        if (!list.length) continue;
        count += list.length;
        found.set(page, list);
      }
      setHits(found);
      setBusy(false);
      // The first one from the page being read on; none after it: the document's first.
      const flat = [...found.entries()].flatMap(([page, list]) => list.map(() => page));
      setAt(flat.length ? Math.max(0, flat.findIndex((p) => p >= from)) : -1);
    }, 150);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [doc, open, query, read]);

  const total = matches.length;
  const step = useCallback((dir: 1 | -1) => setAt((i) => (total ? (i + dir + total) % total : -1)), [total]);
  const loadAll = useCallback(async () => { for (let i = 0; doc && i < doc.numPages; i++) await read(i).catch(() => null); }, [doc, read]);
  const allText = useCallback(() => {
    const { pages } = texts.current;
    if (!doc || texts.current.doc !== doc || pages.size < doc.numPages) return null;
    return Array.from({ length: doc.numPages }, (_, i) => pages.get(i)?.text ?? '').join('\n\n');
  }, [doc]);

  return { query, setQuery, matches, at, step, busy, byPage: hits, loadAll, allText };
}
