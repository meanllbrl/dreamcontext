/**
 * W2 of model-listesi-abonelik: every reader of a model list reads the one catalog. The effort
 * gate lets a level the tool lists for the model through (D10), `super delegate --model` is
 * checked against every signed-in account (D6, C2), the Super's block says when the list was
 * named and what another account adds (C5), Settings > Models gets no personal data (G5), and
 * sleep accepts an id a Claude account offers. Fake adapters stand in for the tools; HOME is a
 * scratch folder, so the readers that take no `home` read it too.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetCatalog, modelRefusal, refreshModels, setCatalogAdaptersForTests, type CatalogModel, type ProbeResult, type ToolAdapter,
} from '../../src/lib/model-catalog.js';
import { sanitizeEffort } from '../../src/server/routes/agent-spawn-shared.js';
import { catalogNote, renderToolsBlock } from '../../src/lib/super/tools-block.js';
import { modelCatalogView } from '../../src/server/routes/agent-tools.js';
import { isKnownSleepModel } from '../../src/lib/sleep-settings.js';
import { agentModelChoices } from '../../src/lib/agents/model-choices.js';
import { renderEntry } from '../../src/cli/commands/models.js';
import type { ToolInfo } from '../../src/lib/t3-bridge/registry.js';

const row = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({ id, label: id, resolvedId: null, efforts: [], defaultEffort: null, isDefault: false, legacy: false, ...extra });

let home: string;
let savedHome: string | undefined;
const answers: Record<string, ProbeResult> = {};

function adapter(tool: 'claude' | 'codex', floorRows: CatalogModel[]): ToolAdapter {
  return {
    accounts: () => [{ id: `${tool}-a`, signedIn: true, start: true }, { id: `${tool}-b`, signedIn: true, start: false }],
    probe: async (id) => answers[id] ?? { ok: false, error: 'exit' },
    floor: (id) => ({ tool, accountId: id, checkedAt: null, source: 'build', toolVersion: null, subscription: null, models: floorRows }),
    ttlMs: 60 * 60 * 1000,
  };
}

const CLAUDE_GOOD: ProbeResult = { ok: true, toolVersion: '2.1.332', subscription: 'Claude Team', models: [
  row('opus', { label: 'Opus 5.6', resolvedId: 'claude-opus-5-6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], isDefault: true }),
  row('sonnet', { label: 'Sonnet 5.5', resolvedId: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] }),
  row('claude-opus-4-6', { label: 'Opus 4.6', legacy: true, efforts: ['low', 'medium', 'high', 'max'] }),
] };
const CODEX_GOOD: ProbeResult = { ok: true, toolVersion: null, subscription: null, models: [
  row('gpt-6', { label: 'GPT-6', efforts: ['low', 'medium', 'high', 'ultra'], isDefault: true }),
] };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-catalog-wiring-'));
  savedHome = process.env.HOME;
  process.env.HOME = home;
  _resetCatalog();
  for (const k of Object.keys(answers)) delete answers[k];
  setCatalogAdaptersForTests({
    claude: adapter('claude', [row('opus', { label: 'Opus 5.5', resolvedId: 'claude-opus-5-5' })]),
    codex: adapter('codex', [row('gpt-5.5', { isDefault: true })]),
  });
});
afterEach(() => {
  _resetCatalog();
  setCatalogAdaptersForTests(null);
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe('D10: the effort gate', () => {
  it('a level the tool lists for that model passes; the documented set always does', async () => {
    expect(sanitizeEffort('ultra', { tool: 'codex', model: 'gpt-6' })).toBe('');
    answers['codex-a'] = CODEX_GOOD;
    await refreshModels('codex', 'codex-a', { home });
    expect(sanitizeEffort('ultra', { tool: 'codex', model: 'gpt-6' })).toBe('ultra');
    expect(sanitizeEffort('ultra', { tool: 'codex', model: 'gpt-5.5' })).toBe('');
    expect(sanitizeEffort('ultra')).toBe('');
    // A saved xhigh on a model that does not list it still passes (the menu just hides it).
    expect(sanitizeEffort('xhigh', { tool: 'codex', model: 'gpt-6' })).toBe('xhigh');
  });

  it('a listed level that is not one plain word falls back', async () => {
    answers['codex-a'] = { ...CODEX_GOOD, models: [row('gpt-6', { efforts: ['ultra'] })] } as ProbeResult;
    await refreshModels('codex', 'codex-a', { home });
    for (const bad of ['ULTRA', 'ultra;rm', 'ul tra', 'x'.repeat(17)]) expect(sanitizeEffort(bad, { tool: 'codex', model: 'gpt-6' })).toBe('');
  });
});

describe('D6 + C2: the model check every validator runs', () => {
  it('with no good answer yet only the shape check runs', () => {
    expect(modelRefusal('claude', 'claude-kestrel-9')).toBeNull();
  });

  it('accepts an alias, its resolved id and default; refuses one no account offers, naming the offered ids', async () => {
    answers['claude-a'] = CLAUDE_GOOD;
    await refreshModels('claude', 'claude-a', { home });
    expect(modelRefusal('claude', 'opus')).toBeNull();
    expect(modelRefusal('claude', 'claude-opus-5-6')).toBeNull();
    expect(modelRefusal('claude', 'claude-opus-5-6[1m]')).toBeNull();
    expect(modelRefusal('claude', 'default')).toBeNull();
    const why = modelRefusal('claude', 'fable');
    expect(why).toMatch(/no signed-in claude account offers "fable"; offered: opus, sonnet, claude-opus-4-6/);
    expect(why).toContain('dreamcontext models --tool claude');
  });

  it('another account offering it is enough', async () => {
    answers['claude-a'] = CLAUDE_GOOD;
    answers['claude-b'] = { ...CLAUDE_GOOD, models: [...(CLAUDE_GOOD as { models: CatalogModel[] }).models, row('fable', { label: 'Fable 5.2', resolvedId: 'claude-fable-5-2' })] } as ProbeResult;
    await refreshModels('claude', 'claude-a', { home });
    await refreshModels('claude', 'claude-b', { home });
    expect(modelRefusal('claude', 'fable')).toBeNull();
    expect(agentModelChoices(home).models).toEqual(expect.arrayContaining(['opus', 'claude-opus-5-6', 'fable', 'claude-fable-5-2']));
  });
});

describe('C5: the Super\'s tools block', () => {
  const claude: ToolInfo = { tool: 'claude', label: 'Claude', installed: true, signedIn: true, nodeOk: true, ready: true, defaultModel: null, models: [] };
  const codex: ToolInfo = { tool: 'codex', label: 'Codex', installed: true, signedIn: true, nodeOk: true, ready: true, defaultModel: 'gpt-6', models: [{ id: 'gpt-6', label: 'GPT-6', efforts: ['low', 'ultra'], defaultEffort: null }] };

  it('says when the list was named, or that it is the offline list, and what another account adds', () => {
    const at = new Date(2026, 10, 29, 14, 5).getTime();
    const b = renderToolsBlock([claude, codex], [{ id: 'opus', label: 'Opus 5.6' }], {
      claude: { asOf: at, also: [{ n: 2, ids: ['fable'] }] },
      codex: { asOf: null, also: [] },
    });
    expect(b).toMatch(/`claude`[^\n]*Models \(as of 14:05\): opus; Account 2 also: fable\. no --model/);
    expect(b).toMatch(/`codex`[^\n]*Models \(offline list\): gpt-6 \(default\); no --model/);
    expect(b).not.toContain('Opus 5.6');
  });

  it('reads the catalog: the start account\'s time and the other account\'s extra ids', async () => {
    answers['claude-a'] = CLAUDE_GOOD;
    answers['claude-b'] = { ...CLAUDE_GOOD, models: [row('fable', { label: 'Fable 5.2' })] } as ProbeResult;
    await refreshModels('claude', 'claude-a', { home });
    await refreshModels('claude', 'claude-b', { home });
    const note = catalogNote(home);
    expect(note.claude?.asOf).toEqual(expect.any(Number));
    expect(note.claude?.also).toEqual([{ n: 2, ids: ['fable'] }]);
    expect(note.codex).toEqual({ asOf: null, also: [] });
  });
});

describe('Settings > Models and the CLI', () => {
  it('serves each account\'s rows, a boolean error and no personal data', async () => {
    answers['claude-a'] = CLAUDE_GOOD;
    await refreshModels('claude', 'claude-a', { home });
    await refreshModels('claude', 'claude-b', { home });
    const view = modelCatalogView();
    const [a, b] = view.tools.claude;
    expect(a).toMatchObject({ accountId: 'claude-a', source: 'tool', subscription: 'Claude Team', lastError: false });
    expect(a!.models[0]).toEqual({ id: 'opus', label: 'Opus 5.6', legacy: false, isDefault: true });
    expect(b).toMatchObject({ accountId: 'claude-b', source: 'build', asOf: null, lastError: true });
    expect(JSON.stringify(view)).not.toMatch(/@|email|organization/i);
  });

  it('the CLI prints source, time, efforts and marks', async () => {
    answers['claude-a'] = CLAUDE_GOOD;
    const e = await refreshModels('claude', 'claude-a', { home });
    const text = renderEntry(e);
    expect(text.split('\n')[0]).toMatch(/^claude · claude-a · from claude, \d\d:\d\d · Claude Team$/);
    expect(text).toContain('opus  Opus 5.6 [low|medium|high|xhigh|max]  (default, = claude-opus-5-6)');
    expect(text).toContain('claude-opus-4-6  Opus 4.6 [low|medium|high|max]  (legacy)');
  });
});

describe('sleep accepts what a Claude account offers (C2, at save time)', () => {
  it('an id only the catalog knows passes once a Claude account lists it', async () => {
    expect(isKnownSleepModel('claude-opus-5-6')).toBe(false);
    answers['claude-a'] = CLAUDE_GOOD;
    await refreshModels('claude', 'claude-a', { home });
    expect(isKnownSleepModel('claude-opus-5-6')).toBe(true);
    expect(isKnownSleepModel('opus')).toBe(true);
    expect(isKnownSleepModel('claude-kestrel-9')).toBe(false);
  });
});

describe('a list the tool itself has moved past is re-asked at once, not after the TTL', () => {
  function counting(known: () => string[], version: () => string | null) {
    const n = { probes: 0 };
    setCatalogAdaptersForTests({
      codex: {
        ...adapter('codex', []),
        probe: async (id) => { n.probes++; return answers[id] ?? { ok: false, error: 'exit' }; },
        toolKnows: () => known(),
        toolVersion: () => version(),
      },
    });
    return n;
  }

  it('Codex naming a model the answer lacks re-asks at once, and only once for that change', async () => {
    let known = ['gpt-6'];
    const n = counting(() => known, () => '0.177.4');
    answers['codex-a'] = { ...CODEX_GOOD, toolVersion: '0.177.4' };
    await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(1);
    await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(1); // the same list: the TTL holds
    known = ['gpt-6.3-astra', 'gpt-6'];
    const e = await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(2); // asked at once, no waiting
    // The probe still does not carry it (an older Codex): not asked again for the same change.
    expect(e.models.map((m) => m.id)).not.toContain('gpt-6.3-astra');
    await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(2);
  });

  it('an updated Codex binary re-asks at once', async () => {
    let version = '0.164.0';
    const n = counting(() => [], () => version);
    answers['codex-a'] = { ...CODEX_GOOD, toolVersion: '0.164.0' };
    await refreshModels('codex', 'codex-a', { home });
    await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(1);
    version = '0.177.4';
    answers['codex-a'] = { ...CODEX_GOOD, toolVersion: '0.177.4', models: [row('gpt-6.3-astra', { isDefault: true }), row('gpt-6')] };
    const e = await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(2);
    expect(e.models.map((m) => m.id)).toContain('gpt-6.3-astra');
    await refreshModels('codex', 'codex-a', { home });
    expect(n.probes).toBe(2); // the new answer carries the new version: nothing left to ask
  });
});
