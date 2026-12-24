import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SIM_BOOT_WINDOW_MS,
  SIM_GRACE_MS,
  createSimulatorSweeper,
  noteSimulatorBoot,
  parseBootedSims,
  shutdownBootedBy, simBootTargets,
  simulatorRecordDir,
  type BootedSim,
} from '../../src/lib/agent-simulators.js';
import type { TabLiveness } from '../../src/lib/orphan-processes.js';

const TAB = 'c0ffee00-0000-4000-8000-000000000001';
const OTHER_TAB = 'c0ffee00-0000-4000-8000-000000000002';
const SESSION = 'b0000000-0000-4000-8000-000000000003';
const UDID = 'B0CE9491-987C-4093-BE8C-176A588C746E';
const OWNER_UDID = 'A1111111-2222-4333-8444-555555555555';
const T0 = Date.parse('2026-12-14T19:46:00Z');

describe('simBootTargets', () => {
  it('reads the device a command boots', () => {
    expect(simBootTargets('xcrun simctl boot "iPhone 17" && open -a Simulator')).toEqual(['iPhone 17']);
    expect(simBootTargets(`xcrun simctl boot ${UDID}`)).toEqual([UDID]);
    expect(simBootTargets("xcrun simctl boot 'iPhone 17 Pro'; sleep 2")).toEqual(['iPhone 17 Pro']);
    expect(simBootTargets(`xcrun simctl bootstatus ${UDID} -b`)).toEqual([UDID]);
  });

  it('ignores what does not boot', () => {
    expect(simBootTargets(`xcrun simctl bootstatus ${UDID}`)).toEqual([]);
    expect(simBootTargets('xcrun simctl list devices booted -j')).toEqual([]);
    expect(simBootTargets(`xcrun simctl shutdown ${UDID}`)).toEqual([]);
    expect(simBootTargets('echo hello')).toEqual([]);
  });
});

describe('parseBootedSims', () => {
  it('reads udid, name and lastBootedAt of booted devices only', () => {
    const out = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
      { udid: UDID, name: 'iPhone 17', state: 'Booted', lastBootedAt: '2026-12-14T19:46:13Z' },
      { udid: OWNER_UDID, name: 'iPad', state: 'Shutdown' },
    ] } });
    expect(parseBootedSims(out)).toEqual([{ udid: UDID, name: 'iPhone 17', bootedAt: Date.parse('2026-12-14T19:46:13Z') }]);
    expect(parseBootedSims('not json')).toBeNull();
  });
});

describe('the simulator sweep', () => {
  let home: string;
  let wall: number;
  let booted: BootedSim[] | null;
  let shut: string[];
  let gone: Set<string>;
  const liveness: TabLiveness = { ownerGone: (tabId) => gone.has(tabId) };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agent-sims-'));
    wall = T0;
    booted = [];
    shut = [];
    gone = new Set();
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const sweeper = () => createSimulatorSweeper({
    home,
    listBooted: async () => booted,
    shutdown: async (udid) => { shut.push(udid); },
    wallNow: () => wall,
  });
  const records = () => (existsSync(simulatorRecordDir(home)) ? readdirSync(simulatorRecordDir(home)) : []);
  const boot = (udid = UDID, name = 'iPhone 17', at = T0 + 13_000) => { booted = [...(booted ?? []), { udid, name, bootedAt: at }]; };

  it('records a boot only for a chat tab agent', () => {
    expect(noteSimulatorBoot('xcrun simctl boot "iPhone 17"', {}, SESSION, true, home, T0)).toBe(0);
    expect(records()).toEqual([]);
    expect(noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0)).toBe(1);
    const [file] = records();
    expect(JSON.parse(readFileSync(join(simulatorRecordDir(home), file), 'utf8'))).toEqual({ target: 'iPhone 17', tabId: TAB, sessionId: SESSION, at: T0 });
  });

  it('records no session for a non-Claude agent (a Codex thread id the sweep cannot see live)', () => {
    expect(noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB, CLAUDE_CODE_SESSION_ID: SESSION }, SESSION, false, home, T0)).toBe(1);
    const [file] = records();
    expect(JSON.parse(readFileSync(join(simulatorRecordDir(home), file), 'utf8')).sessionId).toBeNull();
  });

  it("shuts down the agent's simulator once its owner has been gone for the grace", async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    boot();
    const s = sweeper();
    await s.tick(liveness, 0);
    expect(shut).toEqual([]);
    gone.add(TAB);
    await s.tick(liveness, SIM_GRACE_MS - 1);
    expect(shut).toEqual([]);
    await s.tick(liveness, 1);
    expect(shut).toEqual([UDID]);
    expect(records()).toEqual([]);
    expect(readFileSync(join(home, '.dreamcontext', 'orphan-sweep.log'), 'utf8')).toContain('"action":"simulator-shutdown"');
  });

  it("never touches a simulator nobody recorded (the owner's own)", async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    boot(UDID);
    boot(OWNER_UDID, 'iPad Pro', T0 - 3_600_000);
    gone.add(TAB);
    const s = sweeper();
    await s.tick(liveness, SIM_GRACE_MS);
    expect(shut).toEqual([UDID]);
  });

  it('drops a record whose device was already booted before the command', async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    boot(UDID, 'iPhone 17', T0 - 3_600_000);
    gone.add(TAB);
    const s = sweeper();
    await s.tick(liveness, SIM_GRACE_MS);
    expect(records()).toHaveLength(1); // still inside the window: it may yet boot
    wall = T0 + SIM_BOOT_WINDOW_MS + 1;
    await s.tick(liveness, SIM_GRACE_MS);
    expect(records()).toEqual([]);
    expect(shut).toEqual([]);
  });

  it('drops the record when the device was shut down or booted again by someone else', async () => {
    noteSimulatorBoot(`xcrun simctl boot ${UDID}`, { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    boot();
    const s = sweeper();
    await s.tick(liveness, 0);
    booted = [{ udid: UDID, name: 'iPhone 17', bootedAt: T0 + 7_200_000 }];
    gone.add(TAB);
    await s.tick(liveness, SIM_GRACE_MS);
    expect(records()).toEqual([]);
    expect(shut).toEqual([]);
  });

  it('keeps it while any agent that booted it is still there', async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: OTHER_TAB }, null, true, home, T0 + 2_000);
    boot();
    gone.add(TAB);
    const s = sweeper();
    await s.tick(liveness, SIM_GRACE_MS);
    expect(shut).toEqual([]);
  });

  it('changes nothing when the booted list cannot be read', async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    booted = null;
    gone.add(TAB);
    wall = T0 + SIM_BOOT_WINDOW_MS * 10;
    await sweeper().tick(liveness, SIM_GRACE_MS);
    expect(records()).toHaveLength(1);
    expect(shut).toEqual([]);
  });

  it('a name matching two booted devices is never guessed', async () => {
    noteSimulatorBoot('xcrun simctl boot "iPhone 17"', { DREAMCONTEXT_TAB_SESSION: TAB }, SESSION, true, home, T0);
    boot(UDID);
    boot(OWNER_UDID, 'iPhone 17', T0 + 20_000);
    gone.add(TAB);
    await sweeper().tick(liveness, SIM_GRACE_MS);
    expect(shut).toEqual([]);
  });
});

describe('shutdownBootedBy', () => {
  const sim = (name: string, udid: string, bootedAt: number) => ({ name, udid, bootedAt });
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const run = async (command: string, booted: Array<ReturnType<typeof sim>> | null) => {
    const off: string[] = [];
    const names = await shutdownBootedBy(command, 10_000, { listBooted: async () => booted, shutdown: async (u) => { off.push(u); } });
    return { names, off };
  };
  it('closes only what the step itself booted: not one already open, not another device', async () => {
    const cmd = 'xcrun simctl boot "iPhone 17"; node a.mjs';
    expect(await run(cmd, [sim('iPhone 17', A, 10_500), sim('iPad', B, 10_500)])).toEqual({ names: ['iPhone 17'], off: [A] });
    expect((await run(cmd, [sim('iPhone 17', A, 5_000)])).off).toEqual([]);
    expect((await run(cmd, null)).off).toEqual([]);
    expect((await run('node a.mjs', [sim('iPhone 17', A, 10_500)])).off).toEqual([]);
  });
});
