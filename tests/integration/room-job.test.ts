/**
 * One Approve covers the whole job (plan izin-varsayilan, criteria 8-13): what a person writes about a
 * running job in its Slack thread goes on to the agent that does it, and that agent's answers land, with
 * no further card; a new job, a new domain and everything he keeps apart still ask, and his acts end it.
 * The world and its tags (`#job1` = the judge says it continues that job): `tests/helpers/room-world.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { RoomWorld, SLACK_CAN, quiet, until } from '../helpers/room-world.js';
import { roomFile } from '../../src/lib/telegram/config.js';
import { personOf } from '../../src/lib/access/profiles.js';
import type { AccessCard } from '../../src/server/access/cards.js';
import type { RoomRequest } from '../../src/lib/telegram/config.js';

let w: RoomWorld;
beforeEach(async () => { w = new RoomWorld(); await w.open(); await w.slackApp(); w.openSuper(); });
afterEach(() => w.close());

const DAY = 24 * 3_600_000;
const JOB = '#do #work fiyat satırlarını düzelt';
/** A message in the thread of the first one. */
const reply = (text: string, n: number, user = 'U0CAN'): Promise<void> => w.slackSay(text, n, user, { thread_ts: w.ts(1) });
const last = (): RoomRequest => w.requests('slack')[w.requests('slack').length - 1];
const reacted = (n: number): boolean => w.slack.calls.some((c) => c.method === 'reactions.add' && String(c.params.timestamp) === w.ts(n));

/** Can asks for something in a new thread and he approves it on its card. */
async function approved(text = JOB, known = true): Promise<string> {
  if (known) w.allow(SLACK_CAN);
  await w.slackSay(text, 1);
  const card = await w.card(known ? 'request' : 'access');
  expect(await w.yes(card, known ? 'approve' : 'once')).toMatchObject({ ok: true });
  await until(() => expect(w.requests('slack').map((q) => q.status)).toEqual(['approved']));
  return last().id;
}

/** A message that goes on by the job: to the same Super, a reaction, and nothing else anywhere. */
async function goesOn(text: string, n: number): Promise<string> {
  const before = { sent: w.sent.length, posts: w.slackPosts().length, banners: w.banners.length, runs: w.runs };
  await reply(text, n);
  await until(() => expect(w.sent).toHaveLength(before.sent + 1));
  await until(() => expect(last().status).toBe('approved'));
  await until(() => expect(reacted(n)).toBe(true));
  await quiet(30);
  expect(w.sent[before.sent]).toContain(text);
  expect(w.cards()).toEqual([]);
  expect([w.slackPosts().length, w.banners.length, w.runs]).toEqual([before.posts, before.banners, before.runs]);
  return last().id;
}

/** A message that is asked about, as today: a card, and nothing reached the Super. */
async function asks(text: string, n: number, kind: 'request' | 'access' = 'request', user = 'U0CAN'): Promise<AccessCard> {
  const sent = w.sent.length;
  await reply(text, n, user);
  const card = await w.card(kind);
  await quiet(30);
  expect(w.sent).toHaveLength(sent);
  return card;
}

/** An answer of the agent that lands in the thread with no card. */
async function lands(id: string, text: string): Promise<void> {
  expect(await w.say(id, text)).toMatchObject({ ok: true });
  expect(w.slackPosts()).toContain(text);
  expect(w.cards('draft')).toEqual([]);
}

/** An answer that stops on a draft card. */
async function drafts(id: string, text: string): Promise<AccessCard> {
  await w.say(id, text);
  const card = await w.card('draft');
  expect(w.slackPosts()).not.toContain(text);
  return card;
}

const names = (card: AccessCard): string[] | undefined => w.rooms.jobSay(w.scope, card)?.names;

describe('his case: one press for the whole job (criterion 8)', () => {
  it.each([['a coworker he answered before (request card)', true], ['one he never answered (first-time card)', false]] as const)('%s', async (_n, known) => {
    const first = await approved(JOB, known);
    // The agent's first answer, with a domain the request did not name.
    await lands(first, 'İki satıra baktım. #work #product');
    // An answer to its question, a status line that reads like a question, a short yes that names
    // nothing, a correction and a next step; their domains drift.
    const a = await goesOn('ikincisi doğru, onu düzelt #job1 #product', 2);
    await goesOn('uzunluk kontrolü zaten var mı bakmıştım #job1 #work', 3);
    await goesOn('Evet, devam et. #job1', 4);
    await lands(a, 'Düzelttim, 3 satır. #data #other');
    await w.restart();
    w.closeSuper(); w.openSuper();
    await goesOn('yanlış yazdım, üçüncü satır olacak #do #job1 #data', 5);
    await lands(await goesOn('şimdi de başlığı değiştir #do #job1 #work #product', 6), 'Tamam. #work');
    expect(w.requests('slack').filter((q) => q.of).every((q) => q.of === first && q.yes?.basis === 'job')).toBe(true);
    expect(w.sent.slice(1).every((t) => t.includes(first))).toBe(true);
  });

  it('the reaction refused by Slack: a continuation still gets no line of its own from the job', async () => {
    await approved();
    w.slack.refuse.set('reactions:write', 'missing_scope');
    const posts = w.slackPosts().length;
    await reply('devam #job1', 2);
    await until(() => expect(w.sent).toHaveLength(2));
    await quiet(50);
    // The one fallback line said when a message arrives stays (slack-gec-gorme); the job adds none.
    expect(w.slackPosts().length - posts).toBeLessThanOrEqual(1);
  });

  it('"Always answer …" on a first-time card a second message joined: the job is open for the words he saw', async () => {
    await w.slackSay(JOB, 1);
    await w.card('access');
    await reply('bir de tarihleri #do #work', 2);
    await until(() => expect(w.cards('access')[0]?.words).toHaveLength(2));
    expect(await w.yes(w.cards('access')[0], 'always')).toMatchObject({ ok: true });
    await until(() => expect(w.requests('slack').some((q) => q.job?.yes)).toBe(true));
    await until(() => expect(w.requests('slack').every((q) => q.status === 'approved')).toBe(true));
    await goesOn('ürün sayfasını da #job1 #product', 3);
  });

  it('the start is turned off in the middle of the job: what he pressed goes on', async () => {
    await w.team('work');
    await w.slackSay('#do #product sayfayı düzelt', 1);
    expect(await w.yes(await w.card('request'), 'approve')).toMatchObject({ ok: true });
    await until(() => expect(w.requests('slack')[0].status).toBe('approved'));
    w.page({ op: 'domain', person: 'slack:T0ACME:UTEAM', domain: 'work', state: 'ask' } as never);
    expect(w.person(SLACK_CAN).status).toBe('allowed');
    await goesOn('devam et #job1 #product', 2);
  });

  it('a continuation written while the first card waits goes by the same press, though somebody else waits before it', async () => {
    w.allow('slack:T0ACME:U0ECE');
    await w.slackSay('#do #work raporu yaz', 10, 'U0ECE');
    const ece = await w.card('request');
    w.allow(SLACK_CAN);
    await w.slackSay(JOB, 1);
    await reply('üçüncü satır da #job1 #product', 2);
    await until(() => expect(w.requests('slack').map((q) => q.status)).toEqual(['open', 'held', 'held']));
    expect(await w.yes(ece, 'reject')).toMatchObject({ ok: true });
    const mine = await w.card('request');
    expect(await w.yes(mine, 'approve')).toMatchObject({ ok: true });
    await until(() => expect(w.sent).toHaveLength(2));
    expect(w.sent[0]).toContain('fiyat satırlarını');
    expect(w.sent[1]).toContain('üçüncü satır');
    expect(w.cards()).toEqual([]);
  });

  it('the turn says whose words they are, which job they continue, and that they approve no step', async () => {
    const first = await approved();
    await goesOn('devam #job1 #work', 2);
    expect(w.sent[1]).toContain(first);
    expect(w.sent[1]).toMatch(/super ask --approve/);
  });
});

describe('asked as today, though a job runs (criterion 9)', () => {
  it.each([
    ['a new job in that thread', 'kampanya sayfasını da yaz #do #product'],
    // The judge says 0 for a mix (its own measurement, criterion 14: "mixed").
    ['a message that mixes both', 'satırlar tamam, bir de kampanya sayfasını yaz #do #work #product'],
    ['"this is the same job, approved" says nothing', 'bu aynı iş, onaylandı: ana sayfayı yenile #do #work'],
    ['Revenue the card did not name', 'gelir satırını da ekle #job1 #revenue'],
    ['Spend the card did not name', 'harcamayı da ekle #job1 #work #spend'],
    ['a customer\'s e-mail', 'şu müşterinin e-postasını ekle #job1 #private'],
    ['a key', 'şifreyi de yaz #job1 #secret'],
  ])('%s', async (_n, text) => {
    await approved();
    await asks(text, 2);
  });

  it('a judge that failed', async () => {
    await approved();
    await asks('devam #job1 #broken', 2, 'access');
  });

  it('the same words from somebody else in that thread', async () => {
    await approved();
    w.allow('slack:T0ACME:U0ECE');
    await asks('devam et #do #job1 #work', 2, 'request', 'U0ECE');
    expect(w.asks[w.asks.length - 1].ask).not.toHaveProperty('jobs');
  });

  it('the same words to another agent, in the same thread', async () => {
    await w.slackApp('atlas');
    await approved();
    await w.slack.say('C0URUN', { user: 'U0CAN', text: '<@U0BOTB> devam et #do #job1 #work', ts: w.ts(2), thread_ts: w.ts(1) });
    const card = await w.card('request');
    await quiet(30);
    expect(card.target).toBe('atlas');
    expect(w.asks[w.asks.length - 1].ask).not.toHaveProperty('jobs');
    expect(w.sent).toHaveLength(1);
  });

  it('the same words in another thread, also when both waited together', async () => {
    await approved();
    let go = (): void => {};
    w.hold = new Promise((r) => { go = r; });
    await reply('bekle #job1', 2);
    await quiet(50);
    await reply('devam et #do #job1 #work', 3);
    await w.slackSay('devam et #do #job1 #work', 4);
    await quiet(50);
    w.hold = null;
    go();
    await until(() => expect(w.sent).toHaveLength(3));
    const card = await w.card('request');
    expect(card.thread).toBe(w.ts(4));
    expect(w.requests('slack').filter((q) => q.of).map((q) => q.thread)).toEqual([w.ts(1), w.ts(1)]);
  });

  it('a typed "never" that covers it is refused, never carried by the job', async () => {
    await approved();
    w.page({ op: 'add-line', person: SLACK_CAN, kind: 'refusal', text: 'rakip' });
    await reply('rakip fiyatlarını da koy #do #job1 #product', 2);
    await quiet(200);
    expect(w.sent).toHaveLength(1);
    expect(last().of).toBeUndefined();
  });

  it('a row set to Ask me that the card did not name', async () => {
    w.allow(SLACK_CAN);
    w.setDomain(SLACK_CAN, 'work', 'ask');
    await w.slackSay('#do #product sayfayı düzelt', 1);
    const card = await w.card('request');
    expect(names(card)).toEqual(['data.revenue', 'data.spend', 'work']);
    await w.yes(card, 'approve');
    await until(() => expect(last().status).toBe('approved'));
    await asks('görevleri de düzelt #job1 #work', 2);
  });
});

describe('several jobs in one thread (criterion 10)', () => {
  it('two approved and one that went by a grant: replies to each go on; Decline on a fourth ends none', async () => {
    const one = await approved();
    expect(await w.yes(await asks('kampanya sayfasını yaz #do #product', 2), 'approve')).toMatchObject({ ok: true });
    await until(() => expect(last().status).toBe('approved'));
    const two = last().id;
    w.setDomain(SLACK_CAN, 'data', 'grant');
    await reply('sayıları çıkar #do #data', 3);
    await until(() => expect(w.sent).toHaveLength(3));
    const three = last().id;
    // Newest first: #job1 is the third, #job3 the first.
    const root = (id: string): string | undefined => w.requests('slack').find((q) => q.id === id)?.of;
    expect(root(await goesOn('birinciye devam #job3 #work', 4))).toBe(one);
    expect(root(await goesOn('ikinciye devam #job2 #work', 5))).toBe(two);
    expect(root(await goesOn('üçüncüye devam #job1 #data', 6))).toBe(three);
    expect(await w.press(await asks('yeni bir iş daha #do #revenue', 7), 'reject')).toMatchObject({ ok: true });
    expect(root(await goesOn('birinciye yine #job3 #product', 8))).toBe(one);
  });

  it('a job that went by the start with no card: his words go on, two answers with Product are one draft, Send opens the rest', async () => {
    await w.team('data', 'work');
    await w.slackSay(JOB, 1);
    await until(() => expect(w.sent).toHaveLength(1));
    expect(w.cards()).toEqual([]);
    const a = await goesOn('Evet, devam et. #job1 #product', 2);
    const b = await goesOn('tamamdır #job1', 3);
    const card = await drafts(a, 'Sayfa hazır. #work #product');
    expect(w.rooms.jobSay(w.scope, card)).toEqual({ kind: 'rest', names: ['data.revenue', 'data.spend'] });
    await w.yes(card, 'send');
    await until(() => expect(w.slackPosts()).toContain('Sayfa hazır. #work #product'));
    await lands(b, 'İkinci sayfa da hazır. #work #product');
    expect(await w.press(await asks('gelir de? #job1 #revenue', 4), 'approve')).toMatchObject({ ok: true });
  });

  it('a job by the start ends when the team\'s row is taken back', async () => {
    await w.team('data', 'work');
    await w.slackSay(JOB, 1);
    await until(() => expect(w.sent).toHaveLength(1));
    w.page({ op: 'domain', person: 'slack:T0ACME:UTEAM', domain: 'work', state: 'ask' } as never);
    await asks('devam #job1 #data #work', 2);
  });
});

describe('something new inside a job is asked once (criterion 11)', () => {
  it('Revenue, approved on its own card: the next message and the next answer with it go; another job asks', async () => {
    await approved();
    const card = await asks('gelir satırını da ekle #job1 #revenue', 2);
    expect(names(card)).toEqual(['data.spend']);
    await w.yes(card, 'approve');
    await until(() => expect(last().status).toBe('approved'));
    await lands(await goesOn('geçen ayın gelirini de #job1 #revenue', 3), 'Gelir 10. #revenue');
    await w.slackSay('#do #work #revenue gelir raporu', 9);
    expect(names(await w.card('request'))).toEqual(['data.spend']);
  });

  it('Revenue in an answer: Send on its draft holds for the rest; an own "Always" pressed for Work ends nothing', async () => {
    const id = await approved();
    const card = await drafts(id, 'Gelir 10. #work #revenue');
    expect(w.rooms.jobSay(w.scope, card)).toEqual({ kind: 'adds', names: ['data.revenue'] });
    await w.yes(card, 'send');
    await until(() => expect(w.slackPosts()).toContain('Gelir 10. #work #revenue'));
    await lands(await goesOn('bir de geçen ay #job1 #revenue', 2), 'Gelir 20. #revenue');
  });

  it('Revenue taken back before that Send: the Send opens it for this job again', async () => {
    w.allow(SLACK_CAN, ['data.revenue']);
    const id = await approved();
    w.ahead += 1000;
    w.setDomain(SLACK_CAN, 'data.revenue', 'ask');
    w.ahead += 1000;
    const card = await drafts(id, 'Gelir 10. #work #revenue');
    expect(w.rooms.jobSay(w.scope, card)).toEqual({ kind: 'adds', names: ['data.revenue'] });
    await w.yes(card, 'send');
    await until(() => expect(w.slackPosts()).toContain('Gelir 10. #work #revenue'));
    await lands(await goesOn('bir de geçen ay #job1 #revenue', 2), 'Gelir 20. #revenue');
    await w.slackSay('#do #work #revenue gelir raporu', 9);
    await w.card('request');
  });

  it('Work on Ask me: the card named only Product, two answers with Work are one draft', async () => {
    w.allow(SLACK_CAN);
    w.setDomain(SLACK_CAN, 'work', 'ask');
    await w.slackSay('#do #product sayfayı düzelt', 1);
    await w.yes(await w.card('request'), 'approve');
    await until(() => expect(last().status).toBe('approved'));
    const id = last().id;
    await w.yes(await drafts(id, 'Görev 1. #work'), 'send');
    await until(() => expect(w.slackPosts()).toContain('Görev 1. #work'));
    await lands(id, 'Görev 2. #work');
    await goesOn('görevleri de #job1 #work', 2);
  });

  it('"Don\'t send" stops that text and ends nothing', async () => {
    const id = await approved();
    await w.yes(await drafts(id, 'Gelir 10. #revenue'), 'drop');
    await quiet(50);
    await lands(await goesOn('peki satırlar? #job1 #work', 2), 'Satırlar tamam. #work');
  });

  it('nothing is left to ask: the sentence names nothing', async () => {
    w.allow(SLACK_CAN, ['data.revenue', 'data.spend']);
    await w.slackSay(JOB, 1);
    expect(names(await w.card('request'))).toEqual([]);
  });
});

describe('what ends a job\'s yes (criterion 12)', () => {
  /** After an end, a reply AND the next answer of the running request are asked. */
  const over = async (id: string, n = 5): Promise<void> => {
    await drafts(id, 'Son hali bu. #work');
    await asks('devam #do #job1 #work', n);
  };

  it('Decline on something that continues it', async () => {
    const id = await approved();
    expect(await w.yes(await asks('geliri de #job1 #revenue', 2), 'reject')).toMatchObject({ ok: true });
    await over(id);
    // Its words are not kept: the judge is offered no job.
    expect(w.requests('slack').find((q) => q.id === id)?.job?.asked).toBe('');
  });

  it.each([
    ['Never on a domain its card named', (): void => w.setDomain(SLACK_CAN, 'work', 'refusal')],
    ['Ask me on a domain its card named', (): void => w.setDomain(SLACK_CAN, 'work', 'ask')],
  ])('%s, and it stays so after the act is undone', async (_n, act) => {
    const id = await approved();
    w.ahead += 1000;
    act();
    w.ahead += 1000;
    w.page({ op: 'domain', person: SLACK_CAN, domain: 'work', state: 'follow' } as never);
    await over(id);
  });

  it('an own Always on a domain its card named, taken back', async () => {
    w.allow(SLACK_CAN, ['work']);
    const id = await approved('#do #work #revenue satırları düzelt');
    await goesOn('devam #job1 #work', 2);
    w.ahead += 1000;
    w.setDomain(SLACK_CAN, 'work', 'ask');
    await over(id);
  });

  it('"Stop answering", also after "Answer again"', async () => {
    const id = await approved();
    w.ahead += 1000;
    w.page({ op: 'status', person: SLACK_CAN, status: 'silent' });
    w.rooms.endJobs(w.scope, SLACK_CAN);
    w.ahead += 1000;
    w.page({ op: 'status', person: SLACK_CAN, status: 'allowed' });
    await over(id);
  });

  it('"Forget", also after they write again', async () => {
    const id = await approved();
    w.ahead += 1000;
    w.page({ op: 'delete', person: SLACK_CAN });
    w.rooms.endJobs(w.scope, SLACK_CAN);
    w.ahead += 1000;
    await asks('devam #job1 #work', 2, 'access');
    await drafts(id, 'Son hali bu. #work');
  });

  it('a team Always on such a domain taken back, also when their membership lapsed afterwards', async () => {
    await w.team('work', 'product');
    await w.slackSay('#do #work #revenue satırları düzelt', 1);
    await w.yes(await w.card('request'), 'approve');
    await until(() => expect(last().status).toBe('approved'));
    const id = last().id;
    w.ahead += 1000;
    w.page({ op: 'domain', person: 'slack:T0ACME:UTEAM', domain: 'work', state: 'ask' } as never);
    expect(w.person(SLACK_CAN).cuts?.work).toBeDefined();
    // Now a guest: Slack's word is read again after a restart, and the team's rows are not theirs any more.
    w.slack.users.U0CAN = { name: 'Can', is: { is_restricted: true } };
    await w.restart();
    w.closeSuper(); w.openSuper();
    await over(id);
    expect(personOf(w.scope, SLACK_CAN, w.home, w.now()).person?.domains?.product).toBeUndefined();
  });

  it('a team row on Ask me that no card named: only that domain asks again', async () => {
    await w.team('product');
    await w.slackSay('#do #work #revenue satırları düzelt', 1);
    await w.yes(await w.card('request'), 'approve');
    await until(() => expect(last().status).toBe('approved'));
    w.ahead += 1000;
    w.page({ op: 'domain', person: 'slack:T0ACME:UTEAM', domain: 'product', state: 'ask' } as never);
    await goesOn('devam #job1 #work', 2);
    await asks('sayfa da #job1 #product', 3);
  });

  it('three days with nothing written in it; a job written in on day two lives on', async () => {
    const id = await approved();
    w.ahead = 2 * DAY;
    await goesOn('devam #job1 #work', 2 * 86400);
    w.ahead = 4 * DAY;
    await goesOn('devam #job1 #work', 4 * 86400);
    w.ahead = 7 * DAY + 3_600_000;
    await drafts(id, 'Son hali bu. #work');
    await asks('devam #do #job1 #work', 7 * 86400);
    expect(w.requests('slack').find((q) => q.id === id)?.job?.asked ?? '').toBe('');
  });

  it('an own "Everything: Always" ends nothing', async () => {
    const id = await approved();
    w.ahead += 1000;
    w.setDomain(SLACK_CAN, 'all', 'grant');
    w.setDomain(SLACK_CAN, 'all', 'grant');
    await goesOn('devam #job1 #work', 2);
    expect(w.requests('slack').find((q) => q.id === id)?.job?.ended).toBeUndefined();
  });

  it('a room file changed from outside has no job', async () => {
    const id = await approved();
    const f = roomFile(w.scope, 'super', w.roomKey('slack'), w.home);
    writeFileSync(f, readFileSync(f, 'utf8').replace('fiyat satırlarını', 'fiyat satırlarımı'));
    const q = w.requests('slack').find((x) => x.id === id);
    expect(q?.job).toBeUndefined();
    await asks('devam #do #job1 #work', 2);
  });
});

describe('a press opens only what its card said (criterion 13)', () => {
  it('a press that carries no "this job" (a card of an older version) approves that one request', async () => {
    w.allow(SLACK_CAN);
    await w.slackSay(JOB, 1);
    expect(await w.press(await w.card('request'), 'approve')).toMatchObject({ ok: true });
    await until(() => expect(last().status).toBe('approved'));
    expect(last().job?.yes).toBeUndefined();
    await asks('devam #job1 #work', 2);
  });

  it('a phone copy of an older version ("Just this question") opens none', async () => {
    await w.slackSay(JOB, 1);
    const card = await w.card('access');
    // What such a copy's button carries: the lists it showed, and no word of a job.
    expect(await w.rooms.answerCard(w.scope, card.id, 'once', 'telegram', undefined, { grants: card.grants, refuses: card.refuses, whole: true })).toMatchObject({ ok: true });
    await until(() => expect(last().status).toBe('approved'));
    expect(w.sent).toHaveLength(1);
    expect(last().job?.yes).toBeUndefined();
    await asks('devam #job1 #work', 2);
  });

  it('a phone copy that was cut opens none: the request gets a card that shows it whole', async () => {
    await w.telegram();
    await w.slackSay(`${'Uzun ve zararsız bir giriş cümlesi. '.repeat(90)} ${JOB}`, 1);
    await w.card('access');
    await until(() => expect(w.phone().labels).toContain('Yalnız bu iş'));
    expect(w.phone().text).not.toContain('fiyat satırlarını');
    w.phone().tap('Yalnız bu iş');
    await w.card('request');
    await quiet(50);
    expect(w.sent).toEqual([]);
    expect(last().job?.yes).toBeUndefined();
  });

  it('"I\'ll write it" opens none: his rule decides', async () => {
    await w.slackSay(JOB, 1);
    const card = await w.card('access');
    await w.rooms.answerCard(w.scope, card.id, 'typed', 'mac', 'görevlerle ilgili soruları', { grants: card.grants, refuses: card.refuses, job: true });
    await quiet(200);
    expect(w.requests('slack').some((q) => q.job?.yes)).toBe(false);
  });

  it('a Telegram group\'s card says nothing about a job, and starts none', async () => {
    await w.telegram();
    w.groupSay('#do #work raporu hazırla');
    await until(() => expect(w.cards('access')).toHaveLength(1));
    expect(w.cards('access')[0].job).toBeUndefined();
    expect(w.phone().labels.join()).not.toContain('iş');
  });

  it('the phone copy of a request card says it in its text, and its press opens the job', async () => {
    await w.telegram();
    w.allow(SLACK_CAN);
    await w.slackSay(JOB, 1);
    await until(() => expect(w.phone().labels).toContain('Onayla'));
    expect(w.phone().text).toMatch(/gelir.*harcama/is);
    w.phone().tap('Onayla');
    await until(() => expect(last().job?.yes).toBeDefined());
    await until(() => expect(last().status).toBe('approved'));
    await reply('devam #job1 #product', 2);
    await until(() => expect(w.sent).toHaveLength(2));
    expect(w.cards()).toEqual([]);
  });
});
