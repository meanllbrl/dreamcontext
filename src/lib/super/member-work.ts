import { getChat, onChatChange, onRosterChange, persistentBackground, type ChatChange, type ChatEntry } from '../assistant/chat-registry.js';

/**
 * Which jobs a member's own session works on (owner 2026-12-26). One rule: a background task belongs
 * to the request whose turn started it, from its start until it ended AND its result was read. A
 * question in between or a restart of the test never moves it. So:
 *   a task keeps the works of its turn;
 *   a task that ends stays, unread, until the turn that reads its result: the one it ended in, or
 *   the next one. That turn is about those works too, so a rerun started in it carries them on.
 * A work ref is `item:<queue id>` or `msg:<ref of his message>`. In memory: what a restart loses
 * is `UNSEEN`, and the reader's fallback names it.
 */
export type WorkRef = string;
export const itemWork = (id: string): WorkRef => `item:${id}`;
export const msgWork = (ref: string): WorkRef => `msg:${ref}`;
const UNSEEN: WorkRef = '?';

/** What a turn or a task is about. */
export interface Works {
  /** Its jobs: rows for as long as it runs, answered or not. */
  own: WorkRef[];
  /** Rows only while still open. */
  more: WorkRef[];
  /** His own words in the turn: rows while open. The first is the job when there is no `own`. */
  said: WorkRef[];
}
const uniq = (refs: readonly WorkRef[]): WorkRef[] => [...new Set(refs)];
const none = (): Works => ({ own: [], more: [], said: [] });
const join = (...list: readonly Partial<Works>[]): Works => ({
  own: uniq(list.flatMap((w) => w.own ?? [])), more: uniq(list.flatMap((w) => w.more ?? [])), said: uniq(list.flatMap((w) => w.said ?? [])),
});
/** The refs that stand for a task: its result is read for these. */
const pinned = (w: Works): WorkRef[] => (w.own.length ? w.own : w.said.slice(0, 1));
/** What was made for `refs`: every job, and the first ref; a message added later only while open. */
export const worksFor = (refs: readonly WorkRef[]): Works => ({ own: refs.filter((r, i) => i === 0 || r.startsWith('item:')), more: refs.filter((r, i) => i > 0 && !r.startsWith('item:')), said: [] });

/** The turn a task's end wakes starts within this; after it, a turn opened by something else is
 *  not taken for the one that reads the result (field: 14-21 s, longer on a loaded Mac). */
const WAKE_WITHIN_MS = 180_000;
/** A task that ended inside a turn is mostly read there. Only a turn right after it can be its own. */
const NEXT_TURN_MS = 60_000;

interface Turn {
  /** Works of the tasks whose results this turn reads. */
  reads: WorkRef[];
  /** Of tasks that ended long before it: read here only when nothing else opened the turn. */
  late: WorkRef[];
  /** What opened it, and what joined it. */
  opened: Works;
  /** Of `opened.said`, what he wrote INTO the turn: the CLI may answer that in a turn of its own. */
  joined: WorkRef[];
}
interface Task { works: Works; turn: Turn | null }
interface Ended { refs: WorkRef[]; at: number; midTurn: boolean }
interface Held {
  /** Kept after the turn ends: a task's roster frame can come late. */
  turn: Turn;
  /** The last turn before this one that was about something: a server's "continue" goes on with it. */
  before: Turn | null;
  tasks: Map<string, Task>;
  /** Tasks that ended, until their results are read. */
  ended: Ended[];
  /** Works whose results were read: a test started again after a question is theirs while they are open. */
  read: WorkRef[];
  running: boolean;
  restAt: number;
}
const sessions = new Map<string, Held>();
const newTurn = (opened: Works = none()): Turn => ({ reads: [], late: [], opened, joined: [] });
const heldOf = (session: string): Held => {
  let h = sessions.get(session);
  if (!h) { h = { turn: newTurn({ ...none(), own: [UNSEEN] }), before: null, tasks: new Map(), ended: [], read: [], running: false, restAt: 0 }; sessions.set(session, h); }
  return h;
};
const worksOf = (t: Turn): Works => join({ own: t.reads }, t.opened);

/** How long an ended task still waits for the turn that reads it. */
const unreadUntil = (h: Held, x: Ended): number => (x.midTurn ? h.restAt + NEXT_TURN_MS : x.at + WAKE_WITHIN_MS);

function onRoster(e: Readonly<ChatEntry>): void {
  if (e.mode !== 'super') return;
  const h = heldOf(e.sessionId);
  const now = Date.now();
  const running = e.status !== 'idle' && e.status !== 'gone';
  const open = new Map((e.backgroundShells ?? []).map((b) => [b.id, b]));
  // A server left running has no result to read: no job runs in it (its command can be known late).
  for (const b of open.values()) if (persistentBackground({ task_type: b.type, description: b.description, command: b.command })) { open.delete(b.id); h.tasks.delete(b.id); }
  for (const [id, task] of [...h.tasks]) {
    const b = open.get(id);
    if (b && !b.stopped) continue;
    h.tasks.delete(id);
    const refs = pinned(task.works);
    // One the member stopped itself wakes no turn.
    if (!b) h.ended.push({ refs, at: now, midTurn: running });
    else if (!running) h.read = uniq([...h.read, ...refs]);
    if (!running) continue;
    // It ended in this turn, so the turn is about its works too, and so is a rerun started here
    // before it ended (another job's own test only as long as these works are open).
    h.turn.reads = uniq([...h.turn.reads, ...refs]);
    for (const t of h.tasks.values()) if (t.turn === h.turn) t.works = join(t.works, h.turn.opened.own.length ? { more: refs } : { own: refs });
  }
  for (const b of open.values()) {
    if (b.stopped || h.tasks.has(b.id)) continue;
    const works = worksOf(h.turn);
    h.tasks.set(b.id, { turn: h.turn, works: works.own.length ? works : join(works, { more: h.read }) });
  }
}

function onChange({ entry, from }: ChatChange): void {
  if (entry.mode !== 'super') return;
  const h = heldOf(entry.sessionId);
  const now = Date.now();
  const rest = (): void => { h.running = false; h.restAt = now; h.read = uniq([...h.read, ...h.turn.reads]); };
  if (entry.status === 'idle') { rest(); return; }
  if (entry.status === 'gone') {
    // Its tasks died with it: the turn that comes back goes on with their works.
    // (Not when its replacement already holds this id.)
    if ((getChat(entry.sessionId)?.status ?? 'gone') !== 'gone') return;
    for (const t of h.tasks.values()) h.ended.push({ refs: pinned(t.works), at: now, midTurn: false });
    h.tasks.clear();
    rest();
    return;
  }
  if (entry.status !== 'working' || from === 'asking' || from === 'working') return;
  // A turn starts. It reads the results that wait; what opened it says so right after
  // (`setTurnWork`). When nothing does and no result waits, it answers what he wrote into the last
  // turn, or goes on with the tasks that run (a Monitor).
  const last = h.turn;
  const w = worksOf(last);
  if (w.own.length || w.said.length) h.before = last;
  const near = h.ended.filter((x) => now <= unreadUntil(h, x)).flatMap((x) => x.refs);
  const turn = newTurn();
  turn.reads = uniq(near);
  turn.late = uniq(h.ended.filter((x) => !x.midTurn && now > unreadUntil(h, x)).flatMap((x) => x.refs));
  const said = now - h.restAt <= NEXT_TURN_MS ? last.joined : [];
  const tasks = [...h.tasks.values()].map((t) => t.works);
  if (near.length || turn.late.length || said.length) turn.opened = { ...none(), own: turn.late, said };
  else if (tasks.length) turn.opened = join(...tasks);
  else if (last.opened.own.includes(UNSEEN)) turn.opened = { ...none(), own: [UNSEEN] };
  h.ended = [];
  h.turn = turn;
  h.running = true;
}

/** What opened the running turn. */
export function setTurnWork(session: string, opened: Partial<Works>): void {
  const h = heldOf(session);
  const works = join(opened);
  // An event about no work, in a session nothing is known of yet: still not known.
  if (!works.own.length && !works.said.length && h.turn.opened.own.includes(UNSEEN)) return;
  h.turn.opened = join(works, { more: h.turn.late });
}

/** What came into the running turn: an answer on a card (`own`), his words (`said`). */
export function joinTurnWork(session: string, works: Partial<Works>): void {
  const h = heldOf(session);
  h.turn.opened = join(h.turn.opened, works);
  h.turn.joined = uniq([...h.turn.joined, ...(works.said ?? [])]);
}

/** The running turn goes on with what the one before it was on (a continue after a limit, a
 *  receipt of his on a card of that turn). */
export function resumeTurnWork(session: string): void {
  const h = heldOf(session);
  h.turn.opened = join(h.before ? worksOf(h.before) : { own: [UNSEEN] }, h.turn.opened);
}

/** The works of this session's turn now, as far as they are known: jobs first, then his words. */
export function turnWorkOf(session: string | null | undefined): readonly WorkRef[] {
  const h = session ? sessions.get(session) : undefined;
  if (!h) return [];
  const w = worksOf(h.turn);
  return uniq([...w.own, ...w.said, ...w.more]).filter((r) => r !== UNSEEN);
}

/** What a child, a question or a kept job was made for, in order: its result, its answer or its
 *  start goes back to that. Work sent to it later (`super send`) adds to it. */
const made = new Map<string, WorkRef[]>();
const MADE_MAX = 1000;
export function noteMadeFor(id: string, works: readonly WorkRef[]): void {
  if (!works.length) return;
  made.set(id, uniq([...(made.get(id) ?? []), ...works]));
  if (made.size > MADE_MAX) made.delete(made.keys().next().value as string);
}
export const madeFor = (id: string | undefined): readonly WorkRef[] => (id ? made.get(id) ?? [] : []);

export interface MemberWork {
  turn: Works;
  /** By task id: what each open background task runs for. */
  tasks: ReadonlyMap<string, Works>;
  /** Tasks that ended and whose results no turn has read yet. */
  unread: readonly Works[];
}
/** What this session works on. `unknown`: what it is on when this process did not see it start. */
export function memberWorkOf(session: string, unknown: () => readonly WorkRef[], now = Date.now()): MemberWork {
  const h = heldOf(session);
  let guess: readonly WorkRef[] | null = null;
  const known = (w: Works): Works => (w.own.includes(UNSEEN) ? { ...w, own: uniq(w.own.flatMap((r) => (r === UNSEEN ? guess ??= unknown() : [r]))) } : w);
  return {
    turn: known(worksOf(h.turn)),
    tasks: new Map([...h.tasks].map(([id, t]) => [id, known(t.works)])),
    unread: h.running ? [] : h.ended.filter((x) => now <= unreadUntil(h, x)).map((x) => known({ ...none(), own: x.refs })),
  };
}

/** Follow the registry (idempotent through the caller, `wireSuperInbox`). */
export function wireMemberWork(): () => void {
  const off = [onChatChange(onChange), onRosterChange(onRoster)];
  return () => { for (const f of off) f(); };
}
export function resetMemberWork(): void { sessions.clear(); made.clear(); }
