/**
 * Plan hafiza-sureci C2 (criterion 8): the server's recall worker client. A scripted stand-in
 * worker (tests/fixtures/recall-worker/fake-worker.mjs) speaks the real protocol; the last case
 * forks the REAL worker entry (bundled here with esbuild) under a parent that is then SIGKILLed.
 *
 * Named on purpose (plan build note): a hard-ceiling SIGKILL that lands while the worker holds the
 * embedding store's `cache.lock` leaves the lock to go stale after 60 s; meanwhile the server's
 * own task-filing dedup waits its 30 s and reads `unavailable`. The lock is a cross-process file
 * lock, so the server and the worker writing the same store stay safe.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { t3EsbuildPlugin } from '../../scripts/t3-aliases.mjs';
import {
  _resetRecallWorker,
  _setRecallWorkerTimings,
  callRecallWorker,
  recallWorkerIdleTick,
  recallWorkerState,
  RecallWorkerError,
  setRecallWorkerEntry,
  shutdownRecallWorker,
} from '../../src/server/recall-worker/client.js';

const FAKE = resolve(__dirname, '../fixtures/recall-worker/fake-worker.mjs');

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('condition not met in time'); await sleep(20); }
}
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try { await p; return 'ok'; } catch (e) { return (e as RecallWorkerError).code; }
};

beforeAll(() => { setRecallWorkerEntry(FAKE); });
afterEach(() => {
  _resetRecallWorker();
  delete process.env.DC_RECALL_IDLE_MS;
  delete process.env.DREAMCONTEXT_BUILD_ID;
  delete process.env.FAKE_BUILD_ID;
  delete process.env.FAKE_NO_READY;
  setRecallWorkerEntry(FAKE);
});
afterAll(() => { setRecallWorkerEntry(null); });

describe('recall worker lifecycle', () => {
  it('spawns lazily: no worker before the first call, one after', async () => {
    expect(recallWorkerState().pid).toBeNull();
    const r = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    expect(r.pid).toBe(recallWorkerState().pid);
    expect(alive(r.pid)).toBe(true);
  });

  it('shuts down only after the quiet window, never with a call or a long job in flight', async () => {
    // Spawned with the default window, so its own idle timer (min(60 s, window)) stays out of the way
    // and only the explicit ticks below decide.
    const { pid } = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    process.env.DC_RECALL_IDLE_MS = '50';
    // A short call in flight holds it.
    const slow = callRecallWorker('search', { do: 'slow', ms: 300 }, { deadlineMs: 5000 });
    await sleep(80);
    expect(recallWorkerIdleTick()).toBe(false);
    await slow;
    // A long job (index build, model download) holds it too.
    const long = callRecallWorker('indexBuild', { do: 'long', ms: 300, beat: 50 }, { deadlineMs: Number.POSITIVE_INFINITY, long: true });
    await sleep(80);
    expect(recallWorkerIdleTick()).toBe(false);
    await long;
    // Inside the window: no.
    process.env.DC_RECALL_IDLE_MS = '100000';
    expect(recallWorkerIdleTick()).toBe(false);
    process.env.DC_RECALL_IDLE_MS = '50';
    await sleep(80);
    expect(recallWorkerIdleTick()).toBe(true);
    await until(() => !alive(pid));
    expect(recallWorkerState().pid).toBeNull();
  });

  it('a shut-down worker takes no new call: the next call starts a new worker, and only it answers', async () => {
    const first = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    shutdownRecallWorker();
    const second = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    expect(second.pid).not.toBe(first.pid);
    await until(() => !alive(first.pid), 3000);
    // A shutdown is never a crash.
    expect(recallWorkerState().down).toBeNull();
  });

  it('an unexpected exit fails the calls in flight with worker_exited', async () => {
    await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 });
    const hung = callRecallWorker('search', { do: 'hang' }, { deadlineMs: 5000 });
    const crash = callRecallWorker('search', { do: 'crash' }, { deadlineMs: 5000 });
    expect(await codeOf(hung)).toBe('worker_exited');
    expect(await codeOf(crash)).toBe('worker_exited');
    expect(recallWorkerState().inFlight).toBe(0);
  });

  it('kills a worker past the hard ceiling', async () => {
    _setRecallWorkerTimings({ hardCapMs: 200 });
    const { pid } = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    expect(await codeOf(callRecallWorker('search', { do: 'hang' }, { deadlineMs: 5000 }))).toBe('worker_exited');
    await until(() => !alive(pid));
  });

  it('kills a long job silent past its limit, keeps one that reports progress', async () => {
    _setRecallWorkerTimings({ longSilenceMs: 300 });
    const ok = await callRecallWorker('indexBuild', { do: 'long', ms: 700, beat: 100 }, { deadlineMs: Number.POSITIVE_INFINITY, long: true }) as { pid: number };
    expect(alive(ok.pid)).toBe(true);
    expect(await codeOf(callRecallWorker('indexBuild', { do: 'hang' }, { deadlineMs: Number.POSITIVE_INFINITY, long: true }))).toBe('worker_exited');
  });

  it('a deadline lets the caller go without killing the worker; while it is overdue new calls fail fast', async () => {
    const { pid } = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    const t0 = Date.now();
    expect(await codeOf(callRecallWorker('search', { do: 'slow', ms: 600 }, { deadlineMs: 100 }))).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(400);
    expect(alive(pid)).toBe(true);
    // The overdue call still counts, so the worker is not idle, and a new short call is refused at once.
    expect(recallWorkerState().inFlight).toBe(1);
    const t1 = Date.now();
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(Date.now() - t1).toBeLessThan(50);
    // Once it answers, calls go through again, to the same worker.
    await until(() => recallWorkerState().inFlight === 0);
    const again = await callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    expect(again.pid).toBe(pid);
  });

  it('a cold worker past its first deadline is loading, not stuck: the next calls still reach it', async () => {
    // The first shortlist after a spawn loads models and corpus for longer than its deadline. Calls
    // behind it must wait for that load (each within its own deadline), not fail fast to the hook's
    // heavy in-process path.
    // Another op answered first (a board image loads only sharp) does not make the shortlist warm.
    await callRecallWorker('compressImage', { do: 'echo' }, { deadlineMs: 5000 });
    const t0 = Date.now();
    expect(await codeOf(callRecallWorker('shortlist', { do: 'slow', ms: 600 }, { deadlineMs: 100 }))).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(400);
    expect(recallWorkerState().inFlight).toBe(1);
    const pid = recallWorkerState().pid;
    const next = await callRecallWorker('shortlist', { do: 'echo' }, { deadlineMs: 5000 }) as { pid: number };
    expect(next.pid).toBe(pid);
    await until(() => recallWorkerState().inFlight === 0);
    // Once it has answered it is warm: an overdue call now means stuck, and new calls fail fast again.
    expect(await codeOf(callRecallWorker('shortlist', { do: 'slow', ms: 600 }, { deadlineMs: 50 }))).toBe('timeout');
    expect(await codeOf(callRecallWorker('shortlist', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
  });

  it('pauses after three unexpected exits in the window, then starts again', async () => {
    _setRecallWorkerTimings({ crashPauseMs: 400 });
    for (let i = 0; i < 3; i++) await codeOf(callRecallWorker('search', { do: 'crash' }, { deadlineMs: 5000 }));
    await until(() => recallWorkerState().down === 'crash_loop');
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(recallWorkerState().pid).toBeNull();
    await sleep(450);
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('ok');
    expect(recallWorkerState().down).toBeNull();
  });

  it('refuses a ready from another build, and that is not a crash', async () => {
    process.env.DREAMCONTEXT_BUILD_ID = 'build-a';
    process.env.FAKE_BUILD_ID = 'build-b';
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(recallWorkerState().down).toBe('version_mismatch');
    // Held down until a restart: no new worker is spawned.
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(recallWorkerState().pid).toBeNull();
    // A worker with NO build id is a mismatch too when the server has one.
    _resetRecallWorker();
    process.env.DREAMCONTEXT_BUILD_ID = 'build-a';
    delete process.env.FAKE_BUILD_ID;
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(recallWorkerState().down).toBe('version_mismatch');
    // The same build is taken.
    _resetRecallWorker();
    process.env.DREAMCONTEXT_BUILD_ID = 'build-a';
    process.env.FAKE_BUILD_ID = 'build-a';
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('ok');
  });

  it('a worker that never says ready is killed and its queued calls get worker_unavailable', async () => {
    _setRecallWorkerTimings({ readyMs: 200 });
    process.env.FAKE_NO_READY = '1';
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('worker_unavailable');
  });

  it('a missing worker file is entry_missing, and calls fail without a spawn', async () => {
    setRecallWorkerEntry('/nonexistent/recall-worker.js');
    expect(await codeOf(callRecallWorker('search', {}, { deadlineMs: 5000 }))).toBe('worker_unavailable');
    expect(recallWorkerState().down).toBe('entry_missing');
    setRecallWorkerEntry(FAKE);
    expect(await codeOf(callRecallWorker('search', { do: 'echo' }, { deadlineMs: 5000 }))).toBe('ok');
    expect(recallWorkerState().down).toBeNull();
  });

  it('the real worker answers unknown ops with unknown_op and exits when its parent is SIGKILLed', async () => {
    // Inside the repo (its ignored tmp/), so the bundle's external packages resolve from node_modules.
    const scratch = resolve(__dirname, '../../tmp');
    mkdirSync(scratch, { recursive: true });
    const out = mkdtempSync(join(scratch, 'recall-worker-'));
    try {
      const entry = join(out, 'recall-worker.mjs');
      await build({
        entryPoints: [resolve(__dirname, '../../src/server/recall-worker/main.ts')],
        bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: entry, logLevel: 'silent',
        define: { 'process.env.DREAMCONTEXT_BUILD_ID': '"test-build"' },
        plugins: [t3EsbuildPlugin],
      });
      // A parent that forks the worker, asks it an unknown op, prints the pid and the answer, then waits.
      const parent = join(out, 'parent.mjs');
      writeFileSync(parent, `import { fork } from 'node:child_process';
const w = fork(${JSON.stringify(entry)}, [], { execArgv: [], stdio: ['ignore','ignore','inherit','ipc'], serialization: 'advanced' });
w.on('message', (m) => {
  if (m.t === 'ready') w.send({ t: 'call', id: 1, op: 'nope', args: {} });
  if (m.t === 'result') console.log(JSON.stringify({ pid: w.pid, msg: m }));
});
setInterval(() => {}, 1000);
`);
      const p = spawn(process.execPath, [parent], { stdio: ['ignore', 'pipe', 'inherit'] });
      const line = await new Promise<string>((res, rej) => {
        let buf = '';
        p.stdout!.on('data', (d) => { buf += String(d); if (buf.includes('\n')) res(buf.split('\n')[0]); });
        setTimeout(() => rej(new Error('no answer from the real worker')), 15_000);
      });
      const got = JSON.parse(line) as { pid: number; msg: { ok: boolean; code: string } };
      expect(got.msg.ok).toBe(false);
      expect(got.msg.code).toBe('unknown_op');
      expect(alive(got.pid)).toBe(true);
      p.kill('SIGKILL');
      await until(() => !alive(got.pid), 5000);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 30_000);
});
