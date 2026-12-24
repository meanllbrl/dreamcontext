/**
 * Owner 2026-11-25 (a VPN exiting in Brazil): Telegram could not be reached, 6 messages waited at
 * the bot, the app looked healthy and a restart did not help. On the real hub with a fake Telegram:
 *  - while getUpdates fails the status row says since when, and one Mac banner says so after
 *    REACH_BANNER_MS; one more says it is back;
 *  - a hub that STARTS cut off (the app restarted on the VPN) delivers what was written meanwhile
 *    once Telegram answers, instead of draining it as "sent while the Mac was away".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { TelegramHub, REACH_BANNER_MS, REACH_BACK_BANNER, REACH_LOST_BANNER } from '../../src/server/telegram/hub.js';
import { readPollState, bindingDir, scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import type { FetchLike } from '../../src/lib/telegram/transport.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OWNER = 777;
let home: string; let project: string; let root: string; let vault: string;
let tg: FakeTelegram; let hub: TelegramHub | null;
let offline = false;
let clock = 1_800_000_000_000;
const banners: string[] = [];
const quiet = (ms = 120) => new Promise((r) => setTimeout(r, ms));
/** getUpdates fails like a connect timeout while `offline`; every other call still goes through. */
const fetchImpl: FetchLike = async (url, init) => {
  if (offline && url.endsWith('/getUpdates')) { await quiet(5); throw new TypeError('fetch failed'); }
  return tg.fetch(url, init);
};
const makeHub = () => new TelegramHub({
  textGraceMs: 0, sadeTickMs: 0, home, fetchImpl, pollTimeoutS: 0, now: () => clock,
  sleep: async () => { await quiet(5); }, vaults: () => [{ name: vault, contextRoot: root }],
  banner: (_t, body) => banners.push(body),
});

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tg-slow-home-'));
  project = mkdtempSync(join(tmpdir(), 'tg-slow-proj-'));
  root = join(project, '_dream_context');
  vault = basename(project);
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: vault, path: project }] }));
  reg._resetChatRegistry();
  offline = false; banners.length = 0;
  tg = new FakeTelegram(); tg.addBot(TOKEN, 'acme_super_bot');
  hub = makeHub();
  await hub.start();
  const start = await hub.beginPairing({ scope: scopeOfContextRoot(root), target: 'super', token: TOKEN, projectName: vault, contextRoot: root });
  await quiet();
  tg.push(TOKEN, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`, { date: Math.floor(clock / 1000) }));
  await vi.waitFor(() => expect(hub!.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER });
  await quiet();
});
afterEach(async () => {
  await hub?.stop();
  rmSync(home, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true });
});

const row = () => hub!.status().find((r) => r.target === 'super');

describe('Telegram out of reach is never silent', () => {
  it('the status row names since when, one banner after the grace, one when it is back', async () => {
    expect(row()?.unreachableSince).toBeUndefined();
    offline = true;
    await vi.waitFor(() => expect(row()?.unreachableSince).toBe(new Date(clock).toISOString()), { timeout: 5000 });
    expect(banners).toEqual([]);
    clock += REACH_BANNER_MS + 1000;
    await vi.waitFor(() => expect(banners).toEqual([REACH_LOST_BANNER]), { timeout: 5000 });
    await quiet(60);
    expect(banners).toEqual([REACH_LOST_BANNER]);
    offline = false;
    await vi.waitFor(() => expect(row()?.unreachableSince).toBeUndefined(), { timeout: 5000 });
    expect(banners).toEqual([REACH_LOST_BANNER, REACH_BACK_BANNER]);
  });
});

describe('messages written while cut off are delivered on reconnect, none lost', () => {
  it('a hub restarted on the slow link: the old backlog is drained, what came after is handled', async () => {
    await hub!.stop(); hub = null;
    // Sent while the app was closed: the start drain confirms it unprocessed (H10, unchanged).
    const before = tg.push(TOKEN, textUpdate(OWNER, 'kapalıyken', { date: Math.floor((clock - 60_000) / 1000) }));
    offline = true;
    clock += 1000;
    hub = makeHub();
    await hub.start();
    await vi.waitFor(() => expect(row()?.unreachableSince).toBeDefined(), { timeout: 5000 });
    // Written while the app was up but Telegram out of reach (the 6 stuck messages).
    clock += 30_000;
    const during = [1, 2, 3].map((n) => tg.push(TOKEN, textUpdate(OWNER, `bekleyen ${n}`, { date: Math.floor(clock / 1000) })));
    tg.calls.length = 0;
    offline = false;
    const dir = bindingDir(scopeOfContextRoot(root), 'super', home);
    await vi.waitFor(() => expect(readPollState(dir, home).offset).toBe(during[2] + 1), { timeout: 5000 });
    expect(row()?.unreachableSince).toBeUndefined();
    const s = readPollState(dir, home);
    expect(s.seenIds).toContain(before);
    for (const id of during) expect(s.seenIds).toContain(id);
    // Handled, not drained: each one went through the hub (journaled for the Super, or answered).
    const handledRefs = s.pending.map((p) => p.updateId);
    const answered = tg.sent().filter((c) => Number(c.params.chat_id) === OWNER).length;
    expect(handledRefs.filter((id) => during.includes(id)).length + answered).toBeGreaterThanOrEqual(during.length);
    expect(handledRefs).not.toContain(before);
  });
});
