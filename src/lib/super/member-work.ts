import { getChat, onChatChange, onRosterChange, type ChatChange, type ChatEntry } from '../assistant/chat-registry.js';

/**
 * Which jobs a member's own session works on (owner 2026-12-26). It carries several at once: the
 * test of one waits in the queue while it answers him about another. So nothing here keeps "the
 * current job" alone. Two facts are kept, each written where it happens:
 *   the TURN's works   what the running turn is on (a delivery, his message, a wake);
 *   the TASKS' works   each background task holds the works of the turn that started it, as long
 *                      as the task is in the chat's roster.
 * The turn a task's end wakes gets that task's works back. A work ref is `item:<queue id>` or
 * `msg:<ref of his message>`. In memory: what a restart loses, the reader's fallback names.
 */
export type WorkRef = string;
export const itemWork = (id: string): WorkRef => `item:${id}`;
export const msgWork = (ref: string): WorkRef => `msg:${ref}`;

/** How long after a task's end (or the end of the turn it ended in) the turn that hears of it may
 *  start. Inside it a turn opened by something else hears of it too. */
const HEARD_WITHIN_MS = 60_000;

interface Held {
  /** Null: not known (a restart). Kept after the turn ends: a task's roster frame can come late. */
  turn: WorkRef[] | null;
  /** The turn before this one: a server's "continue" goes on with it. */
  before: WorkRef[] | null;
  tasks: Map<string, WorkRef[] | null>;
  /** Works of tasks that ended, until the next turn starts. */
  ended: Array<{ works: WorkRef[] | null; at: number }>;
  /** Of those, what the turn running now hears of whatever opened it. */
  heard: WorkRef[];
  /** His messages written into the running turn: the CLI may answer one in a turn of its own. */
  joined: WorkRef[];
  restAt: number;
}
const sessions = new Map<string, Held>();
const uniq = (refs: readonly WorkRef[]): WorkRef[] => [...new Set(refs)];
const heldOf = (session: string): Held => {
  let h = sessions.get(session);
  if (!h) { h = { turn: null, before: null, tasks: new Map(), ended: [], heard: [], joined: [], restAt: 0 }; sessions.set(session, h); }
  return h;
};

function onRoster(e: Readonly<ChatEntry>): void {
  if (e.mode !== 'super') return;
  const h = heldOf(e.sessionId);
  const now = Date.now();
  const open = new Map((e.backgroundShells ?? []).map((b) => [b.id, b]));
  for (const [id, works] of [...h.tasks]) {
    if (open.has(id) && !open.get(id)?.stopped) continue;
    h.tasks.delete(id);
    // One the member stopped itself wakes no turn.
    if (!open.has(id)) h.ended.push({ works, at: now });
  }
  for (const b of open.values()) if (!b.stopped && !h.tasks.has(b.id)) h.tasks.set(b.id, h.turn);
}

function onChange({ entry, from }: ChatChange): void {
  if (entry.mode !== 'super') return;
  const h = heldOf(entry.sessionId);
  const now = Date.now();
  if (entry.status === 'idle') { h.restAt = now; return; }
  if (entry.status === 'gone') {
    // Its tasks died with it: the turn that comes back at once goes on with their works.
    // (Not when its replacement already holds this id.)
    if ((getChat(entry.sessionId)?.status ?? 'gone') !== 'gone') return;
    for (const works of h.tasks.values()) h.ended.push({ works, at: now });
    h.tasks.clear();
    h.restAt = now;
    return;
  }
  if (entry.status !== 'working' || from === 'asking' || from === 'working') return;
  // A turn starts. What opened it says so right after (`setTurnWork`); when nothing does, it is a
  // wake: of the tasks that ended, else of his message the last turn left, else of a Monitor.
  if (h.turn === null || h.turn.length) h.before = h.turn;
  const near = (at: number): boolean => now - Math.max(at, h.restAt) <= HEARD_WITHIN_MS;
  const known = (list: Held['ended']): WorkRef[] => uniq(list.flatMap((x) => x.works ?? []));
  const woke = h.ended.filter((x) => x.at >= h.restAt || near(x.at));
  h.heard = known(h.ended.filter((x) => near(x.at)));
  const monitors = (entry.backgroundShells ?? []).filter((b) => !b.stopped && /monitor/i.test(b.type ?? '')).map((b) => h.tasks.get(b.id));
  const wake = uniq([...known(woke), ...(now - h.restAt <= HEARD_WITHIN_MS ? h.joined : [])]);
  // A task started before anything was known: still not known, so the reader's fallback names it.
  if (h.turn !== null || wake.length) h.turn = woke.some((x) => x.works === null) && !wake.length ? null : wake.length ? wake : uniq(monitors.flatMap((w) => w ?? []));
  h.ended = [];
  h.joined = [];
}

/** What opened the running turn (or joined it: `join`), by the works it is about. */
export function setTurnWork(session: string, refs: readonly WorkRef[], join = false): void {
  const h = heldOf(session);
  if (join) { h.turn = uniq([...(h.turn ?? []), ...refs]); h.joined = uniq([...h.joined, ...refs]); return; }
  // An event about no work, in a session nothing is known of yet: still unknown.
  if (!refs.length && h.turn === null) return;
  h.turn = uniq([...refs, ...h.heard]);
}

/** The running turn goes on with what the one before it was on (a continue after a limit, a
 *  receipt of his on a card of that turn). */
export function resumeTurnWork(session: string): void {
  const h = heldOf(session);
  if (h.before === null) { if (!h.turn?.length) h.turn = null; return; }
  h.turn = uniq([...h.before, ...(h.turn ?? [])]);
}

/** The works of this session's turn now, as far as they are known. */
export const turnWorkOf = (session: string | null | undefined): readonly WorkRef[] => (session && sessions.get(session)?.turn) || [];

/** What a child, a question or a kept job was made for: its result, its answer or its start goes
 *  back to that. Work sent to it later (`super send`) adds to it. */
const made = new Map<string, WorkRef[]>();
const MADE_MAX = 1000;
export function noteMadeFor(id: string, works: readonly WorkRef[]): void {
  if (!works.length) return;
  made.set(id, uniq([...(made.get(id) ?? []), ...works]));
  if (made.size > MADE_MAX) made.delete(made.keys().next().value as string);
}
export const madeFor = (id: string | undefined): readonly WorkRef[] => (id ? made.get(id) ?? [] : []);

export interface MemberWork { turn: readonly WorkRef[]; tasks: ReadonlyMap<string, readonly WorkRef[]> }
/** What this session works on. `unknown`: what it is on when this process did not see it start. */
export function memberWorkOf(session: string, unknown: () => readonly WorkRef[]): MemberWork {
  const h = sessions.get(session);
  let guess: readonly WorkRef[] | null = null;
  const or = (w: readonly WorkRef[] | null | undefined): readonly WorkRef[] => w ?? (guess ??= unknown());
  return { turn: or(h?.turn), tasks: new Map([...(h?.tasks ?? [])].map(([id, w]) => [id, or(w)])) };
}

/** Follow the registry (idempotent through the caller, `wireSuperInbox`). */
export function wireMemberWork(): () => void {
  const off = [onChatChange(onChange), onRosterChange(onRoster)];
  return () => { for (const f of off) f(); };
}
export function resetMemberWork(): void { sessions.clear(); made.clear(); }
