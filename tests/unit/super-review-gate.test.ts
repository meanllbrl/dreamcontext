/**
 * A child's done is held to its reviewer (review-gate.ts): a reviewer FAIL, a commit after it and
 * no PASS after the last commit asks the child ONCE to re-run the reviewer before it is done; a
 * child still flagged after that reaches the Super as `review=not-rerun`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-review-gate-home-`);
});

import { appendFileSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { DONE_SETTLE_MS, STALE_SWEEP_MS, emptySuperState } from '../../src/lib/super/types.js';
import { readOutbox } from '../../src/lib/super/outbox.js';
import { REVIEW_NUDGE_WAIT_MS, _resetSuperInbox, _superInboxDrained, attachSuperInbox, startSuperInbox, type SuperEventFrame, type SuperInbox } from '../../src/lib/super/inbox.js';
import { REVIEW_RERUN_TEXT, reviewMarks, reviewNotRerun, transcriptReviewNotRerun } from '../../src/lib/super/review-gate.js';
import { resetWindowControl } from '../../src/lib/window-control.js';

// ─── Transcript lines ──────────────────────────────────────────────────────
const asst = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
const user = (content: unknown) => JSON.stringify({ type: 'user', message: { content } });
const reviewCall = (id: string) => asst([{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'reviewer', prompt: 'review HEAD' } }]);
const reviewFg = (id: string, v: 'PASS' | 'FAIL') => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `## Review: ${v}\n\nNotes.` }] }]);
const reviewBgLaunch = (id: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Async agent launched successfully.' }] }]);
const reviewBgNotify = (id: string, v: 'PASS' | 'FAIL') => user(`<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n<result>## Review: ${v}\n\nBody.</result>\n</task-notification>`);
const commitCall = (id: string) => asst([{ type: 'tool_use', id, name: 'Bash', input: { command: 'git add -A && git commit -m "fix: x"' } }]);
const commitOk = (id: string) => user([{ type: 'tool_result', tool_use_id: id, content: '[super/x 1a2b3c4d] fix: x\n 1 file changed' }]);
const commitNone = (id: string) => user([{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'nothing to commit, working tree clean' }]);
const jsonl = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('reviewMarks / reviewNotRerun', () => {
  it('a foreground FAIL, then a commit, with no PASS after: flagged', () => {
    const m = reviewMarks(jsonl(reviewCall('r1'), reviewFg('r1', 'FAIL'), commitCall('c1'), commitOk('c1')));
    expect(m).toEqual(['fail', 'commit']);
    expect(reviewNotRerun(m)).toBe(true);
  });

  it('a background reviewer: its verdict is read from the task notification', () => {
    const m = reviewMarks(jsonl(reviewCall('r1'), reviewBgLaunch('r1'), reviewBgNotify('r1', 'FAIL'), commitCall('c1'), commitOk('c1'), reviewCall('r2'), reviewBgLaunch('r2'), reviewBgNotify('r2', 'PASS')));
    expect(m).toEqual(['fail', 'commit', 'pass']);
    expect(reviewNotRerun(m)).toBe(false);
  });

  it('a PASS before the last commit does not cover it', () => {
    expect(reviewNotRerun(['fail', 'commit', 'pass', 'commit'])).toBe(true);
  });

  it('no FAIL, or a FAIL with no commit after it, is never flagged', () => {
    expect(reviewNotRerun(['commit', 'pass', 'commit'])).toBe(false);
    expect(reviewNotRerun(['commit', 'fail'])).toBe(false);
    expect(reviewNotRerun([])).toBe(false);
  });

  it('a commit that committed nothing is no commit; a sidechain line and another agent type are ignored', () => {
    const side = JSON.stringify({ type: 'user', isSidechain: true, message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: '## Review: PASS' }] } });
    const other = asst([{ type: 'tool_use', id: 'x1', name: 'Agent', input: { subagent_type: 'goal-validator' } }]);
    const m = reviewMarks(jsonl(reviewCall('r1'), reviewFg('r1', 'FAIL'), commitCall('c1'), commitNone('c1'), side, other, user([{ type: 'tool_result', tool_use_id: 'x1', content: '## Review: PASS' }])));
    expect(m).toEqual(['fail']);
    expect(reviewNotRerun(m)).toBe(false);
  });

  it('a verdict head in another language is read (field 2026-12-06: `## İnceleme: PASS` on the final commit was missed and the child looped)', () => {
    const notify = (id: string, head: string) => user(`<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n<result>${head}\n\nKritik ya da büyük sorun yok.</result>\n</task-notification>`);
    const m = reviewMarks(jsonl(
      reviewCall('r1'), reviewBgLaunch('r1'), reviewBgNotify('r1', 'FAIL'), commitCall('c1'), commitOk('c1'),
      reviewCall('r2'), reviewBgLaunch('r2'), notify('r2', '## İnceleme: FAIL'), commitCall('c2'), commitOk('c2'),
      reviewCall('r3'), reviewBgLaunch('r3'), notify('r3', '## İnceleme: PASS (commit `3a85137eb`, branch `super/tahta-composer-ust`)'),
    ));
    expect(m).toEqual(['fail', 'commit', 'fail', 'commit', 'pass']);
    expect(reviewNotRerun(m)).toBe(false);
    for (const head of ['## Résumé de la revue: **PASS**', '**Değerlendirme:** PASS', 'Review: PASS']) {
      expect(reviewMarks(jsonl(reviewCall('r'), reviewFg('r', 'FAIL').replace('## Review: FAIL', head)))).toEqual(['pass']);
    }
  });

  it('the guard holds in any language: a translated FAIL, a commit and no PASS after it is flagged', () => {
    const fgHead = (id: string, head: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `${head}\n\nBulgular.` }] }]);
    const m = reviewMarks(jsonl(reviewCall('r1'), fgHead('r1', '## İnceleme: FAIL'), commitCall('c1'), commitOk('c1')));
    expect(m).toEqual(['fail', 'commit']);
    expect(reviewNotRerun(m)).toBe(true);
    // A PASS/FAIL word inside prose is no verdict head.
    expect(reviewMarks(jsonl(reviewCall('r2'), fgHead('r2', 'The tests were run and every one of them did PASS.')))).toEqual([]);
  });

  it('the verdict comes from the head line only: a body `Tests: PASS` never turns a FAIL into a PASS', () => {
    const fgText = (id: string, text: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }]);
    for (const head of ['## Review (round 2): FAIL', '## Review #2: FAIL', '## Re-review of 3a85137: FAIL']) {
      const m = reviewMarks(jsonl(reviewCall('r1'), fgText('r1', `${head}\n\n**Typecheck:** PASS\nTests: PASS\n\n1. [Major] x`), commitCall('c1'), commitOk('c1')));
      expect(m).toEqual(['fail', 'commit']);
      expect(reviewNotRerun(m)).toBe(true);
    }
    // A one-line preface before the heading still finds the heading.
    expect(reviewMarks(jsonl(reviewCall('r2'), fgText('r2', 'Diff okundu.\n\n## İnceleme: PASS\n\nTests: FAIL eskiden')))).toEqual(['pass']);
  });

  it('the Develop loop\'s bare first line: FAIL, commit, PASS is not flagged; a body `Tests: FAIL` is no verdict', () => {
    const fgText = (id: string, text: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }]);
    const m = reviewMarks(jsonl(
      reviewCall('r1'), fgText('r1', 'FAIL\n\n1. [Major] id: new | class: x | origin: new | harm: y\nTests: PASS'), commitCall('c1'), commitOk('c1'),
      reviewCall('r2'), fgText('r2', 'PASS\n\nTests: FAIL before the fix, green now.'),
    ));
    expect(m).toEqual(['fail', 'commit', 'pass']);
    expect(reviewNotRerun(m)).toBe(false);
  });

  it('a sentence opening with the word is no verdict; the bare line below it is (field 2026-12-06, this fix\'s own round 2)', () => {
    const fgText = (id: string, text: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }]);
    const m = reviewMarks(jsonl(
      reviewCall('r1'), fgText('r1', 'FAIL\n\n1. [Major] x'), commitCall('c1'), commitOk('c1'),
      reviewCall('r2'), fgText('r2', 'FAIL olmayan tur: engelleyici bulgu yok.\n\nPASS\n\nclosed: r1-reviewer-1 | ...'),
    ));
    expect(m).toEqual(['fail', 'commit', 'pass']);
    expect(reviewNotRerun(m)).toBe(false);
    // A labelled body line before the heading is not the verdict: the heading is.
    expect(reviewMarks(jsonl(reviewCall('r3'), fgText('r3', 'Diff okundu.\nTypecheck: PASS, 120 green\n\n## Review: FAIL\n\n1. x')))).toEqual(['fail']);
    expect(reviewMarks(jsonl(reviewCall('r4'), fgText('r4', 'Typecheck: PASS, 120 green\n\n## Review: FAIL\n\n1. x')))).toEqual(['fail']);
  });

  it('the word followed by a colon is a verdict, as is an emoji before it', () => {
    const fgText = (id: string, text: string) => user([{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }]);
    const read = (text: string) => reviewMarks(jsonl(reviewCall('r'), fgText('r', text)));
    expect(read('PASS: engelleyici bulgu yok\n\nclosed: x')).toEqual(['pass']);
    expect(read('FAIL: 1 Major\n\n1. [Major] x')).toEqual(['fail']);
    expect(read('**FAIL**: 2 Major\n\n1. x')).toEqual(['fail']);
    expect(read('## İnceleme: ✅ PASS\n\nTemiz.')).toEqual(['pass']);
    // Only the head counts: a heading further down never overrides the bare first line.
    expect(read('FAIL\n\n1. [Major] x\n\n### Typecheck: PASS\n### Criterion 1: PASS')).toEqual(['fail']);
    expect(read('PASS\n\nclosed: r3-reviewer-1\n\n## Previous round r3: FAIL')).toEqual(['pass']);
    expect(read('Satır bir.\nSatır iki.\nSatır üç.\n\n```sh\n# İnceleme: PASS yok\n```')).toEqual([]);
    // A FAIL written this way, then a commit and no PASS: still flagged.
    const m = reviewMarks(jsonl(reviewCall('r1'), fgText('r1', 'FAIL: 1 Major\n\n1. x'), commitCall('c1'), commitOk('c1')));
    expect(reviewNotRerun(m)).toBe(true);
  });

  it('a missing file is never flagged', () => {
    expect(transcriptReviewNotRerun(join(tmpdir(), 'no-such-transcript.jsonl'))).toBe(false);
    expect(transcriptReviewNotRerun(null)).toBe(false);
  });
});

// ─── Through the real registry and inbox ───────────────────────────────────
const SUPER = 'sup-1';
let dir: string;
let root: string;

async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await _superInboxDrained();
  }
}
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await drain();
  }
}

function transcriptPath(sid: string): string {
  const d = join(process.env.HOME as string, '.claude', 'projects', '-tmp-acme');
  mkdirSync(d, { recursive: true });
  return join(d, `${sid}.jsonl`);
}

async function boot(sid: string, transcript: string, opts: { queue?: unknown[]; superIdle?: boolean } = {}) {
  writeFileSync(transcriptPath(sid), transcript);
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true, queue: opts.queue ?? [],
    children: { [sid]: { sessionId: sid, brief: 'fix and review', adopted: true, startedAt: 1, row: 'working' } },
  }));
  const sup = registerChat({ sessionId: SUPER, conversationId: null, vault: 'acme', mode: 'super' });
  sup.userSent('');
  sup.observe({ type: 'result' });
  const h: ChatHandle = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode: 'basic' });
  h.userSent('go');
  await startSuperInbox([root]);
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = { id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => opts.superIdle !== false, deliver: async (text, event) => { delivered.push({ text, event }); return true; } };
  attachSuperInbox(inbox);
  await drain();
  return { h, delivered };
}

const doneItems = async (sid: string) => (await readSuperState(root)).queue.filter((q) => q.kind === 'done' && q.sessionId === sid);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  dir = mkdtempSync(join(tmpdir(), 'super-review-gate-'));
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
});
afterEach(async () => {
  await drain().catch(() => undefined);
  vi.useRealTimers();
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

const STALE = jsonl(reviewCall('r1'), reviewFg('r1', 'FAIL'), commitCall('c1'), commitOk('c1'));

describe('a child whose reviewer was not re-run on its final commit', { timeout: 30_000 }, () => {
  it('is asked once instead of done; re-run with a PASS, its done is plain', async () => {
    const { h, delivered } = await boot('kid1', STALE);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(await doneItems('kid1')).toHaveLength(0);
    const s = await readSuperState(root);
    expect(s.children.kid1.row).toBe('working');
    expect(s.children.kid1.reviewNudgedAt).toBeTypeOf('number');
    expect((await readOutbox(root)).filter((o) => o.child === 'kid1').map((o) => o.text)).toEqual([REVIEW_RERUN_TEXT]);
    expect(delivered).toHaveLength(0);
    // It re-runs the reviewer on its final commit and ends its turn.
    h.userSent(REVIEW_RERUN_TEXT);
    appendFileSync(transcriptPath('kid1'), jsonl(reviewCall('r2'), reviewFg('r2', 'PASS')));
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    const done = await doneItems('kid1');
    expect(done).toHaveLength(1);
    expect(done[0].reviewStale).toBeUndefined();
    expect((await readSuperState(root)).children.kid1.reviewNudgedAt).toBeUndefined();
    expect(delivered.map((d) => d.text).join('\n')).not.toContain('review=not-rerun');
  });

  it('still flagged after the nudge: its done reaches the Super marked review=not-rerun', async () => {
    const { h, delivered } = await boot('kid2', STALE);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(await doneItems('kid2')).toHaveLength(0);
    // It answers the nudge without re-running the reviewer.
    h.userSent(REVIEW_RERUN_TEXT);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    const done = await doneItems('kid2');
    expect(done).toHaveLength(1);
    expect(done[0].reviewStale).toBe(true);
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toMatch(/child=kid2 event=done[^\n]* review=not-rerun/);
    expect(text).toContain('no reviewer PASS on its final commit');
    // Asked once only: no second nudge went out.
    expect((await readOutbox(root)).filter((o) => o.text === REVIEW_RERUN_TEXT)).toHaveLength(1);
  });

  it('a nudge that never starts a turn: the sweep hands the done over flagged after the wait', async () => {
    const { h } = await boot('kid3', STALE);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(await doneItems('kid3')).toHaveLength(0);
    await advance(REVIEW_NUDGE_WAIT_MS + STALE_SWEEP_MS * 2, 30_000);
    const done = await doneItems('kid3');
    expect(done).toHaveLength(1);
    expect(done[0].reviewStale).toBe(true);
  });

  it('a clean review loop settles as before, with no nudge', async () => {
    const { h } = await boot('kid4', jsonl(reviewCall('r1'), reviewFg('r1', 'FAIL'), commitCall('c1'), commitOk('c1'), reviewCall('r2'), reviewFg('r2', 'PASS')));
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(await doneItems('kid4')).toHaveLength(1);
    expect((await readOutbox(root)).filter((o) => o.child === 'kid4')).toHaveLength(0);
  });
});

describe('the review gate edge cases', { timeout: 30_000 }, () => {
  it('a nudge that could not be queued: the flagged done says so, never "asked"', async () => {
    // The outbox file's place is a non-empty directory: the write cannot land.
    const key = createHash('sha1').update(join(dir, 'acme', '_dream_context')).digest('hex').slice(0, 16);
    const blocked = join(homedir(), '.dreamcontext', 'super-outbox', `${key}.json`);
    mkdirSync(join(blocked, 'x'), { recursive: true });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { h, delivered } = await boot('kid5', STALE);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(err.mock.calls.flat().join(' ')).toContain('kid5');
    err.mockRestore();
    // Nothing to wait for: the done is flagged without the 5-minute wait.
    await advance(STALE_SWEEP_MS * 2, 30_000);
    const done = await doneItems('kid5');
    expect(done).toHaveLength(1);
    expect(done[0].reviewStale).toBe(true);
    expect(done[0].reviewNudgeFailed).toBe(true);
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toMatch(/child=kid5 event=done[^\n]* review=not-rerun nudge=not-sent/);
    expect(text).toContain('NOT asked');
    rmSync(blocked, { recursive: true, force: true });
  });

  it('a done already pending when the review check fails still gets the flag', async () => {
    const pending = { id: 'q-pre', sessionId: 'kid6', kind: 'done', state: 'pending', createdAt: 1 };
    const { h } = await boot('kid6', STALE, { queue: [pending], superIdle: false });
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    await advance(REVIEW_NUDGE_WAIT_MS + STALE_SWEEP_MS * 2, 30_000);
    const done = await doneItems('kid6');
    expect(done).toHaveLength(1);
    expect(done[0].id).toBe('q-pre');
    expect(done[0].reviewStale).toBe(true);
  });

  it('while it waits for the nudge, the scan writes nothing', async () => {
    const { h } = await boot('kid7', STALE);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect((await readSuperState(root)).children.kid7.reviewNudgedAt).toBeTypeOf('number');
    // One scan settles the flags the nudge left; after that, waiting writes nothing.
    await advance(STALE_SWEEP_MS, 15_000);
    const file = join(root, SUPER_STATE_REL);
    const before = statSync(file).mtimeMs;
    await advance(STALE_SWEEP_MS * 2, 15_000);
    expect(statSync(file).mtimeMs).toBe(before);
  });
});
