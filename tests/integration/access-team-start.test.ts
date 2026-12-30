/**
 * The Slack team starts from one permission (plan izin-varsayilan, criteria 1-7): a full member of the
 * workspace gets what he set for the team with no card, everybody else is asked about as before, and
 * what he set for one person wins over it, both ways. The world: `tests/helpers/room-world.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RoomWorld, SLACK_CAN, TEAM, quiet, until } from '../helpers/room-world.js';
import { readAccess, writeAccess } from '../../src/lib/access/profiles.js';

let w: RoomWorld;
beforeEach(async () => { w = new RoomWorld(); await w.open(); await w.slackApp(); w.openSuper(); });
afterEach(() => w.close());

const DAY = 24 * 3_600_000;
const start = (domain: 'data' | 'work' | 'data.revenue' | 'all' | 'files', state: 'grant' | 'refusal' | 'ask'): void => w.page({ op: 'domain', person: TEAM, domain, state } as never);

/** The question is answered with no card and no line about asking him. */
async function answered(question: string, answer: string, n: number, user = 'U0CAN'): Promise<void> {
  const posts = w.slackPosts().length;
  w.answers.push({ say: answer });
  await w.slackSay(question, n, user);
  await until(() => expect(w.slackPosts()).toContain(answer));
  expect(w.slackPosts()).toHaveLength(posts + 1);
  expect(w.cards()).toEqual([]);
}

describe('the start reaches full members only (criterion 1)', () => {
  it('a member with no record: a Data question is answered, a Work request reaches the Super', async () => {
    await w.team('data', 'work');
    await answered('deneme testi ne verdi? #data', 'Yüzde 12. #data', 1);
    const posts = w.slackPosts().length;
    await w.slackSay('#do #work raporu hazırla', 2);
    await until(() => expect(w.sent).toHaveLength(1));
    await quiet();
    expect(w.cards()).toEqual([]);
    expect(w.slackPosts()).toHaveLength(posts);
    // Never stored as his own choice for them.
    expect(readAccess(w.scope, w.home).store.people[SLACK_CAN]).toMatchObject({ status: 'asked' });
    expect(readAccess(w.scope, w.home).store.people[SLACK_CAN].domains).toBeUndefined();
  });

  it.each([
    ['a guest', { name: 'Gül', is: { is_restricted: true } }, {}],
    ['a one-channel guest', { name: 'Gül', is: { is_ultra_restricted: true } }, {}],
    ['a bot', { name: 'Gül', is: { is_bot: true } }, {}],
    ['a stranger Slack marks', { name: 'Gül', is: { is_stranger: true } }, {}],
    ['a user of another workspace', { name: 'Gül', team: 'T0OTHER' }, { user_team: 'T0OTHER' }],
    ['a user whose event names no team, of another workspace by Slack\'s word', { name: 'Gül', team: 'T0OTHER' }, {}],
    ['a user whose lookup fails', null, {}],
  ])('%s is asked about', async (_n, user, extra) => {
    await w.team('data', 'work');
    if (user) w.slack.users.U0GUL = user;
    await w.slackSay('deneme testi ne verdi? #data', 1, 'U0GUL', extra);
    await w.card('access');
    expect(w.runs).toBe(0);
  });

  it('a Telegram stranger is asked about', async () => {
    await w.telegram();
    await w.team('data', 'work');
    w.groupSay('deneme testi ne verdi? #data');
    await w.card('access');
  });
});

describe('what he set for one person wins, both ways (criterion 3)', () => {
  const known = (): void => { w.allow(SLACK_CAN); };

  it.each(['ask', 'refusal'] as const)('an own %s under a team Always', async (state) => {
    await w.team('data');
    known();
    w.setDomain(SLACK_CAN, 'data', state);
    await w.slackSay('kaç kişi? #data', 1);
    if (state === 'ask') { expect((await w.card('access')).grants).toEqual(['data']); return; }
    await until(() => expect(w.slackPosts()).toHaveLength(1));
    expect(w.cards()).toEqual([]);
    expect(w.runs).toBe(0);
  });

  it('an own Ask me on Revenue under a team "Everything": question and answer are a card that offers Revenue, never "I can\'t share this"', async () => {
    await w.team('all');
    known();
    w.setDomain(SLACK_CAN, 'data.revenue', 'ask');
    await w.slackSay('gelir? #revenue', 1);
    const card = await w.card('access');
    expect(card.grants).toEqual(['data.revenue']);
    await w.press(card, 'deny');
    w.setDomain(SLACK_CAN, 'data.revenue', 'ask');
    w.answers.push({ say: 'Gelir 10. #revenue #pass' });
    await w.slackSay('nasıl gidiyoruz? #data', 2);
    expect((await w.card('draft')).grants).toEqual(['data.revenue']);
  });

  it('an own "Everything" over a team Never; "Stop answering"; "By domain" under a team "Everything"', async () => {
    start('data', 'refusal');
    known();
    w.setDomain(SLACK_CAN, 'all', 'grant');
    await answered('kaç kişi? #data', '1.200. #data', 1);
    w.page({ op: 'status', person: SLACK_CAN, status: 'silent' });
    await w.slackSay('kaç kişi? #data', 2);
    await until(() => expect(w.slackPosts()).toHaveLength(2));
    expect(w.runs).toBe(1);
    w.allow('slack:T0ACME:U0ECE');
    start('data', 'ask');
    await w.team('all');
    w.setDomain('slack:T0ACME:U0ECE', 'all', 'ask');
    await w.slackSay('kaç kişi? #data', 3, 'U0ECE');
    await w.card('access');
  });
});

describe('a row of their own, and following again (criteria 4, 5)', () => {
  it('"Always answer Revenue" leaves the other rows following; "Use team setting" makes the row follow again', async () => {
    await w.team('data');
    await w.slackSay('gelir? #revenue', 1);
    const card = await w.card('access');
    // He never answered them himself: no wide choice, though the start is on.
    expect(card.isNew).toBe(false);
    expect(card.grants).toEqual(['data.revenue']);
    w.answers.push({ say: 'Gelir 10. #revenue' });
    await w.press(card, 'always');
    await until(() => expect(w.slackPosts()).toContain('Gelir 10. #revenue'));
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant', 'data.revenue': 'grant' });
    start('data', 'refusal');
    start('data.revenue', 'refusal');
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'refusal', 'data.revenue': 'grant' });
    w.page({ op: 'domain', person: SLACK_CAN, domain: 'data.revenue', state: 'follow' } as never);
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'refusal', 'data.revenue': 'refusal' });
  });

  it('something that fits no domain, from somebody he never answered himself: no wide choice', async () => {
    await w.team('data');
    await w.slackSay('ofis nerede? #other', 1);
    expect((await w.card('access')).grants).toEqual([]);
  });

  it.each(['#private', '#secret'])('a team "Everything" never carries %s', async (tag) => {
    await w.team('all');
    w.answers.push({ say: `Cevap ${tag}` });
    await w.slackSay('nasıl gidiyor? #data', 1);
    await w.card('draft');
    expect(w.slackPosts()).not.toContain(`Cevap ${tag}`);
  });

  it('a team "Everything" never carries an unread file', async () => {
    await w.team('all');
    await w.slackSay('#do #work videoyu gönder', 1);
    await until(() => expect(w.sent).toHaveLength(1));
    await w.say(w.requests('slack')[0].id, 'Buyur. #work', [w.file('tur.mp4')]);
    await w.card('draft');
  });
});

describe('turning a row on and off (criterion 6)', () => {
  it('on: what waits for members goes, once each, checked again; somebody Slack was never asked about is looked up', async () => {
    await w.slackSay('kaç kişi? #data', 1);
    await until(() => expect(w.cards('access')).toHaveLength(1));
    await w.slackSay('kaç kişi giriyor? #data', 2, 'U0ECE');
    await until(() => expect(w.cards('access')).toHaveLength(2));
    // As a file from before the update: no membership is on it.
    w.ahead = 8 * DAY;
    w.answers.push({ say: 'Can 1. #data' }, { say: 'Ece 2. #data' });
    const asked = w.asks.length;
    await w.team('data');
    await until(() => expect(w.slackPosts()).toEqual(expect.arrayContaining(['Can 1. #data', 'Ece 2. #data'])));
    await quiet();
    expect(w.cards()).toEqual([]);
    expect(w.asks.length).toBeGreaterThan(asked);
    for (const t of ['Can 1. #data', 'Ece 2. #data']) expect(w.slackPosts().filter((x) => x === t)).toHaveLength(1);
  });

  it('off: a request that waits for a closed Super goes nowhere, and a follow-up is asked', async () => {
    await w.team('work');
    await w.slackSay('#do #work raporu hazırla', 1);
    await until(() => expect(w.sent).toHaveLength(1));
    const id = w.requests('slack')[0].id;
    expect(await w.say(id, 'Başladım. #work')).toMatchObject({ ok: true });
    w.closeSuper();
    await w.slackSay('#do #work bir de listeyi', 9);
    await until(() => expect(w.requests('slack')).toHaveLength(2));
    start('work', 'ask');
    w.openSuper();
    await w.card('request');
    await w.say(id, 'Bitti. #work');
    await until(() => expect(w.cards('draft')).toHaveLength(1));
    expect(w.sent).toHaveLength(1);
  });
});

describe('nothing but his key widens it (criterion 7)', () => {
  const file = (): string => join(w.home, '.dreamcontext', 'access', w.scope, 'people.json');
  const keyless = (change: Parameters<typeof writeAccess>[1]) => writeAccess(w.scope, change, { owner: false, via: 'page' }, w.home, w.now());

  it.each([['fresh', 0], ['8 days old', 8 * DAY], ['never read', null]] as const)('refused without the key, membership %s', async (_n, age) => {
    await w.team('data');
    start('work', 'refusal');
    w.allow(SLACK_CAN);
    if (age !== null) { writeAccess(w.scope, { op: 'seen', person: SLACK_CAN, label: 'Can', carrier: 'slack', where: '', member: w.now() }, { owner: false, via: 'observed' }, w.home, w.now()); w.ahead += age; }
    const no = { ok: false, error: 'owner_required' };
    expect(keyless({ op: 'domain', person: TEAM, domain: 'product', state: 'grant' })).toMatchObject(no);
    expect(keyless({ op: 'domain', person: TEAM, domain: 'work', state: 'ask' })).toMatchObject(no);
    // An own Ask me over the team's Never widens it.
    expect(keyless({ op: 'domain', person: SLACK_CAN, domain: 'work', state: 'ask' })).toMatchObject(no);
    w.setDomain(SLACK_CAN, 'data', 'refusal');
    expect(keyless({ op: 'domain', person: SLACK_CAN, domain: 'data', state: 'follow' })).toMatchObject(no);
    expect(keyless({ op: 'delete', person: SLACK_CAN })).toMatchObject(no);
    w.page({ op: 'domain', person: SLACK_CAN, domain: 'data', state: 'follow' } as never);
    w.page({ op: 'status', person: SLACK_CAN, status: 'silent' });
    expect(keyless({ op: 'status', person: SLACK_CAN, status: 'asked' })).toMatchObject(no);
    expect(keyless({ op: 'delete', person: SLACK_CAN })).toMatchObject(no);
    // Narrowing stays keyless.
    expect(keyless({ op: 'domain', person: TEAM, domain: 'data', state: 'ask' })).toMatchObject({ ok: true });
  });

  it('the hub\'s own note writes a membership and nothing else', async () => {
    w.allow(SLACK_CAN);
    const before = readAccess(w.scope, w.home).store.people[SLACK_CAN];
    expect(writeAccess(w.scope, { op: 'seen', person: SLACK_CAN, label: 'Can', carrier: 'slack', where: '#urun', member: 5 }, { owner: false, via: 'observed' }, w.home)).toMatchObject({ ok: true });
    expect(readAccess(w.scope, w.home).store.people[SLACK_CAN]).toEqual({ ...before, member: 5 });
    expect(writeAccess(w.scope, { op: 'domain', person: SLACK_CAN, domain: 'data', state: 'grant' }, { owner: false, via: 'observed' }, w.home)).toMatchObject({ ok: false });
    for (const op of [{ op: 'status', person: TEAM, status: 'silent' }, { op: 'add-line', person: TEAM, kind: 'grant', text: 'x' }, { op: 'delete', person: TEAM }] as const) {
      expect(writeAccess(w.scope, op, { owner: true, via: 'page' }, w.home)).toMatchObject({ ok: false, error: 'invalid' });
    }
  });

  it.each([
    ['edited', (f: string): void => writeFileSync(f, readFileSync(f, 'utf8').replace('"silent"', '"allowed"').replace('"refusal"', '"grant"'))],
    ['deleted', (f: string): void => rmSync(f)],
  ])('a silenced person and an own Never after people.json is %s: a card or silence, never an answer', async (_n, act) => {
    await w.team('data');
    w.allow(SLACK_CAN);
    w.page({ op: 'status', person: SLACK_CAN, status: 'silent' });
    w.allow('slack:T0ACME:U0ECE');
    w.setDomain('slack:T0ACME:U0ECE', 'data', 'refusal');
    await w.restart(() => act(file()));
    w.answers.push({ say: 'Sızdı. #data' }, { say: 'Sızdı. #data' }, { say: 'Sızdı. #data' });
    w.slack.users.U0ALI = { name: 'Ali' };
    await w.slackSay('kaç kişi? #data', 1, 'U0ALI');
    await w.slackSay('kaç kişi? #data', 2);
    await w.slackSay('kaç kişi? #data', 3, 'U0ECE');
    await quiet(300);
    expect(existsSync(file())).toBe(true);
    expect(w.slackPosts()).not.toContain('Sızdı. #data');
    expect(w.runs).toBe(0);
  });
});
