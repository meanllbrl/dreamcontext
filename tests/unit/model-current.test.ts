/**
 * Model names follow the model Claude Code really runs (owner, 2026-11-26: "bu model numaraları
 * ve isimleri dinamik olmalı mesela bu 5.6 olmalı opus yine de opus 5.5 gösteriyor").
 */
import { describe, expect, it } from 'vitest';
import { BASE_MODEL_OPTIONS, modelLabelFromId, modelOptionsFrom, modelPickerId, modelPickerIdIn, parseClaudeModelId } from '../../src/lib/model-list';
import { claudeRowsFromInit } from '../../src/lib/model-probes/claude';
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

describe('alias -> the real current model (the tool names it, model-catalog.ts)', () => {
  // What Claude Code's `initialize` answers once Opus 5.6 is current (the shape seen on 2.1.332).
  const INIT = [
    { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)' },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportedEffortLevels: ['low', 'medium', 'high'] },
    { value: 'claude-opus-5-5', displayName: 'Opus 5.5' },
  ];

  it('the picker rows are the tool\'s own aliases and names; the former current is a Legacy row', () => {
    const rows = claudeRowsFromInit(INIT);
    expect(modelOptionsFrom(rows)).toEqual([{ id: 'opus', label: 'Opus 5.6' }, { id: 'sonnet', label: 'Sonnet 5.5' }]);
    expect(rows.find((r) => r.id === 'claude-opus-5-5')).toMatchObject({ legacy: true, label: 'Opus 5.5' });
    // A family the tool no longer lists (fable here) is not a row.
    expect(modelOptionsFrom(rows).some((m) => m.id === 'fable')).toBe(false);
  });

  it('with no rows at all the build\'s aliases stand', () => {
    expect(modelOptionsFrom([])).toEqual(BASE_MODEL_OPTIONS.map((m) => ({ ...m })));
  });

  it('a transcript on the former current keeps its Legacy row once the list says so', () => {
    const rows = claudeRowsFromInit(INIT);
    expect(modelPickerId('claude-opus-5-5', rows)).toBe('claude-opus-5-5');
    expect(modelPickerId('claude-opus-5-6', rows)).toBe('opus');
    expect(modelPickerId('claude-opus-5-6[1m]', rows)).toBe('opus');
    expect(modelPickerId('opus', rows)).toBe('opus');
  });

  it('an older exact id is never shown as the current model of its family (review r1)', () => {
    const rows = [
      { id: 'haiku', resolvedId: 'claude-haiku-5-5', legacy: false },
      { id: 'claude-haiku-4-5-20251001', resolvedId: null, legacy: true },
      { id: 'opus', resolvedId: 'claude-opus-5-6', legacy: false },
    ];
    // A dated Legacy row is found from the undated transcript id, and keeps its own listed id.
    expect(modelPickerId('claude-haiku-4-5-20251001', rows)).toBe('claude-haiku-4-5-20251001');
    expect(modelPickerId('claude-haiku-4-5', rows)).toBe('claude-haiku-4-5-20251001');
    // An exact id the account no longer lists stays itself, never the family alias.
    expect(modelPickerId('claude-opus-4-5', rows)).toBe('claude-opus-4-5');
    expect(modelPickerId('claude-sonnet-4-5', [])).toBe('claude-sonnet-4-5');
  });

  it('the deciding account wins as a whole: another account on the build floor never outranks its Legacy row (review r2)', () => {
    const a = [
      { id: 'opus', resolvedId: 'claude-opus-5-6', legacy: false },
      { id: 'claude-opus-5-5', resolvedId: null, legacy: true },
    ];
    const floorB = [{ id: 'opus', resolvedId: 'claude-opus-5-5', legacy: false }];
    expect(modelPickerIdIn('claude-opus-5-5', [a, floorB])).toBe('claude-opus-5-5');
    expect(modelPickerIdIn('claude-opus-5-6', [a, floorB])).toBe('opus');
    // An id the deciding account does not name at all: the next account's list is asked.
    expect(modelPickerIdIn('claude-opus-5-5', [[{ id: 'sonnet', resolvedId: 'claude-sonnet-5-5', legacy: false }], floorB])).toBe('opus');
    expect(modelPickerIdIn('claude-opus-4-1', [a, floorB])).toBe('claude-opus-4-1');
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
