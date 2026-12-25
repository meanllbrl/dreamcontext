import { ecoPlusInEffect } from '../../lib/context-watch.js';
import { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BASE_FRAMING,
  BASE_ID,
  BASE_TOKEN_CAP,
  BUILDER_DEFAULT_EFFORT,
  builderLineageModel,
  builderRunModel,
  BUILDER_EFFORTS,
  BuilderInputError,
  NEEDS_ATTENTION,
  WAIT_SLICE_MAX_S,
  assertLane,
  builderArgv,
  builderEnv,
  builderFraming,
  callsSince,
  contextTokens,
  developDir,
  emptyRegistry,
  fileSize,
  findTranscript,
  firstCallHit,
  logPath,
  normalizeOwns,
  ownsOverlap,
  rawConfigDir,
  readLogSince,
  readRegistry,
  registryPath,
  resolvedModel,
  sessionAlive,
  sessionStatus,
  toolBuilderArgs,
  toolPromptPath,
  waveOf,
  writeRegistryAtomic,
  type BaseRecord,
  type BuilderRegistry,
  type LaneRecord,
  type LaneStatus,
  type SessionMode,
  type SessionRecord,
} from '../../lib/builder-spawn.js';
import { HEAVY_LOCK_BUSY_EXIT, heavyLockPath, heavySlotDir, heavySpawnPlan, listProcesses, repoToplevel } from '../../lib/builder-tools.js';
import { acquireHeavyReporting } from '../../lib/heavy-acquire.js';
import { HEAVY_CANCELLED_EXIT, asForegroundJob } from '../../lib/heavy-jobs.js';
import { ensureDepsBeforeHeavy } from '../../lib/worktree-deps.js';
import { contentTree, describeHit, distFingerprint, dropReceipt, findReceipt, planArgvReceipt, receiptState, receiptsDir, writeReceipt } from '../../lib/check-receipt.js';
import {
  branchOf, buildCommand, cliSpawnTests, inSuite, distGateApplies, distProof, distProofHeld, judgeSuiteRun, pinTree, recordToplevel, seedDist, splitBaseRed, suiteRecordsHere, summaryFromReport, treeDiff, writeSuiteRecord,
  type BaseRedTest,
} from '../../lib/suite-record.js';
import { countRelatedTests, countTestFiles, directTestImporters, jobKey, queueOf, safeLabel } from '../../lib/heavy-queue.js';
import { recordCheck, recordStart } from '../../lib/run-ledger.js';
import {
  RELATED_FILE_CEILING,
  incrementalTscArgv,
  ownerOf,
  parseTestReport,
  parseTscErrors,
  addPathGuards,
  planChecks,
  readTestState,
  statePath,
  mergeScope,
  MergeScopeError,
  testArgv,
  wideRelatedMessage,
  writeTestState,
  type Failure,
  type TestPlan,
  type TestWave,
} from '../../lib/builder-test.js';
import { claudeAwarePath } from '../../lib/claude-path.js';
import { resolveContextRoot } from '../../lib/context-path.js';
import { markPhase } from '../../lib/run-budget.js';
import { acquireFileLockWithin, releaseFileLock } from '../../lib/file-lock.js';
import { today } from '../../lib/id.js';
import { getTaskBackend } from '../../lib/task-backend/index.js';
import { goalLiveActor, type ActorOptions } from './goal-live.js';
import { claudeCommand } from '../../lib/claude-launch.js';
import { capability, capRuns, getAdapter, outcomeOk, type AgentAdapter, type HeadlessRequest, type HeadlessRun, type NeutralResult } from '../../lib/agent-runtime/index.js';
import { outcomeReason } from '../../lib/automations/runner.js';

/**
 * `dreamcontext builder base|spawn|fork|resume|wait|status`: the Develop lead starts and
 * tracks its builders through these instead of hand-written `nohup claude -p` lines, so every
 * session gets the same argv (src/lib/builder-spawn.ts), the registry stays consistent and the
 * lead blocks on ONE command instead of polling.
 *
 *   base <slug> --prompt-file f     mint the builder base (shared exploration, once per task)
 *   base <slug> --update f --wave N resume it with a wave's delta (write-ahead into the task log)
 *   spawn <slug> <lane> --owns ...  a fresh builder (single-lane work, or no base)
 *   fork <slug> <lane> --owns ...   a builder forked from the base (reads it from the cache)
 *   resume <slug> <lane> --message-file f   the same builder again, with exactly the findings
 *   wait <slug> [--any] [--lanes]   block until the sessions return: exit 0 all reported,
 *                                   4 still running (slice over), 5 something needs attention
 *   status <slug>                   one line per session, never blocks
 */

export const BUILDER_INPUT_EXIT = 2;
export const BUILDER_WAIT_RUNNING_EXIT = 4;
export const BUILDER_WAIT_ATTENTION_EXIT = 5;
export const BUILDER_CANARY_MISS_EXIT = 6;
/** A lane resumed this many times is not converging: the next one is the owner's call. */
export const MAX_RESUMES = 3;
const TICK_MS = 10_000;
/** A fork's first turn plans its whole lane from the context it inherited: measured at 3 min on a
 *  125k base. The canary waits up to one wait slice for it, and no first call is never a miss. */
const CANARY_MAX_MS = 540_000;

export interface SessionDeps {
  root: () => string;
  env: NodeJS.ProcessEnv;
  home?: string;
  now: () => number;
  uuid: () => string;
  ps: () => string;
  /** Start `claude` detached with stdout+stderr appended to `logFile`; returns its pid. */
  launch: (argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }) => number;
  logTask: (slug: string, line: string) => Promise<void>;
  goalLive: (spec: string, opts: ActorOptions) => void;
  sleep: (ms: number) => Promise<void>;
  /** Run `npx <argv>` in `cwd` holding the repo's heavy lock, output to `logFile`. The exit
   *  code, or null when NOTHING ran (lock stayed busy, could not start, killed by a signal).
   *  A green receipt for the same check on the same code (lib/check-receipt.ts) returns 0 with
   *  its log and report copied in place, unless `fresh`. */
  runCheck: (argv: string[], cwd: string, logFile: string, opts?: { fresh?: boolean }) => Promise<number | null>;
  print: (line: string) => void;
  printErr: (line: string) => void;
  /**
   * Start `dreamcontext <args>` detached (a `builder tool-run` helper for a tool that is not
   * Claude's own launch site), stdout+stderr appended to `logFile`; returns its pid.
   */
  launchTool?: (args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }) => number;
  /** Tests stand in for the adapter's `runHeadless` inside `builder tool-run`. */
  runHeadless?: (tool: string, req: HeadlessRequest) => HeadlessRun;
}

/** Why a builder cannot be launched here, or null. Windows has no `ps` for the liveness checks. */
export function builderLaunchRefusal(platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'win32'
    ? 'builder sessions are not supported on Windows yet (they track liveness with ps); run the builders yourself or use Chat'
    : null;
}

function launchDetached(argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }): number {
  const refusal = builderLaunchRefusal();
  if (refusal) throw new BuilderInputError(refusal);
  const fd = openSync(o.logFile, 'a');
  try {
    const env = { ...o.env, PATH: claudeAwarePath(o.env.PATH ?? '') };
    // Kind flag (plan D12): `--settings` lands at the front for base, fork and resume alike, so a
    // fork keeps the base's argv shape (its prompt cache).
    const cmd = claudeCommand('flag', argv, { bin: 'word' });
    const child = spawn(cmd.file, cmd.args, { cwd: o.cwd, env, detached: true, stdio: ['ignore', fd, fd] });
    if (child.pid == null) throw new BuilderInputError('could not start claude (not on PATH?)');
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

/** `dreamcontext <args>` detached, on this same CLI (the `builder tool-run` helper of another tool). */
function launchToolDetached(args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }): number {
  const refusal = builderLaunchRefusal();
  if (refusal) throw new BuilderInputError(refusal);
  const cli = o.env.DREAMCONTEXT_CLI || process.argv[1] || '';
  if (!cli) throw new BuilderInputError('could not find the dreamcontext CLI to start the builder with');
  const fd = openSync(o.logFile, 'a');
  try {
    const child = spawn(process.execPath, [cli, ...args], { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', fd, fd] });
    if (child.pid == null) throw new BuilderInputError('could not start the builder helper');
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

/** The check's receipt, copied to where `builder test` reads it; false when it cannot be used. */
function useReceipt(argv: string[], cwd: string, logFile: string): boolean {
  const planned = planArgvReceipt(cwd, argv);
  if (!('plan' in planned)) return false;
  const state = receiptState(planned.plan);
  const hit = state ? findReceipt(planned.plan, state) : null;
  if (!hit) return false;
  const report = /^--outputFile=(.+)$/.exec(argv.find((a) => a.startsWith('--outputFile=')) ?? '')?.[1];
  try {
    // A test run is read from its report: a receipt without one cannot stand in for it.
    if (report) {
      if (!hit.receipt.report) return false;
      copyFileSync(hit.receipt.report, report);
    }
    if (hit.receipt.log) copyFileSync(hit.receipt.log, logFile);
    else writeFileSync(logFile, '');
  } catch {
    return false;
  }
  process.stderr.write(`builder test: ${describeHit(hit)}\n`);
  return true;
}

async function runCheckLocked(argv: string[], cwd: string, logFile: string, opts: { fresh?: boolean } = {}): Promise<number | null> {
  if (!opts.fresh && useReceipt(argv, cwd, logFile)) return 0;
  // While it waits or runs it is a job of the repo: listed by `builder queue`, stopped by `builder heavy --cancel`.
  const command = argv.join(' ');
  const ticket = jobKey(cwd, command.replace(/--outputFile=\S+/, ''));
  return asForegroundJob(cwd, { command, ticket, label: safeLabel(command) }, (cancelled) => runCheckHeld(argv, cwd, logFile, opts, ticket, cancelled));
}

async function runCheckHeld(argv: string[], cwd: string, logFile: string, opts: { fresh?: boolean }, ticket: string, cancelled: () => boolean): Promise<number | null> {
  // The repo's heavy lock, then one of the machine's heavy slots (plan r5 D12; one while the
  // Mac is very hot, lib/heat.ts). Busy: the same message `builder heavy` prints.
  const command = argv.join(' ');
  const pick = queueOf(command, {}, (files) => countRelatedTests(cwd, files));
  const label = safeLabel(command);
  const asked = Date.now();
  const { held, busy, line, waits } = await acquireHeavyReporting({
    cwd, lockPath: heavyLockPath(cwd), slotDir: heavySlotDir(), ps: listProcesses,
    // The report's path is not the job: a retry of the same check must find its place.
    job: { key: ticket, size: pick.size, label, line: pick.line, shared: pick.shared },
    note: (l) => { process.stderr.write(`builder test: ${l}\n`); },
    cancelled,
  });
  if (!held) {
    const gaveUp = Date.now();
    recordCheck(cwd, { label, line: line ?? pick.line, asked, ran: gaveUp, ended: gaveUp, exit: null, waits });
    process.stderr.write(`builder test: ${busy}\n`);
    return null;
  }
  // Queued behind the same check from another session: its receipt may be there now.
  if (!opts.fresh && useReceipt(argv, cwd, logFile)) { held.release(); return 0; }
  // A worktree's npm deps match their lockfiles before the check runs (lib/worktree-deps.ts).
  await ensureDepsBeforeHeavy(cwd, (l) => { process.stderr.write(`builder test: ${l}\n`); });
  const planned = planArgvReceipt(cwd, argv);
  const before = 'plan' in planned ? receiptState(planned.plan) : null;
  const ran = Date.now();
  recordStart(cwd, { label, line: line ?? pick.line, asked, ran, waits });
  const fd = openSync(logFile, 'w');
  let exit: number | null = null;
  // Killed mid-run: end the check, write its row and give the lock back, then die of the signal.
  let killedBy: NodeJS.Signals | null = null;
  const off: Array<() => void> = [];
  try {
    exit = await new Promise<number | null>((done) => {
      // heavySpawnPlan: on Windows npx is npx.cmd, which only starts through cmd.exe.
      const plan = heavySpawnPlan(['npx', ...incrementalTscArgv(argv, cwd)])!;
      const child = spawn(plan.file, plan.args, { cwd, stdio: ['ignore', fd, fd], shell: plan.shell, windowsVerbatimArguments: plan.windowsVerbatimArguments });
      for (const sig of ['SIGTERM', 'SIGINT'] as const) {
        const onSig = () => { killedBy = sig; child.kill(sig); };
        process.on(sig, onSig);
        off.push(() => { process.off(sig, onSig); });
      }
      child.on('error', () => done(null));
      child.on('exit', (code, signal) => done(signal ? null : code ?? null));
    });
    return exit;
  } finally {
    closeSync(fd);
    if (exit === 0 && before && 'plan' in planned) {
      const report = /^--outputFile=(.+)$/.exec(argv.find((a) => a.startsWith('--outputFile=')) ?? '')?.[1];
      writeReceipt(planned.plan, before, { exit, ms: Date.now() - ran, fresh: opts.fresh, log: logFile, report });
    }
    if (exit !== null && exit !== 0 && before && 'plan' in planned) dropReceipt(planned.plan, before);
    recordCheck(cwd, { label, line: line ?? pick.line, asked, ran, ended: Date.now(), exit, waits });
    held.release();
    for (const f of off) f();
    if (killedBy && cancelled()) {
      process.stderr.write('builder test: CANCELLED (builder heavy --cancel): the check was stopped and proves nothing\n');
      process.exit(HEAVY_CANCELLED_EXIT);
    }
    if (killedBy) process.kill(process.pid, killedBy);
  }
}

export const DEFAULT_SESSION_DEPS: SessionDeps = {
  root: () => repoToplevel(process.cwd()),
  env: process.env,
  now: () => Date.now(),
  uuid: () => randomUUID(),
  ps: listProcesses,
  launch: launchDetached,
  launchTool: launchToolDetached,
  logTask: async (slug, line) => {
    await getTaskBackend().addChangelog(slug, `### ${today()} - Session Update\n- ${line}`, { createIfMissing: true });
  },
  goalLive: (spec, opts) => goalLiveActor({ resolveRoot: () => resolveContextRoot(), env: process.env, now: () => new Date() }, spec, opts),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  runCheck: runCheckLocked,
  print: (l) => process.stdout.write(`${l}\n`),
  printErr: (l) => process.stderr.write(`${l}\n`),
};

// ─── registry access ─────────────────────────────────────────────────────────

async function withRegistry<T>(root: string, slug: string, fn: (reg: BuilderRegistry) => T): Promise<T> {
  mkdirSync(developDir(root, slug), { recursive: true });
  const path = registryPath(root, slug);
  const lock = `${path}.lock`;
  const held = await acquireFileLockWithin(lock, { waitMs: 15_000, staleMs: 60_000, pollMs: 100, verifyPidLiveness: true });
  if (!held) throw new BuilderInputError(`the builder registry of ${slug} stayed locked for 15 s; run the command again`);
  try {
    const reg = readRegistry(path, slug);
    const out = fn(reg);
    writeRegistryAtomic(path, reg);
    return out;
  } finally {
    releaseFileLock(lock);
  }
}

function peekRegistry(root: string, slug: string): BuilderRegistry {
  const path = registryPath(root, slug);
  return existsSync(path) ? readRegistry(path, slug) : emptyRegistry(slug);
}

function readPrompt(file: string | undefined, flag: string): string {
  if (!file) throw new BuilderInputError(`${flag} <file> is required`);
  if (!existsSync(file)) throw new BuilderInputError(`${flag}: no file at ${file}`);
  const text = readFileSync(file, 'utf-8').trim();
  if (!text) throw new BuilderInputError(`${flag}: ${file} is empty`);
  return text;
}

function checkEffort(effort: string | undefined): string {
  const e = effort ?? BUILDER_DEFAULT_EFFORT;
  if (!(BUILDER_EFFORTS as readonly string[]).includes(e)) throw new BuilderInputError(`--effort must be one of ${BUILDER_EFFORTS.join(', ')}`);
  return e;
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const kTok = (n: number) => `${Math.round(n / 1000)}k`;

async function logQuietly(deps: SessionDeps, slug: string, line: string): Promise<void> {
  try { await deps.logTask(slug, line); } catch (err) {
    deps.printErr(`task log not written (${err instanceof Error ? err.message : String(err)}): ${line}`);
  }
}

function goalLiveQuietly(deps: SessionDeps, spec: string, opts: ActorOptions): void {
  try { deps.goalLive(spec, opts); } catch (err) {
    deps.printErr(`goal-live: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── observing ───────────────────────────────────────────────────────────────

function transcriptCalls(deps: SessionDeps, rec: SessionRecord) {
  const t = findTranscript(rec.sid, rec.cfg, deps.home);
  if (!t) return { path: null, calls: [] };
  return { path: t, calls: callsSince(readFileSync(t, 'utf-8'), Date.parse(rec.startedAt)) };
}

function observe(deps: SessionDeps, root: string, slug: string, id: string, rec: SessionRecord, psText: string): LaneStatus {
  // A session on another tool has no Claude transcript: its helper touches the log every minute.
  const t = rec.tool ? logPath(root, slug, id) : findTranscript(rec.sid, rec.cfg, deps.home);
  let mtime: number | null = null;
  if (t) { try { mtime = statSync(t).mtimeMs; } catch { /* rotated away */ } }
  return sessionStatus(id, rec, {
    alive: sessionAlive(rec.pid, rec.sid, psText),
    logText: readLogSince(logPath(root, slug, id), rec.logOffset),
    transcriptMtimeMs: mtime,
    nowMs: deps.now(),
  });
}

/** The first call's cache read: proof (or not) that a fork inherited its base from the cache. */
function cacheNote(deps: SessionDeps, rec: SessionRecord): string {
  const hit = firstCallHit(transcriptCalls(deps, rec).calls);
  if (!hit) return '';
  const pct = Math.round(hit.share * 100);
  return ` | first call: ${kTok(hit.read)} read from cache, ${kTok(hit.write)} written (${pct}%${hit.share < 0.9 ? ', CACHE MISS' : ''})`;
}

function describe(deps: SessionDeps, s: LaneStatus, rec: SessionRecord | undefined): string {
  let extra = '';
  if (rec && s.id === BASE_ID) {
    const b = rec as BaseRecord;
    extra = ` | ${b.state}, ${b.tokens != null ? `${kTok(b.tokens)} tokens` : 'size unknown'}, absorbed through wave ${b.absorbedWave}, effort ${b.effort}`;
  } else if (rec) {
    const l = rec as LaneRecord;
    extra = l.tool
      ? ` | ${l.tool}, round ${l.round}, session ${l.received ?? 'not received yet'}`
      : ` | ${l.kind}, round ${l.round}, effort ${l.effort}${l.kind === 'fork' ? cacheNote(deps, rec) : ''}`;
  }
  return `${s.id} ${s.state}: ${s.detail}${extra}`;
}

/** A finished mint or update makes the base ready (or failed) and records its real size. */
function settleBase(deps: SessionDeps, root: string, slug: string, base: BaseRecord, status: LaneStatus): void {
  if (base.state !== 'minting' && base.state !== 'updating') return;
  if (status.state === 'running' || status.state === 'stalled') return;
  if (status.state !== 'reported') { base.state = 'failed'; return; }
  base.state = 'ready';
  base.model = resolvedModel(readLogSince(logPath(root, slug, BASE_ID), base.logOffset), base.model);
  base.tokens = contextTokens(transcriptCalls(deps, base).calls) ?? base.tokens;
  if (base.absorbing != null) { base.absorbedWave = base.absorbing; delete base.absorbing; }
}

async function settleAndMark(deps: SessionDeps, root: string, slug: string, statuses: LaneStatus[], markSeen: boolean): Promise<void> {
  await withRegistry(root, slug, (reg) => {
    for (const s of statuses) {
      if (s.id === BASE_ID && reg.base) settleBase(deps, root, slug, reg.base, s);
      const rec = s.id === BASE_ID ? reg.base : reg.lanes[s.id];
      if (markSeen && rec && s.state !== 'running') rec.seen = { round: rec.round, state: s.state, detail: s.detail };
    }
  });
}

// ─── wait ────────────────────────────────────────────────────────────────────

export async function builderWait(
  deps: SessionDeps, slug: string, opts: { lanes?: string; any?: boolean; maxWait?: string },
): Promise<number> {
  const root = deps.root();
  const maxS = opts.maxWait == null ? WAIT_SLICE_MAX_S : Number(opts.maxWait);
  if (!Number.isFinite(maxS) || maxS < 0) throw new BuilderInputError(`--max-wait must be seconds, got "${opts.maxWait}"`);
  const deadline = deps.now() + Math.min(maxS, WAIT_SLICE_MAX_S) * 1000;
  const named = opts.lanes ? opts.lanes.split(',').map((x) => x.trim()).filter(Boolean) : null;
  for (;;) {
    const reg = peekRegistry(root, slug);
    const recOf = (id: string): SessionRecord | undefined => (id === BASE_ID ? reg.base ?? undefined : reg.lanes[id]);
    const ids = named ?? [
      ...(reg.base && (reg.base.state === 'minting' || reg.base.state === 'updating') ? [BASE_ID] : []),
      ...Object.values(reg.lanes).filter((l) => l.seen?.round !== l.round).map((l) => l.lane),
    ];
    for (const id of ids) if (!recOf(id)) throw new BuilderInputError(`no session "${id}" in ${slug}'s registry`);
    if (ids.length === 0) {
      deps.print(`nothing to wait for: every session of ${slug} already reported (builder status ${slug} lists them)`);
      return 0;
    }
    const psText = deps.ps();
    const statuses = ids.map((id) => observe(deps, root, slug, id, recOf(id)!, psText));
    const running = statuses.filter((s) => s.state === 'running');
    const returned = statuses.filter((s) => s.state !== 'running');
    const done = opts.any ? returned.length > 0 : running.length === 0;
    const sliceOver = deps.now() >= deadline;
    if (done || sliceOver) {
      await settleAndMark(deps, root, slug, statuses, true);
      const fresh = peekRegistry(root, slug);
      for (const s of statuses) deps.print(describe(deps, s, s.id === BASE_ID ? fresh.base ?? undefined : fresh.lanes[s.id]));
      if (returned.some((s) => NEEDS_ATTENTION.includes(s.state))) return BUILDER_WAIT_ATTENTION_EXIT;
      if (!done) return BUILDER_WAIT_RUNNING_EXIT;
      return 0;
    }
    await deps.sleep(Math.min(TICK_MS, Math.max(0, deadline - deps.now())));
  }
}

export async function builderStatus(deps: SessionDeps, slug: string): Promise<number> {
  const root = deps.root();
  const reg = peekRegistry(root, slug);
  const psText = deps.ps();
  const statuses: LaneStatus[] = [];
  if (reg.base) statuses.push(observe(deps, root, slug, BASE_ID, reg.base, psText));
  for (const l of Object.values(reg.lanes)) statuses.push(observe(deps, root, slug, l.lane, l, psText));
  if (statuses.length === 0) { deps.print(`no builder sessions for ${slug} yet`); return 0; }
  await settleAndMark(deps, root, slug, statuses, false);
  const fresh = peekRegistry(root, slug);
  for (const s of statuses) deps.print(describe(deps, s, s.id === BASE_ID ? fresh.base ?? undefined : fresh.lanes[s.id]));
  return 0;
}

// ─── base ────────────────────────────────────────────────────────────────────

export async function builderBase(
  deps: SessionDeps, slug: string,
  opts: { promptFile?: string; update?: string; wave?: string; effort?: string; remint?: boolean; maxWait?: string },
): Promise<number> {
  const root = deps.root();
  const dir = developDir(root, slug);
  mkdirSync(dir, { recursive: true });
  const log = logPath(root, slug, BASE_ID);
  const psText = deps.ps();

  if (opts.update) {
    const delta = readPrompt(opts.update, '--update');
    const wave = opts.wave == null ? null : Number(opts.wave);
    if (wave != null && (!Number.isInteger(wave) || wave < 1)) throw new BuilderInputError(`--wave must be a wave number, got "${opts.wave}"`);
    const cur = peekRegistry(root, slug).base;
    if (!cur || cur.state !== 'ready') throw new BuilderInputError(`no ready base for ${slug} (${cur ? cur.state : 'none'}): mint one with --prompt-file first`);
    if (sessionAlive(cur.pid, cur.sid, psText)) throw new BuilderInputError('the base is still running; builder wait first');
    if (cur.tokens != null && cur.tokens > BASE_TOKEN_CAP) {
      throw new BuilderInputError(`the base holds ${kTok(cur.tokens)} tokens, over the ${kTok(BASE_TOKEN_CAP)} cap: every fork would re-read it on every turn. Mint a fresh one from the task doc with --remint --prompt-file <f>`);
    }
    // Write-ahead: the delta is on record before the base reads it, so a crash mid-update loses nothing.
    copyFileSync(opts.update, join(dir, `base-delta-r${cur.round + 1}.md`));
    await logQuietly(deps, slug, `base update${wave != null ? ` wave ${wave}` : ''} (write-ahead, base-delta-r${cur.round + 1}.md): ${oneLine(delta, 300)}`);
    await withRegistry(root, slug, (reg) => {
      const b = reg.base!;
      const offset = fileSize(log);
      b.model = builderRunModel(b.model, deps.env);
      const argv = builderArgv(delta, { kind: 'resume', sessionId: b.sid }, { model: b.model, effort: b.effort });
      b.pid = deps.launch(argv, { cwd: root, env: builderEnv(deps.env, b.cfg), logFile: log });
      Object.assign(b, { state: 'updating', round: b.round + 1, logOffset: offset, startedAt: new Date(deps.now()).toISOString() });
      if (wave != null) b.absorbing = wave;
      delete b.seen;
    });
    deps.print(`base updating${wave != null ? ` with wave ${wave}` : ''}`);
    return builderWait(deps, slug, { lanes: BASE_ID, maxWait: opts.maxWait });
  }

  const prompt = readPrompt(opts.promptFile, '--prompt-file');
  const effort = checkEffort(opts.effort);
  const cur = peekRegistry(root, slug).base;
  if (cur && !opts.remint && cur.state !== 'failed') {
    if (cur.state === 'ready') {
      deps.print(`base already ready: sid ${cur.sid}, ${cur.tokens != null ? kTok(cur.tokens) : '?'} tokens. Use --update to add a wave, or --remint to start over.`);
      return 0;
    }
    if (sessionAlive(cur.pid, cur.sid, psText)) return builderWait(deps, slug, { lanes: BASE_ID, maxWait: opts.maxWait });
  }
  if (cur && sessionAlive(cur.pid, cur.sid, psText)) throw new BuilderInputError('the current base is still running; builder wait first');
  const sid = deps.uuid();
  const cfg = rawConfigDir(deps.env);
  await withRegistry(root, slug, (reg) => {
    const offset = fileSize(log);
    const model = builderLineageModel(ecoPlusInEffect(undefined, deps.env));
    const argv = builderArgv(`${BASE_FRAMING(slug)}\n\n${prompt}`, { kind: 'new', sessionId: sid }, { model, effort });
    const pid = deps.launch(argv, { cwd: root, env: builderEnv(deps.env, cfg), logFile: log });
    reg.base = {
      sid, pid, cfg, model, effort, round: 1, logOffset: offset,
      startedAt: new Date(deps.now()).toISOString(), state: 'minting', absorbedWave: 0, tokens: null,
    };
  });
  const base = peekRegistry(root, slug).base!;
  await logQuietly(deps, slug, `base minting sid ${sid} pid ${base.pid} cfg ${cfg} effort ${effort}`);
  deps.print(`base minting: sid ${sid} pid ${base.pid} (effort ${effort})`);
  const code = await builderWait(deps, slug, { lanes: BASE_ID, maxWait: opts.maxWait });
  const after = peekRegistry(root, slug).base;
  if (after?.state === 'ready' && after.tokens != null && after.tokens > BASE_TOKEN_CAP) {
    deps.printErr(`warning: the base holds ${kTok(after.tokens)} tokens, over the ${kTok(BASE_TOKEN_CAP)} cap; forks will re-read it on every turn. Give it a narrower reading list and --remint.`);
  }
  return code;
}

// ─── lanes ───────────────────────────────────────────────────────────────────

export interface LaneOptions { owns?: string[]; promptFile?: string; effort?: string; name?: string; canary?: boolean; tool?: string }

/**
 * The adapter a lane runs on when it names a tool that is not Claude's own launch site, or null
 * (Claude, unchanged). An unregistered tool, or one that does not declare the builder surface,
 * is refused with the reason before anything starts.
 */
function laneAdapter(tool: string | undefined): AgentAdapter | null {
  if (!tool) return null;
  const a = getAdapter(tool);
  if (!a) throw new BuilderInputError(`--tool ${tool} is not a registered tool`);
  if (a.surfaceArgv) return null;
  const cap = capability(a.id, 'builder');
  if (!capRuns(cap)) throw new BuilderInputError(`${a.label} cannot run a builder: ${cap.state === 'no' ? cap.why : ''}`.trim());
  return a;
}

export async function builderLane(deps: SessionDeps, slug: string, lane: string, kind: 'fork' | 'fresh', opts: LaneOptions): Promise<number> {
  assertLane(lane);
  const root = deps.root();
  mkdirSync(developDir(root, slug), { recursive: true });
  const owns = normalizeOwns(root, opts.owns ?? []);
  if (owns.length === 0) throw new BuilderInputError('--owns <files...> is required: the files this lane alone may change');
  const prompt = readPrompt(opts.promptFile, '--prompt-file');
  if (kind === 'fork' && opts.effort) throw new BuilderInputError('a fork always runs at its base\'s effort (a different effort misses the cache)');
  const effort = checkEffort(opts.effort);
  const psText = deps.ps();
  const log = logPath(root, slug, lane);
  const wave = waveOf(lane);
  const adapter = laneAdapter(opts.tool);
  // D12: a tool with no prompt-cache fork starts a fresh builder from the brief, and says so.
  const noFork = adapter && kind === 'fork' && !capRuns(capability(adapter.id, 'fork'))
    ? (() => { const c = capability(adapter.id, 'fork'); return c.state === 'no' ? c.why : 'fork yok'; })()
    : null;
  if (adapter && kind === 'fork' && opts.canary) throw new BuilderInputError(`--canary reads a Claude cache hit; ${adapter.label} has none`);

  const outcome = await withRegistry(root, slug, (reg): { rec: LaneRecord; already: boolean } => {
    const existing = reg.lanes[lane];
    if (existing) {
      const alive = sessionAlive(existing.pid, existing.sid, psText);
      if (alive && existing.owns.join('\n') === owns.join('\n')) return { rec: existing, already: true };
      throw new BuilderInputError(alive
        ? `lane ${lane} is already running with other files`
        : `lane ${lane} already ran (round ${existing.round}); resume it: builder resume ${slug} ${lane} --message-file <f>`);
    }
    for (const other of Object.values(reg.lanes)) {
      const sameWave = wave != null ? waveOf(other.lane) === wave : sessionAlive(other.pid, other.sid, psText);
      const hits = sameWave ? ownsOverlap(owns, other.owns) : [];
      if (hits.length) throw new BuilderInputError(`lane ${lane} would share files with ${other.lane}: ${hits.join(', ')}. Lanes of one wave own disjoint files; coupled work is one lane.`);
    }
    if (adapter) {
      // Another tool: a detached `builder tool-run` helper runs the turn through the adapter and
      // writes the received session into this registry at receipt. Its model is the account's own.
      const run = deps.uuid();
      const offset = fileSize(log);
      const promptFile = toolPromptPath(root, slug, lane, 1);
      writeFileSync(promptFile, `${builderFraming(lane, slug, 'fresh')}\n\n${prompt}`, { mode: 0o600 });
      const pid = launchTool(deps, toolBuilderArgs({ slug, id: lane, tool: adapter.id, run, promptFile }), { cwd: root, env: builderEnv(deps.env, '-'), logFile: log });
      const rec: LaneRecord = {
        lane, kind: 'fresh', parent: null, owns, sid: run, pid, cfg: '-', model: '', effort: '',
        round: 1, logOffset: offset, startedAt: new Date(deps.now()).toISOString(), tool: adapter.id,
      };
      reg.lanes[lane] = rec;
      return { rec, already: false };
    }
    let mode: SessionMode;
    let identity: { model: string; effort: string };
    let cfg: string;
    let parent: string | null = null;
    if (kind === 'fork') {
      const b = reg.base;
      if (!b || b.state !== 'ready') throw new BuilderInputError(`no ready base for ${slug} (${b ? b.state : 'none'}): builder base ${slug} --prompt-file <f>`);
      if (sessionAlive(b.pid, b.sid, psText)) throw new BuilderInputError('the base is still running; builder wait first');
      mode = { kind: 'fork', from: b.sid, sessionId: deps.uuid() };
      identity = { model: builderRunModel(b.model, deps.env), effort: b.effort };
      cfg = b.cfg; // the base's account: its transcript and its cache live there
      parent = b.sid;
    } else {
      mode = { kind: 'new', sessionId: deps.uuid() };
      identity = { model: builderLineageModel(ecoPlusInEffect(undefined, deps.env)), effort };
      cfg = rawConfigDir(deps.env);
    }
    const offset = fileSize(log);
    const argv = builderArgv(`${builderFraming(lane, slug, kind)}\n\n${prompt}`, mode, identity);
    const pid = deps.launch(argv, { cwd: root, env: builderEnv(deps.env, cfg), logFile: log });
    const rec: LaneRecord = {
      lane, kind, parent, owns, sid: mode.sessionId, pid, cfg, model: identity.model, effort: identity.effort,
      round: 1, logOffset: offset, startedAt: new Date(deps.now()).toISOString(),
    };
    reg.lanes[lane] = rec;
    return { rec, already: false };
  });

  const { rec } = outcome;
  if (outcome.already) {
    deps.print(`${lane} is already running: sid ${rec.sid} pid ${rec.pid}`);
    return 0;
  }
  if (noFork) deps.print(`${lane}: ${adapter!.label}'da çatal yok (${noFork}); tabandan değil, brief ile taze bir builder başlatıldı.`);
  const base = kind === 'fork' && rec.parent ? ` (fork of base ${rec.parent})` : '';
  await logQuietly(deps, slug, `${lane} spawned sid ${rec.sid} pid ${rec.pid} cfg ${rec.cfg}${base}${rec.tool ? ` on ${rec.tool}${noFork ? ' (fresh: no fork)' : ''}` : ''}`);
  // A comma separates actors in a goal-live spec: one inside the name would split this lane into several.
  goalLiveQuietly(deps, `${lane}${opts.name ? `=${opts.name.replace(/,/g, ';')}` : ''}`, {
    kind: rec.kind === 'fork' ? 'fork' : 'spawn', role: 'implementer', session: rec.sid,
    ...(wave != null ? { wave: String(wave) } : {}),
    ...(kind === 'fork' && rec.parent ? { contextOf: rec.parent } : {}),
  });
  if (rec.tool) {
    deps.print(`${lane} spawned on ${rec.tool}: run ${rec.sid} pid ${rec.pid}, owns ${rec.owns.length} path(s); its session id is recorded when it is received`);
    return 0;
  }
  deps.print(`${lane} ${kind === 'fork' ? 'forked from the base' : 'spawned'}: sid ${rec.sid} pid ${rec.pid}, owns ${rec.owns.length} path(s), effort ${rec.effort}`);
  if (kind === 'fork' && opts.canary) return canary(deps, rec);
  return 0;
}

/** Wait for a fork's first call and say whether it read the base from the cache. */
async function canary(deps: SessionDeps, rec: LaneRecord): Promise<number> {
  const until = deps.now() + CANARY_MAX_MS;
  while (deps.now() < until) {
    const hit = firstCallHit(transcriptCalls(deps, rec).calls);
    if (hit) {
      const pct = Math.round(hit.share * 100);
      if (hit.share >= 0.9) {
        deps.print(`canary ${rec.lane}: ${kTok(hit.read)} read from cache on the first call (${pct}%): fork the other lanes now`);
        return 0;
      }
      deps.print(`canary ${rec.lane}: CACHE MISS, ${kTok(hit.write)} written on the first call (${pct}% read). The lane keeps running; check model, effort and account before forking more.`);
      return BUILDER_CANARY_MISS_EXIT;
    }
    await deps.sleep(3000);
  }
  deps.print(`canary ${rec.lane}: no first call within ${CANARY_MAX_MS / 60_000} min: a long first turn, not a cache miss. builder status shows the read once it lands`);
  return BUILDER_WAIT_RUNNING_EXIT;
}

export async function builderResume(
  deps: SessionDeps, slug: string, lane: string, opts: { messageFile?: string; force?: boolean },
): Promise<number> {
  if (lane === BASE_ID) throw new BuilderInputError('the base is updated with: builder base <slug> --update <delta-file> --wave <n>');
  assertLane(lane);
  const root = deps.root();
  const message = readPrompt(opts.messageFile, '--message-file');
  const psText = deps.ps();
  const log = logPath(root, slug, lane);
  const rec = await withRegistry(root, slug, (reg) => {
    const l = reg.lanes[lane];
    if (!l) throw new BuilderInputError(`no lane ${lane} in ${slug}'s registry`);
    if (sessionAlive(l.pid, l.sid, psText)) throw new BuilderInputError(`${lane} is still running: wait for it, never resume a live session (two writers on one conversation)`);
    if (l.round > MAX_RESUMES && !opts.force) {
      throw new BuilderInputError(`${lane} was already resumed ${l.round - 1} times; a lane that does not converge goes to the owner (--force to override)`);
    }
    const offset = fileSize(log);
    if (l.tool) {
      // D12: the same builder again is the session its adapter RECEIVED, on a fresh helper run.
      if (!l.received) throw new BuilderInputError(`${lane} never received a session on ${l.tool}: spawn it again instead`);
      const run = deps.uuid();
      const promptFile = toolPromptPath(root, slug, lane, l.round + 1);
      writeFileSync(promptFile, message, { mode: 0o600 });
      l.pid = launchTool(deps, toolBuilderArgs({ slug, id: lane, tool: l.tool, run, promptFile, resume: l.received }), { cwd: root, env: builderEnv(deps.env, '-'), logFile: log });
      Object.assign(l, { sid: run, round: l.round + 1, logOffset: offset, startedAt: new Date(deps.now()).toISOString() });
      return l;
    }
    l.model = builderRunModel(l.model, deps.env);
    const argv = builderArgv(message, { kind: 'resume', sessionId: l.sid }, { model: l.model, effort: l.effort });
    l.pid = deps.launch(argv, { cwd: root, env: builderEnv(deps.env, l.cfg), logFile: log });
    Object.assign(l, { round: l.round + 1, logOffset: offset, startedAt: new Date(deps.now()).toISOString() });
    return l;
  });
  await logQuietly(deps, slug, `${lane} resumed sid ${rec.sid} pid ${rec.pid} cfg ${rec.cfg} round ${rec.round}`);
  const wave = waveOf(lane);
  goalLiveQuietly(deps, lane, {
    kind: 'resume', role: 'implementer', session: rec.sid, round: String(rec.round),
    ...(wave != null ? { wave: String(wave) } : {}),
  });
  deps.print(`${lane} resumed: sid ${rec.sid} pid ${rec.pid}, round ${rec.round}`);
  return 0;
}

// ─── another tool's builder turn (plan gemini-esitlik D12) ───────────────────

function launchTool(deps: SessionDeps, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }): number {
  return (deps.launchTool ?? launchToolDetached)(args, o);
}

/**
 * The result document `builder wait` reads, in the `claude -p --output-format json` shape
 * (`lastResultObject`, `classifyBuilderResult`): `success` only when the adapter's outcome is
 * success, so a capacity or limit refusal is never a reported lane.
 */
export function builderResultDoc(r: NeutralResult, adapter: Pick<AgentAdapter, 'id' | 'label' | 'vendor'>): Record<string, unknown> {
  const ok = outcomeOk(r.outcome);
  const reason = ok ? '' : outcomeReason(r.outcome, adapter, r.fallback ?? null, 'tr');
  // `usage limit` is what the lane state reads as paused (a limit), whatever the wording.
  const text = ok ? r.text : `${r.outcome.kind === 'limit' ? 'usage limit: ' : ''}${reason}${r.text ? `\n\n${r.text}` : ''}`;
  return {
    type: 'result',
    subtype: ok ? 'success' : 'error_during_execution',
    is_error: !ok,
    result: text,
    session_id: r.sessionId,
    dc_tool: adapter.id,
    dc_outcome: r.outcome,
    ...(r.fallback ? { dc_fallback: r.fallback } : {}),
  };
}

export interface ToolRunOptions { tool?: string; run?: string; promptFile?: string; resume?: string }

/**
 * `builder tool-run` (internal, started detached by spawn, fork and resume): one builder turn on
 * another tool through its adapter's `runHeadless`, under the `builder` surface's policy from
 * core (C7 row 1). The received session goes into the registry the moment it is known (D12),
 * the result document onto stdout (the lane's log), and the log is touched every minute so
 * `wait` can tell a working builder from a stalled one.
 */
export async function builderToolRun(deps: SessionDeps, slug: string, id: string, o: ToolRunOptions): Promise<number> {
  const root = deps.root();
  const adapter = getAdapter(o.tool);
  if (!adapter) throw new BuilderInputError(`--tool ${o.tool ?? ''} is not a registered tool`.trim());
  if (!o.run) throw new BuilderInputError('--run <id> is required');
  if (id !== BASE_ID) assertLane(id);
  const prompt = readPrompt(o.promptFile, '--prompt-file');
  const log = logPath(root, slug, id);
  const beat = setInterval(() => { try { const t = new Date(); utimesSync(log, t, t); } catch { /* the log is gone */ } }, 60_000);
  beat.unref?.();
  const cleanup: Array<() => void> = [];
  try {
    const req: HeadlessRequest = {
      spec: { surface: 'builder', cwd: root, projectRoot: root },
      prompt,
      cwd: root,
      ...(o.resume ? { resume: o.resume } : {}),
      env: deps.env,
    };
    const run = (deps.runHeadless ?? ((tool: string, r: HeadlessRequest) => getAdapter(tool)!.runHeadless(r)))(adapter.id, req);
    // P1: the adapter's process leads its OWN group, so a signal to this helper (the pid the
    // registry records, which a lead or `kill` reaches) must stop that group too, or it outlives us.
    const off: Array<() => void> = [];
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      const onSig = (): void => { run.stop(`the builder helper got ${sig}`); };
      process.on(sig, onSig);
      off.push(() => { process.off(sig, onSig); });
    }
    cleanup.push(() => { for (const f of off) f(); });
    // Recorded only on this run's own record: a lane re-spawned meanwhile keeps its own.
    const recorded = run.receipt.then((r) => withRegistry(root, slug, (reg) => {
      const rec = id === BASE_ID ? reg.base : reg.lanes[id];
      if (rec && rec.sid === o.run) rec.received = r.sessionId;
    }), () => undefined).catch((err: unknown) => {
      deps.printErr(`builder: the received session was not recorded (${err instanceof Error ? err.message : String(err)})`);
    });
    const result = await run.result;
    await recorded;
    deps.print(JSON.stringify(builderResultDoc(result, adapter)));
    return 0;
  } finally {
    clearInterval(beat);
    for (const f of cleanup) f();
  }
}

// ─── wave-end checks ─────────────────────────────────────────────────────────

export interface TestOptions {
  wave?: string; related?: string[]; failed?: boolean; also?: string[]; fresh?: boolean; wideRelated?: boolean;
  /** Set when a central file left --related: the path guards are still read from every changed file. */
  guardFrom?: string[];
  /** Set with guardFrom: the tests that import the central file directly, run by name. */
  hubTests?: string[];
  /** `--merge <rev|range…>`: check only what these merges changed (lib/builder-test.ts mergeScope). */
  merge?: string[];
  /** Set from --merge: packages type-checked for what the merges brought, with no test run of their own. */
  tscOnly?: string[];
}

const MAX_PRINTED_FAILURES = 25;

/**
 * `builder guards`: the tests that read the given files by path (lib/path-guard-tests.ts), one per
 * line. `npm run install:cut` runs them over what the cut changes since each installed build.
 */
export async function builderGuards(deps: SessionDeps, files: string[], opts: { since?: string; named?: boolean }): Promise<number> {
  const root = deps.root();
  const changed = new Set(normalizeOwns(root, files));
  if (opts.since) {
    const r = spawnSync('git', ['-C', root, 'diff', '--name-only', '--diff-filter=d', '--end-of-options', opts.since, 'HEAD'], { encoding: 'utf-8' });
    if (r.status !== 0) throw new BuilderInputError(`--since ${opts.since}: ${(r.stderr || 'not a commit here').trim()}`);
    for (const f of r.stdout.split('\n').filter(Boolean)) changed.add(f);
  }
  const plan: TestPlan = { tsc: [], tests: [] };
  const out = new Set(addPathGuards(root, plan, [...changed], { keepChanged: true, named: opts.named === true }));
  // A small job's related tests: the guards that name its files, and the tests that import them directly.
  if (opts.named) for (const t of directTestImporters(root, [...changed]) ?? []) out.add(t);
  for (const g of [...out].sort()) deps.print(g);
  return 0;
}

/** Past this, `related` was a central file's whole import graph, not "the tests it touched". */
const RELATED_TEST_CEILING = 1500;

/**
 * Size each package's related set before anything runs. A file whose import graph alone is nearly
 * the suite (a central file: a route table, a policy, a store) leaves --related and its DIRECT
 * tests run by name instead, with the path guards of every changed file: refusing the whole run
 * left it to the lead to name them with --also, and a hub's guards went unrun (the phone route
 * table, 2026-12-19). Refused, as before, when no single file is the hub, or a hub has no direct
 * test or nearly the suite of them.
 */
function narrowWideRelated(deps: SessionDeps, opts: TestOptions): TestOptions {
  const root = deps.root();
  const related = normalizeOwns(root, opts.related ?? []);
  const plan = planChecks(root, related);
  const hubs: string[] = [];
  for (const t of plan.tests) {
    if (t.related.length === 0) continue;
    const cwd = join(root, t.pkg);
    const total = countRelatedTests(cwd, t.related, RELATED_FILE_CEILING);
    if (total === null || total <= RELATED_FILE_CEILING) continue;
    const alone = t.related.filter((file) => (countRelatedTests(cwd, [file], RELATED_FILE_CEILING) ?? 0) > RELATED_FILE_CEILING);
    if (alone.length === 0) refuseWideRelated(root, { tsc: [], tests: [t] });
    const direct = directTestImporters(cwd, alone);
    // No direct test at all: nothing would check the hub, so refuse as before (never a quiet GREEN).
    if (direct === null || direct.length === 0 || direct.length > RELATED_FILE_CEILING) refuseWideRelated(root, { tsc: [], tests: [t] });
    hubs.push(...alone.map((f) => (t.pkg === '.' ? f : `${t.pkg}/${f}`)));
  }
  if (hubs.length === 0) return opts;
  const rest = related.filter((f) => !hubs.includes(f));
  refuseWideRelated(root, planChecks(root, rest));
  const direct = [...new Set(hubs.flatMap((h) => directTestImporters(root, [h]) ?? []))].sort();
  deps.print(`--related: ${hubs.join(', ')} reach(es) nearly the whole suite through imports; running the ${direct.length} test file(s) that import it directly, by name, plus the path guards (--wide-related runs the whole graph)`);
  return {
    ...opts,
    related: rest,
    hubTests: direct,
    tscOnly: [...new Set([...(opts.tscOnly ?? []), ...planChecks(root, hubs).tsc])],
    guardFrom: related,
  };
}

/** Over the ceiling: refuse and name the hub. */
function refuseWideRelated(root: string, plan: TestPlan): void {
  for (const t of plan.tests) {
    if (t.related.length === 0) continue;
    const cwd = join(root, t.pkg);
    const total = countRelatedTests(cwd, t.related, RELATED_FILE_CEILING);
    if (total === null || total <= RELATED_FILE_CEILING) continue;
    const suite = countTestFiles(cwd);
    const sized = t.related.map((file) => ({ file: t.pkg === '.' ? file : `${t.pkg}/${file}`, tests: countRelatedTests(cwd, [file], suite || RELATED_FILE_CEILING + 1) ?? 0 }));
    // Alone over the ceiling: that file is the hub. None alone (they widen it together): name the biggest ones.
    const alone = sized.filter((h) => h.tests > RELATED_FILE_CEILING);
    const hubs = alone.length > 0 ? alone : sized.filter((h) => h.tests > 0).sort((a, b) => b.tests - a.tests).slice(0, 5);
    throw new BuilderInputError(wideRelatedMessage(t.pkg, total, hubs, suite));
  }
}

/**
 * `--merge`: the related set becomes what the merges themselves changed, and the packages of
 * everything they brought are type-checked (speed audit unit 6). Said out loud, so the lead sees
 * which merges and how much it narrowed.
 */
function withMergeScope(deps: SessionDeps, slug: string | undefined, opts: TestOptions): TestOptions {
  if (slug === undefined) throw new BuilderInputError('--merge needs the task slug (or run name) and --wave');
  if (opts.failed) throw new BuilderInputError('--merge and --failed are two different checks: run one, then the other');
  const root = deps.root();
  let scope;
  try { scope = mergeScope(root, opts.merge ?? []); } catch (err) {
    if (err instanceof MergeScopeError) throw new BuilderInputError(err.message);
    throw err;
  }
  const tscOnly = planChecks(root, [...scope.brought, ...scope.deleted]).tsc;
  const short = (shas: string[]) => shas.map((m) => m.slice(0, 9)).join(', ');
  const direct = scope.direct.length ? ` and ${scope.direct.length} commit(s) written on the cut itself (${short(scope.direct)})` : '';
  deps.print(`--merge: ${scope.merges.length} merge(s) (${short(scope.merges)})${direct}: ${scope.own.length} file(s) they made themselves get their related tests, ${scope.brought.length} brought file(s) only their type-check (${tscOnly.length ? tscOnly.join(', ') : 'no TypeScript package'}); each branch's own tests ran on its branch, the full suite runs once per cut`);
  return { ...opts, related: [...new Set([...(opts.related ?? []), ...scope.own])], tscOnly };
}

/**
 * The lead's wave-end check: type-check + related tests once, through the heavy lock. Exit 0
 * green, 1 failures (each with its key and owning lane), 75 when a check did not run at all.
 */
export async function builderTest(deps: SessionDeps, slug: string | undefined, opts: TestOptions): Promise<number> {
  if (opts.merge && opts.merge.length > 0) {
    opts = withMergeScope(deps, slug, opts);
    if ((opts.related?.length ?? 0) === 0 && (opts.also?.length ?? 0) === 0 && (opts.tscOnly?.length ?? 0) === 0) {
      deps.print('--merge: nothing to check: the range made no file still present and touched no TypeScript package');
      return 0;
    }
  }
  // Sized first, on every path, so "Nothing was run" is true (a --failed record rerun is a check too).
  if (!opts.wideRelated && (opts.related?.length ?? 0) > 0) {
    opts = narrowWideRelated(deps, opts);
  }
  // No task: rerun what a whole-suite record left open (plan C3).
  if (slug === undefined) {
    if (!opts.failed) throw new BuilderInputError('give a task slug and --wave <n|final>, or --failed alone to rerun the red files of a full suite on this worktree');
    if (opts.wave !== undefined) throw new BuilderInputError('--wave needs the task slug');
    return builderTestRecords(deps, opts);
  }
  const wave: TestWave = opts.wave === 'final' ? 'final' : Number(opts.wave);
  if (wave !== 'final' && (!Number.isInteger(wave) || wave < 1)) throw new BuilderInputError('--wave <n|final> is required');
  // With a task, a RED full-suite record's files are rerun with the wave's failures.
  const fromRecord = opts.failed ? await builderTestRecords(deps, { fresh: opts.fresh, onlyRed: true }) : RECORD_GREEN_EXIT;
  const waveCode = await builderTestWave(deps, slug, wave, opts);
  if (fromRecord === RECORD_GREEN_EXIT) return waveCode;
  if (waveCode === 1 || fromRecord === RECORD_RED_EXIT) return 1;
  return waveCode !== 0 ? waveCode : fromRecord;
}

async function builderTestWave(deps: SessionDeps, slug: string, wave: TestWave, opts: TestOptions): Promise<number> {
  const root = deps.root();
  const dir = developDir(root, slug);
  mkdirSync(dir, { recursive: true });
  const sp = statePath(dir, wave);
  const state = readTestState(sp, wave);
  const related = normalizeOwns(root, opts.related ?? []);
  const also = normalizeOwns(root, [...(opts.also ?? []), ...(opts.hubTests ?? [])]);
  if (!opts.failed && related.length === 0 && also.length === 0 && (opts.tscOnly?.length ?? 0) === 0 && (opts.guardFrom?.length ?? 0) === 0) throw new BuilderInputError('give --related <changed files...> (and/or --also <test files>), or --failed');

  markPhase(root, wave === 'final' ? 'end' : `w${wave}`, slug, deps.now());
  const plan: TestPlan = planChecks(root, related, also);
  const guards = addPathGuards(root, plan, opts.guardFrom ? normalizeOwns(root, opts.guardFrom) : related);
  if (guards.length) deps.print(`path guards: ${guards.length} test file(s) read these files by path, run by name: ${guards.join(', ')}`);
  if (opts.tscOnly?.length) plan.tsc = [...new Set([...plan.tsc, ...opts.tscOnly])].sort();
  if (opts.failed) {
    plan.tsc = [...new Set([...plan.tsc, ...state.tscFailed])].sort();
    for (const [pkg, files] of Object.entries(state.failedTests)) {
      const entry = plan.tests.find((t) => t.pkg === pkg);
      const relFiles = files.map((f) => (pkg === '.' ? f : f.slice(pkg.length + 1)));
      if (entry) entry.explicit.push(...relFiles.filter((f) => !entry.explicit.includes(f)));
      else {
        const fromPlan = planChecks(root, files);
        const t = fromPlan.tests.find((x) => x.pkg === pkg);
        if (t) plan.tests.push({ ...t, related: [], explicit: relFiles });
      }
    }
  }
  if (plan.tsc.length === 0 && plan.tests.length === 0) {
    deps.print(opts.failed ? `nothing failed in wave ${wave} last time` : 'no package or test runner found for these files');
    return 0;
  }

  if (plan.tests.length > 0) noteDist(deps, root);

  let failures: Failure[] = [];
  const notRun: string[] = [];
  const ranTsc = new Set<string>();
  const tscFailedNow = new Set<string>();
  const ranTests = new Map<string, Set<string>>(); // pkg -> test files that ran
  const uncovered: string[] = [];
  const tag = (pkg: string) => (pkg === '.' ? 'root' : pkg.replace(/[^A-Za-z0-9]+/g, '-'));

  for (const pkg of plan.tsc) {
    const log = join(dir, `test-w${wave}-tsc-${tag(pkg)}.log`);
    const code = await deps.runCheck(['tsc', '--noEmit', '-p', 'tsconfig.json'], join(root, pkg), log, { fresh: opts.fresh });
    if (code == null) { notRun.push(`tsc ${pkg}`); continue; }
    ranTsc.add(pkg);
    const text = existsSync(log) ? readFileSync(log, 'utf-8') : '';
    const errs = parseTscErrors(text, pkg, root);
    if (code !== 0 && errs.length === 0) errs.push({ key: `tsc ${pkg} exit ${code}`, file: pkg, message: text.trim().split('\n')[0] ?? '' });
    failures.push(...errs);
    if (errs.length > 0) tscFailedNow.add(pkg);
    deps.print(`tsc ${pkg}: ${errs.length === 0 ? 'clean' : `${errs.length} error(s)`} (log ${relativeTo(root, log)})`);
  }

  for (const t of plan.tests) {
    for (const mode of ['related', 'explicit'] as const) {
      const files = t[mode];
      if (files.length === 0) continue;
      const out = join(dir, `test-w${wave}-${tag(t.pkg)}-${mode}.json`);
      const log = out.replace(/\.json$/, '.log');
      rmSync(out, { force: true });
      const code = await deps.runCheck(testArgv(t.runner, mode, files, out), join(root, t.pkg), log, { fresh: opts.fresh });
      const label = `${t.runner} ${mode === 'related' ? 'related' : 'run'} (${t.pkg})`;
      if (code == null) { notRun.push(label); continue; }
      if (!existsSync(out)) {
        failures.push({ key: `${label} exit ${code}: no report`, file: t.pkg, message: firstLogLine(log) });
        deps.print(`${label}: exit ${code}, no report (log ${relativeTo(root, log)})`);
        continue;
      }
      const report = parseTestReport(readFileSync(out, 'utf-8'), root);
      const ran = ranTests.get(t.pkg) ?? new Set<string>();
      for (const f of report.files) ran.add(f);
      if (mode === 'explicit') {
        // Asked for by name: whatever the report does not list has no tests any more (a fix
        // deleted or renamed it), so it leaves the failed set instead of pinning it red.
        for (const f of files) {
          const repoRel = t.pkg === '.' ? f : `${t.pkg}/${f}`;
          if (!report.files.includes(repoRel)) deps.print(`${label}: ${repoRel} ran no tests (deleted or renamed?)`);
          ran.add(repoRel);
        }
      }
      ranTests.set(t.pkg, ran);
      failures.push(...report.failures);
      if (code !== 0 && report.failures.length === 0) {
        // vitest exits 1 on an unhandled error even when every test passed.
        failures.push({ key: `${label} exit ${code} with no failing test`, file: t.pkg, message: firstLogLine(log) });
      }
      if (mode === 'related' && report.total > RELATED_TEST_CEILING) {
        deps.print(`${label}: ${report.total} tests is close to the whole suite: a central file pulled in its import graph. Next time leave it out of --related and name its tests with --also`);
      }
      if (mode === 'related' && report.total === 0) {
        uncovered.push(...files.map((f) => (t.pkg === '.' ? f : `${t.pkg}/${f}`)));
        deps.print(`${label}: NO COVERAGE, no test imports ${files.join(', ')}`);
      } else {
        deps.print(`${label}: ${report.total} test(s), ${report.failures.length} failed${code !== 0 && report.failures.length === 0 ? `, exit ${code}` : ''} (log ${relativeTo(root, log)})`);
      }
    }
  }

  // Already red on the base this branch grew from: printed apart, never counted (audit OR-2).
  const split = splitBaseRed(recordToplevel(root), failures);
  failures = split.mine;
  const baseRed = split.baseRed;

  // State: what ran this time replaces its earlier status; what did not run keeps it.
  state.runs += 1;
  state.tscFailed = [...new Set([...state.tscFailed.filter((p) => !ranTsc.has(p)), ...tscFailedNow])].sort();
  for (const [pkg, ran] of ranTests) {
    const keep = (state.failedTests[pkg] ?? []).filter((f) => !ran.has(f));
    const now = failures.filter((f) => !f.key.startsWith('tsc ') && ran.has(f.file)).map((f) => f.file);
    const all = [...new Set([...keep, ...now])].sort();
    if (all.length) state.failedTests[pkg] = all; else delete state.failedTests[pkg];
  }
  for (const f of failures) state.seen[f.key] = (state.seen[f.key] ?? 0) + 1;

  // A lead that builds alone has no lanes: its failures are its own, so no owner is printed.
  const lanes = Object.values(peekRegistry(root, slug).lanes);
  for (const f of failures.slice(0, MAX_PRINTED_FAILURES)) {
    const again = state.seen[f.key] >= 2 ? ` [FAILED ${state.seen[f.key]}x: after a fix this goes to the owner]` : '';
    if (lanes.length === 0) { deps.print(`FAIL: ${f.key}${again}`); continue; }
    const owner = ownerOf(f.file, lanes);
    deps.print(`FAIL ${owner ?? `? (no lane owns ${f.file})`}: ${f.key}${again}`);
  }
  if (failures.length > MAX_PRINTED_FAILURES) deps.print(`... and ${failures.length - MAX_PRINTED_FAILURES} more (see the logs above)`);
  if (baseRed.length > 0 && split.record) {
    deps.print(`${baseRed.length} failure(s) were already red on ${split.record.sha.slice(0, 12)}, the base this branch grew from (recorded ${split.record.at.slice(0, 16).replace('T', ' ')}): not yours, not counted. The cut's suite owns them.`);
    for (const f of baseRed.slice(0, MAX_PRINTED_FAILURES)) deps.print(`BASE-RED (not yours): ${f.key}`);
    if (baseRed.length > MAX_PRINTED_FAILURES) deps.print(`... and ${baseRed.length - MAX_PRINTED_FAILURES} more base-red`);
  }
  for (const n of notRun) deps.print(`NOT RUN: ${n} (the wait ran out, could not start, or killed; the line above names who is ahead and your place is kept): do other work first, then run the same command`);

  const remaining = state.tscFailed.length > 0 || Object.keys(state.failedTests).length > 0;
  if (failures.length === 0 && notRun.length === 0 && !remaining) {
    rmSync(sp, { force: true });
    const besides = baseRed.length > 0 ? ` (${baseRed.length} base-red, not yours)` : '';
    deps.print(uncovered.length === 0
      ? `wave ${wave}: GREEN${besides}`
      : `wave ${wave}: nothing failed, but NOT GREEN: no test covers ${uncovered.join(', ')}. Add --also <test files>, or say in the report that it is untested`);
    return 0;
  }
  writeTestState(sp, state);
  if (failures.length > 0 || remaining) return 1;
  return HEAVY_LOCK_BUSY_EXIT;
}

/**
 * A worktree with no `dist/` turns every CLI-spawn test red for a reason the job did not cause.
 * Copy a sibling's green build of this code when there is one; otherwise say so before the run.
 */
function noteDist(deps: SessionDeps, root: string): void {
  try {
    const top = recordToplevel(root);
    if (distFingerprint(top) !== '' || !distGateApplies(top)) return;
    const seeded = seedDist(top);
    if (seeded.from) deps.print(`dist/: this worktree had none; ${seeded.why}`);
    else deps.print(`dist/: this worktree has none and ${seeded.why}, so the tests that run the built CLI will fail. Build first: dreamcontext builder heavy -- ${buildCommand(top) ?? 'npm run build'}`);
  } catch { /* the run says what it finds */ }
}

const relativeTo = (root: string, p: string) => p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
function firstLogLine(log: string): string {
  try { return readFileSync(log, 'utf-8').trim().split('\n').slice(-1)[0] ?? ''; } catch { return ''; }
}

// ─── a full suite's red files (no task needed) ───────────────────────────────

/** `builder test --failed` exits: green, still red, incomplete or never ran, build first. */
export const RECORD_GREEN_EXIT = 0;
export const RECORD_RED_EXIT = 1;
export const RECORD_INCOMPLETE_EXIT = 3;
export const RECORD_BUILD_FIRST_EXIT = 5;

const codeFile = (p: string) => /\.[cm]?[jt]sx?$/.test(p);

/**
 * Rerun what this worktree's whole-suite records left open (plan C3), per suite target with its
 * own config. The scope is the tool's, never the caller's: a red record's files, plus the tests
 * related to `git diff <redTree> <now>` (a fix and anything merged since), plus the CLI-spawn set
 * when that diff touches `src/`; `--related` / `--also` only add. A closed green record reruns the
 * related scope of whatever changed since its green tree. {@link judgeSuiteRun} decides the end
 * state. Exit: 0 green, 1 still red, 3 incomplete or nothing to rerun, 5 build first.
 */
export async function builderTestRecords(deps: SessionDeps, opts: { related?: string[]; also?: string[]; fresh?: boolean; onlyRed?: boolean; guardFrom?: string[]; hubTests?: string[] }): Promise<number> {
  const top = recordToplevel(deps.root());
  const branch = branchOf(top);
  const records = suiteRecordsHere(top, branch).filter((r) => !opts.onlyRed || r.state === 'red');
  if (records.length === 0) {
    if (!opts.onlyRed) deps.print(`no full-suite record on this worktree and branch (${branch ?? 'detached HEAD'}): no file list to rerun. The full suite runs once per release cut (builder heavy --detach -- npm test).`);
    return opts.onlyRed ? RECORD_GREEN_EXIT : RECORD_INCOMPLETE_EXIT;
  }
  const rd = receiptsDir(top);
  if (!rd) { deps.print('not a git repo: no record'); return RECORD_INCOMPLETE_EXIT; }
  const dir = join(rd, 'suite-runs');
  mkdirSync(dir, { recursive: true });
  const now = contentTree(top);
  const extraRelated = normalizeOwns(top, opts.related ?? []);
  const extraAlso = normalizeOwns(top, opts.also ?? []);
  const codes: number[] = [];
  for (const r of records) {
    const name = r.target;
    if (r.state === 'running') { deps.print(`${name}: a full run is still going (pid ${r.pid}); wait for it${r.checkId ? `: builder heavy --wait ${r.checkId}` : ''}`); codes.push(RECORD_INCOMPLETE_EXIT); continue; }
    if (r.state === 'incomplete') { deps.print(`${name}: INCOMPLETE (${r.reason ?? 'no reason kept'}): no file list, the full run did not finish. Nothing to rerun; it never reads as green.`); codes.push(RECORD_INCOMPLETE_EXIT); continue; }
    const base = r.state === 'red' ? r.redTree : r.greenTree;
    const diff = base && now ? treeDiff(top, base, now) : null;
    if (!diff) {
      deps.print(`${name}: INCOMPLETE, the tree the record was proven on (${base?.slice(0, 12) ?? 'none'}) cannot be compared with now; never "nothing changed"`);
      codes.push(RECORD_INCOMPLETE_EXIT);
      continue;
    }
    if (r.state === 'green' && diff.length === 0) { deps.print(`${name}: nothing open since ${base!.slice(0, 12)} (closed green, log ${r.greenLog ?? r.log ?? '-'})`); codes.push(RECORD_GREEN_EXIT); continue; }
    const deleted = new Set(diff.filter((d) => d.status === 'D').map((d) => d.path));
    // A deleted path has no tests to relate; its importers changed too, so they are in the diff.
    const related = [...new Set([...diff.filter((d) => d.status !== 'D' && codeFile(d.path)).map((d) => d.path), ...extraRelated])].sort();
    const touchesSrc = diff.some((d) => d.path.startsWith('src/'));
    const cli = touchesSrc ? cliSpawnTests(top, r.config) : [];
    // Only git's word drops a red file (a delete; a rename is a delete plus an add). A file that
    // is merely not on disk stays required, so it reads as missing and keeps the record red.
    const gone = r.files.filter((f) => deleted.has(f));
    for (const f of gone) deps.print(`${name}: ${f} is deleted since the red, listed as such`);
    // Guard tests that read a changed file by path (any file, not only code: a briefing, a CSS file).
    const changedNow = [...new Set([...diff.filter((d) => d.status !== 'D').map((d) => d.path), ...extraRelated, ...normalizeOwns(top, opts.guardFrom ?? [])])];
    const guards = inSuite(top, [...addPathGuards(top, { tsc: [], tests: [] }, changedNow), ...normalizeOwns(top, opts.hubTests ?? [])], r.config);
    const explicit = [...new Set([...r.files.filter((f) => !gone.includes(f)), ...cli, ...guards, ...extraAlso])].sort();
    // The build is judged on the tree this rerun starts from, and held to its bytes to the end.
    const proof = cli.length > 0 && distGateApplies(top, r.config) ? distProof(top, now) : null;
    if (proof) {
      const dc = proof.check;
      if (!dc.ok) {
        deps.print(`${name}: build first: ${dc.why}. The rerun holds ${cli.length} test file(s) that run the built CLI. NOTHING ran.`);
        deps.print(`  dreamcontext builder heavy -- ${buildCommand(top)}`);
        codes.push(RECORD_BUILD_FIRST_EXIT);
        continue;
      }
    }
    if (related.length === 0 && explicit.length === 0) {
      deps.print(`${name}: nothing to rerun (no red file left and no code changed since ${base!.slice(0, 12)}); the record stays ${r.state}`);
      codes.push(r.state === 'green' ? RECORD_GREEN_EXIT : RECORD_INCOMPLETE_EXIT);
      continue;
    }
    deps.print(`${name}: rerunning ${explicit.length} file(s) by name (${r.files.length - gone.length} red${cli.length ? `, ${cli.length} CLI-spawn` : ''}${guards.length ? `, ${guards.length} path guard(s)` : ''}) + tests related to ${related.length} changed file(s) since ${base!.slice(0, 12)}`);
    const tag = `${r.id}-${Date.now()}`;
    const failureFiles: string[] = [];
    const redIds: BaseRedTest[] = [];
    const ranFiles = new Set<string>();
    let worstExit = 0;
    let noReport = false;
    let notRun = false;
    let explicitLog: string | undefined;
    for (const mode of ['related', 'explicit'] as const) {
      const files = mode === 'related' ? related : explicit;
      if (files.length === 0) continue;
      const out = join(dir, `${tag}-${mode}.json`);
      const log = out.replace(/\.json$/, '.log');
      if (mode === 'explicit') explicitLog = log;
      const code = await deps.runCheck(testArgv('vitest', mode, files, out, r.config), top, log, { fresh: opts.fresh });
      if (code == null) { notRun = true; deps.print(`${name}: NOT RUN (${mode}): the wait ran out or it was killed; run the same command again`); continue; }
      if (code !== 0) worstExit = code;
      if (!existsSync(out)) { noReport = true; deps.print(`${name} ${mode}: exit ${code}, no report (log ${relativeTo(top, log)})`); continue; }
      const report = parseTestReport(readFileSync(out, 'utf-8'), top);
      for (const f of report.files) ranFiles.add(f);
      failureFiles.push(...report.failures.map((f) => f.file));
      for (const f of report.failures) if (f.test !== undefined) redIds.push({ file: f.file, test: f.test });
      if (mode === 'related' && report.total > RELATED_TEST_CEILING) deps.print(`${name}: ${report.total} tests: the scope of the diff ran close to the whole suite, because ${related.length} file(s) changed since ${base!.slice(0, 12)} reach most tests (scope of the diff, not a second full run)`);
      deps.print(`${name} ${mode}: ${report.total} test(s), ${new Set(report.failures.map((f) => f.file)).size} file(s) red (log ${relativeTo(top, log)})`);
    }
    if (notRun) { codes.push(RECORD_INCOMPLETE_EXIT); continue; }
    const summary = noReport ? { ...summaryFromReport(failureFiles, worstExit), found: false } : summaryFromReport(failureFiles, worstExit);
    const missing = explicit.filter((f) => !ranFiles.has(f));
    const j = judgeSuiteRun({ exit: worstExit, exitNotOwned: null, summary, missing, dist: proof ? distProofHeld(top, proof) : null });
    const at = new Date().toISOString();
    if (j.state === 'green' && now && pinTree(top, r.id, 'green', now)) {
      writeSuiteRecord({ ...r, state: 'green', files: [], greenTree: now, greenLog: explicitLog ?? r.greenLog, reason: `closed by builder test --failed (was ${r.state}${r.files.length ? `: ${r.files.join(', ')}` : ''})`, at, because: undefined, ceilingStreak: undefined });
      deps.print(`${name}: GREEN, the record is closed and kept (green tree ${now.slice(0, 12)}); a second --failed says "nothing open"`);
      codes.push(RECORD_GREEN_EXIT);
    } else if (j.state === 'red' && now && pinTree(top, r.id, 'red', now)) {
      // A required file that ran no tests has no id: it stands as a load failure.
      const ids = [...redIds, ...j.files.filter((f) => !redIds.some((t) => t.file === f)).map((file) => ({ file, test: null }))];
      writeSuiteRecord({ ...r, state: 'red', files: j.files, redTree: now, reason: j.reason, at }, { tests: ids });
      deps.print(`${name}: still RED, ${j.files.length} file(s): fix them, then the same command again`);
      for (const f of j.files) deps.print(`  red: ${f}`);
      codes.push(RECORD_RED_EXIT);
    } else {
      deps.print(`${name}: INCOMPLETE, ${j.reason}; the record is left as it was (${r.state})`);
      codes.push(RECORD_INCOMPLETE_EXIT);
    }
  }
  if (codes.includes(RECORD_BUILD_FIRST_EXIT)) return RECORD_BUILD_FIRST_EXIT;
  if (codes.includes(RECORD_RED_EXIT)) return RECORD_RED_EXIT;
  if (codes.includes(RECORD_INCOMPLETE_EXIT)) return RECORD_INCOMPLETE_EXIT;
  return RECORD_GREEN_EXIT;
}

// ─── commander wiring ────────────────────────────────────────────────────────

function run(deps: SessionDeps, action: () => Promise<number>): Promise<void> {
  return action().then(
    (code) => { process.exitCode = code; },
    (err: unknown) => {
      deps.printErr(`builder: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = BUILDER_INPUT_EXIT;
    },
  );
}

export function registerBuilderSessionCommands(cmd: Command, deps: SessionDeps = DEFAULT_SESSION_DEPS): void {
  cmd
    .command('base')
    .argument('<slug>', 'The task slug')
    .option('--prompt-file <file>', 'Mint: what the base reads (the task doc and the code every lane touches)')
    .option('--update <file>', 'Resume the ready base with this delta (what a wave landed), write-ahead into the task log')
    .option('--wave <n>', 'With --update: the wave the delta closes')
    .option('--effort <level>', `Mint only: ${BUILDER_EFFORTS.join('|')} (default ${BUILDER_DEFAULT_EFFORT}); forks reuse it`)
    .option('--remint', 'Replace the current base with a fresh one')
    .option('--max-wait <seconds>', `How long to block for it (max ${WAIT_SLICE_MAX_S})`)
    .description(`Mint or update the builder base every fork reads from cache (capped at ${kTok(BASE_TOKEN_CAP)} tokens)`)
    .action((slug: string, opts: { promptFile?: string; update?: string; wave?: string; effort?: string; remint?: boolean; maxWait?: string }) =>
      run(deps, () => builderBase(deps, slug, opts)));

  for (const kind of ['spawn', 'fork'] as const) {
    cmd
      .command(kind)
      .argument('<slug>', 'The task slug')
      .argument('<lane>', 'Wave-qualified lane id, e.g. w1-A')
      .requiredOption('--owns <paths...>', 'The files (or directories) only this lane may change')
      .requiredOption('--prompt-file <file>', 'The lane brief')
      .option('--name <text>', 'What it builds, for the live map')
      .option('--tool <id>', 'Run the lane on another registered tool (e.g. gemini); a tool with no fork starts a fresh builder and says so')
      .option(kind === 'spawn' ? '--effort <level>' : '--canary', kind === 'spawn'
        ? `${BUILDER_EFFORTS.join('|')} (default ${BUILDER_DEFAULT_EFFORT})`
        : `Wait for the first call and report the cache read (exit ${BUILDER_CANARY_MISS_EXIT} on a miss, ${BUILDER_WAIT_RUNNING_EXIT} when none landed in ${CANARY_MAX_MS / 60_000} min)`)
      .description(kind === 'spawn'
        ? 'Start a fresh builder for one lane (detached; returns at once)'
        : 'Start a builder forked from the base, so it starts knowing what the base read (detached)')
      .action((slug: string, lane: string, opts: LaneOptions) =>
        run(deps, () => builderLane(deps, slug, lane, kind === 'fork' ? 'fork' : 'fresh', opts)));
  }

  cmd
    .command('tool-run', { hidden: true })
    .argument('<slug>', 'The task slug')
    .argument('<id>', 'The lane id')
    .requiredOption('--tool <id>', 'The registered tool')
    .requiredOption('--run <id>', 'This helper run\'s id (the registry record it belongs to)')
    .requiredOption('--prompt-file <file>', 'The turn')
    .option('--resume <session>', 'The received session to continue')
    .description('INTERNAL: one builder turn on another tool through its adapter (started detached by spawn, fork, resume)')
    .action((slug: string, id: string, opts: ToolRunOptions) => run(deps, () => builderToolRun(deps, slug, id, opts)));

  cmd
    .command('resume')
    .argument('<slug>', 'The task slug')
    .argument('<lane>', 'The lane id')
    .requiredOption('--message-file <file>', 'Exactly the findings or failing output, nothing else')
    .option('--force', `Resume past ${MAX_RESUMES} rounds`)
    .description('Resume the same builder (detached): it fixes and again runs no tests')
    .action((slug: string, lane: string, opts: { messageFile?: string; force?: boolean }) =>
      run(deps, () => builderResume(deps, slug, lane, opts)));

  cmd
    .command('wait')
    .argument('<slug>', 'The task slug')
    .option('--lanes <ids>', 'Comma-separated ids (default: every session whose result was not reported yet)')
    .option('--any', 'Return as soon as one of them returns')
    .option('--max-wait <seconds>', `Block at most this long (max and default ${WAIT_SLICE_MAX_S})`)
    .description(`Block until builders return: exit 0 all reported, ${BUILDER_WAIT_RUNNING_EXIT} still running, ${BUILDER_WAIT_ATTENTION_EXIT} one needs attention`)
    .action((slug: string, opts: { lanes?: string; any?: boolean; maxWait?: string }) =>
      run(deps, () => builderWait(deps, slug, opts)));

  cmd
    .command('test')
    .argument('[slug]', 'The task slug (none with --failed: rerun the red files a full suite left on this worktree)')
    .option('--wave <n|final>', 'With a task: the wave being checked, or final for the run-end check (failures are tracked per wave)')
    .option('--related <files...>', 'Changed files: type-check their packages and run the tests that import them')
    .option('--failed', 'Re-run only what failed last time (plus --related when given); with no task, the red files of this worktree\'s full-suite record plus the tests related to what changed since')
    .option('--also <tests...>', 'Test files related cannot see (they read files by path)')
    .option('--fresh', 'Run every check even when a green receipt for the same code exists (the run is recorded)')
    .option('--wide-related', 'Run --related even when it pulls in nearly the whole suite (a central file); the default refuses and names the file')
    .option('--merge <revs...>', 'On an integration branch: check only what these merges changed (a merge commit or a range like dev..HEAD): related tests of the files the merge itself made, a type-check of what it brought')
    .description(`Wave-end check through the heavy lock: exit 0 green, 1 failures (key + owning lane), ${HEAVY_LOCK_BUSY_EXIT} a check did not run. With --failed and no task: 0 green (the record closes, kept), 1 still red, ${RECORD_INCOMPLETE_EXIT} incomplete or no record, ${RECORD_BUILD_FIRST_EXIT} build first`)
    .action((slug: string | undefined, opts: TestOptions) => run(deps, () => builderTest(deps, slug, opts)));

  cmd
    .command('guards')
    .argument('[files...]', 'Changed files, repo-relative')
    .option('--since <rev>', 'Add every file changed between <rev> and HEAD')
    .option('--named', 'A small job\'s related tests only: guards that name a changed file, and the tests that import one directly (no folder walkers: those are the release suite\'s)')
    .description('The guard tests that read these files by path (related follows imports only and never selects them), one per line; builder test --related adds them on its own')
    .action((files: string[], opts: { since?: string; named?: boolean }) => run(deps, () => builderGuards(deps, files, opts)));

  cmd
    .command('status')
    .argument('<slug>', 'The task slug')
    .description('One line per builder session of the task (never blocks)')
    .action((slug: string) => run(deps, () => builderStatus(deps, slug)));
}
