/**
 * A fast command (~100 ms) on a run card: the card's own terminal gets the exit frame, then the
 * record, read a beat late, still shows that run as live. The card must keep its finished terminal
 * (the exit frame named the run), never mint a second ticket to attach to it: the server refused
 * that attach at the upgrade (`wrong_action`, a 403 in the console). A watch of a run that had
 * already finished reads the record's result and is never an error line.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { RUN_ENDED, endedWatch, watchStep, type WatchedRun } from '../../dashboard/src/lib/cardRecords.js';

const read = (p: string) => readFileSync(new URL(`../../dashboard/src/${p}`, import.meta.url), 'utf-8');

describe('a fast command never attaches twice', () => {
  it('the owner\'s own run: its exit frame names the run, so the late record keeps the card as it is', () => {
    // The press: no run id known yet (the record has not been read since the start).
    const pressed: WatchedRun = { ended: false, exited: false, user: true };
    // The socket's exit frame arrives first, naming the run.
    const ended = endedWatch(pressed, { exited: true, runId: 'run-1' });
    expect(ended).toMatchObject({ ended: true, exited: true, runId: 'run-1' });
    // Then the stale record shows run-1 as live: nothing to attach.
    expect(watchStep(ended, 'run-1')).toBe('keep');
    // An exit frame that named no run (an older server) keeps today's behaviour: a new watch.
    expect(watchStep(endedWatch(pressed, { exited: true }), 'run-1')).toBe('attach');
  });

  it('a newer run (started on the phone after this one) is still watched; a connected terminal is tagged', () => {
    const ended = endedWatch({ ended: false, exited: false, user: true }, { exited: true, runId: 'run-1' });
    expect(watchStep(ended, 'run-2')).toBe('attach');
    expect(watchStep({ ended: false, exited: false, user: true }, 'run-1')).toBe('tag');
    expect(watchStep({ ended: false, exited: false, user: false, runId: 'run-1' }, 'run-1')).toBe('keep');
    expect(watchStep(null, 'run-1')).toBe('attach');
  });

  it('a watch told run_ended (by the mint, or by the upgrade after the socket opened) counts as finished and is kept: no loop of new watches', () => {
    const watch: WatchedRun = { runId: 'run-1', ended: false, exited: false, user: false };
    for (const done of [endedWatch(watch, { exited: false, reason: RUN_ENDED }), endedWatch(watch, { exited: false, reason: RUN_ENDED, opened: true } as never)]) {
      expect(done).toMatchObject({ ended: true, exited: true, runId: 'run-1' });
      expect(watchStep(done, 'run-1')).toBe('keep');
    }
  });

  it('the terminal reads the run id off the exit frame and says no error for run_ended; the card uses the shared steps', () => {
    const term = read('components/sleepy/chat/InlineTerminal.tsx');
    expect(term).toMatch(/if \(msg\.type === 'exit'\) settle\([^\n]*typeof msg\.runId === 'string' \? msg\.runId : undefined\)/);
    expect(term).toMatch(/if \(r\.error !== FOLDER_CHANGED && r\.error !== RUN_ENDED\) setError/);
    const card = read('components/sleepy/chat/RunCard.tsx');
    expect(card).toMatch(/const step = watchStep\(cur, liveRunId\);/);
    expect(card).toMatch(/if \(r\.reason === RUN_ENDED\) \{\s*setShown\(\(cur\) => \(cur\?\.key === key \? endedWatch\(cur, r\) : cur\)\);\s*if \(sessionId\) void refreshCards\(sessionId, fetchJson\);\s*onEnded\?\.\(\);/);
    expect(card).toMatch(/if \(!r\.ok && r\.error === RUN_ENDED\) \{ setRefusal\(null\); return r; \}/);
  });
});
