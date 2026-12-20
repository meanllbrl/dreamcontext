/**
 * The memory views' pure pieces (plan hafiza-v2-arayuz W2): the Records filters, the Rules list
 * order, the short times and the reach sentence the drawer shows.
 */
import { describe, it, expect } from 'vitest';
import { filterRecords, flattenRules, waitsForYou } from '../../dashboard/src/components/memory/memoryModel.js';
import type { RecordRow, RuleRow } from '../../dashboard/src/hooks/useMemoryView.js';

const row = (over: Partial<RecordRow>): RecordRow => ({
  id: 'r-1', kind: 'fact', text: 'A fact', status: 'current', scope: 'project', reach: 'asked', paths: [],
  updatedAt: '2026-12-10T00:00:00Z', inCore: false, forYou: false, ...over,
});

describe('filterRecords', () => {
  const rows = [
    row({ id: 'r-a', kind: 'fact', text: 'Apps: 25 live per Mac' }),
    row({ id: 'r-b', kind: 'value', status: 'replaced', text: 'Apps: 10 live per Mac' }),
    row({ id: 'r-c', kind: 'alert', status: 'waiting', text: 'Which rule stays?', forYou: true }),
    row({ id: 'r-f', kind: 'alert', status: 'waiting', text: 'For Kerem: which tutor?', forYou: false }),
    row({ id: 'r-d', kind: 'alert', status: 'answered', text: 'Old question' }),
    row({ id: 'r-e', kind: 'decision', text: 'Memory V2 ships off' }),
  ];
  it('Current keeps live records and open alerts', () => {
    expect(filterRecords(rows, 'all', 'current', '').map((r) => r.id)).toEqual(['r-a', 'r-c', 'r-f', 'r-e']);
  });
  it('Replaced keeps replaced records and answered alerts', () => {
    expect(filterRecords(rows, 'all', 'replaced', '').map((r) => r.id)).toEqual(['r-b', 'r-d']);
  });
  it('Waiting for you is the open questions this person may answer, as the server counts them', () => {
    expect(filterRecords(rows, 'waiting', 'all', '').map((r) => r.id)).toEqual(['r-c']);
    expect(waitsForYou(rows.find((r) => r.id === 'r-f')!)).toBe(false);
  });
  it('a kind chip and a search narrow together, on text or id', () => {
    expect(filterRecords(rows, 'value', 'all', 'apps').map((r) => r.id)).toEqual(['r-b']);
    expect(filterRecords(rows, 'all', 'all', 'R-E').map((r) => r.id)).toEqual(['r-e']);
  });
});

describe('flattenRules', () => {
  const rule = (id: string, status: RuleRow['status'], updatedAt: string): RuleRow => ({ id, text: id, status, reach: 'message', paths: [], updatedAt });
  it('lists every layer, newest first, proposed last, member kept', () => {
    const out = flattenRules([
      { layer: 'person', rows: [rule('p1', 'active', '2026-12-01'), rule('p2', 'proposed', '2026-12-17')] },
      { layer: 'project', rows: [rule('j1', 'active', '2026-12-10')] },
      { layer: 'member', member: 'darwin', rows: [rule('m1', 'active', '2026-12-05')] },
    ]);
    expect(out.map((r) => r.id)).toEqual(['j1', 'm1', 'p1', 'p2']);
    expect(out.find((r) => r.id === 'm1')?.member).toBe('darwin');
    expect(out.find((r) => r.id === 'p2')?.layer).toBe('person');
  });
});

describe('shared words', async () => {
  const { ago, reachSentence } = await import('../../dashboard/src/components/memory/shared.js');
  it('ago reads today, days, weeks, months', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(ago('2026-12-17T01:00:00Z', now)).toBe('today');
    expect(ago('2026-12-15T12:00:00Z', now)).toBe('2 d');
    expect(ago('2026-12-03T12:00:00Z', now)).toBe('2 w');
    expect(ago('2026-09-17T12:00:00Z', now)).toBe('3 mo');
    expect(ago('nonsense', now)).toBe('');
  });
  it('reachSentence uses the path tree words', () => {
    const tree = { engineering: { release: 'when releasing, pushing, deploying or publishing' } };
    expect(reachSentence(row({ reach: 'path', paths: ['engineering/release'] }), tree)).toBe('When releasing, pushing, deploying or publishing');
    expect(reachSentence(row({ reach: 'core', inCore: true }))).toBe('Every session (it fits the core)');
    expect(reachSentence(row({ status: 'replaced' }))).toMatch(/newer record/);
  });
});
