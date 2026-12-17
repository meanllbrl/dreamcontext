/**
 * `sleep status|start|done` by memory version, in process (plan hafiza-v2-ayar steps 1, 7).
 * On V1 the `sleep` group re-parses the same argv with 8a99127b4's command (memory-v1/sleep.ts);
 * on V2 it runs the V2 command. Both versions refuse `sleep start` while a live process holds the
 * memory move lock, with the one line, and stamp no epoch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';

vi.mock('../../../src/lib/task-backend/index.js', () => ({
  getTaskBackend: vi.fn(() => ({
    name: 'local',
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    create: vi.fn(async () => ({})),
    updateFields: vi.fn(async () => ({})),
    addChangelog: vi.fn(async () => undefined),
    sync: vi.fn(async () => ({ pushed: 0, created: 0, pulled: 0, failedPushes: [], conflicts: [], errors: [], warnings: [] })),
  })),
}));

import { registerSleepCommand } from '../../../src/cli/commands/sleep.js';
import { acquireFileLock, releaseFileLock } from '../../../src/lib/file-lock.js';
import { memoryV2LockPath, MEMORY_MARK_REL } from '../../../src/lib/memory-version.js';
import { MEMORY_MOVING_LINE } from '../../../src/lib/memory-v1/move-guard.js';
import { RECORDS_REL } from '../../../src/lib/records-store.js';
import { makeVault, PLAIN_SOUL, type Vault } from './_vault.js';

let v: Vault;
let origCwd: string;
let spies: Array<ReturnType<typeof vi.spyOn>>;

async function runSleep(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerSleepCommand(program);
  await program.parseAsync(['sleep', ...args], { from: 'user' });
}

const out = (): string => spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' '))).join('\n');
const sleepState = (): Record<string, unknown> => JSON.parse(readFileSync(join(v.root, 'state', '.sleep.json'), 'utf-8')) as Record<string, unknown>;

beforeEach(() => {
  v = makeVault('sleep');
  v.soul(PLAIN_SOUL);
  writeFileSync(join(v.root, 'state', '.sleep.json'), JSON.stringify({ debt: 12, sessions: [], bookmarks: [] }));
  origCwd = process.cwd();
  process.chdir(v.project);
  spies = [
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
  ];
  process.exitCode = undefined;
});

afterEach(() => {
  process.chdir(origCwd);
  for (const s of spies) s.mockRestore();
  releaseFileLock(memoryV2LockPath(v.root));
  v.cleanup();
  process.exitCode = undefined;
});

describe('sleep status', () => {
  it('V1: 8a99127b4\'s status (debt, no score)', async () => {
    await runSleep(['status']);
    expect(out()).toContain('Debt:');
    expect(out()).not.toContain('Score:');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('V2: the status with the sleep score', async () => {
    v.v2();
    await runSleep(['status']);
    expect(out()).toContain('Score:');
  });
});

describe('sleep start', () => {
  it('V1: 8a99127b4\'s start (every specialist gets the packet paths), no V2 file created', async () => {
    await runSleep(['start']);
    expect(out()).toContain('every specialist');
    expect(out()).not.toContain('sleep-coordinator');
    expect(sleepState().sleep_started_at).toBeTruthy();
    expect(existsSync(join(v.root, MEMORY_MARK_REL))).toBe(false);
    expect(existsSync(join(v.root, RECORDS_REL))).toBe(false);
  });

  it('V2: the coordinator start', async () => {
    v.v2();
    await runSleep(['start']);
    expect(out()).not.toContain('every specialist');
    expect(sleepState().sleep_started_at).toBeTruthy();
  });

  for (const version of [1, 2] as const) {
    it(`V${version}: refused while a live process holds the move lock; no epoch stamped`, async () => {
      if (version === 2) v.v2();
      expect(acquireFileLock(memoryV2LockPath(v.root), Date.now(), 60_000, { verifyPidLiveness: true })).toBe(true);
      await runSleep(['start']);
      expect(out()).toContain(MEMORY_MOVING_LINE);
      expect(MEMORY_MOVING_LINE).toBe('The memory is moving to V2; try again in a minute.');
      expect(process.exitCode).toBe(1);
      expect(sleepState().sleep_started_at ?? null).toBeNull();
    });

    it(`V${version}: a lock left by a dead process does not refuse, and start releases what it took`, async () => {
      if (version === 2) v.v2();
      mkdirSync(dirname(memoryV2LockPath(v.root)), { recursive: true });
      writeFileSync(memoryV2LockPath(v.root), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
      await runSleep(['start']);
      expect(out()).not.toContain(MEMORY_MOVING_LINE);
      expect(sleepState().sleep_started_at).toBeTruthy();
      expect(existsSync(memoryV2LockPath(v.root))).toBe(false);
    });
  }
});

describe('sleep done', () => {
  for (const version of [1, 2] as const) {
    it(`V${version}: closes the cycle and resets the debt`, async () => {
      if (version === 2) v.v2();
      await runSleep(['start']);
      await runSleep(['done', 'Consolidated', 'the', 'test']);
      const s = sleepState();
      expect(s.debt).toBe(0);
      expect(s.last_sleep_summary).toBe('Consolidated the test');
      if (version === 1) expect(existsSync(join(v.root, RECORDS_REL))).toBe(false);
    });
  }
});
