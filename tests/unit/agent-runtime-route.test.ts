/**
 * GET /api/agent-runtime/tools (plan gemini-esitlik C5, C3 dashboard half): every registered
 * adapter as data, capacity marks per exact sent id, no emails, and an adapter that throws is
 * listed not ready instead of breaking the route.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, CapabilitiesFile } from '../../src/lib/agent-runtime/index.js';
import { markCapacity, listAdapters, setTestAdapters } from '../../src/lib/agent-runtime/index.js';
import { buildRuntimeTools, capWire, toolWire } from '../../src/server/routes/agent-runtime.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-runtime-route-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); setTestAdapters(null); });

const T0 = 1_800_000_000_000;

const CAPS: CapabilitiesFile = {
  capabilities: { stopSubagent: { state: 'no', why: 'Echo cannot stop one sub-agent.' }, history: { state: 'emulated', how: 'Echo writes the neutral shape.' } },
  surfaces: { chat: { state: 'yes' }, super: { state: 'partial', why: 'Echo answers short.', mode: 'default' } },
};

function echo(over: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: ['echo-old'], capabilities: CAPS,
    accounts: async () => [
      { id: 'main', label: 'ada@example.com', current: true, signedIn: true },
      { id: 'side', label: 'Side', current: false, signedIn: true },
    ],
    models: async () => [
      { id: 'echo-big', label: 'Echo Big', family: 'big', efforts: [{ id: 'low' }, { id: 'high' }] },
      { id: 'echo-small', label: 'Echo Small', family: 'small', efforts: [] },
    ],
    familyOrder: ['big', 'small'],
    runHeadless: () => { throw new Error('not in this test'); },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s) => s,
    ...over,
  };
}

describe('the C5 row of one adapter', () => {
  it('carries id, label, readiness, capabilities, accounts and models in the C5 shape', async () => {
    const row = await toolWire(echo(), { home, now: T0 });
    expect(row).toEqual({
      id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: ['echo-old'], ready: true,
      capabilities: {
        chat: { state: 'yes' },
        super: { state: 'partial', why: 'Echo answers short.' },
        stopSubagent: { state: 'no', why: 'Echo cannot stop one sub-agent.' },
        history: { state: 'emulated', why: 'Echo writes the neutral shape.' },
      },
      accounts: [{ id: 'main', label: 'main', current: true }, { id: 'side', label: 'Side', current: false }],
      models: [
        { id: 'echo-big', label: 'Echo Big', family: 'big', efforts: [{ id: 'low' }, { id: 'high' }] },
        { id: 'echo-small', label: 'Echo Small', family: 'small', efforts: [] },
      ],
    });
  });

  it('never sends an email or a token', async () => {
    const json = JSON.stringify(await toolWire(echo(), { home, now: T0 }));
    expect(json).not.toMatch(/@example\.com/);
    expect(json).not.toMatch(/token|email/i);
  });

  it('merges a live capacity mark per exact sent id, effort included, never per model', async () => {
    markCapacity('echo', 'main', 'echo-big-high', { home, now: T0 });
    const row = await toolWire(echo(), { home, now: T0 + 60_000 });
    expect(row.models[0]!.efforts).toEqual([{ id: 'low' }, { id: 'high', capacityUntil: T0 + 15 * 60_000 }]);
    // An expired mark is gone.
    const later = await toolWire(echo(), { home, now: T0 + 16 * 60_000 });
    expect(later.models[0]!.efforts).toEqual([{ id: 'low' }, { id: 'high' }]);
  });

  it('keeps a mark the adapter already merged into its own list', async () => {
    const a = echo({ models: async () => [{ id: 'echo-big', label: 'Echo Big', family: 'big', efforts: [{ id: 'low', capacityUntil: T0 + 5_000 }] }] });
    expect((await toolWire(a, { home, now: T0 })).models[0]!.efforts).toEqual([{ id: 'low', capacityUntil: T0 + 5_000 }]);
  });

  it('a tool with no signed-in account is not ready and says so', async () => {
    const row = await toolWire(echo({ accounts: async () => [{ id: 'main', label: 'Main', current: true, signedIn: false }] }), { home });
    expect(row).toMatchObject({ ready: false, blocker: 'signed-out' });
  });

  it('a tool with no model is not ready', async () => {
    expect(await toolWire(echo({ models: async () => [] }), { home })).toMatchObject({ ready: false, blocker: 'no-models' });
  });

  it('reads the reason of a capability, the how of an emulated one', () => {
    expect(capWire({ state: 'yes' })).toEqual({ state: 'yes' });
    expect(capWire({ state: 'no', why: 'x' })).toEqual({ state: 'no', why: 'x' });
    expect(capWire({ state: 'emulated', how: 'y' })).toEqual({ state: 'emulated', why: 'y' });
  });
});

describe('the route over the registry', () => {
  it('lists every registered adapter, default first, and a third one with no dashboard edit', async () => {
    setTestAdapters([echo()]);
    const { tools } = await buildRuntimeTools(listAdapters(), { home, limitMs: 50 });
    expect(tools.map((t) => t.id)).toEqual(listAdapters().map((a) => a.id));
    expect(tools.at(-1)).toMatchObject({ id: 'echo', label: 'Echo', ready: true });
    // Gemini carries the id stored data still holds.
    expect(tools.find((t) => t.id === 'gemini')?.storedIds).toContain('antigravity');
  });

  it('an adapter whose accounts() throws is listed not ready, and the others still answer', async () => {
    const broken = echo({ id: 'broken', accounts: async () => { throw new Error('no profile'); } });
    const { tools } = await buildRuntimeTools([broken, echo()], { home });
    expect(tools[0]).toMatchObject({ id: 'broken', ready: false, blocker: 'accounts: no profile', accounts: [], models: [] });
    expect(tools[1]).toMatchObject({ id: 'echo', ready: true });
  });

  it('an adapter whose models() throws or hangs is not ready, with the reason', async () => {
    const throws = echo({ id: 'throws', models: async () => { throw new Error('catalog unreadable'); } });
    const hangs = echo({ id: 'hangs', models: () => new Promise(() => undefined) });
    const { tools } = await buildRuntimeTools([throws, hangs], { home, limitMs: 20 });
    expect(tools[0]).toMatchObject({ ready: false, blocker: 'models: catalog unreadable' });
    expect(tools[1]).toMatchObject({ ready: false, blocker: 'models: did not answer in time' });
    expect(tools[1]!.accounts.length).toBe(2);
  });

  it('an adapter that throws synchronously still gets a row', async () => {
    const sync = echo({ id: 'sync', accounts: () => { throw new Error('boom'); } });
    const { tools } = await buildRuntimeTools([sync], { home });
    expect(tools[0]).toMatchObject({ id: 'sync', ready: false });
  });
});

describe('registration', () => {
  it('is served beside /api/agent/tools and is vault-agnostic like it', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'server', 'index.ts'), 'utf-8');
    expect(src).toContain("router.get('/api/agent-runtime/tools', handleAgentRuntimeTools);");
    expect(src).toMatch(/VAULT_AGNOSTIC_PREFIXES = \[[^\]]*'\/api\/agent-runtime\/tools'/);
  });
});
