/**
 * The one app writer for a knowledge page (C2-C6 of the Knowledge notebook plan).
 *
 * Every app write to a page goes through {@link writeKnowledgePage}: a body save, a frontmatter
 * PATCH, a create, and each file a move's wikilink rewrite touches. The gate takes a lock in
 * `state/.locks/` (never in synced `knowledge/`), reads the bytes, applies the change, writes a
 * temp opened O_CREAT|O_EXCL|O_NOFOLLOW, re-reads the target's rev and renames over it only
 * when nothing moved; when the file moved meanwhile the change is applied again to the new
 * bytes (a body change re-runs the merge, never re-applies the plain body), up to 3 tries.
 *
 * Invariant: no app write loses text that was on disk when the write began and that it did not
 * intend to change. Writers that do not take the lock (an agent's Write tool, other CLI
 * commands) keep a sub-millisecond window between the last rev check and the rename.
 */
import {
  closeSync, constants, linkSync, lstatSync, openSync, readFileSync, readSync, readdirSync, renameSync,
  unlinkSync, writeSync, copyFileSync, realpathSync, statSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import matter from 'gray-matter';
import { generateId, today } from './id.js';
import {
  KnowledgePathError, RESERVED_ROOT_NAMES, TRASH_DIR, baseOf, ensureInfraDir, folderOf,
  generatedBaseName, isDiagramPage, isFree, knowledgeDir, resolveExistingPage, resolveFolder,
  resolveOriginFolder, shapeError, withSuffix, type ResolvedPage,
} from './knowledge-paths.js';
import { mergeKnowledgeBodies, type MergeConflict } from './knowledge-merge-bodies.js';

export type WriteFailure =
  | 'busy' | 'read_only' | 'conflict' | 'invalid_body' | 'not_found' | 'exists';

export class KnowledgeWriteError extends Error {
  constructor(
    public readonly code: WriteFailure,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const LOCKS_DIR = 'state/.locks';
const MAX_TRIES = 3;
/** A lock older than this was left by a dead writer and is taken over. */
const STALE_LOCK_MS = 30_000;
const LOCK_WAIT_MS = 3_000;

export function revOf(bytes: Buffer | string): string {
  return createHash('sha1').update(bytes).digest('hex');
}

// ─── Split ───────────────────────────────────────────────────────────────────

/**
 * `head` = optional BOM + the frontmatter block through its closing fence line and newline,
 * exactly as on disk (empty when none); `body` = the rest. `head + body` is always the input.
 */
export function splitPage(text: string): { head: string; body: string } {
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const open = /^---[ \t]*\r?\n/.exec(text.slice(i));
  if (!open) return { head: text.slice(0, i), body: text.slice(i) };
  let at = i + open[0].length;
  // Walk lines until a closing `---` line.
  while (at <= text.length) {
    const nl = text.indexOf('\n', at);
    const line = nl < 0 ? text.slice(at) : text.slice(at, nl);
    if (/^---[ \t]*\r?$/.test(line)) {
      const end = nl < 0 ? text.length : nl + 1;
      return { head: text.slice(0, end), body: text.slice(end) };
    }
    if (nl < 0) break;
    at = nl + 1;
  }
  // No closing fence: not frontmatter.
  return { head: text.slice(0, i), body: text.slice(i) };
}

export interface PageState {
  text: string;
  head: string;
  body: string;
  rev: string;
}

function readState(abs: string): PageState {
  const buf = readFileSync(abs);
  const text = buf.toString('utf-8');
  const { head, body } = splitPage(text);
  return { text, head, body, rev: revOf(buf) };
}

export function readPageState(root: string, slug: string): PageState & { page: ResolvedPage } {
  const page = resolveExistingPage(root, slug);
  return { ...readState(page.abs), page };
}

/** Frontmatter data of a head (BOM and fences included); `{}` when none. */
export function headData(head: string): Record<string, unknown> {
  const h = head.replace(/^﻿/, '');
  if (!h) return {};
  // Options object: gray-matter caches by string without one, and its cached data is shared.
  return { ...(matter(h, {}).data as Record<string, unknown>) };
}

/** A head serialized from data (gray-matter's yaml engine, never string substitution). */
export function headFromData(data: Record<string, unknown>, bom = false): string {
  const out = matter.stringify('x', data);
  const head = out.slice(0, out.lastIndexOf('x'));
  return (bom ? '﻿' : '') + head;
}

// ─── Base cache (C3): bodies served or written, by rev, bounded by bytes ────

const BASE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const baseCache = new Map<string, string>(); // `${real}\0${rev}` → body
let baseCacheBytes = 0;

export function rememberBody(real: string, rev: string, body: string): void {
  const key = `${real}\0${rev}`;
  if (baseCache.has(key)) {
    const v = baseCache.get(key)!;
    baseCache.delete(key);
    baseCache.set(key, v);
    return;
  }
  baseCache.set(key, body);
  baseCacheBytes += body.length * 2;
  while (baseCacheBytes > BASE_CACHE_MAX_BYTES && baseCache.size > 1) {
    const oldest = baseCache.keys().next().value as string;
    baseCacheBytes -= (baseCache.get(oldest)?.length ?? 0) * 2;
    baseCache.delete(oldest);
  }
}

export function cachedBody(real: string, rev: string): string | undefined {
  return baseCache.get(`${real}\0${rev}`);
}

export function clearBaseCache(): void {
  baseCache.clear();
  baseCacheBytes = 0;
}

// ─── Lock ────────────────────────────────────────────────────────────────────

const held = new Set<string>();

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function openNoFollowExcl(path: string): number {
  return openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o644);
}

/** Run `fn` holding the page lock keyed by the resolved realpath. Re-entrant in-process. */
export function withPageLock<T>(root: string, real: string, fn: () => T): T {
  const key = `knowledge-${revOf(real)}`;
  if (held.has(key)) return fn();
  const dir = ensureInfraDir(root, LOCKS_DIR);
  const lockPath = join(dir, `${key}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openNoFollowExcl(lockPath);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        const st = lstatSync(lockPath);
        if (Date.now() - st.mtimeMs > STALE_LOCK_MS) { unlinkSync(lockPath); continue; }
      } catch { continue; }
      if (Date.now() > deadline) throw new KnowledgeWriteError('busy', 'The page is being written; try again.');
      sleepSync(15);
    }
  }
  held.add(key);
  try {
    return fn();
  } finally {
    held.delete(key);
    try { unlinkSync(lockPath); } catch { /* already gone */ }
  }
}

// ─── The gate ────────────────────────────────────────────────────────────────

/** A change: the full new text for the current state, or null for "nothing to write". */
export type PageChange = (cur: PageState) => string | null;

/**
 * Write `abs` (an already resolved, lstat-checked file) through the gate. Returns the new
 * state, or the current one when the change wrote nothing.
 */
export function writeFileThroughGate(root: string, abs: string, change: PageChange): PageState {
  const real = realpathSync(abs);
  return withPageLock(root, real, () => {
    const locks = ensureInfraDir(root, LOCKS_DIR);
    let cur = readState(abs);
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      const next = change(cur);
      if (next === null || next === cur.text) return cur;
      const tmp = join(locks, `knowledge-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
      const fd = openNoFollowExcl(tmp);
      try {
        writeSync(fd, next);
      } finally {
        closeSync(fd);
      }
      let now: PageState;
      try {
        now = readState(abs);
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      if (now.rev === cur.rev) {
        // A symlink planted at the target since the resolve is replaced, never followed.
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) {
          try { unlinkSync(tmp); } catch { /* ignore */ }
          throw new KnowledgePathError('symlink', 'symlinked page');
        }
        renameSync(tmp, abs);
        const { head, body } = splitPage(next);
        return { text: next, head, body, rev: revOf(Buffer.from(next, 'utf-8')) };
      }
      try { unlinkSync(tmp); } catch { /* ignore */ }
      cur = now;
    }
    throw new KnowledgeWriteError('busy', 'The page kept changing while saving; try again.');
  });
}

export function writeKnowledgePage(root: string, slug: string, change: PageChange): PageState & { page: ResolvedPage } {
  const page = resolveExistingPage(root, slug);
  return { ...writeFileThroughGate(root, page.abs, change), page };
}

// ─── C3 body save ────────────────────────────────────────────────────────────

export const MAX_PAGE_BODY_BYTES = 2 * 1024 * 1024;

export interface BodySaveRequest { rev: string; baseBody?: string; body: string }
export interface BodySaveResult { rev: string; body: string; merged: boolean; /** False when the file already held these bytes. */ changed: boolean }

export function saveKnowledgeBody(root: string, slug: string, req: BodySaveRequest): BodySaveResult {
  const page = resolveExistingPage(root, slug);
  const first = readState(page.abs);
  if (isDiagramPage(slug, first.body)) throw new KnowledgeWriteError('read_only', 'This page is read-only here.');
  let merged = false;
  const result = writeFileThroughGate(root, page.abs, (cur) => {
    if (cur.rev === req.rev) { merged = false; return cur.head + req.body; }
    // Merge base rule: the body of the file at the rev the request names, never a merge result.
    const base = cachedBody(page.real, req.rev) ?? req.baseBody ?? '';
    const m = mergeKnowledgeBodies(base, req.body, cur.body);
    if (m.conflicts.length > 0) {
      rememberBody(page.real, cur.rev, cur.body);
      throw new KnowledgeWriteError('conflict', 'Claude changed the same paragraph.', {
        rev: cur.rev, theirs: cur.body, merged: m.merged, conflicts: m.conflicts as MergeConflict[],
      });
    }
    merged = true;
    return cur.head + m.merged;
  });
  rememberBody(page.real, result.rev, result.body);
  return { rev: result.rev, body: result.body, merged, changed: result.rev !== first.rev };
}

// ─── C4 frontmatter ──────────────────────────────────────────────────────────

export interface FrontmatterUpdate {
  pinned?: boolean;
  name?: string;
  description?: string;
  tags?: string[];
}

const ALLOWED_UPDATE_KEYS = new Set(['pinned', 'name', 'description', 'tags']);

/** Validate a PATCH body; throws `invalid_body` with the reason. */
export function parseFrontmatterUpdate(body: Record<string, unknown>): FrontmatterUpdate {
  const out: FrontmatterUpdate = {};
  for (const k of Object.keys(body)) {
    if (!ALLOWED_UPDATE_KEYS.has(k)) throw new KnowledgeWriteError('invalid_body', `Unknown field: ${k}`);
  }
  const line = (v: unknown, min: number, max: number, what: string): string => {
    if (typeof v !== 'string' || v.length < min || v.length > max || /[\r\n]/.test(v)) {
      throw new KnowledgeWriteError('invalid_body', `${what} must be ${min}-${max} characters on one line.`);
    }
    return v;
  };
  if ('pinned' in body) {
    if (typeof body.pinned !== 'boolean') throw new KnowledgeWriteError('invalid_body', 'pinned must be a boolean.');
    out.pinned = body.pinned;
  }
  if ('name' in body) out.name = line(body.name, 1, 200, 'name');
  if ('description' in body) out.description = line(body.description, 0, 300, 'description');
  if ('tags' in body) {
    if (!Array.isArray(body.tags)) throw new KnowledgeWriteError('invalid_body', 'tags must be a list.');
    const seen = new Set<string>();
    for (const t of body.tags) {
      const tag = line(t, 1, 60, 'A tag');
      if (tag.includes(',')) throw new KnowledgeWriteError('invalid_body', 'A tag cannot hold a comma.');
      seen.add(tag);
    }
    out.tags = [...seen];
  }
  if (Object.keys(out).length === 0) throw new KnowledgeWriteError('invalid_body', 'No valid fields to update.');
  return out;
}

export interface FieldDelta { field: string; from: unknown; to: unknown }

export function patchKnowledgeFrontmatter(
  root: string, slug: string, update: FrontmatterUpdate,
): { state: PageState & { page: ResolvedPage }; changes: FieldDelta[] } {
  let changes: FieldDelta[] = [];
  const state = writeKnowledgePage(root, slug, (cur) => {
    const data = headData(cur.head);
    changes = [];
    for (const [k, v] of Object.entries(update)) {
      const was = data[k];
      const same = Array.isArray(v) && Array.isArray(was)
        ? v.length === was.length && v.every((x, i) => x === was[i])
        : was === v || (k === 'pinned' && (was === true) === v);
      if (!same) changes.push({ field: k, from: was ?? null, to: v });
      data[k] = v;
    }
    if (changes.length === 0) return null;
    return headFromData(data, cur.head.startsWith('﻿')) + cur.body;
  });
  rememberBody(state.page.real, state.rev, state.body);
  return { state, changes };
}

// ─── C5 create ───────────────────────────────────────────────────────────────

/** Write `text` to a new file at `abs`; false when the path is taken. */
function createExclusive(abs: string, text: string): boolean {
  let fd: number;
  try {
    fd = openNoFollowExcl(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try { writeSync(fd, text); } finally { closeSync(fd); }
  return true;
}

/** A page id the app generates itself (see {@link createKnowledgePage}). */
export const CLIENT_PAGE_ID_RE = /^know_[A-Za-z0-9_-]{8,32}$/;

/** The first bytes of a file: enough for any frontmatter head the app writes (O_NOFOLLOW). */
function readHeadBytes(abs: string, max = 8192): string {
  const fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

/** The page in `dir` (that folder only, regular files only) whose frontmatter `id` is `id`. */
function pageWithId(dir: string, id: string): string | null {
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  // The head is matched as text: another file's frontmatter is never evaluated.
  const line = new RegExp(`^id:[ \\t]*["']?${id}["']?[ \\t]*$`, 'm');
  for (const n of names) {
    if (!n.endsWith('.md') || n.startsWith('.')) continue;
    const abs = join(dir, n);
    try {
      if (!lstatSync(abs).isFile()) continue;
      if (line.test(splitPage(readHeadBytes(abs)).head)) return n.slice(0, -3);
    } catch { /* gone meanwhile */ }
  }
  return null;
}

/**
 * C5: a new page. `id` (optional) is the page id the app generated for this draft: a create
 * whose answer was lost is sent again with the same id, and the page that id already names is
 * answered (`existed`), never a second page.
 */
export function createKnowledgePage(
  root: string, folder: string, name: string, body: string, id?: string,
): { slug: string; state: PageState; existed?: boolean } {
  if (typeof name !== 'string' || name.length > 200) throw new KnowledgeWriteError('invalid_body', 'name must be 0-200 characters.');
  if (typeof body !== 'string') throw new KnowledgeWriteError('invalid_body', 'body must be a string.');
  if (id !== undefined && (typeof id !== 'string' || !CLIENT_PAGE_ID_RE.test(id))) throw new KnowledgeWriteError('invalid_body', 'id must look like know_xxxxxxxx.');
  const dir = resolveFolder(root, folder);
  if (id) {
    const found = pageWithId(dir, id);
    if (found) {
      const slug = folder ? `${folder}/${found}` : found;
      return { slug, state: readPageState(root, slug), existed: true };
    }
  }
  const cleanName = name.replace(/[\r\n]+/g, ' ').trim();
  const base = generatedBaseName(cleanName, today());
  const data = {
    id: id || generateId('know'),
    name: cleanName || 'Untitled',
    description: '',
    tags: [] as string[],
    date: today(),
    pinned: false,
  };
  const text = headFromData(data) + body;
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (folder === '' && RESERVED_ROOT_NAMES.has(candidate)) continue;
    const abs = join(dir, `${candidate}.md`);
    if (createExclusive(abs, text)) {
      const slug = folder ? `${folder}/${candidate}` : candidate;
      const state = readState(abs);
      rememberBody(realpathSync(abs), state.rev, state.body);
      return { slug, state };
    }
  }
  throw new KnowledgeWriteError('exists', 'No free name for this page.');
}

// ─── C6 trash / restore ──────────────────────────────────────────────────────

export const TRASH_ID_RE = /^\d{13}-[0-9a-f]{6}$/;

export interface TrashEntry { id: string; slug: string; name: string; deletedAt: string }

function trashDir(root: string): string {
  const dir = ensureInfraDir(root, `knowledge/${TRASH_DIR}`);
  const gi = join(dir, '.gitignore');
  let st;
  try { st = lstatSync(gi); } catch { st = null; }
  if (st && !st.isFile()) throw new KnowledgePathError('symlink', 'trash .gitignore is not a file');
  if (!st) createExclusive(gi, '*\n');
  return dir;
}

/** Hard-link + unlink: never overwrites the destination (EEXIST instead). */
function moveNoClobber(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw e;
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
  unlinkSync(from);
}

export function trashKnowledgePage(root: string, slug: string): { id: string } {
  const page = resolveExistingPage(root, slug);
  return withPageLock(root, page.real, () => {
    const cur = readState(page.abs);
    if (isDiagramPage(slug, cur.body)) throw new KnowledgeWriteError('read_only', 'Diagram pages are not moved to trash here.');
    const dir = trashDir(root);
    const id = `${String(Date.now()).padStart(13, '0')}-${randomBytes(3).toString('hex')}`;
    const name = typeof headData(cur.head).name === 'string' ? String(headData(cur.head).name) : slug;
    const sidecar = join(dir, `${id}.json`);
    if (!createExclusive(sidecar, JSON.stringify({ slug, name, deletedAt: new Date().toISOString() }))) {
      throw new KnowledgeWriteError('busy', 'Try again.');
    }
    try {
      moveNoClobber(page.abs, join(dir, `${id}.md`));
    } catch (e) {
      try { unlinkSync(sidecar); } catch { /* ignore */ }
      throw e;
    }
    return { id };
  });
}

function readSidecar(dir: string, id: string): TrashEntry | null {
  if (!TRASH_ID_RE.test(id)) return null;
  try {
    const md = lstatSync(join(dir, `${id}.md`));
    const js = lstatSync(join(dir, `${id}.json`));
    if (!md.isFile() || !js.isFile() || js.size > 64 * 1024) return null;
    const raw = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf-8')) as Record<string, unknown>;
    if (typeof raw.slug !== 'string' || typeof raw.name !== 'string' || typeof raw.deletedAt !== 'string') return null;
    return { id, slug: raw.slug, name: raw.name, deletedAt: raw.deletedAt };
  } catch {
    return null;
  }
}

function existingTrashDir(root: string): string | null {
  const dir = join(knowledgeDir(root), TRASH_DIR);
  try {
    const kst = lstatSync(knowledgeDir(root));
    if (kst.isSymbolicLink()) return null;
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  } catch {
    return null;
  }
  return dir;
}

export function listKnowledgeTrash(root: string): TrashEntry[] {
  const dir = existingTrashDir(root);
  if (!dir) return [];
  const out: TrashEntry[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const e = readSidecar(dir, f.slice(0, -5));
    if (e) out.push(e);
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

export function restoreKnowledgeTrash(root: string, id: string): { slug: string } {
  if (!TRASH_ID_RE.test(id)) throw new KnowledgePathError('invalid_path', 'Invalid trash id');
  const dir = existingTrashDir(root);
  if (!dir) throw new KnowledgePathError('not_found', 'Nothing in trash');
  const entry = readSidecar(dir, id);
  if (!entry) throw new KnowledgePathError('not_found', 'Not in trash');
  // The sidecar is untrusted (git sync can deliver a forced `.trash/*.json`).
  if (shapeError(entry.slug)) throw new KnowledgePathError('invalid_path', 'Invalid slug in trash entry');
  const folder = folderOf(entry.slug);
  const base = baseOf(entry.slug);
  const originDir = resolveOriginFolder(root, folder);
  const [targetFolder, targetDir] = originDir ? [folder, originDir] : ['', knowledgeDir(root)];
  const names = [base, withSuffix(base, '-restored')];
  for (let n = 2; n < 200; n++) names.push(withSuffix(base, `-restored-${n}`));
  for (const name of names) {
    if (targetFolder === '' && RESERVED_ROOT_NAMES.has(name)) continue;
    const abs = join(targetDir, `${name}.md`);
    if (!isFree(abs)) continue;
    try {
      moveNoClobber(join(dir, `${id}.md`), abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    try { unlinkSync(join(dir, `${id}.json`)); } catch { /* ignore */ }
    return { slug: targetFolder ? `${targetFolder}/${name}` : name };
  }
  throw new KnowledgeWriteError('exists', 'No free name to restore to.');
}

/** mtime of a resolved page (ms). */
export function pageMtime(abs: string): number {
  return statSync(abs).mtimeMs;
}
