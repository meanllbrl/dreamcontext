/**
 * D12 (plan codex-her-yerde, criterion 9 fake half): one rule for the tool a Super starts on. The
 * server's `superStartRule` (headless wake) and the window's mirror (`memberStageModel.ts`) give the
 * same answer for every row of one table; the conversation's own tool comes first, then the saved
 * default; a tool that cannot lead starts on the default tool with the grey line; a model goes
 * only to the tool it was saved with. `superConversationTool` reads the tab map and the tool's own
 * history (a Codex rollout on a fake home), never a tool id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { superConversationTool, superStartRule, _resetSuperStartToolForTests } from '../../src/lib/super/start-tool.js';
import { superStartRule as windowRule, memberSuperSpawn } from '../../dashboard/src/components/sleepy/super/memberStageModel';
import { rememberRuntimeTools, type RuntimeTool } from '../../dashboard/src/lib/runtimeTools';
import { coerceAgentSettings, savedSuperDefault, superDefaultPatch, DEFAULT_AGENT_SETTINGS } from '../../dashboard/src/lib/agentSettings';
import { readSuperStateView } from '../../dashboard/src/lib/superTypes';
import { setSuperToolResolver, superView } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { capabilitiesWire } from '../../src/server/routes/agent-runtime.js';
import { listAdapters } from '../../src/lib/agent-runtime/index.js';

const FALLBACK = { model: 'opus', effort: 'high' };
const leads = (tool: string): boolean => tool === 'leader';

type Row = { name: string; livesOn: string | null; saved: { tool: string; model: string; effort: string }; want: { tool: string; model: string; effort: string; cannotLead: boolean } };
const ROWS: Row[] = [
  { name: 'no conversation, nothing saved', livesOn: null, saved: { tool: '', model: 'sonnet', effort: 'medium' }, want: { tool: '', model: 'sonnet', effort: 'medium', cannotLead: false } },
  { name: 'no conversation, saved leader with its model', livesOn: null, saved: { tool: 'leader', model: 'gpt-x', effort: 'high' }, want: { tool: 'leader', model: 'gpt-x', effort: 'high', cannotLead: false } },
  { name: 'no conversation, saved tool cannot lead', livesOn: null, saved: { tool: 'follower', model: 'f-1', effort: 'low' }, want: { tool: '', model: 'opus', effort: 'high', cannotLead: true } },
  { name: 'lives on the default tool, saved leader: stays, no foreign model', livesOn: '', saved: { tool: 'leader', model: 'gpt-x', effort: 'xhigh' }, want: { tool: '', model: 'opus', effort: 'high', cannotLead: false } },
  { name: 'lives on the leader, nothing saved: the tool, its own default model', livesOn: 'leader', saved: { tool: '', model: 'sonnet', effort: 'low' }, want: { tool: 'leader', model: '', effort: '', cannotLead: false } },
  { name: 'lives on the leader, saved the same: its saved model', livesOn: 'leader', saved: { tool: 'leader', model: 'gpt-x', effort: 'high' }, want: { tool: 'leader', model: 'gpt-x', effort: 'high', cannotLead: false } },
  { name: 'lives on a tool that cannot lead: the default tool, grey line', livesOn: 'follower', saved: { tool: '', model: 'sonnet', effort: 'medium' }, want: { tool: '', model: 'sonnet', effort: 'medium', cannotLead: true } },
];

describe('superStartRule: server and window agree', () => {
  for (const r of ROWS) {
    it(r.name, () => {
      const server = superStartRule({ livesOn: r.livesOn, saved: r.saved, fallback: FALLBACK, leads });
      const window = windowRule({ livesOn: r.livesOn, saved: r.saved, fallback: FALLBACK, leads });
      expect({ ...server, tool: server.tool ?? '' }).toEqual(r.want);
      expect(window).toEqual(r.want);
    });
  }

  it('the real Codex adapter can lead a Super on both sides (capabilities, not ids)', () => {
    const tools = listAdapters().map((a) => ({
      id: a.id, label: a.label, vendor: a.vendor, storedIds: [...a.storedIds], ready: true,
      capabilities: capabilitiesWire(a), accounts: [], models: [],
    }) as RuntimeTool);
    rememberRuntimeTools(tools);
    const saved = { tool: 'codex', model: 'gpt-5.5', effort: 'high' };
    expect(superStartRule({ livesOn: null, saved, fallback: FALLBACK }).tool).toBe('codex');
    expect(windowRule({ livesOn: null, saved, fallback: FALLBACK }).tool).toBe('codex');
    // A Codex member's Super: its own tool and model (no longer forced onto Opus).
    expect(memberSuperSpawn({ tool: 'codex', model: 'gpt-5.5', effort: 'high' })).toEqual({ tool: 'codex', model: 'gpt-5.5', effort: 'high', cannotLead: false });
    // A Claude member with no model of its own: the project's Super default.
    expect(memberSuperSpawn({ tool: '', model: null, effort: null })).toEqual({ tool: '', model: 'opus', effort: 'medium', cannotLead: false });
    rememberRuntimeTools([]);
  });

  it('a window opening cold (no tool list yet) never moves a Codex Super onto the default tool (end review r1)', () => {
    rememberRuntimeTools([]);
    const saved = { tool: 'codex', model: 'gpt-5.5', effort: 'high' };
    // Its conversation lives on Codex, and the saved default is Codex: both start on Codex, no grey line.
    expect(windowRule({ livesOn: 'codex', saved: { tool: '', model: 'opus', effort: 'high' }, fallback: FALLBACK })).toEqual({ tool: 'codex', model: '', effort: '', cannotLead: false });
    expect(windowRule({ livesOn: null, saved, fallback: FALLBACK })).toEqual({ tool: 'codex', model: 'gpt-5.5', effort: 'high', cannotLead: false });
    expect(memberSuperSpawn({ tool: 'codex', model: 'gpt-5.5', effort: 'high' }, null).cannotLead).toBe(false);
  });
});

describe('the window sees where the conversation lives (end review r2)', () => {
  it('every view carries the resolver answer, and the window reader keeps it (\'\' included); none stays absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-super-tool-'));
    try {
      const state = { ...emptySuperState(), vault: 'v', session: 'sess-1', enabled: true };
      for (const [answer, want] of [['codex', 'codex'], ['', ''], [null, undefined]] as const) {
        setSuperToolResolver(() => answer);
        const view = superView(root, state);
        expect(view.tool).toBe(want);
        // What the window keeps from that view (REST answer and socket push go through the same reader).
        expect(readSuperStateView(JSON.parse(JSON.stringify(view)))?.tool).toBe(want);
      }
    } finally { setSuperToolResolver(null); rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the Super default is one pair (end review r1)', () => {
  it('superDefaultPatch writes the tool with the model, a tool it cannot store as the default tool', () => {
    expect(superDefaultPatch('codex', 'gpt-5.5', 'xhigh')).toEqual({ superTool: 'codex', superModel: 'gpt-5.5', superEffort: 'xhigh' });
    // A Claude-only control (Settings' model row, the chip's default tool) clears a saved Codex tool.
    expect(superDefaultPatch('', 'opus')).toEqual({ superTool: '', superModel: 'opus' });
    expect(superDefaultPatch('gemini', 'g-1')).toEqual({ superTool: '', superModel: 'g-1' });
  });

  it('a saved Codex Super keeps its own effort through the window coercer, as on the server', () => {
    const s = coerceAgentSettings({ ...DEFAULT_AGENT_SETTINGS, superTool: 'codex', superModel: 'gpt-5.5', superEffort: 'minimal' });
    expect(savedSuperDefault(s)).toEqual({ tool: 'codex', model: 'gpt-5.5', effort: 'minimal' });
    // On the default tool the Claude levels still gate it.
    expect(coerceAgentSettings({ ...DEFAULT_AGENT_SETTINGS, superTool: '', superEffort: 'minimal' }).superEffort).toBe('high');
  });
});

describe('superConversationTool', () => {
  let home = '';
  let ctx = '';
  const TAB = '11111111-2222-4333-8444-555555555555';
  const THREAD = '019b1111-2222-7333-8444-555555555555';
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-super-start-'));
    ctx = join(home, 'proj', '_dream_context');
    mkdirSync(join(ctx, 'state', '.agent-session-map'), { recursive: true });
    _resetSuperStartToolForTests();
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const mapTo = (current: string) => writeFileSync(join(ctx, 'state', '.agent-session-map', `${TAB}.json`), JSON.stringify({ current, updated: new Date().toISOString() }));

  it('no session, or nothing recorded anywhere: no conversation (null)', () => {
    expect(superConversationTool(ctx, '', () => false, home)).toBeNull();
    expect(superConversationTool(ctx, TAB, () => false, home)).toBeNull();
  });

  it('a default-tool transcript: the default tool', () => {
    expect(superConversationTool(ctx, TAB, (id) => id === TAB, home)).toBe('');
    mapTo(THREAD);
    expect(superConversationTool(ctx, TAB, (id) => id === THREAD, home)).toBe('');
  });

  it('the tab map names a Codex thread whose rollout is on disk: Codex', () => {
    mapTo(THREAD);
    expect(superConversationTool(ctx, TAB, () => false, home)).toBeNull();
    const day = join(home, '.codex', 'sessions', '2026', '12', '13');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-2026-12-13T10-00-00-${THREAD}.jsonl`), '{}\n');
    // A miss is looked up again only after a short while (every view asks; end review r2).
    expect(superConversationTool(ctx, TAB, () => false, home)).toBeNull();
    _resetSuperStartToolForTests();
    expect(superConversationTool(ctx, TAB, () => false, home)).toBe('codex');
  });

  it('the headless wake (memo off) looks again inside the miss window: a Telegram wake never opens a Codex Super on the default tool', () => {
    mapTo(THREAD);
    expect(superConversationTool(ctx, TAB, () => false, home)).toBeNull(); // a view memoises the miss
    const day = join(home, '.codex', 'sessions', '2026', '12', '13');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-2026-12-13T10-00-00-${THREAD}.jsonl`), '{}\n');
    expect(superConversationTool(ctx, TAB, () => false, home)).toBeNull();
    expect(superConversationTool(ctx, TAB, () => false, home, { memo: false })).toBe('codex');
  });

  it('the headless wake asks with the memo off (source pin)', () => {
    expect(readFileSync(join(process.cwd(), 'src', 'server', 'headless-super.ts'), 'utf-8')).toContain('superConversationTool(contextRoot, o.sessionId, claudeConversationExists, o.home ?? homedir(), { memo: false })');
  });
});

describe('the grey line names whose Super it is', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), 'dashboard', 'src', rel), 'utf-8');
  it('a member\'s Super says the member\'s tool; the main Super says the Super\'s own (EN and TR)', () => {
    expect(read('components/sleepy/chat/Banners.tsx')).toContain("t(member ? 'chat.superTool.cannotLead' : 'chat.superTool.mainCannotLead')");
    expect(read('components/sleepy/ChatPane.tsx')).toContain('<SuperToolLine key="notice-super-tool" member={!!paneMember} />');
    const i18n = read('context/I18nContext.tsx');
    expect(i18n).toContain(`'chat.superTool.mainCannotLead': "The Super Agent's tool cannot lead a Super Agent; the Super opened on Claude."`);
    expect(i18n).toContain(`'chat.superTool.mainCannotLead': "Super'in aracı Super'i yönetemiyor; Super Claude'da açıldı."`);
  });
});
