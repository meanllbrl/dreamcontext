/**
 * How big is this model's window: one answer for every tool, and everything that reads it.
 * The numbers are Codex 0.177.4's own (its model cache, and what its runs reported on 2026-12-22).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bandEdgesOf, contextBands, contextLimitFor, contextReading, fitLadderToWindow as clientFit, usageLimits,
} from '../../dashboard/src/lib/agentComposer';
import { parseChatLine } from '../../dashboard/src/lib/chatProtocol';
import { contextWindowOf } from '../../src/lib/context-window.js';
import { maybeNudge } from '../../src/lib/context-watch.js';
import { claudeWindow } from '../../src/lib/model-facts.js';
import { CHILD_HANDOFF_DEFAULTS, CONTEXT_HANDOFF_DEFAULTS, fitLadderToWindow } from '../../src/lib/setup-config.js';
import { ToWire } from '../../src/lib/t3-bridge/to-wire.js';

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-window-'));
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6.3-astra', context_window: 272_000, effective_context_window_percent: 95 },
    { slug: 'gpt-6.2-sol', context_window: 500_000, effective_context_window_percent: 95 },
    { slug: 'gpt-hidden', visibility: 'hide', context_window: 100_000 },
    { slug: 'gpt-sizeless' },
  ] }));
  writeFileSync(join(home, '.dreamcontext', 'openrouter-models.json'), JSON.stringify({ version: 1, models: [
    { id: 'acme/small-1', name: 'Small 1', contextLength: 131_072, priceIn: 1, priceOut: 1, created: 1, addedAt: '2026-12-20' },
    { id: 'acme/sizeless', name: 'Sizeless', contextLength: null, priceIn: 1, priceOut: 1, created: 1, addedAt: '2026-12-20' },
  ] }));
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('contextWindowOf', () => {
  it('Codex: its own model cache, less the share Codex keeps back', () => {
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-6.3-astra', home })).toBe(258_400);
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-6.2-sol', home })).toBe(475_000);
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-hidden', home })).toBe(100_000);
  });
  it('OpenRouter: the connected row', () => {
    expect(contextWindowOf({ tool: 'codex', model: 'acme/small-1', home })).toBe(131_072);
  });
  it('what the run reports wins over every list', () => {
    expect(contextWindowOf({ tool: 'codex', model: 'acme/small-1', reported: 258_400, home })).toBe(258_400);
    expect(contextWindowOf({ tool: 'antigravity', model: 'gemini-helium-high', reported: 1_048_576, home })).toBe(1_048_576);
  });
  it('a size nobody knows is null, never 1M', () => {
    expect(contextWindowOf({ tool: 'antigravity', model: 'gemini-helium-high', used: 250_000, home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-new', used: 250_000, home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-sizeless', home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: '', home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: 'acme/sizeless', home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: 'acme/not-connected', home })).toBeNull();
    expect(contextWindowOf({ tool: 'codex', model: 'gpt-6.3-astra', home: join(home, 'nowhere') })).toBeNull();
  });
  it("Claude keeps its rule, and the dashboard's copy agrees", () => {
    for (const [used, id] of [[1000, 'claude-opus-5-5'], [1000, 'claude-haiku-4-5-20251001'], [250_000, 'claude-haiku-4-5-20251001'], [1000, 'opus[1m]'], [1000, 'claude-new-9'], [0, '']] as const) {
      expect(contextWindowOf({ model: id, used, home })).toBe(claudeWindow(used, id));
      expect(contextLimitFor(used, id)).toBe(claudeWindow(used, id));
    }
    expect(contextWindowOf({ tool: 'claude', model: 'claude-haiku-4-5-20251001', home })).toBe(200_000);
  });
});

describe('the ladder on a window', () => {
  const human = { nudgeAt: CONTEXT_HANDOFF_DEFAULTS.nudgeAt, hardAt: CONTEXT_HANDOFF_DEFAULTS.hardAt, remindEvery: CONTEXT_HANDOFF_DEFAULTS.remindEvery };
  it('stays as written on 1M and on an unknown window', () => {
    for (const w of [1_000_000, 1_048_576, 2_000_000, null, undefined, 0]) {
      expect(fitLadderToWindow(human, w)).toBe(human);
      expect(fitLadderToWindow(CHILD_HANDOFF_DEFAULTS, w)).toBe(CHILD_HANDOFF_DEFAULTS);
    }
  });
  it('both rungs come before a smaller window fills, for a chat and for a Super child', () => {
    for (const ladder of [human, CHILD_HANDOFF_DEFAULTS]) {
      for (const w of [8_000, 32_000, 128_000, 200_000, 258_400, 475_000, 700_000, 996_147]) {
        const f = fitLadderToWindow(ladder, w);
        expect(f.nudgeAt).toBeGreaterThan(0);
        expect(f.nudgeAt).toBeLessThan(f.hardAt);
        expect(f.hardAt).toBeLessThan(w * 0.9);
        expect(f.nudgeAt).toBeLessThanOrEqual(ladder.nudgeAt);
        expect(f.hardAt).toBeLessThanOrEqual(ladder.hardAt);
        expect(fitLadderToWindow(f, w)).toEqual(f);
      }
    }
    expect(fitLadderToWindow(human, 258_400)).toEqual({ nudgeAt: 164_560, hardAt: 187_560, remindEvery: 23_000 });
  });
  it("the dashboard's copy is the same function", () => {
    for (const ladder of [human, CHILD_HANDOFF_DEFAULTS]) {
      for (const w of [null, 8_000, 131_072, 258_400, 475_000, 1_000_000]) expect(clientFit(ladder, w)).toEqual(fitLadderToWindow(ladder, w));
    }
  });
  it("the ring's bands follow it, with or without the server's ladder frame", () => {
    const keys = (edges: readonly number[], w: number) => contextBands(0, w, edges).map((b) => b.key);
    expect(keys(bandEdgesOf(null, 258_400), 258_400)).toEqual(['calm', 'caution', 'danger']);
    expect(bandEdgesOf(null, 258_400)).toEqual([164_560, 187_560]);
    expect(bandEdgesOf(human, 1_000_000)).toEqual([300_000, 650_000]);
    expect(bandEdgesOf(null)).toEqual([300_000, 650_000]);
  });
});

describe('the reading on the wire', () => {
  const run = (o: { tool: string; model: string; used: number; max?: number; windowOf?: (m: string) => number | null }) => {
    const w = new ToWire({ tool: o.tool, model: o.model, cwd: '/', permissionMode: 'default', ...(o.windowOf ? { windowOf: o.windowOf } : {}) });
    w.translate({ type: 'provider_thread.updated', providerThread: { contextUsage: { usedTokens: o.used, ...(o.max ? { maxTokens: o.max } : {}) } } } as never);
    return w;
  };
  it('carries the reported window; another model drops it', () => {
    const w = run({ tool: 'codex', model: 'gpt-6.3-astra', used: 120_000, max: 258_400, windowOf: (m) => (m === 'gpt-6.2-sol' ? 475_000 : null) });
    expect(w.contextWindow).toBe(258_400);
    w.setModel('gpt-6.3-astra');
    expect(w.contextWindow).toBe(258_400);
    w.setModel('gpt-6.2-sol');
    expect(w.contextWindow).toBe(475_000);
    w.setModel('gpt-new');
    expect(w.contextWindow).toBeNull();
  });
  it('a pick made mid-turn holds: the old model\'s later reports do not bring its window back', () => {
    const report = (w: ToWire, max: number) => w.translate({ type: 'provider_thread.updated', providerThread: { contextUsage: { usedTokens: 200_000, maxTokens: max } } } as never);
    const w = new ToWire({ tool: 'codex', model: 'gpt-6.2-sol', cwd: '/', permissionMode: 'default', windowOf: (m) => (m === 'gpt-6.3-astra' ? 258_400 : null) });
    w.beginTurn();
    report(w, 475_000);
    expect(w.contextWindow).toBe(475_000);
    w.setModel('gpt-6.3-astra');
    report(w, 475_000);
    expect(w.contextWindow).toBe(258_400);
    expect(w.contextTokens).toBe(200_000);
    // Picked back before the turn ended: its reports count again.
    w.setModel('gpt-6.2-sol');
    report(w, 475_000);
    expect(w.contextWindow).toBe(475_000);
  });
  it('a turn on the new model reports its own window; a model the tool names mid-turn is that turn\'s', () => {
    const report = (w: ToWire, max: number) => w.translate({ type: 'provider_turn.updated', providerTurn: { status: 'running', tokenUsage: { usedTokens: 1_000, maxTokens: max } } } as never);
    const w = new ToWire({ tool: 'antigravity', model: '', cwd: '/', permissionMode: 'default' });
    report(w, 100_000);
    expect(w.contextWindow).toBe(100_000);
    w.setModel('gemini-helium-high', true);
    report(w, 1_048_576);
    expect(w.contextWindow).toBe(1_048_576);
  });
  it('an ACP turn that opens by repeating the old model\'s usage does not bring its window back', () => {
    const report = (w: ToWire, used: number, max: number) => w.translate({ type: 'provider_thread.updated', providerThread: { contextUsage: { usedTokens: used, maxTokens: max } } } as never);
    const w = new ToWire({ tool: 'antigravity', model: 'gemini-a', cwd: '/', permissionMode: 'default' });
    w.beginTurn();
    report(w, 90_000, 1_048_576);
    w.setModel('gemini-b');
    w.runStarts();
    report(w, 90_000, 1_048_576);
    expect(w.contextWindow).toBeNull();
    report(w, 95_000, 200_000);
    expect(w.contextWindow).toBe(200_000);
  });
  it('a model picked while a question holds the turn open: the run that goes on reports its own window', () => {
    const report = (w: ToWire, used: number, max: number) => w.translate({ type: 'provider_thread.updated', providerThread: { contextUsage: { usedTokens: used, maxTokens: max } } } as never);
    const w = new ToWire({ tool: 'codex', model: 'gpt-6.2-sol', cwd: '/', permissionMode: 'default' });
    w.beginTurn();
    report(w, 200_000, 475_000);
    w.setModel('gpt-new');
    // The wire turn is still open, so beginTurn opens nothing.
    w.runStarts();
    expect(w.beginTurn()).toEqual([]);
    report(w, 201_000, 258_400);
    expect(w.contextWindow).toBe(258_400);
  });
  it('a held result names the window of the model picked while it waited', () => {
    const w = new ToWire({ tool: 'codex', model: 'gpt-6.2-sol', cwd: '/', permissionMode: 'default', windowOf: (m) => (m === 'gpt-6.3-astra' ? 258_400 : 475_000) });
    (w as unknown as { heldResult: unknown }).heldResult = { type: 'result', dc_context_window: 475_000 };
    w.setModel('gpt-6.3-astra');
    expect(w.endHeld().at(-1)).toMatchObject({ type: 'result', dc_context_window: 258_400 });
  });
  it('Gemini with no size reported is unknown', () => {
    expect(run({ tool: 'antigravity', model: 'gemini-helium-high', used: 90_000 }).contextWindow).toBeNull();
  });
  const frame = (extra: Record<string, unknown>) => {
    const ev = parseChatLine(JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 90_000 } }, ...extra }));
    return 'turnUsage' in ev ? ev.turnUsage : undefined;
  };
  it('the dashboard tells a sent size, an unknown one and a Claude frame apart', () => {
    expect(frame({ dc_context_window: 258_400 })?.window).toBe(258_400);
    expect(frame({ dc_context_window: null })?.window).toBeNull();
    expect(frame({})).not.toHaveProperty('window');
  });
  it("a bridge tool's result names the context the turn left; Claude's result never does", () => {
    const result = (extra: Record<string, unknown>) => parseChatLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 15_675, output_tokens: 0 }, ...extra }));
    expect(result({ dc_context_window: 258_400 })).toMatchObject({ kind: 'result', turnUsage: { total: 15_675, window: 258_400 } });
    expect(result({})).not.toHaveProperty('turnUsage');
  });
  it('an unknown window has tokens and no percentage', () => {
    expect(contextReading(90_000, null)).toEqual({ used: 90_000, limit: null, pct: null });
    expect(contextReading(129_200, 258_400)).toEqual({ used: 129_200, limit: 258_400, pct: 50 });
    const { limits } = usageLimits(contextReading(90_000, null), null, 0, { enabled: true, nudgeAt: 50_000 });
    expect(limits[0]).toMatchObject({ key: 'context', detail: { used: 90_000, limit: null } });
    expect(limits[0]!.detail).not.toHaveProperty('handoffAt');
  });
});

describe('the hand-off reminder', () => {
  const nudge = (ctx: number, window: number | null) => {
    const root = join(mkdtempSync(join(home, 'p-')), '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    return maybeNudge(root, { session_id: '5b2c7d1e-9a8f-4e3d-b2c1-a0f9e8d7c6b5', context_tokens: ctx, context_window: window }, {});
  };
  it('speaks before a 258k window fills, and not before 300k on a large or unknown one', () => {
    expect(nudge(150_000, 258_400)).toBeNull();
    expect(nudge(170_000, 258_400)).toContain('past the 165k handoff threshold');
    expect(nudge(200_000, 258_400)).toContain('HAND OFF NOW');
    expect(nudge(200_000, 1_000_000)).toBeNull();
    expect(nudge(200_000, null)).toBeNull();
    expect(nudge(310_000, 1_000_000)).toContain('past the 300k handoff threshold');
  });
});
