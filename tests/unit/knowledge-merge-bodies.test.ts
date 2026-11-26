import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepMine, mergeKnowledgeBodies, tokenizeBlocks } from '../../src/lib/knowledge-merge-bodies.js';

const P1 = 'Paragraph one is here.';
const P2 = 'Paragraph two reads receipts at 30 degrees.';
const P3 = 'Paragraph three is the last.';
const base = `${P1}\n\n${P2}\n\n${P3}\n`;

// Real markdown pages from this repo (tables, fences with blank lines inside, long prose).
const REAL = ['README.md', 'skill/references/knowledge-and-recall.md', 'CHANGELOG.md']
  .map((f) => { try { return readFileSync(join(process.cwd(), f), 'utf-8'); } catch { return ''; } })
  .filter((t) => t.length > 200);

describe('tokenizeBlocks', () => {
  it('joins back to the exact bytes, separators kept', () => {
    for (const t of [base, '', 'a', 'a\n\n\n  \nb\r\n\r\nc', ...REAL]) {
      expect(tokenizeBlocks(t).join('')).toBe(t);
    }
  });
});

describe('mergeKnowledgeBodies', () => {
  it('different paragraphs: no conflict, every edit kept', () => {
    const mine = base.replace(P1, 'Mine one.');
    const theirs = base.replace(P3, 'Theirs three.');
    const r = mergeKnowledgeBodies(base, mine, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.merged).toBe(`Mine one.\n\n${P2}\n\nTheirs three.\n`);
  });

  it('same paragraph: one conflict range holding theirs; Keep mine / Use Claude\'s', () => {
    const mine = base.replace(P1, 'Mine one.').replace(P2, 'Mine two.');
    const theirs = base.replace(P2, 'Theirs two at 45.').replace(P3, 'Theirs three.');
    const r = mergeKnowledgeBodies(base, mine, theirs);
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0];
    expect(r.merged.slice(c.start, c.end)).toBe('Theirs two at 45.');
    expect(c.mine).toBe('Mine two.');
    // Use Claude's = merged as is: his 1 + Claude's 2 + Claude's 3.
    expect(r.merged).toBe('Mine one.\n\nTheirs two at 45.\n\nTheirs three.\n');
    // Keep mine: his 1 + his 2 + Claude's 3.
    expect(keepMine(r.merged, r.conflicts)).toBe('Mine one.\n\nMine two.\n\nTheirs three.\n');
  });

  it('identical changes on both sides merge cleanly', () => {
    const both = base.replace(P2, 'Same.');
    expect(mergeKnowledgeBodies(base, both, both)).toEqual({ merged: both, conflicts: [] });
  });

  it('a later second Claude write merges against the true ancestor (theirs as base)', () => {
    // After a 409 the client re-sends with baseBody = theirs (the body at the named rev).
    const mine = base.replace(P1, 'Mine one.').replace(P2, 'Mine two.');
    const theirs1 = base.replace(P2, 'T2.').replace(P3, 'T3.');
    const r1 = mergeKnowledgeBodies(base, mine, theirs1);
    const choice = keepMine(r1.merged, r1.conflicts);
    const theirs2 = theirs1.replace('T3.', 'T3 again.');
    const r2 = mergeKnowledgeBodies(theirs1, choice, theirs2);
    expect(r2.conflicts).toEqual([]);
    expect(r2.merged).toBe('Mine one.\n\nMine two.\n\nT3 again.\n');
  });

  it('real pages: an edit at the top and one at the bottom merge byte-exact', () => {
    for (const page of REAL) {
      const blocks = tokenizeBlocks(page);
      const first = blocks.findIndex((b) => b.trim().length > 0 && !/^\n/.test(b));
      let last = blocks.length - 1;
      while (last > first && !blocks[last].trim()) last--;
      if (last <= first + 2) continue;
      const mineArr = [...blocks]; mineArr[first] = `${mineArr[first]} (mine)`;
      const theirsArr = [...blocks]; theirsArr[last] = `${theirsArr[last]} (theirs)`;
      const expected = [...blocks]; expected[first] = mineArr[first]; expected[last] = theirsArr[last];
      const r = mergeKnowledgeBodies(page, mineArr.join(''), theirsArr.join(''));
      expect(r.conflicts).toEqual([]);
      expect(r.merged).toBe(expected.join(''));
    }
  });

  it('inserting a paragraph and editing a far one both survive', () => {
    const mine = base.replace(`${P1}\n\n`, `${P1}\n\nNew paragraph.\n\n`);
    const theirs = base.replace(P3, 'T3.');
    const r = mergeKnowledgeBodies(base, mine, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.merged).toBe(`${P1}\n\nNew paragraph.\n\n${P2}\n\nT3.\n`);
  });
});
