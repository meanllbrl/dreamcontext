/**
 * Telegram while the app is quit (plan G5, F1, F4, F5, F6): one "ulaşılamıyor" per authorized
 * message, offsets untouched; a stranger gets nothing; a dead server's hands-free is restored
 * once over two ticks with one message, the marker written first; a live server → nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { AWAY_LINES, telegramAwayTick } from '../../src/lib/telegram/away.js';
import { bindingDir, readPollState, writeBinding } from '../../src/lib/telegram/config.js';
import { statePathOf, telegramEndedPathOf } from '../../src/lib/handsfree/mac/session.js';
import { SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { turkishRule as setOwnRule } from '../helpers/owner-rule.js';
import type { PowerRunner } from '../../src/lib/handsfree/mac/power.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SCOPE = 'ba9e7119eaab8c22';
let home: string; let tg: FakeTelegram; let restores: number;
const powerRun: PowerRunner = async (file, args) => {
  if (args.includes('disablesleep') && args.includes('0')) restores += 1;
  return { code: 0, stdout: file.includes('pmset') && args.includes('custom') ? 'AC Power:\n lowpowermode 0\n' : '', stderr: '' };
};
const deps = () => ({ home, fetchImpl: tg.fetch, powerRun, isAlive: () => false, commandOf: () => '', kill: () => {} });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tg-away-'));
  tg = new FakeTelegram(); tg.addBot(TOKEN, 'acme_super_bot'); restores = 0;
  writeBinding(SCOPE, 'super', { token: TOKEN, botId: 123456, botUsername: 'acme_super_bot', chatId: 777, userId: 777, boundAt: 'now' }, home);
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('app quit', () => {
  it('one notice per authorized message, none for a stranger, offset never moved', async () => {
    tg.push(TOKEN, textUpdate(777, 'merhaba'));
    tg.push(TOKEN, textUpdate(555, 'yabancı'));
    // His reaction is no message: no "will not be processed" line for it.
    tg.push(TOKEN, { message_reaction: { chat: { id: 777, type: 'private' }, message_id: 5, user: { id: 777 }, new_reaction: [{ type: 'emoji', emoji: '👍' }] } });
    await telegramAwayTick(deps());
    await telegramAwayTick(deps());
    expect(tg.texts()).toEqual([AWAY_LINES.en.away]);
    expect(readPollState(bindingDir(SCOPE, 'super', home), home).offset).toBe(0);
  });

  it("the bot's project is gone from the Mac: the language another project of his knows", async () => {
    const other = join(home, 'other');
    mkdirSync(join(other, '_dream_context', 'state'), { recursive: true });
    writeFileSync(join(other, '_dream_context', SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ownerLanguage: 'Turkish' }));
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'other', path: other }] }));
    tg.push(TOKEN, textUpdate(777, 'merhaba'));
    await telegramAwayTick(deps());
    expect(tg.texts()).toEqual([AWAY_LINES.tr.away]);
  });

  it("no project at all: his own language rule", async () => {
    setOwnRule(home);
    const old = process.env.HOME; process.env.HOME = home;
    try {
      tg.push(TOKEN, textUpdate(777, 'merhaba'));
      await telegramAwayTick(deps());
      expect(tg.texts()).toEqual([AWAY_LINES.tr.away]);
    } finally { if (old === undefined) delete process.env.HOME; else process.env.HOME = old; }
  });

  it('a live server does nothing', async () => {
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'handsfree-mac', 'server.json'), JSON.stringify({ pid: 4242 }));
    tg.push(TOKEN, textUpdate(777, 'merhaba'));
    await telegramAwayTick({ ...deps(), isAlive: () => true, commandOf: () => '/usr/local/bin/node /x/dreamcontext/dist/index.js dashboard' });
    expect(tg.texts()).toEqual([]);
  });

  it('a dead server\'s Telegram hands-free: two ticks → one power restore, one message, marker first', async () => {
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 1, tunnelPid: null, tunnelBin: null, startedAt: '2026-11-08T10:00:00.000Z', priorLpm: null, sleepDisabledByUs: true, url: null, mode: 'quick', channel: 'telegram', startedVia: { scope: SCOPE, target: 'super' } }));
    await telegramAwayTick(deps());
    await telegramAwayTick(deps());
    expect(restores).toBe(1);
    expect(tg.texts().filter((t) => t === AWAY_LINES.en.ended)).toHaveLength(1);
    expect(JSON.parse(readFileSync(telegramEndedPathOf(home), 'utf8'))).toEqual({ startedAt: '2026-11-08T10:00:00.000Z' });
    expect(existsSync(statePathOf(home))).toBe(true); // the tick never clears state (F1)
  });
});

describe('W3 E6: a star tap while the app is quit', () => {
  it('answers the tap, says the stars were not recorded, records nothing; a tap that is no rating gets the plain line', async () => {
        tg.push(TOKEN, { callback_query: { id: 'cb-1', from: { id: 777 }, data: 's:0123456789abcdef:4', message: { message_id: 9, chat: { id: 777, type: 'private' } } } });
    await telegramAwayTick(deps());
    expect(tg.texts()).toEqual([AWAY_LINES.en.rate]);
    expect(tg.sent('answerCallbackQuery').map((c) => c.params.callback_query_id)).toEqual(['cb-1']);
    // Seen once: the next tick says nothing more for it.
    await telegramAwayTick(deps());
    expect(tg.texts()).toEqual([AWAY_LINES.en.rate]);
    expect(readPollState(bindingDir(SCOPE, 'super', home), home).offset).toBe(0);
  });
});
