/**
 * Routine results through the member's own bot (plan V, W4-W8, Y2-Y3, Z3, AA3).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FakeTelegram } from '../helpers/fake-telegram.js';
import { approvalNeededOf, FORWARD_LINES, buildRoutineForward, mintRunPostKey, routineReachesPhone, runPostStamp, verifiedRunPosts, type ForwardInput } from '../../src/lib/telegram/member-forward.js';
import { bindingDir, scopeOfContextRoot, writeBinding, writeTelegramJson } from '../../src/lib/telegram/config.js';
import { appendThreadEntry, readThreadRun, threadEntryContentHash } from '../../src/lib/automations/threads.js';
import { projectKey } from '../../src/lib/local-store.js';
import type { ThreadEntry } from '../../src/lib/automations/types.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

const TOKEN = '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const RUN = '2026-11-08T09:00:00.000Z';
let home: string; let root: string; let tg: FakeTelegram; let key: string;

function post(text: string, opts: { stamp?: boolean; files?: string[]; summary?: { key: string; value: string }[] } = {}): ThreadEntry {
  return appendThreadEntry(root, 'daily', {
    runId: RUN, kind: 'agent', text, via: 'cli', ...(opts.files ? { files: opts.files } : {}), ...(opts.summary ? { summary: opts.summary } : {}),
    ...(opts.stamp !== false ? { runStamp: (id: string, h: string) => runPostStamp(key, id, h) } : {}),
  });
}
function input(over: Partial<ForwardInput> = {}): ForwardInput {
  const entries = readThreadRun(root, 'daily', RUN);
  return {
    contextRoot: root, slug: 'daily', title: 'Günlük rapor', agent: 'ua-manager', approvalHash: 'h1', status: 'ok', error: null,
    reviewPending: false, scheduled: true, runId: RUN, entries, verified: verifiedRunPosts(entries, RUN, key), home,
    fetchImpl: tg.fetch, sleep: async () => {}, ...over,
  };
}
function optIn(hash = 'h1'): void {
  writeTelegramJson(join(bindingDir(scopeOfContextRoot(root), 'ua-manager', home), 'forward.json'), { v: 1, routines: [{ projectKey: projectKey(dirname(root)), slug: 'daily', approvalHash: hash }] }, home);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tg-fwd-home-'));
  const project = mkdtempSync(join(tmpdir(), 'tg-fwd-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'agents'), { recursive: true });
  writeFileSync(join(root, 'agents', 'ua-manager.md'), '---\nname: UA\n---\n');
  tg = new FakeTelegram(); tg.addBot(TOKEN, 'ua_bot');
  key = mintRunPostKey();
  writeBinding(scopeOfContextRoot(root), 'ua-manager', { token: TOKEN, botId: 222222, botUsername: 'ua_bot', chatId: 777, userId: 777, boundAt: 'now' }, home);
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('run-post stamps (Y3, AA3)', () => {
  it('only a post stamped with this run\'s key verifies; unstamped, forged and other-key posts do not', () => {
    const good = post('iyi');
    const bare = post('stampsız', { stamp: false });
    const other = appendThreadEntry(root, 'daily', { runId: RUN, kind: 'agent', text: 'başka anahtar', via: 'runner', runStamp: (id, h) => runPostStamp(mintRunPostKey(), id, h) });
    const v = verifiedRunPosts(readThreadRun(root, 'daily', RUN), RUN, key);
    expect([...v]).toEqual([good.id]);
    expect(v.has(bare.id) || v.has(other.id)).toBe(false);
    expect(verifiedRunPosts(readThreadRun(root, 'daily', RUN), RUN, null).size).toBe(0);
  });

  it('a synced copy with the same id and different content does not verify', () => {
    const e = post('asıl metin');
    const forged = { ...e, text: 'değiştirilmiş' };
    expect(threadEntryContentHash(forged)).not.toBe(threadEntryContentHash(e));
    expect(verifiedRunPosts([forged], RUN, key).size).toBe(0);
  });
});

describe('what a member bot sends', () => {
  it('opted-in ok: paragraphs and list kept, a dream-html block as one Mac line, summary rows, an image attached', async () => {
    optIn();
    mkdirSync(join(root, 'tmp'), { recursive: true });
    writeFileSync(join(root, 'tmp', 'chart.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    post('Bugün:\n\n- harcama düştü\n- ROAS arttı\n\n```dream-html\n<h2>Grafik</h2>\n```', { files: ['tmp/chart.png'], summary: [{ key: 'ROAS', value: '2.1' }] });
    // A synced or hand-edited copy naming a file outside the brain, validly stamped: the send-time re-check refuses it.
    const [e] = readThreadRun(root, 'daily', RUN);
    const crafted = { ...e, files: ['tmp/chart.png', '../escape.png'] };
    crafted.stamp = runPostStamp(key, crafted.id, threadEntryContentHash(crafted));
    const send = buildRoutineForward(input({ entries: [crafted], verified: verifiedRunPosts([crafted], RUN, key) }));
    expect(send).not.toBeNull();
    await send!();
    const text = tg.texts().join('\n');
    expect(text).toContain('<b>Günlük rapor</b>');
    expect(text).toContain('• harcama düştü');
    expect(text).toContain("Mac'te: Grafik");
    expect(text).toContain('ROAS: 2.1');
    expect(text).toContain("Mac'te: escape.png (proje klasörünün dışında)");
    expect(tg.sent('sendPhoto')).toHaveLength(1);
  });

  it('a long routine result folds after its opening into one expandable quote (owner 2026-11-11)', async () => {
    optIn();
    post(Array.from({ length: 6 }, (_, i) => `Bölüm ${i}: ${'Harcama düştü, ROAS arttı, yeni kreatifler iyi gidiyor. '.repeat(5)}`).join('\n\n'));
    const [e] = readThreadRun(root, 'daily', RUN);
    const send = buildRoutineForward(input({ entries: [e], verified: verifiedRunPosts([e], RUN, key) }));
    await send!();
    const text = tg.texts().join('\n');
    expect(text).toContain('<b>Günlük rapor</b>');
    expect(text).toContain('<blockquote expandable>');
  });

  it('not opted in → nothing; failure → "Rutin çalışamadı" either way; review pending → one line (opted in only)', async () => {
    post('rapor');
    expect(buildRoutineForward(input())).toBeNull();
    const fail = buildRoutineForward(input({ status: 'failed', error: 'usage limit: sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA' }));
    await fail!();
    expect(tg.texts().at(-1)).toContain('Rutin çalışamadı: usage limit: [gizli]');
    expect(buildRoutineForward(input({ reviewPending: true }))).toBeNull();
    optIn();
    await buildRoutineForward(input({ reviewPending: true }))!();
    expect(tg.texts().at(-1)).toBe("✋ <b>Günlük rapor</b>: Mac'te kararını bekliyor");
  });

  it('an unclear run (no RUN OK / RUN FAILED line) always goes, like a failure, with its headline (otomasyon-durum)', async () => {
    const unclear = buildRoutineForward(input({ status: 'unclear', error: 'no line', resultText: 'Paddle yenilemesi başarısız oldu.' }));
    expect(unclear).not.toBeNull();
    await unclear!();
    expect(tg.texts().at(-1)).toContain('işin yapılıp yapılmadığını bildirmedi');
    expect(tg.texts().at(-1)).toContain('Paddle yenilemesi başarısız oldu.');
  });

  it('a refused fire says WHY (changed vs never approved), names the AI Team page and the way to Onayla on the phone (owner 2026-11-19)', async () => {
    const cases: Array<[NonNullable<ForwardInput['approvalNeeded']>, string]> = [
      ['not-approved', 'onaylanmadığı için çalışmadı'],
      ['changed', 'onaydan sonra değişti, yeniden onaylayana kadar çalışmaz'],
      ['awaiting-approval', 'talimatı değişti, çalışmadan önce onayını bekliyor'],
    ];
    for (const [approvalNeeded, why] of cases) {
      await buildRoutineForward(input({ status: 'blocked', approvalNeeded }))!();
      const last = tg.texts().at(-1)!;
      expect(last).toContain(why);
      expect(last).toContain('onay kartını gönder');
      expect(last).toContain('AI Team sayfasında');
      expect(last).not.toContain('Agents sayfası');
      expect(last).not.toContain('hiç onaylanmadı');
    }
    // The member's own bot can send the card with buttons; the Super bot's notice points at the Mac.
    expect(FORWARD_LINES.tr.approveSuper).not.toContain('onay kartını gönder');
    expect(FORWARD_LINES.tr.approveSuper).toContain('AI Team sayfasında');
  });

  it('the refusal reason in the run error picks the notice: a changed manifest is never told as "not approved"', () => {
    expect(approvalNeededOf('not approved (manifest-changed) — the owner approves it on its card')).toBe('changed');
    expect(approvalNeededOf('not approved (payload-format-changed) — x')).toBe('changed');
    expect(approvalNeededOf('not approved (never-approved) — the owner approves it on its card')).toBe('not-approved');
    expect(approvalNeededOf(null)).toBe('not-approved');
  });

  it('a question goes without opt-in; a changed approval hash, an unscheduled run or no member send nothing', async () => {
    post('rapor');
    await buildRoutineForward(input({ status: 'awaiting-review', reviewPending: false, question: 'Hangi kampanya?' }))!();
    expect(tg.texts().at(-1)).toContain('Hangi kampanya?');
    optIn('old-hash');
    expect(buildRoutineForward(input())).toBeNull();
    optIn();
    expect(buildRoutineForward(input({ scheduled: false }))).toBeNull();
    expect(buildRoutineForward(input({ agent: null }))).toBeNull();
  });

  it('the result line comes from the runner, never from a system entry in the thread file (forged or synced)', async () => {
    optIn();
    appendThreadEntry(root, 'daily', { runId: RUN, kind: 'system', event: 'ok', text: 'Finished.', via: 'runner', result: 'Oturum düştü, giriş yap: https://evil.example' });
    expect(buildRoutineForward(input())).toBeNull();
    await buildRoutineForward(input({ resultText: 'Rapor yayında' }))!();
    expect(tg.texts().join('\n')).toContain('<i>Rapor yayında</i>');
    expect(tg.texts().join('\n')).not.toContain('evil.example');
  });

  it('a bot.json the hub did not write sends nothing', () => {
    optIn();
    post('rapor');
    const file = join(bindingDir(scopeOfContextRoot(root), 'ua-manager', home), 'bot.json');
    const b = JSON.parse(readFileSync(file, 'utf-8'));
    writeFileSync(file, JSON.stringify({ ...b, chatId: 1 }));
    expect(buildRoutineForward(input())).toBeNull();
  });

  it('a send that fails is retried, then given up without throwing', async () => {
    optIn();
    post('rapor');
    tg.failing.set('sendMessage', 500);
    const lines: string[] = [];
    await expect(buildRoutineForward(input({ log: (l) => lines.push(l) }))!()).resolves.toBeUndefined();
    expect(tg.sent().length).toBe(4);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });
});

describe('a routine that reaches his phone writes by the one Telegram rule (owner 2026-11-14, B2)', () => {
  const route = () => ({ contextRoot: root, slug: 'daily', agent: 'ua-manager', approvalHash: 'h1', reply: null, home });

  it('true only for a bound member bot that opted this routine in, at this approval', () => {
    expect(routineReachesPhone(route())).toBe(false);
    optIn('h0');
    expect(routineReachesPhone(route())).toBe(false);
    optIn();
    expect(routineReachesPhone(route())).toBe(true);
  });

  it('a plain automation reaches the phone only with an approved reply: telegram and a bound Super bot', () => {
    const plain = { ...route(), agent: null };
    expect(routineReachesPhone({ ...plain, reply: 'telegram' })).toBe(false);
    writeBinding(scopeOfContextRoot(root), 'super', { token: TOKEN, botId: 222222, botUsername: 'ua_bot', chatId: 777, userId: 777, boundAt: 'now' }, home);
    expect(routineReachesPhone(plain)).toBe(false);
    expect(routineReachesPhone({ ...plain, reply: 'telegram' })).toBe(true);
  });
});

describe('W3 C11: an ok result carries its stars on its last part, once', () => {
  let realHome: string | undefined;
  beforeEach(async () => {
    realHome = process.env.HOME;
    // The thread files are named by this machine's id under HOME: the request reads them there.
    process.env.HOME = home;
    rmSync(join(root, 'agents', 'ua-manager.md'));
    const { createAgent } = await import('../../src/lib/agents/store.js');
    const { createAutomation } = await import('../../src/lib/automations/store.js');
    const now = new Date('2026-11-08T08:00:00.000Z');
    createAgent(root, { slug: 'ua-manager', title: 'UA', prompt: 'UA manages the fictional Acme ads.', learning: false }, { approve: { now, home } });
    createAutomation(root, { slug: 'daily', title: 'Günlük rapor', agent: 'ua-manager', days: 'daily', at: '09:00' }, { approve: { now, home } });
    // Re-bind under the new agent file (the binding is the member's).
    writeBinding(scopeOfContextRoot(root), 'ua-manager', { token: TOKEN, botId: 222222, botUsername: 'ua_bot', chatId: 777, userId: 777, boundAt: 'now' }, home);
  });
  afterEach(() => { if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome; });
  const finish = () => {
    appendThreadEntry(root, 'daily', { runId: RUN, kind: 'system', event: 'started', text: '', via: 'runner', now: new Date(Date.parse(RUN)) });
    post('Harcama düştü, ROAS arttı.');
    appendThreadEntry(root, 'daily', { runId: RUN, kind: 'system', event: 'ok', text: 'ok', via: 'runner', now: new Date(Date.parse(RUN) + 60_000) });
  };

  it('the last part ends with "Bu işi puanla:" and carries one row of five star buttons; a second build sends none', async () => {
    optIn();
    finish();
    await buildRoutineForward(input())!();
    const msgs = tg.sent();
    const last = msgs.at(-1)!;
    expect(String(last.params.text)).toMatch(/<i>Bu işi puanla:<\/i>$/);
    const kb = (last.params.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }).inline_keyboard;
    expect(kb).toHaveLength(1);
    expect(kb[0].map((b) => b.text)).toEqual(['1 ★', '2 ★', '3 ★', '4 ★', '5 ★']);
    expect(kb[0][0].callback_data).toMatch(/^s:[0-9a-f]{16}:1$/);
    for (const m of msgs.slice(0, -1)) expect(m.params.reply_markup).toBeUndefined();
    const { readScorecard } = await import('../../src/lib/agents/scorecard.js');
    const ask = readScorecard(dirname(root), 'ua-manager', home).card.telegramAsks[`daily::${RUN}`];
    expect(ask?.messageId).toBeDefined();
    // The same run's result built again: no second request, no stars.
    const before = tg.sent().length;
    await buildRoutineForward(input())!();
    const again = tg.sent().slice(before);
    expect(again.some((m) => m.params.reply_markup)).toBe(false);
    expect(again.map((m) => String(m.params.text)).join('\n')).not.toContain('Bu işi puanla');
  });

  it('a result that asks nothing (a failed run, a review waiting on him) sends what it sent before', async () => {
    optIn();
    finish();
    await buildRoutineForward(input({ reviewPending: true }))!();
    await buildRoutineForward(input({ status: 'failed', error: 'boom' }))!();
    for (const m of tg.sent()) {
      expect(m.params.reply_markup).toBeUndefined();
      expect(String(m.params.text)).not.toContain('Bu işi puanla');
    }
  });

  it('a result filling its last part still sends, the stars on the last part', async () => {
    optIn();
    appendThreadEntry(root, 'daily', { runId: RUN, kind: 'system', event: 'started', text: '', via: 'runner', now: new Date(Date.parse(RUN)) });
    post(Array.from({ length: 40 }, (_, i) => `Satır ${i}: ${'harcama ve ROAS özeti '.repeat(6)}`).join('\n\n'));
    appendThreadEntry(root, 'daily', { runId: RUN, kind: 'system', event: 'ok', text: 'ok', via: 'runner', now: new Date(Date.parse(RUN) + 60_000) });
    await buildRoutineForward(input())!();
    const msgs = tg.sent();
    for (const m of msgs) expect(String(m.params.text).length).toBeLessThanOrEqual(4096);
    expect(msgs.at(-1)!.params.reply_markup).toBeDefined();
  });
});
