/**
 * D11 (plan codex-her-yerde): no undeclared capability on a non-default adapter. The panel reads an
 * undeclared key as `yes` (`capOf`, fail open) and the server reads it as `no` (`capability`), so a
 * key one non-default tool names and another leaves out would show a control the server refuses.
 * Union U = every key in `capabilities` and `surfaces` of every non-default adapter (the default
 * tool is the reference and is excluded; its own `card-chat` surface is covered by `cardChat`).
 */
import { describe, expect, it } from 'vitest';
import { capability, listAdapters } from '../../src/lib/agent-runtime/index.js';
import { capabilitiesWire } from '../../src/server/routes/agent-runtime.js';
import { capOf, type RuntimeTool } from '../../dashboard/src/lib/runtimeTools';

const adapters = listAdapters();
const nonDefault = adapters.slice(1);

function keysOf(a: (typeof adapters)[number]): string[] {
  return [...new Set([...Object.keys(a.capabilities.capabilities ?? {}), ...Object.keys(a.capabilities.surfaces ?? {})])].sort();
}

const U = [...new Set(nonDefault.flatMap(keysOf))].sort();

describe('capability keys union (D11)', () => {
  it('has at least two non-default adapters to compare', () => {
    expect(nonDefault.length).toBeGreaterThanOrEqual(2);
  });

  for (const a of nonDefault) {
    it(`${a.id} declares exactly U`, () => {
      expect(keysOf(a)).toEqual(U);
    });
  }

  it('panel capOf equals the server capability for every (tool, key) the tools route returns', () => {
    const tools: RuntimeTool[] = adapters.map((a) => ({
      id: a.id, label: a.label, vendor: a.vendor, storedIds: [...a.storedIds], ready: true,
      capabilities: capabilitiesWire(a), accounts: [], models: [],
    }) as RuntimeTool);
    let checked = 0;
    for (const t of tools) {
      for (const key of Object.keys(t.capabilities)) {
        expect({ tool: t.id, key, state: capOf(t.id, key, tools).state }).toEqual({ tool: t.id, key, state: capability(t.id, key).state });
        checked++;
      }
    }
    for (const a of nonDefault) {
      for (const key of U) {
        expect({ tool: a.id, key, state: capOf(a.id, key, tools).state }).toEqual({ tool: a.id, key, state: capability(a.id, key).state });
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
