/**
 * Studio's one gallery (Direction A, "Tek galeri", 9 Dec): the parts the Home, the Library grid and
 * the tree share. An area's display name (no "design" in it), a screen's real thumbnail, the album
 * cover of an area (three real screens), the Home (Seni bekleyen, Alanlar, Bugün / Dün) and the
 * viewer's chrome (full screen, the bottom bar and the comments column each folding, remembered
 * on this device). Built from the existing tile, chip, seg and badge: no new design system.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi, useVault } from '../../../context/VaultContext';
import { revealLabel } from '../../../lib/reveal';
import { useI18n } from '../../../context/I18nContext';
import { ChevronGlyph, SidePanelGlyph } from './ViewerGlyphs';
import { LoadingSkeleton } from '../../../components/common/LoadingSkeleton';
import { DesignFrame } from '../DesignFrame';
import { useCardPage, useDesignState } from '../useDesign';
import { cardFor, coverUrl, designsOf, fmt, playOrder, screenOf, screenTitle, type DesignStateDto, type DesignView, type StateDesign, type StateFlow, type StateScreen } from '../designModel';
import { mediaUrl, revealAssetFile, useLibrary, type LibraryItem } from './studioApi';
import { FilmGlyph, ImageGlyph, SearchGlyph, whenLabel } from './LibraryPage';

type T = (key: string) => string;

/** An area's name as the owner reads it: the board's title without a trailing or leading "design". */
export function areaName(title: string): string {
  const out = title.replace(/[\s·:_-]*\bdesign\b[\s·:_-]*/gi, ' ').replace(/\s+/g, ' ').trim();
  return out || title;
}

export function Lazy({ children, h }: { children: ReactNode; h: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return undefined;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return <div ref={ref} style={{ minHeight: seen ? undefined : h }}>{seen ? children : null}</div>;
}

/** The old cover: the screen's live page drawn small (only when the server cannot draw a picture). */
function LiveThumb({ flow, screen, rev, w, h }: { flow: string; screen: StateScreen; rev: string; w: number; h: number }) {
  const card = cardFor(screen, 'light');
  const page = useCardPage(flow, card?.id ?? null, rev);
  const viewH = Math.min(page.data?.size?.[1] ?? 844, (page.data?.size?.[0] ?? 390) * 2.2);
  const shown = useMemo(() => (page.data ? { ...page.data, size: [page.data.size?.[0] ?? 390, viewH] as [number, number] } : undefined), [page.data, viewH]);
  return <Lazy h={h}><div className="dsn-thumb" style={{ height: h }}><DesignFrame page={shown} fitW={w} fitH={h} title={screenTitle(screen)} /></div></Lazy>;
}

/**
 * A screen's cover (owner, 2026-12-09: covers loaded slowly and again on every scroll): its light
 * card as a small picture the server draws once and the browser keeps under the flow's cover key.
 * The same URL while nothing it is drawn from changes, so a scroll or a poll never fetches it again.
 * The live page only when this server cannot draw one.
 */
export function Thumb({ f, screen, rev, w, h }: { f: StateFlow; screen: StateScreen; rev: string; w: number; h: number }) {
  const { vault } = useVault();
  const url = coverUrl(f, cardFor(screen, 'light')?.id);
  // A failed cover falls back to the live page for THAT url; a new cover key tries the picture again.
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || failed === url) return <LiveThumb flow={f.slug} screen={screen} rev={rev} w={w} h={h} />;
  return (
    <div className="dsn-thumb std-cover" style={{ height: h }}>
      <img src={mediaUrl(vault, url)} alt="" loading="lazy" decoding="async" style={{ maxWidth: w, maxHeight: h }} onError={() => setFailed(url)} />
    </div>
  );
}

/** A Library screen item's cover, from the design state (the server sends no picture for a screen). */
export function ScreenItemThumb({ state, flow, keyName, w, h }: { state: DesignStateDto | undefined; flow: string; keyName: string; w: number; h: number }) {
  const hit = state ? screenOf(state, flow, keyName) : null;
  if (!state || !hit) return null;
  return <Thumb f={hit.flow} screen={hit.screen} rev={state.rev} w={w} h={h} />;
}

/** An album's three pictures and its texts: the one look every album (design, section, folder) shares. */
function Album({ thumbs, title, sub, badge, onOpen, testId }: { thumbs: ReactNode; title: string; sub: string; badge?: number; onOpen: () => void; testId: string }) {
  return (
    <button type="button" className="dsn-tile dsn-tile--flow std-album" onClick={onOpen} data-testid={testId}>
      <div className="dsn-flow-thumbs">{thumbs}</div>
      {badge ? <span className="dsn-badge">{badge}</span> : null}
      <span className="dsn-tile-title">{title}</span>
      <span className="dsn-tile-sub">{sub}</span>
    </button>
  );
}

const screensLabel = (n: number, t: T) => (n === 1 ? t('studio.oneScreen') : fmt(t('studio.nScreens'), { n }));

/** A section (one flow) as an album: three real screens, its name, its open comments. */
export function AlbumCover({ f, rev, onOpen }: { f: StateFlow; rev: string; onOpen: () => void }) {
  const { t } = useI18n();
  const first = playOrder(f).slice(0, 3);
  return (
    <Album testId={`dsn-flowcard-${f.slug}`} onOpen={onOpen} badge={f.openComments} title={areaName(f.title)} sub={screensLabel(f.screenCount, t)}
      thumbs={first.map((sc) => <Thumb key={sc.key} f={f} screen={sc} rev={rev} w={64} h={120} />)} />
  );
}

/** A design as an album: the first screen of its first three sections, its name, its sections. */
export function DesignAlbum({ d, state, onOpen }: { d: StateDesign; state: DesignStateDto; onOpen: () => void }) {
  const { t } = useI18n();
  const picks: { f: StateFlow; sc: StateScreen }[] = [];
  for (const s of d.sections) {
    const f = state.flows.find((x) => x.slug === s.flow);
    const sc = playOrder(f)[0];
    if (f && sc) picks.push({ f, sc });
    if (picks.length === 3) break;
  }
  const sub = d.sections.length > 1 ? `${fmt(t('std.nSections'), { n: d.sections.length })} · ${screensLabel(d.screenCount, t)}` : screensLabel(d.screenCount, t);
  return (
    <Album testId={`std-design-${d.id}`} onOpen={onOpen} badge={d.openComments} title={areaName(d.name)} sub={sub}
      thumbs={picks.map(({ f, sc }) => <Thumb key={`${f.slug}:${sc.key}`} f={f} screen={sc} rev={state.rev} w={64} h={120} />)} />
  );
}

/** An asset folder as an album: three of its pictures, its name, how many it holds. */
export function FolderAlbum({ name, items, count, vault, onOpen }: { name: string; items: LibraryItem[]; count: number; vault: string | null; onOpen: () => void }) {
  const { t } = useI18n();
  const shown = items.filter((i) => i.thumb).slice(0, 3);
  return (
    <Album testId={`std-folder-${name}`} onOpen={onOpen} title={name} sub={count === 1 ? t('std.oneItem') : fmt(t('std.nItems'), { n: count })}
      thumbs={shown.map((i) => <div key={i.slug} className="dsn-thumb std-cover" style={{ height: 120 }}><img src={mediaUrl(vault, i.thumb!)} alt="" loading="lazy" decoding="async" style={{ maxWidth: 64, maxHeight: 120 }} /></div>)} />
  );
}

/** The asset folders with their items, from one Library read (a folder of a kind the filter hides is left out). */
export function foldersOf(items: readonly LibraryItem[]): { name: string; items: LibraryItem[] }[] {
  const by = new Map<string, LibraryItem[]>();
  for (const it of items) for (const f of it.folders ?? []) by.set(f, [...(by.get(f) ?? []), it]);
  return [...by].map(([name, list]) => ({ name, items: list })).sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }));
}

function ScreenGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" /><path d="M7 12h2" /></svg>;
}

/** One tile of the gallery, for a screen, an image or a video: a real picture, its kind, its badge. */
export function GalleryTile({ it, state, vault, onOpen, waiting }: { it: LibraryItem; state: DesignStateDto | undefined; vault: string | null; onOpen: () => void; waiting?: boolean }) {
  const { t } = useI18n();
  const api = useApi();
  const [broken, setBroken] = useState(false);
  // Right-click on a picture or video: show its file in the file manager (a screen has no file).
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const menuEl = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return undefined;
    // A press or key inside the menu is the menu's own (the capture phase sees it first).
    const close = (e: Event) => { if (menuEl.current?.contains(e.target as Node)) return; setMenu(null); };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close, true); window.removeEventListener('scroll', close, true); };
  }, [menu]);
  const prefix = it.kind === 'video' ? 'r' : 'v';
  const glyph = it.kind === 'video' ? <FilmGlyph /> : it.kind === 'image' ? <ImageGlyph /> : <ScreenGlyph />;
  return (
    <>
    <button type="button" className="dsn-tile std-tile" onClick={onOpen} onContextMenu={it.kind === 'screen' ? undefined : (e) => { e.preventDefault(); setNote(null); setMenu({ x: e.clientX, y: e.clientY }); }} data-kind={it.kind} data-waiting={waiting ? '' : undefined} data-testid={`std-tile-${it.slug}${it.screen ? `-${it.screen.key}` : ''}`} title={it.problem ?? undefined}>
      <div className="std-thumb">
        {it.kind === 'screen' && it.screen
          ? <ScreenItemThumb state={state} flow={it.screen.flow} keyName={it.screen.key} w={180} h={140} />
          : it.thumb && !broken
            ? <img src={mediaUrl(vault, it.thumb)} alt="" loading="lazy" onError={() => setBroken(true)} />
            : <span className="std-thumb-icon">{glyph}</span>}
        <span className="std-kind">{glyph}{t(`std.kind.${it.kind}`)}</span>
      </div>
      {it.openComments > 0 && <span className="dsn-badge" title={t('std.waitingBadge')}>{it.openComments}</span>}
      {waiting && it.openComments === 0 && isNewVersion(it) && <span className="dsn-badge std-new-badge" data-testid="std-new-version">{t('std.newVersion')}</span>}
      <span className="dsn-tile-title">{it.kind === 'screen' ? it.title.replace(/\bdesign\b/gi, '').replace(/\s+/g, ' ').trim() || it.title : it.title}</span>
      <span className="dsn-tile-sub">{it.problem ? t('std.needsFix') : it.version ? `${prefix}${it.version} · ${whenLabel(it.when, t)}` : whenLabel(it.when, t)}</span>
    </button>
    {menu && (
      <div className="std-ctx" role="menu" ref={menuEl} style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()} data-testid="std-tile-menu">
        <button type="button" role="menuitem" onClick={() => { setMenu(null); void revealAssetFile(api, it.slug, it.version ?? null).then(setNote); }} data-testid="std-tile-reveal">{revealLabel()}</button>
      </div>
    )}
    {note && <span className="dsn-error std-ctx-note" role="alert">{note}</span>}
    </>
  );
}

/** A design opens on its sections; a design of one section opens that section straight away. */
export function openDesign(d: StateDesign, go: (v: DesignView) => void): void {
  if (d.sections.length === 1) go({ kind: 'flow', flow: d.sections[0].flow });
  else go({ kind: 'design', id: d.id });
}

/** One design's page: its sections as albums, a sub-folder's sections under its own heading. */
export function DesignSections({ state, id, go }: { state: DesignStateDto; id: string; go: (v: DesignView) => void }) {
  const { t } = useI18n();
  const d = designsOf(state).find((x) => x.id === id);
  if (!d) return <p className="dsn-hint">{t('studio.noFlows')}</p>;
  const subs = [...new Set(d.sections.map((s) => s.sub))];
  return (
    <div className="std-lib" data-testid="std-design">
      {subs.map((sub) => (
        <section key={sub ?? ''} className="dsn-group std-home-sec">
          <h3>{sub ?? t('std.sections')} <span className="dsn-meta">{d.sections.filter((s) => s.sub === sub).length}</span></h3>
          <div className="dsn-grid dsn-grid--flows std-albums">
            {d.sections.filter((s) => s.sub === sub).map((s) => {
              const f = state.flows.find((x) => x.slug === s.flow);
              return f ? <AlbumCover key={f.slug} f={f} rev={state.rev} onOpen={() => go({ kind: 'flow', flow: f.slug })} /> : null;
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Where a gallery item opens. */
export function openItem(it: LibraryItem, go: (v: DesignView) => void): void {
  if (it.kind === 'screen' && it.screen) go({ kind: 'screen', flow: it.screen.flow, key: it.screen.key });
  else go({ kind: 'asset', slug: it.slug });
}

const dayOf = (iso: string): string => { const d = new Date(Date.parse(iso)); return Number.isFinite(d.getTime()) ? d.toDateString() : ''; };

/** Items new today and yesterday (the Home's Bugün / Dün), newest first. */
export function recentDays(items: LibraryItem[], now = Date.now()): { today: LibraryItem[]; yesterday: LibraryItem[] } {
  const today = new Date(now).toDateString();
  const yesterday = new Date(now - 86_400_000).toDateString();
  const sorted = [...items].sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
  return { today: sorted.filter((i) => dayOf(i.when) === today), yesterday: sorted.filter((i) => dayOf(i.when) === yesterday) };
}

// The newest version the owner has looked at, per asset, on this device.
const SEEN_KEY = 'dreamcontext.studio.seen';
function readSeen(): Record<string, number> {
  try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}'); return v && typeof v === 'object' ? v as Record<string, number> : {}; } catch { return {}; }
}
/** The owner looked at this asset's version n: a later version is new to him again. */
export function markSeen(slug: string, n: number): void {
  try { const s = readSeen(); if ((s[slug] ?? 0) < n) { s[slug] = n; localStorage.setItem(SEEN_KEY, JSON.stringify(s)); } } catch { /* private mode */ }
}
/** A version past the one he last looked at (an asset never opened: anything past v1). */
export function isNewVersion(it: LibraryItem, seen: Record<string, number> = readSeen()): boolean {
  return it.kind !== 'screen' && typeof it.version === 'number' && it.version > (seen[it.slug] ?? 1);
}

/** What waits on the owner: an open comment, or a version he has not seen yet. */
export function waitingItems(items: LibraryItem[]): LibraryItem[] {
  const seen = readSeen();
  return items.filter((i) => i.openComments > 0 || isNewVersion(i, seen)).sort((a, b) => b.openComments - a.openComments || Date.parse(b.when) - Date.parse(a.when));
}

/** How the Library opens, once: a search, or only what waits on the owner. */
export type LibraryPreset = { q?: string; waiting?: boolean; n: number };

/** The Home (replaces the Overview): search, kind chips, Seni bekleyen, Alanlar, Bugün / Dün. */
export function HomePage({ state, go, onSearch, onWaiting }: { state: DesignStateDto; go: (v: DesignView) => void; onSearch: (q: string) => void; onWaiting: () => void }) {
  const { t } = useI18n();
  const { vault } = useVault();
  const lib = useLibrary('', 'all');
  const [q, setQ] = useState('');
  const items = useMemo(() => (lib.data?.groups ?? []).flatMap((g) => g.items), [lib.data]);
  const waiting = waitingItems(items);
  const { today, yesterday } = recentDays(items);
  const counts = lib.data?.counts;
  const designs = designsOf(state);
  const folders = useMemo(() => foldersOf(items), [items]);
  const open = (it: LibraryItem) => openItem(it, go);
  const tiles = (list: LibraryItem[], w?: boolean) => list.map((it) => <GalleryTile key={`${it.kind}:${it.slug}:${it.screen?.key ?? ''}`} it={it} state={state} vault={vault ?? null} onOpen={() => open(it)} waiting={w} />);
  return (
    <div className="std-lib std-home" data-testid="std-home">
      <div className="std-lib-top">
        <form className="std-search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) onSearch(q.trim()); }}>
          <SearchGlyph />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('std.searchPlaceholder')} aria-label={t('std.search')} data-testid="std-home-search" />
        </form>
        <div className="dsn-seg" role="tablist" aria-label={t('std.kind')}>
          <button type="button" role="tab" className="dsn-seg-btn" aria-selected onClick={() => go({ kind: 'library', filter: 'all' })}>{t('std.filter.all')}{counts ? <span className="dsn-seg-n"> {counts.all}</span> : null}</button>
          {(['screen', 'image', 'video'] as const).map((f) => (
            <button key={f} type="button" role="tab" className="dsn-seg-btn" aria-selected={false} onClick={() => go({ kind: 'library', filter: f })} data-testid={`std-home-chip-${f}`}>
              {t(`std.filter.${f}`)}{counts ? <span className="dsn-seg-n"> {counts[f]}</span> : null}
            </button>
          ))}
          <button type="button" role="tab" className="dsn-seg-btn" aria-selected={false} onClick={() => go({ kind: 'overview', tab: 'components' })} data-testid="std-home-chip-parts">{t('std.parts')}</button>
        </div>
      </div>
      {!lib.data && !lib.isError && <LoadingSkeleton shape="list" label={t('studio.loading')} />}
      <section className="dsn-group std-home-sec" data-testid="std-home-waiting">
        <h3>{t('std.waiting')} <span className="dsn-meta">{waiting.length}</span>{waiting.length > 0 && <button type="button" className="dsn-link" onClick={onWaiting}>{t('std.seeAll')}</button>}</h3>
        {waiting.length === 0
          ? <p className="dsn-hint">{t('std.waitingNone')}</p>
          : <div className="std-grid std-row">{tiles(waiting.slice(0, 12), true)}</div>}
      </section>
      <section className="dsn-group std-home-sec" data-testid="std-home-areas">
        <h3>{t('std.designs')} <span className="dsn-meta">{designs.length}</span></h3>
        {designs.length === 0
          ? <p className="dsn-hint">{t('studio.noFlows')}</p>
          : <div className="dsn-grid dsn-grid--flows std-albums">{designs.map((d) => <DesignAlbum key={d.id} d={d} state={state} onOpen={() => openDesign(d, go)} />)}</div>}
      </section>
      {folders.length > 0 && (
        <section className="dsn-group std-home-sec" data-testid="std-home-folders">
          <h3>{t('std.folders')} <span className="dsn-meta">{folders.length}</span></h3>
          <div className="dsn-grid dsn-grid--flows std-albums">{folders.map((f) => <FolderAlbum key={f.name} name={f.name} items={f.items} count={f.items.length} vault={vault ?? null} onOpen={() => go({ kind: 'folder', name: f.name })} />)}</div>
        </section>
      )}
      {[{ k: 'today', label: t('std.todayAdded'), list: today }, { k: 'yesterday', label: t('std.yesterday'), list: yesterday }].map((d) => d.list.length > 0 && (
        <section key={d.k} className="dsn-group std-home-sec" data-testid={`std-home-${d.k}`}>
          <h3>{d.label} <span className="dsn-meta">{d.list.length}</span></h3>
          <div className="std-grid">{tiles(d.list.slice(0, 24))}</div>
        </section>
      ))}
      {lib.data && today.length === 0 && yesterday.length === 0 && (
        <section className="dsn-group std-home-sec"><h3>{t('std.todayAdded')}</h3><p className="dsn-hint">{t('std.nothingToday')}</p></section>
      )}
    </div>
  );
}

/** The design state for a page that is not handed it (the Library). */
export function useDesignStateData(): DesignStateDto | undefined {
  return useDesignState().data;
}

// ─── the viewer's chrome ─────────────────────────────────────────────────────

const BAR_KEY = 'dreamcontext.studio.viewer.bar';
const SIDE_KEY = 'dreamcontext.studio.viewer.side';
const read = (k: string): boolean => { try { return localStorage.getItem(k) !== '0'; } catch { return true; } };
const write = (k: string, on: boolean) => { try { localStorage.setItem(k, on ? '1' : '0'); } catch { /* private mode */ } };

export interface ViewerChrome { full: boolean; setFull: (on: boolean) => void; bar: boolean; toggleBar: () => void; side: boolean; toggleSide: () => void }

/**
 * Full screen (the button, F, Esc out) and the two folds (the bottom edit bar, the comments column),
 * each remembered on this device. One hook, so a screen, an image and a video fold the same way.
 */
export function useViewerChrome(active: boolean, typing: (el: EventTarget | null) => boolean): ViewerChrome {
  const [full, setFullState] = useState(false);
  const [bar, setBar] = useState(() => read(BAR_KEY));
  const [side, setSide] = useState(() => read(SIDE_KEY));
  const setFull = useCallback((on: boolean) => {
    setFullState(on);
    // The window's own full screen when the webview allows it; the CSS one holds either way.
    try {
      if (on && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
      if (!on && document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    } catch { /* not allowed here */ }
  }, []);
  useEffect(() => {
    const on = () => { if (!document.fullscreenElement) setFullState(false); };
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    const on = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') { e.preventDefault(); setFull(!full); return; }
      if (e.key === 'Escape' && full) { e.preventDefault(); e.stopImmediatePropagation(); setFull(false); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [active, full, setFull, typing]);
  useEffect(() => () => { if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined); }, []);
  return {
    full, setFull,
    bar, toggleBar: () => setBar((b) => { write(BAR_KEY, !b); return !b; }),
    side, toggleSide: () => setSide((s) => { write(SIDE_KEY, !s); return !s; }),
  };
}

function FullGlyph({ out }: { out: boolean }) {
  return out
    ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" /></svg>
    : <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" /></svg>;
}

/** The icon buttons every viewer carries on its top bar: the comments column fold and full screen. */
export function ViewerChromeButtons({ c, narrow, t, noFull }: { c: ViewerChrome; narrow: boolean; t: T; /** Its host has the full screen (a design card). */ noFull?: boolean }) {
  return (
    <>
      {!narrow && <button type="button" className="dsn-icon-btn" aria-pressed={c.side} onClick={c.toggleSide} aria-label={t('std.sideToggle')} title={t('std.sideToggle')} data-testid="std-fold-side"><SidePanelGlyph /></button>}
      {!noFull && <button type="button" className="dsn-icon-btn" onClick={() => c.setFull(!c.full)} aria-label={c.full ? t('std.fullExit') : t('std.full')} title={`${c.full ? t('std.fullExit') : t('std.full')} (F)`} data-testid="std-full"><FullGlyph out={c.full} /></button>}
    </>
  );
}

/** The edit bar's handle, at the foot of the stage like a timeline's: it folds the bar above it. */
export function EditBarHandle({ c, t }: { c: ViewerChrome; t: T }) {
  return (
    <button type="button" className="std-bar-handle" aria-pressed={c.bar} onClick={c.toggleBar} title={t('std.barToggle')} data-testid="std-fold-bar">
      <ChevronGlyph up={!c.bar} /> {t('std.bar')}
    </button>
  );
}
