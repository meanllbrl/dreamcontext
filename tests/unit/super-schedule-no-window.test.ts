// Owner 2026-11-30 (Telegram, with a screenshot): "otomasyon çalışınca var olan pencereden ayrı
// pencere açıyor". A project's Super schedule fired while its Super had no window, and the server
// `open -g`ed the Super's session link: the app built a SECOND native window for that project over
// the one he was working in. A fired schedule now wakes the Super with no window (the same wake
// team mail uses) and never asks the OS to open anything.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const spawnCalls: Array<{ file: string; args: string[] }> = [];
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((file: string, args: string[] = []) => {
      spawnCalls.push({ file, args });
      const child = new EventEmitter() as EventEmitter & { unref(): void };
      child.unref = () => {};
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});

const { createAutomation, recordRun } = await import('../../src/lib/automations/store.js');
const { approveAutomation } = await import('../../src/lib/automations/registry.js');
const { writeScheduleItem } = await import('../../src/lib/super/schedule-queue.js');
const { sweepProject } = await import('../../src/server/super-schedule.js');
const inboxMod = await import('../../src/lib/super/inbox.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');

const FIRE = new Date('2026-11-30T15:00:00.000Z');
const SID = '5f0c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';
let projectRoot: string;
let contextRoot: string;
let home: string;

beforeEach(async () => {
  spawnCalls.length = 0;
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-sched-nowin-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = mkdtempSync(join(tmpdir(), 'dc-sched-nowin-home-'));
  vi.stubEnv('HOME', home);
  // Registered, so a session link for this project CAN be built: the old path would open it.
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'lina', path: projectRoot }] }));
  writeFileSync(join(contextRoot, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true }));
  resetSuperIndex();
  await readSuperState(contextRoot);
});
afterEach(async () => {
  await inboxMod._superInboxDrained();
  inboxMod._resetSuperInbox();
  vi.unstubAllEnvs();
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('a Super schedule that fires while its Super has no window', () => {
  it('wakes the Super with no window and never opens a window for the project', async () => {
    const m = createAutomation(contextRoot, { slug: 'kampanya', title: 'Campaign report', days: 'daily', at: '18:00', prompt: 'Kampanya raporunu yaz.', target: 'super' });
    approveAutomation(projectRoot, m, FIRE, home, 'super-verb');
    const iso = FIRE.toISOString();
    recordRun(contextRoot, 'kampanya', {
      firedAt: iso, startedAt: iso, finishedAt: iso, status: 'ok', durationMs: 0, outputPath: null, error: null,
      exitCode: null, sessionId: null, costUsd: null, numTurns: null, permissionDenials: 0,
    }, { advanceWatermark: true });
    writeScheduleItem(contextRoot, { slug: 'kampanya', fireIso: iso }, home);

    const woke: Array<{ superId: string; cause: string }> = [];
    inboxMod.setSuperWaker(async (o) => { woke.push({ superId: o.superId, cause: o.cause }); return 'live'; });

    await sweepProject(contextRoot, {
      home,
      now: () => FIRE.getTime() + 60_000,
      superState: async () => ({ enabled: true, session: SID }),
      hub: () => null,
      banner: () => {},
    });
    await inboxMod._superInboxDrained();

    // The job is in the Super's inbox, and the Super was woken for it with no window.
    const state = await readSuperState(contextRoot);
    expect(state.queue.filter((q) => q.kind === 'schedule' && q.state === 'pending')).toHaveLength(1);
    expect(inboxMod.wakeCause(state)).toBe('schedule');
    await vi.waitFor(() => expect(woke).toEqual([{ superId: 'main', cause: 'schedule' }]));
    // Nothing asked the OS to open a dreamcontext:// link (that is what built the second window).
    expect(spawnCalls.filter((c) => c.args.some((a) => String(a).startsWith('dreamcontext://')))).toEqual([]);
  });
});
