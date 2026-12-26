import { getChat, onChatChange, onRosterChange, persistentBackground, type ChatChange, type ChatEntry } from '../assistant/chat-registry.js';

/**
 * Which jobs a member's own session works on (owner 2026-12-26). One rule: a background task belongs
 * to the request whose turn started it, from its start until it ended AND its result was read. A
 * question in between or a restart of the test never moves it. So:
 *   a task keeps the works of its turn;
 *   ended inside a turn, its result came back there: read, and nothing of it goes on to the next job;
 *   ended while the member rests, it stays, unread, until the next turn, which reads it.
 * The turn that reads a result is about those works too. A test started in it belongs to one job
 * (`taskWorks`), never to every job whose result that turn reads.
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
/** What a task's result is about: its jobs (his words, when it had no other), the rest while open. */
const resultOf = (w: Works): Works => ({ own: w.own.length ? w.own : w.said.slice(0, 1), more: uniq([...w.more, ...w.said]), said: [] });
/** What was made for `refs`: every job, and the first ref; a message added later only while open. */
export const worksFor = (refs: readonly WorkRef[]): Works => ({ own: refs.filter((r, i) => i === 0 || r.startsWith('item:')), more: refs.filter((r, i) => i > 0 && !r.startsWith('item:')), said: [] });

/** The turn a task's end wakes starts within this; after it, a turn opened by something else is
 *  not taken for the one that reads the result (field: 14-21 s, longer on a loaded Mac). */
const WAKE_WITHIN_MS = 180_000;
/** The CLI may still open a turn of its own for a task that ended inside a turn, or for his words
 *  written into it: right after that turn. */
const NEXT_TURN_MS = 60_000;

/** What a task runs: how its rerun is known. */
interface Label { command?: string; description?: string }
/** A task's end: what it was for. */
interface Result { works: Works; label: Label }
interface Turn {
  /** The results this turn reads, in order. */
  reads: Result[];
  /** How many of them it was opened to read; the rest ended in it. */
  woke: number;
  /** The same when something else opened the turn: only what ended just before it, while the
   *  member rested. */
  readsIfOpened: Result[];
  /** What opened it, and what joined it. */
  opened: Works;
  /** Of `opened.said`, what he wrote INTO the turn: the CLI may answer that in a turn of its own. */
  joined: WorkRef[];
}
interface Task {
  label: Label;
  turn: Turn;
  /** What its turn was opened by, when it started. */
  opened: Works;
  /** Works read before it started, for a test his question's turn started again. */
  read: WorkRef[];
}
interface Ended extends Result { at: number; midTurn: boolean }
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
const newTurn = (opened: Works = none()): Turn => ({ reads: [], woke: 0, readsIfOpened: [], opened, joined: [] });
const heldOf = (session: string): Held => {
  let h = sessions.get(session);
  if (!h) { h = { turn: newTurn({ ...none(), own: [UNSEEN] }), before: null, tasks: new Map(), ended: [], read: [], running: false, restAt: 0 }; sessions.set(session, h); }
  return h;
};
const worksOf = (t: Turn): Works => join(...t.reads.map((r) => r.works), t.opened);
const same = (a: Label, b: Label): boolean => (!!a.command && a.command === b.command) || (!!a.description && a.description === b.description);
/**
 * What a task runs for. It belongs to the job its turn was opened by; in a turn no job opened, to
 * the job of the result it runs again: the same test's, else what woke the turn, else the first
 * that ended in it. Every other result of the turn is a row only while its own job is open.
 */
function taskWorks({ label, turn, opened, read }: Task): Works {
  const { reads, woke } = turn;
  const again = reads.find((r) => same(r.label, label));
  const its = opened.own.length ? [] : again ? [again] : reads.slice(0, Math.max(1, woke));
  const works = join(opened, ...its.map((r) => r.works), { more: reads.flatMap((r) => [...r.works.own, ...r.works.more]) });
  return works.own.length ? works : join(works, { more: read });
}

/** Ended while the member rested, and the turn that reads it is still due. */
const unread = (x: Ended, now: number): boolean => !x.midTurn && now - x.at <= WAKE_WITHIN_MS;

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
    const works = resultOf(taskWorks(task));
    const { label } = task;
    const refs = [...works.own, ...works.more];
    // One the member stopped itself wakes no turn.
    if (!b) h.ended.push({ works, label, at: now, midTurn: running });
    else if (!running) h.read = uniq([...h.read, ...refs]);
    // It ended in this turn, so the turn reads it.
    if (running) h.turn.reads.push({ works, label });
  }
  for (const b of open.values()) {
    if (b.stopped) continue;
    const task = h.tasks.get(b.id);
    // Its command can be known after its start.
    const label: Label = { command: b.command, description: b.description };
    if (task) task.label = label;
    else h.tasks.set(b.id, { label, turn: h.turn, opened: h.turn.opened, read: h.read });
  }
}

function onChange({ entry, from }: ChatChange): void {
  if (entry.mode !== 'super') return;
  const h = heldOf(entry.sessionId);
  const now = Date.now();
  const rest = (): void => { h.running = false; h.restAt = now; h.read = uniq([...h.read, ...h.turn.reads.flatMap((r) => [...r.works.own, ...r.works.more])]); };
  if (entry.status === 'idle') { rest(); return; }
  if (entry.status === 'gone') {
    // Its tasks died with it: the turn that comes back goes on with their works.
    // (Not when its replacement already holds this id.)
    if ((getChat(entry.sessionId)?.status ?? 'gone') !== 'gone') return;
    for (const t of h.tasks.values()) h.ended.push({ works: resultOf(taskWorks(t)), label: t.label, at: now, midTurn: false });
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
  const turn = newTurn();
  const rested = now - h.restAt <= NEXT_TURN_MS;
  turn.readsIfOpened = h.ended.filter((x) => unread(x, now));
  // Opened by nobody: it is about the results that wait; when none does, about what just ended in the last turn.
  const waiting = h.ended.filter((x) => !x.midTurn);
  turn.reads = [...(waiting.length || !rested ? waiting : h.ended)];
  turn.woke = turn.reads.length;
  const said = rested ? last.joined : [];
  const tasks = [...h.tasks.values()].map(taskWorks);
  if (worksOf(turn).own.length || said.length) turn.opened = { ...none(), said };
  else if (tasks.length) turn.opened = join(...tasks);
  else if (last.opened.own.includes(UNSEEN)) turn.opened = { ...none(), own: [UNSEEN] };
  h.read = uniq([...h.read, ...h.ended.flatMap((x) => [...x.works.own, ...x.works.more])]);
  h.ended = [];
  h.turn = turn;
  h.running = true;
}

/** What opened the running turn. */
export function setTurnWork(session: string, opened: Partial<Works>): void {
  const h = heldOf(session);
  const works = join(opened);
  h.turn.reads = [...h.turn.readsIfOpened];
  h.turn.woke = h.turn.reads.length;
  // An event about no work, in a session nothing is known of yet: still not known.
  if (!works.own.length && !works.said.length && h.turn.opened.own.includes(UNSEEN)) return;
  h.turn.opened = works;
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
    tasks: new Map([...h.tasks].map(([id, t]) => [id, known(taskWorks(t))])),
    unread: h.running ? [] : h.ended.filter((x) => unread(x, now)).map((x) => known(x.works)),
  };
}

/** Follow the registry (idempotent through the caller, `wireSuperInbox`). */
export function wireMemberWork(): () => void {
  const off = [onChatChange(onChange), onRosterChange(onRoster)];
  return () => { for (const f of off) f(); };
}
export function resetMemberWork(): void { sessions.clear(); made.clear(); }
