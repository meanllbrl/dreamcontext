/**
 * The Knowledge editor's pure rules (knowledge-jakob W3): blocks (fence-aware), moving a block,
 * when the `/` menu and the `[[` picker open, and how picker rows rank.
 */
import { describe, expect, it } from 'vitest';
import {
  blockAt, blocksOf, filterSlash, linkInsert, linkQuery, moveBlock, pickLinks, slashQuery, SLASH_ITEMS,
  type LinkTarget,
} from '../../dashboard/src/pages/knowledge/editorLogic.js';

const text = '## Reads\n\nPrinted receipts.\nAny angle.\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n- Faded\n- Handwritten\n';

describe('blocksOf', () => {
  it('splits on blank lines and keeps a fence whole, blank lines inside included', () => {
    const blocks = blocksOf(text).map((b) => text.slice(b.from, b.to));
    expect(blocks).toEqual(['## Reads', 'Printed receipts.\nAny angle.', '```js\nconst a = 1;\n\nconst b = 2;\n```', '- Faded\n- Handwritten']);
  });
  it('an empty text has no blocks', () => {
    expect(blocksOf('')).toEqual([]);
    expect(blocksOf('\n\n')).toEqual([]);
  });
});

describe('blockAt', () => {
  it('finds the block under the caret, or the one before a blank line', () => {
    const at = text.indexOf('Any angle');
    expect(text.slice(blockAt(text, at)!.from, blockAt(text, at)!.to)).toBe('Printed receipts.\nAny angle.');
    const blank = text.indexOf('\n\nPrinted') + 1;
    expect(text.slice(blockAt(text, blank)!.from, blockAt(text, blank)!.to)).toBe('## Reads');
  });
});

describe('moveBlock', () => {
  const t = 'A\n\nB\n\nC\n';
  const [a, b, c] = blocksOf(t);
  it('moves a block after another, keeping each block\'s bytes', () => {
    expect(moveBlock(t, a, c, 'after')?.text).toBe('B\n\nC\n\nA\n');
    expect(moveBlock(t, c, a, 'before')?.text).toBe('C\n\nA\n\nB\n');
  });
  it('a move to where the block already is changes nothing', () => {
    expect(moveBlock(t, a, a, 'after')).toBeNull();
    expect(moveBlock(t, a, b, 'before')).toBeNull();
  });
  it('a fence moves whole', () => {
    const bl = blocksOf(text);
    const r = moveBlock(text, bl[2], bl[0], 'before')!;
    expect(r.text.startsWith('```js\nconst a = 1;\n\nconst b = 2;\n```\n\n## Reads')).toBe(true);
    expect(r.at).toBe(0);
  });
});

describe('the / menu', () => {
  it('opens only at the start of a line', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('  /tab')).toBe('tab');
    expect(slashQuery('a /tab')).toBeNull();
    expect(slashQuery('https://x')).toBeNull();
  });
  it('filters by English and Turkish words', () => {
    expect(filterSlash('tab').map((i) => i.id)).toEqual(['table']);
    expect(filterSlash('başlık').map((i) => i.id)).toEqual(['heading']);
    expect(filterSlash('').length).toBe(SLASH_ITEMS.length);
  });
  it('inserts what the plan names, caret inside', () => {
    const todo = SLASH_ITEMS.find((i) => i.id === 'todo')!;
    expect(todo.insert.slice(0, todo.caret)).toBe('- [ ] ');
    const code = SLASH_ITEMS.find((i) => i.id === 'code')!;
    expect(code.insert).toBe('```\n\n```');
  });
});

describe('the [[ picker', () => {
  it('opens after an unclosed [[', () => {
    expect(linkQuery('See [[pri')).toBe('pri');
    expect(linkQuery('See [[')).toBe('');
    expect(linkQuery('See [[pricing]] and')).toBeNull();
    expect(linkQuery('no link')).toBeNull();
  });
  const targets: LinkTarget[] = [
    { kind: 'task', slug: 'price-change', name: 'Price change' },
    { kind: 'page', slug: 'pricing', name: 'Pricing', pinned: true },
    { kind: 'feature', slug: 'features/print', name: 'Print' },
    { kind: 'board', slug: 'pricing-map', name: 'Pricing map' },
    { kind: 'page', slug: 'competitors', name: 'Competitors' },
  ];
  it('offers pages, features, tasks and boards, pinned page first', () => {
    const rows = pickLinks(targets, 'pri');
    expect(rows[0].slug).toBe('pricing');
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(['page', 'feature', 'task', 'board']));
    expect(rows.some((r) => r.slug === 'competitors')).toBe(false);
  });
  it('forgives one typo in a 4+ letter query', () => {
    expect(pickLinks(targets, 'pricng')[0].slug).toBe('pricing');
  });
  it('a pick is a closed link to the slug', () => {
    expect(linkInsert('pricing')).toBe('[[pricing]]');
  });
});
