import { getChat, heavyStepOf, openBackground, withoutStepShells, type ChatEntry } from '../assistant/chat-registry.js';
import { heavySlotDir } from '../builder-tools.js';
import { fastQueueDir, heavySlotQueueDir } from '../heavy-acquire.js';
import { readTickets } from '../heavy-queue.js';
import { lastLineOf } from './last-line.js';
import { childIsLive } from './live.js';
import { itemWork, msgWork, type MemberWork } from './member-work.js';
import { cutGist } from './owed.js';
import type { SuperState } from './types.js';

/**
 * What a Super works on now, whatever started it (owner 2026-12-26: a member said two jobs ran and
 * a third waited, and its Agenda showed none of them). ONE list, read by the window (`superView`
 * `runningNow`) and by the phone (the digest's `running`), so what a member says and what its
 * Agenda and Stage show agree:
 *   child    a job it gave out (its own background work counts: `step`);
 *   run      a run of its own, or of a routine it calls: a reply under a run's post, a schedule;
 *   message  his message under a post, or the Super Agent's job, in the member's own queue;
 *   turn     his message in the member's chat, worked on by the member itself.
 * The last three are a MEMBER's: the main Super's record lists its children only (what it does
 * itself is its chat; the Mac window has a member's job as a `teamToday` row, the phone has none).
 */
export interface RunningRow {
  /** A child's session id; else `run:…`, `msg:…`, `turn:…`. */
  key: string;
  kind: 'child' | 'run' | 'message' | 'turn';
  /** Its words on one line. A child's is '' here: each reader names a child as it always does. */
  title: string;
  startedAt: number;
  /** `queue`: its check waits in the machine's line. `background`: its turn ended and work of its
   *  own still runs. `waits`: it has not started (`behind`: the words of what it waits for). */
  step?: 'queue' | 'background' | 'waits';
  behind?: string;
  lastLine?: string;
}

export const RUNNING_TITLE_MAX = 120;
/** His chat message is a row only once the member has worked on it this long: a quick answer never
 *  flickers through Working. */
export const TURN_ROW_MS = 30_000;
/** A child with no row and no chat yet is starting, not stopped, for this long. */
const CHILD_STARTING_MS = 60_000;

/** The slice of a Super's record the list reads (`SuperState` satisfies it). */
export interface RunningSource {
  session?: string | null;
  member?: string;
  children: Readonly<Record<string, { startedAt: number; row?: string; endedAt?: number; succeededBy?: string }>>;
  queue: ReadonlyArray<{ id: string; kind: string; state: string; createdAt: number; sessionId: string; batch?: string; text?: string; brief?: string; owner?: { own: string }; cancels?: true; workOrigin?: string }>;
  owed?: ReadonlyArray<{ id: string; kind: string; ref: string; at: number; gist: string; closed?: { by: string }; others?: unknown }>;
}

// ─── Sources the server injects (this module imports no server code) ───────────────────────

let runSource: ((contextRoot: string, member: string) => RunningRow[]) | null = null;
/** A member's thread runs (server/member-runs.ts). */
export function setMemberRunSource(fn: typeof runSource): void { runSource = fn; }

let turnSource: ((session: string, s: Pick<SuperState, 'queue' | 'owed'>) => MemberWork) | null = null;
/** The jobs a member's session works on, its turn's and each background task's (member-work.ts, by inbox.ts). */
export function setRunningTurnSource(fn: typeof turnSource): void { turnSource = fn; }

/** The builder processes waiting in the machine's lines now. Tests inject their own. */
let waitingPids = (now: number): ReadonlySet<number> => {
  const dir = heavySlotDir();
  return new Set([heavySlotQueueDir(dir), fastQueueDir(dir)].flatMap((d) => readTickets(d, now)).filter((t) => !t.parked).map((t) => t.pid));
};
export function setWaitingPidsForTest(fn: ((now: number) => ReadonlySet<number>) | null): void { if (fn) waitingPids = fn; }

const works = (e: ChatEntry | null): boolean => !!e && (e.status === 'working' || e.status === 'asking' || e.status === 'starting');

/** The step a child (or the member itself) is on when its own words cannot say it. */
function childStep(e: ChatEntry | null, now: number, queued: () => ReadonlySet<number>): RunningRow['step'] {
  if (!e || e.status === 'gone') return undefined;
  const pid = heavyStepOf(e, now)?.pid;
  if (pid !== undefined && queued().has(pid)) return 'queue';
  return !works(e) && openBackground(e, now).length > 0 ? 'background' : undefined;
}

/** What this Super works on now, newest first. `contextRoot`: the project's brain root. */
export function runningWork(contextRoot: string, s: RunningSource, now = Date.now()): RunningRow[] {
  const out: RunningRow[] = [];
  let pids: ReadonlySet<number> | null = null;
  const queued = () => { try { pids ??= waitingPids(now); } catch { pids = new Set(); } return pids; };
  const state = s as unknown as Pick<SuperState, 'children' | 'queue'>;
  for (const [sid, ch] of Object.entries(s.children)) {
    const starting = ch.row === undefined && ch.endedAt === undefined && !ch.succeededBy && now - ch.startedAt < CHILD_STARTING_MS;
    if (!starting && !childIsLive(state, sid)) continue;
    const e = getChat(sid);
    const step = childStep(e, now, queued);
    const said = lastLineOf(e?.lastAssistantText?.[e.lastAssistantText.length - 1]);
    out.push({ key: sid, kind: 'child', title: '', startedAt: ch.startedAt, ...(step ? { step } : {}), ...(said ? { lastLine: said } : {}) });
  }
  if (s.member) out.push(...memberRows(contextRoot, s, s.member, now, queued));
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

const words = (q: RunningSource['queue'][number]): string => cutGist(q.owner?.own || q.brief || q.text || '', RUNNING_TITLE_MAX);

/** The open tasks the step in the machine's line hangs under; empty when nothing tells which. */
function queuedTasks(e: ChatEntry, open: ReturnType<typeof openBackground>, now: number): Set<string> {
  const rest = new Set(withoutStepShells(open, heavyStepOf(e, now)?.shells).map((b) => b.id));
  return new Set(open.filter((b) => !rest.has(b.id)).map((b) => b.id));
}

function memberRows(contextRoot: string, s: RunningSource, member: string, now: number, queued: () => ReadonlySet<number>): RunningRow[] {
  const out: RunningRow[] = [];
  const e = s.session ? getChat(s.session) : null;
  const mail = s.queue.filter((q) => (q.kind === 'thread-job' || q.kind === 'request') && words(q));
  if (e && s.session && e.status !== 'gone') {
    // Every job it is on, each its own row: what its running turn works on, and what a background
    // task of its own still runs for. A process that only started is on nothing yet.
    const work = turnSource?.(s.session, s as unknown as Pick<SuperState, 'queue' | 'owed'>) ?? { turn: [], tasks: new Map() };
    const turn = new Set(e.status === 'working' || e.status === 'asking' ? work.turn : []);
    const open = openBackground(e, now);
    const inLine = childStep(e, now, queued) === 'queue';
    const carriers = inLine ? queuedTasks(e, open, now) : new Set<string>();
    for (const ref of new Set([...turn, ...open.flatMap((b) => work.tasks.get(b.id) ?? [])])) {
      const tasks = open.filter((b) => work.tasks.get(b.id)?.includes(ref));
      const step = inLine && (carriers.size ? tasks.some((b) => carriers.has(b.id)) : true) ? 'queue' : tasks.length && !turn.has(ref) ? 'background' : undefined;
      const row = workRow(s, mail, ref, tasks.length > 0, now);
      if (row) out.push({ ...row, ...(step ? { step } : {}) });
    }
  }
  const behind = out[0]?.title;
  for (const q of mail) {
    if (q.state === 'pending') out.push({ key: `msg:${q.id}`, kind: 'message', title: words(q), startedAt: q.createdAt, step: 'waits', ...(behind ? { behind } : {}) });
  }
  try { out.push(...(runSource?.(contextRoot, member) ?? [])); } catch { /* a run that cannot be read is no row */ }
  return out;
}

/** The row of one job. Answered is not finished: its own task still open (`runs`) keeps the row. */
function workRow(s: RunningSource, mail: RunningSource['queue'], ref: string, runs: boolean, now: number): RunningRow | null {
  const q = mail.find((x) => itemWork(x.id) === ref);
  if (q) {
    const cancelled = s.queue.some((x) => x.cancels && x.workOrigin === `main:${q.id}`);
    return q.state === 'delivered' || (q.state === 'done' && runs && !cancelled) ? { key: `msg:${q.id}`, kind: 'message', title: words(q), startedAt: q.createdAt } : null;
  }
  const d = (s.owed ?? []).filter((x) => x.kind === 'msg' && msgWork(x.ref) === ref).sort((a, b) => b.at - a.at)[0];
  if (!d || d.others || d.closed?.by === 'takeback' || now - d.at < TURN_ROW_MS) return null;
  return { key: `turn:${d.id}`, kind: 'turn', title: cutGist(d.gist, RUNNING_TITLE_MAX), startedAt: d.at };
}

/** The rows without what moves on every reply: a window is told again only when this changes. */
export const runningShape = (rows: readonly RunningRow[]): string => JSON.stringify(rows.map(({ lastLine: _l, ...r }) => r));
