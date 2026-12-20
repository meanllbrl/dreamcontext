import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readDeviceShell, useIsNewShell } from '../lib/uxMode';
import {
  useCreateKnowledge, useKnowledge, useKnowledgeBacklinks, useKnowledgeList, useKnowledgeLiveRefresh, usePatchKnowledge,
  type KnowledgeEntry, type KnowledgePatch,
} from '../hooks/useKnowledge';
import type { Page } from '../components/layout/Sidebar';
import { useFocusTarget, type FocusTarget } from '../hooks/useFocusTarget';
import { usePublishOpenItem } from '../lib/openItem';
import { useI18n } from '../context/I18nContext';
import { useApi, useVault } from '../context/VaultContext';
import { useChromeSlots } from '../components/layout/chromeSlots';
import { useChrome } from '../components/layout/WindowChrome';
import { useIsMobile } from '../hooks/useIsMobile';
import { FullscreenOverlay } from '../components/layout/FullscreenOverlay';
import { MarkdownPreview } from '../components/core/MarkdownPreview';
import { SqlPreview } from '../components/core/SqlPreview';
import { ExcalidrawPreview } from '../components/core/ExcalidrawPreview';
import { isExcalidrawSlug } from '../lib/excalidraw';
import { knowledgeLinkTarget, isPdfHref } from '../lib/knowledgeLinks';
import { PdfViewer } from '../components/sleepy/chat/PdfViewer';
import { graphContentUrl } from '../api/client';
import { askAgent } from '../components/apps/askAgent';
import { useStatusModel, useTaskList } from '../hooks/useTasks';
import { useWhiteboardList } from '../hooks/useWhiteboards';
import { openExternalUrl } from '../lib/desktop';
import { isOpenableHref } from '../lib/markdownSanitize';
import { PageBody } from './knowledge/PageBody';
import { noteSent, leftBehind, newPageKeyPrefix, parseNewPageCopy, settleNewPage, type NewPageCopy, type SaveStatus } from './knowledge/autosaveLogic';
import { windowId } from './knowledge/useAutosave';
import { useRetryingWrites } from './knowledge/useRetryingWrites';
import { slugPath } from '../lib/knowledgeUrl';
import type { LinkTarget } from './knowledge/editorLogic';
import { KnowledgeExplorer, PageGlyph } from './knowledge/KnowledgeExplorer';
import { PageProps } from './knowledge/PageProps';
import { KnowledgeReach } from '../components/memory/KnowledgeReach';
import { useMemoryVersionNumber } from '../memory-v1/version';
import {
  editedBy, folderOf, isDiagramEntry, KNOWLEDGE_MENU_EVENT, lastPageKey, prettyFolder, savedRevKey,
  type KnowledgeMenuRequest,
} from './knowledge/knowledgeModel';
import './KnowledgePage.css';

// The tree helpers moved to knowledge/knowledgeModel.ts; re-exported for anything that imported them here.
export { buildKnowledgeTree, countTreeCards, leafName, type KnowledgeTreeNode } from './knowledge/knowledgeModel';

// Data-structures knowledge files store their schema as fenced ```sql blocks; every fence is joined
// so all CREATE TABLEs reach the ER view (a first, comment-only fence once yielded zero entities).
const SQL_FENCE = /```sql\s*\n([\s\S]*?)```/gi;

function extractSchemaSql(slug: string, content: string): string | null {
  if (!slug.startsWith('data-structures/')) return null;
  const blocks = [...content.matchAll(SQL_FENCE)].map(m => m[1]);
  return blocks.length > 0 ? blocks.join('\n\n') : null;
}

const readLocal = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const writeLocal = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };
/** The page id a draft page is made under (C5): sent again on a retry, it answers the same page. */
const newPageId = (): string => {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const r = new Uint8Array(12);
  crypto.getRandomValues(r);
  return `know_${Array.from(r, (n) => abc[n % abc.length]).join('')}`;
};
const dropLocal = (key: string): void => { try { localStorage.removeItem(key); } catch { /* private mode */ } };

interface KnowledgePageProps {
  focus?: FocusTarget;
  /** A link to a task or a board (Linked here) opens on its own page. */
  onNavigate?: (page: Page, id?: string) => void;
}

/**
 * Knowledge as a notebook (knowledge-jakob S1, S8): the project's pages in the explorer (the window
 * sidebar under the project's row in the new shell, the page's own left column elsewhere, the whole
 * screen on a phone), one page open at a time: crumb, title, summary, properties, body, what links
 * here. A new page is a draft until its title is typed; no file exists before that.
 */
export function KnowledgePage({ focus, onNavigate }: KnowledgePageProps = {}) {
  const { t } = useI18n();
  const { vault, bus, isActive } = useVault();
  const inSidebar = useIsNewShell() && !readDeviceShell();
  const slots = useChromeSlots();
  const chrome = useChrome();
  const phone = useIsMobile();
  const memoryV2 = useMemoryVersionNumber() === 2;
  const { data: entries, isLoading, isError, error } = useKnowledgeList();
  const patch = usePatchKnowledge();
  const create = useCreateKnowledge();
  const queryClient = useQueryClient();
  const api = useApi();

  // The last page read in this project opens with the tab (criterion 1); a focus target wins.
  const [selected, setSelected] = useState<string | null>(() => (focus?.id ? null : vault ? readLocal(lastPageKey(vault)) : null));
  const [draft, setDraft] = useState<{ folder: string } | null>(null);
  const [ownQuery, setOwnQuery] = useState('');
  const [titleFocus, setTitleFocus] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  /** A PDF the open note links to, opened at full window (see {@link PdfViewer}). */
  const [pdf, setPdf] = useState<{ path: string; src: string; label: string } | null>(null);
  /** The body editor's mount: one per page, kept when a new page gets its file (caret and typing stay). */
  const [bodySession, setBodySession] = useState<{ key: string; slug: string | null }>({ key: 'none', slug: null });
  const [bodyStatus, setBodyStatus] = useState<SaveStatus>('idle');
  /** The open draft page: its text, and whether its file is being made or exists (see ensurePage). */
  const draftRef = useRef<{ folder: string; session: string; id: string; title: string; body: string; creating: boolean; slug: string | null; sent: { bodies: string[]; names: string[] } } | null>(null);
  useEffect(() => { if (!draft) draftRef.current = null; }, [draft]);
  const writes = useRetryingWrites();
  const [notice, setNotice] = useState<string | null>(null);
  /** Above the title: where the page body puts its S7 and kept-draft banners (the approved frame). */
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null);
  const { data: tasks } = useTaskList();
  const { data: boards } = useWhiteboardList();

  // Open the page the ⌘K palette / Brain map navigated to.
  useFocusTarget(focus, (slug) => {
    setSelected(slug);
    setDraft(null);
  });

  const { data: detail, isPending: detailPending, isError: detailError } = useKnowledge(selected ?? '');
  // The open page, for the window's places (navigation B, C4): the focus target opens it again.
  // Only a page the list has (an unknown slug opens nothing, so it is never published).
  const selectedEntry = selected ? entries?.find((e) => e.slug === selected) ?? null : null;
  usePublishOpenItem(bus, 'knowledge', selectedEntry ? selectedEntry.slug : null, detail?.name ?? selectedEntry?.name ?? null);

  // A remembered page that no longer exists opens nothing.
  useEffect(() => {
    if (selected && entries && !selectedEntry && !detail && detailError) setSelected(null);
  }, [selected, entries, selectedEntry, detail, detailError]);
  useEffect(() => {
    if (vault && selectedEntry) writeLocal(lastPageKey(vault), selectedEntry.slug);
  }, [vault, selectedEntry]);
  useEffect(() => { setFullscreen(false); }, [selected]);

  // Live-refresh the open page when its file changes on disk (Claude writing it, a board export).
  const selectedListMtime = useMemo(() => entries?.find(e => e.slug === selected)?.mtime, [entries, selected]);
  useKnowledgeLiveRefresh(selected, selectedListMtime, detail?.mtime);

  const open = useCallback((slug: string) => { setDraft(null); setSelected(slug); }, []);
  const startNew = useCallback((folder: string) => {
    const session = `draft:${Date.now()}`;
    draftRef.current = { folder, session, id: newPageId(), title: '', body: '', creating: false, slug: null, sent: { bodies: [], names: [] } };
    setSelected(null); setDraft({ folder }); setTitleFocus((n) => n + 1);
    setBodySession({ key: session, slug: null });
  }, []);
  const rename = useCallback((slug: string) => { setDraft(null); setSelected(slug); setTitleFocus((n) => n + 1); }, []);
  const gone = useCallback((slug: string, movedTo?: string) => {
    setSelected((cur) => (cur === slug ? movedTo ?? null : cur));
  }, []);

  /**
   * POST a new page. Its folder gone (moved or deleted meanwhile: 404) makes it at the root
   * instead, under the same id: the words are never refused for where they were going.
   */
  const createPage = useCallback(async (req: { folder: string; name: string; body: string; id?: string }) => {
    try {
      return { res: await create.mutateAsync(req), folder: req.folder };
    } catch (e) {
      const st = (e as { status?: unknown }).status;
      if (req.folder === '' || st !== 404) throw e;
      return { res: await create.mutateAsync({ ...req, folder: '' }), folder: '' };
    }
  }, [create]);

  /** A frontmatter change; the rev it leaves is this device's own (Edited · You, C11). Retried, never silent. */
  const save = useCallback((slug: string, change: KnowledgePatch) => {
    void writes.run(`patch:${slug}:${Object.keys(change).sort().join(',')}`, async () => {
      const res = await patch.mutateAsync({ slug, patch: change });
      if (vault && res.entry.rev) writeLocal(savedRevKey(vault, slug), res.entry.rev);
      return res;
    });
  }, [patch, vault, writes]);

  /**
   * Every create answer (made now, or an earlier try's page whose answer was lost) goes through
   * here: the page is compared with what this Mac holds (settleNewPage) and brought to it, a body
   * save as a merge on the server, then the name. True only once the page holds every word and
   * the title: the copy on this Mac is dropped then, never before.
   */
  const settleCreated = useCallback(async (
    slug: string, entry: KnowledgeEntry, held: { title: string; body: string }, sent: { bodies: string[]; names: string[] },
  ): Promise<boolean> => {
    if (vault && entry.rev) writeLocal(savedRevKey(vault, slug), entry.rev);
    const owed = settleNewPage(entry, held, sent);
    if (owed.body) {
      const req = owed.body;
      const ok = await writes.run(`body:${slug}`, async () => {
        const r = await api.send<{ rev?: string; error?: string }>('PUT', `/knowledge/${slugPath(slug)}/body`, req);
        if (r.status !== 200) throw Object.assign(new Error('save'), { status: r.status, code: r.data?.error ?? '' });
        if (vault && r.data?.rev) writeLocal(savedRevKey(vault, slug), r.data.rev);
        return r;
      });
      if (!ok) return false;
      void queryClient.invalidateQueries({ queryKey: ['knowledge', slug] });
    }
    if (owed.name) {
      const name = owed.name;
      const ok = await writes.run(`patch:${slug}:name`, async () => {
        const res = await patch.mutateAsync({ slug, patch: { name } });
        if (vault && res.entry.rev) writeLocal(savedRevKey(vault, slug), res.entry.rev);
        return res;
      });
      if (!ok) return false;
    }
    return true;
  }, [vault, writes, api, patch, queryClient]);

  /** The local copy of the open draft page (C9 for new pages): written at every change and every try. */
  const keepNewCopy = useCallback(() => {
    const d = draftRef.current;
    if (!vault || !d) return;
    const { title, body } = d;
    if (!title.trim() && !body.trim()) { dropLocal(newPageKeyPrefix(vault) + d.session); return; }
    const copy: NewPageCopy = {
      folder: d.folder, title, body, at: Date.now(), win: windowId, mount: d.session, id: d.id,
      sentBodies: d.sent.bodies, sentNames: d.sent.names,
    };
    writeLocal(newPageKeyPrefix(vault) + d.session, JSON.stringify(copy));
  }, [vault]);

  /**
   * The one way a draft page gets its file: its title committed, or its body typed under an empty
   * title (decision 6, `untitled-<date>`). Each try sends the latest title and body under the
   * draft's own page id, so a create whose answer was lost answers the same page when sent again
   * (never a second page); offline or a server error retries by itself while the copy on this Mac
   * holds every word.
   */
  const ensurePage = useCallback(() => {
    const d = draftRef.current;
    if (!d || d.creating || d.slug) return;
    if (!d.title.trim() && !d.body.trim()) return;
    d.creating = true;
    void writes.run(`create:${d.session}`, async () => {
      const name = d.title.trim();
      const body = d.body;
      noteSent(d.sent, body, name);
      keepNewCopy();
      const res = await createPage({ folder: d.folder, name, body, id: d.id });
      d.folder = res.folder;
      return res.res;
    }).then(async (res) => {
      d.creating = false;
      if (!res) return;
      const slug = res.entry.slug;
      d.slug = slug;
      const key = vault ? newPageKeyPrefix(vault) + d.session : null;
      if (draftRef.current === d && res.entry.body !== undefined && d.sent.bodies.includes(res.entry.body)) {
        // Still on it, and the page holds a body this Mac sent (nobody else wrote it): the page
        // opens in the same editor mount, whose autosave saves every word the page does not hold
        // yet; only the name is settled here.
        if (key) dropLocal(key);
        setBodySession((b) => ({ key: b.key, slug }));
        setDraft(null);
        setSelected(slug);
        void settleCreated(slug, res.entry, { title: d.title, body: res.entry.body }, d.sent);
        return;
      }
      // He left before the answer, or the page changed on disk since a try: the page's text is
      // kept and what this Mac holds is added to it (settleNewPage); the copy goes only once the
      // page holds it, and never while words typed meanwhile are not in it.
      const held = { title: d.title, body: d.body };
      const ok = await settleCreated(slug, res.entry, held, d.sent);
      if (ok && key && d.body === held.body && d.title === held.title) dropLocal(key);
      if (draftRef.current === d) {
        // The editor reopens on the page as it is on disk now.
        setBodySession({ key: 'none', slug: null });
        setDraft(null);
        setSelected(slug);
      }
    });
  }, [vault, writes, keepNewCopy, createPage, settleCreated]);

  const commitDraftTitle = useCallback((name: string) => {
    const d = draftRef.current;
    if (!d) return;
    d.title = name;
    keepNewCopy();
    ensurePage();
  }, [keepNewCopy, ensurePage]);

  /** Every body change while the draft has no file: kept on this Mac, and it makes the page. */
  const onNewText = useCallback((body: string) => {
    const d = draftRef.current;
    if (!d) return;
    d.body = body;
    keepNewCopy();
    if (body.trim()) ensurePage();
  }, [keepNewCopy, ensurePage]);

  // Copies LEFT on this Mac by a draft page whose create never landed (a reload, a crash, the app
  // closed while offline): the page is made now, with every word kept.
  useEffect(() => {
    if (!vault) return;
    const prefix = newPageKeyPrefix(vault);
    let keys: string[] = [];
    try { keys = Object.keys(localStorage).filter((k) => k.startsWith(prefix)); } catch { return; }
    for (const k of keys) {
      const copy = parseNewPageCopy(readLocal(k));
      if (!copy || (!copy.title.trim() && !copy.body.trim())) { dropLocal(k); continue; }
      if (!leftBehind(copy, { win: windowId, mount: draftRef.current?.session ?? '' })) continue;
      void writes.run(`restore:${k}`, async () => {
        const sent = { bodies: copy.sentBodies ?? [], names: copy.sentNames ?? [] };
        noteSent(sent, copy.body, copy.title.trim());
        copy.sentBodies = sent.bodies; copy.sentNames = sent.names;
        writeLocal(k, JSON.stringify({ ...copy, at: Date.now(), win: windowId }));
        const r = await createPage({ folder: copy.folder, name: copy.title.trim(), body: copy.body, id: copy.id });
        copy.folder = r.folder;
        return r.res;
      }).then(async (res) => {
        if (res && await settleCreated(res.entry.slug, res.entry, copy, { bodies: copy.sentBodies ?? [], names: copy.sentNames ?? [] })) dropLocal(k);
      });
    }
    // Once per project open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault]);

  /** The `[[` picker's "New page": made at the root, its slug linked; a failure says so. */
  const createLinked = useCallback(async (name: string): Promise<string | null> => {
    try {
      const res = await create.mutateAsync({ folder: '', name });
      if (vault && res.entry.rev) writeLocal(savedRevKey(vault, res.entry.slug), res.entry.rev);
      return res.entry.slug;
    } catch {
      setNotice(t('knowledge.linkPageFailed'));
      return null;
    }
  }, [create, vault, t]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(id);
  }, [notice]);

  /** Everything `[[` can link (S5): pages and features, tasks, boards. */
  const linkTargets = useMemo<LinkTarget[]>(() => [
    ...(entries ?? []).map((e) => ({ kind: (e.type === 'feature' || e.slug.startsWith('features/') ? 'feature' : 'page') as LinkTarget['kind'], slug: e.slug, name: e.name, pinned: e.pinned })),
    ...(tasks ?? []).map((tk) => ({ kind: 'task' as const, slug: tk.slug, name: tk.name })),
    ...(boards ?? []).map((b) => ({ kind: 'board' as const, slug: b.slug, name: b.name })),
  ], [entries, tasks, boards]);

  /** A `[[link]]` opens a page here, else the task or the board it names. */
  const followWikilink = useCallback((target: string) => {
    const slug = target.replace(/\.md$/, '').replace(/^(_dream_context\/)?knowledge\//, '');
    if (entries?.some((e) => e.slug === slug)) { open(slug); return; }
    if (tasks?.some((tk) => tk.slug === slug)) { onNavigate?.('tasks', slug); return; }
    if (boards?.some((b) => b.slug === slug)) { onNavigate?.('whiteboards', slug); return; }
    open(slug);
  }, [entries, tasks, boards, open, onNavigate]);

  /** A link in the body (C8): a PDF beside the page opens in the viewer, the web in the browser. */
  const openLink = useCallback((href: string) => {
    if (!isOpenableHref(href)) return;
    if (/^(https?:|mailto:)/i.test(href)) { void openExternalUrl(href); return; }
    const target = selected ? knowledgeLinkTarget(selected, href) : null;
    if (!target) return;
    if (isPdfHref(href)) {
      setPdf({ path: `_dream_context/${target}`, src: graphContentUrl(vault, target, { raw: true }), label: target.split('/').pop() || target });
      return;
    }
    const page = /^knowledge\/(.+)\.md$/.exec(target);
    if (page) { open(page[1]); return; }
    window.open(graphContentUrl(vault, target, { raw: true }), '_blank', 'noopener,noreferrer');
  }, [selected, vault, open]);

  /**
   * A click anywhere in the rendered page, caught for the links the app can give a meaning to: a
   * PDF the page cites opens in the full-window viewer Chat opens one in. Not gated on
   * `defaultPrevented`: the app-wide link guard runs in the capture phase and has already
   * prevented exactly these links from navigating the app away.
   */
  const handleContentClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const anchor = (e.target as HTMLElement | null)?.closest?.('a[href]');
    const href = anchor?.getAttribute('href');
    if (!href || !isPdfHref(href) || !selected) return;
    const target = knowledgeLinkTarget(selected, href);
    if (!target) return;
    e.preventDefault();
    setPdf({
      path: `_dream_context/${target}`,
      src: graphContentUrl(vault, target, { raw: true }),
      label: anchor?.textContent?.trim() || target.split('/').pop() || target,
    });
  };

  if (isLoading) return <div className="loading" data-loading="">{t('common.loading')}</div>;
  if (isError) return <div className="error-state">{t('knowledge.loadFailed')} {error?.message}</div>;

  const list = entries ?? [];
  const query = inSidebar ? (isActive ? chrome.sidebarQuery : '') : ownQuery;
  const pageOpen = !!(selected || draft);
  const explorer = (
    <KnowledgeExplorer
      entries={list}
      openSlug={selected}
      draftFolder={draft ? draft.folder : null}
      query={query}
      onQuery={inSidebar ? undefined : setOwnQuery}
      onOpen={open}
      onNew={startNew}
      onRename={rename}
      onGone={gone}
      embedded={inSidebar}
      portalTarget={inSidebar && isActive ? slots.boards ?? null : null}
      footSlot={slots.boardsFoot ?? null}
      phone={phone}
      hidden={phone && pageOpen}
    />
  );

  const diagram = detail ? isDiagramEntry(detail) || !!detail.readOnly : false;
  const renderBody = (doc: KnowledgeEntry) => {
    if (isExcalidrawSlug(doc.slug)) return <ExcalidrawPreview content={doc.content} slug={doc.slug} />;
    const schemaSql = extractSchemaSql(doc.slug, doc.content);
    if (schemaSql) return <SqlPreview content={schemaSql} />;
    return <MarkdownPreview content={doc.body ?? doc.content} onWikilink={(target) => open(target.replace(/\.md$/, ''))} />;
  };

  const editorKey = draft ? bodySession.key : selected && bodySession.slug === selected ? bodySession.key : selected ?? 'none';
  const statusText = notice ? notice
    : writes.failing || bodyStatus === 'offline' ? t('knowledge.notSaved')
    : writes.failed ? t('knowledge.saveFailed')
    : patch.isPending || create.isPending || bodyStatus === 'saving' ? t('knowledge.saving')
    : bodyStatus === 'too_large' ? t('knowledge.tooLarge')
    : bodyStatus === 'saved' ? t('knowledge.saved') : null;
  const status = statusText ? <span className="kn-status" role="status" data-testid="knowledge-save-status" data-state={writes.failing ? 'offline' : bodyStatus}>{statusText}</span> : null;
  const bodyProps = {
    vault, phone, linkTargets, placeholder: t('knowledge.newHint'), onStatus: setBodyStatus, bannerSlot,
    onWikilink: followWikilink, onOpenLink: openLink, onCreatePage: createLinked,
  };

  let main: React.ReactNode;
  if (draft) {
    main = (
      <PageFrame
        crumb={[draft.folder ? prettyFolder(draft.folder.split('/').pop()!) : t('knowledge.pages'), t('knowledge.untitled')]}
        phone={phone} onBack={() => setDraft(null)} actions={status}>
        <div ref={setBannerSlot} className="kn-banner-slot" />
        <TitleField key={`draft:${draft.folder}`} value="" placeholder={t('knowledge.untitled')} focusKey={titleFocus}
          onCommit={commitDraftTitle} onCancel={() => setDraft(null)} />
        <div key="body" className="kn-body kn-body--draft">
          <PageBody key={editorKey} {...bodyProps} slug={null} file={null} onNewText={onNewText} />
        </div>
      </PageFrame>
    );
  } else if (!selected) {
    main = phone ? null : <div className="kn-empty"><PageGlyph /><p>{t('knowledge.emptyPick')}</p></div>;
  } else if (!detail) {
    main = <div className="kn-empty" data-loading={detailPending && !detailError ? '' : undefined}>{detailError ? t('knowledge.pageGone') : t('common.loading')}</div>;
  } else {
    const folder = folderOf(detail.slug);
    const savedRev = vault ? readLocal(savedRevKey(vault, detail.slug)) : null;
    main = (
      <PageFrame
        crumb={[...(folder ? [prettyFolder(folder.split('/').pop()!)] : [t('knowledge.pages')]), detail.name]}
        phone={phone} onBack={() => setSelected(null)}
        actions={<>
          {status}
          <button type="button" className="kn-icon-btn" data-active={detail.pinned ? '' : undefined}
            aria-pressed={detail.pinned} aria-label={detail.pinned ? t('knowledge.unpin') : t('knowledge.pin')} title={detail.pinned ? t('knowledge.unpin') : t('knowledge.pin')}
            onClick={() => save(detail.slug, { pinned: !detail.pinned })}>
            <PinIcon />
          </button>
          <button type="button" className="kn-icon-btn" aria-label={t('knowledge.askClaude')} title={t('knowledge.askClaude')} data-testid="knowledge-ask"
            onClick={() => askAgent(bus, t('knowledge.askText').replace('{path}', () => `_dream_context/knowledge/${detail.slug}.md`).replace('{name}', () => detail.name),
              { fallback: { vault: vault ?? '', title: detail.name } })}>
            <AskIcon />
          </button>
          {diagram && (
            <button type="button" className="kn-icon-btn core-expand-btn" aria-label={t('knowledge.fullscreen')} title={t('knowledge.fullscreen')}
              onClick={() => setFullscreen(true)}>⛶</button>
          )}
          <button type="button" className="kn-icon-btn" aria-label={t('knowledge.more')} title={t('knowledge.more')} aria-haspopup="menu" data-testid="knowledge-page-more"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              window.dispatchEvent(new CustomEvent<KnowledgeMenuRequest>(KNOWLEDGE_MENU_EVENT, { detail: { slug: detail.slug, x: r.right - 248, y: r.bottom + 4 } }));
            }}>
            <MoreIcon />
          </button>
        </>}>
        <div ref={setBannerSlot} className="kn-banner-slot" />
        {diagram ? (
          <h1 className="kn-title kn-title--static">{detail.name}</h1>
        ) : (
          <TitleField key={detail.slug} value={detail.name} placeholder={t('knowledge.untitled')} focusKey={titleFocus}
            onCommit={(name) => { if (name.trim() && name.trim() !== detail.name) save(detail.slug, { name: name.trim() }); }} />
        )}
        {!diagram && (
          <SummaryField key={`s:${detail.slug}`} value={detail.description ?? ''} placeholder={t('knowledge.summaryPlaceholder')}
            onCommit={(d) => { if (d !== (detail.description ?? '')) save(detail.slug, { description: d }); }} />
        )}
        <PageProps
          type={detail.type}
          tags={detail.tags ?? []}
          allEntries={list}
          edited={detail.mtime ? { by: editedBy(detail.rev, savedRev), mtime: detail.mtime } : null}
          readOnly={diagram}
          onTags={(tags) => save(detail.slug, { tags })}
        />
        {memoryV2 && !diagram && (
          <KnowledgeReach key={`r:${detail.slug}`} slug={detail.slug} paths={detail.paths ?? []} onSaved={(entry) => {
            // The tag write rewrote the frontmatter: the page adopts the new rev and body like a save.
            queryClient.setQueryData(['knowledge', entry.slug], { entry });
            if (vault && entry.rev) writeLocal(savedRevKey(vault, entry.slug), entry.rev);
          }} />
        )}
        {diagram && <p className="kn-hint kn-hint--note">{t('knowledge.readOnly')}</p>}
        {/* One render site for the body: the fixed-position overlay replaces the page copy, so a
            diagram is never mounted twice (a double excalidraw export, duplicate mermaid ids). */}
        {fullscreen ? (
          <FullscreenOverlay label={detail.name} onClose={() => setFullscreen(false)}>
            <div style={{ display: 'contents' }} onClick={handleContentClick}>{renderBody(detail)}</div>
          </FullscreenOverlay>
        ) : (
          <div key="body" className="kn-body" onClick={diagram ? handleContentClick : undefined}>
            {diagram ? renderBody(detail) : (
              <PageBody key={editorKey} {...bodyProps} slug={detail.slug}
                file={detail.rev !== undefined ? { rev: detail.rev, body: detail.body ?? '' } : null} />
            )}
          </div>
        )}
        <LinkedHere slug={detail.slug} onOpen={open} onNavigate={onNavigate} />
      </PageFrame>
    );
  }

  return (
    <div className="kn" data-phone={phone ? '' : undefined} data-sidebar={inSidebar ? '' : undefined} data-page-open={pageOpen ? '' : undefined}>
      {explorer}
      {(!phone || pageOpen) && <div className="kn-main">{main}</div>}
      {/* Portalled to `<body>` by the viewer itself, so it covers the window, above a fullscreen diagram. */}
      {pdf && <PdfViewer path={pdf.path} src={pdf.src} label={pdf.label} onClose={() => setPdf(null)} />}
    </div>
  );
}

/** The open page's frame: crumb and actions on top (a back button on a phone), the page column below. */
function PageFrame({ crumb, actions, phone, onBack, children }: {
  crumb: string[]; actions?: React.ReactNode; phone: boolean; onBack: () => void; children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <article className="kn-page" data-testid="knowledge-page">
      <header className="kn-top">
        {phone ? (
          <button type="button" className="kn-back" onClick={onBack}><BackIcon />{t('knowledge.back')}</button>
        ) : (
          <nav className="kn-crumb" aria-label={t('knowledge.title')}>
            {crumb.map((c, i) => (
              <span key={i} className="kn-crumb-part" aria-current={i === crumb.length - 1 ? 'page' : undefined}>{c}</span>
            ))}
          </nav>
        )}
        <div className="kn-actions">{actions}</div>
      </header>
      <div className="kn-scroll">
        <div className="kn-col">{children}</div>
      </div>
    </article>
  );
}

/** The page's title: a heading you type into; Enter or leaving it saves, Escape puts it back. */
function TitleField({ value, placeholder, focusKey, onCommit, onCancel }: {
  value: string; placeholder: string; focusKey: number; onCommit: (v: string) => void; onCancel?: () => void;
}) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { setV(value); }, [value]);
  const first = useRef(focusKey);
  useEffect(() => {
    if (focusKey === first.current && value) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps -- a rename asks once per press
  useAutoHeight(ref, v);
  return (
    <textarea ref={ref} className="kn-title" rows={1} value={v} placeholder={placeholder} aria-label={placeholder} data-testid="knowledge-title"
      maxLength={200}
      onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={(e) => {
        // Enter only leaves the field: the blur commits, once (Enter + blur both committing made a page twice).
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.preventDefault(); setV(value); if (onCancel && !value) onCancel(); else e.currentTarget.blur(); }
      }}
      onBlur={() => { if (v !== value) onCommit(v); }} />
  );
}

/** The one-line summary under the title (Claude finds the page by it). */
function SummaryField({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { setV(value); }, [value]);
  useAutoHeight(ref, v);
  return (
    <textarea ref={ref} className="kn-summary" rows={1} value={v} placeholder={placeholder} aria-label={placeholder} data-testid="knowledge-summary"
      maxLength={300}
      onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { e.preventDefault(); setV(value); }
      }}
      onBlur={() => { if (v.trim() !== value) onCommit(v.trim()); }} />
  );
}

function useAutoHeight(ref: React.RefObject<HTMLTextAreaElement | null>, value: string): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

/** "Linked here" (C10): pages, features, tasks (with status) and boards that link to this page. */
function LinkedHere({ slug, onOpen, onNavigate }: { slug: string; onOpen: (slug: string) => void; onNavigate?: (page: Page, id?: string) => void }) {
  const { t } = useI18n();
  const { data: links } = useKnowledgeBacklinks(slug);
  const sm = useStatusModel();
  if (!links || links.length === 0) return null;
  return (
    <section className="kn-linked" data-testid="knowledge-linked">
      <h2 className="kn-linked-head">{t('knowledge.linkedHere')} · {links.length}</h2>
      <ul className="kn-linked-list">
        {links.map((l) => (
          <li key={`${l.kind}:${l.slug}`}>
            <button type="button" className="kn-linked-row" onClick={() => {
              if (l.kind === 'page' || l.kind === 'feature') onOpen(l.slug);
              else onNavigate?.(l.kind === 'task' ? 'tasks' : 'whiteboards', l.slug);
            }}>
              <LinkKindIcon kind={l.kind} />
              <span className="kn-linked-name">{l.name}</span>
              <span className="kn-linked-kind">{[t(`knowledge.kind.${l.kind}`), l.status ? (['todo', 'in_progress', 'in_review', 'completed'].includes(l.status) ? t(`tasks.${l.status}`) : sm.labelOf(l.status)) : null].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LinkKindIcon({ kind }: { kind: 'page' | 'feature' | 'task' | 'board' }) {
  const d = kind === 'task' ? 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM5.8 8.1l1.6 1.6 2.9-3.2'
    : kind === 'feature' ? 'M3.5 14V2.5M3.5 3h8l-1.6 2.6L11.5 8.2h-8'
      : kind === 'board' ? 'M2.5 3.5h11v9h-11ZM4.5 10.5l2.5-3 2 2 1.5-1.5 1.5 2.5'
        : 'M4 1.8h5.2L12.5 5v9.2H4ZM9 1.8V5.2h3.4';
  return <svg className="kn-linked-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}

function PinIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5" /></svg>;
}
function AskIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M2.5 3.5h11v7.5H7L4 13.5V11H2.5Z" /></svg>;
}
function MoreIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>;
}
function BackIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>;
}
