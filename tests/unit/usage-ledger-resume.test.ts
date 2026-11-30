/**
 * Plan dev-json-bolme C6: a grown log is read from where the last scan stopped, and at every growth
 * step the resumed ledger equals a full scan of the same files made at the same moment (every total the
 * Stats screen reads and the set of counted keys).
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentLedger, ledgerRoots, scanLedger, takeScanBytesRead } from '../../src/lib/usage-ledger.js';
import { buildStats } from '../../src/lib/usage-report.js';

const NOW = Date.now();
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const U = (i: number, o = 10) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

function assistant(id: string, req: string, ts: string, usage: Record<string, unknown>, content: unknown[] = []) {
  return JSON.stringify({ type: 'assistant', timestamp: ts, requestId: req, cwd: '/work/alpha', message: { id, model: 'claude-opus-5-5', usage, content } });
}
const user = (uuid: string, ts: string, text: string) => JSON.stringify({ type: 'user', uuid, timestamp: ts, cwd: '/work/alpha', message: { role: 'user', content: text } });
const hook = (ts: string) => JSON.stringify({ type: 'attachment', timestamp: ts, attachment: { type: 'hook_success', hookEvent: 'UserPromptSubmit', command: 'dreamcontext hook user-prompt-submit', content: 'x'.repeat(400) } });
const compact = (ts: string) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: ts });
const toolResult = (ts: string) => JSON.stringify({ type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { usage: U(9999) } });
const bash = (cmd: string) => [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }];
const codexLines = (min: number, n: number) => [
  ...(n === 0 ? [
    JSON.stringify({ timestamp: at(min), type: 'session_meta', payload: { id: 'c1', cwd: '/w' } }),
    JSON.stringify({ timestamp: at(min), type: 'turn_context', payload: { model: 'gpt-x' } }),
  ] : []),
  JSON.stringify({ timestamp: at(min - 1), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100 + n, output_tokens: 10, total_tokens: 110 + n }, total_token_usage: { input_tokens: 100 * (n + 1), output_tokens: 10 * (n + 1), total_tokens: 110 * (n + 1) } } } }),
];

function decodeKeys(s: string): number[] {
  if (!s) return [];
  const b = Buffer.from(s, 'base64');
  const out: number[] = [];
  for (let i = 0; i + 8 <= b.length; i += 8) out.push(b.readDoubleLE(i));
  return out;
}

describe('usage ledger resume (C6)', () => {
  let home: string;
  let proj: string;
  const others: string[] = [];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-ledger-resume-'));
    proj = join(home, '.claude', 'projects', '-work-alpha');
    mkdirSync(proj, { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    takeScanBytesRead();
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    for (const o of others.splice(0)) rmSync(o, { recursive: true, force: true });
  });

  const add = (name: string, lines: string[]) => appendFileSync(join(proj, name), lines.join('\n') + '\n');
  const scan = (h = home) => scanLedger(h, ledgerRoots(h));
  const stats = (h: string) => {
    const out: Record<string, unknown> = {};
    for (const range of ['24h', '7d'] as const) out[range] = buildStats({ range, project: null, off: new Set(), now: NOW }, h);
    return JSON.parse(JSON.stringify(out).split(h).join('<HOME>'));
  };
  const keysOf = (h: string) => Object.values(currentLedger(h).files).flatMap((f) => decodeKeys(f.keys)).sort((a, b) => a - b);

  /** The same files, scanned whole by a process that never saw them (a fresh state for a fresh home). */
  async function fullScanOf(): Promise<string> {
    const twin = mkdtempSync(join(tmpdir(), 'dc-ledger-full-'));
    others.push(twin);
    for (const dir of ['.claude', '.codex']) {
      if (existsSync(join(home, dir))) cpSync(join(home, dir), join(twin, dir), { recursive: true, preserveTimestamps: true });
    }
    mkdirSync(join(twin, '.dreamcontext'), { recursive: true });
    await scan(twin);
    return twin;
  }

  async function expectSameAsFull(): Promise<void> {
    await scan();
    const twin = await fullScanOf();
    expect(stats(home)).toEqual(stats(twin));
    expect(keysOf(home)).toEqual(keysOf(twin));
  }

  it('equals a full scan at every growth step (tool results, compaction, sleep span across a step, forks, Codex)', async () => {
    const codexDir = join(home, '.codex', 'sessions');
    mkdirSync(codexDir, { recursive: true });
    const steps: Array<() => void> = [
      () => {
        add('s1.jsonl', [user('u1', at(90), 'hello there'), hook(at(90)), assistant('m1', 'r1', at(89), U(100))]);
        add('fork.jsonl', [user('u1', at(90), 'hello there'), assistant('m1', 'r1', at(89), U(100))]);
        appendFileSync(join(codexDir, 'rollout-1.jsonl'), codexLines(80, 0).join('\n') + '\n');
      },
      () => {
        add('s1.jsonl', [assistant('m2', 'r2', at(80), U(200)), assistant('m2', 'r2', at(80), U(200, 40)), toolResult(at(79))]);
        appendFileSync(join(codexDir, 'rollout-1.jsonl'), codexLines(70, 1).join('\n') + '\n');
      },
      () => {
        // A sleep opens in this step and closes in the next one.
        add('s1.jsonl', [assistant('m3', 'r3', at(60), U(300), bash('dreamcontext sleep start')), assistant('m4', 'r4', at(59), U(400))]);
        // The fork grows with a copied message and one of its own.
        add('fork.jsonl', [assistant('m2', 'r2', at(80), U(200)), user('u9', at(58), 'and now?'), assistant('f1', 'rf', at(57), U(7))]);
      },
      () => {
        add('s1.jsonl', [hook(at(50)), assistant('m5', 'r5', at(49), U(500), bash('dreamcontext sleep done --summary x')), compact(at(45)), assistant('m6', 'r6', at(44), U(600))]);
        add('fork.jsonl', [assistant('m5', 'r5', at(49), U(500))]);
        appendFileSync(join(codexDir, 'rollout-1.jsonl'), codexLines(40, 2).join('\n') + '\n');
      },
      () => {
        add('s1.jsonl', [user('u2', at(30), 'one more'), assistant('m7', 'r7', at(29), U(700))]);
      },
    ];
    let totalBytes = 0;
    // Distinct times, the original before its fork: a full scan orders files by mtime, and a tie would
    // let the two homes pick different owners for a copied message (a full scan's own tie, not C6).
    const order = [join(proj, 's1.jsonl'), join(proj, 'fork.jsonl'), join(codexDir, 'rollout-1.jsonl')];
    for (const [i, step] of steps.entries()) {
      step();
      order.forEach((p, k) => { if (existsSync(p)) { const t = (NOW - 3_600_000 + i * 60_000 + k * 1000) / 1000; utimesSync(p, t, t); } });
      takeScanBytesRead();
      await expectSameAsFull();
      const read = takeScanBytesRead();
      if (i === 0) totalBytes = read;
      else expect(read).toBeLessThan(totalBytes * (i + 2)); // the resumed home read only its tails, the twin read all
    }
  });

  it('reads only the new tail of a grown 30 MB log', async () => {
    const filler = JSON.stringify({ type: 'progress', data: 'p'.repeat(1000) });
    const lines = Array.from({ length: 30_000 }, () => filler);
    lines.push(assistant('m1', 'r1', at(20), U(100)));
    add('big.jsonl', lines);
    await scan();
    takeScanBytesRead();
    const tail = Array.from({ length: 19 }, () => filler);
    tail.push(assistant('m2', 'r2', at(10), U(50)));
    add('big.jsonl', tail);
    await scan();
    expect(takeScanBytesRead()).toBeLessThanOrEqual(64 * 1024);
    expect(stats(home)['7d'].totals.input).toBe(150);
  });

  it('a shorter file, an in-place rewrite and a file with no final newline are read whole', async () => {
    add('s1.jsonl', [assistant('m1', 'r1', at(30), U(100)), assistant('m2', 'r2', at(29), U(200))]);
    await expectSameAsFull();
    // Shorter: same inode, truncated and rewritten.
    writeFileSync(join(proj, 's1.jsonl'), assistant('m1', 'r1', at(30), U(100)) + '\n');
    await expectSameAsFull();
    // Same inode, longer, but the bytes before the old end changed.
    writeFileSync(join(proj, 's1.jsonl'), [assistant('mX', 'rX', at(30), U(111)), assistant('m2', 'r2', at(29), U(222)), assistant('m3', 'r3', at(28), U(3))].join('\n') + '\n');
    await expectSameAsFull();
    // No final newline: no cursor, the next scan reads it whole and still equals a full scan.
    appendFileSync(join(proj, 's1.jsonl'), assistant('m4', 'r4', at(27), U(4)));
    await expectSameAsFull();
    appendFileSync(join(proj, 's1.jsonl'), '\n' + assistant('m5', 'r5', at(26), U(5)) + '\n');
    await expectSameAsFull();
  });
});
