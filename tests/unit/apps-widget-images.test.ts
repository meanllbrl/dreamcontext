/**
 * The Threads widget's Home Screen pictures (plan threads-widget T4b): found only through the
 * app's own resolvers (the phone's agent-file guard for an attachment: symlinks out, files
 * outside the project and App data refused), real picture bytes only, sane size only, an SVG
 * logo never, a failed conversion null, its own cache folder kept to the newest 200.
 * `sips` is stubbed; the guard is the real one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { attachOf } from '../../src/lib/threads/widget-rows.js';
import { setThreadsImageDepsForTests, threadsImgDir, threadsWidgetImage, mapLimit } from '../../src/server/apps/threads-widget-images.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

let tmp: string;
let home: string;
let project: string;
let cr: string;
let dims: { w: number; h: number } | null;
let converts: number;
let convertOk: boolean;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-tw-img-'));
  home = join(tmp, 'home');
  mkdirSync(home, { recursive: true });
  project = join(tmp, 'proj');
  cr = join(project, '_dream_context');
  mkdirSync(join(cr, 'state', 'assets'), { recursive: true });
  dims = { w: 800, h: 600 };
  converts = 0;
  convertOk = true;
  setThreadsImageDepsForTests({
    home: () => home,
    dims: async () => dims,
    convert: async (_in, out) => { converts++; if (!convertOk) return false; writeFileSync(out, JPEG); return true; },
  });
});

afterEach(() => {
  setThreadsImageDepsForTests(null);
  rmSync(tmp, { recursive: true, force: true });
});

const attach = (path: string) => threadsWidgetImage({ kind: 'attach', contextRoot: cr, path });

describe('threads-widget T4b: Home Screen pictures', () => {
  it('a real picture in the project becomes a JPEG data URI, cached on the second ask', async () => {
    writeFileSync(join(cr, 'state', 'assets', 'shot.png'), PNG);
    const a = await attach('_dream_context/state/assets/shot.png');
    expect(a).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`);
    expect(await attach('_dream_context/state/assets/shot.png')).toBe(a);
    expect(converts).toBe(1);
    expect(readdirSync(threadsImgDir(home)).filter((f) => f.endsWith('.jpg'))).toHaveLength(1);
  });

  it('a real post\'s brain-relative attachment reaches the picture once the model makes it project-relative', async () => {
    writeFileSync(join(cr, 'state', 'assets', 'shot.png'), PNG);
    const a = attachOf({ project: 'proj', files: ['state/assets/shot.png'] });
    expect(a?.kind).toBe('image');
    expect(await attach((a as { path: string }).path)).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`);
  });

  it('a symlink out of the project is refused', async () => {
    const outside = join(tmp, 'secret');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.png'), PNG);
    symlinkSync(join(outside, 'x.png'), join(cr, 'state', 'assets', 'link.png'));
    symlinkSync(outside, join(cr, 'state', 'linked-dir'));
    expect(await attach('_dream_context/state/assets/link.png')).toBeNull();
    expect(await attach('_dream_context/state/linked-dir/x.png')).toBeNull();
    expect(converts).toBe(0);
  });

  it('a path outside the project and App data are refused', async () => {
    writeFileSync(join(tmp, 'top.png'), PNG);
    expect(await attach('../top.png')).toBeNull();
    expect(await attach(join(tmp, 'top.png'))).toBeNull();
    mkdirSync(join(cr, 'apps', 'kal'), { recursive: true });
    writeFileSync(join(cr, 'apps', 'kal', 'p.png'), PNG);
    expect(await attach('_dream_context/apps/kal/p.png')).toBeNull();
    expect(converts).toBe(0);
  });

  it('bytes that are not a picture, an oversized picture and a failed conversion give null', async () => {
    writeFileSync(join(cr, 'state', 'assets', 'fake.png'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    expect(await attach('_dream_context/state/assets/fake.png')).toBeNull();
    writeFileSync(join(cr, 'state', 'assets', 'big.png'), PNG);
    dims = { w: 20_000, h: 100 };
    expect(await attach('_dream_context/state/assets/big.png')).toBeNull();
    dims = null;
    expect(await attach('_dream_context/state/assets/big.png')).toBeNull();
    dims = { w: 100, h: 100 };
    convertOk = false;
    expect(await attach('_dream_context/state/assets/big.png')).toBeNull();
    expect(await attach('_dream_context/state/assets/missing.png')).toBeNull();
  });

  it('an SVG logo is never sent; a real PNG logo is', async () => {
    mkdirSync(join(cr, 'assets'), { recursive: true });
    writeFileSync(join(cr, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(await threadsWidgetImage({ kind: 'logo', contextRoot: cr })).toBeNull();
    rmSync(join(cr, 'assets', 'logo.svg'));
    writeFileSync(join(cr, 'assets', 'logo.png'), PNG);
    expect(await threadsWidgetImage({ kind: 'logo', contextRoot: cr })).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('an unknown agent\'s photo is null', async () => {
    expect(await threadsWidgetImage({ kind: 'photo', contextRoot: cr, slug: 'nobody' })).toBeNull();
  });

  it('a symlinked cache folder refuses every picture', async () => {
    writeFileSync(join(cr, 'state', 'assets', 'shot.png'), PNG);
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    const elsewhere = join(tmp, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, '.dreamcontext', 'cache'));
    expect(await attach('_dream_context/state/assets/shot.png')).toBeNull();
  });

  it('the cache keeps the newest 200 pictures', async () => {
    const dir = threadsImgDir(home);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 205; i++) writeFileSync(join(dir, `${i.toString(16).padStart(64, '0')}.jpg`), JPEG);
    writeFileSync(join(cr, 'state', 'assets', 'shot.png'), PNG);
    expect(await attach('_dream_context/state/assets/shot.png')).not.toBeNull();
    expect(readdirSync(dir).filter((f) => f.endsWith('.jpg'))).toHaveLength(200);
  });

  it('mapLimit keeps order and runs at most N at once', async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (x) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return x * 2; });
    expect(out).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
  });
});
