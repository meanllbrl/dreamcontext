import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import matter from 'gray-matter';
import { createProgram } from '../../src/cli/program.js';
import { getAgent } from '../../src/lib/agents/store.js';
import { getAutomation, automationPath, updateAutomation } from '../../src/lib/automations/store.js';
import { checkApproval } from '../../src/lib/automations/registry.js';
import { parsePostFlags } from '../../src/cli/commands/automations.js';
import { slackIdentityBlock } from '../../src/lib/automations/routine-posts.js';
import { approvedTurnText } from '../../src/lib/telegram/rooms.js';
import { classifyOwnerFrame, settleOwnerTurnSource, superOwnerWordsOf } from '../../src/server/routes/agent-chat.js';
import { normalizeOwnerTurn } from '../../src/lib/owner-words.js';

/**
 * Five gaps a member found running a routine from Slack (2026-12-15). Fictional vault: member
 * `ada` (Ada, a kitchen planner) and a Slack channel C0ACME123.
 * 1. a routine's result can be sent to a Slack channel from the CLI (`--post`), through the member's own bot;
 * 2. the run is told a Slack MCP tool posts as the owner (`slackIdentityBlock`, the room turn's line);
 * 3. `--model`/`--effort` given to a member's routine are stored and used, never dropped;
 * 4. the owner's own room message (Slack or a group) counts as his word in the ledger;
 * 5. a room request takes a follow-up say (the integration suites hold the say itself).
 */

let projectRoot: string;
let contextRoot: string;
let cwd: string;
let realHome: string | undefined;
let fakeHome: string;

async function run(argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
  const warn = vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
  process.exitCode = undefined;
  try {
    await createProgram().parseAsync(argv, { from: 'user' });
  } finally {
    log.mockRestore();
    err.mockRestore();
    warn.mockRestore();
  }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, out: lines.join('\n') };
}

const frontmatter = (slug: string) => matter(readFileSync(automationPath(contextRoot, slug), 'utf-8')).data as Record<string, unknown>;
const approved = (slug: string) => checkApproval(projectRoot, getAutomation(contextRoot, slug)!, undefined, 'run').approved;

beforeEach(async () => {
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'DREAMCONTEXT_VIA_BRAIN_MCP', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AGENT_SELF', 'DREAMCONTEXT_AGENT_CHAT']) {
    vi.stubEnv(k, undefined as unknown as string);
  }
  cwd = process.cwd();
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-routine-slack-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  process.chdir(projectRoot);
  realHome = process.env.HOME;
  fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'dc-routine-slack-home-')));
  process.env.HOME = fakeHome;
  expect((await run(['agents', 'create', 'ada', '--title', 'Ada', '--prompt', 'You plan the kitchen.', '--model', 'opus', '--effort', 'high'])).code).toBe(0);
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.chdir(cwd);
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(fakeHome, { recursive: true, force: true });
});

describe('3: a member routine keeps its own model and effort', () => {
  it('create --agent --model --effort stores them on the routine and runs on them; the member keeps its own', async () => {
    const r = await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17', '--model', 'haiku', '--effort', 'low']);
    expect(r.code).toBe(0);
    expect(frontmatter('ada-hello')).toMatchObject({ model: 'haiku', effort: 'low', agent: 'ada' });
    expect(getAutomation(contextRoot, 'ada-hello')).toMatchObject({ model: 'haiku', effort: 'low' });
    expect(getAgent(contextRoot, 'ada')).toMatchObject({ model: 'opus', effort: 'high' });
    expect(approved('ada-hello')).toBe(true);
  });

  it('a routine with none runs on its member\'s, as before (no model key written)', async () => {
    expect((await run(['automations', 'create', 'ada-plain', '--agent', 'ada', '--title', 'Plain', '--days', 'daily', '--at', '09:00'])).code).toBe(0);
    expect(frontmatter('ada-plain')).not.toHaveProperty('model');
    expect(getAutomation(contextRoot, 'ada-plain')).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('edit --model changes it in place and stays approved; "member" hands it back to the member', async () => {
    await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17', '--model', 'haiku']);
    const id = frontmatter('ada-hello').id;
    expect((await run(['automations', 'edit', 'ada-hello', '--model', 'sonnet'])).code).toBe(0);
    expect(getAutomation(contextRoot, 'ada-hello')).toMatchObject({ model: 'sonnet' });
    expect(frontmatter('ada-hello').id).toBe(id);
    expect(approved('ada-hello')).toBe(true);
    expect((await run(['automations', 'edit', 'ada-hello', '--model', 'member'])).code).toBe(0);
    expect(getAutomation(contextRoot, 'ada-hello')).toMatchObject({ model: 'opus' });
    expect(getAgent(contextRoot, 'ada')).toMatchObject({ model: 'opus' });
    expect(approved('ada-hello')).toBe(true);
  });

  it('create --model member is refused; a detached routine keeps its own model and its post places', async () => {
    expect((await run(['automations', 'create', 'ada-x', '--agent', 'ada', '--title', 'X', '--days', 'daily', '--at', '09:00', '--model', 'member'])).code).toBe(1);
    await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17', '--model', 'haiku', '--effort', 'low', '--post', 'slack:C0ACME123']);
    expect((await run(['automations', 'edit', 'ada-hello', '--no-agent', '--new-member'])).code).toBe(0);
    expect(frontmatter('ada-hello')).toMatchObject({ model: 'haiku', effort: 'low', post: ['slack:C0ACME123'] });
  });

  it('a save of the routine\'s model (the app path) stays the routine\'s, never the member\'s', async () => {
    await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17', '--model', 'haiku']);
    updateAutomation(contextRoot, 'ada-hello', { model: 'sonnet' });
    expect(getAutomation(contextRoot, 'ada-hello')).toMatchObject({ model: 'sonnet' });
    expect(getAgent(contextRoot, 'ada')).toMatchObject({ model: 'opus' });
  });
});

describe('1: a routine result to Slack from the CLI', () => {
  it('--post slack:<channel id> is written and waits for the owner\'s approval in the app (as the app\'s own)', async () => {
    const r = await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17', '--post', 'slack:C0ACME123']);
    expect(r.code).toBe(0);
    expect(frontmatter('ada-hello').post).toEqual(['slack:C0ACME123']);
    expect(approved('ada-hello')).toBe(false);
    expect(r.out).toMatch(/member's own bot once the owner approves it on its card/);
    expect(r.out).not.toMatch(/approved on this machine/);
  });

  it('edit --post sets and clears it; none clears and the routine is approved again', async () => {
    await run(['automations', 'create', 'ada-hello', '--agent', 'ada', '--title', 'Hello', '--days', 'daily', '--at', '13:17']);
    expect(approved('ada-hello')).toBe(true);
    expect((await run(['automations', 'edit', 'ada-hello', '--post', 'slack:C0ACME123'])).code).toBe(0);
    expect(getAutomation(contextRoot, 'ada-hello')!.post).toEqual(['slack:C0ACME123']);
    expect((await run(['automations', 'edit', 'ada-hello', '--post', 'none'])).code).toBe(0);
    expect(getAutomation(contextRoot, 'ada-hello')!.post).toBeUndefined();
  });

  it('parsePostFlags takes channel ids and group ids, refuses a #name', () => {
    expect(parsePostFlags(['slack:C0ACME123', 'tg-group:-100123', 'slack:C0ACME123'])).toEqual(['slack:C0ACME123', 'tg-group:-100123']);
    expect(parsePostFlags(['none'])).toEqual([]);
    expect(() => parsePostFlags(['slack:#genel'])).toThrow(/channel id/);
  });
});

describe('2: Slack identity is said to the run and the room', () => {
  it('a member with no Slack app gets no block; a plain routine neither', () => {
    expect(slackIdentityBlock({ contextRoot, slug: 'ada-hello', agent: 'ada', post: [], home: fakeHome })).toBe('');
    expect(slackIdentityBlock({ contextRoot, slug: 'x', agent: null, post: [], home: fakeHome })).toBe('');
  });

  it('the Slack room turn says MCP posts as the owner, names the channel for --post, and allows a later say', () => {
    const t = approvedTurnText({ group: '#mutfak', author: 'Mehmet', owner: 'Mehmet', requestId: 'abcdefghij', words: 'kur bir tane', summary: '', own: true, slack: true, channel: 'C0ACME123' });
    expect(t).toMatch(/Slack MCP aracıyla yazılan mesaj Mehmet kendi hesabından/);
    expect(t).toContain('--post slack:C0ACME123');
    // His own request may go to another channel, through the agent's own app; nobody else's may.
    expect(t).toContain('dreamcontext super room post <#kanal>');
    const other = approvedTurnText({ group: '#mutfak', author: 'Ece', owner: 'Mehmet', requestId: 'abcdefghij', words: 'kur bir tane', summary: '', slack: true, channel: 'C0ACME123' });
    expect(other).not.toContain('room post');
    expect(other).toContain('başka bir kanala yazılmaz');
    expect(t).toMatch(/bitince sonucu aynı komutla yine yaz/);
    expect(t).not.toMatch(/bir kez yaz/);
    const tg = approvedTurnText({ group: 'Mutfak', author: 'Mehmet', owner: 'Mehmet', requestId: 'abcdefghij', words: 'kur', summary: '', own: true });
    expect(tg).not.toMatch(/Slack MCP/);
  });
});

describe('4: the owner\'s own room message is his word', () => {
  const frame = (own?: string, ownVia?: string) => ({ type: 'user', text: 'turn', ...(own ? { own } : {}), ...(ownVia ? { ownVia } : {}) });

  it('a Slack own message writes via slack; a group own message via telegram; a member\'s request writes nothing', () => {
    const slack = classifyOwnerFrame({ origin: 'telegram-injector', msg: frame('13:17 yap', 'slack') })!;
    expect(slack).toEqual({ writes: true, via: 'slack', own: '13:17 yap' });
    expect(settleOwnerTurnSource(slack, { text: 'turn', serverText: false, ledgerChat: true, telegram: 'room-request' })).toEqual(slack);
    const group = classifyOwnerFrame({ origin: 'telegram-injector', msg: frame('13:17 yap') })!;
    expect(settleOwnerTurnSource(group, { text: 'turn', serverText: false, ledgerChat: true, telegram: 'room-request' })).toMatchObject({ writes: true, via: 'telegram' });
    const member = classifyOwnerFrame({ origin: 'telegram-injector', msg: frame() })!;
    expect(settleOwnerTurnSource(member, { text: 'turn', serverText: false, ledgerChat: true, telegram: 'room-request' })).toMatchObject({ writes: false });
  });

  it('a run report stays silent; a room message is never a permission\'s consent', () => {
    const src = classifyOwnerFrame({ origin: 'telegram-injector', msg: frame('x', 'slack') })!;
    expect(settleOwnerTurnSource(src, { text: 'turn', serverText: false, ledgerChat: true, telegram: 'run-report' })).toMatchObject({ writes: false });
    expect(superOwnerWordsOf(src, { text: 'turn', serverText: false, serverWritten: false, telegram: 'room-request', tgRef: 'abc123' })).toBeNull();
  });

  it('a ledger line via slack reads back', () => {
    expect(normalizeOwnerTurn({ at: '2026-12-15T10:17:00.000Z', turn: 't1', via: 'slack', own: 'x', keys: ['k'] })).toMatchObject({ via: 'slack' });
  });
});
