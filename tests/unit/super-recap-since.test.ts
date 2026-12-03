/**
 * A `[super recap]` retells what moved while the owner was away. Children that finished or closed
 * before he left and did not move since are history he already saw: they are counted in one line,
 * not listed again (a long-lived Super had ~150 of them, ~30 KB in every recap). Synthetic state only.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { emptySuperState, type SuperChild, type SuperState } from '../../src/lib/super/types.js';
import { RECAP_SINCE_SLACK_MS, recapChildIds, superEventText } from '../../src/lib/super/inbox.js';
import { sanitizeSuperState } from '../../src/lib/super/store.js';

const ROOT = '/tmp/acme/_dream_context';
const SUPER = 'super-session';
const NOW = Date.UTC(2026, 0, 10, 12);
const LEFT = NOW - 3 * 3_600_000;

function child(id: string, row: SuperChild['row'], rowAt: number): SuperChild {
  return { sessionId: id, brief: `job ${id}`, adopted: false, startedAt: rowAt - 600_000, row, rowAt } as SuperChild;
}

function state(): SuperState {
  return {
    ...emptySuperState(), session: SUPER, enabled: true,
    children: {
      old1: child('old1', 'done', LEFT - 86_400_000),
      old2: child('old2', 'gone', LEFT - 7_200_000),
      edge: child('edge', 'done', LEFT - RECAP_SINCE_SLACK_MS + 1),
      fresh: child('fresh', 'done', LEFT + 60_000),
      run: child('run', 'working', LEFT - 86_400_000),
      ask: child('ask', 'asking', LEFT - 86_400_000),
      stuck: child('stuck', 'stuck', LEFT - 86_400_000),
    },
  };
}

beforeEach(() => _resetChatRegistry());

describe('the recap lists what moved while he was away', () => {
  it('keeps open rows and rows that moved since he left, drops finished history', () => {
    expect(recapChildIds(state(), LEFT, NOW).sort()).toEqual(['ask', 'edge', 'fresh', 'run', 'stuck']);
  });

  it('an item without awaySince (older build) lists every child, as before', () => {
    expect(recapChildIds(state(), undefined, NOW)).toHaveLength(7);
  });

  it('the text counts the dropped children in one line and keeps the total', () => {
    const text = superEventText(ROOT, state(), { id: 'q-r', sessionId: SUPER, kind: 'recap', state: 'pending', createdAt: NOW, awaySince: LEFT }, NOW);
    expect(text).toMatch(/^\[super recap\] item=q-r children=7/);
    expect(text).toContain('child=fresh');
    expect(text).toContain('child=run');
    expect(text).not.toContain('child=old1');
    expect(text).not.toContain('child=old2');
    expect(text).toContain('2 more children finished or closed before he left');
    expect(text).toContain('dreamcontext super state');
  });

  it('nothing dropped, no count line', () => {
    const text = superEventText(ROOT, state(), { id: 'q-r', sessionId: SUPER, kind: 'recap', state: 'pending', createdAt: NOW }, NOW);
    expect(text).toContain('child=old1');
    expect(text).not.toContain('before he left');
  });

  it('the store keeps awaySince on a recap item only', () => {
    const raw = { ...state(), queue: [
      { id: 'q-r', sessionId: SUPER, kind: 'recap', state: 'pending', createdAt: NOW, awaySince: LEFT },
      { id: 'q-d', sessionId: 'run', kind: 'done', state: 'pending', createdAt: NOW, awaySince: LEFT },
    ] };
    const clean = sanitizeSuperState(raw as unknown as SuperState);
    expect(clean.queue.find((q) => q.id === 'q-r')?.awaySince).toBe(LEFT);
    expect(clean.queue.find((q) => q.id === 'q-d')?.awaySince).toBeUndefined();
  });
});
