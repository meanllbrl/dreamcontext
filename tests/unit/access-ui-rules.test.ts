/**
 * The People & permissions page sends a change with the owner key exactly when the server's own
 * rule says it lets more be shared (slack-izin-profili G2): the page's copy of `widens` never
 * drifts from `src/lib/access/profiles.ts`. Fictional people only.
 */
import { describe, expect, it } from 'vitest';
import { widens as serverWidens, type AccessStore, type AccessChange as ServerChange } from '../../src/lib/access/profiles.js';
import { widens as pageWidens, type AccessPeople } from '../../dashboard/src/lib/accessRules.js';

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
