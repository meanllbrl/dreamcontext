/**
 * `dreamcontext notify --owner` (owner 2026-12-17): one call reaches the owner on the phone app,
 * Telegram and the Mac, and says which channel it reached and why not. Fake push service, fake
 * Telegram, injected banner poster: nothing real is sent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { sendOwnerNotice } from '../../src/lib/telegram/owner-notice.js';
import { scopeOfContextRoot, writeBinding } from '../../src/lib/telegram/config.js';
import { runNotifyOwner, type OwnerDeps } from '../../src/cli/commands/notify.js';
import { MacCliError } from '../../src/cli/commands/handsfree-mac.js';
import { notifierAppPath } from '../../src/lib/automations/notifier.js';
import { CHAT_SURFACE_BRIEFING } from '../../src/server/chat-surface.js';
import { OWNER_REACH_LINE } from '../../src/lib/owner-reach.js';
import { FakeTelegram } from '../helpers/fake-telegram.js';
import { composePrompt } from '../../src/lib/automations/runner.js';
import type { AutomationManifest } from '../../src/lib/automations/types.js';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const PHONE = 'a'.repeat(64);
const SUPER_TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const COACH_TOKEN = '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const OWNER = 777;

let home: string; let project: string; let root: string; let tg: FakeTelegram;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'notify-owner-home-'));
  project = realpathSync(mkdtempSync(join(tmpdir(), 'notify-owner-proj-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'agents'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'Kalori', path: project }] }));
  tg = new FakeTelegram();
  tg.addBot(SUPER_TOKEN, 'kalori_bot');
  tg.addBot(COACH_TOKEN, 'koc_bot');
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('the phone: pushOwnerNotice', () => {
  function notifier(o: { exposed: string[]; front?: string[] }) {
    const dir = mkdtempSync(join(home, 'push-'));
    const store = new PushStore({ dir });
    store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
    const sent: PushPayload[] = [];
    const queued: PushPayload[] = [];
    const n = new PushNotifier({
      exposed: () => o.exposed, inAppVaults: () => ['Kalori'], store: () => store, deviceValid: () => true, showingDevice: (sid: string) => (sid === 'c1' ? PHONE : null),
      front: { frontDevices: () => o.front ?? [], queue: (_d: string, p: PushPayload) => { queued.push(p); } } as never,
      send: async (_s, p) => { sent.push(p); return { ok: true, status: 201, gone: false }; },
    });
    return { n, sent, queued };
  }

  it('the app away: an iOS notification, even when the phone last showed that chat', async () => {
    const { n, sent } = notifier({ exposed: ['Kalori'] });
    const r = n.pushOwnerNotice({ vault: 'Kalori', conversationId: 'c1', title: 'Koç', body: 'Öğle yemeğini loglamadın', who: 'member' });
    expect(r).toMatchObject({ push: 1, inApp: 0, why: null });
    expect(await r.done).toBe(1);
    expect(sent[0]).toMatchObject({ kind: 'notice', vault: 'Kalori', title: 'Koç', body: 'Öğle yemeğini loglamadın', who: 'member' });
    // Each call is its own notice: never deduplicated.
    expect(n.pushOwnerNotice({ vault: 'Kalori', conversationId: 'c1', title: 'Koç', body: 'Öğle yemeğini loglamadın' }).push).toBe(1);
  });

  it('the app in front: in-app (the notch), no iOS notification on top', () => {
    const { n, sent, queued } = notifier({ exposed: ['Kalori'], front: [PHONE] });
    const r = n.pushOwnerNotice({ vault: 'Kalori', conversationId: null, title: 'Rapor', body: 'Hazır' });
    expect(r).toMatchObject({ push: 0, inApp: 1, inAppCovered: true, why: null });
    expect(queued).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it('a project the phone does not carry says why', () => {
    const { n } = notifier({ exposed: [] });
    expect(n.pushOwnerNotice({ vault: 'Kalori', conversationId: null, title: 't', body: '' }).why).toMatch(/does not carry/);
  });
});

describe('Telegram: sendOwnerNotice', () => {
  const scope = () => scopeOfContextRoot(root);

  it('the project bot writes his private chat, with no "he wrote it last" condition', async () => {
    writeBinding(scope(), 'super', { token: SUPER_TOKEN, botId: 123456, botUsername: 'kalori_bot', chatId: OWNER, userId: OWNER, boundAt: 'now' }, home);
    const r = await sendOwnerNotice({ contextRoot: root, member: null, title: 'Spor', body: 'Bugün sporunu yapmadın', home, fetchImpl: tg.fetch });
    expect(r).toEqual({ sent: true, bot: '@kalori_bot' });
    const c = tg.calls.filter((x) => x.method === 'sendMessage');
    expect(c.map((x) => [x.token, Number(x.params.chat_id), String(x.params.text)])).toEqual([[SUPER_TOKEN, OWNER, '<b>Spor</b>\nBugün sporunu yapmadın']]);
  });

  it("a member with its own bot sends through it; without one, through the project's", async () => {
    writeFileSync(join(root, 'agents', 'koc.md'), '---\nname: Koç\ntitle: Koç\n---\n');
    writeBinding(scope(), 'super', { token: SUPER_TOKEN, botId: 123456, botUsername: 'kalori_bot', chatId: OWNER, userId: OWNER, boundAt: 'now' }, home);
    expect(await sendOwnerNotice({ contextRoot: root, member: 'koc', title: 't', body: '', home, fetchImpl: tg.fetch })).toEqual({ sent: true, bot: '@kalori_bot' });
    writeBinding(scope(), 'koc', { token: COACH_TOKEN, botId: 222222, botUsername: 'koc_bot', chatId: OWNER, userId: OWNER, boundAt: 'now' }, home);
    expect(await sendOwnerNotice({ contextRoot: root, member: 'koc', title: 't', body: '', home, fetchImpl: tg.fetch })).toEqual({ sent: true, bot: '@koc_bot' });
  });

  it("a member bot that cannot send (blocked) falls back to the project's bot; both refusing reports the refusal", async () => {
    writeFileSync(join(root, 'agents', 'koc.md'), '---\nname: Koç\ntitle: Koç\n---\n');
    writeBinding(scope(), 'super', { token: SUPER_TOKEN, botId: 123456, botUsername: 'kalori_bot', chatId: OWNER, userId: OWNER, boundAt: 'now' }, home);
    writeBinding(scope(), 'koc', { token: COACH_TOKEN, botId: 222222, botUsername: 'koc_bot', chatId: OWNER, userId: OWNER, boundAt: 'now' }, home);
    tg.failOnce.set('sendMessage', 403);
    tg.failOnceWhy.set('sendMessage', 'Forbidden: bot was blocked by the user');
    expect(await sendOwnerNotice({ contextRoot: root, member: 'koc', title: 't', body: '', home, fetchImpl: tg.fetch })).toEqual({ sent: true, bot: '@kalori_bot' });
    tg.failing.set('sendMessage', 403);
    const r = await sendOwnerNotice({ contextRoot: root, member: 'koc', title: 't', body: '', home, fetchImpl: tg.fetch });
    expect(r).toMatchObject({ sent: false, why: expect.stringContaining('Telegram refused it') });
  });

  it('no bot: says so, sends nothing', async () => {
    expect(await sendOwnerNotice({ contextRoot: root, member: null, title: 't', body: '', home, fetchImpl: tg.fetch })).toEqual({ sent: false, why: 'no Telegram bot is connected to this project' });
    expect(tg.calls.filter((x) => x.method === 'sendMessage')).toHaveLength(0);
  });
});

describe('runNotifyOwner: one call, every channel, each one reported', () => {
  function deps(over: Partial<OwnerDeps> = {}): OwnerDeps {
    return {
      home, cwd: project, platform: 'darwin', env: {},
      post: vi.fn(() => true),
      build: vi.fn((h: string) => { mkdirSync(notifierAppPath(h), { recursive: true }); return { built: true, path: notifierAppPath(h), reason: null }; }),
      log: () => {},
      telegram: vi.fn(async () => ({ sent: true as const, bot: '@kalori_bot' })),
      ...over,
    };
  }

  it('the phone away: phone + Telegram + Mac', async () => {
    const phone = vi.fn(async () => ({ push: 1, pushed: 1, inApp: 0, why: null }));
    const d = deps({ phone });
    const r = await runNotifyOwner('Spor', 'Bugün sporunu yapmadın', {}, d);
    expect(phone).toHaveBeenCalledWith({ vault: 'Kalori', title: 'Spor', body: 'Bugün sporunu yapmadın', member: null, from: expect.any(Array), telegramLater: true });
    expect(r.channels.map((c) => [c.channel, c.reached])).toEqual([['phone', true], ['telegram', true], ['mac', true]]);
    expect(r.exitCode).toBe(0);
  });

  it('the phone app open showed it: Telegram is skipped (no double notice), and says so', async () => {
    const d = deps({ phone: async () => ({ push: 0, pushed: 0, inApp: 1, inAppCovered: true, why: null }) });
    const r = await runNotifyOwner('Spor', '', {}, d);
    expect(d.telegram).not.toHaveBeenCalled();
    expect(r.channels.find((c) => c.channel === 'telegram')).toMatchObject({ reached: false, detail: expect.stringMatching(/skipped/) });
  });

  it('he is at the Mac: the banner only; the app holds the phone and Telegram until he leaves', async () => {
    const held = async () => ({ push: 0, pushed: 0, inApp: 0, inAppCovered: false, held: true, why: null });
    const d = deps({ phone: held });
    const r = await runNotifyOwner('Spor', '', {}, d);
    expect(d.telegram).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(0);
    expect(r.channels.map((c) => [c.channel, c.reached])).toEqual([['phone', false], ['telegram', false], ['mac', true]]);
    // No banner on his screen: Telegram goes now.
    const none = deps({ phone: held, post: vi.fn(() => false) });
    await runNotifyOwner('Spor', '', {}, none);
    expect(none.telegram).toHaveBeenCalled();
  });

  it('an open app with no push to fall back on: Telegram still goes', async () => {
    const d = deps({ phone: async () => ({ push: 0, pushed: 0, inApp: 1, inAppCovered: false, why: null }) });
    await runNotifyOwner('Spor', '', {}, d);
    expect(d.telegram).toHaveBeenCalled();
  });

  it('a bad --sound or an unknown --vault is refused before anything is sent', async () => {
    const phone = vi.fn(async () => ({ push: 1, pushed: 1, inApp: 0, why: null }));
    const d = deps({ phone });
    expect(await runNotifyOwner('t', '', { sound: '../x' }, d)).toMatchObject({ exitCode: 1, refused: expect.stringMatching(/sound/) });
    expect(await runNotifyOwner('t', '', { vault: 'Yok' }, d)).toMatchObject({ exitCode: 1, refused: expect.stringMatching(/not a registered vault/) });
    expect(phone).not.toHaveBeenCalled();
    expect(d.telegram).not.toHaveBeenCalled();
    expect(d.post).not.toHaveBeenCalled();
  });

  it('the app not running: the phone line says why, Telegram and the Mac still go', async () => {
    const d = deps({ phone: async () => { throw new MacCliError('no_app', 'x'); } });
    const r = await runNotifyOwner('Spor', '', {}, d);
    expect(r.channels[0]).toEqual({ channel: 'phone', reached: false, detail: 'the dreamcontext app is not running on this Mac' });
    expect(r.channels.slice(1).every((c) => c.reached)).toBe(true);
  });

  it("a member's process speaks as the member", async () => {
    writeFileSync(join(root, 'agents', 'koc.md'), '---\nname: Koç\ntitle: Koç\n---\n');
    const phone = vi.fn(async () => ({ push: 1, pushed: 1, inApp: 0, why: null }));
    const d = deps({ phone, env: { DREAMCONTEXT_RUN_MEMBER: 'koc' } });
    await runNotifyOwner('t', 'b', {}, d);
    expect(phone.mock.calls[0][0]).toMatchObject({ member: 'koc' });
    expect((d.telegram as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ member: 'koc', contextRoot: root });
  });

  it('nothing reached: exit 1', async () => {
    const d = deps({ phone: async () => ({ push: 0, pushed: 0, inApp: 0, why: 'no signed-in phone has notifications on' }), telegram: async () => ({ sent: false, why: 'no bot' }), post: vi.fn(() => false) });
    expect((await runNotifyOwner('t', '', {}, d)).exitCode).toBe(1);
  });
});

it('every in-app chat (the Super, members) is told the tool', () => {
  expect(CHAT_SURFACE_BRIEFING).toContain(OWNER_REACH_LINE);
  expect(OWNER_REACH_LINE).toContain('dreamcontext notify --owner');
});

describe("a routine's prompt carries the tool on a scheduled fire", () => {
  const m = {
    slug: 'koc', id: 'agt_k', title: 'Koç', mode: 'call', enabled: true, schedule: null, scheduleError: null, model: null, effort: null,
    timeoutMinutes: 15, catchupHours: 6, outputDir: null, shared: false, notify: true, learning: false, review: 'off', flow: null,
    whiteboard: null, pattern: '', prompt: 'Öğle yemeğini kontrol et.', outputInstructions: '', job: '', runKind: 'agent', agent: 'koc',
    agentTitle: 'Koç', bindings: [], legacyKey: false, path: '/tmp/x/_dream_context/agents/koc.md', body: '',
  } as unknown as AutomationManifest;
  const NOW = new Date('2026-12-17T12:00:00.000Z');
  const prompt = (o: { board?: unknown; phone?: boolean; scheduled?: boolean }) => composePrompt(
    m, '/p', NOW, '/o.md', undefined, null, (o.board ?? null) as never, null, null, false, null, o.phone ?? false, null, null, null, null, o.scheduled,
  );

  it('a member with a home board still gets it (the home turn is not an ask)', () => {
    const p = prompt({ board: { board: 'HOME BOARD', refs: '' }, scheduled: true });
    expect(p).toContain(`REACHING THE OWNER: ${OWNER_REACH_LINE}`);
  });

  it('not on an ask, a board turn or a task (scheduled false): the prompt is as it was', () => {
    expect(prompt({ scheduled: false })).not.toContain('REACHING THE OWNER');
  });

  it('a result already going to Telegram is not repeated through the tool', () => {
    expect(prompt({ scheduled: true, phone: true })).toMatch(/REACHING THE OWNER: .*already reaches his Telegram/);
  });
});
