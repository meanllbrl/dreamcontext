/**
 * A routine's result to a group and a Slack channel (slack-izin-profili C5, criterion 13): only an
 * `ok` run's summary, only to an approved `post` entry still bound (the group in its bot's
 * `binding.groups`, the channel one the routine agent's OWN app is in, slack-uye-botlari); a failure stays private; a stale target is
 * skipped and the owner told once; `post` is hashed (absent = old approvals keep their hash) and a
 * terminal cannot approve it. Fake Telegram and fake Slack only; fictional project.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram } from '../helpers/fake-telegram.js';
import { CFG_ACCESS, FakeSlack, type FakeApp } from '../helpers/fake-slack.js';
import { buildRoutinePosts, type RoutinePostInput } from '../../src/lib/automations/routine-posts.js';
import { scopeOfContextRoot, writeBinding } from '../../src/lib/telegram/config.js';
import { markUrlSet, recordCreated, recordInstall } from '../../src/lib/slack/apps.js';
import { APPROVAL_DIFF_FIELDS, needsOwnerConsent, postOf } from '../../src/lib/automations/types.js';
import { createAutomation, getAutomation, updateAutomation } from '../../src/lib/automations/store.js';
import { approvalFields, approveAutomation, checkApproval, manifestHash } from '../../src/lib/automations/registry.js';
import { mintPostGrant, postSuperRoutineResult } from '../../src/lib/automations/post-grants.js';
import { createProgram } from '../../src/cli/program.js';

const SUPER_TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const EGE_TOKEN = '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const OWNER = 777;
const GROUP = -1001234567;
const EGE_GROUP = -1009876543;

let home: string; let project: string; let root: string; let scope: string;
let tg: FakeTelegram; let slack: FakeSlack;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'rp-home-'));
  project = mkdtempSync(join(tmpdir(), 'rp-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  scope = scopeOfContextRoot(root);
  tg = new FakeTelegram();
  tg.addBot(SUPER_TOKEN, 'acme_super_bot');
  tg.addBot(EGE_TOKEN, 'ege_bot');
  slack = new FakeSlack();
  writeBinding(scope, 'super', { token: SUPER_TOKEN, botId: 123456, botUsername: 'acme_super_bot', chatId: OWNER, userId: OWNER, boundAt: 'now', groups: [{ chatId: GROUP, title: 'Ürün ekibi', boundAt: 'now' }] }, home);
  installAgent('super', 'A0SUPER', 'U0BOTS');
});

/** An agent's own app, installed (as the Add to Slack flow leaves it) and in #urun. */
function installAgent(target: string, appId: string, botUserId: string): FakeApp {
  const a: FakeApp = {
    appId, clientId: '111111.222222', clientSecret: 'c'.repeat(32), signingSecret: '5'.repeat(32), manifest: { display_information: { name: target } },
    botUserId, botToken: `xoxb-${appId.toLowerCase()}-${'7'.repeat(12)}-abcdefghijklmnopqrstuvwx`, channels: [{ id: 'C0URUN', name: 'urun' }],
  };
  slack.apps.set(appId, a);
  recordCreated(scope, target, { appId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, name: target }, home);
  markUrlSet(scope, target, home);
  recordInstall(scope, target, a.botToken!, botUserId, home);
  return a;
}
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

const input = (over: Partial<RoutinePostInput> = {}): RoutinePostInput => ({
  contextRoot: root, slug: 'gunluk-ozet', title: 'Günlük özet', agent: null, post: [`tg-group:${GROUP}`, 'slack:C0URUN'],
  status: 'ok', summary: 'DAU 1.240, dünden %4 yukarı.', home, fetchImpl: tg.fetch, slackFetch: slack.fetch, ...over,
});
const sentTo = (chat: number) => tg.calls.filter((c) => c.method === 'sendMessage' && Number(c.params.chat_id) === chat).map((c) => String(c.params.text));

describe('buildRoutinePosts', () => {
  it('a plain routine\'s ok summary goes to the group (its Super bot) and the channel, nothing to the owner', async () => {
    const send = buildRoutinePosts(input());
    expect(send).not.toBeNull();
    await send!();
    expect(sentTo(GROUP)).toEqual(['<b>Günlük özet</b>\nDAU 1.240, dünden %4 yukarı.']);
    const p = slack.posts();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ app: 'A0SUPER', channel: 'C0URUN', text: '*Günlük özet*\nDAU 1.240, dünden %4 yukarı.' });
    expect(sentTo(OWNER)).toEqual([]);
  });

  it('a member routine posts through its member\'s own bot and its own Slack app', async () => {
    mkdirSync(join(root, 'agents'), { recursive: true });
    writeFileSync(join(root, 'agents', 'ege.md'), '---\nname: Ege\ntitle: Ege\n---\n');
    writeBinding(scope, 'ege', { token: EGE_TOKEN, botId: 222222, botUsername: 'ege_bot', chatId: OWNER, userId: OWNER, boundAt: 'now', groups: [{ chatId: EGE_GROUP, title: 'Funnel', boundAt: 'now' }] }, home);
    installAgent('ege', 'A0EGE', 'U0BOTE');
    await buildRoutinePosts(input({ agent: 'ege', post: [`tg-group:${EGE_GROUP}`, 'slack:C0URUN'] }))!();
    const egeSends = tg.calls.filter((c) => c.method === 'sendMessage' && c.token === EGE_TOKEN);
    expect(egeSends.map((c) => Number(c.params.chat_id))).toEqual([EGE_GROUP]);
    expect(slack.posts().map((x) => x.app)).toEqual(['A0EGE']);
  });

  it('a member without its own Slack app never posts through the Super\'s app: the owner is told', async () => {
    mkdirSync(join(root, 'agents'), { recursive: true });
    writeFileSync(join(root, 'agents', 'ege.md'), '---\nname: Ege\ntitle: Ege\n---\n');
    await buildRoutinePosts(input({ agent: 'ege', post: ['slack:C0URUN'] }))!();
    expect(slack.posts()).toEqual([]);
    expect(sentTo(OWNER).join('')).toContain('bir Slack kanalına artık gitmiyor');
  });

  it('a failure, an empty summary or no post sends nothing', () => {
    for (const status of ['failed', 'timeout', 'deferred', 'needs_approval']) expect(buildRoutinePosts(input({ status }))).toBeNull();
    expect(buildRoutinePosts(input({ summary: '  ' }))).toBeNull();
    expect(buildRoutinePosts(input({ post: [] }))).toBeNull();
    expect(buildRoutinePosts(input({ post: ['tg-group:123', 'slack:D0DM', 'mail:x'] }))).toBeNull();
  });

  it('a stale group or channel is skipped and the owner is told once', async () => {
    const stale = input({ post: ['tg-group:-1005555555', 'slack:C0GONE'] });
    await buildRoutinePosts(stale)!();
    await buildRoutinePosts(stale)!();
    expect(sentTo(-1005555555)).toEqual([]);
    expect(slack.posts()).toEqual([]);
    const told = sentTo(OWNER);
    expect(told).toHaveLength(2);
    expect(told[0]).toContain('bir gruba artık gitmiyor');
    expect(told[1]).toContain('bir Slack kanalına artık gitmiyor');
  });

  it('a secret in the summary is redacted on both sides', async () => {
    const secret = CFG_ACCESS(9);
    await buildRoutinePosts(input({ summary: `anahtar ${secret}` }))!();
    expect(sentTo(GROUP).join('')).not.toContain(secret.slice(12));
    expect(slack.posts()[0].text).not.toContain(secret.slice(12));
  });
});

describe('post in the manifest', () => {
  it('postOf keeps valid entries once; needsOwnerConsent counts a post', () => {
    expect(postOf(['slack:C0URUN', `tg-group:${GROUP}`, 'slack:C0URUN', 'tg-group:5', 'x'])).toEqual(['slack:C0URUN', `tg-group:${GROUP}`]);
    expect(needsOwnerConsent({ post: ['slack:C0URUN'] })).toBe(true);
    expect(needsOwnerConsent({ post: [] })).toBe(false);
    expect(APPROVAL_DIFF_FIELDS[APPROVAL_DIFF_FIELDS.length - 1]).toBe('post');
  });

  it('absent post keeps an existing approval\'s hash; adding one moves it and shows in the diff', () => {
    const m = createAutomation(root, { slug: 'gunluk-ozet', title: 'Günlük özet', days: 'daily', at: '09:00' });
    const before = manifestHash(m);
    expect(m.post).toBeUndefined();
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN'] });
    const after = getAutomation(root, 'gunluk-ozet')!;
    expect(after.post).toEqual(['slack:C0URUN']);
    expect(manifestHash(after)).not.toBe(before);
    expect(approvalFields(after).post).toBe('slack:C0URUN');
    updateAutomation(root, 'gunluk-ozet', { post: [] });
    expect(manifestHash(getAutomation(root, 'gunluk-ozet')!)).toBe(before);
  });

  it('`automations approve --yes` from a terminal refuses a manifest with a post', async () => {
    createAutomation(root, { slug: 'gunluk-ozet', title: 'Günlük özet', days: 'daily', at: '09:00' });
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN'] });
    const cwd = process.cwd();
    const lines: string[] = [];
    const spies = (['log', 'error', 'warn'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); }));
    process.exitCode = undefined;
    try {
      process.chdir(project);
      await createProgram().parseAsync(['automations', 'approve', 'gunluk-ozet', '--yes'], { from: 'user' });
    } finally {
      process.chdir(cwd);
      for (const s of spies) s.mockRestore();
    }
    const code = process.exitCode;
    process.exitCode = undefined;
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('Slack channel (post)');
    expect(checkApproval(project, getAutomation(root, 'gunluk-ozet')!, undefined, 'run').approved).toBe(false);
  });
});

describe('a Super routine posts outward once per handed-over fire (slack-uye-botlari C5)', () => {
  const FIRE = '2026-12-13T06:00:00.000Z';
  const NOW = Date.parse(FIRE) + 60_000;
  const opts = () => ({ home, now: NOW, fetchImpl: tg.fetch, slackFetch: slack.fetch });
  function superRoutine(over: Record<string, unknown> = {}) {
    createAutomation(root, { slug: 'gunluk-ozet', title: 'Günlük özet', days: 'daily', at: '09:00', prompt: 'Özetle.', target: 'super', ...over });
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN'] });
    const m = getAutomation(root, 'gunluk-ozet')!;
    approveAutomation(project, m, new Date(NOW), home, 'super-verb');
    return m;
  }

  it('with the fire\'s grant: ONE Slack post through the Super\'s app; a second post of the fire sends nothing', async () => {
    const m = superRoutine();
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    expect(await postSuperRoutineResult(root, m, 'DAU 1.240.', opts())).toBe('sent');
    expect(await postSuperRoutineResult(root, m, 'Bir daha.', opts())).toBe('none');
    expect(slack.posts()).toEqual([expect.objectContaining({ app: 'A0SUPER', channel: 'C0URUN', text: '*Günlük özet*\nDAU 1.240.' })]);
    expect(sentTo(OWNER)).toEqual([]);
  });

  it('no grant (a turn with no handed-over fire) sends nothing', async () => {
    const m = superRoutine();
    expect(await postSuperRoutineResult(root, m, 'DAU 1.240.', opts())).toBe('none');
    expect(slack.posts()).toEqual([]);
  });

  it('an unapproved manifest (edited after approval) sends nothing and keeps the grant', async () => {
    superRoutine();
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN', `tg-group:${GROUP}`] });
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    expect(await postSuperRoutineResult(root, getAutomation(root, 'gunluk-ozet')!, 'x', opts())).toBe('none');
    expect(slack.posts()).toEqual([]);
    expect(sentTo(GROUP)).toEqual([]);
  });

  it('a routine that is not the Super\'s never posts outward through automations post', async () => {
    const m = createAutomation(root, { slug: 'gunluk-ozet', title: 'Günlük özet', days: 'daily', at: '09:00', prompt: 'Özetle.' });
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN'] });
    approveAutomation(project, getAutomation(root, 'gunluk-ozet')!, new Date(NOW), home, 'super-verb');
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    expect(await postSuperRoutineResult(root, { ...m, post: ['slack:C0URUN'] }, 'x', opts())).toBe('none');
    expect(slack.posts()).toEqual([]);
  });
});
