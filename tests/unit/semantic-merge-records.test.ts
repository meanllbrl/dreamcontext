/**
 * Team sync of the live record store (plan hafiza-yeni-yon D12, C4; criterion 12). `core/records.jsonl`
 * merges by git's built-in union driver (its `.gitattributes` line, written by the store), and when a
 * conflict still reaches the sync engine its `records-jsonl` class unions the events by `eid`, as
 * `mergeRulesStores` unions rule events. Line order is arbitrary: the fold reads the set.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyPath, mergeRecordsJsonl } from '../../src/lib/git-sync/semantic-merge.js';
import {
  foldRecords, loadFold, parseRecords, resetRecordsMemo, writeRecord, RECORDS_REL, type RecordEvent,
} from '../../src/lib/records-store.js';

const T = (m: number): string => new Date(Date.UTC(2026, 11, 15, 10, m)).toISOString();
const line = (e: RecordEvent): string => `${JSON.stringify(e)}\n`;
const w = (eid: string, id: string, text: string, at: string, extra: Partial<RecordEvent> = {}): RecordEvent =>
  ({ eid, id, ev: 'write', at, by: 'agent', kind: 'fact', text, ...extra });

describe('the records-jsonl class', () => {
  it('classifies the store with or without the _dream_context prefix', () => {
    expect(classifyPath(RECORDS_REL)).toBe('records-jsonl');
    expect(classifyPath(`_dream_context/${RECORDS_REL}`)).toBe('records-jsonl');
    expect(classifyPath('core/records.jsonl.bad')).toBe('other');
  });

  it('unions by eid: each side\'s new events kept once, shared ones once', () => {
    const base = line(w('e1', 'r-a', 'The bench runs at night', T(1)));
    const ours = base + line(w('e2', 'r-b', 'Sleep trigger: 100', T(2), { kind: 'value' }));
    const theirs = base + line(w('e3', 'r-c', 'Doc grades with Sonnet', T(3)));
    const { merged, dropped } = mergeRecordsJsonl(base, ours, theirs);
    expect(dropped).toBe(0);
    const ev = parseRecords(merged).events;
    expect(ev.map((e) => e.eid)).toEqual(['e1', 'e2', 'e3']);
    expect(merged.endsWith('\n')).toBe(true);
  });

  it('gives the same set whatever side or line order, and reads through conflict markers', () => {
    const a = line(w('e1', 'r-a', 'Sleep trigger: 60', T(1), { kind: 'value' }));
    const b = line(w('e2', 'r-b', 'Sleep trigger: 100', T(5), { kind: 'value', supersedes: 'r-a', because: 'fewer sleeps' }));
    const c = line({ eid: 'e3', id: 'r-b', ev: 'confirm', at: T(6), by: 'agent', source: 's1' });
    const one = mergeRecordsJsonl('', a + b, c + a).merged;
    const two = mergeRecordsJsonl('', c + a, b + a).merged;
    expect(one).toBe(two);
    const marked = `${a}<<<<<<< ours\n${b}=======\n${c}>>>>>>> theirs\n`;
    const three = mergeRecordsJsonl('', '', '', marked);
    expect(three.merged).toBe(one);
    expect(three.dropped).toBe(0);
  });

  it('leaves an unreadable line out and counts it', () => {
    const a = line(w('e1', 'r-a', 'The bench runs at night', T(1)));
    const r = mergeRecordsJsonl('', `${a}{not json\n`, a);
    expect(r.dropped).toBe(1);
    expect(parseRecords(r.merged).events).toHaveLength(1);
  });

  it('the same fact written on two clones folds to one live record on both', () => {
    const ours = line(w('e1', 'r-1', 'Sleep trigger: 100', T(1), { kind: 'value' }));
    const theirs = line(w('e2', 'r-2', 'Sleep trigger: 100', T(2), { kind: 'value' }));
    const f = foldRecords(parseRecords(mergeRecordsJsonl('', ours, theirs).merged).events);
    const live = [...f.records.values()].filter((r) => r.status === 'live');
    expect(live.map((r) => r.id)).toEqual(['r-2']);
    expect(f.pairs).toHaveLength(1);
  });
});

describe('a real git merge of two clones (union driver, no conflict)', () => {
  let dir: string;
  let home: string;
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });

  beforeEach(() => {
    resetRecordsMemo();
    dir = mkdtempSync(join(tmpdir(), 'records-merge-'));
    home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('concurrent writes to records.jsonl merge with 0 conflicts and both events survive', () => {
    const repo = join(dir, 'brain');
    mkdirSync(join(repo, 'core'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeRecord(repo, { kind: 'fact', text: 'The bench runs at night', by: 'agent', at: T(1) }, { home });
    expect(readFileSync(join(repo, 'core', '.gitattributes'), 'utf-8')).toContain('records.jsonl merge=union');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'mac-b');
    resetRecordsMemo();
    writeRecord(repo, { kind: 'fact', text: 'Doc grades with Sonnet', by: 'agent', at: T(3) }, { home });
    git(repo, 'commit', '-q', '-am', 'b');
    git(repo, 'checkout', '-q', 'main');
    resetRecordsMemo();
    writeRecord(repo, { kind: 'decision', text: 'Per-message e5 stays off', by: 'agent', at: T(2) }, { home });
    git(repo, 'commit', '-q', '-am', 'a');
    git(repo, 'merge', '-q', '--no-edit', 'mac-b');
    expect(git(repo, 'diff', '--name-only', '--diff-filter=U').trim()).toBe('');
    resetRecordsMemo();
    const texts = [...loadFold(repo).fold.records.values()].map((r) => r.text).sort();
    expect(texts).toEqual(['Doc grades with Sonnet', 'Per-message e5 stays off', 'The bench runs at night']);
  });
});
