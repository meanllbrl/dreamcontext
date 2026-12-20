import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSleepPacket, renderSleepPacket } from '../../src/lib/sleep-packet.js';
import { buildHistoryEntry, historyBoundary, packetBoundary, type SleepHistoryEntry, type SleepState } from '../../src/lib/sleep-consolidation.js';
import { appendOwnerTurn, newOwnerTurnId } from '../../src/lib/owner-words.js';
import { ensureMeFile } from '../../src/lib/rules-store.js';
import { renderSuperHandoffEntry, renderSuperHandoffFile } from '../../src/lib/super/handoff-file.js';
import { DEFAULT_STATUSES } from '../../src/lib/task-status.js';

/**
 * Owner rule: memory never regresses. The packet is built at `sleep start`, but the old boundary
 * (`last_consolidated_at`) was stamped at `sleep done`: whatever was written while a cycle ran
 * (a commit, his words, a session turn, a Super handoff) reached no packet. Every section now
 * reads from the last cycle's START.
 */

const BEFORE = '2026-12-08T07:00:00.000Z'; // before the last cycle: already consolidated
const WORDS_BEFORE = '2026-11-20T07:00:00.000Z'; // older than the 7-day uncited-turn window
const EPOCH = '2026-12-08T08:00:00.000Z'; // last cycle's sleep start
const DURING = '2026-12-08T08:10:00.000Z'; // written while it ran
const DONE = '2026-12-08T08:26:00.000Z'; // last cycle's sleep done

let tmp: string;
let home: string;
let project: string;
let ctx: string;
let repo: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-packet-boundary-')));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  ctx = join(project, '_dream_context');
  repo = join(tmp, 'code');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'state', '.super'), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  ensureMeFile(home, 'gardener@example.com');
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

function commit(message: string, at: string): void {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_AUTHOR_NAME: 'G', GIT_AUTHOR_EMAIL: 'g@x', GIT_COMMITTER_NAME: 'G', GIT_COMMITTER_EMAIL: 'g@x' };
  writeFileSync(join(repo, `${message}.txt`), message);
  execFileSync('git', ['add', '.'], { cwd: repo, env });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: repo, env });
}

function fixture(): { state: SleepState; history: SleepHistoryEntry[] } {
  execFileSync('git', ['init', '-q'], { cwd: repo });
  commit('commit-before', BEFORE);
  commit('commit-during', DURING);
  // words-before is older than the owner-words block's 7-day window: uncited turns inside that window stay in the packet on purpose.
  for (const [own, at] of [['words-before', WORDS_BEFORE], ['words-during', DURING]] as const) {
    appendOwnerTurn({ at, turn: newOwnerTurnId(), vault: project, surface: 'chat', via: 'telegram', keys: ['k'], session: 's1', own }, { home });
  }
  const entry = (at: string, tag: string) => renderSuperHandoffEntry(at, { done: `done ${tag} with evidence here`, next: `next ${tag} step to take now`, decisions: `decision-${tag}`, learned: 'none', style: 'none', files: 'none' });
  writeFileSync(join(ctx, 'state', '.super', 'handoff.md'), renderSuperHandoffFile([entry(DURING, 'during'), entry(BEFORE, 'before')], DURING));
  const transcript = join(tmp, 's1.jsonl');
  writeFileSync(transcript, [
    { type: 'user', timestamp: BEFORE, message: { role: 'user', content: 'turn-before' } },
    { type: 'user', timestamp: DURING, message: { role: 'user', content: 'turn-during' } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const state = {
    sleep_started_at: null, last_consolidated_at: DONE, last_cycle_epoch: EPOCH, consolidation_depth: null,
    bookmarks: [],
    sessions: [{ session_id: 's1', transcript_path: transcript, stopped_at: DONE, score: 1, task_slugs: [], last_assistant_message: null }],
  } as unknown as SleepState;
  const history = [{ ...buildHistoryEntry(0, { state: { debt: 0 }, sessionsProcessed: 1, bookmarksProcessed: 0, processedSessionIds: ['s1'] } as never, 'x', '2026-12-08', EPOCH), consolidated_at: DONE }];
  return { state, history };
}

function packet(state: SleepState, history: SleepHistoryEntry[]): string {
  return renderSleepPacket(buildSleepPacket({
    contextRoot: ctx, state, history, tasks: [], reviewTasks: [], statuses: DEFAULT_STATUSES, releases: [],
    runningVersion: null, activeVersion: null, filingRules: [], repos: [{ name: 'code', path: repo }],
    people: 1, automationOutputs: 0, appFindings: 0, learning: false, home, now: new Date('2026-12-08T12:00:00.000Z'),
  }));
}

describe('what was written while the last sleep ran reaches the next packet', () => {
  it('git, his words, session turns and the Super handoff written during the cycle are all in', () => {
    const { state, history } = fixture();
    const md = packet(state, history);
    for (const during of ['commit-during', 'words-during', 'turn-during', 'decision-during']) expect(md).toContain(during);
    // What the cycle before already consolidated stays out.
    for (const before of ['commit-before', 'words-before', 'turn-before', 'decision-before']) expect(md).not.toContain(before);
  });

  it('an older state without the cycle start falls back to the last consolidation', () => {
    expect(packetBoundary({ last_consolidated_at: DONE })).toBe(DONE);
    expect(packetBoundary({ last_consolidated_at: DONE, last_cycle_epoch: EPOCH })).toBe(EPOCH);
    expect(packetBoundary({ last_consolidated_at: null, last_cycle_epoch: null })).toBeNull();
    expect(historyBoundary({ consolidated_at: DONE })).toBe(DONE);
    expect(historyBoundary({ consolidated_at: DONE, epoch: EPOCH })).toBe(EPOCH);
  });

  it('sleep history entries record the cycle start', () => {
    const h = buildHistoryEntry(0, { state: { debt: 0 }, sessionsProcessed: 0, bookmarksProcessed: 0, processedSessionIds: [] } as never, 'x', '2026-12-08', EPOCH);
    expect(h.epoch).toBe(EPOCH);
  });
});
