import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import path, { posix, type PlatformPath } from 'node:path';
import { FAST_SLOTS, heavyRepoDir } from './builder-tools.js';
import { heavyStep, shellSegments, type HeavyStep } from './run-budget.js';

/**
 * Which line a check stands in, and its place there. Measured 2026-10-31 (session 40822564, first
 * 57 minutes): code 5, standing in line with nothing running 20. One line per repo meant a
 * one-file test waited behind a whole browser script, and a wait that ran out lost its place.
 *
 * Two lines:
 *   fast   a short check: a few named test files, a related run that reaches few test files
 *          (`countRelatedTests`), `tsc` on its own, a `look.mjs` glance. It never touches the repo's heavy lock, only a small machine-wide
 *          set of fast slots (`fastSlotLimit`), so memory stays bounded.
 *   heavy  everything else, anything this file cannot prove short included. Fail closed: a wrong
 *          "heavy" costs a wait, a wrong "fast" puts a long job beside the others.
 *
 * Tickets: every waiter has a file. In a line the smaller job goes first, and nobody starves: past
 * {@link QUEUE_AGE_MS} a ticket outranks every size, oldest first. A wait that runs out does not
 * lose the ticket: it stays parked for {@link QUEUE_KEEP_MS}, blocks nobody, and the same command
 * from the same checkout takes its old place back.
 *
 * THE table of which command goes where is `queueOf`, here and nowhere else.
 * tests/unit/heavy-queue.test.ts pins it. Any fs trouble fails open: a check is never blocked by
 * its own bookkeeping.
 */

export type QueueLine = 'fast' | 'heavy';

/** The exit of a step stopped with `builder heavy --cancel` (its own call, and `--wait` on it). */
export const HEAVY_CANCELLED_EXIT = 79;

export const FAST_TEST_FILES = 8;
export { FAST_SLOTS };
export const QUEUE_AGE_MS = 10 * 60 * 1000;
/** How long a place outlives its process: time for the agent to read the message and come back. */
export const QUEUE_KEEP_MS = 15 * 60 * 1000;
const HEARTBEAT_MS = 20_000;

/** Machine-wide, every repo together: the fast line's own {@link FAST_SLOTS} at any load. 0 = none at a hard stop (serious heat, critical memory): one step machine-wide, whatever its size. */
export function fastSlotLimit(hardStop: boolean): number {
  return hardStop ? 0 : FAST_SLOTS;
}

/** `shared`: only tests and type-checks, which need no turn on the checkout (the fast line never took one). */
export interface QueuePick { line: QueueLine; size: number; why: string; shared: boolean }

const SIZE = { check: 1, look: 2, unknown: 3, build: 3, simulator: 3, browser: 4, suite: 5 } as const;

/** Shell glue that runs nothing long around a real step. */
const GLUE = /^(?:cd\s|export\s|true$|echo\s|tail\b|head\b|grep\b|tee\b|wc\b|cat$)/;

/**
 * A dependency install into this checkout (`npm ci`, `npm install` with no package named): a new
 * worktree's first step. It is short (539 packages in 15 s, 2026-12-20) and touches nothing
 * shared, yet as "not a known check" it stood in the heavy line: a 4-file phone fix waited 16 min
 * behind another job's 38-min suite to run it. It takes the fast line.
 */
const DEPS_INSTALL = /^npm\s+(?:ci|install|i)(?:\s+(?:--?[a-z][\w-]*(?:=\S+)?|\d?>&\d|\d?>\s*\/dev\/null))*\s*$/;

/** A test run that names no plain files (`vitest run tests/unit`) can be the whole suite. */
const unbounded = (step: HeavyStep): boolean =>
  step.kind === 'check' && step.target !== 'tsc' && step.scoped === undefined && !step.related;

function stepSize(step: HeavyStep): number {
  if (step.kind === 'browser') return step.scoped ? SIZE.look : SIZE.browser;
  if (unbounded(step)) return SIZE.suite;
  return SIZE[step.kind];
}

/** How many test files reach these sources, or null when it cannot tell. */
export type RelatedCount = (sources: string[]) => number | null;

function isFast(step: HeavyStep, countRelated?: RelatedCount): boolean {
  if (step.kind === 'browser') return step.scoped === 1;
  if (step.kind !== 'check') return false;
  if (step.target === 'tsc') return !step.emits;
  if (step.related) {
    // Three source files can be a central module's whole import graph (648 tests, measured here).
    const n = step.related.length > 0 ? countRelated?.(step.related) ?? null : null;
    return n !== null && n <= FAST_TEST_FILES;
  }
  return step.scoped !== undefined && step.scoped > 0 && step.scoped <= FAST_TEST_FILES;
}

const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+|require\(\s*|vi\.mock\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * A source as `git ls-files` names it: relative to the repo root, `/`-separated. Null outside the
 * repo. On Windows git prints the root as `D:/a/repo` and a source may come as `src\\x.ts` or
 * `D:\\a\\repo\\src\\x.ts`; both resolve through the platform's own path rules first.
 */
export function repoRelativeSource(root: string, cwd: string, source: string, p: PlatformPath = path): string | null {
  const rel = p.relative(p.resolve(root), p.resolve(cwd, source));
  if (!rel || rel.startsWith('..') || p.isAbsolute(rel)) return null;
  return rel.split(p.sep).join('/');
}

/**
 * The test files that reach `sources` through relative imports, read from the tracked files with
 * `git ls-files`. It stops counting past `cap`. Null: not a repo, or nothing to read. A dynamic
 * or aliased import is not seen, so this is a good estimate and not a proof.
 */
export function countRelatedTests(cwd: string, sources: readonly string[], cap: number = FAST_TEST_FILES): number | null {
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.mts', '*.js', '*.mjs'], { cwd: root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
    const known = new Set(files);
    const importers = new Map<string, string[]>();
    const noExt = (p: string) => p.replace(/\.[cm]?[jt]sx?$/, '');
    const byStem = new Map<string, string>();
    for (const f of files) { byStem.set(noExt(f), f); byStem.set(noExt(f).replace(/\/index$/, ''), f); }
    for (const f of files) {
      let text: string;
      try { text = readFileSync(join(root, f), 'utf-8'); } catch { continue; }
      for (const m of text.matchAll(IMPORT)) {
        const target = byStem.get(noExt(posix.resolve('/', posix.dirname(f), m[1]).slice(1))); // git paths are always /
        if (target) importers.set(target, [...(importers.get(target) ?? []), f]);
      }
    }
    const seen = new Set<string>();
    const tests = new Set<string>();
    const todo = sources.map((s) => repoRelativeSource(root, cwd, s)).filter((s): s is string => s !== null && known.has(s));
    if (todo.length === 0) return null;
    while (todo.length > 0) {
      const f = todo.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      if (TEST_FILE.test(f)) tests.add(f);
      if (tests.size > cap) return tests.size;
      todo.push(...(importers.get(f) ?? []));
    }
    return tests.size;
  } catch {
    return null;
  }
}

/**
 * The test files (repo-relative, sorted) that import one of `sources` DIRECTLY, by a relative
 * specifier: what a central file's own tests are when its whole import graph is nearly the suite.
 * Null when git cannot list the files.
 */
export function directTestImporters(cwd: string, sources: readonly string[]): string[] | null {
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.mts', '*.js', '*.mjs'], { cwd: root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
    const noExt = (p: string) => p.replace(/\.[cm]?[jt]sx?$/, '');
    const want = new Set(sources.map((s) => repoRelativeSource(root, cwd, s)).filter((s): s is string => s !== null).flatMap((s) => [noExt(s), noExt(s).replace(/\/index$/, '')]));
    const out: string[] = [];
    for (const f of files) {
      if (!TEST_FILE.test(f)) continue;
      let text: string;
      try { text = readFileSync(join(root, f), 'utf-8'); } catch { continue; }
      for (const m of text.matchAll(IMPORT)) {
        if (want.has(noExt(posix.resolve('/', posix.dirname(f), m[1]).slice(1)))) { out.push(f); break; }
      }
    }
    return out.sort();
  } catch {
    return null;
  }
}

/** How many test files the package at `cwd` tracks: the denominator of a --related file's share. */
export function countTestFiles(cwd: string): number {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.mts', '*.js', '*.mjs'], { cwd, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter((f) => f && TEST_FILE.test(f)).length;
  } catch {
    return 0;
  }
}

/**
 * What a waiter may show of its command: words from this fixed list and nothing of the command.
 * A label lands in another repo's transcript and in the ledger for good, and any part of a shell
 * line can be a secret (three reviews, three more forms), so none of it is copied.
 */
export function safeLabel(command: string, scripts: Record<string, string> = {}): string {
  const names = shellSegments(command).map((s) => {
    const step = heavyStep(s, scripts);
    if (!step) return null;
    if (step.kind === 'browser') return step.scoped ? 'look' : 'browser script';
    return step.kind === 'check' ? (step.target === 'tsc' ? 'tsc' : 'tests') : step.kind;
  });
  return [...new Set(names.filter(Boolean))].join(' + ') || 'a check';
}

/**
 * Which line this command stands in. Every shell segment counts: `look.mjs; npm run build` is a
 * build, and a segment nobody recognises (`sleep 900`) could be anything, so it is heavy.
 */
export function queueOf(command: string, scripts: Record<string, string> = {}, countRelated?: RelatedCount): QueuePick {
  const steps: HeavyStep[] = [];
  let unknown = false;
  let deps = false;
  for (const s of shellSegments(command)) {
    const step = heavyStep(s, scripts);
    if (step) steps.push(step);
    else if (DEPS_INSTALL.test(s.trim()) && !/\s(?:-g|--global)\b/.test(s)) deps = true;
    else if (!GLUE.test(s)) unknown = true;
  }
  if (!unknown && deps && steps.length === 0) return { line: 'fast', size: SIZE.check, why: 'dependency install', shared: false };
  const size = Math.max(steps.length === 0 || unknown ? SIZE.unknown : 0, ...steps.map(stepSize));
  if (unknown || steps.length === 0) return { line: 'heavy', size, why: 'not a known short check', shared: false };
  // What cannot touch a build's output: a type-check that writes nothing, or tests named by file.
  // A related run or a folder can reach the whole suite, so it keeps its turn on the checkout.
  const shared = steps.every((s) => s.kind === 'check' && (s.target === 'tsc' ? !s.emits : (s.scoped ?? 0) > 0));
  const long = steps.find((s) => !isFast(s, countRelated));
  // A check too big for the fast line is no small job: it does not pass a build in the slot line.
  if (long) return { line: 'heavy', size: long.kind === 'check' ? Math.max(size, SIZE.build) : size, why: long.kind === 'check' ? `${long.target}: too many tests, or unnamed` : `${long.kind} ${long.target}`, shared };
  return { line: 'fast', size, why: steps.map((s) => s.target).join(' + '), shared };
}

/** The same command from the same checkout is the same job: that is what keeps its place. */
export const jobKey = (cwd: string, command: string): string =>
  createHash('sha256').update(`${cwd}\0${command}`).digest('hex').slice(0, 16);

const idOf = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
/** The project a check belongs to: its repo's common git dir, so every worktree of one repo is one project. */
export const projectId = (cwd: string): string => idOf(heavyRepoDir(cwd));
/** The checkout a check comes from: its own heavy lock (one per worktree). */
export const checkoutId = (lockPath: string): string => idOf(lockPath);

export interface Ticket {
  key: string;
  pid: number;
  /** When this job first asked. A retry keeps it: that IS the kept place. */
  at: number;
  /** The last sign of life of its waiter. */
  seen: number;
  size: number;
  label: string;
  /** The machine that wrote it: a pid means nothing on another host. */
  host?: string;
  /** The wait ran out on purpose: the place is kept without a process (see {@link QueuePlace.park}). */
  parked?: boolean;
  /** It cannot run right now (a browser step with both browser slots busy): it stands in the line but holds nobody back, unless it is starving. */
  blocked?: boolean;
  /** The project it belongs to (a hash of its repo's common git dir): the unit of a fair turn. */
  project?: string;
  /** The checkout it came from (a hash of its heavy lock path): what `builder heavy --cancel mine` drops. */
  checkout?: string;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException)?.code !== 'ESRCH'; }
}

/** A waiting ticket whose process is gone was killed (a tool timeout, a closed shell): a ghost. Another host's pid says nothing, so it stays. */
const ghost = (t: Ticket): boolean => !t.parked && (t.host === undefined || t.host === hostname()) && !alive(t.pid);

const isLive = (t: Ticket, now: number): boolean => now - t.seen <= HEARTBEAT_MS * 4 && alive(t.pid);

function write(dir: string, t: Ticket): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${t.key}.json`);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(t));
  renameSync(tmp, path);
}

/**
 * Every ticket in the line. One whose waiter was killed before it parked (a ghost) is left out, so
 * it is never counted or listed; its FILE stays until its keep ends, because the retry of the same
 * job inherits its `at` (see {@link readKept}).
 */
export function readTickets(dir: string, now: number): Ticket[] {
  return readKept(dir, now).filter((t) => !ghost(t));
}

/** Every ticket still inside its keep, ghosts too; one past its keep, or unreadable, is deleted on the way. */
function readKept(dir: string, now: number): Ticket[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const out: Ticket[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    let t: Ticket | null = null;
    try { t = JSON.parse(readFileSync(path, 'utf-8')) as Ticket; } catch { /* torn or gone */ }
    if (t && typeof t.key === 'string' && typeof t.at === 'number' && typeof t.seen === 'number' && now - t.seen <= QUEUE_KEEP_MS) {
      out.push(t);
      continue;
    }
    try { rmSync(path, { force: true }); } catch { /* raced */ }
  }
  return out;
}

/** Inside one project: the starving by age, then the smallest, then the first to ask. */
function byNeed(now: number): (a: Ticket, b: Ticket) => number {
  const aged = (t: Ticket) => now - t.at >= QUEUE_AGE_MS;
  return (a, b) => {
    if (aged(a) !== aged(b)) return aged(a) ? -1 : 1;
    if (aged(a)) return a.at - b.at;
    return a.size - b.size || a.at - b.at || a.key.localeCompare(b.key);
  };
}

/** Steps each project runs now, by {@link Ticket.project}: what a fair turn is counted from. */
export type Running = Readonly<Record<string, number>>;

/**
 * Who goes next. The line is shared by every project on the Mac (owner, 2026-12-13: a Acme
 * one-screen job waited behind another project's builds), so turns go round the projects: the
 * next place goes to the project running and already placed the fewest, its own most needy job
 * first (the starving by age, then the smallest, then the first to ask); a tie goes to the
 * neediest of those heads. A small job therefore waits behind at most one job of each other
 * project, never behind a whole line of one, and nobody starves: every placed job raises its
 * project's count. A ticket with no project (an older CLI) is a project of its own.
 */
export function ordered(tickets: readonly Ticket[], now: number, running: Running = {}): Ticket[] {
  const need = byNeed(now);
  const groups = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const g = t.project ?? `?${t.key}`;
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  for (const list of groups.values()) list.sort(need);
  const share = new Map<string, number>([...groups.keys()].map((g) => [g, running[g] ?? 0]));
  const out: Ticket[] = [];
  while (out.length < tickets.length) {
    let pick: string | null = null;
    for (const [g, list] of groups) {
      if (list.length === 0) continue;
      if (pick === null) { pick = g; continue; }
      const d = share.get(g)! - share.get(pick)!;
      if (d < 0 || (d === 0 && need(list[0], groups.get(pick)![0]) < 0)) pick = g;
    }
    out.push(groups.get(pick!)!.shift()!);
    share.set(pick!, share.get(pick!)! + 1);
  }
  return out;
}

export interface QueueSpot { position: number; ahead: Ticket[] }

/** One waiter's ticket in one line. */
export class QueuePlace {
  private lastBeat = 0;
  private blocked = false;
  private constructor(private readonly dir: string, private readonly key: string, private readonly running: () => Running) {}

  /** Take a place, or the one this job already has. Never throws. `running`: each project's steps
   *  running now on what this line hands out, for the fair turn (none: every project at zero). */
  static enter(dir: string, job: { key: string; size: number; label: string; project?: string; checkout?: string }, now: number, running: () => Running = () => ({})): QueuePlace {
    const place = new QueuePlace(dir, job.key, running);
    try {
      const old = readKept(dir, now).find((t) => t.key === job.key);
      write(dir, {
        key: job.key, pid: process.pid, host: hostname(), at: old?.at ?? now, seen: now, size: job.size, label: job.label.slice(0, 120),
        ...(job.project ? { project: job.project } : {}), ...(job.checkout ? { checkout: job.checkout } : {}),
      });
      place.lastBeat = now;
    } catch { /* no ticket: spot() reads as first in line */ }
    return place;
  }

  /** Parked tickets block nobody: only this one and the live ones stand in the line. */
  spot(now: number): QueueSpot {
    const all = readTickets(this.dir, now);
    if (!all.some((t) => t.key === this.key)) return { position: 1, ahead: [] };
    // A blocked step cannot use a slot now, so it does not hold the place of one that can; a
    // starving one (past QUEUE_AGE_MS) still outranks everybody, which is what protects it.
    let running: Running = {};
    try { running = this.running(); } catch { /* a fair turn is a courtesy: no count reads as all at zero */ }
    const line = ordered(all.filter((t) => t.key === this.key || (isLive(t, now) && (!t.blocked || now - t.at >= QUEUE_AGE_MS))), now, running);
    const i = line.findIndex((t) => t.key === this.key);
    return { position: i + 1, ahead: line.slice(0, i) };
  }

  /** May this waiter try now? Its turn is among the first `room` live places (1 for a lock, the
   *  free slot count for slots). Also its heartbeat. */
  myTurn(now: number, room: number = 1): boolean {
    try {
      if (now - this.lastBeat >= HEARTBEAT_MS) {
        const me = readTickets(this.dir, now).find((t) => t.key === this.key);
        if (me) write(this.dir, { ...me, pid: process.pid, host: hostname(), seen: now });
        this.lastBeat = now;
      }
      return this.spot(now).position <= Math.max(1, room);
    } catch {
      return true;
    }
  }

  /** Say whether this step can run right now. Written only when it changes. Never throws. */
  setBlocked(blocked: boolean, now: number): void {
    if (blocked === this.blocked) return;
    try {
      const me = readTickets(this.dir, now).find((t) => t.key === this.key);
      if (me) write(this.dir, { ...me, blocked: blocked || undefined });
      this.blocked = blocked;
    } catch { /* the place is a courtesy */ }
  }

  /** The check got its lock: the place is spent. */
  leave(): void {
    try { rmSync(join(this.dir, `${this.key}.json`), { force: true }); } catch { /* gone */ }
  }

  /** The wait ran out: the file stays, and its seen time starts the keep. */
  park(now: number): void {
    try {
      const me = readTickets(this.dir, now).find((t) => t.key === this.key);
      if (me) write(this.dir, { ...me, seen: now, parked: true });
    } catch { /* the place is a courtesy */ }
  }
}

/**
 * Drop every kept ticket `which` picks, in each line folder: a cancelled job gives its place back.
 * Only call it once the waiter is gone, or its own park writes the ticket back. Never throws.
 */
export function dropTickets(dirs: readonly string[], which: (t: Ticket) => boolean, now: number): Ticket[] {
  const out: Ticket[] = [];
  for (const dir of dirs) {
    for (const t of readKept(dir, now)) {
      if (!which(t)) continue;
      try { rmSync(join(dir, `${t.key}.json`), { force: true }); out.push(t); } catch { /* raced */ }
    }
  }
  return out;
}

/** One readable row: `#2 tsc (first asked 40s ago)`. */
export function ticketRow(t: Ticket, i: number, now: number): string {
  return `#${i + 1} ${t.label} (first asked ${Math.round((now - t.at) / 1000)}s ago${t.blocked ? ', waiting for a browser slot, holds nobody back' : ''})`;
}
