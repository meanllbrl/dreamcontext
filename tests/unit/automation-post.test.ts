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
import { turkishRule } from '../helpers/owner-rule.js';
import { CFG_ACCESS, FakeSlack, type FakeApp } from '../helpers/fake-slack.js';
import { buildRoutinePosts, noteUndelivered, type RoutinePostInput } from '../../src/lib/automations/routine-posts.js';
import { readThread } from '../../src/lib/automations/threads.js';
import { scopeOfContextRoot, writeBinding } from '../../src/lib/telegram/config.js';
import { markUrlSet, recordCreated, recordInstall } from '../../src/lib/slack/apps.js';
import { APPROVAL_DIFF_FIELDS, needsOwnerConsent, postOf } from '../../src/lib/automations/types.js';
import { createAutomation, getAutomation, updateAutomation } from '../../src/lib/automations/store.js';
import { approvalFields, approveAutomation, checkApproval, manifestHash } from '../../src/lib/automations/registry.js';
import { mintPostGrant, postSuperRoutineResult } from '../../src/lib/automations/post-grants.js';
import { createProgram } from '../../src/cli/program.js';
import { SlackHubs } from '../../src/server/slack/hub.js';
import type { TelegramHub } from '../../src/server/telegram/hub.js';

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
// His rule says Turkish: with no rule and no Super's memory, the fixed lines go out in English.
let realHomeEnv: string | undefined;
beforeEach(() => { realHomeEnv = process.env.HOME; process.env.HOME = home; turkishRule(home); });
afterEach(() => { process.env.HOME = realHomeEnv; });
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

  it('a long result goes as a short form that ends at a whole word and says so; a drawing goes as words', async () => {
    const drawing = '```dream-html\n<div><b>Huni *2*</b><p>Adım [bir]</p></div>\n```';
    await buildRoutinePosts(input({ summary: `Yol C:\\_is.\n\n${drawing}` }))!();
    expect(sentTo(GROUP)[0]).toBe('<b>Günlük özet</b>\nYol C:\\_is.\n\nDrawing: Huni *2* Adım [bir]');

    await buildRoutinePosts(input({ summary: `${drawing}\n\n${'şeftali ağacı '.repeat(600)}` }))!();
    const long = sentTo(GROUP)[1];
    expect(long.length).toBeLessThan(4096);
    expect(long).toMatch(/(şeftali|ağacı)…\n\n\(Kısaltıldı, tamamı dreamcontext'te\.\)$/);
    expect(long).not.toMatch(/dream-html|&lt;div/);
    // Slack takes a long text in parts; its last one says it too.
    expect(slack.posts().at(-1)!.text).toMatch(/\(Kısaltıldı, tamamı dreamcontext'te\.\)$/);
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

  it('the post\'s files go with it: uploaded into the Slack channel and sent to the group, all reported as landed', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    mkdirSync(join(root, 'automations', 'output', 'gunluk-ozet'), { recursive: true });
    writeFileSync(join(root, 'automations', 'output', 'gunluk-ozet', 'rapor.pdf'), pdf);
    const report = await buildRoutinePosts(input({ files: ['automations/output/gunluk-ozet/rapor.pdf'] }))!();
    expect(slack.uploads()).toEqual([expect.objectContaining({ app: 'A0SUPER', channel: 'C0URUN', title: 'rapor.pdf' })]);
    expect(tg.uploads.filter((u) => u.method === 'sendDocument').map((u) => u.name)).toEqual(['rapor.pdf']);
    expect(report.map((r) => ({ place: r.place, text: r.text, sent: r.sent, notSent: r.notSent }))).toEqual([
      { place: 'Telegram group "Ürün ekibi"', text: true, sent: ['rapor.pdf'], notSent: [] },
      { place: 'Slack #urun', text: true, sent: ['rapor.pdf'], notSent: [] },
    ]);
    noteUndelivered(root, 'gunluk-ozet', '2026-12-13T06:00:00.000Z', report, 'cli');
    expect(readThread(root, 'gunluk-ozet')).toEqual([]);
  });

  it('a file Slack refuses is never silent: the text still goes, the report and the thread say which file and why', async () => {
    writeFileSync(join(root, 'state', 'rapor.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n'));
    slack.refuse.set('files.getUploadURLExternal', 'missing_scope');
    const report = await buildRoutinePosts(input({ post: ['slack:C0URUN'], files: ['state/rapor.pdf'] }))!();
    expect(slack.posts()).toHaveLength(1);
    expect(slack.uploads()).toEqual([]);
    expect(report).toHaveLength(1);
    expect(report[0]).toMatchObject({ place: 'Slack #urun', text: true, sent: [] });
    expect(report[0].notSent).toEqual([{ name: 'rapor.pdf', why: expect.stringContaining('no files:write') }]);
    const lines = noteUndelivered(root, 'gunluk-ozet', '2026-12-13T06:00:00.000Z', report, 'cli');
    expect(lines).toEqual([expect.stringMatching(/^Slack #urun: the text went; rapor\.pdf did not go: the Slack app "super" was added before/)]);
    const thread = readThread(root, 'gunluk-ozet');
    expect(thread).toHaveLength(1);
    expect(thread[0].text).toContain('rapor.pdf did not go');
  });

  it('a file that may not leave (a private page of the brain) is reported, and the rest still goes', async () => {
    mkdirSync(join(root, 'people'), { recursive: true });
    writeFileSync(join(root, 'people', 'mehmet.md'), '# private\n');
    writeFileSync(join(root, 'state', 'grafik.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const report = await buildRoutinePosts(input({ post: ['slack:C0URUN'], files: ['people/mehmet.md', 'state/grafik.png'] }))!();
    expect(slack.uploads().map((u) => u.title)).toEqual(['grafik.png']);
    expect(report[0].sent).toEqual(['grafik.png']);
    expect(report[0].notSent).toEqual([{ name: 'mehmet.md', why: expect.stringMatching(/^mehmet\.md (is a private page of the brain|may not go to a group)/) }]);
  });

  it('a dream-voice block is spoken: an audio file in Slack, a voice note in the group, never its raw fence', async () => {
    const speak = vi.fn(async () => ({ ok: true as const, ogg: Buffer.from('OggS-fake-opus'), seconds: 3.2 }));
    const summary = 'DAU 1.240.\n\n```dream-voice Günlük özet\nBugün kullanıcılar yüzde dört arttı.\n```';
    const report = await buildRoutinePosts(input({ summary, speak }))!();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(slack.posts().map((x) => x.text)).toEqual(['*Günlük özet*\nDAU 1.240.']);
    expect(slack.uploads()).toEqual([expect.objectContaining({ app: 'A0SUPER', channel: 'C0URUN', title: 'voice-summary.ogg' })]);
    expect(tg.uploads.filter((u) => u.method === 'sendVoice').map((u) => u.name)).toEqual(['ozet.ogg']);
    expect(sentTo(GROUP).join('')).not.toContain('dream-voice');
    expect(report.every((r) => r.sent.includes('the voice summary') && r.notSent.length === 0)).toBe(true);
  });

  it('a voice summary that cannot be made goes as text, and the report says so', async () => {
    const speak = vi.fn(async () => ({ ok: false as const, reason: 'no_key' }));
    const summary = 'DAU 1.240.\n\n```dream-voice\nBugün kullanıcılar yüzde dört arttı.\n```';
    const report = await buildRoutinePosts(input({ post: ['slack:C0URUN'], summary, speak }))!();
    expect(slack.uploads()).toEqual([]);
    expect(slack.posts().map((x) => x.text)).toEqual(['*Günlük özet*\nDAU 1.240.', 'Bugün kullanıcılar yüzde dört arttı.']);
    expect(report[0].notSent).toEqual([{ name: 'the voice summary', why: 'its words went as text: no voice key is set up on this Mac (Settings › Voice)' }]);
  });

  it('a room\'s spoken summary reaches Slack as an audio file through the room carrier (room say)', async () => {
    const hub = new SlackHubs({ home } as unknown as TelegramHub, { fetch: slack.fetch });
    const c = hub.carrier(scope, 'super', 'C0URUN');
    expect(c.voices).toBe(true);
    expect(await c.voice({ caption: '', ogg: Buffer.from('OggS-fake-opus'), seconds: 2 }, '1733300000.000100')).toBe(true);
    expect(slack.uploads()).toEqual([{ app: 'A0SUPER', channel: 'C0URUN', thread: '1733300000.000100', title: 'voice-summary.ogg' }]);
    slack.refuse.set('files.getUploadURLExternal', 'missing_scope');
    expect(await c.voice({ caption: '', ogg: Buffer.from('OggS-fake-opus'), seconds: 2 })).toBe(false);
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
    expect((await postSuperRoutineResult(root, m, 'DAU 1.240.', opts())).outcome).toBe('sent');
    // A second post of the same fire goes nowhere outward, and says why (not a silent none).
    expect((await postSuperRoutineResult(root, m, 'Bir daha.', opts())).outcome).toBe('spent');
    expect(slack.posts()).toEqual([expect.objectContaining({ app: 'A0SUPER', channel: 'C0URUN', text: '*Günlük özet*\nDAU 1.240.' })]);
    expect(sentTo(OWNER)).toEqual([]);
  });

  it('the fire\'s files go with its one post', async () => {
    const m = superRoutine();
    writeFileSync(join(root, 'state', 'rapor.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n'));
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    const r = await postSuperRoutineResult(root, m, 'DAU 1.240.', { ...opts(), files: ['state/rapor.pdf'] });
    expect(r.outcome).toBe('sent');
    expect(r.report).toEqual([expect.objectContaining({ place: 'Slack #urun', text: true, sent: ['rapor.pdf'], notSent: [] })]);
    expect(slack.uploads()).toEqual([expect.objectContaining({ app: 'A0SUPER', channel: 'C0URUN', title: 'rapor.pdf' })]);
  });

  it('no grant (a turn with no handed-over fire) sends nothing', async () => {
    const m = superRoutine();
    expect((await postSuperRoutineResult(root, m, 'DAU 1.240.', opts())).outcome).toBe('none');
    expect(slack.posts()).toEqual([]);
  });

  it('an unapproved manifest (edited after approval) sends nothing and keeps the grant', async () => {
    superRoutine();
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN', `tg-group:${GROUP}`] });
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    expect((await postSuperRoutineResult(root, getAutomation(root, 'gunluk-ozet')!, 'x', opts())).outcome).toBe('none');
    expect(slack.posts()).toEqual([]);
    expect(sentTo(GROUP)).toEqual([]);
  });

  it('a routine that is not the Super\'s never posts outward through automations post', async () => {
    const m = createAutomation(root, { slug: 'gunluk-ozet', title: 'Günlük özet', days: 'daily', at: '09:00', prompt: 'Özetle.' });
    updateAutomation(root, 'gunluk-ozet', { post: ['slack:C0URUN'] });
    approveAutomation(project, getAutomation(root, 'gunluk-ozet')!, new Date(NOW), home, 'super-verb');
    mintPostGrant(scope, 'gunluk-ozet', FIRE, NOW, home);
    expect((await postSuperRoutineResult(root, { ...m, post: ['slack:C0URUN'] }, 'x', opts())).outcome).toBe('none');
    expect(slack.posts()).toEqual([]);
  });
});
