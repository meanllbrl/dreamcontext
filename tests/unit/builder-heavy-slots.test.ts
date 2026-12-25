import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  HEAVY_LOCK_BUSY_EXIT, HEAVY_SLOT_CAP, acquireHeavy, machineHeavySlots, machineStepLimit, heavyLockPath, heavySlotPaths, heavySlotsHeld,
} from '../../src/lib/builder-tools.js';
import { acquireFileLock, releaseFileLock } from '../../src/lib/file-lock.js';
import { builderHeavy, type BuilderDeps } from '../../src/cli/commands/builder.js';
import { simulatorRecordDir } from '../../src/lib/agent-simulators.js';
import { HEAT_RECHECK_MS } from '../../src/lib/builder-tools.js';
import { HEAVY_HOT_WAIT_S, acquireHeavyReporting } from '../../src/lib/heavy-acquire.js';

/**
 * Heavy steps, machine-wide N = 2 (orchestration plan r5 D12, AC13): `builder heavy` and
 * `builder test` take the repo's heavy lock, then one of the machine's two slots. A third
 * check from ANY repo waits; a dead holder's slot is reclaimed; the repo lock is always taken
 * first and released last.
 */

const DEAD_PID = 2_147_483_000;

describe('machine heavy slots', () => {
  let root: string;
  let slots: string;
  let repoA: string;
  let repoB: string;
  let err: string[];
  const deps = (cwd: string): BuilderDeps => ({
    cwd: () => cwd, print: () => {}, printErr: (l) => err.push(l), ps: () => '', kill: () => {}, heavySlotDir: () => slots,
    heavyLimit: async () => 2,
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dc-heavy-slots-'));
    slots = join(root, 'heavy');
    repoA = join(root, 'a');
    repoB = join(root, 'b');
    mkdirSync(repoA);
    mkdirSync(repoB);
    err = [];
  });
  afterEach(() => {
    for (const p of heavySlotPaths(slots)) releaseFileLock(p);
    releaseFileLock(heavyLockPath(repoA, () => null));
    releaseFileLock(heavyLockPath(repoB, () => null));
    rmSync(root, { recursive: true, force: true });
  });

  const holdBoth = () => { for (const p of heavySlotPaths(slots).slice(0, 2)) expect(acquireFileLock(p, Date.now(), 5_000)).toBe(true); };

  it.skipIf(process.platform === 'win32')('a simulator the step booted closes before its slot is free; booted alone it stays open', async () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'xcrun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // never the real one
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.stubEnv('HOME', root);
    vi.stubEnv('DREAMCONTEXT_TAB_SESSION', '33333333-3333-4333-8333-333333333333');
    const noted = () => readdirSync(simulatorRecordDir(root)).map((f) => (JSON.parse(readFileSync(join(simulatorRecordDir(root), f), 'utf-8')) as { target: string }).target);
    const heldAtShutdown: number[] = [];
    const d: BuilderDeps = {
      ...deps(repoA),
      simulators: {
        listBooted: async () => [{ name: 'Fake Phone', udid: '11111111-1111-4111-8111-111111111111', bootedAt: Date.now() }],
        shutdown: async () => { heldAtShutdown.push(heavySlotsHeld(slots)); },
      },
    };
    try {
      const boot = 'xcrun simctl boot "Fake Phone"';
      expect(await builderHeavy(d, [boot], {})).toBe(0);
      // The argv form (`builder heavy -- xcrun simctl boot "Fake Phone"`) keeps the whole name for the sweep.
      expect(await builderHeavy(d, ['xcrun', 'simctl', 'boot', 'Fake Phone'], {})).toBe(0);
      expect(noted()).toEqual(['Fake Phone', 'Fake Phone']);
      expect(heldAtShutdown).toEqual([]);
      expect(await builderHeavy(d, [`${boot}; exit 3`], {})).toBe(3);
      expect(heldAtShutdown).toEqual([1]);
      expect(heavySlotsHeld(slots)).toBe(0);
      expect(err.join('\n')).toContain('shut down the simulator this step booted (Fake Phone)');
    } finally { vi.unstubAllEnvs(); }
  });

  it('the slot files are a cap: the limit comes from the machine', () => {
    expect(heavySlotPaths(slots)).toHaveLength(HEAVY_SLOT_CAP);
    expect(machineHeavySlots({ cores: 8, totalGb: 16 })).toBe(4);
    expect(machineHeavySlots({ cores: 16, totalGb: 64 })).toBe(8);
    expect(machineHeavySlots({ cores: 128, totalGb: 1024 })).toBe(HEAVY_SLOT_CAP);
    expect(machineHeavySlots({ cores: 2, totalGb: 8 })).toBe(2);
    // Free memory bounds it live, running checks counted back in; no reading never slows a check.
    expect(machineHeavySlots({ cores: 16, totalGb: 64, availGb: 2, held: 0 })).toBe(2);
    expect(machineHeavySlots({ cores: 16, totalGb: 64, availGb: 6, held: 3 })).toBe(7); // 1.5 GB of free memory per slot
    expect(machineHeavySlots({ cores: 16, totalGb: 64, availGb: 3, held: 0 })).toBe(2);
    expect(machineHeavySlots({ cores: 16, totalGb: 64, availGb: null })).toBe(8);
  });

  it('with every slot held by live checks, a third from another repo runs NOTHING and exits 75', async () => {
    holdBoth();
    expect(heavySlotsHeld(slots)).toBe(2);
    const marker = join(root, 'ran.txt');
    const code = await builderHeavy(deps(repoB), [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)},'x')`], { maxWait: '0' });
    expect(code).toBe(HEAVY_LOCK_BUSY_EXIT);
    expect(existsSync(marker)).toBe(false);
    expect(err.join('\n')).toMatch(/all 2 heavy slots of this machine/);
    // It let go of its own repo lock: the repo is free again.
    expect(existsSync(heavyLockPath(repoB, () => null))).toBe(false);
  });

  it('the third check runs as soon as a slot frees', async () => {
    holdBoth();
    const [s0] = heavySlotPaths(slots);
    setTimeout(() => releaseFileLock(s0), 600);
    const t = Date.now();
    expect(await builderHeavy(deps(repoA), [process.execPath, '-e', 'process.exit(0)'], { maxWait: '5' })).toBe(0);
    expect(Date.now() - t).toBeGreaterThanOrEqual(500);
    // Done: its slot is given back (only the one still held by the test remains).
    expect(heavySlotsHeld(slots)).toBe(1);
  });

  it('two checks of DIFFERENT repos run at once (one slot each)', async () => {
    const stamp = (n: string) => join(root, `${n}.txt`);
    const job = (n: string) => [process.execPath, '-e', `const f=require('fs');f.writeFileSync(${JSON.stringify(stamp(n))},String(Date.now()));setTimeout(()=>{},500)`];
    const t = Date.now();
    const [a, b] = await Promise.all([builderHeavy(deps(repoA), job('a'), {}), builderHeavy(deps(repoB), job('b'), {})]);
    expect([a, b]).toEqual([0, 0]);
    expect(Date.now() - t).toBeLessThan(2_500);
    expect(heavySlotsHeld(slots)).toBe(0);
  });

  it('a dead holder\'s slot is reclaimed', async () => {
    mkdirSync(slots, { recursive: true });
    for (const p of heavySlotPaths(slots)) writeFileSync(p, JSON.stringify({ pid: DEAD_PID, at: Date.now() - 60_000 }));
    expect(heavySlotsHeld(slots)).toBe(0);
    expect(await builderHeavy(deps(repoA), [process.execPath, '-e', 'process.exit(0)'], { maxWait: '2' })).toBe(0);
  });

  it('the repo lock comes first: while it is busy no slot is taken', async () => {
    const lock = heavyLockPath(repoA, () => null);
    expect(acquireFileLock(lock, Date.now(), 5_000)).toBe(true);
    const held = await acquireHeavy(repoA, { waitMs: 300, slotDir: slots, pollMs: 50, repoLock: lock });
    expect(held).toBeNull();
    expect(heavySlotsHeld(slots)).toBe(0);
  });

  it('release gives back the slot, then the repo lock', async () => {
    const lock = heavyLockPath(repoA, () => null);
    const held = await acquireHeavy(repoA, { waitMs: 0, slotDir: slots, repoLock: lock });
    expect(held).not.toBeNull();
    expect(existsSync(held!.slot)).toBe(true);
    expect(existsSync(lock)).toBe(true);
    held!.release();
    expect(existsSync(held!.slot)).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });
});

/**
 * Heat (owner, 2026-10-24): while macOS says very hot the machine runs ONE heavy step, every repo
 * together; a running step is never stopped; the limit is read again every 20 s while waiting.
 * Each acquirer gets its OWN repo lock, so only the machine slots are under test.
 */
describe('machine heavy slots under heat', () => {
  let root: string;
  let slots: string;
  let err: string[];
  const lock = (n: string) => join(root, `repo-${n}.lock`);
  const deps = (cwd: string, limit: () => Promise<number>): BuilderDeps => ({
    cwd: () => cwd, print: () => {}, printErr: (l) => err.push(l), ps: () => '', kill: () => {}, heavySlotDir: () => slots, heavyLimit: limit,
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dc-heavy-heat-'));
    slots = join(root, 'heavy');
    err = [];
  });
  afterEach(() => {
    for (const p of heavySlotPaths(slots)) releaseFileLock(p);
    rmSync(root, { recursive: true, force: true });
  });

  it('under limit 1 a new step waits while slot-1 alone is held by a live pid (it never takes slot-0 beside it)', async () => {
    const [, s1] = heavySlotPaths(slots);
    mkdirSync(slots, { recursive: true });
    expect(acquireFileLock(s1, Date.now(), 5_000)).toBe(true);
    const held = await acquireHeavy(root, { waitMs: 300, pollMs: 50, slotDir: slots, repoLock: lock('a'), limit: async () => 1 });
    expect(held).toBeNull();
    expect(heavySlotsHeld(slots)).toBe(1);
  });

  it('under limit 1 two concurrent acquirers: exactly one holds', async () => {
    const [a, b] = await Promise.all([
      acquireHeavy(root, { waitMs: 300, pollMs: 50, slotDir: slots, repoLock: lock('a'), limit: async () => 1 }),
      acquireHeavy(root, { waitMs: 300, pollMs: 50, slotDir: slots, repoLock: lock('b'), limit: async () => 1 }),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect((a ?? b)!.slot).toBe(heavySlotPaths(slots)[0]);
    (a ?? b)!.release();
  });

  it('the limit flips 1 -> 2 mid-wait: the waiter takes slot-1 at the next recheck (fake clock); the held slot is never revoked', async () => {
    let clock = 1_000_000;
    let limit = 1;
    const reads: number[] = [];
    const first = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('a'), limit: async () => 1 });
    expect(first).not.toBeNull();
    const waiting = acquireHeavy(root, {
      waitMs: 10 * HEAT_RECHECK_MS, pollMs: 5, slotDir: slots, repoLock: lock('b'), now: () => clock,
      limit: async () => limit, onLimit: (n) => reads.push(n),
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(reads).toEqual([1]);
    limit = 2;
    clock += HEAT_RECHECK_MS - 1;
    await new Promise((r) => setTimeout(r, 40));
    expect(reads).toEqual([1]); // not yet: under 20 s since the last read
    clock += 1;
    const second = await waiting;
    expect(reads).toEqual([1, 2]);
    expect(second!.slot).toBe(heavySlotPaths(slots)[1]);
    expect(existsSync(first!.slot)).toBe(true);
    second!.release();
    first!.release();
  });

  it('a raised or lowered limit strands nobody: a holder past the new limit keeps its slot, and the next one fits', async () => {
    mkdirSync(slots, { recursive: true });
    const paths = heavySlotPaths(slots);
    expect(acquireFileLock(paths[3], Date.now(), 5_000)).toBe(true);
    expect(await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('low'), limit: async () => 1 })).toBeNull();
    const two = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('two'), limit: async () => 2 });
    expect(two!.slot).toBe(paths[0]);
    expect(await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('full'), limit: async () => 2 })).toBeNull();
    // A raised limit (the machine's own room, no fixed cap since 2026-12-05) lets the next one in.
    const next = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('five'), limit: async () => 5 });
    expect(next!.slot).toBe(paths[1]);
    releaseFileLock(paths[3]);
    two!.release(); next!.release();
  });

  it('a limit that throws, is NaN or 0 reads as the default', async () => {
    for (const limit of [async () => { throw new Error('x'); }, async () => Number.NaN, async () => 0]) {
      const seen: number[] = [];
      const a = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('a'), limit, onLimit: (n) => seen.push(n) });
      const b = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('b'), limit, onLimit: (n) => seen.push(n) });
      expect(seen).toEqual([machineStepLimit(), machineStepLimit()]);
      expect(a && b).toBeTruthy();
      a!.release(); b!.release();
    }
  });

  it('exit 75 names the heat and the slot holder when the slot wait ran out under limit 1', async () => {
    mkdirSync(slots, { recursive: true });
    expect(acquireFileLock(heavySlotPaths(slots)[0], Date.now(), 5_000)).toBe(true);
    const marker = join(root, 'ran.txt');
    const code = await builderHeavy(deps(join(root, 'x'), async () => 1), [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)},'x')`], { maxWait: '0' });
    expect(code).toBe(HEAVY_LOCK_BUSY_EXIT);
    expect(existsSync(marker)).toBe(false);
    expect(err.join('\n')).toMatch(/critical heat or memory pressure, so this machine runs one step at a time \(light checks included\); slot held by pid \d+/);
  });

  it('a repo-lock timeout keeps the repo-lock text, never the heat text', async () => {
    const r = await (async () => {
      const lk = lock('busy');
      expect(acquireFileLock(lk, Date.now(), 5_000)).toBe(true);
      return acquireHeavyReporting({ cwd: root, lockPath: lk, slotDir: slots, maxWaitS: 0, heavyLimit: async () => 1, ps: () => '' });
    })();
    expect(r.held).toBeNull();
    expect(r.busy).toMatch(/^the heavy lock is held by pid \d+/);
    expect(r.busy).not.toMatch(/very hot/);
    releaseFileLock(lock('busy'));
  });

  it('tight memory: the first step runs, a second waits and says why, a light one goes on, and the line moves on', async () => {
    const notes: string[] = [];
    const ask = (n: string, line: 'heavy' | 'fast', maxWaitS: number) => acquireHeavyReporting({
      cwd: root, lockPath: lock(n), slotDir: slots, maxWaitS, heavyLimit: async () => ({ limit: 1, why: 'tight' as const }), ps: () => '',
      job: { key: n, size: 3, label: n, line, project: 'p' }, note: (l) => notes.push(l),
    });
    const first = await ask('one', 'heavy', 0);
    expect(first.held).not.toBeNull();
    const second = ask('two', 'heavy', 10);
    const light = await ask('light', 'fast', 0);
    expect(light.held).not.toBeNull();
    light.held!.release();
    await vi.waitFor(() => expect(notes.join('\n')).toMatch(/waiting in the heavy slot line: .*macOS warns that memory is short, so at most 1 heavy at once/));
    const third = await ask('three', 'heavy', 0);
    expect(third.held).toBeNull();
    expect(third.busy).toMatch(/^macOS warns that memory is short, so this machine runs one heavy step at a time/);
    first.held!.release();
    const got = await second;
    expect(got.held).not.toBeNull();
    got.held!.release();
  });

  it('the default wait, hot or cool, fits one agent Bash call (100 s)', async () => {
    expect(HEAVY_HOT_WAIT_S).toBe(100);
    const hot = await acquireHeavyReporting({ cwd: root, lockPath: lock('h'), slotDir: slots, heavyLimit: async () => 1, ps: () => '' });
    expect(hot.waitS).toBe(100);
    hot.held!.release();
    const cool = await acquireHeavyReporting({ cwd: root, lockPath: lock('c'), slotDir: slots, heavyLimit: async () => 2, ps: () => '' });
    expect(cool.waitS).toBe(100);
    cool.held!.release();
  });
});
