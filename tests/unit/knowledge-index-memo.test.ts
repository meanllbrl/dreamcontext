import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Every page read the index makes, counted (a remembered page is not read again). */
const reads = { n: 0 };
vi.mock('../../src/lib/frontmatter.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/frontmatter.js')>();
  return { ...real, readFrontmatter: (...a: Parameters<typeof real.readFrontmatter>) => { reads.n++; return real.readFrontmatter(...a); } };
});

// The suite's setup files already loaded the frontmatter reader: load the index again, on the counted one.
vi.resetModules();
const { buildKnowledgeIndex, resetKnowledgeIndexMemo } = await import('../../src/lib/knowledge-index.js');

let root: string;
const page = (name: string, body: string) => `---\nname: ${name}\ndescription: d\ntags: [a]\n---\n\n${body}\n`;

beforeEach(() => {
  resetKnowledgeIndexMemo();
  root = mkdtempSync(join(tmpdir(), 'kidx-memo-'));
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  for (let i = 0; i < 5; i++) writeFileSync(join(root, 'knowledge', `p${i}.md`), page(`p${i}`, `body ${i}`));
  reads.n = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('knowledge index: a page is parsed again only when its file changed', () => {
  it('an unchanged brain is listed without reading a page; an edit, an add and a delete are seen', () => {
    const first = buildKnowledgeIndex(root);
    expect(first).toHaveLength(5);
    expect(reads.n).toBe(5);
    reads.n = 0;
    expect(buildKnowledgeIndex(root)).toEqual(first);
    expect(reads.n).toBe(0);

    const p2 = join(root, 'knowledge', 'p2.md');
    writeFileSync(p2, page('p2', 'edited body, longer than before'));
    utimesSync(p2, new Date(), new Date(Date.now() + 5_000));
    writeFileSync(join(root, 'knowledge', 'p9.md'), page('p9', 'new'));
    rmSync(join(root, 'knowledge', 'p0.md'));
    reads.n = 0;
    const after = buildKnowledgeIndex(root);
    expect(reads.n).toBe(2);
    expect(after.map((e) => e.slug)).toEqual(['p1', 'p2', 'p3', 'p4', 'p9']);
    expect(after.find((e) => e.slug === 'p2')?.content).toBe('edited body, longer than before');
  });

  it('a caller changing its rows does not change the remembered pages', () => {
    const rows = buildKnowledgeIndex(root);
    rows[0].tags.push('mutated');
    rows[0].name = 'changed';
    const again = buildKnowledgeIndex(root);
    expect(again[0].tags).toEqual(['a']);
    expect(again[0].name).toBe('p0');
  });
});
