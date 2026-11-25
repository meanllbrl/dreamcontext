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
import { useVault } from '../context/VaultContext';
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
import type { SaveStatus } from './knowledge/autosaveLogic';
import type { LinkTarget } from './knowledge/editorLogic';
import { KnowledgeExplorer, PageGlyph } from './knowledge/KnowledgeExplorer';
import { PageProps } from './knowledge/PageProps';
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
  const { data: entries, isLoading, isError, error } = useKnowledgeList();
  const patch = usePatchKnowledge();
  const create = useCreateKnowledge();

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
  const creatingFromBody = useRef(false);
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
    setSelected(null); setDraft({ folder }); setTitleFocus((n) => n + 1);
    setBodySession({ key: `draft:${Date.now()}`, slug: null });
    creatingFromBody.current = false;
  }, []);
  const rename = useCallback((slug: string) => { setDraft(null); setSelected(slug); setTitleFocus((n) => n + 1); }, []);
  const gone = useCallback((slug: string, movedTo?: string) => {
    setSelected((cur) => (cur === slug ? movedTo ?? null : cur));
  }, []);

  /** A frontmatter change; the rev it leaves is this device's own (Edited · You, C11). */
  const save = useCallback((slug: string, change: KnowledgePatch) => {
    patch.mutate({ slug, patch: change }, {
      onSuccess: (res) => { if (vault && res.entry.rev) writeLocal(savedRevKey(vault, slug), res.entry.rev); },
    });
  }, [patch, vault]);

  const commitDraftTitle = useCallback((name: string) => {
    if (!draft || !name.trim() || create.isPending || creatingFromBody.current) return;
    create.mutate({ folder: draft.folder, name: name.trim() }, {
      onSuccess: (res) => {
        if (vault && res.entry.rev) writeLocal(savedRevKey(vault, res.entry.slug), res.entry.rev);
        setBodySession((b) => ({ key: b.key, slug: res.entry.slug }));
        setDraft(null);
        setSelected(res.entry.slug);
      },
    });
  }, [draft, create, vault]);

  /** Body typed under an empty title (decision 6): the page is made then, as `untitled-<date>`. */
  const createFromBody = useCallback((body: string) => {
    // A titled create already out makes the file; the typed body is its first save, not a 2nd page.
    if (!draft || create.isPending || creatingFromBody.current) return;
    creatingFromBody.current = true;
    create.mutate({ folder: draft.folder, name: '', body }, {
      onSuccess: (res) => {
        if (vault && res.entry.rev) writeLocal(savedRevKey(vault, res.entry.slug), res.entry.rev);
        setBodySession((b) => ({ key: b.key, slug: res.entry.slug }));
        setDraft(null);
        setSelected(res.entry.slug);
      },
      onError: () => { creatingFromBody.current = false; },
    });
  }, [draft, create, vault]);

  /** The `[[` picker's "New page": made at the root, its slug linked. */
  const createLinked = useCallback(async (name: string): Promise<string | null> => {
    try {
      const res = await create.mutateAsync({ folder: '', name });
      if (vault && res.entry.rev) writeLocal(savedRevKey(vault, res.entry.slug), res.entry.rev);
      return res.entry.slug;
    } catch { return null; }
  }, [create, vault]);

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
  const query = inSidebar ? chrome.sidebarQuery : ownQuery;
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
  const statusText = patch.isPending || bodyStatus === 'saving' ? t('knowledge.saving')
    : bodyStatus === 'offline' ? t('knowledge.notSaved')
    : bodyStatus === 'too_large' ? t('knowledge.tooLarge')
    : bodyStatus === 'saved' ? t('knowledge.saved') : null;
  const status = statusText ? <span className="kn-status" role="status" data-testid="knowledge-save-status" data-state={bodyStatus}>{statusText}</span> : null;
  const bodyProps = {
    vault, phone, linkTargets, placeholder: t('knowledge.newHint'), onStatus: setBodyStatus,
    onWikilink: followWikilink, onOpenLink: openLink, onCreatePage: createLinked,
  };

  let main: React.ReactNode;
  if (draft) {
    main = (
      <PageFrame
        crumb={[draft.folder ? prettyFolder(draft.folder.split('/').pop()!) : t('knowledge.pages'), t('knowledge.untitled')]}
        phone={phone} onBack={() => setDraft(null)} actions={status}>
        <TitleField key={`draft:${draft.folder}`} value="" placeholder={t('knowledge.untitled')} focusKey={titleFocus}
          onCommit={commitDraftTitle} onCancel={() => setDraft(null)} />
        <div key="body" className="kn-body kn-body--draft">
          <PageBody key={editorKey} {...bodyProps} slug={null} file={null} onFirstText={createFromBody} />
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
