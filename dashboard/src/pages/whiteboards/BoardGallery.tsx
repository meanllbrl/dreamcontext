/**
 * "All boards": the project's boards as a picture grid (Figma file browser, Miro dashboard).
 * Recent first with a New board tile, then a section per top folder, then No folder. A card's
 * picture is the board drawn by Excalidraw's own SVG export, made only when the card scrolls
 * into view and kept per board version, shown as an <img> (no script, no link inside it).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { exportToSvg } from '@excalidraw/excalidraw';
import { useQuery } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { useApi, useVault } from '../../context/VaultContext';
import { useCreateWhiteboard, useWhiteboardGroupOrder, useWhiteboardList, type WhiteboardSummary } from '../../hooks/useWhiteboards';
import { useDataTheme } from '../../components/whiteboard/whiteboardHost';
import { LoadingSkeleton } from '../../components/common/LoadingSkeleton';
import { agoText, buildGallery, GALLERY_SORTS, type GalleryCard, type GallerySort } from './galleryLogic';
import { ChevronRightGlyph, ClockGlyph, FolderGlyph, PlusGlyph } from './boardGlyphs';
import './BoardGallery.css';

const SORT_KEY = 'dc.wbGallerySort';
const readSort = (): GallerySort => {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return (GALLERY_SORTS as readonly string[]).includes(v ?? '') ? (v as GallerySort) : 'opened';
  } catch { return 'opened'; }
};

export function BoardGallery({ recent, onOpen, explorerToggle }: {
  /** The explorer's recent boards, newest first. */
  recent: readonly string[];
  onOpen: (slug: string) => void;
  explorerToggle?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { vault } = useVault();
  const list = useWhiteboardList();
  const order = useWhiteboardGroupOrder();
  const [sort, setSort] = useState<GallerySort>(readSort);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [naming, setNaming] = useState(false);
  const view = useMemo(() => buildGallery(list.data ?? [], {
    recent, sort, groupOrder: order.data ?? [], noFolder: t('whiteboard.explorer.ungrouped'),
  }), [list.data, recent, sort, order.data, t]);
  const changeSort = (next: GallerySort) => {
    setSort(next);
    try { localStorage.setItem(SORT_KEY, next); } catch { /* private mode: this visit only */ }
  };
  const fold = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const card = (c: GalleryCard<WhiteboardSummary>, where: 'recent' | 'folder') => {
    const ago = agoText(c.board.updatedAt, locale);
    const sub = [where === 'recent' ? (c.where ?? t('whiteboard.explorer.ungrouped')) : c.where, ago].filter(Boolean).join(' · ');
    return (
      <li key={`${where}:${c.board.slug}`}>
        <button type="button" className="wbg-card" onClick={() => onOpen(c.board.slug)} data-testid="wb-gallery-card">
          <BoardThumb board={c.board} />
          <span className="wbg-card-text">
            <span className="wbg-card-name">{c.board.name || c.board.slug}</span>
            {sub && <span className="wbg-card-sub">{sub}</span>}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="wbg" data-testid="wb-gallery">
      <header className="wbg-head">
        {explorerToggle}
        <h1 className="wbg-title">{t('whiteboard.gallery.title')}</h1>
        <span className="wbg-meta">{vault} · {t('whiteboard.gallery.count').replace('{n}', String(view.total))}</span>
        <span className="wbg-head-gap" />
        <label className="wbg-sort">
          <span className="wbg-sr">{t('whiteboard.gallery.sortLabel')}</span>
          <select value={sort} onChange={(e) => changeSort(e.target.value as GallerySort)}>
            {GALLERY_SORTS.map((s) => <option key={s} value={s}>{t(`whiteboard.gallery.sort.${s}`)}</option>)}
          </select>
        </label>
        <button type="button" className="wbg-new" onClick={() => setNaming(true)}>
          <PlusGlyph /> {t('whiteboard.switcher.new')}
        </button>
      </header>

      <div className="wbg-scroll">
        {list.isLoading && <LoadingSkeleton shape="list" label={t('common.loading')} />}
        {list.isError && <p className="wbg-hint" role="alert">{t('whiteboard.page.loadFailed')} {list.error?.message}</p>}
        {list.data && (
          <>
            <section className="wbg-sec">
              <h2 className="wbg-sec-head wbg-sec-head--static"><ClockGlyph /> {t('whiteboard.explorer.recent')}</h2>
              <ul className="wbg-grid">
                <li><NewBoardTile naming={naming} setNaming={setNaming} onCreated={onOpen} /></li>
                {view.recent.map((c) => card(c, 'recent'))}
              </ul>
            </section>
            {view.sections.map((s) => {
              const open = !collapsed.has(s.key);
              return (
                <section className="wbg-sec" key={`s:${s.key}`}>
                  <h2 className="wbg-sec-head">
                    <button type="button" aria-expanded={open} onClick={() => fold(s.key)}>
                      <span className="wbg-twisty" data-open={open ? '' : undefined}><ChevronRightGlyph /></span>
                      {s.key ? <FolderGlyph /> : null}
                      <span>{s.label}</span>
                      <span className="wbg-sec-count">{s.cards.length}</span>
                    </button>
                  </h2>
                  {open && <ul className="wbg-grid">{s.cards.map((c) => card(c, 'folder'))}</ul>}
                </section>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function NewBoardTile({ naming, setNaming, onCreated }: { naming: boolean; setNaming: (on: boolean) => void; onCreated: (slug: string) => void }) {
  const { t } = useI18n();
  const create = useCreateWhiteboard();
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (naming) input.current?.focus(); }, [naming]);
  if (!naming) {
    return (
      <button type="button" className="wbg-card wbg-card--new" onClick={() => setNaming(true)}>
        <PlusGlyph />
        <span>{t('whiteboard.switcher.new')}</span>
      </button>
    );
  }
  const commit = (raw: string) => {
    const name = raw.trim();
    if (!name) { setNaming(false); return; }
    setError(null);
    create.mutate({ name, description: '' }, {
      onSuccess: (r) => { setNaming(false); onCreated(r.slug); },
      onError: (e: Error) => setError(e.message),
    });
  };
  return (
    <div className="wbg-card wbg-card--new" data-naming="">
      <input
        ref={input}
        className="wbg-new-input"
        aria-label={t('whiteboard.switcher.new')}
        placeholder={t('whiteboard.page.namePlaceholder')}
        maxLength={80}
        disabled={create.isPending}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value); }
          if (e.key === 'Escape') { e.preventDefault(); setNaming(false); }
        }}
        onBlur={(e) => { if (!create.isPending && !e.currentTarget.value.trim()) setNaming(false); }}
      />
      {error && <span className="wbg-card-sub wbg-bad" role="alert">{error}</span>}
    </div>
  );
}

type ThumbElements = Parameters<typeof exportToSvg>[0]['elements'];

/** The scene a picture draws: a widget (an embeddable with our own link) is a plain card, so
 *  its internal address never shows and nothing tries to load it. */
export function thumbElements(raw: readonly unknown[]): ThumbElements {
  return raw.map((el) => {
    const e = el as { type?: string; link?: unknown } | null;
    if (!e || e.type !== 'embeddable') return el;
    return { ...(e as Record<string, unknown>), type: 'rectangle', link: null, backgroundColor: '#f1f3f5', fillStyle: 'solid', strokeColor: '#ced4da', roundness: { type: 3 } };
  }) as unknown as ThumbElements;
}

/** A board's picture, drawn once it is near the screen and kept per version and theme. */
export function BoardThumb({ board }: { board: WhiteboardSummary }) {
  const { t } = useI18n();
  const api = useApi();
  const { vault } = useVault();
  const theme = useDataTheme();
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || near) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return undefined; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const empty = !board.corrupt && (board.elements ?? 0) === 0;
  const pic = useQuery({
    queryKey: ['whiteboard-thumb', vault, board.slug, board.updatedAt, theme],
    enabled: near && !empty && !board.corrupt,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
    queryFn: async () => {
      const doc = await api.get<{ elements?: unknown[] }>(`/whiteboards/${encodeURIComponent(board.slug)}`);
      const elements = thumbElements(Array.isArray(doc.elements) ? doc.elements : []);
      const svg = await exportToSvg({
        elements,
        appState: { exportBackground: false, exportWithDarkMode: theme === 'dark', viewBackgroundColor: 'transparent' },
        files: null,
        exportPadding: 16,
        skipInliningFonts: true,
        renderEmbeddables: false,
      });
      // An <img> cannot reach the page's fonts: every text falls back to a sans, never a serif.
      (svg as SVGSVGElement).querySelectorAll('text').forEach((el: SVGTextElement) => el.setAttribute('font-family', `${el.getAttribute('font-family') ?? ''}, system-ui, -apple-system, sans-serif`.replace(/^, /, '')));
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`;
    },
  });
  return (
    <span className="wbg-thumb" ref={box} data-state={empty ? 'empty' : pic.data ? 'ready' : pic.isError || board.corrupt ? 'bad' : 'loading'}>
      {pic.data && <img src={pic.data} alt="" draggable={false} />}
      {empty && <span className="wbg-thumb-note">{t('whiteboard.gallery.empty')}</span>}
    </span>
  );
}
