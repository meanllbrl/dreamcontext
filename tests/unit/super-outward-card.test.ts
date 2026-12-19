/**
 * K4 (Kitup paywall diagnosis, 16-18 Dec 2026): an outward step the owner approved passes the
 * gate, and nothing else does. Replayed with a fictional project (acme / Orbit):
 *
 *  - 16-17 Dec: his card said "Yönetici yetkisiyle birleştir"; the gate refused every `--admin`,
 *    he got a terminal command and ran it himself ~22 h later. Now: `super ask --step` shows the
 *    exact command, his tap on its first option is recorded on the card by the server, and
 *    `delegate --outward <that command> --card <id>` passes, once, for that PR only.
 *  - 18 Dec: he wrote "onay veriyorum" (Slack) and the merge stayed shut because the gate only knew
 *    "birleştir/merge". Now a plain yes of his, written while the step card was open, passes a
 *    step without --admin; his message naming the PR's number with "canlıya al" names the merge.
 *  - Refused: a message never opens --admin; a card's approval moves to no other command or PR,
 *    is used once; another pick, a no or a conditional answer approves nothing; force, --auto and
 *    a push onto the default branch stay shut on every source; the Super's own words count nowhere.
 *
 * Scratch HOME and vault; real registry, inbox, verbs and answer function.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/outward-card-home-`);
});

/** The window opening a delegated child: answered here, and the prompt it was handed kept. */
const sent = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock('../../src/lib/window-control.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/window-control.js')>();
  return {
    ...real,
    sendSuperCommand: async (...a: Parameters<typeof real.sendSuperCommand>) => {
      if (a[1] !== 'delegate') return real.sendSuperCommand(...a);
      sent.prompts.push(String((a[2] as { prompt?: unknown }).prompt ?? ''));
      return { ok: true, result: { sessionId: `child-${sent.prompts.length}` } };
    },
  };
});

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { MAX_ASK_BODY, emptySuperState, msgRef, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, _superInboxDrained, markSuperEventTurn, setMemberGateForTest, superOwnerOwes, wireSuperInbox } from '../../src/lib/super/inbox.js';
import { openMessageDebt } from '../../src/lib/super/owed.js';
import { cardCovers, messageCovers, outwardLine, requestOutwardLine, sanitizeOutward } from '../../src/lib/super/outward.js';
import { cardGrant, recordStepPick, stepAnswerOf, stepApproval, stepCard } from '../../src/lib/super/step-card.js';
import { _resetOwnerAnswers, answerOwnerItem } from '../../src/lib/super/answer.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb, setTeamAskRouteForTest } from '../../src/server/routes/super.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { _resetDelegating } from '../../src/lib/super/delegating.js';
import { _resetOwnerQuestions } from '../../src/lib/super/owner-question.js';

let dir: string;
let root: string;
const MAIN = 'sess-main-card-1';

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
async function verb(name: string, body: Record<string, unknown>, session = MAIN, superId?: `m:${string}`): Promise<{ status: number; json: Record<string, unknown> }> {
  const out = { status: 0, json: {} as Record<string, unknown> };
  const r = out as unknown as ServerResponse;
  (r as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (r as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  (r as unknown as { setHeader: () => void }).setHeader = () => {};
  const token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId: session, mode: 'super', ...(superId ? { superId } : {}) }).token;
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return out;
}
const main = () => readSuperState(root);
const job = { model: 'sonnet', prompt: 'Read and follow _dream_context/tmp/super-prompts/orbit-merge/brief.md', brief: 'Orbit merge · basic sonnet/medium', mode: 'basic' };

const ADMIN_STEP = 'gh pr merge 242 --squash --admin';
const PLAIN_STEP = 'gh pr merge 77 --squash';
const QUESTION = 'Orbit PR dalı korumalı: yönetici yetkisiyle birleştireyim mi?';

/** The Super opens a step card the way the CLI sends it. */
async function stepAsk(step: string, options = ['Yönetici yetkisiyle birleştir', 'Bekle'], question = QUESTION): Promise<string> {
  const r = await verb('ask', { ask: { title: 'Orbit merge', questions: [{ question, options: options.map((label) => ({ label })) }] }, step });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return (r.json.result as { item: string }).item;
}
const cardOf = async (id: string) => (await main()).queue.find((q) => q.id === id) as SuperQueueItem;

beforeEach(() => {
  setTeamAskRouteForTest('request');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'outward-card-')));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  sent.prompts.length = 0;
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  _resetDelegating();
  _resetOwnerQuestions();
  _resetOwnerAnswers();
  setMemberGateForTest(null);
  wireSuperInbox();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true }));
  createAgent(root, { slug: 'rota', title: 'Rota Planner', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
});
afterEach(async () => {
  await _superInboxDrained();
  markSuperEventTurn(MAIN, false);
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('16-17 Dec replay: "Yönetici yetkisiyle birleştir" on his card', () => {
  it('the card shows the exact command; his tap grants it to the child, for that PR only, once', async () => {
    const id = await stepAsk(ADMIN_STEP);
    const card = await cardOf(id);
    expect(card.step).toEqual({ command: ADMIN_STEP, label: 'Yönetici yetkisiyle birleştir' });
    expect(card.ask?.body).toContain(`\`${ADMIN_STEP}\``);
    expect(card.ask?.body).toContain('Runs if you pick “Yönetici yetkisiyle birleştir”');

    // Before his answer nothing passes; a message never opens --admin (the old 22-hour wall).
    const early = await verb('delegate', { ...job, outward: ADMIN_STEP, card: id });
    expect(early.status).toBe(400);
    expect(early.json.error).toBe('outward_needs_owner');
    expect(sent.prompts).toHaveLength(0);

    // His tap on the bar (the same function Telegram's and the phone's buttons call).
    const a = await answerOwnerItem(root, { record: 'main', item: id, via: 'bar', answer: { kind: 'question', answers: { [QUESTION]: 'Yönetici yetkisiyle birleştir' } } });
    expect(a).toEqual({ ok: true, outcome: 'answered' });
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'tap' });

    // Another PR or another command on the same card: refused.
    const other = await verb('delegate', { ...job, outward: 'gh pr merge 243 --squash --admin', card: id });
    expect(other.status).toBe(400);
    expect(String(other.json.message)).toContain('the card showed');

    const ok = await verb('delegate', { ...job, outward: ADMIN_STEP, card: id });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(sent.prompts).toHaveLength(1);
    const p = sent.prompts[0];
    expect(p).toContain('approved this exact command on his card (his own tap)');
    expect(p).toContain(`you may run exactly \`${ADMIN_STEP}\``);
    expect(p).toContain('covers --admin for this one PR only');
    expect(p).toContain('Never force-push');
    expect((await main()).children['child-1'].outward).toMatchObject({ source: 'card', card: id, by: 'tap', merge: { pr: 242, admin: true } });

    // One card, one step.
    const again = await verb('delegate', { ...job, prompt: `${job.prompt} (again)`, outward: ADMIN_STEP, card: id });
    expect(again.status).toBe(400);
    expect(String(again.json.message)).toContain('already went to a job');
    expect(sent.prompts).toHaveLength(1);
  });

  it('the Mac card and Telegram send his pick as his message: recorded on the card the same way', async () => {
    const id = await stepAsk(ADMIN_STEP);
    const s = await main();
    recordStepPick(s, `[super answer] item=${id}\nUser has answered your questions: ${JSON.stringify(QUESTION)}=${JSON.stringify('Yönetici yetkisiyle birleştir')}. You can now continue with the user's answers in mind.`, Date.now() + 1);
    expect(s.queue.find((q) => q.id === id)?.step?.ok).toMatchObject({ by: 'tap' });
    // His other pick is a no; "unclear" and "already" are no pick at all.
    const t = await main();
    recordStepPick(t, `[super answer] item=${id} unclear\nHe could not tell.`, Date.now() + 1);
    expect(t.queue.find((q) => q.id === id)?.step).toEqual({ command: ADMIN_STEP, label: 'Yönetici yetkisiyle birleştir' });
    recordStepPick(t, `[super answer] item=${id}\nUser has answered your questions: ${JSON.stringify(QUESTION)}=${JSON.stringify('Bekle')}.`, Date.now() + 1);
    expect(t.queue.find((q) => q.id === id)?.step?.no).toBe(true);
  });

  it('his written message, recorded by the server, reaches the card through the intake itself', async () => {
    const id = await stepAsk(ADMIN_STEP);
    await new Promise((r) => setTimeout(r, 2));
    await superOwnerOwes(MAIN, `[super answer] item=${id}\nUser has answered your questions: ${JSON.stringify(QUESTION)}=${JSON.stringify('Yönetici yetkisiyle birleştir')}. You can now continue with the user's answers in mind.`);
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'tap' });
  });
});

describe('18 Dec replay: "onay veriyorum" while the step card is open', () => {
  it('a plain yes of his passes a step without --admin', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], 'Orbit PR 77 birleştirilsin mi?');
    await new Promise((r) => setTimeout(r, 2));
    // His Slack/Telegram message, as the intake records it, with the card open beside it.
    await superOwnerOwes(MAIN, 'onay veriyorum', Date.now(), null, [], [id]);
    const ok = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(sent.prompts[0]).toContain('said a plain yes to the card that showed him this exact command');
    expect((await main()).children['child-1'].outward).toMatchObject({ source: 'card', by: 'words', ref: msgRef('onay veriyorum') });
  });

  it('a plain yes never opens --admin: that needs his tap', async () => {
    const id = await stepAsk(ADMIN_STEP);
    await new Promise((r) => setTimeout(r, 2));
    await superOwnerOwes(MAIN, 'onay veriyorum', Date.now(), null, [], [id]);
    const r = await verb('delegate', { ...job, outward: ADMIN_STEP, card: id });
    expect(r.status).toBe(400);
    expect(String(r.json.message)).toContain('--admin passes only on his tap');
    // Typed in the card's own box: still words, still no --admin.
    expect(await answerOwnerItem(root, { record: 'main', item: id, via: 'telegram', answer: { kind: 'ask', text: 'evet' } })).toEqual({ ok: true, outcome: 'answered' });
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'words' });
    expect((await verb('delegate', { ...job, outward: ADMIN_STEP, card: id })).status).toBe(400);
  });

  it('his message naming the PR number with "canlıya al" names the merge; a bare yes with no card does not', async () => {
    markSuperEventTurn(MAIN, true);
    const s = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as SuperState;
    openMessageDebt(s, "77'yi canlıya al", Date.now(), msgRef("77'yi canlıya al"));
    openMessageDebt(s, 'onay veriyorum', Date.now(), msgRef('onay veriyorum'));
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(s));
    resetSuperIndex();
    expect((await verb('delegate', { ...job, outward: PLAIN_STEP, origin: msgRef("77'yi canlıya al") })).status).toBe(200);
    const bare = await verb('delegate', { ...job, prompt: `${job.prompt} 2`, outward: PLAIN_STEP, origin: msgRef('onay veriyorum') });
    expect(bare.status).toBe(400);
    expect(String(bare.json.message)).toContain('open a step card instead');
  });
});

describe('refused, whatever the wording', () => {
  it('another pick, a no, or a conditional yes approves nothing', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], 'Orbit PR 77 birleştirilsin mi?');
    expect(await answerOwnerItem(root, { record: 'main', item: id, via: 'bar', answer: { kind: 'question', answers: { 'Orbit PR 77 birleştirilsin mi?': 'Bekle' } } })).toEqual({ ok: true, outcome: 'answered' });
    expect((await cardOf(id)).step?.no).toBe(true);
    const r = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(r.status).toBe(400);
    expect(String(r.json.message)).toContain('did not approve');

    const step = { command: PLAIN_STEP, label: 'Birleştir' };
    expect(stepAnswerOf(step, { kind: 'ask', text: 'evet ama önce testleri çalıştır' })).toBeNull();
    expect(stepAnswerOf(step, { kind: 'ask', text: 'hayır' })).toEqual({ no: true });
    expect(stepAnswerOf(step, { kind: 'question', answers: { q: 'Birleştir' } })).toMatchObject({ ok: { by: 'tap' } });
  });

  it('the Super\'s own words never approve: queue answer text, or a message of his written before the card', async () => {
    const s = { ...emptySuperState(), session: MAIN, enabled: true };
    const item: SuperQueueItem = { id: 'q-card-1', sessionId: MAIN, kind: 'ask', state: 'escalated', createdAt: 1_000, step: { command: PLAIN_STEP, label: 'Birleştir' } };
    s.queue.push(item);
    // A yes written BEFORE the card was born, though recorded beside it, is no answer to it.
    openMessageDebt(s, 'evet', 500, msgRef('evet')).asks = ['q-card-1'];
    expect(stepApproval(s, item)).toBeNull();
    expect(cardGrant(s, 'q-card-1', PLAIN_STEP)).toMatchObject({ error: 'outward_needs_owner' });
  });

  it('a step card never shows force, --auto, a local merge, a default-branch push or a substitution', () => {
    for (const bad of [
      'git push --force origin release/orbit', 'git push origin +release/orbit', 'git push origin HEAD:main', 'gh pr merge 5 --squash --auto',
      'gh pr merge 5 --admin --squash', 'git merge release/orbit', 'gh pr merge $(cat n) --squash', 'gh api repos/x --admin', 'git push origin --mirror',
    ]) expect(cardCovers(bad).ok, bad).toBe(false);
    expect(cardCovers(ADMIN_STEP)).toEqual({ ok: true, merge: { pr: 242, method: 'squash', admin: true } });
    expect(cardCovers('gh pr merge 9 --rebase --delete-branch --admin')).toEqual({ ok: true, merge: { pr: 9, method: 'rebase', deleteBranch: true, admin: true } });
    expect(cardCovers('git push origin release/orbit')).toEqual({ ok: true });
  });

  it('super ask --step refuses a command no card may show, and a card his tap could not mean', async () => {
    const force = await verb('ask', { text: 'Push it?', options: ['Push', 'Wait'], step: 'git push --force origin release/orbit' });
    expect(force.status).toBe(400);
    expect(force.json.error).toBe('outward_out_of_scope');
    const one = await verb('ask', { text: 'Merge it?', options: ['Merge'], step: PLAIN_STEP });
    expect(one.status).toBe(400);
    expect(one.json.error).toBe('invalid_step');
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'x' }, { label: 'y' }] }, { question: 'b?', options: [] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', multiSelect: true, options: [{ label: 'x' }, { label: 'y' }] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'x' }, { label: 'y' }] }], body: 'b'.repeat(MAX_ASK_BODY) }, PLAIN_STEP)).toMatchObject({ ok: false });
  });

  it('a message never opens --admin, whatever it says; the merge-word rule is otherwise unchanged', () => {
    expect(messageCovers(ADMIN_STEP, 'Yönetici yetkisiyle birleştir').ok).toBe(false);
    expect(messageCovers('gh pr merge 3 --squash', 'birleştir')).toEqual({ ok: true, merge: { pr: 3, method: 'squash' } });
    expect(messageCovers('gh pr merge 3075 --squash', "3075'i canlıya al").ok).toBe(true);
    expect(messageCovers('gh pr merge 3075 --squash', '#3075 onaylıyorum').ok).toBe(true);
    expect(messageCovers('gh pr merge 3075 --squash', "3075'i canlıya alma").ok).toBe(false);
    expect(messageCovers('gh pr merge 3075 --squash', "3075'i yayınlama").ok).toBe(false);
    expect(messageCovers('gh pr merge 3075 --squash', '3076 onayla').ok).toBe(false);
    expect(messageCovers('gh pr merge 3075 --squash', 'canlıya al').ok).toBe(false);
    expect(messageCovers('gh pr merge 3075 --squash', 'onay veriyorum').ok).toBe(false);
  });

  it('a stored card grant is re-checked whole: a hand edit never adds --admin or moves it', () => {
    const g = { source: 'card', step: ADMIN_STEP, card: 'q1', by: 'tap', merge: { pr: 242, method: 'squash', admin: true } };
    expect(sanitizeOutward(g)).toEqual(g);
    expect(sanitizeOutward({ ...g, by: 'words' })).toBeUndefined();
    expect(sanitizeOutward({ ...g, merge: { pr: 243, method: 'squash', admin: true } })).toBeUndefined();
    expect(sanitizeOutward({ source: 'card', step: PLAIN_STEP, card: 'q1', by: 'tap', merge: { pr: 77, method: 'squash', admin: true } })).toBeUndefined();
    expect(sanitizeOutward({ source: 'card', step: 'git push --force origin x', card: 'q1', by: 'tap' })).toBeUndefined();
    expect(sanitizeOutward({ source: 'msg', step: ADMIN_STEP, ref: 'abc123', merge: { pr: 242, method: 'squash', admin: true } })).toBeUndefined();
    expect(outwardLine(g as Parameters<typeof outwardLine>[0])).toContain(`\`${ADMIN_STEP}\``);
  });
});

describe('the approval rides the job to a member (18 Dec: the member could not see his card)', () => {
  it('team ask --outward --card puts it on the request; the member passes exactly it to its child', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], 'Orbit PR 77 birleştirilsin mi?');
    expect(await answerOwnerItem(root, { record: 'main', item: id, via: 'bar', answer: { kind: 'question', answers: { 'Orbit PR 77 birleştirilsin mi?': 'Birleştir' } } })).toEqual({ ok: true, outcome: 'answered' });
    const r = await verb('team-ask', { member: 'rota', text: 'Merge Orbit PR 77 and check the live page.', brief: 'merge', outward: PLAIN_STEP, card: id });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const rota = await readSuperState(root, 'm:rota');
    const request = rota.queue.find((q) => q.kind === 'request') as SuperQueueItem;
    expect(request.outward).toMatchObject({ source: 'card', step: PLAIN_STEP, card: id, by: 'tap' });
    expect(requestOutwardLine(request.id, request.outward!)).toContain(`--for ${request.id} --outward`);
    expect((await cardOf(id)).step?.used).toBeGreaterThan(0);
    // The card went to that job: no second one.
    const again = await verb('team-ask', { member: 'rota', text: 'Merge it again.', brief: 'again', outward: PLAIN_STEP, card: id });
    expect(again.status).toBe(400);

    // The member's child: exactly the request's step, nothing wider.
    const session = rota.session as string;
    const wider = await verb('delegate', { ...job, for: request.id, outward: 'gh pr merge 78 --squash' }, session, 'm:rota');
    expect(wider.status).toBe(400);
    const child = await verb('delegate', { ...job, for: request.id, outward: PLAIN_STEP }, session, 'm:rota');
    expect(child.status, JSON.stringify(child.json)).toBe(200);
    expect(sent.prompts.at(-1)).toContain(`you may run exactly \`${PLAIN_STEP}\``);
  });
});
