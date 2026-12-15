import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiClient, RequestError, agentFileUrl, projectLogoUrl } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { haptic } from '../../lib/haptics';
import { PHONE_HOLD_CLASS, noContextMenu, swallowNextClick } from '../../lib/phoneHold';
import { readLastKnown, writeLastKnown, clearLastKnown } from '../../lib/phoneLastKnown';
import { BrandMark } from '../brand/BrandMark';
import { openAppOnPhone } from '../apps/AppCard';
import { WidgetFace, type WidgetDocView, type WidgetSize } from '../apps/widget/WidgetFace';
import { menuTop } from '../../lib/menuTop';
import { deepLinkStep, takeRefreshLink, widgetLinkStep, type WidgetsDeepLink } from '../../lib/phoneDeepLink';
import { PgIcon } from './glass/icons';
import { AgentAvatar } from '../agents/AgentAvatar';
import { initials, type ThreadsTarget } from '../threads/threadsModel';
import type { AgentFace } from '../../../../src/lib/agents/figure.js';
import type { RefreshState } from './InsightRefreshButton';
import { LabFace, LabFoot, lastSeenAt, type LabFaceItem, type LabItemView } from './PhoneInsightFace';
import { Part } from '../../lib/parts';
import './phoneWidgets.css';
import { superAgentName } from '../../lib/agentName';

// ─── The board's wire (src/server/apps/widget-board.ts `Board`) ───────────────────────────

export interface BoardItemView {
  source: 'dc' | 'app';
  key: string;
  vault: string;
  app?: { hash: string; slug: string; name: string; vault: string; installed: boolean; scriptV: 1 | 2 | 3 | null };
  id: string;
  title: string;
  size: WidgetSize;
  sizes: WidgetSize[];
  state: 'on' | 'changed' | 'stopped' | 'super_off';
  doc: WidgetDocView | null;
  image: string | null;
  fetchedAt: string | null;
  error: { code: string; text: string } | null;
  rows?: string[];
  count?: number;
  installed: boolean;
  /** Its Home Screen copy predates the tap link (a tap opens Scriptable): add it again. */
  oldCopy?: boolean;
  every: number;
  /** The Threads widget (threads-widget T3): one over every project, its faces and posts. */
  scope?: 'threads';
  threads?: ThreadsModelView | null;
  /** An insight widget (insight-widget I3): its headline; `gone` = deleted; `hidden` = its
   *  project is not open to this phone (no name, slug, title or number). */
  lab?: LabItemView;
}
export interface BoardView {
  items: BoardItemView[];
  homeScreen: { dc: 'ok' | 'no_fixed_host' };
  /** Phone-side stamp: when this board last came from the Mac (kept with the last-known copy).
   *  An insight face's asleep foot reads it; a lab item's `fetchedAt` is its data time instead. */
  readAt?: string;
}

/** A board the Mac just answered, stamped with the phone's read time (pure but for the clock). */
export function stampRead(b: BoardView, at: number = Date.now()): BoardView {
  return { ...b, readAt: new Date(at).toISOString() };
}

/** A board the phone changed itself (an optimistic reorder): it keeps the stamp of the last real
 *  answer, so the asleep foot never claims a contact that did not happen (pure). */
export function keepRead(b: BoardView, prev: Pick<BoardView, 'readAt'> | undefined): BoardView {
  const { readAt: _drop, ...rest } = b;
  return prev?.readAt ? { ...rest, readAt: prev.readAt } : rest;
}

type BoardCache = Pick<QueryClient, 'setQueryData' | 'getQueryData'>;

/** THE board writers: every write to the board cache goes through one of these two, never
 *  `setQueryData(BOARD_KEY)` directly. `boardFromMac` = an answer of the Mac (stamped);
 *  `boardLocal` = a change only the phone made (keeps the last answer's stamp). Both keep the
 *  last-known copy for the next cold open. */
export function boardFromMac(qc: BoardCache, answer: BoardView, at: number = Date.now()): BoardView {
  return writeBoard(qc, stampRead(answer, at));
}
export function boardLocal(qc: BoardCache, b: BoardView): BoardView {
  return writeBoard(qc, keepRead(b, qc.getQueryData<BoardView>(BOARD_KEY)));
}
function writeBoard(qc: BoardCache, b: BoardView): BoardView {
  qc.setQueryData(BOARD_KEY, b);
  writeLastKnown(LAST_KNOWN, boardForKeeping(b));
  return b;
}

// ─── The Threads widget's model (src/lib/threads/widget-rows.ts `ThreadsWidgetModel`) ────────

export type FaceLookView =
  | { photo: { slug: string; stamp: number }; figure?: AgentFace }
  | { figure: AgentFace }
  | { logo: { project: string; stamp: number } }
  | { initials: string; tone: number };
export type AttachView = { kind: 'image'; vault: string; path: string } | { kind: 'file'; ext: string };
export interface ThreadsFaceView { id: string; who: string; project: string; n: number; priority: boolean; look: FaceLookView; attach?: AttachView; open: string }
export interface ThreadsPostView { ref: string; who: string; project: string; at: string; title: string; snippet: string; priority: boolean; look: FaceLookView; attach?: AttachView }
export interface ThreadsModelView { count: number; priority: boolean; more: number; faces: ThreadsFaceView[]; posts: ThreadsPostView[] }

/** Faces per size (D3): small 2x2, medium 4x2, large one row of 4 above the posts. */
export const THREADS_FACES_AT: Readonly<Record<WidgetSize, number>> = { small: 4, medium: 8, large: 4 };

export type ThreadsCell = { face: ThreadsFaceView } | { plus: number } | { empty: true };

/** The cells a size draws (pure, the server's `faceSlots`): faces, then "+N" when more, then empty circles. */
export function threadsCells(model: Pick<ThreadsModelView, 'faces' | 'more'>, size: WidgetSize): ThreadsCell[] {
  const slots = THREADS_FACES_AT[size];
  const total = model.faces.length + Math.max(0, model.more);
  const cells: ThreadsCell[] = [];
  if (total <= slots) {
    for (const f of model.faces.slice(0, slots)) cells.push({ face: f });
  } else {
    for (const f of model.faces.slice(0, slots - 1)) cells.push({ face: f });
    cells.push({ plus: total - (slots - 1) });
  }
  while (cells.length < slots) cells.push({ empty: true });
  return cells;
}

/** Where a tap on the Threads widget goes (pure, T5): a face or post row with a ref opens it; the
 *  small size, "+N", an empty circle or the card's own edge open Threads with Unreads on. */
export function threadsTapTarget(size: WidgetSize, ref: string | null | undefined): ThreadsTarget {
  return size !== 'small' && ref ? { kind: 'post', ref } : { kind: 'unread' };
}

export const BOARD_KEY = ['phone-widgets', 'board'] as const;
const LAST_KNOWN = 'widgets:board';
/** A press held this long, still, lifts a widget (the phone's message long press). */
export const WIDGET_HOLD_MS = 450;
/** A finger that moves this far before the hold is a scroll. */
const HOLD_SLOP_PX = 8;
/** A lifted widget dragged this far closes its menu and moves. */
const DRAG_START_PX = 10;
/** How long after a lifted finger its click is still the lift, not a tap. */
const CLICK_SWALLOW_MS = 400;
/** The menu's way out (phoneWidgets.css `pg-wd-out`): the lifted widget settles back, the menu fades. */
export const WIDGET_MENU_OUT_MS = 200;
const reducedMotion = (): boolean => { try { return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false; } catch { return false; } };

const itemKey = (i: Pick<BoardItemView, 'key' | 'id'>) => `${i.key}:${i.id}`;

/** The board as it is kept for the next open (pure): pictures dropped, a 50 KB JPEG would push the
 *  whole board past the last-known cap; the asleep face draws without them. */
export function boardForKeeping(b: BoardView): BoardView {
  return { ...b, items: b.items.map((i) => (i.image ? { ...i, image: null } : i)) };
}

/** `GET /api/widgets/board`, kept without pictures; the last known board draws at once (D10). */
async function fetchBoard(): Promise<BoardView> {
  try {
    const b = stampRead(await new ApiClient(null).get<BoardView>('/widgets/board'));
    writeLastKnown(LAST_KNOWN, boardForKeeping(b));
    return b;
  } catch (e) {
    const status = (e as { status?: unknown } | null)?.status;
    if (status === 401 || status === 403) clearLastKnown();
    throw e;
  }
}

/** One widget moved to the slot of another (pure): `from` takes `to`'s place, the rest shift. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it);
  return next;
}

/** "just now", "3 min ago", "2 h ago" (pure). */
export function agoText(iso: string | null, now: number, t: (k: string) => string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return '';
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 1) return t('phone.widgets.ago.now');
  if (min < 60) return t('phone.widgets.ago.min').replace('{n}', String(min));
  return t('phone.widgets.ago.hour').replace('{n}', String(Math.floor(min / 60)));
}

/** What a dreamcontext widget shows at a size (pure): how many rows fit. */
export function dcRowsAt(id: string, size: WidgetSize): number {
  if (id === 'now') return size === 'small' ? 1 : 4;
  return size === 'small' ? 1 : size === 'medium' ? 3 : 6;
}

// ─── One widget's face ──────────────────────────────────────────────────────────────────

/** The long-press menu's own width: three size buttons fit, whatever the widget's width. */
export const WIDGET_MENU_W = 260;
const EDGE = 12;

/**
 * Where the lifted widget and its menu sit (px from the layer's left edge). The lifted copy keeps
 * the widget's width; the menu keeps its own and stays inside the screen, under the widget's left
 * edge, or under its right edge for a widget in the right half.
 */
export function menuBox(rect: { left: number; width: number }, vw: number): { cardLeft: number; cardWidth: number; menuLeft: number; menuWidth: number } {
  const room = Math.max(0, vw - 2 * EDGE);
  const clamp = (x: number, w: number) => Math.max(EDGE, Math.min(x, vw - EDGE - w));
  const cardWidth = Math.min(rect.width, room);
  const cardLeft = clamp(rect.left, cardWidth);
  const menuWidth = Math.min(WIDGET_MENU_W, room);
  const right = cardLeft + cardWidth / 2 > vw / 2;
  const menuLeft = clamp(right ? cardLeft + cardWidth - menuWidth : cardLeft, menuWidth);
  return { cardLeft, cardWidth, menuLeft, menuWidth };
}

/** A Threads face's picture (D6): the agent's Team face (photo, else figure), a Super's project
 *  logo, else initials on the author's tone. Round, React text only. */
function ThreadsAvatar({ look, who, project, size }: { look: FaceLookView; who: string; project: string; size: number }) {
  const [logoFailed, setLogoFailed] = useState(false);
  if ('photo' in look || 'figure' in look) {
    const photo = 'photo' in look ? look.photo : undefined;
    return (
      <span className="pg-th-av" aria-hidden="true">
        <AgentAvatar of="agent" slug={photo?.slug || who} title={who} hasPhoto={!!photo} version={photo?.stamp}
          face={('figure' in look ? look.figure : undefined) ?? null} vault={project} size={size} />
      </span>
    );
  }
  if ('logo' in look && !logoFailed) {
    return (
      <span className="pg-th-av pg-th-av--logo" aria-hidden="true">
        <img src={projectLogoUrl(look.logo.project, look.logo.stamp)} alt="" onError={() => setLogoFailed(true)} />
      </span>
    );
  }
  const tone = 'tone' in look ? look.tone : 0;
  const letters = 'initials' in look ? look.initials : initials(who);
  return <span className="pg-th-av pg-th-av--initials" data-tone={tone % 8} aria-hidden="true">{letters}</span>;
}

/** A face's attachment chip: the picture small through the guarded agent-file route, else (and on
 *  any refusal) the document glyph. */
function AttachChip({ attach, box }: { attach: AttachView; box?: boolean }) {
  const [failed, setFailed] = useState(false);
  const cls = box ? 'pg-th-file' : 'pg-th-chip';
  if (attach.kind === 'image' && !failed) {
    return <span className={cls} data-kind="image" aria-hidden="true"><img src={agentFileUrl(attach.vault, attach.path, { raw: true, thumb: 256 })} alt="" onError={() => setFailed(true)} /></span>;
  }
  const ext = attach.kind === 'file' ? attach.ext.toUpperCase().slice(0, 5) : '';
  return (
    <span className={cls} data-kind="file" aria-hidden="true">
      <DocGlyph />
      {box && ext ? <b>{ext}</b> : null}
    </span>
  );
}

const DocGlyph = () => (
  <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true" className="pg-th-glyph">
    <path d="M7 3h7l4 4v14H7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="M9.5 12.5h6M9.5 16h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

function ThreadsFaceCell({ cell }: { cell: ThreadsCell }) {
  const { t } = useI18n();
  if ('plus' in cell) return <span className="pg-th-face pg-th-plus" data-thcell="plus" aria-label={t('phone.widgets.threads.more').replace('{n}', String(cell.plus))}>+{cell.plus}</span>;
  if ('empty' in cell) return <span className="pg-th-face pg-th-empty" data-thcell="empty" aria-hidden="true" />;
  const f = cell.face;
  return (
    <span className="pg-th-face" data-thref={f.open} data-thcell="face" role="img"
      aria-label={`${f.who} · ${t('phone.widgets.threads.unread').replace('{n}', String(f.n))}`}>
      <ThreadsAvatar look={f.look} who={f.who} project={f.project} size={58} />
      <b className="pg-th-badge" data-priority={f.priority || undefined}>{f.n > 99 ? '99+' : f.n}</b>
      {f.attach ? <AttachChip attach={f.attach} /> : null}
    </span>
  );
}

/** The Threads widget (threads-widget T3, drawing mockup-v2-5): agent faces like the owner's
 *  Telegram widget; large adds the three newest posts. */
function ThreadsFace({ item, now }: { item: BoardItemView; now: number }) {
  const { t } = useI18n();
  const m = item.threads;
  // A failed read with nothing kept: the foot says so once (WidgetCard), the face stays empty.
  if (!m) return <p className="pg-wd-quiet">{item.error ? null : t('phone.widgets.error')}</p>;
  if (m.count === 0 || m.faces.length === 0) {
    return (
      <div className="pg-th-done" data-testid="pg-th-done">
        <span className="pg-th-check" aria-hidden="true"><PgIcon name="check" size={18} /></span>
        <b>{t('phone.widgets.threads.empty')}</b>
        {item.size !== 'small' ? <span>{t('phone.widgets.threads.emptyBody')}</span> : null}
      </div>
    );
  }
  const cells = threadsCells(m, item.size);
  return (
    <>
      <div className="pg-th-grid" data-size={item.size}>
        {cells.map((c, i) => <ThreadsFaceCell key={'face' in c ? c.face.id : `s${i}`} cell={c} />)}
      </div>
      {item.size === 'large' && m.posts.length ? (
        <ul className="pg-th-posts">
          {m.posts.slice(0, 3).map((p) => (
            <li key={p.ref} className="pg-th-post" data-thref={p.ref}>
              <ThreadsAvatar look={p.look} who={p.who} project={p.project} size={30} />
              <span className="pg-th-post-tx">
                <small>{[p.who, p.project, agoText(p.at, now, t)].filter(Boolean).join(' · ')}</small>
                <span className="pg-th-post-title">
                  {p.priority ? <i className="pg-th-prio">{t('phone.widgets.threads.priority')}</i> : null}
                  <b>{p.title}</b>
                </span>
                {p.snippet ? <span className="pg-th-snip">{p.snippet}</span> : null}
              </span>
              {p.attach ? <AttachChip attach={p.attach} box /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** An insight face's foot while the Mac is unreachable (pure, mockup-3): the last time the
 *  phone read the board from the Mac, never the insight's own data time. */
export function asleepFoot(readAt: string | null, now: number, locale: string, t: (k: string) => string): string {
  const at = lastSeenAt(readAt, now, locale);
  return at ? t('phone.widgets.insight.asleep').replace('{at}', at) : t('phone.widgets.insight.unreachable');
}

/** An insight widget's tap: its sheet, unless the card is gone or hidden (pure). */
export function insightOf(it: Pick<BoardItemView, 'lab'>): { slug: string; title: string } | null {
  const lab = it.lab;
  if (!lab || 'hidden' in lab || lab.gone || !lab.headline) return null;
  return { slug: lab.slug, title: lab.title };
}

function WidgetCard({ item, asleep, now, readAt, logos, onSettled }: { item: BoardItemView; asleep: boolean; now: number; readAt?: string; logos?: Record<string, number>; onSettled?: (s: Exclude<RefreshState, 'idle' | 'running'>) => void }) {
  const { t, locale } = useI18n();
  if (item.lab) {
    const li: LabFaceItem = { key: item.key, vault: item.vault, size: item.size, lab: item.lab };
    return (
      <div className="pg-wd-card pg-wd-lab" data-size={item.size} data-source="dc" data-dim={asleep || undefined} data-testid={`pg-wd-lab-${item.key}`}>
        <LabFace item={li} asleep={asleep} logos={logos} onSettled={onSettled} />
        {asleep ? <div className="pg-wd-foot" data-tone="warn" data-testid="pg-wd-lab-foot">{asleepFoot(readAt ?? null, now, locale, t)}</div> : <LabFoot item={li} />}
      </div>
    );
  }
  const ago = agoText(item.fetchedAt, now, t);
  const dim = asleep || item.state === 'super_off';
  if (item.scope === 'threads') {
    // The drawing: no head, the name under the card (as iOS names a widget); a foot only when it
    // says something (the Mac asleep, a failed read).
    const foot = asleep ? t('phone.widgets.asleep').replace('{ago}', ago || t('phone.widgets.ago.now')) : item.error ? t('phone.widgets.error') : null;
    return (
      <>
        <div className="pg-wd-card pg-th-card" data-size={item.size} data-source="threads" data-dim={dim || undefined} data-foot={foot ? true : undefined}>
          <ThreadsFace item={item} now={now} />
          {foot ? <div className="pg-wd-foot">{foot}</div> : null}
        </div>
        <span className="pg-wd-caption">{t('phone.widgets.threads.title')}</span>
      </>
    );
  }
  const foot = asleep
    ? t('phone.widgets.asleep').replace('{ago}', ago || t('phone.widgets.ago.now'))
    : item.state === 'super_off' ? t('phone.widgets.superOff')
      : item.error ? t('phone.widgets.error')
        : item.source === 'dc' ? [superAgentName(item.vault), ago].filter(Boolean).join(' · ')
          : [item.app?.name, ago].filter(Boolean).join(' · ');
  return (
    <div className="pg-wd-card" data-size={item.size} data-source={item.source} data-dim={dim || undefined} data-state={item.state}>
      {item.source === 'dc' ? <DcFace item={item} /> : <AppFace item={item} />}
      {item.state === 'stopped' || item.state === 'changed' ? null : <div className="pg-wd-foot">{foot}</div>}
    </div>
  );
}

function DcFace({ item }: { item: BoardItemView }) {
  const { t } = useI18n();
  const waiting = item.id === 'waiting';
  const title = t(waiting ? 'phone.widgets.waiting.title' : 'phone.widgets.now.title');
  const count = item.count ?? 0;
  const rows = (item.rows ?? []).slice(0, dcRowsAt(item.id, item.size));
  const small = item.size === 'small';
  const head = (
    <div className="pg-wd-head">
      <BrandMark size={18} className="pg-wd-glyph" />
      <span className="pg-wd-title">{title}</span>
      {!small && waiting ? <b className="pg-wd-count" data-tone="waiting">{count}</b> : null}
    </div>
  );
  return (
    <>
      {head}
      {small || !waiting ? (
        <div className="pg-wd-bigbox">
          <b className="pg-wd-big" data-tone={waiting && count > 0 ? 'waiting' : undefined}>{count}</b>
          {!waiting ? <span className="pg-wd-sub">{t('phone.widgets.now.unit')}</span> : null}
        </div>
      ) : null}
      {rows.length ? (
        <ul className="pg-wd-rows">
          {rows.map((r, i) => <li key={i} data-tone={waiting ? 'waiting' : 'now'}>{r}</li>)}
        </ul>
      ) : count === 0 ? <p className="pg-wd-quiet">{t(waiting ? 'phone.widgets.waiting.empty' : 'phone.widgets.now.empty')}</p> : null}
    </>
  );
}

function AppFace({ item }: { item: BoardItemView }) {
  const { t } = useI18n();
  const name = item.app?.name ?? '';
  const head = (
    <div className="pg-wd-head">
      <span className="pg-wd-appmark" aria-hidden="true">{Array.from(name || item.title)[0]?.toLocaleUpperCase() ?? '·'}</span>
      <span className="pg-wd-title">{item.doc?.title || item.title}</span>
    </div>
  );
  if (item.state === 'stopped') {
    return <>{head}<p className="pg-wd-note"><span>{t('phone.widgets.stopped')}</span><span>{t('phone.widgets.stoppedBody')}</span></p></>;
  }
  if (item.state === 'changed') {
    return (
      <>
        {head}
        <p className="pg-wd-note">{t('phone.widgets.changed').replace('{app}', () => name)}</p>
        <span className="pg-wd-pill">{t('phone.widgets.needsOk')}</span>
      </>
    );
  }
  return (
    <>
      {head}
      <div className="pg-wd-body">
        {item.doc ? <WidgetFace doc={item.doc} image={item.image} size={item.size} ringPx={item.size === 'small' ? 56 : 48} /> : <span className="pg-wd-skel-line" />}
      </div>
    </>
  );
}

// ─── The long-press menu ────────────────────────────────────────────────────────────────

interface MenuState { item: BoardItemView; rect: DOMRect }

function WidgetMenu({ m, out, homeScreen, asleep, now, readAt, logos, busy, err, confirm, onSize, onHome, onRemove, onConfirm, onCancelConfirm, onClose }: {
  m: MenuState;
  /** Closing: the way-out animation runs, nothing in it takes a tap. */
  out: boolean;
  logos?: Record<string, number>;
  homeScreen: BoardView['homeScreen'];
  asleep: boolean;
  now: number;
  readAt?: string;
  busy: string | null;
  err: string | null;
  confirm: boolean;
  onSize: (s: WidgetSize) => void;
  onHome: () => void;
  onRemove: () => void;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    setTop(menuTop(m.rect.top, stack.offsetHeight, 56, vh - 56));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- measured once, on open
  }, []);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Capture on window and stop it: Escape closes this menu only, never the home under it (the
    // shell's own Escape listener closes the whole floating home), as PhoneSuperDoors' viewer does.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    stackRef.current?.querySelector<HTMLElement>('.pg-wd-menu button')?.focus({ preventScroll: true });
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // One tap on the dim closes it: on the finger's lift, not on a click the browser may hold back
  // (iOS Safari can drop the first click after a long press), and only for a press that began on the dim.
  const scrimDown = useRef<number | null>(null);
  const it = m.item;
  const noFixed = it.source === 'dc' && homeScreen.dc === 'no_fixed_host';
  const hidden = !!it.lab && 'hidden' in it.lab;
  // An insight's Home Screen copy needs no Parameter: its key alone names it (D1).
  const withParam = it.lab ? false : it.source === 'dc' ? it.installed : !!(it.app?.installed && (it.app.scriptV ?? 1) >= 2);
  const title = it.scope === 'threads' ? t('phone.widgets.threads.title')
    : it.lab ? (hidden ? t('phone.widgets.insight.title') : it.title)
      : it.source === 'dc' ? t(it.id === 'waiting' ? 'phone.widgets.waiting.title' : 'phone.widgets.now.title') : it.title;
  const box = menuBox(m.rect, window.innerWidth);
  return createPortal(
    <div className={`pg-msg-menu-layer pg-wd-layer ${PHONE_HOLD_CLASS}`} data-testid="pg-wd-menu" data-out={out || undefined} role="dialog" aria-modal="true" aria-label={t('phone.widgets.menu.title').replace('{title}', () => title)}>
      <div
        className="phone-agenda-backdrop pg-msg-menu-scrim"
        data-testid="pg-wd-scrim"
        onPointerDown={(e) => { scrimDown.current = e.pointerId; }}
        onPointerUp={(e) => { if (scrimDown.current === e.pointerId) { scrimDown.current = null; swallowNextClick(); onClose(); } }}
        onPointerCancel={() => { scrimDown.current = null; }}
        onClick={onClose}
      />
      <div ref={stackRef} className="pg-wd-menu-stack" style={{ top: top ?? m.rect.top, visibility: top === null ? 'hidden' : undefined }}>
        <div className="pg-wd-lifted" style={{ height: m.rect.height, marginLeft: box.cardLeft, width: box.cardWidth }} aria-hidden="true" inert><WidgetCard item={it} asleep={asleep} now={now} readAt={readAt} logos={logos} /></div>
        <div className="pg-info-list pg-msg-menu pg-wd-menu" role="menu" style={{ marginLeft: box.menuLeft, width: box.menuWidth }}>
          {confirm ? (
            <>
              <p className="pg-wd-menu-note">{t('phone.widgets.menu.removeConfirm')}</p>
              <button type="button" role="menuitem" className="pg-info-row pg-msg-row pg-wd-danger" disabled={busy !== null} onClick={onConfirm} data-testid="pg-wd-remove-yes">
                <PgIcon name="minus" size={20} /><span className="pg-info-row-l">{t('phone.widgets.menu.removeYes')}</span>
              </button>
              <button type="button" role="menuitem" className="pg-info-row pg-msg-row" onClick={onCancelConfirm}>
                <span className="pg-info-row-l">{t('phone.widgets.menu.cancel')}</span>
              </button>
            </>
          ) : (
            <>
              {it.sizes.length > 1 ? (
                <div className="pg-wd-menu-size">
                  <span>{t('phone.widgets.size.label')}</span>
                  <span className="pg-seg pg-wd-seg" role="radiogroup" aria-label={t('phone.widgets.size.label')}>
                    {it.sizes.map((s) => (
                      <button key={s} type="button" role="radio" aria-checked={it.size === s} className={`pg-seg-b${it.size === s ? ' pg-seg-b--on' : ''}`}
                        disabled={busy !== null} onClick={() => onSize(s)} data-testid={`pg-wd-size-${s}`}>
                        {t(`phone.widgets.size.${s}`)}
                      </button>
                    ))}
                  </span>
                </div>
              ) : null}
              {withParam && !noFixed ? <p className="pg-wd-menu-note">{t('phone.widgets.menu.param').replace('{id}', () => it.id)}</p> : null}
              <button type="button" role="menuitem" className="pg-info-row pg-msg-row pg-wd-home" disabled={noFixed || hidden || busy !== null || it.state === 'stopped'} onClick={onHome} data-testid="pg-wd-home">
                <span className="pg-wd-row-tx">
                  <span className="pg-info-row-l">{busy === 'home' ? t('phone.widgets.menu.preparing') : withParam || (it.lab && it.installed) ? t('phone.widgets.menu.reinstall') : t('phone.widgets.menu.home')}</span>
                  {noFixed ? <small>{t('phone.widgets.menu.noFixed')}</small> : it.oldCopy && homeScreen.dc === 'ok' ? <small data-testid="pg-wd-old-copy">{t('phone.widgets.menu.oldCopy')}</small> : null}
                </span>
                <PgIcon name="phone" size={20} />
              </button>
              <button type="button" role="menuitem" className="pg-info-row pg-msg-row pg-wd-danger" disabled={busy !== null} onClick={onRemove} data-testid="pg-wd-remove">
                <span className="pg-info-row-l">{t('phone.widgets.menu.remove')}</span>
                <PgIcon name="minus" size={20} />
              </button>
            </>
          )}
          {err ? <p className="pg-wd-menu-note pg-wd-menu-err" role="alert">{err}</p> : null}
        </div>
        <p className="pg-wd-menu-hint" style={{ marginLeft: box.menuLeft, width: box.menuWidth }}>{t('phone.widgets.menu.hint')}</p>
      </div>
    </div>,
    document.body,
  );
}

// ─── The board ──────────────────────────────────────────────────────────────────────────

const errWords = (e: unknown, t: (k: string) => string): string => {
  if (e instanceof RequestError) return e.message;
  return e instanceof Error && e.message ? e.message : t('phone.widgets.failed');
};

/**
 * The phone's Widgets tab (widget-ekleme-2 D1-D10): one board from the Mac, dreamcontext's own
 * widgets and the App widgets the owner added, in his order, each at its size. A tap opens what the
 * widget is about (C7); a long press lifts it with its menu (size, iPhone Home Screen, remove) and
 * keeps holding and dragging moves it. No timer: the change hub re-reads the board on `widgets`.
 */
export function PhoneWidgets({ asleep, onWake, onOpenAgenda, onOpenChats, onOpenThreads, deepLink, onDeepLinkDone, logos, now: nowProp }: {
  asleep: boolean;
  onWake: () => void;
  /** dreamcontext's own widget: the `main` Super's Agenda of that project (at Now for `now`). */
  onOpenAgenda: (vault: string, focus: 'waiting' | 'now') => void;
  /** Its Super is not handed over: that project's chats. */
  onOpenChats: (vault: string) => void;
  /** The Threads widget's tap (threads-widget T5): a post, or Threads with Unreads on. Absent: no Threads door. */
  onOpenThreads?: (target: ThreadsTarget) => void;
  /** A Home Screen link to open: an insight's sheet (D13, refreshing once with `/yenile`), or a
   *  widget's own tap (`#widgets/w/...`: what the same widget opens here). */
  deepLink?: WidgetsDeepLink | null;
  /** The link was read (opened or not): the caller forgets it. */
  onDeepLinkDone?: () => void;
  /** Project logo stamps (the chat list's): an insight face draws its project's logo. */
  logos?: Record<string, number>;
  now?: number;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const now = nowProp ?? Date.now();
  const q = useQuery({
    queryKey: BOARD_KEY,
    queryFn: fetchBoard,
    initialData: () => readLastKnown<BoardView>(LAST_KNOWN),
    initialDataUpdatedAt: 0,
    retry: false,
  });
  const board = q.data;
  const setBoard = (answer: BoardView) => { boardFromMac(qc, answer); };

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  // A close plays the way out first (WIDGET_MENU_OUT_MS), then unmounts; a second close meanwhile is
  // the same close. A drag that starts from the menu drops it at once (the finger already moves it).
  const [menuOut, setMenuOut] = useState(false);
  const outTimer = useRef<number | null>(null);
  useEffect(() => () => { if (outTimer.current !== null) window.clearTimeout(outTimer.current); }, []);
  const closeMenu = () => {
    held.current = false; setErr(null); setConfirm(false);
    // The click the closing tap leaves behind never reaches the widget under it.
    swallowUntil.current = Date.now() + CLICK_SWALLOW_MS;
    if (outTimer.current !== null) return;
    if (reducedMotion()) { setMenu(null); return; }
    setMenuOut(true);
    outTimer.current = window.setTimeout(() => { outTimer.current = null; setMenuOut(false); setMenu(null); }, WIDGET_MENU_OUT_MS);
  };
  // The open insight sheet (D5): by board key, so its headline follows the board's re-read; `n`
  // remounts it, so a `/yenile` link on an already open sheet still starts its refresh.
  const [sheet, setSheet] = useState<{ key: string; auto: boolean; n: number } | null>(null);
  // A refresh that wrote, checked or lost the cache: the board re-reads now (the change hub does
  // too; this one is for the phone that pressed).
  const onSettled = (s: Exclude<RefreshState, 'idle' | 'running'>) => {
    if (s === 'ok' || s === 'unchanged' || s === 'gone') void q.refetch();
  };

  // A Home Screen link: only a key that is an insight on THIS board opens; `/yenile` starts one
  // refresh per insight per minute, and only once the Mac's own board confirmed the key (D12, D13).
  const read: 'saved' | 'live' | 'failed' = !q.isFetchedAfterMount ? 'saved' : q.isError ? 'failed' : 'live';
  const linkOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!deepLink) return;
    if (deepLink.kind === 'widget') {
      const step = widgetLinkStep(deepLink, board?.items ?? null, read);
      if (step.open) tapRef.current(step.open, null);
      if (step.done) onDeepLinkDone?.();
      return;
    }
    const keys = board ? new Set(board.items.filter((i) => i.id === 'insight' && insightOf(i)).map((i) => i.key)) : null;
    const step = deepLinkStep(deepLink, keys, read);
    if (step.open) {
      const auto = step.refresh && takeRefreshLink(step.open, Date.now());
      if (linkOpened.current !== step.open || auto) setSheet({ key: step.open, auto, n: Date.now() });
      linkOpened.current = step.open;
    } else if (step.done && linkOpened.current) {
      setSheet((s) => (s && s.key === linkOpened.current ? null : s));
    }
    if (step.done) { linkOpened.current = null; onDeepLinkDone?.(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link and board read
  }, [deepLink, board, read]);

  // ── hold, lift, drag
  const press = useRef<{ key: string; x: number; y: number; id: number; el: HTMLElement; timer: number } | null>(null);
  const held = useRef(false);
  // The click a lifted finger leaves behind (after the menu opened or a drag) is not a tap.
  const swallowUntil = useRef(0);
  const [drag, setDrag] = useState<{ key: string; order: string[]; gx: number; gy: number; x: number; y: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const gridRef = useRef<HTMLDivElement | null>(null);
  const items = board?.items ?? [];
  const byKey = new Map(items.map((i) => [itemKey(i), i]));
  const shown = drag ? drag.order.map((k) => byKey.get(k)).filter((i): i is BoardItemView => !!i) : items;

  // A lifted widget keeps the page still: a non-passive touchmove that cancels the scroll.
  const lifted = !!menu || !!drag;
  useEffect(() => {
    if (!lifted) return undefined;
    const stop = (e: TouchEvent) => { if (press.current || dragRef.current) e.preventDefault(); };
    document.addEventListener('touchmove', stop, { passive: false });
    return () => document.removeEventListener('touchmove', stop);
  }, [lifted]);

  const cellEl = (key: string) => gridRef.current?.querySelector<HTMLElement>(`[data-wkey="${CSS.escape(key)}"]`) ?? null;
  // The dragged widget follows the finger: placed after every re-slot, measured without its transform.
  useLayoutEffect(() => {
    if (!drag) return;
    const el = cellEl(drag.key);
    if (!el) return;
    el.style.transform = '';
    const r = el.getBoundingClientRect();
    el.style.transform = `translate(${drag.x - drag.gx - r.left}px, ${drag.y - drag.gy - r.top}px) scale(1.03)`;
  });

  const endPress = () => { if (press.current) window.clearTimeout(press.current.timer); press.current = null; };

  const onDown = (e: ReactPointerEvent<HTMLElement>, it: BoardItemView) => {
    if (menu || drag || outTimer.current !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = e.currentTarget;
    const key = itemKey(it);
    const id = e.pointerId;
    const x = e.clientX;
    const y = e.clientY;
    endPress();
    press.current = {
      key, x, y, id, el,
      timer: window.setTimeout(() => {
        if (!press.current || press.current.key !== key) return;
        held.current = true;
        try { el.setPointerCapture(id); } catch { /* the pointer is gone */ }
        haptic('medium');
        setErr(null); setConfirm(false);
        setMenu({ item: it, rect: el.getBoundingClientRect() });
      }, WIDGET_HOLD_MS),
    };
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    const d = dragRef.current;
    if (d) {
      const x = e.clientX;
      const y = e.clientY;
      // The widget under the finger gives up its slot.
      let order = d.order;
      for (const k of d.order) {
        if (k === d.key) continue;
        const c = cellEl(k);
        if (!c) continue;
        const r = c.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
          order = moveItem(d.order, d.order.indexOf(d.key), d.order.indexOf(k));
          haptic('selection');
          break;
        }
      }
      setDrag({ ...d, order, x, y });
      return;
    }
    if (!held.current) {
      if (Math.hypot(dx, dy) > HOLD_SLOP_PX) endPress();
      return;
    }
    if (menu && Math.hypot(dx, dy) > DRAG_START_PX) {
      const r = p.el.getBoundingClientRect();
      setMenu(null); setConfirm(false); setErr(null);
      setDrag({ key: p.key, order: items.map(itemKey), gx: p.x - r.left, gy: p.y - r.top, x: e.clientX, y: e.clientY });
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    endPress();
    if (held.current) { held.current = false; swallowUntil.current = Date.now() + CLICK_SWALLOW_MS; }
    const d = dragRef.current;
    if (!d) return;
    const el = cellEl(d.key);
    if (el) el.style.transform = '';
    setDrag(null);
    const before = items.map(itemKey);
    if (d.order.join('\n') === before.join('\n') || !board) return;
    const next = d.order.map((k) => byKey.get(k)).filter((i): i is BoardItemView => !!i);
    boardLocal(qc, { ...board, items: next });
    void new ApiClient(null).post<BoardView>('/widgets/board', { items: next.map((i) => ({ key: i.key, id: i.id })) })
      .then((b) => { setNote(null); setBoard(b); })
      .catch((x) => { setNote(errWords(x, t)); void q.refetch(); });
  };

  // ── taps and menu actions
  const tap = (it: BoardItemView, target: EventTarget | null) => {
    if (held.current || Date.now() < swallowUntil.current) { held.current = false; return; }
    if (it.lab) {
      if (insightOf(it)) setSheet({ key: it.key, auto: false, n: Date.now() });
      return;
    }
    if (asleep) { onWake(); return; }
    setNote(null);
    if (it.scope === 'threads') {
      const ref = target instanceof Element ? target.closest<HTMLElement>('[data-thref]')?.dataset.thref : undefined;
      onOpenThreads?.(threadsTapTarget(it.size, ref));
      return;
    }
    if (it.source === 'dc') {
      if (it.state === 'super_off') onOpenChats(it.vault);
      else onOpenAgenda(it.vault, it.id === 'now' ? 'now' : 'waiting');
      return;
    }
    const app = it.app;
    if (!app) return;
    if (it.state === 'changed') { void consent(it); return; }
    if (it.state === 'stopped') return;
    const api = new ApiClient(app.vault);
    void openAppOnPhone(app.hash, (path) => api.post(path, {}), (url) => window.location.assign(url))
      .then((r) => { if (!r.ok && r.message) setNote(r.message); });
  };
  const tapRef = useRef(tap);
  tapRef.current = tap;
  const consent = async (it: BoardItemView) => {
    const app = it.app;
    if (!app || busy) return;
    setBusy('consent'); setNote(null);
    const api = new ApiClient(app.vault);
    const path = `/apps/${encodeURIComponent(app.slug)}/widget`;
    try {
      const prev = await api.post<{ declSha: string }>(`${path}/preview`, { id: it.id });
      await api.ownerPost(`${path}/consent`, { id: it.id, declSha: prev.declSha });
      await q.refetch();
    } catch (x) { setNote(errWords(x, t)); } finally { setBusy(null); }
  };
  const run = async (kind: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind); setErr(null);
    try { await fn(); } catch (x) { setErr(errWords(x, t)); } finally { setBusy(null); }
  };
  const onSize = (s: WidgetSize) => menu && run('size', async () => {
    const it = menu.item;
    const b = await new ApiClient(null).post<BoardView>('/widgets/size', { key: it.key, id: it.id, size: s });
    setBoard(b);
    haptic('selection');
    // As on the iPhone's own Home Screen: picking a size applies it and closes the menu, so the
    // widget is seen at its new size in its place (one tap, never a second one to get out).
    closeMenu();
  });
  const onHome = () => menu && run('home', async () => {
    const it = menu.item;
    const lab = insightOf(it);
    const r = it.scope === 'threads'
      ? await new ApiClient(null).ownerPost<{ url: string }>('/widgets/dc/install', { scope: 'threads' })
      : lab
      ? await new ApiClient(null).ownerPost<{ url: string }>('/widgets/dc/install', { lab: { vault: it.vault, slug: lab.slug } })
      : it.source === 'dc'
      ? await new ApiClient(null).ownerPost<{ url: string }>('/widgets/dc/install', { vault: it.vault, id: it.id })
      : await new ApiClient(it.app!.vault).ownerPost<{ url: string }>(`/apps/${encodeURIComponent(it.app!.slug)}/widget/install`, { id: it.id });
    // A plain navigation after the answer: iOS blocks a window opened after an await.
    window.location.assign(r.url);
  });
  const remove = () => menu && run('remove', async () => {
    const it = menu.item;
    if (it.lab) {
      // By key: a gone or hidden card has no insight or project to name (I3).
      setBoard(await new ApiClient(null).post<BoardView>('/widgets/dc', { key: it.key, id: it.id, on: false }));
    } else if (it.source === 'dc') {
      setBoard(await new ApiClient(null).post<BoardView>('/widgets/dc', it.scope === 'threads' ? { scope: 'threads', on: false } : { vault: it.vault, id: it.id, on: false }));
    } else {
      await new ApiClient(it.app!.vault).post(`/apps/${encodeURIComponent(it.app!.slug)}/widget`, { id: it.id, on: false });
      await q.refetch();
    }
    haptic('success');
    closeMenu();
  });
  const onRemove = () => { if (menu?.item.installed) setConfirm(true); else void remove(); };

  const sheetItem = sheet ? items.find((i) => i.key === sheet.key && i.id === 'insight') ?? null : null;
  const sheetLab = sheetItem?.lab && !('hidden' in sheetItem.lab) && !sheetItem.lab.gone ? sheetItem.lab : null;

  if (!board) {
    if (q.error) return <p className="pg-list-note" role="alert" data-testid="pg-wd-failed">{t('phone.widgets.failed')}</p>;
    return (
      <div className="pg-wd-grid" data-testid="pg-wd-loading" aria-busy="true">
        <div className="pg-wd-skel" data-size="medium" aria-hidden="true" />
        <div className="pg-wd-skel" data-size="small" aria-hidden="true" />
        <div className="pg-wd-skel" data-size="small" aria-hidden="true" />
      </div>
    );
  }
  return (
    <>
      {note ? <p className="pg-list-note" role="alert" data-testid="pg-wd-note">{note}</p> : null}
      {items.length === 0 ? (
        <div className="pg-wd-empty" data-testid="pg-wd-empty">
          <b>{t('phone.widgets.empty')}</b>
          <p>{t('phone.widgets.emptyBody')}</p>
        </div>
      ) : (
        <div className="pg-wd-grid" ref={gridRef} data-testid="pg-wd-board" data-dragging={drag ? 'true' : undefined}>
          {shown.map((it) => {
            const key = itemKey(it);
            return (
              // A div, not a button: an insight face holds its own ↻ button inside.
              <div
                key={key}
                role="button"
                tabIndex={0}
                className={`pg-wd-cell ${PHONE_HOLD_CLASS}`}
                data-size={it.size}
                data-wkey={key}
                data-scope={it.scope}
                data-lifted={drag?.key === key ? 'true' : menu && itemKey(menu.item) === key ? (menuOut ? 'out' : 'true') : undefined}
                data-testid={`pg-wd-${it.source}-${it.id}`}
                onPointerDown={(e) => onDown(e, it)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onContextMenu={noContextMenu}
                onClick={(e) => tap(it, e.target)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                  e.preventDefault();
                  tap(it, e.target);
                }}
              >
                <WidgetCard item={it} asleep={asleep} now={now} readAt={board.readAt} logos={logos} onSettled={onSettled} />
              </div>
            );
          })}
        </div>
      )}
      {sheetItem && sheetLab?.headline ? (
        <Part of="insight" render={(m) => (
          <m.PhoneInsightSheet
            key={`${sheetItem.key}:${sheet?.n ?? 0}`}
            vault={sheetItem.vault}
            slug={sheetLab.slug}
            headline={sheetLab.headline!}
            asleep={asleep}
            autoRefresh={sheet?.auto}
            onSettled={onSettled}
            onClose={() => setSheet(null)}
          />
        )} />
      ) : null}
      {menu ? (
        <WidgetMenu
          m={menu}
          out={menuOut}
          logos={logos}
          homeScreen={board.homeScreen}
          asleep={asleep}
          now={now}
          readAt={board.readAt}
          busy={busy}
          err={err}
          confirm={confirm}
          onSize={(s) => void onSize(s)}
          onHome={() => void onHome()}
          onRemove={onRemove}
          onConfirm={() => void remove()}
          onCancelConfirm={() => setConfirm(false)}
          onClose={() => { held.current = false; closeMenu(); }}
        />
      ) : null}
    </>
  );
}
