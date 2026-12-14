/**
 * Studio's Library (plan studio-video C1, C8, criteria 1, 2, 5): one search over every screen,
 * image and video, kind chips (All · Screens · Images · Videos; the tree's Images and Videos open
 * it with their chip on), a thumbnail grid grouped by date. Empty, empty-kind and no-results are
 * the server's words and buttons; New and Add existing open the ask box.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { LoadingSkeleton } from '../../../components/common/LoadingSkeleton';
import { designsOf, fmt, type DesignView, type LibraryFilter } from '../designModel';
import { useLibrary, type LibraryItem, type ViewButton, type ViewCopy } from './studioApi';
import { StudioAsk, type AskIntent } from './StudioAsk';
import { libraryKey, recallLibrary, rememberLibrary } from './studioMemory';
import { DesignAlbum, FolderAlbum, GalleryTile, areaName, foldersOf, isNewVersion, openDesign, openItem, useDesignStateData, waitingItems, type LibraryPreset } from './Gallery';

type DateFilter = 'any' | 'today' | 'week' | 'month';
const DAY = 86_400_000;
const inDate = (iso: string, d: DateFilter, now: number): boolean => {
  if (d === 'any') return true;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return false;
  if (d === 'today') return new Date(at).toDateString() === new Date(now).toDateString();
  return now - at <= (d === 'week' ? 7 : 31) * DAY;
};

const FILTERS: LibraryFilter[] = ['all', 'screen', 'image', 'video'];

export function SearchGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>;
}
export function FilmGlyph() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden><path d="M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4" /></svg>;
}
export function ImageGlyph() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden><path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5h.01" /></svg>;
}

/** A state's words and buttons, as the server sent them (C8). */
export function StateBlock({ copy, onAction, disabled, testId }: { copy: ViewCopy; onAction: (b: ViewButton) => void; disabled?: string | null; testId?: string }) {
  return (
    <div className="std-state" data-state={copy.state} data-testid={testId ?? `std-state-${copy.state}`}>
      {copy.title && <h2>{copy.title}</h2>}
      {copy.body && <p>{copy.body}</p>}
      {copy.buttons.length > 0 && (
        <div className="std-state-btns">
          {copy.buttons.map((b) => (
            <button key={b.action} type="button" className={`dsn-btn${b.primary ? ' dsn-btn--primary' : ''}`} disabled={!!disabled} title={disabled ?? undefined} onClick={() => onAction(b)} data-testid={`std-btn-${b.action}`}>{b.label}</button>
          ))}
        </div>
      )}
      {disabled && <p className="dsn-hint">{disabled}</p>}
    </div>
  );
}

/**
 * `preset` is read once, when the page mounts: the parent remounts the Library (its key) on every
 * navigation from outside, so an old search or "Seni bekleyen" never sticks. `onKind` switches the
 * kind chip in place, keeping the filters he set here.
 */
export function LibraryPage({ filter, go, preset, onKind, folder = null }: { filter: LibraryFilter; go: (v: DesignView) => void; preset?: LibraryPreset | null; onKind?: (f: LibraryFilter) => void; folder?: string | null }) {
  const { t } = useI18n();
  const { vault } = useVault();
  const state = useDesignStateData();
  // Back from an asset (or from another tab) the page is as he left it: search, filters, scroll. A preset
  // (Home's search, "Waiting on you") is a new intent and starts clean.
  const memKey = libraryKey(filter, folder);
  const mem = useRef(preset ? null : recallLibrary(vault, memKey)).current;
  const [q, setQ] = useState(preset?.q ?? mem?.q ?? '');
  const [query, setQuery] = useState(preset?.q ?? mem?.q.trim() ?? '');
  const [openOnly, setOpenOnly] = useState(mem?.openOnly ?? false);
  const [fresh, setFresh] = useState(mem?.fresh ?? false);
  const [waiting, setWaiting] = useState(preset ? !!preset.waiting : mem?.waiting ?? false);
  const [date, setDate] = useState<DateFilter>((mem?.date as DateFilter | undefined) ?? 'any');
  const [area, setArea] = useState(mem?.area ?? '');
  const root = useRef<HTMLDivElement | null>(null);
  const scroll = useRef(mem?.scroll ?? 0);
  const restored = useRef(!mem || mem.scroll === 0);
  useEffect(() => { rememberLibrary(vault, memKey, { q, openOnly, fresh, waiting, date, area, scroll: scroll.current }); }, [vault, memKey, q, openOnly, fresh, waiting, date, area]);
  const [asking, setAsking] = useState<AskIntent | null>(null);
  // Search as he types, read once he pauses.
  useEffect(() => { const id = window.setTimeout(() => setQuery(q.trim()), 220); return () => window.clearTimeout(id); }, [q]);
  const lib = useLibrary(query, filter, folder);
  const data = lib.data;
  // Scroll back to where he was once the grid has drawn (the list is as tall as it was only then).
  const drawn = data?.view === 'results';
  useLayoutEffect(() => {
    if (restored.current || !drawn || !root.current) return;
    root.current.scrollTop = scroll.current;
    restored.current = true;
  }, [drawn]);
  const askKind = filter === 'image' || filter === 'video' ? filter : null;
  const onAction = (b: ViewButton) => {
    if (b.action === 'new') setAsking('new');
    else if (b.action === 'add-existing') setAsking('add-existing');
    else if (b.action === 'clear-search') { setQ(''); setQuery(''); }
  };
  // C8 studio-yapi: an image opened from a folder keeps that folder in its crumb.
  const open = (it: LibraryItem) => (folder && it.kind !== 'screen' ? go({ kind: 'asset', slug: it.slug, folder }) : openItem(it, go));
  // The owner's filters on what the server found: open comment, date, area. Applied here, so the
  // kind counts stay the server's.
  const groups = useMemo(() => {
    const now = Date.now();
    const waits = new Set(waitingItems((data?.groups ?? []).flatMap((g) => g.items)));
    return (data?.groups ?? []).map((g) => ({
      ...g,
      items: g.items.filter((it) => (!waiting || waits.has(it)) && (!openOnly || it.openComments > 0) && (!fresh || isNewVersion(it))
        && inDate(it.when, date, now) && (!area || it.screen?.flow === area)),
    })).filter((g) => g.items.length > 0);
  }, [data, waiting, openOnly, fresh, date, area]);
  const filtering = waiting || openOnly || fresh || date !== 'any' || !!area;
  // A set of related items is ONE entry with its parts inside (owner, 2026-12-09): browsing (no
  // search, no filter, no folder open), a design stands for its screens and a folder for its
  // images and videos; only what sits in neither shows as a tile. A search finds every item.
  const browsing = !query && !folder && !filtering;
  const all = useMemo(() => (data?.groups ?? []).flatMap((g) => g.items), [data]);
  const designs = browsing && state && (filter === 'all' || filter === 'screen') ? designsOf(state) : [];
  const folders = useMemo(() => (browsing && filter !== 'screen' ? foldersOf(all) : []), [browsing, filter, all]);
  const shownGroups = useMemo(() => (!browsing ? groups : groups.map((g) => ({
    ...g, items: g.items.filter((it) => !(it.kind === 'screen' && designs.length > 0) && !(it.folders?.length)),
  })).filter((g) => g.items.length > 0)), [browsing, groups, designs.length]);
  return (
    <div className="std-lib" data-testid="std-library" ref={root} onScroll={(e) => {
      if (!restored.current) return;
      scroll.current = e.currentTarget.scrollTop;
      rememberLibrary(vault, memKey, { q, openOnly, fresh, waiting, date, area, scroll: scroll.current });
    }}>
      <div className="std-lib-top">
        <label className="std-search">
          <SearchGlyph />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('std.searchPlaceholder')} aria-label={t('std.search')} data-testid="std-search"
            onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); setQuery(''); } }} />
          {q && <button type="button" className="std-search-clear" onClick={() => { setQ(''); setQuery(''); }} aria-label={t('std.clearSearch')}>×</button>}
        </label>
        <div className="dsn-seg" role="tablist" aria-label={t('std.kind')}>
          {FILTERS.map((f) => (
            <button key={f} type="button" role="tab" className="dsn-seg-btn" aria-selected={filter === f} onClick={() => (onKind ? onKind(f) : go({ kind: 'library', filter: f }))} data-testid={`std-chip-${f}`}>
              {t(`std.filter.${f}`)}{data ? <span className="dsn-seg-n"> {data.counts[f]}</span> : null}
            </button>
          ))}
        </div>
        {/* An empty state carries its own New and Add existing: the head does not repeat them. */}
        {data && !data.phone && data.view !== 'empty' && data.view !== 'empty-kind' && <div className="std-lib-actions">
          <button type="button" className="dsn-btn" onClick={() => setAsking('add-existing')} data-testid="std-add-existing">{t('std.addExisting')}</button>
          <button type="button" className="dsn-btn dsn-btn--primary" onClick={() => setAsking('new')} data-testid="std-new">{t('std.new')}</button>
        </div>}
      </div>
      <div className="std-filters" data-testid="std-filters">
        <button type="button" className="dsn-chip dsn-chip--btn" aria-pressed={waiting} data-on={waiting ? '' : undefined} onClick={() => setWaiting(!waiting)} data-testid="std-filter-waiting">{t('std.waiting')}</button>
        <button type="button" className="dsn-chip dsn-chip--btn" aria-pressed={openOnly} data-on={openOnly ? '' : undefined} onClick={() => setOpenOnly(!openOnly)} data-testid="std-filter-open">{t('std.f.open')}</button>
        <button type="button" className="dsn-chip dsn-chip--btn" aria-pressed={fresh} data-on={fresh ? '' : undefined} onClick={() => setFresh(!fresh)} data-testid="std-filter-fresh">{t('std.f.fresh')}</button>
        <select className="dsn-picker std-filter-select" value={date} onChange={(e) => setDate(e.target.value as DateFilter)} aria-label={t('std.f.date')} data-testid="std-filter-date">
          {(['any', 'today', 'week', 'month'] as const).map((d) => <option key={d} value={d}>{t(`std.f.date.${d}`)}</option>)}
        </select>
        {state && state.flows.length > 0 && filter !== 'image' && filter !== 'video' && (
          <select className="dsn-picker std-filter-select" value={area} onChange={(e) => setArea(e.target.value)} aria-label={t('std.f.area')} data-testid="std-filter-area">
            <option value="">{t('std.f.area.any')}</option>
            {state.flows.map((f) => <option key={f.slug} value={f.slug}>{areaName(f.title)}</option>)}
          </select>
        )}
        {filtering && <button type="button" className="dsn-link" onClick={() => { setWaiting(false); setOpenOnly(false); setFresh(false); setDate('any'); setArea(''); }}>{t('std.f.clear')}</button>}
      </div>
      {asking && !data?.phone && <StudioAsk key={`${asking}:${askKind ?? ''}`} intent={asking} kind={askKind} onClose={() => setAsking(null)} />}
      {!data ? (lib.isError ? <p className="dsn-error" role="alert">{(lib.error as Error).message}</p> : <LoadingSkeleton shape="list" label={t('studio.loading')} />)
        : data.view !== 'results' ? <StateBlock copy={data.copy} onAction={onAction} disabled={data.phone && data.view !== 'no-results' ? data.phone : null} />
        : groups.length === 0 ? <p className="dsn-hint" data-testid="std-filter-none">{t('std.f.none')}</p>
        : <>
          {designs.length > 0 && state && (
            <section className="dsn-group" data-testid="std-lib-designs">
              <h3>{t('std.designs')} <span className="dsn-meta">{designs.length}</span></h3>
              <div className="dsn-grid dsn-grid--flows std-albums">{designs.map((d) => <DesignAlbum key={d.id} d={d} state={state} onOpen={() => openDesign(d, go)} />)}</div>
            </section>
          )}
          {folders.length > 0 && (
            <section className="dsn-group" data-testid="std-lib-folders">
              <h3>{t('std.folders')} <span className="dsn-meta">{folders.length}</span></h3>
              <div className="dsn-grid dsn-grid--flows std-albums">{folders.map((f) => <FolderAlbum key={f.name} name={f.name} items={f.items} count={f.items.length} vault={vault ?? null} onOpen={() => go({ kind: 'folder', name: f.name })} />)}</div>
            </section>
          )}
          {(designs.length > 0 || folders.length > 0) && shownGroups.length > 0 && <div className="dsn-group" data-testid="std-lib-unfiled"><h3>{t('std.unfiled')}</h3></div>}
          {shownGroups.map((g) => (
          <section key={g.label} className="dsn-group">
            <h3>{g.label} <span className="dsn-meta">{g.items.length}</span></h3>
            <div className="std-grid">
              {g.items.map((it) => <GalleryTile key={`${it.kind}:${it.slug}:${it.screen?.key ?? ''}`} it={it} state={state} vault={vault ?? null} onOpen={() => open(it)} />)}
            </div>
          </section>
          ))}
        </>}
    </div>
  );
}

/** "just now", "5 min ago", "today 14:20", "3 Dec". */
export function whenLabel(iso: string, t: (k: string) => string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const min = Math.round((now - at) / 60000);
  if (min < 1) return t('std.justNow');
  if (min < 60) return fmt(t('std.minAgo'), { n: min });
  const d = new Date(at);
  if (new Date(now).toDateString() === d.toDateString()) return fmt(t('std.today'), { time: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
