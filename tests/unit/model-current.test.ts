/**
 * Model names follow the model Claude Code really runs (owner, 2026-11-26: "bu model numaraları
 * ve isimleri dinamik olmalı mesela bu 5.6 olmalı opus yine de opus 5.5 gösteriyor").
 */
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claudeCachedModelIds, modelLabelFromId, modelOptionsFrom, modelPickerId, parseClaudeModelId, resolveClaudeModels,
} from '../../src/lib/model-list';
import { noteSeenModel, resetSeenModelsForTest, seenModelIds, seenModelsFile, seenModelsRev } from '../../src/lib/model-seen';
import { MODEL_FACTS, priceForModelId } from '../../src/lib/model-facts';

describe('id -> label', () => {
  it('derives the name from the id itself', () => {
    expect(modelLabelFromId('claude-opus-5-6')).toBe('Opus 5.6');
    expect(modelLabelFromId('claude-opus-5-6[1m]')).toBe('Opus 5.6');
    expect(modelLabelFromId('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
    expect(modelLabelFromId('claude-opus-5')).toBe('Opus 5');
    expect(modelLabelFromId('claude-fable-5-2')).toBe('Fable 5.2');
    expect(modelLabelFromId('claude-sonnet-10-1')).toBe('Sonnet 10.1');
  });

  it('refuses what is not a Claude id', () => {
    for (const bad of ['opus', 'gpt-5.5', 'claude-opus', 'claude-kestrel-1', 'claude-opus-5-6; rm', '', 'claude-opus-123']) {
      expect(modelLabelFromId(bad)).toBeNull();
      expect(parseClaudeModelId(bad)).toBeNull();
    }
    expect(parseClaudeModelId('claude-opus-4-5-20251101')).toEqual({ family: 'opus', version: [4, 5], id: 'claude-opus-4-5' });
  });
});

describe('alias -> the real current model', () => {
  const opusRow = (ids: string[]) => resolveClaudeModels(ids).current.find((m) => m.id === 'opus')!;

  it('with nothing known, the build table stands', () => {
    const r = resolveClaudeModels([]);
    expect(r.current.map((m) => [m.id, m.label])).toEqual(MODEL_FACTS.map((f) => [f.alias, f.label]));
    expect(r.legacy.map((m) => m.id)).toEqual([
      'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-4-5',
      'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-5', 'claude-haiku-4-5',
    ]);
  });

  it('a newer version becomes the row and the old current moves to Legacy by itself', () => {
    const r = resolveClaudeModels(['claude-opus-5-6[1m]', 'claude-opus-4-8']);
    expect(opusRow(['claude-opus-5-6']).label).toBe('Opus 5.6');
    expect(r.current.find((m) => m.id === 'opus')).toMatchObject({ label: 'Opus 5.6', modelId: 'claude-opus-5-6' });
    const legacy = r.legacy.map((m) => m.id);
    expect(legacy.slice(0, 2)).toEqual(['claude-opus-5-5', 'claude-opus-5']);
    expect(r.legacy[0]).toMatchObject({ label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
    expect(legacy.filter((id) => id === 'claude-opus-4-8')).toHaveLength(1);
    // Other families are untouched.
    expect(r.current.find((m) => m.id === 'sonnet')?.label).toBe('Sonnet 5.5');
  });

  it('versions compare as numbers, not text, and an older id never wins', () => {
    expect(opusRow(['claude-opus-5-10', 'claude-opus-5-9']).label).toBe('Opus 5.10');
    expect(opusRow(['claude-opus-6']).label).toBe('Opus 6');
    expect(opusRow(['claude-opus-4-8', 'claude-opus-5']).label).toBe('Opus 5.5');
  });

  it('reads the CLI caches in ~/.claude.json', () => {
    const json = {
      additionalModelCostsCache: { 'claude-opus-5-6': {}, 'claude-haiku-4-5-20251001': {} },
      additionalModelOptionsCache: [{ value: 'claude-fable-5-3[1m]', label: 'Fable' }],
    };
    expect(claudeCachedModelIds(json)).toEqual(['claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-fable-5-3[1m]']);
    const labels = Object.fromEntries(modelOptionsFrom(json).map((m) => [m.id, m.label]));
    expect(labels).toMatchObject({ opus: 'Opus 5.6', fable: 'Fable 5.3', sonnet: 'Sonnet 5.5', haiku: 'Haiku 5.5' });
    expect(claudeCachedModelIds(null)).toEqual([]);
    expect(claudeCachedModelIds({ additionalModelCostsCache: [1, 2] })).toEqual([]);
  });

  it('a seen session id counts like a cached one', () => {
    expect(modelOptionsFrom(null, ['claude-sonnet-5-6']).find((m) => m.id === 'sonnet')?.label).toBe('Sonnet 5.6');
  });

  it('a transcript on the former current keeps its Legacy row once the resolved list says so', () => {
    const legacy = resolveClaudeModels(['claude-opus-5-6']).legacy.map((m) => m.id);
    expect(modelPickerId('claude-opus-5-5', legacy)).toBe('claude-opus-5-5');
    expect(modelPickerId('claude-opus-5-6', legacy)).toBe('opus');
    expect(modelPickerId('claude-opus-5-5')).toBe('opus');
  });

  it('a new current id is not priced as the old Opus 5 / Sonnet 5', () => {
    const opus = MODEL_FACTS.find((f) => f.family === 'opus')!.price;
    expect(priceForModelId('claude-opus-5-6')).toEqual(opus);
    expect(priceForModelId('claude-opus-5-6[1m]')).toEqual(opus);
    expect(priceForModelId('claude-opus-5').in).toBe(5);
    expect(priceForModelId('claude-opus-5[1m]').in).toBe(5);
    expect(priceForModelId('claude-sonnet-5').in).toBe(2);
    expect(priceForModelId('claude-sonnet-5-6')).toEqual(MODEL_FACTS.find((f) => f.family === 'sonnet')!.price);
  });
});

describe('seen ids store', () => {
  let home = '';
  afterEach(() => { resetSeenModelsForTest(); if (home) rmSync(home, { recursive: true, force: true }); home = ''; });

  it('keeps canonical real ids, persists only new ones, ignores junk', () => {
    home = mkdtempSync(join(tmpdir(), 'dc-seen-'));
    const r0 = seenModelsRev();
    expect(noteSeenModel('claude-opus-5-6[1m]', home)).toBe(true);
    expect(noteSeenModel('claude-opus-5-6', home)).toBe(false);
    expect(noteSeenModel('<synthetic>', home)).toBe(false);
    expect(noteSeenModel('gpt-5.5', home)).toBe(false);
    expect(seenModelsRev()).toBe(r0 + 1);
    expect(JSON.parse(readFileSync(seenModelsFile(home), 'utf-8'))).toEqual({ ids: ['claude-opus-5-6'] });
    resetSeenModelsForTest();
    expect(seenModelIds(home)).toEqual(['claude-opus-5-6']);
  });

  it('an unreadable file leaves an empty list', () => {
    home = mkdtempSync(join(tmpdir(), 'dc-seen-'));
    expect(existsSync(seenModelsFile(home))).toBe(false);
    expect(seenModelIds(home)).toEqual([]);
  });
});

describe('seen ids store across processes', () => {
  let home = '';
  afterEach(() => { resetSeenModelsForTest(); if (home) rmSync(home, { recursive: true, force: true }); home = ''; });

  it('merges an id another process wrote before writing its own', async () => {
    home = mkdtempSync(join(tmpdir(), 'dc-seen-'));
    expect(seenModelIds(home)).toEqual([]);
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(seenModelsFile(home), JSON.stringify({ ids: ['claude-sonnet-5-6'] }));
    noteSeenModel('claude-opus-5-6', home);
    expect(JSON.parse(readFileSync(seenModelsFile(home), 'utf-8')).ids).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6']);
  });
});
