/**
 * A child turn that ended only to WAIT on its own background work is not a result the owner must
 * hear (owner 2026-12-12, field 01:50-02:30: a local install child ended five turns waiting in the
 * heavy-slot queue with its shells open, each end went to the Super as `event=done awaited=owner`
 * and the owner heard "still not installed" five times).
 *  - a turn end with open shells and nothing handed back: no done, no owed result, row working;
 *  - the later turn that hands back a result: one done, awaited=owner, one owed result;
 *  - a turn end with no shells: done as before;
 *  - a commit left unreviewed or a reviewer PASS is a result even with shells open;
 *  - a wait whose work goes silent still ends in a done (nothing is lost).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_SILENT_MS, _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { DONE_SETTLE_MS, STALE_SWEEP_MS, emptySuperState } from '../../src/lib/super/types.js';
import { BACKGROUND_WAKE_MS, WAIT_RESULT_MAX_MS, writeSuper, _resetSuperInbox, _superInboxDrained, attachSuperInbox, startSuperInbox, type SuperEventFrame, type SuperInbox } from '../../src/lib/super/inbox.js';
import { handedBack, transcriptHandedBack } from '../../src/lib/super/review-gate.js';
import { resetWindowControl } from '../../src/lib/window-control.js';

const T0 = Date.parse('2026-12-12T01:50:00Z');
const ts = (ms: number) => new Date(ms).toISOString();
const asst = (content: unknown[], at?: number) => JSON.stringify({ type: 'assistant', ...(at !== undefined ? { timestamp: ts(at) } : {}), message: { content } });
const user = (content: unknown, at?: number) => JSON.stringify({ type: 'user', ...(at !== undefined ? { timestamp: ts(at) } : {}), message: { content } });
const text = (t: string, at?: number) => asst([{ type: 'text', text: t }], at);
const reviewCall = (id: string, at?: number) => asst([{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'reviewer', prompt: 'review HEAD', run_in_background: true } }], at);
const reviewNotify = (id: string, v: 'PASS' | 'FAIL', at?: number) => user(`<task-notification>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n<result>## Review: ${v}\n\nBody.</result>\n</task-notification>`, at);
const commitCall = (id: string, at?: number) => asst([{ type: 'tool_use', id, name: 'Bash', input: { command: 'git commit -m "fix: x"' } }], at);
const commitOk = (id: string, at?: number) => user([{ type: 'tool_result', tool_use_id: id, content: '[super/x 1a2b3c4d] fix: x\n 1 file changed' }], at);
const jsonl = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('handedBack: did the turns after `since` hand back a result', () => {
  it('a waiting turn (text only) is none; a PASS or an unreviewed commit is one', () => {
    expect(handedBack(jsonl(text('Testler sırada, henüz kurulmadı.', T0)), 0)).toBe(false);
    expect(handedBack(jsonl(reviewCall('r1', T0), reviewNotify('r1', 'PASS', T0 + 10)), 0)).toBe(true);
    expect(handedBack(jsonl(commitCall('c1', T0), commitOk('c1', T0 + 1)), 0)).toBe(true);
  });

  it('a commit a reviewer was sent to read after it waits on that reviewer: no result yet', () => {
    expect(handedBack(jsonl(commitCall('c1', T0), commitOk('c1', T0 + 1), reviewCall('r1', T0 + 2)), 0)).toBe(false);
    // Its FAIL, a fix committed and not sent back: that commit is the result.
    expect(handedBack(jsonl(commitCall('c1', T0), commitOk('c1', T0 + 1), reviewCall('r1', T0 + 2), reviewNotify('r1', 'FAIL', T0 + 3), commitCall('c2', T0 + 4), commitOk('c2', T0 + 5)), 0)).toBe(true);
  });

  it('only what was written after `since` counts: an earlier turn\'s commit is no result of this one', () => {
    const t = jsonl(commitCall('c1', T0), commitOk('c1', T0 + 1), text('Kurulum sırada.', T0 + 60_000));
    expect(handedBack(t, 0)).toBe(true);
    expect(handedBack(t, T0 + 30_000)).toBe(false);
    // A line with no timestamp is never hidden from the window.
    expect(handedBack(jsonl(commitCall('c1'), commitOk('c1')), T0 + 30_000)).toBe(true);
  });

  it('a missing transcript reads as a result (never a wait where a result may be)', () => {
    expect(transcriptHandedBack(null, 0)).toBe(true);
    expect(transcriptHandedBack(join(tmpdir(), 'no-such-transcript.jsonl'), 0)).toBe(true);
  });
});

// ─── Through the real registry and inbox ───────────────────────────────────
const SUPER = 'sup-1';
const SID = 'c-install';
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

const roster = (h: ChatHandle, n: number) => h.observe({
  type: 'system', subtype: 'background_tasks_changed',
  tasks: Array.from({ length: n }, (_, i) => ({ task_id: `bg${i}`, task_type: 'local_bash', description: 'dreamcontext builder heavy -- npm test' })),
});
const say = (h: ChatHandle, t: string) => h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });

async function boot(transcript: string, opts: { resumed?: boolean; busy?: { on: boolean } } = {}) {
  writeFileSync(transcriptPath(SID), transcript);
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true, owedSince: 0,
    children: { [SID]: { sessionId: SID, brief: 'install locally', adopted: false, awaited: true, startedAt: 1, row: 'working' } },
  }));
  const sup = registerChat({ sessionId: SUPER, conversationId: null, vault: 'acme', mode: 'super' });
  sup.userSent('');
  sup.observe({ type: 'result' });
  // As in the field: a fresh child carries its conversation id too (`--session-id`).
  const h: ChatHandle = registerChat({ sessionId: SID, conversationId: SID, vault: 'acme', mode: 'basic', ...(opts.resumed ? { resumed: true } : {}) });
  h.userSent('go');
  await startSuperInbox([root]);
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = { id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => !opts.busy?.on, deliver: async (t, event) => { delivered.push({ text: t, event }); sup.userSent(''); sup.observe({ type: 'result' }); return true; } };
  attachSuperInbox(inbox);
  await drain();
  return { h, delivered };
}

const state = () => readSuperState(root);
const doneItems = async () => (await state()).queue.filter((q) => q.kind === 'done' && q.sessionId === SID);
const owedResults = async () => ((await state()).owed ?? []).filter((d) => d.kind === 'result');
const doneTexts = (delivered: Array<{ text: string }>) => delivered.map((d) => d.text).filter((t) => new RegExp(`child=${SID}[^\\n]*event=done`).test(t));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  dir = mkdtempSync(join(tmpdir(), 'super-wait-not-result-'));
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

describe('a waiting turn end is no result (owner 2026-12-12)', { timeout: 60_000 }, () => {
  it('the field case: five waiting turn ends with shells open give no done and owe nothing; the real result gives one', async () => {
    const { h, delivered } = await boot(jsonl(text('Kuruluma başlıyorum.', Date.now() - 1000)));
    roster(h, 1);
    for (let i = 0; i < 5; i += 1) {
      appendFileSync(transcriptPath(SID), jsonl(text('Testler sırada, henüz bir şey kurulmadı.', Date.now())));
      say(h, 'Testler sırada, henüz bir şey kurulmadı.');
      h.observe({ type: 'result' });
      await advance(DONE_SETTLE_MS + 3_000, 1_000);
      expect(await doneItems()).toHaveLength(0);
      expect((await state()).children[SID].row).toBe('working');
      // The CLI wakes it for its background work: no message is written into the chat.
      say(h, 'Bildirim geldi, bakıyorum.');
    }
    expect(doneTexts(delivered)).toHaveLength(0);
    expect(await owedResults()).toHaveLength(0);
    // The work ends and the turn it wakes hands back the install.
    roster(h, 0);
    appendFileSync(transcriptPath(SID), jsonl(text('Kuruldu.', Date.now())));
    say(h, 'Kuruldu: 0.50.3 /Applications altında.');
    h.observe({ type: 'result' });
    await advance(BACKGROUND_WAKE_MS + 5_000, 1_000);
    const told = doneTexts(delivered);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/event=done[^\n]*awaited=owner/);
    expect(await owedResults()).toHaveLength(1);
  });

  it('a real result whose done never reached a busy Super is not hidden by the wake turn after it (review 2026-12-12)', async () => {
    const busy = { on: true };
    const now = Date.now();
    const { h, delivered } = await boot(jsonl(commitCall('c1', now - 20), commitOk('c1', now - 10)), { busy });
    roster(h, 2);
    say(h, 'Commit hazır; iki iş arka planda.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect((await doneItems()).filter((q) => q.state === 'pending')).toHaveLength(1);
    // One shell ends; the CLI wakes it (its pending done closes), and that turn brings nothing new.
    roster(h, 1);
    appendFileSync(transcriptPath(SID), jsonl(text('Bir iş bitti, öteki sürüyor.', Date.now() + 5)));
    say(h, 'Bir iş bitti, öteki sürüyor.');
    await advance(1_000, 500);
    expect((await doneItems()).filter((q) => q.state === 'pending')).toHaveLength(0);
    h.observe({ type: 'result' });
    await advance(BACKGROUND_WAKE_MS + 5_000, 1_000);
    busy.on = false;
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    // Told, and its other shell still runs: the job goes on (owner 2026-12-26).
    expect((await state()).children[SID].row).toBe('working');
  });

  it('a chain of wake turns never restarts the half-hour limit: one done comes once 30 min pass from the first held end (review 2026-12-12)', async () => {
    const { h, delivered } = await boot(jsonl(text('Sırada bekliyorum.', Date.now() - 1000)));
    roster(h, 1);
    say(h, 'Sırada bekliyorum.');
    h.observe({ type: 'result' });
    const firstHeld = Date.now();
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(0);
    // Woken every 8 minutes by its own work (never silent 10 min), nothing new each time.
    while (doneTexts(delivered).length === 0 && Date.now() - firstHeld < WAIT_RESULT_MAX_MS + 10 * 60_000) {
      await advance(8 * 60_000 - 2_000, 30_000);
      say(h, 'Hâlâ sürüyor.');
      await advance(1_000, 500);
      h.observe({ type: 'result' });
      await advance(DONE_SETTLE_MS + 3_000, 1_000);
      if (Date.now() - firstHeld < WAIT_RESULT_MAX_MS) expect(doneTexts(delivered)).toHaveLength(0);
    }
    expect(doneTexts(delivered)).toHaveLength(1);
    expect(Date.now() - firstHeld).toBeLessThan(WAIT_RESULT_MAX_MS + 10 * 60_000);
  });

  it('a turn end with no shells open is done as before, even with nothing committed', async () => {
    const { h, delivered } = await boot(jsonl(text('Rapor yukarıda.', Date.now())));
    say(h, 'Rapor yukarıda.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('done');
  });

  it('a commit left unreviewed with a shell still open is a result: done at once, background=1', async () => {
    const now = Date.now();
    const { h, delivered } = await boot(jsonl(commitCall('c1', now), commitOk('c1', now + 1)));
    roster(h, 1);
    say(h, 'Commit hazır; tam test arka planda koşuyor.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    const told = doneTexts(delivered);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/event=done[^\n]*background=1/);
  });

  it('a wait whose shell goes silent still ends in one done: the result is never lost', async () => {
    const { h, delivered } = await boot(jsonl(text('Sırada bekliyorum.', Date.now())));
    roster(h, 1);
    say(h, 'Sırada bekliyorum.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(0);
    await advance(BACKGROUND_SILENT_MS + 2 * STALE_SWEEP_MS, 30_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('done');
  });
});

describe('a turn that answers someone is never held, shells open or not (owner 2026-12-12)', { timeout: 60_000 }, () => {
  /** The first turn ends as a held wait; the child sits idle with its shell open. */
  async function waiting() {
    const b = await boot(jsonl(text('Sırada bekliyorum.', Date.now())));
    roster(b.h, 1);
    say(b.h, 'Sırada bekliyorum.');
    b.h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(b.delivered)).toHaveLength(0);
    return b;
  }

  for (const [how, text] of [
    ['his own message', 'Durum ne?'],
    ['a super send', '[super] Neredesin, kurulum bitti mi?'],
    ['a super answer', 'Cevap: evet, beta kanalına kur.'],
  ] as const) {
    it(`a turn answering ${how} is delivered at once, with background=1`, async () => {
      const { h, delivered } = await waiting();
      h.userSent(text);
      appendFileSync(transcriptPath(SID), jsonl(asst([{ type: 'text', text: 'Hâlâ testler sırada.' }], Date.now())));
      say(h, 'Hâlâ testler sırada; kurulum testlerden sonra.');
      h.observe({ type: 'result' });
      await advance(DONE_SETTLE_MS + 3_000, 1_000);
      const told = doneTexts(delivered);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/event=done[^\n]*awaited=owner[^\n]*background=1/);
      // Told, and its other shell still runs: the job goes on (owner 2026-12-26).
    expect((await state()).children[SID].row).toBe('working');
    });
  }

  it('a fresh child\'s brief is no prompt (held, even with its conversation id); a resumed one\'s first message is (delivered)', async () => {
    const fresh = await waiting();
    expect(doneTexts(fresh.delivered)).toHaveLength(0);
    _resetSuperInbox();
    _resetChatRegistry();
    resetSuperIndex();
    const { h, delivered } = await boot(jsonl(text('Sırada bekliyorum.', Date.now())), { resumed: true });
    roster(h, 1);
    say(h, 'Sırada bekliyorum.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(1);
  });

  it('a wake turn ending right after the answering turn, before it was read, holds nothing: one done goes', async () => {
    const { h, delivered } = await waiting();
    h.userSent('[super] Durum ne?');
    say(h, 'Hâlâ sırada.');
    h.observe({ type: 'result' });
    // The CLI wakes it at once for its other shell; that turn ends unprompted, nothing new.
    say(h, 'Bir kabuk bitti, öteki sürüyor.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    // Told, and its other shell still runs: the job goes on (owner 2026-12-26).
    expect((await state()).children[SID].row).toBe('working');
  });

  it('a turn that asked a question is delivered at once too; an unprompted wake after it is held again', async () => {
    const { h, delivered } = await waiting();
    say(h, 'Bildirim geldi.');
    h.observe({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Beta mı stabil mi?', options: [{ label: 'beta' }, { label: 'stabil' }] }] } } });
    h.observe({ type: 'control_cancel_request', request_id: 'q1' });
    say(h, 'Soruyu sordum, cevabı bekliyorum.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    // Its next turn, woken by the CLI alone with the shell still open and nothing new: held.
    say(h, 'Testler hâlâ sırada.');
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('working');
  });
});

describe('telling a result is not the end of the job (owner 2026-12-26: a job whose test waited in line left the Agenda)', { timeout: 60_000 }, () => {
  /** A real result (a commit) with one shell still open. */
  async function toldWithShell(busy?: { on: boolean }) {
    const now = Date.now();
    const b = await boot(jsonl(commitCall('c1', now), commitOk('c1', now + 1)), busy ? { busy } : {});
    roster(b.h, 1);
    say(b.h, 'Commit hazır; test sırada bekliyor.');
    b.h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    return b;
  }

  it('the result goes at once and the row keeps working; the work closes with no turn: done, told once', async () => {
    const { h, delivered } = await toldWithShell();
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('working');
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect((await state()).children[SID].row).toBe('working');
    roster(h, 0);
    await advance(BACKGROUND_WAKE_MS + 2 * STALE_SWEEP_MS, 5_000);
    expect((await state()).children[SID].row).toBe('done');
    expect(doneTexts(delivered)).toHaveLength(1);
    expect(await owedResults()).toHaveLength(1);
  });

  it('a busy Super still hears the result of a job that runs on', async () => {
    const busy = { on: true };
    const { delivered } = await toldWithShell(busy);
    expect(doneTexts(delivered)).toHaveLength(0);
    await advance(STALE_SWEEP_MS, 5_000);
    busy.on = false;
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('working');
  });

  it('the turn its work wakes hands back the end: a second done, and the row rests', async () => {
    const { h, delivered } = await toldWithShell();
    say(h, 'Testler bitti.');
    roster(h, 0);
    h.observe({ type: 'result' });
    await advance(BACKGROUND_WAKE_MS + 5_000, 1_000);
    expect(doneTexts(delivered)).toHaveLength(2);
    expect((await state()).children[SID].row).toBe('done');
  });
});

describe('a child with a task is done when its task says so (owner 2026-12-18: one job said done 12 times)', { timeout: 60_000 }, () => {
  const setTask = (status: string) => writeFileSync(join(root, 'state', 'is-x.md'), `---\nid: is-x\nname: is x\nstatus: ${status}\n---\n`);
  const withTask = async () => {
    const r = await boot(jsonl(text('Başladım.', Date.now() - 1000)));
    setTask('in_progress');
    await writeSuper(root, (d) => { d.children[SID].task = 'is-x'; });
    return r;
  };
  const turn = async (h: ChatHandle, t: string) => {
    say(h, t);
    h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
  };

  it('turn ends while the task is in progress are progress; the review status gives ONE done carrying the unread turns', async () => {
    const { h, delivered } = await withTask();
    for (let i = 0; i < 4; i += 1) await turn(h, `Ara rapor ${i}.`);
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(0);
    expect((await state()).children[SID].row).toBe('working');
    setTask('in_review');
    await turn(h, 'Bitti, inceleme bekliyor.');
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    expect((await state()).children[SID].row).toBe('done');
  });

  it('a prompted turn (a message starting with a slash too) is a result even while the task is open, and an error turn is never swallowed', async () => {
    const { h, delivered } = await withTask();
    h.userSent('/goal-skill devam');
    await turn(h, 'Cevabım şu.');
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(1);
    say(h, 'Hata.');
    h.observe({ type: 'result', is_error: true });
    await advance(DONE_SETTLE_MS + 3_000, 1_000);
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect((await state()).queue.some((q) => q.sessionId === SID && q.kind === 'stuck')).toBe(true);
  });

  it('the wake turn after a prompted answer is no progress: the answer is not hidden behind it', async () => {
    const { h, delivered } = await withTask();
    h.userSent('Şunu sorayım.');
    say(h, 'Cevap.');
    h.observe({ type: 'result' });
    // Its done has not reached the Super yet when the CLI wakes it by itself.
    await advance(1_000, 500);
    await turn(h, 'Uyandım, devam.');
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered).length).toBeGreaterThanOrEqual(1);
    expect((await state()).children[SID].row).toBe('done');
  });

  it('a task nobody moves does not hold the child for good: the end is delivered after the wait limit', async () => {
    const { h, delivered } = await withTask();
    await turn(h, 'Ara rapor.');
    expect(doneTexts(delivered)).toHaveLength(0);
    await advance(WAIT_RESULT_MAX_MS + 60_000, 30_000);
    await turn(h, 'Hâlâ aynı.');
    await advance(2 * STALE_SWEEP_MS, 5_000);
    expect(doneTexts(delivered)).toHaveLength(1);
  });
});
