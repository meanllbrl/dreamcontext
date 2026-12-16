import { Fragment, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { KIND_GLYPH } from '../../../lib/cardMention';
import { useAgendaCardActions } from './agendaCardActions';
import { nextOwedReveal, type PadStatus, type SuperChild, type SuperState, type TeamTodayRow } from '../../../lib/superTypes';
import type { OwnerInboxRow } from '../../../hooks/useAgents';
import { tr } from '../../../lib/assignToAgent';
import { bandHeadFor, superNotepad, superUnanswered, type AgendaRow, type JobLook, type ThreadKey } from './superHandover';
import { showApprovalRow, superApprovalSentence, type SuperApproval } from './superApprovals';
import { requestOpenAgents } from '../../../lib/openAgents';
import { ownerSlotMounted, showOwnerSlot } from './superJobsStore';
import { indexStopLine } from '../../../lib/indexStop';
import type { SuperQueueItem } from '../../../lib/superTypes';
import {
  TODAY_GROUPS, aboutRowOf, agendaProgress, askTarget, askVerb, askingCovered, bindJobs, claimsJob, dayGroups, filterEntries, holdOrder, jobAskRows, laterOptions, localDay, phoneRowMenu, placeBeside, rowActions, shiftDay, smallEntries, todayGroups,
  type AgendaEntry, type AgendaFilter, type AgendaGroup, type DayGroup, type RowActions,
} from './agendaGroups';
import { AgendaRowView, type AgendaSize, type AgendaTouch } from './AgendaRow';
import type { MessageAction } from '../chat/PhoneMessageActions';
import { AgendaStatusMenu, FloatLayer } from './AgendaStatusMenu';
import { AgendaLaterMenu } from './AgendaLaterMenu';
import { AgendaDetail, type DetailJob } from './AgendaDetail';
import { OPEN_ROW_DETAIL } from './agendaRowDetail';
import { useVaultId } from '../../../context/VaultContext';
import { AgendaDayNav, AgendaWeekStrip } from './AgendaDayNav';
import { searchDays, searchSources } from './agendaSearch';
import { AgendaFind } from './AgendaFind';
import type { AgendaDay } from './superApi';
import { MemberDoneRow, MemberMark, TodayJobs, WorkRow, type JobAsk, type TodayJob, type TodayMember } from './TodayJobs';
import type { TodayCtl } from './TodayTabActions';
import './SuperAgenda.css';
import './TodayColumn.css';
import { superAgentName } from '../../../lib/agentName';

export type { AgendaSize } from './AgendaRow';

/** A thread row's press (ajanda-filtre D1): the host filters the Super chat and answers whether
 *  the filter is now on (false: the same row was pressed again and it cleared). */
export interface ThreadPress {
  rowKey: string;
  row: AgendaRow;
  key: ThreadKey;
  /** A question or owner-card row: its card, brought into view after the filter lands. */
  focusItem?: string;
}

/** The row's machine detail (index-stop.ts writes JSON); an unreadable one still reads as a failed update. */
function parseStopDetail(detail: string | undefined): { reason: string; asOf: string | null; estUsd: number | null } {
  try {
    const d = JSON.parse(detail ?? '') as { reason?: unknown; asOf?: unknown; estUsd?: unknown };
    return {
      reason: typeof d.reason === 'string' ? d.reason : 'failed',
      asOf: typeof d.asOf === 'string' ? d.asOf : null,
      estUsd: typeof d.estUsd === 'number' ? d.estUsd : null,
    };
  } catch {
    return { reason: 'failed', asOf: null, estUsd: null };
  }
}

/** The paused brain sync's reason (brain-auto-sync.ts writes it in `detail`); unknown reads as held. */
function syncReason(row: OwnerInboxRow): string {
  try {
    const r = (JSON.parse(row.detail ?? '') as { reason?: unknown }).reason;
    return typeof r === 'string' && ['conflict', 'code-conflict', 'scrub', 'held', 'failed'].includes(r) ? r : 'held';
  } catch {
    return 'held';
  }
}

/** A brain sync stuck at one place for days (brain-auto-sync.ts marks it `stuck` in `detail`):
 *  how many days, and the place its note names; null when it is a first stop. */
export function syncStuck(row: Pick<OwnerInboxRow, 'detail'>, now: number): { days: number; place: string } | null {
  try {
    const d = JSON.parse(row.detail ?? '') as { stuck?: unknown; since?: unknown; note?: unknown };
    if (d.stuck !== true) return null;
    const since = typeof d.since === 'string' ? Date.parse(d.since) : NaN;
    const days = Number.isFinite(since) ? Math.max(2, Math.ceil((now - since) / 86_400_000)) : 2;
    return { days, place: typeof d.note === 'string' ? d.note : '' };
  } catch {
    return null;
  }
}

/** A Waiting line whose item is a card a child left (K7): it opens that card in the Super chat's
 *  slot, the same card the bar and the slot draw. */
export function agendaOpensSlot(queue: readonly Pick<SuperQueueItem, 'id' | 'card' | 'state'>[], itemId: string | undefined | null): boolean {
  return !!itemId && queue.some((q) => q.id === itemId && !!q.card && q.state !== 'done');
}

/** The error code a refused request carries (client.ts RequestError), or ''. */
const codeOf = (e: unknown): string => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');

/** Milliseconds to the next local midnight (the header and Today move to the new day by themselves). */
const toMidnight = (now: number) => { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.getTime() - now; };

/**
 * The owner's agenda, shared by him and the Super (task ajanda-gunluk, owner 14 Nov: "Günlük
 * tarzında"): a stage widget in four sizes plus the full / side-by-side view, live at every size
 * (learned rule d5xlppqj5a). A `‹ day ›` header browses days (the 7-day strip only in the full
 * view); lines are grouped by who acts next (Waiting on you, Super is on it, Added by you, Done,
 * "From earlier days" last and folded), newest update on top in each group, the order held while the
 * pointer is over the list. Each line carries one of five statuses; hover shows Done and Ask; his
 * own lines come from the add box. What any row may do is `rowActions` (agendaGroups.ts, C8):
 * this component draws exactly that and decides nothing itself.
 *
 * Nothing polls: the record is pushed; a day's archived Done lines come from `loadDay` (today's
 * merge on open, on a day change and after a pad change).
 */
export function SuperAgenda({ state, look, size: sizeProp, variant = 'full', wide = false, canShowChild, canOpenMember = true, remote = false, readOnly = false, onShowChild, onShowQuestion, onWriteAbout, onWriteAboutCard, onThread, threadRowKey = null, onPadStatus, onPadAdd, onPadRemove, loadDay, onDropOwed, loadDays, taskRows = [], onOpenTask, recallRows = [], syncRows = [], onUpdateIndex, indexUpdate = 'idle', approvals = [], onShowApproval, extra, working, onLater, teamMember, onOpenTeam, ctl, head, filter: filterOnProp = true, done: doneOn = true, scoreTab, beforeWork, afterWork, memberLook = false, emptyHint, only, touch = false }: {
  /** The phone's sheet (telefon-ajanda-duzen C1, size `column` only): rows carry no buttons (no
   *  gutter, no hover strip, no filter); a swipe left writes about a row and a long press opens its
   *  own menu (phoneRowMenu). Absent: the Mac's column, unchanged. */
  touch?: boolean;
  /** The record (the stage), or the phone's digest of it (PhoneAgenda): only these read. */
  state: Pick<SuperState, 'queue' | 'pad' | 'owed'> & Partial<Pick<SuperState, 'later' | 'containers' | 'team'>> & { teamToday?: readonly TeamTodayRow[]; children?: Readonly<Record<string, SuperChild>> };
  /** The Today column's day, search and add line, driven from the panel's tab row (C12).
   *  Absent: the agenda keeps its own (the stage card sizes, the phone). */
  ctl?: TodayCtl;
  /** Later (task bekleyen-sonra): put a Waiting row off until `until`, or bring it back (`null`).
   *  Main's own page only: absent = no Later button anywhere (the phone, a member's page). */
  onLater?: (key: string, until: number | null) => Promise<void>;
  /** An AI Team member as the roster draws them (its photo and name). */
  teamMember?: (slug: string) => TodayMember;
  /** A member row's press: the member's one stage card (its conversation) at the right. */
  onOpenTeam?: (card: string) => void;
  /** The drawn size (small, medium, large, wide) or the full / side-by-side view. */
  size?: AgendaSize;
  /** Older callers: `tile` = small (medium when `wide`), `full` = the full view. */
  variant?: 'tile' | 'full';
  wide?: boolean;
  look: JobLook;
  canShowChild: (sid: string) => boolean;
  onShowChild: (sid: string) => void;
  /** A question waiting on the owner: bring its card into view. */
  onShowQuestion: (item: string) => void;
  /** Ask on a row: its About chip into the Super composer. Absent: no Ask. */
  onWriteAbout?: (row: AgendaRow) => void;
  /** ↩ on a running job with no agenda row (C4): its card's About chip. Absent: no ↩ there. */
  onWriteAboutCard?: (id: string, title: string) => void;
  /** A row with a thread key was pressed (ajanda-filtre D1): filter the Super chat to it. The same
   *  row again clears it (the store decides). Absent: a line's press opens its detail, as before. */
  onThread?: (press: ThreadPress) => boolean;
  /** The row whose thread the Super chat shows: drawn highlighted while the filter is on. */
  threadRowKey?: string | null;
  /** His status change, Done included (`POST /api/super/pad`). Absent: no circle menu, no Done. */
  onPadStatus?: (id: string, status: PadStatus) => Promise<void>;
  /** His own line (`POST /api/super/pad/add`). Absent (no owner key here): no add box. */
  onPadAdd?: (text: string) => Promise<void>;
  /** His own open line taken off (`POST /api/super/pad/remove`). */
  onPadRemove?: (id: string) => Promise<void>;
  /** One day of the agenda (`GET /api/super/agenda-day`). Absent: no day browsing (the phone). */
  loadDay?: (date: string) => Promise<AgendaDay | null>;
  /** The days that have a file (`GET /api/super/agenda-days`): the search reads them all. Absent: it reads what is loaded. */
  loadDays?: () => Promise<string[]>;
  /** The phone's web view: rows are read, never changed (rowActions readOnly). */
  readOnly?: boolean;
  taskRows?: OwnerInboxRow[];
  onOpenTask?: (slug: string) => void;
  recallRows?: OwnerInboxRow[];
  syncRows?: OwnerInboxRow[];
  onUpdateIndex?: (row: OwnerInboxRow) => void;
  indexUpdate?: 'idle' | 'running' | 'failed';
  approvals?: SuperApproval[];
  onShowApproval?: (key: string) => void;
  /** His "Not needed" on an unanswered line; absent = read only. */
  onDropOwed?: (id: string) => void;
  /** Drawn after the groups in the large views: a member's "Görevleri". */
  extra?: ReactNode;
  canOpenMember?: boolean;
  /** The phone: a refused command cannot be allowed from its web view. */
  remote?: boolean;
  /** The Today column (size `column`): the running jobs' rows, drawn as the Working section; a
   *  Super line about one of them (`for`) is that row, never listed twice. */
  /** The running work (Today column): jobs, how to open one's chat, and the terminal rows. */
  working?: { jobs: readonly TodayJob[]; canOpen: (sid: string) => boolean; onOpen: (sid: string) => void; terms?: { working: ReactNode; nWorking: number; waiting: ReactNode; nWaiting: number } };
  /** Today column, a member's page (plan uye-ekrani-jakob C5): drawn instead of the "Today" head
   *  (no title, no day nav, no find). Absent = the Super's head, unchanged. */
  head?: ReactNode;
  /** Today column: one more tab in the filter strip, after Working (the Super's Scorecard). */
  scoreTab?: ReactNode;
  /** Today column: the All / Waiting / Working filter (default on). */
  filter?: boolean;
  /** Today column: the "Done today" section (default on). */
  done?: boolean;
  /** Today column: drawn before Waiting on you (a member's goal card, plan uye-profil A). */
  beforeWork?: ReactNode;
  /** Today column: drawn after Up next, before "Added by you" (a member's Scorecard, Tasks, Routines). */
  afterWork?: ReactNode;
  /** Today column on a member's page: "Now" for Working, section titles as headings, Up next and
   *  earlier days folded to one line each (plan uye-profil A). */
  memberLook?: boolean;
  /** Today column: the empty line's words; null draws none. Absent = the Super's hint. */
  emptyHint?: string | null;
  /** Today column, a member's page on a tab other than Overview: drawn INSTEAD of the lists (the
   *  agenda's head stays). Absent = the lists, unchanged. */
  only?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const size: AgendaSize = sizeProp ?? (variant === 'tile' ? (wide ? 'medium' : 'small') : 'full');
  // The phone's sheet has no filter pills: its section heads already carry the same counts (D3).
  const filterOn = filterOnProp && !touch;
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The card's head (owner 19 Nov: "çok kalabalık ve heavy"): inside a card, ONE header row is the
  // card's own head: ≡ Agenda on the left (the ≡ opens the day menu), search and list/board on the
  // right. The big date, the arrows, Today, the count and the bar are gone. Found by the slots the
  // card's head carries; with none (the phone, the full window) the agenda keeps its own header.
  const [slots, setSlots] = useState<{ glyph: HTMLElement; tools: HTMLElement; head: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    const body = rootRef.current?.closest('.super-card-frame');
    const glyph = body?.querySelector<HTMLElement>('[data-agenda-slot="glyph"]') ?? null;
    const tools = body?.querySelector<HTMLElement>('[data-agenda-slot="tools"]') ?? null;
    const head = glyph?.closest<HTMLElement>('.super-card-head') ?? null;
    setSlots(glyph && tools && head ? { glyph, tools, head } : null);
  }, [size]);
  const sade = !!slots && (size === 'small' || size === 'medium' || size === 'large');
  /** Small keeps its magnifier in the foot: the head's right side is the hover buttons' on a 160 px tile. */
  const toolsInHead = sade && size !== 'small';
  const [dayMenu, setDayMenu] = useState(false);
  const cardActions = useAgendaCardActions();
  // The tools' width, so a floating card's hover buttons step left of them (CSS: --agenda-tools-w).
  useLayoutEffect(() => {
    const frame = slots?.head.closest<HTMLElement>('.super-card-frame');
    const tools = slots?.tools;
    if (!frame || !tools) return undefined;
    const set = () => frame.style.setProperty('--agenda-tools-w', `${tools.offsetWidth ? tools.offsetWidth + 6 : 0}px`);
    set();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(set);
    ro?.observe(tools);
    return () => { ro?.disconnect(); frame.style.removeProperty('--agenda-tools-w'); };
  }, [slots, size, toolsInHead]);

  // The clock: a parked unanswered line shows ten minutes after his Stop, and the day turns at
  // local midnight. One timer each, nothing polls.
  const [clock, setClock] = useState(() => Date.now());
  const reveal = nextOwedReveal(state.owed, clock);
  useEffect(() => {
    if (reveal === null) return undefined;
    const id = window.setTimeout(() => setClock(Date.now()), Math.max(0, reveal - Date.now()) + 50);
    return () => window.clearTimeout(id);
  }, [reveal]);
  useEffect(() => {
    const id = window.setTimeout(() => setClock(Date.now()), toMidnight(Date.now()) + 50);
    return () => window.clearTimeout(id);
  }, [clock]);
  const now = Math.max(clock, Date.now());
  const today = localDay(now);

  // The day shown. It follows today across midnight unless he browsed away.
  // In the Today column the panel's tab row drives the day, the search and the add line (`ctl`,
  // C12); everywhere else the agenda keeps its own state.
  const [pickedOwn, setPickedOwn] = useState<string | null>(null);
  const picked = ctl ? ctl.picked : pickedOwn;
  const setPicked = ctl ? ctl.onPick : setPickedOwn;
  const day = picked && picked !== today ? picked : today;
  // A browsed day that has become today stops being browsed, so the card follows today again.
  useEffect(() => { if (picked === today) setPicked(null); }, [picked, today]);
  const onDay = (d: string) => { setPicked(d === today ? null : d); setSelected(null); setMenu(null); };

  // A day's Done lines from its file (C4). Today's is merged into the pushed pad; a past day is
  // the route's answer. Fetched on open, on a day change and after a pushed pad change.
  const pad = state.pad ?? [];
  const padKey = pad.map((p) => `${p.id}:${p.at}:${p.section}`).join(',');
  const [dayData, setDayData] = useState<Record<string, AgendaDay>>({});
  useEffect(() => {
    if (!loadDay) return undefined;
    let live = true;
    loadDay(day).then((d) => { if (live && d) setDayData((m) => ({ ...m, [day]: d })); }).catch(() => { /* the pushed pad still draws today */ });
    return () => { live = false; };
  }, [loadDay, day, padKey]);

  // The search (owner 17 Nov): a magnifier opens a field on the header row; it reads the lines of
  // EVERY day, so on open the days that have a file are loaded once (the cache is `dayData`).
  const [searchOwn, setSearchOwn] = useState(false);
  const [queryOwn, setQueryOwn] = useState('');
  const searchOpen = ctl ? ctl.searchOpen : searchOwn;
  const setSearchOpen = ctl ? ctl.onSearch : setSearchOwn;
  const query = ctl ? ctl.query : queryOwn;
  const setQuery = ctl ? ctl.onQuery : setQueryOwn;
  // Typing stays light: the list follows the field a moment later, never blocking a keystroke.
  const deferredQuery = useDeferredValue(query);
  const markQ = searchOpen && deferredQuery.trim() ? deferredQuery : undefined;
  useEffect(() => {
    if (!searchOpen || !loadDay || !loadDays) return undefined;
    let live = true;
    loadDays().then((days) => {
      // One day at a time: the archive only grows, and each answer redraws the results.
      void (async () => {
        for (const d of days) {
          if (!live) return;
          try { const one = await loadDay(d); if (live && one) setDayData((m) => (m[d] ? m : { ...m, [d]: one })); } catch { /* that day just stays out */ }
        }
      })();
    }).catch(() => { /* the loaded days still search */ });
    return () => { live = false; };
  }, [searchOpen, loadDay, loadDays]);
  const closeSearch = () => { setSearchOpen(false); setQuery(''); };

  const notepad = superNotepad(state, look, now);
  const unanswered = superUnanswered(state, now);
  // Rows he is putting off or bringing back right now: drawn where they are going until the
  // server answers (the push that lands first does not undo it), and put back if it refuses.
  const [laterPending, setLaterPending] = useState<ReadonlyMap<string, number | null>>(new Map());
  const laterMap = new Map((state.later ?? []).map((e) => [e.key, e.until] as [string, number]));
  for (const [k, v] of laterPending) { if (v === null) laterMap.delete(k); else laterMap.set(k, v); }
  const notepadShown = laterPending.size === 0 ? notepad : {
    ...notepad,
    waiting: notepad.waiting.map((r) => {
      if (!laterPending.has(r.key)) return r;
      const u = laterPending.get(r.key);
      const { laterUntil: _drop, ...rest } = r;
      return u === null || u === undefined ? rest : { ...rest, laterUntil: u };
    }),
  };
  const groups = todayGroups({
    notepad: notepadShown, unanswered, pad, routeDone: dayData[today]?.done ?? null,
    approvals, taskRows, recallRows, syncRows, children: state.children, now,
    later: laterMap,
    askingSids: new Set((working?.jobs ?? []).filter((j) => j.asking).map((j) => j.sid)),
    teamToday: state.teamToday,
  });
  const past = day !== today ? dayGroups(day, pad, dayData[day]?.done ?? null) : null;
  // Every count and the bar describe the day on screen (review r1): a past day's from its lines.
  const progress = past
    ? { done: past.dayDone.length, total: past.dayDone.length + past.dayOpen.length, working: 0, waiting: 0 }
    : agendaProgress(groups);

  // The order holds while the pointer is over the list (C3): it re-sorts on leave.
  const [held, setHeld] = useState<string[] | null>(null);
  const order = (entries: AgendaEntry[]) => holdOrder(entries, held);
  const listHandlers = {
    onPointerEnter: (e: ReactPointerEvent) => {
      if (e.pointerType === 'touch') return;
      setHeld([...TODAY_GROUPS.flatMap((g) => groups[g]), ...(past ? [...past.dayDone, ...past.dayOpen] : [])].map((x) => x.key));
    },
    onPointerLeave: () => setHeld(null),
  };

  // The detail (one at a time), the status menu, medium's filter, the small card's add popover.
  const [selected, setSelected] = useState<string | null>(null);
  const { bus: projectBus, vault: agendaVault } = useVaultId();
  // The filter strip's line name opens that line's detail here (agendaRowDetail).
  useEffect(() => {
    const on = (ev: Event) => {
      const key = (ev as CustomEvent).detail;
      if (typeof key !== 'string' || readOnly) return;
      // A stage kept warm behind the shown one (warmStages.ts) leaves it to that one.
      if (rootRef.current?.closest('[data-warm]')) return;
      setMenu(null);
      setSelected(key);
    };
    projectBus.addEventListener(OPEN_ROW_DETAIL, on);
    return () => projectBus.removeEventListener(OPEN_ROW_DETAIL, on);
  }, [readOnly, projectBus]);
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  // A day picked from the tab row clears the selection and the menu, as the agenda's own arrows do.
  const shownDay = useRef(day);
  useEffect(() => {
    if (shownDay.current === day) return;
    shownDay.current = day;
    setSelected(null);
    setMenu(null);
  }, [day]);
  // The Today column ticks a line Done with one click and offers Undo in place (Reminders, Gmail).
  const [colFilter, setColFilter] = useState<'all' | 'waiting' | 'working'>('all');
  const [colClosed, setColClosed] = useState<Record<string, boolean>>({});
  const [undo, setUndo] = useState<{ kind: 'done'; id: string; prev: PadStatus; text: string } | { kind: 'later'; key: string; text: string } | null>(null);
  const [laterMenu, setLaterMenu] = useState<{ key: string; anchor: HTMLElement; text: string } | null>(null);
  useEffect(() => {
    if (!undo) return undefined;
    const id = window.setTimeout(() => setUndo(null), 6000);
    return () => window.clearTimeout(id);
  }, [undo]);
  const [filter, setFilter] = useState<AgendaFilter>('waiting');
  // List or board (owner 15 Nov: "büyük görünümdeyken board görünümü de opsiyon olarak kalsın"):
  // his pick, kept on this Mac; the list is the default.
  const [view, setView] = useState<'list' | 'board'>(() => {
    try { return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list'; } catch { return 'list'; }
  });
  const pickView = (v: 'list' | 'board') => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
    // Every agenda drawn now (the card and its full screen) follows the pick at once.
    window.dispatchEvent(new CustomEvent(VIEW_EVENT, { detail: v }));
  };
  useEffect(() => {
    const on = (e: Event) => { const v = (e as CustomEvent).detail; if (v === 'list' || v === 'board') setView(v); };
    window.addEventListener(VIEW_EVENT, on);
    return () => window.removeEventListener(VIEW_EVENT, on);
  }, []);
  // A refused write (C8): its words and the line it belongs to (absent = the card's). Shown where
  // he is looking at every size: that line's detail when it is open, else the card's error line;
  // the add box shows its own (review r1, action-failure-shown-where-he-looks).
  const [error, setError] = useState<{ text: string; note?: string } | null>(null);

  // Every day's lines: today's groups, then each loaded day's own (a past day's Done lines and
  // the open lines born that day). The same line under two days is listed once, newest day.
  const found = markQ ? searchDays(
    searchSources(today, TODAY_GROUPS.flatMap((g) => groups[g]), pad, Object.fromEntries(Object.entries(dayData).map(([d, v]) => [d, v?.done ?? null]))),
    deferredQuery,
  ) : null;
  const all = [...TODAY_GROUPS.flatMap((g) => groups[g]), ...(past ? [...past.dayDone, ...past.dayOpen] : []), ...(found ? found.flatMap((g) => g.entries) : [])];
  const selectedEntry = selected ? all.find((e) => e.key === selected) ?? null : null;
  useEffect(() => { if (selected && !selectedEntry) setSelected(null); }, [selected, selectedEntry]);
  useEffect(() => { setError(null); }, [selected]);
  // The small and medium cards have no room to keep a stale refusal: it leaves after a while.
  useEffect(() => {
    if (!error) return undefined;
    const t = window.setTimeout(() => setError(null), 8000);
    return () => window.clearTimeout(t);
  }, [error]);

  const actionsOf = (e: AgendaEntry): RowActions => rowActions(e, { readOnly, later: !!onLater && day === today, size });
  const explain = (e: unknown): string => {
    const code = codeOf(e);
    return code === 'unknown_note' ? t('super.agenda.detail.archived') : code === 'pad_full' ? t('super.agenda.full') : (e instanceof Error && e.message) || t('super.agenda.failed');
  };
  const fail = (e: unknown, note?: string) => setError({ text: explain(e), ...(note ? { note } : {}) });
  const setStatus = async (id: string, status: PadStatus): Promise<boolean> => {
    if (!onPadStatus) return false;
    setError(null);
    try { await onPadStatus(id, status); return true; } catch (e) { fail(e, id); return false; }
  };
  /** Later or Bring back now: drawn at once, held until the server answers; a refusal puts the
   *  row back where it was with its reason (criterion 6). Resolves true when it landed. */
  const putOff = async (key: string, until: number | null): Promise<boolean> => {
    if (!onLater) return false;
    setError(null);
    setLaterPending((m) => new Map(m).set(key, until));
    try {
      await onLater(key, until);
      return true;
    } catch {
      setError({ text: t('super.today.laterFailed') });
      return false;
    } finally {
      setLaterPending((m) => { const n = new Map(m); n.delete(key); return n; });
    }
  };

  // A question's own press, as today: a card a child left opens in the Super chat's slot; a
  // routine, its approval row; a member, its page; a child's permission or need, that child.
  const showsChild = (r: AgendaRow) => !r.member && !r.routine
    && (r.chip === 'permission' || r.chip === 'queued' || r.chip === 'needsYou' || r.chip === 'refusal' || r.chip === 'stalled' || !!r.direct);
  const cardItem = (r: AgendaRow) => agendaOpensSlot(state.queue, r.item);
  /** A member's one stage card on this stage: today's team row names it, else the team card whose
   *  job is that member's. Null when no such card stands (it was closed). */
  const memberCard = (slug: string): string | null => {
    const id = state.teamToday?.find((j) => j.member === slug)?.card
      ?? state.containers?.find((c) => c.kind === 'team' && state.team?.find((j) => j.id === c.ref)?.member === slug)?.id;
    return id && state.containers?.some((c) => c.id === id) ? id : null;
  };
  const pressQuestion = (r: AgendaRow) => {
    if (!r.item) return;
    if (cardItem(r) && showOwnerSlot(r.item)) return;
    if (r.routine) {
      if (canOpenMember && !showApprovalRow(`routine:${r.routine}`)) requestOpenAgents({ slug: r.member || r.routine });
      return;
    }
    if (r.member) {
      // His conversation with the member, in the right panel, when its stage card stands (review r1,
      // approved frame c1); the member's page otherwise.
      const card = onOpenTeam ? memberCard(r.member) : null;
      if (card && onOpenTeam) { onOpenTeam(card); return; }
      if (canOpenMember) requestOpenAgents({ slug: r.member });
      return;
    }
    if (showsChild(r) && r.sid && canShowChild(r.sid)) { onShowChild(r.sid); return; }
    // A child the page cannot show: its item comes to the band, where it is answered in place
    // (field 2026-11-26: the press did nothing). Only a band item: never another item's answer.
    if (showsChild(r) && !inBand(r.item)) return;
    onShowQuestion(r.item);
  };
  /** The band can show this very item (a refused command, a permission, a stopped member). */
  const inBand = (item: string) => bandHeadFor({ queue: state.queue as SuperQueueItem[] }, item)?.id === item;
  const fallbackActs = (r: AgendaRow) => (r.member && !r.routine && onOpenTeam && memberCard(r.member) ? true : r.member || r.routine ? canOpenMember : showsChild(r) ? (!!r.sid && canShowChild(r.sid)) || (!!r.item && inBand(r.item)) : true);
  const questionClickable = (r: AgendaRow) => !!r.item && ((cardItem(r) && ownerSlotMounted(r.item)) || fallbackActs(r));

  const fmtTime = useCallback((ms: number) => {
    const sameDay = localDay(ms) === today;
    return sameDay
      ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(ms)
      : new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(ms);
  }, [locale, today]);
  const fmtDay = useCallback((d: string) => {
    const [y, m, dd] = d.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(y, m - 1, dd, 12));
  }, [locale]);

  const fmtBack = (ms: number) => {
    const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
    return localDay(ms) === today ? clock : `${new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(ms)} ${clock}`;
  };
  /** A Later row's second line: when it comes back, and, when a job stands still on it, that. */
  const laterLine = (e: AgendaEntry): ReactNode => (
    <>
      <span className="today-later-when" data-testid="today-later-when">{tr(t, 'super.today.backAt', 'back {time}', { time: fmtBack(e.laterUntil ?? now) })}</span>
      {e.kind === 'question' && e.row?.chip !== 'queued' && <span className="today-job-waits" data-testid="today-job-waits">{' · '}{tr(t, 'super.today.jobWaits', 'a job waits on this')}</span>}
    </>
  );
  const jobOf = (e: AgendaEntry): DetailJob | null => {
    const sid = e.row?.for;
    if (!sid) return null;
    const ch = state.children?.[sid];
    return { mode: ch?.mode, line: e.row?.line || ch?.brief, task: ch?.task, canOpen: canShowChild(sid) };
  };
  const groupName = (g: AgendaGroup | DayGroup) => t(`super.agenda.group.${g}`);

  const inlineDetail = size === 'wide' || size === 'full' || size === 'column';
  // An archived line keeps its day file's id: a message about it joins its thread (C3).
  const aboutRow = (e: AgendaEntry): AgendaRow => aboutRowOf(e)!;
  // One press, one job (owner 27 Nov): pressing a row closes another row's open detail.
  const closeOther = (key: string) => { if (selected && selected !== key) { setMenu(null); setSelected(null); } };
  /** A thread row's press: filter (or, the same row, unfilter); a question or owner-card row then
   *  brings its card into view through its own door, once the filtered chat has drawn (D3). */
  const pressThread = (e: AgendaEntry, r: AgendaRow, focusItem?: string): boolean => {
    closeOther(e.key);
    if (!onThread || !r.thread) return false;
    const on = onThread({ rowKey: e.key, row: r, key: r.thread, ...(focusItem ? { focusItem } : {}) });
    if (on && focusItem) requestAnimationFrame(() => requestAnimationFrame(() => pressQuestion(r)));
    return on;
  };

  /** A question row's press: its thread (then its answer), or its answer, or nothing. */
  const questionPress = (e: AgendaEntry): (() => void) | undefined => {
    const r = e.row;
    if (!r) return undefined;
    return actionsOf(e).press === 'thread' && onThread ? () => { pressThread(e, r, r.item); } : questionClickable(r) ? () => pressQuestion(r) : undefined;
  };
  /** What a refused command waits on, in plain words (the command itself is on the card): the
   *  safety check only when it was the safety check (no Allow lifts it), else just "stopped". */
  const refusalLine = (r: AgendaRow) => r.safety
    ? tr(t, 'super.today.askRefusal', 'The safety check stopped a command: your answer is needed')
    : tr(t, 'super.today.askStopped', 'A command was stopped: your answer is needed');

  // ── One row, by kind ──────────────────────────────────────────────────────────
  const laterText = (e: AgendaEntry): string => e.approval?.title ?? e.inbox?.title ?? ((e.row?.chip === 'ask' && e.row.line) || e.row?.text) ?? '';
  const laterHover = (e: AgendaEntry) => ({
    later: (anchor: HTMLElement) => setLaterMenu({ key: e.key, anchor, text: laterText(e) }),
    bringBack: () => { void putOff(e.key, null); },
  });
  /** The phone row's gestures and long-press menu (C2, C3): only what this row can run there. */
  const laterWord = (id: string) => t(`super.today.later${id === 'hour' ? 'Hour' : id === 'evening' ? 'Evening' : id === 'morning' ? 'Morning' : 'Week'}`);
  // Built once per render, never per row.
  const hhmm = touch ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }) : null;
  const weekday = touch ? new Intl.DateTimeFormat(locale, { weekday: 'short' }) : null;
  const touchOf = (e: AgendaEntry, a: RowActions, h: { ask?: () => void; notNeeded?: () => void } = {}, source?: string): AgendaTouch | undefined => {
    if (!touch || !hhmm || !weekday) return undefined;
    const items = phoneRowMenu({ entry: e, actions: a }, { ask: !!h.ask, done: !!onPadStatus, notNeeded: !!h.notNeeded });
    const later = (): MessageAction[] => laterOptions(Date.now()).map((o) => ({
      key: `later-${o.id}`, label: laterWord(o.id), icon: 'clock',
      hint: o.id === 'week' ? `${weekday.format(o.until)} ${hhmm.format(o.until)}` : hhmm.format(o.until),
      // The list is built when it opens (a lazy sub), so the time shown is the one sent; a choice
      // that has passed since (this evening, after 21:00) is not sent at all.
      run: () => {
        if (o.until <= Date.now()) return;
        void putOff(e.key, o.until).then((ok) => { if (ok) setUndo({ kind: 'later', key: e.key, text: laterText(e) }); });
      },
    }));
    const menu = items.map((k): MessageAction => {
      if (k === 'ask') return { key: 'ask', label: t(askVerb(e) === 'answer' ? 'phone.agenda.answerAbout' : 'phone.agenda.writeAbout'), icon: 'reply', typing: true, run: () => h.ask?.() };
      if (k === 'done') {
        return {
          key: 'done', label: t('super.agenda.status.done'), icon: 'done',
          run: () => {
            const r = e.row!;
            const id = r.note as string;
            const prev = r.status as PadStatus;
            void setStatus(id, 'done').then((ok) => { if (ok) setUndo({ kind: 'done', id, prev, text: r.text }); });
          },
        };
      }
      if (k === 'later') return { key: 'later', label: t('super.today.later'), icon: 'clock', run: () => {}, sub: later };
      if (k === 'bringBack') return { key: 'bringBack', label: t('super.today.bringBack'), icon: 'up', run: () => { void putOff(e.key, null); } };
      return { key: 'notNeeded', label: t('super.agenda.owed.drop'), icon: 'close', danger: true, run: () => h.notNeeded?.() };
    });
    return { menu, ...(h.ask ? { onSwipe: h.ask } : {}), ...(source ? { source } : {}) };
  };
  const rowOf = (e: AgendaEntry) => {
    const a = actionsOf(e);
    const lh = laterHover(e);
    const backLine = e.group === 'later' ? laterLine(e) : undefined;
    const rowTime = (ms: number | null) => (e.group === 'later' || ms === null ? '' : fmtTime(ms));
    if (e.kind === 'team' && e.team) {
      const j = e.team;
      const m = teamMember?.(j.member) ?? { slug: j.member, name: j.member, hasPhoto: false };
      return <MemberDoneRow key={e.key} member={m} brief={j.brief} failed={j.status === 'failed'} onOpen={onOpenTeam ? () => onOpenTeam(j.card) : undefined} />;
    }
    if (e.kind === 'approval' && e.approval) {
      const ap = e.approval;
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={ap.title}
          line={backLine ?? superApprovalSentence(ap, t)}
          chips={<span className="super-agenda-chip" data-kind="approval">{t('super.jobs.chip.approval')}</span>}
          time="" onPress={onShowApproval ? () => onShowApproval(ap.key) : undefined} onHover={lh} touch={touchOf(e, a)}
        />
      );
    }
    if (e.kind === 'recall' && e.inbox) {
      const r = e.inbox;
      const line = indexStopLine(parseStopDetail(r.detail), t);
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={line} line={backLine}
          chips={<span className="super-agenda-chip" data-kind="recall" data-state={indexUpdate}>{t(indexUpdate === 'running' ? 'super.agenda.index.running' : indexUpdate === 'failed' ? 'super.agenda.index.failed' : 'aiteam.inbox.update-index')}</span>}
          time={rowTime(e.at)}
          onPress={onUpdateIndex && indexUpdate !== 'running' ? () => onUpdateIndex(r) : undefined} onHover={lh} touch={touchOf(e, a)}
        />
      );
    }
    if (e.kind === 'sync' && e.inbox) {
      const stuck = syncStuck(e.inbox, now);
      const line = stuck
        ? tr(t, syncReason(e.inbox) === 'conflict' ? 'super.agenda.sync.stuck-conflict' : 'super.agenda.sync.stuck', e.inbox.title, { days: String(stuck.days) })
        : tr(t, `super.agenda.sync.${syncReason(e.inbox)}`, e.inbox.title);
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={line} line={backLine ?? (stuck?.place || undefined)}
          chips={<span className="super-agenda-chip" data-kind="sync">{tr(t, 'super.agenda.chip.sync', 'Brain sync')}</span>}
          time={rowTime(e.at)} onHover={lh} touch={touchOf(e, a)}
        />
      );
    }
    if (e.kind === 'task' && e.inbox) {
      const r = e.inbox;
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={r.title} line={backLine ?? r.detail}
          chips={<span className="super-agenda-chip" data-kind="task">{tr(t, 'super.agenda.chip.task', 'Task')}</span>}
          time={rowTime(e.at)}
          onPress={onOpenTask ? () => onOpenTask(r.ref) : undefined} onHover={lh} touch={touchOf(e, a)}
        />
      );
    }
    const r = e.row;
    if (!r) return null;
    if (e.kind === 'owed') {
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={r.text}
          chips={<span className="super-agenda-chip" data-kind="owed">{tr(t, r.owedKind === 'result' ? 'super.agenda.owed.result' : 'super.agenda.owed.msg', r.owedKind === 'result' ? 'Result' : 'Your message')}</span>}
          time={e.at !== null ? fmtTime(e.at) : ''}
          onPress={a.press === 'thread' && onThread ? () => pressThread(e, r) : undefined}
          threadOn={threadRowKey === e.key}
          onHover={{ ask: onWriteAbout ? () => onWriteAbout(r) : undefined, notNeeded: onDropOwed && r.owed ? () => onDropOwed(r.owed as string) : undefined }}
          touch={touchOf(e, a, { ask: onWriteAbout ? () => onWriteAbout(r) : undefined, notNeeded: onDropOwed && r.owed ? () => onDropOwed(r.owed as string) : undefined })}
        />
      );
    }
    if (e.kind === 'question') {
      // The Super's own question is named by its words (approved drawing): its chip already says
      // who asks. A job's or member's question keeps who asks as its name, the words under it.
      const own = r.chip === 'ask' && !!r.line;
      // An AI Team member asking him (approved frame c1): its photo with a pink dot, the question
      // as the title, "<Member> · asks you" under it.
      const asker = r.member && !r.routine ? (teamMember?.(r.member) ?? { slug: r.member, name: r.text || r.member, hasPhoto: false }) : null;
      const line = e.group === 'later' ? laterLine(e) : r.allowed
        ? <span data-testid="super-agenda-allowed">{t('owner.answer.allowedWaiting')}</span>
        : remote && r.chip === 'refusal'
          ? <span data-testid="super-agenda-phone-refusal">{t('owner.answer.phoneRefusal')}</span>
          : asker && r.chip === 'question' && r.line ? <span data-testid="today-member-asks">{asker.name}{' · '}{tr(t, 'super.today.asksYou', 'asks you')}</span>
          : r.chip === 'refusal' ? refusalLine(r)
          : own ? undefined : r.line || undefined;
      return (
        <AgendaRowView
          key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={own || (asker && r.chip === 'question' && r.line) ? r.line as string : r.text} line={line}
          lead={asker ? <MemberMark member={asker} state="asking" /> : undefined}
          chips={r.chip ? <span className="super-agenda-chip" data-kind={r.chip}>{t(`super.jobs.chip.${r.chip}`)}</span> : undefined}
          time={e.at !== null ? fmtTime(e.at) : ''}
          onPress={questionPress(e)}
          threadOn={threadRowKey === e.key}
          onHover={{ ...lh, ask: onWriteAbout ? () => onWriteAbout(r) : undefined }}
          touch={touchOf(e, a, { ask: onWriteAbout ? () => onWriteAbout(r) : undefined })}
        />
      );
    }
    // An agenda line: live or archived (C8).
    const job = r.for ? state.children?.[r.for] : undefined;
    const chips = (
      <>
        {e.fromDay && <span className="super-agenda-chip" data-kind="day">{e.group === 'earlier' ? fmtDay(e.fromDay) : r.section === 'done' ? tr(t, 'super.agenda.detail.fromDay', 'from {day}', { day: fmtDay(e.fromDay) }) : tr(t, 'super.agenda.since', 'since {day}', { day: fmtDay(e.fromDay) })}</span>}
        {r.auto && <span className="super-agenda-chip" data-kind="auto" data-testid="super-agenda-auto">{t('super.agenda.auto')}</span>}
        {(size === 'full' || size === 'wide') && job?.mode && e.group !== 'done' && <span className="super-agenda-chip" data-kind="mode">{job.mode}</span>}
        {size === 'full' && r.author === 'owner' && r.status && r.section !== 'done' && <span className="super-agenda-chip" data-kind="status">{t(`super.agenda.status.${r.status}`)}</span>}
      </>
    );
    const ask = onWriteAbout ? () => onWriteAbout(aboutRow(e)) : undefined;
    const lineLater = e.group === 'later' ? laterLine(e) : undefined;
    const toggleDetail = () => { setMenu(null); setSelected((k) => (k === e.key ? null : e.key)); };
    // One press, one job (owner 27 Nov): the press only filters the chat; ⋯ opens the detail at
    // column, wide and full (small and medium reach it from the strip's line name). Ask writes
    // about the line without filtering. A touch screen at wide and full has no hover, so no ⋯: there
    // the tap opens the detail with the filter, as before (the column draws its ⋯ on touch).
    const threaded = a.press === 'thread' && !!onThread;
    const tapDetail = threaded && size !== 'column' && a.hover.includes('more');
    return (
      <AgendaRowView
        key={e.key} menuOpen={laterMenu?.key === e.key} mark={markQ} entry={e} actions={a} size={size} label={r.text} chips={chips} line={lineLater}
        time={e.group === 'earlier' || e.group === 'later' || (e.fromDay && r.section !== 'done') ? '' : fmtTime(e.at ?? r.at)}
        selected={selected === e.key}
        threadOn={threadRowKey === e.key}
        onPress={threaded
          ? () => { pressThread(e, aboutRow(e)); if (tapDetail && noHover()) { closeOther(e.key); toggleDetail(); } }
          : a.press === 'detail' || a.press === 'thread' ? () => { closeOther(e.key); toggleDetail(); } : undefined}
        // The status icon always opens the five statuses (owner 26 Nov); it never closes a line itself.
        onMenu={a.menu && onPadStatus ? (anchor) => setMenu({ key: e.key, anchor }) : undefined}
        onHover={{ ...lh, ask, more: toggleDetail }}
        touch={touchOf(e, a, { ask }, e.group === 'later' ? undefined : (r.author === 'owner' ? t('phone.agenda.yours') : t('phone.agenda.fromSuper').replace('{name}', () => superAgentName(agendaVault))))}
      />
    );
  };

  const menuEntry = menu ? all.find((e) => e.key === menu.key) : null;
  const statusMenu = menu && menuEntry?.row?.status && menuEntry.row.note && (
    <AgendaStatusMenu
      anchor={menu.anchor}
      current={menuEntry.row.status}
      onClose={() => setMenu(null)}
      onPick={(s) => {
        const id = menuEntry.row!.note as string;
        const prev = menuEntry.row!.status as PadStatus;
        const text = menuEntry.row!.text;
        // Done from the Today column keeps its Undo row.
        void setStatus(id, s).then((ok) => { if (ok && s === 'done' && size === 'column') setUndo({ kind: 'done', id, prev, text }); });
      }}
    />
  );

  // Esc closes an inline detail (the Today column's row detail), the familiar pattern, and nothing
  // behind it: a menu, the find box or the add line over it stop the key first (it never reaches
  // this bubble listener), and AgentSurface leaves Esc alone while a detail is open.
  const hasInlineDetail = inlineDetail && selected !== null;
  useEffect(() => {
    if (!hasInlineDetail) return;
    const esc = (e: KeyboardEvent) => {
      // The chat's thread filter (the pressed row) and its detail are one unit: if that handler ran
      // first and ended the filter, the detail still closes with it. Any other owner of Esc (a menu,
      // the add line, the find box) stops the key before it gets here.
      if (e.key !== 'Escape') return;
      // Kept warm behind the shown stage (warmStages.ts): its Esc is not this one's.
      if (rootRef.current?.closest('[data-warm]')) return;
      // A field the owner is typing in (the chat's box, a find box) keeps its own Esc.
      if ((document.activeElement as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"], .agent-composer')) return;
      e.preventDefault();
      e.stopPropagation();
      setSelected(null);
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [hasInlineDetail]);

  // ── The detail: inside the card when wide or full, beside it otherwise ───────────
  const detailBody = (e: AgendaEntry) => {
    const a = actionsOf(e);
    const r = e.row!;
    const id = r.note as string | undefined;
    const job = jobOf(e);
    return (
      <AgendaDetail
        entry={e} actions={a} group={groupName(e.group)} job={job} fmtTime={fmtTime} fmtDay={fmtDay}
        error={error && error.note === id ? error.text : ''}
        onClose={() => setSelected(null)}
        onAsk={a.hover.includes('ask') && onWriteAbout ? () => onWriteAbout(aboutRow(e)) : undefined}
        onDone={a.menu && onPadStatus && id ? () => { void setStatus(id, 'done'); } : undefined}
        onRemove={a.remove && onPadRemove && id ? () => {
          setError(null);
          onPadRemove(id).then(() => setSelected(null)).catch((e) => fail(e, id));
        } : undefined}
        onOpenChat={job?.canOpen && r.for ? () => onShowChild(r.for as string) : undefined}
        onOpenTask={job?.task && onOpenTask ? () => onOpenTask(job.task as string) : undefined}
      />
    );
  };
  const floatingDetail = !inlineDetail && selectedEntry && actionsOf(selectedEntry).detail !== 'none' && (
    <FloatLayer
      anchorOf={() => (rootRef.current?.closest('[data-stage-key]') as HTMLElement | null) ?? rootRef.current}
      place={(card, s) => {
        const centre = rootRef.current?.closest('.super-surface')?.querySelector('[data-testid="super-centre"]')?.getBoundingClientRect() ?? null;
        return placeBeside({ x: card.left, y: card.top, width: card.width, height: card.height }, s.width, s.height, { width: window.innerWidth, height: window.innerHeight }, centre ? { x: centre.left, y: centre.top, width: centre.width, height: centre.height } : null);
      }}
      onClose={() => setSelected(null)}
      className="agenda-detail agenda-detail--float"
      testId="super-agenda-detail-float"
      role="dialog"
      label={selectedEntry.row?.text}
    >
      {detailBody(selectedEntry)}
    </FloatLayer>
  );

  // ── The add button (one box, no picker: a line he adds is his) ──────────────────
  // A round + floating at the card's bottom-right corner at every size (owner 15 Nov: "kartın sağ
  // alt köşesine bir floating artı butonu"); it opens a small box in place.
  const fab = onPadAdd && !readOnly && day === today && <AgendaFab onAdd={onPadAdd} explain={explain} onStart={() => setError(null)} />;
  // Its own corner: a strip under the scrolling lines, so the visible list ends above the + and no
  // line ever sits under it, at rest or scrolling (owner 15 Nov).
  const strip = fab && <div className="agenda-strip" data-testid="super-agenda-strip">{fab}</div>;
  const pct = (n: number) => (progress.total ? Math.round((n / progress.total) * 100) : 0);
  const bar = (
    <div className="agenda-bar" aria-hidden>
      <span className="agenda-bar-done" style={{ width: `${pct(progress.done)}%` }} />
      <span className="agenda-bar-run" style={{ width: `${pct(progress.working)}%` }} />
    </div>
  );
  const nav = (long: boolean) => (loadDay
    ? <AgendaDayNav day={day} onDay={onDay} locale={locale} long={long} />
    : <span className="agenda-day" data-testid="super-agenda-day" data-day={day}>{new Intl.DateTimeFormat(locale, { day: 'numeric', month: long ? 'long' : 'short' }).format(now)}</span>);
  const pastBar = sade && loadDay && day !== today && (
    <div className="agenda-pastbar" data-testid="super-agenda-pastbar">
      <AgendaDayNav day={day} onDay={onDay} locale={locale} long={false} />
      <button type="button" className="agenda-today-btn" data-testid="super-agenda-today" onClick={() => onDay(today)}>{t('super.agenda.today')}</button>
    </div>
  );
  const progressText = tr(t, 'super.agenda.progress', '{done} of {total} done', { done: String(progress.done), total: String(progress.total) });

  // ── The lists ───────────────────────────────────────────────────────────────
  const [doneOpen, setDoneOpen] = useState(false);
  // Lines no job keeps true and unchanged 2h+ are said ONCE, quietly, on their group's head
  // (owner pick A, 15 Nov: a pill on every row crowded the list), never per row.
  const staleNote = (g: string, rows: AgendaEntry[]) => {
    const n = rows.filter((e) => e.row?.stale).length;
    return n > 0 && (
      <span className="super-agenda-stale-n" data-testid={`super-agenda-stale-${g}`} title={t('super.agenda.staleTitle')}>
        {'· '}{tr(t, 'super.agenda.stale', '{n} unchanged 2h+', { n: String(n) })}
      </span>
    );
  };
  const groupList = (cap: boolean) => {
    if (past) {
      const sections: DayGroup[] = ['dayDone', 'dayOpen'];
      const empty = sections.every((g) => past[g].length === 0);
      return (
        <div className="agenda-groups" {...listHandlers}>
          {empty && <div className="super-agenda-empty">{t('super.agenda.nothingDay')}</div>}
          {sections.map((g) => past[g].length > 0 && (
            <section key={g} className="super-agenda-sec" data-section={g} data-testid={`super-agenda-section-${g}`}>
              <h3 className="super-agenda-sec-h"><span>{groupName(g)}</span><span className="super-agenda-n">{past[g].length}</span>{staleNote(g, past[g])}</h3>
              {order(past[g]).map(rowOf)}
            </section>
          ))}
        </div>
      );
    }
    // The phone leaves Later out (criterion 2): its rows are put off on the Mac only.
    const listed = readOnly ? TODAY_GROUPS.filter((g) => g !== 'later') : TODAY_GROUPS;
    const empty = listed.every((g) => groups[g].length === 0);
    return (
      <div className="agenda-groups" {...listHandlers}>
        {empty && <div className="super-agenda-empty">{t('super.agenda.emptyHint')}</div>}
        {listed.map((g) => {
          const rows = order(groups[g]);
          if (!rows.length) return null;
          const capped = cap && g === 'done' && !doneOpen && rows.length > 5;
          const shown = capped ? rows.slice(0, 5) : rows;
          const head = (
            <h3 className="super-agenda-sec-h">
              <span>{groupName(g)}</span>
              <span className="super-agenda-n" data-testid={`super-agenda-count-${g}`}>{rows.length}</span>
              {staleNote(g, rows)}
            </h3>
          );
          if (g === 'earlier' || g === 'later') {
            return (
              <details key={g} className={`super-agenda-sec agenda-${g}`} data-section={g} data-testid={`super-agenda-section-${g}`}>
                <summary>{head}</summary>
                {shown.map(rowOf)}
              </details>
            );
          }
          return (
            <section key={g} className="super-agenda-sec" data-section={g} data-testid={`super-agenda-section-${g}`}>
              {head}
              {shown.map(rowOf)}
              {capped && (
                <button type="button" className="agenda-more" data-testid="super-agenda-more" onClick={() => setDoneOpen(true)}>
                  {tr(t, 'super.agenda.more', '+ {n} more', { n: String(rows.length - 5) })}
                </button>
              )}
            </section>
          );
        })}
        {extra}
      </div>
    );
  };

  // ── The board: the same lines in three columns, waiting on him, on it, done ───────
  const board = () => {
    const cols: Array<[string, string, AgendaEntry[]]> = [
      ['waiting', groupName('waiting'), groups.waiting],
      ['onit', t('super.agenda.filter.onit'), [...groups.super, ...groups.mine]],
      ['done', groupName('done'), groups.done],
    ];
    return (
      <div className="agenda-board" data-testid="super-agenda-board" {...listHandlers}>
        {cols.map(([k, name, rows]) => (
          <section key={k} className="agenda-board-col super-agenda-sec" data-section={k === 'onit' ? 'super' : k} data-testid={`super-agenda-board-${k}`}>
            <h3 className="super-agenda-sec-h"><span>{name}</span><span className="super-agenda-n">{rows.length}</span>{staleNote(k, rows)}</h3>
            {rows.length === 0 && <div className="super-agenda-empty">{t('super.agenda.nothing')}</div>}
            {order(rows).map(rowOf)}
          </section>
        ))}
      </div>
    );
  };
  const boardOn = view === 'board' && !past;
  // The member's tasks (extra) stay under the board, never a fourth column.
  const lines = (cap: boolean) => results ?? (boardOn ? <>{board()}{extra}</> : groupList(cap));
  const viewSwitch = !past && (
    <div className="agenda-viewswitch" role="group" aria-label={tr(t, 'super.agenda.view.label', 'View')}>
      {(['list', 'board'] as const).map((v) => (
        <button key={v} type="button" className="agenda-viewswitch-btn" data-testid={`super-agenda-view-${v}`} aria-pressed={view === v} data-on={view === v ? 'true' : undefined}
          title={tr(t, `super.agenda.view.${v}`, v === 'list' ? 'List' : 'Board')} aria-label={tr(t, `super.agenda.view.${v}`, v === 'list' ? 'List' : 'Board')} onClick={() => pickView(v)}>
          {v === 'list'
            ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3 4h10M3 8h10M3 12h10" /></svg>
            : <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><rect x="2" y="3" width="3.5" height="10" rx="1" /><rect x="6.25" y="3" width="3.5" height="7" rx="1" /><rect x="10.5" y="3" width="3.5" height="5" rx="1" /></svg>}
        </button>
      ))}
    </div>
  );

  // ── The search: the magnifier (beside the view switch), the field that replaces the header
  // row's words while it is open, and the results that replace the lists ───────────────────
  const find = <AgendaFind open={searchOpen} query={query} onOpen={() => setSearchOpen(true)} onClose={closeSearch} onQuery={setQuery} />;
  const findOn = searchOpen ? 'open' : undefined;
  /** The matching lines of every day, under the day's heading; one quiet line when none match. */
  const results = found && (
    <div className="agenda-groups agenda-results" data-testid="super-agenda-results">
      {found.length === 0 && <div className="super-agenda-empty" data-testid="super-agenda-no-results">{t('super.agenda.search.none')}</div>}
      {found.map((g) => (
        <section key={g.day} className="super-agenda-sec" data-section="search" data-day={g.day} data-testid="super-agenda-result-day">
          <h3 className="super-agenda-sec-h"><span>{fmtDay(g.day)}</span><span className="super-agenda-n">{g.entries.length}</span></h3>
          {g.entries.map(rowOf)}
        </section>
      ))}
    </div>
  );

  // Shown unless the open detail is the line it belongs to (that detail shows it).
  const inDetail = !!error?.note && selectedEntry?.row?.note === error.note && actionsOf(selectedEntry).detail !== 'none';
  const errorLine = error && !inDetail && <p className="agenda-error" role="alert" data-testid="super-agenda-error" title={error.text}>{error.text}</p>;
  // Later's menu and its Undo line belong to every size that offers Later on a row (end review
  // r1, control-drawn-without-its-surface): drawn once here, placed by each size below.
  const undoLine = undo && (
    <div className="today-undo" role="status" data-testid="today-undo" data-kind={undo.kind}>
      <span>{undo.kind === 'done' ? tr(t, 'super.today.markedDone', '{name} marked done', { name: undo.text }) : tr(t, 'super.today.movedLater', 'Moved to Later')}</span>
      <button type="button" data-testid="today-undo-btn" onClick={() => { const u = undo; setUndo(null); if (u.kind === 'done') void setStatus(u.id, u.prev); else void putOff(u.key, null); }}>{tr(t, 'super.today.undo', 'Undo')}</button>
    </div>
  );
  const laterMenuEl = laterMenu && (
    <AgendaLaterMenu
      anchor={laterMenu.anchor}
      now={Date.now()}
      locale={locale}
      onClose={() => setLaterMenu(null)}
      onPick={(until) => {
        const m = laterMenu;
        void putOff(m.key, until).then((ok) => { if (ok) setUndo({ kind: 'later', key: m.key, text: m.text }); });
      }}
    />
  );
  const overlays = <>{statusMenu}{laterMenuEl}</>;

  // The card head's pieces, drawn into its slots: the ≡ (a day menu: earlier days, back to today)
  // and, on the right, search and list/board. Nothing here adds a row.
  const dayMenuItems = loadDay ? [
    { key: 'prev', label: t('super.agenda.prevDay'), disabled: false, go: () => onDay(shiftDay(day, -1)) },
    { key: 'next', label: t('super.agenda.nextDay'), disabled: false, go: () => onDay(shiftDay(day, 1)) },
    { key: 'today', label: t('super.agenda.today'), disabled: day === today, go: () => onDay(today) },
  ] : [];
  useEffect(() => {
    if (!slots) return undefined;
    if (toolsInHead && searchOpen) slots.head.setAttribute('data-find', 'open'); else slots.head.removeAttribute('data-find');
    return () => slots.head.removeAttribute('data-find');
  }, [slots, toolsInHead, searchOpen]);
  useEffect(() => {
    if (!dayMenu) return undefined;
    const off = (e: PointerEvent) => { if (!(e.target as Element | null)?.closest?.('[data-testid="super-agenda-daymenu"], [data-testid="super-agenda-daymenu-btn"]')) setDayMenu(false); };
    // One Esc closes one layer: the open menu is the topmost, so it takes the key alone (the row detail under it stays).
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDayMenu(false); } };
    document.addEventListener('pointerdown', off, true);
    // On window, capture: it runs before every document listener, so a floating detail's own Esc
    // (same card) never sees the key the menu took.
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc, true); };
  }, [dayMenu]);
  const chrome = slots && (
    <>
      {createPortal(
        // A 160 px tile has no room for it: the lights cover the ≡ on hover. Its day is the full view's.
        sade && size !== 'small' && (dayMenuItems.length > 0 || cardActions.length > 0)
          ? <button type="button" className="agenda-glyph-btn" data-testid="super-agenda-daymenu-btn" aria-haspopup="menu" aria-expanded={dayMenu} aria-label={t('super.agenda.dayMenu')} title={t('super.agenda.dayMenu')} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setDayMenu((o) => !o); }}>{KIND_GLYPH.agenda}</button>
          : <span aria-hidden>{KIND_GLYPH.agenda}</span>,
        slots.glyph,
      )}
      {toolsInHead && createPortal(<>{find}{size === 'large' && viewSwitch}</>, slots.tools)}
      {sade && dayMenu && (
        <div className="agenda-daymenu" role="menu" data-testid="super-agenda-daymenu">
          {dayMenuItems.map((m) => (
            <button key={m.key} type="button" role="menuitem" className="agenda-daymenu-item" data-testid={`super-agenda-daymenu-${m.key}`} disabled={m.disabled} onClick={() => { m.go(); setDayMenu(false); }}>{m.label}</button>
          ))}
          {cardActions.length > 0 && dayMenuItems.length > 0 && <div className="agenda-daymenu-rule" role="separator" />}
          {cardActions.map((m) => (
            <button key={m.key} type="button" role="menuitem" className="agenda-daymenu-item" data-testid={`super-agenda-menu-${m.key}`} onClick={() => { setDayMenu(false); m.go(); }}>{m.label}</button>
          ))}
        </div>
      )}
    </>
  );

  const common = {
    ref: rootRef,
    'data-testid': 'super-agenda',
    'data-size': size,
    'data-variant': size === 'small' || size === 'medium' ? 'tile' : 'full',
    'data-day': day,
    'data-readonly': readOnly ? 'true' : undefined,
    'data-member-look': memberLook ? 'true' : undefined,
    role: 'region' as const,
    'aria-label': t('super.agenda.label'),
  };

  if (size === 'column') {
    // The Super page's Today column (Yön 2, round 4 frames): a segmented filter, then flat
    // sections by who acts next, each a disclosure (Slack sections); the running jobs are the
    // Working section; Up next and Done today start closed. No head row (owner 27 Nov): the panel's
    // tab row carries search, the day and "+", whose line opens at the top of the list (`ctl`).
    const canAddHere = !!onPadAdd && !readOnly && day === today;
    // One row per piece of work (owner 25 Nov, option A): a line that names a running job is the
    // title and the job's agents sit under it, in the section of its most urgent state.
    // One row per job (field 2026-11-26): a job waiting on him is drawn once, by its line when a
    // line names it, else by its question row; its row's press answers it, and says what waits.
    const askRows = jobAskRows(groups.waiting, working?.jobs ?? []);
    const jobs = (working?.jobs ?? []).map((j) => {
      const q = askRows.get(j.sid);
      return q?.row?.chip === 'refusal' ? { ...j, askLine: refusalLine(q.row) } : j;
    });
    const { agents, bound } = bindJobs(groups, jobs);
    // D10: a job asking him whose question has its own row is drawn only as that row.
    const covered = askingCovered(groups, jobs);
    const jobBy = new Map(jobs.map((j) => [j.sid, j]));
    // Only a row that can reach its answer stands in for the job's own press (its chat, its steps).
    const askOpen = (sid: string) => { const q = askRows.get(sid); return q?.row && questionClickable(q.row) ? questionPress(q) : undefined; };
    const agentsOf = (e: AgendaEntry) => (agents.get(e.key) ?? []).map((sid) => jobBy.get(sid)!).filter(Boolean);
    const allEntries = TODAY_GROUPS.flatMap((g) => groups[g]);
    const boundAll = allEntries.filter((e) => agents.has(e.key) && agentsOf(e).length > 0);
    const boundAsking = boundAll.filter((e) => agentsOf(e).some((j) => j.asking));
    const boundWorking = boundAll.filter((e) => !boundAsking.includes(e));
    const isBound = (e: AgendaEntry) => agents.has(e.key);
    // A loose job waiting on him is its question row in Waiting, never a second row in Working.
    const loose = jobs.filter((j) => !bound.has(j.sid) && !askRows.has(j.sid) && !covered.has(j.sid));
    const free = { earlier: groups.earlier.filter((e) => !isBound(e)), mine: groups.mine.filter((e) => !isBound(e)), done: groups.done.filter((e) => !isBound(e)) };
    const terms = working?.terms;
    // A bound job's question rows: its line stands for them (one row per job).
    const drawnByLine = (e: AgendaEntry) => e.kind === 'question' && !!e.row?.sid && bound.has(e.row.sid) && askRows.has(e.row.sid);
    const waitingRows = groups.waiting.filter((e) => e.kind !== 'owed' && !isBound(e) && !drawnByLine(e));
    // His own messages the Super still owes an answer to are the Super's next work, never
    // "waiting on you". A Super line hides only when another line already holds its job;
    // a line he moved by hand never claims one, so it always keeps its own row (end review r2).
    const upNext = [...groups.waiting.filter((e) => e.kind === 'owed'), ...groups.super.filter((e) => !isBound(e) && !(claimsJob(e) && bound.has(e.row!.for!)))];
    const counts = { waiting: waitingRows.length + boundAsking.length + (terms?.nWaiting ?? 0), working: boundWorking.length + loose.length + (terms?.nWorking ?? 0) };
    // ↩ on a job (C1, D5): its question (Answer), else the line naming it, else its card; drawn
    // only when the chat can take the chip (D6: the handler is absent while it is closed).
    const jobAsk = (j: TodayJob | null, line?: AgendaEntry): JobAsk | undefined => {
      const target = askTarget({ job: { askRow: j ? askRows.get(j.sid)?.row : undefined, boundRow: line ? aboutRow(line) : undefined, cardId: j?.cardId, title: j?.title ?? line?.row?.text ?? '' } });
      if (!target) return undefined;
      if (target.kind === 'row') return onWriteAbout ? { verb: target.verb, onAsk: () => onWriteAbout(target.row) } : undefined;
      return onWriteAboutCard ? { verb: 'write', onAsk: () => onWriteAboutCard(target.id, target.title) } : undefined;
    };
    const workRows = (rows: AgendaEntry[]) => rows.map((e) => (
      <WorkRow key={e.key} title={e.row?.text ?? ''} jobs={agentsOf(e)} askOf={(j) => jobAsk(j, e)} touch={touch}
        canOpen={(sid) => !!askOpen(sid) || working!.canOpen(sid)}
        onOpen={(sid) => { const answer = askOpen(sid); if (answer) answer(); else working!.onOpen(sid); }} />
    ));
    const shows = (f: 'waiting' | 'working' | 'rest') => !filterOn || colFilter === 'all' || colFilter === f;
    const withDetail = (rows: AgendaEntry[]) => order(rows).map((e) => (
      <Fragment key={e.key}>
        {rowOf(e)}
        {selected === e.key && actionsOf(e).detail !== 'none' && <div className="today-detail" data-testid="today-detail">{detailBody(e)}</div>}
      </Fragment>
    ));
    const section = (key: string, label: string, n: number, body: ReactNode, note?: ReactNode) => {
      // D2: Up next, Later, Done today and From earlier days start closed.
      const isClosed = colClosed[key] ?? (key === 'super' || key === 'done' || key === 'later' || key === 'earlier');
      return (
        <section key={key} className="today-sec super-agenda-sec" data-section={key} data-testid={`super-agenda-section-${key}`} data-closed={isClosed ? 'true' : undefined}>
          <button type="button" className="today-sec-h" aria-expanded={!isClosed} onClick={() => setColClosed((m) => ({ ...m, [key]: !isClosed }))}>
            <span className="today-chev" aria-hidden />
            <span>{label}</span>
            <span className="super-agenda-n" data-testid={`super-agenda-count-${key}`}>{n}</span>
            {note}
          </button>
          {!isClosed && body}
        </section>
      );
    };
    const laterRows = groups.later;
    const laterNote = laterRows.length > 0 && (
      <span className="today-sec-note" data-testid="today-later-next">{'· '}{tr(t, 'super.today.nextBack', 'next back {time}', { time: fmtBack(laterRows[0].laterUntil ?? now) })}</span>
    );
    const browsing = !!past || !!results;
    const empty = !browsing && TODAY_GROUPS.every((g) => groups[g].length === 0) && counts.working === 0 && counts.waiting === 0 && laterRows.length === 0;
    return (
      <div className="super-agenda today-col" {...common} data-touch={touch ? 'true' : undefined}>
        {head}
        {ctl?.adding && canAddHere && !browsing && (
          <div className="today-addline" data-testid="today-addline">
            <AgendaAddForm onAdd={onPadAdd!} explain={explain} onStart={() => setError(null)} onClose={() => ctl.onAdding(false)} />
            <p className="today-addline-hint">{tr(t, 'super.today.addHint', 'Enter adds · Esc closes')}</p>
          </div>
        )}
        {(filterOn || !!scoreTab) && !browsing && (
          <div className="today-seg" role="group" aria-label={tr(t, 'super.agenda.view.label', 'View')}>
            {filterOn && (['all', 'waiting', 'working'] as const).map((f) => (
              <button key={f} type="button" className="today-seg-btn" data-testid={`today-filter-${f}`} aria-pressed={colFilter === f} data-on={colFilter === f ? 'true' : undefined} onClick={() => setColFilter(f)}>
                {tr(t, `super.today.filter.${f}`, f)}
                {f !== 'all' && counts[f] > 0 && <em>{counts[f]}</em>}
              </button>
            ))}
            {scoreTab}
          </div>
        )}
        <div className="today-scroll agenda-scroll" {...listHandlers}>
          {errorLine}
          {only !== undefined ? only : browsing ? lines(true) : (
            <>
              {beforeWork}
              {empty && emptyHint !== null && <div className="super-agenda-empty">{emptyHint ?? t('super.agenda.emptyHint')}</div>}
              {shows('waiting') && counts.waiting > 0 && section('waiting', groupName('waiting'), counts.waiting, <>{withDetail(waitingRows)}{workRows(boundAsking)}{terms?.nWaiting ? terms.waiting : null}</>)}
              {shows('waiting') && undoLine}
              {shows('working') && counts.working > 0 && section('working', memberLook ? tr(t, 'super.today.nowHead', 'Now') : tr(t, 'super.today.filter.working', 'Working'), counts.working, <>{workRows(boundWorking)}{working && loose.length > 0 && <TodayJobs jobs={loose} canOpen={working.canOpen} onOpen={working.onOpen} askOf={(j) => jobAsk(j)} touch={touch} />}{terms?.nWorking ? terms.working : null}</>)}
              {shows('rest') && upNext.length > 0 && section('super', tr(t, 'super.today.upNext', 'Up next'), upNext.length, withDetail(upNext), memberLook && upNext[0]?.row?.text ? <span className="today-sec-note today-sec-first" data-testid="today-upnext-first">{'· '}{upNext[0].row.text}</span> : undefined)}
              {afterWork}
              {shows('rest') && laterRows.length > 0 && section('later', groupName('later'), laterRows.length, withDetail(laterRows), laterNote)}
              {shows('rest') && free.mine.length > 0 && section('mine', groupName('mine'), free.mine.length, withDetail(free.mine))}
              {doneOn && shows('rest') && free.done.length > 0 && section('done', tr(t, 'super.today.doneToday', 'Done today'), free.done.length, withDetail(free.done))}
              {shows('rest') && free.earlier.length > 0 && section('earlier', memberLook ? tr(t, 'super.today.earlierN', 'Show {n} from earlier days', { n: String(free.earlier.length) }) : groupName('earlier'), free.earlier.length, withDetail(free.earlier))}
              {extra}
            </>
          )}
        </div>
        {overlays}
      </div>
    );
  }

  if (size === 'small') {
    const rows = past ? [...past.dayOpen, ...past.dayDone].slice(0, sade ? 2 : 3) : smallEntries(groups, sade ? 2 : 3);
    return (
      <div className="super-agenda" {...common}>
        {sade ? pastBar : (
          <>
            <div className="agenda-head" data-find={findOn}>
              {nav(false)}
              <span className="agenda-count" data-testid="super-agenda-progress">{progress.done}/{progress.total}</span>
              {find}
            </div>
            {bar}
          </>
        )}
        {results ?? (
          <div className="agenda-groups" {...listHandlers}>
            {rows.length === 0 && <div className="super-agenda-empty">{t(past ? 'super.agenda.nothingDay' : 'super.agenda.emptyHint')}</div>}
            {order(rows).map(rowOf)}
          </div>
        )}
        <div className="agenda-foot" data-find={sade ? findOn : undefined}>
          {errorLine || undoLine || (!past && (
            <span className="agenda-foot-waiting" data-on={progress.waiting > 0 ? 'true' : undefined}>
              {tr(t, 'super.agenda.summaryWaiting', '{n} waiting on you', { n: String(progress.waiting) })}
            </span>
          ))}
          {sade && find}
          {fab}
        </div>
        {overlays}{floatingDetail}{chrome}
      </div>
    );
  }

  if (size === 'medium') {
    const counts: Record<AgendaFilter, number> = { waiting: groups.waiting.length, onit: groups.super.length + groups.mine.length, done: groups.done.length };
    const rows = past ? [] : filterEntries(groups, filter);
    return (
      <div className="super-agenda" {...common}>
        <div className="agenda-side">
          {sade ? pastBar : <>{nav(false)}{bar}</>}
          {!past && (['waiting', 'onit', 'done'] as const).map((f) => (
            <button key={f} type="button" className="agenda-filter" data-filter={f} data-on={filter === f ? 'true' : undefined} aria-pressed={filter === f} data-testid={`super-agenda-filter-${f}`} onClick={() => setFilter(f)}>
              <span className="agenda-filter-dot" aria-hidden />
              <span className="agenda-filter-l">{t(`super.agenda.filter.${f}`)}</span>
              <span className="agenda-filter-n">{counts[f]}</span>
            </button>
          ))}
        </div>
        <div className="agenda-main">
          <div className="agenda-main-head" data-find={findOn}>
            <span>{past ? tr(t, 'super.agenda.progress', '{done} of {total} done', { done: String(progress.done), total: String(progress.total) }) : groupName(filter === 'onit' ? 'super' : filter)}</span>{!toolsInHead && find}
          </div>
          <div className="agenda-scroll">
            {errorLine}{undoLine}
            {results ?? (past ? groupList(false) : (
              <div className="agenda-groups" {...listHandlers}>
                {rows.length === 0 && <div className="super-agenda-empty">{t('super.agenda.emptyHint')}</div>}
                {order(rows).map(rowOf)}
              </div>
            ))}
          </div>
          {strip}
        </div>
        {overlays}{floatingDetail}{chrome}
      </div>
    );
  }

  const header = (long: boolean) => (sade ? pastBar : (
    <div className="agenda-head" data-find={findOn}>
      {nav(long)}
      {day === today && <span className="agenda-today">{t('super.agenda.today')}</span>}
      {/* Large is 344 px: the count in short (3/18), so the day, Today and the list/board switch fit. */}
      <span className="agenda-count" data-testid="super-agenda-progress" title={progressText}>{size === 'large' ? `${progress.done}/${progress.total}` : progressText}</span>
      {find}
      {viewSwitch}
    </div>
  ));

  if (size === 'large') {
    return (
      <div className="super-agenda" {...common}>
        <div className="agenda-scroll">
          {header(true)}
          {!sade && bar}
          {errorLine}{undoLine}
          {lines(false)}
        </div>
        {strip}
        {overlays}{floatingDetail}{chrome}
      </div>
    );
  }

  // Wide and full: the selected line's detail INSIDE the card, on the right.
  const detailPane = selectedEntry && actionsOf(selectedEntry).detail !== 'none' && (
    <aside className="agenda-detail agenda-detail--inline" data-testid="super-agenda-detail-inline">{detailBody(selectedEntry)}</aside>
  );
  if (size === 'wide') {
    return (
      <div className="super-agenda" {...common} data-detail={detailPane ? 'true' : undefined}>
        <div className="agenda-col">
          <div className="agenda-scroll">
            {header(true)}
            {bar}
            {errorLine}{undoLine}
            {lines(false)}
          </div>
          {strip}
        </div>
        {detailPane}
        {overlays}{chrome}
      </div>
    );
  }

  const summary = [
    progressText,
    progress.working ? tr(t, 'super.agenda.summaryWorking', '{n} in progress', { n: String(progress.working) }) : '',
    progress.waiting ? tr(t, 'super.agenda.summaryWaiting', '{n} waiting on you', { n: String(progress.waiting) }) : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="super-agenda" {...common} data-detail={detailPane ? 'true' : undefined}>
      <div className="agenda-col">
        <div className="agenda-scroll">
        {loadDay && <AgendaWeekStrip day={day} today={today} onDay={onDay} locale={locale} />}
        <div className="agenda-title-row" data-find={findOn}>
          <h2 className="agenda-title">{new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(`${day}T12:00:00`))}</h2>
          {day === today && <span className="agenda-today">{t('super.agenda.today')}</span>}
          {find}
          {viewSwitch}
        </div>
        <div className="agenda-progress-row">
          {bar}
          <span className="agenda-count" data-testid="super-agenda-progress">{summary}</span>
        </div>
        {errorLine}{undoLine}
        {lines(true)}
        </div>
        {strip}
      </div>
      {detailPane}
      {overlays}{chrome}
    </div>
  );
}


const VIEW_KEY = 'dc-super-agenda-view';
const VIEW_EVENT = 'dc-super-agenda-view';

/** The floating + and the small box it opens (one box, no picker: a line he adds is his). */
function AgendaFab({ onAdd, explain, onStart }: {
  onAdd: (text: string) => Promise<void>;
  /** A refusal's words; the box shows them over itself, where he is typing. */
  explain: (e: unknown) => string;
  onStart?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const label = t('super.agenda.addTitle');
  return (
    <div className="agenda-fab" data-open={open ? 'true' : undefined}>
      {open ? (
        <AgendaAddForm onAdd={onAdd} explain={explain} onStart={onStart} closeOnBlur
          onClose={(focusBack) => { setOpen(false); if (focusBack) requestAnimationFrame(() => btnRef.current?.focus()); }} />
      ) : (
        <button ref={btnRef} type="button" className="agenda-fab-btn" data-testid="super-agenda-plus" aria-label={label} title={label} onClick={() => setOpen(true)}>
          <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        </button>
      )}
    </div>
  );
}

/** The add box (the floating + 's, and the Today column's line at the top). Enter adds, Escape
 *  cancels. Read-only while its request runs, so a double Enter writes one line and the box keeps
 *  its focus. Its own component, so a pushed record never wipes what he is typing. */
function AgendaAddForm({ onAdd, explain, onStart, onClose, closeOnBlur = false }: {
  onAdd: (text: string) => Promise<void>;
  explain: (e: unknown) => string;
  onStart?: () => void;
  /** Closed: by Esc or an add (focus goes back to the + that opened it), or by leaving the box. */
  onClose: (focusBack: boolean) => void;
  /** The floating box closes when he leaves it; the column's line stays until Esc or its +. */
  closeOnBlur?: boolean;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const submit = async () => {
    const line = text.trim();
    if (!line || busy) return;
    setBusy(true);
    setRefused('');
    onStart?.();
    try { await onAdd(line); setText(''); onClose(true); } catch (e) { setRefused(explain(e)); } finally { setBusy(false); }
  };
  const label = t('super.agenda.addTitle');
  return (
    <form
      className="agenda-fab-form"
      data-testid="super-agenda-add"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onBlur={closeOnBlur ? (e) => { if (!busy && !e.currentTarget.contains(e.relatedTarget as Node | null)) onClose(false); } : undefined}
    >
      {refused && <p className="agenda-error agenda-add-error" role="alert" data-testid="super-agenda-add-error">{refused}</p>}
      <input
        className="agenda-fab-input"
        data-testid="super-agenda-add-input"
        value={text}
        maxLength={160}
        autoFocus
        readOnly={busy}
        placeholder={t('super.agenda.addPlaceholder')}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); } }}
      />
      <button type="submit" className="agenda-fab-go" data-testid="super-agenda-add-submit" aria-label={t('super.agenda.add')} title={t('super.agenda.add')} disabled={busy || !text.trim()}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
      </button>
    </form>
  );
}

/** No hover on this screen (a finger): what hover shows is not there. JSDOM-safe: no matchMedia means hover. */
function noHover(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;
}
