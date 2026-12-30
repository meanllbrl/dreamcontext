import { msgRef } from '../../../lib/superTypes';
import { eventTells, groupSuperEventTurns, superEventOf } from './superHandover';

/**
 * WHAT IS UNREAD in the Super Agent's chat (owner 2026-10-30, draft A): the pure half.
 * `useSuperUnread` holds the DOM, the timer and the wire; every rule lives here so it is tested
 * without a browser. The record itself is the server's (src/lib/super/read-marks.ts).
 *
 * A UNIT is one thing the owner can miss: a finished prose block of the Super Agent, an event
 * line standing for a turn folded behind it, or an open question card. The owner's own messages
 * are never one.
 */

export interface ReadMark { key: string; ts: number }
/** `seenAt` (2026-12-11): the chat's ONE read line, shared by every device. He saw the bottom of
 *  the chat (here, on the phone, on the Mac) or wrote in it at that time: everything older is read.
 *  The phone list's count reads the same line on the server (`unseenReplies`). */
export interface ReadMarks { since: number; read: readonly ReadMark[]; seenAt?: number }

export interface UnreadUnit {
  key: string;
  /** The message's own time; 0 = unknown. */
  ts: number;
  /** The row's `data-item-id`; a question card has none. */
  itemId: string | null;
  /** The card's `data-item`. */
  question: string | null;
}

/** Enough of a chat item for the rules here. */
export interface UnreadItem {
  kind: string;
  id: string;
  text?: string;
  ts?: number;
  done?: boolean;
  stageMedia?: unknown;
  name?: string;
  input?: unknown;
}

/** Event turns that are bookkeeping unless the Super Agent actually said something in them. */
const QUIET_EVENTS: ReadonlySet<string> = new Set(['handover', 'fresh']);
/** The same, told by the prompt itself: the server re-sending a turn the Super owes a reply. It
 *  tells the owner nothing, and its replay is drawn as an event line its live copy never was, so
 *  it came back unread after every reload (and, with the follow, the reload landed on it). */
const QUIET_PREFIXES: ReadonlySet<string> = new Set(['[super owed]']);

/** The same words on another render path (live stream or replay, a reply mark's comment head
 *  or not) must give the same key, or a message read yesterday comes back unread. */
export function wordsKey(text: string): string {
  return msgRef(text.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' '));
}

/** Finished items do not change, and the list is walked on every token of a live turn. */
const keys = new WeakMap<object, string>();
function keyOf(it: UnreadItem): string {
  let k = keys.get(it);
  if (k === undefined) { k = wordsKey(it.text ?? ''); keys.set(it, k); }
  return k;
}

/** An injected turn's live chip and its stored prompt are different words for one event, so its
 *  key is what the event IS: its batch id when it has one (a batch's item lines differ between the
 *  two), else its kind and children. `prose` is the finished blocks folded behind it, so a reply
 *  landing after the line was read flags the line again. */
function eventKey(g: { kind: string; batch: string | null; items: ReadonlyArray<{ child: string }> }, prose: number): string {
  const what = g.batch ? `b|${g.batch}` : [g.kind, ...g.items.map((i) => i.child)].join('|');
  return `e:${msgRef(what)}.${prose}`;
}

/** Every unit in the conversation, oldest first. `fold` is on when the pane folds event turns. */
export function unreadUnits(
  items: readonly UnreadItem[],
  opts: {
    fold: boolean;
    ownerBatches: readonly string[];
    openQuestions: ReadonlyArray<{ id: string; createdAt: number }>;
    /** A member Super's turns for main Super (plan-r10 1, `mainBatches`): main-handed work is never
     *  the owner's to read, so nothing under such a batch (its event line, its prose) is a unit. */
    mainBatches?: readonly string[];
    /** Where a new conversation opens after a handoff (groupSuperEventTurns `breaks`). */
    breaks?: ReadonlySet<string>;
    /** The event turns whose verdict raised his count on the server (notice.ts, okunmadi-sayisi
     *  C4/D7). Given: an event turn is a unit only when its batch is here, nothing under a silent
     *  one is, and a turn's prose is ONE unit (its last block), as the server counts one reply per
     *  turn. Absent (an older server, a phone mirror): every event turn and every block, as before. */
    countBatches?: readonly string[];
  },
): UnreadUnit[] {
  const folded = new Set<string>();
  const anchors = new Map<string, string>();
  /** Items under a main batch: the event turn itself and every item up to the next user item. */
  const forMain = new Set<string>();
  if (opts.countBatches) return countedUnits(items, { ...opts, countBatches: opts.countBatches });
  if (opts.mainBatches?.length) {
    const main = new Set(opts.mainBatches);
    const { groups } = groupSuperEventTurns(items, { ownerBatches: opts.ownerBatches, expanded: new Set(), whole: new Set(items.map((it) => it.id)), breaks: opts.breaks });
    let open: string | null = null;
    for (const it of items) {
      const g = groups.get(it.id);
      if (g) { open = g.batch !== null && main.has(g.batch) ? g.anchor : null; if (open) forMain.add(it.id); continue; }
      if (it.kind === 'user' || opts.breaks?.has(it.id)) open = null;
      if (open) forMain.add(it.id);
    }
  }
  if (opts.fold) {
    const { groups } = groupSuperEventTurns(items, { ownerBatches: opts.ownerBatches, mainBatches: opts.mainBatches, expanded: new Set(), breaks: opts.breaks });
    const textIds = new Set(items.filter((it) => it.kind === 'text' && it.done && it.text?.trim()).map((it) => it.id));
    const textOf = new Map(items.map((it) => [it.id, it.text ?? '']));
    for (const g of groups.values()) {
      for (const id of g.folded) folded.add(id);
      // No line is drawn for it, so there is nothing there to read.
      if (!eventTells(g)) continue;
      // A batch he was asked in is drawn full: its prose rows speak for it.
      const prose = g.folded.filter((id) => textIds.has(id)).length;
      const quiet = QUIET_EVENTS.has(g.kind) || QUIET_PREFIXES.has(superEventOf(textOf.get(g.anchor) ?? '')?.prefix ?? '');
      if (!g.full && (!quiet || prose > 0)) anchors.set(g.anchor, eventKey(g, prose));
    }
  }
  const units: UnreadUnit[] = [];
  // Before the first user item the replay's tail may have cut a turn in half: prose whose event
  // line is gone would read as a new, unmarked message.
  let opened = false;
  for (const it of items) {
    if (it.kind === 'user') opened = true;
    if (!opened || forMain.has(it.id)) continue;
    const ts = it.ts ?? 0;
    const anchor = anchors.get(it.id);
    if (anchor) units.push({ key: anchor, ts, itemId: it.id, question: null });
    else if (it.kind === 'text' && it.done && it.text?.trim() && !folded.has(it.id)) units.push({ key: `t:${keyOf(it)}`, ts, itemId: it.id, question: null });
  }
  for (const q of opts.openQuestions) units.push({ key: `q:${q.id}`, ts: q.createdAt, itemId: null, question: q.id });
  return units.sort((a, b) => a.ts - b.ts);
}

/**
 * The units under the server's verdict (okunmadi-sayisi C4, D7): ONE unit per turn that raised his
 * count, as the server counts it. A turn he opened (his message) is its last finished prose block.
 * A server-opened turn (an event, an owed answer) is a unit only when its batch is in
 * `countBatches`: on its event line when the pane folds (the line it is folded under, when a
 * repeat folded it into an earlier one), else its last prose block. Nothing under a silent or a
 * main-work turn is a unit. Open questions are units as always.
 */
function countedUnits(
  items: readonly UnreadItem[],
  opts: { fold: boolean; ownerBatches: readonly string[]; openQuestions: ReadonlyArray<{ id: string; createdAt: number }>; mainBatches?: readonly string[]; breaks?: ReadonlySet<string>; countBatches: readonly string[] },
): UnreadUnit[] {
  const counting = new Set(opts.countBatches);
  const main = new Set(opts.mainBatches ?? []);
  // Every server turn on its own (nothing folded), to know where each one starts.
  const { groups: turns } = groupSuperEventTurns(items, { ownerBatches: opts.ownerBatches, expanded: new Set(), whole: new Set(items.map((it) => it.id)), breaks: opts.breaks });
  // The line each item is drawn under when the pane folds (a repeat folds into an earlier line).
  const lineOf = new Map<string, { anchor: string; full: boolean; drawn: boolean }>();
  if (opts.fold) {
    const { groups } = groupSuperEventTurns(items, { ownerBatches: opts.ownerBatches, mainBatches: opts.mainBatches, expanded: new Set(), breaks: opts.breaks });
    for (const g of groups.values()) for (const id of [g.anchor, ...g.folded]) lineOf.set(id, { anchor: g.anchor, full: g.full, drawn: eventTells(g) });
  }
  const units: UnreadUnit[] = [];
  let opened = false;
  /** The running turn: does it count, and where its prose unit sits in `units` (-1 = none yet). */
  let counts = false;
  let prose = -1;
  let undrawn = false;
  for (const it of items) {
    const turn = turns.get(it.id);
    if (turn) {
      opened = true;
      counts = turn.batch !== null && counting.has(turn.batch) && !main.has(turn.batch);
      prose = -1;
      const line = lineOf.get(it.id);
      // No line for a turn that tells nothing: what he can read of it is the prose drawn in place.
      undrawn = !!line && !line.full && !line.drawn;
      if (counts && line && !line.full && line.drawn) {
        // Drawn as a line: the line is the unit, its prose stays behind it.
        units.push({ key: `e:${msgRef(`b|${turn.batch}`)}`, ts: it.ts ?? 0, itemId: line.anchor, question: null });
        counts = false;
      }
      continue;
    }
    if (it.kind === 'user') { opened = true; counts = true; prose = -1; undrawn = false; continue; }
    if (opts.breaks?.has(it.id)) { counts = false; prose = -1; }
    if (!opened || !counts) continue;
    if (it.kind !== 'text' || !it.done || !it.text?.trim() || (undrawn && lineOf.has(it.id))) continue;
    const unit: UnreadUnit = { key: `t:${keyOf(it)}`, ts: it.ts ?? 0, itemId: it.id, question: null };
    if (prose >= 0) units[prose] = unit;
    else { units.push(unit); prose = units.length - 1; }
  }
  for (const q of opts.openQuestions) units.push({ key: `q:${q.id}`, ts: q.createdAt, itemId: null, question: q.id });
  return units.sort((a, b) => a.ts - b.ts);
}

/**
 * What a Super's row counts outside its pane (owner 2026-11-15, main and member alike): the unread
 * messages NEWER than the newest one he has read. A stage is read up to where he last read it, as
 * Telegram counts a chat: an older message he never scrolled up to stays unread inside the pane
 * (its "Okunmamış" line, the jump), but no longer holds the row's number. It did: the main pane
 * stays mounted, it lands on the first unread once per mount, so a click on the row opened the
 * stage at its bottom and an old count (a 7 from messages half an hour old) never went.
 * Nothing read yet: every unread counts.
 */
export function unreadSinceRead(units: readonly UnreadUnit[], unread: readonly UnreadUnit[]): UnreadUnit[] {
  const open = new Set(unread.map((u) => `${u.key}|${u.ts}`));
  let newestRead = -1;
  for (let i = units.length - 1; i >= 0; i--) {
    if (!open.has(`${units[i].key}|${units[i].ts}`)) { newestRead = i; break; }
  }
  const after = new Set(units.slice(newestRead + 1).map((u) => `${u.key}|${u.ts}`));
  return unread.filter((u) => after.has(`${u.key}|${u.ts}`));
}

/**
 * A thread filter ended (ajanda-filtre C4.3, D8): which units he saw inside it are read now. The
 * count is "unread after the newest read", so reading a seen unit that lies AFTER an unread one
 * he did not see would drop that one from the count: only seen units before the first unseen
 * counted unread are read; the rest wait for the full chat's own reading. Pure.
 */
export function readsAfterFilter(units: readonly UnreadUnit[], unread: readonly UnreadUnit[], saw: readonly UnreadUnit[]): UnreadUnit[] {
  const id = (u: UnreadUnit) => `${u.key}|${u.ts}`;
  const sawIds = new Set(saw.map(id));
  const still = new Set(unread.map(id));
  const pos = new Map(units.map((u, i) => [id(u), i] as const));
  const held = unreadSinceRead(units, unread).filter((u) => !sawIds.has(id(u)));
  const floor = held.length ? Math.min(...held.map((u) => pos.get(id(u)) ?? Infinity)) : Infinity;
  return saw.filter((u) => still.has(id(u)) && (pos.get(id(u)) ?? Infinity) < floor);
}

/**
 * A member's stage is read when its NEWEST message is (plan r4 D7): what tells the server `seen`.
 * The same rule as the row's count above: read means nothing unread past the newest read message.
 */
export function newestRead(units: readonly UnreadUnit[], unread: readonly UnreadUnit[]): boolean {
  return unreadSinceRead(units, unread).length === 0;
}

/** A mark covers its message at about its time: a replay dates a block by when it was written, the
 *  live stream by when it began. The same words further apart are another message; a position in
 *  the list could not say so, the replay keeps only the newest items. */
export const SAME_MESSAGE_MS = 3 * 60_000;

/** What is still unread. Null marks (not loaded yet) flag nothing: no flash of false dots. A
 *  unit with no time cannot be placed against the record, so it is never flagged. */
export function unreadOf(units: readonly UnreadUnit[], marks: ReadMarks | null, ownerAt = 0): UnreadUnit[] {
  if (!marks) return [];
  const floor = readFloor(marks, ownerAt);
  const times = new Map<string, number[]>();
  for (const m of marks.read) {
    const held = times.get(m.key);
    if (held) held.push(m.ts); else times.set(m.key, [m.ts]);
  }
  return units.filter((u) => {
    if (u.ts <= floor) return false;
    return !times.get(u.key)?.some((t) => Math.abs(u.ts - t) <= SAME_MESSAGE_MS);
  });
}

/**
 * Which unit leads: one with no row yet is above the window (a question card can be drawn at the
 * chat's tail however old it is, so time order alone is not the page's order), else the topmost.
 * `tops[i]` is the unit's row top, null with no row. -1: no unit.
 */
export function leadIndex(tops: ReadonlyArray<number | null>): number {
  let best = -1;
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i];
    if (top === null) return i;
    if (best < 0 || top < (tops[best] as number)) best = i;
  }
  return best;
}

/**
 * The "Unread" line does not follow the reading. It holds its row while that row is on screen, so
 * nothing moves under the reader's eyes; off screen it goes to the current lead; and a message
 * landing at the bottom of a pinned view, being read as it arrives, draws no line at all.
 */
export function chooseLine(s: { held: boolean; heldInView: boolean; heldIsLead: boolean; lead: boolean; leadInView: boolean; pinned: boolean }): 'held' | 'lead' | 'none' {
  if (s.held && (s.heldInView || s.heldIsLead)) return 'held';
  if (!s.lead || (s.pinned && s.leadInView)) return 'none';
  return 'lead';
}

/** The first PROSE or event row mounted. A question card proves nothing about the window: it
 *  sits in the always-mounted tail, with unmounted rows newer than it. */
export function firstMountedRow(units: readonly Pick<UnreadUnit, 'itemId'>[], mounted: readonly boolean[]): number {
  return units.findIndex((u, i) => mounted[i] && u.itemId);
}

/**
 * The chat's read line (2026-12-11, owner: "Selam 21:37" he had long answered sat under the
 * Unread line): the record's start, the newest time he saw the chat's bottom on any device
 * (`seenAt`), and his own newest message here (`ownerAt`: writing is reading what came before).
 * A message at or before it is read whatever the per-message marks say.
 */
export function readFloor(marks: Pick<ReadMarks, 'since' | 'seenAt'>, ownerAt = 0): number {
  return Math.max(marks.since, marks.seenAt ?? 0, ownerAt);
}

/**
 * How long the chat's bottom must stay on screen before everything up to it is read (owner
 * 2026-12-13: "Ben mesaj attıysam ve en aşağıya bir kere kaydıysam öncekilerin hepsini
 * okumuşumdur"; he had sent a message, was at the bottom, left, and came back to an old Unread
 * line far above). `arrived`: the view reached the bottom by a scroll (his finger, the jump
 * button, his own send landing): read at once. Waiting the dwell there lost the read whenever he
 * left within a second of getting to the bottom, and the next opening landed on the first of
 * everything he had just scrolled past. `resting`: the bottom is simply still on screen when
 * something else changed (a message arrived, the window came back): the dwell, as for a message.
 */
export function bottomReadDelay(how: 'arrived' | 'resting'): number {
  return how === 'arrived' ? 0 : DWELL_MS;
}

/**
 * His own message just sent in this pane moves the chat's ONE read line on the server too, not
 * only this pane's: writing is reading what came before, on every device and after a reload.
 * Never for the message found when the pane opened (`before` 0 = nothing known yet): moving the
 * line to now for an old message would read the replies that came after it.
 */
export function ownSendMovesLine(before: number, now: number): boolean {
  return before > 0 && now > before;
}

/** The openings of every user turn the server or the app writes by itself (a limit-reset
 *  continue, a restart note, an interrupt, a run report, a card receipt). MIRRORED from the
 *  server's `isServerContinuationText` (src/lib/usage-readers.ts), pinned by
 *  tests/unit/chat-row-state.test.ts: nobody typed these, so they read nothing. */
export const SERVER_WRITTEN_OPENINGS = [
  '[Request interrupted', '[ran in chat]', '[delegated-session event]', 'The previous turn ', 'Your previous turn was stopped',
  'The "Go to development" hand-off', '[dreamcontext server] ',
  'The usage limit that stopped this chat has reset.', '[dreamcontext] The app was restarted while you were', '[server] ',
  '[dreamcontext] Your session ended while your background work', '[dreamcontext] The app closed your session to free memory',
  '[secret submitted', 'Checklist: ', 'MCP connected: ', 'MCP skipped: ', 'Stop hook feedback:', '[super answer]', '[super owed]',
  '[super recap]', '[super handover]', '[super fresh]', '<dreamcontext-card-feedback>', '<super-undelivered>',
  // A rotated pane's fresh session (context-watch.ts `handoffContinuePrompt`): an order to the agent.
  'Handoff: ',
] as const;

/** A user turn nobody typed (a super event or a server-written turn). */
export function serverWrote(text: string): boolean {
  const words = text.trimStart();
  return !!superEventOf(words) || SERVER_WRITTEN_OPENINGS.some((p) => words.startsWith(p));
}

/** Did the turn that just ended start with a prompt the owner typed? Its opening is the newest
 *  user item; a server-written one, or none, is not his (okunmadi-sayisi C10). */
export function turnAnswersOwner(items: ReadonlyArray<{ kind: string; text?: string; superEvent?: unknown; serverPrompt?: unknown }>): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'user') continue;
    return !it.superEvent && !it.serverPrompt && !serverWrote(it.text ?? '');
  }
  return false;
}

/**
 * How the chat draws a user turn the server or the app wrote by itself, other than a `[super …]`
 * event (its own chip, ChatPane) and a card answer (its receipt): `fresh`, the handoff of a rotated
 * pane, is one quiet "New session" line; every other one is drawn as nothing. Null: a turn someone
 * typed, drawn as his bubble. Owner 2026-12-12 (phone screenshot): the handoff prompt, English and
 * meant for the agent, sat at the top of his Super chat as if he had written it. The agent still
 * receives every one of these; only the drawing changes.
 */
export function injectedTurnOf(text: string): 'fresh' | 'hidden' | null {
  const words = text.trimStart();
  if (superEventOf(words) || words.startsWith('[super answer]')) return null;
  if (!SERVER_WRITTEN_OPENINGS.some((p) => words.startsWith(p))) return null;
  return words.startsWith('Handoff: ') ? 'fresh' : 'hidden';
}

/** When the owner last wrote in the chat: his newest own message (never a turn nobody typed). */
export function ownerWroteAt(items: readonly UnreadItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'user' || !(typeof it.ts === 'number' && it.ts > 0)) continue;
    if (serverWrote(it.text ?? '')) continue;
    return it.ts;
  }
  return 0;
}

/** Add-only, like the server's merge, so a slow answer cannot bring a dot back. */
export function withRead(marks: ReadMarks, read: readonly ReadMark[]): ReadMarks {
  return { ...marks, read: [...marks.read, ...read] };
}

export function mergeMarks(a: ReadMarks, b: ReadMarks): ReadMarks {
  const byId = new Map([...a.read, ...b.read].map((m) => [`${m.key}|${m.ts}`, m]));
  const seenAt = Math.max(a.seenAt ?? -1, b.seenAt ?? -1);
  return { since: Math.max(a.since, b.since), read: [...byId.values()], ...(seenAt >= 0 ? { seenAt } : {}) };
}

/** A body of the marks or null, read off the wire. */
export function readMarksOf(raw: unknown): ReadMarks | null {
  const o = raw as Partial<ReadMarks> | null;
  if (!o || typeof o !== 'object' || typeof o.since !== 'number' || !Array.isArray(o.read)) return null;
  const seenAt = typeof o.seenAt === 'number' && Number.isFinite(o.seenAt) && o.seenAt >= 0 ? o.seenAt : null;
  return { since: o.since, read: o.read.filter((m) => m && typeof m.key === 'string' && typeof m.ts === 'number'), ...(seenAt !== null ? { seenAt } : {}) };
}

// ─── The jump ────────────────────────────────────────────────────────────────────

export const GLIDE_MS = 260;
/** The longest stretch a jump animates. A long way is covered at once and only the last of it
 *  glides: animating thousands of pixels of mounted rows is what stuttered. */
export const GLIDE_REACH = 480;

export function glideFrom(from: number, to: number, reach = GLIDE_REACH): number {
  return Math.abs(to - from) <= reach ? from : to - Math.sign(to - from) * reach;
}

export function glideEase(t: number): number {
  return 1 - (1 - t) ** 3;
}

// ─── Seen: the reading rule ──────────────────────────────────────────────────────

/** ~1 second on screen, mostly visible. */
export const DWELL_MS = 1000;
export const MOSTLY_VISIBLE = 0.6;

export interface Span { top: number; bottom: number }

/** Mostly visible: most of the row is in view, or a row taller than the view fills most of it. */
export function mostlyVisible(row: Span, view: Span): boolean {
  const height = row.bottom - row.top;
  const inView = Math.min(row.bottom, view.bottom) - Math.max(row.top, view.top);
  if (height <= 0 || inView <= 0) return false;
  return inView / height >= MOSTLY_VISIBLE || inView / (view.bottom - view.top) >= MOSTLY_VISIBLE;
}

/** Above the view, below it, or in it. */
export function sideOf(row: Span, view: Span): 'above' | 'below' | 'in' {
  if (row.bottom <= view.top) return 'above';
  if (row.top >= view.bottom) return 'below';
  return 'in';
}

/** A tab or window in the back reads nothing, nor does a pane something else covers. */
export function ownerCanRead(s: { docVisible: boolean; focused: boolean; paneShown: boolean }): boolean {
  return s.docVisible && s.focused && s.paneShown;
}

/**
 * One tick of the clock: `started` holds when each unit came into view. A unit leaving the view
 * loses its time, so scrolling past does not add up to a read.
 */
export function advanceDwell(
  started: ReadonlyMap<string, number>,
  visible: readonly string[],
  now: number,
): { started: Map<string, number>; seen: string[] } {
  const next = new Map<string, number>();
  const seen: string[] = [];
  for (const key of visible) {
    const from = started.get(key) ?? now;
    if (now - from >= DWELL_MS) seen.push(key);
    else next.set(key, from);
  }
  return { started: next, seen };
}

// ─── Where a message's START stands to the view (owner 2026-11-12) ───

/** A row's first line counts as on screen this close to the view's top edge. */
export const START_SLACK = 8;
/** Where a prose or event row lands below the view's top: ChatPane's `RAIL_CLEARANCE`, mirrored
 *  (the pane imports this file, not the other way round). */
export const PROSE_LANDING = 64;

/** The row's first line is inside the view. */
export function startInView(row: Span, view: Span): boolean {
  return row.top >= view.top - START_SLACK && row.top < view.bottom;
}

/** Which side of the view the row's FIRST LINE is on: a tall row whose start is above is above,
 *  however much of it fills the view. */
export function startSide(row: Span, view: Span): 'above' | 'below' | 'in' {
  if (row.top < view.top - START_SLACK) return 'above';
  if (row.top >= view.bottom) return 'below';
  return 'in';
}

/** Seen = its start is on screen AND it is mostly visible: the end of a tall row alone is not. */
export function startSeen(row: Span, view: Span): boolean {
  return startInView(row, view) && mostlyVisible(row, view);
}

/** Where an unread row stands for the READER: 'in' only when it is seen (startSeen); a first line
 *  peeking in at the bottom edge is not being read, so it is ahead, 'below': the "↓ N yeni"
 *  button counts it. */
export function readSide(row: Span, view: Span): 'above' | 'below' | 'in' {
  const at = startSide(row, view);
  return at === 'in' && !startSeen(row, view) ? 'below' : at;
}

/** How far below the view's top a unit lands: prose under the rail's clearance; a question card
 *  whole when it fits (as close to that clearance as its height allows), its top when it does not. */
export function landingFor(unit: 'prose' | 'question', rowHeight: number, viewHeight: number): number {
  if (unit === 'prose') return PROSE_LANDING;
  return Math.max(12, Math.min(PROSE_LANDING, viewHeight - rowHeight));
}

/** The door's contract between `showQuestionCard` and the Super pane: bubbling, cancelable,
 *  `detail.item` the question; the pane sets `detail.landed` to what it went to. */
export const SUPER_QUESTION_EVENT = 'dc:super-question';
export interface SuperQuestionDetail { item: string; landed?: 'card' }

/** Bubbles from a chat's `[data-rows-cut]` mark: its pane mounts the rows left out below, for a
 *  door that looks for a card inside one of them (`showOwnerCard`). */
export const MOUNT_ROWS_EVENT = 'dc:chat-mount-rows';
