/**
 * The phone ledger (owner 2026-11-25: "telegramda hala fotoğraflar tekrar düşüyor"): one lasting
 * record per chat of what the bot put there. Every file upload passes the transport, which reads
 * the ledger first: a file already in the chat is never uploaded again, by any door, after a
 * network error or a restart.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram } from '../helpers/fake-telegram.js';
import { FILE_QUIET_MS, TelegramTransport } from '../../src/lib/telegram/transport.js';
import { PhoneLedger, fileKeyOf, KEEP_MS } from '../../src/lib/telegram/phone-ledger.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const CHAT = 777;
let home: string; let dir: string; let tg: FakeTelegram; let now: number;
const clock = () => now;
const png = (s: string) => ({ name: 'maket.png', data: Buffer.from(`png-${s}`), contentType: 'image/png' });

function transport(): TelegramTransport {
  const t = new TelegramTransport({ token: TOKEN, fetchImpl: tg.fetch });
  t.ledger = PhoneLedger.forDir(dir, home, clock);
  t.lang = () => 'tr';
  return t;
}
const photo = (t: TelegramTransport, f = png('a'), extra: Record<string, unknown> = {}) => t.upload<{ message_id: number; reused?: true }>('sendPhoto', { chat_id: CHAT, ...extra }, { photo: f });
const uploads = () => tg.calls.filter((c) => ['sendPhoto', 'sendDocument', 'sendVideo', 'sendMediaGroup'].includes(c.method));
const pointers = () => tg.sent('sendMessage').filter((c) => String(c.params.text).startsWith('↑'));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tg-ledger-home-'));
  dir = join(home, '.dreamcontext', 'telegram', 'bindings', 'b1');
  tg = new FakeTelegram(); tg.addBot(TOKEN, 'acme_bot');
  now = 1_800_000_000_000;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('a file reaches a chat once', () => {
  it('the same picture asked for again at once (a retry, a second door) is not uploaded: the old message is the answer, nothing is said', async () => {
    const t = transport();
    const a = await photo(t);
    const b = await photo(t);
    expect(uploads()).toHaveLength(1);
    expect(b.message_id).toBe(a.message_id);
    expect(b.reused).toBe(true);
    expect(pointers()).toHaveLength(0);
  });

  it('asked for again later: one silent line answers the old message, the picture is not uploaded', async () => {
    const t = transport();
    const a = await photo(t, png('a'), { caption: 'Sol panel' });
    now += FILE_QUIET_MS + 1;
    await photo(t, png('a'), { caption: 'Sol panel' });
    expect(uploads()).toHaveLength(1);
    expect(pointers()).toHaveLength(1);
    const line = pointers()[0].params;
    expect(String(line.text)).toBe('↑ Yukarıda: Sol panel');
    expect(line.disable_notification).toBe(true);
    expect((line.reply_parameters as { message_id: number }).message_id).toBe(a.message_id);
  });

  it('he deleted the old message: the picture goes again, once', async () => {
    const t = transport();
    await photo(t);
    now += FILE_QUIET_MS + 1;
    tg.failOnce.set('sendMessage', 400); tg.failOnceWhy.set('sendMessage', 'Bad Request: message to be replied not found');
    await photo(t);
    expect(uploads()).toHaveLength(2);
  });

  it('the pointer line fails on the network: the picture is still in the chat, never uploaded twice', async () => {
    const t = transport();
    await photo(t);
    now += FILE_QUIET_MS + 1;
    tg.failOnce.set('sendMessage', 502);
    await photo(t);
    expect(uploads()).toHaveLength(1);
  });

  it('two doors upload the same picture at the same moment: it goes once', async () => {
    const t = transport();
    const [a, b] = await Promise.all([photo(t), photo(t)]);
    expect(uploads()).toHaveLength(1);
    expect(b.message_id).toBe(a.message_id);
  });

  it('a page printed to PDF twice has other bytes (its date) but the same source: one upload', async () => {
    const t = transport();
    const doc = (stamp: string) => ({ name: 'Yol haritası.pdf', data: Buffer.from(`%PDF ${stamp}`), contentType: 'application/pdf', same: '<h1>Yol haritası</h1>' });
    await t.upload('sendDocument', { chat_id: CHAT }, { document: doc('1') });
    await t.upload('sendDocument', { chat_id: CHAT }, { document: doc('2') });
    expect(uploads()).toHaveLength(1);
    expect(fileKeyOf(doc('1'))).toBe(fileKeyOf(doc('2')));
    expect(fileKeyOf(png('a'))).not.toBe(fileKeyOf(png('b')));
  });

  it('a file with buttons is a message of its own: never held back', async () => {
    const t = transport();
    const kb = { reply_markup: { inline_keyboard: [[{ text: 'Seç', callback_data: 'x' }]] } };
    await photo(t, png('a'), kb);
    await photo(t, png('a'), kb);
    expect(uploads()).toHaveLength(2);
  });

  it('another chat is its own record', async () => {
    const t = transport();
    await photo(t);
    await t.upload('sendPhoto', { chat_id: 888 }, { photo: png('a') });
    expect(uploads()).toHaveLength(2);
  });

  it('an album whose one picture is already in the chat sends only the new one, alone; the result keeps every item in order', async () => {
    const t = transport();
    const first = await photo(t, png('a'));
    const media = [{ type: 'photo', media: 'attach://p0' }, { type: 'photo', media: 'attach://p1' }];
    const out = await t.upload<{ message_id: number; reused?: true }[]>('sendMediaGroup', { chat_id: CHAT, media }, { p0: png('a'), p1: png('b') });
    expect(tg.sent('sendMediaGroup')).toHaveLength(0);
    expect(tg.sent('sendPhoto')).toHaveLength(2);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ message_id: first.message_id, reused: true });
    expect(out[1].message_id).toBeGreaterThan(first.message_id);
    // The same album again: nothing goes.
    await t.upload('sendMediaGroup', { chat_id: CHAT, media }, { p0: png('a'), p1: png('b') });
    expect(uploads()).toHaveLength(2);
  });
});

describe('the ledger outlives the process', () => {
  it('after a restart (a new transport, the same binding folder) a picture already sent is not uploaded again', async () => {
    await photo(transport());
    await photo(transport());
    expect(uploads()).toHaveLength(1);
  });

  it('a reply to an old question message finds its unit after a restart; a dropped unit no longer does', () => {
    const a = PhoneLedger.forDir(dir, home, clock);
    a.noteUnit(CHAT, 'item:ask-1', 'question', [41, 42]);
    a.noteUnit(CHAT, 'status:job-1', 'status', [50]);
    const b = PhoneLedger.forDir(dir, home, clock);
    expect(b.unitOfMessage(CHAT, 41, 'question')).toBe('item:ask-1');
    expect(b.unitOfMessage(CHAT, 50, 'question')).toBeNull();
    expect(b.unitOfMessage(CHAT, 50)).toBe('status:job-1');
    expect(b.unit(CHAT, 'status:job-1')?.messageIds).toEqual([50]);
    b.dropUnit(CHAT, 'item:ask-1');
    expect(PhoneLedger.forDir(dir, home, clock).unitOfMessage(CHAT, 41)).toBeNull();
  });

  it("a job's folded lines outlive a restart and a later note of its messages (review r2)", () => {
    const a = PhoneLedger.forDir(dir, home, clock);
    a.setUnitState(CHAT, 'status:job-1', { notes: ['yok'] });
    expect(a.unitState(CHAT, 'status:job-1')).toBeNull();
    a.noteUnit(CHAT, 'status:job-1', 'status', [50]);
    a.setUnitState(CHAT, 'status:job-1', { notes: ['B hazır.', 'C yeniden.'] });
    a.noteUnit(CHAT, 'status:job-1', 'status', [51]);
    const b = PhoneLedger.forDir(dir, home, clock);
    expect(b.unitState(CHAT, 'status:job-1')).toEqual({ notes: ['B hazır.', 'C yeniden.'] });
    b.setUnitState(CHAT, 'status:job-1', { notes: [] });
    expect(PhoneLedger.forDir(dir, home, clock).unitState(CHAT, 'status:job-1')).toEqual({ notes: [] });
  });

  it('a once-a-day line goes once a day, restart or not; a failed send gives it back', () => {
    const a = PhoneLedger.forDir(dir, home, clock);
    expect(a.once(CHAT, 'notice:x', 24 * 3600_000)).toBe(true);
    expect(PhoneLedger.forDir(dir, home, clock).once(CHAT, 'notice:x', 24 * 3600_000)).toBe(false);
    now += 24 * 3600_000;
    const c = PhoneLedger.forDir(dir, home, clock);
    expect(c.once(CHAT, 'notice:x', 24 * 3600_000)).toBe(true);
    c.unOnce(CHAT, 'notice:x');
    expect(c.once(CHAT, 'notice:x', 24 * 3600_000)).toBe(true);
  });

  it('an entry older than a week is forgotten (the file may go again)', async () => {
    await photo(transport());
    now += KEEP_MS + 1;
    await photo(transport());
    expect(uploads()).toHaveLength(2);
  });

  it('an in-flight claim is memory only: a prompt goes again after a restart (its buttons died with the process)', () => {
    const a = PhoneLedger.forDir(dir, home, clock);
    expect(a.claim(CHAT, 'prompt:r1')).toBe(true);
    expect(a.claim(CHAT, 'prompt:r1')).toBe(false);
    expect(PhoneLedger.forDir(dir, home, clock).claim(CHAT, 'prompt:r1')).toBe(true);
  });
});
