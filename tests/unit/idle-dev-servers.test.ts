import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEntry } from '../../src/lib/assistant/chat-registry.js';
import { closedServersOf, takeClosedServerLines } from '../../src/lib/closed-servers.js';
import { devCommand, isDevServer, isHeavyStep, parseCpuTimes, parseLsofTcp, parseTopMem } from '../../src/lib/idle-dev-servers.js';
import type { ProcRow, RunPs } from '../../src/lib/orphan-processes.js';
import type { CapacityFacts } from '../../src/lib/super/capacity.js';
import { createOrphanSweeper, orphanLedgerPath } from '../../src/server/orphan-sweep.js';
import { dropClosedServers, pinsServer, type ShelfEntry } from '../../dashboard/src/lib/shelfModel.js';

// The whole sweep over a fake process table: fake ps, lsof, top, clock, registry and kill. No real
// process is ever read or signalled.

const UID = 501;
const SELF = 38084;
const MIN = 60_000;
const START = Date.parse('2026-12-24T00:00:00Z');
const uuid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Fx { pid: number; ppid: number; pgid?: number; args: string; env?: string; memMb?: number; cpu?: number; listen?: number; open?: string[]; lstart?: string }

const marks = (tab: string, session = tab, server = SELF): string => `PATH=/bin DREAMCONTEXT_SERVER_PID=${server} DREAMCONTEXT_TAB_SESSION=${tab} CLAUDE_CODE_SESSION_ID=${session}`;
const SHELL = "/bin/zsh -c source /x/snapshot.sh 2>/dev/null || true && eval 'cd app && node ./node_modules/.bin/next dev -p ";
const BASE: Fx[] = [
  { pid: 1, ppid: 0, args: '/sbin/launchd' },
  { pid: SELF, ppid: 37456, args: 'node /opt/homebrew/bin/dreamcontext dashboard --port 63252', env: 'PATH=/bin' },
];
/** A chat (claude `base`) whose Bash shell runs `next dev` on `port`. */
const chatTree = (base: number, tab: string, port: number, memMb: number): Fx[] => [
  { pid: base, ppid: SELF, args: `claude --session-id ${tab}`, env: marks(tab) },
  { pid: base + 1, ppid: base, args: `${SHELL}${port}'` },
  { pid: base + 2, ppid: base + 1, pgid: base + 1, args: `node ./node_modules/.bin/next dev -p ${port}`, memMb: 80 },
  { pid: base + 3, ppid: base + 2, pgid: base + 1, args: 'next-server (v16.1.1) ', memMb, cpu: 60, listen: port },
];
const entry = (tab: string, over: Partial<ChatEntry> = {}): ChatEntry => ({
  sessionId: tab, conversationId: tab, vault: 'v', mode: 'chat', title: `Chat ${tab.slice(-1)}`, status: 'idle', lastAssistantText: [], pendingQuestion: null,
  updatedAt: '', lastFrameAt: '', toolsInFlight: 0, lastTurn: { endedAt: new Date(START - 60 * MIN).toISOString(), interrupted: false, resultSeq: 1 }, ...over,
});

const LOW: CapacityFacts = { availMemGb: 1, diskFreeGb: 100, load1: 1, swapUsedGb: 12.4, swapTotalGb: 13 };
const ROOMY: CapacityFacts = { availMemGb: 8, diskFreeGb: 100, load1: 1, swapUsedGb: 1, swapTotalGb: 13 };

let home: string;
let t: number;
let rows: Fx[];
let chats: ChatEntry[];
let facts: CapacityFacts;
let pages: Set<number>;
let kills: string[];
let closed: string[][];
let fail: string | null;
/** `chat/task` asked of a chat's own CLI, and the file each shell writes to. */
let stops: string[];
let outputs: Record<number, string>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-orphan-sweep-'));
  t = 0; kills = []; closed = []; facts = LOW; pages = new Set(); fail = null; stops = []; outputs = {};
  rows = [...BASE, ...chatTree(100, uuid(1), 3071, 2000)];
  chats = [entry(uuid(1))];
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const lstart = (r: Fx): string => r.lstart ?? 'Thu Dec 24 01:08:00 2026';
const runPs: RunPs = async (args) => {
  if (args[0] === '-axww') return rows.map((r) => `${UID} ${r.pid} ${r.ppid} ${r.pgid ?? r.pid} ${lstart(r)}     ${r.args}`).join('\n');
  const want = new Set(args[args.length - 1].split(',').map(Number));
  return rows.filter((r) => want.has(r.pid)).map((r) => `${r.pid} ${r.args}${r.env ? ` ${r.env}` : ''}`).join('\n');
};
const run = async (cmd: string, args: readonly string[]): Promise<string> => {
  if (fail === cmd) throw new Error(`${cmd} failed`);
  if (cmd === 'top') return ['PID MEM', ...rows.map((r) => `${r.pid} ${r.memMb ?? 5}M`)].join('\n');
  const want = new Set(args[args.indexOf('-p') + 1].split(',').map(Number));
  const mine = rows.filter((r) => want.has(r.pid));
  if (cmd === 'ps') return mine.map((r) => (args.includes('pid=,time=') ? `${r.pid} 0:${String(r.cpu ?? 0).padStart(2, '0')}.00` : `${r.pid} ${lstart(r)}    `)).join('\n');
  if (args.includes('cwd')) return `p${[...want][0]}\nfcwd\nn/Users/dev/app\n`;
  if (args.includes('-d')) return [...want].map((pid) => `p${pid}\nf1\nn${outputs[pid] ?? '->0x461927019eb18a11'}\n`).join('');
  return mine.filter((r) => r.listen).map((r) => [`p${r.pid}`, 'f16', `n*:${r.listen}`, 'TST=LISTEN', ...(r.open ?? []).flatMap((o) => ['f20', `n127.0.0.1:${o.split(' ')[0]}`, `TST=${o.split(' ')[1]}`])].join('\n')).join('\n');
};
const sweeper = () => createOrphanSweeper({
  home, now: () => t, runPs, isPidAlive: () => false, selfPid: SELF, selfEnv: {}, uid: UID, worktreeRoot: '/Users/dev/.claude-worktrees',
  kill: (pid, sig) => { kills.push(`${pid} ${sig}`); },
  idleServers: { run, chats: (ids) => chats.filter((e) => ids.includes(e.sessionId)), facts: async () => facts, openPages: () => pages, onClosed: (ids) => { closed.push([...ids]); }, stopTask: (chat, task) => { stops.push(`${chat}/${task}`); return true; }, wallNow: () => START + t },
});
/** Tick every 5 minutes from now, `n` times. */
async function ticks(sw: { tick(): Promise<void> }, n: number): Promise<void> {
  for (let i = 0; i < n; i++) { await sw.tick(); t += 5 * MIN; }
}
const ledger = (): Record<string, unknown>[] => (existsSync(orphanLedgerPath(home)) ? readFileSync(orphanLedgerPath(home), 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : []);

describe('an unused dev server under memory pressure', () => {
  it('is closed after 10 unused minutes, with one ledger line and one line for its agent', async () => {
    const sw = sweeper();
    await ticks(sw, 2);
    expect(kills).toEqual([]);
    await ticks(sw, 1);
    // The server and its worker only: never the claude, never its shell.
    expect(kills).toEqual(['102 SIGTERM', '103 SIGTERM']);
    expect(ledger()).toEqual([expect.objectContaining({ kind: 'idle-dev-server', signal: 'SIGTERM', what: 'next dev -p 3071', ports: [3071], tabId: uuid(1), chat: 'Chat 1', memMb: 2080 })]);
    expect(closed).toEqual([[uuid(1)]]);
    const [line, ...more] = takeClosedServerLines([uuid(1)], home);
    expect(more).toEqual([]);
    expect(line).toContain('`next dev -p 3071` in `/Users/dev/app`, port 3071, 2.0 GB');
    expect(line).not.toContain('\n');
    expect(takeClosedServerLines([uuid(1)], home)).toEqual([]);
    expect(takeClosedServerLines([uuid(2)], home)).toEqual([]);
    // Told, and still known to the shelf.
    expect(closedServersOf([uuid(1)], home)).toHaveLength(1);
  });

  it('gets SIGKILL on the next tick only while it is still there and still unused', async () => {
    const sw = sweeper();
    await ticks(sw, 4);
    expect(kills.slice(2)).toEqual(['102 SIGKILL', '103 SIGKILL']);
    kills = [];
    const again = sweeper();
    await ticks(again, 3);
    chats = [entry(uuid(1), { status: 'working' })];
    await ticks(again, 1);
    expect(kills).toEqual(['102 SIGTERM', '103 SIGTERM']);
  });

  it('without memory pressure nothing is closed; a full disk is no reason either', async () => {
    facts = { ...ROOMY, diskFreeGb: 3 };
    await ticks(sweeper(), 8);
    expect(kills).toEqual([]);
  });

  it('closes the largest first, and only as many as are missing', async () => {
    rows.push(...chatTree(200, uuid(2), 3072, 4000));
    chats.push(entry(uuid(2)));
    facts = { ...LOW, availMemGb: 1.5, swapUsedGb: 1 };
    await ticks(sweeper(), 3);
    expect(kills).toEqual(['202 SIGTERM', '203 SIGTERM']);
    kills = [];
    facts = { ...LOW, swapUsedGb: 16, swapTotalGb: 16, availMemGb: 1 };
    rows = rows.map((r) => (r.memMb && r.memMb > 100 ? { ...r, memMb: r.memMb / 2 } : r));
    await ticks(sweeper(), 3);
    expect(kills.map((k) => k.split(' ')[0])).toEqual(['202', '203', '102', '103']);
  });

  it('a server whose shell is gone is still its live chat’s, by its env', async () => {
    rows = [...BASE, { pid: 100, ppid: SELF, args: 'claude', env: marks(uuid(1)) }, { pid: 103, ppid: 1, pgid: 101, args: 'node /a/node_modules/.bin/vite --port 5173', env: marks(uuid(1)), memMb: 900, listen: 5173 }];
    await ticks(sweeper(), 3);
    expect(kills).toEqual(['103 SIGTERM']);
  });
});

describe('a server that is a background command of its chat', () => {
  const task = (id: string) => ({ id, type: 'local_bash', since: '2026-12-23T00:00:00Z' });
  const out = (id: string): string => `/private/tmp/claude-501/-a/${uuid(1)}/tasks/${id}.output`;

  it('is stopped by the chat’s own CLI, never signalled: a killed command wakes the chat', async () => {
    chats = [entry(uuid(1), { backgroundTasks: 1, backgroundShells: [task('b1')] })];
    outputs[101] = out('b1');
    const sw = sweeper();
    await ticks(sw, 3);
    expect(stops).toEqual([`${uuid(1)}/b1`]);
    expect(kills).toEqual([]);
    expect(ledger()).toEqual([expect.objectContaining({ kind: 'idle-dev-server', signal: 'stop_task', ports: [3071], memMb: 2080 })]);
    expect(closed).toEqual([[uuid(1)]]);
    expect(takeClosedServerLines([uuid(1)], home)).toHaveLength(1);
    // Still there at the next look, still a task of the chat: asked again, not killed.
    await ticks(sw, 1);
    expect(stops).toHaveLength(2);
    expect(kills).toEqual([]);
    // The CLI let go of it and it still runs: now a signal tells nobody anything.
    const again = sweeper();
    await ticks(again, 3);
    chats = [entry(uuid(1), { backgroundTasks: 0, backgroundShells: [] })];
    await ticks(again, 1);
    expect(kills).toEqual(['102 SIGKILL', '103 SIGKILL']);
  });

  it('of two servers, the one that is closed is the one that is stopped', async () => {
    rows.push({ pid: 201, ppid: 100, args: `${SHELL}3072'` }, { pid: 202, ppid: 201, args: 'node /a/.bin/next dev -p 3072', memMb: 300, listen: 3072, open: ['3072->127.0.0.1:5 ESTABLISHED'] });
    chats = [entry(uuid(1), { backgroundTasks: 2, backgroundShells: [task('b2'), task('b1')] })];
    outputs = { 101: out('b1'), 201: out('b2') };
    await ticks(sweeper(), 3);
    expect(stops).toEqual([`${uuid(1)}/b1`]);
  });

  it('stays when its command also started a server that is in use', async () => {
    rows.push({ pid: 202, ppid: 101, args: 'node /a/.bin/vite --port 5173', memMb: 300, listen: 5173, open: ['5173->127.0.0.1:5 ESTABLISHED'] });
    chats = [entry(uuid(1), { backgroundTasks: 1, backgroundShells: [task('b1')] })];
    outputs[101] = out('b1');
    await ticks(sweeper(), 5);
    expect([...kills, ...stops]).toEqual([]);
  });

  it('stays when its command left something running outside the shell, on the first and the second look', async () => {
    const stray = { pid: 202, ppid: 1, pgid: 101, args: 'node /a/.bin/vite --port 5173', memMb: 300, listen: 5173, open: ['5173->127.0.0.1:5 ESTABLISHED'] };
    chats = [entry(uuid(1), { backgroundTasks: 1, backgroundShells: [task('b1')] })];
    outputs[101] = out('b1');
    const sw = sweeper();
    await ticks(sw, 3);
    expect(stops).toHaveLength(1);
    rows.push(stray);
    await ticks(sw, 1);
    expect(stops).toHaveLength(1);
    await ticks(sweeper(), 5);
    expect(stops).toHaveLength(1);
    expect(kills).toEqual([]);
  });

  it('stays when it cannot be told which command it is', async () => {
    chats = [entry(uuid(1), { backgroundTasks: 1, backgroundShells: [task('b1')] })];
    await ticks(sweeper(), 5);
    expect([...kills, ...stops]).toEqual([]);
    expect(ledger()).toEqual([]);
  });
});

describe('what keeps a server', () => {
  const kept = async (): Promise<void> => { await ticks(sweeper(), 5); expect(kills).toEqual([]); expect(ledger()).toEqual([]); };
  const server = (): Fx => rows.find((r) => r.pid === 103)!;
  const shells = (...list: Array<{ id: string; type?: string; command?: string; description?: string }>): void => {
    chats = [entry(uuid(1), { backgroundTasks: list.length, backgroundShells: list.map((s) => ({ since: '2026-12-23T00:00:00Z', ...s })) })];
  };

  it('an open connection', async () => { server().open = ['3071->127.0.0.1:49175 ESTABLISHED']; await kept(); });
  it('a page of it open in the app', async () => { pages = new Set([3071]); await kept(); });
  it('no listening port to judge by', async () => { delete server().listen; await kept(); });
  it.each(['lsof', 'ps', 'top'])('a %s that cannot answer', async (tool) => { fail = tool; await kept(); });
  it('CPU in use', async () => {
    const sw = sweeper();
    for (let i = 0; i < 5; i++) { server().cpu = i * 10; await ticks(sw, 1); }
    expect(kills).toEqual([]);
  });

  it.each<[string, Partial<ChatEntry>]>([
    ['a running turn', { status: 'working' }],
    ['a question on screen', { status: 'asking' }],
    ['a starting chat', { status: 'starting' }],
    ['a tool in flight', { toolsInFlight: 1 }],
    ['a turn owed for ended background work', { wakeOwedAt: '2026-12-24T00:00:00Z' }],
    ['no turn yet', { lastTurn: undefined }],
    ['background work of an unknown kind', { backgroundTasks: 1 }],
  ])('%s', async (_n, over) => { chats = [entry(uuid(1), over)]; await kept(); });

  it('a chat this server does not know (a terminal, the owner’s own)', async () => { chats = []; await kept(); });
  it('a chat of another app server', async () => { rows.find((r) => r.pid === 100)!.env = marks(uuid(1), uuid(1), 999); await kept(); });
  it('a server the owner started: no claude above it, no session id', async () => {
    rows = [...BASE, { pid: 100, ppid: SELF, args: 'claude', env: marks(uuid(1)) }, { pid: 300, ppid: 1, pgid: 299, args: 'node /a/node_modules/.bin/next dev', env: `DREAMCONTEXT_SERVER_PID=${SELF} DREAMCONTEXT_TAB_SESSION=${uuid(1)}`, listen: 3000, memMb: 3000 }];
    await kept();
  });

  it('an open owner card, until the pressure is hard', async () => {
    chats = [entry(uuid(1), { ownerWaits: [{ kind: 'checklist', id: 'c' }] as unknown as ChatEntry['ownerWaits'] })];
    facts = { ...LOW, swapUsedGb: 10.4 };
    await kept();
    facts = LOW;
    await ticks(sweeper(), 3);
    expect(kills).toHaveLength(2);
  });

  it('a test or an install in the background; the server’s own shell does not count', async () => {
    const own = { id: 'b1', type: 'local_bash', command: 'cd app && node ./node_modules/.bin/next dev -p 3071' };
    shells(own, { id: 'b2', type: 'local_bash', command: 'npm install' });
    await kept();
    shells(own, { id: 'b3', type: 'local_bash', command: 'until ! pgrep -f "next build"; do sleep 5; done; npx playwright test', description: 'Wait for the build, then run e2e on the dev server' });
    await kept();
    shells(own, { id: 'b4', type: 'local_bash', description: 'Start the dev server' });
    await kept();
    shells({ id: 'a1', type: 'local_agent' });
    await kept();
    shells(own);
    outputs[101] = '/private/tmp/claude-501/-a/s/tasks/b1.output';
    await ticks(sweeper(), 3);
    expect(stops).toEqual([`${uuid(1)}/b1`]);
  });

  it('a background job, whatever its command says: judged by what runs, not by its text', async () => {
    const own = { id: 'b1', type: 'local_bash', command: 'cd app && node ./node_modules/.bin/next dev -p 3071' };
    const tree = rows;
    // Its text starts as the server's own does, names a server, or follows a log; each runs its job.
    const jobs: Array<[string, Fx[]]> = [
      ['cd app\nnpm run build && npx playwright test', [{ pid: 201, ppid: 200, args: 'npm run build' }]],
      ['npx vite --port 4173 & sleep 3; npx playwright test', [{ pid: 201, ppid: 200, args: 'node /a/.bin/vite --port 4173' }, { pid: 202, ppid: 200, args: 'node /a/.bin/playwright test' }]],
      ['npx vite --port 4173 & tail -f /tmp/b.log | grep -m1 done', [{ pid: 201, ppid: 200, args: 'node /a/.bin/vite --port 4173' }, { pid: 202, ppid: 200, args: 'tail -f /tmp/b.log' }]],
      ['next dev -p 9 & npm install', [{ pid: 201, ppid: 200, args: 'node /a/.bin/next dev -p 9' }, { pid: 202, ppid: 200, args: 'npm install' }]],
    ];
    for (const [command, run] of jobs) {
      rows = [...tree, { pid: 200, ppid: 100, args: '/bin/zsh -c job' }, ...run];
      shells(own, { id: 'b2', type: 'local_bash', command });
      await ticks(sweeper(), 5);
      expect(kills, command).toEqual([]);
    }
    rows = tree;
    shells({ id: 'm1', type: 'monitor', command: 'tail -f /tmp/b.log' });
    await kept();
    // Two shells that hold only servers, one through npm and a filter: nothing else is going on.
    rows = [...tree, { pid: 200, ppid: 100, args: '/bin/zsh -c x' }, { pid: 201, ppid: 200, args: 'npm run dev' }, { pid: 202, ppid: 201, args: 'sh -c vite' }, { pid: 203, ppid: 202, args: 'node /a/.bin/vite' }, { pid: 204, ppid: 200, args: 'tail -40' }];
    shells(own, { id: 'b2', type: 'local_bash', command: 'npm run dev | tail -40' });
    outputs[101] = '/private/tmp/claude-501/-a/s/tasks/b1.output';
    await ticks(sweeper(), 3);
    expect(stops).toEqual([`${uuid(1)}/b1`]);
  });

  it('a server of a job agent this chat assigned: its claude only inherits the chat’s env', async () => {
    const tree = chatTree(100, uuid(1), 3071, 2000);
    const chat = { pid: 90, ppid: SELF, args: 'claude', env: marks(uuid(1)) };
    rows = [...BASE, chat, { pid: 95, ppid: 1, args: 'node /n/bin/dreamcontext tasks run-job j1', env: marks(uuid(1)) }, { ...tree[0], ppid: 95 }, ...tree.slice(1)];
    await kept();
    // Its shell gone: the env names a session this chat never had.
    rows = [...BASE, chat, { ...tree[3], ppid: 1, env: marks(uuid(1), uuid(7)) }];
    await kept();
  });

  it('a heavy step of the chat, waiting in line or detached; another chat’s does not', async () => {
    const heavy = 'node /n/bin/dreamcontext builder heavy --run-id h1 -- npx vitest run';
    rows.push({ pid: 500, ppid: 1, args: heavy, env: marks(uuid(9), uuid(1)) });
    await kept();
    rows[rows.length - 1] = { pid: 500, ppid: 110, args: 'node /n/bin/dreamcontext builder heavy --wait h1' };
    rows.push({ pid: 110, ppid: 100, args: '/bin/zsh -c bash wait.sh' });
    await kept();
    rows = [...rows.slice(0, -2), { pid: 500, ppid: 1, args: heavy, env: marks(uuid(9)) }];
    await ticks(sweeper(), 3);
    expect(kills).toHaveLength(2);
  });

  it('a server a test script holds, and one whose shell also runs a job', async () => {
    const tree = chatTree(100, uuid(1), 3071, 2000);
    rows = [...BASE, ...tree.slice(0, 2), { pid: 150, ppid: 101, args: 'node scripts/verify/page.mjs' }, { ...tree[2], ppid: 150 }, tree[3]];
    await kept();
    rows = [...BASE, ...tree, { pid: 151, ppid: 101, args: 'node /a/node_modules/.bin/vitest run' }];
    await kept();
  });

  it('a pid that changed hands, or a turn that started, between the look and the signal', async () => {
    const sw = sweeper();
    await ticks(sw, 2);
    facts = LOW;
    const slow = createOrphanSweeper({
      home, now: () => t, runPs, isPidAlive: () => false, selfPid: SELF, selfEnv: {}, uid: UID, kill: (pid, sig) => { kills.push(`${pid} ${sig}`); },
      idleServers: { run, chats: () => chats, facts: async () => { chats = [entry(uuid(1), { status: 'working' })]; return LOW; }, openPages: () => pages, onClosed: () => {}, wallNow: () => START + t },
    });
    await ticks(slow, 3);
    expect(kills).toEqual([]);
    chats = [entry(uuid(1))];
    const reused = createOrphanSweeper({
      home, now: () => t, runPs, isPidAlive: () => false, selfPid: SELF, selfEnv: {}, uid: UID, kill: (pid, sig) => { kills.push(`${pid} ${sig}`); },
      idleServers: { run, chats: () => chats, facts: async () => { server().lstart = 'Thu Dec 24 02:00:00 2026'; return LOW; }, openPages: () => pages, onClosed: () => {}, wallNow: () => START + t },
    });
    await ticks(reused, 3);
    expect(kills).toEqual([]);
  });
});

describe('reading processes', () => {
  const row = (args: string) => ({ args }) as ProcRow;
  it('knows a dev server from a build, a test run and a shell that names one', () => {
    for (const a of ['node ./node_modules/.bin/next dev -p 1', 'next-server (v16.1.1) ', 'node /a/node_modules/.bin/vite', 'node --inspect /a/vite/bin/vite.js --port 5', 'node /a/.bin/expo start']) expect(isDevServer(row(a)), a).toBe(true);
    for (const a of ['node /a/.bin/next build', 'node /a/.bin/vite build', 'node /a/.bin/vitest run', '/bin/zsh -c next dev', 'npm exec next dev', 'node /n/bin/dreamcontext dashboard', 'node']) expect(isDevServer(row(a)), a).toBe(false);
    expect(devCommand('node /Users/dev/app/node_modules/.bin/next dev -H 127.0.0.1 -p 3061')).toBe('next dev -H 127.0.0.1 -p 3061');
    expect(isHeavyStep(row('/bin/zsh -c dreamcontext builder heavy -- x'))).toBe(false);
  });
  it('reads ps, top and lsof as macOS prints them', () => {
    expect([...parseCpuTimes('21577   1:10.12\n 9 1-02:03:04')]).toEqual([[21577, 70.12], [9, 93784]]);
    expect([...parseTopMem('PID    MEM\n99798  4177K\n21577  2281M+\n7 1G ')].map(([p, m]) => [p, Math.round(m)])).toEqual([[99798, 4], [21577, 2281], [7, 1024]]);
    const use = parseLsofTcp('p1\nf16\nn*:3071\nTST=LISTEN\nTQR=0\nf23\nn[::1]:3071->[::1]:49175\nTST=ESTABLISHED\nf33\nn192.168.1.195:3072->192.168.1.215:59375\nTST=CLOSE_WAIT\n').get(1)!;
    expect([[...use.listening], [...use.open]]).toEqual([[3071], [3071]]);
  });
});

describe('the pinned address', () => {
  const pin = (over: Partial<ShelfEntry>): ShelfEntry => ({ kind: 'pin', id: 'dev', weight: 'tag', facts: [{ label: ':3071', url: 'http://localhost:3071' }], updatedAt: 100, ...over });
  it('goes with its server; another port, a later pin and other facts stay', () => {
    expect(dropClosedServers([pin({})], [{ port: 3071, at: 200 }])).toEqual([]);
    const same = [pin({})];
    expect(dropClosedServers(same, [{ port: 3072, at: 200 }, { port: 3071, at: 50 }])).toBe(same);
    const mixed = pin({ facts: [{ label: ':3071', url: 'http://127.0.0.1:3071/x' }, { label: 'docs', url: 'https://example.com:3071' }] });
    expect(dropClosedServers([mixed], [{ port: 3071, at: 200 }])[0].facts.map((f) => f.label)).toEqual(['docs']);
    expect([pinsServer(same), pinsServer([pin({ facts: [{ label: 'x' }] })])]).toEqual([true, false]);
  });
});
