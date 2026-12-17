/**
 * A killed sleep's rerun never confirms a record twice (end review, rerun-double-confirm;
 * criterion 9). Every record write of one sleep cycle carries the cycle's source (the latest review
 * mark), so the rerun writing the same thing again from a new session is a no-op, and its confirm
 * of a record the first run confirmed is one the fold already counted. Temp brain, fake HOME.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMemoryWrite, type MemoryDoorCtx } from '../../src/cli/commands/memory.js';
import { loadFold, resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';
import { sleepCycleSource, cycleSourceOf } from '../../src/lib/auto-sleep.js';

let dir: string;
let root: string;
let home: string;
let turnN = 0;

function ctx(env: NodeJS.ProcessEnv): MemoryDoorCtx {
  turnN += 1;
  return { root, home, env, gate: null, turn: `u-${turnN}`, now: new Date(Date.UTC(2026, 11, 15, 10, turnN)) };
}

beforeEach(() => {
  resetRecordsMemo();
  turnN = 0;
  dir = mkdtempSync(join(tmpdir(), 'sleep-rerun-'));
  root = join(dir, '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  markMemoryV2(root);
  mkdirSync(home, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const FIRST = { CLAUDE_CODE_SESSION_ID: 'sleep-run-1', DREAMCONTEXT_AUTO_SLEEP: '1' };
const RERUN = { CLAUDE_CODE_SESSION_ID: 'sleep-run-2', DREAMCONTEXT_AUTO_SLEEP: '1' };

describe('the sleep cycle source', () => {
  it('a background sleep writes with the cycle source; a chat does not', () => {
    resetRecordsMemo();
    const fold = loadFold(root).fold;
    expect(sleepCycleSource(root, fold, FIRST)).toBe(cycleSourceOf(fold));
    expect(sleepCycleSource(root, fold, { CLAUDE_CODE_SESSION_ID: 'chat' })).toBeNull();
  });

  it('the session that opened the running sleep writes with it; a stale open run does not count', () => {
    const now = new Date().toISOString();
    writeFileSync(join(root, 'state', '.sleep-runs.jsonl'), `${JSON.stringify({ run: 'r1', session: 'main', account: null, trigger: 'manual', startedAt: now })}\n`);
    resetRecordsMemo();
    const fold = loadFold(root).fold;
    expect(sleepCycleSource(root, fold, { CLAUDE_CODE_SESSION_ID: 'main' })).toBe(cycleSourceOf(fold));
    expect(sleepCycleSource(root, fold, { CLAUDE_CODE_SESSION_ID: 'other' })).toBeNull();
    writeFileSync(join(root, 'state', '.sleep-runs.jsonl'), `${JSON.stringify({ run: 'r0', session: 'main', account: null, trigger: 'manual', startedAt: '2026-01-01T00:00:00Z' })}\n`);
    expect(sleepCycleSource(root, fold, { CLAUDE_CODE_SESSION_ID: 'main' })).toBeNull();
  });
});

describe('a rerun of a killed cycle', () => {
  it('writing the same fact again is a no-op', () => {
    const a = runMemoryWrite('The billing worker runs on Fly', { kind: 'fact' }, ctx(FIRST));
    expect(a.json.action).toBe('write');
    resetRecordsMemo();
    const b = runMemoryWrite('The billing worker runs on Fly', { kind: 'fact' }, ctx(RERUN));
    expect(b.json.action).toBe('noop');
    resetRecordsMemo();
    expect(loadFold(root).fold.records.get(String(a.json.id))?.confirms).toBe(0);
  });

  it('confirming a record the first run confirmed adds no second confirmation', () => {
    const r = writeRecord(root, { kind: 'fact', text: 'The queue is Redis', by: 'agent', session: 'chat-1' }, { home });
    resetRecordsMemo();
    runMemoryWrite('The queue is Redis', { kind: 'fact' }, ctx(FIRST));
    resetRecordsMemo();
    runMemoryWrite('The queue is Redis', { kind: 'fact' }, ctx(RERUN));
    resetRecordsMemo();
    expect(loadFold(root).fold.records.get(r.id)?.confirms).toBe(1);
  });

  it('a chat confirming the same record still counts (a different source)', () => {
    const r = writeRecord(root, { kind: 'fact', text: 'The queue is Redis', by: 'agent', session: 'chat-1' }, { home });
    resetRecordsMemo();
    runMemoryWrite('The queue is Redis', { kind: 'fact' }, ctx(FIRST));
    resetRecordsMemo();
    runMemoryWrite('The queue is Redis', { kind: 'fact' }, ctx({ CLAUDE_CODE_SESSION_ID: 'chat-2' }));
    resetRecordsMemo();
    expect(loadFold(root).fold.records.get(r.id)?.confirms).toBe(2);
  });
});
