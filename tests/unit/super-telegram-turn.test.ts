/**
 * talimat-yuku C2a (D2, K2): the Telegram rules ride only a turn whose answer can reach his phone,
 * decided by the hub's ONE routing function, which its send path calls too.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramHub, type ActiveBinding } from '../../src/server/telegram/hub.js';
import { phoneBound, phoneRoute } from '../../src/server/telegram/route.js';
import {
  SUPER_TELEGRAM_LINE, TELEGRAM_TURN_FULL, TELEGRAM_TURN_HASH, TELEGRAM_TURN_POINTER, telegramTurnBlock,
} from '../../src/lib/super/telegram-turn.js';
import { cleanTurn } from '../../src/lib/sleep-packet.js';
import { resetOwnerChannels } from '../../src/lib/owner-channel.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'tg-turn-')); resetOwnerChannels?.(); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); vi.restoreAllMocks(); });

interface Sent { method: string; text?: string }
function setup() {
  const log: Sent[] = [];
  let mid = 100;
  const transport = {
    sendMessage: async (_c: number, html: string) => { log.push({ method: 'sendMessage', text: html }); return { message_id: ++mid, text: html }; },
    sendChatAction: async () => true,
    editMessageText: async (_c: number, _m: number, html: string) => { log.push({ method: 'edit', text: html }); return true; },
  };
  const hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0, home });
  const ab = {
    key: '0123456789abcdef/super', scope: '0123456789abcdef', target: 'super',
    binding: { v: 1, token: 't', botId: 1, botUsername: 'b', chatId: 777, userId: 777, boundAt: '' },
    transport, poller: null, done: Promise.resolve(), chain: Promise.resolve(), contextRoot: null, projectName: 'X',
  } as unknown as ActiveBinding;
  hub.active.set(ab.key, ab);
  return { hub, ab, log };
}

describe('phoneRoute (K2): one decision', () => {
  it('rides iff streams, wide or a routed ref', () => {
    const facts = (streams: boolean, wide: boolean, ok: string[]) => ({ streams, wide, routable: (r: string) => ok.includes(r) });
    expect(phoneBound(phoneRoute(facts(false, false, []), ['mo1']))).toBe(false);
    expect(phoneBound(phoneRoute(facts(true, false, []), []))).toBe(true);
    expect(phoneBound(phoneRoute(facts(false, true, []), []))).toBe(true);
    expect(phoneRoute(facts(false, false, ['tg1']), ['mo1', 'tg1', 'tg1']).routedRefs).toEqual(['tg1']);
    expect(phoneBound(phoneRoute(facts(false, false, ['tg1']), ['mo1', 'tg1']))).toBe(true);
    expect(phoneBound(null)).toBe(false);
  });
});

describe('the hub and the turn builder agree (parity table)', () => {
  const states: Array<{ streams: boolean; wide: boolean; routed: boolean }> = [];
  for (const streams of [false, true]) for (const wide of [false, true]) for (const routed of [false, true]) states.push({ streams, wide, routed });
  let sends = 0;
  let silent = 0;
  // Not vacuous: the bot really sent in some states and stayed quiet in the one with no route.
  afterAll(() => { expect(sends).toBeGreaterThan(0); expect(silent).toBeGreaterThan(0); });

  it.each(states)('streams=$streams wide=$wide routed=$routed', async ({ streams, wide, routed }) => {
    const { hub, ab, log } = setup();
    const sid = 'sup-1';
    (hub as unknown as { superSessions: Map<string, string> }).superSessions.set(sid, ab.key);
    vi.spyOn(hub, 'streams').mockReturnValue(streams);
    vi.spyOn(hub, 'onTelegram').mockReturnValue(wide);
    vi.spyOn(hub, 'routable').mockImplementation((_ab, ref) => routed && ref === 'tg0001');
    const route = vi.spyOn(hub, 'routeOf');
    const builder = hub.phoneBoundNow(sid, ['tg0001']);
    expect(builder).toBe(streams || wide || routed);
    // The send path reads the SAME function.
    await hub.onAssistantText(sid, '<!-- re:tg0001 -->\nSonuç hazır: ödeme adımı düzeldi, testler geçti.', { turns: [], inputs: undefined }).catch(() => false);
    expect(route).toHaveBeenCalled();
    const sent = log.some((l) => l.method === 'sendMessage' && (l.text ?? '').includes('Sonuç hazır'));
    // Whatever the bot sends, the turn builder gave that turn the rules (it may give them more often).
    if (sent) expect(builder).toBe(true);
    if (sent) sends++; else silent++;
  });

  it('no binding for the chat: no block; only a member bot on Telegram: main\'s turn none, the member\'s turn the block', () => {
    const { hub, ab } = setup();
    expect(hub.phoneBoundNow('nobody', ['tg0001'])).toBe(false);
    const member = { ...ab, key: '0123456789abcdef/agent:conor', target: 'agent:conor' } as ActiveBinding;
    hub.active.delete(ab.key);
    hub.active.set(member.key, member);
    (hub as unknown as { superSessions: Map<string, string> }).superSessions.set('member-sup', member.key);
    vi.spyOn(hub, 'onTelegram').mockImplementation((b) => b.key === member.key);
    vi.spyOn(hub, 'streams').mockReturnValue(false);
    expect(hub.phoneBoundNow('main-sup', [])).toBe(false);
    expect(hub.phoneBoundNow('member-sup', [])).toBe(true);
  });

  it('a job asked from Telegram that finishes after he wrote on the Mac: its routed ref brings the block', () => {
    const { hub, ab } = setup();
    (hub as unknown as { superSessions: Map<string, string> }).superSessions.set('sup-1', ab.key);
    vi.spyOn(hub, 'streams').mockReturnValue(false);
    vi.spyOn(hub, 'onTelegram').mockReturnValue(false);
    vi.spyOn(hub, 'routable').mockImplementation((_ab, ref) => ref === 'tg0016');
    expect(hub.phoneBoundNow('sup-1', ['mo0002'])).toBe(false);
    expect(hub.phoneBoundNow('sup-1', ['mo0002', 'tg0016'])).toBe(true);
  });
});

describe('the <telegram-turn> block', () => {
  it('full once, then a pointer; full again after a compaction (held reset) or a text change', () => {
    const first = telegramTurnBlock(null);
    expect(first.text).toBe(TELEGRAM_TURN_FULL);
    expect(first.text).toContain(SUPER_TELEGRAM_LINE);
    expect(telegramTurnBlock(first.hash).text).toBe(TELEGRAM_TURN_POINTER);
    expect(telegramTurnBlock(null).text).toBe(TELEGRAM_TURN_FULL);
    expect(telegramTurnBlock('0ldha5h').text).toBe(TELEGRAM_TURN_FULL);
    expect(first.hash).toBe(TELEGRAM_TURN_HASH);
    for (const b of [TELEGRAM_TURN_FULL, TELEGRAM_TURN_POINTER]) {
      expect(b.startsWith('<telegram-turn>')).toBe(true);
      expect(b.endsWith('</telegram-turn>')).toBe(true);
    }
  });

  it('never enters the sleep packet as his words, in either form', () => {
    for (const b of [TELEGRAM_TURN_FULL, TELEGRAM_TURN_POINTER]) {
      expect(cleanTurn(`bunu düzelt\n\n${b}`)).toEqual({ text: 'bunu düzelt' });
    }
  });
});
