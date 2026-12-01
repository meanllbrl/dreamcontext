import { describe, it, expect } from 'vitest';
import { ALL_BOARDS, agoText, buildGallery, isAllBoards, sortBoards } from '../../dashboard/src/pages/whiteboards/galleryLogic';

const b = (slug: string, name: string, group?: string, updatedAt = '2026-11-20T10:00:00Z') => ({ slug, name, group, updatedAt, elements: 1 });
const BOARDS = [
  b('launch-plan', 'Launch plan', 'Product', '2026-11-24T10:00:00Z'),
  b('q1-prices', 'Q1 prices', 'Product/Experiments/Pricing', '2026-11-22T10:00:00Z'),
  b('annual', 'Annual vs monthly', 'Product/Experiments', '2026-11-23T10:00:00Z'),
  b('interviews', 'Customer interviews', 'Research'),
  b('brainstorm', 'Brainstorm'),
];

describe('All boards gallery', () => {
  it('the page sentinel can never be a real board slug', () => {
    expect(isAllBoards(ALL_BOARDS)).toBe(true);
    expect(isAllBoards('launch-plan')).toBe(false);
    expect(isAllBoards(null)).toBe(false);
    expect(/^[a-z0-9-]+$/.test(ALL_BOARDS)).toBe(false);
  });

  it('one section per top folder in the owner order, sub-folder boards inside with their path, then No folder', () => {
    const g = buildGallery(BOARDS, { recent: [], sort: 'name', groupOrder: ['Research', 'Product'], noFolder: 'No folder' });
    expect(g.sections.map((s) => s.label)).toEqual(['Research', 'Product', 'No folder']);
    const product = g.sections[1];
    expect(product.cards.map((c) => [c.board.slug, c.where])).toEqual([
      ['annual', 'Experiments'],
      ['launch-plan', null],
      ['q1-prices', 'Experiments / Pricing'],
    ]);
    expect(g.sections[2].key).toBe('');
    expect(g.total).toBe(5);
  });

  it('Recent follows the explorer list, drops boards that are gone and names the whole folder path', () => {
    const g = buildGallery(BOARDS, { recent: ['q1-prices', 'gone', 'brainstorm'], sort: 'opened', groupOrder: [], noFolder: 'No folder' });
    expect(g.recent.map((c) => [c.board.slug, c.where])).toEqual([['q1-prices', 'Product / Experiments / Pricing'], ['brainstorm', null]]);
  });

  it('sorts by last opened (recent first, then last edited), last edited, or name', () => {
    const slugs = (s: Parameters<typeof sortBoards>[1]) => sortBoards(BOARDS, s, ['interviews']).map((x) => x.slug);
    expect(slugs('opened')[0]).toBe('interviews');
    expect(slugs('opened').slice(1, 4)).toEqual(['launch-plan', 'annual', 'q1-prices']);
    expect(slugs('edited').slice(0, 3)).toEqual(['launch-plan', 'annual', 'q1-prices']);
    expect(slugs('name')).toEqual(['annual', 'brainstorm', 'interviews', 'launch-plan', 'q1-prices']);
  });

  it('speaks the page language and never throws on a bad date', () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    expect(agoText('2026-11-25T11:58:00Z', 'en', now)).toBe('2 minutes ago');
    expect(agoText('2026-11-24T12:00:00Z', 'tr', now)).toBe('dün');
    expect(agoText('nope', 'en', now)).toBe('');
    expect(agoText(undefined, 'en', now)).toBe('');
  });
});
