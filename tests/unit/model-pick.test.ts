/**
 * The one model picker (plan model-bilgisi D3, C2; criteria 1-3).
 */
import { describe, it, expect } from 'vitest';
import { TOOL_MODEL_FACTS, toolModelFact } from '../../src/lib/model-facts.js';
import { cellFor, cellText, fastestIn, grid, rowOfJob, strengthOf, WORK_ROWS } from '../../src/lib/model-pick.js';

/** This Mac's catalog on 2026-12-20 (9 codex ids on the full account, 8 Gemini ids). */
const CODEX = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'];
const GEMINI = ['gemini-helium-high', 'gemini-helium-xhigh', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low'];
const CLAUDE = ['opus', 'fable', 'sonnet', 'haiku', 'claude-opus-5', 'claude-sonnet-5'];

describe('the facts table (C1, criterion 1)', () => {
  it('every gpt-* and gemini-* id of the catalog resolves to a family row', () => {
    for (const id of CODEX) expect(toolModelFact('codex', id)?.family, id).toBeTruthy();
    for (const id of GEMINI) expect(toolModelFact('antigravity', id)?.family, id).toBeTruthy();
    expect(toolModelFact('codex', 'gpt-6.4-sol')?.family).toBe('sol');
  });

  it('every row has a dated source; no Gemini row claims strong (no source found)', () => {
    for (const f of TOOL_MODEL_FACTS) {
      expect(f.source.length).toBeGreaterThan(10);
      expect(f.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const f of TOOL_MODEL_FACTS.filter((x) => x.tool === 'antigravity')) expect(Object.values(f.strength)).not.toContain('strong');
    expect(TOOL_MODEL_FACTS.filter((f) => f.tool === 'codex').map((f) => f.family).sort()).toEqual(['astra', 'luna', 'sol', 'terra']);
  });
});

describe('cellFor (C2)', () => {
  it('the Claude column is today\'s policy (criterion 2)', () => {
    const t = (row: typeof WORK_ROWS[number]) => cellText(cellFor(row, 'claude', CLAUDE));
    expect([t('find'), t('write'), t('code'), t('plan')]).toEqual(['haiku low', 'sonnet medium', 'opus medium', 'opus high']);
  });

  it('never luna (or any weak family) for write, code or plan; a model for find (criterion 3)', () => {
    for (const row of ['write', 'code', 'plan'] as const) {
      const c = cellFor(row, 'codex', CODEX);
      expect(c?.family).not.toBe('luna');
      expect(strengthOf('codex', c!.id)![row]).not.toBe('weak');
    }
    expect(cellFor('find', 'codex', CODEX)?.id).toBe('gpt-6-luna');
    // A luna-only account: find only, every other row `-`.
    expect(cellFor('find', 'codex', ['gpt-6-luna', 'gpt-5.6-luna'])?.id).toBe('gpt-6-luna');
    for (const row of ['write', 'code', 'plan'] as const) expect(cellFor(row, 'codex', ['gpt-6-luna'])).toBeNull();
  });

  it('the codex column takes the newest version of each family', () => {
    expect(cellText(cellFor('code', 'codex', CODEX))).toBe('gpt-6.2-sol medium');
    expect(cellText(cellFor('plan', 'codex', CODEX))).toBe('gpt-6.3-astra high');
    expect(cellText(cellFor('write', 'codex', CODEX))).toBe('gpt-6.1-terra medium');
  });

  it('a tool with only ok families gives a ? cell, never - (Gemini)', () => {
    expect(cellText(cellFor('find', 'antigravity', GEMINI))).toBe('gemini-helium-low');
    expect(cellText(cellFor('code', 'antigravity', GEMINI))).toBe('gemini-helium-medium?');
    expect(cellText(cellFor('plan', 'antigravity', GEMINI))).toBe('gemini-helium-high?');
    expect(cellFor('plan', 'antigravity', GEMINI)?.proven).toBe(false);
  });

  it('Fable is never a cell; an alias beats a legacy id of its family', () => {
    for (const row of WORK_ROWS) expect(cellFor(row, 'claude', CLAUDE)?.family).not.toBe('fable');
    expect(cellFor('plan', 'claude', ['claude-opus-5', 'opus'])?.id).toBe('opus');
  });

  it('is pure: the same input gives the same cell', () => {
    expect(grid({ claude: CLAUDE, codex: CODEX, antigravity: GEMINI })).toEqual(grid({ claude: [...CLAUDE].reverse(), codex: [...CODEX].reverse(), antigravity: [...GEMINI].reverse() }));
  });
});

describe('rowOfJob and fastestIn', () => {
  it('maps a job to its row', () => {
    expect(rowOfJob({ mode: 'plan' })).toBe('plan');
    expect(rowOfJob({ mode: 'develop' })).toBe('code');
    expect(rowOfJob({ mode: 'develop', risk: 'money' })).toBe('plan');
    expect(rowOfJob({ mode: 'basic', model: 'sonnet' })).toBe('write');
    expect(rowOfJob({ mode: 'basic', model: 'haiku' })).toBe('find');
    expect(rowOfJob({ mode: 'basic', model: 'haiku', worktree: true })).toBe('write');
    expect(rowOfJob({ mode: 'basic', model: 'gpt-6-luna' })).toBe('write');
    expect(rowOfJob({ mode: 'basic' })).toBe('write');
    expect(rowOfJob({ mode: 'basic', model: 'opus' })).toBe('code');
  });

  it('the fastest known cell of a row; unknown speed never counts', () => {
    const g = grid({ claude: CLAUDE, codex: CODEX, antigravity: GEMINI });
    expect([...fastestIn(g.find)].sort()).toEqual(['claude', 'codex']);
    expect(fastestIn({ antigravity: g.find.antigravity }).size).toBe(0);
  });
});
