import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type TouchEvent } from 'react';
import { useI18n } from '../../context/I18nContext';
import type { ApiClient } from '../../api/client';
import { agentFileUrl } from '../../api/client';
import type { PadStatus, SuperDigestWire, SuperId, SuperStateView } from '../../lib/superTypes';
import { SuperAgenda, type ThreadPress } from '../sleepy/super/SuperAgenda';
import { agendaWaitingCount, type AgendaRow } from '../sleepy/super/superHandover';
import { digestToNotepadInput } from '../sleepy/super/phoneDigest';
import { superRoute } from '../sleepy/super/superApi';
import type { ChatPanelCard, ChatPanelCardKind, ChatPanelPresentation } from '../sleepy/chat/chatPanelStore';
import { PhonePresent } from './PhonePresent';
import { PgIcon } from './glass/icons';
import './phoneSuperDoors.css';

/**
 * The Super Agent's two other faces on the phone (owner 2026-12-05, direction B): two glass pills
 * under the chat's header, Agenda and Stage, each opening a full page that slides in from the
 * right; the back arrow or a swipe from the left edge returns to the chat.
 *
 *  - Agenda: the desktop's own notepad (`SuperAgenda`, the same groups and rows) from the digest
 *    the Mac pushes. The circle sets a status (`POST /api/agent/super-stage/pad`, marked for his
 *    next message); a line's comment icon drops the line into the chat's composer as an About
 *    chip, and the composer stays at the bottom of this page, so one message can be about several
 *    lines. Sending closes the page (the pane does that).
 *  - Stage: what the Super has on its stage, newest first, from the remote stage view. A page, a
 *    PDF or a set of pictures opens in the phone's full-screen viewer (`PhonePresent`); what only
 *    the Mac can open says so and does not open.
 */

// ─── Agenda ─────────────────────────────────────────────────────────────────────────────

/** The Agenda pill's number: what waits on him (pink), else nothing. */
export function agendaWaiting(digest: SuperDigestWire | null, superTitle: string): number {
  if (!digest) return 0;
  const input = digestToNotepadInput(digest, superTitle);
  return agendaWaitingCount(input.state, input.look);
}

/** `POST /api/agent/super-stage/pad {id, status}`: his status on a line, from the phone. */
export async function postPhonePadStatus(api: ApiClient, id: string, status: PadStatus, superId: SuperId = 'main'): Promise<void> {
  await api.post(superRoute('/agent/super-stage/pad', superId), { id, status });
}

// ─── Stage ──────────────────────────────────────────────────────────────────────────────

/** One row of the phone's Stage page: a card or a named group of cards. */
export interface StageEntry {
  id: string;
  title: string;
  /** What the row is: `pictures` (n), `page`, `pdf`, `video`, `board`, `link`, `mac`. */
  what: 'pictures' | 'page' | 'pdf' | 'video' | 'board' | 'link' | 'mac';
  /** The files the viewer opens; empty for a link or a Mac-only card. */
  cards: ChatPanelCard[];
  /** An https page that opens in the phone's browser. */
  url?: string;
}

/** Cards the Stage page never lists: the Super's own conversation pieces and its widgets. */
const NOT_SHOWN = new Set(['chat', 'team', 'agenda', 'member']);

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** A `web` card names any file the Mac shows; the phone opens it by what the file is. */
function webKind(ref: string): ChatPanelCardKind {
  const p = ref.split(/[?#]/)[0];
  if (/\.pdf$/i.test(p)) return 'pdf';
  if (/\.(png|jpe?g|gif|webp)$/i.test(p)) return 'image';
  if (/\.(mp4|mov|webm)$/i.test(p)) return 'video';
  if (/\.md$/i.test(p)) return 'md';
  return 'html';
}

function cardOf(kind: string, ref: string, title: string | undefined): ChatPanelCard | null {
  if (!ref) return null;
  // A `whiteboard` card's ref is a board slug, not a file: it opens on the Mac only.
  const k: ChatPanelCardKind | null = kind === 'image' ? 'image' : kind === 'pdf' ? 'pdf' : kind === 'video' ? 'video'
    : kind === 'board' ? 'board'
    : kind === 'web' ? webKind(ref) : null;
  return k ? { path: ref, kind: k, title: title || baseName(ref) } : null;
}

/**
 * The Stage page's rows from the remote view, newest first. Pure. A group of presentable cards is
 * ONE row (a set of pictures swipes); an https page opens in the browser; a card with no address
 * here (the live browser, a local server, a task or note card) is listed as the Mac's.
 */
export function stageEntries(stage: Pick<SuperStateView, 'containers' | 'groups'> | null): StageEntry[] {
  if (!stage) return [];
  const byId = new Map(stage.containers.map((c) => [c.id, c]));
  const grouped = new Set<string>();
  const out: StageEntry[] = [];
  const fromCards = (id: string, title: string, list: typeof stage.containers): StageEntry | null => {
    const cards = list.map((c) => cardOf(c.kind, c.ref, c.title)).filter((c): c is ChatPanelCard => c !== null);
    if (cards.length === 0) return null;
    const kinds = new Set(cards.map((c) => c.kind));
    const what: StageEntry['what'] = kinds.size === 1 && kinds.has('image') ? 'pictures'
      : cards.length === 1 ? (cards[0].kind === 'pdf' ? 'pdf' : cards[0].kind === 'video' ? 'video' : cards[0].kind === 'board' ? 'board' : 'page')
      : 'page';
    return { id, title: title || cards[0].title, what, cards };
  };
  for (const g of stage.groups) {
    const list = g.cards.map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c && !NOT_SHOWN.has(c.kind));
    const e = fromCards(`g:${g.id}`, g.name, list);
    if (!e) continue;
    for (const c of list) grouped.add(c.id);
    out.push(e);
  }
  for (const c of stage.containers) {
    if (grouped.has(c.id) || NOT_SHOWN.has(c.kind)) continue;
    if (c.kind === 'web' && /^https:\/\//i.test(c.ref)) {
      let host = c.ref;
      try { host = new URL(c.ref).host; } catch { /* the ref as it is */ }
      out.push({ id: c.id, title: c.title || host, what: 'link', cards: [], url: c.ref });
      continue;
    }
    const e = fromCards(c.id, c.title ?? '', [c]);
    out.push(e ?? { id: c.id, title: c.title || (c.kind === 'browser' ? 'Browser' : c.kind), what: 'mac', cards: [] });
  }
  // The newest card is the last one the Super put up; a group sits where its first card was.
  const order = new Map(stage.containers.map((c, i) => [c.id, i]));
  const at = (e: StageEntry) => (e.id.startsWith('g:')
    ? Math.max(...stage.groups.find((g) => `g:${g.id}` === e.id)!.cards.map((id) => order.get(id) ?? -1))
    : order.get(e.id) ?? -1);
  return out.sort((a, b) => at(b) - at(a));
}

/** How many rows the Stage pill counts: what opens on the phone. */
export const stageCount = (entries: StageEntry[]) => entries.filter((e) => e.what !== 'mac').length;

// ─── The pills ──────────────────────────────────────────────────────────────────────────

function ListGlyph() {
  return (
    <svg className="pg-icon" width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
    </svg>
  );
}
function ScreenGlyph() {
  return (
    <svg className="pg-icon" width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 21h6M12 17v4" />
    </svg>
  );
}

export function PhoneSuperPills({ waiting, stage, onAgenda, onStage }: {
  waiting: number;
  stage: number;
  onAgenda: () => void;
  onStage: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="pg-super-pills" data-testid="phone-super-pills">
      <button type="button" className="pg-super-pill" data-testid="phone-agenda-pill" onClick={onAgenda}
        aria-label={waiting > 0 ? `${t('super.phoneAgenda.strip')}: ${t('super.phoneAgenda.waiting').replace('{n}', String(waiting))}` : t('super.phoneAgenda.strip')}>
        <ListGlyph />
        <span>{t('super.phoneAgenda.strip')}</span>
        {waiting > 0 && <b className="pg-super-pill-n" data-waiting="true"><i aria-hidden="true" />{waiting}</b>}
      </button>
      <button type="button" className="pg-super-pill" data-testid="phone-stage-pill" onClick={onStage}
        aria-label={`${t('phone.stage.title')}: ${stage}`}>
        <ScreenGlyph />
        <span>{t('phone.stage.title')}</span>
        {stage > 0 && <b className="pg-super-pill-n">{stage}</b>}
      </button>
    </div>
  );
}

// ─── The page frame (both pages) ────────────────────────────────────────────────────────

/** A swipe from the left edge back (the iOS gesture): started within 24 px, 80 px right. */
export function edgeBack(startX: number, dx: number, dy: number): boolean {
  return startX <= 24 && dx > 80 && Math.abs(dx) > Math.abs(dy) * 1.5;
}

function PhonePage({ testId, title, sub, onBack, children, withComposer = false }: {
  testId: string;
  title: string;
  sub: string;
  onBack: () => void;
  children: ReactNode;
  /** The chat's composer stays at the bottom over this page (Agenda). */
  withComposer?: boolean;
}) {
  const { t } = useI18n();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => { const p = e.touches[0]; touch.current = p ? { x: p.clientX, y: p.clientY } : null; };
  const onTouchEnd = (e: TouchEvent) => {
    const s = touch.current;
    const p = e.changedTouches[0];
    touch.current = null;
    if (s && p && edgeBack(s.x, p.clientX - s.x, p.clientY - s.y)) onBack();
  };
  return (
    <div className="pg-super-page" data-testid={testId} data-composer={withComposer ? 'true' : undefined}
      role="dialog" aria-label={title} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <header className="pg-nav-header">
        <div className="pg-nav-header-row">
          <button type="button" className="pg-nav-back" aria-label={t('phone.stage.back')} onClick={onBack} data-testid={`${testId}-back`}>
            <PgIcon name="back" stroke={2.2} />
          </button>
          <div className="pg-nav-id pg-super-page-id">
            <span className="pg-nav-id-tx">
              <b>{title}</b>
              <small>{sub}</small>
            </span>
          </div>
        </div>
      </header>
      <div className="pg-super-page-body">{children}</div>
    </div>
  );
}

// ─── The Agenda page ────────────────────────────────────────────────────────────────────

export function PhoneSuperAgendaPage({ digest, onBack, onPadStatus, onWriteAbout, onThread, threadRowKey }: {
  digest: SuperDigestWire | null;
  onBack: () => void;
  onPadStatus: (id: string, status: PadStatus) => Promise<void>;
  /** A line's comment icon: its About chip into the chat's composer (the page stays). */
  onWriteAbout: (row: AgendaRow) => void;
  /** A line's press: the chat shows only that line's messages (the page closes). */
  onThread: (press: ThreadPress) => boolean;
  threadRowKey: string | null;
}) {
  const { t } = useI18n();
  const input = useMemo(() => (digest ? digestToNotepadInput(digest, t('super.centre.name')) : null), [digest, t]);
  const waiting = input ? agendaWaitingCount(input.state, input.look) : 0;
  const sub = `${t('super.centre.name')}${waiting > 0 ? ` · ${t('super.phoneAgenda.waiting').replace('{n}', String(waiting))}` : ''}`;
  return (
    <PhonePage testId="phone-agenda-page" title={t('super.phoneAgenda.strip')} sub={sub} onBack={onBack} withComposer>
      {input ? (
        <SuperAgenda
          state={input.state}
          look={input.look}
          size="large"
          canShowChild={() => false}
          canOpenMember={false}
          remote
          onShowChild={() => { /* the phone never shows a child */ }}
          onShowQuestion={() => onBack()}
          onPadStatus={onPadStatus}
          onWriteAbout={onWriteAbout}
          onThread={onThread}
          threadRowKey={threadRowKey}
        />
      ) : (
        <p className="pg-super-empty">{t('super.phoneAgenda.empty')}</p>
      )}
    </PhonePage>
  );
}

// ─── The Stage page ─────────────────────────────────────────────────────────────────────

function thumbOf(vault: string | null, e: StageEntry): ReactNode {
  const first = e.cards[0];
  if (first?.kind === 'image') return <img src={agentFileUrl(vault, first.path, { raw: true, thumb: 256 })} alt="" loading="lazy" />;
  return null;
}

export function PhoneSuperStagePage({ stage, loading, vault, onBack }: {
  stage: SuperStateView | null;
  /** The first read is on its way. */
  loading: boolean;
  vault: string | null;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const entries = useMemo(() => stageEntries(stage), [stage]);
  const [open, setOpen] = useState<{ p: ChatPanelPresentation; slide: string; pair: boolean } | null>(null);
  const shown = stageCount(entries);
  const onPhone = entries.filter((e) => e.what !== 'mac');
  const macOnly = entries.filter((e) => e.what === 'mac');
  const whatOf = (e: StageEntry) => (e.what === 'pictures'
    ? t('phone.stage.pictures').replace('{n}', String(e.cards.length))
    : t(`phone.stage.${e.what}`));
  const openEntry = (e: StageEntry) => {
    if (e.url) { window.open(e.url, '_blank', 'noopener,noreferrer'); return; }
    if (e.cards.length === 0) return;
    setOpen({ p: { id: e.id, title: e.title, cards: e.cards, at: 0, ...(e.what === 'pictures' && e.cards.length > 1 ? { layout: 'filmstrip' as const } : {}) }, slide: e.cards[0].path, pair: false });
  };
  const row = (e: StageEntry) => (
    <button key={e.id} type="button" className="pg-super-stage-row" data-testid="phone-stage-row" data-what={e.what}
      disabled={e.what === 'mac'} onClick={() => openEntry(e)}>
      <span className="pg-super-stage-thumb" data-what={e.what}>
        {thumbOf(vault, e)}
        <em>{e.what === 'pictures' ? e.cards.length : t(`phone.stage.tag.${e.what}`)}</em>
      </span>
      <span className="pg-super-stage-tx">
        <b>{e.title}</b>
        <small>{e.what === 'mac' ? t('phone.stage.macOnly') : whatOf(e)}</small>
      </span>
      {e.what !== 'mac' && <svg className="pg-icon pg-super-stage-chev" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>}
    </button>
  );
  return (
    <>
      <PhonePage testId="phone-stage-page" title={t('phone.stage.title')} sub={`${t('super.centre.name')} · ${t('phone.stage.toOpen').replace('{n}', String(shown))}`} onBack={onBack}>
        {loading && !stage ? <p className="pg-super-empty">{t('phone.stage.loading')}</p>
          : entries.length === 0 ? <p className="pg-super-empty" data-testid="phone-stage-empty">{t('phone.stage.empty')}</p>
          : (
            <>
              {onPhone.length > 0 && <h3 className="pg-super-stage-h">{t('phone.stage.onStage')} <span>{onPhone.length}</span></h3>}
              {onPhone.map(row)}
              {macOnly.length > 0 && <h3 className="pg-super-stage-h">{t('phone.stage.macHead')} <span>{macOnly.length}</span></h3>}
              {macOnly.map(row)}
            </>
          )}
      </PhonePage>
      {open && (
        <PhonePresent
          p={open.p}
          vault={vault}
          session=""
          slide={open.slide}
          pair={open.pair}
          onSlide={(slide) => setOpen((o) => (o ? { ...o, slide } : o))}
          onPair={(pair) => setOpen((o) => (o ? { ...o, pair } : o))}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** Keep the composer's height in a CSS variable on the pane while the Agenda page is up, so the
 *  page's list ends above it. */
export function useComposerInset(pane: HTMLElement | null, on: boolean): void {
  const apply = useCallback((el: HTMLElement | null) => {
    if (!pane) return;
    const h = el ? Math.ceil(window.innerHeight - el.getBoundingClientRect().top) : 0;
    pane.style.setProperty('--pg-composer-inset', `${Math.max(0, h)}px`);
  }, [pane]);
  useEffect(() => {
    if (!on || !pane) return;
    const el = pane.querySelector<HTMLElement>('.chat-cmp');
    apply(el);
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => apply(el));
    ro.observe(el);
    const vv = window.visualViewport;
    const onVv = () => apply(el);
    vv?.addEventListener('resize', onVv);
    return () => { ro.disconnect(); vv?.removeEventListener('resize', onVv); };
  }, [on, pane, apply]);
}
