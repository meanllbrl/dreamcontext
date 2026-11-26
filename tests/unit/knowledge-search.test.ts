/**
 * Knowledge's instant search (knowledge-jakob C12): title before tags before text, Turkish folded,
 * one typo forgiven only for words of 4+ characters, the match cut out as text.
 */
import { describe, expect, it } from 'vitest';
import { matchWord, searchKnowledge, withinOneEdit } from '../../dashboard/src/pages/knowledge/knowledgeSearch.js';
import { recentPages, shortAgo, tagCounts, moveTargets, editedBy } from '../../dashboard/src/pages/knowledge/knowledgeModel.js';

const page = (slug: string, name: string, extra: { tags?: string[]; content?: string; description?: string; pinned?: boolean } = {}) =>
  ({ slug, name, tags: extra.tags ?? [], content: extra.content ?? '', description: extra.description ?? '', pinned: extra.pinned ?? false });

describe('searchKnowledge', () => {
  const pages = [
    page('notes', 'Notes', { content: 'The pricing review is on Friday.' }),
    page('pricing', 'Pricing'),
    page('plans', 'Plans', { tags: ['pricing'] }),
  ];

  it('a typo still finds the page, its title first, then its tag, then its text', () => {
    const hits = searchKnowledge(pages, 'pricng');
    expect(hits.map((h) => h.page.slug)).toEqual(['pricing', 'plans', 'notes']);
    expect(hits.map((h) => h.field)).toEqual(['title', 'tags', 'body']);
  });

  it('folds Turkish both ways and lights the text as written', () => {
    const hits = searchKnowledge([page('g', 'Görüşmeler, Kasım')], 'gorusme');
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toEqual({ before: '', mark: 'Görüşme', after: 'ler, Kasım' });
    expect(searchKnowledge([page('i', 'İstanbul ofisi')], 'istanbul')).toHaveLength(1);
  });

  it('a typo is forgiven only in words of 4+ characters', () => {
    expect(matchWord('cat', 'cst')).toBeNull();
    expect(matchWord('pricing', 'pricng')).not.toBeNull();
    expect(withinOneEdit('form', 'from')).toBe(true);
    expect(withinOneEdit('abcd', 'abxy')).toBe(false);
  });

  it('every word must match; an empty query matches nothing; a pinned page breaks a tie', () => {
    expect(searchKnowledge(pages, 'pricing friday').map((h) => h.page.slug)).toEqual(['notes']);
    expect(searchKnowledge(pages, '   ')).toEqual([]);
    const tie = searchKnowledge([page('a', 'Roadmap A'), page('b', 'Roadmap B', { pinned: true })], 'roadmap');
    expect(tie[0].page.slug).toBe('b');
  });

  it('a body snippet is cut around the match on its own line', () => {
    const long = `# Head\n${'x '.repeat(60)}the receipt total ${'y '.repeat(60)}\nnext`;
    const [h] = searchKnowledge([page('r', 'R', { content: long })], 'receipt');
    expect(h.snippet?.mark).toBe('receipt');
    expect(h.snippet?.before.startsWith('…')).toBe(true);
    expect(h.snippet?.after.endsWith('…')).toBe(true);
    expect(h.snippet?.after).not.toContain('next');
  });
});

describe('knowledgeModel', () => {
  const now = Date.UTC(2026, 10, 25, 12);
  it('Recent is what was edited in the last 7 days, newest first, with no count cap', () => {
    const list = Array.from({ length: 30 }, (_, i) => ({ slug: `p${i}`, mtime: now - i * 3600_000 }));
    list.push({ slug: 'old', mtime: now - 8 * 86_400_000 });
    const r = recentPages(list, now);
    expect(r).toHaveLength(30);
    expect(r[0].slug).toBe('p0');
  });

  it('shortAgo is quiet and Turkish-aware', () => {
    expect(shortAgo(now - 2 * 60_000, now, 'en')).toBe('2 min');
    expect(shortAgo(now - 3 * 86_400_000, now, 'tr')).toBe('3 g');
    expect(shortAgo(now - 10_000, now, 'tr')).toBe('şimdi');
  });

  it('Move to never offers features or a board wrapper; tags count pages; Edited reads the saved rev', () => {
    const targets = moveTargets([{ slug: 'features/a' }, { slug: 'research/b' }, { slug: 'diagrams/x/x.excalidraw' }, { slug: 'top' }]);
    expect(targets).toContain('');
    expect(targets).toContain('research');
    expect(targets.some((t) => t.startsWith('features'))).toBe(false);
    expect(targets).not.toContain('diagrams/x');
    expect(tagCounts([{ tags: ['a', 'b'] }, { tags: ['a'] }])).toEqual([{ tag: 'a', count: 2 }, { tag: 'b', count: 1 }]);
    expect(editedBy('r1', 'r1')).toBe('you');
    expect(editedBy('r2', 'r1')).toBe('claude');
    expect(editedBy('r2', null)).toBe('claude');
  });
});

describe('search cost on a big brain (end review: per-keystroke fold)', () => {
  // ~6.4 MB like the owner's brain: 320 pages of ~20 KB, varied words, some Turkish.
  const vocab = ['recall', 'budget', 'sleep', 'snapshot', 'pricing', 'çalışma', 'görev', 'İstanbul', 'merge', 'paragraph', 'whiteboard', 'agent', 'telegram', 'şablon', 'review', 'criteria'];
  const pages = Array.from({ length: 320 }, (_, i) => {
    let content = '';
    let n = i * 7919;
    while (content.length < 20_000) { n = (n * 1103515245 + 12345) % 2147483648; content += `${vocab[n % vocab.length]}${n % 97} `; if (n % 13 === 0) content += '\n'; }
    return { slug: `p${i}`, name: `Page ${i}`, tags: ['t'], content, description: '' };
  });
  pages.push({ slug: 'pricing', name: 'Pricing', tags: ['money'], content: 'Free and Pro.', description: '' });
  pages.push({ slug: 'diagrams/x.excalidraw', name: 'Board', tags: [], content: '{"elements":[{"text":"zebrastripe"}]}', description: '' });

  it('each keystroke after the first search stays well under the 1 s the review measured', () => {
    searchKnowledge(pages, 'warm');
    const times: number[] = [];
    for (const q of ['p', 'pr', 'pri', 'pric', 'pricn', 'pricng', 'recall budget', 'çalış']) {
      const t0 = performance.now();
      const hits = searchKnowledge(pages, q);
      times.push(performance.now() - t0);
      if (q === 'pricng') expect(hits[0].page.slug).toBe('pricing');
    }
    expect(Math.max(...times)).toBeLessThan(250);
  });

  it('a board page is not searched through its scene JSON', () => {
    expect(searchKnowledge(pages, 'zebrastripe')).toEqual([]);
  });
});
