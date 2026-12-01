/**
 * The model catalog (model-listesi-abonelik plan, C1-C3, D4-D7, G4, G6): one file keyed
 * tool -> account, written only from a good answer; a failure (timeout, capacity, signed out, a
 * bad or empty answer) changes nothing but `lastError`. Fake adapters stand in for the tools.
 */
import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetCatalog, catalogPath, cleanModels, effortsFor, findModel, matchesRow, modelsFor, offeredByAny, refreshModels,
  RETRY_MS, setCatalogAdaptersForTests, type CatalogModel, type ProbeResult, type ToolAdapter,
} from '../../src/lib/model-catalog.js';

const row = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({ id, label: id, resolvedId: null, efforts: [], defaultEffort: null, isDefault: false, legacy: false, ...extra });

let home: string;
let answers: ProbeResult[];
let probes: string[];

function claudeAdapter(): ToolAdapter {
  return {
    accounts: () => [{ id: 'acct-a', signedIn: true, start: true }, { id: 'acct-b', signedIn: true, start: false }],
    probe: async (id) => { probes.push(id); return answers.shift() ?? { ok: false, error: 'exit' }; },
    floor: (id) => ({ tool: 'claude', accountId: id, checkedAt: null, source: 'build', toolVersion: null, subscription: null, models: [row('opus', { resolvedId: 'claude-opus-5-5' })] }),
    ttlMs: 60 * 60 * 1000,
  };
}

const GOOD: ProbeResult = { ok: true, toolVersion: '2.1.332', subscription: 'Claude Max', models: [
  row('opus', { label: 'Opus 5.6', resolvedId: 'claude-opus-5-6', efforts: ['low', 'high', 'xhigh'], isDefault: true }),
  row('claude-opus-4-6', { label: 'Opus 4.6', legacy: true, efforts: ['low', 'high', 'max'] }),
  row('claude-haiku-4-5-20251001', { label: 'Haiku 4.5', legacy: true }),
] };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-catalog-test-'));
  _resetCatalog();
  answers = [];
  probes = [];
  setCatalogAdaptersForTests({ claude: claudeAdapter() });
});
afterEach(() => { _resetCatalog(); rmSync(home, { recursive: true, force: true }); });

describe('reads', () => {
  it('D7: with no answer yet the floor is served, labelled build', () => {
    const e = modelsFor('claude', null, home);
    expect(e).toMatchObject({ accountId: 'acct-a', source: 'build', checkedAt: null });
    expect(e.models.map((m) => m.id)).toEqual(['opus']);
    expect(offeredByAny('claude', 'anything', home)).toBeNull();
  });

  it('a good answer is the list for that account only; the other account keeps its floor', async () => {
    answers = [GOOD];
    const e = await refreshModels('claude', 'acct-a', { home });
    expect(e).toMatchObject({ source: 'tool', toolVersion: '2.1.332', subscription: 'Claude Max', lastError: null });
    expect(e.models.map((m) => m.label)).toEqual(['Opus 5.6', 'Opus 4.6', 'Haiku 4.5']);
    expect(modelsFor('claude', 'acct-b', home).source).toBe('build');
  });

  it('C2: a saved exact id matches the alias row that resolves to it; a dated id matches its canonical form', async () => {
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home });
    expect(findModel('claude', 'claude-opus-5-6', 'acct-a', home)?.id).toBe('opus');
    expect(findModel('claude', 'claude-haiku-4-5', 'acct-a', home)?.id).toBe('claude-haiku-4-5-20251001');
    expect(matchesRow('claude-opus-5-6[1m]', { id: 'opus', resolvedId: 'claude-opus-5-6' })).toBe(true);
    expect(offeredByAny('claude', 'claude-opus-5-6', home)).toBe(true);
    expect(offeredByAny('claude', 'fable', home)).toBe(false);
    expect(effortsFor('claude', 'claude-opus-4-6', 'acct-a', home)).toEqual(['low', 'high', 'max']);
  });
});

describe('C3: a failed probe changes nothing but lastError', () => {
  for (const kind of ['timeout', 'capacity', 'signed-out', 'exit', 'bad-answer'] as const) {
    it(`${kind}`, async () => {
      answers = [GOOD];
      const before = await refreshModels('claude', 'acct-a', { home });
      answers = [{ ok: false, error: kind }];
      const after = await refreshModels('claude', 'acct-a', { home, force: true });
      expect(after.lastError).toBe(kind);
      expect(typeof after.lastErrorAt).toBe('number');
      const { lastError: _a, lastErrorAt: _b, ...restAfter } = after;
      const { lastError: _c, lastErrorAt: _d, ...restBefore } = before;
      expect(restAfter).toEqual(restBefore);
    });
  }

  it('an answer whose rows all fail the sanitiser is a bad answer, never an empty list', async () => {
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home });
    answers = [{ ok: true, toolVersion: null, subscription: null, models: [row('bad id; rm -rf')] }];
    const e = await refreshModels('claude', 'acct-a', { home, force: true });
    expect(e.lastError).toBe('bad-answer');
    expect(e.models).toHaveLength(3);
  });

  it('a failure with no earlier answer keeps the floor and notes the error', async () => {
    answers = [{ ok: false, error: 'capacity' }];
    const e = await refreshModels('claude', 'acct-a', { home });
    expect(e).toMatchObject({ source: 'build', lastError: 'capacity' });
    expect(e.models.map((m) => m.id)).toEqual(['opus']);
  });
});

describe('D4: refresh', () => {
  it('a fresh answer is not re-asked; a failure is not retried within the backoff unless forced', async () => {
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home });
    await refreshModels('claude', 'acct-a', { home });
    expect(probes).toEqual(['acct-a']);
    answers = [{ ok: false, error: 'timeout' }];
    await refreshModels('claude', 'acct-a', { home, now: Date.now() + 2 * 60 * 60 * 1000 });
    expect(probes).toHaveLength(2);
    await refreshModels('claude', 'acct-a', { home, now: Date.now() + 2 * 60 * 60 * 1000 + 1000 });
    expect(probes).toHaveLength(2);
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home, now: Date.now() + RETRY_MS / 2, force: true });
    expect(probes).toHaveLength(3);
  });

  it('one probe per account at a time, at most two at once', async () => {
    let live = 0, peak = 0;
    const slow: ToolAdapter = {
      ...claudeAdapter(),
      accounts: () => ['a1', 'a2', 'a3', 'a4'].map((id, i) => ({ id, signedIn: true, start: i === 0 })),
      probe: async (id) => { probes.push(id); live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 30)); live--; return GOOD; },
    };
    setCatalogAdaptersForTests({ claude: slow });
    await Promise.all([refreshModels('claude', 'a1', { home }), refreshModels('claude', 'a1', { home }), refreshModels('claude', 'a2', { home }), refreshModels('claude', 'a3', { home }), refreshModels('claude', 'a4', { home })]);
    expect(probes.sort()).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('G4 / G6', () => {
  it('the sanitiser keeps only spawnable ids, plain labels and level-shaped efforts', () => {
    const rows = cleanModels([
      { id: 'ok-1', label: 'Line\u0007 one', efforts: ['high', 'Ultra', 'x'.repeat(17), 'ultra'] },
      { id: 'has space' }, { id: 'a[1m]' }, { id: 'x'.repeat(65) },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'ok-1', label: 'Line  one', efforts: ['high', 'ultra'] });
  });

  it('the file is 0600 and a symlinked catalog is neither read nor written', async () => {
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home });
    expect(statSync(catalogPath(home)).mode & 0o777).toBe(0o600);
    expect(readFileSync(catalogPath(home), 'utf-8')).not.toMatch(/@/);
    _resetCatalog();
    setCatalogAdaptersForTests({ claude: claudeAdapter() });
    rmSync(catalogPath(home));
    const target = join(home, 'elsewhere.json');
    writeFileSync(target, '{}');
    symlinkSync(target, catalogPath(home));
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home, force: true });
    expect(readFileSync(target, 'utf-8')).toBe('{}');
    expect(lstatSync(catalogPath(home)).isSymbolicLink()).toBe(true);
    expect(modelsFor('claude', 'acct-a', home).source).toBe('build');
  });

  it('a newer answer another writer landed is never overwritten by an older one', async () => {
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home });
    const j = JSON.parse(readFileSync(catalogPath(home), 'utf-8'));
    j.tools.claude['acct-a'].checkedAt = Date.now() + 10 * 60 * 60 * 1000;
    j.tools.claude['acct-a'].models = [row('fable', { label: 'Fable 9' })];
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(catalogPath(home), JSON.stringify(j));
    answers = [GOOD];
    await refreshModels('claude', 'acct-a', { home, force: true });
    expect(modelsFor('claude', 'acct-a', home).models.map((m) => m.label)).toEqual(['Fable 9']);
  });
});
