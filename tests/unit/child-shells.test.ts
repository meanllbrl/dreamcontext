/**
 * `super end` closes the background shells a child left open (owner 2026-12-03), ONLY in that
 * child's own process tree: matched by the command it ran, the topmost process of each, and
 * everything under it. Never the child's `claude`, never a process outside its tree, never this
 * server. SIGTERM first, SIGKILL to what is left after the grace.
 */
import { describe, it, expect } from 'vitest';
import { commandKey, descendants, findChildShells, signalShells, type ProcRow } from '../../src/server/child-shells.js';
import { keepReason, END_PARK_CONTEXT, NO_PRESSURE_CONTEXT, type ParkCandidate } from '../../src/server/chat-park.js';

const CLAUDE = 5000;
const TABLE: ProcRow[] = [
  { pid: 1, ppid: 0, args: '/sbin/launchd' },
  { pid: 4000, ppid: 1, args: '/Applications/dreamcontext.app/Contents/MacOS/dreamcontext' },
  { pid: CLAUDE, ppid: 4000, args: 'claude -p --output-format stream-json' },
  // The child's background shell: the CLI's wrapper, then the program under it.
  { pid: 5101, ppid: CLAUDE, args: "/bin/zsh -c -l source /tmp/snap.sh && eval 'bash /tmp/cds/pass2.sh' < /dev/null" },
  { pid: 5102, ppid: 5101, args: 'bash /tmp/cds/pass2.sh' },
  { pid: 5103, ppid: 5102, args: 'python3 fold2.py a b' },
  // Its Monitor.
  { pid: 5201, ppid: CLAUDE, args: "/bin/zsh -c -l eval 'tail -n 0 -f /tmp/cds/pass2.log | grep DONE'" },
  // An MCP server of the child: never a shell it started in the background.
  { pid: 5301, ppid: CLAUDE, args: 'node /usr/local/lib/mcp-server.js' },
  // ANOTHER session running the same command: outside the child's tree, never touched.
  { pid: 6000, ppid: 4000, args: 'claude -p' },
  { pid: 6101, ppid: 6000, args: "/bin/zsh -c eval 'bash /tmp/cds/pass2.sh'" },
];

describe('child-shells', () => {
  it('commandKey keeps what survives the shell quoting, and refuses a key too short to tell', () => {
    expect(commandKey("bash /tmp/cds/pass2.sh")).toBe('bash /tmp/cds/pass2.sh');
    expect(commandKey('tail -n 0 -f /tmp/x.log | grep -E "^FAIL"')).toBe('tail -n 0 -f /tmp/x.log | grep -E');
    expect(commandKey('ls')).toBeNull();
  });

  it('descendants: only the tree under the root, never the root itself', () => {
    expect([...descendants(TABLE, CLAUDE).keys()].sort()).toEqual([5101, 5102, 5103, 5201, 5301]);
  });

  it('finds each shell in the child\'s own tree (the topmost match and all under it), nothing else', () => {
    const found = findChildShells(CLAUDE, [
      { id: 'b1', command: 'bash /tmp/cds/pass2.sh' },
      { id: 'm1', command: 'tail -n 0 -f /tmp/cds/pass2.log | grep DONE' },
      { id: 'b9', command: 'bash /tmp/cds/gone.sh' },
      { id: 'x', description: 'no command known' },
    ], { table: () => TABLE });
    expect(found.closed).toEqual([
      { id: 'b1', command: 'bash /tmp/cds/pass2.sh', pid: 5101 },
      { id: 'm1', command: 'tail -n 0 -f /tmp/cds/pass2.log | grep DONE', pid: 5201 },
      { id: 'b9', command: 'bash /tmp/cds/gone.sh', pid: null },
      { id: 'x', command: 'no command known', pid: null },
    ]);
    expect([...found.targets].sort()).toEqual([5101, 5102, 5103, 5201]);
    for (const never of [1, 4000, CLAUDE, 5301, 6000, 6101, process.pid]) expect(found.targets).not.toContain(never);
  });

  it('no pid for the child (or this server\'s own): lists the shells, signals nothing', () => {
    expect(findChildShells(undefined, [{ id: 'b1', command: 'bash /tmp/cds/pass2.sh' }], { table: () => TABLE }))
      .toMatchObject({ closed: [{ id: 'b1', command: 'bash /tmp/cds/pass2.sh', pid: null }], targets: [] });
    expect(findChildShells(process.pid, [{ id: 'b1', command: 'bash /tmp/cds/pass2.sh' }], { table: () => TABLE }).targets).toEqual([]);
  });

  it('signalShells: SIGTERM, then SIGKILL to what survived the grace; never this process', async () => {
    const sent: Array<[number, NodeJS.Signals | 0]> = [];
    const stubborn = new Set([5102]);
    const alive = new Set([5101, 5102, 5103]);
    await signalShells([5101, 5102, 5103, process.pid], {
      graceMs: 0,
      kill: (pid, sig) => {
        sent.push([pid, sig]);
        if (sig === 0) { if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); return; }
        if (sig === 'SIGKILL' || !stubborn.has(pid)) alive.delete(pid);
      },
    });
    expect(sent.filter(([, s]) => s === 'SIGTERM').map(([p]) => p)).toEqual([5101, 5102, 5103]);
    expect(sent.filter(([, s]) => s === 'SIGKILL').map(([p]) => p)).toEqual([5101, 5102, 5103]);
    expect(sent.some(([p]) => p === process.pid)).toBe(false);
  });

  // Review r1: the pids are found before the park and signalled after it; a pid freed and taken
  // by another process in between is never signalled.
  it('signalShells with the found lines: a pid whose command line changed (or that is gone) is not signalled', async () => {
    const sent: Array<[number, NodeJS.Signals | 0]> = [];
    const expectArgs = new Map([[5101, 'bash /tmp/x/pass2.sh'], [5102, 'node build.mjs'], [5103, 'tail -f /t/log']]);
    const signalled = await signalShells([5101, 5102, 5103], {
      graceMs: 0,
      expect: expectArgs,
      table: () => [{ pid: 5101, ppid: 1, args: 'bash /tmp/x/pass2.sh' }, { pid: 5102, ppid: 1, args: '/usr/sbin/someone-else' }],
      kill: (pid, sig) => { sent.push([pid, sig]); if (sig === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); },
    });
    expect(sent.filter(([, s]) => s === 'SIGTERM').map(([p]) => p)).toEqual([5101]);
    // Only what got the signal is reported closed (super end lists the others without a pid).
    expect([...signalled]).toEqual([5101]);
  });
});

describe('keepReason: an end closes shells, a background agent still keeps the chat', () => {
  const cand = (o: Partial<ParkCandidate> = {}): ParkCandidate => ({ id: 'c1', exempt: null, busy: false, asking: false, ownerWait: false, backgroundTasks: 0, idleSince: 0, focusedAt: 0, ...o });
  it('shells only: an end goes through, any other park still refuses', () => {
    expect(keepReason(cand({ backgroundTasks: 2 }), 0, Date.now(), 0, END_PARK_CONTEXT)).toBeNull();
    expect(keepReason(cand({ backgroundTasks: 2 }), 0, Date.now(), 0, NO_PRESSURE_CONTEXT)).toBe('background');
  });
  it('a background agent refuses the end too', () => {
    expect(keepReason(cand({ backgroundTasks: 2, backgroundAgents: 1 }), 0, Date.now(), 0, END_PARK_CONTEXT)).toBe('background');
  });
});
