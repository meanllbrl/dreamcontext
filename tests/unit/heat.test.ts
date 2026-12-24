import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { machineHeavySlots, machineStepLimit } from '../../src/lib/builder-tools.js';
import { HEAT_HOT, clampLimit, heavyLimitFor, heavyLimitReading, readBagMode, lightStepsAllowed, memoryTight, parseReclaimable, readHeatLevel, readHeavyLimit, readMemoryCritical } from '../../src/lib/heat.js';

// Heat and the machine's heavy steps (AC1): very hot = one step machine-wide, else the machine's room.

describe('readMemoryCritical', () => {
  it('only the kernel\'s critical level counts; warn, junk and a failed probe do not', async () => {
    const at = (s: string) => readMemoryCritical({ platform: 'darwin', read: async () => s });
    expect(await at('4\n')).toBe(true);
    expect(await at('2\n')).toBe(false);
    expect(await at('junk')).toBe(false);
    expect(await readMemoryCritical({ platform: 'darwin', read: async () => { throw new Error('no'); } })).toBe(false);
    expect(await readMemoryCritical({ platform: 'linux', read: async () => '4' })).toBe(false);
  });
});

describe('heavyLimitFor / heavyLimitReading / clampLimit', () => {
  it('serious and critical are very hot (1, heat); calm follows the slots it is given', () => {
    expect(HEAT_HOT).toEqual(['serious', 'critical']);
    expect(heavyLimitFor('serious')).toBe(1);
    expect(heavyLimitFor('critical')).toBe(1);
    expect(heavyLimitFor('fair', false, 6)).toBe(6);
    expect(heavyLimitFor('nominal', false, 2)).toBe(2);
    expect(heavyLimitFor('nominal', true, 6)).toBe(1);
    expect(heavyLimitFor('serious', false, 6)).toBe(1);
    expect(heavyLimitFor(null, false, 4)).toBe(4);
  });

  it('the table: calm, busy, saturated, heat, memory, each with its cause', () => {
    const busy = { busy: true, saturated: false };
    const sat = { busy: true, saturated: true };
    expect(heavyLimitReading('nominal', false, 4)).toEqual({ limit: 4, why: 'calm' });
    expect(heavyLimitReading('nominal', false, 4, busy)).toEqual({ limit: 2, why: 'busy' });
    expect(heavyLimitReading('nominal', false, 1, busy)).toEqual({ limit: 1, why: 'busy' });
    expect(heavyLimitReading('nominal', false, 4, sat)).toEqual({ limit: 1, why: 'saturated' });
    expect(heavyLimitReading('serious', false, 4)).toEqual({ limit: 1, why: 'heat' });
    expect(heavyLimitReading('critical', true, 4, sat)).toEqual({ limit: 1, why: 'heat' });
    expect(heavyLimitReading('nominal', true, 4, sat)).toEqual({ limit: 1, why: 'memory' });
    expect(heavyLimitReading(null, false, 99)).toEqual({ limit: 16, why: 'calm' });
  });

  it('clamps into [1, 16]; NaN, 0, negatives and non-numbers read as the static room', () => {
    expect(clampLimit(1)).toBe(1);
    expect(clampLimit(2)).toBe(2);
    expect(clampLimit(5)).toBe(5);
    expect(clampLimit(99)).toBe(16);
    expect(clampLimit(1.7)).toBe(1);
    for (const junk of [Number.NaN, 0, -1, Infinity, '1', null, undefined]) expect(clampLimit(junk)).toBe(machineStepLimit());
    expect(machineStepLimit()).toBe(machineHeavySlots());
  });
});

// 2026-12-24: the app froze with swap full while the count of free memory (inactive app memory
// included) still read as room for four steps.
describe('tight memory', () => {
  const PAGE = 16384;
  const vm = (gb: { free: number; inactive: number; file: number }) => {
    const p = (n: number) => Math.round((n * 1024 ** 3) / PAGE);
    return `Mach Virtual Memory Statistics: (page size of ${PAGE} bytes)
Pages free:                ${p(gb.free)}.
Pages inactive:            ${p(gb.inactive)}.
Pages purgeable:           0.
File-backed pages:         ${p(gb.file)}.
`;
  };
  const room = { cores: 8, totalGb: 16 };
  const calm = { busy: false, saturated: false };
  const read = (pressure: number | null, gb: Parameters<typeof vm>[0]) =>
    readHeavyLimit({ pressure: async () => pressure, vmStat: async () => vm(gb), load: calm, room });
  const starved = { free: 0.1, inactive: 6, file: 0.6 };

  it('counts only what comes free without swapping', () => {
    expect(parseReclaimable(vm(starved))! / 1024 ** 3).toBeCloseTo(0.7, 2);
    expect(parseReclaimable('junk')).toBeNull();
  });

  it('one heavy step while macOS warns and there is no room for another; back by itself after', async () => {
    expect(await read(2, starved)).toEqual({ limit: 1, why: 'tight' });
    expect(await read(1, starved)).toEqual({ limit: 4, why: 'calm' });
    expect(await read(2, { free: 2, inactive: 6, file: 1 })).toEqual({ limit: 4, why: 'calm' });
    expect(await read(4, starved)).toEqual({ limit: 1, why: 'memory' });
  });

  it('an unreadable signal never slows a check', async () => {
    expect(await read(null, starved)).toEqual({ limit: 4, why: 'calm' });
    expect(memoryTight(2, null)).toBe(false);
    const r = await readHeavyLimit({ pressure: async () => 2, vmStat: async () => { throw new Error('no'); }, load: calm, room });
    expect(r).toEqual({ limit: 4, why: 'calm' });
  });
});

describe('readHeatLevel', () => {
  it('off macOS: null, nothing read', async () => {
    const read = vi.fn(async () => 'serious' as const);
    expect(await readHeatLevel({ platform: 'linux', read })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('under vitest with no injected reader: null, no spawn', async () => {
    // A real osascript would answer 0..3 on this Mac; null here means none ran.
    expect(process.env.VITEST).toBeTruthy();
    expect(await readHeatLevel({ platform: 'darwin' })).toBeNull();
  });

  it('an injected reader is used, and a throwing one is null, never a throw', async () => {
    expect(await readHeatLevel({ platform: 'darwin', read: async () => 'critical' })).toBe('critical');
    expect(await readHeatLevel({ platform: 'darwin', read: async () => { throw new Error('osascript'); } })).toBeNull();
  });
});

describe('readBagMode', () => {
  let home: string;
  const write = (s: object) => {
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'handsfree-mac', 'state.json'), JSON.stringify(s));
  };
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-heat-bag-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('true only while Mac mode is on in Bag mode with a live server pid > 1', () => {
    expect(readBagMode(home, () => true)).toBe(false); // no state
    write({ on: true, serverPid: 4242, bagMode: true });
    expect(readBagMode(home, () => true)).toBe(true);
    expect(readBagMode(home, () => false)).toBe(false);
    write({ on: true, serverPid: 4242, bagMode: false });
    expect(readBagMode(home, () => true)).toBe(false);
    write({ on: true, serverPid: 1, bagMode: true });
    expect(readBagMode(home, () => true)).toBe(false);
    write({ on: false, serverPid: 4242, bagMode: true });
    expect(readBagMode(home, () => true)).toBe(false);
  });

  it('never throws on a broken file', () => {
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'handsfree-mac', 'state.json'), '{nope');
    expect(readBagMode(home, () => { throw new Error('x'); })).toBe(false);
  });
});

describe('lightStepsAllowed: load alone never stops a light step, the hard stops still do', () => {
  const ask = (level: 'nominal' | 'fair' | 'serious' | 'critical' | null, mem: boolean) =>
    lightStepsAllowed({ level: async () => level, memoryCritical: async () => mem });
  it('calm or only busy: allowed', async () => {
    expect(await ask('nominal', false)).toBe(true);
    expect(await ask('fair', false)).toBe(true);
    expect(await ask(null, false)).toBe(true);
  });
  it('serious or critical heat, or critical memory pressure: not allowed', async () => {
    expect(await ask('serious', false)).toBe(false);
    expect(await ask('critical', false)).toBe(false);
    expect(await ask('nominal', true)).toBe(false);
  });
  it('a failing reader never allows more', async () => {
    expect(await lightStepsAllowed({ level: async () => { throw new Error('x'); }, memoryCritical: async () => false })).toBe(false);
  });
});
