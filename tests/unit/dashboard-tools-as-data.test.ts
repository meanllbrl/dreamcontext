/**
 * W4 Lane C (plan gemini-esitlik C3, D2, D16, D17): the dashboard reads tools as DATA. The files
 * of this lane hold a tool id and ask the registry's list (`/api/agent-runtime/tools`, mirrored in
 * `dashboard/src/lib/runtimeTools.ts`) instead of comparing to a tool name, so a third tool shows
 * up without a feature edit, and a stored `antigravity` still reads as Gemini.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rememberRuntimeTools, type RuntimeTool } from '../../dashboard/src/lib/runtimeTools';
import {
  SAVED_DEFAULT_TOOLS, chatDefaultEffortPatch, chatDefaultPatch, coerceAgentSettings, ecoPlusSpawnModel, savedChatDefault, savesDefault,
} from '../../dashboard/src/lib/agentSettings';
import { accountChipName, accountChipOrg } from '../../dashboard/src/lib/optionalTools';
import { quickReady, quickToolOf, readQuickModel, QUICK_MODEL_KEY } from '../../dashboard/src/components/whiteboard/quickEditLogic';
import { chipFromPickerLabel, delegateArgs, modelChip } from '../../dashboard/src/components/sleepy/super/superHandover';
import { pastChatMissingNote, pastChatTool } from '../../dashboard/src/components/sleepy/ChatHistoryPicker';
import { automationToolOptions, pinsAccount } from '../../dashboard/src/components/agents/AutomationDialog';
import type { AgentToolInfo } from '../../dashboard/src/hooks/useAgentCapabilities';

const ROOT = join(__dirname, '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf-8');

/** Each adapter's capabilities.json as the route sends it: capabilities and surfaces in one map. */
const cellsOf = (tool: string): RuntimeTool['capabilities'] => {
  const j = JSON.parse(read(`src/lib/agent-runtime/adapters/${tool}/capabilities.json`));
  return { ...j.capabilities, ...j.surfaces };
};
const TOOLS: RuntimeTool[] = [
  { id: 'claude', label: 'Claude', vendor: 'Anthropic', ready: true, capabilities: cellsOf('claude'), accounts: [], models: [] },
  { id: 'codex', label: 'Codex', vendor: 'OpenAI', ready: true, capabilities: cellsOf('codex'), accounts: [], models: [] },
  { id: 'gemini', label: 'Gemini', vendor: 'Google', storedIds: ['antigravity'], ready: true, capabilities: cellsOf('gemini'), accounts: [], models: [] },
];
/** A fourth tool no dashboard file names: it must work through data alone. */
const ECHO: RuntimeTool = { id: 'echo', label: 'Echo', vendor: 'Test', ready: true, capabilities: { effort: { state: 'yes' }, 'task-step': { state: 'no', why: 'x' } }, accounts: [], models: [] };

afterEach(() => rememberRuntimeTools([]));

describe('the saved chat default (agentSettings)', () => {
  it('SAVED_DEFAULT_TOOLS mirrors the values launcher.ts keeps for chatDefaultTool and superTool (drift test)', () => {
    const src = read('src/server/routes/launcher.ts');
    const kept = (field: string): string[] => [...src.matchAll(new RegExp(`raw\\.${field} === '([a-z0-9-]+)'`, 'g'))].map((m) => m[1]!);
    expect(kept('chatDefaultTool')).toEqual([...SAVED_DEFAULT_TOOLS]);
    expect(kept('superTool')).toEqual([...SAVED_DEFAULT_TOOLS]);
  });

  it('keeps a saved tool, drops any other, and reads the saved pair from its own fields', () => {
    expect(savesDefault('codex')).toBe(true);
    expect(savesDefault('gemini')).toBe(false);
    expect(savesDefault(undefined)).toBe(false);
    const s = coerceAgentSettings({ chatDefaultTool: 'codex', codexDefaultModel: 'gpt-5.5', codexDefaultEffort: 'high', chatDefaultModel: 'opus' });
    expect(savedChatDefault(s)).toEqual({ tool: 'codex', model: 'gpt-5.5', effort: 'high' });
    const d = coerceAgentSettings({ chatDefaultModel: 'opus', chatDefaultEffort: 'max', codexDefaultModel: 'gpt-5.5' });
    expect(savedChatDefault(d)).toEqual({ tool: '', model: 'opus', effort: 'max' });
    expect(coerceAgentSettings({ superTool: 'antigravity' }).superTool).toBe('');
  });

  it('a pick writes its own tool\'s pair; a tool the setting does not keep writes the default tool\'s', () => {
    expect(chatDefaultPatch('codex', 'gpt-5.5', 'high')).toEqual({ chatDefaultTool: 'codex', codexDefaultModel: 'gpt-5.5', codexDefaultEffort: 'high' });
    expect(chatDefaultPatch('codex', 'gpt-5.5')).toEqual({ chatDefaultTool: 'codex', codexDefaultModel: 'gpt-5.5' });
    expect(chatDefaultPatch('claude', 'opus', 'max')).toEqual({ chatDefaultTool: '', chatDefaultModel: 'opus', chatDefaultEffort: 'max' });
    expect(chatDefaultPatch('', 'opus')).toEqual({ chatDefaultTool: '', chatDefaultModel: 'opus' });
    expect(chatDefaultEffortPatch(coerceAgentSettings({ chatDefaultTool: 'codex' }), 'low')).toEqual({ codexDefaultEffort: 'low' });
    expect(chatDefaultEffortPatch(coerceAgentSettings({}), 'low')).toEqual({ chatDefaultEffort: 'low' });
  });

  it('Eco Plus lowers the default tool only, by the list once it has arrived', () => {
    expect(ecoPlusSpawnModel({ model: 'opus', source: 'saved', tool: '', on: true })).toEqual({ model: 'sonnet', lowered: true });
    expect(ecoPlusSpawnModel({ model: 'opus', source: 'saved', tool: 'claude', on: true }).lowered).toBe(true);
    expect(ecoPlusSpawnModel({ model: 'opus', source: 'saved', tool: 'codex', on: true }).lowered).toBe(false);
    rememberRuntimeTools(TOOLS);
    expect(ecoPlusSpawnModel({ model: 'opus', source: 'saved', tool: 'antigravity', on: true }).lowered).toBe(false);
    expect(ecoPlusSpawnModel({ model: 'opus', source: 'saved', tool: 'claude', on: true }).lowered).toBe(true);
  });
});

describe('Past chats resume each row on its own tool (ChatHistoryPicker)', () => {
  it('a default-tool row binds nothing and carries no tag', () => {
    expect(pastChatTool('claude', TOOLS)).toEqual({ wire: '', tag: '', missing: false });
    expect(pastChatTool(undefined, TOOLS)).toEqual({ wire: '', tag: '', missing: false });
  });

  it('a registry id resumes on the wire id the chat binding holds, named by the registry', () => {
    expect(pastChatTool('gemini', TOOLS)).toEqual({ wire: 'antigravity', tag: 'Gemini', missing: false });
    expect(pastChatTool('antigravity', TOOLS)).toEqual({ wire: 'antigravity', tag: 'Gemini', missing: false });
    expect(pastChatTool('codex', TOOLS)).toEqual({ wire: 'codex', tag: 'Codex', missing: false });
    // A Codex thread that ran on an OpenRouter model resumes on Codex but is named OpenRouter (D7).
    expect(pastChatTool('codex', TOOLS, true)).toEqual({ wire: 'codex', tag: 'OpenRouter', missing: false });
    expect(pastChatTool('gemini', TOOLS, true).tag).toBe('Gemini');
    expect(pastChatTool('echo', [...TOOLS, ECHO])).toEqual({ wire: 'echo', tag: 'Echo', missing: false });
  });

  it('a tool the route does not list is greyed with the D16 note, never hidden; before the list nothing is', () => {
    expect(pastChatTool('grok', TOOLS)).toEqual({ wire: 'grok', tag: 'Grok', missing: true });
    expect(pastChatTool('grok', [])).toEqual({ wire: 'grok', tag: 'Grok', missing: false });
    // Picked before the list answers: a registry id still binds the wire id, never `gemini`.
    expect(pastChatTool('gemini', [])).toEqual({ wire: 'antigravity', tag: 'Gemini', missing: false });
    const tr: Record<string, string> = { 'runtime.missing': '{where} yok: {why}', 'chat.history.toolNotInstalled': 'bu Mac\'te kurulu değil' };
    expect(pastChatMissingNote('Gemini', (k) => tr[k] ?? k)).toBe('Gemini\'de yok: bu Mac\'te kurulu değil');
    const en: Record<string, string> = { 'runtime.missing': 'Not on {tool}: {why}', 'chat.history.toolNotInstalled': 'not installed on this Mac' };
    expect(pastChatMissingNote('Grok', (k) => en[k] ?? k)).toBe('Not on Grok: not installed on this Mac');
  });

  it('both languages carry the note, with no em dash', () => {
    const src = read('dashboard/src/context/I18nContext.tsx');
    const lines = src.split('\n').filter((l) => l.includes("'chat.history.toolNotInstalled'"));
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).not.toContain('—');
  });

  it('the picker resumes on the row\'s tool, never the pane\'s, and refuses a missing one', () => {
    const src = read('dashboard/src/components/sleepy/ChatHistoryPicker.tsx');
    expect(src).toMatch(/if \(own\.missing\) return;/);
    expect(src).toMatch(/bindChatTool\(s\.id, own\.wire\);/);
  });
});

describe('the board quick edit reads its tool as data (quickEditLogic)', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

  it('a stored id reads before the list; a registry tool after it; anything else is the default', () => {
    expect(quickToolOf('antigravity')).toBe('antigravity');
    expect(quickToolOf('echo')).toBe('claude');
    rememberRuntimeTools([...TOOLS, ECHO]);
    expect(quickToolOf('echo')).toBe('echo');
    const store = mem();
    store.m.set(QUICK_MODEL_KEY, JSON.stringify({ tool: 'echo', model: 'e1' }));
    expect(readQuickModel(store)).toEqual({ tool: 'echo', model: 'e1' });
  });

  it('any ready tool but the default keeps the quick mode open', () => {
    expect(quickReady(false, [{ tool: 'echo', ready: true }])).toBe(true);
    expect(quickReady(false, [{ tool: 'claude', ready: true }])).toBe(false);
  });
});

describe('the Super\'s child chips and delegate frames (superHandover)', () => {
  it('a registry tool the list holds is carried; one it does not hold is dropped', () => {
    expect(delegateArgs({ prompt: 'x', tool: 'echo' })).toMatchObject({ ok: true });
    expect((delegateArgs({ prompt: 'x', tool: 'echo' }) as { tool?: string }).tool).toBeUndefined();
    rememberRuntimeTools([...TOOLS, ECHO]);
    expect((delegateArgs({ prompt: 'x', tool: 'echo' }) as { tool?: string }).tool).toBe('echo');
    expect((delegateArgs({ prompt: 'x', tool: 'gemini' }) as { tool?: string }).tool).toBe('gemini');
    expect((delegateArgs({ prompt: 'x', tool: 'claude' }) as { tool?: string }).tool).toBeUndefined();
  });

  it('effort lives in the model id when the tool\'s effort capability is emulated, by the list', () => {
    rememberRuntimeTools([...TOOLS, ECHO]);
    expect(chipFromPickerLabel(undefined, 'gemini-x', 'low', 'gemini')).toEqual({ name: 'gemini-x', level: '' });
    expect(chipFromPickerLabel(undefined, 'echo-1', 'low', 'echo')).toEqual({ name: 'echo-1', level: 'low' });
    expect(modelChip('gemini-pro-agent', 'high', 'antigravity')).toBe('Gemini Pro Agent');
  });
});

describe('a ChatGPT or Google account in the composer chip (optionalTools)', () => {
  const t = (k: string): string => ({ 'settings.antigravityAccounts.thisMachine': 'Bu Mac', 'settings.antigravityAccounts.named': 'Hesap {id}' } as Record<string, string>)[k] ?? k;
  it('names it as before: an email first, then the sign-in kind\'s own words', () => {
    expect(accountChipName('codex', { id: 'a1', isPrimary: true, email: '' }, t, '~/.codex')).toBe('~/.codex');
    expect(accountChipName('codex', { id: 'a1', isPrimary: false, email: '' }, t, '~/.codex')).toBe('a1');
    expect(accountChipName('antigravity', { id: 'acct-0b2a9b0b', isPrimary: false, email: '' }, t, '~/.codex')).toBe('Hesap 9b0b');
    expect(accountChipName('antigravity', { id: 'p', isPrimary: true, email: 'x@example.test' }, t, '~/.codex')).toBe('x@example.test');
    expect(accountChipOrg('antigravity', { planType: 'plus' })).toBe('Google');
    expect(accountChipOrg('codex', { planType: 'plus' })).toBe('ChatGPT Plus');
    expect(accountChipOrg('codex', { planType: '' })).toBe('ChatGPT');
  });
});

describe('the automation dialog\'s Tool select reads tools as data (AutomationDialog)', () => {
  const info = (tool: string, label: string, ready = true): AgentToolInfo => ({ tool, label, ready, installed: true, signedIn: ready, defaultModel: null, models: [] });
  const echo: RuntimeTool = { ...ECHO, capabilities: { ...ECHO.capabilities, automation: { state: 'yes' } } };
  const rows = [info('codex', 'Codex'), info('antigravity', 'Antigravity'), info('echo', 'Echo')];

  it('lists the default tool, then every listed tool whose automation capability runs, by its registry label', () => {
    const opts = automationToolOptions('claude', rows, [...TOOLS, echo]);
    expect(opts.map((o) => [o.value, o.label, o.disabled])).toEqual([
      ['claude', 'Claude', false], ['codex', 'Codex', false], ['antigravity', 'Gemini', false], ['echo', 'Echo', false],
    ]);
  });

  it('a tool whose automation capability says no, or that the list lacks, is not offered; not ready says so, disabled', () => {
    const noAuto: RuntimeTool = { ...echo, capabilities: { automation: { state: 'no', why: 'x' } } };
    expect(automationToolOptions('claude', rows, [...TOOLS, noAuto]).map((o) => o.value)).toEqual(['claude', 'codex', 'antigravity']);
    const signedOut = automationToolOptions('claude', [info('antigravity', 'Antigravity', false)], TOOLS);
    expect(signedOut[1]).toEqual({ value: 'antigravity', label: 'Gemini (sign in first)', disabled: true });
  });

  it('a stored antigravity automation selects the Gemini row; before the list only the default tool and the stored one show', () => {
    const opts = automationToolOptions('antigravity', rows, TOOLS);
    expect(opts.filter((o) => o.value === 'antigravity')).toEqual([{ value: 'antigravity', label: 'Gemini', disabled: false }]);
    expect(automationToolOptions('claude', rows, []).map((o) => o.value)).toEqual(['claude']);
    expect(automationToolOptions('antigravity', rows, []).map((o) => o.value)).toEqual(['claude', 'antigravity']);
  });

  it('Codex still sends its pinned account; every other tool sends none', () => {
    expect(pinsAccount('codex')).toBe(true);
    expect(pinsAccount('antigravity')).toBe(false);
    expect(pinsAccount('claude')).toBe(false);
    const src = read('dashboard/src/components/agents/AutomationDialog.tsx');
    expect(src).toMatch(/account: pinsAccount\(tool\) \? account : '',/);
    expect(src).toMatch(/data-testid="automation-tool"/);
    expect(src).toMatch(/\{pinned && \(/);
  });
});
