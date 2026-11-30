/**
 * W4 Lane B (plan gemini-esitlik C3, D17, criterion 2): the chat route and a member's work
 * transcripts decide a tool's path through the registry, never by its id literal.
 *  - `sandboxedBridgeTool`: the bridge tool with its own OS sandbox (Codex, D7);
 *  - `claudeEngineTool`: T3's Claude engine (Claude's own adapter, the one with `surfaceArgv`);
 *  - `ownerLedgerSurface`: every account tool's pane keeps its own ledger kind;
 *  - `locateTranscript`: a Gemini transcript is found under its stored id AND its registry id;
 *  - `paneToolOf` (P4): a registered tool with its own `startChat` opens a pane under its own id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapterChatCommand, chatAdapterOf, claudeEngineTool, ownerLedgerSurface, paneToolOf, resumesOwnThread, sandboxedBridgeTool } from '../../src/server/routes/agent-chat.js';
import { locateTranscript } from '../../src/lib/agents/work-trace.js';
import { getAdapter, listAdapters, setTestAdapters, type AgentAdapter, type ChatProcess } from '../../src/lib/agent-runtime/index.js';

describe('chat route: a tool is chosen by the registry (C3)', () => {
  it('only Claude is the T3 Claude engine; no bridge tool is', () => {
    expect(claudeEngineTool('claude')).toBe(true);
    for (const t of ['codex', 'antigravity', 'gemini', null, undefined, '', 'nope']) expect(claudeEngineTool(t)).toBe(false);
  });

  it('only Codex is the sandboxed bridge tool', () => {
    expect(sandboxedBridgeTool('codex')).toBe(true);
    for (const t of ['claude', 'antigravity', null, undefined, '', 'nope']) expect(sandboxedBridgeTool(t)).toBe(false);
  });

  it('every registered tool is exactly one of: Claude engine, sandboxed bridge, policy bridge', () => {
    for (const a of listAdapters()) {
      const stored = a.storedIds[0] ?? a.id;
      const kinds = [claudeEngineTool(stored), sandboxedBridgeTool(stored), !claudeEngineTool(stored) && !sandboxedBridgeTool(stored)];
      expect([a.id, kinds.filter(Boolean).length]).toEqual([a.id, 1]);
    }
  });

  it('a bridge pane keeps its tool as the ledger kind; the T3 Claude engine does not', () => {
    const chat = { mode: 'plain', isAssistant: false, card: false, app: false, member: false, superChild: false };
    expect(ownerLedgerSurface({ ...chat, bridgeTool: 'codex' })).toBe('codex');
    expect(ownerLedgerSurface({ ...chat, bridgeTool: 'antigravity' })).toBe('antigravity');
    expect(ownerLedgerSurface({ ...chat, bridgeTool: 'claude' })).toBe('plain');
    expect(ownerLedgerSurface({ ...chat, bridgeTool: null })).toBe('plain');
  });
});

describe("a member's Gemini transcript, by stored and by registry id (D2)", () => {
  let home = '';
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'chat-tools-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('is found in the Gemini adapter source under both ids, and missing is null', () => {
    const id = 'agyThreadFjord01';
    const source = getAdapter('gemini')!.history.sources(home)[0]!;
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, `${id}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
    expect(locateTranscript(id, 'antigravity', home)).toEqual({ id, tool: 'antigravity', path: join(source, `${id}.jsonl`) });
    expect(locateTranscript(id, 'gemini', home)?.path).toBe(join(source, `${id}.jsonl`));
    expect(locateTranscript('agyThreadMissing', 'antigravity', home)).toBeNull();
  });
});

/** A test-only adapter; `chat` = it brings its own chat child. */
function fakeAdapter(id: string, o: { chat?: boolean; storedIds?: string[]; argv?: boolean } = {}): AgentAdapter {
  return {
    id, label: 'Fake', vendor: 'Test', storedIds: o.storedIds ?? [],
    capabilities: { capabilities: {}, surfaces: { chat: { state: 'yes' } } },
    accounts: async () => [], models: async () => [], familyOrder: [],
    runHeadless: () => { throw new Error('not in this test'); },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s: string) => s,
    ...(o.chat ? { startChat: (): ChatProcess => ({ command: '/usr/bin/node', args: ['/x/chat.mjs'] }) } : {}),
    ...(o.argv ? { surfaceArgv: () => [] } : {}),
  };
}

describe('the chat upgrade accepts a registered tool with its own chat child (P4)', () => {
  afterEach(() => { setTestAdapters(null); });

  it('no tool asked is the Claude path; the tools the route knows resolve as before', () => {
    expect(paneToolOf(null)).toEqual({ tool: null, adapterTool: null });
    for (const t of ['claude', 'codex', 'antigravity']) expect(paneToolOf(t)).toEqual({ tool: t, adapterTool: null });
  });

  it('a registered tool with startChat (and no surfaceArgv) is accepted under its own registry id', () => {
    setTestAdapters([fakeAdapter('fake-chat', { chat: true })]);
    expect(paneToolOf('fake-chat')).toEqual({ tool: null, adapterTool: 'fake-chat' });
    expect(chatAdapterOf('fake-chat')?.id).toBe('fake-chat');
  });

  it('an unknown id, a tool with no startChat, or one with surfaceArgv is still refused (400)', () => {
    setTestAdapters([fakeAdapter('fake-nochat'), fakeAdapter('fake-argv', { chat: true, argv: true })]);
    for (const t of ['nope', 'fake-nochat', 'fake-argv', '', 'gemini']) expect(paneToolOf(t)).toBeNull();
  });

  it('a stored id the bridge already runs never moves onto startChat', () => {
    setTestAdapters([fakeAdapter('fake-stored', { chat: true, storedIds: ['codex'] })]);
    expect(chatAdapterOf('fake-stored')).toBeNull();
  });

  it("the child's script quotes every word, so a policy JSON argument stays data", () => {
    const c = adapterChatCommand({ command: '/usr/bin/node', args: ['/x/chat.mjs', '--policy', '{"surface":"chat","a":"$(x)"}'] });
    expect(c.file).toBe('/usr/bin/node');
    expect(c.args).toEqual(['/x/chat.mjs', '--policy', '{"surface":"chat","a":"$(x)"}']);
    expect(c.script).toBe(`exec /usr/bin/node /x/chat.mjs --policy '{"surface":"chat","a":"$(x)"}'`);
  });

  it('a bridge pane resumes its own thread on Codex and Gemini only', () => {
    expect(resumesOwnThread('codex')).toBe(true);
    expect(resumesOwnThread('antigravity')).toBe(true);
    for (const t of ['claude', null, '', 'nope']) expect(resumesOwnThread(t)).toBe(false);
  });
});
