/**
 * K4 (Kitup paywall diagnosis, 16-18 Dec 2026): an outward step the owner approved passes the
 * gate, and nothing else does. Replayed with a fictional project (acme / Orbit):
 *
 *  - 16-17 Dec: his card said "Yönetici yetkisiyle birleştir"; the gate refused every `--admin`,
 *    he got a terminal command and ran it himself ~22 h later. Now: `super ask --approve` shows the
 *    exact command (in his language), his tap on its first option is recorded on the card by the
 *    server from a surface it proved his, and `delegate --outward <that command> --card <id>`
 *    passes, once, for that PR only.
 *  - 18 Dec: he wrote "onay veriyorum" (Telegram) and the merge stayed shut because the gate only
 *    knew "birleştir/merge". Now his plain yes, in his own proven words while the step card is the
 *    ONE question open beside it, is recorded on the card at intake and passes a step without
 *    --admin, even after the Super closed the card. (Slack room messages are no consent anywhere,
 *    `superOwnerWordsOf`: on Slack he taps the card.)
 *  - Refused (round 2): text in the chat (a window send of the Super's own, a card answer's text)
 *    never approves; a yes with two questions open approves neither; a later no takes back an unused
 *    approval; a pick with a condition approves nothing; one card goes to one job even when two
 *    calls race or the history is pruned; a message never opens --admin and "canlıya al" / "onayla"
 *    names no merge; force, --auto and a push onto the default branch stay shut on every source.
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
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superKey } from '../../src/lib/super/store.js';
import { MAX_ASK_BODY, aboutHeads, emptySuperState, msgRef, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, _superInboxDrained, noteMemberToMain, syncMemberMirrors, markSuperEventTurn, noteSuperOwnerMsg, superAskOthers, superOthersWork, ownerAbouts, setMemberGateForTest, superOwnerOwes, superStepTargets, wireSuperInbox, writeSuper } from '../../src/lib/super/inbox.js';
import { openMessageDebt } from '../../src/lib/super/owed.js';
import { cardCovers, messageCovers, othersJobLine, outwardLine, requestOutwardLine, sanitizeOutward } from '../../src/lib/super/outward.js';
import { cardGrant, recordStepWords, stepAnswerOf, stepCard } from '../../src/lib/super/step-card.js';
import { _resetOwnerAnswers, answerOwnerItem, recordStepAnswer } from '../../src/lib/super/answer.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { quotedData } from '../../src/lib/telegram/inbound.js';
import { handleSuperVerb, setTeamAskRouteForTest, _setStepCardBetaForTests } from '../../src/server/routes/super.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { _resetDelegating } from '../../src/lib/super/delegating.js';
import { othersJobAt } from '../../src/lib/slack/as-owner.js';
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
  (r as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; (r as unknown as { statusCode: number }).statusCode = s; };
  (r as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  (r as unknown as { setHeader: () => void }).setHeader = () => {};
  (r as unknown as { statusCode: number }).statusCode = 200;
  const token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId: session, mode: 'super', ...(superId ? { superId } : {}) }).token;
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return out;
}
const main = () => readSuperState(root);
const job = { model: 'sonnet', prompt: 'Read and follow _dream_context/tmp/super-prompts/orbit-merge/brief.md', brief: 'Orbit merge · basic sonnet/medium', mode: 'basic' };

const ADMIN_STEP = 'gh pr merge 242 --squash --admin';
const PLAIN_STEP = 'gh pr merge 77 --squash';
const QUESTION = 'Orbit PR dalı korumalı: yönetici yetkisiyle birleştireyim mi?';
const Q77 = 'Orbit PR 77 birleştirilsin mi?';
const tick = () => new Promise((r) => setTimeout(r, 2));

/** The Super opens a step card the way the CLI sends it. */
async function stepAsk(step: string, options = ['Yönetici yetkisiyle birleştir', 'Bekle'], question = QUESTION): Promise<string> {
  const r = await verb('ask', { ask: { title: 'Orbit merge', questions: [{ question, options: options.map((label) => ({ label })) }] }, approve: step });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  await tick();
  return (r.json.result as { item: string }).item;
}
const cardOf = async (id: string) => (await main()).queue.find((q) => q.id === id) as SuperQueueItem;
/** His message through the intake, as agent-chat runs it for his own proven words: the questions
 *  it speaks to read at intake (`superStepTargets`), then the debt write (`superOwnerOwes`). */
async function ownWords(text: string, ref: string | null = null): Promise<void> {
  await superOwnerOwes(MAIN, text, Date.now(), ref, [], [], superStepTargets(MAIN, ownerAbouts(text, aboutHeads(text))));
}
const cardAnswerText = (id: string, pick: string, q = QUESTION) => `[super answer] item=${id}\nUser has answered your questions: ${JSON.stringify(q)}=${JSON.stringify(pick)}. You can now continue with the user's answers in mind.`;

function writeState(edit: (s: SuperState) => void): void {
  const s = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as SuperState;
  edit(s);
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(s));
  resetSuperIndex();
}

beforeEach(() => {
  // The step card is on the Beta channel only (stable cut 2026-12-21): these tests run on Beta.
  _setStepCardBetaForTests(() => true);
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
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true, ownerLanguage: 'Turkish' }));
  createAgent(root, { slug: 'rota', title: 'Rota Planner', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
});
afterEach(async () => {
  _setStepCardBetaForTests(null);
  await _superInboxDrained();
  markSuperEventTurn(MAIN, false);
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('16-17 Dec replay: "Yönetici yetkisiyle birleştir" on his card', () => {
  it('the card shows the exact command in his language; his tap grants it to the child, for that PR only, once', async () => {
    const id = await stepAsk(ADMIN_STEP);
    const card = await cardOf(id);
    expect(card.step).toEqual({ command: ADMIN_STEP, label: 'Yönetici yetkisiyle birleştir' });
    expect(card.ask?.body).toContain(`\`${ADMIN_STEP}\``);
    expect(card.ask?.body).toContain('“Yönetici yetkisiyle birleştir” seçersen şu komut çalışır:');
    expect(card.ask?.body).not.toContain('Runs if you pick');

    // Before his answer nothing passes; a message never opens --admin (the old 22-hour wall).
    const early = await verb('delegate', { ...job, outward: ADMIN_STEP, card: id });
    expect(early.status).toBe(400);
    expect(early.json.error).toBe('outward_needs_owner');
    expect(sent.prompts).toHaveLength(0);

    // His tap on the Mac card / bar (the owner-answer route; the phone and member mirrors call the same function).
    const a = await answerOwnerItem(root, { record: 'main', item: id, via: 'chat', answer: { kind: 'question', answers: { [QUESTION]: 'Yönetici yetkisiyle birleştir' } } });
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
    expect((await cardOf(id)).step?.used).toBeGreaterThan(0);

    // One card, one step.
    const again = await verb('delegate', { ...job, prompt: `${job.prompt} (again)`, outward: ADMIN_STEP, card: id });
    expect(again.status).toBe(400);
    expect(String(again.json.message)).toContain('already went to a job');
    expect(sent.prompts).toHaveLength(1);
  });

  it('an English owner reads the line in English', async () => {
    writeState((s) => { s.ownerLanguage = 'English'; });
    const id = await stepAsk(PLAIN_STEP, ['Merge', 'Wait'], 'Merge Orbit PR 77?');
    expect((await cardOf(id)).ask?.body).toContain('Runs if you pick “Merge”:');
  });

  it('a Telegram tap is recorded by the server before its text goes; a pick with a note is a condition', async () => {
    const id = await stepAsk(ADMIN_STEP);
    await recordStepAnswer(root, 'main', id, { kind: 'question', answers: { [QUESTION]: 'Yönetici yetkisiyle birleştir' } });
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'tap' });
    expect((await verb('queue-answer', { item: id, text: 'Yönetici yetkisiyle birleştir' })).status).toBe(200);

    const id2 = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    await recordStepAnswer(root, 'main', id2, { kind: 'question', answers: { [Q77]: 'Birleştir - CI yeşilse' } });
    expect((await cardOf(id2)).step).toMatchObject({ no: true });
    expect((await cardOf(id2)).step?.ok).toBeUndefined();
    expect(String((await verb('delegate', { ...job, outward: PLAIN_STEP, card: id2 })).json.message)).toContain('condition');
  });

  it('chat text never approves: the Super\'s own window send of a card answer, even beside the card', async () => {
    const id = await stepAsk(ADMIN_STEP);
    // What `window send <its own tab> '[super answer] …'` produces: classified as no proven words…
    await superOwnerOwes(MAIN, cardAnswerText(id, 'Yönetici yetkisiyle birleştir'));
    // …and even if it were read as his words, a card answer's text is never an approval.
    await superOwnerOwes(MAIN, cardAnswerText(id, 'Yönetici yetkisiyle birleştir', 'Onay?'), Date.now(), null, [], [], { targets: [id], plain: true });
    expect((await cardOf(id)).step?.ok).toBeUndefined();
    expect((await verb('delegate', { ...job, outward: ADMIN_STEP, card: id })).status).toBe(400);
  });

  it('the intake only passes his own proven words to the step card (agent-chat wiring)', () => {
    const chat = readFileSync(join(__dirname, '../../src/server/routes/agent-chat.ts'), 'utf-8');
    expect(chat).toMatch(/const stepWords = isSuper && ownWords && words !== null \? superStepTargets\(chatRegistryId, abouts\) : null;/);
    expect(chat).toMatch(/superOwnerOwes\(chatRegistryId, text, Date\.now\(\), tgRef, ownerPicturePaths\(text, contextRoot\), asksBeside, stepWords, roomOf\(text\)\)/);
    // A room message (Slack) is never his consent (`superOwnerWordsOf`), so `words` is null for it.
    expect(chat).toMatch(/if \(turn\.telegram === 'room-request'\) return null;/);
  });
});

describe('18 Dec replay: "onay veriyorum" while the step card is open', () => {
  it('his plain yes, recorded at intake, passes a step without --admin even after the Super closed the card', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    await ownWords('onay veriyorum');
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'words', ref: msgRef('onay veriyorum') });
    // The Super does what `<super-ask-still-open>` tells it: closes the card with his words.
    const closed = await verb('queue-answer', { item: id, text: 'onay veriyorum' });
    expect(closed.status, JSON.stringify(closed.json)).toBe(200);
    expect((await cardOf(id)).state).toBe('done');
    const ok = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(sent.prompts[0]).toContain('said a plain yes to the card that showed him this exact command');
    expect((await main()).children['child-1'].outward).toMatchObject({ source: 'card', by: 'words', ref: msgRef('onay veriyorum') });
  });

  it('a plain yes never opens --admin: that needs his tap', async () => {
    const id = await stepAsk(ADMIN_STEP);
    await ownWords('onay veriyorum');
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'words' });
    const r = await verb('delegate', { ...job, outward: ADMIN_STEP, card: id });
    expect(r.status).toBe(400);
    expect(String(r.json.message)).toContain('--admin passes only on his tap');
  });

  it('a yes with two questions open approves neither; a yes then a no takes the approval back', async () => {
    const a = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    // Another question open beside it (the Super's earlier one, still waiting on him).
    await writeSuper(root, (s) => { s.queue.push({ id: 'q-other-1', sessionId: MAIN, kind: 'ask', state: 'escalated', createdAt: Date.now() - 60_000, ownerText: 'Testleri yeniden koşayım mı?' }); });
    await tick();
    await ownWords('evet');
    expect((await cardOf(a)).step?.ok).toBeUndefined();

    // One open: his yes lands on it; his "hayır" after it (nothing else open) takes it back.
    await writeSuper(root, (s) => { const q = s.queue.find((x) => x.id === 'q-other-1'); if (q) q.state = 'done'; });
    await tick();
    await ownWords('onay veriyorum');
    expect((await cardOf(a)).step?.ok).toMatchObject({ by: 'words' });
    await verb('queue-answer', { item: a, text: 'onay veriyorum' });
    await tick();
    await ownWords('hayır');
    expect((await cardOf(a)).step).toMatchObject({ no: true });
    expect((await cardOf(a)).step?.ok).toBeUndefined();
    expect((await verb('delegate', { ...job, outward: PLAIN_STEP, card: a })).status).toBe(400);
  });

  it('a yes written ABOUT something else (a reply, an agenda line) never lands on the open step card', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    // His agenda line "write about this" on a task, then a reply to another card already closed.
    expect(superStepTargets(MAIN, [{ kind: 'task', id: 'orbit-pricing' }])).toEqual({ targets: [], plain: false });
    await superOwnerOwes(MAIN, 'evet', Date.now(), null, [], [], { targets: [], plain: false });
    await superOwnerOwes(MAIN, 'evet bunu yap', Date.now(), null, [], [], superStepTargets(MAIN, [{ kind: 'item', id: 'q-closed-old' }]));
    expect((await cardOf(id)).step?.ok).toBeUndefined();
    // A Telegram ↩ the hub could not map to a card (no header, the replied message quoted): the
    // quote is more than a yes, so nothing is recorded.
    const quote = `\n\n${quotedData('Yanıtlanan mesaj', `Kitup PR 77 birleştirilsin mi? ${'Ödeme ekranı düzeltmesi hazır. '.repeat(14)}`)}`;
    // (Another quote: the same text again would be one resubmitted message, one debt.)
    await superOwnerOwes(MAIN, `onay veriyorum\n\n${quotedData('Yanıtlanan mesaj', 'Dünkü rapor hazır.')}`, Date.now(), null, [], [], { targets: [id], plain: true });
    expect((await cardOf(id)).step?.ok).toBeUndefined();
    // Written about THIS card (his Telegram ↩ on the card's own message, which arrives quoted, the
    // quote past the gist's 300 characters): his words land.
    expect(superStepTargets(MAIN, [{ kind: 'item', id }])).toEqual({ targets: [id], plain: false });
    await superOwnerOwes(MAIN, `onay veriyorum${quote}`, Date.now(), null, [], [], superStepTargets(MAIN, [{ kind: 'item', id }]));
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'words' });
    // A no about something else never takes it back.
    await superOwnerOwes(MAIN, 'hayır', Date.now(), null, [], [], { targets: [], plain: false });
    expect((await cardOf(id)).step?.ok).toMatchObject({ by: 'words' });
  });

  it('a yes written before the card was born is no answer to it, and the debt ledger never approves', () => {
    const s: SuperState = { ...emptySuperState(), session: MAIN, enabled: true };
    const item: SuperQueueItem = { id: 'q-card-1', sessionId: MAIN, kind: 'ask', state: 'escalated', createdAt: 1_000, step: { command: PLAIN_STEP, label: 'Birleştir' } };
    s.queue.push(item);
    recordStepWords(s, 'evet', ['q-card-1'], msgRef('evet'), 500);
    expect(item.step?.ok).toBeUndefined();
    // A msg debt holding the card beside a yes (round 1's derivation) grants nothing.
    openMessageDebt(s, 'evet', 2_000, msgRef('evet')).asks = ['q-card-1'];
    expect(cardGrant(s, 'q-card-1', PLAIN_STEP)).toMatchObject({ error: 'outward_needs_owner' });
  });
});

describe('refused, whatever the wording', () => {
  it('another pick, a no, a typed condition or a pick with a note approves nothing', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    expect(await answerOwnerItem(root, { record: 'main', item: id, via: 'bar', answer: { kind: 'question', answers: { [Q77]: 'Bekle' } } })).toEqual({ ok: true, outcome: 'answered' });
    expect((await cardOf(id)).step?.no).toBe(true);
    const r = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(r.status).toBe(400);
    expect(String(r.json.message)).toContain('no plain approval');

    const step = { command: PLAIN_STEP, label: 'Birleştir' };
    expect(stepAnswerOf(step, { kind: 'ask', text: 'evet ama önce testleri çalıştır' })).toEqual({ no: true });
    expect(stepAnswerOf(step, { kind: 'ask', text: 'hayır' })).toEqual({ no: true });
    expect(stepAnswerOf(step, { kind: 'question', answers: { q: 'Birleştir' } })).toMatchObject({ ok: { by: 'tap' } });
    expect(stepAnswerOf(step, { kind: 'question', answers: { q: 'Birleştir - CI yeşilse' } })).toEqual({ no: true });
    expect(stepAnswerOf(step, { kind: 'question', answers: { q: 'evet' } })).toMatchObject({ ok: { by: 'words' } });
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

  it('super ask --approve refuses a command no card may show, and a card his tap could not mean', async () => {
    const force = await verb('ask', { text: 'Push it?', options: ['Push', 'Wait'], approve: 'git push --force origin release/orbit' });
    expect(force.status).toBe(400);
    expect(force.json.error).toBe('outward_out_of_scope');
    const one = await verb('ask', { text: 'Merge it?', options: ['Merge'], approve: PLAIN_STEP });
    expect(one.status).toBe(400);
    expect(one.json.error).toBe('invalid_step');
    const noFirst = await verb('ask', { ask: { questions: [{ question: Q77, options: [{ label: 'Hayır, bekle' }, { label: 'Birleştir' }] }] }, approve: PLAIN_STEP });
    expect(noFirst.status).toBe(400);
    expect(String(noFirst.json.message)).toContain('cannot read as a no');
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'x' }, { label: 'y' }] }, { question: 'b?', options: [] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', multiSelect: true, options: [{ label: 'x' }, { label: 'y' }] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'x' }, { label: 'x' }] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'Birleştir' }, { label: 'Tamam' }] }] }, PLAIN_STEP)).toMatchObject({ ok: false });
    expect(stepCard({ questions: [{ question: 'a?', options: [{ label: 'x' }, { label: 'y' }] }], body: 'b'.repeat(MAX_ASK_BODY) }, PLAIN_STEP)).toMatchObject({ ok: false });
  });

  it('a message never opens --admin and names a merge only by a merge word (no ship or approve verb)', () => {
    expect(messageCovers(ADMIN_STEP, 'Yönetici yetkisiyle birleştir').ok).toBe(false);
    expect(messageCovers('gh pr merge 3 --squash', 'birleştir')).toEqual({ ok: true, merge: { pr: 3, method: 'squash' } });
    for (const w of ["3075'i canlıya al", '#3075 onaylıyorum', '#3075 onaylandı mı?', '3075 yayınlanırsa haber ver', 'is #3075 approved?', 'onay veriyorum', 'canlıya al']) {
      expect(messageCovers('gh pr merge 3075 --squash', w).ok, w).toBe(false);
    }
  });

  it('--card without --outward is refused, never a job started with no grant', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    const r = await verb('delegate', { ...job, card: id });
    expect(r.status).toBe(400);
    expect(String(r.json.message)).toContain('--card goes with --outward');
    expect(sent.prompts).toHaveLength(0);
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

describe('one card, one step', () => {
  it('two delegates racing on one card: exactly one passes', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    await answerOwnerItem(root, { record: 'main', item: id, via: 'chat', answer: { kind: 'question', answers: { [Q77]: 'Birleştir' } } });
    const [x, y] = await Promise.all([
      verb('delegate', { ...job, prompt: `${job.prompt} A`, outward: PLAIN_STEP, card: id }),
      verb('delegate', { ...job, prompt: `${job.prompt} B`, outward: PLAIN_STEP, card: id }),
    ]);
    expect([x.status, y.status].filter((st) => st === 200)).toHaveLength(1);
    expect(Math.max(x.status, y.status)).toBeGreaterThanOrEqual(400);
    expect(sent.prompts).toHaveLength(1);
  });

  it('the card stays spent when the history that carried it is pruned', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    await answerOwnerItem(root, { record: 'main', item: id, via: 'chat', answer: { kind: 'question', answers: { [Q77]: 'Birleştir' } } });
    expect((await verb('pool-add', { ...job, outward: PLAIN_STEP, card: id })).status).toBe(200);
    writeState((s) => { s.pool = []; s.children = {}; });
    const again = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(again.status).toBe(400);
    expect(String(again.json.message)).toContain('already went to a job');
  });
});

describe('the approval rides the job to a member (18 Dec: the member could not see his card)', () => {
  it('team ask --outward --card puts it on the request; the member passes exactly it to ONE child', async () => {
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    expect(await answerOwnerItem(root, { record: 'main', item: id, via: 'bar', answer: { kind: 'question', answers: { [Q77]: 'Birleştir' } } })).toEqual({ ok: true, outcome: 'answered' });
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

    // The member's child: exactly the request's step, nothing wider, and only one child.
    const session = rota.session as string;
    const wider = await verb('delegate', { ...job, for: request.id, outward: 'gh pr merge 78 --squash' }, session, 'm:rota');
    expect(wider.status).toBe(400);
    const child = await verb('delegate', { ...job, for: request.id, outward: PLAIN_STEP }, session, 'm:rota');
    expect(child.status, JSON.stringify(child.json)).toBe(200);
    expect(sent.prompts.at(-1)).toContain(`you may run exactly \`${PLAIN_STEP}\``);
    const second = await verb('delegate', { ...job, prompt: `${job.prompt} 2`, for: request.id, outward: PLAIN_STEP }, session, 'm:rota');
    expect(second.status).toBe(400);
    expect(String(second.json.message)).toContain('already went to a job');
  });
});

/**
 * A job a teammate asked for in a channel stays marked as theirs wherever it goes, so what spends,
 * publishes or deletes in it asks the owner (izin-varsayilan, addition 1; the gate: owner-step.test.ts).
 */
describe('whose job it is travels with the job', () => {
  const REF = msgRef('Can: fiyat satırlarını düzelt');
  const theirTurn = () => noteSuperOwnerMsg(MAIN, REF, { words: 'fiyat satırlarını düzelt', own: false, others: true });
  const hisTurn = () => noteSuperOwnerMsg(MAIN, msgRef('devam et'), { words: 'devam et', own: true });
  const flag = async (id: string) => (await main()).children[id]?.others;

  it('a child started in their turn, the child that takes it over, and a restart in between', async () => {
    theirTurn();
    expect((await verb('delegate', job)).status).toBe(200);
    expect(await flag('child-1')).toBe(true);
    expect(othersJobAt(['child-1'])).toEqual({ granted: null });
    // The app restarted: nothing in memory says whose the work was; the record does.
    _resetSuperInbox(); wireSuperInbox(); resetSuperIndex();
    const s = await main();
    expect(superOthersWork(s, MAIN, [{ id: 'q1', sessionId: 'child-1', kind: 'finish' } as SuperQueueItem])).toBe(true);
    hisTurn();
    expect((await verb('delegate', { ...job, prompt: `${job.prompt} 2`, succeeds: 'child-1' })).status).toBe(200);
    expect(await flag('child-2')).toBe(true);
    // His own job is not marked.
    expect((await verb('delegate', { ...job, prompt: `${job.prompt} 3` })).status).toBe(200);
    expect(await flag('child-3')).toBeUndefined();
    expect(othersJobAt(['child-3'])).toBeNull();
  });

  it('words sent into a running child make it theirs, and nothing the Super sends in his turn makes it his again', async () => {
    hisTurn();
    await verb('delegate', job);
    theirTurn();
    await verb('send', { child: 'child-1', text: 'bir satır daha' });
    expect(await flag('child-1')).toBe(true);
    expect(othersJobAt(['child-1'])).not.toBeNull();
    hisTurn();
    await verb('send', { child: 'child-1', text: 'ne durumda?' });
    expect(await flag('child-1')).toBe(true);
    expect(othersJobAt(['child-1'])).not.toBeNull();
  });

  it('a question it asks keeps whose work it was asked in', async () => {
    theirTurn();
    const theirs = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    expect((await main()).queue.find((q) => q.id === theirs)?.others).toBe(true);
    expect(superAskOthers(MAIN, `[super answer] item=${theirs}`)).toBe(true);
    expect(superAskOthers(MAIN, '[super answer] item=yok')).toBeUndefined();
    await answerOwnerItem(root, { record: 'main', item: theirs, via: 'chat', answer: { kind: 'question', answers: { [Q77]: 'Bekle' } } });
    // His answer goes back as an item of the record: still their work, also read with no memory of the turn.
    const reply = (await main()).queue.find((q) => q.kind === 'reply' && q.answers === theirs)!;
    expect(reply.others).toBe(true);
    _resetSuperInbox();
    expect(superOthersWork(await main(), MAIN, [reply])).toBe(true);
    wireSuperInbox();
    await writeSuper(root, (s) => { for (const q of s.queue) if (q.id === theirs || q.id === reply.id) q.state = 'done'; });
    hisTurn();
    const his = await stepAsk('git push origin fiyat', ['Gönder', 'Bekle'], 'Göndereyim mi?');
    expect(superAskOthers(MAIN, `[super answer] item=${his}`)).toBe(false);
  });

  it('whatever comes back on a member\'s request of theirs is theirs too: an answer, a promised result, a cancel, a child\'s question', async () => {
    await writeSuper(root, 'm:rota', (s) => {
      s.session = 'm-1';
      s.children['kid'] = { sessionId: 'kid', brief: 'x', adopted: false, startedAt: 1, others: true } as never;
      const item = (id: string, more: object) => ({ id, sessionId: 'm-1', state: 'pending', createdAt: 1, text: 'x', ...more }) as SuperQueueItem;
      s.queue.push(
        item('q-req', { kind: 'request', others: true }), item('q-own', { kind: 'request' }), item('q-ask', { kind: 'ask', workOrigin: 'main:q-req', ownerText: 'x?' }),
        item('q-r1', { kind: 'reply', answers: 'q-ask', workOrigin: 'owner' }), item('q-r2', { kind: 'reply', workOrigin: 'main:q-req', promise: 'result' }), item('q-r3', { kind: 'reply', workOrigin: 'main:q-req', cancels: true }),
        item('q-kid', { kind: 'question', sessionId: 'kid', requestId: 'r' }), item('q-r4', { kind: 'reply', workOrigin: 'main:q-own' }),
      );
    });
    const q = (await readSuperState(root, 'm:rota')).queue;
    expect(q.filter((x) => x.others).map((x) => x.id)).toEqual(['q-req', 'q-ask', 'q-r1', 'q-r2', 'q-r3', 'q-kid']);
  });

  it('what crosses from a member\'s record into main\'s brings it along: its question, its note, a progress line', async () => {
    await writeSuper(root, 'm:rota', (s) => {
      s.session = 'm-1'; s.enabled = true;
      const ask = (id: string, more: object) => ({ id, sessionId: 'm-1', kind: 'ask', state: 'escalated', createdAt: 1, ownerText: `${id}?`, ...more }) as SuperQueueItem;
      s.queue.push(ask('q-theirs', { others: true }), ask('q-his', {}));
    });
    await syncMemberMirrors(superKey(root, 'm:rota'), await readSuperState(root, 'm:rota'));
    await writeSuper(root, (s) => {
      s.team.push({ id: 'team-1', runId: '2026-12-25T10:00:00.000Z', jobKind: 'run', queued: false, member: 'rota', request: 'q-req', brief: 'x', startedAt: 1, others: true } as never, { id: 'team-2', runId: '2026-12-25T10:00:01.000Z', jobKind: 'run', queued: false, member: 'rota', request: 'q-own', brief: 'y', startedAt: 1 } as never);
    });
    expect(await noteMemberToMain(root, 'rota', 'not 1', { forRequest: 'q-req' })).toBe('told');
    expect(await noteMemberToMain(root, 'rota', 'not 2', { forRequest: 'q-own' })).toBe('told');
    expect(await noteMemberToMain(root, 'rota', 'not 3', { others: true })).toBe('told');
    // Read as after a restart: from the record alone.
    _resetSuperInbox();
    const s = await main();
    const theirs = (q: SuperQueueItem | undefined): boolean => superOthersWork(s, MAIN, [q!]);
    expect(['q-theirs', 'q-his'].map((id) => theirs(s.queue.find((q) => q.kind === 'member' && q.answers === id)))).toEqual([true, false]);
    expect(['not 1', 'not 2', 'not 3'].map((t) => theirs(s.queue.find((q) => q.kind === 'member-note' && q.text === t)))).toEqual([true, false, true]);
    expect(theirs({ id: 'q-p', sessionId: MAIN, kind: 'progress', state: 'pending', createdAt: 1, progress: { jobs: [{ team: 'team-1', ref: 'x' }] } } as never)).toBe(true);
    wireSuperInbox();
  });

  it('whoever does the job is told what is not theirs to decide, whatever way they would do it', async () => {
    const line = othersJobLine(false);
    expect(line).toContain('code or a script you write yourself included');
    hisTurn();
    await verb('delegate', job);
    expect(sent.prompts.at(-1)).not.toContain(line);
    theirTurn();
    await verb('delegate', { ...job, prompt: `${job.prompt} 2` });
    expect(sent.prompts.at(-1)).toContain(line);
  });

  it('a job kept in the pool, and a request to a member', async () => {
    theirTurn();
    expect((await verb('pool-add', { ...job, note: 'sonra' })).status).toBe(200);
    expect((await main()).pool[0]?.others).toBe(true);
    expect((await verb('team-ask', { member: 'rota', text: 'Rotaya bak.', brief: 'rota' })).status).toBe(200);
    expect((await main()).team.at(-1)?.others).toBe(true);
    expect((await readSuperState(root, 'm:rota')).queue.find((q) => q.kind === 'request')?.others).toBe(true);
  });

  it('their message is never his word for an outward step; his card is, and the child carries exactly that step', async () => {
    const theirs = msgRef('Can: PR 77 birleştir');
    noteSuperOwnerMsg(MAIN, theirs, { words: 'PR 77 birleştir', own: false, others: true });
    const during = await verb('delegate', { ...job, outward: PLAIN_STEP, origin: theirs });
    expect([during.status, during.json.error]).toEqual([400, 'outward_needs_owner']);
    await superOwnerOwes(MAIN, 'PR 77 birleştir', Date.now(), theirs, [], [], null, { request: 'r12345', room: '#urun', others: true });
    markSuperEventTurn(MAIN, true);
    const later = await verb('delegate', { ...job, outward: PLAIN_STEP, origin: theirs });
    expect([later.status, later.json.error]).toEqual([400, 'outward_needs_owner']);
    expect(String(later.json.message)).toContain("somebody else's request");
    expect(sent.prompts).toHaveLength(0);

    theirTurn();
    const id = await stepAsk(PLAIN_STEP, ['Birleştir', 'Bekle'], Q77);
    await answerOwnerItem(root, { record: 'main', item: id, via: 'chat', answer: { kind: 'question', answers: { [Q77]: 'Birleştir' } } });
    const ok = await verb('delegate', { ...job, outward: PLAIN_STEP, card: id });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(othersJobAt(['child-1'])).toEqual({ granted: { step: PLAIN_STEP, exact: true } });
  });
});

describe('the Super is told to open the card, not to say "I cannot" (K4d)', () => {
  it('its briefing names super ask --approve, the --card form, and the card in the same turn as a refusal', async () => {
    const { superBriefing } = await import('../../src/server/chat-modes.js');
    const brief = superBriefing();
    expect(brief).toContain('super ask --approve "<command>"');
    expect(brief).toContain('--outward "<it>" --card <item>');
    expect(brief).toMatch(/a refusal is never "I cannot": that card, same turn/);
  });
});

describe('stable cut 2026-12-21: the step card is Beta only', () => {
  it('off Beta, `super ask --approve` and `--card` are refused naming the message route; on Beta the card opens', async () => {
    _setStepCardBetaForTests(() => false);
    const ask = await verb('ask', { ask: { title: 'Orbit merge', questions: [{ question: QUESTION, options: [{ label: 'Merge' }, { label: 'Wait' }] }] }, approve: 'gh pr merge 242 --squash' });
    expect(ask.status).toBe(403);
    expect(ask.json.error).toBe('beta_only');
    expect(String(ask.json.message)).toContain('--origin');
    _setStepCardBetaForTests(() => true);
    const id = await stepAsk('gh pr merge 242 --squash', ['Merge', 'Wait']);
    expect(id).toBeTruthy();
  });
});
