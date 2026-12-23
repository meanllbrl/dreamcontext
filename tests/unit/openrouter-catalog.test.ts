/**
 * OpenRouter's list, the search and the connected list (plan openrouter-modeller D3, D4, D11, C1;
 * criterion 1 and 9): "deepseek1214" finds the 14 December DeepSeek first, a model without tools is
 * refused with the reason, `:batch` is hidden, a failed fetch serves the last copy, and a turn's
 * cost is its usage times the connected price.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CATALOG_TTL_MS, catalogCachePath, cleanApiModel, connectModel, connectedModels, connectedPath, disconnectModel, displayName, openRouterEffort, refreshConnectedEfforts,
  openRouterCatalog, openRouterModel, openRouterTurnCost, resolveQuery, searchModels, searchRuns, wordsNameModel,
} from '../../src/lib/openrouter/catalog.js';
import { effortsAnyAccount } from '../../src/lib/model-catalog.js';
import { ownToolHere, ownToolOf } from '../../src/lib/super/model-route.js';

const D1214 = 'deepseek/deepseek-v4.1-flash-1214';

/** OpenRouter's `/models` rows, in its own shape (prices per token as strings). */
const API = [
  { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek: DeepSeek V4.1 Flash', created: 1795000000, context_length: 1048576, pricing: { prompt: '0.00000003', completion: '0.0000005' }, supported_parameters: ['tools', 'temperature'] },
  { id: D1214, name: 'DeepSeek: DeepSeek V4.1 Flash 1214', created: 1797206400, context_length: 1048576, pricing: { prompt: '0.000000034', completion: '0.0000006' }, supported_parameters: ['tools', 'tool_choice'], reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'high' } },
  { id: `${D1214}:tee`, name: 'DeepSeek: DeepSeek V4.1 Flash 1214 (TEE)', created: 1797206401, context_length: 1048576, pricing: { prompt: '0.00000005', completion: '0.0000008' }, supported_parameters: ['tools'] },
  { id: `${D1214}:batch`, name: 'DeepSeek: DeepSeek V4.1 Flash 1214 (batch)', created: 1797206402, context_length: 1048576, pricing: { prompt: '0.00000001', completion: '0.0000003' }, supported_parameters: ['tools'] },
  { id: 'deepseek/deepseek-r9-distill-1214', name: 'DeepSeek: R9 Distill 1214', created: 1797100000, context_length: 65536, pricing: { prompt: '0.0000001', completion: '0.0000002' }, supported_parameters: ['temperature'] },
  { id: 'openai/gpt-oss-120b', name: 'OpenAI: gpt-oss-120b', created: 1790000000, context_length: 131072, pricing: { prompt: '0.0000001', completion: '0.0000005' }, supported_parameters: ['tools'] },
  { id: 'not a model id', name: 'x' },
];

let home: string;
let calls: number;
const okFetch = (async () => { calls++; return new Response(JSON.stringify({ data: API }), { status: 200 }); }) as unknown as typeof fetch;
const downFetch = (async () => { calls++; return new Response('nope', { status: 503 }); }) as unknown as typeof fetch;
const T0 = new Date('2026-12-20T21:00:00Z');

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-or-cat-')); calls = 0; });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('the list and the search (D4)', () => {
  it('cleans OpenRouter rows: display name without the vendor, price per 1M, tools flag; junk dropped', async () => {
    const cat = await openRouterCatalog({ home, fetchImpl: okFetch, now: () => T0 });
    expect(cat.stale).toBe(false);
    expect(cat.models.map((m) => m.id)).not.toContain('not a model id');
    const m = cat.models.find((x) => x.id === D1214)!;
    expect(m).toMatchObject({ name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, tools: true });
    expect(displayName('', 'a/b')).toBe('a/b');
    expect(cleanApiModel({ id: 'a/b', name: 'Vendor: Name', supported_parameters: [] })).toMatchObject({ name: 'Name', tools: false, priceIn: null });
  });

  it('"deepseek1214" finds the 14 December DeepSeek first; :batch hidden; base before :tee', async () => {
    const { models } = await openRouterCatalog({ home, fetchImpl: okFetch, now: () => T0 });
    expect(searchRuns('deepseek1214')).toEqual(['deepseek', '1214']);
    const hits = searchModels(models, 'deepseek1214').map((m) => m.id);
    expect(hits[0]).toBe(D1214);
    expect(hits).not.toContain(`${D1214}:batch`);
    expect(hits.indexOf(`${D1214}:tee`)).toBeGreaterThan(hits.indexOf('deepseek/deepseek-r9-distill-1214'));
    expect(resolveQuery(models, 'deepseek1214').one).toBeNull(); // two base models hold 1214: candidates, not a guess
    expect(resolveQuery(models, 'flash 1214').one?.id).toBe(D1214);
    expect(resolveQuery(models, D1214).one?.id).toBe(D1214);
  });

  it('caches for 6 h; a failed fetch serves the last good copy, marked stale', async () => {
    await openRouterCatalog({ home, fetchImpl: okFetch, now: () => T0 });
    expect(JSON.parse(readFileSync(catalogCachePath(home), 'utf-8')).models.length).toBe(6);
    await openRouterCatalog({ home, fetchImpl: okFetch, now: () => new Date(T0.getTime() + CATALOG_TTL_MS - 1000) });
    expect(calls).toBe(1);
    const late = await openRouterCatalog({ home, fetchImpl: downFetch, now: () => new Date(T0.getTime() + CATALOG_TTL_MS + 1000) });
    expect(calls).toBe(2);
    expect(late.stale).toBe(true);
    expect(late.models.length).toBe(6);
    expect(late.fetchedAt).toBe(T0.toISOString());
  });
});

describe('reasoning levels (OpenRouter\'s own list per model)', () => {
  it('reads each model\'s levels lowest first with its default; none listed = none', () => {
    const levels = (reasoning: unknown) => { const m = cleanApiModel({ id: 'a/b', name: 'x', reasoning })!; return [m.efforts, m.defaultEffort]; };
    expect(levels({ supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'high' })).toEqual([['none', 'low', 'high', 'max'], 'high']);
    expect(levels({ mandatory: false, default_enabled: true })).toEqual([[], null]);
    expect(levels(undefined)).toEqual([[], null]);
    expect(levels({ supported_efforts: ['high; rm', 7, 'low'], default_effort: 'max' })).toEqual([['low'], null]);
    // A model that does not think unless asked starts at none, whatever its default level is.
    expect(levels({ default_enabled: false, supported_efforts: ['high', 'none'], default_effort: 'high' })).toEqual([['none', 'high'], 'none']);
  });

  it('a run takes the asked level when listed, the default when none is asked, else the nearest', () => {
    const m = { efforts: ['none', 'low', 'high', 'max'], defaultEffort: 'high' };
    expect(['max', 'none', '', undefined, 'medium', 'xhigh', 'minimal', 'ultra'].map((e) => openRouterEffort(m, e)))
      .toEqual(['max', 'none', 'high', 'high', 'low', 'high', 'low', 'high']);
    expect(openRouterEffort({ efforts: [], defaultEffort: null }, 'high')).toBe('');
    expect(openRouterEffort({}, 'high')).toBe('high'); // not read yet: his pick goes as it is
  });

  it('fills a model connected before levels were kept, past a fresh cache of the old shape; offline changes nothing', async () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    const old = { id: D1214, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400 };
    writeFileSync(connectedPath(home), JSON.stringify({ version: 1, models: [{ ...old, addedAt: 'x' }] }));
    writeFileSync(catalogCachePath(home), JSON.stringify({ version: 1, fetchedAt: T0.toISOString(), models: [{ ...old, tools: true }] }));
    expect(openRouterModel(D1214, home)!.efforts).toBeUndefined();
    await refreshConnectedEfforts({ home, fetchImpl: downFetch, now: () => T0 });
    expect(openRouterModel(D1214, home)!.efforts).toBeUndefined();
    await refreshConnectedEfforts({ home, fetchImpl: okFetch, now: () => T0 }); // asked again within the minute: no call
    expect(calls).toBe(1);
    await refreshConnectedEfforts({ home, fetchImpl: okFetch, now: () => new Date(T0.getTime() + 61_000) });
    expect(openRouterModel(D1214, home)).toMatchObject({ efforts: ['none', 'low', 'high', 'max'], defaultEffort: 'high', addedAt: 'x', priceOut: 0.6 });
    // The chat's effort gate reads the same row, so `none` reaches the run, on Codex only.
    expect(effortsAnyAccount('codex', D1214, home)).toEqual(['none', 'low', 'high', 'max']);
    expect(effortsAnyAccount('claude', D1214, home)).toEqual([]);
  });
});

describe('the connected list (D3, C1)', () => {
  it('connects a model with tools; refuses one without tools or not on OpenRouter, with the reason', async () => {
    const r = await connectModel(D1214, { home, fetchImpl: okFetch, now: () => T0 });
    expect(r).toMatchObject({ ok: true, already: false, model: { id: D1214, name: 'DeepSeek V4.1 Flash 1214', priceIn: 0.034 } });
    expect((await connectModel(D1214, { home, fetchImpl: okFetch, now: () => T0 }))).toMatchObject({ ok: true, already: true });
    expect(await connectModel('deepseek/deepseek-r9-distill-1214', { home, fetchImpl: okFetch, now: () => T0 }))
      .toEqual({ ok: false, code: 'no_tools', message: 'R9 Distill 1214 cannot use tools, so it cannot run an agent.' });
    expect(await connectModel('nobody/nothing', { home, fetchImpl: okFetch, now: () => T0 })).toMatchObject({ ok: false, code: 'not_found' });
    expect(connectedModels(home).map((m) => m.id)).toEqual([D1214]);
    expect(openRouterModel(D1214, home)?.name).toBe('DeepSeek V4.1 Flash 1214');
    expect(openRouterModel('opus', home)).toBeNull();
  });

  it('with no list at all, connect says the list could not be read', async () => {
    expect(await connectModel(D1214, { home, fetchImpl: downFetch, now: () => T0 })).toMatchObject({ ok: false, code: 'catalog_unavailable' });
  });

  it('disconnects; an unreadable or symlinked list reads as none and never throws', async () => {
    await connectModel(D1214, { home, fetchImpl: okFetch, now: () => T0 });
    expect(disconnectModel(D1214, home)).toBe(true);
    expect(disconnectModel(D1214, home)).toBe(false);
    expect(openRouterModel(D1214, home)).toBeNull();
    writeFileSync(connectedPath(home), '{not json');
    expect(connectedModels(home)).toEqual([]);
    rmSync(connectedPath(home));
    const elsewhere = join(home, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ models: [{ id: D1214, name: 'x' }] }));
    symlinkSync(elsewhere, connectedPath(home));
    expect(openRouterModel(D1214, home)).toBeNull();
  });

  it('D8: his words name a connected model by id, name or a search that resolves to it', async () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    await connectModel(D1214, { home, fetchImpl: okFetch, now: () => T0 });
    expect(wordsNameModel(`bunu ${D1214} ile yap`, D1214, home)).toBe(true);
    expect(wordsNameModel('DeepSeek V4.1 Flash 1214 yapsın', D1214, home)).toBe(true);
    expect(wordsNameModel('deepseek1214 ile dene', D1214, home)).toBe(true);
    expect(wordsNameModel('bunu düzelt', D1214, home)).toBe(false);
    // His Turkish, one DeepSeek connected (r2/r3 edge-cases-2): apostrophe or not, its product name
    // without the date, two words of its name side by side.
    for (const w of ["DeepSeek Flash'la yap", 'deepseek flash ile yap', "bunu deepseek1214'e ver", 'DeepSeek V4.1 Flash ile yap',
      'deepseek flashla yap', 'deepseek v4.1 olsun']) {
      expect(wordsNameModel(w, D1214, home), w).toBe(true);
    }
    // One word alone never opens a paid model, even with one DeepSeek connected (lot3jr).
    for (const w of ["DeepSeek'le yap", 'deepseek ile yap', 'deepseekle yap', 'DeepSeek, lütfen.', 'deepseek']) {
      expect(wordsNameModel(w, D1214, home), w).toBe(false);
    }
    // A number, a date, a time, a piece of a word, another vendor's word never names it (r1-r2 edge-cases-1).
    for (const w of ['fix the code please', 'toplantı 14.12 tarihinde', 'saat 12:14', 'saat 21:14', 'v4.1 sürümü', 'deep work', 'seek it', '1214', '21.12', '14:12', '....', '👍👍', 'gemini flash ile yap', 'flash1214', 'google takvimime toplantıyı ekle', 'run that command again', 'v4 1 sürümü', 'flash ile yap', 'v4.1 flash']) {
      expect(wordsNameModel(w, D1214, home), w).toBe(false);
    }
    expect(wordsNameModel('deepseek1214 ile dene', 'openai/gpt-oss-120b', home)).toBe(false); // not connected
  });
});

describe('D8 naming across vendors (review r3 edge-cases)', () => {
  const connect = (models: Array<{ id: string; name: string }>) => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(connectedPath(home), JSON.stringify({ models: models.map((m) => ({ ...m, priceIn: null, priceOut: null, tools: true })) }));
  };

  it('no vendor word alone names its model; two of its name words in order do', () => {
    connect([
      { id: 'qwen/qwen3-coder', name: 'Qwen3 Coder' },
      { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      { id: 'cohere/command-a', name: 'Command A' },
      { id: 'openai/gpt-oss-120b', name: 'gpt-oss-120b' },
      { id: 'meta-llama/llama-4-maverick', name: 'Llama 4 Maverick' },
    ]);
    for (const w of ['qwen coder ile yap', 'qwen3 coder']) expect(wordsNameModel(w, 'qwen/qwen3-coder', home), w).toBe(true);
    for (const w of ["Qwen'le yap", 'qwenle yap', 'qwen']) expect(wordsNameModel(w, 'qwen/qwen3-coder', home), w).toBe(false);
    // Gemini's own tool not on this Mac: its OpenRouter copy is named like any other.
    expect(wordsNameModel('gemini 2.5 flash ile yap', 'google/gemini-2.5-flash', home, () => false)).toBe(true);
    expect(wordsNameModel('Llama 4 Maverick yapsın', 'meta-llama/llama-4-maverick', home)).toBe(true);
    expect(wordsNameModel('google takvimime toplantıyı ekle', 'google/gemini-2.5-flash', home)).toBe(false);
    expect(wordsNameModel('gemini ile yap', 'google/gemini-2.5-flash', home, () => false)).toBe(false);
    expect(wordsNameModel('run that command again', 'cohere/command-a', home)).toBe(false);
    expect(wordsNameModel('openai hesabım doldu', 'openai/gpt-oss-120b', home)).toBe(false);
    expect(wordsNameModel('meta açıklamasını düzelt', 'meta-llama/llama-4-maverick', home)).toBe(false);
    expect(wordsNameModel('llama ile yap', 'meta-llama/llama-4-maverick', home)).toBe(false);
  });

  it('two models of one brand: the brand alone names neither; the words that are more of one name pick it', () => {
    connect([
      { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
      { id: D1214, name: 'DeepSeek V4.1 Flash 1214' },
      { id: 'deepseek/deepseek-r9-distill', name: 'R9 Distill' },
    ]);
    expect(wordsNameModel('deepseek ile yap', D1214, home)).toBe(false);
    expect(wordsNameModel('deepseek flash ile yap', D1214, home)).toBe(false);
    expect(wordsNameModel('deepseek flash ile yap', 'deepseek/deepseek-v4.1-flash', home)).toBe(false);
    expect(wordsNameModel('deepseek flash 1214 ile yap', D1214, home)).toBe(true);
    expect(wordsNameModel("deepseek1214'le yap", D1214, home)).toBe(true);
    expect(wordsNameModel('deepseek r9 ile yap', 'deepseek/deepseek-r9-distill', home)).toBe(true);
    expect(wordsNameModel('deepseek r9 ile yap', D1214, home)).toBe(false);
    // His whole name for one is not also the shorter name it holds.
    expect(wordsNameModel('DeepSeek V4.1 Flash 1214 ile yap', D1214, home)).toBe(true);
    expect(wordsNameModel('DeepSeek V4.1 Flash 1214 ile yap', 'deepseek/deepseek-v4.1-flash', home)).toBe(false);
    expect(wordsNameModel('DeepSeek V4.1 Flash ile yap', 'deepseek/deepseek-v4.1-flash', home)).toBe(true);
  });
});

describe('D8: a family whose own tool is on this Mac (owner decision lot3jr)', () => {
  const connect = (models: Array<{ id: string; name: string }>) => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(connectedPath(home), JSON.stringify({ models: models.map((m) => ({ ...m, priceIn: null, priceOut: null, tools: true })) }));
  };
  const GEM = 'google/gemini-2.5-flash';
  const SON = 'anthropic/claude-sonnet-4.5';
  const GPT = 'openai/gpt-5.1';

  it('the own tool wins every talk of the family; only the full OpenRouter id opens the copy', () => {
    connect([{ id: GEM, name: 'Google: Gemini 2.5 Flash' }, { id: SON, name: 'Anthropic: Claude Sonnet 4.5' }, { id: GPT, name: 'OpenAI: GPT-5.1' }]);
    const here = (id: string) => ownToolOf(id) !== null;
    for (const w of ['google gemini ile yap', 'gemini 2.5 flash ile yap', 'Google: Gemini 2.5 Flash yapsın', 'gemini2.5 ile']) {
      expect(wordsNameModel(w, GEM, home, here), w).toBe(false);
    }
    for (const w of ['claude sonnet ile yap', 'Claude Sonnet 4.5 yapsın', 'Anthropic: Claude Sonnet 4.5', 'claude-sonnet-4.5 ile yap']) {
      expect(wordsNameModel(w, SON, home, here), w).toBe(false);
    }
    expect(wordsNameModel('OpenAI: GPT-5.1 ile yap', GPT, home, here)).toBe(false);
    expect(wordsNameModel(`bunu ${GEM} ile yap`, GEM, home, here)).toBe(true);
    expect(wordsNameModel(`${SON}'la yap`, SON, home, here)).toBe(true);
    expect(wordsNameModel(`${GPT} ile`, GPT, home, here)).toBe(true);
  });

  it('only the families with an own tool: gemma, gpt-oss and other vendors keep the naming rule', () => {
    expect(ownToolOf(GEM)).toBe('antigravity');
    expect(ownToolOf(SON)).toBe('claude');
    expect(ownToolOf(GPT)).toBe('codex');
    expect(ownToolOf('google/gemma-3-27b')).toBeNull();
    expect(ownToolOf('openai/gpt-oss-120b')).toBeNull();
    expect(ownToolOf(D1214)).toBeNull();
    // Installed decides, so a missing Gemini leaves its OpenRouter copy nameable like any other.
    expect(ownToolHere(GEM, (t) => t !== 'antigravity')).toBe(false);
    expect(ownToolHere(GEM, () => true)).toBe(true);
    expect(ownToolHere(D1214, () => true)).toBe(false);
  });
});

describe('cost (D11, criterion 9)', () => {
  it('a turn costs its usage times the connected price; cached input at the input price; unknown → null', async () => {
    await connectModel(D1214, { home, fetchImpl: okFetch, now: () => T0 });
    // 20,000 input (6,000 of them cached) and 1,000 output at $0.034 / $0.60 per 1M.
    expect(openRouterTurnCost(D1214, { input: 20_000, cached: 6_000, output: 1_000 }, home)).toBeCloseTo((20_000 * 0.034 + 1_000 * 0.6) / 1e6, 12);
    expect(openRouterTurnCost('openai/gpt-oss-120b', { input: 1, output: 1 }, home)).toBeNull();
  });
});
