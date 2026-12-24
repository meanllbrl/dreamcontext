import { beforeEach, describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetTwinLooksForTests, awaitTwinsGone, findTwinCopies, orphanCopies, resumeIds } from '../../src/server/orphan-chats.js';
import { parseEnvLines, parseProcTable } from '../../src/lib/orphan-processes.js';

const SID = '120b32cb-4a92-420e-82fd-364656a99687';
const OTHER = '06802bc7-e950-4225-bd1d-a2e0ebf41d90';
const chat = (flag: string, id: string) => `claude -p --input-format stream-json --output-format stream-json --verbose ${flag} ${id} --agents x`;

// The real `ps -axww -o uid=,pid=,ppid=,pgid=,lstart=,args=` shape (lstart padded); ids fictional.
const UID = 501;
const row = (uid: number, pid: number, ppid: number, args: string) => `  ${uid} ${String(pid).padStart(6)} ${String(ppid).padStart(6)} ${String(pid).padStart(6)} Sun Nov 22 20:51:20 2026     ${args}`;
const TABLE = [
  row(UID, 18106, 1, chat('--session-id', SID)),
  row(UID, 54487, 30973, chat('--resume', SID)), // a live parent, no env: not provably a twin
  row(UID, 5880, 1, chat('--session-id', OTHER)), // another conversation's orphan: never counted
  row(UID, 7001, 1, `claude --resume ${SID}`), // not stream-json: an owner's own claude
  row(UID, 7002, 1, `/usr/local/bin/claude -p --input-format stream-json --resume ${SID}`),
  row(UID, 7003, 1, `grep --resume ${SID} stream-json`),
  row(502, 7004, 1, chat('--resume', SID)), // another user's
].join('\n');
const rows = () => parseProcTable(TABLE)!.values();
/** A `ps` that answers the table, and the env call with `env` (empty by default). */
const psOf = (table: string, env = '') => async (args: readonly string[]) => (args.includes('-wwE') ? env : table);
const noSleep = async () => {};

describe('orphanCopies', () => {
  it('finds only ppid-1 headless claude copies of the asked conversation', () => {
    expect(orphanCopies(rows(), [SID], UID)).toEqual([18106, 7002]);
  });
  it('an empty id never matches', () => {
    expect(orphanCopies(rows(), ['', ''], UID)).toEqual([]);
  });
  it('a token prefix is not a match', () => {
    expect(orphanCopies(rows(), [SID.slice(0, 8)], UID)).toEqual([]);
  });
  it('never returns the calling process', () => {
    expect(orphanCopies(rows(), [SID], UID, 18106)).toEqual([7002]);
  });
});

describe('findTwinCopies', () => {
  it('fails open (null) when ps fails or its table does not parse', async () => {
    expect(await findTwinCopies([SID], { platform: 'darwin', runPs: async () => 'garbage line', uid: UID })).toBeNull();
    expect(await findTwinCopies([SID], { platform: 'darwin', runPs: async () => { throw new Error('ps failed'); }, uid: UID })).toBeNull();
  });
  it('is none on win32 and with no ids', async () => {
    expect(await findTwinCopies([SID], { platform: 'win32', runPs: psOf(TABLE), uid: UID })).toEqual([]);
    expect(await findTwinCopies(['', ''], { platform: 'darwin', runPs: psOf(TABLE), uid: UID })).toEqual([]);
  });
  it('lists exactly the orphaned copies', async () => {
    expect(await findTwinCopies([SID, ''], { platform: 'darwin', runPs: psOf(TABLE), uid: UID })).toEqual([18106, 7002]);
  });
});

// Field 2026-11-29 (child 2f2215d4; ecbb9ab7 the same night): after handoffs the tab ran d2403a44
// while its old process still carried the tab's first id; the old server (pid 92569) was still on
// its way out at the relaunch; `ps` at load ~120 failed once. Each let a second copy spawn.
describe('a copy the relaunch left behind', () => {
  const TAB = '2f2215d4-b83a-4927-8d79-256dd5f4cee7';
  const NOW = 'd2403a44-e8d3-43ad-b23c-c0c0e32c0a4b';
  const OLDER = '94724354-3ef1-4be8-95e7-434eecd3786e';
  const SELF = 52358;
  const OLD_SERVER = 92569;
  const procs: Array<[number, number, string, number, string]> = [
    // pid, ppid, args, env server (0 = none), env tab
    [61761, OLD_SERVER, chat('--resume', OLDER), OLD_SERVER, TAB], // old copy, its server not dead yet, argv on an older rotation
    [61762, 1, chat('--resume', OLDER), OLD_SERVER, TAB], // the same, already reparented
    [79650, SELF, chat('--resume', NOW), SELF, TAB], // this server's own child: never counted
    [79651, 4242, chat('--resume', NOW), SELF, TAB], // under this server (a tool spawned it): never counted
    [79652, 4243, chat('--resume', NOW), 0, TAB], // no server in its env, parent alive: not provably a twin
    [79653, 1, `claude -p --input-format stream-json --output-format stream-json --resume ${NOW} --fork-session --session-id ${OTHER}`, OLD_SERVER, OTHER], // a fork: its own conversation
    [79654, OLD_SERVER, chat('--resume', OTHER), OLD_SERVER, OTHER], // another tab's copy
  ];
  const table = procs.map(([pid, ppid, args]) => row(UID, pid, ppid, args)).join('\n');
  const envOut = procs.map(([pid, , args, server, tab]) => `${pid} ${args} HOME=/Users/x${server ? ` DREAMCONTEXT_SERVER_PID=${server}` : ''} DREAMCONTEXT_TAB_SESSION=${tab}`).join('\n');
  const deps = { platform: 'darwin' as const, uid: UID, selfPid: SELF, log: () => {}, sleep: noSleep };

  it("finds the tab by its env whatever its argv names, and an old live server's copy too", () => {
    const parsed = parseProcTable(table)!;
    expect(orphanCopies(parsed.values(), [TAB, NOW], UID, SELF, parseEnvLines(envOut, parsed))).toEqual([61761, 61762]);
  });
  it('without readable env only a ppid-1 copy whose argv names the conversation counts, as before', () => {
    expect(orphanCopies(parseProcTable(table)!.values(), [TAB, NOW, OLDER], UID, SELF)).toEqual([61762]);
  });
  it('reads env only for the candidates, never this server or its children', async () => {
    const asked: string[][] = [];
    const runPs = async (args: readonly string[]) => { asked.push([...args]); return args.includes('-wwE') ? envOut : table; };
    expect(await findTwinCopies([TAB, NOW], { ...deps, runPs })).toEqual([61761, 61762]);
    const pids = asked.find((a) => a.includes('-wwE'))!.at(-1)!.split(',').map(Number);
    expect(pids).not.toContain(SELF);
    expect(pids).not.toContain(79650);
  });
  it('one failed ps is asked again before the check gives up', async () => {
    let calls = 0;
    const runPs = async (args: readonly string[]) => {
      if (args.includes('-wwE')) return envOut;
      calls += 1;
      if (calls === 1) throw new Error('timed out');
      return table;
    };
    expect(await findTwinCopies([TAB], { ...deps, runPs })).toEqual([61761, 61762]);
    expect(calls).toBe(2);
  });
  it('an unreadable env still finds the ppid-1 copy its argv names', async () => {
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) throw new Error('env'); return table; };
    expect(await findTwinCopies([OLDER], { ...deps, runPs })).toEqual([61762]);
  });
  it('a resume answers for the tab, the conversation it rotated to, and a fresh pin', () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-orphan-'));
    try {
      mkdirSync(join(root, 'state', '.agent-session-map'), { recursive: true });
      writeFileSync(join(root, 'state', '.agent-session-map', `${TAB}.json`), JSON.stringify({ current: NOW, updated: '2026-11-29T20:36:14.348Z' }));
      expect(resumeIds(root, TAB)).toEqual([TAB, NOW]);
      expect(resumeIds(root, '', OTHER)).toEqual([OTHER]);
      expect(resumeIds(root, '')).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe('awaitTwinsGone (owner 2026-11-30: wait for it, never kill it)', () => {
    const root = '/nonexistent-dc-vault/_dream_context';
    beforeEach(() => { _resetTwinLooksForTests(); });
    it('goes ahead at once when no copy runs it', async () => {
      const lone = row(UID, 79650, SELF, chat('--resume', NOW));
      expect(await awaitTwinsGone(root, NOW, '', 60_000, { ...deps, runPs: psOf(lone) })).toBe(true);
    });
    it('waits while the earlier copy runs and goes ahead once it ended, never signalling it', async () => {
      let looks = 0;
      const gone = row(UID, 79650, SELF, chat('--resume', NOW));
      const runPs = async (args: readonly string[]) => {
        if (args.includes('-wwE')) return envOut;
        looks += 1;
        return looks <= 3 ? table : gone;
      };
      const kill = process.kill;
      const signalled: unknown[] = [];
      process.kill = ((...a: unknown[]) => { signalled.push(a); return true; }) as typeof process.kill;
      try {
        expect(await awaitTwinsGone(root, TAB, '', 60_000, { ...deps, runPs })).toBe(true);
      } finally {
        process.kill = kill;
      }
      expect(looks).toBe(4);
      expect(signalled).toEqual([]);
    });
    it('still running after the wait: false, so the caller does not spawn', async () => {
      let t = 0;
      const r = await awaitTwinsGone(root, TAB, '', 10_000, { ...deps, runPs: psOf(table, envOut), now: () => t, sleep: async (ms) => { t += ms; } });
      expect(r).toBe(false);
    });
    it('once a copy was seen, an unreadable table is not "ended": no spawn', async () => {
      let t = 0;
      let looks = 0;
      const runPs = async (args: readonly string[]) => {
        if (args.includes('-wwE')) return envOut;
        looks += 1;
        if (looks === 1) return table;
        throw new Error('ps timed out under load');
      };
      expect(await awaitTwinsGone(root, TAB, '', 10_000, { ...deps, runPs, alive: () => true, now: () => t, sleep: async (ms) => { t += ms; } })).toBe(false);
    });
    it('a window looks once (0 ms): a running copy refuses the open at once', async () => {
      let looks = 0;
      const runPs = async (args: readonly string[]) => { if (!args.includes('-wwE')) looks += 1; return args.includes('-wwE') ? envOut : table; };
      expect(await awaitTwinsGone(root, TAB, '', 0, { ...deps, runPs })).toBe(false);
      expect(looks).toBe(1);
    });
    it('an unreadable table fails open', async () => {
      expect(await awaitTwinsGone(root, TAB, '', 10_000, { ...deps, runPs: async () => { throw new Error('ps'); } })).toBe(true);
    });
  });
});

describe('a real process', () => {
  it.skipIf(process.platform === 'win32')('a resume waits for a real earlier copy and goes ahead after it exits on its own', async () => {
    // Stands in for an orphaned `claude`: it ends by itself, nobody signals it.
    const child = spawn('/bin/sh', ['-c', 'sleep 0.6'], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid!;
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const runPs = async (args: readonly string[]) => (args.includes('-wwE') ? '' : alive() ? row(UID, pid, 1, chat('--resume', SID)) : row(UID, 1234, 1, 'launchd'));
    const t0 = Date.now();
    const r = await awaitTwinsGone('/nonexistent-dc-vault/_dream_context', SID, '', 15_000, { platform: 'darwin', runPs, uid: UID, log: () => {} });
    expect(r).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
  }, 20_000);
});
