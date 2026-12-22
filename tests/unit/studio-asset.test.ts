/**
 * Studio assets and S1 (plan studio-video C1, S1): a board with `design-role: asset` and a
 * `studio:` block; every path relative, resolved on this Mac, inside its root, no symlink; every
 * served or uploaded file sniffed. Asset boards stay out of the Design tree.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assetBoards, createAssetBoard, ensureGitignored, isProblem, readAsset, readStudio, resolveAssetFile, resolveAssetHome, safeRel, sniffMedia,
  type AssetHome,
} from '../../src/lib/studio/asset.js';
import { designState } from '../../src/lib/whiteboards/design-state.js';
import { addStudioSkill } from '../../src/lib/studio/skills.js';
import { initSystem } from '../../src/lib/whiteboards/design-roles.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
const savedHome = process.env.HOME;
beforeEach(() => { w = studioWorld(); process.env.HOME = w.home; });
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

const fm = (studio: Record<string, unknown>) => ({ 'design-role': 'asset', studio });

describe('readStudio (C1)', () => {
  it('reads an image and a repo video', () => {
    expect(readStudio(fm({ kind: 'image' }))).toEqual({ kind: 'image', home: 'local' });
    const v = readStudio(fm({ kind: 'video', home: 'repo', repo: '~remotion', dir: 'notch', composition: 'Main' }));
    expect(v).toMatchObject({ kind: 'video', home: 'repo', repo: '~remotion', dir: 'notch', composition: 'Main', entry: 'src/index.ts' });
  });
  it('refuses absolute paths, .., a bad repo name and a bad composition, with the fix command', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ kind: 'video', home: 'repo', repo: '~remotion', dir: '/etc', composition: 'Main' }, /relative path/],
      [{ kind: 'video', home: 'repo', repo: '~remotion', dir: 'a/../../b', composition: 'Main' }, /relative path/],
      [{ kind: 'video', home: 'repo', repo: 'bad name; rm', composition: 'Main' }, /invalid repo name/],
      [{ kind: 'video', home: 'repo', repo: '~remotion', composition: 'Main; ls' }, /composition/],
      [{ kind: 'video', home: 'repo', repo: '~remotion', composition: 'Main', entry: '/abs.ts' }, /entry/],
      [{ kind: 'image', home: 'repo', repo: '~remotion', composition: 'M' }, /only a video/],
    ];
    for (const [s, re] of cases) {
      const r = readStudio(fm(s), 'x');
      expect(isProblem(r)).toBe(true);
      if (isProblem(r)) { expect(r.problem).toMatch(re); expect(r.fix).toMatch(/^dreamcontext /); expect(r.fix).not.toContain('rm'); }
    }
  });
  it('safeRel keeps only plain relative paths', () => {
    expect(safeRel('a/b.mp4')).toBe('a/b.mp4');
    expect(safeRel('./a//b')).toBe('a/b');
    for (const bad of ['/a', '../a', 'a/../../b', '~/x', 'C:/x', '', 'a\0b']) expect(safeRel(bad)).toBeNull();
  });
});

describe('resolveAssetHome and resolveAssetFile (S1)', () => {
  it('an image lives in <project>/.studio/<slug>; a ~remotion video in its project', () => {
    const img = resolveAssetHome(w.root, 'logo', { kind: 'image', home: 'local' }) as AssetHome;
    expect(img.versions).toBe(join(w.project, '.studio', 'logo'));
    w.remotion('notch');
    const vid = resolveAssetHome(w.root, 'notch', { kind: 'video', home: 'repo', repo: '~remotion', dir: 'notch', composition: 'Main', entry: 'src/index.ts' }, { home: w.home }) as AssetHome;
    expect(vid.project).toBe(join(w.home, 'remotion', 'notch'));
    expect(vid.versions).toBe(join(w.home, 'remotion', 'notch', 'out', 'studio', 'notch'));
    expect(vid.local).toBe(join(w.project, '.studio', 'notch'));
  });
  it('an unknown linked repo or a missing project is a problem with its fix', () => {
    const r = resolveAssetHome(w.root, 'x', { kind: 'video', home: 'repo', repo: 'nope', composition: 'M', entry: 'src/index.ts' }, { home: w.home });
    expect(isProblem(r) && r.problem).toMatch(/no linked repo named 'nope'/);
    expect(isProblem(r) && r.fix).toMatch(/dreamcontext link add/);
    const m = resolveAssetHome(w.root, 'x', { kind: 'video', home: 'repo', repo: '~remotion', dir: 'gone', composition: 'M', entry: 'src/index.ts' }, { home: w.home });
    expect(isProblem(m)).toBe(true);
  });
  it('a symlinked project folder is refused', () => {
    w.remotion('real');
    symlinkSync(join(w.home, 'remotion', 'real'), join(w.home, 'remotion', 'linked'));
    const r = resolveAssetHome(w.root, 'x', { kind: 'video', home: 'repo', repo: '~remotion', dir: 'linked', composition: 'M', entry: 'src/index.ts' }, { home: w.home });
    expect(isProblem(r)).toBe(true);
  });
  it('serves only sniffed media inside the asset; no .., no symlink, no SVG, no lying extension', () => {
    const home = resolveAssetHome(w.root, 'logo', { kind: 'image', home: 'local' }) as AssetHome;
    mkdirSync(home.local, { recursive: true });
    const png = w.png('a.png');
    writeFileSync(join(home.local, 'v1.png'), readFileSync(png));
    writeFileSync(join(home.local, 'fake.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(home.local, 'x.svg'), '<svg/>');
    symlinkSync(png, join(home.local, 'link.png'));
    expect(resolveAssetFile(home, 'v1.png')?.media).toBe('image');
    expect(resolveAssetFile(home, 'local:v1.png')?.media).toBe('image');
    for (const bad of ['fake.png', 'x.svg', 'link.png', '../logo/v1.png', '/etc/passwd', 'public:v1.png']) expect(resolveAssetFile(home, bad)).toBeNull();
  });
  it('sniffs mp4 by ftyp and images by magic', () => {
    expect(sniffMedia(w.mp4('a.mp4'))).toBe('video');
    expect(sniffMedia(w.png('b.png'))).toBe('image');
    const lie = join(w.base, 'lie.mp4');
    writeFileSync(lie, 'not a video at all, just text');
    expect(sniffMedia(lie)).toBeNull();
  });
  it('.studio/ is added to the project .gitignore once', () => {
    writeFileSync(join(w.project, '.gitignore'), 'node_modules\n');
    ensureGitignored(w.root);
    ensureGitignored(w.root);
    expect(readFileSync(join(w.project, '.gitignore'), 'utf-8')).toBe('node_modules\n.studio/\n');
  });
});

describe('asset boards (C1)', () => {
  it('an asset board is listed as an asset and stays out of the Design tree', async () => {
    await initSystem(w.root, {});
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    expect(assetBoards(w.root).map((a) => a.slug)).toEqual([slug]);
    expect(readAsset(w.root, slug)?.asset).toMatchObject({ kind: 'image' });
    const s = designState(w.root);
    expect(JSON.stringify(s)).not.toContain(slug);
    expect(existsSync(join(w.root, 'whiteboards', slug))).toBe(true);
  });
  it('a bad studio block never makes a board', async () => {
    await expect(createAssetBoard(w.root, { name: 'X', kind: 'video', repo: 'bad name', composition: 'M' })).rejects.toThrow(/invalid repo name/);
    expect(assetBoards(w.root)).toEqual([]);
  });
  it('an asset made again under a slug whose folder is still on disk starts empty; the old one is set aside', async () => {
    const stale = join(w.project, '.studio', 'logo');
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, 'v3.png'), 'old');
    writeFileSync(join(stale, 'gen.json'), '[]');
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    expect(slug).toBe('logo');
    expect(existsSync(join(stale, 'v3.png'))).toBe(false);
    const aside = readdirSync(join(w.project, '.studio')).filter((n) => n.startsWith('logo.earlier-'));
    expect(aside.length).toBe(1);
    expect(readFileSync(join(w.project, '.studio', aside[0]!, 'v3.png'), 'utf-8')).toBe('old');
  });
});

describe('the skill slot config', () => {
  it('refuses to rewrite a .config.json it cannot read; the file is left as it was', () => {
    const file = join(w.root, 'state', '.config.json');
    mkdirSync(join(w.root, 'state'), { recursive: true });
    writeFileSync(file, '{ "linkedRepos": [ <<<<<<< ours');
    expect(() => addStudioSkill(w.root, 'my-gen-tools', 'image')).toThrow(/not valid JSON/);
    expect(readFileSync(file, 'utf-8')).toBe('{ "linkedRepos": [ <<<<<<< ours');
    writeFileSync(file, '{"sleep":{"x":1}}');
    addStudioSkill(w.root, 'my-gen-tools', 'image');
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toMatchObject({ sleep: { x: 1 }, studio: { skills: [{ name: 'my-gen-tools', for: 'image' }] } });
  });
});
