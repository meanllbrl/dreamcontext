/**
 * What a yes of the owner's carries, and what it does not (plan izin-genis, criteria 7, 8, 10, 12):
 * a grant releases what already waited on it, once; a press opens one question or request only; a yes
 * outlives a closed Super and a restart, never a permission taken back or a file changed from outside.
 * The world and its tags: `tests/helpers/room-world.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RoomWorld, SLACK_CAN, TG_CAN, quiet, until } from '../helpers/room-world.js';
import { readRoom, roomFile, writeRoom } from '../../src/lib/telegram/config.js';
import { updateCard } from '../../src/server/access/cards.js';

let w: RoomWorld;
beforeEach(async () => { w = new RoomWorld(); await w.open(); });
afterEach(() => w.close());

const cardsPath = (): string => join(w.home, '.dreamcontext', 'access', w.scope, 'cards.json');
const roomPath = (room: 'slack' | 'telegram'): string => roomFile(w.scope, 'super', w.roomKey(room), w.home);
/** A file written by somebody else: valid JSON, its own hash no longer right. */
const touch = (file: string, change: (s: string) => string): void => { const s = readFileSync(file, 'utf8'); const n = change(s); expect(n).not.toBe(s); writeFileSync(file, n); };
const times = (list: string[], text: string): number => list.filter((t) => t === text).length;

/** A question of Can's whose answer stops on a draft card. */
async function draftOf(answer: string, n: number, question = 'bu hafta nasıl gidiyor? #data'): Promise<void> {
  const had = w.cards('draft').length;
  w.answers.push({ say: answer });
  await w.slackSay(question, n);
  await until(() => expect(w.cards('draft')).toHaveLength(had + 1));
}

describe('a grant releases what waited on it (criterion 7)', () => {
  it('a covered question is answered while an uncovered card is open', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('gelir ne kadar? #revenue', 1);
    const open = await w.card('access');
    w.answers.push({ say: 'DAU 1.200. #data' });
    await w.slackSay('kaç kişi giriyor? #data', 2);
    await until(() => expect(w.slackPosts()).toContain('DAU 1.200. #data'));
    expect(w.cards().map((c) => [c.id, c.words.length])).toEqual([[open.id, 1]]);
  });

  it('Slack: one Always sends the other covered draft, the request on its card and the one held behind it, each once; what is not covered stays', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    await draftOf('Gelir 1. #revenue', 1);
    await draftOf('Gelir 2. #revenue', 2);
    await draftOf('Harcama. #spend', 3);
    await w.slackSay('#do #revenue gelir raporu hazırla', 4);
    await w.card('request');
    await w.slackSay('#do #revenue bir de geçen ayı hazırla', 5);
    await until(() => expect(w.requests('slack').map((q) => q.status)).toEqual(['open', 'held']));
    const first = w.cards('draft').find((c) => c.draft === 'Gelir 1. #revenue')!;
    expect(await w.press(first, 'always')).toMatchObject({ ok: true });
    await until(() => expect(w.sent).toHaveLength(2));
    await until(() => expect(w.requests('slack').map((q) => q.status)).toEqual(['approved', 'approved']));
    await quiet();
    for (const t of ['Gelir 1. #revenue', 'Gelir 2. #revenue']) expect(times(w.slackPosts(), t)).toBe(1);
    expect(w.sent).toHaveLength(2);
    expect(w.cards().map((c) => c.draft)).toEqual(['Harcama. #spend']);
  });

  it('Telegram: the group request\'s card closes by itself and its work starts', async () => {
    await w.telegram();
    w.openSuper();
    w.allow(TG_CAN, ['data']);
    w.groupSay('#do #revenue gelir raporu hazırla');
    await until(() => expect(w.phone().labels).toEqual(['Onayla', 'Reddet', 'Hep yap: Gelir']));
    const old = w.phone();
    w.grant(TG_CAN, 'data.revenue');
    await until(() => expect(w.sent).toHaveLength(1));
    await until(() => expect(w.tg.sent('editMessageText').some((c) => String(c.params.text).includes('Verdiğin izin yetti'))).toBe(true));
    old.tap('Onayla');
    await quiet();
    expect(w.sent).toHaveLength(1);
    expect(w.requests('telegram').map((q) => q.yes?.basis)).toEqual(['grant']);
  });

  it('a held request goes with no card when its turn comes, though the grant came while it was held', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, []);
    await w.slackSay('#do #work görevleri düzenle', 1);
    const first = await w.card('request');
    await w.slackSay('#do #revenue gelir raporu hazırla', 2);
    await until(() => expect(w.requests('slack')).toHaveLength(2));
    w.setDomain(SLACK_CAN, 'data.revenue', 'grant');
    expect(await w.press(first, 'reject')).toMatchObject({ ok: true });
    await until(() => expect(w.sent).toHaveLength(1));
    expect(w.sent[0]).toContain('gelir raporu');
    expect(w.cards()).toEqual([]);
  });

  it('he presses one while the grant is releasing it: it goes once', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    await draftOf('Gelir 1. #revenue', 1);
    await draftOf('Gelir 2. #revenue', 2);
    const [a, b] = w.cards('draft');
    let go = (): void => {};
    w.hold = new Promise((r) => { go = r; });
    expect(await w.press(a, 'always')).toMatchObject({ ok: true });
    await quiet();
    expect(await w.press(b, 'send')).toMatchObject({ ok: true });
    go();
    await until(() => expect(w.slackPosts()).toEqual(expect.arrayContaining(['Gelir 1. #revenue', 'Gelir 2. #revenue'])));
    await quiet();
    for (const t of ['Gelir 1. #revenue', 'Gelir 2. #revenue']) expect(times(w.slackPosts(), t)).toBe(1);
  });
});

describe('what no grant releases, the wide choice included (criterion 7)', () => {
  beforeEach(async () => { await w.slackApp(); w.openSuper(); w.allow(SLACK_CAN, ['data']); });
  const stays = async (n = 1): Promise<void> => {
    w.grant(SLACK_CAN, 'all', 'data.revenue', 'data.spend', 'work');
    await quiet(250);
    expect(w.cards()).toHaveLength(n);
    expect(w.sent).toEqual([]);
  };

  it('a draft and a request his typed "never" line stopped', async () => {
    w.page({ op: 'add-line', person: SLACK_CAN, kind: 'refusal', text: 'production' });
    await draftOf('production geliri #revenue', 1);
    await w.slackSay('#do #work production ayarını değiştir', 2);
    await w.card('request');
    await stays(2);
  });

  it('a request whose "never" line he typed after its check', async () => {
    await w.slackSay('#do #work production ayarını değiştir', 1);
    await w.card('request');
    w.page({ op: 'add-line', person: SLACK_CAN, kind: 'refusal', text: 'production' });
    await stays();
  });

  it('a draft whose file now holds something he has not granted', async () => {
    w.setDomain(SLACK_CAN, 'work', 'grant');
    await w.slackSay('#do #work rapor hazırla', 1);
    await until(() => expect(w.requests('slack')[0]?.status).toBe('approved'));
    const f = w.file('rapor.txt', 'Gelir 12.400 #revenue');
    expect(await w.say(w.requests('slack')[0].id, 'Rapor ekte.', [f])).toMatchObject({ pendingReview: true });
    w.file('rapor.txt', 'Harcama 4.000 #revenue #spend');
    w.grant(SLACK_CAN, 'data.revenue');
    await until(() => expect(w.cards('draft')[0]?.grants).toEqual(['data.spend']));
    expect(w.slack.uploads()).toEqual([]);
  });

  it('a request for data and something else, by Data alone', async () => {
    await w.slackSay('#do #data #other tabloyu yap, masa ayır', 1);
    await w.card('request');
    w.grant(SLACK_CAN, 'data');
    await quiet(250);
    expect(w.cards('request')).toHaveLength(1);
    expect(w.sent).toEqual([]);
  });

  it('a card and a held request from before this version', async () => {
    await draftOf('Gelir. #revenue', 1);
    await w.slackSay('#do #work görevleri düzenle', 2);
    await w.slackSay('#do #revenue rapor hazırla', 3);
    await until(() => expect(w.requests('slack')).toHaveLength(2));
    for (const c of w.cards()) updateCard(w.scope, c.id, (x) => { delete (x as Partial<typeof x>).check; }, w.home);
    const room = readRoom(w.scope, 'super', w.roomKey('slack'), w.home);
    for (const q of room.requests) delete q.check;
    writeRoom(w.scope, 'super', room, w.home);
    await stays(2);
    expect(w.requests('slack').map((q) => q.status)).toEqual(['open', 'held']);
  });

  it('a room file and a cards file changed from outside', async () => {
    await draftOf('Gelir. #revenue', 1);
    await w.slackSay('#do #work görevleri düzenle', 2);
    await w.card('request');
    touch(cardsPath(), (s) => s.replaceAll('data.revenue', 'data'));
    touch(roomPath('slack'), (s) => s.replace('görevleri düzenle', 'görevleri sil'));
    await stays(2);
  });

  it('a question another message joined that is not covered', async () => {
    await w.slackSay('gelir ne kadar? #revenue', 1);
    await w.card('access');
    await w.slackSay('harcama ne kadar? #spend', 2);
    await until(() => expect(w.cards('access')[0].check.named).toEqual(['data.revenue', 'data.spend']));
    w.grant(SLACK_CAN, 'data.revenue');
    await quiet(250);
    expect(w.cards('access')).toHaveLength(1);
  });
});

describe('a yes to one question or request (criterion 8)', () => {
  it('"Just this question" lets its answer hold what the question named, and grants nothing', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    w.answers.push({ say: 'Gelir 12.400 TL. #revenue' });
    await w.slackSay('gelir ne kadar? #revenue', 1);
    expect(await w.press(await w.card('access'), 'once')).toMatchObject({ ok: true });
    await until(() => expect(w.slackPosts()).toContain('Gelir 12.400 TL. #revenue'));
    expect(w.cards()).toEqual([]);
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant' });
    // The turn that answers it is told what this one question opens, by the domain's name.
    expect(w.told).toHaveLength(1);
    expect(w.told[0]).toMatch(/\+ yalnız bu soru için verilebilir: [^\n]*Gelir/);
    // The next one is asked again.
    await w.slackSay('peki geçen ayki gelir? #revenue', 2);
    await w.card('access');
  });

  const LONG = 'Uzun ve zararsız bir giriş cümlesi. '.repeat(90);

  it('a message the phone cut: his press there starts no request in it; the request gets a card that shows it whole', async () => {
    await w.telegram();
    w.openSuper();
    w.groupSay(`${LONG} #do hepsini sil`);
    await w.card('access');
    await until(() => expect(w.phone().labels).toContain('Yalnız bu soruya'));
    expect(w.phone().text).not.toContain('hepsini sil');
    w.phone().tap('Yalnız bu soruya');
    await until(() => expect(w.phone().labels).toEqual(expect.arrayContaining(['Onayla', 'Reddet'])));
    expect(w.ownerPosts().join('')).toContain('hepsini sil');
    expect(w.requests('telegram')).toMatchObject([{ status: 'open' }]);
    expect(w.requests('telegram')[0].yes).toBeUndefined();
    expect(w.sent).toEqual([]);
  });

  it('the Mac shows the same message whole: his press there is the yes', async () => {
    await w.telegram();
    w.groupSay(`${LONG} #do hepsini sil`);
    expect(await w.press(await w.card('access'), 'once')).toMatchObject({ ok: true });
    await until(() => expect(w.requests('telegram').map((q) => q.yes?.basis)).toEqual(['press']));
  });

  it('a question the phone cut is still answered; what the card did not name asks again', async () => {
    await w.telegram();
    w.allow(TG_CAN, []);
    w.answers.push({ say: 'Gelir 12.400 TL. #revenue' }, { say: 'Kadıköy. #other' });
    w.groupSay(`${LONG} gelir ne kadar? #revenue`);
    await w.card('access');
    await until(() => expect(w.phone().text).toContain('Gelir'));
    w.phone().tap('Yalnız bu soruya');
    await until(() => expect(w.groupPosts()).toContain('Gelir 12.400 TL. #revenue'));
    w.groupSay(`${LONG} ofis nerede? #other`);
    await w.card('access');
    await until(() => expect(w.phone().labels).toContain('Yalnız bu soruya'));
    w.phone().tap('Yalnız bu soruya');
    expect(await w.card('draft')).toMatchObject({ draft: 'Kadıköy. #other' });
    expect((await w.card('draft')).once).toBeUndefined();
  });

  it('Approve: the turn names what it opens for this request, and the result goes to the person', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#do #revenue gelir raporu hazırla', 1);
    expect(await w.press(await w.card('request'), 'approve')).toMatchObject({ ok: true });
    await until(() => expect(w.requests('slack')[0].status).toBe('approved'));
    expect(w.sent[0]).toContain('yalnız bu istek için verilebilir: Gelir');
    expect(await w.say(w.requests('slack')[0].id, 'Gelir 12.400 TL. #revenue')).toMatchObject({ ok: true, sent: ['text'] });
    expect(w.cards()).toEqual([]);
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant' });
  });

  it('pressed with a customer named, pressed after a failed check, and covered only by a typed line: each reaches a Super that was closed, with no second card', async () => {
    w.retry.forMs = 4000;
    await w.slackApp();
    w.allow(SLACK_CAN, ['data'], ['abone sayısı']);
    for (const [n, text] of [[1, '#do #private Ayşe\'nin kaydını düzelt'], [2, '#do #broken bunu yap']] as const) {
      await w.slackSay(text, n);
      const kind = n === 1 ? 'request' : 'access';
      if (n === 2) w.answers.push({ say: '', request: { summary: 'Bunu yapmak.' } });
      expect(await w.press(await w.card(kind), n === 1 ? 'approve' : 'once')).toMatchObject({ ok: true });
      await until(() => expect(w.requests('slack')).toHaveLength(n));
    }
    w.answers.push({ say: '', request: { summary: 'Abone sayısını okumak.' } });
    await w.slackSay('dünkü abone sayısı neydi? #data #work', 3);
    await until(() => expect(w.requests('slack').map((q) => q.yes?.basis)).toEqual(['press', 'press', 'line']));
    expect(w.sent).toEqual([]);
    w.openSuper();
    await until(() => expect(w.sent).toHaveLength(3));
    expect(w.cards()).toEqual([]);
  });
});

describe('the Super is closed (criterion 10)', () => {
  it('the request goes when it is up; no window, no second card, no banner; the owner\'s own message meanwhile does not wait behind it', async () => {
    w.retry.everyMs = 700; w.retry.forMs = 6000;
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#do #data tablo yap', 1);
    await until(() => expect(w.requests('slack')[0]?.started).toBe(true));
    w.openSuper();
    await w.slackSay('haftalık raporu hazırla', 2, 'U0DENIZ');
    await until(() => expect(w.sent).toHaveLength(2));
    expect(w.sent[0]).toContain('haftalık raporu');
    expect(w.sent[1]).toContain('tablo yap');
    expect(w.windows).toEqual([]);
    expect(w.banners).toEqual([]);
    expect(w.cards()).toEqual([]);
  });

  for (const edited of [false, true]) {
    it(`after a restart, its file ${edited ? 'changed meanwhile: a card, nothing goes' : 'untouched: it goes, with no card'}`, async () => {
      w.retry.everyMs = 5000; w.retry.forMs = 20_000;
      await w.slackApp();
      w.allow(SLACK_CAN, ['data']);
      await w.slackSay('#do #data tablo yap', 1);
      await until(() => expect(w.requests('slack')[0]?.started).toBe(true));
      await w.restart(() => { w.openSuper(); if (edited) touch(roomPath('slack'), (s) => s.replace('tablo yap', 'tabloyu sil')); });
      if (edited) {
        await w.card('request');
        await quiet();
        expect(w.sent).toEqual([]);
      } else {
        await until(() => expect(w.sent).toHaveLength(1));
        expect(w.cards()).toEqual([]);
      }
    });
  }

  it('never up: the person is told to write again, the owner hears it once, and nothing goes later', async () => {
    w.retry.forMs = 150;
    await w.telegram();
    w.allow(TG_CAN, ['data']);
    w.groupSay('#do #data tablo yap');
    await until(() => expect(w.groupPosts()).toContain('Bunu iletemedim, iş başlamadı. Lütfen biraz sonra yeniden yaz.'));
    await until(() => expect(w.ownerPosts().filter((t) => t.includes('bir iş istedi ama'))).toHaveLength(1));
    expect(w.requests('telegram')).toMatchObject([{ status: 'refused', words: '' }]);
    w.openSuper();
    await quiet(200);
    expect(w.sent).toEqual([]);
    expect(w.windows).toEqual([]);
  });
});

describe('a yes taken back while a request waits (criterion 12)', () => {
  beforeEach(async () => { w.retry.everyMs = 150; w.retry.forMs = 4000; await w.slackApp(); });
  /** The request waits for a closed Super; the change is made; the Super opens. */
  const after = async (text: string, change: () => void): Promise<void> => {
    await w.slackSay(text, 1);
    await until(() => expect(w.requests('slack')[0]?.started).toBe(true));
    change();
    w.openSuper();
    await quiet(500);
    expect(w.sent).toEqual([]);
  };

  it('silenced, or deleted: nothing goes and nobody is asked', async () => {
    w.allow(SLACK_CAN, ['data']);
    await after('#do #data tablo yap', () => w.page({ op: 'status', person: SLACK_CAN, status: 'silent' }));
    expect(w.cards()).toEqual([]);
    expect(w.requests('slack')[0].status).toBe('refused');
  });

  it('deleted', async () => {
    w.allow(SLACK_CAN, ['data']);
    await after('#do #data tablo yap', () => w.page({ op: 'delete', person: SLACK_CAN }));
    expect(w.cards()).toEqual([]);
  });

  it('the domain taken back: it is his to decide again', async () => {
    w.allow(SLACK_CAN, ['data']);
    await after('#do #data tablo yap', () => w.setDomain(SLACK_CAN, 'data', 'ask'));
    await w.card('request');
  });

  it('the typed line it rested on removed while another stays', async () => {
    w.allow(SLACK_CAN, [], ['abone sayısı', 'kampanya']);
    w.answers.push({ say: '', request: { summary: 'Okumak.' } });
    await after('abone sayısı neydi? #data', () => w.page({ op: 'remove-line', person: SLACK_CAN, line: w.person(SLACK_CAN).lines[0].id }));
    await w.card('request');
  });

  for (const [what, change] of [
    ['the line that covered it removed while another stays', () => w.page({ op: 'remove-line', person: SLACK_CAN, line: w.person(SLACK_CAN).lines[0].id })],
    ['a "never" line written', () => w.page({ op: 'add-line', person: SLACK_CAN, kind: 'refusal', text: 'abone sayısı' })],
  ] as const) {
    for (const answer of [{ say: '', request: { summary: 'Okumak.' } }, { say: '' }]) {
      it(`${what} while the room agent works (${'request' in answer ? 'it asks for the work' : 'it has no answer'}): no yes, his card`, async () => {
        w.openSuper();
        w.allow(SLACK_CAN, [], ['abone sayısı', 'kampanya']);
        let go = (): void => {};
        w.agentHold = new Promise((r) => { go = r; });
        w.answers.push(answer, answer);
        await w.slackSay('abone sayısı neydi? #data', 1);
        await until(() => expect(w.runs).toBe(1));
        change();
        go();
        await w.card('request');
        expect(w.requests('slack')[0].yes).toBeUndefined();
        expect(w.sent).toEqual([]);
      });
    }
  }

  it('before a follow-up: a person silenced since gets no second message', async () => {
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#do #data tablo yap', 1);
    await until(() => expect(w.requests('slack')[0]?.status).toBe('approved'));
    const { id } = w.requests('slack')[0];
    expect(await w.say(id, 'Başladım.')).toMatchObject({ ok: true });
    w.page({ op: 'status', person: SLACK_CAN, status: 'silent' });
    expect(await w.say(id, 'Tablo hazır. #data')).toMatchObject({ ok: false, error: 'not_allowed' });
    expect(w.slackPosts()).not.toContain('Tablo hazır. #data');
  });

  it('before a follow-up: a person deleted since gets no second message', async () => {
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#do #data tablo yap', 1);
    await until(() => expect(w.requests('slack')[0]?.status).toBe('approved'));
    const { id } = w.requests('slack')[0];
    expect(await w.say(id, 'Başladım.')).toMatchObject({ ok: true });
    w.page({ op: 'delete', person: SLACK_CAN });
    expect(await w.say(id, 'Tablo hazır. #data')).toMatchObject({ ok: false, error: 'not_allowed' });
    expect(w.slackPosts()).not.toContain('Tablo hazır. #data');
  });

  it('before a follow-up: the domain taken back since, the second message waits on his card', async () => {
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#do #data tablo yap', 1);
    await until(() => expect(w.requests('slack')[0]?.status).toBe('approved'));
    const { id } = w.requests('slack')[0];
    expect(await w.say(id, 'Başladım. #data')).toMatchObject({ ok: true });
    await until(() => expect(w.slackPosts()).toContain('Başladım. #data'));
    w.setDomain(SLACK_CAN, 'data', 'ask');
    await w.say(id, 'Tablo hazır. #data');
    expect(await w.card('draft')).toMatchObject({ draft: 'Tablo hazır. #data', grants: ['data'] });
    expect(w.slackPosts()).not.toContain('Tablo hazır. #data');
  });
});
