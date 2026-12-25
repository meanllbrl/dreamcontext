// The end of an earlier chat process that has nothing left to do but wait.
//
// A server that dies hard leaves its `claude` children behind (orphan-chats.ts). One whose turn is
// OVER, kept alive only by a command it left in the background, never ends by itself for as long as
// that command runs, and its stdin died with its server: nobody can write to it, and its chat waits
// for it without end (field 2026-12-25: 24 minutes, until the owner killed it by hand). That one
// copy is ended here, with the command it waited for, and the chat goes on in a new process.
//
// A copy whose turn still RUNS is never ended on the server's own account: owner 2026-11-30, wait
// for it, never kill it. Everything that cannot be PROVEN finished counts as running. Only the
// owner's own press (`running: true`, routes/earlier-copy.ts) ends one of those.
//
// Before every signal the process is proven again to be that conversation's own: the same pid, start
// time and command line, this user's, handed to launchd, and its server gone.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { agentSessionMapped, resolveAgentSession } from '../lib/agent-session-map.js';
import { isDashboardLooking, type EnvMarkers, type ProcRow } from '../lib/orphan-processes.js';
import { readTail } from '../lib/super/transcript-tail.js';
import { MAX_READ_BYTES } from '../lib/super/types.js';
import { findTranscriptBySessionId } from '../lib/transcript-locate.js';

/** Two looks at a finished conversation this far apart must find it unchanged. */
const SETTLE_MS = 3_000;
/** A turn with no mark that its Stop hooks ended counts as over after this much silence (the
 *  longest a hook may run). */
const HOOKS_MAX_MS = 10 * 60_000;
/** SIGTERM, then this long before SIGKILL. */
const TERM_GRACE_MS = 8_000;
const POLL_MS = 200;
/** A cut nobody came back for is forgotten after this long. */
const CUT_KEPT_MS = 24 * 60 * 60_000;

/** One look at the process table: every row, and the env markers of the chat processes not ours. */
export interface CopyLook { rows: Map<number, ProcRow>; env?: Map<number, EnvMarkers> }

export interface CloseDeps {
  /** A fresh look at the process table; null = unreadable. */
  look: () => Promise<CopyLook | null>;
  uid?: number;
  log?: (msg: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Tests: where a conversation's own transcript is (no map followed). */
  fileOf?: (id: string) => string | null;
  /** Tests: the signal. */
  signal?: (pid: number, sig: NodeJS.Signals | 0) => void;
}

const same = (a: ProcRow | undefined, b: ProcRow): boolean =>
  !!a && a.pid === b.pid && a.uid === b.uid && a.lstart === b.lstart && a.args === b.args;

/** May this copy be ended at all? This user's, handed to launchd, its own server gone for sure. */
function closable(look: CopyLook, pid: number, uid: number): ProcRow | null {
  const r = look.rows.get(pid);
  const env = look.env?.get(pid);
  if (!r || r.pid <= 1 || r.uid !== uid || r.ppid !== 1 || !env?.readable || !env.serverPids.length) return null;
  if (!Number.isFinite(Date.parse(r.lstart))) return null;
  for (const s of env.serverPids) {
    const server = look.rows.get(s);
    if (server && isDashboardLooking(server)) return null;
  }
  return r;
}

/** Everything the process started, whichever group it sits in (its shells lead groups of their own). */
function descendantsOf(rows: ReadonlyMap<number, ProcRow>, pid: number): ProcRow[] {
  const under = new Set([pid]);
  const out: ProcRow[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows.values()) {
      if (under.has(r.pid) || !under.has(r.ppid)) continue;
      under.add(r.pid);
      out.push(r);
      grew = true;
    }
  }
  return out;
}

// ─── Is its turn over? ───────────────────────────────────────────────────────

/** The conversations a copy may be writing: what its argv and its tab name, and where the tab
 *  went since; `own` is what its argv names. Null = where it writes is not known: its tab is not in
 *  the map, or its argv names no conversation (a `claude -p` the chat's agent started from its shell
 *  inherits the chat's tab, and the chat's transcript says nothing about that run). */
function conversationsOf(contextRoot: string, row: ProcRow, env: EnvMarkers | undefined, ids: readonly string[]): { all: string[]; own: string[] } | null {
  const tabs = env?.tabIds ?? [];
  if (tabs.some((t) => !agentSessionMapped(contextRoot, t))) return null;
  const argv = row.args.trim().split(/\s+/);
  const own = argv.filter((_a, i) => argv[i - 1] === '--resume' || argv[i - 1] === '--session-id');
  if (!own.length) return null;
  return { own, all: [...new Set([...ids, ...tabs, ...own].flatMap((id) => [id, resolveAgentSession(contextRoot, id)]).filter((id) => !!id))] };
}

/** The newest turn in this transcript, when it ended for good: when, and whether its Stop hooks are
 *  done too. Null = it runs, or cannot be read. */
async function lastTurn(path: string, sidechain: boolean): Promise<{ endedAt: number; hooksDone: boolean } | null> {
  const tail = await readTail(path, MAX_READ_BYTES);
  if (!tail.text.endsWith('\n')) return null; // a line is being written
  const lines = tail.text.split('\n');
  let hooksDone = false;
  for (let i = lines.length - 1; i >= (tail.truncated ? 1 : 0); i--) {
    if (!lines[i]!.trim()) continue;
    let o: { type?: unknown; subtype?: unknown; isSidechain?: unknown; isApiErrorMessage?: unknown; timestamp?: unknown; message?: { model?: unknown; stop_reason?: unknown } } | null;
    try { o = JSON.parse(lines[i]!) as typeof o; } catch { return null; }
    if (!o || typeof o !== 'object') return null;
    // Something was queued behind the turn: the next one starts, or has started.
    if (o.type === 'queue-operation') return null;
    if (o.type === 'system' && o.subtype === 'stop_hook_summary') { hooksDone = true; continue; }
    if ((o.type !== 'user' && o.type !== 'assistant') || (!sidechain && o.isSidechain === true)) continue;
    if (o.type === 'user' || o.isApiErrorMessage === true || o.message?.model === '<synthetic>' || o.message?.stop_reason !== 'end_turn') return null;
    const endedAt = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : Number.NaN;
    return Number.isFinite(endedAt) ? { endedAt, hooksDone } : null;
  }
  return null;
}

/** The sub-agent transcripts of a conversation (`<id>/subagents/`, any depth). */
function subagentFiles(transcript: string): string[] {
  const dir = join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[];
  try { names = readdirSync(dir, { recursive: true }) as string[]; } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => /(?:^|\/)agent-[^/]*\.jsonl$/.test(n)).map((n) => join(dir, n));
}

/**
 * Is this copy's turn over, with only a command left in the background? A stamp of everything read
 * (the same stamp in a second look = nothing moved), or null: it runs, or nothing proves that it
 * does not. Over = every conversation it wrote since it started ends in a finished reply with
 * nothing queued behind it and its Stop hooks done, and every sub-agent it started ended too.
 */
export async function finishedStamp(contextRoot: string, row: ProcRow, env: EnvMarkers | undefined, ids: readonly string[], deps: Pick<CloseDeps, 'fileOf' | 'now'> = {}): Promise<string | null> {
  try {
    const startedAt = Date.parse(row.lstart);
    const conversations = conversationsOf(contextRoot, row, env, ids);
    if (!Number.isFinite(startedAt) || !conversations) return null;
    const fileOf = deps.fileOf ?? ((id: string) => findTranscriptBySessionId([id]));
    if (!conversations.own.every((id) => fileOf(id))) return null; // what it writes was not found
    const files = [...new Set(conversations.all.map(fileOf).filter((f): f is string => !!f))];
    const stamp: string[] = [];
    for (const file of files) {
      const at = statSync(file);
      if (at.mtimeMs < startedAt) continue; // not written by this process
      const turn = await lastTurn(file, false);
      if (!turn || turn.endedAt < startedAt) return null;
      if (!turn.hooksDone && (deps.now ?? Date.now)() - at.mtimeMs < HOOKS_MAX_MS) return null;
      stamp.push(`${file}:${at.size}:${at.mtimeMs}`);
      for (const sub of subagentFiles(file)) {
        const s = statSync(sub);
        if (s.mtimeMs < startedAt) continue;
        if (!(await lastTurn(sub, true))) return null;
        stamp.push(`${sub}:${s.size}:${s.mtimeMs}`);
      }
    }
    return stamp.length ? stamp.sort().join('\n') : null;
  } catch { return null; }
}

// ─── What its chat is told ───────────────────────────────────────────────────

/** What was cut with a closed copy: only a background command, or a running turn (the owner's press). */
export type CutKind = 'background' | 'turn';
const cuts = new Map<string, { kind: CutKind; at: number; ids: readonly string[] }>();

function noteCut(ids: readonly string[], kind: CutKind): void {
  const now = Date.now();
  for (const [id, c] of cuts) if (now - c.at > CUT_KEPT_MS) cuts.delete(id);
  for (const id of ids) cuts.set(id, { kind, at: now, ids });
}

/** What was cut off when this conversation's earlier process was closed, answered ONCE: the next
 *  process that runs it takes it and is told (agent-chat.ts). Null = nothing was. */
export function takeCut(ids: readonly string[]): CutKind | null {
  const cut = ids.map((id) => cuts.get(id)).find((c) => !!c);
  if (!cut) return null;
  for (const id of cut.ids) cuts.delete(id);
  return cut.kind;
}

// ─── The close ───────────────────────────────────────────────────────────────

const kill = (pid: number, sig: NodeJS.Signals | 0): void => { process.kill(pid, sig); };

async function endCopy(contextRoot: string, ids: readonly string[], first: CopyLook, pid: number, evenRunning: boolean, deps: CloseDeps): Promise<boolean> {
  const uid = deps.uid ?? process.getuid?.() ?? -1;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
  const signal = deps.signal ?? kill;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const alive = (p: number): boolean => { try { signal(p, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; } };
  const goneIn = async (p: number, ms: number): Promise<boolean> => {
    for (let waited = 0; alive(p); waited += POLL_MS) { if (waited >= ms) return false; await sleep(POLL_MS); }
    return true;
  };
  const row = closable(first, pid, uid);
  if (!row) return false;
  const stamp = await finishedStamp(contextRoot, row, first.env?.get(pid), ids, deps);
  if (!evenRunning) {
    if (!stamp) return false;
    await sleep(SETTLE_MS);
  }
  // Right before the signal: the same process, still an orphan, and still nothing moved.
  const look = await deps.look();
  const now = look && closable(look, pid, uid);
  if (!look || !now || !same(now, row)) return false;
  const still = await finishedStamp(contextRoot, now, look.env?.get(pid), ids, deps);
  if (!evenRunning && still !== stamp) return false;
  const under = descendantsOf(look.rows, pid);
  log(`[agent-chat] closing the earlier process of ${ids.join(', ')} (pid ${pid}): ${still ? 'its turn is over, only a background command was left' : 'the owner asked for it'}.`);
  // A chat child leads its own group (its MCP servers sit in it); anything else is signalled alone.
  const target = now.pgid === pid ? -pid : pid;
  try { signal(target, 'SIGTERM'); } catch { return !alive(pid); }
  noteCut(ids, still ? 'background' : 'turn');
  if (!(await goneIn(pid, TERM_GRACE_MS))) {
    const again = await deps.look();
    if (!again) return false;
    if (same(again.rows.get(pid), row)) {
      try { signal(target, 'SIGKILL'); } catch { /* gone meanwhile */ }
      if (!(await goneIn(pid, TERM_GRACE_MS))) return false;
    }
  }
  // Its background commands: the chat is told they stopped, so they do.
  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    const left = under.filter((r) => alive(r.pid));
    if (!left.length) break;
    const table = await deps.look();
    if (!table) break;
    for (const r of left) if (same(table.rows.get(r.pid), r)) { try { signal(r.pid, sig); } catch { /* gone */ } }
    if (sig === 'SIGTERM') for (const r of left) await goneIn(r.pid, 2_000);
  }
  return true;
}

/** One close per process at a time, shared by everyone who asks for it. */
const closing = new Map<number, Promise<boolean>>();

/**
 * End these copies of one conversation (`ids`) where that is allowed: a finished one, or, with
 * `running` (the owner's own press), any. True = every one of them is gone. Never throws.
 */
export async function closeCopies(contextRoot: string, ids: readonly string[], look: CopyLook, pids: readonly number[], opts: { running?: boolean }, deps: CloseDeps): Promise<boolean> {
  const all = await Promise.all(pids.map((pid) => {
    const going = closing.get(pid);
    if (going && !opts.running) return going;
    const run: Promise<boolean> = (going ?? Promise.resolve(false))
      .then((gone) => gone || endCopy(contextRoot, ids, look, pid, opts.running === true, deps))
      .catch(() => false)
      .finally(() => { if (closing.get(pid) === run) closing.delete(pid); });
    closing.set(pid, run);
    return run;
  }));
  return all.every(Boolean);
}

/** Can the owner's press end them: every one is an orphan this server may signal. */
export function allClosable(look: CopyLook, pids: readonly number[], uid = process.getuid?.() ?? -1): boolean {
  return pids.length > 0 && pids.every((pid) => closable(look, pid, uid) !== null);
}

/** Tests only. */
export function _resetOrphanCloseForTests(): void { closing.clear(); cuts.clear(); }
