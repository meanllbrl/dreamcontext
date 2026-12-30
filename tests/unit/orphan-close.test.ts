/**
 * The end of an earlier chat process that only waits for a background command (orphan-close.ts):
 * proven finished = ended and its chat told once; anything else = never signalled, except by the
 * owner's own press. No real process is touched here: the table and the signals are the test's own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { _resetOrphanCloseForTests, allClosable, closeCopies, finishedStamp, takeCut, type CloseDeps, type CopyLook } from '../../src/server/orphan-close.js';
import type { EnvMarkers, ProcRow } from '../../src/lib/orphan-processes.js';

const TAB = '2f2215d4-b83a-4927-8d79-256dd5f4cee7';
const NOW_AT = 'd2403a44-e8d3-43ad-b23c-c0c0e32c0a4b';
const UID = 501;
const PID = 61762;
const OLD_SERVER = 92569;
const STARTED = Date.now() - 60 * 60_000;
const lstart = new Date(STARTED).toString().replace(/^(\w{3} \w{3} \d\d) (\d{4}) (\S+).*$/, '$1 $3 $2');

let dir: string;
let table: Map<number, ProcRow>;
let env: Map<number, EnvMarkers>;
let signals: Array<[number, string]>;
/** What outlives a SIGTERM. */
let stubborn: Set<number>;
let onSleep: ((ms: number) => void) | null;

const row = (over: Partial<ProcRow> = {}): ProcRow => ({
  uid: UID, pid: PID, ppid: 1, pgid: PID, lstart, args: `claude -p --input-format stream-json --output-format stream-json --resume ${TAB}`, ...over,
});
const markers = (over: Partial<EnvMarkers> = {}): EnvMarkers => ({ readable: true, serverPids: [OLD_SERVER], tabIds: [TAB], sessionIds: [], ...over });
const look = (): CopyLook => ({ rows: new Map(table), env: new Map(env) });
const fileOf = (id: string): string => join(dir, 'projects', `${id}.jsonl`);
const deps = (): CloseDeps => ({
  look: async () => look(), uid: UID, log: () => {}, fileOf,
  sleep: async (ms) => { onSleep?.(ms); },
  signal: (target, sig) => {
    const pid = Math.abs(target);
    if (!table.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    if (sig === 0) return;
    signals.push([target, String(sig)]);
    if (sig === 'SIGKILL' || !stubborn.has(pid)) table.delete(pid);
  },
});
const close = (running = false, pids = [PID]) => closeCopies(dir, [TAB], look(), pids, { running }, deps());

const line = (o: Record<string, unknown>) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...o })}\n`;
const user = (over = {}) => line({ type: 'user', message: { role: 'user', content: 'go' }, ...over });
const reply = (stop: string, over = {}) => line({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, content: [] }, ...over });
const HOOKS = line({ type: 'system', subtype: 'stop_hook_summary' });
const DONE = user() + reply('end_turn') + HOOKS;
function transcript(text: string, id = TAB, sub = ''): string {
  const file = sub ? join(dir, 'projects', id, 'subagents', `agent-${sub}.jsonl`) : fileOf(id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
function mapTab(current: string): void {
  mkdirSync(join(dir, 'state', '.agent-session-map'), { recursive: true });
  writeFileSync(join(dir, 'state', '.agent-session-map', `${TAB}.json`), JSON.stringify({ current, updated: new Date().toISOString() }));
}
const stampOf = (now?: () => number) => finishedStamp(dir, row(), markers(), [TAB], { fileOf, ...(now ? { now } : {}) });

beforeEach(() => {
  _resetOrphanCloseForTests();
  dir = mkdtempSync(join(tmpdir(), 'dc-orphan-close-'));
  table = new Map([[PID, row()]]);
  env = new Map([[PID, markers()]]);
  signals = [];
  stubborn = new Set();
  onSleep = null;
  mapTab(TAB);
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('is its turn over', () => {
  it('a finished reply with its Stop hooks done is over', async () => {
    transcript(DONE);
    expect(await stampOf()).toBeTruthy();
  });
  const running: Array<[string, string]> = [
    ['the owner spoke last', user()],
    ['a tool call is open', user() + reply('tool_use')],
    ['a tool result came back', user() + reply('tool_use') + user()],
    ['something is queued behind the finished turn', DONE + line({ type: 'queue-operation', operation: 'enqueue' })],
    ['the reply is an API error', user() + reply('end_turn', { isApiErrorMessage: true }) + HOOKS],
    ['the reply is the CLI\'s own line', user() + line({ type: 'assistant', message: { model: '<synthetic>', stop_reason: 'end_turn' } }) + HOOKS],
    ['a line is half written', DONE + '{"type":"us'],
    ['a line cannot be read', `${DONE}garbage\n`],
    ['the finished turn is older than the process', user() + reply('end_turn', { timestamp: new Date(STARTED - 60_000).toISOString() }) + HOOKS],
    ['the file is empty', ''],
  ];
  it.each(running)('counts as running: %s', async (_what, text) => {
    transcript(text);
    expect(await stampOf()).toBeNull();
  });
  it('without the hooks\' own mark it is over only after ten quiet minutes', async () => {
    transcript(user() + reply('end_turn'));
    expect(await stampOf()).toBeNull();
    expect(await stampOf(() => Date.now() + 11 * 60_000)).toBeTruthy();
  });
  it('a sub-agent that still works keeps it running, a finished one does not', async () => {
    transcript(DONE);
    transcript(user({ isSidechain: true }) + reply('tool_use', { isSidechain: true }), TAB, 'a1');
    expect(await stampOf()).toBeNull();
    transcript(user({ isSidechain: true }) + reply('end_turn', { isSidechain: true }), TAB, 'a1');
    expect(await stampOf()).toBeTruthy();
  });
  it('a sub-agent file from before this process says nothing about it', async () => {
    transcript(DONE);
    const old = transcript(user({ isSidechain: true }), TAB, 'old');
    utimesSync(old, new Date(STARTED - 60_000), new Date(STARTED - 60_000));
    expect(await stampOf()).toBeTruthy();
  });
  it('no transcript, or a tab the map does not know: running', async () => {
    expect(await stampOf()).toBeNull();
    transcript(DONE);
    rmSync(join(dir, 'state'), { recursive: true });
    expect(await stampOf()).toBeNull();
  });
  it('a run the chat\'s agent started itself is not judged by the chat\'s transcript', async () => {
    transcript(DONE);
    const run = row({ args: 'claude -p --output-format stream-json --verbose do-it' });
    expect(await finishedStamp(dir, run, markers(), [TAB], { fileOf })).toBeNull();
    table.set(PID, run);
    expect(await close()).toBe(false);
    expect(signals).toEqual([]);
    // Its own conversation is named, but where it is written was not found yet.
    const named = row({ args: `claude -p --output-format stream-json --session-id ${NOW_AT}` });
    expect(await finishedStamp(dir, named, markers(), [TAB], { fileOf })).toBeNull();
  });
  it('a tab that rotated is judged by the conversation it is in now', async () => {
    transcript(DONE);
    mapTab(NOW_AT);
    transcript(user() + reply('tool_use'), NOW_AT);
    expect(await stampOf()).toBeNull();
    transcript(DONE, NOW_AT);
    expect(await stampOf()).toBeTruthy();
  });
});

describe('the server closes a finished copy on its own', () => {
  it('SIGTERM to its group, and its chat is told once that the background work stopped', async () => {
    transcript(DONE);
    expect(await close()).toBe(true);
    expect(signals).toEqual([[-PID, 'SIGTERM']]);
    expect(takeCut([TAB])).toBe('background');
    expect(takeCut([TAB])).toBeNull();
  });
  it('a copy that leads no group is signalled alone', async () => {
    transcript(DONE);
    table.set(PID, row({ pgid: 4242 }));
    expect(await close()).toBe(true);
    expect(signals).toEqual([[PID, 'SIGTERM']]);
  });
  it('SIGKILL only when it outlives the wait', async () => {
    transcript(DONE);
    stubborn.add(PID);
    expect(await close()).toBe(true);
    expect(signals).toEqual([[-PID, 'SIGTERM'], [-PID, 'SIGKILL']]);
  });
  it('the command it left in the background, in a group of its own, ends with it; a stranger does not', async () => {
    transcript(DONE);
    table.set(700, row({ pid: 700, ppid: PID, pgid: 700, args: '/bin/zsh -c sleep 900' }));
    table.set(701, row({ pid: 701, ppid: 700, pgid: 700, args: 'sleep 900' }));
    table.set(702, row({ pid: 702, ppid: 1, pgid: 702, args: 'sleep 900' }));
    expect(await close()).toBe(true);
    expect(signals).toEqual([[-PID, 'SIGTERM'], [700, 'SIGTERM'], [701, 'SIGTERM']]);
  });
  it('one close per process, whoever asks', async () => {
    transcript(DONE);
    expect(await Promise.all([close(), close(), close()])).toEqual([true, true, true]);
    expect(signals).toHaveLength(1);
  });
});

describe('never signalled', () => {
  const untouched = async (running = false) => {
    expect(await close(running)).toBe(false);
    expect(signals).toEqual([]);
    expect(takeCut([TAB])).toBeNull();
  };
  it('a turn that runs', async () => { transcript(user() + reply('tool_use')); await untouched(); });
  it('one that began to work again between the two looks', async () => {
    const file = transcript(DONE);
    onSleep = () => { onSleep = null; appendFileSync(file, user()); };
    await untouched();
  });
  it('one that ran a whole other turn between the two looks', async () => {
    const file = transcript(DONE);
    onSleep = () => { onSleep = null; appendFileSync(file, DONE); };
    await untouched();
  });
  const strangers: Array<[string, () => void]> = [
    ['another start time under the same pid', () => { table.set(PID, row({ lstart: new Date(Date.now()).toString().replace(/^(\w{3} \w{3} \d\d) (\d{4}) (\S+).*$/, '$1 $3 $2') })); }],
    ['another command under the same pid', () => { table.set(PID, row({ args: 'vim notes.txt' })); }],
    ['another user\'s process under the same pid', () => { table.set(PID, row({ uid: 502 })); }],
  ];
  it.each(strangers)('a reused pid: %s', async (_what, swap) => {
    transcript(DONE);
    onSleep = () => { onSleep = null; swap(); };
    await untouched();
  });
  it('nor on the owner\'s press, when the pid is another process by then', async () => {
    transcript(DONE);
    const first = look();
    table.set(PID, row({ args: 'vim notes.txt' }));
    expect(await closeCopies(dir, [TAB], first, [PID], { running: true }, deps())).toBe(false);
    expect(signals).toEqual([]);
  });
  const notClosable: Array<[string, () => void]> = [
    ['its own server still runs', () => { table.set(OLD_SERVER, row({ pid: OLD_SERVER, args: 'node /opt/dreamcontext/dist/index.js dashboard' })); }],
    ['it still has a parent', () => { table.set(PID, row({ ppid: 4242 })); }],
    ['its environment cannot be read', () => { env.set(PID, markers({ readable: false })); }],
    ['no server is named in its environment', () => { env.set(PID, markers({ serverPids: [] })); }],
    ['another user\'s', () => { table.set(PID, row({ uid: 502 })); }],
  ];
  it.each(notClosable)('not even by the owner\'s press: %s', async (_what, set) => {
    transcript(DONE);
    set();
    expect(allClosable(look(), [PID], UID)).toBe(false);
    await untouched();
    await untouched(true);
  });
});

describe('the owner\'s own press', () => {
  it('ends one whose turn runs, and the chat is told its turn was cut', async () => {
    transcript(user() + reply('tool_use'));
    expect(allClosable(look(), [PID], UID)).toBe(true);
    expect(await close(true)).toBe(true);
    expect(signals).toEqual([[-PID, 'SIGTERM']]);
    expect(takeCut([TAB])).toBe('turn');
  });
  it('one that had finished by then is only its background command', async () => {
    transcript(DONE);
    expect(await close(true)).toBe(true);
    expect(takeCut([TAB])).toBe('background');
  });
});
