/**
 * A widget doc's image, made small enough for the phone (widget-coklu-gorsel D13, G5): the App's
 * bytes are checked by their magic bytes (PNG, JPEG, WebP, HEIC), their size is read first, then
 * macOS `sips` turns them into a JPEG of at most 480 px on its longest side, quality 70 down to
 * 40 until it is at most 50 KB. The result is stored as `<sha16 of the source bytes>.jpg` (0600)
 * under `~/.dreamcontext/widgets/img` (0700, never a symlink), written to a temp name and renamed;
 * the same source bytes are never converted twice. `sips` runs through `execFile` with an
 * argument array and a 10 s kill; nothing of the App reaches a shell.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { assertWidgetsDir, widgetImgDir } from '../../lib/apps/widget/store.js';
import { WIDGET_IMG_RE, WIDGET_LIMITS } from '../../lib/apps/widget/doc.js';

const SIPS = '/usr/bin/sips';
const SIPS_TIMEOUT_MS = 10_000;
/** A source past this many pixels on a side is refused before conversion (a decompression bomb). */
const MAX_SOURCE_SIDE = 12_000;

export type ImageResult = { ok: true; src: string; bytes: number } | { ok: false; code: string };

/** The image kind by its first bytes, or null. */
export function imageKind(b: Buffer): 'png' | 'jpeg' | 'webp' | 'heic' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(b.toString('latin1', 8, 12))) return 'heic';
  return null;
}

export function sourceSha16(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex').slice(0, 16);
}

function run(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(SIPS, args, { timeout: SIPS_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 }, (err, stdout) => {
      resolve({ ok: !err, out: String(stdout ?? '') });
    });
  });
}

/** The image folder, made (0700) and checked: never a symlink, and the real path is where it should be. */
export function ensureImgDir(home: string): string {
  assertWidgetsDir(home);
  const dir = widgetImgDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertWidgetsDir(home);
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  return dir;
}

/** A stored image's path when it is a plain file inside the image folder (G4), else null. */
export function storedImagePath(home: string, name: string): string | null {
  if (!WIDGET_IMG_RE.test(name)) return null;
  try {
    assertWidgetsDir(home);
    const dir = widgetImgDir(home);
    const p = join(dir, name);
    const st = lstatSync(p);
    if (!st.isFile()) return null;
    const realDir = realpathSync(dir);
    const real = realpathSync(p);
    if (!real.startsWith(realDir + sep)) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * Convert and store; an image already stored under the same source hash is not converted again.
 * `convert` is injectable for tests (the real one is `sips`).
 */
export async function storeWidgetImage(home: string, bytes: Buffer, convert: (input: string, output: string, quality: number) => Promise<boolean> = sipsConvert, dims: (input: string) => Promise<{ w: number; h: number } | null> = sipsDims): Promise<ImageResult> {
  const kind = imageKind(bytes);
  if (!kind) return { ok: false, code: 'not_an_image' };
  const sha = sourceSha16(bytes);
  const name = `${sha}.jpg`;
  const dir = ensureImgDir(home);
  const have = storedImagePath(home, name);
  if (have) return { ok: true, src: name, bytes: statSync(have).size };
  const tmp = join(dir, `.in-${randomBytes(8).toString('hex')}.${kind === 'jpeg' ? 'jpg' : kind}`);
  const out = join(dir, `.out-${randomBytes(8).toString('hex')}.jpg`);
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' });
    const d = await dims(tmp);
    if (!d || d.w <= 0 || d.h <= 0) return { ok: false, code: 'unreadable' };
    if (d.w > MAX_SOURCE_SIDE || d.h > MAX_SOURCE_SIDE) return { ok: false, code: 'too_large' };
    for (const q of [70, 60, 50, 40]) {
      rmSync(out, { force: true });
      if (!(await convert(tmp, out, q))) return { ok: false, code: 'convert_failed' };
      const st = lstatSync(out);
      if (!st.isFile()) return { ok: false, code: 'convert_failed' };
      if (st.size <= WIDGET_LIMITS.image.kb * 1024) {
        chmodSync(out, 0o600);
        renameSync(out, join(dir, name));
        return { ok: true, src: name, bytes: st.size };
      }
    }
    return { ok: false, code: 'too_heavy' };
  } catch {
    return { ok: false, code: 'convert_failed' };
  } finally {
    rmSync(tmp, { force: true });
    rmSync(out, { force: true });
  }
}

export async function sipsDims(input: string): Promise<{ w: number; h: number } | null> {
  const r = await run(['-g', 'pixelWidth', '-g', 'pixelHeight', input]);
  if (!r.ok) return null;
  const w = /pixelWidth:\s*(\d+)/.exec(r.out)?.[1];
  const h = /pixelHeight:\s*(\d+)/.exec(r.out)?.[1];
  return w && h ? { w: Number(w), h: Number(h) } : null;
}

/** `px`: the longest side (default the App widget image's); the Threads widget's faces ask 120. */
export async function sipsConvert(input: string, output: string, quality: number, px: number = WIDGET_LIMITS.image.px): Promise<boolean> {
  const r = await run(['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(Math.max(16, Math.min(WIDGET_LIMITS.image.px, Math.round(px)))), input, '--out', output]);
  return r.ok && existsSync(output);
}

/** Delete stored images no current summary names (D13: called only once every on widget refreshed since start). */
export function pruneWidgetImages(home: string, keep: ReadonlySet<string>): number {
  let n = 0;
  try {
    assertWidgetsDir(home);
    const dir = widgetImgDir(home);
    if (!existsSync(dir)) return 0;
    for (const f of readdirSync(dir)) {
      if (!WIDGET_IMG_RE.test(f) || keep.has(f)) continue;
      const p = join(dir, f);
      try { if (lstatSync(p).isFile() || lstatSync(p).isSymbolicLink()) { rmSync(p, { force: true }); n++; } } catch { /* gone */ }
    }
  } catch { /* nothing to prune */ }
  return n;
}
