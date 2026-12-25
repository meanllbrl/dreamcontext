/**
 * A loaded Mac (owner 2026-12-24, "Reconnecting'e düşüyorum"): opening a chat waits for no slow
 * process table, a slow list answers with what it last knew, and every chat socket leaves one line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { lastKnown, lateListRevision } from '../../src/lib/last-known.js';
import { _setOpenLogHomeForTests } from '../../src/lib/window-open-log.js';
import { _resetTwinLooksForTests, awaitTwinsGone, noteOwnChatExit, noteOwnChatStart, withDeadline } from '../../src/server/orphan-chats.js';
import { noteChatSocketCut, noteChatSocketOpen, noteSocketRefused, watchChatSocket } from '../../src/server/chat-socket-log.js';
import { macAnswers } from '../../dashboard/src/components/sleepy/chat/reconnectChip.js';
import { lostMirrorStep, wakeSuperOnMac } from '../../dashboard/src/components/sleepy/superWake.js';

const A = '0557f4dc-402d-4653-9a7d-fbcf4be98f5f';
const B = '23bbd17c-4a92-420e-82fd-364656a99687';
const ROOT = '/nonexistent-dc-vault/_dream_context';
const line = (pid: number, ppid: number, args: string) => `  501 ${pid} ${ppid} ${pid} Sun Nov 22 20:51:20 2026     ${args}`;
const EMPTY = line(1234, 1, 'launchd');
const copyOf = (id: string) => line(777, 1, `claude -p --input-format stream-json --output-format stream-json --resume ${id}`);
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-loaded-')); _resetTwinLooksForTests(); });
afterEach(() => { _setOpenLogHomeForTests(null); rmSync(dir, { recursive: true, force: true }); });

describe('opening a chat while `ps` hangs', () => {
  const deps = { platform: 'darwin' as const, uid: 501, selfPid: 9, shared: true, log: () => {} };
  /** A `ps` that answers `table` after `ms`, counting its table reads. */
  const slowPs = (ms: number, table = EMPTY) => {
    const seen = { reads: 0 };
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) return ''; seen.reads += 1; await wait(ms); return table; };
    return { seen, runPs };
  };
  const transcript = (mtime: number) => {
    const f = join(dir, 't.jsonl');
    writeFileSync(f, '{}\n');
    utimesSync(f, mtime / 1000, mtime / 1000);
    return () => f;
  };

  it("a chat whose last process was this server's own asks the process table nothing", async () => {
    const { seen, runPs } = slowPs(60_000);
    const exited = Date.now();
    noteOwnChatExit([A], exited);
    expect(await awaitTwinsGone(ROOT, A, '', 60_000, { ...deps, runPs, transcriptOf: transcript(exited - 500) })).toBe(true);
    expect(seen.reads).toBe(0);
  });

  it('…but one written since it exited is looked for: a copy still running holds the open', async () => {
    const { seen, runPs } = slowPs(0, copyOf(A));
    const exited = Date.now() - 60_000;
    noteOwnChatExit([A], exited);
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, transcriptOf: transcript(exited + 30_000) })).toBe(false);
    expect(seen.reads).toBe(1);
  });

  it('a window stands only its own few seconds, and its next ask finds the finished look', async () => {
    const { seen, runPs } = slowPs(120);
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, lookMs: 20 })).toBe(false);
    await wait(150);
    const t0 = Date.now();
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, lookMs: 20 })).toBe(true);
    expect(Date.now() - t0).toBeLessThan(20);
    expect(seen.reads).toBe(1);
  });

  it('two conversations at once share one look', async () => {
    const { seen, runPs } = slowPs(30, copyOf(B));
    const transcriptOf = transcript(Date.now() - 60_000);
    expect(await Promise.all([A, B].map((id) => awaitTwinsGone(ROOT, id, '', 0, { ...deps, runPs, transcriptOf })))).toEqual([true, false]);
    expect(seen.reads).toBe(1);
  });

  it('a copy that was seen is looked for again, never answered from the kept look', async () => {
    let table = copyOf(A);
    const runPs = async (args: readonly string[]) => (args.includes('-wwE') ? '' : table);
    expect(await awaitTwinsGone(ROOT, A, '', 60_000, { ...deps, runPs, sleep: async () => { table = EMPTY; } })).toBe(true);
  });

  it('a kept look that saw a copy is asked again: the copy may have ended since', async () => {
    let table = copyOf(A);
    const runPs = async (args: readonly string[]) => (args.includes('-wwE') ? '' : table);
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs })).toBe(false);
    table = EMPTY;
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs })).toBe(true);
  });

  it('a failed look answers only the conversation that gave up on it; another looks for itself', async () => {
    let broken = true;
    const runPs = async (args: readonly string[]) => {
      if (args.includes('-wwE')) return '';
      if (broken) { await wait(30); throw new Error('ps'); }
      return copyOf(B);
    };
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, lookMs: 10 })).toBe(false);
    await wait(100);
    broken = false;
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs })).toBe(true);
    expect(await awaitTwinsGone(ROOT, B, '', 0, { ...deps, runPs })).toBe(false);
  });

  it('a look whose env was not read is not kept: the old server\'s copy is found once it is an orphan', async () => {
    let ppid = 4242; // its old server still lives: only its env could name it
    const runPs = async (args: readonly string[]) => {
      if (args.includes('-wwE')) throw new Error('env');
      return copyOf(A).replace('777 1 777', `777 ${ppid} 777`);
    };
    expect(await awaitTwinsGone(ROOT, B, '', 0, { ...deps, runPs })).toBe(true);
    ppid = 1;
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs })).toBe(false);
  });

  it('a chat let go on a failed look is looked for again after its child exits', async () => {
    let table: string | null = null;
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) return ''; if (!table) throw new Error('ps'); return table; };
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs })).toBe(true);
    const exited = Date.now();
    noteOwnChatExit([A], exited);
    table = copyOf(A);
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, transcriptOf: transcript(exited - 500) })).toBe(false);
  });

  /** A `ps` whose table and env can each fail, and a copy whose pid can end. */
  const shakyPs = () => {
    const w = { table: copyOf(A) as string | null, env: true, ms: 0, alive: true };
    const runPs = async (args: readonly string[]) => {
      if (args.includes('-wwE')) { if (!w.env) throw new Error('env'); return ''; }
      const now = w.table;
      await wait(w.ms);
      if (!now) throw new Error('ps');
      return now;
    };
    const open = (lookMs = 1_000) => awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, lookMs, alive: () => w.alive });
    return { w, open };
  };

  it('a copy a look saw holds the next opens while their look fails or is half read, even when nobody was waiting as it landed', async () => {
    const { w, open } = shakyPs();
    w.ms = 30;
    expect(await open(10)).toBe(false); // gives up…
    await wait(60); // …and the look lands with the copy, between two opens
    w.table = null;
    expect(await open()).toBe(false); // the failed look says nothing about the copy
    // Its old server lives and its env is not read: the table alone cannot tell.
    w.table = copyOf(A).replace('777 1 777', '777 4242 777');
    w.env = false;
    expect(await open()).toBe(false);
    w.table = EMPTY;
    w.env = true;
    expect(await open()).toBe(true);
  });

  it('a seen copy that ended does not keep its chat shut while `ps` keeps failing', async () => {
    const { w, open } = shakyPs();
    expect(await open()).toBe(false);
    w.table = null;
    expect(await open()).toBe(false);
    w.alive = false;
    expect(await open()).toBe(true);
  });

  it("a chat another server opened behind a look is not answered from that look, kept or in flight", async () => {
    const root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    let table = EMPTY;
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) return ''; const now = table; await wait(40); return now; };
    const o = { ...deps, runPs, transcriptOf: transcript(Date.now() - 60_000) };
    expect(await awaitTwinsGone(root, A, '', 0, { ...o, lookMs: 10 })).toBe(false); // gives up
    const theirsA = noteOwnChatStart(root, [A]);
    const theirsB = noteOwnChatStart(root, [B]);
    table = `${copyOf(A)}\n${copyOf(B).replace('777 1 777', '778 1 778')}`;
    expect(await awaitTwinsGone(root, B, '', 0, o)).toBe(false); // joins nothing older than B's start
    expect(await awaitTwinsGone(root, A, '', 0, o)).toBe(false); // nor the kept look
    theirsA();
    theirsB();
  });

  it('a look taken before a conversation was written, or that it never asked for, does not speak for it', async () => {
    let table = EMPTY;
    const runPs = async (args: readonly string[]) => { if (args.includes('-wwE')) return ''; const now = table; await wait(40); return now; };
    const old = transcript(Date.now() - 60_000);
    const first = awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, transcriptOf: old });
    await wait(5);
    table = copyOf(B); // an old server starts B behind the look in flight
    const joined = awaitTwinsGone(ROOT, B, '', 0, { ...deps, runPs, transcriptOf: () => null });
    expect(await first).toBe(true);
    expect(await joined).toBe(false);
    // Kept for A, which waited on it, but not once A was written since.
    table = copyOf(A);
    expect(await awaitTwinsGone(ROOT, A, '', 0, { ...deps, runPs, transcriptOf: transcript(Date.now() + 5) })).toBe(false);
  });

  it("another server's idle child, which has written nothing, is looked for", async () => {
    const root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    const { seen, runPs } = slowPs(0, copyOf(A));
    const ours = noteOwnChatStart(root, [A]);
    ours();
    const o = { ...deps, runPs, transcriptOf: transcript(Date.now() - 500) };
    expect(await awaitTwinsGone(root, A, '', 0, o)).toBe(true);
    expect(seen.reads).toBe(0);
    const theirs = noteOwnChatStart(root, [A]);
    ours(); // an earlier child's end never takes a later one's mark away
    expect(await awaitTwinsGone(root, A, '', 0, o)).toBe(false);
    expect(seen.reads).toBe(1);
    theirs();
  });

  it('a brand-new chat opens at once, also behind another chat\'s slow look; one a server has open is looked for', async () => {
    const root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    const { seen, runPs } = slowPs(60, copyOf(B).replace('--resume', '--session-id'));
    const o = { ...deps, runPs, transcriptOf: () => null, lookMs: 20 };
    const other = awaitTwinsGone(root, A, '', 0, o); // another chat's look is in flight
    expect(await awaitTwinsGone(root, '', B, 0, { ...o, newGoesAhead: true })).toBe(true);
    expect(seen.reads).toBe(1); // only the other chat's
    expect(await other).toBe(false);
    // A headless start does not take that way: its first turn may run elsewhere, unwritten yet.
    expect(await awaitTwinsGone(root, '', B, 0, { ...o, lookMs: 1_000 })).toBe(false);
    _resetTwinLooksForTests();
    const theirs = noteOwnChatStart(root, [B]);
    expect(await awaitTwinsGone(root, '', B, 0, { ...o, lookMs: 1_000, newGoesAhead: true })).toBe(false);
    theirs();
  });

  it('a mark a killed server left long ago is cleared', () => {
    const root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    noteOwnChatStart(root, [A]); // never ends: its server was killed
    const mark = join(root, 'state', '.agent-session-map', `${A}.open`);
    const old = Date.now() / 1000 - 31 * 24 * 3600;
    utimesSync(mark, old, old);
    noteOwnChatStart(root, [B])();
    expect(existsSync(mark)).toBe(false);
  });

  it('a `ps` that never exits is given up on at its deadline', async () => {
    await expect(withDeadline(() => new Promise(() => {}), 20)(['-a'], [0])).rejects.toThrow(/in time/);
  });
});

describe('a list on a loaded machine', () => {
  it('answers fresh while reads keep up, and with the last known value once they crawl', async () => {
    const list = lastKnown<number>(30);
    let n = 0;
    let ms = 0;
    const read = () => list.read('k', async () => { const v = ++n; await wait(ms); return v; });
    expect(await read()).toBe(1);
    expect(await read()).toBe(2);
    ms = 100;
    const t0 = Date.now();
    expect(await read()).toBe(2);
    expect(Date.now() - t0).toBeLessThan(90);
    await wait(120);
    ms = 0;
    expect(await read()).toBe(4); // the slow run (3) finished behind; this one is fresh again
  });

  it('never runs the same read twice at once, and a caller mid-run gets a run that began after it asked', async () => {
    const list = lastKnown<string>(1_000);
    let stored = 'old';
    let live = 0;
    let most = 0;
    let runs = 0;
    const read = () => list.read('k', async () => { runs += 1; live += 1; most = Math.max(most, live); const v = stored; await wait(20); live -= 1; return v; });
    const first = read();
    stored = 'new';
    const later = [read(), read(), read()];
    expect(await first).toBe('old');
    expect(await Promise.all(later)).toEqual(['new', 'new', 'new']);
    expect([runs, most]).toEqual([2, 1]);
  });

  it('a late run that lands with something new moves the change number once; the same value does not', async () => {
    const list = lastKnown<{ v: number }>(10);
    const at = (v: number, ms: number) => list.read('k', async () => { await wait(ms); return { v }; });
    await at(1, 0);
    const r0 = lateListRevision();
    expect(await at(2, 40)).toEqual({ v: 1 });
    await wait(60);
    expect(lateListRevision()).toBe(r0 + 1);
    expect(await at(2, 40)).toEqual({ v: 2 });
    await wait(60);
    expect(lateListRevision()).toBe(r0 + 1);
  });

  it('a read that decides something waits for the real value', async () => {
    const list = lastKnown<number>(10);
    await list.read('k', async () => 1);
    expect(await list.read('k', async () => { await wait(40); return 2; }, { fresh: true })).toBe(2);
  });

  it('an error in time is the caller\'s, a late one leaves the last value', async () => {
    const list = lastKnown<number>(20);
    await expect(list.read('k', async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    expect(await list.read('k', async () => 7)).toBe(7);
    expect(await list.read('k', async () => { await wait(40); throw new Error('late'); })).toBe(7);
    await wait(40);
    await expect(list.read('k', async () => { throw new Error('refused'); })).rejects.toThrow('refused');
  });
});

describe('the chat socket line', () => {
  const lines = () => readFileSync(join(dir, '.dreamcontext', 'logs', 'window-open.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const open = () => {
    _setOpenLogHomeForTests(dir);
    const socket = new EventEmitter() as unknown as Duplex & EventEmitter;
    watchChatSocket(socket, { phone: true, session: A, reattach: 'passive' });
    return socket;
  };

  it('a refused open names its status; one the client gave up on names none', () => {
    const refused = open();
    noteSocketRefused(refused, 403);
    refused.emit('close');
    open().emit('close');
    expect(lines()).toMatchObject([
      { event: 'chat_socket', session: '0557f4dc', phone: true, reattach: 'passive', opened: false, status: 403 },
      { opened: false, status: null },
    ]);
    expect(typeof lines()[0].load1).toBe('number');
  });

  it('an opened one says its close code, why the server cut it, and how long it lived, once', () => {
    const socket = open();
    const ws = new EventEmitter();
    noteChatSocketOpen(socket, ws as never);
    noteChatSocketCut(ws, 'no_pong');
    socket.emit('close');
    ws.emit('close', 1006, Buffer.from(''));
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ opened: true, code: 1006, why: 'no_pong' });
    expect(lines()[0].openMs).toBeGreaterThanOrEqual(0);
  });
});

describe('what the phone says while it cannot connect', () => {
  it('a Mac that answers is busy; one that does not, or not in time, is a lost link', async () => {
    expect(await macAnswers((async () => ({ ok: true })) as unknown as typeof fetch)).toBe(true);
    expect(await macAnswers((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBe(false);
    const hangs = ((_u: string, o: { signal: AbortSignal }) => new Promise((_r, fail) => { o.signal.addEventListener('abort', () => fail(new Error('aborted'))); })) as unknown as typeof fetch;
    expect(await macAnswers(hangs, 20)).toBe(false);
  });
});

describe("a member's chat whose idle process ended while it was open", () => {
  const at = { status: 'connecting', downMs: 5000, graceMs: 4000, saying: false, woke: false };
  it('is started once by itself, then offers Start; never while connected, healing or already starting', () => {
    expect(lostMirrorStep(at)).toBe('wake');
    expect(lostMirrorStep({ ...at, woke: true })).toBe('offer');
    expect(lostMirrorStep({ ...at, saying: true })).toBe('wait');
    expect(lostMirrorStep({ ...at, downMs: 1000 })).toBe('wait');
    expect(lostMirrorStep({ ...at, status: 'open' })).toBe('wait');
  });
  it("wakes that member, never the project's own Super", async () => {
    const asked: string[] = [];
    const api = { post: async <T,>(path: string): Promise<T> => { asked.push(path); return { state: 'live' } as T; } };
    expect(await wakeSuperOnMac(api, 'm:rota')).toBe('live');
    await wakeSuperOnMac(api);
    expect(asked).toEqual(['/agent/super-wake?superId=m%3Arota', '/agent/super-wake']);
  });
});
