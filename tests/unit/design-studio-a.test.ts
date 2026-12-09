import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWhiteboard, listWhiteboards, mutateWhiteboard, readWhiteboard, inferDesignRoles, type WhiteboardSummary } from '../../src/lib/whiteboards/store.js';
import { repairDesignRoles, systemBoard } from '../../src/lib/whiteboards/design-roles.js';
import { designOf, upsertMaster } from '../../src/lib/whiteboards/design-ops.js';
import { keepBeforeUpsert, listScreenVersions, screenVersion } from '../../src/lib/whiteboards/design-versions.js';
import { addLink, parseSelector } from '../../src/lib/whiteboards/design-link-add.js';

/** Studio A, Part 3: the design type (12), screen versions (10), the link verb (13). */

let project: string;
let root: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-studio-a-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

function stripRole(slug: string): void {
  const file = join(root, 'whiteboards', slug, `${slug}.excalidraw.md`);
  const text = readFileSync(file, 'utf-8').replace(/^"?design-role"?:.*\n/m, '');
  writeFileSync(file, text);
}

describe('a design board is a design by its type (blocker 12)', () => {
  it('Tilki-style boards (kind: design, no design-role) read as a system and flows', async () => {
    const sys = createWhiteboard(root, 'Tilki bilesenleri', '', { design: true }).slug;
    const a = createWhiteboard(root, 'Calendar design', '', { design: true }).slug;
    const b = createWhiteboard(root, 'Odevler design', '', { design: true }).slug;
    await mutateWhiteboard(root, b, (board) => { board.frontmatter = { ...board.frontmatter, 'theme-from': sys }; });
    const plain = createWhiteboard(root, 'Revenue').slug;
    const rows = listWhiteboards(root);
    const role = (s: string) => rows.find((r) => r.slug === s)?.role;
    expect(role(sys)).toBe('system');
    expect(role(a)).toBe('flow');
    expect(role(b)).toBe('flow');
    expect(role(plain)).toBeUndefined();
    expect(systemBoard(root)).toBe(sys);
  });

  it('an explicit role wins; an archive stays an archive', () => {
    const rows: WhiteboardSummary[] = [
      { slug: 'kit', name: 'Kit', description: '', elements: 0, updatedAt: '', kind: 'design', role: 'system' },
      { slug: 'x', name: 'X', description: '', elements: 0, updatedAt: '', kind: 'design' },
      { slug: 'x-arsiv', name: 'X', description: '', elements: 0, updatedAt: '', kind: 'design', role: 'archive' },
    ];
    inferDesignRoles(rows, new Map([['x', 'x-arsiv']]));
    expect(rows.map((r) => r.role)).toEqual(['system', 'flow', 'archive']);
    expect(rows[1].roleInferred).toBe(true);
  });

  it('a board copied or moved keeps its design type, and repair writes the role without deleting', async () => {
    const slug = createWhiteboard(root, 'Ayarlar design', '', { design: true }).slug;
    await upsertOnBoard(slug, 'ayarlar', '<div>v1</div>');
    // A copy that dropped the role key (the Tilki case).
    const copy = 'ayarlar-copy';
    cpSync(join(root, 'whiteboards', slug), join(root, 'whiteboards', copy), { recursive: true });
    renameSync(join(root, 'whiteboards', copy, `${slug}.excalidraw.md`), join(root, 'whiteboards', copy, `${copy}.excalidraw.md`));
    stripRole(copy);
    expect(listWhiteboards(root).find((r) => r.slug === copy)?.role).toBe('flow');
    const before = readWhiteboard(root, copy).board.elements.length;
    expect(await repairDesignRoles(root, { dry: true })).toEqual([{ slug: copy, role: 'flow' }, { slug, role: 'flow' }].sort((x, y) => x.slug.localeCompare(y.slug)));
    expect(readWhiteboard(root, copy).board.frontmatter['design-role']).toBeUndefined();
    await repairDesignRoles(root);
    const after = readWhiteboard(root, copy).board;
    expect(after.frontmatter['design-role']).toBe('flow');
    expect(after.frontmatter.kind).toBe('design');
    expect(after.elements.length).toBe(before);
    expect(await repairDesignRoles(root)).toEqual([]);
  });
});

async function upsertOnBoard(slug: string, name: string, html: string): Promise<void> {
  await mutateWhiteboard(root, slug, (b) => { upsertMaster(b, { name, level: 'screen' }, html); });
}

describe('numbered screen versions (blocker 10)', () => {
  it('a changed screen keeps the one it replaced; an unchanged write keeps nothing; restore keeps the current', async () => {
    const slug = createWhiteboard(root, 'Takvim', '', { design: true }).slug;
    const write = async (html: string, extra: { restoredTo?: number } = {}) => {
      let kept: number | null = null;
      await mutateWhiteboard(root, slug, (b) => {
        const master = { name: 'ders-ekle', level: 'screen' as const };
        kept = keepBeforeUpsert(root, slug, b, { master, html }, extra);
        upsertMaster(b, master, html);
      });
      return kept;
    };
    expect(await write('<div>one</div>')).toBeNull();
    expect(await write('<div>one</div>')).toBeNull();
    expect(await write('<div>two</div>')).toBe(1);
    expect(await write('<div>three</div>')).toBe(2);
    expect(listScreenVersions(root, slug, 'ders-ekle').map((v) => v.html)).toEqual(['<div>one</div>', '<div>two</div>']);
    const v1 = screenVersion(root, slug, 'ders-ekle', 1);
    expect(await write(v1.html, { restoredTo: 1 })).toBe(3);
    const cur = designOf(readWhiteboard(root, slug).board).masters.get('ders-ekle')!;
    expect(cur.html).toBe('<div>one</div>');
    expect(listScreenVersions(root, slug, 'ders-ekle').at(-1)).toMatchObject({ n: 3, html: '<div>three</div>', restoredTo: 1 });
    expect(() => screenVersion(root, slug, 'ders-ekle', 9)).toThrow(/no v9/);
  });
});

describe('design link add (blocker 13)', () => {
  const html = '<div class="s"><button class="btn primary" id="save">Kaydet</button><a class="btn" data-go="old">Geri</a><button class="btn">Iptal</button></div>';
  it('links by id, by text and by class with --nth; replaces an old data-go', () => {
    expect(addLink(html, '#save', 'ders-listesi').html).toContain('<button class="btn primary" id="save" data-go="ders-listesi">Kaydet</button>');
    const t = addLink(html, 'text=Geri', 'back');
    expect(t.before).toBe('old');
    expect(t.html).toContain('<a class="btn" data-go="back">Geri</a>');
    expect(() => addLink(html, '.btn', 'x')).toThrow(/matches 3/);
    expect(addLink(html, 'button.btn', 'takvim/ana', 2).html).toContain('<button class="btn" data-go="takvim/ana">Iptal</button>');
    expect(addLink(html, '[id=save]', 'a:b').html).toContain('data-go="a:b"');
  });
  it('refuses a bad target, a bad selector and no match', () => {
    expect(() => addLink(html, '#save', 'Not A Screen')).toThrow(/not a link target/);
    expect(() => parseSelector('div > a')).toThrow(/not one the link verb reads/);
    expect(() => addLink(html, '#nope', 'x')).toThrow(/no element matches/);
  });
});
