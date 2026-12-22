/**
 * The sleep score (plan hafiza-yeni-yon D8, C7; criteria 9, 13): unreviewed work since the synced
 * review mark, behind `shouldStartAutoSleep`'s call shape. Pure parts first, then the review mark
 * `sleep done` writes, then the decision. Every weight is a named constant.
 */
import { describe, it, expect } from 'vitest';
import {
  sleepScore, sleepBands, unreviewedEvents, reviewMarkEvent, markedReviewedEids,
  previousCoordinator, macsThatSleptToday, shouldStartAutoSleep,
  sessionCounts, brainDiffLinesSince, reviewedEventSet, cycleSourceOf, reviewSignals,
  SCORE_W_SESSION_NO_WRITE, SCORE_W_SESSION_WROTE, SCORE_W_OWNER_WORDS_LINE, SCORE_W_BRAIN_DIFF_KLINES,
  SCORE_W_DUE_CHECK, type SleepCheck,
} from '../../src/lib/auto-sleep.js';
import { foldRecords, type RecordEvent } from '../../src/lib/records-store.js';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SLEEP_THRESHOLDS, type SleepState, type SessionRecord } from '../../src/lib/sleep-consolidation.js';
import { DEFAULT_SLEEP_TRIGGER, SLEEP_BAND_SHARES } from '../../src/lib/setup-config.js';

function state(over: Partial<SleepState> = {}): SleepState {
  return {
    debt: 0, last_sleep: null, last_sleep_summary: null, sleep_started_at: null,
    last_consolidated_at: null, sessions_since_last_sleep: 0, sessions: [], bookmarks: [],
    triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: [],
    recall_mode: 'haiku', consolidation_depth: null, pendingMigrationNotices: [],
    cycle_tasks_filed: [], ...over,
  } as SleepState;
}

function session(id: string, score: number | null): SessionRecord {
  return {
    session_id: id, transcript_path: null, stopped_at: '2026-12-15T10:00:00Z', last_assistant_message: null,
    change_count: null, tool_count: null, score, task_slugs: [],
  } as SessionRecord;
}

let n = 0;
function ev(over: Partial<RecordEvent>): RecordEvent {
  n += 1;
  return { eid: `e${String(n).padStart(4, '0')}`, id: `r-${n}`, ev: 'write', at: '2026-12-15T10:00:00Z', by: 'agent', kind: 'fact', text: `fact ${n}`, ...over } as RecordEvent;
}

const NOW = new Date('2026-12-15T12:00:00Z');
const EMPTY = foldRecords([]);

describe('sleepScore (D8): each part, each weight', () => {
  it('the weights are the bench-tuned ones (eval/memory-bench/d8-weights.json)', () => {
    const bench = JSON.parse(readFileSync(fileURLToPath(new URL('../../eval/memory-bench/d8-weights.json', import.meta.url)), 'utf-8'));
    expect(bench.trigger).toBe(100);
    expect(SCORE_W_SESSION_NO_WRITE).toBe(bench.weights.sessionNoWrite);
    expect(SCORE_W_SESSION_WROTE).toBe(bench.weights.sessionWithWrite);
    expect(SCORE_W_OWNER_WORDS_LINE).toBe(bench.weights.ownerWordsLine);
    expect(SCORE_W_BRAIN_DIFF_KLINES).toBe(bench.weights.brainDiffKLines);
    expect(SCORE_W_DUE_CHECK).toBe(bench.weights.dueCheck);
  });

  it('is zero for a brain with nothing new', () => {
    expect(sleepScore(state(), EMPTY, [], NOW)).toEqual({ score: 0, parts: { sessions: 0, brainDiff: 0, ownerWords: 0, checks: 0 } });
  });

  it('counts sessions, not their old 0-10 debt', () => {
    const s = sleepScore(state({ sessions: [session('a', 9), session('b', 1), session('c', null)] }), EMPTY, [], NOW);
    expect(s.parts.sessions).toBe(Math.round(3 * SCORE_W_SESSION_NO_WRITE));
  });

  it('a session that wrote a live record counts at the lower weight; sleep\'s own writes do not count as the session\'s', () => {
    const fold = foldRecords([ev({ session: 'a' }), ev({ session: 'b', by: 'sleep' })]);
    expect(sessionCounts(state({ sessions: [session('a', 6), session('b', 6)] }), fold)).toEqual({ noWrite: 1, wrote: 1 });
    const s = sleepScore(state({ sessions: [session('a', 6), session('b', 6)] }), fold, [], NOW);
    expect(s.parts.sessions).toBe(Math.round(SCORE_W_SESSION_WROTE + SCORE_W_SESSION_NO_WRITE));
  });

  it('a spawned session carries nothing', () => {
    const spawned = { ...session('s', 5), spawn: { by: 'develop' } } as unknown as SessionRecord;
    expect(sleepScore(state({ sessions: [spawned] }), EMPTY, [], NOW).score).toBe(0);
  });

  it('a second Mac skips the events the first Mac\'s review mark covers (criterion 12)', () => {
    const fold = foldRecords([ev({}), ev({})]);
    const reviewed = new Set(fold.events.map((e) => e.eid));
    expect(unreviewedEvents(fold, state(), reviewed)).toEqual([]);
  });

  it('with no review mark, events after this Mac\'s last sleep are unreviewed', () => {
    const fold = foldRecords([ev({ at: '2026-12-14T10:00:00Z' }), ev({ at: '2026-12-15T11:00:00Z' })]);
    const st = state({ last_consolidated_at: '2026-12-15T00:00:00Z' });
    expect(unreviewedEvents(fold, st).map((e) => e.at)).toEqual(['2026-12-15T11:00:00Z']);
  });

  it('weighs brain-diff lines per thousand and owner-words lines each', () => {
    const s = sleepScore(state(), EMPTY, [], NOW, { brainDiffLines: 2000, ownerWords: 50 });
    expect(s.parts.brainDiff).toBe(Math.round(2 * SCORE_W_BRAIN_DIFF_KLINES));
    expect(s.parts.ownerWords).toBe(Math.round(50 * SCORE_W_OWNER_WORDS_LINE));
  });

  it('counts due periodic checks; an every-sleep item never calls a sleep by itself', () => {
    const checks: SleepCheck[] = [
      { id: 'check:a', text: 'a', every: '1d', lastCheckedAt: '2026-12-10T00:00:00Z', source: 'record' },
      { id: 'check:b', text: 'b', every: '1d', lastCheckedAt: '2026-12-15T11:00:00Z', source: 'record' },
      { id: 'check:c', text: 'c', every: 'each', source: 'record' },
    ];
    expect(sleepScore(state(), EMPTY, checks, NOW).parts.checks).toBe(SCORE_W_DUE_CHECK);
  });

  it('the score is the exact sum, rounded once', () => {
    const s = sleepScore(state({ sessions: [session('a', 3)] }), EMPTY, [], NOW, { brainDiffLines: 1500, ownerWords: 2 });
    expect(s.score).toBe(Math.round(SCORE_W_SESSION_NO_WRITE + 1.5 * SCORE_W_BRAIN_DIFF_KLINES + 2 * SCORE_W_OWNER_WORDS_LINE));
  });

  it('31 sessions with no write reach the default trigger on their own', () => {
    const many = Array.from({ length: 31 }, (_, i) => session(`s${i}`, 3));
    expect(sleepScore(state({ sessions: many }), EMPTY, [], NOW).score).toBeGreaterThanOrEqual(100);
  });
});

describe('brainDiffLinesSince (D8): lines not in the reviewed commit tree', () => {
  it('counts added and deleted lines of the memory folders, plus new untracked files, and nothing outside them', () => {
    const root = mkdtempSync(join(tmpdir(), 'w2s-diff-'));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      git('init', '-q');
      git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
      mkdirSync(join(root, 'knowledge')); mkdirSync(join(root, 'tmp'));
      writeFileSync(join(root, 'knowledge', 'a.md'), 'one\ntwo\n');
      git('add', '-A'); git('commit', '-qm', 'base');
      const commit = git('rev-parse', 'HEAD').trim();
      writeFileSync(join(root, 'knowledge', 'a.md'), 'one\nTWO\nthree\n'); // 2 added, 1 deleted
      writeFileSync(join(root, 'knowledge', 'b.md'), 'x\ny\n'); // untracked, 2 lines
      writeFileSync(join(root, 'tmp', 'scratch.md'), 'not memory\n');
      expect(brainDiffLinesSince(root, commit)).toBe(5);
      expect(brainDiffLinesSince(root, 'not-a-commit')).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('a backup (*.bak) counts nothing, dropped or added; a sleep\'s own output counts once, not at the next score', () => {
    const root = mkdtempSync(join(tmpdir(), 'w2s-diff-'));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      git('init', '-q');
      git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
      mkdirSync(join(root, 'core'));
      writeFileSync(join(root, 'core', 'RULES.json.bak'), 'x\n'.repeat(3000));
      writeFileSync(join(root, 'core', 'records.jsonl'), '{"a":1}\n');
      git('add', '-A'); git('commit', '-qm', 'base');
      const commit = git('rev-parse', 'HEAD').trim();
      rmSync(join(root, 'core', 'RULES.json.bak')); // a migration drops the backup
      writeFileSync(join(root, 'core', 'people.json.bak'), 'y\n'.repeat(50)); // a new untracked backup
      expect(brainDiffLinesSince(root, commit)).toBe(0);

      // The sleep writes its output (4 lines), then closes: the mark keeps that as its base.
      writeFileSync(join(root, 'core', 'CHANGELOG.json'), 'a\nb\nc\nd\n');
      const base = brainDiffLinesSince(root, commit);
      expect(base).toBe(4);
      const mark = reviewMarkEvent({ fold: EMPTY, commit, at: NOW.toISOString(), epoch: null, eid: 'm', atCommit: null, diffBase: base }) as RecordEvent;
      const fold = foldRecords([mark]);
      expect(fold.reviewed?.diffBase).toBe(4);
      git('add', '-A'); git('commit', '-qm', 'sleep output'); // committing it changes nothing
      expect(reviewSignals(root, fold, state()).brainDiffLines).toBe(0);
      writeFileSync(join(root, 'core', 'notes.md'), 'new\nwork\n'); // a later chat's 2 lines
      expect(reviewSignals(root, fold, state()).brainDiffLines).toBe(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('bands and trigger (D20)', () => {
  it('the default trigger is 100 and the bands are 40%, 67% and 100% of it', () => {
    expect(DEFAULT_SLEEP_TRIGGER).toBe(100);
    const b = sleepBands(100);
    expect(b).toMatchObject({ drowsy: 40, sleepy: 67, mustSleep: 100, cooldownOverride: 200 });
    expect(SLEEP_BAND_SHARES).toEqual({ drowsy: 0.4, sleepy: 0.67 });
    expect(sleepBands(50)).toMatchObject({ drowsy: 20, sleepy: 34, mustSleep: 50 });
  });
});

describe('the review mark sleep done writes (D8)', () => {
  it('names the commit, the events up to the cycle start the commit does not hold, and the cycle\'s own writes', () => {
    const inCommit = ev({ at: '2026-12-15T09:00:00Z' });
    const local = ev({ at: '2026-12-15T10:30:00Z' });
    const otherChat = ev({ at: '2026-12-15T11:30:00Z' }); // another chat while the sleep ran: not seen
    const coordinatorWrite = ev({ at: '2026-12-15T11:50:00Z', source: cycleSourceOf(foldRecords([])) });
    const later = ev({ at: '2026-12-15T13:00:00Z', by: 'sleep' }); // after the close
    const fold = foldRecords([inCommit, local, otherChat, coordinatorWrite, later]);
    const mark = reviewMarkEvent({
      fold, commit: 'abc123', at: NOW.toISOString(), epoch: '2026-12-15T11:00:00Z', eid: 'mark-1',
      atCommit: new Set([inCommit.eid]), coordinator: { sha: 's1', model: 'claude-opus-5', mac: 'Studio' },
    });
    expect(mark).toMatchObject({ ev: 'reviewed', id: 'review', commit: 'abc123', by: 'sleep' });
    expect(mark.reviewedEids).toEqual([local.eid, coordinatorWrite.eid]);

    const after = foldRecords([...fold.events, mark as RecordEvent]);
    expect(after.reviewed?.commit).toBe('abc123');
    expect([...markedReviewedEids(after)]).toEqual([local.eid, coordinatorWrite.eid]);
    expect(previousCoordinator(after)).toMatchObject({ sha: 's1', model: 'claude-opus-5' });
    expect(macsThatSleptToday(after, NOW)).toEqual(['Studio']);
  });

  it('with the packet\'s list, exactly the listed events (plus own writes) are marked', () => {
    const a = ev({ at: '2026-12-15T09:00:00Z' });
    const b = ev({ at: '2026-12-15T09:10:00Z' }); // beyond the packet cap: not listed
    const own = ev({ at: '2026-12-15T11:40:00Z', by: 'sleep' });
    const fold = foldRecords([a, b, own]);
    const mark = reviewMarkEvent({ fold, commit: 'none', at: NOW.toISOString(), epoch: '2026-12-15T11:00:00Z', eid: 'm', atCommit: null, shown: new Set([a.eid]) });
    expect(mark.reviewedEids).toEqual([a.eid, own.eid]);
  });
});

describe('reviewedEventSet: every mark counts, not only the latest (C4)', () => {
  it('a later mark from another Mac does not undo what an earlier one listed', () => {
    const e1 = ev({}); const e2 = ev({}); const e3 = ev({});
    const markA = { ...ev({ at: '2026-12-15T11:00:00Z', by: 'sleep' }), id: 'review', ev: 'reviewed', commit: 'none', reviewedEids: [e1.eid], coordinator: { mac: 'A' } } as unknown as RecordEvent;
    const markB = { ...ev({ at: '2026-12-15T11:30:00Z', by: 'sleep' }), id: 'review', ev: 'reviewed', commit: 'none', reviewedEids: [e2.eid], coordinator: { mac: 'B' } } as unknown as RecordEvent;
    const set = reviewedEventSet('/nonexistent/_dream_context', foldRecords([e1, e2, e3, markA, markB]))!;
    expect(set.has(e1.eid)).toBe(true);
    expect(set.has(e2.eid)).toBe(true);
    expect(set.has(e3.eid)).toBe(false);
  });

  it('the events in Mac A\'s commit stay covered after Mac B (which never pulled it) marks later', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'w2s-marks-'))); // git names the real path (macOS /private/var)
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      git('init', '-q');
      git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
      mkdirSync(join(root, 'core'));
      writeFileSync(join(root, 'core', 'records.jsonl'), '');
      git('add', '-A'); git('commit', '-qm', 'base');
      const cB = git('rev-parse', 'HEAD').trim(); // B's view: without E
      const e = ev({ at: '2026-12-15T10:00:00Z' });
      writeFileSync(join(root, 'core', 'records.jsonl'), `${JSON.stringify(e)}\n`);
      git('add', '-A'); git('commit', '-qm', 'A has E');
      const cA = git('rev-parse', 'HEAD').trim();
      const markA = { ...ev({ at: '2026-12-15T11:00:00Z', by: 'sleep' }), id: 'review', ev: 'reviewed', commit: cA, reviewedEids: [], coordinator: { mac: 'A' } } as unknown as RecordEvent;
      const markB = { ...ev({ at: '2026-12-15T11:30:00Z', by: 'sleep' }), id: 'review', ev: 'reviewed', commit: cB, reviewedEids: [], coordinator: { mac: 'B' } } as unknown as RecordEvent;
      const fold = foldRecords([e, markA, markB]);
      expect(fold.reviewed?.commit).toBe(cB);
      expect(reviewedEventSet(root, fold)!.has(e.eid)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('diverged Macs with the SAME name, and a later mark carrying the other Mac\'s commit: every tip counts (r2)', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'w2s-tips-')));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      git('init', '-q');
      git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
      mkdirSync(join(root, 'core'));
      writeFileSync(join(root, 'core', 'records.jsonl'), '');
      git('add', '-A'); git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD').trim();
      const eA = ev({ at: '2026-12-15T10:00:00Z' });
      writeFileSync(join(root, 'core', 'records.jsonl'), `${JSON.stringify(eA)}\n`);
      git('add', '-A'); git('commit', '-qm', 'Mac A has eA');
      const cA = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', base);
      const eB = ev({ at: '2026-12-15T10:05:00Z' });
      writeFileSync(join(root, 'core', 'records.jsonl'), `${JSON.stringify(eB)}\n`);
      git('add', '-A'); git('commit', '-qm', 'Mac B has eB, never pulled cA');
      const cB = git('rev-parse', 'HEAD').trim();
      const mark = (at: string, commit: string) => ({ ...ev({ at, by: 'sleep' }), id: 'review', ev: 'reviewed', commit, reviewedEids: [], coordinator: { mac: 'MacBook-Pro' } } as unknown as RecordEvent);
      // A sleeps on cA, B (same name) on cB, then A's capped sleep keeps the latest mark's commit, cB.
      const fold = foldRecords([eA, eB, mark('2026-12-15T11:00:00Z', cA), mark('2026-12-15T11:30:00Z', cB), mark('2026-12-15T12:00:00Z', cB)]);
      const set = reviewedEventSet(root, fold)!;
      expect(set.has(eA.eid)).toBe(true);
      expect(set.has(eB.eid)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('no mark yet: null (the score falls back to this Mac\'s last sleep)', () => {
    expect(reviewedEventSet('/nonexistent/_dream_context', foldRecords([ev({})]))).toBeNull();
  });
});

describe('shouldStartAutoSleep reads the score (C7)', () => {
  const decide = (score: number, local: Parameters<typeof shouldStartAutoSleep>[0]['local'] = null) =>
    shouldStartAutoSleep({ contextRoot: '/nonexistent/_dream_context', state: state(), local, thresholds: DEFAULT_SLEEP_THRESHOLDS, nowMs: NOW.getTime(), score });

  it('starts at the default trigger with no setting at all (on by default)', () => {
    expect(decide(99)).toMatchObject({ start: false, reason: 'below-trigger', score: 99 });
    expect(decide(100)).toMatchObject({ start: true, reason: 'start', score: 100 });
  });

  it('honours a number trigger', () => {
    expect(decide(60, { autoSleep: { enabled: true, trigger: 60 } }).start).toBe(true);
    expect(decide(59, { autoSleep: { enabled: true, trigger: 60 } }).start).toBe(false);
  });
});
