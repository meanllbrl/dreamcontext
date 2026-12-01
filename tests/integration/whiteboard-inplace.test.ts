import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { readWhiteboard } from '../../src/lib/whiteboards/store.js';
import { elementTag } from '../../src/lib/whiteboards/widgets.js';

/**
 * Sections and in-place writes through the built CLI: the size rule of `show` (whole listing
 * up to 6 KB, outline above it), `--section`, `--all`, `update --image`, `draw --replace` and
 * `render --section`, against a scratch project.
 */

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');

/** A PNG header naming a w x h picture: the CLI reads type and size from the bytes alone. */
function png(w: number, h: number, salt = 0): Buffer {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const ihdr = Buffer.alloc(17);
  ihdr.write('IHDR', 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr.writeUInt32BE(h, 8);
  ihdr[12] = 8;
  ihdr[13] = 6;
  return Buffer.concat([head, ihdr, Buffer.from([salt])]);
}

let project: string;
let root: string;

function run(args: string[], session = 'inplace-test'): { out: string; err: string; code: number } {
  const r = spawnSync('node', [CLI, ...args], { cwd: project, encoding: 'utf-8', timeout: 20_000, env: { ...process.env, CLAUDE_SESSION_ID: 'inplace-test', CLAUDE_CODE_SESSION_ID: session } });
  return { out: r.stdout, err: r.stderr, code: r.status ?? 1 };
}
function json<T = any>(args: string[]): T {
  const r = run([...args, '--json']);
  if (r.code !== 0) throw new Error(`${args.join(' ')} failed: ${r.out}${r.err}`);
  return JSON.parse(r.out) as T;
}
const boardFile = (slug: string) => join(root, 'whiteboards', slug, `${slug}.excalidraw.md`);
const spec = (name: string, elements: unknown[]) => {
  const f = join(project, name);
  writeFileSync(f, JSON.stringify({ elements }));
  return f;
};

beforeAll(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-inplace-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
});
afterAll(() => rmSync(project, { recursive: true, force: true }));

describe('whiteboard sections and in-place writes (integration)', { timeout: 120_000 }, () => {
  it('a small board: show and show --json print the whole listing, the same as --all', () => {
    json(['whiteboard', 'create', 'Kucuk']);
    json(['whiteboard', 'add', 'kucuk', 'note', '--text', 'merhaba', '--tag', 'a']);
    const plain = run(['whiteboard', 'show', 'kucuk']);
    const all = run(['whiteboard', 'show', 'kucuk', '--all']);
    expect(plain.code).toBe(0);
    expect(plain.out).not.toContain('Outline:');
    expect(plain.out.replace(/First show[^\n]*|Unchanged[^\n]*/, '')).toBe(all.out.replace(/First show[^\n]*|Unchanged[^\n]*/, ''));
    const j = json(['whiteboard', 'show', 'kucuk']);
    expect(j.elements).toHaveLength(1);
    expect(j.outline).toBeUndefined();
  });

  it('a big board prints the outline; --section gives one section; --all the whole listing; the file is untouched', () => {
    json(['whiteboard', 'create', 'Buyuk']);
    const rows = Array.from({ length: 60 }, (_, i) => ({ type: 'text', text: `Satır ${i} uzun bir açıklama metni burada`, x: 0, y: i * 40 }));
    json(['whiteboard', 'draw', 'buyuk', '--spec', spec('a.json', rows), '--tag', 'liste', '--at', '0,0']);
    json(['whiteboard', 'draw', 'buyuk', '--spec', spec('b.json', rows.slice(0, 10)), '--at', '4000,0']);
    const before = readFileSync(boardFile('buyuk'));
    const outline = run(['whiteboard', 'show', 'buyuk']);
    expect(outline.code).toBe(0);
    expect(outline.out).toContain('Outline: 2 sections');
    expect(outline.out).toMatch(/tag:liste "Satır 0[^"]*" 60 elements @0,0,/);
    expect(outline.out).toMatch(/auto:\S+ "Satır 0[^"]*" 10 elements @4000,0,/);
    expect(outline.out).toContain('--section <id>');
    expect(Buffer.byteLength(outline.out)).toBeLessThan(4096);
    const oj = json(['whiteboard', 'show', 'buyuk']);
    expect(oj).toMatchObject({ slug: 'buyuk', outline: true, summary: { elements: 70 } });
    expect(oj.sections.map((s: any) => s.count)).toEqual([60, 10]);
    expect(oj.elements).toBeUndefined();
    const auto = oj.sections[1].id as string;
    const one = run(['whiteboard', 'show', 'buyuk', '--section', auto]);
    expect(one.out.split('\n').filter((l) => l.startsWith('  ') && l.includes('"Satır'))).toHaveLength(10);
    const sj = json(['whiteboard', 'show', 'buyuk', '--section', 'liste']);
    expect(sj.sections[0]).toMatchObject({ id: 'tag:liste', count: 60 });
    expect(sj.sections[0].elements).toHaveLength(60);
    expect(json(['whiteboard', 'show', 'buyuk', '--all']).elements).toHaveLength(70);
    expect(run(['whiteboard', 'show', 'buyuk', '--section', 'yok']).out + run(['whiteboard', 'show', 'buyuk', '--section', 'yok']).err).toMatch(/no section 'yok'.*tag:liste/);
    const out = join(project, 'auto.png');
    const r = json(['whiteboard', 'render', 'buyuk', '--section', auto, '--out', out]);
    expect(r.section).toBe(auto);
    expect(readFileSync(boardFile('buyuk')).equals(before)).toBe(true);
  });

  it('update --image swaps a picture in place: id, top-left, width and tag kept, height follows the aspect', () => {
    json(['whiteboard', 'create', 'Resim']);
    writeFileSync(join(project, 'old.png'), png(400, 200));
    writeFileSync(join(project, 'new.png'), png(400, 100, 1));
    writeFileSync(join(project, 'tall.png'), png(100, 400, 2));
    const added = json(['whiteboard', 'add', 'resim', 'image', '--file', 'old.png', '--tag', 'ekran', '--at', '0,0']);
    const before = readWhiteboard(root, 'resim').board.elements.find((e) => e.id === added.id)!;
    const swapped = json(['whiteboard', 'update', 'resim', added.id, '--image', 'new.png']);
    expect(swapped.id).toBe(added.id);
    const after = readWhiteboard(root, 'resim').board.elements.find((e) => e.id === added.id)!;
    expect(after.fileId).not.toBe(before.fileId);
    expect([after.x, after.y, after.width]).toEqual([before.x, before.y, before.width]);
    expect(after.height).toBe(Math.round((before.width as number) / 4));
    expect(elementTag(after)).toBe('ekran');
    expect(swapped.file).toMatch(/^whiteboards\/resim\/files\/[0-9a-f]+\.png$/);

    // A taller picture that would cover a neighbour is refused; the board stays byte-identical.
    json(['whiteboard', 'add', 'resim', 'note', '--text', 'komşu', '--at', '0,400']);
    const file = readFileSync(boardFile('resim'));
    const refused = run(['whiteboard', 'update', 'resim', added.id, '--image', 'tall.png']);
    expect(refused.code).not.toBe(0);
    expect(refused.out + refused.err).toMatch(/refusing to swap picture .* overlaps 1 live element/);
    expect(readFileSync(boardFile('resim')).equals(file)).toBe(true);

    // Not a picture, or mixed with another change: refused.
    const note = json(['whiteboard', 'show', 'resim', '--all']).elements.find((e: any) => e.kind === 'note').id;
    expect(run(['whiteboard', 'update', 'resim', note, '--image', 'new.png']).err).toMatch(/not a picture/);
    expect(run(['whiteboard', 'update', 'resim', added.id, '--image', 'new.png', '--title', 'x']).err).toMatch(/takes no other change/);
  });

  it('draw --replace redraws a tag section in one write at its old top-left, keeping its tag', () => {
    json(['whiteboard', 'create', 'Bolum']);
    json(['whiteboard', 'draw', 'bolum', '--spec', spec('old.json', [{ type: 'text', text: 'eski', x: 0, y: 0 }, { type: 'text', text: 'eski 2', x: 0, y: 60 }]), '--tag', 'plan', '--at', '200,200']);
    json(['whiteboard', 'add', 'bolum', 'note', '--text', 'komşu', '--at', '200,600']);
    const oldIds = json(['whiteboard', 'show', 'bolum', '--all']).elements.filter((e: any) => e.tag === 'plan').map((e: any) => e.id);
    const r = json(['whiteboard', 'draw', 'bolum', '--spec', spec('new.json', [{ type: 'text', text: 'yeni', x: 50, y: 50 }]), '--replace', 'tag:plan']);
    expect(r.replaced.sort()).toEqual(oldIds.sort());
    expect(r.tag).toBe('plan');
    expect([r.bbox.x, r.bbox.y]).toEqual([200, 200]);
    const live = json(['whiteboard', 'show', 'bolum', '--all']).elements;
    expect(live.filter((e: any) => e.tag === 'plan').map((e: any) => e.text)).toEqual(['yeni']);

    // Growth over the neighbour: refused, file byte-identical.
    const file = readFileSync(boardFile('bolum'));
    const tall = spec('tall.json', Array.from({ length: 12 }, (_, i) => ({ type: 'text', text: `satır ${i}`, x: 0, y: i * 60 })));
    const refused = run(['whiteboard', 'draw', 'bolum', '--spec', tall, '--replace', 'plan']);
    expect(refused.code).not.toBe(0);
    expect(refused.out + refused.err).toMatch(/refusing to redraw tag:plan/);
    expect(readFileSync(boardFile('bolum')).equals(file)).toBe(true);

    // An automatic section needs --tag; placement flags do not mix with --replace.
    const noteId = json(['whiteboard', 'show', 'bolum']).elements.find((e: any) => e.kind === 'note').id;
    expect(json(['whiteboard', 'show', 'bolum', '--section', `auto:${noteId}`]).sections[0].count).toBe(1);
    expect(run(['whiteboard', 'draw', 'bolum', '--spec', tall, '--replace', `auto:${noteId}`]).err).toMatch(/automatic section with no tag/);
    expect(run(['whiteboard', 'draw', 'bolum', '--spec', tall, '--replace', 'plan', '--at', '0,0']).err).toMatch(/takes no --at/);
    expect(readFileSync(boardFile('bolum')).equals(file)).toBe(true);
  });
  it('draw --replace removes only what this session was shown: never-read, changed-since and empty drawings are refused, nothing removed', () => {
    json(['whiteboard', 'create', 'Gorulen']);
    json(['whiteboard', 'draw', 'gorulen', '--spec', spec('g.json', [{ type: 'text', text: 'bir', x: 0, y: 0 }, { type: 'text', text: 'iki', x: 0, y: 60 }]), '--tag', 'plan', '--at', '0,0']);
    const newSpec = spec('g2.json', [{ type: 'text', text: 'yeni', x: 0, y: 0 }]);
    const file = () => readFileSync(boardFile('gorulen'));
    // Another session that never read the board.
    const before = file();
    const never = run(['whiteboard', 'draw', 'gorulen', '--spec', newSpec, '--replace', 'plan'], 'never-read');
    expect(never.code).not.toBe(0);
    expect(never.out + never.err).toMatch(/read tag:plan before redrawing it/);
    expect(file().equals(before)).toBe(true);
    // This session reads it; then the owner edits one of its texts from elsewhere.
    const ids = json(['whiteboard', 'show', 'gorulen', '--section', 'plan']).sections[0].elements.map((e: any) => e.id);
    expect(run(['whiteboard', 'update', 'gorulen', ids[0], '--text', 'sahibin notu'], 'owner').code).toBe(0);
    const edited = file();
    const stale = run(['whiteboard', 'draw', 'gorulen', '--spec', newSpec, '--replace', 'plan']);
    expect(stale.code).not.toBe(0);
    expect(stale.out + stale.err).toMatch(/changed since your last show .*nothing was removed/);
    expect(file().equals(edited)).toBe(true);
    // An empty drawing never deletes the section.
    json(['whiteboard', 'show', 'gorulen', '--section', 'plan']);
    const empty = run(['whiteboard', 'draw', 'gorulen', '--spec', spec('e.json', []), '--replace', 'plan']);
    expect(empty.code).not.toBe(0);
    expect(empty.out + empty.err).toMatch(/is empty; nothing was removed|holds no elements/);
    expect(file().equals(edited)).toBe(true);
    // Read again: the redraw goes through.
    expect(json(['whiteboard', 'draw', 'gorulen', '--spec', newSpec, '--replace', 'plan']).replaced.sort()).toEqual([...ids].sort());
  });
});
