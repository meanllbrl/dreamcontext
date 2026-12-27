/**
 * The judge's budget and its late answer (unit 3 of the slowness audit): past the budget the prompt
 * hook stops waiting, the judge goes on alone to its deadline, and the session's next hook (a
 * PreToolUse of the same turn, else the next prompt) delivers what it picked.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, runJudge, spawnJudgeWatchdog, type LateJudgeCall } from '../../src/lib/recall-judge.js';
import {
  JUDGE_BUDGET_ENV, JUDGE_BUDGET_MS, LATE_KEEP_MS, judgeBudgetMs, lateDir, takeLateRecall, writeLateRecall, type LateRecord,
} from '../../src/lib/recall-late.js';
import type { ShortlistDoc } from '../../src/lib/recall-judged.js';
import { markSessionRecall, sessionRecall } from '../../src/lib/hook-delivery.js';
import {
  UNJUDGED_OUTCOMES, isCompactPick, lateRecallForCall, lateRecallLabel, renderJudgedBlock, stillRelevantLate,
} from '../../src/cli/commands/hook.js';

const posix = process.platform !== 'win32';
let dir: string;
let home: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-late-'));
  home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Until the handed-off judge's whole answer is in its file: a fixed wait was too short on a busy machine. */
async function answered(call: LateJudgeCall): Promise<void> {
  const until = Date.now() + 9_000;
  while (Date.now() < until) {
    if (existsSync(call.out) && readFileSync(call.out, 'utf-8').endsWith('}\n')) return;
    await sleep(25);
  }
  throw new Error('the judge never answered');
}

/** A judge that answers `{"c0": 2, "c1": 1}` with a reason after `secs` seconds. */
function slowJudge(secs: number): string {
  const bin = join(dir, `judge-${secs}.sh`);
  writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\nsleep ${secs}\nprintf '%s\\n' '{"result":"c0: the flow\\n{\\"c0\\": 2, \\"c1\\": 1}","total_cost_usd":0.004,"is_error":false}'\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function doc(slug: string, type: ShortlistDoc['type'] = 'knowledge'): ShortlistDoc {
  return {
    type, path: `/x/${slug}.md`, relPath: `${type === 'task' ? 'state' : 'knowledge'}/${slug}.md`, slug, title: slug,
    description: `about ${slug}`, tags: [], bodyChars: 1200, section: { heading: 'Part', text: `${slug} passage` },
  };
}

const CANDS: [string, ShortlistDoc][] = [['knowledge/checkout-flow', doc('checkout-flow')], ['task/fix-webhook', doc('fix-webhook', 'task')], ['knowledge/other', doc('other')]];

async function lateCall(secs: number, handOffMs: number, deadlineMs = 10_000): Promise<LateJudgeCall> {
  const bin = slowJudge(secs);
  const now = Date.now();
  const r = await runJudge('p', now + deadlineMs, { commandFor: (p) => ({ file: bin, args: [], stdin: p }), cwd: dir, handOff: { at: now + handOffMs, dir } });
  expect(r.outcome).toBe('late');
  return r.late!;
}

function record(call: LateJudgeCall, promptId: string | null = 'p1'): Omit<LateRecord, 'v' | 'at'> {
  return { promptId, label: 'Haiku · local search', call, cands: CANDS };
}

describe('judge budget', () => {
  it('defaults to 20 s; the env overrides with whole ms inside [1 s, the 30 s deadline]', () => {
    expect(JUDGE_BUDGET_MS).toBe(20_000);
    expect(judgeBudgetMs({})).toBe(20_000);
    expect(judgeBudgetMs({ [JUDGE_BUDGET_ENV]: '3000' })).toBe(3000);
    for (const bad of ['500', '31000', 'abc', '3e3', '']) expect(judgeBudgetMs({ [JUDGE_BUDGET_ENV]: bad })).toBe(20_000);
  });

  it('a late judge prints the local result now (judge_late is an unjudged outcome)', () => {
    expect(UNJUDGED_OUTCOMES.has('judge_late')).toBe(true);
  });
});

describe.runIf(posix)('runJudge hand-off', () => {
  it('stops waiting at the hand-off, leaves the judge running, and its answer lands in the file', async () => {
    const t0 = Date.now();
    const late = await lateCall(1, 200);
    expect(Date.now() - t0).toBeLessThan(900);
    expect(existsSync(late.out)).toBe(true);
    await answered(late);
    const take = (await import('node:fs')).readFileSync(late.out, 'utf-8');
    expect(take).toContain('"result"');
  });

  it('an answer inside the budget is read as before and leaves no file behind', async () => {
    const bin = slowJudge(0);
    const now = Date.now();
    const r = await runJudge('p', now + 10_000, { commandFor: (p) => ({ file: bin, args: [], stdin: p }), cwd: dir, handOff: { at: now + 5_000, dir } });
    expect(r.outcome).toBe('answered');
    expect(r.text).toContain('"c0": 2');
    expect((await import('node:fs')).readdirSync(dir).filter((f) => f.startsWith('late-'))).toEqual([]);
  });

  it('the watchdog still kills a handed-off judge at its deadline', async () => {
    const late = await lateCall(30, 100, 1_200);
    expect(() => process.kill(late.pid, 0)).not.toThrow();
    await sleep(2_500);
    expect(() => process.kill(late.pid, 0)).toThrow();
  });

  it('decide reports judge_late with the files', async () => {
    const run: typeof runJudge = async () => ({ outcome: 'late', text: '', usd: 0, ms: 1, late: { pid: 1, out: 'o', err: 'e', deadlineAt: 0 } });
    const d = await decide('p', [{ key: 'k', relPath: 'k.md', title: 'k', description: '', section: { heading: '', text: '' } }], Date.now() + 30_000, { run });
    expect(d).toMatchObject({ outcome: 'judge_late', late: { out: 'o' } });
  });
});

describe.runIf(posix)('takeLateRecall', () => {
  it('pending while the judge runs, then ready once to exactly one taker, files removed', async () => {
    const call = await lateCall(1, 100);
    expect(writeLateRecall('s1', record(call), home)).toBe(true);
    expect(takeLateRecall('s1', { home }).status).toBe('pending');
    await answered(call);
    const got = takeLateRecall('s1', { home });
    expect(got.status).toBe('ready');
    if (got.status !== 'ready') return;
    // must first, then confident; the judge's reason kept; the third candidate not picked.
    expect(got.hits.map((h) => [h.key, h.level])).toEqual([['knowledge/checkout-flow', 2], ['task/fix-webhook', 1]]);
    expect(got.hits[0]!.reason).toBe('the flow');
    expect(got.shown).toEqual(CANDS.map(([k]) => k));
    expect(existsSync(call.out)).toBe(false);
    expect(takeLateRecall('s1', { home }).status).toBe('none');
  });

  it('a PreToolUse of another turn never takes it', async () => {
    const call = await lateCall(0.3, 50);
    await answered(call);
    writeLateRecall('s2', record(call, 'turn-a'), home);
    expect(takeLateRecall('s2', { home, promptId: 'turn-b' }).status).toBe('none');
    expect(takeLateRecall('s2', { home, promptId: 'turn-a' }).status).toBe('ready');
  });

  it('the next prompt drops a judge still running for the turn before (and stops it)', async () => {
    const call = await lateCall(30, 100, 20_000);
    writeLateRecall('s3', record(call), home);
    expect(takeLateRecall('s3', { home, dropPending: true }).status).toBe('none');
    await sleep(200);
    expect(() => process.kill(call.pid, 0)).toThrow();
    expect(existsSync(join(lateDir(home), 's3.json'))).toBe(false);
  });

  it('a judge gone without an answer is dropped', async () => {
    writeLateRecall('s4', record({ pid: 999_999, out: join(dir, 'none.out'), err: join(dir, 'none.err'), deadlineAt: Date.now() + 20_000 }), home);
    expect(takeLateRecall('s4', { home }).status).toBe('none');
    expect(existsSync(join(lateDir(home), 's4.json'))).toBe(false);
  });

  // Edge-case review r1 (stale-pid-signal): a pid read back from disk past its judge's deadline may be
  // another process's by now; it is never signalled, by a take or by the record that replaces it.
  it('a recorded pid past its deadline is never signalled (take and replace)', async () => {
    const other = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
    try {
      const pid = other.pid!;
      const stale = { pid, out: join(dir, 'gone.out'), err: join(dir, 'gone.err'), deadlineAt: Date.now() - 1_000 };
      writeLateRecall('s5', record(stale), home);
      expect(takeLateRecall('s5', { home, dropPending: true }).status).toBe('none');
      writeLateRecall('s6', record(stale), home);
      writeLateRecall('s6', record({ ...stale, out: join(dir, 'next.out') }), home);
      await sleep(150);
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('records nobody took are swept after LATE_KEEP_MS, with their answer files, never signalled', () => {
    const out = join(dir, 'old.out');
    writeFileSync(out, '');
    writeLateRecall('old', record({ pid: 999_998, out, err: join(dir, 'old.err'), deadlineAt: 0 }), home);
    const old = (Date.now() - LATE_KEEP_MS - 60_000) / 1000;
    utimesSync(join(lateDir(home), 'old.json'), old, old);
    writeLateRecall('new', record({ pid: 999_997, out: join(dir, 'n.out'), err: join(dir, 'n.err'), deadlineAt: 0 }), home);
    expect(existsSync(join(lateDir(home), 'old.json'))).toBe(false);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(lateDir(home), 'new.json'))).toBe(true);
  });
});

describe.runIf(posix)('the watchdog', () => {
  it('leaves an answered or already-taken judge alone (its pid may be another process by then), kills one with no answer', async () => {
    const answered = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
    const silent = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
    try {
      const outA = join(dir, 'a.out');
      writeFileSync(outA, '{"result":"{}","is_error":false}\n');
      spawnJudgeWatchdog(answered.pid!, 300, outA);
      const outS = join(dir, 'silent.out');
      writeFileSync(outS, '');
      spawnJudgeWatchdog(silent.pid!, 300, outS);
      // A call whose files a hook already dropped (taken, or stopped by that hook) is never signalled.
      const taken = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
      spawnJudgeWatchdog(taken.pid!, 300, join(dir, 'taken.out'));
      setTimeout(() => taken.kill('SIGKILL'), 2_000);
      await sleep(1_200);
      expect(() => process.kill(answered.pid!, 0)).not.toThrow();
      expect(() => process.kill(silent.pid!, 0)).toThrow();
      expect(() => process.kill(taken.pid!, 0)).not.toThrow();
    } finally {
      answered.kill('SIGKILL');
      silent.kill('SIGKILL');
    }
  });
});

describe.runIf(posix)('delivery', () => {
  it('a main-agent tool call of the turn carries the late block and marks the files in context', async () => {
    const call = await lateCall(0.3, 50);
    await answered(call);
    writeLateRecall('s5', record(call, 'p9'), home);
    expect(lateRecallForCall({ session_id: 's5', prompt_id: 'p9', agent_id: 'a1' }, home)).toBeNull();
    const text = lateRecallForCall({ session_id: 's5', prompt_id: 'p9' }, home)!;
    expect(text).toContain('late answer to this message');
    expect(text).toContain('knowledge/checkout-flow.md');
    expect(text).toContain('Why: the flow');
    expect([...sessionRecall('s5', home).inContext].sort()).toEqual(['knowledge/checkout-flow', 'task/fix-webhook']);
    expect(sessionRecall('s5', home).passedOver.has('knowledge/other')).toBe(true);
  });

  it('a pick already in context is not delivered again', async () => {
    const call = await lateCall(0.3, 50);
    await answered(call);
    writeLateRecall('s6', record(call, null), home);
    markSessionRecall('s6', ['knowledge/checkout-flow', 'task/fix-webhook'], [], home);
    expect(lateRecallForCall({ session_id: 's6' }, home)).toBeNull();
  });

  it('the next prompt keeps only picks still among its candidates, not its own picks, not in context', () => {
    const hits = CANDS.slice(0, 2).map(([key, d]) => ({ key, doc: d, level: 2 as const, reason: '', section: d.section }));
    expect(stillRelevantLate(hits, ['knowledge/checkout-flow', 'task/fix-webhook'], ['task/fix-webhook'], new Set()).map((h) => h.key)).toEqual(['knowledge/checkout-flow']);
    expect(stillRelevantLate(hits, ['knowledge/other'], [], new Set())).toEqual([]);
    expect(stillRelevantLate(hits, ['knowledge/checkout-flow'], [], new Set(['knowledge/checkout-flow']))).toEqual([]);
    expect(lateRecallLabel('Haiku', 'next')).toContain('previous message');
  });
});

describe('a task rated confident is named, not briefed', () => {
  it('prints the path line only; a must task and other kinds keep why and passage', () => {
    const d = (slug: string, type: ShortlistDoc['type']) => doc(slug, type);
    const hits = [
      { key: 'task/a', doc: d('a', 'task'), level: 1 as const, reason: 'task why', section: { heading: 'H', text: 'task passage' } },
      { key: 'task/b', doc: d('b', 'task'), level: 2 as const, reason: 'must why', section: { heading: 'H', text: 'must passage' } },
      { key: 'knowledge/c', doc: d('c', 'knowledge'), level: 1 as const, reason: 'know why', section: { heading: 'H', text: 'know passage' } },
    ];
    const out = renderJudgedBlock(hits, 'Haiku').join('\n');
    expect(out).toContain('[task] state/a.md');
    expect(out).not.toContain('task why');
    expect(out).not.toContain('task passage');
    expect(out).toContain('must why');
    expect(out).toContain('know why');
    expect(isCompactPick(hits[0]!)).toBe(true);
    expect(isCompactPick(hits[1]!)).toBe(false);
  });
});
