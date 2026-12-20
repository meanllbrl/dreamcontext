import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents } from '../../../hooks/useAgents';
import { openExternalUrl } from '../../../lib/desktop';
import { memberNameParts } from './MemberPanel';
import { setMemberTab } from './memberTabs';
import { ReadFailedLine, TodaySection } from './TodaySection';
import './MemberFiles.css';

/** The viewers (C3) load on the first press: the PDF and board viewers are heavy. */
const MediaOpener = lazy(() => import('./MemberFilesOpener'));

/**
 * A member's "Files and media" (plan uye-medya-gecmisi, option A; WhatsApp's "Media, links and
 * docs"): the four newest on Overview, "N ›" opens the whole list in the panel with chips per kind
 * and date groups. Everything opens in the app's own viewers: pictures, pages, boards and PDFs full
 * screen as a stage card does, documents and clips in the side panel, links in the browser. The
 * server lists only files the file route would serve (`GET /api/agents/:slug/media`); the client
 * never classifies a path again.
 */

// ── The wire shape (mirrors src/lib/agents/member-media.ts) ─────────────────────────────────────

export type MediaBucket = 'media' | 'docs' | 'boards' | 'pages' | 'links';
export type MediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'board' | 'text' | 'link';
export type MediaOrigin =
  | { type: 'chat' }
  | { type: 'routine'; routine: string; label: string }
  | { type: 'task'; task: string; label: string };
export interface MediaItem {
  id: string;
  bucket: MediaBucket;
  kind: MediaKind;
  path?: string;
  url?: string;
  name: string;
  at: string;
  size?: number;
  origin: MediaOrigin;
}
export interface MemberMedia { items: MediaItem[]; counts: Record<MediaBucket, number> }

export const MEDIA_BUCKETS: readonly MediaBucket[] = ['media', 'docs', 'boards', 'pages', 'links'];
export type MediaChip = 'all' | MediaBucket;
/** How many Overview shows. */
export const FILES_ROW_TILES = 4;

export function useMemberMedia(slug: string) {
  const api = useApi();
  const { vault } = useVaultId();
  return useQuery({
    queryKey: ['member-media', vault, slug],
    queryFn: () => api.get<MemberMedia>(`/agents/${encodeURIComponent(slug)}/media`),
    staleTime: 30_000,
    refetchOnMount: 'always',
    retry: 0,
  });
}

// ── Pure parts ──────────────────────────────────────────────────────────────────────────────────

/** Where a kind opens (C3). One exhaustive switch: a new kind fails the type check here. */
export function openTargetOf(kind: MediaKind): 'fullscreen' | 'panel' | 'external' {
  switch (kind) {
    case 'image': case 'html': case 'board': case 'pdf': return 'fullscreen';
    case 'text': case 'video': case 'audio': return 'panel';
    case 'link': return 'external';
    default: {
      const never: never = kind;
      return never;
    }
  }
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The date group an item falls in: Today, This week (last 7 days), a month this year, a year. */
export function dateGroupOf(iso: string, now: Date, locale: string): { key: string; label: string | null } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { key: 'older', label: null };
  const day = startOfDay(d);
  const today = startOfDay(now);
  if (day >= today) return { key: 'today', label: null };
  if (day > today - 7 * 86_400_000) return { key: 'week', label: null };
  if (d.getFullYear() === now.getFullYear()) return { key: `m${d.getMonth()}`, label: d.toLocaleDateString(locale, { month: 'long' }) };
  return { key: `y${d.getFullYear()}`, label: String(d.getFullYear()) };
}

/** "10:12" today, "Tue" this week, "28 Nov" this year, else "28 Nov 2025". */
export function whenWord(iso: string, locale: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = startOfDay(d);
  const today = startOfDay(now);
  if (day >= today) return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (day > today - 7 * 86_400_000) return d.toLocaleDateString(locale, { weekday: 'short' });
  return d.toLocaleDateString(locale, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function itemsOf(items: readonly MediaItem[], chip: MediaChip): MediaItem[] {
  return chip === 'all' ? [...items] : items.filter((i) => i.bucket === chip);
}

/** Lists for Docs and Links, a grid for everything else (WhatsApp's split). */
export const isListChip = (chip: MediaChip): boolean => chip === 'docs' || chip === 'links';

function extOf(item: MediaItem): string {
  const n = (item.path ?? item.name).toLowerCase();
  if (n.endsWith('.excalidraw.md')) return 'board';
  const dot = n.lastIndexOf('.');
  return dot > 0 ? n.slice(dot + 1) : '';
}

function hostOf(url: string | undefined): string {
  try { return url ? new URL(url).host : ''; } catch { return ''; }
}

function sizeWord(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Pieces ──────────────────────────────────────────────────────────────────────────────────────

type T = (k: string) => string;

/** The type card's word: "Video", "Page", "PDF", "Markdown", "CSV"… */
function typeWord(item: MediaItem, t: T): string {
  if (item.kind === 'text') {
    const ext = extOf(item);
    return ext === 'md' ? t('superStage.member.files.kind.markdown') : ext === 'txt' ? t('superStage.member.files.kind.text') : ext.toUpperCase();
  }
  return t(`superStage.member.files.kind.${item.kind}`);
}

/** The list badge: MD, PDF, CSV, or an arrow for a link. */
function badgeWord(item: MediaItem): string {
  if (item.kind === 'link') return '↗';
  const ext = extOf(item);
  return ext === 'board' ? 'BRD' : ext.toUpperCase().slice(0, 4);
}

function Glyph({ kind }: { kind: MediaKind }) {
  const p = { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  switch (kind) {
    case 'video': return <svg {...p}><circle cx="10" cy="10" r="7.5" /><path d="M8.5 7v6l5-3z" /></svg>;
    case 'audio': return <svg {...p}><path d="M8 14V5l8-1.5v9" /><circle cx="6" cy="14" r="2" /><circle cx="14" cy="12.5" r="2" /></svg>;
    case 'html': return <svg {...p}><rect x="2.5" y="4" width="15" height="12" rx="2" /><path d="M2.5 7.5h15M8 10.5l-1.5 1.5L8 13.5M12 10.5l1.5 1.5-1.5 1.5" /></svg>;
    case 'board': return <svg {...p}><rect x="3" y="3.5" width="14" height="13" rx="2" /><path d="M5.5 13l3-3.5 2.5 2 3.5-4.5" /></svg>;
    case 'link': return <svg {...p}><path d="M7 13l6-6M8 7h5v5" /></svg>;
    default: return <svg {...p}><path d="M5 2.5h6.5L15 6v11.5H5z" /><path d="M11 2.5V6.5h4M7.5 10h5M7.5 12.5h5M7.5 15h3" /></svg>;
  }
}

function OriginLine({ item, onTask, extra }: { item: MediaItem; onTask: (task: string) => void; extra?: string }) {
  const { t, locale } = useI18n();
  const when = whenWord(item.at, locale);
  const tail = [when, extra].filter(Boolean).join(' · ');
  const o = item.origin;
  return (
    <span className="mf-origin" data-origin={o.type}>
      {o.type === 'task' ? (
        <button type="button" className="mf-origin-link" data-testid="member-files-task" data-task={o.task}
          onClick={(e) => { e.stopPropagation(); onTask(o.task); }}>{t('superStage.member.files.origin.task').replace('{name}', o.label)}</button>
      ) : (
        <span className="mf-origin-text">{o.type === 'routine' ? o.label : t('superStage.member.files.origin.chat')}</span>
      )}
      {tail && <span className="mf-origin-when"> · {tail}</span>}
    </span>
  );
}

/** A grid tile: a real thumbnail for a project picture, else a type card. */
export function MediaTile({ item, onOpen, onTask, caption = true }: { item: MediaItem; onOpen: (item: MediaItem) => void; onTask: (task: string) => void; caption?: boolean }) {
  const { t } = useI18n();
  const { vault } = useVaultId();
  const [broken, setBroken] = useState(false);
  const picture = item.kind === 'image' && !!item.path && !broken;
  return (
    <div className="mf-tile" data-testid="member-files-tile" data-kind={item.kind} data-id={item.id}>
      <button type="button" className="mf-tile-box" title={item.path ?? item.url ?? item.name} aria-label={item.name} onClick={() => onOpen(item)}>
        {picture ? (
          <img className="mf-thumb" src={agentFileUrl(vault, item.path!, { raw: true, thumb: THUMB_SMALL })} alt="" loading="lazy" onError={() => setBroken(true)} data-testid="member-files-thumb" />
        ) : (
          <span className="mf-type" data-testid="member-files-type">
            <Glyph kind={item.kind} />
            <span className="mf-type-word">{item.kind === 'link' ? hostOf(item.url) : typeWord(item, t)}</span>
          </span>
        )}
      </button>
      {caption && (
        <span className="mf-cap">
          <span className="mf-cap-name" title={item.name}>{item.name}</span>
          <OriginLine item={item} onTask={onTask} />
        </span>
      )}
    </div>
  );
}

/** A list row (Docs, Links): a badge, the name, where it came from, when, how big. */
export function MediaRow({ item, onOpen, onTask }: { item: MediaItem; onOpen: (item: MediaItem) => void; onTask: (task: string) => void }) {
  const extra = item.kind === 'link' ? '' : sizeWord(item.size);
  return (
    <div className="mf-row" data-testid="member-files-row" data-kind={item.kind} data-id={item.id}>
      <button type="button" className="mf-row-hit" title={item.path ?? item.url ?? item.name} aria-label={item.name} onClick={() => onOpen(item)}>
        <span className="mf-badge" data-kind={item.kind} aria-hidden>{badgeWord(item)}</span>
      </button>
      <span className="mf-row-main">
        <button type="button" className="mf-row-name" title={item.name} onClick={() => onOpen(item)}>{item.name}</button>
        <span className="mf-row-sub">
          {item.kind === 'link' && <span className="mf-host">{hostOf(item.url)} · </span>}
          <OriginLine item={item} onTask={onTask} extra={extra} />
        </span>
      </span>
    </div>
  );
}

/** The press handler and the open viewer, shared by the row and the view. */
function useOpener(): { open: (item: MediaItem) => void; viewer: ReactNode } {
  const [shown, setShown] = useState<MediaItem | null>(null);
  const open = (item: MediaItem) => {
    if (openTargetOf(item.kind) === 'external') { if (item.url) void openExternalUrl(item.url); return; }
    setShown(item);
  };
  return { open, viewer: shown ? <Suspense fallback={null}><MediaOpener item={shown} onClose={() => setShown(null)} /></Suspense> : null };
}

function memberName(agents: ReturnType<typeof useAgents>['data'], slug: string): string {
  return memberNameParts(findAgent(agents, slug)?.title, slug).name;
}

// ── Overview's row ──────────────────────────────────────────────────────────────────────────────

export function MemberFilesRowView({ media, failed, name, onAll, onRetry, onOpen, onTask }: {
  media: MemberMedia | null;
  failed: boolean;
  name: string;
  onAll: () => void;
  onRetry: () => void;
  onOpen: (item: MediaItem) => void;
  onTask: (task: string) => void;
}) {
  const { t } = useI18n();
  const total = media?.items.length ?? 0;
  return (
    <TodaySection id="files" label={t('superStage.member.files.title')}
      aside={total > 0 ? (
        <button type="button" className="member-sec-link" data-testid="member-files-all" onClick={onAll}>{total} ›</button>
      ) : undefined}>
      {failed && !media ? (
        <ReadFailedLine text={t('superStage.member.files.failed')} testId="member-files-error" onRetry={onRetry} />
      ) : !media ? (
        <div className="mf-strip" data-testid="member-files-loading" aria-busy="true">
          {Array.from({ length: FILES_ROW_TILES }, (_, i) => <span key={i} className="mf-skel" />)}
        </div>
      ) : total === 0 ? (
        <p className="mcb-muted member-sec-state" data-testid="member-files-empty">{t('superStage.member.files.emptyLine').replace('{name}', name)}</p>
      ) : (
        <div className="mf-strip" data-testid="member-files-strip">
          {media.items.slice(0, FILES_ROW_TILES).map((it) => <MediaTile key={it.id} item={it} onOpen={onOpen} onTask={onTask} caption={false} />)}
        </div>
      )}
    </TodaySection>
  );
}

export function MemberFilesRow({ slug, member, onTask }: { slug: string; member: string; onTask: (task: string) => void }) {
  const q = useMemberMedia(slug);
  const agents = useAgents();
  const { open, viewer } = useOpener();
  return (
    <>
      <MemberFilesRowView media={q.data ?? null} failed={q.isError} name={memberName(agents.data, slug)}
        onAll={() => setMemberTab(member, 'files')} onRetry={() => { void q.refetch(); }} onOpen={open} onTask={onTask} />
      {viewer}
    </>
  );
}

// ── The full view ───────────────────────────────────────────────────────────────────────────────

export function FilesBackBar({ member }: { member: string }) {
  const { t } = useI18n();
  return (
    <div className="mf-back" data-testid="member-files-head">
      <button type="button" className="mf-back-btn" data-testid="member-files-back" onClick={() => setMemberTab(member, 'overview')}>
        ‹ {t('superStage.member.panel.tab.overview')}
      </button>
      <h3 className="mf-back-title">{t('superStage.member.files.title')}</h3>
    </div>
  );
}

export function MemberFilesViewBody({ media, failed, name, onRetry, onOpen, onTask, now = new Date() }: {
  media: MemberMedia | null;
  failed: boolean;
  name: string;
  onRetry: () => void;
  onOpen: (item: MediaItem) => void;
  onTask: (task: string) => void;
  now?: Date;
}) {
  const { t, locale } = useI18n();
  const [chip, setChip] = useState<MediaChip>('all');
  const items = useMemo(() => (media ? itemsOf(media.items, chip) : []), [media, chip]);
  const groups = useMemo(() => {
    const out: Array<{ key: string; label: string; items: MediaItem[] }> = [];
    for (const it of items) {
      const g = dateGroupOf(it.at, now, locale);
      const label = g.key === 'today' ? t('superStage.member.files.group.today') : g.key === 'week' ? t('superStage.member.files.group.week') : g.label ?? t('superStage.member.files.group.older');
      const last = out[out.length - 1];
      if (last && last.key === g.key) last.items.push(it); else out.push({ key: g.key, label, items: [it] });
    }
    return out;
  }, [items, now, locale, t]);

  if (failed && !media) return <div className="mf-view"><ReadFailedLine text={t('superStage.member.files.failed')} testId="member-files-error" onRetry={onRetry} /></div>;
  if (!media) {
    return (
      <div className="mf-view" data-testid="member-files-loading" aria-busy="true">
        <div className="mf-grid">{Array.from({ length: 6 }, (_, i) => <span key={i} className="mf-skel" />)}</div>
      </div>
    );
  }
  if (media.items.length === 0) {
    return (
      <div className="mf-view mf-empty" data-testid="member-files-empty">
        <div className="mf-empty-tiles" aria-hidden><span /><span /><span /></div>
        <p className="mf-empty-title">{t('superStage.member.files.emptyTitle')}</p>
        <p className="mf-empty-line">{t('superStage.member.files.emptyLong').replace('{name}', name)}</p>
      </div>
    );
  }
  const list = isListChip(chip);
  const chips: MediaChip[] = ['all', ...MEDIA_BUCKETS.filter((b) => media.counts[b] > 0)];
  return (
    <div className="mf-view" data-testid="member-files-view" data-chip={chip}>
      <div className="mf-chips" role="tablist" aria-label={t('superStage.member.files.title')}>
        {chips.map((c) => (
          <button key={c} type="button" role="tab" className="mf-chip" aria-selected={chip === c} data-testid={`member-files-chip-${c}`} onClick={() => setChip(c)}>
            {t(`superStage.member.files.chip.${c}`)}
            <span className="mf-chip-n">{c === 'all' ? media.items.length : media.counts[c]}</span>
          </button>
        ))}
      </div>
      {groups.map((g) => (
        <section key={g.key} className="mf-group" data-testid="member-files-group" data-group={g.key}>
          <h4 className="mf-group-h">{g.label}</h4>
          {list ? (
            <div className="mf-list">{g.items.map((it) => <MediaRow key={it.id} item={it} onOpen={onOpen} onTask={onTask} />)}</div>
          ) : (
            <div className="mf-grid">{g.items.map((it) => <MediaTile key={it.id} item={it} onOpen={onOpen} onTask={onTask} />)}</div>
          )}
        </section>
      ))}
    </div>
  );
}

export function MemberFilesView({ slug, onTask }: { slug: string; onTask: (task: string) => void }) {
  const q = useMemberMedia(slug);
  const agents = useAgents();
  const { open, viewer } = useOpener();
  return (
    <>
      <MemberFilesViewBody media={q.data ?? null} failed={q.isError} name={memberName(agents.data, slug)}
        onRetry={() => { void q.refetch(); }} onOpen={open} onTask={onTask} />
      {viewer}
    </>
  );
}
