import { useCallback, useSyncExternalStore } from 'react';
import type { SuperDockPill } from '../components/sleepy/super/superHandover';
import { msgRef } from './superTypes';

/**
 * A page talks to the ONE Super chat of its own project (the board writing field, owner
 * 2026-11-11): one hop on the project's bus, never the window, so one project's page never
 * writes into another project's Super.
 *
 * - {@link sendFromPage}: the page hands its message over; AgentSurface answers in the same
 *   tick (`dispatchEvent` is synchronous) and says whether the write itself went out. Nobody
 *   answering (no surface, a dormant tab) reads as `off`.
 * - {@link openSuperFromPage}: open the dock window.
 * - The presence store: AgentSurface publishes the Super's state (on, connected, busy, the
 *   pill's model, its children); the page publishes its field's painted box (window px), so the
 *   corner pill lifts clear of it (task tahtada-ajanla-calisma C2/C3).
 *
 * Pure but for the React hooks at the bottom: root vitest imports this file.
 */

export const SUPER_PAGE_SEND_EVENT = 'dreamcontext-super-page-send';
export const SUPER_PAGE_OPEN_EVENT = 'dreamcontext-super-page-open';

export type SuperPageRefusal = 'off' | 'connecting' | 'closed';

/** The event's detail: the answerer fills `accepted` (and `reason` when refused). */
export interface SuperPageSendDetail {
  text: string;
  accepted: boolean;
  reason?: SuperPageRefusal;
  /** An answerer that only knows later (the board's own window, superWindowRelay.ts): the result,
   *  awaited by sendFromPageAwait. Neither accepted nor refused until it settles. */
  pending?: Promise<SuperPageSendResult>;
  /** `false`: the answerer leaves the dock window as it is (a board comments send, tahta-yorum-ajana
   *  C6). Absent, or anything but boolean false, is today's behaviour. */
  show?: false;
}

/** A page send's options: `show: false` leaves the dock window where it is. */
export interface PageSendOptions { show?: boolean; onceKey?: string }

/** Only a boolean `false` means "do not show"; every other value is the default. */
export const hideOf = (opts: PageSendOptions | undefined | null): { show?: false } => (opts && opts.show === false ? { show: false } : {});

export type SuperPageSendResult = { accepted: true } | { accepted: false; reason: SuperPageRefusal };

/** Hand a message to this project's Super chat. At most one write per call. */
export function sendFromPage(bus: EventTarget, text: string, opts?: PageSendOptions): SuperPageSendResult {
  const detail: SuperPageSendDetail = { text, accepted: false, ...hideOf(opts) };
  bus.dispatchEvent(new CustomEvent<SuperPageSendDetail>(SUPER_PAGE_SEND_EVENT, { detail }));
  if (detail.accepted) return { accepted: true };
  return { accepted: false, reason: detail.reason ?? 'off' };
}

/** sendFromPage for a caller that can wait: a relayed answer (the board's own window) is awaited. */
export async function sendFromPageAwait(bus: EventTarget, text: string, opts?: PageSendOptions): Promise<SuperPageSendResult> {
  // `onceKey`: one delivery per key. The same key sent again within DUP_MS (a double click, a
  // remount, a retry) is answered as taken without writing twice. Only a caller whose hand-over has
  // a real identity (the comments send: board + what each comment said) gives one; a typed "evet"
  // twice is two messages, and a changed comment is a new key.
  const key = opts?.onceKey;
  if (!key) return sendOnce(bus, text, opts);
  const seen = recentSends.get(bus) ?? new Map<string, number | Promise<SuperPageSendResult>>();
  recentSends.set(bus, seen);
  const prior = seen.get(key);
  if (prior instanceof Promise) return prior;
  if (typeof prior === 'number' && Date.now() - prior < DUP_MS) return { accepted: true };
  const run = sendOnce(bus, text, opts);
  seen.set(key, run);
  const res = await run;
  if (res.accepted) seen.set(key, Date.now()); else seen.delete(key);
  return res;
}

/** How long an accepted message counts as delivered for a repeat of the same words. */
export const DUP_MS = 20_000;
const recentSends = new WeakMap<EventTarget, Map<string, number | Promise<SuperPageSendResult>>>();

async function sendOnce(bus: EventTarget, text: string, opts?: PageSendOptions): Promise<SuperPageSendResult> {
  const detail: SuperPageSendDetail = { text, accepted: false, ...hideOf(opts) };
  bus.dispatchEvent(new CustomEvent<SuperPageSendDetail>(SUPER_PAGE_SEND_EVENT, { detail }));
  if (detail.pending) return detail.pending;
  if (detail.accepted) return { accepted: true };
  return { accepted: false, reason: detail.reason ?? 'off' };
}

export function openSuperFromPage(bus: EventTarget): void {
  bus.dispatchEvent(new CustomEvent(SUPER_PAGE_OPEN_EVENT));
}

// ── a page writes to an AI Team member (plan tahta-uye-sohbet M1) ───────────────────────────

/** The page's words go into a member's OWN chat (its one conversation), as his own message. */
export const SUPER_PAGE_MEMBER_EVENT = 'dreamcontext-super-page-member';
/** Show a member whose chat is live in the dock window (the board's face mark). */
export const SUPER_PAGE_MEMBER_SHOW_EVENT = 'dreamcontext-super-page-member-show';
/** How long a cold member chat has to open before the send is refused. */
export const MEMBER_OPEN_MS = 30_000;

export type MemberSendRefusal =
  | 'off' | 'unapproved' | 'missing' | 'not_owner' | 'unreachable' | 'connecting' | 'closed' | 'unavailable';
export type MemberSendResult = { accepted: true; ref: string } | { accepted: false; reason: MemberSendRefusal };

export interface SuperPageMemberDetail {
  member: string;
  text: string;
  /** Set by the answerer in the dispatch tick: a listener finding it set does nothing. */
  taken: boolean;
  /** The answer, once: every later call is ignored. */
  settle: (result: { accepted: true } | { accepted: false; reason: MemberSendRefusal }) => void;
  /** `false`: the answerer does not open the dock on this member (C6). */
  show?: false;
}

/**
 * Hand his words to a member's own chat. Settles exactly once: nobody took it in the dispatch
 * tick → `unavailable` at once; else whenever the answerer knows (the chat may be born and
 * spawned first, up to {@link MEMBER_OPEN_MS}).
 */
export function sendToMemberFromPage(bus: EventTarget, member: string, text: string, opts?: PageSendOptions): Promise<MemberSendResult> {
  return new Promise<MemberSendResult>((resolve) => {
    let done = false;
    const settle: SuperPageMemberDetail['settle'] = (r) => {
      if (done) return;
      done = true;
      resolve(r.accepted ? { accepted: true, ref: msgRef(text) } : { accepted: false, reason: r.reason });
    };
    const detail: SuperPageMemberDetail = { member, text, taken: false, settle, ...hideOf(opts) };
    bus.dispatchEvent(new CustomEvent<SuperPageMemberDetail>(SUPER_PAGE_MEMBER_EVENT, { detail }));
    if (!detail.taken) settle({ accepted: false, reason: 'unavailable' });
  });
}

export function showMemberFromPage(bus: EventTarget, member: string): void {
  bus.dispatchEvent(new CustomEvent<{ member: string }>(SUPER_PAGE_MEMBER_SHOW_EVENT, { detail: { member } }));
}

/** The slice of a member's chat a pending write follows. */
export interface MemberWriteTarget {
  status: 'connecting' | 'open' | 'closed';
  subscribe: (cb: () => void) => () => void;
}

/**
 * The answerer's pending write: `write` goes out at most once, the first time the chat reads
 * `open` (checked now and on every change it reports); `settle` is called exactly once. Past
 * `timeoutMs` it refuses (`closed` when the chat last read closed, else `connecting`) and a later
 * open writes nothing. The returned cancel settles with its reason (an unmount, members off).
 * Each pending write holds its own subscription, so a send to another member never touches it,
 * and two writes to one chat go out in the order they were started (subscription order).
 */
export function writeWhenOpen(
  target: MemberWriteTarget,
  text: string,
  write: (text: string) => boolean,
  settle: SuperPageMemberDetail['settle'],
  opts: { timeoutMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (h: unknown) => void } = {},
): (reason: MemberSendRefusal) => void {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let done = false;
  let unsub: (() => void) | null = null;
  let timer: unknown = null;
  /** Closes the guard (done, unsubscribed, timer off). Always BEFORE the write: the write itself
   *  notifies the chat's subscribers, and a still-open guard would write again from inside it. */
  const close = (): boolean => {
    if (done) return false;
    done = true;
    if (unsub) unsub();
    unsub = null;
    if (timer !== null) clearTimer(timer);
    return true;
  };
  const finish = (r: Parameters<SuperPageMemberDetail['settle']>[0]) => { if (close()) settle(r); };
  const check = () => {
    if (done || target.status !== 'open') return;
    close();
    // A write that throws still answers once (from a subscriber, its throw would be swallowed).
    let ok = false;
    try { ok = write(text); } catch { ok = false; }
    settle(ok ? { accepted: true } : { accepted: false, reason: 'closed' });
  };
  check();
  if (done) return () => undefined;
  unsub = target.subscribe(check);
  timer = setTimer(() => finish({ accepted: false, reason: target.status === 'closed' ? 'closed' : 'connecting' }), opts.timeoutMs ?? MEMBER_OPEN_MS);
  return (reason) => finish({ accepted: false, reason });
}

/**
 * {@link writeWhenOpen} with its cancel kept in `pending` while the write waits (an unmount or
 * members going off cancels what is there). An open chat settles INSIDE writeWhenOpen, before its
 * cancel exists, so the settle never reads that handle and a settled write is never kept.
 */
export function writeTracked(
  pending: Set<(reason: MemberSendRefusal) => void>,
  target: MemberWriteTarget,
  text: string,
  write: (text: string) => boolean,
  settle: SuperPageMemberDetail['settle'],
  opts?: Parameters<typeof writeWhenOpen>[4],
): void {
  let settled = false;
  let kept: ((reason: MemberSendRefusal) => void) | null = null;
  const cancel = writeWhenOpen(target, text, write, (r) => {
    settled = true;
    if (kept) pending.delete(kept);
    settle(r);
  }, opts);
  if (!settled) { kept = cancel; pending.add(cancel); }
}

/** The slice of a chat session the answer reads and writes through. */
export interface PageSendTarget {
  status: 'connecting' | 'open' | 'closed';
}

/**
 * AgentSurface's answer. `write` is `sendToSuper` bound to the session: true only when the frame
 * went out. Answered once: a second listener never sends the same words again.
 */
export function answerPageSend(
  detail: SuperPageSendDetail | undefined,
  opts: { on: boolean; session: PageSendTarget | undefined; write: (text: string) => boolean },
): void {
  if (!detail || typeof detail.text !== 'string' || detail.accepted || detail.reason || detail.pending) return;
  if (!opts.on) { detail.reason = 'off'; return; }
  if (!opts.session || opts.session.status === 'connecting') { detail.reason = 'connecting'; return; }
  if (opts.session.status !== 'open') { detail.reason = 'closed'; return; }
  if (opts.write(detail.text)) detail.accepted = true;
  else detail.reason = 'closed';
}

// ── presence ────────────────────────────────────────────────────────────────────────────────

export interface SuperPresenceChild {
  /** The owner message the job answers (`msgRef`), when the Super started it in his turn. */
  origin?: string;
  live: boolean;
}

/** A super's work as the marks read it: main's, and each member's (plan tahta-uye-sohbet M1). */
export interface WorkPresence {
  busy: boolean;
  /** When the current turn was first seen running (ms); null while idle. Stamped ONLY by
   *  {@link publishSuperPresence}. */
  busySince: number | null;
  children: SuperPresenceChild[];
}

/** One member chat this window holds. */
export interface MemberPresence extends WorkPresence {
  connected: boolean;
  /** When it was first seen connected (ms), null while not: a chat that just (re)opened reads
   *  idle until the server says otherwise, so "idle" is trusted only after a while. Stamped ONLY
   *  by {@link publishSuperPresence}. */
  connectedSince?: number | null;
}

export interface SuperPresence extends WorkPresence {
  on: boolean;
  connected: boolean;
  /** As {@link MemberPresence.connectedSince}, for main. */
  connectedSince?: number | null;
  /** The corner pill's model: the field's mark draws the same state. */
  mark: SuperDockPill | null;
  /** The dock window is open (on main or on a member): the board's field moves clear of it. */
  dockOpen?: boolean;
  /** This window answers member sends ({@link SUPER_PAGE_MEMBER_EVENT}); absent reads as false. */
  membersOn?: boolean;
  /** The member the dock window shows (its slug), null on main. */
  dockMember?: string | null;
  /** Every member chat this window holds, by slug. */
  members?: Record<string, MemberPresence>;
}

/** What AgentSurface publishes: everything but the `busySince` stamps. */
export type SuperPresenceInput = Omit<SuperPresence, 'busySince' | 'connectedSince' | 'members'> & {
  members?: Record<string, Omit<MemberPresence, 'busySince' | 'connectedSince'>>;
};

/** A page field's painted box in window px (left, right, top): the pill keeps clear of it. */
export interface FieldBox { left: number; right: number; top: number }

interface Store {
  presence: SuperPresence | null;
  fieldBox: FieldBox | null;
  listeners: Set<() => void>;
}

const stores = new WeakMap<EventTarget, Store>();

function storeOf(bus: EventTarget): Store {
  let s = stores.get(bus);
  if (!s) {
    s = { presence: null, fieldBox: null, listeners: new Set() };
    stores.set(bus, s);
  }
  return s;
}

function notify(s: Store): void {
  for (const l of s.listeners) l();
}

/** One work entry's stamp: kept while it stays busy, `now` on its idle→busy edge (or when it
 *  first appears busy), null while idle. Main and every member by this one rule. */
function stampSince(busy: boolean, prev: { busy: boolean; busySince: number | null } | undefined | null, now: number): number | null {
  if (!busy) return null;
  return prev?.busy && prev.busySince !== null ? prev.busySince : now;
}

/** The connection's stamp, by the same rule: kept while connected, `now` on the edge, null while not. */
function stampConnected(connected: boolean, prev: { connected: boolean; connectedSince?: number | null } | undefined | null, now: number): number | null {
  if (!connected) return null;
  return prev?.connected && typeof prev.connectedSince === 'number' ? prev.connectedSince : now;
}

/** AgentSurface: the Super's state (null when it unmounts). `busySince` (main's and each
 *  member's) is kept across publishes of the same turn and stamped `now` on the idle→busy edge. */
export function publishSuperPresence(
  bus: EventTarget,
  next: SuperPresenceInput | null,
  now = Date.now(),
): void {
  const s = storeOf(bus);
  const prev = s.presence;
  let value: SuperPresence | null = null;
  if (next) {
    const { members: inMembers, ...rest } = next;
    value = { ...rest, busySince: stampSince(next.busy, prev, now), connectedSince: stampConnected(next.connected, prev, now) };
    if (inMembers) {
      const members: Record<string, MemberPresence> = {};
      for (const [slug, m] of Object.entries(inMembers)) {
        const was = prev?.members?.[slug];
        members[slug] = { ...m, busySince: stampSince(m.busy, was, now), connectedSince: stampConnected(m.connected, was, now) };
      }
      value.members = members;
    }
  }
  if (JSON.stringify(value) === JSON.stringify(prev)) return;
  s.presence = value;
  notify(s);
}

/** Follow the bus's store outside React (the own-window relay, superWindowRelay.ts). */
export function subscribeSuperPresence(bus: EventTarget, cb: () => void): () => void {
  const s = storeOf(bus);
  s.listeners.add(cb);
  return () => { s.listeners.delete(cb); };
}

export function readSuperPresence(bus: EventTarget): SuperPresence | null {
  return storeOf(bus).presence;
}

/** The page: its writing field's painted box (null: not on screen). The store keeps the same
 *  object while the three numbers are unchanged, so a reader re-renders only on a real move. */
export function publishFieldBox(bus: EventTarget, box: FieldBox | null): void {
  const s = storeOf(bus);
  const prev = s.fieldBox;
  if (prev === box) return;
  if (prev && box && prev.left === box.left && prev.right === box.right && prev.top === box.top) return;
  s.fieldBox = box ? { left: box.left, right: box.right, top: box.top } : null;
  notify(s);
}

export function readFieldBox(bus: EventTarget): FieldBox | null {
  return storeOf(bus).fieldBox;
}

function useStore<T>(bus: EventTarget, read: (s: Store) => T): T {
  const subscribe = useCallback((cb: () => void) => {
    const s = storeOf(bus);
    s.listeners.add(cb);
    return () => { s.listeners.delete(cb); };
  }, [bus]);
  return useSyncExternalStore(subscribe, () => read(storeOf(bus)));
}

export function useSuperPresence(bus: EventTarget): SuperPresence | null {
  return useStore(bus, (s) => s.presence);
}

export function useFieldBox(bus: EventTarget): FieldBox | null {
  return useStore(bus, (s) => s.fieldBox);
}

// ── "working": tied to the message, not to the Super's turn (plan Decision 8) ───────────────

/** How long the work marks stay at most. */
export const WORK_MAX_MS = 15 * 60_000;
/** After the ACK the Super's state takes a moment to arrive: the marks hold this long. */
export const WORK_GRACE_MS = 8_000;

export interface WorkTrack {
  /** `msgRef` of the exact text sent. */
  ref: string;
  /** When the write was accepted (ms). */
  sentAt: number;
  /** The Super was already in a turn when the write went out (a message written while it is
   *  busy is steered into that turn): that turn's `busySince`. Null when it was idle. */
  turnSince?: number | null;
}

/** The track a just-accepted write starts, from the presence read at that moment (main's, or the
 *  member's entry for a member send). */
export function startTrack(ref: string, presence: WorkPresence | null, now: number): WorkTrack {
  const steered = presence?.busy && presence.busySince !== null ? presence.busySince : null;
  return { ref, sentAt: now, turnSince: steered };
}

/**
 * Is the work a sent message started still going? True while the Super's turn that took it runs
 * (a turn first seen running at or after the send, or the turn the message was steered into
 * because the Super was already busy: `turnSince`; any other turn, an unrelated event turn,
 * never arms it alone), or any child whose `origin` is the message's ref is live; for
 * {@link WORK_GRACE_MS} after the ACK either way; never past {@link WORK_MAX_MS}.
 */
export function workGoing(track: WorkTrack | null, presence: WorkPresence | null, now: number): boolean {
  if (!track) return false;
  const age = now - track.sentAt;
  if (age < 0 || age >= WORK_MAX_MS) return false;
  if (age < WORK_GRACE_MS) return true;
  if (!presence) return false;
  const since = presence.busy ? presence.busySince : null;
  const turn = since !== null && (since >= track.sentAt || since === (track.turnSince ?? null));
  return turn || presence.children.some((c) => c.live && c.origin === track.ref);
}
