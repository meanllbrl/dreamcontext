/**
 * The Knowledge explorer (knowledge-jakob S1, S3, S6): Pinned, Pages (the root), the folders with
 * their counts, Trash at the foot; while a query is typed, the instant hit list (C12) with a
 * "Search by meaning" row. Right-click or ⋯ on a page opens its menu: Open, Pin, Rename, Move to ›
 * (Pages and existing folders, never Features), Copy link, Move to trash (+ Undo). Diagram pages
 * keep Open, Pin, Rename and Copy link only.
 *
 * Drawn in the window's sidebar under the project's row (the new shell, `embedded`) exactly as the
 * Whiteboard explorer is, or as the page's own left column elsewhere. It shares the board
 * explorer's row grid and menu (BoardExplorer.css), so the two panels look the same.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../context/I18nContext';
import { useApi } from '../../context/VaultContext';
import { useDismissOnOutside } from '../../lib/useDismissOnOutside';
import { haikuRecallOnce, type RecallHit } from '../../hooks/useRecall';
import { recallNavTarget } from '../../lib/recallNav';
import {
  useKnowledgeFullText, useKnowledgeTrash, useMoveKnowledge, usePatchKnowledge, useRestoreKnowledge, useTrashKnowledge,
  type KnowledgeListEntry,
} from '../../hooks/useKnowledge';
import { ChevronRightGlyph, DotsGlyph, FolderGlyph, PinGlyph, PlusGlyph, SearchGlyph, TrashGlyph } from '../whiteboards/boardGlyphs';
import {
  buildKnowledgeTree, countTreeCards, folderOf, isDiagramEntry, KNOWLEDGE_MENU_EVENT, KNOWLEDGE_SEARCH_KEY_EVENT, leafName, moveTargets,
  prettyFolder, recentPages, shortAgo,
  type KnowledgeMenuRequest, type KnowledgeSearchKey, type KnowledgeTreeNode,
} from './knowledgeModel';
import { searchKnowledge, type SearchHit } from './knowledgeSearch';
import '../whiteboards/BoardExplorer.css';
import './KnowledgeExplorer.css';


type Menu = { slug: string; x: number; y: number; page: 'main' | 'move' } | null;
type Note = { text: string; action?: { label: string; run: () => void } } | null;

export interface KnowledgeExplorerProps {
  entries: KnowledgeListEntry[];
  openSlug: string | null;
  /** A new page being composed in this folder: an "Untitled" row stands in for it. */
  draftFolder: string | null;
  query: string;
  /** The page's own column draws its own search box (not the sidebar's). */
  onQuery?: (q: string) => void;
  onOpen: (slug: string) => void;
  onNew: (folder: string) => void;
  /** Rename: open the page with its title field focused. */
  onRename: (slug: string) => void;
  /** A page left (trash or move): the page view lets go of it, or follows it to its new slug. */
  onGone: (slug: string, movedTo?: string) => void;
  embedded: boolean;
  /** Embedded: the window sidebar's slot under the project's row (the explorer portals itself). */
  portalTarget?: HTMLElement | null;
  footSlot: HTMLElement | null;
  phone: boolean;
  /** Phone: the list is covered by an open page (kept mounted so its menu and Undo still work). */
  hidden?: boolean;
}

export function KnowledgeExplorer(p: KnowledgeExplorerProps) {
  const { t, locale } = useI18n();
  const api = useApi();
  const rootRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const patch = usePatchKnowledge();
  const trash = useTrashKnowledge();
  const restore = useRestoreKnowledge();
  const move = useMoveKnowledge();
  const [menu, setMenu] = useState<Menu>(null);
  const [note, setNote] = useState<Note>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [focused, setFocused] = useState(0);
  const [meaning, setMeaning] = useState<{ q: string; state: 'thinking' | 'done'; hits: RecallHit[] } | null>(null);

  const query = p.query.trim();
  // The list carries no bodies (C3): the full text is fetched once a search is typed. Hits map
  // back to the list's own page objects so a row is the same page the tree shows.
  const fullText = useKnowledgeFullText(query.length > 0);
  const hits = useMemo(() => {
    if (!query) return [];
    if (!fullText.data) return searchKnowledge(p.entries, query);
    const bySlug = new Map(p.entries.map((e) => [e.slug, e]));
    return searchKnowledge(fullText.data, query).flatMap((h) => {
      const page = bySlug.get(h.page.slug);
      return page ? [{ ...h, page }] : [];
    });
  }, [p.entries, fullText.data, query]);
  useEffect(() => { setFocused(0); if (meaning && meaning.q !== query) setMeaning(null); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const tree = useMemo(() => buildKnowledgeTree(p.entries), [p.entries]);
  const pinned = useMemo(() => p.entries.filter((e) => e.pinned).sort((a, b) => a.name.localeCompare(b.name)), [p.entries]);
  const targets = useMemo(() => moveTargets(p.entries), [p.entries]);
  const bySlug = useMemo(() => new Map(p.entries.map((e) => [e.slug, e])), [p.entries]);

  // The open page's folders open with it.
  useEffect(() => {
    if (!p.openSlug) return;
    const segs = p.openSlug.split('/');
    if (segs.length < 2) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let i = 1; i < segs.length; i++) next.add(segs.slice(0, i).join('/'));
      return next.size === prev.size ? prev : next;
    });
  }, [p.openSlug]);

  const say = useCallback((text: string, action?: NonNullable<Note>['action']) => setNote({ text, ...(action ? { action } : {}) }), []);
  useEffect(() => {
    if (!note) return undefined;
    // An Undo stays long enough to reach; the trash row keeps the page after it goes.
    const id = window.setTimeout(() => setNote(null), note.action ? 10_000 : 4000);
    return () => window.clearTimeout(id);
  }, [note]);
  const fail = (e: unknown) => say(t('knowledge.failed').replace('{msg}', e instanceof Error ? e.message : String(e)));

  const runMeaning = useCallback(async () => {
    if (!query) return;
    setMeaning({ q: query, state: 'thinking', hits: [] });
    try {
      const res = await haikuRecallOnce(api, query, ['knowledge', 'feature']);
      setMeaning({ q: query, state: 'done', hits: res.hits });
    } catch {
      setMeaning({ q: query, state: 'done', hits: [] });
    }
  }, [api, query]);

  const pick = useCallback((i: number) => {
    const h = hits[i];
    if (h) p.onOpen(h.page.slug);
  }, [hits, p]);

  // The sidebar's search box: ↑ ↓ move through the hits, Enter opens, ⇧Enter searches by meaning.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<KnowledgeSearchKey>).detail;
      if (!d || !query) return;
      if (d.key === 'ArrowDown') setFocused((f) => Math.min(f + 1, Math.max(0, hits.length - 1)));
      else if (d.key === 'ArrowUp') setFocused((f) => Math.max(0, f - 1));
      else if (d.key === 'Enter') { if (d.shift || hits.length === 0) void runMeaning(); else pick(focused); }
    };
    window.addEventListener(KNOWLEDGE_SEARCH_KEY_EVENT, on);
    return () => window.removeEventListener(KNOWLEDGE_SEARCH_KEY_EVENT, on);
  }, [query, hits.length, focused, pick, runMeaning]);

  const closeMenu = useCallback(() => setMenu(null), []);
  useDismissOnOutside(!!menu, closeMenu, [menuRef]);

  const openMenuAt = useCallback((slug: string, x: number, y: number) => setMenu({ slug, x: Math.max(8, Math.min(x, window.innerWidth - 260)), y: Math.min(y, window.innerHeight - 320), page: 'main' }), []);
  // The open page's ⋯ asks for this same menu.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<KnowledgeMenuRequest>).detail;
      if (d?.slug) openMenuAt(d.slug, d.x, d.y);
    };
    window.addEventListener(KNOWLEDGE_MENU_EVENT, on);
    return () => window.removeEventListener(KNOWLEDGE_MENU_EVENT, on);
  }, [openMenuAt]);
  // Phone: a folder tapped in the list opens as its own list (back returns).
  const [phoneFolder, setPhoneFolder] = useState<string | null>(null);

  const doTrash = (slug: string) => {
    const e = bySlug.get(slug);
    closeMenu();
    trash.mutate(slug, {
      onSuccess: (res) => {
        p.onGone(slug);
        say(t('knowledge.movedToTrash').replace('{name}', e?.name || slug), {
          label: t('knowledge.undo'),
          run: () => restore.mutate(res.id, { onSuccess: (r) => p.onOpen(r.slug), onError: fail }),
        });
      },
      onError: fail,
    });
  };
  const doMove = (slug: string, folder: string) => {
    closeMenu();
    if (folderOf(slug) === folder) return;
    move.mutate({ slug, folder }, {
      onSuccess: (res) => { p.onGone(slug, res.slug); say(t('knowledge.movedTo').replace('{folder}', folder ? prettyFolder(folder.split('/').pop()!) : t('knowledge.pages'))); },
      onError: fail,
    });
  };
  const copyLink = (slug: string) => {
    closeMenu();
    void navigator.clipboard?.writeText(`[[${slug}]]`).then(() => say(t('knowledge.linkCopied')), () => {});
  };

  const row = (e: KnowledgeListEntry, folder: string | null, key: string): ReactNode => {
    const current = p.openSlug === e.slug;
    return (
      <div key={key} className="wbx-row kx-row" data-slug={e.slug} data-current={current ? 'true' : undefined}
        onContextMenu={(ev) => { ev.preventDefault(); openMenuAt(e.slug, ev.clientX, ev.clientY); }}>
        <button type="button" className="wbx-row-open" aria-current={current ? 'page' : undefined} title={e.description || e.name}
          onClick={() => p.onOpen(e.slug)}
          onKeyDown={(ev) => {
            if (ev.key === 'F2') { ev.preventDefault(); p.onRename(e.slug); }
            if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
              ev.preventDefault();
              const r = ev.currentTarget.getBoundingClientRect();
              openMenuAt(e.slug, r.left + 24, r.bottom + 4);
            }
          }}>
          <PageGlyph diagram={isDiagramEntry(e)} />
          <span className="wbx-name">{leafName(e, folder)}</span>
          {e.type === 'feature' && e.status && <span className="wbx-badge">{e.status}</span>}
        </button>
        <button type="button" className="wbx-more" aria-label={t('knowledge.moreFor').replace('{name}', e.name)} aria-haspopup="menu"
          aria-expanded={menu?.slug === e.slug}
          onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); openMenuAt(e.slug, r.left, r.bottom + 4); }}>
          <DotsGlyph />
        </button>
      </div>
    );
  };

  const draftRow = (folder: string) => (p.draftFolder === folder ? (
    <div key="draft" className="wbx-row kx-row" data-current="true" data-testid="knowledge-draft-row">
      <span className="wbx-row-open"><PageGlyph /><span className="wbx-name kx-untitled">{t('knowledge.untitled')}</span></span>
    </div>
  ) : null);

  const folderBlock = (n: KnowledgeTreeNode): ReactNode => {
    const open = expanded.has(n.path);
    return (
      <div key={`f:${n.path}`} className="wbx-group">
        <div className="wbx-row wbx-row--group">
          <button type="button" className="wbx-row-open" aria-expanded={open}
            onClick={() => setExpanded((prev) => { const next = new Set(prev); if (next.has(n.path)) next.delete(n.path); else next.add(n.path); return next; })}>
            <span className="wbx-twisty" data-open={open ? '' : undefined}><ChevronRightGlyph /></span>
            <FolderGlyph />
            <span className="wbx-name">{n.label}</span>
            <span className="wbx-count">{countTreeCards(n)}</span>
          </button>
        </div>
        {open && (
          <div className="wbx-kids">
            {n.folders.map(folderBlock)}
            {draftRow(n.path)}
            {n.cards.map((c) => row(c as KnowledgeListEntry, n.path, `${n.path}:${c.slug}`))}
          </div>
        )}
      </div>
    );
  };

  const hitList = (
    <div className="kx-hits" role="listbox" aria-label={t('knowledge.searchPages')} data-testid="knowledge-hits">
      <p className="kx-hits-count" aria-live="polite">
        {hits.length === 0 ? t('knowledge.noHits').replace('{q}', query) : hits.length === 1 ? t('knowledge.hitsOne') : t('knowledge.hits').replace('{n}', String(hits.length))}
      </p>
      {hits.map((h, i) => <HitRow key={h.page.slug} hit={h} focused={i === focused} current={p.openSlug === h.page.slug} onOpen={() => p.onOpen(h.page.slug)} onHover={() => setFocused(i)} />)}
      <div className="kx-meaning">
        <button type="button" className="kx-meaning-btn" onClick={() => void runMeaning()} data-testid="knowledge-by-meaning">
          <SparkGlyph /><span>{t('knowledge.byMeaning')}</span><kbd>⇧ Enter</kbd>
        </button>
        {meaning?.state === 'thinking' && <span className="kx-hint" data-loading="">…</span>}
        {meaning?.state === 'done' && meaning.hits.length === 0 && <span className="kx-hint">{t('knowledge.noHits').replace('{q}', meaning.q)}</span>}
        {meaning?.state === 'done' && meaning.hits.map((h) => {
          const slug = recallNavTarget(h).slug;
          return (
            <button key={`${h.type}:${h.slug}`} type="button" className="kx-hit" onClick={() => { if (slug) p.onOpen(slug); }}>
              <PageGlyph />
              <span className="kx-hit-main"><span className="kx-hit-title">{h.title}</span><span className="kx-hit-snip">{h.snippet || h.description}</span></span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const menuEntry = menu ? bySlug.get(menu.slug) : undefined;
  const diagram = menuEntry ? isDiagramEntry(menuEntry) : false;
  const sheet = p.phone;

  const foot = (
    <div className="wbx-foot" data-testid={p.embedded ? 'sidebar-knowledge-foot' : undefined}>
      <button type="button" className="wbx-foot-btn wbx-foot-btn--primary" data-testid="knowledge-new-page"
        onClick={() => p.onNew(p.openSlug ? folderOf(p.openSlug) === 'features' || folderOf(p.openSlug).startsWith('features/') ? '' : folderOf(p.openSlug) : '')}>
        <PlusGlyph /> {t('knowledge.newPage')}
      </button>
    </div>
  );

  // Phone (S8): Pinned, Recent with quiet times, Folders with counts (a tap opens the folder as
  // its own list), the root's other pages, and a + button.
  const recent = p.phone ? recentPages(p.entries).filter((e) => !isDiagramEntry(e)) : [];
  const findFolder = (path: string): KnowledgeTreeNode | null => {
    let nodes = tree.folders;
    let hit: KnowledgeTreeNode | null = null;
    for (const seg of path.split('/')) {
      hit = nodes.find((n) => n.name === seg) ?? null;
      if (!hit) return null;
      nodes = hit.folders;
    }
    return hit;
  };
  const phoneFolderRow = (n: KnowledgeTreeNode) => (
    <div key={`pf:${n.path}`} className="wbx-row kx-row">
      <button type="button" className="wbx-row-open" onClick={() => setPhoneFolder(n.path)}>
        <FolderGlyph /><span className="wbx-name">{n.label}</span><span className="wbx-count">{countTreeCards(n)}</span>
      </button>
    </div>
  );
  const openFolder = phoneFolder ? findFolder(phoneFolder) : null;
  const phoneList = openFolder ? (<>
    <button type="button" className="kx-phone-back" onClick={() => setPhoneFolder(phoneFolder!.includes('/') ? phoneFolder!.slice(0, phoneFolder!.lastIndexOf('/')) : null)}>
      <span className="wbx-back" aria-hidden><ChevronRightGlyph /></span>{openFolder.label}
    </button>
    <Section label={openFolder.label}>
      {openFolder.folders.map(phoneFolderRow)}
      {draftRow(openFolder.path)}
      {openFolder.cards.map((c) => row(c as KnowledgeListEntry, openFolder.path, `pfc:${c.slug}`))}
    </Section>
  </>) : (<>
    {pinned.length > 0 && <Section label={t('knowledge.pinned')}>{pinned.map((e) => row(e, null, `pin:${e.slug}`))}</Section>}
    {recent.length > 0 && (
      <Section label={t('knowledge.recent')}>
        {recent.map((e) => (
          <div key={`rec:${e.slug}`} className="kx-with-when">
            {row(e, null, `rec:${e.slug}`)}
            <span className="kx-when">{shortAgo(e.mtime, Date.now(), locale)}</span>
          </div>
        ))}
      </Section>
    )}
    {tree.folders.length > 0 && <Section label={t('knowledge.folders')}>{tree.folders.map(phoneFolderRow)}</Section>}
    <Section label={t('knowledge.pages')}>
      {draftRow('')}
      {tree.roots.map((e) => row(e as KnowledgeListEntry, null, `root:${e.slug}`))}
    </Section>
    <TrashRow onRestored={(slug, name) => { p.onOpen(slug); say(t('knowledge.restored').replace('{name}', name)); }} onError={fail} />
  </>);

  if (p.embedded && !p.portalTarget) return null;

  const view = (
    <aside className="wbx kx" ref={rootRef} aria-label={t('knowledge.title')} data-embedded={p.embedded ? '' : undefined} data-phone={p.phone ? '' : undefined}
      hidden={p.hidden}>
      {p.phone && <h1 className="kx-phone-title">{t('knowledge.title')}</h1>}
      {!p.embedded && p.onQuery && (
        <label className="wbx-search">
          <SearchGlyph />
          <input className="wbx-search-input" type="search" value={p.query} placeholder={t('knowledge.searchPages')} aria-label={t('knowledge.searchPages')}
            data-testid="knowledge-search"
            onChange={(e) => p.onQuery?.(e.target.value)}
            onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Escape' && p.query) { e.preventDefault(); e.stopPropagation(); p.onQuery?.(''); return; }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent<KnowledgeSearchKey>(KNOWLEDGE_SEARCH_KEY_EVENT, { detail: { key: e.key, shift: e.shiftKey } }));
              }
            }} />
        </label>
      )}
      {/* The receipt of a menu action: a toast at the bottom centre of the window (S6). */}
      {note && createPortal(
        <div className="kx-toast" role="status" data-testid="knowledge-note">
          <span className="kx-toast-text">{note.text}</span>
          {note.action && <button type="button" className="kx-toast-act" onClick={() => { const a = note.action!; setNote(null); a.run(); }}>{note.action.label}</button>}
          <button type="button" className="kx-toast-x" aria-label={t('knowledge.dismiss')} onClick={() => setNote(null)}>×</button>
        </div>,
        document.body,
      )}
      <div className="wbx-scroll kx-scroll" data-testid="knowledge-explorer">
        {query ? hitList : p.phone ? phoneList : (<>
          {pinned.length > 0 && (
            <Section label={t('knowledge.pinned')} icon={<PinGlyph />}>{pinned.map((e) => row(e, null, `pin:${e.slug}`))}</Section>
          )}
          <Section label={t('knowledge.pages')}>
            {draftRow('')}
            {tree.roots.map((e) => row(e as KnowledgeListEntry, null, `root:${e.slug}`))}
            {tree.folders.map(folderBlock)}
          </Section>
          <TrashRow onRestored={(slug, name) => { p.onOpen(slug); say(t('knowledge.restored').replace('{name}', name)); }} onError={fail} />
        </>)}
      </div>

      {p.phone ? (
        <button type="button" className="kx-fab" aria-label={t('knowledge.newPage')} data-testid="knowledge-new-page"
          onClick={() => p.onNew(phoneFolder && phoneFolder !== 'features' && !phoneFolder.startsWith('features/') ? phoneFolder : '')}>
          <PlusGlyph />
        </button>
      ) : p.embedded ? (p.footSlot ? createPortal(foot, p.footSlot) : null) : foot}

      {menu && sheet && createPortal(<button type="button" className="wbx-sheet-scrim" aria-label={t('knowledge.dismiss')} onClick={closeMenu} />, document.body)}
      {menu && menuEntry && createPortal(
        <div className="wbx-menu kx-menu" role="menu" ref={menuRef} data-sheet={sheet ? '' : undefined} data-testid="knowledge-menu"
          style={sheet ? undefined : { position: 'fixed', top: menu.y, left: menu.x }}>
          {menu.page === 'move' ? (<>
            <MenuButton label={t('knowledge.menu.moveTo')} icon={<span className="wbx-back" aria-hidden><ChevronRightGlyph /></span>} autoFocus onClick={() => setMenu({ ...menu, page: 'main' })} />
            <div className="wbx-menu-sep" role="separator" />
            {targets.map((f) => (
              <MenuButton key={f || '(root)'} label={f ? prettyFolder(f.split('/').pop()!) : t('knowledge.pages')} icon={f ? <FolderGlyph /> : <PageGlyph />}
                indent={f ? f.split('/').length - 1 : 0}
                tag={folderOf(menu.slug) === f ? t('knowledge.menu.here') : undefined}
                disabled={folderOf(menu.slug) === f || move.isPending}
                onClick={() => doMove(menu.slug, f)} />
            ))}
          </>) : (<>
            <MenuButton label={t('knowledge.menu.open')} hint="↵" autoFocus onClick={() => { closeMenu(); p.onOpen(menu.slug); }} />
            <MenuButton label={menuEntry.pinned ? t('knowledge.unpin') : t('knowledge.pin')} icon={<PinGlyph />}
              onClick={() => { closeMenu(); patch.mutate({ slug: menu.slug, patch: { pinned: !menuEntry.pinned } }, { onError: fail }); }} />
            <MenuButton label={t('knowledge.menu.rename')} hint="F2" onClick={() => { closeMenu(); p.onRename(menu.slug); }} />
            {!diagram && <MenuButton label={t('knowledge.menu.moveTo')} icon={<FolderGlyph />} more onClick={() => setMenu({ ...menu, page: 'move' })} />}
            <MenuButton label={t('knowledge.menu.copyLink')} onClick={() => copyLink(menu.slug)} />
            {!diagram && (<>
              <div className="wbx-menu-sep" role="separator" />
              <MenuButton label={t('knowledge.menu.toTrash')} icon={<TrashGlyph />} danger onClick={() => doTrash(menu.slug)} />
            </>)}
          </>)}
        </div>,
        document.body,
      )}
    </aside>
  );
  return p.embedded && p.portalTarget ? createPortal(view, p.portalTarget) : view;
}

function HitRow({ hit, focused, current, onOpen, onHover }: { hit: SearchHit<KnowledgeListEntry>; focused: boolean; current: boolean; onOpen: () => void; onHover: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: 'nearest' }); }, [focused]);
  const s = hit.snippet;
  return (
    <button ref={ref} type="button" role="option" aria-selected={focused} className="kx-hit" data-focused={focused ? '' : undefined}
      data-current={current ? '' : undefined} onClick={onOpen} onMouseEnter={onHover}>
      <PageGlyph diagram={isDiagramEntry(hit.page)} />
      <span className="kx-hit-main">
        <span className="kx-hit-title">{hit.field === 'title' && s ? <>{s.before}<mark>{s.mark}</mark>{s.after}</> : (hit.page.name || hit.page.slug)}</span>
        {hit.field === 'title'
          ? <span className="kx-hit-snip">{[hit.page.pinned ? t('knowledge.pinned') : '', t('knowledge.field.title')].filter(Boolean).join(' · ')}</span>
          : s && <span className="kx-hit-snip">{s.before}<mark>{s.mark}</mark>{s.after}</span>}
      </span>
    </button>
  );
}

function TrashRow({ onRestored, onError }: { onRestored: (slug: string, name: string) => void; onError: (e: unknown) => void }) {
  const { t, locale } = useI18n();
  const { data: items, refetch } = useKnowledgeTrash();
  const restore = useRestoreKnowledge();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) void refetch(); }, [open, refetch]);
  if (!items || items.length === 0) return null;
  return (
    <div className="wbx-trash" data-open={open ? '' : undefined} data-testid="knowledge-trash">
      <button type="button" className="wbx-trash-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <TrashGlyph />
        <span className="wbx-trash-title">{t('knowledge.trash')}</span>
        <span className="wbx-trash-count">{items.length}</span>
        <span className="wbx-twisty" data-open={open ? '' : undefined}><ChevronRightGlyph /></span>
      </button>
      <div className="wbx-trash-fold" inert={!open}>
        <ul className="wbx-trash-list">
          {items.map((it) => (
            <li key={it.id} className="wbx-trash-row">
              <span className="wbx-trash-text">
                <span className="wbx-trash-name">{it.name}</span>
                <span className="wbx-trash-meta">{it.slug} · {new Date(it.deletedAt).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              </span>
              <button type="button" className="wbx-trash-restore" disabled={restore.isPending}
                onClick={() => restore.mutate(it.id, { onSuccess: (r) => onRestored(r.slug, it.name), onError })}>
                {t('knowledge.restore')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Section({ label, icon, children }: { label: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="wbx-sec">
      <div className="wbx-label">{icon}<span>{label}</span></div>
      {children}
    </section>
  );
}

function MenuButton({ label, onClick, disabled, danger, icon, autoFocus, hint, indent, tag, more }: {
  label: string; onClick: () => void; disabled?: boolean; danger?: boolean; icon?: ReactNode; autoFocus?: boolean;
  hint?: string; indent?: number; tag?: string; more?: boolean;
}) {
  return (
    <button type="button" role="menuitem" className={danger ? 'wbx-menu-item wbx-menu-item--danger' : 'wbx-menu-item'}
      style={indent ? { paddingLeft: `calc(var(--space-2) + ${indent * 16}px)` } : undefined}
      aria-haspopup={more ? 'menu' : undefined} disabled={disabled} autoFocus={autoFocus} onClick={onClick}>
      {icon ?? <span className="wbx-menu-noicon" aria-hidden />}
      <span className="wbx-menu-text">{label}</span>
      {hint && <kbd className="wbx-menu-hint">{hint}</kbd>}
      {tag && <span className="wbx-menu-tag">{tag}</span>}
      {more && <span className="wbx-menu-more" aria-hidden><ChevronRightGlyph /></span>}
    </button>
  );
}

/** A page: a sheet with a folded corner; a diagram page: a pen. */
export function PageGlyph({ diagram = false }: { diagram?: boolean }) {
  return diagram ? (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 13.5h6M11 2.5a1.4 1.4 0 0 1 2 2L5 12.5l-2.5.6.6-2.5Z" />
    </svg>
  ) : (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden>
      <path d="M4 1.8h5.2L12.5 5v9.2H4Z" /><path d="M9 1.8V5.2h3.4" />
    </svg>
  );
}

function SparkGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
      <path d="M8 2v3M8 11v3M2 8h3M11 8h3M3.8 3.8l2 2M10.2 10.2l2 2M3.8 12.2l2-2M10.2 5.8l2-2" />
    </svg>
  );
}
