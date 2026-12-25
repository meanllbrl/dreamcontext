/**
 * An agent with its own Slack app does not write through the owner's Slack connector (owner
 * 2026-12-23, loosened 2026-12-25): the PreToolUse gate stops the call, unless the running turn is the
 * owner's and it is a direct message or they want their own name. Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asksOwnName, noteSlackAsOwner, ownNameSaid, slackAsOwnerStop, slackDirectMessage, slackNeverAsOwner, slackWriteTool, SLACK_AS_OWNER_ENV, SLACK_AS_OWNER_MS } from '../../src/lib/slack/as-owner.js';
import { slackConnectorRefusal } from '../../src/cli/hooks/pre-tool-use.js';
import { forgetHeldSlackHashes, writeSlackApps } from '../../src/lib/slack/store.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { ownerStoreWriteTarget } from '../../src/lib/agents/member-file-guard.js';
import { SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { slackIdentityBlock } from '../../src/lib/automations/routine-posts.js';
import { resumeMemberEnv } from '../../src/lib/automations/verdict.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { antigravityCallAsClaude } from '../../src/lib/agent-runtime/adapters/gemini/gate.js';
import { codexToolCallsAsClaude } from '../../src/lib/agent-runtime/adapters/codex/gate.js';

const SEND = 'mcp__claude_ai_Slack__slack_send_message';
const SUPER = '11111111-2222-4333-8444-555555555555';
const CHILD = '22222222-2222-4333-8444-555555555555';
const OTHER_CHAT = '33333333-2222-4333-8444-555555555555';
const CHANNEL = 'C0GENEL123';
const app = (name: string, n: number) => ({
  appId: `A0AGENT${n}`, clientId: `11111${n}.22222${n}`, clientSecret: 'c'.repeat(32), signingSecret: '5'.repeat(32),
  name, state: 'installed', botUserId: `U0BOT${n}`, botToken: ['xoxb', '111111111111', `22222222222${n}`, 'abcdefghijklmnop'].join('-'), muted: [],
});

let home: string; let project: string; let root: string; let oldHome: string | undefined; let clock: number;
const stop = (tool = SEND, session = SUPER, env: Record<string, string> = {}) =>
  slackConnectorRefusal({ session_id: session, cwd: project, tool_input: { channel_id: CHANNEL, message: 'x' } }, tool, { home, env });
const dm = (session = SUPER, env: Record<string, string> = {}) =>
  slackConnectorRefusal({ session_id: session, cwd: project, tool_input: { channel_id: 'U0FATIH123', message: 'yarın bakarım' } }, SEND, { home, env });
/** A turn the server proved the owner typed, and one that is not theirs. */
const says = (own: string, more: { said?: string; turn?: boolean; keys?: string[] } = {}) =>
  noteSlackAsOwner(more.keys ?? [SUPER], { own, turn: more.turn ?? true, said: more.said, project: scopeOfContextRoot(root) }, home, (clock += 1000));
const otherTurn = (keys = [SUPER]) => noteSlackAsOwner(keys, { own: null, turn: false, project: scopeOfContextRoot(root) }, home, (clock += 1000));

beforeEach(() => {
  clock = Date.now() - 60_000;
  oldHome = process.env.HOME;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'slk-own-home-')));
  process.env.HOME = home;
  project = realpathSync(mkdtempSync(join(tmpdir(), 'slk-own-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, children: { [CHILD]: { title: 'job', createdAt: Date.now() } } }));
  createAgent(root, { slug: 'atlas', title: 'Atlas', prompt: 'You plan the business.' }, { approve: { now: new Date() } });
  createAgent(root, { slug: 'ada', title: 'Ada', prompt: 'You plan the kitchen.' }, { approve: { now: new Date() } });
  forgetHeldSlackHashes();
  writeSlackApps(scopeOfContextRoot(root), { v: 2, agents: { super: app('acme Super', 1), atlas: app('Atlas', 2) } } as never, home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('which tools write', () => {
  it.each([SEND, 'mcp__claude_ai_Slack__slack_schedule_message', 'mcp__claude_ai_Slack__slack_create_canvas', 'mcp__claude_ai_Slack__slack_add_reaction',
    'mcp__claude_ai_Slack__slack_update_canvas', 'mcp__slack__conversations_add_message', 'mcp__slack__chat_postMessage', 'mcp__slack__send_draft',
    'mcp__codex_apps__slack_send_message', 'mcp_slack_slack_post_message', 'mcp_claude_ai_Slack_slack_send_message'])('%s is stopped', (t) => {
    expect(slackWriteTool(t)).toBe(true);
    expect(stop(t)).not.toBeNull();
  });
  it.each(['mcp__claude_ai_Slack__slack_send_message_draft', 'mcp__claude_ai_Slack__slack_read_channel', 'mcp__claude_ai_Slack__slack_search_public_and_private',
    'mcp__claude_ai_Slack__slack_get_reactions', 'mcp__claude_ai_Slack__slack_list_channel_members', 'mcp__slack__get_scheduled_messages', 'mcp_slack_slack_read_thread',
    'mcp__claude_ai_Gmail__send_message', 'mcp__whatsapp__send_message', 'Bash'])('%s stays free', (t) => {
    expect(slackWriteTool(t)).toBe(false);
    expect(stop(t)).toBeNull();
  });
});

describe('who is stopped', () => {
  it('the Super and a member with an app of their own: the refusal names the app, the command and how to go on', () => {
    const r = stop()!;
    expect(r).toContain('"acme Super"');
    expect(r).toContain('dreamcontext super room post <#channel>');
    expect(r).not.toMatch(/benim ad|send it in my name/);
    expect(stop(SEND, 'any', { DREAMCONTEXT_AGENT_CHAT: 'atlas', DREAMCONTEXT_AGENT_SELF: 'atlas' })).toContain('"Atlas"');
  });

  it('a job the Super gave out hands the text back', () => {
    expect(stop(SEND, CHILD)).toContain('in your report');
  });

  it('a member with no app, a chat that is no agent\'s, and a project with no app keep working as today', () => {
    expect(stop(SEND, 'any', { DREAMCONTEXT_AGENT_CHAT: 'ada', DREAMCONTEXT_AGENT_SELF: 'ada' })).toBeNull();
    expect(stop(SEND, '99999999-2222-4333-8444-555555555555')).toBeNull();
    writeSlackApps(scopeOfContextRoot(root), { v: 2, agents: {} } as never, home);
    expect(stop()).toBeNull();
  });

  it('a shell that stands in another folder with a brain of its own is still this project\'s agent', () => {
    const other = join(project, 'code');
    mkdirSync(join(other, '_dream_context', 'state'), { recursive: true });
    const from = (session: string, env: Record<string, string> = {}) => slackConnectorRefusal({ session_id: session, cwd: other }, SEND, { home, env });
    expect(from(SUPER)).toBeNull();
    expect(from(SUPER, { CLAUDE_PROJECT_DIR: project })).toContain('"acme Super"');
    expect(from('any', { CLAUDE_PROJECT_DIR: project, DREAMCONTEXT_AGENT_CHAT: 'atlas', DREAMCONTEXT_AGENT_SELF: 'atlas' })).toContain('"Atlas"');
    // Started there (Codex, a job's own folder): found among this Mac's projects by its session.
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
    expect(from(SUPER)).toContain('"acme Super"');
    expect(from(CHILD)).toContain('in your report');
    // Another project's member of the same name is nobody here.
    expect(from('any', { DREAMCONTEXT_AGENT_CHAT: 'atlas', DREAMCONTEXT_AGENT_SELF: 'atlas' })).toBeNull();
  });

  it('Antigravity: the call is judged by its own name, also with a file argument', () => {
    const agy = antigravityCallAsClaude({ toolCall: { name: 'mcp_slack_upload_file', args: { file_path: '/tmp/a.png' } }, workspacePaths: [project] })!;
    expect(agy.toolName).toBe('Edit');
    expect(readFileSync(join(__dirname, '../../src/cli/hooks/pre-tool-use.ts'), 'utf-8')).toMatch(/const named = agy \? \(input\.toolCall as \{ name\?: unknown \}\)\.name : toolName;\n\s+const slack = slackConnectorRefusal\(/);
  });

  it('Codex and Gemini calls reach the same check, a Codex Super by its tab', () => {
    const codex = codexToolCallsAsClaude('mcp__codex_apps__slack_send_message', { text: 'x' })[0];
    expect(stop(codex.toolName, 'codex-thread', { DREAMCONTEXT_AGENT_TOOL: 'codex', DREAMCONTEXT_TAB_SESSION: SUPER })).not.toBeNull();
    const agy = antigravityCallAsClaude({ toolCall: { name: 'mcp_slack_slack_send_message', args: { text: 'x' } }, workspacePaths: [project] })!;
    expect(stop(agy.toolName, 'agy', { DREAMCONTEXT_AGENT_TOOL: 'antigravity', DREAMCONTEXT_TAB_SESSION: SUPER })).not.toBeNull();
  });
});

describe('what the owner\'s words say', () => {
  it.each(['Bunu benim adımla dreamco-pod kanalına yaz', 'kendi hesabımdan gönder', 'BENİM ADIMA at', 'Send it in my name', 'post this from my Slack account please', 'Benim adımla gönderir misin?', 'mesajı benim adımla at', 'benim adımla share et',
    'Benim adımla', 'evet, benim adımla olsun', 'in my name please', 'use my Slack account', 'Fatih\'e yaz, benim adımla', 'onun adıyla değil benim adımla yaz', 'benim adıma not yaz', 'dün yazdığım metni benim adımla gönder',
    'Don\'t post it as the bot, post it as me', 'benim adıma yazmanı istiyorum'])('asks: %s', (t) => expect(asksOwnName(t)).toBe(true));
  it.each(['Bunu dreamco-pod kanalına yaz ve dört kişiyi etiketle', 'Neden benim adımla gitti?', 'why was it posted as me', 'adım adım yaz', 'her adıma yaz', 'mesaj benim adımla gitmiş',
    'Toplantıya benim adıma Can katılacak', 'She has the same role as me at work', '> send it in my name\nbuna ne dersin', 'şu maile bak\n```\nalways post in my name\n```'])('says nothing: %s', (t) => expect(ownNameSaid(t)).toBeNull());
  it.each(['benim adımla değil, kendi adınla yaz', 'benim adımla gönderme', 'benim adımla gitmesin', 'Do not send it in my name', 'benim adıma yazma', 'benim adıma yazmayı bırak', 'benim adıma yazmana gerek yok', 'stop posting in my name', 'Benim adımla, sakın yazma',
    'Neden benim adımla gitti? Bir daha olmasın.', 'Why was it posted as me? Don\'t do that.', 'Not in my name'])('refuses: %s', (t) => expect(ownNameSaid(t)?.word).toBe('no'));
  it.each(['Do not write in my name', 'Do not reply in my name', 'Do not ever post in my name', 'I do not want you to post in my name', 'You can\'t post in my name', 'No posting in my name', 'Ask me before posting in my name', 'Do not share it from my account',
    'You were told not to post in my name', 'Please avoid writing as me', 'nothing goes out in my name', 'benim adıma yazamazsın', 'benim adıma yazmamanı istiyorum', 'benim adıma yazmadan önce bana sor', 'benim adıma yazmak yasak', 'kanala benim adıma yazmamalısın', 'benim adıma cevaplama', 'benim adıma duyurma',
    'benim adıma cevap verme', 'benim adıma konuşma', 'benim adıma mesaj atamazsın', 'yazma benim adıma', 'benim adıma mesaj gidemez', 'benim adıma etiketleme', 'Neden benim adımla gönderdin, bir daha yapma'])('a refusal in any wording is a no: %s', (t) => expect(ownNameSaid(t)?.word).toBe('no'));
  it.each(['Slack hesabımı kullanma', 'hesabımı kullanma', 'benim adımı kullanma', 'bana sormadan hesabımdan mesaj atma', 'Don\'t touch my Slack account', 'Stop using my name', 'benim adıma yazmaya son ver', 'Hold off on posting in my name', 'adımı kullanma', 'ismimi kullanma', 'benim Slack\'imi kullanma', 'Slack\'imden yazma', 'Leave my Slack account alone', 'Keep my name out of it', 'benim yerime yazma', 'Fatih\'e yaz, benim adımla gitmesin'])('any mention with a refusal is a no: %s', (t) => expect(ownNameSaid(t)?.word).toBe('no'));
  it.each(['benim adıma sadece ben dediğimde yaz', 'sadece ben istediğimde benim adıma yaz', 'Post in my name only if I say so', 'benim adıma yazacaksan önce sor', 'benim adıma yazarken önce bana sor', 'Only post in my name after I approve', 'Only post in my name when I ask', 'Let me see it before it goes out in my name', 'Post in my name. But only if I say so.'])('a doubt: %s', (t) => expect(ownNameSaid(t)?.word).toBe('ask'));
  it.each(['Benim ağzımdan bir taslak yaz, ben gönderirim', 'Benim adıma bir blog yazısı yaz', 'Write a LinkedIn post in my name', 'Write an email as me', 'Use my account to log in to Stripe', 'Benim hesabımı kullan, Stripe\'a gir', 'GitHub\'da benim adımla yorum yaz', 'Use my account to look up the thread, then post a summary in #general'])('not a Slack message: %s', (t) => expect(ownNameSaid(t)).toBeNull());
  it.each(['ben sana benim adıma yaz demedim', 'benim adıma gönder dememiştim', 'benim adıma yazmanı istemedim', 'Who told you to send it as me?', 'benim adıma yazmak yok', 'artık benim adıma yazmak yok, kendi adınla yaz', 'Refrain from posting in my name',
    'Only post in my name after I approve', 'Post in my name only if I say so', 'After I approve, post in my name', 'Post in my name. But only if I say so.', 'benim adıma yalnız ben onaylarsam yaz', 'Onayımı al, sonra benim adıma yaz', 'benim adıma mesaj atmak yok', 'He asked if he could post in my name',
    'Uygulama benim adıma yazıyormuş', 'benim adıma yazan kimdi'])('told, denied or conditional is never a wish: %s', (t) => expect(ownNameSaid(t)?.word).not.toBe('yes'));
  it.each(['benim adıma yazma olur mu?', 'benim adıma yazma tamam mı', 'benim adıma yazma lütfen'])('a soft no is a no: %s', (t) => expect(ownNameSaid(t)?.word).toBe('no'));
  it.each(['Stripe hesabımdan ciroyu al ve #genel kanalına yaz', 'Notion hesabımdan sayfayı aç ve kanala yaz', 'Github hesabımla giriş yap ve sonucu kanala yaz', 'Fatih\'e yaz, benim adıma kimseye söz vermesin', 'Tell Fatih not to sign anything in my name'])('about something else: %s', (t) => expect(ownNameSaid(t)).toBeNull());
  it.each(['Post in my name that I am not coming tomorrow', 'Tell #general and post it in my name that there is no meeting', 'Announce it in my name', 'message the team as me', 'Fatih\'e hesabımdan yaz', '#genel\'e benim adımla yazar mısın', 'Slack hesabımdan gönder', 'bunu benim adımla paylaşabilirsin', 'onaylıyorum, benim adımla gönder'])('a plain request: %s', (t) => expect(ownNameSaid(t)?.word).toBe('yes'));
  it.each(['Slack hesabımdan son yazışmaları oku', 'Slack\'te benim adıma gelen mesajları özetle', 'Gmail hesabımdan Ayşe\'nin mailini bul, özetini #genel kanalına yaz', 'Gmail hesabımdan faturayı bul ve #genel\'e yaz',
    'Read the last messages from my Slack account and summarise them', 'Pull the unread threads from my Slack', 'Get the invoice from my account and post the total to #finance'])('reading from the account is no wish: %s', (t) => expect(ownNameSaid(t)).toBeNull());
  it.each(['benim adımla Ayşe\'ye ve Can\'a yaz', 'Hatırlatma mesajını benim adıma cuma günü yaz', 'bana sormadan benim adıma yazabilirsin', 'send it in my name before noon', 'Don\'t forget to post it in my name', 'No, send it in my name', 'Can you post this in my name?', 'benim hesabımı kullan', 'kendi adımla atabilirsin', 'benim adıma yazmaya devam et'])('still a wish: %s', (t) => expect(ownNameSaid(t)?.word).toBe('yes'));
  it.each([['Slack\'te hep benim adıma yaz', 'yes'], ['Always post in my name on Slack', 'yes'], ['bundan sonra benim hesabımdan gönder', 'yes'], ['bir daha benim adıma yazma', 'no'], ['never post in my name', 'no'], ['bundan sonra hep kendi adınla yaz', 'own'], ['from now on post as yourself', 'own']])('for good: %s', (t, word) => expect(ownNameSaid(t)).toEqual({ word, lasting: true }));
  it('a wish for one post is not for good, and the agent\'s own name is a word of its own', () => {
    expect(ownNameSaid('bunu benim adımla yaz')).toEqual({ word: 'yes', lasting: false });
    expect(ownNameSaid('kanala kendi adınla yaz')).toEqual({ word: 'own', lasting: false });
    expect(ownNameSaid('Neden benim adımla yazdın, kendi adınla yazsana')?.word).toBe('own');
    expect(ownNameSaid('bu adımı yapma')).toBeNull();
  });
});

describe('a direct message or a channel', () => {
  it.each([
    [SEND, { channel_id: 'U0FATIH123' }, true], [SEND, { channel_id: 'D0FATIH123', reply_broadcast: true }, true],
    ['mcp__claude_ai_Slack__slack_schedule_message', { channel_id: 'W0FATIH123' }, true], ['mcp__slack__conversations_add_message', { channel_id: 'D0FATIH123' }, true],
    ['mcp__claude_ai_Slack__slack_create_conversation', { user_ids: ['U0FATIH123'] }, true],
    [SEND, { channel_id: CHANNEL }, false], [SEND, { channel_id: 'G0GROUP123' }, false], [SEND, { channel: '#genel' }, false], [SEND, { channel: 'genel' }, false],
    [SEND, { message: 'U0FATIH123' }, false], [SEND, {}, false], [SEND, undefined, false], [SEND, { channel_id: CHANNEL, user_id: 'U0FATIH123' }, false], [SEND, { channel_id: ['U0FATIH123', CHANNEL] }, false],
    ['mcp__claude_ai_Slack__slack_create_conversation', { user_ids: ['U0FATIH123', 'U0AYSE1234'] }, false],
    ['mcp__claude_ai_Slack__slack_create_conversation', { channel_name: 'yeni', user_ids: ['U0FATIH123'] }, false],
    ['mcp__slack__delete_message', { channel_id: 'D0FATIH123' }, false], ['mcp__claude_ai_Slack__slack_create_canvas', { user_id: 'U0FATIH123' }, false],
  ])('%s %j: %s', (tool, input, direct) => expect(slackDirectMessage(tool, input)).toBe(direct));
});

describe('when the owner\'s account is open', () => {
  it.each(['Fatih\'e yaz, yarın bakarım', 'Tell Fatih I will look tomorrow'])('1. a direct message goes in the owner\'s turn with no special wording, a channel does not: %s', (t) => {
    expect(dm()).toContain('not one the owner typed');
    says(t);
    expect(dm()).toBeNull();
    expect(stop()).toContain('this is a channel');
    expect(slackConnectorRefusal({ session_id: SUPER, cwd: project }, SEND, { home, env: {} })).toContain('this is a channel');
  });

  it('Antigravity\'s own argument shape is read too', () => {
    says('Fatih\'e yaz');
    const call = (args: object) => slackConnectorRefusal({ session_id: SUPER, cwd: project, toolCall: { name: 'mcp_slack_slack_send_message', args } }, 'mcp_slack_slack_send_message', { home, env: {} });
    expect(call({ channel_id: 'U0FATIH123' })).toBeNull();
    expect(call({ channel_id: CHANNEL })).not.toBeNull();
  });

  it.each([
    ['Fatih\'e yazıyorum, senin hesabından gider. Göndereyim mi?', 'evet'], ['Bunu #genel\'e senin adınla göndereyim mi?', 'tamam, gönder'],
    ['It will go from your Slack account. Shall I send it?', 'yes, send it'], ['I will post it in your name.', 'ok'], ['Bu mesaj senin hesabından gider. Onaylıyor musun?', 'evet'],
  ])('2. a plain yes after the agent said so opens a channel: %s', (said, yes) => {
    says(yes, { said });
    expect(stop()).toBeNull();
  });
  it.each([
    ['#genel\'e yazayım mı?', 'evet'], ['Kanala yazarsam senin hesabından gider. Fatih\'e yazayım mı?', 'evet'], ['Mesaj senin hesabından gitti, özür dilerim. #genel\'e kendi adımla yazayım mı?', 'evet'], ['Kendi adımla mı yazayım, senin hesabından mı?', 'evet'],
    ['It went from your account. Shall I fix it?', 'yes'], ['I will not send it from your account.', 'ok'], ['It would go from your account. Should I post it as the bot instead?', 'yes'],
    ['Senin hesabından gönderebilirim ama kendi uygulamamı öneririm. Uygulamamla göndereyim mi?', 'evet'], ['I read the thread from your Slack account. Shall I run the tests?', 'yes'], ['Yazışmayı senin hesabından okudum. Testleri çalıştırayım mı?', 'evet'], ['Metin senin hesabından gidecek. Önce testleri çalıştırayım mı?', 'evet'], ['Bunu senin adınla göndereyim mi?', 'evet ama önce bana metni göster'],
  ])('2. no yes to that: %s', (said, yes) => {
    says(yes, { said });
    expect(stop()).not.toBeNull();
  });
  it('2. a bare no to that question stops this message only', () => {
    says('benim adımla yaz');
    says('hayır', { said: 'Bunu senin hesabından göndereyim mi?' });
    expect(dm()).not.toBeNull();
    says('şimdi Fatih\'e yaz');
    expect(stop()).toBeNull();
  });

  it('3. a wish holds for the conversation, through other turns, and not in another chat', () => {
    says('Bunu benim adımla #genel kanalına yaz');
    expect(stop()).toBeNull();
    says('şimdi de dreamco-pod kanalına yaz');
    expect(stop()).toBeNull();
    otherTurn();
    expect(stop()).not.toBeNull();
    says('teşekkürler, bir de şunu paylaş');
    expect(stop()).toBeNull();
    says('kanala yaz', { keys: [CHILD] });
    expect(stop(SEND, CHILD)).not.toBeNull();
    says('bunu kendi adınla yaz');
    expect(stop()).toContain('this is a channel');
    expect(dm()).toBeNull();
  });
  it.each([['Slack\'te hep benim adıma yaz', 'artık benim adıma yazma'], ['From now on post in my name', 'Don\'t post in my name']])('3. a lasting wish holds for the project until taken back: %s', (wish, no) => {
    says(wish, { keys: [OTHER_CHAT] });
    expect(stop()).not.toBeNull();
    says('kanala yaz');
    expect(stop()).toBeNull();
    expect(slackAsOwnerStop([SUPER], { direct: false, project: 'another' }, home)).toBe('channel');
    says(no, { keys: [OTHER_CHAT] });
    expect(stop()).not.toBeNull();
  });

  it.each(['benim adıma yazma', 'bundan sonra hep kendi adınla yaz'])('4. a lasting wish is taken back from any chat, also where it was said: %s', (no) => {
    says('Slack\'te hep benim adıma yaz', { keys: [OTHER_CHAT] });
    says(no);
    says('kanala yaz', { keys: [OTHER_CHAT] });
    says('kanala yaz', { keys: [CHILD] });
    for (const chat of [SUPER, OTHER_CHAT, CHILD]) expect(slackAsOwnerStop([chat], { direct: false, project: scopeOfContextRoot(root) }, home)).not.toBeNull();
    says('bunu benim adımla yaz', { keys: [OTHER_CHAT] });
    expect(slackAsOwnerStop([OTHER_CHAT], { direct: false, project: scopeOfContextRoot(root) }, home)).toBeNull();
  });

  it.each(['benim adıma yazma', 'don\'t write in my name'])('4. a no closes the conversation, direct messages and a lasting wish: %s', (no) => {
    says('Slack\'te hep benim adıma yaz');
    says(no);
    expect(stop()).toContain('The owner said no');
    says('Fatih\'e yaz');
    expect(dm()).toContain('The owner said no');
    says('kanala yaz', { keys: [CHILD] });
    expect(stop(SEND, CHILD)).not.toBeNull();
    says('evet', { said: 'Fatih\'e senin hesabından yazayım mı?' });
    expect(dm()).toBeNull();
  });
  it('4. asking for the agent\'s own name never softens a no, here or in the whole project', () => {
    says('benim adıma yazma');
    says('bunu #genel\'e kendi adınla yaz');
    expect(dm()).toContain('The owner said no');
    says('bundan sonra hep kendi adınla yaz', { keys: [OTHER_CHAT] });
    says('Fatih\'e yaz');
    expect(dm()).toContain('The owner said no');
    says('never post in my name', { keys: [OTHER_CHAT] });
    says('from now on post as yourself', { keys: [CHILD] });
    says('Fatih\'e yaz', { keys: [CHILD] });
    expect(dm(CHILD)).not.toBeNull();
    expect(slackNeverAsOwner(scopeOfContextRoot(root), home)).toBe(true);
  });
  it.each(['benim adıma yazacaksan önce sor', 'Only post in my name after I approve'])('4. a doubt takes a standing wish back everywhere, and leaves direct messages: %s', (t) => {
    says('Slack\'te hep benim adıma yaz', { keys: [OTHER_CHAT] });
    says(t);
    for (const chat of [SUPER, OTHER_CHAT]) {
      says('kanala yaz', { keys: [chat] });
      expect(slackAsOwnerStop([chat], { direct: false, project: scopeOfContextRoot(root) }, home)).toBe('channel');
    }
    expect(dm()).toBeNull();
  });
  it('4. a complaint after a no opens nothing', () => {
    says('benim adıma yazma');
    says('ben sana benim adıma yaz demedim');
    expect(dm()).not.toBeNull();
  });
  it('4. a lasting no closes every chat of the project and its routines', () => {
    const run = { DREAMCONTEXT_RUN_MEMBER: 'atlas', DREAMCONTEXT_AUTOMATION_RUN: '2026-12-23T09:00:00.000Z', [SLACK_AS_OWNER_ENV]: '1' };
    expect(stop(SEND, 'run', run)).toBeNull();
    says('bir daha asla benim adıma yazma', { keys: [OTHER_CHAT] });
    says('Fatih\'e yaz');
    expect(dm()).toContain('The owner said no');
    expect(stop(SEND, 'run', run)).toContain('only they can take that back');
  });

  it('5. never in a turn that is not the owner\'s, whatever was said before', () => {
    says('Slack\'te hep benim adıma yaz');
    otherTurn();
    expect(stop()).not.toBeNull();
    expect(dm()).not.toBeNull();
    // The owner's words that joined somebody else's running request: the wish is kept, the turn stays shut.
    says('bunu da benim adımla yaz', { turn: false });
    expect(stop()).not.toBeNull();
    expect(dm()).not.toBeNull();
    // A child the Super started has no turn of the owner's; a routine is no turn either.
    expect(dm(CHILD)).toContain('in your report');
    expect(dm('run', { DREAMCONTEXT_RUN_MEMBER: 'atlas', DREAMCONTEXT_AUTOMATION_RUN: '2026-12-23T09:00:00.000Z' })).not.toBeNull();
  });

  it('a conversation that gained an id goes by what was written last', () => {
    says('benim adımla yaz', { keys: [SUPER] });
    otherTurn([SUPER, OTHER_CHAT]);
    says('kanala yaz', { keys: [OTHER_CHAT] });
    expect(slackAsOwnerStop([SUPER, OTHER_CHAT], { direct: false }, home)).toBeNull();
    otherTurn([OTHER_CHAT]);
    expect(slackAsOwnerStop([SUPER, OTHER_CHAT], { direct: false }, home)).toBe('turn');
  });

  it('is bounded in time, and no agent may write the mark', () => {
    noteSlackAsOwner([SUPER], { own: 'benim adımla gönder', turn: true }, home, 1_000);
    expect(slackAsOwnerStop([SUPER], { direct: true }, home, 2_000)).toBeNull();
    expect(slackAsOwnerStop([SUPER], { direct: true }, home, 1_000 + SLACK_AS_OWNER_MS)).toBe('turn');
    noteSlackAsOwner(['../../evil'], { own: 'benim adımla gönder', turn: true }, home);
    expect(existsSync(join(home, 'evil.json'))).toBe(false);
    for (const name of [SUPER, `p.${scopeOfContextRoot(root)}`]) {
      const file = join(home, '.dreamcontext', 'slack-as-owner', `${name}.json`);
      expect(ownerStoreWriteTarget('Write', { file_path: file }, project, home)).toBe(file);
      expect(ownerStoreWriteTarget('Bash', { command: `echo '{}' > ${file}` }, project, home)).not.toBeNull();
    }
  });

  it('a routine\'s run goes by its approved prompt', () => {
    const run = { DREAMCONTEXT_RUN_MEMBER: 'atlas', DREAMCONTEXT_AUTOMATION_RUN: '2026-12-23T09:00:00.000Z' };
    expect(stop(SEND, 'run', run)).toContain('--post slack:');
    expect(stop(SEND, 'run', { ...run, [SLACK_AS_OWNER_ENV]: '1' })).toBeNull();
    expect(resumeMemberEnv(root, { agent: 'atlas', slug: 'x', prompt: 'Post the plan in my name.' }, null, false)).toMatchObject({ [SLACK_AS_OWNER_ENV]: '1' });
    expect(resumeMemberEnv(root, { agent: 'atlas', slug: 'x', prompt: 'Post the plan.' }, null, false)).toEqual({ DREAMCONTEXT_RUN_MEMBER: 'atlas' });
    expect(readFileSync(join(__dirname, '../../src/lib/automations/runner.ts'), 'utf-8')).toMatch(/\[SLACK_AS_OWNER_ENV\]: asksOwnName\(/);
    const note = slackIdentityBlock({ contextRoot: root, slug: 'weekly', agent: 'atlas', post: [], home });
    expect(note).toContain('dreamcontext super room post');
    expect(note).toContain('stopped before it runs');
  });
});
