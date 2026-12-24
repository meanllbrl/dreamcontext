import { execFile } from 'node:child_process';
import { mtimeStamp } from '../lib/file-identity.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, promises as fsp, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { buildReportSrcdocServer } from '../lib/telegram/chat-kit.js';
import { reportTokens } from '../lib/telegram/kit-tokens.js';
import { authoredSecretHit } from '../lib/telegram/render.js';
import { findChromium, runChromium, shotArgs } from '../lib/chromium-shot.js';
import { servePage } from './telegram/page-pdf.js';
import { previewCacheDir, type Preview } from './image-preview.js';

const run = promisify(execFile);

/**
 * The picture of a file that is no picture: a report page's first screen, a PDF's first page
 * (owner 2026-12-13, phone: "Bu rapor onizlemeleri gozuksun telefon appinde"). The chat's preview
 * tiles ask every file the same way, `?raw=1&thumb=<px>`; until now only a picture had an answer
 * (`image-preview.ts`), so a report under a Super answer was an empty tile with a page glyph.
 *
 * A page is drawn the way the Mac's file viewer draws it (`buildReportSrcdocServer`: the dc- kit,
 * the theme's tokens, its own pictures written in by the caller) by headless Chromium, with the
 * page-PDF sandbox (`servePage`: loopback origin, the sandbox CSP, dead proxy, throwaway profile),
 * one at a time, killed on a timeout. A PDF's first page comes from `sips`.
 *
 * Cached beside the picture previews, keyed by path, size, mtime and theme: the first ask makes
 * it (a second or two), every later one is a file read, a changed file gets a new one. Any
 * failure (no Chromium, no `sips`, a secret in the page, a timeout) → null; the caller answers
 * "no preview" and the tile keeps its kind's mark. Never blocks anything but that one tile.
 */

/** The page's first screen in CSS px: phone-wide, so a report reads as it does on the phone. */
export const PAGE_SHOT_WIDTH = 420;
export const PAGE_SHOT_HEIGHT = 315;
export const PAGE_SHOT_TIMEOUT_MS = 20_000;
/** A page bigger than this is not drawn for a tile (its pictures are already written in). */
export const PAGE_PREVIEW_MAX_BYTES = 48 * 1024 * 1024;

export type PreviewScheme = 'light' | 'dark';
export type PageShooter = (page: string) => Promise<Buffer | null>;
export type PdfShooter = (abs: string, out: string) => Promise<boolean>;

const PAGE_EXT = new Set(['.html', '.htm']);

/** The files this makes a preview of: a web page and a PDF. */
export function hasPagePreview(abs: string): boolean {
  const ext = extname(abs).toLowerCase();
  return PAGE_EXT.has(ext) || ext === '.pdf';
}

/** `?scheme=` as a theme; anything else is light. */
export function previewSchemeOf(raw: string | null): PreviewScheme {
  return raw === 'dark' ? 'dark' : 'light';
}

const inflight = new Map<string, Promise<Preview | null>>();
/** When a draw failed: asked again within a minute it is "no preview" at once; after that it is
 *  tried again (a timeout on a busy Mac is not a page that can never be drawn). */
const failed = new Map<string, number>();
export const RETRY_AFTER_MS = 60_000;
let queue: Promise<unknown> = Promise.resolve();

/**
 * The preview picture of `abs`, or null. `page` turns the file's text into the page to draw (the
 * caller writes the page's own pictures in, through its own read rules); a PDF needs none.
 */
export async function pagePreview(
  abs: string,
  st: { size: number; mtimeMs: number },
  opts: {
    scheme: PreviewScheme;
    page?: (html: string) => string;
    home?: string;
    shootPage?: PageShooter;
    shootPdf?: PdfShooter;
  },
): Promise<Preview | null> {
  const ext = extname(abs).toLowerCase();
  const isPage = PAGE_EXT.has(ext);
  if (!isPage && ext !== '.pdf') return null;
  if (st.size > PAGE_PREVIEW_MAX_BYTES) return null;
  const dir = previewCacheDir(opts.home);
  // A PDF's page has no theme: one copy serves both.
  const theme = isPage ? opts.scheme : 'any';
  const key = createHash('sha256').update(`${abs}\0${st.size}\0${mtimeStamp(st.mtimeMs)}\0page-${theme}`).digest('hex').slice(0, 40);
  const out = join(dir, `${key}.jpg`);
  try {
    const s = await fsp.stat(out);
    fsp.utimes(out, new Date(), s.mtime).catch(() => { /* best effort */ });
    return { abs: out, type: 'image/jpeg', size: s.size };
  } catch { /* not made yet */ }
  const failedAt = failed.get(out);
  if (failedAt !== undefined && Date.now() - failedAt < RETRY_AFTER_MS) return null;
  const running = inflight.get(out);
  if (running) return running;

  const job = (async (): Promise<Preview | null> => {
    const tmp = `${out}.${process.pid}.${Date.now()}.tmp.jpg`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (isPage) {
        const html = await fsp.readFile(abs, 'utf8');
        if (!html.trim() || authoredSecretHit(html)) throw new Error('not drawn');
        const body = opts.page ? opts.page(html) : html;
        const doc = buildReportSrcdocServer(body, reportTokens(opts.scheme), opts.scheme);
        const jpg = await serial(() => (opts.shootPage ?? shootPageJpeg)(doc));
        if (!jpg || !isJpeg(jpg)) throw new Error('no shot');
        await fsp.writeFile(tmp, jpg, { mode: 0o600 });
      } else {
        const ok = await (opts.shootPdf ?? sipsPdfFirstPage)(abs, tmp);
        if (!ok) throw new Error('no page');
      }
      await fsp.rename(tmp, out);
      const s = await fsp.stat(out);
      return { abs: out, type: 'image/jpeg', size: s.size };
    } catch {
      failed.set(out, Date.now());
      await fsp.rm(tmp, { force: true }).catch(() => { /* nothing */ });
      return null;
    } finally {
      inflight.delete(out);
    }
  })();
  inflight.set(out, job);
  return job;
}

/** One Chromium at a time: a chat with five reports asks five tiles at once. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const job = queue.then(fn);
  queue = job.catch(() => null);
  return job;
}

function isJpeg(b: Buffer): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

/** The page's first screen, 2x, as JPEG; null on any failure. */
export async function shootPageJpeg(page: string): Promise<Buffer | null> {
  const bin = findChromium();
  if (!bin) return null;
  const dir = mkdtempSync(join(tmpdir(), 'dc-page-preview-'));
  let served: { url: string; close: () => void } | null = null;
  try {
    served = await servePage(page);
    const out = join(dir, 'shot.jpg');
    if (!(await runChromium(bin, shotArgs(dir, served.url, PAGE_SHOT_WIDTH, PAGE_SHOT_HEIGHT, out, 2), PAGE_SHOT_TIMEOUT_MS))) return null;
    return await fsp.readFile(out);
  } catch {
    return null;
  } finally {
    served?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A PDF's first page as a JPEG, 1024 px on its long side (`sips`, macOS). */
export async function sipsPdfFirstPage(abs: string, out: string): Promise<boolean> {
  const sips = '/usr/bin/sips';
  if (!existsSync(sips)) return false;
  try {
    await run(sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', '1024', abs, '--out', out], { timeout: 20_000 });
    const s = await fsp.stat(out);
    return s.size > 0;
  } catch {
    return false;
  }
}

/** For tests. */
export function resetPagePreviewForTests(): void { inflight.clear(); failed.clear(); queue = Promise.resolve(); }
