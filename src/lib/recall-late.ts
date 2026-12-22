/**
 * The recall judge's late answer (unit 3 of the slowness audit, hafiza-gecikme).
 *
 * The prompt hook waits for the Haiku judge at most {@link judgeBudgetMs}; past it, the hook prints
 * what the local search found and leaves the judge running to its own 30 s deadline, its answer going
 * to files. This module keeps that hand-off per session and gives the answer to whichever hook of the
 * session comes next:
 *   - a PreToolUse hook of the SAME turn (Bash, Edit/Write, Agent, MCP: where it already runs), which
 *     adds it as context to the allowed call; never a sub-agent's call (`agent_id` in its input);
 *   - else the next prompt, which delivers only the picks that are still among that turn's candidates.
 * Measured on 1,005 live owner turns: the agent's own first gated call comes after the judge's answer
 * on most late turns, so the files still arrive before it opens them (task log, Unit 3).
 *
 * The record lives beside the session's recall markers (~/.dreamcontext/recall-late/, 0600) and holds
 * only what the judge was shown (path, title, the passage), never the owner's words.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DELIVER_MIN, JUDGE_TIMEOUT_MS, LATE_OUT_MAX_BYTES, parseClaudeOutput, readPicks, readSmall, type LateJudgeCall, type PickLevel } from './recall-judge.js';
import type { JudgedHit, ShortlistDoc } from './recall-judged.js';

/**
 * How long the prompt hook waits for the judge before it hands off. Chosen by the budget simulation on
 * live owner turns (task log, Unit 3): 20 s keeps 95% of the recall-driven file opens on time (98% at
 * today's 30 s, within the judge's own run-to-run noise) and cuts the p90 wait from 29 s to 21 s; 3 s
 * would cut the wait to 4.5 s but leave about a third of those opens without the file.
 */
export const JUDGE_BUDGET_MS = 20_000;
export const JUDGE_BUDGET_ENV = 'DREAMCONTEXT_RECALL_JUDGE_BUDGET_MS';

/** The budget in force: the env override when it is a whole number of ms in [1 s, the judge's deadline]. */
export function judgeBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[JUDGE_BUDGET_ENV];
  const n = raw !== undefined && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return Number.isFinite(n) && n >= 1_000 && n <= JUDGE_TIMEOUT_MS ? n : JUDGE_BUDGET_MS;
}

/** A late answer nobody took by then belongs to a turn long past. */
export const LATE_KEEP_MS = 10 * 60 * 1000;

export interface LateRecord {
  v: 1;
  /** Epoch ms the hand-off was written. */
  at: number;
  /** The turn's prompt id when the host gives one (Claude Code does): a PreToolUse of another turn never takes it. */
  promptId: string | null;
  label: string;
  call: LateJudgeCall;
  /** The candidates in the judge prompt's order. */
  cands: [string, ShortlistDoc][];
}

function safeSid(sessionId: string): string {
  return sessionId.replace(/[^\w-]/g, '');
}

export function lateDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'recall-late');
}

function lateFile(sessionId: string, home: string): string {
  return join(lateDir(home), `${safeSid(sessionId)}.json`);
}

/**
 * A recorded judge is signalled only while it can still be ours: no answer yet, before its deadline and
 * alive. Past the deadline the watchdog owns the kill and the pid read back from disk may be another
 * process's by now: a hook only drops the files.
 */
function stopIfStillRunning(call: LateJudgeCall, finished: boolean, now: number): void {
  if (finished || now >= call.deadlineAt || !alive(call.pid)) return;
  try { process.kill(-call.pid, 'SIGKILL'); } catch { /* gone */ }
  try { process.kill(call.pid, 'SIGKILL'); } catch { /* gone */ }
}

function dropCall(call: LateJudgeCall): void {
  for (const p of [call.out, call.err]) { try { unlinkSync(p); } catch { /* gone */ } }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function readRecord(file: string): LateRecord | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > LATE_OUT_MAX_BYTES) return null;
    const r = JSON.parse(readFileSync(file, 'utf-8')) as LateRecord;
    if (r?.v !== 1 || typeof r.at !== 'number' || !r.call || !Number.isInteger(r.call.pid) || r.call.pid <= 1
      || typeof r.call.deadlineAt !== 'number' || typeof r.call.out !== 'string' || typeof r.call.err !== 'string' || !Array.isArray(r.cands)) return null;
    return r;
  } catch {
    return null;
  }
}

/**
 * Keep a turn's late judge for the session's next hook. A record still there from an earlier turn is
 * replaced and its judge, if still running, stopped: its turn is over. Best effort.
 */
export function writeLateRecall(sessionId: string, rec: Omit<LateRecord, 'v' | 'at'>, home: string = homedir(), now: number = Date.now()): boolean {
  if (!safeSid(sessionId)) return false;
  const file = lateFile(sessionId, home);
  const prev = readRecord(file);
  if (prev) {
    stopIfStillRunning(prev.call, parseClaudeOutput(readSmall(prev.call.out)).sawResult, now);
    dropCall(prev.call);
  }
  sweepStaleLate(home, now);
  try {
    mkdirSync(lateDir(home), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, at: now, ...rec }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    // Nobody will take this answer: stop the judge here, the watchdog skips a call whose files are gone.
    stopIfStillRunning(rec.call, false, now);
    dropCall(rec.call);
    return false;
  }
}

/** Records nobody took (the session ended, was cleared, or its last turn was late) and their answer files,
 *  once past {@link LATE_KEEP_MS}. Never a signal: their judges are long past the deadline. */
function sweepStaleLate(home: string, now: number): void {
  let names: string[];
  try { names = readdirSync(lateDir(home)); } catch { return; }
  for (const name of names) {
    const file = join(lateDir(home), name);
    try {
      const st = lstatSync(file);
      if (!st.isFile() || now - st.mtimeMs <= LATE_KEEP_MS) continue;
      const rec = name.endsWith('.json') ? readRecord(file) : null;
      if (rec) dropCall(rec.call);
      unlinkSync(file);
    } catch { /* gone */ }
  }
}

export type LateTake =
  | { status: 'none' }
  | { status: 'pending'; promptId: string | null }
  | { status: 'ready'; promptId: string | null; label: string; hits: JudgedHit[]; shown: string[] };

export interface TakeOpts {
  home?: string;
  now?: number;
  /** Only a record of this turn (a PreToolUse); a record with no prompt id, or a caller with none, matches. */
  promptId?: string | null;
  /** Drop a record whose judge has not answered yet (the next prompt: its turn is over). */
  dropPending?: boolean;
}

/**
 * Take the session's late answer when the judge has answered: exactly one caller gets it (the record is
 * renamed away first), and its files are removed. A judge still running stays for a later hook; one past
 * its deadline, gone without an answer, or older than {@link LATE_KEEP_MS} is dropped. Never throws.
 */
export function takeLateRecall(sessionId: string, o: TakeOpts = {}): LateTake {
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now();
  if (!safeSid(sessionId)) return { status: 'none' };
  const file = lateFile(sessionId, home);
  if (!existsSync(file)) return { status: 'none' };
  const rec = readRecord(file);
  if (!rec) { try { unlinkSync(file); } catch { /* gone */ } return { status: 'none' }; }
  if (o.promptId && rec.promptId && o.promptId !== rec.promptId) return { status: 'none' };
  const result = parseClaudeOutput(readSmall(rec.call.out));
  const finished = result.sawResult;
  const expired = now - rec.at > LATE_KEEP_MS || (!finished && (now > rec.call.deadlineAt + 2_000 || !alive(rec.call.pid)));
  if (!finished && !expired && !o.dropPending) return { status: 'pending', promptId: rec.promptId };
  // One taker: whoever renames the record away owns it.
  const claimed = `${file}.${process.pid}.taken`;
  try { renameSync(file, claimed); } catch { return { status: 'none' }; }
  try { unlinkSync(claimed); } catch { /* gone */ }
  stopIfStillRunning(rec.call, finished, now);
  dropCall(rec.call);
  if (!finished || expired || !result.ok || result.isError) return { status: 'none' };
  const read = readPicks(result.text, rec.cands.map(([key]) => ({ key })));
  if (!read) return { status: 'none' };
  const byKey = new Map(rec.cands);
  const order = new Map(rec.cands.map(([k], i) => [k, i]));
  const hits: JudgedHit[] = Object.entries(read.picks)
    .filter(([k, v]) => v >= DELIVER_MIN && byKey.has(k))
    .sort((a, b) => (b[1] - a[1]) || (order.get(a[0])! - order.get(b[0])!))
    .map(([k, level]) => {
      const doc = byKey.get(k)!;
      return { key: k, doc, level: level as PickLevel, reason: read.reasons[k] ?? '', section: doc.section };
    });
  return { status: 'ready', promptId: rec.promptId, label: rec.label, hits, shown: rec.cands.map(([k]) => k) };
}
