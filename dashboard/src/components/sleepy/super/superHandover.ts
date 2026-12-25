/**
 * The hand-over's decisions, pure (task chat-gets-a-super-agent-mode…, plan-r7 D5, D9, D16,
 * D17 window side). AgentSurface owns the state and the DOM; everything here is a question it
 * asks with plain data, so the rules are tested in Node without a window:
 *
 *  - which session IS the Super Agent (never a tab, never placed, never adopted, never an orphan);
 *  - what the hand-over posts (`adopt` + `titles`);
 *  - where a delegated child lands (a NON-active tab of the active pane — so take-back shows the
 *    owner's own layout plus the children, D5);
 *  - which children are "marked" (no ask alarm, no project-chip `waiting`, D16);
 *  - which queue item is the strip's head, and when a new head may raise the ONE alarm;
 *  - how `super answer` maps the agent's choices onto the child's AskUserQuestion;
 *  - which window verbs the browser executor refuses while handed over (D4b's re-check).
 *
 * React-free and DOM-free: imports only the window's mirror of the server types (and the card
 * mention's words, cardMention.ts).
 */
import { superAnswerPicks, type QuestionLike } from '../../../../../src/lib/super/request-answer.js';
import {
  ABOUT_AGENDA_RE, ABOUT_CARD_RE, ABOUT_TASK_RE, MAX_ABOUT_LINE, MAX_REPLY_QUOTE, MAX_SELECTION_QUOTE, PAD_STALE_MS, REPLY_TO_RE, SUPER_EVENT_PREFIXES, aboutHeads, isSafetyRefusal, msgRef, owedVisible, type ChildRow, type PadRef, type PadStatus, type QueueKind, type SuperChild, type SuperPadItem, type SuperEventKind, type SuperOwed, type SuperQueueItem, type SuperState,
} from '../../../lib/superTypes';
import { cardMentionText } from '../../../lib/cardMention';
import { shownQuestion } from '../../../lib/questionText';
import { isOwnerCardItem } from './superJobsStore';
import { findRuntimeTool, isDefaultTool } from '../../../lib/runtimeTools';

// ─── Who is the Super Agent ────────────────────────────────────────────────────

/**
 * D9's ONE predicate: a roster entry is the Super Agent's session when it runs in `super` mode
 * OR holds the vault's recorded super session id. Used by the tab save, the restore's grouping
 * loop, the orphan reconcile, the corner chips, the dock and the adoption body, so none of
 * them can disagree about it.
 */
export function isSuperSession(
  meta: { mode?: string; claudeId?: string } | undefined | null,
  superSession: string | null | undefined,
): boolean {
  if (!meta) return false;
  if (meta.mode === 'super') return true;
  return !!superSession && !!meta.claudeId && meta.claudeId === superSession;
}

/** One open tab as the hand-over sees it. `kind` is the TRANSPORT kind (an automation run on
 *  the chat screen is a chat). */
export interface HandoverTab {
  id: string;
  claudeId: string;
  title: string;
  kind: string;
  mode?: string;
  dormant?: boolean;
}

/** The modes an agent may start a chat in (`window new`, `super delegate`). */
export const AGENT_SPAWN_MODES = ['basic', 'plan', 'develop'] as const;
export type AgentSpawnMode = typeof AGENT_SPAWN_MODES[number];

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_TITLE = 120;

/**
 * The body of `POST /api/super/enable` (D17): the pin ids of the project's open CHAT tabs and
 * each one's title (the container's reminder until the agent writes a brief). Never the Super
 * Agent itself, never the Assistant's own mode, never a dormant tab (nothing is running behind
 * it, so the server would drop it anyway), never twice.
 */
export function adoptionBody(tabs: readonly HandoverTab[], superSession: string | null | undefined, quiet = false): {
  adopt: string[];
  titles: Record<string, string>;
  quiet?: true;
} {
  const adopt: string[] = [];
  const titles: Record<string, string> = {};
  for (const t of tabs) {
    if (t.kind !== 'chat' || t.dormant) continue;
    if (isSuperSession(t, superSession) || t.mode === 'assistant') continue;
    if (!SESSION_ID_RE.test(t.claudeId) || t.claudeId in titles) continue;
    adopt.push(t.claudeId);
    // eslint-disable-next-line no-control-regex
    titles[t.claudeId] = (t.title || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TITLE);
  }
  // Quiet (plan ilk-acilis C8a): the onboarding landing's hand-over queues no new Super turn.
  return quiet ? { adopt, titles, quiet: true } : { adopt, titles };
}

/** The tabs that cannot be adopted (terminals: a shell, a terminal Claude) — the Terminals row. */
export function terminalTabs<T extends HandoverTab>(tabs: readonly T[]): T[] {
  return tabs.filter((t) => t.kind === 'shell' || t.kind === 'agent');
}

// ─── Marked children (D16) ─────────────────────────────────────────────────────

/**
 * Is `id` one of the record's OWN keys? `children` and `notes` are plain objects parsed from the
 * server, and the ids indexing them come from frames and the server too: `children['__proto__']`
 * or `children['constructor']` would read the prototype, never a child.
 */
export function hasOwnKey(record: Readonly<Record<string, unknown>> | null | undefined, id: string): boolean {
  return !!record && typeof id === 'string' && Object.prototype.hasOwnProperty.call(record, id);
}

/** The pin ids of the children the owner is NOT pinged about: only while handed over. */
export function markedChildren(state: Pick<SuperState, 'enabled' | 'children'> | null | undefined): ReadonlySet<string> {
  if (!state?.enabled) return new Set();
  return liveChildIds(state.children);
}

/** The record's children minus the ended ones (`super end`): an ended child is history. */
export function liveChildIds(children: SuperState['children']): Set<string> {
  return new Set(Object.entries(children).filter(([, c]) => c?.endedAt === undefined).map(([k]) => k));
}

/** Pin ids of the children `super end` closed: a tab of theirs restored dormant (a relaunch)
 *  is closed when the record names them, so an ended child never comes back as a tab. */
export function endedChildIds(state: Pick<SuperState, 'children'> | null | undefined): Set<string> {
  if (!state) return new Set();
  return new Set(Object.entries(state.children).filter(([, c]) => c?.endedAt !== undefined).map(([k]) => k));
}

/**
 * The children this window has no tab for at all (field 2026-11-26, another project: "bu izin promptu
 * çıkıyor ama o sessiona tıklıyor gidiyorum ve orada yok hiçbir durum"). A child the SERVER
 * started while no window was there (headless-child.ts) is in no window's roster, so its chat
 * card drew the read-only transcript, its permission row had no Allow / Deny, and the request
 * waited for ever. Not ended, not opened here in any form (a dormant or parked tab is resumed by
 * its own path), and not a tool other than Claude (only a window starts one). Whether it really
 * runs on the server is the caller's check (`live-chats`): a passive reattach of a conversation
 * nothing runs would start it again. Pure.
 */
export function unopenedChildren(
  children: SuperState['children'],
  rosterClaudeIds: ReadonlySet<string>,
  superSession: string | null = null,
): string[] {
  return Object.entries(children)
    .filter(([sid, c]) => !!c && sid !== superSession && c.endedAt === undefined && !c.tool && !rosterClaudeIds.has(sid))
    .map(([sid]) => sid)
    .sort();
}

/** How long past the server's own delegate deadline a just-opened child stays marked before
 *  the record names it: the server records it at once when the window answers, so only a
 *  delegate the server gave up on ever runs this out. */
export const DELEGATE_MARK_GRACE_MS = 10_000;
/** No deadline on the frame (an older server): the server's 35 s wait plus the grace. */
const DELEGATE_MARK_DEFAULT_MS = 35_000 + DELEGATE_MARK_GRACE_MS;

/** Until when a child this window just opened for a `delegate` stays marked without the record. */
export function delegateMarkUntil(args: Record<string, unknown>, now: number = Date.now()): number {
  return typeof args.deadline === 'number' && Number.isFinite(args.deadline)
    ? args.deadline + DELEGATE_MARK_GRACE_MS
    : now + DELEGATE_MARK_DEFAULT_MS;
}

/**
 * The marks the window applies (D16): the record's children, plus every child this window just
 * opened for a `delegate` that the server's push has not named yet — so a fresh child is quiet
 * from its first frame, not only once `super_state` lands. A just-opened child leaves the
 * pending map when the record names it, when its mark runs out (the server never recorded it:
 * it is an ordinary chat again), or when the mode is off.
 */
export function childMarks(
  state: Pick<SuperState, 'enabled' | 'children'> | null | undefined,
  delegated: ReadonlyMap<string, number>,
  now: number,
): { marked: Set<string>; delegated: Map<string, number>; nextExpiry: number | null } {
  if (!state?.enabled) return { marked: new Set(), delegated: new Map(), nextExpiry: null };
  const marked = liveChildIds(state.children);
  const pending = new Map<string, number>();
  let nextExpiry: number | null = null;
  for (const [id, until] of delegated) {
    if (marked.has(id) || until <= now) continue;
    pending.set(id, until);
    marked.add(id);
    nextExpiry = nextExpiry === null ? until : Math.min(nextExpiry, until);
  }
  return { marked, delegated: pending, nextExpiry };
}

// ─── Hand-over / take-back results that arrive late ────────────────────────────

/**
 * A counter of the owner's hand-over actions (a hand-over, a take-back, a reversed flight). Each
 * action takes a generation before its request; a result is applied only while its generation is
 * still the newest, so a `disable` answer that lands after the owner reversed the take-back never
 * overwrites the `enable` that reversed it (and leaves the children unmarked, AC6).
 */
export function actionGeneration(): { begin: () => number; isCurrent: (gen: number) => boolean } {
  let n = 0;
  return { begin: () => ++n, isCurrent: (gen) => gen === n };
}

// ─── One answer per queue head ─────────────────────────────────────────────────

/** Which head item the strip already answered (`key` = item id + request id), and whether that
 *  request has since left the child's cards (the answer took it off). */
export interface AnswerLatch { key: string | null; cleared: boolean }
export const OPEN_LATCH: AnswerLatch = { key: null, cleared: false };

/**
 * A click on Allow, Deny or an option: answer only when this head item was not answered yet and
 * the child's socket can carry it (`ChatSession.answer` drops the card even when nothing was
 * sent, so a click on a closed socket would lose the request). A second click — a double-click
 * lands before React re-renders — sends nothing.
 */
export function latchClick(latch: AnswerLatch, key: string, canSend: boolean): { send: boolean; latch: AnswerLatch } {
  if (latch.key === key || !canSend) return { send: false, latch };
  return { send: true, latch: { key, cleared: false } };
}

/**
 * Re-read on every render: a new head reopens the strip; the answered request leaving the
 * child's cards is noted; the same request coming BACK afterwards (the server re-sent it: the
 * answer never landed) reopens it too.
 */
export function latchSeen(latch: AnswerLatch, key: string | null, pendingPresent: boolean): AnswerLatch {
  if (latch.key === null) return latch;
  if (latch.key !== key) return OPEN_LATCH;
  if (!pendingPresent) return latch.cleared ? latch : { key: latch.key, cleared: true };
  return latch.cleared ? OPEN_LATCH : latch;
}

// ─── The queue strip ───────────────────────────────────────────────────────────

/** An item that is the OWNER's to answer: a permission (never the agent's), a child waiting on
 *  something only he can do (`owner`: his from birth), or a question the Super Agent escalated
 *  with words of its own. */
export function needsOwner(item: SuperQueueItem): boolean {
  if (item.state === 'done') return false;
  // An owner card he already acted on (ran, saved, sent): its result is on its way (`delivery`),
  // nothing waits on him any more (run-kart-altta, cardPlacement.ts `tailHolds`).
  if (item.card && item.delivery) return false;
  // The server's one nudge to a member that stopped in silence is the member's turn, never his
  // (uye-bildirim K6): never counted, never drawn.
  if (item.kind === 'nudge') return false;
  // A Bypass child's permission is its Super's to decide first; it is his once it falls to him.
  if (item.kind === 'permission' && item.toSuper === true) return false;
  // An AI Team member waiting on him (the server's mirror of its own record): his from birth,
  // whether or not the Super Agent has read the event yet (owner 2026-11-10).
  // A routine waiting on him (K7, derived from disk) and a session's OWN request (K1: a member
  // Super's own question, permission or wait) are his from birth too; an `owner` item covers a
  // refused command and a stalled member as well (their waits, `refusal` and `stalled`).
  return item.kind === 'permission' || item.kind === 'owner' || item.kind === 'member' || item.kind === 'routine'
    || item.own === true || item.state === 'escalated' || directChildQuestion(item);
}

/**
 * A member's item from the owner's OWN conversation with that member (`ownerTalk`, stamped by the
 * server's `memberItemForOwnerOnly`): his and the member's alone (owner 2026-11-27, Dwight: "bana
 * sorusunu saçma sapan bir super üzerinden soruyor"). The member's own chat asks it, the Team row
 * counts it, the notch and the agenda list it and open the member; the Super Agent's chat, its top
 * band, its row and its tab never carry it. Work the Super Agent gave the member keeps its path.
 */
export function memberOwnTalk(item: Pick<SuperQueueItem, 'kind' | 'ownerTalk'>): boolean {
  return item.kind === 'member' && item.ownerTalk === true;
}

/** What waits on the owner THROUGH the Super Agent: its chat's, band's and row's view of
 *  `needsOwner`, without a member's question from his own talk with it ({@link memberOwnTalk}). */
export function superCarries(item: SuperQueueItem): boolean {
  return needsOwner(item) && !memberOwnTalk(item);
}

/** What an owner item (or the mirror of one) waits on, when it is a refusal or a stalled member.
 *  A mirror that carries an offer and no wait is a refusal: an offer rides only a permission or
 *  a refusal (store.ts `cleanGrantOffer`). */
export function ownerWaitOf(item: SuperQueueItem): 'refusal' | 'stalled' | null {
  const ownerLike = item.kind === 'owner' || (item.kind === 'member' && item.of === 'owner');
  if (!ownerLike) return null;
  if (item.wait?.kind === 'refusal' || item.wait?.kind === 'stalled') return item.wait.kind;
  return item.kind === 'member' && item.offer ? 'refusal' : null;
}

/**
 * What an owner item's Open opens, one rule for the bar and the Super chat card (owner
 * 2026-12-16: "tıkladığım zaman o buna hiçbir şey yapmıyor açmıyor ve takılı kalıyor").
 * - `member`: a member's item mirrored into main's record: that member's stage (its chat is where
 *   the job it left open lives).
 * - `own`: the record's OWN session (`recordSession`), i.e. the chat already in the centre: there
 *   is no other chat to bring. A stalled job then has nothing to open (no button); a card or a
 *   question is answered in the centre, so its Open focuses the centre's composer.
 * - `child`: a child of this record: brought beside the centre.
 */
export type OwnerOpenTarget = 'member' | 'own' | 'child';
export function ownerOpenTarget(item: Pick<SuperQueueItem, 'kind' | 'own' | 'sessionId'>, recordSession: string | null | undefined): OwnerOpenTarget {
  if (item.kind === 'member') return 'member';
  if (item.own === true || (!!recordSession && item.sessionId === recordSession)) return 'own';
  return 'child';
}

/** A permission of his, a child's or a member's (the mirror of a member's permission), or a
 *  refused command (a job stopped dead until he answers): the head of the line. */
function isPermission(item: SuperQueueItem): boolean {
  return item.kind === 'permission' || (item.kind === 'member' && item.of === 'permission') || ownerWaitOf(item) === 'refusal';
}

/** A child's question that is the owner's from birth (the server's `direct`), still open: the bar
 *  and the agenda open the CHILD's chat, where its own card answers it. */
export function directChildQuestion(item: SuperQueueItem): boolean {
  return item.kind === 'question' && item.direct === true && !item.team && item.state !== 'done';
}

/** The keys in Later as the server pushed them (task bekleyen-sonra C5). The server pushes only
 *  entries still in Later by its own clock, so the window never compares a time itself. */
export function laterSet(state: Pick<SuperState, 'later'> | null | undefined): Set<string> {
  return new Set((state?.later ?? []).map((e) => e.key));
}

/** The ONE client gate: an item waits on him NOW (needsOwner and not in Later). Every counter,
 *  head and dot reads this; the Later group alone reads the items it leaves out. */
export function waitingNow(state: Pick<SuperState, 'later'> | null | undefined): (item: SuperQueueItem) => boolean {
  const later = laterSet(state);
  return (item) => needsOwner(item) && !later.has(`q:${item.id}`);
}

/**
 * The strip's head (D7): a permission jumps the line — the oldest pending one first — then the
 * oldest escalated question. Nothing else reaches the owner.
 */
export function queueHead(state: (Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>>) | null | undefined): SuperQueueItem | null {
  const items = (state?.queue ?? []).filter(waitingNow(state));
  if (items.length === 0) return null;
  const byAge = (a: SuperQueueItem, b: SuperQueueItem) => a.createdAt - b.createdAt;
  const permissions = items.filter(isPermission).sort(byAge);
  if (permissions.length) return permissions[0];
  return items.sort(byAge)[0];
}

/** The head of what waits on him THROUGH the Super Agent ({@link superCarries}): the folded dock's
 *  Super chip opens the Super stage, so it never names a member's question from his own talk with
 *  it (the stage has no card for it). The notch and the agenda keep {@link queueHead}. */
export function superQueueHead(state: (Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>>) | null | undefined): SuperQueueItem | null {
  return queueHead(state ? { queue: state.queue.filter((it) => !memberOwnTalk(it)), later: state.later } : state);
}

/** How many items wait on the owner through the Super (the strip's "n more", the header button's dot,
 *  the Super row): a member's question from his own talk with it is not one ({@link superCarries}). */
export function ownerQueueCount(state: (Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>>) | null | undefined): number {
  const now = waitingNow(state);
  return (state?.queue ?? []).filter((it) => now(it) && superCarries(it)).length;
}

/** A question is asked in the chat, as its card, never in the top band (owner 2026-11-13: "şu tip
 *  soru bile istemiyorum"). The band's head and count skip them; the notch, dock and alarm keep
 *  `queueHead`. */
/** Nor an owner-only CARD (a run, a secret, a checklist, an MCP connect; owner 2026-11-14: "şu
 *  üstteki kart kalksın"): its card is drawn in the Super chat where it was posted and it is
 *  listed in Waiting on you, so the top row only said it twice. Nor a member's question from his own
 *  talk with it ({@link memberOwnTalk}): the member's chat asks it, never the Super's band. */
const bandItem = (it: SuperQueueItem) => it.kind !== 'ask' && it.kind !== 'question' && !isOwnerCardItem(it) && !memberOwnTalk(it);
export function bandHead(state: (Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>>) | null | undefined): SuperQueueItem | null {
  return queueHead(state ? { queue: state.queue.filter(bandItem), later: state.later } : state);
}
/**
 * The band's head with the item he asked for first (a press on its Today row, field 2026-11-26:
 * the band showed only its own head, so a row for any other item had nowhere to be answered),
 * while that item is still a band item waiting on him; else the band's own head.
 */
export function bandHeadFor(state: Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>> | null | undefined, focus: string | null | undefined): SuperQueueItem | null {
  const f = focus ? state?.queue.find((q) => q.id === focus) : undefined;
  return f && waitingNow(state)(f) && bandItem(f) ? f : bandHead(state);
}
export function bandCount(state: (Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later'>>) | null | undefined): number {
  const now = waitingNow(state);
  return (state?.queue ?? []).filter((it) => now(it) && bandItem(it)).length;
}

/** Items whose alarm this window already raised, per project: the strip remounts (the stage is
 *  redrawn, the mode re-entered) and a ref would forget, ringing the same head again. Bounded:
 *  the oldest ids go first (an id never comes back once answered). */
const raisedHeads = new Map<string, string[]>();
const RAISED_HEADS_CAP = 200;

/**
 * The ONE alarm per item (AC6, owner 2026-10-21 "yalnız bir kez"): true the first time `head`
 * is an item the owner must answer in `vault`, false for every later sighting of it, wherever
 * the strip is drawn from.
 */
export function headAlarmOnce(vault: string, head: SuperQueueItem | null): boolean {
  if (!head || !needsOwner(head)) return false;
  const seen = raisedHeads.get(vault) ?? [];
  if (seen.includes(head.id)) return false;
  seen.push(head.id);
  if (seen.length > RAISED_HEADS_CAP) seen.splice(0, seen.length - RAISED_HEADS_CAP);
  raisedHeads.set(vault, seen);
  return true;
}

/** Test-only. */
export function _resetRaisedHeads(): void {
  raisedHeads.clear();
}

/**
 * The chat the window reports the owner as looking at (lib/focusedChat.ts). Handed over, the
 * Super Agent's stage is what he sees: its session, never the pane hidden under the stage, so a
 * reply he is reading pings nothing and one he is not reading is news (owner, 2026-10-21).
 */
export function presenceChatId(a: {
  expanded: boolean;
  isMobile: boolean;
  handedOver: boolean;
  superSession: string | null;
  focusedChat: string | null;
}): string | null {
  if (!a.expanded || a.isMobile) return null;
  if (a.handedOver) return a.superSession;
  return a.focusedChat;
}

/** Does a session link (a banner, a notch row) name the handed-over Super Agent? Then it opens
 *  the stage: the super chat is never a tab, so resuming it as one would fork it. */
export function linkOpensSuperStage(claudeId: string, state: Pick<SuperState, 'enabled' | 'session'> | null | undefined): boolean {
  return !!state?.enabled && !!state.session && state.session === claudeId;
}

/**
 * Which super's stage a session link opens (plan r4 D6b): main's, or a MEMBER's, whichever
 * record holds that session while on. A member's finish banner, its notch row and its question
 * banner all carry the session link; matched against EVERY super of the vault, never only the
 * active one (usually main), so a member's never opens as a plain chat tab. Null = no super's.
 */
export function superStageOfLink(claudeId: string, records: ReadonlyArray<{ superId: string; record: Pick<SuperState, 'enabled' | 'session'> | null | undefined }>): string | null {
  for (const r of records) if (linkOpensSuperStage(claudeId, r.record)) return r.superId;
  return null;
}

/** The width a head's option buttons needed, learned the one time they overflowed the pill. */
export interface OptionsFit { key: string; need: number }

/**
 * Does the pill show its option buttons (end review r8)? An answer you cannot undo is never a
 * cut label: the options keep their full width, and when they do not all fit the pill shows
 * Reply only (the owner answers through the Super Agent). Decided on mount and on resize, never
 * on hover. Shown and overflowing by `overflow` px: the row needed `width + overflow`, so hide.
 * Hidden: back only once the row is that wide again (no flip-flop at the edge). A new head
 * starts shown, to be measured.
 */
export function optionsFit(prev: OptionsFit | null, key: string, width: number, overflow: number, shown: boolean): { show: boolean; fit: OptionsFit | null } {
  const known = prev && prev.key === key ? prev : null;
  if (shown) return overflow > 1 ? { show: false, fit: { key, need: width + overflow } } : { show: true, fit: known };
  return known ? { show: width >= known.need, fit: known } : { show: true, fit: null };
}

// ─── New session ───────────────────────────────────────────────────────────────

/** Is the owner's "New session" on its way? A fresh item still pending or delivered (the server
 *  sweeps one a restart left behind), or the pane rotating. The button greys while it is. */
export function freshPending(state: Pick<SuperState, 'queue'> & { rotating?: boolean }): boolean {
  return state.rotating === true || state.queue.some((q) => q.kind === 'fresh' && (q.state === 'pending' || q.state === 'delivered'));
}

// ─── Injected turns ────────────────────────────────────────────────────────────

/** Which prefix an injected super turn starts with, per the `super_event` kind. */
export function superEventPrefix(kind: string): typeof SUPER_EVENT_PREFIXES[number] {
  if (kind === 'recap') return '[super recap]';
  if (kind === 'handover') return '[super handover]';
  if (kind === 'fresh') return '[super fresh]';
  if (kind === 'batch') return '[super events]';
  return '[super event]';
}

/** The text of an event chip the window adds live (the protocol never echoes a user frame):
 *  the prefix, the kind, and the child it is about. */
export function superEventText(kind: string, child: string, batch?: SuperBatchFrame): string {
  // A batch stands for the server's text with the same header and item lines, so the live
  // chip and a history replay are read by ONE parser (`superBatchOf`).
  if (kind === 'batch' && batch) {
    const id = /^[A-Za-z0-9_-]{1,64}$/.test(batch.batch) ? batch.batch : 'b';
    const lines = batch.items.slice(0, 8).map((i) => `- item=${safeToken(i.item)} ${i.team ? `team=${safeToken(i.team)}` : `child=${safeToken(i.child)}`} event=${safeToken(i.kind)}`);
    return [`[super events] batch=${id} items=${lines.length}`, ...lines].join('\n');
  }
  const prefix = superEventPrefix(kind);
  const k = kind.replace(/[^a-z]/g, '').slice(0, 20);
  const c = child.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  return [prefix, k, c].filter(Boolean).join(' ');
}

/** A user item that is an injected super turn (live chip or history replay), or null. */
export function superEventOf(text: string): { prefix: string; rest: string } | null {
  if (typeof text !== 'string') return null;
  const head = text.trimStart();
  for (const p of SUPER_EVENT_PREFIXES) {
    if (head.startsWith(p)) return { prefix: p, rest: head.slice(p.length).trim() };
  }
  return null;
}

/** The event kinds the window accepts on a `super_event` frame. */
export function knownEventKind(kind: string): kind is SuperEventKind {
  return kind === 'question' || kind === 'idle' || kind === 'gone' || kind === 'recap' || kind === 'handover' || kind === 'batch' || kind === 'fresh';
}

/** A `super_event` batch frame's payload (plan r4 D10): the batch id and what it carries. */
export interface SuperBatchFrame { batch: string; items: Array<{ item: string; child: string; kind: string; team?: string }> }

function safeToken(v: string): string {
  return String(v).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

/** What an injected turn's text carries, for a live chip and a replay alike: its kind
 *  (`batch`, `recap`, `handover`, or an old single event's kind), the batch id, and the
 *  children it is about with what happened to each. Reads only server-written lines. */
export function superBatchOf(text: string): { kind: string; batch: string | null; items: Array<{ child: string; kind: string }> } | null {
  const ev = superEventOf(text);
  if (!ev) return null;
  if (ev.prefix === '[super recap]') return { kind: 'recap', batch: null, items: [] };
  if (ev.prefix === '[super handover]') return { kind: 'handover', batch: null, items: [] };
  if (ev.prefix === '[super fresh]') return { kind: 'fresh', batch: null, items: [] };
  if (ev.prefix === '[super event]') {
    const [k, c] = ev.rest.split(/\s+/);
    // A replay of the server's old text (`item=… child=… status=…`) or the live chip (`kind child`).
    const child = /child=(\S+)/.exec(ev.rest)?.[1] ?? (k && !k.includes('=') ? (c ?? '') : '');
    const kind = /status=(\S+)/.exec(ev.rest)?.[1] ?? (k && !k.includes('=') ? k : 'other');
    return { kind: kind === 'asking' ? 'question' : kind, batch: null, items: child ? [{ child, kind }] : [] };
  }
  const batch = /^batch=([A-Za-z0-9_-]+)/.exec(ev.rest)?.[1] ?? null;
  const items: Array<{ child: string; kind: string }> = [];
  // Only the server's own lines: a fenced block (child text) is skipped whole, so a child that
  // writes "- item=… event=done" never adds a name to the line (security review Minor 1).
  let fenced = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('<untrusted-project-output')) { fenced = !line.includes('</untrusted-project-output>'); continue; }
    if (fenced) { if (line.includes('</untrusted-project-output>')) fenced = false; continue; }
    // `child=` is absent on a stored line that is about no job's chat, and names the Super itself on its live copy.
    const m = /^- item=(\S+)(?: child=(\S+))? event=(\S+)/.exec(line);
    if (!m) continue;
    if (m[3] === 'start-failed') items.push({ child: `start:${m[1]}`, kind: m[3] });
    else if (m[3] === 'automation') items.push({ child: '', kind: m[3] });
    else if (m[2]) items.push({ child: m[2], kind: m[3] });
  }
  return { kind: 'batch', batch, items };
}

/** The AI Team jobs an injected turn names (`- item=… team=… [member=…] event=…`): the server's own lines only,
 *  a fenced block (a job's text) skipped whole, as in {@link superBatchOf}. */
export function superTeamItems(text: string): Array<{ team: string; kind: string }> {
  const out: Array<{ team: string; kind: string }> = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (fenced || line.startsWith('<untrusted-project-output')) { fenced = !line.includes('</untrusted-project-output>'); continue; }
    const m = /^- item=\S+ team=(\S+)(?: member=\S+)? event=(\S+)/.exec(line);
    if (m) out.push({ team: m[1], kind: m[2] });
  }
  return out;
}

// ─── The event line (plan r4 D2, D8) ─────────────────────────────────────────────

interface EventItemLike { kind: string; id: string; text?: string; superEvent?: string; name?: string; input?: unknown; replyTo?: readonly string[] }

/** A Super text at or above this many characters is a reply, whether or not it carries a mark. */
export const OWNER_PROSE_MIN_CHARS = 280;
const RAW_MARK = /(^|\n)[ \t]*<!--\s*re:/;

/**
 * Prose the Super wrote for the owner (owner 2026-11-14, "anlatmamış ama anlattım diyor"): a text
 * under a `<!-- re:… -->` mark (its `replyTo`, or the raw mark while it streams), or one of real
 * length. It is drawn in place even inside an event turn folded into one line: the server counts
 * every marked section as told (inbox.ts `superSaid`), so the screen must show every one. Short
 * unmarked narration still folds. The server twin is inbox.ts `isOwnerProse` (Telegram).
 */
export function isOwnerProse(it: Pick<EventItemLike, 'kind' | 'text' | 'replyTo'>): boolean {
  if (it.kind !== 'text') return false;
  if (it.replyTo && it.replyTo.length > 0) return true;
  const t = typeof it.text === 'string' ? it.text : '';
  return RAW_MARK.test(t) || t.trim().length >= OWNER_PROSE_MIN_CHARS;
}

/** One event turn as the centre draws it: the turn's anchor (the injected user item), what it
 *  carried, how many commands the super agent ran in it other than `dreamcontext super`, and
 *  whether it renders in full (its batch is one the super agent asked the owner in). */
export interface SuperEventGroup {
  anchor: string;
  kind: string;
  batch: string | null;
  items: Array<{ child: string; kind: string }>;
  commands: number;
  full: boolean;
  /** AI Team jobs the turn carries: no child session, so `items` never names them. Absent when none. */
  teams?: Array<{ team: string; kind: string }>;
  /** Ids of the items the compact line stands for (the anchor excluded). */
  folded: string[];
}

/** What an event says about a job, in the owner's terms. `waits`: it stopped until he does something. */
export type EventJobState = 'reported' | 'closed' | 'stuck' | 'failed' | 'asked' | 'waits';

/**
 * EVERY event kind that tells the owner something about a job. A kind that is not here tells him
 * nothing (the Super's own bookkeeping, or a job the server resumes by itself) and draws nothing:
 * never "reported back" by default. Each server kind is sorted here or in {@link SILENT_KINDS}
 * (super-event-line.test.ts walks the server's list).
 */
const EVENT_STATES: Readonly<Record<string, EventJobState>> = {
  done: 'reported', answer: 'reported', idle: 'reported', working: 'reported',
  gone: 'closed', ended: 'closed',
  stuck: 'stuck', 'start-failed': 'failed',
  question: 'asked', ask: 'asked', asking: 'asked', permission: 'asked',
  owner: 'waits',
};
/** Server kinds with no line of a job's own; `automation` alone, and a session's own turns, have theirs. */
export const SILENT_KINDS: ReadonlySet<string> = new Set([
  'recap', 'handover', 'fresh', 'automation', 'approval', 'request', 'reply', 'owed', 'restarted', 'schedule', 'member', 'nudge', 'routine',
  'parked', 'owner-result', 'member-note', 'progress', 'migration', 'thread-job', 'project-result', 'pool',
]);
export function eventStateOf(kind: string): EventJobState | null {
  return Object.hasOwn(EVENT_STATES, kind) ? EVENT_STATES[kind] : null;
}

/** Turns whose own rule says there is nothing to tell him (a job the server resumes, a debt asked again, a member told to close its job). */
const BOOKKEEPING_KINDS: ReadonlySet<string> = new Set(['owed', 'restarted', 'parked', 'nudge', 'pool']);

/**
 * May the short words written in this turn fold away? Under a line, yes: the line leads to them.
 * A turn that draws no line folds them only when it is bookkeeping: an answer to his words, a
 * result from another project or a reminder must never vanish with its line.
 */
function wordsFold(text: string, turn: EventTurn): boolean {
  // A stored `[super owed]` names its debts: a message or a result he waits on is answered in it.
  if (superEventOf(text)?.prefix === '[super owed]' && /^- owed=\S+ kind=(?:msg|result)\b/m.test(text)) return false;
  return eventTells(turn) || isBookkeepingTurn(text, turn);
}

/** The Super's own bookkeeping and nothing else: a turn that draws no line and names no news. */
function isBookkeepingTurn(text: string, turn: EventTurn): boolean {
  if (eventTells(turn)) return false;
  if (superEventOf(text)?.prefix === '[super owed]') return true;
  // Fenced blocks out: what a job wrote is never the server's word (an unclosed one runs to the end).
  const own = text.replace(/^<untrusted-project-output[\s\S]*?(?:<\/untrusted-project-output>|$(?![\s\S]))/gm, '');
  const kinds = [...own.matchAll(/^- item=\S+(?: child=\S*)? event=(\S+)/gm)].map((m) => m[1]);
  return kinds.length > 0 && kinds.every((k) => BOOKKEEPING_KINDS.has(k));
}

/** The jobs a turn tells about, in its order; `nameless`: no chat of its own to name (an AI Team
 *  job, a start that failed). */
export function superGroupJobs(g: Pick<SuperEventGroup, 'items' | 'teams'>): Array<{ id: string; kind: string; state: EventJobState; nameless: boolean }> {
  return [
    ...g.items.map((i) => ({ id: i.child, kind: i.kind, nameless: i.kind === 'start-failed' })),
    ...(g.teams ?? []).map((x) => ({ id: `team:${x.team}`, kind: x.kind, nameless: true })),
  ].flatMap((j) => { const state = eventStateOf(j.kind); return state ? [{ ...j, state }] : []; });
}

/** What the owner must never miss: a job that is stuck or never started, that asked, or that waits on him. */
export function isAttentionState(state: EventJobState): boolean {
  return state !== 'reported' && state !== 'closed';
}

/** His decision on an automation, and nothing else: a line of its own words. */
export function isAutomationTurn(g: Pick<SuperEventGroup, 'items' | 'teams'>): boolean {
  return g.items.length > 0 && !g.teams?.length && g.items.every((i) => i.kind === 'automation');
}

/** Is there anything to tell him in this turn? False: no line is drawn for it. */
export function eventTells(g: Pick<SuperEventGroup, 'kind' | 'items' | 'teams'>): boolean {
  return OWN_LINE.has(g.kind) || isAutomationTurn(g) || superGroupJobs(g).length > 0;
}

const OWN_LINE = new Set(['recap', 'handover', 'fresh']);
type EventTurn = Pick<SuperEventGroup, 'kind' | 'items' | 'teams'>;

/**
 * Does `next` go on telling about the jobs of `line` (owner 2026-12-24: one job's events in a row
 * are ONE line with its last state)? The jobs of one hold all of the other's; a turn that names no
 * job tells nothing and joins any line. Never when it would paint over a "stuck" or an "asked".
 */
function continuesLine(line: EventTurn, next: EventTurn): boolean {
  if (OWN_LINE.has(line.kind) || OWN_LINE.has(next.kind) || isAutomationTurn(line) || isAutomationTurn(next)) return false;
  const was = new Map(superGroupJobs(line).map((j) => [j.id, j.kind]));
  const now = new Map(superGroupJobs(next).map((j) => [j.id, j.kind]));
  const [few, many] = was.size <= now.size ? [was, now] : [now, was];
  if (![...few.keys()].every((id) => many.has(id))) return false;
  return superGroupJobs(line).every((j) => !isAttentionState(j.state) || !now.has(j.id) || now.get(j.id) === j.kind);
}

function isSuperCommand(it: EventItemLike): boolean {
  if (it.kind !== 'tool' || it.name !== 'Bash') return false;
  const cmd = (it.input && typeof it.input === 'object' ? (it.input as { command?: unknown }).command : undefined);
  return typeof cmd === 'string' && /^\s*dreamcontext\s+super\b/.test(cmd);
}

/**
 * Fold each event turn of a slice into ONE line (pure). A turn runs from its injected item to
 * the next user item (an owner message, steered or not, ends it and renders as his bubble) or
 * the next injected one. A turn whose batch is in `ownerBatches`, or that the owner expanded,
 * keeps every item (of bookkeeping alone only the words: with no line above them its steps would
 * stay behind as a label about nothing); a folded one still keeps its owner prose ({@link isOwnerProse}). A recap is never kept flat: its whole turn is drawn inside the recap card,
 * which is open by default (owner 2026-10-23). Built per windowed slice, so a group never
 * straddles a window edge.
 */
export function groupSuperEventTurns<T extends EventItemLike>(
  items: readonly T[],
  opts: {
    ownerBatches: readonly string[]; expanded: ReadonlySet<string>;
    /** Turns drawn whole as a block of their own (main Super's requests): no line joins them. */
    whole?: ReadonlySet<string>;
    /** A member's turns for main Super: marked so, never joined with its other turns. */
    mainBatches?: readonly string[];
    /** Items that open a new Claude conversation (a context handoff, super-gecmis-kayip): the
     *  previous conversation's event turn ends there, so the fresh session's steps and words are
     *  never filed under it. Its (hidden) handoff note is what used to end it. */
    breaks?: ReadonlySet<string>;
  },
): { kept: T[]; groups: Map<string, SuperEventGroup> } {
  const groups = new Map<string, SuperEventGroup>();
  const kept: T[] = [];
  let open: SuperEventGroup | null = null;
  // The last line drawn, while nothing written for him has been drawn under it: what its jobs did
  // next joins it.
  let last: SuperEventGroup | null = null;
  /** The running turn's short words fold with its steps ({@link wordsFold}). */
  let folds = true;
  const owner = new Set(opts.ownerBatches);
  const main = new Set(opts.mainBatches ?? []);
  const joinable = (anchor: string, batch: string | null) => !opts.whole?.has(anchor) && !(batch !== null && owner.has(batch));
  const forMain = (batch: string | null) => batch !== null && main.has(batch);
  for (const it of items) {
    const ev = it.kind === 'user' && typeof it.text === 'string' ? superBatchOf(it.text) : null;
    if (it.kind === 'user' || opts.breaks?.has(it.id)) open = null;
    if (opts.breaks?.has(it.id)) last = null;
    if (ev) {
      const teams = superTeamItems(it.text ?? '');
      folds = wordsFold(it.text ?? '', { ...ev, teams });
      // His to read, with no line of its own: its steps fold, and every word stays (the server told
      // the Super to say something in it, which its item lines do not show). It parts no line.
      if (ev.batch !== null && owner.has(ev.batch) && !opts.whole?.has(it.id) && !opts.expanded.has(it.id) && isBookkeepingTurn(it.text ?? '', { ...ev, teams })) {
        folds = false;
        open = { anchor: it.id, kind: ev.kind, batch: ev.batch, items: ev.items, commands: 0, full: false, folded: [] };
        groups.set(it.id, open);
        kept.push(it);
        continue;
      }
      const full = ev.kind !== 'recap' && (!joinable(it.id, ev.batch) || opts.expanded.has(it.id));
      // The same jobs again with nothing said to him between: ONE line, this turn and its steps
      // fold under the first (drawn there while he holds that line open).
      if (last && joinable(last.anchor, last.batch) && joinable(it.id, ev.batch) && forMain(last.batch) === forMain(ev.batch)
        && continuesLine(last, { ...ev, teams })) {
        open = last;
        open.items = [...open.items, ...ev.items];
        if (teams.length) open.teams = [...(open.teams ?? []), ...teams];
        open.folded.push(it.id);
        continue;
      }
      open = { anchor: it.id, kind: ev.kind, batch: ev.batch, items: ev.items, commands: 0, full, ...(teams.length ? { teams } : {}), folded: [] };
      groups.set(it.id, open);
      last = open;
      kept.push(it);
      continue;
    }
    if (open) {
      if (it.kind === 'tool' && !isSuperCommand(it)) open.commands += 1;
      // A reply to the owner never folds with the steps: it stays drawn under the line.
      if (open.kind === 'recap' || !(isOwnerProse(it) || (!folds && it.kind === 'text' && !!it.text?.trim()))) {
        if (!open.full) { open.folded.push(it.id); continue; }
        // Steps he opened are still that line's: the jobs' next event joins it as when it was folded.
        kept.push(it);
        if (!joinable(open.anchor, open.batch)) last = null;
        continue;
      }
    }
    last = null;
    kept.push(it);
  }
  return { kept, groups };
}

// ─── Status tone and model chip (owner 2026-10-21) ───────────────────────────────

/** The ONE status -> tone map every card, ring, frame, dot and job row reads (superTone.css
 *  turns the tone into a colour token). Colour never travels alone: the state word stays. */
export type StatusTone = 'working' | 'idle' | 'asking' | 'ended' | 'starting';
export function toneOfStatus(kind: string): StatusTone {
  if (kind === 'working') return 'working';
  if (kind === 'asking') return 'asking';
  if (kind === 'ended') return 'ended';
  if (kind === 'starting') return 'starting';
  return 'idle';
}
export function toneOfRow(row: ChildRow): StatusTone {
  if (row === 'working') return 'working';
  if (row === 'asking' || row === 'waiting') return 'asking';
  if (row === 'stuck' || row === 'gone') return 'ended';
  return 'idle';
}

/** "Opus · medium", "GPT-5.5 · high", "Gemini 3.8 Flash · high": the model a child really runs
 *  (its session's spawn values, else what the record stored), never a guess; null when neither
 *  is known. A Codex or Antigravity model reads as its vendor names it; Antigravity's effort is
 *  the model id's own suffix, never a stored one. */
export function modelChip(model: string | undefined | null, effort: string | undefined | null, tool?: string | null): string | null {
  const p = modelChipParts(model, effort, tool);
  return p ? (p.level ? `${p.name} · ${p.level}` : p.name) : null;
}

/**
 * The tool ids a frame or a stored record may carry before the tool list has arrived (D2: stored
 * data keeps `antigravity` for Gemini). Afterwards the list (`/api/agent-runtime/tools`) answers.
 */
const BOOT_OTHER_TOOLS: readonly string[] = ['codex', 'antigravity'];
/** The tools whose effort is part of the model id before the list says so (its `effort` capability is `emulated`). */
const BOOT_EFFORT_IN_ID: readonly string[] = ['antigravity'];

/** `tool` when it names a tool other than the default one, else null (absent, default or unknown). */
function otherToolOf(tool: unknown): string | null {
  if (typeof tool !== 'string' || !tool || isDefaultTool(tool)) return null;
  return BOOT_OTHER_TOOLS.includes(tool) || findRuntimeTool(tool) ? tool : null;
}

/** Whether this tool names its effort inside the model id (Gemini's `-high`), so a stored effort never overrides it. */
function effortInModelId(tool: string | null | undefined): boolean {
  if (!tool) return false;
  const cap = findRuntimeTool(tool)?.capabilities.effort;
  return cap ? cap.state === 'emulated' : BOOT_EFFORT_IN_ID.includes(tool);
}

/** {@link modelChip} in two parts, so a narrow tile shortens the name and always keeps the level. */
export function modelChipParts(model: string | undefined | null, effort: string | undefined | null, tool?: string | null): { name: string; level: string } | null {
  const m = (model ?? '').trim();
  if (!m) return null;
  if (otherToolOf(tool)) return bridgeModelChip(m, effortInModelId(tool) ? null : effort);
  const family = /opus/i.test(m) ? 'Opus' : /sonnet/i.test(m) ? 'Sonnet' : /haiku/i.test(m) ? 'Haiku' : /fable/i.test(m) ? 'Fable' : m.replace(/^claude-/, '').slice(0, 16);
  return { name: family, level: (effort ?? '').trim().toLowerCase() };
}

/**
 * A child's chip from the model picker's own row label (the names the chat's picker shows, never
 * a second map): "Gemini 3.8 Flash (High)" = "Gemini 3.8 Flash" · "high" (Antigravity names its
 * level in the model, so a stored effort never overrides it); "GPT-5.5" or "Opus 5" keep the
 * child's effort. No row (an id the picker does not list): the raw id, never nothing.
 */
export function chipFromPickerLabel(label: string | null | undefined, rawId: string, effort: string | undefined | null, tool?: string | null): { name: string; level: string } | null {
  const id = rawId.trim();
  const l = (label ?? '').trim();
  if (!l && !id) return null;
  const e = effortInModelId(tool) ? '' : (effort ?? '').trim().toLowerCase();
  if (!l) return { name: id, level: e };
  const paren = /^(.*\S)\s*\(([A-Za-z-]+)\)$/.exec(l);
  if (paren) return { name: paren[1]!, level: paren[2]!.toLowerCase() };
  return { name: l, level: e };
}

/** A Codex or Antigravity model id as a chip: `gemini-3.8-flash-high` = "Gemini 3.8 Flash · high",
 *  `gpt-5.5` = "GPT-5.5"; an id it cannot read keeps its first 20 characters. */
function bridgeModelChip(m: string, effort: string | undefined | null): { name: string; level: string } {
  const e = (effort ?? '').trim().toLowerCase();
  const tail = /-(xhigh|high|medium|low|minimal)$/i.exec(m);
  const level = tail ? tail[1]!.toLowerCase() : e;
  const base = tail ? m.slice(0, tail.index) : m;
  let name: string;
  if (/^gemini-/i.test(base)) {
    name = base.split('-').map((w, i) => (i === 0 ? 'Gemini' : /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
  } else if (/^gpt-/i.test(base)) {
    name = `GPT-${base.slice(4)}`;
  } else {
    name = base.slice(0, 20);
  }
  return { name, level };
}

// ─── The agenda: the super agent's notepad (owner 2026-10-22 19:15) ──────────────

/** The agenda's three sections, in the order the owner reads them. */
export type AgendaSection = 'waiting' | 'now' | 'done';
export const AGENDA_SECTIONS: readonly AgendaSection[] = ['waiting', 'now', 'done'];
/** `needsYou`: a child waiting on something only the owner can do (an unrun run card, a secret, a checklist). */
export type AgendaChip = 'permission' | 'question' | 'ask' | 'queued' | 'needsYou' | 'refusal' | 'stalled' | 'routine';
/** A row's section: one of the notepad's three, or the unanswered lines above them (owed.ts). */
export type AgendaRowSection = AgendaSection | 'unanswered';
export interface AgendaRow {
  key: string;
  section: AgendaRowSection;
  /** The line: a pad note's own words; for an open question, who asks. */
  text: string;
  /** An open question's own words (its second line). */
  line?: string;
  /** A refused command Claude Code's built-in safety check stopped (no Allow lifts it): the row
   *  says so; any other refusal says only that a command was stopped. */
  safety?: true;
  /** An open question to the owner: its queue item, its child (none for the super's own), its kind. */
  item?: string;
  sid?: string;
  chip?: AgendaChip;
  /** A pad note's id (`super note done <id>`). */
  note?: string;
  /** A note the server moved to Done because its job finished (owner 2026-10-27). */
  auto?: boolean;
  /** A note no job keeps true, unchanged for PAD_STALE_MS: a Now note, or a Waiting note from an earlier day. */
  stale?: boolean;
  /** A Now line whose job is over and which nobody has settled yet, and what is left of it. */
  ended?: true;
  left?: string;
  /** The Super's started line no job keeps true, which the Super was asked about on an earlier day
   *  and left alone: it rests under "From earlier days" (nothing is closed or lost). */
  resting?: true;
  /** An unanswered line's job; a last step's place, and the jobs on it right now. */
  child?: string;
  step?: { at?: SuperOwed['where']; target?: SuperOwed['target']; unchecked?: string; runs: string[] };
  /** A last step whose job's result he was not told yet (that debt has no row of its own). */
  untold?: true;
  /** A child's own question (`directChildQuestion`): pressing it opens that child's chat. */
  direct?: boolean;
  /** An AI Team member waiting on him (a `member` mirror): its slug. Named by the member, and
   *  pressing it opens the member's page, never a child of this Super. */
  member?: string;
  /** A routine waiting on him (a `routine` item): its slug. Pressing it opens the routine's
   *  approval row (or its member), where the change is in view. */
  routine?: string;
  /** He already allowed it and it waits for its chat to open (`SuperQueueItem.allowed`): the row
   *  says so instead of asking again; pressing it still opens where it runs. */
  allowed?: true;
  /** An unanswered line: the debt the Super still owes him (`SuperOwed.id`), and what it is. */
  owed?: string;
  owedKind?: 'msg' | 'result' | 'step' | 'room';
  at: number;
  /** A pad note's status of five (C1), who wrote it (`owner` = him), its day (`bornAt`, absent =
   *  `at`) and the job it follows (`for`). Absent on every other row. */
  status?: PadStatus;
  author?: 'owner';
  bornAt?: number;
  for?: string;
  /** He moved the line by hand (`by: 'owner'`): no job state moves it (pad.ts settlePad). */
  byOwner?: true;
  /** A closed line read from its day file (C8): its header names its day-file id (ajanda-filtre C3). */
  archived?: true;
  /** He put this Waiting row in Later until this time (ms): Today draws it in Later, no count
   *  includes it (task bekleyen-sonra). Absent = it waits on him now. */
  laterUntil?: number;
  /** The row's thread in the Super chat (ajanda-filtre C5): pressing the row shows only it.
   *  Absent = the row keeps today's press. Decided by `threadKeyOf`, nowhere else. */
  thread?: ThreadKey;
}

// ─── A row's thread in the Super chat (ajanda-filtre C2, C5) ─────────────────────

/** What a filtered Super chat shows: the messages and cards explicitly linked to one row. */
export interface ThreadKey {
  /** A pad line's id (live or archived). */
  note?: string;
  /** The row's queue item (a question or an owner card). */
  item?: string;
  /** An unanswered debt's id. */
  owed?: string;
  /** The row's job (a child's session). Never the Super's own session (lineThread guards it). */
  child?: string;
  /** The owner messages that moved it (ref + arrival), oldest first. */
  refs: PadRef[];
  /** Sends without the chip while the filter is on (the filter store appends them). */
  sent: PadRef[];
  /** The row's words when the key was built: the filter chip's label. */
  label: string;
}

/** Every field a waiting row's key is decided by (C5); the phone digest carries each one
 *  (pinned by super-thread-key-digest.test.ts). */
export const THREAD_KEY_FIELDS = ['id', 'kind', 'team', 'routine', 'member', 'direct', 'hasCard', 'wait'] as const;
export interface ThreadKeySource {
  id: string;
  kind: QueueKind;
  /** A team job's item: it names no child of this Super. */
  team?: true;
  routine?: string;
  member?: string;
  /** A child's question shown to him from birth: it lives in the child's own chat. */
  direct?: true;
  /** An `owner` item that has its card (a card to bring into view). */
  hasCard?: true;
  wait?: { kind: string };
}

/** A queue item as the notepad reads it: the phone's digest rows carry `hasCard`/`teamItem`
 *  instead of the card handle and the job id (PhoneAgenda `digestToNotepadInput`). */
export type NotepadQueueItem = SuperQueueItem & { hasCard?: true; teamItem?: true };

/** The key source of a queue item, the ONE mapping both shells use. */
export function threadKeySourceOf(q: NotepadQueueItem): ThreadKeySource {
  return {
    id: q.id, kind: q.kind,
    ...(q.team || q.teamItem ? { team: true as const } : {}),
    // A member or a routine as the row's own kind (what the phone digest carries).
    ...(q.kind === 'routine' && q.routine ? { routine: q.routine } : {}),
    ...(q.kind === 'member' && q.member ? { member: q.member } : {}),
    ...(q.direct === true ? { direct: true as const } : {}),
    ...(q.card || q.hasCard ? { hasCard: true as const } : {}),
    // Only what decides the key: a refusal or a stall (the phone carries no other wait kind).
    ...(q.wait?.kind === 'refusal' || q.wait?.kind === 'stalled' ? { wait: { kind: q.wait.kind } } : {}),
  };
}

/** Every ref of the lines that follow `child`, oldest first, one copy per pair. */
function childLineRefs(pad: readonly SuperPadItem[] | undefined, child: string | undefined): PadRef[] {
  if (!child) return [];
  const seen = new Set<string>();
  const out: PadRef[] = [];
  for (const p of pad ?? []) {
    if (p.for !== child) continue;
    for (const r of p.refs ?? []) {
      const k = `${r.ref}@${r.at}`;
      if (!seen.has(k)) { seen.add(k); out.push(r); }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The ONE place a row's thread key is decided (C5). A pad line: its id, its job, its refs. An
 * unanswered debt: its id, its job, its message. A waiting row of the notepad's owner loop: a
 * question (not `direct`), the Super's own ask, or an owner item with its card; never a routine,
 * a member, a refusal or a stall. Its job is the row's `sid` as the notepad set it (unset for the
 * Super's own items) and never a team item's. Undefined = the row keeps today's press.
 */
export function threadKeyOf(
  src:
    | { line: Pick<SuperPadItem, 'id' | 'for' | 'refs' | 'text'> }
    | { owed: Pick<SuperOwed, 'id' | 'child' | 'ref' | 'at' | 'gist'> }
    | { waiting: ThreadKeySource; sid?: string; label: string; pad?: readonly SuperPadItem[] },
): ThreadKey | undefined {
  if ('line' in src) {
    const l = src.line;
    return { note: l.id, ...(l.for ? { child: l.for } : {}), refs: [...(l.refs ?? [])], sent: [], label: l.text };
  }
  if ('owed' in src) {
    const d = src.owed;
    return { owed: d.id, ...(d.child ? { child: d.child } : {}), refs: /^[0-9a-z]{6}$/.test(d.ref) ? [{ ref: d.ref, at: d.at }] : [], sent: [], label: d.gist };
  }
  const w = src.waiting;
  if (w.kind === 'routine' || w.kind === 'member' || w.routine || w.member) return undefined;
  if (w.direct) return undefined;
  if (w.wait?.kind === 'refusal' || w.wait?.kind === 'stalled') return undefined;
  if (!(w.kind === 'question' || w.kind === 'ask' || (w.kind === 'owner' && w.hasCard))) return undefined;
  const child = w.team ? undefined : src.sid;
  return { item: w.id, ...(child ? { child } : {}), refs: childLineRefs(src.pad, child), sent: [], label: src.label };
}

/** A line's status, of five, from its stored section and stage (MIRROR of src/lib/super/pad.ts
 *  `padStatus`, pinned by agendaGroups.test.ts). */
export function padStatusOf(p: Pick<SuperPadItem, 'section' | 'stage'>): PadStatus {
  if (p.section === 'done') return 'done';
  if (p.section === 'waiting') return 'waiting';
  return p.stage === 'todo' ? 'not-started' : p.stage === 'almost' ? 'almost-done' : 'in-progress';
}

/**
 * A row's last update (C3), derived, never kept by habit: a note's own `at`, raised to its job's
 * `rowAt` when it follows one; a question's or an unanswered line's own time. Null = no time
 * (it keeps its place below the timed rows).
 */
export function agendaUpdatedAt(row: Pick<AgendaRow, 'note' | 'at' | 'for'>, children?: Readonly<Record<string, Pick<SuperChild, 'rowAt'>>> | null): number | null {
  const own = Number.isFinite(row.at) ? row.at : null;
  if (row.note && row.for && children && Object.prototype.hasOwnProperty.call(children, row.for)) {
    const job = children[row.for]?.rowAt;
    if (typeof job === 'number' && Number.isFinite(job)) return Math.max(own ?? 0, job);
  }
  return own;
}

/**
 * What the Super left unanswered (owed.ts): a debt nudged twice, or one his Stop or a limit left
 * open for ten minutes. One row each, oldest first; the agenda draws them above Waiting on you as
 * "Cevaplanmadı". `now` decides the parked ones (the card arms one timer for the next).
 */
export function superUnanswered(state: Pick<SuperState, 'owed'> & Partial<Pick<SuperState, 'children'>>, now = Date.now()): AgendaRow[] {
  const shown = (state.owed ?? []).filter((d) => owedVisible(d, now));
  // One row per job: its last step stands for its result too, and says so while he was not told it
  // (`untold`): such a row neither rests nor hides behind the job on the step.
  const steps = new Set(shown.filter((d) => d.kind === 'step' && d.child).map((d) => d.child!));
  const untold = new Set(shown.filter((d) => d.kind === 'result' && d.child).map((d) => d.child!));
  const kids = Object.values(state.children ?? {}).filter((c) => c.endedAt === undefined && (c.row ? c.row !== 'done' && c.row !== 'gone' : c.finishedAt === undefined));
  return shown.filter((d) => !(d.kind === 'result' && d.child && steps.has(d.child))).sort((a, b) => a.seq - b.seq).map((d) => {
    const thread = threadKeyOf({ owed: d });
    return { key: `o:${d.id}`, section: 'unanswered' as const, text: d.gist, owed: d.id, owedKind: d.kind, at: d.at, ...(d.child ? { child: d.child } : {}),
      ...(d.kind === 'step' ? { step: {
        ...(d.where ? { at: d.where } : {}), ...(d.target ? { target: d.target } : {}), ...(d.unchecked ? { unchecked: d.unchecked } : {}),
        runs: [...(d.runs ? [d.runs] : []), ...kids.filter((c) => c.step === d.id || c.sessionId === d.child).map((c) => c.sessionId)],
      } } : {}),
      // Nobody ever said where it is, and a day went by: it rests, it does not wait on him.
      ...(d.kind === 'step' && d.child && untold.has(d.child) ? { untold: true as const } : d.kind === 'step' && d.where === 'unknown' && d.at < new Date(now).setHours(0, 0, 0, 0) ? { resting: true as const } : {}),
      ...(thread ? { thread } : {}) };
  });
}
export interface JobLook {
  /** The child's live status kind in this window, or null when it has no session here. */
  live: (sid: string) => string | null;
  titleFor: (sid: string) => string;
  /** A routine's title on this machine (a `routine` item's row); absent or '' = its slug. */
  routineTitleFor?: (slug: string) => string;
  /** The job's name: the child's tab title (falls back to `titleFor`). */
  nameFor?: (sid: string) => string;
  modelFor?: (sid: string) => string | null;
  superTitle: string;
  /** An AI Team member's title on this machine (a `member` mirror's row); absent or '' = its slug. */
  memberTitleFor?: (slug: string) => string;
}

/** A child's row, from the record, or from live status when the record has none (a v1 record). */
export function rowOf(child: Pick<SuperChild, 'row'>, live: string | null): ChildRow {
  if (child.row) return child.row;
  if (live === 'working' || live === 'starting') return 'working';
  if (live === 'asking') return 'asking';
  if (live === 'ended') return 'gone';
  return 'done';
}

/** A job's name as the owner reads it: a delegated brief's run suffix (" · develop opus/high",
 *  the orchestration guide's `<job> · <mode> <model>/<effort>`) is the agent's bookkeeping. */
export function plainJobName(name: string): string {
  return name.replace(/\s+·\s+(basic|plan|develop)\b[^·]*$/i, '').trim() || name;
}

/**
 * The questions held behind the one open with the owner (bekleyen-soru-gorunur, owner 13 Dec:
 * "plan bitmiş, bana niye söylemiyorsun"): a child's question that waits its turn while his card
 * is open (the server's `noteHeld`), oldest first. Waiting on you lists each as a "Next" row with
 * its words, and the open card counts them under itself. Empty while no question is open. Pure.
 */
export function heldBehind<Q extends Pick<SuperQueueItem, 'id' | 'kind' | 'state' | 'createdAt' | 'team' | 'direct'>>(state: { queue: readonly Q[]; later?: SuperState['later'] }): Q[] {
  const later = laterSet(state);
  // A question he put in Later holds nothing (C13): no `queued` row stands behind it.
  if (!state.queue.some((x) => (x.kind === 'question' || x.kind === 'ask') && x.state === 'escalated' && !later.has(`q:${x.id}`))) return [];
  // A team job's question is the member's, asked of him in AI Team; a direct one is his own row.
  return state.queue.filter((x) => x.kind === 'question' && x.state === 'pending' && !x.team && !x.direct).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * The agenda, composed from the record (never copied). Pure. It is the super agent's NOTEPAD
 * (`state.pad`, written with `super note`), never a mirror of its children: Now and Done are only
 * its own lines. Waiting on you adds, before its own lines, every question that is open with the
 * owner right now (`needsOwner`, head first; the questions held behind an open one, "queued"),
 * so nothing he must answer is missing from it. Done: newest first. `unconfirmed`: the Super's
 * Waiting lines from an earlier day it has not kept again today (pad.ts `padUnconfirmed`): they
 * wait on nobody, so no count reads them; the view lists them folded, under earlier days.
 */
export type SuperNotepad = Record<AgendaSection, AgendaRow[]> & { unconfirmed: AgendaRow[] };
export function superNotepad(state: { queue: NotepadQueueItem[]; pad?: SuperState['pad']; later?: SuperState['later'] }, look: JobLook, now = Date.now()): SuperNotepad {
  const out: SuperNotepad = { waiting: [], now: [], done: [], unconfirmed: [] };
  const head = queueHead(state);
  // A row he put in Later is still listed, marked with its time: Today draws it in its Later
  // group, and every count leaves it out (`agendaWaitingCount`).
  const laterUntil = new Map((state.later ?? []).map((e) => [e.key, e.until]));
  const lat = (key: string) => { const u = laterUntil.get(key); return u !== undefined ? { laterUntil: u } : {}; };
  const owner = state.queue.filter(needsOwner).sort((a, b) => (a.id === head?.id ? -1 : b.id === head?.id ? 1 : a.createdAt - b.createdAt));
  const chipOf = (k: QueueKind): AgendaChip => (k === 'permission' ? 'permission' : k === 'ask' ? 'ask' : k === 'owner' ? 'needsYou' : 'question');
  // A member's mirror: chipped by what the member's item is. A refused command and a stalled
  // member read as what they are, not as a card to act on.
  const memberChip = (q: SuperQueueItem): AgendaChip => (ownerWaitOf(q) ?? (q.of === 'permission' ? 'permission' : q.of === 'ask' || q.of === 'question' ? 'question' : 'needsYou'));
  const nameOf = (sid: string) => plainJobName(look.nameFor?.(sid) || look.titleFor(sid));
  for (const q of owner) {
    if (q.kind === 'routine') {
      // Drawn by its own title (K7): a routine is no child of this Super and may have no member.
      const slug = q.routine ?? '';
      out.waiting.push({
        key: `q:${q.id}`, section: 'waiting', item: q.id, routine: slug, ...(q.member ? { member: q.member } : {}),
        text: look.routineTitleFor?.(slug) || slug, line: q.ownerText ?? '', chip: 'routine', at: q.createdAt, ...lat(`q:${q.id}`),
      });
      continue;
    }
    if (q.kind === 'member') {
      out.waiting.push({
        key: `q:${q.id}`, section: 'waiting', item: q.id, member: q.member ?? '', text: look.memberTitleFor?.(q.member ?? '') || (q.member ?? ''),
        line: q.of === 'permission' ? '' : shownQuestion(q.ownerText), chip: memberChip(q), at: q.createdAt, ...(q.allowed ? { allowed: true as const } : {}),
      });
      continue;
    }
    // An OWN item (K1: main's own refused command) is the Super's own, like its `ask`.
    const own = q.kind === 'ask' || q.kind === 'approval' || q.own === true;
    const text = own ? look.superTitle : nameOf(q.sessionId);
    // The strip names what the row shows: the Super's own question by its words, a job by its name.
    const thread = threadKeyOf({ waiting: threadKeySourceOf(q), ...(own ? {} : { sid: q.sessionId }), label: (own && q.kind !== 'permission' && q.ownerText?.trim()) || text, pad: state.pad });
    out.waiting.push({
      key: `q:${q.id}`, section: 'waiting', item: q.id, ...(own ? {} : { sid: q.sessionId }),
      text, ...(thread ? { thread } : {}),
      // A permission row shows only the child's own request (the bar draws it); never the super's words.
      line: q.kind === 'permission' ? '' : shownQuestion(q.ownerText), ...(q.allowed ? { allowed: true as const } : {}),
      ...(isSafetyRefusal(q.wait?.refusal) ? { safety: true as const } : {}),
      chip: ownerWaitOf(q) ?? chipOf(q.kind), at: q.createdAt, ...(directChildQuestion(q) ? { direct: true } : {}), ...lat(`q:${q.id}`),
    });
  }
  // What waits behind his open card: named by its job, its words under it (a row with no words
  // told him nothing, 13 Dec; only the question: its card's summary comes with the card; the phone's copy has its line breaks flattened), chipped "Next".
  for (const q of heldBehind(state)) {
    out.waiting.push({ key: `q:${q.id}`, section: 'waiting', item: q.id, sid: q.sessionId, text: nameOf(q.sessionId), line: shownQuestion((q.ownerText ?? '').split(/\s*Its card says:/)[0].trim()), chip: 'queued', at: q.createdAt, ...lat(`q:${q.id}`) });
  }
  // Mirrors src/lib/super/pad.ts (padRolledOff, padStale, ownerLine): a new day drops an earlier
  // day's Done line, his included (it is kept in its day); a line no job keeps true goes stale,
  // never one he wrote himself.
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const dayStart = day.getTime();
  for (const p of state.pad ?? []) {
    if (p.section === 'done' && p.at < dayStart) continue;
    // Mirrors padUnconfirmed: the Super's Waiting line from an earlier day, not kept again today.
    const unconfirmed = p.author !== 'owner' && p.section === 'waiting' && p.at < dayStart;
    const asked = p.askedAt ?? p.toldAt;
    const stale = unconfirmed || (p.author !== 'owner' && (!p.for || p.by === 'owner' || p.by === 'auto') && now - p.at >= PAD_STALE_MS && p.section === 'now');
    (unconfirmed ? out.unconfirmed : out[p.section]).push({
      key: `n:${p.id}`, section: p.section, text: p.text, note: p.id, at: p.at, status: padStatusOf(p),
      ...(p.author === 'owner' ? { author: 'owner' as const } : {}),
      ...(typeof p.bornAt === 'number' ? { bornAt: p.bornAt } : {}),
      ...(p.for ? { for: p.for } : {}),
      ...(p.by === 'owner' ? { byOwner: true as const } : {}),
      ...(p.section === 'done' && p.by === 'auto' ? { auto: true } : {}),
      ...(stale ? { stale: true } : {}),
      ...(p.section === 'now' && p.by === 'auto' ? { ended: true as const } : {}),
      ...(p.section === 'now' && p.left ? { left: p.left } : {}),
      ...(p.section === 'now' && p.author !== 'owner' && p.by !== 'owner' && p.stage !== 'todo' && (p.by === 'auto' || !p.for)
        && asked !== undefined && asked >= p.at && asked < dayStart ? { resting: true as const } : {}),
      ...(p.section === 'waiting' ? lat(`n:${p.id}`) : {}),
      thread: threadKeyOf({ line: p })!,
    });
  }
  out.done.sort((a, b) => b.at - a.at);
  return out;
}

/** What waits on the owner everywhere a count is drawn (the tile, the phone chip, the Agenda
 *  button and pill): Waiting on you plus what the Super left unanswered. One rule, so no surface
 *  reads "nothing" while a line is unanswered. */
export function agendaWaitingCount(state: Pick<SuperState, 'queue' | 'pad' | 'owed'> & Partial<Pick<SuperState, 'later' | 'children'>>, look: JobLook, now = Date.now()): number {
  return superNotepad(state, look, now).waiting.filter((r) => r.laterUntil === undefined).length
    // A last step a job is on now, or one that rests, is not in Waiting on you (todayGroups).
    + superUnanswered(state, now).filter((r) => !r.resting && (r.untold || !r.step?.runs.length)).length;
}

// ─── Writing about one agenda line (owner 2026-10-23) ────────────────────────────

/** What a message written about an agenda line names: a pad note (with the line as he saw it)
 *  or an open question's queue item (no words: they are a child's). */
export interface AgendaAbout { kind: 'note' | 'item' | 'owed'; id: string; section: AgendaRowSection; line?: string }

const ABOUT_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** A note's words as its `line:` carries them: one line, no control characters, at most
 *  MAX_ABOUT_LINE characters (counted whole, never half a character). */
function aboutLine(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(flat).slice(0, MAX_ABOUT_LINE).join('').trim();
}

/**
 * The block a message about this row opens with (the composer's About chip carries it): the
 * header, and for a note `line: "<its words>"`. A question row carries only its id and
 * section: its words are a child's, and the super reads them fenced from `super state`.
 * '' for a row that names neither.
 */
export function agendaAboutBlock(row: Pick<AgendaRow, 'section' | 'note' | 'item' | 'text' | 'owed' | 'archived'>): string {
  // An unanswered line names its debt: the Super answers under that debt's ref.
  if (row.owed && ABOUT_ID.test(row.owed)) return `[About agenda line owed=${row.owed} section=unanswered]`;
  // An archived line's id is not on the pad any more: the header names its day-file id, so a
  // message about it joins the line's thread (ajanda-filtre C3); the Super reads plain text.
  if (row.archived) {
    const id = row.note && ABOUT_ID.test(row.note) ? ` note=${row.note}` : '';
    return `[About a closed agenda line${id}]\nline: ${JSON.stringify(aboutLine(row.text))}`;
  }
  if (row.note && ABOUT_ID.test(row.note)) {
    return `[About agenda line note=${row.note} section=${row.section}]\nline: ${JSON.stringify(aboutLine(row.text))}`;
  }
  if (row.item && ABOUT_ID.test(row.item)) return `[About agenda line item=${row.item} section=${row.section}]`;
  return '';
}

/** The words the About chip and strip read, in the window's language. */
export interface AboutWords {
  /** "About" */
  about: string;
  /** "{name}'s question" */
  question: string;
  /** "Super's question" */
  superQuestion: string;
  /** "a question": a question no longer open (whose it was is not known any more). */
  aQuestion: string;
  /** "an unanswered line" (owed.ts). Absent: `aQuestion`. */
  unanswered?: string;
}
export const ABOUT_WORDS_EN: AboutWords = { about: 'About', question: "{name}'s question", superQuestion: "Super's question", aQuestion: 'a question' };

const ABOUT_CHIP_CHARS = 60;
const clip = (s: string, n: number) => { const a = Array.from(s); return a.length > n ? `${a.slice(0, n - 1).join('').trimEnd()}…` : s; };

/** The About chip's name: "About: <the note>" (clipped), or for a question "About: <child>'s
 *  question" / "About: Super's question". The window's words only; never sent. */
export function agendaAboutChipName(row: Pick<AgendaRow, 'note' | 'item' | 'sid' | 'text' | 'owed'>, words: AboutWords = ABOUT_WORDS_EN): string {
  if (row.note || row.owed) return `${words.about}: ${clip(aboutLine(row.text), ABOUT_CHIP_CHARS)}`;
  const who = row.sid ? words.question.replace('{name}', () => clip(aboutLine(row.text), 40)) : words.superQuestion;
  return `${words.about}: ${who}`;
}

/** What an inline chip reads for an agenda row (owner 2026-10-24): the line's own words, or for
 *  a question "<child>'s question" / "Super's question". No "About:": the chip's ● says it, and
 *  the composer clips the name to its own width (composerRefs `refLabel`). */
export function agendaRefName(row: Pick<AgendaRow, 'note' | 'item' | 'sid' | 'text' | 'owed' | 'archived'>, words: AboutWords = ABOUT_WORDS_EN): string {
  if (row.note || row.owed || row.archived) return aboutLine(row.text);
  return row.sid ? words.question.replace('{name}', () => aboutLine(row.text)) : words.superQuestion;
}

/**
 * The strip above a sent bubble: a note reads its line as he saw it; a question reads whose it
 * is only while it is still open in the live record (the super's own: "Super's question"), and
 * a neutral "a question" otherwise. Nothing from the message's own text names a child.
 */
export function agendaAboutStrip(
  about: AgendaAbout,
  open: readonly Pick<SuperQueueItem, 'id' | 'kind' | 'state' | 'sessionId' | 'member'>[],
  nameFor: (sid: string) => string,
  words: AboutWords = ABOUT_WORDS_EN,
): { label: string; text: string } {
  if (about.kind === 'note') return { label: words.about, text: about.line ?? '' };
  if (about.kind === 'owed') return { label: words.about, text: words.unanswered ?? words.aQuestion };
  const q = open.find((x) => x.id === about.id && x.state !== 'done');
  if (!q) return { label: words.about, text: words.aQuestion };
  if (q.kind === 'ask' || q.kind === 'approval') return { label: words.about, text: words.superQuestion };
  // A member's mirror: the member, never a session of this Super's.
  const name = q.kind === 'member' ? (q.member ?? '') : plainJobName(nameFor(q.sessionId) || '');
  return { label: words.about, text: name ? words.question.replace('{name}', () => name) : words.aQuestion };
}

/**
 * A sent message split into the agenda line it is about and the owner's own words. The block
 * counts only at the very start; anything malformed (a header with junk after it, a note with
 * no readable `line:`, a question carrying words) is NOT a block: null, and the text is
 * returned untouched, so the bubble shows what was sent.
 */
export function splitAgendaAbout(text: string): { about: AgendaAbout | null; text: string } {
  const none = { about: null, text };
  if (typeof text !== 'string') return { about: null, text: '' };
  const m = ABOUT_AGENDA_RE.exec(text);
  if (!m) return none;
  const kind = m[1] as 'note' | 'item' | 'owed';
  let rest = text.slice(m[0].length);
  if (rest !== '' && !rest.startsWith('\n')) return none;
  let line: string | undefined;
  const lineHead = /^\nline: ([^\n]*)/.exec(rest);
  if (kind === 'note') {
    if (!lineHead) return none;
    try {
      const parsed: unknown = JSON.parse(lineHead[1]);
      if (typeof parsed !== 'string') return none;
      line = parsed;
    } catch { return none; }
    rest = rest.slice(lineHead[0].length);
    if (rest !== '' && !rest.startsWith('\n')) return none;
  } else if (lineHead) {
    return none;
  }
  return {
    about: { kind, id: m[2], section: m[3] as AgendaRowSection, ...(line !== undefined ? { line } : {}) },
    text: rest.replace(/^\n+/, ''),
  };
}

// ─── Replying to one message (owner 2026-10-23) ──────────────────────────────────

/** A message replying to one earlier message (its ↩): whose it was, its reference (a scroll
 *  anchor) and the quote as he saw it. */
export interface ReplyAbout { kind: 'reply'; ref: string; from: 'super' | 'owner'; quote: string }
/** A passage he selected on a stage card and commented on: the card and the passage. */
export interface CardAbout { kind: 'card'; id: string; quote: string }
/** What a sent message is about: an agenda line, a message it replies to, a passage of a card. */
export type MessageAbout = AgendaAbout | ReplyAbout | CardAbout;

/** A reply's quote: one line, no control characters, at most MAX_REPLY_QUOTE characters. */
function replyQuote(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(flat).slice(0, MAX_REPLY_QUOTE).join('').trim();
}

/**
 * The block a reply opens with (the composer's About chip carries it, the agenda's own chip):
 * the header with the target's reference, then `quote: "<its first words>"`. Never the whole
 * message: the super wrote it and knows it. `refText` is the target's text exactly as it was
 * sent or shown (its reference is hashed from it); `quoteText` what the quote reads (his own
 * words, without the block his message opened with), by default the same.
 */
export function replyAboutBlock(refText: string, from: 'super' | 'owner', quoteText: string = refText, ref?: string): string {
  // `ref`: the item's own (a Telegram turn's, plan C1/D3); else its words hashed.
  return `[Reply to message ref=${ref ?? msgRef(refText)} from=${from}]\nquote: ${JSON.stringify(replyQuote(quoteText))}`;
}

/**
 * A selected passage as a `quote:` value: one line (a line break could otherwise start a forged
 * header), no control or format characters (bidi overrides, the chip token's digits), at most
 * MAX_SELECTION_QUOTE characters. '' when nothing is left.
 */
export function selectionQuote(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > MAX_SELECTION_QUOTE ? `${chars.slice(0, MAX_SELECTION_QUOTE - 1).join('').trimEnd()}…` : flat;
}

/** A reply about one passage of a message: its usual header, the passage as the quote. */
export function replySelectionBlock(refText: string, from: 'super' | 'owner', selection: string, ref?: string): string {
  return `[Reply to message ref=${ref ?? msgRef(refText)} from=${from}]\nquote: ${JSON.stringify(selectionQuote(selection))}`;
}

/** The block for a passage of a stage card, or null for an id no header can carry. */
export function cardSelectionBlock(cardId: string, selection: string): string | null {
  const head = `[About card @card:${cardId}]`;
  const m = ABOUT_CARD_RE.exec(head);
  return m && m[0] === head ? `${head}\nquote: ${JSON.stringify(selectionQuote(selection))}` : null;
}

/** The words the reply chip reads, in the window's language. */
export interface ReplyWords { chipSuper: string; chipOwn: string }
export const REPLY_WORDS_EN: ReplyWords = { chipSuper: 'Reply to Super', chipOwn: 'Your message' };

/** The reply chip's name: "Reply to Super: <quote>" / "Your message: <quote>", clipped. */
export function replyAboutChipName(quoteText: string, from: 'super' | 'owner', words: ReplyWords = REPLY_WORDS_EN): string {
  return `${from === 'super' ? words.chipSuper : words.chipOwn}: ${clip(replyQuote(quoteText), ABOUT_CHIP_CHARS)}`;
}

function splitReplyAbout(text: string): { about: ReplyAbout | null; text: string } {
  const none = { about: null, text };
  const m = REPLY_TO_RE.exec(text);
  if (!m) return none;
  const rest = text.slice(m[0].length);
  const head = /^\nquote: ([^\n]*)/.exec(rest);
  if (!head) return none;
  let quote: string;
  try {
    const parsed: unknown = JSON.parse(head[1]);
    if (typeof parsed !== 'string') return none;
    quote = parsed;
  } catch { return none; }
  const words = rest.slice(head[0].length);
  if (words !== '' && !words.startsWith('\n')) return none;
  return { about: { kind: 'reply', ref: m[1], from: m[2] as 'super' | 'owner', quote }, text: words.replace(/^\n+/, '') };
}

function splitCardAbout(text: string): { about: CardAbout | null; text: string } {
  const none = { about: null, text };
  const m = ABOUT_CARD_RE.exec(text);
  if (!m) return none;
  const rest = text.slice(m[0].length);
  const head = /^\nquote: ([^\n]*)/.exec(rest);
  if (!head) return none;
  let quote: string;
  try {
    const parsed: unknown = JSON.parse(head[1]);
    if (typeof parsed !== 'string') return none;
    quote = parsed;
  } catch { return none; }
  const words = rest.slice(head[0].length);
  if (words !== '' && !words.startsWith('\n')) return none;
  return { about: { kind: 'card', id: m[1], quote }, text: words.replace(/^\n+/, '') };
}

/**
 * A sent message split into what it is about (an agenda line or the message it replies to) and
 * the owner's own words. Same rule as `splitAgendaAbout`: only at offset 0, malformed = null and
 * the text untouched. A message with two or more parts (`splitAboutParts`) is null here too, so
 * no single strip is ever drawn over one of them.
 */
export function splitAbout(text: string): { about: MessageAbout | null; text: string } {
  if (typeof text !== 'string') return { about: null, text: '' };
  if (aboutHeads(text).length >= 2) return { about: null, text };
  const agenda = splitAgendaAbout(text);
  if (agenda.about) return agenda;
  const card = splitCardAbout(text);
  return card.about ? card : splitReplyAbout(text);
}

/** One part of a message with several references: what it is about and his words after it
 *  ('' for a header stacked on the next, which shares the next one's words). */
export interface MessagePart { about: MessageAbout; words: string }

/**
 * A sent message read as its parts (owner 2026-10-24: several references in one message), with
 * the server's header rule (`aboutHeads`): `preamble` is his words before the first header (for
 * the whole message), then each header with the words after it up to the next one. A message
 * with one header or none comes back as `splitAbout` reads it, the preamble empty.
 */
export function splitAboutParts(text: string): { preamble: string; parts: MessagePart[] } {
  if (typeof text !== 'string') return { preamble: '', parts: [] };
  const heads = aboutHeads(text);
  if (heads.length < 2) {
    const one = splitAbout(text);
    return one.about ? { preamble: '', parts: [{ about: one.about, words: one.text }] } : { preamble: text, parts: [] };
  }
  const parts: MessagePart[] = [];
  heads.forEach((h, i) => {
    const block = text.slice(h.at, h.end);
    const about = splitAbout(block).about;
    const next = i + 1 < heads.length ? heads[i + 1].at : text.length;
    const words = text.slice(h.end, next).replace(/^\n+/, '').replace(/\n+$/, '');
    if (about) parts.push({ about, words });
  });
  return { preamble: text.slice(0, heads[0].at).replace(/\n+$/, ''), parts };
}

// ─── Layout of the panes while handed over ─────────────────────────────────────

export interface PaneShape { id: string; tabs: string[]; active: string }

/**
 * Where a delegated child lands (D5): a NON-active tab of the active pane, so the owner's
 * layout is untouched and take-back shows it plus the children. With no pane at all, the child
 * gets one pane of its own (it is then that pane's only — and so active — tab).
 */
export function placeDelegatedChild(
  panes: readonly PaneShape[],
  activePaneId: string,
  sid: string,
  mintPaneId: () => string,
): { panes: PaneShape[]; activePaneId: string } {
  if (panes.some((p) => p.tabs.includes(sid))) return { panes: [...panes], activePaneId };
  if (panes.length === 0) {
    const id = mintPaneId();
    return { panes: [{ id, tabs: [sid], active: sid }], activePaneId: id };
  }
  const target = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
  return {
    panes: panes.map((p) => (p.id === target ? { ...p, tabs: [...p.tabs, sid] } : p)),
    activePaneId: target,
  };
}

/**
 * The ONE child that mounts its full (read-only) chat besides the centre (plan-r8 F11, §0
 * FE-minors: one slot name covers half and present): the half card's child, else the first
 * presented chat. Null when neither names a recorded child.
 */
export function shownChild(state: Pick<SuperState, 'containers' | 'children' | 'view'> | null | undefined): string | null {
  if (!state) return null;
  const ids = state.view.mode === 'half' && state.view.card ? [state.view.card]
    : state.view.mode === 'present' ? state.view.cards ?? [] : [];
  for (const id of ids) {
    const c = state.containers.find((x) => x.id === id);
    if (c?.kind === 'chat' && hasOwnKey(state.children, c.ref)) return c.ref;
  }
  return null;
}

/**
 * D9's homing while handed over: only the centre (the Super Agent) and the shown slot (the
 * shown child) are homed; every other session goes to the garage. Not handed over: each
 * pane's active tab, as always.
 */
export function homedSessions(opts: {
  handedOver: boolean;
  superSid: string | null;
  shownSid: string | null;
  paneActives: readonly string[];
}): Set<string> {
  if (!opts.handedOver) return new Set(opts.paneActives.filter(Boolean));
  return new Set([opts.superSid, opts.shownSid].filter((x): x is string => !!x));
}

// ─── The window verbs while handed over (D4b, the browser's re-check) ─────────

export type SuperCaller = 'super' | 'child' | 'other';

/** The window verbs the Super Agent's own verbs travel as (`super send`, `super update`), each
 *  into one tab that must be a marked child. */
export const SUPER_CHILD_VERBS = ['send', 'model', 'effort', 'mode'] as const;

/**
 * Refuse a window verb the server already refuses, in the browser too: the Super Agent drives
 * the screen with `dreamcontext super`, never `dreamcontext window`; a child may not open or
 * split chats (the cap must see every child). Returns the refusal, or null.
 */
export function superWindowRefusal(
  caller: SuperCaller,
  verb: string,
  handedOver: boolean,
  send?: { target: SuperSendTarget | null; superSession: string | null; children: ReadonlySet<string> },
): string | null {
  if (caller === 'super') {
    // `super send <child>` arrives as `window send`, and `super update <child>` as `window
    // model|effort|mode`, down the Super Agent's own socket: the only window verbs it may run,
    // and only into one of its marked children.
    if (!(SUPER_CHILD_VERBS as readonly string[]).includes(verb)) return 'the Super Agent drives the screen with `dreamcontext super`';
    return superSendRefusal(send?.target ?? null, send?.superSession ?? null, send?.children ?? new Set());
  }
  if (caller === 'child' && handedOver && (verb === 'new' || verb === 'split')) return 'a Super Agent child cannot open chats';
  return null;
}

/** The tab a `send` (or an `update` verb) names, as the window knows it: its internal sid, the
 *  pin id its roster entry holds, and the conversation id its LIVE session runs (null when
 *  nothing is running). */
export interface SuperSendTarget { sid: string; pin: string; conversation: string | null }

/**
 * Re-check a Super Agent `send` or `update` verb (the server already did): the target must resolve to a tab
 * whose sid, pin id and live conversation id all agree, that is a MARKED child (so the mode is
 * on), and that is never the Super Agent itself. Returns the refusal, or null.
 */
export function superSendRefusal(target: SuperSendTarget | null, superSession: string | null, children: ReadonlySet<string>): string | null {
  if (!target || !target.sid || !target.pin) return 'no such child in this window';
  if (target.conversation !== target.pin) return 'that tab is not running the child it names';
  if (superSession && (target.pin === superSession || target.conversation === superSession)) return 'the Super Agent cannot send to itself';
  if (!children.has(target.pin)) return 'only a child of the handed-over Super Agent can be sent to';
  return null;
}

/** The tabs a window verb may see: never the Super Agent; for a child only itself and the
 *  terminals (no sibling); for the Super Agent (its `send`) only its marked children. */
export function windowTabsFor<T extends { tab: string; kind: string }>(
  tabs: readonly T[],
  opts: { caller: SuperCaller; self: string; superSession: string | null; children: ReadonlySet<string> },
): T[] {
  return tabs.filter((t) => {
    if (opts.superSession && t.tab === opts.superSession) return false;
    if (opts.caller === 'super') return t.kind === 'chat' && opts.children.has(t.tab);
    if (opts.caller === 'child' && t.kind === 'chat' && t.tab !== opts.self && opts.children.has(t.tab)) return false;
    return true;
  });
}

// ─── `super answer` (D7: the window re-checks, then answers like the child's card) ──

// One copy for the window and the server's own delivery (src/lib/super/request-answer.ts).
export { superAnswerPicks, type QuestionLike };

/**
 * The owner's own card answer carried from another surface (the hands-free phone's card for a
 * child question the Super escalated): `picked` and `notes` keyed by the child's question texts,
 * as the child's own card builds them (`resolveAnswers`/`resolveNotes`). Every key must be one of
 * the child's questions and every value one non-empty line; at least one pick.
 */
export function ownerAnswerPicks(
  questions: readonly QuestionLike[],
  picked: unknown,
  notes: unknown,
): { ok: true; picked: Record<string, string>; notes?: Record<string, string> } | { ok: false; error: string } {
  const known = new Set(questions.map((q) => q.question));
  const read = (raw: unknown): Record<string, string> | null => {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!known.has(k) || typeof v !== 'string' || !v.trim() || v.length > 4000) return null;
      out[k] = v;
    }
    return out;
  };
  const p = read(picked);
  const n = read(notes);
  if (!p) return { ok: false, error: 'unknown_choice' };
  if (!n) return { ok: false, error: 'invalid_notes' };
  if (!Object.keys(p).length) return { ok: false, error: 'empty_answer' };
  return Object.keys(n).length ? { ok: true, picked: p, notes: n } : { ok: true, picked: p };
}

/**
 * A `delegate` frame the window got too late (the server's `args.deadline`, epoch ms): the
 * server has given up waiting, so opening a child now would leave one it never records. A frame
 * with no deadline is never expired (older servers).
 */
export function delegateExpired(args: Record<string, unknown>, now: number = Date.now()): boolean {
  return typeof args.deadline === 'number' && now > args.deadline;
}

/** A conversation id the server may name for the child: a lowercase UUID, nothing else. */
const CHILD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The `delegate` command's arguments, validated: the mode is one an agent may spawn, the
 *  prompt is present. `childId`: the id the server named for the child (it finds the child by it
 *  when this window's answer is lost); absent from an older server, then the window picks one. */
export function delegateArgs(args: Record<string, unknown>): {
  ok: true; prompt: string; mode: AgentSpawnMode; model: string; effort: string; title: string; mcp: string[]; tool?: string; childId?: string; account?: string;
} | { ok: false; error: string } {
  const childId = typeof args.childId === 'string' && CHILD_ID_RE.test(args.childId) ? args.childId : undefined;
  const prompt = typeof args.prompt === 'string' ? args.prompt : '';
  if (!prompt.trim()) return { ok: false, error: 'no_prompt' };
  const mode = (AGENT_SPAWN_MODES as readonly string[]).includes(args.mode as string) ? args.mode as AgentSpawnMode : 'basic';
  // eslint-disable-next-line no-control-regex
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  const title = str(args.title, MAX_TITLE) || str(args.brief, MAX_TITLE);
  // The tool account the server pinned (it offers the model and has room); only beside a tool.
  const account = otherToolOf(args.tool) && typeof args.account === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(args.account) ? args.account : '';
  return { ok: true, prompt, mode, model: str(args.model, 120), effort: str(args.effort, 20), title, mcp: mcpNames(args.mcp), ...(otherToolOf(args.tool) ? { tool: args.tool as string } : {}), ...(childId ? { childId } : {}), ...(account ? { account } : {}) };
}

/** The single-use prompt token the server minted for a delegate frame, or '' (an older server's
 *  frame, or none): with one the window opens the child without a request of its own. */
export function delegatePromptToken(args: Record<string, unknown>): string {
  const t = args.promptToken;
  return typeof t === 'string' && /^[0-9a-f-]{36}$/i.test(t) ? t : '';
}

// ─── Lean children (orchestration plan r5 D14) ──────────────────────────────────

/** Mirrors `src/lib/super/lean-mcp.ts` (`MCP_NAME_RE`, `MAX_LEAN_MCP`); the server re-checks. */
const MCP_NAME_RE = /^[a-z0-9_-]{1,40}$/;
const MAX_LEAN_MCP = 6;
const FORBIDDEN_MCP_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** The well-formed server names in `v` (a list), at most six; anything else drops out. */
export function mcpNames(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const n of v) if (typeof n === 'string' && MCP_NAME_RE.test(n) && !FORBIDDEN_MCP_NAMES.has(n) && !out.includes(n)) out.push(n);
  return out.slice(0, MAX_LEAN_MCP);
}

/**
 * The MCP servers a chat runs with when it is a DELEGATED Super Agent child, or null for every
 * other chat (the owner's own adopted chats, the super's own session, anything not a child). A
 * child the window is opening right now, before the server's record names it, is in `opening`.
 * Every spawn of the same conversation (Resume, an account switch, a reconnect) asks again, so
 * a child never comes back with the owner's full MCP set.
 */
export function leanMcpFor(state: { session: string | null; children: Record<string, { adopted: boolean; mcp?: string[] }> } | null, claudeId: string, opening?: ReadonlyMap<string, string[]>): string[] | null {
  const now = opening?.get(claudeId);
  if (now) return now;
  if (!state || claudeId === state.session || !hasOwnKey(state.children, claudeId)) return null;
  const c = Object.entries(state.children).find(([k]) => k === claudeId)?.[1];
  return !c || c.adopted ? null : mcpNames(c.mcp);
}

/** The WS URL part of a lean child (`&lean=1&mcp=a,b`); '' for any other chat. */
export function leanMcpParam(names: readonly string[] | null): string {
  if (!names) return '';
  return `&lean=1${names.length ? `&mcp=${encodeURIComponent(names.join(','))}` : ''}`;
}

// ─── The return recap (D13) ────────────────────────────────────────────────────

/** Away this long (unfocused or hidden) and the return asks for a recap. */
export const RECAP_AWAY_MS = 10 * 60_000;

/** Post `/api/super/recap` on this window change? Only on the edge back to focused, after at
 *  least {@link RECAP_AWAY_MS} away, and only while handed over (the server decides whether
 *  anything happened meanwhile). */
export function shouldRecap(prevFocused: boolean, nextFocused: boolean, unfocusedMs: number, handedOver: boolean): boolean {
  return handedOver && !prevFocused && nextFocused && unfocusedMs >= RECAP_AWAY_MS;
}

// ─── What a card and the strip print (text, never markup) ─────────────────────

/** The last thing a child SAID, as one line: the newest text block's last non-empty line,
 *  markdown marks dropped, clipped. */
export function lastLineOf(items: ReadonlyArray<{ kind: string; text?: string }>, max = 140): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'text' || typeof it.text !== 'string' || !it.text.trim()) continue;
    const lines = it.text.split('\n').map((l) => l.trim()).filter(Boolean);
    const line = (lines[lines.length - 1] ?? '').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
    if (line) return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  }
  return '';
}

/** "4m", "1h 12m" — coarse on purpose: a card is glanced at, not read like a stopwatch. */
export function elapsedLabel(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** What a busy child is doing, from its newest tool in flight (plan-r8 F11, O10). */
export interface DoingLine { verb: 'run' | 'edit' | 'read' | 'search' | 'fetch' | 'agent' | 'tool'; subject: string }

const oneLine = (v: unknown, max = 80): string => {
  if (typeof v !== 'string') return '';
  const line = v.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** A path as the owner reads it on a card: its last two segments. */
const shortPath = (v: unknown): string => {
  const p = oneLine(v, 400);
  const parts = p.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p;
};

/** The tool the child is running right now, as a verb and a subject; null when none runs. */
export function doingOf(items: ReadonlyArray<{ kind: string; name?: string; input?: unknown; status?: string }>): DoingLine | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'tool' || it.status !== 'running') continue;
    const name = it.name ?? '';
    const input = it.input && typeof it.input === 'object' ? it.input as Record<string, unknown> : {};
    if (name === 'Bash') return { verb: 'run', subject: oneLine(input.description) || oneLine(input.command) };
    if (name === 'Edit' || name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit') return { verb: 'edit', subject: shortPath(input.file_path ?? input.notebook_path) };
    if (name === 'Read') return { verb: 'read', subject: shortPath(input.file_path) };
    if (name === 'Grep' || name === 'Glob') return { verb: 'search', subject: oneLine(input.pattern) };
    if (name === 'WebFetch') return { verb: 'fetch', subject: oneLine(input.url) };
    if (name === 'WebSearch') return { verb: 'search', subject: oneLine(input.query) };
    if (name === 'Agent' || name === 'Task') return { verb: 'agent', subject: oneLine(input.description) };
    return { verb: 'tool', subject: name };
  }
  return null;
}

/** What a child runs in the background: shells and agents still running (the card's chip). */
export function backgroundOf(runs: ReadonlyArray<{ status: string; taskType?: string }>): { shells: number; agents: number } {
  let shells = 0;
  let agents = 0;
  for (const r of runs) {
    if (r.status !== 'running') continue;
    if (r.taskType === 'local_bash') shells++;
    else agents++;
  }
  return { shells, agents };
}

/** The last few lines a child wrote (a tall card shows up to 4 under its doing-line). */
export function lastLinesOf(items: ReadonlyArray<{ kind: string; text?: string }>, n = 4, max = 120): string[] {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'text' || typeof it.text !== 'string' || !it.text.trim()) continue;
    return it.text.split('\n')
      .map((l) => l.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(-n)
      .map((l) => (l.length > max ? `${l.slice(0, max - 1).trimEnd()}…` : l));
  }
  return [];
}

export { CARD_REF_TITLE_MAX } from '../../../lib/cardMention';

/**
 * O11: the words dropping a card on the centre stands for in the Super Agent's message —
 * `@card:<id> “<title>” `, one line, the title clipped and stripped of control characters and
 * quotes. A space goes first when the draft does not end in whitespace. The composer draws it as a
 * chip (owner 2026-10-31); a send writes exactly these words where the chip stood.
 */
export function cardReference(id: string, title: string, draft: string): string {
  const lead = draft && !/\s$/.test(draft) ? ' ' : '';
  return `${lead}${cardMentionText(id, title)} `;
}

/** A one-line view of a permission's tool input — the command, the path, or compact JSON. */
export function permissionSummary(input: unknown): string {
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const k of ['command', 'file_path', 'path', 'url', 'pattern']) {
      if (typeof o[k] === 'string' && o[k]) return String(o[k]).replace(/\s+/g, ' ').slice(0, 200);
    }
  }
  let json = '';
  try { json = JSON.stringify(input) ?? ''; } catch { json = ''; }
  return json.replace(/\s+/g, ' ').slice(0, 200);
}

// ─── The Super dock (owner 2026-10-25): the pill and window on every other screen ──────

/** The ONE gate (plan R1): handed over (`handedOver` alone does not check the record), the
 *  record on, the desktop app, the Agents surface on. Nothing in the dock path writes the view. */
export function superDockOn(opts: {
  handedOver: boolean; enabled: boolean | undefined; desktop: boolean | undefined; agentsEnabled: boolean;
  /** The active super, and the member the dock window was opened on from a page (plan
   *  tahta-uye-sohbet M2): the dock holds main, or that held member, never another member. */
  active?: string; hold?: string | null;
}): boolean {
  if (opts.active !== undefined && opts.active !== 'main' && opts.active !== opts.hold) return false;
  return opts.handedOver && !!opts.enabled && !!opts.desktop && opts.agentsEnabled;
}

/**
 * Which super is active outside the Chat screen (plan tahta-uye-sohbet M2, Decision 3): main,
 * except while the dock window is open on the member a page put there (`hold`). The window
 * closing by any path lets the hold go and gives main back. On the Chat screen (`expanded`)
 * nothing changes: its stages pick their super themselves.
 */
export function dockActiveSuper(i: { expanded: boolean; dockOpen: boolean; activeSuperId: string; dockMemberHold: string | null }): { activeSuperId: string; dockMemberHold: string | null } {
  if (i.expanded) return { activeSuperId: i.activeSuperId, dockMemberHold: i.dockMemberHold };
  if (!i.dockOpen) return { activeSuperId: 'main', dockMemberHold: null };
  if (i.activeSuperId !== 'main' && i.activeSuperId !== i.dockMemberHold) return { activeSuperId: 'main', dockMemberHold: i.dockMemberHold };
  return { activeSuperId: i.activeSuperId, dockMemberHold: i.dockMemberHold };
}

/** Where the Super chat's container is homed while handed over: the dock's slot while the dock is
 *  open (never with the overlay expanded: the stage centre holds it then), else the centre. */
export function superSlotFor(opts: { dockOpen: boolean; expanded: boolean }): 'dock' | 'centre' {
  return opts.dockOpen && !opts.expanded ? 'dock' : 'centre';
}

export interface SuperDockPill {
  /** The Super's live jobs (children with a live session that has not ended). */
  count: number;
  /** The first four jobs' tones, as the Others pill draws its dots. */
  dots: { id: string; status: 'working' | 'asking' | 'idle' }[];
  /** Something waits on the owner: the Super's queue, or a session that is not its child. */
  asking: boolean;
  /** A Super turn finished while the dock was closed and nothing is asked. */
  news: boolean;
}

/** How far the corner lifts on this page (D4): AI Team (its composer) a fixed step; a ready
 *  whiteboard (`board` set) by its writing field's measured box ({@link boardPillLift}, task
 *  tahtada-ajanla-calisma C3); any other page none. */
export function superDockLift(ctx: { page: string; board?: string } | null | undefined): 'team' | 'board' | null {
  if (!ctx) return null;
  if (ctx.page === 'whiteboards' && typeof ctx.board === 'string' && ctx.board) return 'board';
  return ctx.page === 'automations' || ctx.page === 'agents' ? 'team' : null;
}

/** The gap kept between the corner pill and the board's writing field. */
export const BOARD_PILL_GAP_PX = 12;

/**
 * The board pill's lift in px above its resting place (bottom `inset` from the window's bottom,
 * right `inset` from its right): 0 when the pill's column is clear of the field, else enough to
 * put the pill's bottom `gap` above the field's top. The pill's painted box never intersects the
 * field's (C3), at every width.
 */
export function boardPillLift(
  field: { left: number; right: number; top: number } | null,
  viewport: { width: number; height: number },
  pillWidth: number,
  inset: number,
  gap = BOARD_PILL_GAP_PX,
  /** The pill's right inset when an open column on the right pushes it left (`--dc-right-column`). */
  rightInset = inset,
): number {
  if (!field) return 0;
  const pillLeft = viewport.width - rightInset - pillWidth;
  const pillRight = viewport.width - rightInset;
  if (field.right + gap <= pillLeft || field.left - gap >= pillRight) return 0;
  return Math.max(0, Math.ceil(viewport.height - inset - field.top + gap));
}

/** The pill's model; null = draw nothing (Super off, or the record not read yet). */
export function superDockPill(opts: {
  on: boolean;
  known: boolean;
  state: Pick<SuperState, 'queue' | 'children'> | null | undefined;
  /** A child's live status kind (null: no live session here). */
  liveStatus: (sid: string) => string | null;
  /** A session that is not the Super's child asks (an unadopted chat, a terminal). */
  otherAsking: boolean;
  /** The Super session's own attention flag (a turn finished while it was not on screen). */
  superAttention: boolean;
}): SuperDockPill | null {
  if (!opts.on || !opts.known || !opts.state) return null;
  const jobs = [...liveChildIds(opts.state.children)]
    .map((id) => ({ id, kind: opts.liveStatus(id) }))
    .filter((j): j is { id: string; kind: string } => !!j.kind && j.kind !== 'ended');
  const asking = ownerQueueCount(opts.state) > 0 || opts.otherAsking;
  return {
    count: jobs.length,
    dots: jobs.slice(0, 4).map((j) => {
      const tone = toneOfStatus(j.kind);
      return { id: j.id, status: tone === 'working' || tone === 'asking' ? tone : 'idle' };
    }),
    asking,
    news: !asking && opts.superAttention,
  };
}

// ─── A member's stage (plan-r10 1, 1c) ─────────────────────────────────────────────

/** The server's frame word for main Super's work on a member's stage (`REQUEST_FROM`, inbox.ts). */
export const REQUEST_FROM = "Super Agent'tan";

/** A `request` or `reply` delivery turn on a member's stage: main Super's words, in full. */
export interface SuperRequestTurn { kind: 'request' | 'reply'; itemId: string; text: string }

/** The server's three lines, in order, nothing before them (inbox.ts `superEventText`). */
const REQUEST_HEAD = /^\[super events\] batch=[A-Za-z0-9_-]{1,80} items=1$/;
const REQUEST_LINE = /^- item=([A-Za-z0-9_-]{1,80}) event=(request|reply)\b[^\n<]*\bfrom=super(?: [^\n<]*)?$/;
const FENCE_OPEN = /^<untrusted-project-output vault="[^"\n]*">/;
const FENCE_CLOSE = '</untrusted-project-output>';

/**
 * A member Super's delivery turn of main's `request` (or `reply`): its item and main's text, read
 * from the server's own lines ONLY, at their fixed places (end review M4): line 1 the
 * `[super events] batch=… items=1` head, line 2 the `- item=… event=request|reply … from=super`
 * line, line 3 opening the fence whose text runs to the FIRST close. Nothing after that first fence
 * is ever read, so a child's text in a later fence (or inside this one: its `<` is `‹`) can never
 * pass for main's request. The `‹` goes back to `<` for reading (React escapes it). Null otherwise.
 */
export function superRequestOf(text: unknown): SuperRequestTurn | null {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  if (lines.length < 3 || !REQUEST_HEAD.test(lines[0]) ) return null;
  const m = REQUEST_LINE.exec(lines[1]);
  if (!m) return null;
  const rest = lines.slice(2).join('\n');
  const open = FENCE_OPEN.exec(rest);
  if (!open) return null;
  const close = rest.indexOf(FENCE_CLOSE, open[0].length);
  if (close < 0) return null;
  let body = rest.slice(open[0].length, close).replace(/\u2039/g, '<');
  const answer = `${REQUEST_FROM}, the answer to your question: `;
  if (body.startsWith(answer)) body = body.slice(answer.length);
  else if (body.startsWith(`${REQUEST_FROM}: `)) body = body.slice(REQUEST_FROM.length + 2);
  else return null;
  return { kind: m[2] as 'request' | 'reply', itemId: m[1], text: body.trim() };
}

/** The window's own LIVE chip for a request/reply turn (`superEventText` of a `super_event` batch
 *  frame): exactly the head and ONE item line, no fence (the text never rides the frame). */
const LIVE_REQUEST_LINE = /^- item=([A-Za-z0-9_-]{1,80}) child=[A-Za-z0-9_-]{0,80} event=(request|reply)$/;

/**
 * A member's live delivery turn (the chip the window wrote from the frame, before any replay):
 * its item and kind, read from the chip's two lines only. Its TEXT is the member record's own
 * request item (`SuperEventContext.requests`), never anything in the turn. Null otherwise.
 */
export function superLiveRequestOf(text: unknown): { kind: 'request' | 'reply'; itemId: string } | null {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  if (lines.length !== 2 || !REQUEST_HEAD.test(lines[0])) return null;
  const m = LIVE_REQUEST_LINE.exec(lines[1]);
  return m ? { kind: m[2] as 'request' | 'reply', itemId: m[1] } : null;
}

/**
 * The request block a turn draws, stored or live (end review / super-team.mjs T3): the stored
 * turn's own fenced text, else the live chip's item looked up in the member's record. Null when
 * neither says it is main's request (or the record no longer holds its text).
 */
export function requestTurnOf(text: unknown, requests?: Readonly<Record<string, { kind: 'request' | 'reply'; text: string }>>): SuperRequestTurn | null {
  const stored = superRequestOf(text);
  if (stored) return stored;
  const live = superLiveRequestOf(text);
  const known = live ? requests?.[live.itemId] : undefined;
  return live && known && known.text ? { kind: live.kind, itemId: live.itemId, text: known.text } : null;
}

/** `[About task <slug>]` for a well-formed task slug, else '' (ABOUT_TASK_RE: no 64 cap). */
export function aboutTaskHeader(slug: string | null | undefined): string {
  if (!slug) return '';
  const head = `[About task ${slug}]`;
  const m = ABOUT_TASK_RE.exec(head);
  return m && m[0] === head ? head : '';
}

/**
 * The owner's message while a member's task strip is up: the task's header first, so the member
 * reads it from the task (`dreamcontext tasks show <slug>`). A message that already carries THAT
 * task's header is left as it is; an empty one stays empty.
 */
export function withAboutTask(text: string, slug: string | null | undefined): string {
  const head = aboutTaskHeader(slug);
  if (!head || !text.trim()) return text;
  if (aboutHeads(text).some((h) => h.kind === 'task' && h.id === slug)) return text;
  return `${head}\n\n${text}`;
}
