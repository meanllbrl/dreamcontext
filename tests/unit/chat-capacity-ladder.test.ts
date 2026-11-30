/**
 * The capacity ladder in a Gemini chat (plan gemini-esitlik D6, C5, criterion 16): a refused turn
 * that ran no tool climbs to the next rung on the same account, and the pane gets the C5 frame
 * (the grey line); one that ran a tool stops, its frame naming what ran; no rung left, `to: null`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelInfo } from '../../src/lib/agent-runtime/contract.js';
import { isFallbackFrame } from '../../src/lib/agent-runtime/core/fallback.js';
import { CHAT_LADDER_MAX, chatCapacityStep } from '../../src/lib/t3-bridge/stdio.js';

const MODELS: ModelInfo[] = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', family: 'hydrogen', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', family: 'flash', efforts: [{ id: 'low' }, { id: 'high' }] },
  { id: 'claude-sonnet', label: 'Claude Sonnet (via Antigravity)', family: 'other:claude', efforts: [] },
];
const FAMILY = ['hydrogen', 'flash'];

let home = '';
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-ladder-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const step = (refused: string, o: { ranTools?: string[]; tried?: string[] } = {}) => chatCapacityStep({
  tool: 'gemini', account: 'primary', refused, models: MODELS, familyOrder: FAMILY, ranTools: o.ranTools ?? [], tried: new Set(o.tried ?? [refused]), home,
});

describe('chatCapacityStep', () => {
  it('first the same model at the next effort, downward first; the frame is the grey line', () => {
    const s = step('gemini-4-hydrogen-high');
    expect(s.next).toBe('gemini-4-hydrogen-medium');
    expect(isFallbackFrame(s.frame)).toBe(true);
    expect(s.frame).toEqual({
      type: 'system', subtype: 'dc_fallback', reason: 'capacity',
      from: { model: 'gemini-4-hydrogen', effort: 'high', account: 'primary' },
      to: { model: 'gemini-4-hydrogen', effort: 'medium', account: 'primary' },
      ranTools: [],
    });
  });
  it('every Hydrogen effort refused: Flash next, never another vendor, never another account', () => {
    const s = step('gemini-4-hydrogen-high', { tried: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low'] });
    expect(s.next).toMatch(/^gemini-3\.8-flash-/);
    expect(s.frame.to?.account).toBe('primary');
  });
  it('a refusal after a tool ran: no retry, the frame lists what ran and stops', () => {
    const s = step('gemini-4-hydrogen-high', { ranTools: ['Bash', 'Edit'] });
    expect(s.next).toBeNull();
    expect(s.frame.to).toBeNull();
    expect(s.frame.ranTools).toEqual(['Bash', 'Edit']);
  });
  it('no rung left: to null', () => {
    const all = MODELS.slice(0, 2).flatMap((m) => m.efforts.map((e) => `${m.id}-${e.id}`));
    const s = step('gemini-3.8-flash-low', { tried: all });
    expect(s.next).toBeNull();
    expect(s.frame.to).toBeNull();
  });
  it('a model not in the account list: stopped', () => {
    expect(step('gemini-unknown-high').next).toBeNull();
  });
  it('the ladder is bounded per owner turn', () => {
    expect(CHAT_LADDER_MAX).toBeGreaterThan(0);
    expect(CHAT_LADDER_MAX).toBeLessThanOrEqual(6);
  });
});
