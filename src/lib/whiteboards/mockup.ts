/**
 * Screen mockups on a board: an agent's HTML screens → pictures, in one command
 * (`dreamcontext whiteboard mockup`), instead of a browser script of its own (Tilki 2026-11-27:
 * 73 patched shot scripts, a 123 s median wait in the heavy line).
 *
 * `runMockup` stores the sources and kit files the CLI already read (bytes, never a path an agent
 * named), shoots each source with headless Chromium, and changes the board in one
 * `mutateWhiteboard`: new pictures placed with `placeFree`/`assertFree`, or an existing picture
 * swapped in place (`--replace`, `--refresh`).
 *
 * Security gates (plan C5-C8):
 * - Store containment: every write lands under `whiteboards/<slug>/mockups/`; every path segment
 *   from `whiteboards/` down is `lstat`ed and a symlink (dangling too) refused; the parent's
 *   realpath must sit inside `mockups/`; files are written to an exclusive temp file and renamed.
 *   Names are one plain segment, no leading dot, never a secret-file name, extension allowlisted.
 *   Every text file is scanned with `authoredSecretHit` before anything is stored or shot.
 * - Render isolation: Chromium runs with the page-shot flags (no network but the one loopback
 *   port, throwaway profile), killed at 20 s; the server binds 127.0.0.1 under an unguessable
 *   prefix, answers GET only and serves only allowlisted files realpath-inside `mockups/`, each
 *   with a strict CSP and `nosniff`; the height a page reports is capped; the PNG is checked.
 * - One Chromium per machine for mockups (a lock file; a dead holder is taken over).
 * - `dcMockup.src` is validated on read: a value pointing outside `mockups/` is skipped.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { findChromium, runChromium, shotArgs } from '../chromium-shot.js';
import { acquireFileLockWithin, reclaimDeadHolderLock, releaseFileLock } from '../file-lock.js';
import { realPath } from '../real-path.js';
import { SAFE_TO_GITIGNORE } from '../secret-files.js';
import { authoredSecretHit } from '../telegram/render.js';
import { WhiteboardValidationError } from './errors.js';
import { fileIdFor, imageSize, makeImageElement, sniffImageType, WHITEBOARD_MAX_FILE_BYTES, writeBoardFile, boardFileRelPath } from './files.js';
import { assertFree, assertGrowthFree, placeFree, type Anchor } from './layout.js';
import { elementBBox, liveElements, swapPicture } from './ops.js';
import { boardSections, mockupOf, resolveSection, type MockupMeta } from './sections.js';
import { mutateWhiteboard, nextIndices, readWhiteboard, resolveWhiteboardPath, whiteboardsDir, type MutateResult } from './store.js';
import { isValidTag } from './validate.js';
import { elementTag, type WhiteboardElement } from './widgets.js';

export const MOCKUPS_DIR = 'mockups';
export const KIT_DIR = '_kit';
export const MOCKUP_SHOT_TIMEOUT_MS = 20_000;
export const MOCKUP_MAX_HEIGHT_PX = 6000;
export const MOCKUP_MIN_HEIGHT_PX = 120;
export const MOCKUP_DEFAULT_WIDTH = 390;
export const MOCKUP_MAX_WIDTH = 2560;
/** The gap between screens placed side by side. */
export const MOCKUP_GAP = 40;
/** How long a mockup waits for the machine's one mockup Chromium. */
export const MOCKUP_LOCK_WAIT_MS = 60_000;
/** Holder age past which the lock is stale even with a live pid (a shot never takes this long). */
const LOCK_STALE_MS = 5 * 60_000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What the server may serve, and with which type. */
export const MOCKUP_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
};
const TEXT_EXT = new Set(['html', 'css', 'js', 'svg']);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export const MOCKUP_CSP = "default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export interface MockupFile { name: string; bytes: Uint8Array }

export type MockupPlace =
  | { at: { x: number; y: number } }
  | { anchor: Anchor }
  | { replaceId: string }
  | { refresh: { ids: string[] } | { section: string } };

export interface MockupRequest {
  sources: MockupFile[];
  kit: MockupFile[];
  /** The section a `refresh: { section }` names (any section id `show --section` takes). */
  section: string | null;
  place: MockupPlace;
  /** CSS px; null = not given: the picture's recorded width on --replace/--refresh, else the default. */
  width: number | null;
  height: number | null;
  /** The stored folder `mockups/<tag>/` and the tag new pictures carry. */
  tag: string;
  allowOverlap?: boolean;
}

export interface MockupPicture { id: string; file: string | null; src: string }

export interface MockupResult {
  res: MutateResult;
  touched: string[];
  pictures: MockupPicture[];
  skipped: string[];
}

/** One shot: a stored source's path under `mockups/` → PNG bytes and its CSS height. */
export type MockupShooter = (mockupsDir: string, rel: string, width: number, height: number | null) => Promise<{ png: Buffer; height: number }>;

// ─── names and paths ──────────────────────────────────────────────────────

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** A stored name: one plain segment, no leading dot, not a secret-file name, extension allowlisted. */
export function assertPlainName(name: string, what: 'source' | 'kit'): void {
  const shown = JSON.stringify(String(name).slice(0, 80));
  if (!NAME_RE.test(name) || name.includes('..')) throw new WhiteboardValidationError(`mockup ${what} name ${shown} is not a plain file name (letters, digits, . _ -; no folders, no leading dot)`);
  if (SAFE_TO_GITIGNORE.test(name)) throw new WhiteboardValidationError(`mockup ${what} name ${shown} looks like a secret file; refusing it`);
  const ext = extOf(name);
  if (what === 'source' ? ext !== 'html' : !(ext in MOCKUP_TYPES)) {
    throw new WhiteboardValidationError(what === 'source'
      ? `a mockup source must be an .html file (got ${shown})`
      : `a kit file must be one of ${Object.keys(MOCKUP_TYPES).join(', ')} (got ${shown})`);
  }
}

function isLink(p: string): boolean | null {
  try { return lstatSync(p).isSymbolicLink(); } catch { return null; }
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + sep);
}

/** `whiteboards/<slug>/mockups`, refusing a symlink anywhere from `whiteboards/` down. */
export function mockupsDirOf(root: string, slug: string): string {
  const { dir: boardDir } = resolveWhiteboardPath(root, slug);
  const base = whiteboardsDir(root);
  for (const p of [base, boardDir, join(boardDir, MOCKUPS_DIR)]) {
    if (isLink(p)) throw new WhiteboardValidationError(`${p.slice(dirname(base).length + 1)} is a symlink; refusing to use it`);
  }
  return join(boardDir, MOCKUPS_DIR);
}

/**
 * The checked absolute path of `mockups/<folder>/<name>`: every existing segment from
 * `whiteboards/` down is lstat-ed (a symlink, dangling included, is refused) and the folder's
 * realpath must sit inside `mockups/`. Creates the folders when `create`.
 */
export function storePath(root: string, slug: string, folder: string, name: string, create: boolean): string {
  const mockups = mockupsDirOf(root, slug);
  const dir = join(mockups, folder);
  const dest = join(dir, name);
  for (const p of [mockups, dir, dest]) {
    if (isLink(p)) throw new WhiteboardValidationError(`whiteboards/${slug}/${p.slice(dirname(mockups).length + 1).split(sep).join('/')} is a symlink; refusing to write through it`);
  }
  if (create) mkdirSync(dir, { recursive: true });
  try {
    const realMockups = realPath(mockups);
    if (!isInside(realMockups, realPath(dir))) throw new WhiteboardValidationError(`whiteboards/${slug}/${MOCKUPS_DIR}/${folder} is not inside the mockups folder`);
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
    if (create) throw err;
  }
  return dest;
}

/** Write `bytes` to `dest` through an exclusive temp file in the same folder, then rename. */
function writeAtomic(dest: string, bytes: Uint8Array): void {
  const tmp = join(dirname(dest), `.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx');
  try {
    writeSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** The stored source a picture's `dcMockup.src` names, or null when it points anywhere else (C8). */
export function storedSourceOf(root: string, slug: string, m: MockupMeta | null): { rel: string; abs: string } | null {
  if (!m) return null;
  const parts = m.src.split('/');
  if (parts.length !== 3 || parts[0] !== MOCKUPS_DIR || !isValidTag(parts[1]) || parts[1] === KIT_DIR) return null;
  try {
    assertPlainName(parts[2], 'source');
    const abs = storePath(root, slug, parts[1], parts[2], false);
    if (isLink(abs) !== false) return null;
    if (!isInside(realPath(mockupsDirOf(root, slug)), realPath(abs))) return null;
    return { rel: `${parts[1]}/${parts[2]}`, abs };
  } catch {
    return null;
  }
}

/** Every text file the page could load, under `mockups/` (symlinks never followed). */
function textFilesUnder(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 3) return out;
  let names: string[];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) textFilesUnder(p, out, depth + 1);
    else if (st.isFile() && TEXT_EXT.has(extOf(n))) out.push(p);
  }
  return out;
}

function assertNoSecretOnDisk(mockups: string): void {
  for (const f of textFilesUnder(mockups)) {
    if (authoredSecretHit(readFileSync(f, 'utf8'))) {
      throw new WhiteboardValidationError(`${f.slice(mockups.length + 1)} in the mockups folder holds what looks like a secret; nothing was shot`);
    }
  }
}

// ─── the server ───────────────────────────────────────────────────────────

/** The script a measuring run appends: report the laid-out height by a same-origin navigation. */
const MEASURE_SCRIPT = '<script>addEventListener("load",function(){setTimeout(function(){'
  + 'var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0));'
  + 'location.replace(location.pathname+"?h="+h);},400);});</script>';

export interface MockupServer {
  /** The URL of `rel` (a path under `mockups/`), for a measuring run when `measure`. */
  url(rel: string, measure: boolean): string;
  /** The height the page `rel` reported, capped. */
  height(rel: string): number | null;
  close(): void;
}

/**
 * Serves `mockups/` and nothing else, on 127.0.0.1 under an unguessable prefix: GET only, the
 * path matched without its query, every segment lstat-ed (symlinks, `..`, dotfiles, secret-file
 * names refused), realpath inside `mockups/`, type from the allowlist, `nosniff`, the CSP.
 */
export function serveMockups(mockups: string): Promise<MockupServer & { port: number }> {
  const prefix = `/${randomBytes(16).toString('hex')}/`;
  const heights = new Map<string, number>();
  const realRoot = realPath(mockups);
  const deny = (res: ServerResponse) => { res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }).end(); };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET') { deny(res); return; }
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (!u.pathname.startsWith(prefix)) { deny(res); return; }
    let rel: string;
    try { rel = decodeURIComponent(u.pathname.slice(prefix.length)); } catch { deny(res); return; }
    const parts = rel.split('/');
    if (parts.length < 1 || parts.length > 3 || parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || p.includes('\\') || p.includes('\0'))) { deny(res); return; }
    const name = parts[parts.length - 1];
    if (SAFE_TO_GITIGNORE.test(name)) { deny(res); return; }
    const type = MOCKUP_TYPES[extOf(name)];
    if (!type) { deny(res); return; }
    let p = mockups;
    for (const seg of parts) {
      p = join(p, seg);
      if (isLink(p) !== false) { deny(res); return; }
    }
    let body: Buffer;
    try {
      if (!isInside(realRoot, realPath(p)) || !lstatSync(p).isFile()) { deny(res); return; }
      body = readFileSync(p);
    } catch { deny(res); return; }
    const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': MOCKUP_CSP, 'Cache-Control': 'no-store' };
    if (extOf(name) === 'html') {
      const h = u.searchParams.get('h');
      if (h !== null) {
        const n = Number(h);
        if (Number.isFinite(n) && n > 0) heights.set(rel, Math.min(Math.ceil(n), MOCKUP_MAX_HEIGHT_PX));
        res.writeHead(200, headers).end('<!doctype html><title>.</title>');
        return;
      }
      if (u.searchParams.get('m') === '1') body = Buffer.concat([body, Buffer.from(MEASURE_SCRIPT)]);
    }
    res.writeHead(200, { ...headers, 'Content-Length': body.length }).end(body);
  };
  const server = createServer(handle);
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      if (!a || typeof a === 'string') { server.close(); fail(new Error('no port')); return; }
      const base = `http://127.0.0.1:${a.port}${prefix}`;
      done({
        port: a.port,
        url: (rel, measure) => `${base}${rel.split('/').map(encodeURIComponent).join('/')}${measure ? '?m=1' : ''}`,
        height: (rel) => heights.get(rel) ?? null,
        close: () => { server.closeAllConnections?.(); server.close(); },
      });
    });
  });
}

// ─── the shot ─────────────────────────────────────────────────────────────

/** The machine's one mockup Chromium (C7). */
export function mockupLockPath(): string {
  return join(homedir(), '.dreamcontext', 'locks', 'mockup-shot.lock');
}

export async function withMockupLock<T>(fn: () => Promise<T>, waitMs = MOCKUP_LOCK_WAIT_MS, lockPath = mockupLockPath()): Promise<T> {
  reclaimDeadHolderLock(lockPath);
  const held = await acquireFileLockWithin(lockPath, { waitMs, staleMs: LOCK_STALE_MS, verifyPidLiveness: true, pollMs: 100 });
  if (!held) throw new WhiteboardValidationError(`another mockup shot has held the machine's browser for over ${Math.round(waitMs / 1000)} s; try again`);
  try {
    return await fn();
  } finally {
    releaseFileLock(lockPath);
  }
}

/** The real shooter: measure (unless a height is given), then shoot at 2x; PNG checked. */
export function chromiumShooter(bin: string): MockupShooter {
  return async (mockups, rel, width, height) => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-mockup-shot-'));
    const srv = await serveMockups(mockups);
    try {
      let h = height;
      if (h === null) {
        // Measured in a real screen's window: an app shell sized by 100vh reports a screen, not a strip.
        await runChromium(bin, shotArgs(dir, srv.url(rel, true), width, measureHeight(width), null), MOCKUP_SHOT_TIMEOUT_MS);
        h = srv.height(rel) ?? 800;
      }
      h = Math.min(Math.max(Math.round(h), MOCKUP_MIN_HEIGHT_PX), MOCKUP_MAX_HEIGHT_PX);
      const out = join(dir, 'shot.png');
      if (!(await runChromium(bin, shotArgs(dir, srv.url(rel, false), width, h, out), MOCKUP_SHOT_TIMEOUT_MS))) {
        throw new WhiteboardValidationError(`the browser could not draw ${rel} (it failed or passed ${MOCKUP_SHOT_TIMEOUT_MS / 1000} s)`);
      }
      const png = readFileSync(out);
      return { png, height: h };
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The window a page is measured in: a phone (844) at phone widths, else 16:10. */
export function measureHeight(width: number): number {
  return width <= 600 ? 844 : Math.round(width * 10 / 16);
}

/** The width a mockup picture was shot at, when its record holds a usable one. */
function recordedWidth(el: { customData?: unknown }): number | null {
  const m = mockupOf(el);
  return m && Number.isInteger(m.width) && m.width >= 200 && m.width <= MOCKUP_MAX_WIDTH ? m.width : null;
}

function checkPng(png: Buffer, rel: string): void {
  if (png.length < 64 || !png.subarray(0, 8).equals(PNG_MAGIC) || png.length > WHITEBOARD_MAX_FILE_BYTES || sniffImageType(png) !== 'image/png') {
    throw new WhiteboardValidationError(`the shot of ${rel} is not a usable PNG; nothing was placed`);
  }
}

// ─── the run ──────────────────────────────────────────────────────────────

interface Shot { rel: string; src: string; fileId: string; width: number; height: number; size: { width: number; height: number } | null }

function validateRequest(req: MockupRequest): void {
  if (!isValidTag(req.tag) || req.tag === KIT_DIR) throw new WhiteboardValidationError(`--section needs a tag name (letters, digits, - _), got ${JSON.stringify(String(req.tag).slice(0, 80))}`);
  if (req.width !== null && (!Number.isInteger(req.width) || req.width < 200 || req.width > MOCKUP_MAX_WIDTH)) throw new WhiteboardValidationError(`--width must be a whole number from 200 to ${MOCKUP_MAX_WIDTH}`);
  if (req.height !== null && (!Number.isInteger(req.height) || req.height < MOCKUP_MIN_HEIGHT_PX || req.height > MOCKUP_MAX_HEIGHT_PX)) {
    throw new WhiteboardValidationError(`--height must be a whole number from ${MOCKUP_MIN_HEIGHT_PX} to ${MOCKUP_MAX_HEIGHT_PX}`);
  }
  const refresh = 'refresh' in req.place;
  if (refresh && (req.sources.length > 0 || req.kit.length > 0)) throw new WhiteboardValidationError('--refresh shoots the stored sources again; give it no source or --kit files');
  if (!refresh && req.sources.length === 0) throw new WhiteboardValidationError('name at least one .html source');
  if ('replaceId' in req.place && req.sources.length !== 1) throw new WhiteboardValidationError('--replace swaps one picture: give exactly one source');
  const names = new Set<string>();
  for (const f of req.sources) {
    assertPlainName(f.name, 'source');
    if (names.has(f.name)) throw new WhiteboardValidationError(`source ${f.name} is given twice`);
    names.add(f.name);
  }
  const kitNames = new Set<string>();
  for (const f of req.kit) {
    assertPlainName(f.name, 'kit');
    if (kitNames.has(f.name)) throw new WhiteboardValidationError(`two --kit files are named ${f.name}; they would overwrite each other under _kit/`);
    kitNames.add(f.name);
  }
  for (const f of [...req.sources, ...req.kit]) {
    if (f.bytes.byteLength > WHITEBOARD_MAX_FILE_BYTES) throw new WhiteboardValidationError(`${f.name} is over ${WHITEBOARD_MAX_FILE_BYTES / 1024 / 1024} MB`);
    if (TEXT_EXT.has(extOf(f.name)) && authoredSecretHit(Buffer.from(f.bytes).toString('utf8'))) {
      throw new WhiteboardValidationError(`${f.name} holds what looks like a secret (a key, token or password); nothing was stored`);
    }
  }
}

/**
 * Store, shoot, place: see the file header. `shooter` and `lockPath` are for tests; by default the
 * machine's Chromium (refused with a clear line when there is none) and the machine lock.
 */
export async function runMockup(
  root: string,
  slug: string,
  req: MockupRequest,
  deps: { shooter?: MockupShooter; lockPath?: string; lockWaitMs?: number } = {},
): Promise<MockupResult> {
  validateRequest(req);
  const { board } = readWhiteboard(root, slug);
  const live = liveElements(board.elements);
  const skipped: string[] = [];
  let shooter = deps.shooter;
  if (!shooter) {
    const bin = findChromium();
    if (!bin) throw new WhiteboardValidationError('no Chromium or Chrome on this machine to draw the mockup (set DREAMCONTEXT_CHROMIUM, or install Chrome)');
    shooter = chromiumShooter(bin);
  }

  // What to shoot: the given sources (stored first), or the stored sources of refreshed pictures.
  type Job = { rel: string; width: number; targetId: string | null };
  const jobs: Job[] = [];
  if ('refresh' in req.place) {
    const r = req.place.refresh;
    let ids: string[];
    if ('ids' in r) ids = r.ids;
    else ids = resolveSection(boardSections(live), r.section, board.elements).ids;
    const byId = new Map(live.map((e) => [e.id, e]));
    for (const id of ids) {
      const el = byId.get(id);
      if (!el) { if ('ids' in r) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`); continue; }
      const m = mockupOf(el);
      if (el.type !== 'image' || !m) { if ('ids' in r) skipped.push(`${id}: not a mockup picture`); continue; }
      const stored = storedSourceOf(root, slug, m);
      if (!stored) { skipped.push(`${id}: its mockup source ${JSON.stringify(m.src.slice(0, 120))} is not a stored file under ${MOCKUPS_DIR}/; skipped`); continue; }
      jobs.push({ rel: stored.rel, width: req.width ?? recordedWidth(el) ?? MOCKUP_DEFAULT_WIDTH, targetId: id });
    }
    if (jobs.length === 0) throw new WhiteboardValidationError(`nothing to refresh${skipped.length ? `:\n  ${skipped.join('\n  ')}` : ' (no mockup pictures there)'}`);
  } else {
    if ('replaceId' in req.place) {
      const id = req.place.replaceId;
      const el = live.find((e) => e.id === id);
      if (!el) throw new WhiteboardValidationError(`no live element '${id}' on ${slug}`);
      if (el.type !== 'image') throw new WhiteboardValidationError(`'${id}' is a ${el.type}, not a picture; --replace swaps a mockup picture`);
    }
    // Every path checked before the first byte is written: a refused call stores nothing.
    const files = [
      ...req.sources.map((f) => ({ f, folder: req.tag })),
      ...req.kit.map((f) => ({ f, folder: KIT_DIR })),
    ];
    for (const { f, folder } of files) storePath(root, slug, folder, f.name, false);
    for (const { f, folder } of files) writeAtomic(storePath(root, slug, folder, f.name, true), f.bytes);
    const target = 'replaceId' in req.place ? req.place.replaceId : null;
    // A swapped mockup keeps the width it was shot at unless --width says otherwise.
    const targetEl = target ? live.find((e) => e.id === target) : undefined;
    const width = req.width ?? (targetEl ? recordedWidth(targetEl) : null) ?? MOCKUP_DEFAULT_WIDTH;
    for (const f of req.sources) jobs.push({ rel: `${req.tag}/${f.name}`, width, targetId: target });
  }

  // Shoot under the machine lock, every text file the page can load scanned first.
  const mockups = mockupsDirOf(root, slug);
  const shoot = shooter;
  const shots: Shot[] = await withMockupLock(async () => {
    const out: Shot[] = [];
    for (const job of jobs) {
      assertNoSecretOnDisk(mockups);
      const { png, height } = await shoot(mockups, job.rel, job.width, req.height);
      checkPng(png, job.rel);
      const fileId = fileIdFor(png);
      writeBoardFile(root, slug, fileId, png);
      out.push({ rel: job.rel, src: `${MOCKUPS_DIR}/${job.rel}`, fileId, width: job.width, height, size: imageSize(png, 'image/png') });
    }
    return out;
  }, deps.lockWaitMs ?? MOCKUP_LOCK_WAIT_MS, deps.lockPath ?? mockupLockPath());

  // One lock on the board: every picture lands, or none does.
  const touched: string[] = [];
  const placed: { id: string; fileId: string; src: string }[] = [];
  const res = await mutateWhiteboard(root, slug, (b) => {
    const targets = jobs.map((j) => j.targetId);
    let cursor: { x: number; y: number } | null = 'at' in req.place ? { ...req.place.at } : null;
    // New screens go side by side in one row: ONE free slot for the whole row (one per screen
    // stacks the second under the first), then left to right, MOCKUP_GAP apart.
    const fresh = shots.filter((_, i) => !targets[i]);
    if (!cursor && fresh.length > 0) {
      const row = { w: fresh.reduce((n, s) => n + s.width, 0) + MOCKUP_GAP * (fresh.length - 1), h: Math.max(...fresh.map((s) => s.height)) };
      const anchor: Anchor = 'anchor' in req.place && (req.place.anchor.below || req.place.anchor.rightOf || req.place.anchor.alignLeft)
        ? req.place.anchor
        : (liveElements(b.elements).some((e) => elementTag(e) === req.tag) ? { rightOf: req.tag } : {});
      cursor = placeFree(b.elements, row, anchor);
    }
    shots.forEach((shot, i) => {
      const dcMockup = { src: shot.src, width: shot.width };
      const targetId = targets[i];
      if (targetId) {
        const at = b.elements.findIndex((e) => e.id === targetId && e.isDeleted !== true);
        if (at < 0) throw new WhiteboardValidationError(`no live element '${targetId}' on ${slug}`);
        const old = b.elements[at];
        const swapped = swapPicture(old, shot.fileId, shot.size);
        const cd = (old.customData && typeof old.customData === 'object' ? old.customData : {}) as Record<string, unknown>;
        const next = { ...swapped, customData: { ...cd, dcMockup } } as WhiteboardElement;
        if (!req.allowOverlap) assertGrowthFree(b.elements, elementBBox(old), elementBBox(next), new Set([targetId]), { slug, what: `swap mockup ${targetId}` });
        b.elements[at] = next;
        touched.push(targetId);
        placed.push({ id: targetId, fileId: shot.fileId, src: shot.src });
        return;
      }
      const size = { w: shot.width, h: shot.height };
      const pos = { ...cursor! };
      cursor = { x: pos.x + size.w + MOCKUP_GAP, y: pos.y };
      const [index] = nextIndices(b.elements, 1);
      const el = makeImageElement(shot.fileId, { x: pos.x, y: pos.y, width: size.w, height: size.h }, index);
      el.customData = { dcTag: req.tag, dcMockup };
      if (!req.allowOverlap) assertFree(b.elements, elementBBox(el), { slug, what: `place mockup ${shot.rel}` });
      b.elements.push(el);
      touched.push(el.id);
      placed.push({ id: el.id, fileId: shot.fileId, src: shot.src });
    });
  });
  const pictures = placed.map((p) => ({ id: p.id, file: boardFileRelPath(root, slug, p.fileId), src: p.src }));
  return { res, touched, pictures, skipped };
}

