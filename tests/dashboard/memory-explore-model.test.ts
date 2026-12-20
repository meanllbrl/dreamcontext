/**
 * Core's explorer, the pure part (plan core-tek-ekran C4): the six groups in order, the search
 * with Turkish folding, Related with D8's reasons only, the Back trail and the three levels.
 */
import { describe, it, expect } from 'vitest';
import {
  fold, groupItems, levelLabel, LEVEL_LABEL, linksOf, matchItems, popTrail, pushTrail, relatedOf, rowSub,
  searchable, START_KEY, type TrailEntry,
} from '../../dashboard/src/components/memory/explore/model.js';
import type { ChatTrace, ExploreIndex, ExploreItem, TraceItem } from '../../dashboard/src/hooks/useMemoryView.js';

const item = (over: Partial<ExploreItem> & { key: string }): ExploreItem => ({
  kind: 'Fact', group: 'facts', browse: true, title: over.key, sub: '', topic: 'general', topics: ['general'],
  paths: [], text: '', tags: [], updatedAt: '2026-12-01T00:00:00Z', waiting: false, ...over,
});

const index = (items: ExploreItem[]): ExploreIndex => ({
  version: 2, items, builtMs: 1,
  counts: { waiting: 0, generated: 0, rules: 0, facts: 0, project: 0 },
});

const tItem = (over: Partial<TraceItem>): TraceItem => ({
  key: null, kind: 'Task', title: 'x', via: 'recall', level: 'delivered', at: '2026-12-20T10:00:00Z', tokens: 10, times: 1, partial: false, ...over,
});

const chat = (items: TraceItem[]): ChatTrace => ({
  version: 2, id: 'c', title: 'Core', turns: 3, tokens: 100 + items.reduce((s, i) => s + i.tokens, 0),
  start: { tokens: 100, coreIds: [], at: '2026-12-20T09:59:00Z', partial: false, cancelled: false }, items, readMs: 0,
});

const IDX = index([
  item({ key: 'rule:a', kind: 'Preference', group: 'waiting', waiting: true, title: 'Önerileri görsel göster', paths: ['design/ui'], topics: ['design'], topic: 'design', updatedAt: '2026-12-10T00:00:00Z' }),
  item({ key: 'rule:b', kind: 'Rule', group: 'rules', title: 'Uygulamanın dili İngilizce', paths: ['design/ui'], topics: ['design'], topic: 'design', updatedAt: '2026-12-12T00:00:00Z' }),
  item({ key: 'doc:design/DESIGN', kind: 'Knowledge', group: 'generated', title: 'The design system', paths: ['design/ui'], topics: ['design'], topic: 'design', updatedAt: '2026-12-05T00:00:00Z' }),
  item({ key: 'doc:archive/old', kind: 'Knowledge', group: 'generated', browse: false, title: 'Old notes', text: 'çizim arşivi' }),
  item({ key: 'rec:r-1', kind: 'Decision', title: 'Memory V2 ships off' }),
  item({ key: 'rec:r-0', kind: 'Value', title: 'Apps: 10 per Mac', browse: false, status: 'Replaced' }),
  item({ key: 'core:0.soul.md', kind: 'Core file', group: 'project', title: 'Soul' }),
]);

describe('groupItems', () => {
  it('orders the six groups, Waiting for you first and only when something waits', () => {
    const g = groupItems(IDX, chat([tItem({ key: 'rule:b', kind: 'Rule' })]));
    expect(g.map((x) => x.title)).toEqual(['Waiting for you', 'Used in this chat', 'Generated memory', 'Rules & Preferences', 'Decisions & Facts', 'Project & people']);
    expect(g[1]!.rows[0]!.key).toBe(START_KEY);
    expect(g[1]!.rows[1]!.title).toBe('Uygulamanın dili İngilizce');
    const quiet = groupItems(index(IDX.items.filter((i) => !i.waiting)), undefined);
    expect(quiet.map((x) => x.id)).toEqual(['generated', 'rules', 'facts', 'project']);
  });
  it('does not browse archive pages or replaced records', () => {
    const keys = groupItems(IDX, undefined).flatMap((g) => g.rows.map((r) => r.key));
    expect(keys).not.toContain('doc:archive/old');
    expect(keys).not.toContain('rec:r-0');
  });
});

describe('matchItems', () => {
  const rows = searchable(IDX, chat([tItem({ key: 'task:core-x', title: 'Core işi' })]));
  it('folds Turkish: "ingilizce" finds "İngilizce", "cizim" finds "çizim"', () => {
    expect(fold('İngilizce Çizim ılık')).toBe('ingilizce cizim ilik');
    expect(matchItems(rows, 'ingilizce', '', '').map((r) => r.key)).toEqual(['rule:b']);
    expect(matchItems(rows, 'cizim', '', '').map((r) => r.key)).toEqual(['doc:archive/old']);
  });
  it('needs every word', () => {
    expect(matchItems(rows, 'memory ships', '', '').map((r) => r.key)).toEqual(['rec:r-1']);
    expect(matchItems(rows, 'memory nothing', '', '')).toEqual([]);
  });
  it('filters by type and topic; Replaced lists the old ones; tasks come from the chat', () => {
    expect(matchItems(rows, '', 'docs', '').map((r) => r.key)).toEqual(['doc:design/DESIGN']);
    expect(matchItems(rows, '', 'Replaced', '').map((r) => r.key)).toEqual(['rec:r-0']);
    expect(matchItems(rows, '', '', 'design').map((r) => r.key).sort()).toEqual(['doc:design/DESIGN', 'rule:a', 'rule:b']);
    expect(matchItems(rows, 'core', 'Task', '').map((r) => r.key)).toEqual(['task:core-x']);
  });
});

describe('relatedOf', () => {
  it('gives only D8 reasons and only items the index holds', () => {
    const doc = IDX.items.find((i) => i.key === 'doc:design/DESIGN')!;
    const rel = relatedOf(doc, doc.key, IDX, undefined, {
      body: 'See [[DESIGN]] and [[missing-page]] and [old](../archive/old.md).',
      backlinks: [{ kind: 'page', slug: 'archive/old' }, { kind: 'task', slug: 't' }],
    });
    expect(rel.map((r) => r.key)).toEqual(['doc:archive/old', 'rule:b', 'rule:a']);
    expect(rel[0]!.reason).toBe('Links to');
    expect(rel[1]!.reason).toBe('Same moment: design/ui');
    for (const r of rel) expect(r.reason).toMatch(/^(Replaces|Replaced by|Links to|Linked from|Same moment: .+|Came in with it)$/);
  });
  it('names the record chain and what came in the same turn', () => {
    const t = chat([tItem({ key: 'rec:r-1', kind: 'Decision' }), tItem({ key: 'rule:b', kind: 'Rule' }), tItem({ key: 'rule:a', at: '2026-12-20T11:00:00Z' })]);
    const rec = IDX.items.find((i) => i.key === 'rec:r-1')!;
    const rel = relatedOf(rec, rec.key, IDX, t, { replaces: ['r-0'] });
    expect(rel).toEqual([{ key: 'rec:r-0', reason: 'Replaces' }, { key: 'rule:b', reason: 'Came in with it' }]);
  });
  it('reads wikilinks and markdown links', () => {
    expect(linksOf('[[a/b|label]] [[c#h]] [x](knowledge/d.md) [y](https://e.com)')).toEqual(['a/b', 'c', 'd']);
  });
});

describe('trail', () => {
  it('push then pop restores query, filters and both scrolls', () => {
    const e: TrailEntry = { rowId: 'm|rule:b', key: 'rule:b', query: 'dil', kind: 'Rule', topic: 'design', listScroll: 340, readerScroll: 120 };
    const t = pushTrail([], e);
    const { trail, entry } = popTrail(t);
    expect(trail).toEqual([]);
    expect(entry).toEqual(e);
    expect(popTrail([]).entry).toBeNull();
  });
});

describe('levels', () => {
  it('has only the three provable levels and never claims a changed answer', () => {
    expect(Object.keys(LEVEL_LABEL)).toEqual(['delivered', 'opened', 'cited']);
    expect([levelLabel('delivered'), levelLabel('opened'), levelLabel('cited')]).toEqual(['Delivered', 'Opened by the agent', 'Cited in a reply']);
    for (const v of Object.values(LEVEL_LABEL)) expect(v.toLowerCase()).not.toContain('changed');
  });
  it('a chat row says its level and its read load', () => {
    const g = groupItems(IDX, chat([tItem({ key: 'rule:b', kind: 'Rule', tokens: 1234, level: 'cited' }), tItem({ key: 'rec:r-1', tokens: 0 })]));
    const rows = g.find((x) => x.id === 'chat')!.rows;
    expect(rowSub(rows[1]!)).toBe('Rule · Cited in a reply · ~1.2k tokens');
    expect(rowSub(rows[2]!)).toBe('Decision · Delivered · in the session start');
  });
});
