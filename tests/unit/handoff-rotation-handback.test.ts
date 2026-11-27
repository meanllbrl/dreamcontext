/**
 * A Super child's handoff always opens its fresh session, as the same child in the same pane
 * (26 Nov: two task-less children wrote `HANDOFF:` and stopped, nothing rotated). The three real
 * cases, against the real record files: a task child's `tasks handoff` record, a task-less child
 * handing back on the send route's ask, and a task-less child handing back on its own (the hard-band
 * nudge) with no worktree. Scratch vault, synthetic "Acme" fixtures.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JOB_HANDOFF_TASK, isHandBackReply, readHandoffRecord, renderHandoffBanner, rotationDecision, writeHandoffRecord,
  type HandoffRecord,
} from '../../src/lib/context-watch.js';
import { handleRotationAtResult, type RotationInput } from '../../src/server/routes/handoff-rotation.js';
import { CARRIED_HEADING } from '../../src/lib/super/send-rotation.js';

const PANE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const WT = join(homedir(), '.claude-worktrees', 'acme-super-share');
const BRANCH = 'super/share';
const T0 = Date.parse('2026-11-26T17:00:00.000Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const userLine = (s: number, text: string) => JSON.stringify({ type: 'user', timestamp: iso(s), message: { role: 'user', content: text } });
const LEAD = '[dreamcontext] This session is at ~281k context tokens. If the message below is more than a short answer, hand off FIRST and do it in the fresh session: end this turn with your whole state in your reply, its first line `HANDOFF:`, and the message below copied whole into it; a fresh session of you opens in this pane after the turn and does it. A short answer: just answer.';

let dir: string;
let root: string;
let transcript: string;

function rotate(o: Partial<RotationInput>): { decision: string; turns: string[]; runs: number } {
  const turns: string[] = [];
  let runs = 0;
  const decision = handleRotationAtResult({
    contextRoot: root, pane: PANE, isSuper: false, frame: { type: 'result' }, isLimit: false,
    observedConversation: PANE, lastMainContext: 281_000, writeUserTurn: (t) => turns.push(t), startRun: () => { runs += 1; },
    now: new Date(T0 + 60_000),
    ...o,
  });
  return { decision, turns, runs };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-rot-handback-'));
  root = join(dir, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  transcript = join(dir, 't.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('case 1: a task child ran `tasks handoff` (the path that already worked)', () => {
  it('its record rotates the pane into the task, back in its worktree', () => {
    const rec: HandoffRecord = { task: 'acme-member-screen', title: 'Acme member screen', at: iso(10), contextTokens: 260_000, fromSession: PANE, tab: PANE, worktree: WT, branch: BRANCH };
    writeHandoffRecord(root, PANE, rec);
    const { decision, turns, runs } = rotate({ frame: { type: 'result', result: 'Handed off; a fresh session continues.' } });
    expect(decision).toBe('record');
    expect(turns[0]).toBe('/clear');
    expect(turns[1]).toContain('continue task Acme member screen (acme-member-screen)');
    expect(turns[1]).toContain(`worktree ${WT}`);
    expect(runs).toBe(1);
    expect(readHandoffRecord(root, PANE)?.actedAt).toBeTruthy();
  });
});

describe('case 2: a task-less child hands back on the send route\'s ask', () => {
  const REPLY = 'HANDOFF: this session is at ~281k; the rest goes on in a fresh session.\n\nDone: the Share button, reviewer PASS. Next: screenshots in the real window, then commit. Brief: _dream_context/tmp/super-prompts/share/brief.md';
  const SUPER_MSG = 'Go on: finish the remaining steps (real-window screenshots, then commit). No push.';

  it('the server writes the job record and rotates the same pane, carrying the reply and the Super\'s message', () => {
    writeFileSync(transcript, [userLine(-600, 'an older message'), userLine(1, `${LEAD}\n\n${SUPER_MSG}`)].join('\n') + '\n');
    const { decision, turns, runs } = rotate({
      frame: { type: 'result', result: REPLY },
      childOf: { worktree: WT, branch: BRANCH },
      turnStartedAt: T0,
      transcriptPath: transcript,
    });
    expect(decision).toBe('handback');
    expect(turns[0]).toBe('/clear');
    const p = turns[1];
    expect(p).toMatch(/^Handoff: you are this Super child's fresh session/);
    expect(p).toContain(`worktree ${WT} (branch ${BRANCH})`);
    expect(p).toContain('Uncommitted changes there are the previous session\'s work');
    expect(p).toContain(REPLY);
    expect(p).toContain(CARRIED_HEADING);
    expect(p).toContain(SUPER_MSG);
    expect(p).not.toContain('[dreamcontext] This session is at');
    expect(p).not.toContain('an older message');
    expect(runs).toBe(1);
    const rec = readHandoffRecord(root, PANE);
    expect(rec?.kind).toBe('job');
    expect(rec?.task).toBe(JOB_HANDOFF_TASK);
    expect(rec?.worktree).toBe(WT);
    expect(rec?.actedAt).toBeTruthy();
    expect(renderHandoffBanner(rec!)).toContain('hand-back reply');
    expect(renderHandoffBanner(rec!)).not.toContain('_dream_context/state/');
  });

  it('the fresh session\'s first result never rotates again (the latch holds)', () => {
    rotate({ frame: { type: 'result', result: REPLY }, childOf: { worktree: WT, branch: BRANCH } });
    const again = rotate({ frame: { type: 'result', result: REPLY }, childOf: { worktree: WT, branch: BRANCH } });
    expect(again.decision).toBe('none');
    expect(again.turns).toEqual([]);
  });

  it('once the fresh session took the record, its own later hand-back rotates again', () => {
    rotate({ frame: { type: 'result', result: REPLY }, childOf: {} });
    const rec = readHandoffRecord(root, PANE)!;
    writeHandoffRecord(root, PANE, { ...rec, consumedAt: iso(70) });
    expect(rotate({ frame: { type: 'result', result: REPLY }, childOf: {}, now: new Date(T0 + 600_000) }).decision).toBe('handback');
  });

  it('a child whose job names a task keeps that task in the record and the prompt', () => {
    const { turns } = rotate({ frame: { type: 'result', result: REPLY }, childOf: { task: 'acme-share', worktree: WT } });
    expect(readHandoffRecord(root, PANE)?.task).toBe('acme-share');
    expect(turns[1]).toContain('Your job\'s task is acme-share');
  });
});

describe('case 3: a task-less child without a worktree hands back on its own (hard band)', () => {
  it('a markdown-wrapped mark rotates too, and no worktree sentence is invented', () => {
    const reply = '**HANDOFF:** the orb plan continues in a new session.\nNext: write the wave map.';
    const { decision, turns } = rotate({ frame: { type: 'result', result: reply }, childOf: {}, turnStartedAt: 0 });
    expect(decision).toBe('handback');
    expect(turns[1]).toContain(reply);
    expect(turns[1]).not.toContain('worktree');
    expect(turns[1]).not.toContain(CARRIED_HEADING);
    expect(readHandoffRecord(root, PANE)?.kind).toBe('job');
  });
});

describe('what never rotates', () => {
  const REPLY = 'HANDOFF: state follows.';
  it('a pane that is no Super child (real lookup, no super records)', () => {
    expect(rotate({ frame: { type: 'result', result: REPLY } }).decision).toBe('none');
    expect(readHandoffRecord(root, PANE)).toBeNull();
  });
  it('the Super\'s own pane, an errored turn, a limit refusal', () => {
    expect(rotate({ isSuper: true, frame: { type: 'result', result: REPLY }, childOf: {} }).decision).toBe('none');
    expect(rotate({ frame: { type: 'result', result: REPLY, is_error: true }, childOf: {} }).decision).toBe('none');
    expect(rotate({ isLimit: true, frame: { type: 'result', result: REPLY }, childOf: {} }).decision).toBe('none');
    expect(readHandoffRecord(root, PANE)).toBeNull();
  });
  it('a reply that only mentions the mark below its first line', () => {
    expect(rotate({ frame: { type: 'result', result: 'Done.\nHANDOFF: not needed' }, childOf: {} }).decision).toBe('none');
  });
});

describe('isHandBackReply / rotationDecision', () => {
  it('reads the first non-empty line, past markdown wrapping', () => {
    expect(isHandBackReply('\n\n`HANDOFF:` x')).toBe(true);
    expect(isHandBackReply('# HANDOFF: x')).toBe(true);
    expect(isHandBackReply('HANDOFF x')).toBe(false);
    expect(isHandBackReply(undefined)).toBe(false);
  });
  it('an un-acted record still wins over a hand-back', () => {
    const rec: HandoffRecord = { task: 'acme', title: 'Acme', at: iso(0), contextTokens: null, fromSession: PANE, tab: PANE };
    expect(rotationDecision({ record: rec, latch: false, isError: false, isLimit: false, handBack: true })).toBe('record');
    expect(rotationDecision({ record: null, latch: false, isError: false, isLimit: false, handBack: true })).toBe('handback');
  });
});
