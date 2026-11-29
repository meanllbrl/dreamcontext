import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orphanCopies, reapBeforeResume, reapOrphanCopies } from '../../src/server/orphan-chats.js';
import { parseEnvLines, parseProcTable } from '../../src/lib/orphan-processes.js';

const SID = '120b32cb-4a92-420e-82fd-364656a99687';
const OTHER = '06802bc7-e950-4225-bd1d-a2e0ebf41d90';
const chat = (flag: string, id: string) => `claude -p --input-format stream-json --output-format stream-json --verbose ${flag} ${id} --agents x`;

// The real `ps -axww -o uid=,pid=,ppid=,pgid=,lstart=,args=` shape (lstart padded); ids fictional.
const UID = 501;
const row = (uid: number, pid: number, ppid: number, args: string) => `  ${uid} ${String(pid).padStart(6)} ${String(ppid).padStart(6)} ${String(pid).padStart(6)} Sun Nov 22 20:51:20 2026     ${args}`;
const TABLE = [
  row(UID, 18106, 1, chat('--session-id', SID)),
  row(UID, 54487, 30973, chat('--resume', SID)), // the server's live copy: never touched
  row(UID, 5880, 1, chat('--session-id', OTHER)), // another conversation's orphan: never touched
  row(UID, 7001, 1, `claude --resume ${SID}`), // not stream-json: an owner's own claude
  row(UID, 7002, 1, `/usr/local/bin/claude -p --input-format stream-json --resume ${SID}`),
  row(UID, 7003, 1, `grep --resume ${SID} stream-json`),
  row(502, 7004, 1, chat('--resume', SID)), // another user's
].join('\n');
const rows = () => parseProcTable(TABLE)!.values();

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

describe('reapOrphanCopies', () => {
  it('fails open when ps fails or its table does not parse', async () => {
    expect(await reapOrphanCopies([SID], { platform: 'darwin', runPs: async () => 'garbage line', uid: UID, cut: async () => { throw new Error('must not cut'); } })).toEqual([]);
  });
  it('fails open when the process table cannot be read', async () => {
    let cut = false;
    const r = await reapOrphanCopies([SID], { platform: 'darwin', runPs: async () => { throw new Error('ps failed'); }, cut: async () => { cut = true; } });
    expect(r).toEqual([]);
    expect(cut).toBe(false);
  });
  it('is a no-op on win32 and with no ids', async () => {
    const runPs = async () => TABLE;
    expect(await reapOrphanCopies([SID], { platform: 'win32', runPs, uid: UID, cut: async () => {} })).toEqual([]);
    expect(await reapOrphanCopies(['', ''], { platform: 'darwin', runPs, uid: UID, cut: async () => {} })).toEqual([]);
  });
  it('cuts exactly the orphaned copies', async () => {
    const cuts: number[][] = [];
    const r = await reapOrphanCopies([SID, ''], { platform: 'darwin', runPs: async () => TABLE, uid: UID, cut: async (p) => { cuts.push(p); }, log: () => {} });
    expect(r).toEqual([18106, 7002]);
    expect(cuts).toEqual([[18106, 7002]]);
  });

  it.skipIf(process.platform === 'win32')('ends a real process group end to end (default cut)', async () => {
    // A real group leader with a child of its own, standing in for an orphaned `claude` and its tools.
    const leader = spawn('/bin/sh', ['-c', 'sleep 60 & wait'], { detached: true, stdio: 'ignore' });
    leader.unref();
    const pid = leader.pid!;
    await new Promise((r) => setTimeout(r, 150));
    const alive = (p: number) => { try { process.kill(p, 0); return true; } catch { return false; } };
    const groupAlive = () => { try { process.kill(-pid, 0); return true; } catch { return false; } };
    expect(alive(pid)).toBe(true);
    const runPs = async (args: readonly string[]) => (args.includes('-wwE') ? '' : row(UID, pid, 1, chat('--resume', SID)));
    try {
      const r = await reapOrphanCopies([SID], { platform: 'darwin', runPs, uid: UID, log: () => {} });
      expect(r).toEqual([pid]);
      // Give the exit a moment to be reaped by the test process.
      for (let i = 0; i < 40 && groupAlive(); i++) await new Promise((res) => setTimeout(res, 50));
      expect(groupAlive()).toBe(false);
    } finally {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
    }
  }, 15_000);
});

// Field 2026-11-29 (child 2f2215d4): after handoffs the tab ran d2403a44 while its old process still
// carried the tab's first id; the old server (pid 92569) was still on its way out at the relaunch;
// `ps` at load ~120 failed once. Every one of those let a second copy spawn beside the first.
describe('a copy the relaunch left behind', () => {
  const TAB = '2f2215d4-b83a-4927-8d79-256dd5f4cee7';
  const NOW = 'd2403a44-e8d3-43ad-b23c-c0c0e32c0a4b';
  const OLDER = '94724354-3ef1-4be8-95e7-434eecd3786e';
  const SELF = 52358;
  const OLD_SERVER = 92569;
  const envLine = (pid: number, args: string, server: number, tab: string) => `${pid} ${args} HOME=/Users/x DREAMCONTEXT_SERVER_PID=${server} DREAMCONTEXT_TAB_SESSION=${tab}`;
  const procs: Array<[number, number, string, number, string]> = [
    // pid, ppid, args, env server, env tab
    [61761, OLD_SERVER, chat('--resume', OLDER), OLD_SERVER, TAB], // old copy, its server not dead yet, argv on an older rotation
    [61762, 1, chat('--resume', OLDER), OLD_SERVER, TAB], // the same, already reparented
    [79650, SELF, chat('--resume', NOW), SELF, TAB], // this server's own child: never touched
    [79651, 4242, chat('--resume', NOW), SELF, TAB], // under this server (a tool spawned it): never touched
    [79652, 4243, chat('--resume', NOW), 0, TAB], // no server in its env, parent alive: not provably a twin
    [79653, 1, `claude -p --input-format stream-json --output-format stream-json --resume ${NOW} --fork-session --session-id ${OTHER}`, OLD_SERVER, OTHER], // a fork: its own conversation
    [79654, OLD_SERVER, chat('--resume', OTHER), OLD_SERVER, OTHER], // another tab's copy
  ];
  const table = procs.map(([pid, ppid, args]) => row(UID, pid, ppid, args)).join('\n');
  const envOut = procs.map(([pid, , args, server, tab]) => (server ? envLine(pid, args, server, tab) : `${pid} ${args} HOME=/Users/x DREAMCONTEXT_TAB_SESSION=${tab}`)).join('\n');
  const parsed = () => parseProcTable(table)!;

  it('finds the tab by its env whatever its argv names, and an old live server\'s copy too', () => {
    const rows = parsed();
    expect(orphanCopies(rows.values(), [TAB, NOW], UID, SELF, parseEnvLines(envOut, rows))).toEqual([61761, 61762]);
  });
  it('without readable env only a ppid-1 copy whose argv names the conversation counts, as before', () => {
    expect(orphanCopies(parsed().values(), [TAB, NOW, OLDER], UID, SELF)).toEqual([61762]);
  });
  it('reaps them end to end, reading env only for the candidates', async () => {
    const asked: string[][] = [];
    const runPs = async (args: readonly string[]) => { asked.push([...args]); return args.includes('-wwE') ? envOut : table; };
    const cuts: number[][] = [];
    const r = await reapOrphanCopies([TAB, NOW], { platform: 'darwin', runPs, uid: UID, selfPid: SELF, cut: async (p) => { cuts.push(p); }, log: () => {} });
    expect(r).toEqual([61761, 61762]);
    expect(cuts).toEqual([[61761, 61762]]);
    const envAsk = asked.find((a) => a.includes('-wwE'))!;
    expect(envAsk[envAsk.length - 1].split(',').map(Number)).not.toContain(SELF);
    expect(envAsk[envAsk.length - 1].split(',').map(Number)).not.toContain(79650);
  });
  it('one failed ps is asked again before the check gives up', async () => {
    let calls = 0;
    const runPs = async (args: readonly string[]) => {
      if (args.includes('-wwE')) return envOut;
      calls += 1;
      if (calls === 1) throw new Error('timed out');
      return table;
    };
    const r = await reapOrphanCopies([TAB], { platform: 'darwin', runPs, uid: UID, selfPid: SELF, cut: async () => {}, log: () => {} });
    expect(calls).toBe(2);
    expect(r).toEqual([61761, 61762]);
  });
  it('an unreadable env still reaps the ppid-1 copy its argv names', async () => {
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) throw new Error('env'); return table; };
    const r = await reapOrphanCopies([OLDER], { platform: 'darwin', runPs, uid: UID, selfPid: SELF, cut: async () => {}, log: () => {} });
    expect(r).toEqual([61762]);
  });
  it('a resume asks for the tab, the conversation it rotated to, and a fresh pin', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-orphan-'));
    try {
      mkdirSync(join(root, 'state', '.agent-session-map'), { recursive: true });
      writeFileSync(join(root, 'state', '.agent-session-map', `${TAB}.json`), JSON.stringify({ current: NOW, updated: '2026-11-29T20:36:14.348Z' }));
      // Only the rotated id is in argv here, and no env: the map is what finds it.
      const t = row(UID, 61763, 1, chat('--resume', NOW));
      const runPs = async (args: readonly string[]) => (args.includes('-wwE') ? '' : t);
      const r = await reapBeforeResume(root, TAB, '', { platform: 'darwin', runPs, uid: UID, selfPid: SELF, cut: async () => {}, log: () => {} });
      expect(r).toEqual([61763]);
      expect(await reapBeforeResume(root, '', '', { platform: 'darwin', runPs, uid: UID, selfPid: SELF, cut: async () => {} })).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
