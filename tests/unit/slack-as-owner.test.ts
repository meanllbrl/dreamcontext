/**
 * An agent with its own Slack app does not write through the owner's Slack connector (owner
 * 2026-12-23): the PreToolUse gate stops the call, unless words the server proved the owner typed ask
 * for their own name. Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asksOwnName, noteSlackAsOwner, slackAsOwner, slackWriteTool, SLACK_AS_OWNER_ENV, SLACK_AS_OWNER_MS } from '../../src/lib/slack/as-owner.js';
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
const app = (name: string, n: number) => ({
  appId: `A0AGENT${n}`, clientId: `11111${n}.22222${n}`, clientSecret: 'c'.repeat(32), signingSecret: '5'.repeat(32),
  name, state: 'installed', botUserId: `U0BOT${n}`, botToken: ['xoxb', '111111111111', `22222222222${n}`, 'abcdefghijklmnop'].join('-'), muted: [],
});

let home: string; let project: string; let root: string; let oldHome: string | undefined;
const stop = (tool = SEND, session = SUPER, env: Record<string, string> = {}) =>
  slackConnectorRefusal({ session_id: session, cwd: project }, tool, { home, env });

beforeEach(() => {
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
    expect(r).toContain('benim adımla gönder');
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

describe('the owner\'s own name', () => {
  it.each(['Bunu benim adımla dreamco-pod kanalına yaz', 'kendi hesabımdan gönder', 'BENİM ADIMA at', 'Send it in my name', 'post this from my Slack account please', 'Benim adımla gönderir misin?', 'mesajı benim adımla at', 'benim adımla share et'])('asks: %s', (t) => expect(asksOwnName(t)).toBe(true));
  it.each(['Bunu dreamco-pod kanalına yaz ve dört kişiyi etiketle', 'benim adımla değil, kendi adınla yaz', 'Neden benim adımla gitti?', 'benim adımla gönderme', 'benim adımla gitmesin',
    'Do not send it in my name', 'why was it posted as me', 'adım adım yaz', 'mesaj benim adımla gitmiş', 'Toplantıya benim adıma Can katılacak', 'She has the same role as me at work'])('does not: %s', (t) => expect(asksOwnName(t)).toBe(false));

  it('opens the connector for that turn only: a go-ahead keeps it, any other turn closes it', () => {
    noteSlackAsOwner([SUPER], 'Bunu benim adımla #genel kanalına yaz', home);
    expect(stop()).toBeNull();
    noteSlackAsOwner([SUPER], 'evet, gönder', home);
    expect(stop()).toBeNull();
    noteSlackAsOwner([SUPER], 'şimdi de dreamco-pod kanalına yaz', home);
    expect(stop()).not.toBeNull();
    noteSlackAsOwner([SUPER], 'benim adımla gönder', home);
    // Somebody else's request, or a turn the server wrote.
    noteSlackAsOwner([SUPER], null, home);
    expect(stop()).not.toBeNull();
    noteSlackAsOwner([SUPER], 'evet', home);
    expect(stop()).not.toBeNull();
  });

  it('is bounded in time and per conversation, and no agent may write the mark', () => {
    noteSlackAsOwner([SUPER], 'benim adımla gönder', home, 1_000);
    expect(slackAsOwner([SUPER], home, 1_000 + SLACK_AS_OWNER_MS)).toBe(false);
    expect(slackAsOwner([CHILD], home, 2_000)).toBe(false);
    noteSlackAsOwner(['../../evil'], 'benim adımla gönder', home);
    expect(existsSync(join(home, 'evil.json'))).toBe(false);
    const file = join(home, '.dreamcontext', 'slack-as-owner', `${SUPER}.json`);
    expect(ownerStoreWriteTarget('Write', { file_path: file }, project, home)).toBe(file);
    expect(ownerStoreWriteTarget('Bash', { command: `echo '{}' > ${file}` }, project, home)).not.toBeNull();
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
