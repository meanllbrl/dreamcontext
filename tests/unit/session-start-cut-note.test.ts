/**
 * A SessionStart hook cut at Claude Code's limit drops everything it printed, and the part hooks
 * wait on the first piece, so the session starts with no project context. The start leaves a mark
 * and clears it once its first piece is out; a mark left past the cut makes the first prompt say so
 * once. Synthetic session ids only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  markSnapshotBegun, markSnapshotDelivered, takeMissedSnapshot, MISSED_SNAPSHOT_NOTE, START_CUT_MS,
} from '../../src/lib/hook-delivery.js';
import { HOOK_SPECS } from '../../src/cli/commands/install-skill.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-cut-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const age = (sid: string, ms: number): void => {
  const f = join(home, '.dreamcontext', 'hook-parts', `${sid}.start`);
  const t = (Date.now() - ms) / 1000;
  utimesSync(f, t, t);
};

describe('a cut session start is told on the first prompt', () => {
  it('a start that delivered leaves no note', () => {
    markSnapshotBegun('s-ok', home);
    markSnapshotDelivered('s-ok', home);
    expect(takeMissedSnapshot('s-ok', { home, now: Date.now() + START_CUT_MS * 2 })).toBe(false);
  });

  it('a start left past the cut gives the note once', () => {
    markSnapshotBegun('s-cut', home);
    age('s-cut', START_CUT_MS + 1_000);
    expect(takeMissedSnapshot('s-cut', { home })).toBe(true);
    expect(takeMissedSnapshot('s-cut', { home })).toBe(false);
  });

  it('a start still inside its time is not a miss and keeps its mark', () => {
    markSnapshotBegun('s-run', home);
    expect(takeMissedSnapshot('s-run', { home })).toBe(false);
    expect(readdirSync(join(home, '.dreamcontext', 'hook-parts'))).toContain('s-run.start');
  });

  it('a session that never started through the hook gets nothing', () => {
    expect(takeMissedSnapshot('s-none', { home })).toBe(false);
    expect(takeMissedSnapshot('', { home })).toBe(false);
    expect(existsSync(join(home, '.dreamcontext', 'hook-parts'))).toBe(false);
  });

  it('the note names the recovery command', () => {
    expect(MISSED_SNAPSHOT_NOTE).toContain('dreamcontext snapshot');
  });

  it('the cut matches the installed SessionStart timeout', () => {
    const start = HOOK_SPECS.find((s) => s.event === 'SessionStart' && s.name === 'session-start');
    expect(start?.timeout).toBe(START_CUT_MS / 1000);
  });
});
