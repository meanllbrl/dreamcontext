import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  KnowledgeWriteError, clearBaseCache, createKnowledgePage, listKnowledgeTrash, parseFrontmatterUpdate,
  patchKnowledgeFrontmatter, readPageState, restoreKnowledgeTrash, saveKnowledgeBody, splitPage,
  trashKnowledgePage,
} from '../../src/lib/knowledge-write.js';
import { recordKnowledgeEdit } from '../../src/lib/change-tracker.js';
import { readSleepState } from '../../src/cli/commands/sleep.js';

let tmp: string;
let root: string;

function write(rel: string, text: string): void {
  const f = join(root, 'knowledge', rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, text);
}
const read = (rel: string) => readFileSync(join(root, 'knowledge', rel), 'utf-8');

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-kw-')));
  root = join(tmp, '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  clearBaseCache();
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Deterministic PRNG for the random-edit property test.
function rng(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}

describe('splitPage', () => {
  it('head + body is always the input; head holds BOM and fences exactly', () => {
    const cases = [
      '---\nname: a\n---\nbody\n',
      '﻿---\nname: a\n---\n\nbody',
      'no frontmatter\n---\nnot a head\n',
      '﻿just bom',
      '---\r\nname: crlf\r\n---\r\nbody\r\n',
      '---\nunclosed\nbody',
      '',
    ];
    for (const c of cases) {
      const { head, body } = splitPage(c);
      expect(head + body).toBe(c);
    }
    expect(splitPage('---\nname: a\n---\nbody\n').head).toBe('---\nname: a\n---\n');
    expect(splitPage('---\nunclosed\nbody').head).toBe('');
  });
});

describe('criterion 4: byte preservation over 100 random edits', () => {
  const variants = {
    withFm: '---\nid: k1\nname: "Odd: name"\ntags: [a, b]\nextra: { nested: 1 }\n---\n\n# Title\n\nSome text.\n',
    noFm: '# Title\n\nNo frontmatter here.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
    bom: '﻿---\nname: bom page\n---\nBody after a BOM.\n',
  };
  for (const [label, initial] of Object.entries(variants)) {
    it(`${label}: body saves keep head bytes, frontmatter saves keep body bytes`, () => {
      write('p.md', initial);
      const r = rng(label.length * 7919);
      for (let i = 0; i < 100; i++) {
        const before = readPageState(root, 'p');
        if (r() < 0.6) {
          const body = `${before.body}\nline ${i} ${Math.floor(r() * 1e6)}`;
          saveKnowledgeBody(root, 'p', { rev: before.rev, body });
          const after = readPageState(root, 'p');
          expect(after.head).toBe(before.head);
          expect(after.body).toBe(body);
        } else {
          const tags = [`t${i}`, `x${Math.floor(r() * 50)}`];
          patchKnowledgeFrontmatter(root, 'p', { tags, description: `desc ${i}` });
          const after = readPageState(root, 'p');
          expect(after.body).toBe(before.body);
        }
      }
      if (label === 'bom') expect(read('p.md').startsWith('﻿')).toBe(true);
    });
  }
});

describe('C3 body save', () => {
  const base = 'P1.\n\nP2.\n\nP3.\n';

  it('rev moved, different paragraphs: merged, nothing lost', () => {
    write('r.md', `---\nname: r\n---\n${base}`);
    const s0 = readPageState(root, 'r');
    writeFileSync(join(root, 'knowledge/r.md'), `---\nname: r\n---\n${base.replace('P3.', 'C3.')}`);
    const res = saveKnowledgeBody(root, 'r', { rev: s0.rev, baseBody: s0.body, body: base.replace('P1.', 'M1.') });
    expect(res.merged).toBe(true);
    expect(read('r.md')).toBe('---\nname: r\n---\nM1.\n\nP2.\n\nC3.\n');
  });

  it('same paragraph: 409 conflict, nothing written; Keep mine after a 2nd write keeps all of Claude', () => {
    write('r.md', base);
    const s0 = readPageState(root, 'r');
    const mine = 'M1.\n\nM2.\n\nP3.\n';
    writeFileSync(join(root, 'knowledge/r.md'), 'P1.\n\nC2.\n\nC3.\n');
    let err: KnowledgeWriteError | null = null;
    try { saveKnowledgeBody(root, 'r', { rev: s0.rev, baseBody: s0.body, body: mine }); } catch (e) { err = e as KnowledgeWriteError; }
    expect(err?.code).toBe('conflict');
    expect(read('r.md')).toBe('P1.\n\nC2.\n\nC3.\n');
    const x = err!.extra as { rev: string; theirs: string; merged: string; conflicts: Array<{ start: number; end: number; mine: string }> };
    expect(x.merged).toBe('M1.\n\nC2.\n\nC3.\n');
    // A second CLI write lands between the 409 and the click; the base cache is emptied.
    writeFileSync(join(root, 'knowledge/r.md'), 'P1.\n\nC2.\n\nC3 again.\n');
    clearBaseCache();
    const c = x.conflicts[0];
    const keep = x.merged.slice(0, c.start) + c.mine + x.merged.slice(c.end);
    saveKnowledgeBody(root, 'r', { rev: x.rev, baseBody: x.theirs, body: keep });
    expect(read('r.md')).toBe('M1.\n\nM2.\n\nC3 again.\n');
  });

  it('Use Claude\'s after a 2nd write keeps his paragraph 1 and both Claude writes', () => {
    write('r.md', base);
    const s0 = readPageState(root, 'r');
    writeFileSync(join(root, 'knowledge/r.md'), 'P1.\n\nC2.\n\nC3.\n');
    let x: any;
    try { saveKnowledgeBody(root, 'r', { rev: s0.rev, baseBody: s0.body, body: 'M1.\n\nM2.\n\nP3.\n' }); } catch (e) { x = (e as KnowledgeWriteError).extra; }
    writeFileSync(join(root, 'knowledge/r.md'), 'P1.\n\nC2.\n\nC3 again.\n');
    clearBaseCache();
    saveKnowledgeBody(root, 'r', { rev: x.rev, baseBody: x.theirs, body: x.merged });
    expect(read('r.md')).toBe('M1.\n\nC2.\n\nC3 again.\n');
  });

  it('a tag added mid-typing plus a CLI write in between: all survive', () => {
    write('r.md', `---\nname: r\ntags: []\n---\n${base}`);
    const s0 = readPageState(root, 'r');
    patchKnowledgeFrontmatter(root, 'r', { tags: ['new'] });
    const s1 = readPageState(root, 'r');
    writeFileSync(join(root, 'knowledge/r.md'), s1.head + base.replace('P3.', 'C3.'));
    saveKnowledgeBody(root, 'r', { rev: s0.rev, baseBody: s0.body, body: base.replace('P1.', 'M1.') });
    const out = read('r.md');
    expect(out).toContain('- new');
    expect(out.endsWith('M1.\n\nP2.\n\nC3.\n')).toBe(true);
  });

  it('diagram pages are read-only', () => {
    write('diagrams/b/b.excalidraw.md', '---\nname: b\n---\n# Excalidraw\n');
    write('data-structures/default.md', '---\nname: d\n---\n```sql\ncreate table x(a int);\n```\n');
    for (const slug of ['diagrams/b/b.excalidraw', 'data-structures/default']) {
      const s = readPageState(root, slug);
      expect(() => saveKnowledgeBody(root, slug, { rev: s.rev, body: 'x' })).toThrow(/read-only/);
    }
  });
});

describe('C4 PATCH validation', () => {
  it('rejects unknown keys, newlines and commas; dedupes tags', () => {
    expect(() => parseFrontmatterUpdate({ evil: 1 })).toThrow();
    expect(() => parseFrontmatterUpdate({ name: 'a\nb: c' })).toThrow();
    expect(() => parseFrontmatterUpdate({ tags: ['a,b'] })).toThrow();
    expect(() => parseFrontmatterUpdate({ name: '' })).toThrow();
    expect(parseFrontmatterUpdate({ tags: ['a', 'a', 'b'] }).tags).toEqual(['a', 'b']);
  });
});

describe('C5 create', () => {
  it('slugs from the title, one segment, unique, no new folder', () => {
    mkdirSync(join(root, 'knowledge/research'));
    expect(createKnowledgePage(root, '', 'Pricing notes', '').slug).toBe('pricing-notes');
    expect(createKnowledgePage(root, '', 'Pricing notes', '').slug).toBe('pricing-notes-2');
    expect(createKnowledgePage(root, 'research', 'A/B test notes', '').slug).toBe('research/a-b-test-notes');
    const today = new Date().toISOString().slice(0, 10);
    expect(createKnowledgePage(root, '', '🙂', '').slug).toBe(`untitled-${today}`);
    expect(createKnowledgePage(root, '', 'trash', '').slug).toBe('trash-2');
    expect(() => createKnowledgePage(root, 'nope', 'x', '')).toThrow();
    expect(() => createKnowledgePage(root, 'features', 'x', '')).toThrow();
  });

  it('a name with a quote and a newline adds no frontmatter key', () => {
    const { slug } = createKnowledgePage(root, '', 'Bad "name"\nstatus: shipped', 'body word thermal');
    const s = readPageState(root, slug);
    const keys = s.head.split('\n').filter((l) => /^[a-z]+:/.test(l)).map((l) => l.split(':')[0]);
    expect(keys.sort()).toEqual(['date', 'description', 'id', 'name', 'pinned', 'tags']);
    expect(s.body).toBe('body word thermal');
  });

  it('a create sent again with the same page id answers that page, never a second one (end review r2)', () => {
    const first = createKnowledgePage(root, '', '', 'One word', 'know_retry1234ab');
    expect(first.existed).toBeUndefined();
    const again = createKnowledgePage(root, '', '', 'One word and more', 'know_retry1234ab');
    expect(again.existed).toBe(true);
    expect(again.slug).toBe(first.slug);
    expect(readPageState(root, first.slug).body).toBe('One word');
    const today = new Date().toISOString().slice(0, 10);
    expect(existsSync(join(root, 'knowledge', `untitled-${today}-2.md`))).toBe(false);
    // Another id is another page; a malformed id is refused, not trusted into a regex.
    expect(createKnowledgePage(root, '', '', 'x', 'know_other12345').slug).toBe(`untitled-${today}-2`);
    expect(() => createKnowledgePage(root, '', '', 'x', 'know_.*')).toThrow();
    expect(() => createKnowledgePage(root, '', '', 'x', 'bad')).toThrow();
  });

  it('a symlink carrying the id is never answered', () => {
    write('real/elsewhere.md', '---\nid: know_symlink1234\nname: e\n---\ne\n');
    symlinkSync(join(root, 'knowledge/real/elsewhere.md'), join(root, 'knowledge/link.md'));
    const r = createKnowledgePage(root, '', 'Fresh', 'b', 'know_symlink1234');
    expect(r.existed).toBeUndefined();
    expect(r.slug).toBe('fresh');
  });
});

describe('C6 trash and restore', () => {
  it('kebab page, design/DESIGN and a feature PRD return to their own slugs', () => {
    write('kebab-page.md', '---\nname: k\n---\nk\n');
    write('design/DESIGN.md', '---\nname: D\n---\nd\n');
    write('features/bank-sync.md', '---\nname: Bank sync\ntype: feature\n---\nprd\n');
    for (const slug of ['kebab-page', 'design/DESIGN', 'features/bank-sync']) {
      const { id } = trashKnowledgePage(root, slug);
      expect(existsSync(join(root, 'knowledge', `${slug}.md`))).toBe(false);
      expect(listKnowledgeTrash(root).map((e) => e.slug)).toContain(slug);
      expect(restoreKnowledgeTrash(root, id).slug).toBe(slug);
      expect(existsSync(join(root, 'knowledge', `${slug}.md`))).toBe(true);
    }
    expect(read('.trash/.gitignore')).toBe('*\n');
  });

  it('a retaken slug restores as -restored in its own folder; a gone folder restores at the root', () => {
    write('research/notes.md', 'one');
    const { id } = trashKnowledgePage(root, 'research/notes');
    write('research/notes.md', 'retaken');
    expect(restoreKnowledgeTrash(root, id).slug).toBe('research/notes-restored');
    write('gone/x.md', 'x');
    const t2 = trashKnowledgePage(root, 'gone/x');
    rmSync(join(root, 'knowledge/gone'), { recursive: true });
    expect(restoreKnowledgeTrash(root, t2.id).slug).toBe('x');
  });

  it('a forged sidecar slug is refused; a bad id never joins a path', () => {
    write('a.md', 'a');
    const { id } = trashKnowledgePage(root, 'a');
    writeFileSync(join(root, 'knowledge/.trash', `${id}.json`), JSON.stringify({ slug: '../../escape', name: 'x', deletedAt: 'now' }));
    expect(() => restoreKnowledgeTrash(root, id)).toThrow();
    expect(() => restoreKnowledgeTrash(root, '../../x')).toThrow();
    expect(readdirSync(join(root, 'knowledge/.trash'))).toContain(`${id}.md`);
  });
});

describe('criterion 16: one change row per editing burst', () => {
  it('coalesces edits within 10 minutes, a later edit opens a new row', () => {
    const t0 = Date.parse('2026-11-25T10:00:00Z');
    recordKnowledgeEdit(root, 'knowledge/a.md', 'x', t0);
    recordKnowledgeEdit(root, 'knowledge/a.md', 'x', t0 + 60_000);
    recordKnowledgeEdit(root, 'knowledge/a.md', 'x', t0 + 9 * 60_000);
    expect(readSleepState(root).dashboard_changes?.filter((c) => c.target === 'knowledge/a.md')).toHaveLength(1);
    recordKnowledgeEdit(root, 'knowledge/a.md', 'x', t0 + 30 * 60_000);
    expect(readSleepState(root).dashboard_changes?.filter((c) => c.target === 'knowledge/a.md')).toHaveLength(2);
  });
});
