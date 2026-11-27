import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { imageSize, type ImageMime } from './files.js';

/**
 * A board picture's SMALL copy, for a board seen from afar (task: a board of 113 pictures, 65 MB,
 * downloaded whole on every open, 2026-11-25). The page draws a picture from the small copy while
 * it is small on screen and fetches the original only when the view needs its pixels
 * (dashboard `pictureLod.ts`); everything that takes a picture off the board (export, copy) gets
 * the original first.
 *
 * Made once per picture, in the background, on the machine that serves it: macOS `sips`, the
 * same tool the app icons use (`apps/icns-raster.ts`). Elsewhere, or when `sips` fails, there is no
 * small copy and the picture is served whole, exactly as before. Kept under
 * `~/.dreamcontext/cache/board-pictures`, never in the brain (it syncs), named by the picture's
 * path, size and modification time, so a changed file gets a new copy and an old one is never
 * served.
 */

/** Long edge of a small copy: the dashboard's preview edge (`pictureLod.ts PREVIEW_EDGE`), so a
 *  picture is as sharp at every zoom as it was when the page made that preview itself. */
export const SMALL_EDGE = 800;
/** JPEG quality of an opaque picture's copy. */
export const SMALL_JPEG_QUALITY = 88;
/** Copies made at once: each is one `sips` of ~0.1 s CPU. */
const MAX_RUNNING = 2;

export type CopyExec = (cmd: string, args: string[]) => Promise<unknown>;

const run = promisify(execFile);
const defaultExec: CopyExec = (cmd, args) => run(cmd, args, { timeout: 20_000 });

export interface CopyPlan {
  /** What the copy is written as: an opaque picture as JPEG, one with any transparency as PNG. */
  format: 'jpeg' | 'png';
  /** The ORIGINAL's size, which the page draws against. */
  width: number;
  height: number;
}

/**
 * Whether a picture gets a small copy, from its first bytes. None for a picture no larger than a
 * copy, for GIF (it may move) and WebP, and when the size cannot be read.
 */
export function planSmallCopy(head: Uint8Array, mime: ImageMime): CopyPlan | null {
  if (mime !== 'image/png' && mime !== 'image/jpeg') return null;
  const size = imageSize(head, mime);
  if (!size || Math.max(size.width, size.height) <= SMALL_EDGE) return null;
  return { format: mime === 'image/jpeg' || pngIsOpaque(head) ? 'jpeg' : 'png', width: size.width, height: size.height };
}

/** A PNG with no alpha channel and no `tRNS` chunk before its pixels; false when unsure. */
export function pngIsOpaque(head: Uint8Array): boolean {
  if (head.length < 33) return false;
  const colorType = head[25];
  if (colorType === 4 || colorType === 6) return false;
  const b = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
  let i = 8;
  while (i + 8 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.toString('ascii', i + 4, i + 8);
    if (type === 'tRNS') return false;
    if (type === 'IDAT' || type === 'IEND') return true;
    i += 12 + len;
  }
  return false;
}

export interface PictureSource {
  /** The stored picture (already checked: inside its board, not a symlink). */
  file: string;
  mimeType: ImageMime;
}

export type SmallCopyAnswer =
  /** Serve the copy. */
  | { kind: 'small'; file: string; mimeType: 'image/jpeg' | 'image/png'; width: number; height: number; tag: string }
  /** Serve the original: no copy will exist (`none`), or it is not made yet (`pending`). */
  | { kind: 'none' | 'pending'; tag: string };

export interface CopyOptions {
  home?: string;
  exec?: CopyExec;
  /** Can this machine make copies (`sips`)? Default: macOS with `/usr/bin/sips`. */
  canMake?: boolean;
  /** Tests only: the clock a failed copy's wait is read against. */
  now?: number;
}

const HEAD_BYTES = 64 * 1024;

function readHead(file: string): Uint8Array {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

export function copiesDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'cache', 'board-pictures');
}

let sipsHere: boolean | null = null;
function machineCanMake(): boolean {
  sipsHere ??= process.platform === 'darwin' && existsSync('/usr/bin/sips');
  return sipsHere;
}

/** Copies being made or waiting, by their file; and the ones that failed, by when they may be
 *  tried again (a busy machine or a full disk passes, so a failure is not for the whole run). */
const queued = new Map<string, () => Promise<void>>();
const running = new Set<string>();
const failed = new Map<string, number>();
export const COPY_RETRY_MS = 10 * 60_000;

function failedNow(out: string, now: number): boolean {
  const until = failed.get(out);
  if (until === undefined) return false;
  if (now < until) return true;
  failed.delete(out);
  return false;
}

function pump(): void {
  while (running.size < MAX_RUNNING && queued.size > 0) {
    const [out, make] = queued.entries().next().value as [string, () => Promise<void>];
    queued.delete(out);
    running.add(out);
    void make().catch(() => { failed.set(out, Date.now() + COPY_RETRY_MS); }).finally(() => { running.delete(out); pump(); });
  }
}

/**
 * The small copy of `src` if it is ready; otherwise what to serve instead, and a copy is queued
 * when one is due. Never throws for a copy: anything wrong with it serves the original.
 */
export function smallCopyFor(src: PictureSource, opts: CopyOptions = {}): SmallCopyAnswer {
  let st;
  try { st = statSync(src.file); } catch { return { kind: 'none', tag: 'x' }; }
  const key = createHash('sha256')
    .update(`${src.file}\n${st.size}\n${st.mtimeMs}\n${SMALL_EDGE}\n${SMALL_JPEG_QUALITY}`)
    .digest('hex').slice(0, 32);
  let plan: CopyPlan | null;
  try { plan = planSmallCopy(readHead(src.file), src.mimeType); } catch { plan = null; }
  if (!plan) return { kind: 'none', tag: key };
  const dir = copiesDir(opts.home);
  const out = join(dir, `${key}.${plan.format === 'jpeg' ? 'jpg' : 'png'}`);
  try {
    if (!lstatSync(out).isSymbolicLink()) {
      return { kind: 'small', file: out, mimeType: plan.format === 'jpeg' ? 'image/jpeg' : 'image/png', width: plan.width, height: plan.height, tag: key };
    }
  } catch { /* not made yet */ }
  if (!(opts.canMake ?? machineCanMake()) || failedNow(out, opts.now ?? Date.now())) return { kind: 'none', tag: key };
  if (!queued.has(out) && !running.has(out)) {
    const exec = opts.exec ?? defaultExec;
    const format = plan.format;
    queued.set(out, async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.${key}.${process.pid}.${randomBytes(4).toString('hex')}.${format === 'jpeg' ? 'jpg' : 'png'}`);
      try {
        const quality = format === 'jpeg' ? ['-s', 'formatOptions', String(SMALL_JPEG_QUALITY)] : [];
        await exec('/usr/bin/sips', ['-s', 'format', format, ...quality, '-Z', String(SMALL_EDGE), src.file, '--out', tmp]);
        if (!existsSync(tmp)) throw new Error('sips wrote nothing');
        renameSync(tmp, out);
      } finally {
        rmSync(tmp, { force: true });
      }
    });
    pump();
  }
  return { kind: 'pending', tag: key };
}

/** The bytes of a ready copy, or null when it went away under us. */
export function readSmallCopy(file: string): Buffer | null {
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    return readFileSync(file);
  } catch {
    return null;
  }
}

/** Tests only: wait until no copy is queued or being made. */
export async function settleCopiesForTests(): Promise<void> {
  while (queued.size > 0 || running.size > 0) await new Promise((r) => setTimeout(r, 5));
}

/** Tests only. */
export function resetCopiesForTests(): void {
  queued.clear();
  failed.clear();
}
