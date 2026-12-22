import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  HEAVY_SLOT_CAP, LIMIT_WHYS, acquireFastSlot, acquireHeavy, clampHeavyLimit, fastSlotPaths, heavySlotPaths, machineHeavySlots, machineStepLimit, stepsHeld,
  type LimitReading,
} from '../../src/lib/builder-tools.js';
import { acquireFileLock, releaseFileLock } from '../../src/lib/file-lock.js';
import { heavyLimitFor } from '../../src/lib/heat.js';
import { acquireHeavyReporting } from '../../src/lib/heavy-acquire.js';

/**
 * The machine's steps. 2026-11-21 (load 124, four type-checks at once): a fixed cap of 2 and
 * "busy load -> 1". 2026-12-05 (slowness audit, plan hiz-agir-sira): the heavy limit follows the
 * machine's own room again, a busy load gives at most 2 and a saturated one 1, and outside a hard
 * stop the fast line has its own 2 slots. The hard stop (heat, critical memory: one step for the
 * whole machine, light steps included, owner 2026-11-29) is unchanged.
 */

let root: string;
let slots: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-step-cap-'));
  slots = join(root, 'slots');
  mkdirSync(slots, { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const lock = (k: string) => join(root, `${k}.lock`);

describe('the machine step limit', () => {
  it('follows the machine\'s own room, never above the slot cap', () => {
    expect(machineStepLimit({ cores: 8, totalGb: 16, availGb: 6 })).toBe(4);
    expect(machineStepLimit({ cores: 8, totalGb: 16, availGb: 2 })).toBe(2);
    expect(machineStepLimit({ cores: 128, totalGb: 1024 })).toBe(16);
    expect(machineStepLimit({ cores: 8, totalGb: 16 })).toBe(machineHeavySlots({ cores: 8, totalGb: 16 }));
    expect(clampHeavyLimit(16)).toBe(16);
    expect(clampHeavyLimit(99)).toBe(HEAVY_SLOT_CAP);
    expect(clampHeavyLimit(1)).toBe(1);
    expect(clampHeavyLimit(Number.NaN)).toBe(machineStepLimit());
  });

  it('is 1 at serious or critical heat, critical memory or a saturated load; at most 2 under a busy load', () => {
    const busy = { busy: true, saturated: false };
    expect(heavyLimitFor('nominal', false, 2)).toBe(2);
    expect(heavyLimitFor('nominal', false, 8)).toBe(8);
    expect(heavyLimitFor('serious')).toBe(1);
    expect(heavyLimitFor('critical')).toBe(1);
    expect(heavyLimitFor('nominal', true)).toBe(1);
    expect(heavyLimitFor('nominal', false, 8, busy)).toBe(2);
    expect(heavyLimitFor('nominal', false, 8, { busy: true, saturated: true })).toBe(1);
  });
});

describe('the primitives\' default count: one budget, as at a hard stop', () => {
  it('a heavy step and a fast step fill the machine: a second heavy step waits', async () => {
    expect(acquireFileLock(fastSlotPaths(slots)[0], Date.now(), 5_000)).toBe(true);
    const one = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('a'), limit: async () => 2 });
    expect(one).not.toBeNull();
    expect(stepsHeld(slots)).toBe(2);
    expect(await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('b'), limit: async () => 2 })).toBeNull();
    one!.release();
    releaseFileLock(fastSlotPaths(slots)[0]);
  });

  it('two heavy steps running: a fast step does not start beside them', async () => {
    for (const p of heavySlotPaths(slots).slice(0, 2)) expect(acquireFileLock(p, Date.now(), 5_000)).toBe(true);
    const fast = await acquireFastSlot({
      waitMs: 0, paths: fastSlotPaths(slots), limit: () => 2, turn: () => true, room: () => 2 - stepsHeld(slots),
    });
    expect(fast).toBeNull();
    releaseFileLock(heavySlotPaths(slots)[1]);
    const next = await acquireFastSlot({
      waitMs: 0, paths: fastSlotPaths(slots), limit: () => 2, turn: () => true, room: () => 2 - stepsHeld(slots),
    });
    expect(next).not.toBeNull();
    next!.release();
    releaseFileLock(heavySlotPaths(slots)[0]);
  });

  it('while the limit is 1, the one running step of either line holds the whole machine', async () => {
    const one = await acquireHeavy(root, { waitMs: 0, slotDir: slots, repoLock: lock('d'), limit: async () => 1 });
    expect(one).not.toBeNull();
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('e'), slotDir: slots, maxWaitS: 0, heavyLimit: async () => 1, ps: () => '',
      job: { key: 'tsc2', size: 1, label: 'tsc', line: 'fast', shared: true },
    });
    expect(r.held).toBeNull();
    one!.release();
  });
});

describe('outside a hard stop each line has its own budget (D3)', () => {
  const fastJob = (key: string) => ({ key, size: 1, label: 'tsc', line: 'fast' as const, shared: true });
  const heavyJob = (key: string) => ({ key, size: 3, label: 'build', line: 'heavy' as const });

  it('two heavy steps running under a limit of 2: a tsc in the fast line starts at once', async () => {
    for (const p of heavySlotPaths(slots).slice(0, 2)) expect(acquireFileLock(p, Date.now(), 5_000)).toBe(true);
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('c'), slotDir: slots, maxWaitS: 0, heavyLimit: async () => 2, ps: () => '', job: fastJob('tsc'),
    });
    expect(r.held).not.toBeNull();
    expect(r.line).toBe('fast');
    r.held!.release();
    for (const p of heavySlotPaths(slots).slice(0, 2)) releaseFileLock(p);
  });

  it('both fast slots held: a heavy step still starts under a limit of 2', async () => {
    for (const p of fastSlotPaths(slots)) expect(acquireFileLock(p, Date.now(), 5_000)).toBe(true);
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('h'), slotDir: slots, maxWaitS: 0, heavyLimit: async () => 2, ps: () => '', job: heavyJob('build'),
    });
    expect(r.held).not.toBeNull();
    expect(r.line).toBe('heavy');
    r.held!.release();
    for (const p of fastSlotPaths(slots)) releaseFileLock(p);
  });

  it('a saturated load (limit 1, no hard stop): a light step keeps its fast slots beside a heavy one', async () => {
    expect(acquireFileLock(heavySlotPaths(slots)[0], Date.now(), 5_000)).toBe(true);
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('s'), slotDir: slots, maxWaitS: 0, heavyLimit: async (): Promise<LimitReading> => ({ limit: 1, why: 'saturated' }), ps: () => '', job: fastJob('tsc-s'),
    });
    expect(r.held).not.toBeNull();
    expect(r.line).toBe('fast');
    expect(r.waits).toMatchObject({ limit: 1, limitWhy: 'saturated' });
    r.held!.release();
    releaseFileLock(heavySlotPaths(slots)[0]);
  });
});

describe('a hard stop holds the whole machine, read from one reading', () => {
  const heat = async (): Promise<LimitReading> => ({ limit: 1, why: 'heat' });

  it('one live fast holder makes a heavy step wait', async () => {
    expect(acquireFileLock(fastSlotPaths(slots)[0], Date.now(), 5_000)).toBe(true);
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('hs'), slotDir: slots, maxWaitS: 0, heavyLimit: heat, ps: () => '',
      job: { key: 'build', size: 3, label: 'build', line: 'heavy' },
    });
    expect(r.held).toBeNull();
    expect(r.busy).toMatch(/serious or critical heat, so this machine runs one step at a time \(light checks included\)/);
    expect(r.waits).toMatchObject({ limit: 1, limitWhy: 'heat' });
    releaseFileLock(fastSlotPaths(slots)[0]);
  });

  it('a fast job falls back to the one heavy line', async () => {
    const r = await acquireHeavyReporting({
      cwd: root, lockPath: lock('fb'), slotDir: slots, maxWaitS: 0, heavyLimit: heat, ps: () => '',
      job: { key: 'tsc', size: 1, label: 'tsc', line: 'fast', shared: true },
    });
    expect(r.line).toBe('heavy');
    expect(r.held).not.toBeNull();
    expect(r.waits).toMatchObject({ limit: 1, limitWhy: 'heat' });
    r.held!.release();
  });
});

describe('the ledger reason comes from the same reading as the limit (C3)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('a reading that changes mid-wait: the row carries the last limit and its cause', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    expect(acquireFileLock(heavySlotPaths(slots)[0], Date.now(), 5_000)).toBe(true);
    const readings: LimitReading[] = [{ limit: 1, why: 'saturated' }, { limit: 2, why: 'busy' }];
    let i = 0;
    const p = acquireHeavyReporting({
      cwd: root, lockPath: lock('mid'), slotDir: slots, maxWaitS: 60, heavyLimit: async () => readings[Math.min(i++, readings.length - 1)], ps: () => '',
      job: { key: 'build', size: 3, label: 'build', line: 'heavy' },
    });
    await vi.advanceTimersByTimeAsync(25_000);
    const r = await p;
    expect(r.held).not.toBeNull();
    expect(r.waits).toMatchObject({ limit: 2, limitWhy: 'busy' });
    r.held!.release();
    releaseFileLock(heavySlotPaths(slots)[0]);
  });

  it('a bare-number reader writes no cause; the default reader writes one from the allowed set', async () => {
    const bare = await acquireHeavyReporting({ cwd: root, lockPath: lock('b'), slotDir: slots, maxWaitS: 0, heavyLimit: async () => 2, ps: () => '' });
    expect(bare.waits?.limitWhy).toBeUndefined();
    bare.held!.release();
    const dflt = await acquireHeavyReporting({ cwd: root, lockPath: lock('d2'), slotDir: slots, maxWaitS: 0, ps: () => '' });
    expect(LIMIT_WHYS).toContain(dflt.waits?.limitWhy);
    dflt.held?.release();
  });

  it('a thrown read falls back to the static room with no cause, never "calm"', async () => {
    const r = await acquireHeavyReporting({ cwd: root, lockPath: lock('t'), slotDir: slots, maxWaitS: 0, heavyLimit: async () => { throw new Error('x'); }, ps: () => '' });
    expect(r.waits?.limit).toBe(machineStepLimit());
    expect(r.waits?.limitWhy).toBeUndefined();
    r.held!.release();
  });
});
