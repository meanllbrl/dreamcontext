/**
 * The People & permissions page sends a change with the owner key exactly when the server's own
 * rule says it lets more be shared (slack-izin-profili G2): the page's copy of `widens` never
 * drifts from `src/lib/access/profiles.ts`. Fictional people only.
 */
import { describe, expect, it } from 'vitest';
import { widens as serverWidens, type AccessStore, type AccessChange as ServerChange } from '../../src/lib/access/profiles.js';
import { widens as pageWidens, tickedToolState, type AccessPeople } from '../../dashboard/src/lib/accessRules.js';

const store: AccessStore = {
  v: 1,
  tools: ['mcp__neonbi__get_app_metrics'],
  people: {
    'tg:1': { id: 'tg:1', label: 'Can', carrier: 'telegram', status: 'allowed', since: 1, seen: ['Ürün ekibi'], lines: [
      { id: 'aaaaaaaa', kind: 'grant', text: 'uygulama metrikleri', source: 'card', at: 1 },
      { id: 'bbbbbbbb', kind: 'refusal', text: 'gelir', source: 'card', at: 1 },
    ] },
    'tg:2': { id: 'tg:2', label: 'Ece', carrier: 'telegram', status: 'silent', since: 1, seen: [], lines: [] },
    'tg:3': { id: 'tg:3', label: 'Ali', carrier: 'telegram', status: 'asked', since: 1, seen: [], lines: [] },
  },
};
const page: AccessPeople = { people: Object.values(store.people), tools: store.tools, tamper: false };

const changes: ServerChange[] = [
  { op: 'add-line', person: 'tg:1', kind: 'grant', text: 'x' },
  { op: 'add-line', person: 'tg:1', kind: 'refusal', text: 'x' },
  { op: 'remove-line', person: 'tg:1', line: 'aaaaaaaa' },
  { op: 'remove-line', person: 'tg:1', line: 'bbbbbbbb' },
  ...(['tg:1', 'tg:2', 'tg:3'] as const).flatMap((person) => (['asked', 'allowed', 'silent'] as const).map((status) => ({ op: 'status' as const, person, status }))),
  { op: 'delete', person: 'tg:1' },
  { op: 'tools', tools: [] },
  { op: 'tools', tools: ['mcp__neonbi__get_app_metrics'] },
  { op: 'tools', tools: ['mcp__neonbi__get_app_metrics', 'mcp__neonbi__update_budget'] },
];

describe('the page\'s widen rule', () => {
  it('matches the server for every change the page can send', () => {
    for (const c of changes) expect(pageWidens(c as Parameters<typeof pageWidens>[0], page), JSON.stringify(c)).toBe(serverWidens(store, c));
  });
});

describe('a ticked tool missing from the listing', () => {
  const full = 'mcp__neonbi__get_app_metrics';
  it('is only "couldn\'t check" while the listing is not in, or when its server could not list', () => {
    expect(tickedToolState(full, undefined)).toBe('unchecked');
    expect(tickedToolState(full, [{ server: 'neonbi', ok: false, error: 'timeout' }])).toBe('unchecked');
  });
  it('is gone only on a finished listing: its tool left a server that listed, or its server left', () => {
    expect(tickedToolState(full, [{ server: 'neonbi', ok: true, tools: [] }])).toBe('toolGone');
    expect(tickedToolState(full, [{ server: 'posthog', ok: true, tools: [] }])).toBe('gone');
    expect(tickedToolState(full, [])).toBe('gone');
  });
  it('picks the longest server name that prefixes the tool', () => {
    expect(tickedToolState('mcp__neon__bi__x', [{ server: 'neon', ok: true, tools: [] }, { server: 'neon__bi', ok: false, error: 'x' }])).toBe('unchecked');
  });
});
