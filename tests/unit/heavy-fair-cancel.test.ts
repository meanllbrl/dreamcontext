import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { QUEUE_AGE_MS, QueuePlace, checkoutId, dropTickets, ordered, projectId, readTickets, type Ticket } from '../../src/lib/heavy-queue.js';
import { heavyLockPath, heavySlotPaths, listProcesses, runningByProject } from '../../src/lib/builder-tools.js';
import { heavyQueueDir, heavySlotQueueDir } from '../../src/lib/heavy-acquire.js';
import { HEAVY_CANCELLED_EXIT, asForegroundJob, cancelHeavy, checksDir, liveJobs, processTree, readCheckState, writeCheckState } from '../../src/lib/heavy-jobs.js';
import { builderHeavy, type BuilderDeps } from '../../src/cli/commands/builder.js';
import { becauseSpent, fastBrowserScope, readBudget, recordCancelled, recordStart } from '../../src/lib/run-budget.js';

/**
 * The heavy line is one per Mac, shared by every project (owner, 2026-12-13: a Tilki one-screen
 * job waited behind another project's builds), so turns go round the projects; and a waiting or
 * running step can be stopped by its id (`builder heavy --cancel`), where a child used to kill
 * the processes by hand.
 */

const NOW = 10 * QUEUE_AGE_MS;
const t = (key: string, size: number, at: number, project?: string): Ticket => ({ key, pid: process.pid, at, seen: at, size, label: key, ...(project ? { project } : {}) });

describe('a fair turn across projects', () => {
  it('a small job waits behind at most one job of another project, never its whole line', () => {
    const line = ordered([
      t('a-build-1', 3, NOW - 9000, 'A'), t('a-build-2', 3, NOW - 8000, 'A'), t('a-build-3', 3, NOW - 7000, 'A'),
      t('b-look', 4, NOW - 100, 'B'),
    ], NOW);
    expect(line.map((x) => x.key)).toEqual(['a-build-1', 'b-look', 'a-build-2', 'a-build-3']);
  });

  it('the project that runs more now waits: a fresh job of an idle project goes first, even past the age rule', () => {
    const line = ordered([t('a-old', 3, NOW - QUEUE_AGE_MS - 1, 'A'), t('b-new', 4, NOW - 10, 'B')], NOW, { A: 2 });
    expect(line.map((x) => x.key)).toEqual(['b-new', 'a-old']);
  });

  it('turns go round: two busy projects alternate, each in its own order of need', () => {
    const line = ordered([
      t('a1', 5, NOW - 50, 'A'), t('a2', 1, NOW - 40, 'A'),
      t('b1', 3, NOW - 30, 'B'), t('b2', 2, NOW - 20, 'B'),
    ], NOW);
    expect(line.map((x) => x.key)).toEqual(['a2', 'b2', 'b1', 'a1']);
  });

  it('inside one project the old order holds: the starving by age, then the smallest', () => {
    const line = ordered([t('check', 1, NOW - 100, 'A'), t('old-suite', 5, NOW - QUEUE_AGE_MS, 'A'), t('tsc', 1, NOW - 200, 'A')], NOW);
    expect(line.map((x) => x.key)).toEqual(['old-suite', 'tsc', 'check']);
  });

  it('the slot line reads who runs from the slot files, and a waiter of an idle project is let through first', () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-fair-'));
    try {
      const slots = heavySlotPaths(root);
      writeFileSync(slots[0], JSON.stringify({ pid: process.pid, at: 1, project: 'A' }));
      writeFileSync(slots[1], JSON.stringify({ pid: process.pid, at: 1, project: 'A' }));
      writeFileSync(slots[2], JSON.stringify({ pid: process.pid, at: 1 }));
      expect(runningByProject(slots)).toEqual({ A: 2 });
      const dir = heavySlotQueueDir(root);
      const running = () => runningByProject(heavySlotPaths(root));
      const a = QueuePlace.enter(dir, { key: 'a-small', size: 1, label: 'tsc', project: 'A' }, NOW - 5000, running);
      const b = QueuePlace.enter(dir, { key: 'b-build', size: 3, label: 'build', project: 'B' }, NOW, running);
      expect(b.spot(NOW).position).toBe(1);
      expect(a.spot(NOW).position).toBe(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a project is its repo: every worktree of one repo has the same id, each its own checkout', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-proj-')));
    try {
      const repo = join(root, 'repo');
      mkdirSync(repo);
      const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
      git('init', '-q', '-b', 'main');
      git('-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'i');
      git('worktree', 'add', '-q', join(root, 'wt'), '-b', 'wt');
      expect(projectId(join(root, 'wt'))).toBe(projectId(repo));
      expect(checkoutId(heavyLockPath(join(root, 'wt')))).not.toBe(checkoutId(heavyLockPath(repo)));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('builder heavy --cancel', () => {
  let root: string;
  let repo: string;
  let slots: string;
  const kids: ChildProcess[] = [];

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-cancel-')));
    repo = join(root, 'repo');
    slots = join(root, 'slots');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
  });
  afterEach(() => {
    for (const k of kids) { try { k.kill('SIGKILL'); } catch { /* gone */ } }
    kids.length = 0;
    rmSync(root, { recursive: true, force: true });
  });

  const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

  /** A stand-in for a `builder heavy` runner with a worker under it, as `ps` shows it. */
  async function fakeRunner(): Promise<{ pid: number; worker: number }> {
    const script = join(root, 'runner.cjs');
    writeFileSync(script, [
      "const { spawn } = require('node:child_process');",
      "const w = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "console.log(w.pid);",
      // A runner that ignores SIGTERM: the grace must end it anyway, with its worker.
      "process.on('SIGTERM', () => {});",
      "setInterval(() => {}, 1000);",
    ].join('\n'));
    const k = spawn(process.execPath, [script, 'builder', 'heavy', '--run-id', 'x'], { stdio: ['ignore', 'pipe', 'ignore'] });
    kids.push(k);
    const worker = await new Promise<number>((r) => { k.stdout!.once('data', (c: Buffer) => r(Number(c.toString().trim()))); });
    return { pid: k.pid!, worker };
  }

  it('processTree walks every descendant from a ps table', () => {
    const ps = ['  10     1 00:01 a', '  11    10 00:01 b', '  12    11 00:01 c', '  13     1 00:01 d'].join('\n');
    expect(processTree(ps, 10)).toEqual([10, 11, 12]);
  });

  it('by id: stops the job and its worker (SIGKILL after the grace), frees its slot, drops its place, and --wait says CANCELLED', async () => {
    const { pid, worker } = await fakeRunner();
    const lock = heavyLockPath(repo);
    writeCheckState(repo, { id: 'habc1234', pid, state: 'started', command: 'npm test', log: join(root, 'x.log'), at: new Date().toISOString(), lock, ticket: 'k1', label: 'tests' });
    writeFileSync(join(root, 'x.log'), 'partial\n');
    // Its place in the slot line, parked as a killed waiter leaves it; and a slot it holds.
    QueuePlace.enter(heavySlotQueueDir(slots), { key: 'k1', size: 5, label: 'tests' }, Date.now()).park(Date.now());
    mkdirSync(slots, { recursive: true });
    writeFileSync(heavySlotPaths(slots)[0], JSON.stringify({ pid, at: Date.now(), project: 'A' }));
    const r = await cancelHeavy(repo, 'habc1234', { ps: listProcesses, slotDir: slots, graceMs: 600 });
    expect(r.error).toBeUndefined();
    expect(r.stopped).toEqual([{ id: 'habc1234', label: 'tests', processes: 2 }]);
    await new Promise((res) => setTimeout(res, 200));
    expect(gone(pid)).toBe(true);
    expect(gone(worker)).toBe(true);
    expect(runningByProject(heavySlotPaths(slots))).toEqual({});
    expect(readTickets(heavySlotQueueDir(slots), Date.now())).toEqual([]);
    expect(readCheckState(repo, 'habc1234')).toMatchObject({ state: 'done', cancelled: true, exit: HEAVY_CANCELLED_EXIT });
    const out: string[] = [];
    const err: string[] = [];
    const deps: BuilderDeps = { cwd: () => repo, print: (l) => out.push(l), printErr: (l) => err.push(l), ps: () => '', kill: () => {}, heavySlotDir: () => slots };
    expect(await builderHeavy(deps, [], { wait: 'habc1234' })).toBe(HEAVY_CANCELLED_EXIT);
    expect(err.join('\n')).toContain('CANCELLED');
  });

  it('mine: stops this checkout\'s jobs and drops its kept places, never another checkout\'s', async () => {
    const { pid } = await fakeRunner();
    const lock = heavyLockPath(repo);
    writeCheckState(repo, { id: 'hmine0001', pid, state: 'started', command: 'npm run build', log: '', at: new Date().toISOString(), lock, ticket: 'k-run', label: 'build', foreground: true });
    // Another checkout of the repo, alive: not mine.
    writeCheckState(repo, { id: 'hother001', pid: process.pid, state: 'started', command: 'tsc', log: '', at: new Date().toISOString(), lock: join(root, 'other.lock'), ticket: 'k-other', label: 'tsc', foreground: true });
    const now = Date.now();
    QueuePlace.enter(heavyQueueDir(lock), { key: 'k-parked', size: 3, label: 'build', checkout: checkoutId(lock) }, now).park(now);
    QueuePlace.enter(heavySlotQueueDir(slots), { key: 'k-theirs', size: 3, label: 'build', checkout: 'someone-else' }, now).park(now);
    const r = await cancelHeavy(repo, 'mine', { ps: listProcesses, slotDir: slots, graceMs: 600 });
    expect(r.stopped.map((j) => j.id)).toEqual(['hmine0001']);
    expect(r.parked.map((x) => x.key)).toEqual(['k-parked']);
    expect(existsSync(join(checksDir(repo), 'hmine0001.json'))).toBe(false);
    expect(readCheckState(repo, 'hother001')?.state).toBe('started');
    expect(readTickets(heavySlotQueueDir(slots), Date.now()).map((x) => x.key)).toEqual(['k-theirs']);
  });

  it('a recycled pid (no builder process) is never signalled; a wrong or ended id says so', async () => {
    const killed: number[] = [];
    writeCheckState(repo, { id: 'hreuse001', pid: process.pid, state: 'started', command: 'x', log: '', at: new Date().toISOString(), lock: heavyLockPath(repo), ticket: 'k', label: 'tests' });
    const r = await cancelHeavy(repo, 'hreuse001', { ps: () => `${process.pid} 1 00:01 /usr/bin/node something-else\n`, slotDir: slots, kill: (p) => { killed.push(p); }, graceMs: 0 });
    expect(killed).toEqual([]);
    expect(r.stopped).toEqual([]);
    expect(r.error).toMatch(/already ended/);
    expect(readCheckState(repo, 'hreuse001')?.state).toBe('done');
    expect((await cancelHeavy(repo, 'nope', { ps: () => '', slotDir: slots })).error).toMatch(/not a job id/);
    expect((await cancelHeavy(repo, 'hzzzzzz9', { ps: () => '', slotDir: slots })).error).toMatch(/no job/);
  });

  it('a running job learns it was cancelled (the mark goes down before the signal): CANCELLED, exit 79, never a red, and --wait agrees', async () => {
    const err: string[] = [];
    const deps: BuilderDeps = { cwd: () => repo, print: () => {}, printErr: (l) => err.push(l), ps: () => '', kill: () => {}, heavySlotDir: () => slots, heavyLimit: async () => 2 };
    // A marker in the check's own command line, so `ps` finds this check's process and no other.
    const marker = `/*${root}*/`;
    const run = builderHeavy(deps, [process.execPath, '-e', `${marker}setInterval(() => {}, 1000)`], { runId: 'hrun00001', maxWait: '5' });
    // Wait until the check's process is up. The slot file alone is not enough: it is written in
    // the line, before the runner awaits more work (`git rev-parse` for the worktree deps) and only
    // then spawns the check and starts listening for SIGTERM. A real SIGTERM in that gap ends the
    // process by default; the emitted one below has no default, so it was lost and `run` hung
    // (seen as a 60s/180s timeout whenever that gap was slow: the whole file, a loaded Mac).
    // The spawn and the SIGTERM listener are one synchronous block, so a live check means a listener.
    const checkPids = () => listProcesses().split('\n').filter((l) => l.includes(marker)).map((l) => Number(l.trim().split(/\s+/)[0]));
    for (let i = 0; i < 200 && checkPids().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(checkPids().length).toBeGreaterThan(0);
    expect(heavySlotPaths(slots).some((p) => existsSync(p))).toBe(true);
    let ended = false;
    void run.then(() => { ended = true; });
    // This test process stands in for the runner: its SIGTERM handler is what `kill` reaches.
    const r = await cancelHeavy(repo, 'hrun00001', {
      ps: () => `${process.pid} 1 00:01 node dreamcontext builder heavy --run-id hrun00001\n`, slotDir: slots, graceMs: 3000,
      kill: (pid, sig) => { if (pid === process.pid && sig === 'SIGTERM') process.emit('SIGTERM', 'SIGTERM'); },
      alive: (pid) => (pid === process.pid ? !ended : !gone(pid)),
    });
    expect(r.stopped.map((j) => j.id)).toEqual(['hrun00001']);
    // Should the signal ever be lost again, fail in seconds and leave no check running, never hang.
    const lost = setTimeout(() => { for (const p of checkPids()) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } }, 15_000);
    try { expect(await run).toBe(HEAVY_CANCELLED_EXIT); } finally { clearTimeout(lost); }
    expect(err.join('\n')).toContain('CANCELLED');
    expect(err.join('\n')).not.toMatch(/RED \(/);
    expect(readCheckState(repo, 'hrun00001')).toMatchObject({ state: 'done', exit: HEAVY_CANCELLED_EXIT, cancelled: true });
    expect(heavySlotPaths(slots).some((p) => existsSync(p))).toBe(false);
  });

  it('a foreground call is a job only while it lasts', async () => {
    let during: string[] = [];
    await asForegroundJob(repo, { command: 'npx tsc', ticket: 'k', label: 'tsc' }, async () => { during = liveJobs(repo).map((j) => j.label ?? ''); });
    expect(during).toEqual(['tsc']);
    expect(liveJobs(repo)).toEqual([]);
  });

  it('dropTickets drops only what it is asked to', () => {
    const dir = join(root, 'q');
    const now = Date.now();
    QueuePlace.enter(dir, { key: 'a', size: 1, label: 'a' }, now);
    QueuePlace.enter(dir, { key: 'b', size: 1, label: 'b' }, now);
    expect(dropTickets([dir], (x) => x.key === 'a', now).map((x) => x.key)).toEqual(['a']);
    expect(readTickets(dir, now).map((x) => x.key)).toEqual(['b']);
    expect(readFileSync(join(dir, 'b.json'), 'utf-8')).toContain('"b"');
  });
});

describe('a cancelled run gives back what it spent', () => {
  it('its count and the --because it started on: the same run may be asked for again on the same terms', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-cancel-budget-'));
    try {
      const budget = join(dir, 'b.json');
      const scope = fastBrowserScope('/w/x', 'a'.repeat(40));
      const started = Date.now();
      recordStart(budget, scope, 'build', 'build', started - 5000);
      recordStart(budget, scope, 'build', 'build', started, { command: 'npm run build', reason: 'a flaky harness on a loaded Mac' });
      expect(becauseSpent(readBudget(budget), scope, 'build')).toBe(true);
      recordCancelled(budget, scope, 'build', started, started + 1000);
      const file = readBudget(budget);
      expect(becauseSpent(file, scope, 'build')).toBe(false);
      expect(Object.values(file.buckets)[0]).toMatchObject({ runs: 1, reds: 0 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
