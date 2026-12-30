// Orphaned chat children: a `claude -p` the dashboard server spawned outlived that server.
//
// Every chat child is its own process group on POSIX (agent-chat.ts `chatSpawnCommand`), so a
// signal to the server's group (the desktop shell's SIGTERM, then SIGKILL 1.5 s later) never
// reaches it. When the server died before ending its children (a SIGKILL, a crash, a shutdown
// that ran out of time), they were reparented to launchd (ppid 1) and kept working. The next
// server then resumed the same conversation and two processes wrote the same session and the
// same worktree.
//
// This is the backstop for that case, derived from what the OS says right now, never from a
// record: before a conversation is spawned again, the resume WAITS while a headless `claude` of
// this user still runs it outside this server, and does not spawn while it does. A copy whose turn
// runs is never signalled (owner 2026-11-30: wait for it, never kill it): it cannot be adopted
// either, its stdin was the dead server's pipe, so nothing can reach it; it ends on its own at its
// turn's end. Unless it left a command in the background: then it lives as long as that command,
// so a copy PROVEN finished is ended (orphan-close.ts), and the owner can end one by hand
// ({@link closeEarlierCopy}). An unreadable process table fails open (the spawn goes ahead).
//
// Field 2026-11-29 (child 2f2215d4, a relaunch at load ~120): the old copy was missed three ways,
// each closed here. (1) It ran under the tab's FIRST id (`--session-id 2f2215d4`) while the tab had
// rotated through handoffs to d2403a44: the process's own env (`DREAMCONTEXT_TAB_SESSION`, set at
// every chat spawn) names the tab whatever its argv says. (2) Its old server can still be alive
// while the window restores its tabs, so its copies are not yet ppid 1: a copy whose env names a
// dashboard server other than this one is a twin too. (3) `ps` under that load ran past its 5 s
// ceiling and the check failed open: it gets a longer ceiling and one retry. And the server's own
// resumes (a headless child or Super, no window) never asked at all: they go through
// {@link awaitTwinsGone} like the window's.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { clearOpenMark, openMarkAt, resolveAgentSession, writeOpenMark } from '../lib/agent-session-map.js';
import { liveTranscriptPath } from '../lib/transcript-locate.js';
import { allClosable, closeCopies, finishedStamp, type CloseDeps } from './orphan-close.js';
import { TABLE_ARGS, createRunPs, isOwnerClaude, parseEnvLines, parseProcTable, type EnvMarkers, type ProcRow, type RunPs } from '../lib/orphan-processes.js';

const execFileAsync = promisify(execFile);

/** `ps` for this check: a resume waits for it, and a relaunch is the machine's busiest minute
 *  (field: load ~120, where the shared 5 s ceiling failed open and let the twin spawn). */
const PATIENT_PS_MS = 20_000;
/** How often a waiting resume looks again. */
const TWIN_POLL_MS = 3_000;
/** `ps` with a deadline that holds: `execFile`'s own timeout only signals, and a `ps` stuck in the
 *  kernel (an overloaded, swapping Mac) does not exit on it. Field 2026-12-24: two resumes with a
 *  20 s limit each waited 55 and 61 s, and were let go in the same millisecond. */
export function withDeadline(run: RunPs, ms: number): RunPs {
  return (args, okCodes) => new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error('ps did not answer in time')), ms);
    run(args, okCodes).then(done, fail).finally(() => clearTimeout(t));
  });
}
export const patientPs: RunPs = withDeadline(createRunPs((file, args, opts) => execFileAsync(file, [...args], { ...opts, timeout: PATIENT_PS_MS, encoding: 'utf8' })), PATIENT_PS_MS + 500);

/**
 * The copies of one conversation running outside this server: this user's `claude` executable
 * running stream-json (what only a server spawns; a terminal `claude` the owner started has no
 * stream-json), never a `--fork-session` (a fork writes a conversation of its own), never this
 * server's own child (`liveConversations` decides those). It runs one of `ids` when its argv
 * carries `--resume <id>` / `--session-id <id>` as exact tokens, or its env names one as its tab
 * (`DREAMCONTEXT_TAB_SESSION`: the tab's first id survives every rotation in its argv).
 * It is outside this server when its parent is launchd (ppid 1), or its env names a dashboard
 * server and not this one (an old server still on its way out). Without readable env, only
 * ppid 1 counts, as before. `selfPid` (this server) is never returned.
 */
export function orphanCopies(rows: Iterable<ProcRow>, ids: readonly string[], uid: number, selfPid = process.pid, env?: ReadonlyMap<number, EnvMarkers>): number[] {
  const wanted = new Set(ids.filter((id) => !!id));
  if (wanted.size === 0) return [];
  const out: number[] = [];
  for (const r of rows) {
    if (!isChatCopy(r, uid, selfPid)) continue;
    const argv = r.args.trim().split(/\s+/);
    const m = env?.get(r.pid);
    const markers = m?.readable ? m : null;
    let runs = !!markers && markers.tabIds.some((t) => wanted.has(t));
    for (let i = 0; !runs && i < argv.length - 1; i++) {
      if ((argv[i] === '--resume' || argv[i] === '--session-id') && wanted.has(argv[i + 1])) runs = true;
    }
    if (!runs) continue;
    const elsewhere = r.ppid === 1 || (!!markers && markers.serverPids.length > 0 && !markers.serverPids.includes(selfPid));
    if (elsewhere) out.push(r.pid);
  }
  return out;
}

/** A headless chat `claude` of this user that this server did not spawn (and that is not a fork). */
function isChatCopy(r: ProcRow, uid: number, selfPid: number): boolean {
  if (r.pid <= 1 || r.pid === selfPid || r.ppid === selfPid || r.uid !== uid) return false;
  if (!isOwnerClaude(r)) return false;
  const argv = r.args.trim().split(/\s+/);
  return argv.includes('stream-json') && !argv.includes('--fork-session');
}

export interface TwinDeps {
  platform?: NodeJS.Platform;
  runPs?: RunPs;
  uid?: number;
  /** This server's pid (tests). */
  selfPid?: number;
  log?: (msg: string) => void;
  /** Tests: the pause between looks. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Tests: share `runPs`'s look the way the server's own `ps` is shared. */
  shared?: boolean;
  /** Tests: where a conversation's transcript is. */
  transcriptOf?: (contextRoot: string, id: string) => string | null;
  /** Tests: is this pid still running. */
  alive?: (pid: number) => boolean;
  /** The longest this caller stands waiting for one slow look (absent = until it ends). Past it
   *  the answer is false ("ask again") and the look goes on for the next ask. */
  lookMs?: number;
  /** A window's or the phone's open: a brand-new chat goes ahead at once ({@link neverRan}). The
   *  headless starts do not say this: a Super's record names its id before its first turn ran, so
   *  they look even when nothing knows the id yet. */
  newGoesAhead?: boolean;
}

/** The table, asked twice before giving up: one slow `ps` must not let a twin spawn. */
export async function readTable(run: RunPs): Promise<Map<number, ProcRow> | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const rows = parseProcTable(await run(TABLE_ARGS, [0]));
      if (rows && rows.size > 0) return rows;
    } catch { /* asked once more, then fail open */ }
  }
  return null;
}

/**
 * The pids of the copies of these conversations running outside this server right now
 * (read only: `ps`, never a signal). Null = the table could not be read (fail open). win32 has
 * no reparenting to launchd (its children live in the server's job object): always none there.
 */
export async function findTwinCopies(ids: readonly string[], deps: TwinDeps = {}): Promise<number[] | null> {
  if ((deps.platform ?? process.platform) === 'win32') return [];
  if (!ids.some((id) => !!id)) return [];
  return copiesIn(await readLook(deps), ids, deps);
}

/** What one look at the process table saw. It names no conversation: any resume can read it.
 *  `whole`: the env of every candidate was read too (without it an old server's live copy is missed). */
interface Look { rows: Map<number, ProcRow>; env?: Map<number, EnvMarkers>; whole: boolean }

function copiesIn(look: Look | null, ids: readonly string[], deps: TwinDeps): number[] | null {
  return look && orphanCopies(look.rows.values(), ids, deps.uid ?? process.getuid?.() ?? -1, deps.selfPid ?? process.pid, look.env);
}

async function readLook(deps: TwinDeps): Promise<Look | null> {
  const run = deps.runPs ?? patientPs;
  const uid = deps.uid ?? process.getuid?.() ?? -1;
  const selfPid = deps.selfPid ?? process.pid;
  const rows = await readTable(run);
  if (!rows) return null;
  // The env of the few headless claudes not ours: it names their tab and their server.
  const candidates = [...rows.values()].filter((r) => isChatCopy(r, uid, selfPid)).map((r) => r.pid);
  let env: Map<number, EnvMarkers> | undefined;
  let whole = true;
  if (candidates.length) {
    try {
      env = parseEnvLines(await run(['-wwE', '-o', 'pid=,command=', '-p', candidates.join(',')], [0, 1]), rows);
    } catch { env = undefined; whole = false; /* argv and ppid 1 still decide */ }
  }
  return { rows, env, whole };
}

/** The ids a resume of `resumeId` / a fresh `sessionId` answers for: the tab's pin, the
 *  conversation it rotated to, and a fresh pin. */
export function resumeIds(contextRoot: string, resumeId: string, sessionId = ''): string[] {
  let mapped = '';
  try { mapped = resumeId ? resolveAgentSession(contextRoot, resumeId) : ''; } catch { mapped = ''; }
  return [resumeId, mapped, sessionId].filter((id) => !!id);
}

/** How long a finished look answers the next FIRST look of a conversation that stood waiting on it.
 *  A window that gave up on a slow look asks again on its backoff (1-30 s) and finds the answer
 *  here, instead of starting the wait over. Only a "nothing runs it" is kept: a copy it saw may
 *  have ended since, so that is looked for again. */
const LOOK_KEPT_MS = 30_000;
/** One look at the table for the whole server, with the conversations that stood waiting on it.
 *  `startedAt` null: it waits for the one in flight to end. */
interface SharedLook { startedAt: number | null; landedAt: number | null; asked: Set<string>; done: Promise<Look | null>; look: Look | null }
/** ONE look runs at a time, and at most one waits behind it: every resume, of any conversation,
 *  shares them (a relaunch restores many tabs at once, and each `ps` is load the next is slowed by). */
let flying: SharedLook | null = null;
let queued: SharedLook | null = null;
let landed: SharedLook | null = null;
const keyOf = (ids: readonly string[]): string => [...ids].sort().join(',');

function newLook(after: Promise<unknown> | null, deps: TwinDeps): SharedLook {
  const s: SharedLook = { startedAt: null, landedAt: null, asked: new Set(), done: Promise.resolve(null), look: null };
  const run = async (): Promise<Look | null> => {
    s.startedAt = Date.now();
    flying = s;
    if (queued === s) queued = null;
    s.look = await readLook(deps).catch(() => null);
    s.landedAt = Date.now();
    landed = s;
    flying = null;
    return s.look;
  };
  s.done = after ? after.then(run, run) : run();
  return s;
}

/** When a conversation was last touched: `writtenAt` its transcript (null = it has none), `openedAt`
 *  the mark some server put down when it started a child on it (null = no child is open). */
interface Touched { writtenAt: number | null; openedAt: number | null }

/** Does this look speak for a conversation? What it saw is as old as its start, so one written or
 *  opened since then may run elsewhere behind it (an idle child writes nothing: its mark tells). A
 *  conversation nobody asked it about needs a transcript to prove it was not. */
function speaksFor(s: SharedLook, key: string, t: Touched): boolean {
  if (s.startedAt === null) return true;
  if (t.openedAt !== null && t.openedAt >= s.startedAt) return false;
  return t.writtenAt === null ? s.asked.has(key) : t.writtenAt < s.startedAt;
}

function sharedLook(key: string, touched: Touched, deps: TwinDeps): Promise<Look | null> {
  const s = !flying ? queued ?? newLook(null, deps)
    : speaksFor(flying, key, touched) ? flying
      : (queued ??= newLook(flying.done, deps));
  s.asked.add(key);
  return s.done;
}

/** The copies of `ids` (null = unreadable), the look behind it and whether that was whole. */
interface Answer { pids: number[] | null; whole: boolean; look: Look | null }

async function lookOnce(contextRoot: string, ids: readonly string[], deps: TwinDeps, first: boolean): Promise<Answer> {
  if ((deps.platform ?? process.platform) === 'win32') return { pids: [], whole: true, look: null };
  // A copy it saw is noted HERE, as the look lands: whoever asked may have stopped waiting by then,
  // and the next ask must still know.
  const answer = (look: Look | null): Answer => {
    const pids = copiesIn(look, ids, deps);
    if (pids?.length) doubt(ids, pids);
    return { pids, whole: !!look?.whole, look };
  };
  if (deps.runPs && !deps.shared) return answer(await readLook(deps).catch(() => null)); // tests: their own table
  const key = keyOf(ids);
  const marks = ids.map((id) => openMarkAt(contextRoot, id)).filter((at) => at !== null);
  const touched: Touched = {
    writtenAt: lastWrittenAt(contextRoot, ids, deps.transcriptOf ?? liveTranscriptPath),
    openedAt: marks.length ? Math.max(...marks) : null,
  };
  if (first && landed?.landedAt && Date.now() - landed.landedAt < LOOK_KEPT_MS && landed.asked.has(key) && speaksFor(landed, key, touched)) {
    const kept = answer(landed.look);
    // For a conversation whose copy was seen, only a whole look ends the wait: look again.
    if (!kept.pids?.length && (kept.whole || !seenAlive(ids, deps))) return kept;
  }
  return answer(await sharedLook(key, touched, deps));
}

/** When any of these conversations was last written (null = none has a transcript). */
function lastWrittenAt(contextRoot: string, ids: readonly string[], transcriptOf: (root: string, id: string) => string | null): number | null {
  let at: number | null = null;
  for (const id of ids) {
    try {
      const file = transcriptOf(contextRoot, id);
      if (file) at = Math.max(at ?? 0, statSync(file).mtimeMs);
    } catch { /* gone meanwhile */ }
  }
  return at;
}

/** Conversations whose last process was THIS server's own child, and when it exited. */
const ownExits = new Map<string, number>();
const MAX_OWN_EXITS = 2_000;
/** Conversations a copy may still run elsewhere, with the pids looks saw running them (none = let go
 *  on a look that failed or was half read). Their child's exit proves nothing ({@link lastRanHere}),
 *  until a whole look finds no copy. Kept here and not by the ask: a window's wait is many short ones. */
const doubted = new Map<string, ReadonlySet<number>>();
function doubt(ids: readonly string[], pids: readonly number[]): void {
  for (const id of ids) {
    doubted.set(id, new Set([...(doubted.get(id) ?? []), ...pids]));
    ownExits.delete(id);
  }
}
const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
};
/** A copy a look saw is still there. Asked of the kernel, not of `ps`: a copy that ended while `ps`
 *  hangs must not keep its conversation shut (signal 0 only asks, it signals nothing). */
function seenAlive(ids: readonly string[], deps: TwinDeps): boolean {
  return ids.some((id) => [...(doubted.get(id) ?? [])].some(deps.alive ?? pidAlive));
}
/** The transcript's clock and ours may differ by a rounding. */
const OWN_EXIT_GRACE_MS = 1_000;

/** This server's child for these conversations exited (agent-chat.ts, on the process's close). */
export function noteOwnChatExit(ids: readonly string[], at = Date.now()): void {
  if (ids.some((id) => doubted.has(id))) return;
  for (const id of ids) {
    if (!id) continue;
    ownExits.delete(id);
    ownExits.set(id, at);
  }
  while (ownExits.size > MAX_OWN_EXITS) ownExits.delete(ownExits.keys().next().value!);
}

/**
 * This server started a child on these conversations. A mark on disk says so to every other server
 * while it lives: a child nobody has typed to yet writes no transcript, so without the mark another
 * server would think nobody runs it. The returned call ends it (the child's exit): it takes away
 * only its own mark, never a later child's. A mark left by a crash costs one look, no more.
 */
export function noteOwnChatStart(contextRoot: string | null, ids: readonly string[]): (alsoHeld?: readonly string[]) => void {
  const held = [...new Set(ids.filter((id) => !!id))];
  const token = randomUUID();
  if (contextRoot) for (const id of held) writeOpenMark(contextRoot, id, token);
  return (alsoHeld = []) => {
    if (contextRoot) for (const id of held) clearOpenMark(contextRoot, id, token);
    noteOwnChatExit([...held, ...alsoHeld]);
  };
}

/**
 * Nobody else is running it: its last process was this server's own, it exited, no server has a
 * child open on it now, and nothing has written the conversation since. An earlier server's copy was
 * looked for before that child started. So the everyday reopen (a chat parked or reaped while idle)
 * asks the process table nothing.
 */
function lastRanHere(contextRoot: string, id: string, ids: readonly string[], transcriptOf: (root: string, id: string) => string | null): boolean {
  const at = ownExits.get(id);
  if (at === undefined || ids.some((i) => doubted.has(i) || openMarkAt(contextRoot, i) !== null)) return false;
  const writtenAt = lastWrittenAt(contextRoot, ids, transcriptOf);
  return writtenAt !== null && writtenAt <= at + OWN_EXIT_GRACE_MS;
}

/** A new chat's own id that nothing knows: no transcript, no server has it open, no look saw it. So
 *  there is no copy to wait for, and an open that carries the chat's first words (their ticket works
 *  once) is never turned away over a slow process table. */
function neverRan(contextRoot: string, ids: readonly string[], transcriptOf: (root: string, id: string) => string | null): boolean {
  return !ids.some((id) => doubted.has(id) || openMarkAt(contextRoot, id) !== null) && lastWrittenAt(contextRoot, ids, transcriptOf) === null;
}

/** Tests only. */
export function _resetTwinLooksForTests(): void { flying = null; queued = null; landed = null; ownExits.clear(); doubted.clear(); }

/**
 * Every resume of a conversation (the window's socket, the server's headless child or Super)
 * asks this first. True = no copy runs it outside this server, so the spawn may go ahead; an
 * unreadable table on the FIRST look fails open, as before this check existed. While a copy
 * runs, it waits, looking again every few seconds, up to `maxMs` (0 = one look); still running
 * then = false, and the caller does NOT spawn (it refuses, and is asked again later). Once a copy
 * was seen, by any ask, an unreadable or half-read table is not "ended": the spawn goes once a whole
 * look finds no copy, or the seen process itself is gone.
 * A copy whose turn is over and that only waits for a background command is ended meanwhile
 * (orphan-close.ts); any other is never signalled. Never throws. A conversation whose last process
 * was this server's own asks nothing ({@link lastRanHere}).
 */
export async function awaitTwinsGone(contextRoot: string, resumeId: string, sessionId: string, maxMs: number, deps: TwinDeps = {}): Promise<boolean> {
  const ids = resumeIds(contextRoot, resumeId, sessionId);
  if (!ids.length) return true;
  if (resumeId && !sessionId && lastRanHere(contextRoot, resumeId, ids, deps.transcriptOf ?? liveTranscriptPath)) return true;
  if (!resumeId && deps.newGoesAhead && neverRan(contextRoot, ids, deps.transcriptOf ?? liveTranscriptPath)) return true;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
  const until = now() + maxMs;
  let said = false;
  for (let first = true; ; first = false) {
    const look = lookOnce(contextRoot, ids, deps, first);
    const got = deps.lookMs === undefined ? await look : await within(look, deps.lookMs);
    if (got === 'late') return false;
    const { pids, whole, look: seen } = got;
    if (!pids?.length) {
      if (pids && whole) {
        if (said || ids.some((id) => doubted.get(id)?.size)) log(`[agent-chat] the earlier copy of ${ids.join(', ')} ended: resuming now.`);
        for (const id of ids) doubted.delete(id);
        return letGo(ids);
      }
      // Unreadable or half read: with no copy seen (by any ask), or the seen one gone, it fails
      // open, no worse than before this check existed.
      if (!seenAlive(ids, deps)) { doubt(ids, []); return letGo(ids); }
    } else {
      if (!said) {
        said = true;
        log(`[agent-chat] ${ids.join(', ')} still runs in a process an earlier server left (pid ${pids.join(', ')}): waiting for it to end, never a second writer.`);
      }
      // In the background: a window's ask is answered now, and its next one finds the copy gone.
      if (seen) void closeCopies(contextRoot, ids, seen, pids, {}, closeDeps(deps));
    }
    if (now() >= until) return false;
    await sleep(Math.min(TWIN_POLL_MS, Math.max(0, until - now())));
  }
}

const closeDeps = (deps: TwinDeps): CloseDeps => ({
  look: () => readLook(deps).catch(() => null),
  ...(deps.uid === undefined ? {} : { uid: deps.uid }),
  ...(deps.log ? { log: deps.log } : {}),
});

/** What a waiting chat waits for: no earlier process, one whose turn is over (it is being closed),
 *  or one that still works, as far as anyone can prove. `closable`: the owner's press can end it. */
export interface EarlierCopy { state: 'none' | 'finished' | 'running'; closable: boolean }

/** The earlier copies of a conversation an open was refused over ({@link awaitTwinsGone} saw them);
 *  null = none is left. The process table is read only while a seen one still runs. */
async function earlierCopies(contextRoot: string, ids: readonly string[], deps: TwinDeps): Promise<{ look: Look | null; pids: number[] } | null> {
  if ((deps.platform ?? process.platform) === 'win32' || !seenAlive(ids, deps)) return null;
  const look = await readLook(deps).catch(() => null);
  const pids = copiesIn(look, ids, deps);
  return pids && !pids.length ? null : { look, pids: pids ?? [] };
}

/** Why a chat still waits, for its notice. Reads only. */
export async function earlierCopy(contextRoot: string, id: string, deps: TwinDeps = {}): Promise<EarlierCopy> {
  const ids = resumeIds(contextRoot, id);
  const found = await earlierCopies(contextRoot, ids, deps);
  if (!found) return { state: 'none', closable: false };
  const { look, pids } = found;
  if (!look) return { state: 'running', closable: false };
  const done = await Promise.all(pids.map((p) => finishedStamp(contextRoot, look.rows.get(p)!, look.env?.get(p), ids)));
  return { state: done.every((d) => d !== null) ? 'finished' : 'running', closable: allClosable(look, pids, deps.uid) };
}

/**
 * The owner pressed "Close it and continue" (routes/earlier-copy.ts proves it was him). A copy that
 * still works is ended only when he said so (`running`): else `running`, and he is asked. `refused`:
 * it is not provably this conversation's own orphan, or it did not end.
 */
export async function closeEarlierCopy(contextRoot: string, id: string, running: boolean, deps: TwinDeps = {}): Promise<'gone' | 'running' | 'refused'> {
  const ids = resumeIds(contextRoot, id);
  const found = await earlierCopies(contextRoot, ids, deps);
  if (!found) return 'gone';
  const { look, pids } = found;
  if (!look || !allClosable(look, pids, deps.uid)) return 'refused';
  if (await closeCopies(contextRoot, ids, look, pids, { running }, closeDeps(deps))) return 'gone';
  return running ? 'refused' : 'running';
}

/** The spawn goes ahead. A kept look lets a conversation go once: the next open looks again. */
function letGo(ids: readonly string[]): true {
  landed?.asked.delete(keyOf(ids));
  return true;
}

function within<T>(p: Promise<T>, ms: number): Promise<T | 'late'> {
  return new Promise((done, fail) => {
    const t = setTimeout(() => done('late'), ms);
    p.then(done, fail).finally(() => clearTimeout(t));
  });
}
