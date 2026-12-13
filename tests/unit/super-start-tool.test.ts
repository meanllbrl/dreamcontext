/**
 * D12 (plan codex-her-yerde, criterion 9 fake half): one rule for the tool a Super starts on. The
 * server's `superStartRule` (headless wake) and the window's mirror (`memberStageModel.ts`) give the
 * same answer for every row of one table; the conversation's own tool comes first, then the saved
 * default; a tool that cannot lead starts on the default tool with the grey line; a model goes
 * only to the tool it was saved with. `superConversationTool` reads the tab map and the tool's own
 * history (a Codex rollout on a fake home), never a tool id.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { superConversationTool, superStartRule, _resetSuperStartToolForTests } from '../../src/lib/super/start-tool.js';
import { superStartRule as windowRule, memberSuperSpawn } from '../../dashboard/src/components/sleepy/super/memberStageModel';
import { rememberRuntimeTools, type RuntimeTool } from '../../dashboard/src/lib/runtimeTools';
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
    expect(superConversationTool(ctx, TAB, () => false, home)).toBe('codex');
  });
});
