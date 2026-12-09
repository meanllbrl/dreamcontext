/**
 * Recap, hand-over and fresh turns list only what changed or still runs (talimat-yuku C3, K5):
 * live and stuck children, those with something open, old records with no row time, and rows that
 * moved during the absence (with a minute's grace); the rest fold into one line, and children=
 * keeps the total.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-recap-listing-home-`);
});

import { RECAP_FALLBACK_MS, RECAP_GRACE_MS, recapListed, recapSince, superEventText } from '../../src/lib/super/inbox.js';
import { emptySuperState, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';

const NOW = Date.parse('2026-12-10T09:00:00Z');
const H = 3600_000;
const sid = (n: number) => `c${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;

function state(children: Record<string, Record<string, unknown>>, extra: Partial<SuperState> = {}): SuperState {
  return { ...emptySuperState(), session: 'sup-1', enabled: true, children: children as SuperState['children'], ...extra };
}
const child = (n: number, extra: Record<string, unknown> = {}) => ({ sessionId: sid(n), brief: `job ${n}`, adopted: false, startedAt: NOW - 100 * H, row: 'done', rowAt: NOW - 90 * H, ...extra });
const recap = (extra: Partial<SuperQueueItem> = {}): SuperQueueItem => ({ id: 'q-recap', sessionId: 'sup-1', kind: 'recap', state: 'pending', createdAt: NOW, ...extra });

describe('recap listing', () => {
  it('220 children, 5 live, 2 stuck, 3 changed in a 48 h absence: 10 listed and one fold line', () => {
    const ch: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 220; i++) {
      const row = i < 5 ? 'working' : i < 7 ? 'stuck' : 'done';
      const rowAt = i < 10 ? NOW - 20 * H : NOW - (60 + i) * H;
      ch[sid(i)] = child(i, { row, rowAt });
    }
    const text = superEventText('/tmp/orbit/_dream_context', state(ch), recap({ awaySince: NOW - 48 * H }), NOW, 'b1');
    expect(text.split('\n')[0]).toBe('[super recap] item=q-recap children=220');
    const listed = text.split('\n').filter((l) => l.startsWith('- child='));
    expect(listed).toHaveLength(10);
    expect(text).toContain('- 210 older finished jobs, unchanged since he left: `dreamcontext super state` lists them');
    expect(listed.length + 210).toBe(220);
  });

  it('a row that moved just before away.since was set is listed (the grace)', () => {
    const s = state({ [sid(1)]: child(1, { rowAt: NOW - 48 * H - RECAP_GRACE_MS / 2 }) });
    expect(recapListed(s, sid(1), NOW - 48 * H, NOW)).toBe(true);
    const old = state({ [sid(2)]: child(2, { rowAt: NOW - 48 * H - 2 * RECAP_GRACE_MS }) });
    expect(recapListed(old, sid(2), NOW - 48 * H, NOW)).toBe(false);
  });

  it('an old record with no row time is listed; so is one with an open question or a debt', () => {
    expect(recapListed(state({ [sid(3)]: child(3, { rowAt: undefined }) }), sid(3), NOW - H, NOW)).toBe(true);
    const q = state({ [sid(4)]: child(4) }, { queue: [{ id: 'q4', sessionId: sid(4), kind: 'question', state: 'escalated', createdAt: NOW - 90 * H }] });
    expect(recapListed(q, sid(4), NOW - H, NOW)).toBe(true);
    const d = state({ [sid(5)]: child(5) }, { owed: [{ id: 'o5', kind: 'result', ref: 'abc123', seq: 1, at: NOW - 90 * H, child: sid(5), gist: 'x', nudges: 0 }] } as Partial<SuperState>);
    expect(recapListed(d, sid(5), NOW - H, NOW)).toBe(true);
  });

  it('since: the item\'s absence, else the last finished recap or hand-over, else the away mark, else a day', () => {
    expect(recapSince(state({}), recap({ awaySince: NOW - 5 * H }), NOW, () => null)).toBe(NOW - 5 * H);
    const done = state({}, { queue: [{ id: 'old', sessionId: 'sup-1', kind: 'handover', state: 'done', createdAt: NOW - 7 * H }] });
    expect(recapSince(done, recap(), NOW, () => null)).toBe(NOW - 7 * H);
    expect(recapSince(state({}), recap(), NOW, () => NOW - 3 * H)).toBe(NOW - 3 * H);
    expect(recapSince(state({}), recap(), NOW, () => null)).toBe(NOW - RECAP_FALLBACK_MS);
  });

  it('a hand-over asks for the row of every child listed, not of all of them', () => {
    const text = superEventText('/tmp/orbit/_dream_context', state({ [sid(6)]: child(6) }), { ...recap(), kind: 'handover', awaySince: NOW - H }, NOW, 'b1');
    expect(text).toContain('Write the row line of every child listed above now');
    expect(text).toContain('- 1 older finished job, unchanged since he left');
  });
});
