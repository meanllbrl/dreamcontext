/**
 * Per-agent last channel (owner, 8 Dec 2026): the phone app and Telegram can both be connected; for
 * EACH agent (the Super, each AI Team member) replies and notifications go to the channel the owner
 * last wrote to THAT agent from. Telegram → its bot; the phone app → the phone only (push + the
 * reply in the app), even when that agent has a bot. Each agent keeps its own; a result follows
 * the channel of the message it answers; typing on the Mac keeps today's Mac behaviour.
 *
 * One hub, two bots in one project: the main Super's and a member's. The phone write is what the
 * chat route records for a marked phone frame (`noteOwnerChannel` + `noteRefChannel`, agent-chat
 * `writeOwnerTurn`). Nothing real is sent: a fake Telegram, a fake push service.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { TelegramHub, setTelegramHub, type ActiveBinding } from '../../src/server/telegram/hub.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { readSuperState, resetSuperIndex, superIdOfMember } from '../../src/lib/super/store.js';
import { writeSuper } from '../../src/lib/super/inbox.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { parseTelegramPrefix } from '../../src/lib/telegram/contract.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { noteOwnerAtMac } from '../../src/lib/telegram/back-at-mac.js';
import { noteOwnerChannel, noteRefChannel, ownerChannelOf, resetOwnerChannels, setPhoneResultSink } from '../../src/lib/owner-channel.js';
import { childTelegramCarries, superTelegramCarries } from '../../src/server/routes/handsfree-mac.js';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';

const SUPER_TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MEMBER_TOKEN = '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const OWNER = 777;
const SLUG = 'ua-manager';
const SID = '11111111-2222-4333-8444-555555555555';
const MSID = '99999999-2222-4333-8444-555555555555';
const MID = superIdOfMember(SLUG);

let home: string; let project: string; let root: string; let tg: FakeTelegram; let hub: TelegramHub;
const drained = () => new Promise((r) => setTimeout(r, 40));
const quiet = () => new Promise((r) => setTimeout(r, 80));
const assistant = (h: reg.ChatHandle, text: string) => h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
const textsOf = (token: string) => tg.sent().filter((c) => c.token === token).map((c) => String(c.params.text));

function injector(sessionId: string) {
  const sent: string[] = [];
  reg.registerChatInjector(sessionId, { sessionId, chatRegistryId: sessionId, sendOwnerText: vi.fn(async (t: string) => { sent.push(t); return { ok: true as const }; }), interrupt: vi.fn() });
  return sent;
}

async function pair(token: string, target: string, botId: number): Promise<void> {
  const start = await hub.beginPairing({ scope: scopeOfContextRoot(root), target, token, projectName: 'acme', contextRoot: root });
  await drained();
  tg.push(token, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`));
  await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  expect(await hub.confirmPairing(start.pairingId, { botId, userId: OWNER })).toBe('ok');
  await drained();
}

const bindingOf = (target: string): ActiveBinding => [...hub.active.values()].find((ab) => ab.target === target)!;

/** He writes this agent on its bot: the ref his message went in under. */
async function onTelegram(token: string, sent: string[], text: string): Promise<string> {
  const n = sent.length;
  tg.push(token, textUpdate(OWNER, text));
  await vi.waitFor(() => expect(sent.length).toBe(n + 1), { timeout: 5000 });
  return parseTelegramPrefix(sent[n]).ref!;
}

/** He writes this agent from the phone app: what the chat route records for a marked phone frame. */
function fromPhone(superId: string, ref: string): void {
  noteOwnerChannel(root, superId, 'phone');
  noteRefChannel(ref, 'phone');
}

beforeEach(async () => {
  resetOwnerChannels();
  home = mkdtempSync(join(tmpdir(), 'owner-ch-home-'));
  project = mkdtempSync(join(tmpdir(), 'owner-ch-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'agents'), { recursive: true });
  writeFileSync(join(root, 'agents', `${SLUG}.md`), '---\nname: UA\n---\n');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  reg._resetChatRegistry();
  resetWindowControl();
  resetSuperIndex();
  await writeSuper(root, 'main', (s) => { s.session = SID; s.enabled = true; });
  await writeSuper(root, MID, (s) => { s.session = MSID; s.enabled = true; });
  await readSuperState(root);
  await readSuperState(root, MID);
  tg = new FakeTelegram();
  tg.addBot(SUPER_TOKEN, 'acme_super_bot');
  tg.addBot(MEMBER_TOKEN, 'ua_bot');
  hub = new TelegramHub({ textGraceMs: 0, sadeTickMs: 0,
    home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }],
    openLink: () => {}, injectorWaitMs: 300,
    memberSuper: async (r, slug) => {
      const state = await readSuperState(r, superIdOfMember(slug));
      return { ok: true, superId: superIdOfMember(slug), session: state.session!, state, born: false };
    },
  });
  await hub.start();
  await pair(SUPER_TOKEN, 'super', 123456);
  await pair(MEMBER_TOKEN, SLUG, 222222);
});
afterEach(async () => {
  await hub.stop();
  resetOwnerChannels();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('each agent answers on the channel he last wrote it from', () => {
  it('Super written on Telegram, member written from the phone: the Super answers on its bot, the member never on its bot', async () => {
    const hs = reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const hm = reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    const superSent = injector(SID);
    injector(MSID);
    const ref = await onTelegram(SUPER_TOKEN, superSent, 'durum ne');
    fromPhone(MID, 'ph0001');

    expect(hub.onTelegram(bindingOf('super'))).toBe(true);
    expect(hub.awayFor(bindingOf('super'))).toBe(true);
    expect(hub.onTelegram(bindingOf(SLUG))).toBe(false);
    expect(hub.awayFor(bindingOf(SLUG))).toBe(false);

    assistant(hs, `<!-- re:${ref} -->\nİki iş sürüyor.`);
    await vi.waitFor(() => expect(textsOf(SUPER_TOKEN)).toContain('İki iş sürüyor.'));
    const memberBefore = textsOf(MEMBER_TOKEN).length;
    assistant(hm, '<!-- re:ph0001 -->\nBütçe yerinde, değişiklik yok.');
    assistant(hm, '<!-- re:abc123 -->\nBir iş sonucu da hazır, ayrıntısı uygulamada.');
    await quiet();
    expect(textsOf(MEMBER_TOKEN).slice(memberBefore)).toEqual([]);

    // The phone push: Telegram carries the Super, the phone carries the member (never both).
    expect(superTelegramCarries(SID)).toBe(true);
    expect(superTelegramCarries(MSID)).toBe(false);
  });

  it("switching one agent's channel does not move the other", async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    const superSent = injector(SID);
    const memberSent = injector(MSID);
    await onTelegram(SUPER_TOKEN, superSent, 'merhaba');
    fromPhone(MID, 'ph0002');
    // The member moves to Telegram: the Super stays on Telegram.
    await onTelegram(MEMBER_TOKEN, memberSent, 'bütçeye bak');
    expect(ownerChannelOf(root, MID)?.via).toBe('telegram');
    expect(ownerChannelOf(root, 'main')?.via).toBe('telegram');
    // The Super moves to the phone: the member stays on Telegram.
    fromPhone('main', 'ph0003');
    expect(hub.onTelegram(bindingOf('super'))).toBe(false);
    expect(hub.awayFor(bindingOf('super'))).toBe(false);
    expect(hub.onTelegram(bindingOf(SLUG))).toBe(true);
    expect(superTelegramCarries(SID)).toBe(false);
    expect(superTelegramCarries(MSID)).toBe(true);
    // Typing on the Mac keeps today's rule: every agent is at the Mac.
    noteOwnerAtMac();
    expect(ownerChannelOf(root, 'main')?.via).toBe('mac');
    expect(ownerChannelOf(root, MID)?.via).toBe('mac');
    expect(hub.onTelegram(bindingOf(SLUG))).toBe(false);
  });

  it("a result follows its message's channel: a phone message's answer stays off the bot (the phone is pushed); a Telegram message's answer goes to the bot", async () => {
    const hm = reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    const memberSent = injector(MSID);
    const pushed: Array<{ sessionId: string; ref: string }> = [];
    setPhoneResultSink((r) => { pushed.push(r); return 1; });
    // He asked the member from the phone, then wrote it on Telegram while the job ran.
    fromPhone(MID, 'ph0004');
    const tgRef = await onTelegram(MEMBER_TOKEN, memberSent, 'bir de raporu at');
    const before = textsOf(MEMBER_TOKEN).length;
    hm.userSent('');
    assistant(hm, `<!-- re:ph0004 -->\nKampanya analizi bitti: üç adset durdurulmalı.\n\n<!-- re:${tgRef} -->\nRapor hazır, ekte.`);
    await vi.waitFor(() => expect(textsOf(MEMBER_TOKEN).slice(before).join('\n')).toContain('Rapor hazır, ekte.'));
    await quiet();
    const onBot = textsOf(MEMBER_TOKEN).slice(before).join('\n');
    expect(onBot).not.toContain('Kampanya analizi');
    expect(pushed).toEqual([{ sessionId: MSID, ref: 'ph0004' }]);
  });
});

describe('a hands-free run (what lets the phone be pushed) never pulls a phone agent onto its bot (end review r2)', () => {
  it('hands-free on, member written from the phone: no question gate, no streaming, its answer stays off the bot; the Telegram Super still streams', async () => {
    (hub.deps as { handsfree?: unknown }).handsfree = { isOn: () => true, streamsTo: () => true, onPresence: () => {} };
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    const hm = reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    await onTelegram(SUPER_TOKEN, injector(SID), 'merhaba');
    injector(MSID);
    fromPhone(MID, 'ph0005');
    expect(hub.awayFor(bindingOf(SLUG))).toBe(false);
    expect(hub.streams(bindingOf(SLUG))).toBe(false);
    expect(hub.awayFor(bindingOf('super'))).toBe(true);
    expect(hub.streams(bindingOf('super'))).toBe(true);
    const before = textsOf(MEMBER_TOKEN).length;
    assistant(hm, '<!-- re:ph0005 -->\nBütçe yerinde, değişiklik yok.');
    assistant(hm, 'Bir not daha: yarın tekrar bakarım, ayrıntısı uygulamada.');
    await quiet();
    expect(textsOf(MEMBER_TOKEN).slice(before)).toEqual([]);
  });
});

describe("a child's permission follows the Super that owns it (end review r3)", () => {
  it("main on Telegram, the member written from the phone: the member's child pushes the phone; main's own child does not", async () => {
    const KID = '77777777-2222-4333-8444-555555555555';
    const MAIN_KID = '66666666-2222-4333-8444-555555555555';
    await writeSuper(root, MID, (s) => { s.children[KID] = { sessionId: KID, brief: 'Rapor', adopted: true, startedAt: 1 }; });
    await writeSuper(root, 'main', (s) => { s.children[MAIN_KID] = { sessionId: MAIN_KID, brief: 'Derleme', adopted: true, startedAt: 1 }; });
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    await onTelegram(SUPER_TOKEN, injector(SID), 'merhaba');
    fromPhone(MID, 'ph0006');
    setTelegramHub(hub);
    try {
      expect(childTelegramCarries(KID)).toBe(false);
      expect(childTelegramCarries(MAIN_KID)).toBe(true);
      // The reverse: main on the phone, the member on Telegram: the member's gate is open on
      // whichever bot carries its child (main's is live), main's own child pushes the phone.
      fromPhone('main', 'ph0007');
      noteOwnerChannel(root, MID, 'telegram');
      expect(childTelegramCarries(KID)).toBe(true);
      expect(childTelegramCarries(MAIN_KID)).toBe(false);
    } finally { setTelegramHub(null); }
    // No hub to carry it: the phone is pushed.
    expect(childTelegramCarries(KID)).toBe(false);
  });
});

describe("an item follows the channel of the agent it belongs to, whichever bot carries it (end reviews r5, r6)", () => {
  it('phone → shut on every bot; Telegram → open; no record of its own or the Mac → today\'s machine-wide rule', async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    const main = bindingOf('super');
    const member = bindingOf(SLUG);
    // Member on Telegram, main never written: main follows today's rule (he is away on Telegram).
    await onTelegram(MEMBER_TOKEN, injector(MSID), 'izin lazım olacak');
    expect(hub.awayForAgentOn(main, MID)).toBe(true);
    expect(hub.awayForAgentOn(member, MID)).toBe(true);
    expect(hub.awayFor(main)).toBe(true);
    // He typed on the Mac (everyone `mac`), then wrote main on Telegram: the member's own-talk
    // item still reaches Telegram on its bot (review r6), as it did before this change.
    noteOwnerAtMac();
    await onTelegram(SUPER_TOKEN, injector(SID), 'merhaba');
    expect(hub.awayForAgentOn(member, MID)).toBe(true);
    // The member written from the phone: shut on BOTH bots.
    fromPhone(MID, 'ph0008');
    expect(hub.awayForAgentOn(main, MID)).toBe(false);
    expect(hub.awayForAgentOn(member, MID)).toBe(false);
    expect(hub.awayFor(member)).toBe(false);
    expect(hub.awayFor(main)).toBe(true);
  });
});

describe("a bot that stops takes its agent off Telegram (end review r1)", () => {
  it('unbound: the agent no longer counts as carried by Telegram, so the phone is pushed again; the other agent keeps its channel', async () => {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    reg.registerChat({ sessionId: MSID, conversationId: null, vault: 'acme', mode: 'super' });
    await onTelegram(SUPER_TOKEN, injector(SID), 'merhaba');
    await onTelegram(MEMBER_TOKEN, injector(MSID), 'selam');
    expect(superTelegramCarries(MSID)).toBe(true);
    await hub.unbind(scopeOfContextRoot(root), SLUG, { keyed: false });
    expect(superTelegramCarries(MSID)).toBe(false);
    expect(ownerChannelOf(root, MID)).toBeNull();
    expect(superTelegramCarries(SID)).toBe(true);
  });
});

describe('the phone push reads the same record', () => {
  let dir: string; let store: PushStore; let sent: PushPayload[]; let carries: Set<string>; let n: PushNotifier;
  const PHONE = 'a'.repeat(64);
  const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'owner-ch-push-'));
    store = new PushStore({ dir });
    store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
    sent = []; carries = new Set();
    n = new PushNotifier({
      exposed: () => ['acme'], store: () => store, deviceValid: () => true, showingDevice: () => null,
      telegramCarries: (sid) => carries.has(sid),
      send: async (_s, p) => { sent.push(p); return { ok: true, status: 201, gone: false }; },
    });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const turnEnded = (sessionId: string): reg.ChatChange => ({
    from: 'working',
    entry: { sessionId, conversationId: null, vault: 'acme', status: 'idle', title: 'UA', lastTurn: { endedAt: new Date().toISOString(), interrupted: false, resultSeq: 1 } } as unknown as reg.ChatEntry,
  } as reg.ChatChange);

  it('a turn of an agent on Telegram does not push, one on the phone does; a queue question pushes as asked (owner-question decides by what Telegram took); a phone result pushes once', async () => {
    carries.add(SID);
    expect(await n.onChange(turnEnded(SID))).toBe(0);
    expect(await n.onChange(turnEnded(MSID))).toBe(1);
    expect(n.pushOwnerQuestion({ vault: 'acme', sessionId: SID, key: 'q1', title: 'Super Agent asks', body: '?' }).targeted).toBe(1);
    expect(n.pushOwnerQuestion({ vault: 'acme', sessionId: MSID, key: 'q2', title: 'UA asks', body: '?' }).targeted).toBe(1);
    const r = n.pushPhoneResult({ vault: 'acme', sessionId: SID, conversationId: null, ref: 'ph0004', title: 'Super' });
    expect(await r.done).toBe(1);
    expect(n.pushPhoneResult({ vault: 'acme', sessionId: SID, conversationId: null, ref: 'ph0004', title: 'Super' }).targeted).toBe(0);
    await new Promise((res) => setTimeout(res, 0));
    expect(sent.map((p) => p.kind).sort()).toEqual(['question', 'question', 'turn', 'turn']);
  });
});
