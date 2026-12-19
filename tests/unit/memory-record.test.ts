import { describe, it, expect } from 'vitest';
import {
  bulletId, bulletLead, bulletTitle, readLinks, recordOrder, severityRank, slugKey, splitBullets, type MemoryRecord,
} from '../../src/lib/memory-record.js';

describe('memory-record', () => {
  it('bulletId is deterministic, prefixed and sensitive to every part', () => {
    const a = bulletId('core/0.soul.md', 'Rules', 'never', 0);
    expect(a).toMatch(/^b-[0-9a-f]{10}$/);
    expect(bulletId('core/0.soul.md', 'Rules', 'never', 0)).toBe(a);
    expect(bulletId('core/0.soul.md', 'Rules', 'never', 1)).not.toBe(a);
    expect(bulletId('core/0.soul.md', 'Other', 'never', 0)).not.toBe(a);
    expect(bulletId('core/2.memory.md', 'Rules', 'never', 0)).not.toBe(a);
  });

  it('bulletLead takes the bold lead, else the first eight words, folded', () => {
    expect(bulletLead('- **Ship Small:** always.')).toBe('ship small');
    expect(bulletLead('- [2026-01-01] **Kararlı Çözüm** text')).toBe('kararli cozum');
    expect(bulletLead('- one two three four five six seven eight nine ten')).toBe('one two three four five six seven eight');
    expect(bulletLead('- Hello, world!')).toBe('hello world');
  });

  it('slugKey and bulletTitle stay short and readable', () => {
    expect(slugKey('Ship small, often!')).toBe('ship-small-often');
    expect(slugKey('')).toBe('untitled');
    expect(slugKey('a'.repeat(30) + ' ' + 'b'.repeat(40)).length).toBeLessThanOrEqual(60);
    expect(bulletTitle('**Bold lead** and more')).toBe('Bold lead');
    expect(bulletTitle('x '.repeat(80)).endsWith('…')).toBe(true);
  });

  it('splitBullets keeps headings, continuation lines and per-heading ordinals; skips frontmatter and fences', () => {
    const md = [
      '---', 'name: x', '- not a bullet', '---',
      '# Top', '', '## Rules', '',
      '- **Never** push.', '  continued here', '- **Never** deploy.',
      '', '```', '- inside a fence', '```', '',
      '## Other', '- **Never** again.', 'plain paragraph', '- last',
    ].join('\n');
    const b = splitBullets(md);
    expect(b.map((x) => [x.heading, x.lead, x.ordinal])).toEqual([
      ['Rules', 'never', 0], ['Rules', 'never', 1], ['Other', 'never', 0], ['Other', 'last', 0],
    ]);
    expect(b[0]!.text).toBe('**Never** push.\ncontinued here');
    expect(b[0]!.line).toBe(9);
  });

  it('readLinks keeps valid links and counts the rest', () => {
    expect(readLinks([{ kind: 'same', id: 'x' }, { kind: 'bad', id: 'y' }, 'z'])).toEqual({ links: [{ kind: 'same', id: 'x' }], bad: 2 });
    expect(readLinks(undefined)).toEqual({ links: [], bad: 0 });
    expect(readLinks('nope')).toEqual({ links: [], bad: 1 });
  });

  it('orders always, severity, type, id (decision 10)', () => {
    const r = (id: string, o: Partial<MemoryRecord>): MemoryRecord => ({
      id, title: id, key: id, paths: ['design'], unknownPaths: [], loadWhen: '', type: 'reference', scope: 'project',
      learnedBy: 'sleep', severity: 'normal', always: false, links: [], source: { file: 'x' }, status: 'active', text: '', eventLoaded: true, ...o,
    });
    const list = [
      r('e', { type: 'identity' }), r('d', { type: 'rule' }), r('c', { severity: 'critical' }),
      r('b', { always: true, severity: 'low' }), r('a', { type: 'rule' }),
    ].sort(recordOrder);
    expect(list.map((x) => x.id)).toEqual(['b', 'c', 'a', 'd', 'e']);
    expect(severityRank('critical')).toBe(0);
    expect(severityRank('low')).toBe(3);
  });
});
