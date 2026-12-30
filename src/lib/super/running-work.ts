import { getChat, heavyStepOf, openBackground, withoutStepShells, type ChatEntry } from '../assistant/chat-registry.js';
import { heavySlotDir } from '../builder-tools.js';
import { fastQueueDir, heavySlotQueueDir } from '../heavy-acquire.js';
import { readTickets } from '../heavy-queue.js';
import { lastLineOf } from './last-line.js';
import { childIsLive } from './live.js';
import { jobOfTask } from './member-work.js';
import { cutGist } from './owed.js';
import type { SuperState } from './types.js';

/**
 * What a Super works on now, whatever started it (owner 2026-12-26: a member said two jobs ran and
 * a third waited, and its Agenda showed none of them). ONE list, read by the window (`superView`
 * `runningNow`) and by the phone (the digest's `running`), so what a member says and what its
 * Agenda and Stage show agree:
 *   child    a job it gave out (its own background work counts: `step`);
 *   run      a run of its own, or of a routine it calls (a reply under a run's post, a schedule),
 *            and a background task of its own session that no single open job owns;
 *   message  his message under a post, or the Super Agent's job, in the member's own queue;
 *   turn     his message in the member's chat, not answered yet, while the member's session works or
 *            a task of that message runs: stopped, or answered without its mark, it is no work.
 * Only what is known for certain (owner's agent 2026-12-26): an open job is a row until it is closed
 * or answered; a task hangs under a job only as member-work.ts says. Nothing is read from turns.
 * The last three are a MEMBER's: the main Super's record lists its children only (what it does
 * itself is its chat; the Mac window has a member's job as a `teamToday` row, the phone has none).
 */
export interface RunningRow {
  /** A child's session id; else `run:…`, `task:…`, `msg:…`, `turn:…`. */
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
/** His chat message is a row only once it has been open this long, or a task runs for it: a quick
 *  answer never flickers through Working. */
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
const isMail = (q: RunningSource['queue'][number]): boolean => (q.kind === 'thread-job' || q.kind === 'request') && !!words(q);

/** The open tasks the step in the machine's line hangs under; empty when nothing tells which. */
function queuedTasks(e: ChatEntry, open: ReturnType<typeof openBackground>, now: number): Set<string> {
  const rest = new Set(withoutStepShells(open, heavyStepOf(e, now)?.shells).map((b) => b.id));
  return new Set(open.filter((b) => !rest.has(b.id)).map((b) => b.id));
}

/** The jobs a member has open: what it was handed and has not closed, and his chat messages it has
 *  not answered. What still waits in its queue, and a job main took back, is none. */
export function openJobs(s: Pick<RunningSource, 'queue' | 'owed'>): RunningRow[] {
  const mail = s.queue.filter((q) => isMail(q) && q.state !== 'pending' && q.state !== 'done' && !s.queue.some((x) => x.cancels && x.workOrigin === `main:${q.id}`));
  return [
    ...mail.map((q): RunningRow => ({ key: `msg:${q.id}`, kind: 'message', title: words(q), startedAt: q.createdAt })),
    ...(s.owed ?? []).filter((d) => d.kind === 'msg' && !d.others && !d.closed).map((d): RunningRow => ({ key: `turn:${d.id}`, kind: 'turn', title: cutGist(d.gist, RUNNING_TITLE_MAX), startedAt: d.at })),
  ];
}

function memberRows(contextRoot: string, s: RunningSource, member: string, now: number, queued: () => ReadonlySet<number>): RunningRow[] {
  const jobs = openJobs(s);
  const e = s.session ? getChat(s.session) : null;
  const tasks = e && e.status !== 'gone' ? openBackground(e, now) : [];
  const inLine = e && tasks.length && childStep(e, now, queued) === 'queue' ? queuedTasks(e, tasks, now) : new Set<string>();
  const loose: RunningRow[] = [];
  for (const b of tasks) {
    const step = inLine.has(b.id) ? 'queue' : 'background';
    const key = jobOfTask(s.session as string, b.id);
    const job = jobs.find((j) => j.key === key);
    if (job) { if (job.step !== 'queue') job.step = step; }
    else loose.push({ key: `task:${b.id}`, kind: 'run', title: cutGist(b.description || b.command || 'Background work', RUNNING_TITLE_MAX), startedAt: Date.parse(b.since) || now, step });
  }
  // His unanswered chat message is work only while the session works or a task runs for it.
  const busy = e?.status === 'working' || e?.status === 'asking';
  const live = jobs.filter((j) => j.kind !== 'turn' || j.step || busy);
  // Behind what it waits is known only when one job is open.
  const behind = live.length === 1 ? live[0].title : undefined;
  const waits = s.queue.filter((q) => isMail(q) && q.state === 'pending')
    .map((q): RunningRow => ({ key: `msg:${q.id}`, kind: 'message', title: words(q), startedAt: q.createdAt, step: 'waits', ...(behind ? { behind } : {}) }));
  const out = [...live.filter((j) => j.kind !== 'turn' || j.step || now - j.startedAt >= TURN_ROW_MS), ...loose, ...waits];
  try { out.push(...(runSource?.(contextRoot, member) ?? [])); } catch { /* a run that cannot be read is no row */ }
  return out;
}

/** The rows without what moves on every reply: a window is told again only when this changes. */
export const runningShape = (rows: readonly RunningRow[]): string => JSON.stringify(rows.map(({ lastLine: _l, ...r }) => r));
