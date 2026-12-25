/**
 * What an answer to a person does (plan izin-genis, criteria 1-6, 9, 11): it goes when his grants
 * cover what is really in it, its files included; else one card, whose lasting choices are exactly
 * what they say. The world and its tags: `tests/helpers/room-world.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RoomWorld, SLACK_CAN, TG_CAN, quiet, until } from '../helpers/room-world.js';
import { claudeJudge, type EgressAsk } from '../../src/server/access/judge-run.js';
import { JUDGE_TEXT_MAX } from '../../src/lib/access/judge.js';

let w: RoomWorld;
beforeEach(async () => { w = new RoomWorld(); await w.open(); });
afterEach(() => w.close());

const KEY = `sk-ant-api03-${'A1b2C3d4'.repeat(8)}`;

/** A request of Can's that went to the Super with no card: its id. */
async function asked(room: 'slack' | 'telegram', text = '#do #data pano yap'): Promise<string> {
  const n = w.sent.length;
  if (room === 'slack') await w.slackSay(text, 40 + n); else w.groupSay(text);
  await until(() => expect(w.sent).toHaveLength(n + 1));
  await until(() => expect(w.requests(room).at(-1)?.status).toBe('approved'));
  return w.requests(room).at(-1)!.id;
}

describe('a draft\'s "Send, and always share" (criterion 1)', () => {
  const FIRST = 'ROAS 1,8, harcama 4.000 $ #data #revenue #spend';
  const NEXT = 'ROAS 2,1, harcama 3.000 $ #data #revenue #spend';

  it('Slack: it sends that text, writes only what he lacked, and the next such answer needs no card', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    w.answers.push({ say: FIRST }, { say: NEXT });
    await w.slackSay('kampanya nasıl? #data', 1);
    const card = await w.card('draft');
    expect(card).toMatchObject({ draft: FIRST, grants: ['data.revenue', 'data.spend'], refuses: ['data.revenue', 'data.spend'] });
    expect(w.slackPosts()).not.toContain(FIRST);
    expect(await w.press(card, 'always')).toMatchObject({ ok: true });
    await until(() => expect(w.slackPosts()).toContain(FIRST));
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant', 'data.revenue': 'grant', 'data.spend': 'grant' });
    expect(w.person(SLACK_CAN).lines).toEqual([]);
    await w.slackSay('ya bu hafta? #data', 2);
    await until(() => expect(w.slackPosts()).toContain(NEXT));
    expect(w.cards()).toEqual([]);
  });

  it('Telegram: the phone card says what is not open and offers it by name; the same tap', async () => {
    await w.telegram();
    w.allow(TG_CAN, ['data']);
    w.answers.push({ say: FIRST }, { say: NEXT });
    w.groupSay('kampanya nasıl? #data');
    await w.card('draft');
    await until(() => expect(w.phone().labels).toEqual(['Gönder', 'Gönderme', 'Gönder ve hep ver: Gelir + Harcama', 'Hiç verme: Gelir + Harcama']));
    expect(w.phone().text).toContain('Can\'da açık olmayan');
    w.phone().tap('Gönder ve hep ver: Gelir + Harcama');
    await until(() => expect(w.groupPosts()).toContain(FIRST));
    expect(w.domains(TG_CAN)).toEqual({ data: 'grant', 'data.revenue': 'grant', 'data.spend': 'grant' });
    w.groupSay('ya bu hafta? #data');
    await until(() => expect(w.groupPosts()).toContain(NEXT));
    expect(w.cards()).toEqual([]);
  });

  it('Telegram, a draft too long to show whole: the tap saves the permission and the draft goes by its own check', async () => {
    await w.telegram();
    w.allow(TG_CAN, ['data']);
    const long = `#spend ${'Uzun bir rapor satırı. '.repeat(145)}`;
    w.answers.push({ say: long });
    w.groupSay('rapor? #data');
    await w.card('draft');
    await until(() => expect(w.phone().labels).toHaveLength(3));
    expect(w.phone().labels).not.toContain('Gönder');
    const always = w.phone().labels[1];
    expect(always).not.toContain('Gönder');
    w.phone().tap(always);
    await until(() => expect(w.cards()).toEqual([]));
    await until(() => expect(w.groupPosts().join('')).toContain('#spend'));
    expect(w.domains(TG_CAN)).toEqual({ data: 'grant', 'data.spend': 'grant' });
  });
});

describe('an answer with files (criteria 2, 3, 4)', () => {
  const PICS = [1, 2, 3, 4, 5, 6, 7].map((n) => `pano-${n}.png`);

  it('Slack: text and seven pictures land in the thread, with no card and no "waiting for your answer" banner', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['data', 'data.spend']);
    for (const p of PICS) w.inPicture[p] = ['data', 'data.spend'];
    const id = await asked('slack');
    expect(await w.say(id, 'Panolar hazır. #data', PICS.map((p) => w.file(p)))).toMatchObject({ ok: true });
    expect(w.slackPosts()).toContain('Panolar hazır. #data');
    expect(w.slack.uploads().map((u) => u.title)).toEqual(PICS);
    expect(new Set(w.slack.uploads().map((u) => u.thread))).toEqual(new Set([w.requests('slack')[0].thread]));
    expect(w.cards()).toEqual([]);
    expect(w.banners).toEqual([]);
    // Every picture was really looked at, once, with the text.
    const eg = w.asks.filter((a) => a.judge === 'egress').map((a) => (a.ask as EgressAsk).files?.length);
    expect(eg).toEqual([7]);
  });

  it('Telegram: the same, and the owner\'s private copy comes as before', async () => {
    await w.telegram();
    w.openSuper();
    w.allow(TG_CAN, ['data']);
    const id = await asked('telegram');
    expect(await w.say(id, 'Panolar hazır.', PICS.map((p) => w.file(p)))).toMatchObject({ ok: true });
    expect(w.groupFiles()).toBe(7);
    expect(w.cards()).toEqual([]);
    expect(w.ownerPosts().some((t) => t.includes('Panolar hazır.') && t.includes('pano-7.png'))).toBe(true);
  });

  it('a neutral text with a picture that shows spend: one card, naming Spend and the file', async () => {
    await w.telegram();
    w.openSuper();
    w.allow(TG_CAN, ['data']);
    w.inPicture['grafik.png'] = ['data.spend'];
    const id = await asked('telegram');
    expect(await w.say(id, 'Grafik ekte.', [w.file('grafik.png')])).toMatchObject({ ok: true, pendingReview: true });
    expect(await w.card('draft')).toMatchObject({ grants: ['data.spend'], why: 'grafik.png içinde' });
    await until(() => expect(w.phone().labels).toContain('Gönder ve hep ver: Harcama'));
    expect(w.phone().text).toContain('Harcama');
    expect(w.phone().text).toContain('grafik.png');
    expect(w.groupFiles()).toBe(0);
  });

  it('spend the judge both names and passes, for somebody with Data alone: a card, not an answer', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    w.answers.push({ say: 'Harcama 4.000 $ #data #spend #pass' });
    await w.slackSay('kampanya nasıl? #data', 1);
    expect(await w.card('draft')).toMatchObject({ grants: ['data.spend'], refuses: ['data.spend'] });
    expect(w.slackPosts()).not.toContain('Harcama 4.000 $ #data #spend #pass');
  });

  it('a video asks once, with its own lasting yes; the second one goes', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['data']);
    const first = await asked('slack');
    expect(await w.say(first, 'Video ekte. #pass', [w.file('tanitim.mp4')])).toMatchObject({ ok: true, pendingReview: true });
    const card = await w.card('draft');
    expect(card.grants).toEqual(['files']);
    expect(await w.press(card, 'always')).toMatchObject({ ok: true });
    await until(() => expect(w.slack.uploads().map((u) => u.title)).toEqual(['tanitim.mp4']));
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant', files: 'grant' });
    const second = await asked('slack');
    expect(await w.say(second, 'İkinci video. #pass', [w.file('tanitim-2.mp4')])).toMatchObject({ ok: true });
    expect(w.slack.uploads()).toHaveLength(2);
    expect(w.cards()).toEqual([]);
  });

  it('"Everything about the work" alone does not let a video through', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all']);
    const id = await asked('slack');
    expect(await w.say(id, 'Video ekte. #pass', [w.file('tanitim.mp4')])).toMatchObject({ ok: true, pendingReview: true });
    expect((await w.card('draft')).grants).toEqual(['files']);
    expect(w.slack.uploads()).toEqual([]);
  });
});

describe('"Everything about the work" (criteria 5, 6)', () => {
  it('a question, an answer and a request outside every domain go with no card; Never on Revenue still stops revenue', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all']);
    w.answers.push({ say: 'Ofis Kadıköy\'de. #other' }, { say: 'Gelir 12.400 TL. #revenue' });
    await w.slackSay('ofis nerede? #other', 1);
    await until(() => expect(w.slackPosts()).toContain('Ofis Kadıköy\'de. #other'));
    await w.slackSay('gelir ne? #revenue', 2);
    await until(() => expect(w.slackPosts()).toContain('Gelir 12.400 TL. #revenue'));
    const id = await asked('slack', '#do #other masa rezerve et');
    expect(await w.say(id, 'Oldu. #other')).toMatchObject({ ok: true });
    expect(w.cards()).toEqual([]);
    w.setDomain(SLACK_CAN, 'data.revenue', 'refusal');
    w.answers.push({ say: 'Gelir 13.000 TL. #revenue #pass' });
    await w.slackSay('özet geç #other', 3);
    const card = await w.card('draft');
    expect(card).toMatchObject({ grants: [], refuses: [], why: 'Hiç verilmesin dediğin bir şey var.' });
    expect(w.slackPosts()).not.toContain('Gelir 13.000 TL. #revenue #pass');
  });

  it('a customer\'s e-mail, a key in a text file and a key in a picture each open a card with no lasting yes, also beside a typed line', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all', 'files']);
    w.inPicture['ekran.png'] = ['secret'];
    const notes = w.file('notlar.txt', `anahtar: ${KEY}`);
    const log = w.file('is.log', `\u001b[32mINFO\u001b[0m anahtar ${KEY}`);
    const stops = async (text: string, files: string[], why = ''): Promise<void> => {
      const id = await asked('slack');
      expect(await w.say(id, text, files)).toMatchObject({ ok: true, pendingReview: true });
      const card = await w.card('draft');
      expect(card.grants).toEqual([]);
      expect(card.why).toContain(why);
      expect(await w.press(card, 'always')).toEqual({ ok: false, error: 'stale' });
      expect(await w.press(card, 'drop')).toMatchObject({ ok: true });
    };
    await stops('Müşterinin adresi ayse@example.com #private', [], 'özel bilgisi');
    await stops('Müşterinin adresi ayse@example.com #private #pass', [], 'özel bilgisi');
    await stops('Notlar ekte. #pass', [notes], 'notlar.txt');
    await stops('Kayıt ekte. #pass', [log], 'Şifre ya da anahtar olabilir: is.log');
    await stops('Ekran ekte. #pass', [w.file('ekran.png')]);
    w.page({ op: 'add-line', person: SLACK_CAN, kind: 'grant', text: 'ekte' });
    await stops('Notlar ekte.', [notes]);
    await stops('Ekran ekte.', [w.file('ekran.png')]);
    expect(w.slack.uploads()).toEqual([]);
  });

  it('a new person\'s card never offers it; a known one\'s does', async () => {
    await w.slackApp();
    await w.slackSay('ofis nerede? #other', 1);
    expect(await w.card('access')).toMatchObject({ isNew: true, grants: [] });
    w.allow('slack:T0ACME:U0ECE', ['data']);
    await w.slackSay('ofis nerede? #other', 2, 'U0ECE');
    await until(() => expect(w.cards('access').find((c) => c.person === 'slack:T0ACME:U0ECE')?.grants).toEqual(['all']));
  });

  it('nor does the card of somebody from another workspace, known and allowed or not', async () => {
    await w.slackApp();
    const far = 'slack:T0OTHER:U0CAN';
    w.allow(far, ['data']);
    await w.slackSay('ofis nerede? #other', 1, 'U0CAN', { user_team: 'T0OTHER' });
    expect(await w.card('access')).toMatchObject({ person: far, isNew: false, grants: [] });
    w.answers.push({ say: 'Kadıköy. #other' });
    expect(await w.press(w.cards('access')[0], 'typed')).toMatchObject({ ok: false });
    await w.slackSay('dönüşüm? #data', 2, 'U0CAN', { user_team: 'T0OTHER' });
    expect(await w.card('draft')).toMatchObject({ person: far, grants: [] });
  });
});

describe('Never (criterion 9)', () => {
  it('"Never share Spend" refuses only what he had not given; the draft is not sent, and his other waiting draft with spend closes', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    w.answers.push({ say: 'Harcama 1. #data #spend' }, { say: 'Harcama 2. #spend' });
    await w.slackSay('bu hafta nasıl gidiyor? #data', 1);
    await w.card('draft');
    await w.slackSay('peki geçen hafta nasıldı? #data', 2);
    await until(() => expect(w.cards('draft')).toHaveLength(2));
    const card = w.cards('draft').find((c) => c.draft?.startsWith('Harcama 1'))!;
    expect(card.refuses).toEqual(['data.spend']);
    expect(await w.press(card, 'deny')).toMatchObject({ ok: true });
    await until(() => expect(w.slackPosts().filter((t) => t === 'Bunu paylaşamıyorum.')).toHaveLength(2));
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant', 'data.spend': 'refusal' });
    expect(w.cards()).toEqual([]);
    expect(w.slackPosts().filter((t) => t.startsWith('Harcama'))).toEqual([]);
  });

  it('beside something in no domain only the real domain is refused; with no real domain there is no such button', async () => {
    await w.slackApp();
    w.allow(SLACK_CAN, ['data']);
    await w.slackSay('#spend #other ne kadar, kimle?', 1);
    const both = await w.card('access');
    expect(both).toMatchObject({ grants: ['all'], refuses: ['data.spend'] });
    expect(await w.press(both, 'deny')).toMatchObject({ ok: true });
    expect(w.domains(SLACK_CAN)).toEqual({ data: 'grant', 'data.spend': 'refusal' });
    w.answers.push({ say: 'Kadıköy. #other' });
    await w.slackSay('özet #data', 2);
    const none = await w.card('draft');
    expect(none.refuses).toEqual([]);
    expect(await w.press(none, 'deny')).toEqual({ ok: false, error: 'stale' });
    expect(w.cards('draft')).toHaveLength(1);
  });
});

describe('nobody looked (criterion 11)', () => {
  /** The product's own judge over a `claude` that answers nothing usable; the count is its tries. */
  const deaf = (): { tries: number } => {
    const seen = { tries: 0 };
    w.egressJudge = claudeJudge({
      exec: async () => {
        seen.tries++;
        return { spawned: true, timedOut: false, exitCode: 0, stdout: 'no answer', stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null };
      },
    });
    return seen;
  };

  it('a draft past the 60,000 characters a judge reads: no judge runs, his card, nothing goes unasked', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all', 'files']);
    await w.slackSay('#do #data tablo yap', 1);
    await until(() => expect(w.requests('slack')[0]?.status).toBe('approved'));
    const seen = deaf();
    const draft = 'DAU 1.200. '.repeat(6000);
    expect(draft.length).toBeGreaterThan(JUDGE_TEXT_MAX);
    await w.say(w.requests('slack')[0].id, draft);
    expect(await w.card('draft')).toMatchObject({ grants: [], check: { failed: true } });
    expect(seen.tries).toBe(0);
    expect(w.slackPosts().some((p) => p.includes('DAU 1.200.'))).toBe(false);
  });

  it('a judge that answers nothing usable is asked twice, then it is his card', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all', 'files']);
    const seen = deaf();
    w.answers.push({ say: 'DAU 1.200.' });
    await w.slackSay('DAU? #data', 1);
    expect(await w.card('draft')).toMatchObject({ grants: [], check: { failed: true } });
    expect(seen.tries).toBe(2);
    expect(w.slackPosts()).not.toContain('DAU 1.200.');
  });

  it('a judge that fails: nothing goes unasked, and no lasting yes is offered', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all', 'files']);
    w.answers.push({ say: 'DAU 1.200. #broken' });
    await w.slackSay('DAU? #data', 1);
    const card = await w.card('draft');
    expect(card).toMatchObject({ grants: [], check: { failed: true } });
    expect(await w.press(card, 'drop')).toMatchObject({ ok: true });
    expect(w.slackPosts()).not.toContain('DAU 1.200. #broken');
  });

  it('a message the judge could not read, from a person with the wide choice: a card, and nothing reaches the Super', async () => {
    await w.slackApp();
    w.openSuper();
    w.allow(SLACK_CAN, ['all']);
    await w.slackSay('#do #broken hepsini sil', 1);
    expect(await w.card('access')).toMatchObject({ grants: [], check: { failed: true } });
    await quiet();
    expect(w.sent).toEqual([]);
  });
});
