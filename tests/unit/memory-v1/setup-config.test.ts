/**
 * The shared config read by memory version (plan hafiza-v2-ayar step 1): on V1 the sleep block
 * and the auto-sleep block read as 8a99127b4 read them (the four specialist pins, the
 * must-sleep/sleepy trigger); on V2 the V2 sanitizers apply. A V1 round trip keeps every pin.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBrainLocal, readSetupConfig, SLEEP_SPECIALISTS_V1, updateSetupConfig } from '../../../src/lib/setup-config.js';
import { readSetupConfig as readSetupConfigV1, SLEEP_SPECIALISTS } from '../../../src/lib/memory-v1/setup-config.js';
import { makeVault, type Vault } from './_vault.js';

let v: Vault;
const MODEL = 'claude-sonnet-4-5';

const PINS = {
  'sleep-tasks': { model: MODEL, effort: 'high' },
  'sleep-state': { model: MODEL },
  'sleep-product': { effort: 'low' },
  'sleep-learn': { model: MODEL },
};

function writeConfig(): void {
  writeFileSync(join(v.root, 'state', '.config.json'), JSON.stringify({ platforms: ['claude'], sleep: { specialists: PINS } }, null, 2));
}

beforeEach(() => {
  v = makeVault('config');
  writeConfig();
});

afterEach(() => v.cleanup());

describe('sleep config', () => {
  it('the V1 specialists are 8a99127b4\'s four', () => {
    expect([...SLEEP_SPECIALISTS_V1].sort()).toEqual(['sleep-learn', 'sleep-product', 'sleep-state', 'sleep-tasks']);
    expect([...SLEEP_SPECIALISTS].sort()).toEqual([...SLEEP_SPECIALISTS_V1].sort());
  });

  it('V1: every pin of the four reads back', () => {
    const c = readSetupConfig(v.project);
    expect(c?.sleep?.specialists).toEqual(PINS);
    expect(readSetupConfigV1(v.project)?.sleep?.specialists).toEqual(PINS);
  });

  it('V1: a round trip through updateSetupConfig keeps the pins on disk', () => {
    updateSetupConfig(v.project, { multiProduct: false });
    const disk = JSON.parse(readFileSync(join(v.root, 'state', '.config.json'), 'utf-8')) as { sleep: { specialists: unknown } };
    expect(disk.sleep.specialists).toEqual(PINS);
    expect(readSetupConfig(v.project)?.sleep?.specialists).toEqual(PINS);
  });

  it('V2: the retired specialists\' pins are not read', () => {
    v.v2();
    const specialists = (readSetupConfig(v.project)?.sleep?.specialists ?? {}) as Record<string, unknown>;
    expect(specialists['sleep-tasks']).toBeUndefined();
    expect(specialists['sleep-learn']).toBeUndefined();
  });
});

describe('auto-sleep block', () => {
  const block = { enabled: true, trigger: 'sleepy', approvedAt: '2026-12-01T00:00:00.000Z', approvedFingerprint: 'fp-1' };

  it('V1: read field by field as 8a99127b4 did', () => {
    writeFileSync(join(v.root, 'state', '.brain-local.json'), JSON.stringify({ autoSleep: block }));
    const a = readBrainLocal(v.project).autoSleep as unknown as Record<string, unknown>;
    expect(a.enabled).toBe(true);
    expect(a.trigger).toBe('sleepy');
    expect(a.approvedFingerprint).toBe('fp-1');
  });

  it('V1: a corrupt file reads as {}', () => {
    writeFileSync(join(v.root, 'state', '.brain-local.json'), '{nope');
    expect(readBrainLocal(v.project)).toEqual({});
  });

  it('V2: the trigger is the V2 score form, never the V1 word', () => {
    v.v2();
    writeFileSync(join(v.root, 'state', '.brain-local.json'), JSON.stringify({ autoSleep: block }));
    const a = readBrainLocal(v.project).autoSleep as unknown as Record<string, unknown> | undefined;
    expect(a?.trigger).not.toBe('sleepy');
  });
});
