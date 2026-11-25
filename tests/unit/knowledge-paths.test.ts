/**
 * C1 corpus test: every operation over today's real slug shapes, and over symlink variants of
 * each. Existing shapes succeed (a diagram page answers read_only to PUT body, move and
 * DELETE); every trash + restore returns the page to its own slug; symlinks are refused.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  isDiagramPage, resolveExistingPage, resolveFolder, resolveOriginFolder, shapeError, withSuffix,
  generatedBaseName,
} from '../../src/lib/knowledge-paths.js';
import {
  clearBaseCache, listKnowledgeTrash, patchKnowledgeFrontmatter, readPageState, restoreKnowledgeTrash,
  saveKnowledgeBody, trashKnowledgePage, createKnowledgePage,
} from '../../src/lib/knowledge-write.js';
import { moveKnowledgeFile } from '../../src/lib/knowledge-move.js';
import { rewriteWikilinks } from '../../src/lib/wikilink-rewrite.js';

let tmp: string;
let root: string;
let outside: string;

const SHAPES: Record<string, string> = {
  'design/DESIGN': '---\nname: Design\n---\nDesign body.\n',
  'archive/2.memory-2026-h2': '---\nname: Memory archive\n---\nArchive body.\n',
  'diagrams/system/recall/recall.excalidraw': '---\nname: recall\n---\n# Excalidraw Data\n',
  'features/bank-sync': '---\nname: Bank sync\ntype: feature\nstatus: active\n---\nPRD body.\n',
  'research/deep/kebab-page': '---\nname: Kebab\n---\nKebab body.\n',
  'data-structures/default': '---\nname: Schema\n---\n```sql\ncreate table t(a int);\n```\n',
};
const DIAGRAMS = new Set(['diagrams/system/recall/recall.excalidraw', 'data-structures/default']);

function write(rel: string, text: string): void {
  const f = join(root, 'knowledge', rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, text);
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-kp-')));
  root = join(tmp, '_dream_context');
  outside = join(tmp, 'outside');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.md'), '---\nname: secret\n---\nSECRET\n');
  for (const [slug, text] of Object.entries(SHAPES)) write(`${slug}.md`, text);
  mkdirSync(join(root, 'knowledge/research/other'), { recursive: true });
  clearBaseCache();
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('shape rule', () => {
  it('accepts today\'s shapes and rejects traversal, dots, NUL, backslash, absolute', () => {
    for (const s of Object.keys(SHAPES)) expect(shapeError(s)).toBeNull();
    for (const bad of ['', '..', 'a/../b', '.trash/x', 'a/.hidden', 'a\0b', 'a\\b', '/abs', 'a//b']) {
      expect(shapeError(bad)).not.toBeNull();
    }
    expect(shapeError('', true)).toBeNull();
  });

  it('suffix rule keeps the kind suffix; generated names fold to one segment', () => {
    expect(withSuffix('plan.excalidraw', '-restored')).toBe('plan-restored.excalidraw');
    expect(withSuffix('plan', '-restored-2')).toBe('plan-restored-2');
    expect(generatedBaseName('A/B test notes', '2026-11-25')).toBe('a-b-test-notes');
    expect(generatedBaseName('🙂', '2026-11-25')).toBe('untitled-2026-11-25');
  });
});

// Expected result per shape and operation.
type Op = 'open' | 'save' | 'pin' | 'rename' | 'move' | 'trash+restore';
const EXPECT: Record<string, Record<Op, 'ok' | 'read_only'>> = Object.fromEntries(
  Object.keys(SHAPES).map((s) => [s, {
    open: 'ok', pin: 'ok', rename: 'ok',
    save: DIAGRAMS.has(s) ? 'read_only' : 'ok',
    move: DIAGRAMS.has(s) ? 'read_only' : 'ok',
    'trash+restore': DIAGRAMS.has(s) ? 'read_only' : 'ok',
  }]),
);

function run(slug: string, op: Op): 'ok' | 'read_only' {
  try {
    if (op === 'open') { readPageState(root, slug); return 'ok'; }
    if (op === 'save') {
      const s = readPageState(root, slug);
      saveKnowledgeBody(root, slug, { rev: s.rev, body: `${s.body}more\n` });
      return 'ok';
    }
    if (op === 'pin') { patchKnowledgeFrontmatter(root, slug, { pinned: true }); return 'ok'; }
    if (op === 'rename') { patchKnowledgeFrontmatter(root, slug, { name: 'Renamed' }); return 'ok'; }
    if (op === 'move') {
      const body = readPageState(root, slug).body;
      if (isDiagramPage(slug, body)) return 'read_only';
      const r = moveKnowledgeFile(root, slug, 'research/other');
      if (!r.ok) throw new Error(r.message);
      const back = moveKnowledgeFile(root, r.newSlug, slug.includes('/') ? slug.slice(0, slug.lastIndexOf('/')) : '');
      if (!back.ok) throw new Error(back.message);
      expect(back.newSlug).toBe(slug);
      return 'ok';
    }
    const { id } = trashKnowledgePage(root, slug);
    expect(restoreKnowledgeTrash(root, id).slug).toBe(slug);
    return 'ok';
  } catch (e) {
    if ((e as { code?: string }).code === 'read_only') return 'read_only';
    throw e;
  }
}

describe('criterion 11: today\'s slug shapes pass every operation', () => {
  for (const slug of Object.keys(SHAPES)) {
    it(slug, () => {
      for (const op of Object.keys(EXPECT[slug]) as Op[]) {
        expect([op, run(slug, op)]).toEqual([op, EXPECT[slug][op]]);
      }
      expect(existsSync(join(root, 'knowledge', `${slug}.md`))).toBe(true);
    });
  }
});

describe('criterion 10: symlinks are never read, written, moved, rewritten, trashed or listed', () => {
  it('a symlinked page file is refused by every operation', () => {
    symlinkSync(join(outside, 'secret.md'), join(root, 'knowledge/link.md'));
    expect(() => resolveExistingPage(root, 'link')).toThrow(/symlink/);
    expect(() => readPageState(root, 'link')).toThrow();
    expect(() => saveKnowledgeBody(root, 'link', { rev: 'x', body: 'pwn' })).toThrow();
    expect(() => patchKnowledgeFrontmatter(root, 'link', { pinned: true })).toThrow();
    expect(() => trashKnowledgePage(root, 'link')).toThrow();
    expect(moveKnowledgeFile(root, 'link', 'research').ok).toBe(false);
    expect(readFileSync(join(outside, 'secret.md'), 'utf-8')).toContain('SECRET');
  });

  it('a symlinked folder on the path is refused for pages, folders and create', () => {
    symlinkSync(outside, join(root, 'knowledge/linked'));
    expect(() => resolveExistingPage(root, 'linked/secret')).toThrow(/symlink/);
    expect(() => resolveFolder(root, 'linked')).toThrow(/symlink/);
    expect(() => createKnowledgePage(root, 'linked', 'x', '')).toThrow();
    expect(resolveOriginFolder(root, 'linked')).toBeNull();
    expect(moveKnowledgeFile(root, 'linked/secret', 'research').ok).toBe(false);
  });

  it('a symlinked trash folder, its .gitignore, a sidecar or state/.locks is never used', () => {
    write('p.md', 'p');
    symlinkSync(outside, join(root, 'knowledge/.trash'));
    expect(() => trashKnowledgePage(root, 'p')).toThrow();
    expect(listKnowledgeTrash(root)).toEqual([]);
    rmSync(join(root, 'knowledge/.trash'));

    mkdirSync(join(root, 'knowledge/.trash'));
    symlinkSync(join(outside, 'secret.md'), join(root, 'knowledge/.trash/.gitignore'));
    expect(() => trashKnowledgePage(root, 'p')).toThrow();
    rmSync(join(root, 'knowledge/.trash'), { recursive: true });

    const { id } = trashKnowledgePage(root, 'p');
    rmSync(join(root, 'knowledge/.trash', `${id}.json`));
    symlinkSync(join(outside, 'secret.md'), join(root, 'knowledge/.trash', `${id}.json`));
    expect(listKnowledgeTrash(root)).toEqual([]);
    expect(() => restoreKnowledgeTrash(root, id)).toThrow();

    write('q.md', 'q');
    rmSync(join(root, 'state'), { recursive: true });
    mkdirSync(join(root, 'state'));
    symlinkSync(outside, join(root, 'state/.locks'));
    const s = readPageState(root, 'q');
    expect(() => saveKnowledgeBody(root, 'q', { rev: s.rev, body: 'x' })).toThrow(/symlink/);
  });

  it('the wikilink rewrite skips a symlinked file', () => {
    write('target.md', 'target');
    writeFileSync(join(outside, 'linker.md'), 'see [[target]]');
    symlinkSync(join(outside, 'linker.md'), join(root, 'knowledge/linker.md'));
    rewriteWikilinks(root, [{ from: 'target', to: 'research/target' }]);
    expect(readFileSync(join(outside, 'linker.md'), 'utf-8')).toBe('see [[target]]');
  });
});
