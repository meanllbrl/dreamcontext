/**
 * The sleep score's git cost does not grow with the number of sleeps (end review r3,
 * score-cost-grows-with-history): the Stop hook and every dashboard read compute it, so the
 * git calls behind `reviewedEventSet` stay a constant plus one per diverged tip, never one per mark.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const calls: string[][] = [];
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  return {
    ...real,
    execFileSync: ((file: string, args: string[], opts: unknown) => {
      if (file === 'git') calls.push(args);
      return (real.execFileSync as (...a: unknown[]) => unknown)(file, args, opts);
    }) as typeof real.execFileSync,
  };
});

const { execFileSync } = await import('node:child_process');
const { reviewedEventSet } = await import('../../src/lib/auto-sleep.js');
const { foldRecords } = await import('../../src/lib/records-store.js');
type RecordEvent = import('../../src/lib/records-store.js').RecordEvent;

describe('reviewedEventSet git cost', () => {
  it('1,000 marks on a linear history: a fixed number of git calls, and every event still covered', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'w2s-cost-')));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }) as string;
      git('init', '-q');
      git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
      mkdirSync(join(root, 'core'));
      const events: RecordEvent[] = [];
      const shas: string[] = [];
      // 20 real commits, each adding one event; 1,000 marks spread over them (50 sleeps per commit).
      for (let i = 0; i < 20; i++) {
        events.push({ eid: `e${i}`, id: `r${i}`, ev: 'write', at: '2026-12-15T10:00:00Z', by: 'agent', kind: 'fact', text: `fact ${i}` } as RecordEvent);
        writeFileSync(join(root, 'core', 'records.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
        git('add', '-A'); git('commit', '-qm', `c${i}`);
        shas.push(git('rev-parse', 'HEAD').trim());
      }
      const marks: RecordEvent[] = [];
      for (let i = 0; i < 1000; i++) {
        const c = shas[Math.floor(i / 50)]!;
        marks.push({ eid: `m${i}`, id: 'review', ev: 'reviewed', at: '2026-12-15T11:00:00Z', by: 'sleep', commit: c, reviewedEids: [] } as unknown as RecordEvent);
      }
      const fold = foldRecords([...events, ...marks]);
      calls.length = 0;
      const set = reviewedEventSet(root, fold)!;
      for (const e of events) expect(set.has(e.eid)).toBe(true);
      // batch-check + merge-base + one tip read (rev-parse, cat-file, show): 5, whatever the mark count.
      expect(calls.length).toBeGreaterThanOrEqual(2); // the spy sees the calls (no vacuous pass)
      expect(calls.length).toBeLessThanOrEqual(5);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
