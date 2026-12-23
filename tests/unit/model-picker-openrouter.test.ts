/**
 * The model picker's OpenRouter rail (plan openrouter-modeller D6, approved drawing
 * picker-draft-a.html): built after Codex from the codex row's `providers.openrouter`, a chat on an
 * OpenRouter id sits in it, its four states (connected, connect search entry, no key, needs the
 * helper), and the names a Codex run on an OpenRouter model gets elsewhere (D7).
 */
import { describe, expect, it } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { QueryClient, QueryClientProvider } from '../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js';
import { I18nProvider } from '../../dashboard/src/context/I18nContext';
import { ModelPicker, type ModelPickerProps } from '../../dashboard/src/components/sleepy/chat/model-picker/ModelPicker';
import { openRouterRowLine } from '../../dashboard/src/components/sleepy/chat/model-picker/OpenRouterConnect';
import {
  blockerFix, claudeState, codexState, openRouterState, withOpenRouter, type PickerToolState,
} from '../../dashboard/src/components/sleepy/chat/model-picker/pickerModel';
import type { ModelConfig } from '../../dashboard/src/lib/agentComposer';
import {
  OPENROUTER_RAIL, isOpenRouterModel, openRouterEffort, railOf, toolLabel, wireToolOfRail,
  type OpenRouterProvider, type RuntimeTool,
} from '../../dashboard/src/lib/runtimeTools';

const OR_ID = 'deepseek/deepseek-v4.1-flash-1214';
const CONFIG = {
  models: [{ id: 'opus', label: 'Opus' }],
  efforts: ['low', 'high'],
  defaultModel: 'opus',
  defaultEffort: 'high',
} as unknown as ModelConfig;

const provider = (over: Partial<OpenRouterProvider> = {}): OpenRouterProvider => ({
  ready: true,
  blocker: '',
  models: [{ id: OR_ID, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1_000_000, priceIn: 0.03, priceOut: 0.6, created: null }],
  ...over,
});

const runtime = (p: OpenRouterProvider | null): RuntimeTool[] => [{
  id: 'codex', label: 'Codex', vendor: 'OpenAI', wire: 'codex', ready: true, blocker: '', default: false,
  capabilities: {}, accounts: [], models: [],
  ...(p ? { providers: { openrouter: p } } : {}),
} as unknown as RuntimeTool];

const codex = codexState({
  tool: 'codex', label: 'Codex', ready: true, installed: true, signedIn: true, nodeOk: true,
  models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', efforts: ['low', 'high'] }],
});

const tools = (p: OpenRouterProvider = provider()): PickerToolState[] => [claudeState(CONFIG), codex, openRouterState(p)];

const base: ModelPickerProps = {
  tools: tools(), currentTool: 'codex', model: OR_ID, effort: '',
  onModelChange: () => {}, onEffortChange: () => {}, onCrossTool: () => {},
  accounts: [{ id: 'a', email: 'ada@example.com', state: 'ok', sessionPercent: 10 } as never],
  activeAccountId: 'a', onOpenSettings: () => {}, close: () => {},
};
const html = (over: Partial<ModelPickerProps> = {}): string => renderToStaticMarkup(
  createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(I18nProvider, null, createElement(ModelPicker, { ...base, ...over }))),
);

describe('OpenRouter rail: data', () => {
  it('sits right after Codex, built from the codex row; absent on an older server', () => {
    const states = [claudeState(CONFIG), codex];
    expect(withOpenRouter(states, runtime(provider())).map((s) => s.tool)).toEqual(['claude', 'codex', OPENROUTER_RAIL]);
    expect(withOpenRouter(states, runtime(null)).map((s) => s.tool)).toEqual(['claude', 'codex']);
    // Never added twice.
    const once = withOpenRouter(states, runtime(provider()));
    expect(withOpenRouter(once, runtime(provider()))).toBe(once);
  });

  it('lists connected models by name, no legacy, no level for a model that has none', () => {
    const s = openRouterState(provider());
    expect(s.current.map((m) => [m.id, m.label])).toEqual([[OR_ID, 'DeepSeek V4.1 Flash 1214']]);
    expect(s.efforts).toEqual([]);
    expect(s.legacy).toEqual([]);
  });

  it('a Codex chat on an OpenRouter id is in the OpenRouter rail; picks there run on Codex', () => {
    expect(railOf('codex', OR_ID)).toBe(OPENROUTER_RAIL);
    expect(railOf('codex', 'gpt-6.1-sol')).toBe('codex');
    expect(railOf('', OR_ID)).toBe('');
    expect(wireToolOfRail(OPENROUTER_RAIL)).toBe('codex');
    expect(wireToolOfRail('codex')).toBe('codex');
    expect(isOpenRouterModel(`${OR_ID}:tee`)).toBe(true);
    expect(isOpenRouterModel('gpt-6.1-sol')).toBe(false);
    expect(isOpenRouterModel('a/../b')).toBe(false);
  });

  it('a Codex run on an OpenRouter model is named OpenRouter, never Codex (D7)', () => {
    const rt = runtime(provider());
    expect(toolLabel('codex', rt, OR_ID)).toBe('OpenRouter');
    expect(toolLabel('codex', rt, 'gpt-6.1-sol')).toBe('Codex');
    expect(toolLabel('codex', rt)).toBe('Codex');
  });

  it('needs-codex is fixed by the helper install', () => {
    expect(blockerFix('needs-codex', OPENROUTER_RAIL)).toBe('codex-install');
    expect(blockerFix('no-key', OPENROUTER_RAIL)).toBeNull();
  });

  it('a search row tells two versions apart by date, context and price', () => {
    const created = Date.UTC(2026, 11, 14, 12) / 1000;
    expect(openRouterRowLine({ created, contextLength: 1_000_000, priceIn: 0.03, priceOut: 0.6 }))
      .toBe('Dec 14 · 1M context · $0.03 in · $0.60 out per 1M tokens');
    expect(openRouterRowLine({ created: null, contextLength: 131_072, priceIn: 0, priceOut: 0 })).toBe('131K context · Free');
  });
});

describe('OpenRouter effort', () => {
  const thinking = provider({ models: [{ ...provider().models[0]!, efforts: ['none', 'low', 'high', 'max'], defaultEffort: 'high' }] });

  it('the picker offers the model\'s own levels on its rail, beside the key line', () => {
    const out = html({ tools: tools(thinking), effort: 'max' });
    expect(out).toContain('<span class="mp-chip-label">Effort</span> Max');
    expect(out).toContain('Pay per use on your key');
    // A setting with its own levels (Sleep) sends this model none: none is offered.
    expect(html({ tools: tools(thinking), target: { efforts: ['low', 'high'] } })).not.toContain('>Effort<');
    expect(html({ tools: tools(provider({ models: [{ ...provider().models[0]!, efforts: [], defaultEffort: null }] })) })).not.toContain('>Effort<');
  });

  it('the chip names the level that runs: the pick, else the model\'s default, never Codex\'s; none for a model without', () => {
    const rt = runtime(thinking);
    expect(['', 'max', 'medium'].map((e) => openRouterEffort(OR_ID, e, rt))).toEqual(['high', 'max', 'low']);
    const bare = runtime(provider({ models: [{ ...provider().models[0]!, efforts: [], defaultEffort: null }] }));
    expect(openRouterEffort(OR_ID, 'high', bare)).toBe('');
  });
});

describe('OpenRouter rail: the picker', () => {
  it('an OpenRouter chat opens on its rail with its model checked, Connect a model, the key line, no effort or account chip', () => {
    const out = html();
    expect(out).toMatch(/class="mp-tool is-on is-current"[^>]*data-tool="openrouter"/);
    expect(out).toContain('DeepSeek V4.1 Flash 1214');
    expect(out).toMatch(/mp-row is-active/);
    expect(out).toContain('data-testid="openrouter-add"');
    expect(out).toContain('Pay per use on your OpenRouter key');
    expect(out).toContain('Key ›');
    expect(out).not.toContain('model-picker-account-chip');
    expect(out).not.toContain('>Effort<');
  });

  it('a Codex chat stays on the Codex rail (OpenRouter is another rail: a new chat)', () => {
    const out = html({ model: 'gpt-6.1-sol' });
    expect(out).toMatch(/class="mp-tool is-on is-current"[^>]*data-tool="codex"/);
    expect(out).toContain('model-picker-account-chip');
  });

  it('no key: the inline key field, no Connect a model', () => {
    const out = html({ tools: tools(provider({ ready: false, blocker: 'no-key', models: [] })) });
    expect(out).toContain('data-testid="openrouter-key"');
    expect(out).toContain('OpenRouter needs your key to run its models');
    expect(out).toContain('Kept on this Mac only.');
    expect(out).not.toContain('data-testid="openrouter-add"');
  });

  it('needs the helper: one install line that never names Codex', () => {
    const out = html({ tools: tools(provider({ ready: false, blocker: 'needs-codex', models: [] })) });
    const note = /data-testid="model-picker-signin">([\s\S]*?)<\/p>/.exec(out)?.[1] ?? '';
    expect(note.split('<')[0]).toBe('OpenRouter models need a one-time helper install · ');
    // its fix is the install button, and nothing in the line names the engine
    expect(note).toContain('data-testid="codex-fix"');
    expect(note.replace(/data-testid="[^"]*"/g, '')).not.toMatch(/codex/i);
    expect(out).not.toContain('data-testid="openrouter-add"');
  });

  it('a job that cannot run on OpenRouter shows the rail passive with why', () => {
    const why = 'The Super Agent runs on Claude, Codex or Gemini models, not OpenRouter ones.';
    const out = html({ currentTool: 'claude', model: 'opus', target: { lockedTools: { [OPENROUTER_RAIL]: why } } });
    expect(out).toContain(`aria-label="OpenRouter (${why})"`);
  });
});
