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
// this user still runs it outside this server, and does not spawn while it does. The copy is
// never signalled (owner 2026-11-30: wait for it, never kill it): it cannot be adopted either,
// its stdin was the dead server's pipe, so nothing can reach it; it ends on its own at its turn's
// end. An unreadable process table fails open (the spawn goes ahead, as it always did).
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
import { promisify } from 'node:util';
import { resolveAgentSession } from '../lib/agent-session-map.js';
import { TABLE_ARGS, createRunPs, isOwnerClaude, parseEnvLines, parseProcTable, type EnvMarkers, type ProcRow, type RunPs } from '../lib/orphan-processes.js';

const execFileAsync = promisify(execFile);

/** `ps` for this check: a resume waits for it, and a relaunch is the machine's busiest minute
 *  (field: load ~120, where the shared 5 s ceiling failed open and let the twin spawn). */
const PATIENT_PS_MS = 20_000;
/** How often a waiting resume looks again. */
const TWIN_POLL_MS = 3_000;
const patientPs: RunPs = createRunPs((file, args, opts) => execFileAsync(file, [...args], { ...opts, timeout: PATIENT_PS_MS, encoding: 'utf8' }));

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
}

/** The table, asked twice before giving up: one slow `ps` must not let a twin spawn. */
async function readTable(run: RunPs): Promise<Map<number, ProcRow> | null> {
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
  const run = deps.runPs ?? patientPs;
  const uid = deps.uid ?? process.getuid?.() ?? -1;
  const selfPid = deps.selfPid ?? process.pid;
  const rows = await readTable(run);
  if (!rows) return null;
  // The env of the few headless claudes not ours: it names their tab and their server.
  const candidates = [...rows.values()].filter((r) => isChatCopy(r, uid, selfPid)).map((r) => r.pid);
  let env: Map<number, EnvMarkers> | undefined;
  if (candidates.length) {
    try {
      env = parseEnvLines(await run(['-wwE', '-o', 'pid=,command=', '-p', candidates.join(',')], [0, 1]), rows);
    } catch { env = undefined; /* argv and ppid 1 still decide */ }
  }
  return orphanCopies(rows.values(), ids, uid, selfPid, env);
}

/** The ids a resume of `resumeId` / a fresh `sessionId` answers for: the tab's pin, the
 *  conversation it rotated to, and a fresh pin. */
export function resumeIds(contextRoot: string, resumeId: string, sessionId = ''): string[] {
  let mapped = '';
  try { mapped = resumeId ? resolveAgentSession(contextRoot, resumeId) : ''; } catch { mapped = ''; }
  return [resumeId, mapped, sessionId].filter((id) => !!id);
}

/** One look per conversation at a time: every waiter of the same ids shares the `ps` in flight
 *  (review: a relaunch restores many tabs at once, and a `ps` each is load the check then fails on). */
const looking = new Map<string, Promise<number[] | null>>();

function lookOnce(ids: readonly string[], deps: TwinDeps): Promise<number[] | null> {
  if (deps.runPs) return findTwinCopies(ids, deps).catch(() => null); // tests: their own table
  const key = [...ids].sort().join(',');
  const inFlight = looking.get(key);
  if (inFlight) return inFlight;
  const p = findTwinCopies(ids, deps).catch(() => null).finally(() => { looking.delete(key); });
  looking.set(key, p);
  return p;
}

/**
 * Every resume of a conversation (the window's socket, the server's headless child or Super)
 * asks this first. True = no copy runs it outside this server, so the spawn may go ahead; an
 * unreadable table on the FIRST look fails open, as before this check existed. While a copy
 * runs, it waits, looking again every few seconds, up to `maxMs` (0 = one look); still running
 * then = false, and the caller does NOT spawn (it refuses, and is asked again later). Once a copy
 * was seen, only a table that reads it gone lets the spawn go: an unreadable one is not "ended".
 * Never signals a process. Never throws.
 */
export async function awaitTwinsGone(contextRoot: string, resumeId: string, sessionId: string, maxMs: number, deps: TwinDeps = {}): Promise<boolean> {
  const ids = resumeIds(contextRoot, resumeId, sessionId);
  if (!ids.length) return true;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
  const until = now() + maxMs;
  let seen = false;
  for (;;) {
    const pids = await lookOnce(ids, deps);
    if (pids === null && !seen) return true; // fail open: no worse than before this check existed
    if (pids && pids.length === 0) {
      if (seen) log(`[agent-chat] the earlier copy of ${ids.join(', ')} ended: resuming now.`);
      return true;
    }
    if (pids && !seen) {
      seen = true;
      log(`[agent-chat] ${ids.join(', ')} still runs in a process an earlier server left (pid ${pids.join(', ')}): waiting for it to end, never a second writer.`);
    }
    if (now() >= until) return false;
    await sleep(Math.min(TWIN_POLL_MS, Math.max(0, until - now())));
  }
}
