import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { imageSize, sniffImageType } from '../lib/whiteboards/files.js';

const run = promisify(execFile);

/**
 * A downscaled copy of a big picture, for the places that draw it small: a stage tile, a
 * filmstrip slot, the phone's strip, a chat thumbnail (owner 2026-11-29: "the Images part loads
 * very slowly sometimes"). Those surfaces asked for the 3600 px original, several megabytes each,
 * and the web view decoded every one of them at full size to draw it 120 px wide.
 *
 * The caller has already decided the file may be served (`resolveServablePath`: realpath
 * containment, grants), so this only reads `abs` and writes into its own cache folder, never
 * beside the user's file. Keyed by the path, size, mtime and the size asked, so a file changed
 * in place gets a new preview and an old one is never served. `sips` does the work (macOS, the
 * same tool the app icons use); anywhere it is missing or fails, null, and the caller serves the
 * original: slower, never broken.
 */

/**
 * The SHORT sides a caller may ask for; a request snaps UP to the next one. Past the last, the
 * original is served (a view that big wants the real pixels).
 *
 * The short side, not the long one: most small surfaces paint with `object-fit: cover`, which
 * fills the box along the picture's short side, and a phone screenshot is tall. A copy whose short
 * side is at least twice the box's longer CSS side is sharp on a Retina screen in any box and any
 * orientation, cover or contain (review r1).
 */
export const PREVIEW_SIZES = [256, 512, 1024, 2048] as const;

/** The `thumb` query parameter as one of {@link PREVIEW_SIZES}, or null (serve the original). */
export function previewSizeFor(raw: string | null): number | null {
  if (!raw || !/^\d{1,5}$/.test(raw)) return null;
  const n = Number(raw);
  if (n <= 0) return null;
  return PREVIEW_SIZES.find((s) => s >= n) ?? null;
}

/** The formats a preview is made from, and the format it is written in. A GIF keeps its
 *  original (a still frame would stop an animation); a WEBP comes out as PNG. */
const OUT_EXT: Record<string, 'png' | 'jpg'> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.webp': 'png' };

export type PreviewExec = (cmd: string, args: string[]) => Promise<unknown>;

export interface Preview { abs: string; type: string; size: number }

const inflight = new Map<string, Promise<Preview | null>>();
/** Conversions that failed this run: the original is served at once, never a second wait on sips. */
const failed = new Set<string>();
let pruned = false;

/** Cache entries untouched this long are deleted (once per server run, after the first write). */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export function previewCacheDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'cache', 'image-previews');
}

/**
 * The preview of `abs` with `shortest` px on its short side, or null when the original should be
 * served: not a picture this makes previews of, already that small, an unreadable header, or no
 * `sips`. Two requests for the same preview at once share one conversion.
 */
export async function imagePreview(
  abs: string,
  st: { size: number; mtimeMs: number },
  shortest: number,
  opts: { home?: string; exec?: PreviewExec; sips?: string } = {},
): Promise<Preview | null> {
  const outExt = OUT_EXT[extname(abs).toLowerCase()];
  if (!outExt) return null;
  const sips = opts.sips ?? '/usr/bin/sips';
  if (!opts.exec && !existsSync(sips)) return null;
  const head = await headerOf(abs);
  const dims = head?.dims;
  // An animated PNG or WEBP would freeze on its first frame: it keeps its original, as a GIF does.
  if (!head || !dims || head.animated || Math.min(dims.width, dims.height) <= shortest) return null;
  // `sips -Z` sizes the long side: the one that puts the short side at `shortest`.
  const longest = Math.ceil((shortest * Math.max(dims.width, dims.height)) / Math.min(dims.width, dims.height));

  const dir = previewCacheDir(opts.home);
  const key = createHash('sha256').update(`${abs}\0${st.size}\0${st.mtimeMs}\0s${shortest}`).digest('hex').slice(0, 40);
  const out = join(dir, `${key}.${outExt}`);
  const type = outExt === 'png' ? 'image/png' : 'image/jpeg';
  try {
    const s = await fsp.stat(out);
    // Touch it so the prune keeps what is still looked at.
    fsp.utimes(out, new Date(), s.mtime).catch(() => { /* best effort */ });
    return { abs: out, type, size: s.size };
  } catch { /* not made yet */ }

  if (failed.has(out)) return null;
  // Known to come out no smaller (kept across restarts): the original at once, never a wait on sips.
  const asIs = join(dir, `${key}.asis`);
  if (await fsp.stat(asIs).then(() => true, () => false)) return null;
  const running = inflight.get(out);
  if (running) return running;
  const job = (async (): Promise<Preview | null> => {
    const exec: PreviewExec = opts.exec ?? ((c, a) => run(c, a, { timeout: 20_000 }));
    const tmp = `${out}.${process.pid}.${Date.now()}.tmp.${outExt}`;
    try {
      // Copies of the owner's pictures: private to this account, like the other caches of his files.
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await exec(sips, ['-s', 'format', outExt === 'png' ? 'png' : 'jpeg', ...(outExt === 'jpg' ? ['-s', 'formatOptions', '82'] : []), '-Z', String(longest), abs, '--out', tmp]);
      const made = await fsp.stat(tmp);
      // A copy no smaller than the original (a lossy WEBP written as PNG) saves nothing.
      if (made.size >= st.size) {
        await fsp.writeFile(asIs, '', { mode: 0o600 }).catch(() => { /* asked again after a restart */ });
        throw new Error('preview not smaller');
      }
      await fsp.rename(tmp, out);
      const s = await fsp.stat(out);
      if (!pruned) { pruned = true; void prune(dir); }
      return { abs: out, type, size: s.size };
    } catch {
      failed.add(out);
      await fsp.rm(tmp, { force: true }).catch(() => { /* nothing to remove */ });
      return null;
    } finally {
      inflight.delete(out);
    }
  })();
  inflight.set(out, job);
  return job;
}

/** Is this PNG an APNG (an `acTL` chunk before the first `IDAT`) or this WEBP animated (the
 *  VP8X animation flag)? Read from the same header bytes. */
function isAnimated(head: Buffer, mime: string): boolean {
  if (mime === 'image/png') {
    const idat = head.indexOf('IDAT', 8, 'ascii');
    const actl = head.indexOf('acTL', 8, 'ascii');
    return actl >= 0 && (idat < 0 || actl < idat);
  }
  if (mime === 'image/webp') return head.toString('ascii', 12, 16) === 'VP8X' && head.length > 20 && (head[20]! & 0x02) !== 0;
  return false;
}

async function headerOf(abs: string): Promise<{ dims: { width: number; height: number } | null; animated: boolean } | null> {
  let fh: Awaited<ReturnType<typeof fsp.open>> | null = null;
  try {
    fh = await fsp.open(abs, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);
    const mime = sniffImageType(head);
    return mime ? { dims: imageSize(head, mime), animated: isAnimated(head, mime) } : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => { /* closed */ });
  }
}

async function prune(dir: string): Promise<void> {
  try {
    const now = Date.now();
    for (const name of await fsp.readdir(dir)) {
      const p = join(dir, name);
      const s = await fsp.stat(p).catch(() => null);
      if (s && now - s.atimeMs > KEEP_MS && now - s.mtimeMs > KEEP_MS) await fsp.rm(p, { force: true }).catch(() => { /* gone */ });
    }
  } catch { /* no folder yet */ }
}

/** For tests: forget the once-per-run prune. */
export function resetPreviewStateForTests(): void { pruned = false; inflight.clear(); failed.clear(); }
