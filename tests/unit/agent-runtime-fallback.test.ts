/**
 * The D6 ladder and the C5 fallback frame (plan gemini-esitlik): effort down then up, then the
 * next model by family order, marked models skipped, never another family, account or tool, and
 * no retry once a tool ran. Plus the D5 anchor rule and the outcome helpers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelInfo } from '../../src/lib/agent-runtime/contract.js';
import { markCapacity } from '../../src/lib/agent-runtime/core/capacity.js';
import {
  capacityStep,
  effortOrder,
  fallbackFrame,
  isFallbackFrame,
  nextOnCapacity,
  shouldRetry,
} from '../../src/lib/agent-runtime/core/fallback.js';
import { isRetryable, isWholeRefusal, outcomeOk } from '../../src/lib/agent-runtime/core/outcome.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-ladder-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const NOW = 1_800_000_000_000;
const eff = (...ids: string[]) => ids.map((id) => ({ id }));
/** A Gemini-shaped list (fictional ids): Hydrogen, a vendor model the agent also lists, Flash. */
const MODELS: ModelInfo[] = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', family: 'hydrogen', efforts: eff('low', 'medium', 'high', 'xhigh') },
  { id: 'other-vendor-opus', label: 'Other vendor', family: 'other-vendor', efforts: eff('high') },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', family: 'flash', efforts: eff('low', 'medium', 'high') },
];
const FAMILY = ['hydrogen', 'flash'];
const base = { tool: 'gemini', account: 'primary', models: MODELS, familyOrder: FAMILY, now: NOW } as const;
const markAll = (m: ModelInfo): ModelInfo => ({ ...m, efforts: m.efforts.map((e) => ({ ...e, capacityUntil: NOW + 60_000 })) });

describe('effortOrder', () => {
  it('goes down from the chosen effort first, nearest first, then up', () => {
    expect(effortOrder(['low', 'medium', 'high', 'xhigh'], 'high')).toEqual(['medium', 'low', 'xhigh']);
    expect(effortOrder(['low', 'medium', 'high'], 'low')).toEqual(['medium', 'high']);
    expect(effortOrder(['low'], 'low')).toEqual([]);
    expect(effortOrder(['low', 'high'], null)).toEqual([]);
  });
});

describe('nextOnCapacity (D6)', () => {
  it('first tries the same model at the next effort down', () => {
    expect(nextOnCapacity({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high' })).toEqual({ model: 'gemini-4-hydrogen', effort: 'medium' });
  });

  it('goes up once nothing below is left', () => {
    expect(nextOnCapacity({ ...base, home, model: 'gemini-4-hydrogen', effort: 'low' })).toEqual({ model: 'gemini-4-hydrogen', effort: 'medium' });
  });

  it('moves to the next family (Hydrogen → Flash) at the same effort when every effort is marked, skipping a foreign model', () => {
    const models = [markAll(MODELS[0]!), MODELS[1]!, MODELS[2]!];
    expect(nextOnCapacity({ ...base, home, models, model: 'gemini-4-hydrogen', effort: 'high' })).toEqual({ model: 'gemini-3.8-flash', effort: 'high' });
  });

  it('takes the highest effort the next model has when it lacks the chosen one', () => {
    const models = [markAll(MODELS[0]!), MODELS[1]!, MODELS[2]!];
    expect(nextOnCapacity({ ...base, home, models, model: 'gemini-4-hydrogen', effort: 'xhigh' })).toEqual({ model: 'gemini-3.8-flash', effort: 'high' });
  });

  it('skips a model-at-effort marked in the capacity file (keyed by the id sent)', () => {
    markCapacity('gemini', 'primary', 'gemini-4-hydrogen-medium', { home, now: NOW });
    expect(nextOnCapacity({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high' })).toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
  });

  it('reads marks with a custom sent id', () => {
    markCapacity('gemini', 'primary', 'hydrogen@medium', { home, now: NOW });
    const sentId = (m: string, e: string | null) => (m === 'gemini-4-hydrogen' ? `hydrogen@${e}` : m);
    expect(nextOnCapacity({ ...base, home, sentId, model: 'gemini-4-hydrogen', effort: 'high' })).toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
  });

  it('a mark on another account does not skip (capacity is per account, never moves account)', () => {
    markCapacity('gemini', 'acct-0b2a9b0b', 'gemini-4-hydrogen-medium', { home, now: NOW });
    expect(nextOnCapacity({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high' })).toEqual({ model: 'gemini-4-hydrogen', effort: 'medium' });
  });

  it('returns null when every own model is marked, never a model outside the family order', () => {
    const models = [markAll(MODELS[0]!), MODELS[1]!, markAll(MODELS[2]!)];
    expect(nextOnCapacity({ ...base, home, models, model: 'gemini-4-hydrogen', effort: 'high' })).toBeNull();
  });

  it('never falls back from a model outside the order, nor from an unknown model', () => {
    expect(nextOnCapacity({ ...base, home, model: 'other-vendor-opus', effort: 'high' })).toBeNull();
    expect(nextOnCapacity({ ...base, home, model: 'nope', effort: 'high' })).toBeNull();
  });

  it('never goes back up the family order (Flash refused → no Hydrogen)', () => {
    const models = [MODELS[0]!, MODELS[1]!, markAll(MODELS[2]!)];
    expect(nextOnCapacity({ ...base, home, models, model: 'gemini-3.8-flash', effort: 'high' })).toBeNull();
  });

  it('takes no account or tool to change: its answer has neither', () => {
    const next = nextOnCapacity({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high' });
    expect(Object.keys(next!).sort()).toEqual(['effort', 'model']);
  });
});

describe('retry rule and the C5 frame', () => {
  it('retries only when no tool ran', () => {
    expect(shouldRetry([])).toBe(true);
    expect(shouldRetry(['Bash'])).toBe(false);
  });

  it('builds the dc_fallback frame', () => {
    const f = fallbackFrame({ reason: 'capacity', from: { model: 'gemini-4-hydrogen', effort: 'high', account: 'primary' }, to: { model: 'gemini-3.8-flash', effort: 'high', account: 'primary' } });
    expect(f).toEqual({
      type: 'system', subtype: 'dc_fallback', reason: 'capacity',
      from: { model: 'gemini-4-hydrogen', effort: 'high', account: 'primary' },
      to: { model: 'gemini-3.8-flash', effort: 'high', account: 'primary' },
      ranTools: [],
    });
    expect(isFallbackFrame(f)).toBe(true);
    expect(isFallbackFrame({ ...f, subtype: 'other' })).toBe(false);
  });

  it('a capacity step after a tool ran stops, with to: null and what ran', () => {
    const s = capacityStep({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high', ranTools: ['Edit', 'Bash'] });
    expect(s.next).toBeNull();
    expect(s.frame.to).toBeNull();
    expect(s.frame.ranTools).toEqual(['Edit', 'Bash']);
  });

  it('a capacity step keeps the account on both sides', () => {
    const s = capacityStep({ ...base, home, model: 'gemini-4-hydrogen', effort: 'high', ranTools: [] });
    expect(s.frame.from.account).toBe('primary');
    expect(s.frame.to).toEqual({ model: 'gemini-4-hydrogen', effort: 'medium', account: 'primary' });
  });
});

describe('outcome helpers (D5)', () => {
  const CAP = /no capacity available for model \S+ on the server\.?/i;

  it('isWholeRefusal: the reply that IS the refusal', () => {
    expect(isWholeRefusal('No capacity available for model gemini-4-hydrogen-high on the server', CAP)).toBe(true);
    expect(isWholeRefusal('  No capacity available for model x on the server.\n', CAP)).toBe(true);
  });

  it('isWholeRefusal: a reply quoting it, a long reply, a non-string are not', () => {
    expect(isWholeRefusal('The log said "No capacity available for model x on the server" yesterday.', CAP)).toBe(false);
    expect(isWholeRefusal(`No capacity available for model x on the server. ${'more work '.repeat(80)}`, CAP)).toBe(false);
    expect(isWholeRefusal(null, CAP)).toBe(false);
  });

  it('isWholeRefusal ignores a global flag (no lastIndex state across calls)', () => {
    const g = new RegExp(CAP.source, 'gi');
    expect(isWholeRefusal('No capacity available for model x on the server', g)).toBe(true);
    expect(isWholeRefusal('No capacity available for model x on the server', g)).toBe(true);
  });

  it('capacity and limit are retryable and never ok', () => {
    expect(isRetryable({ kind: 'capacity', model: 'm' })).toBe(true);
    expect(isRetryable({ kind: 'limit', resetsAt: null })).toBe(true);
    expect(isRetryable({ kind: 'error', text: 'x' })).toBe(false);
    expect(outcomeOk({ kind: 'capacity', model: 'm' })).toBe(false);
    expect(outcomeOk({ kind: 'limit', resetsAt: 1 })).toBe(false);
    expect(outcomeOk({ kind: 'success' })).toBe(true);
  });
});
