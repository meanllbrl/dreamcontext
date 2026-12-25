import { DESIGN_KIND, DESIGN_KIND_KEY, boardDesignOf, boardDesignRole, designElementsOf, isDesignBoard, libraryUsage, themeFromOf, type BoardDesignRole } from './design.js';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { generateNKeysBetween } from 'fractional-indexing';
import { slugify } from '../id.js';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { safeChildPath } from '../../server/safe-path.js';
import { emptyWhiteboard, parseWhiteboard, serializeWhiteboard, sortElements, type Whiteboard } from './format.js';
import { expireLedger, hasPrunable, pruneTombstones, stripTombstones, unionLedgers } from './merge.js';
import { FOLDER_SEP, GROUP_PATH_MAX, foldGroup, folderParts, groupLength, isValidWhiteboardSlug, parentFolder, parseGroupInput, readGroup, validateElement } from './validate.js';
import {
  WhiteboardConflictError,
  WhiteboardCorruptError,
  WhiteboardLockError,
  WhiteboardNotFoundError,
  WhiteboardTooLargeError,
  WhiteboardValidationError,
} from './errors.js';
import type { WhiteboardElement } from './widgets.js';
import { readGroupsFile, renameInGroupOrder } from './group-order.js';
import { realPath } from '../real-path.js';
import type { Steps } from '../slices.js';

/**
 * The whiteboard store (D2, D4). Every board lives at
 * `<contextRoot>/whiteboards/<slug>/<slug>.excalidraw.md`, and every write — the CLI and the
 * dashboard's PUT alike — goes through {@link mutateWhiteboard}: take the board's O_EXCL
 * lockfile, read disk, apply the change, validate what changed, strip tombstones, and write
 * atomically (tmp + rename) only when the bytes actually differ.
 *
 * `root` is always the context root (`…/_dream_context`), injected, so tests never touch a
 * real brain.
 *
 * Paths are never followed through a symlink: the slug is pattern-checked, joined with
 * `safeChildPath`, every hop is `lstat`ed, and the realpath must stay inside `whiteboards/`.
 * A committed `whiteboards/x -> ~/.ssh` is reported as "no such board", never read.
 */

export const WHITEBOARDS_DIR = 'whiteboards';
export const BOARD_SUFFIX = '.excalidraw.md';

/**
 * Written once into `whiteboards/`. `merge=binary` makes git hand every two-sided edit of a
 * board to the whiteboard-md merge handler instead of splicing two copies of an element (D13).
 * Nested attribute files are honoured by git, so no root file is touched.
 */
const GITATTRIBUTES = '* merge=binary\n';
/** Keeps the machine-local lock files and half-written temp files out of every commit. */
const GITIGNORE = '.locks/\n*.tmp\n';

const LOCK_WAIT_MS = 5_000;
/** A write on a large board holds the lock about 0.3 s; two minutes is a queue of ~400 writes. */
const LOCK_MAX_WAIT_MS = 120_000;
const LOCK_STALE_MS = 30_000;

/**
 * The board the dashboard's "Control Panel" rail entry opens (A15). Created on first ask by
 * {@link ensureDefaultWhiteboard}; the DELETE route refuses it.
 */
export const DEFAULT_WHITEBOARD = { slug: 'control-panel', name: 'Control Panel' } as const;

/**
 * Slugs `createWhiteboard` never hands out: `GET /api/whiteboards/default`, `…/pages` and
 * `…/trash` are routes, so a board slugged any of them could never be opened by GET.
 */
export const RESERVED_SLUGS = new Set(['default', 'pages', 'trash']);

export function whiteboardsDir(root: string): string {
  return join(root, WHITEBOARDS_DIR);
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Resolve a board's directory and file, refusing anything that is not a plain, contained path. */
export function resolveWhiteboardPath(root: string, slug: string): { dir: string; file: string } {
  if (!isValidWhiteboardSlug(slug)) throw new WhiteboardNotFoundError(`invalid whiteboard slug '${slug}'`);
  const base = whiteboardsDir(root);
  const missing = () => new WhiteboardNotFoundError(`no whiteboard '${slug}'`);
  let baseStat;
  try {
    baseStat = lstatSync(base);
  } catch {
    throw missing();
  }
  if (!baseStat.isDirectory()) throw missing();
  const dir = safeChildPath(base, slug);
  if (!dir) throw missing();
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory()) throw missing();
  } catch (err) {
    if (err instanceof WhiteboardNotFoundError) throw err;
    throw missing();
  }
  const file = safeChildPath(dir, `${slug}${BOARD_SUFFIX}`);
  if (!file) throw missing();
  try {
    const st = lstatSync(file);
    if (!st.isFile()) throw missing();
  } catch (err) {
    if (err instanceof WhiteboardNotFoundError) throw err;
    throw missing();
  }
  const realBase = realPath(base);
  const realFile = realPath(file);
  if (!realFile.startsWith(realBase + sep)) throw missing();
  return { dir, file };
}

/**
 * Create `whiteboards/` (never through a symlink) and its git hygiene files. `.locks`,
 * `.gitattributes` and `.gitignore` are `lstat`ed too: `existsSync` follows a link, so a
 * committed dangling `whiteboards/.gitignore -> ~/.bashrc` would otherwise be written through.
 */
export function ensureWhiteboardsDir(root: string): string {
  const base = whiteboardsDir(root);
  if (isSymlink(base)) throw new WhiteboardValidationError('whiteboards/ is a symlink; refusing to write through it');
  mkdirSync(base, { recursive: true });
  for (const name of ['.locks', '.gitattributes', '.gitignore']) {
    if (isSymlink(join(base, name))) {
      throw new WhiteboardValidationError(`whiteboards/${name} is a symlink; refusing to write through it`);
    }
  }
  const attrs = join(base, '.gitattributes');
  if (!existsSync(attrs)) writeFileSync(attrs, GITATTRIBUTES, 'utf-8');
  const ignore = join(base, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, GITIGNORE, 'utf-8');
  return base;
}

// ─── rev ──────────────────────────────────────────────────────────────────

const revCache = new Map<string, { mtimeMs: number; size: number; rev: string }>();

function sha1(bytes: string | Buffer): string {
  return createHash('sha1').update(bytes).digest('hex');
}

/** sha1 of the board's bytes, cached by mtime + size (D5: the dashboard polls this every 2s). */
export function whiteboardRev(root: string, slug: string): string {
  const { file } = resolveWhiteboardPath(root, slug);
  const st = statSync(file);
  const cached = revCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.rev;
  const rev = sha1(readFileSync(file));
  revCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, rev });
  return rev;
}

/** The board file's size in bytes (what a git push carries; GitHub's file limit applies to it). */
export function whiteboardBytes(root: string, slug: string): number {
  return statSync(resolveWhiteboardPath(root, slug).file).size;
}

// ─── fractional indices ───────────────────────────────────────────────────

/**
 * `n` fresh indices above everything on the board — Excalidraw's own scheme (D11). An index
 * the library rejects (a hand-edited board) is skipped in favour of the highest valid one.
 */
export function nextIndices(elements: readonly WhiteboardElement[], n: number): string[] {
  const indices = elements
    .map((el) => el.index)
    .filter((i): i is string => typeof i === 'string' && i.length > 0)
    .sort()
    .reverse();
  for (const idx of indices) {
    try {
      return generateNKeysBetween(idx, null, n);
    } catch {
      /* invalid key — try the next lower one */
    }
  }
  return generateNKeysBetween(null, null, n);
}

// ─── read / list / create ─────────────────────────────────────────────────

export interface WhiteboardSummary {
  slug: string;
  name: string;
  description: string;
  /** Live (non-deleted) element count. */
  elements: number;
  updatedAt: string;
  /** Set when the board does not parse; it is listed so the user can see and fix it. */
  corrupt?: string;
  /** The default "Control Panel" board ({@link DEFAULT_WHITEBOARD}). */
  isDefault?: true;
  /** The explorer group the board sits in (frontmatter `group`, read with `readGroup`). */
  group?: string;
  /** `design` on a design board (frontmatter `kind: design`, C11); absent on a plain board. */
  kind?: 'design';
  /** Its place in the Design tab (C1): `system`, `flow` or `archive`; absent on any other board. */
  role?: BoardDesignRole;
  /**
   * Set when {@link role} was read from the board's type (`kind: design`) rather than written in
   * its frontmatter (blocker 12): a design board that lost or never had `design-role` is still a
   * design. `design repair` writes the inferred role down; nothing else depends on the mark.
   */
  roleInferred?: true;
}

export interface ReadWhiteboard {
  slug: string;
  path: string;
  board: Whiteboard;
  rev: string;
}

/** Read and parse a board. Throws NotFound / Corrupt. */
export function readWhiteboard(root: string, slug: string): ReadWhiteboard {
  const { file } = resolveWhiteboardPath(root, slug);
  const raw = readFileSync(file, 'utf-8');
  return { slug, path: file, board: parseWhiteboard(raw), rev: sha1(raw) };
}

export function boardName(board: Whiteboard, slug: string): string {
  const n = board.frontmatter.name;
  return typeof n === 'string' && n ? n : slug;
}

/**
 * Every board on disk, as its slug and file, in slug order: the one rule for which folders are
 * boards, shared by {@link listWhiteboards} and {@link whiteboardSlugs} so the list and the
 * poll's board set never disagree (a disagreement would re-pull the list on every poll).
 */
function boardFiles(root: string): { slug: string; file: string }[] {
  const base = whiteboardsDir(root);
  let entries: string[];
  try {
    if (!lstatSync(base).isDirectory()) return [];
    entries = readdirSync(base).sort();
  } catch {
    return [];
  }
  const out: { slug: string; file: string }[] = [];
  for (const slug of entries) {
    if (slug.startsWith('.') || !isValidWhiteboardSlug(slug)) continue;
    // lstat every entry: a symlinked board folder is never followed.
    try {
      out.push({ slug, file: resolveWhiteboardPath(root, slug).file });
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * The slugs of every board on disk, cheaply (a readdir and an lstat each, no read). The open
 * board's 2 s rev poll carries it, so a board deleted or made elsewhere (another window, the
 * CLI, an agent, the disk) reaches the list, the tabs and the explorer within one poll.
 */
export function whiteboardSlugs(root: string): string[] {
  return boardFiles(root).map((b) => b.slug);
}

export function listWhiteboards(root: string): WhiteboardSummary[] {
  const out: WhiteboardSummary[] = [];
  const seen = new Set<string>();
  // Each board's frontmatter `theme-from`, for the design-role inference below; `themeSources`
  // also holds an older board's theme source CARD (the system's theme home, see the inference).
  const themeRefs = new Map<string, string>();
  const themeSources = new Map<string, string>();
  for (const { slug, file } of boardFiles(root)) {
    // Gone between the readdir and here (a delete racing the list): skipped, never a 500.
    let st;
    try {
      st = statSync(file);
    } catch {
      continue;
    }
    seen.add(file);
    const updatedAt = st.mtime.toISOString();
    const mark = slug === DEFAULT_WHITEBOARD.slug ? { isDefault: true as const } : {};
    const { summary, themeFrom, themeFromSlug } = boardSummary(slug, file, st);
    out.push({ slug, ...summary, updatedAt, ...mark });
    if (themeFromSlug) themeRefs.set(slug, themeFromSlug);
    const src = themeFromSlug ?? themeFrom?.slug;
    if (src) themeSources.set(slug, src);
  }
  inferDesignRoles(out, themeRefs, themeSources);
  // A deleted board's row leaves the cache with it: a board made again under the same slug is
  // read fresh, and the cache never outgrows the boards that exist (this root's, at least).
  const prefix = whiteboardsDir(root) + sep;
  for (const file of summaryCache.keys()) {
    if (file.startsWith(prefix) && !seen.has(file)) summaryCache.delete(file);
  }
  return out;
}

/** One board's summary: from the cache while its file is the same, else read and parsed. */
function boardSummary(slug: string, file: string, st: Stats): CachedSummary {
  const cached = summaryCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
  let summary: BoardSummaryBody;
  let designRefs: Record<string, string[]> = {};
  let themeFrom: BoardThemeFrom | undefined;
  let themeFromSlug: string | undefined;
  let assetHead: Record<string, unknown> | undefined;
  let text = '';
  try {
    text = readFileSync(file, 'utf-8');
    const board = parseWhiteboard(text);
    // D14: the library masters this board's instances draw, read in the same parse.
    const design = boardDesignOf(designElementsOf(board), null, slug);
    designRefs = Object.fromEntries(libraryUsage(design));
    // T1: the board its themes come from, and how many of its cards draw in them.
    if (design.themeSource && design.themeSource.slug !== slug) themeFrom = { slug: design.themeSource.slug, cards: design.masters.size + design.uses.length + 1 };
    themeFromSlug = themeFromOf(board.frontmatter) ?? undefined;
    if (boardDesignRole(board.frontmatter) === 'asset') assetHead = board.frontmatter;
    summary = {
      name: boardName(board, slug),
      description: typeof board.frontmatter.description === 'string' ? board.frontmatter.description : '',
      elements: board.elements.filter((e) => e.isDeleted !== true).length,
      ...(readGroup(board.frontmatter.group) ? { group: readGroup(board.frontmatter.group) as string } : {}),
      ...(isDesignBoard(board.frontmatter) ? { kind: 'design' as const } : {}),
      ...(boardDesignRole(board.frontmatter) ? { role: boardDesignRole(board.frontmatter) as BoardDesignRole } : {}),
    };
  } catch (err) {
    // A board that does not parse keeps its design role when its frontmatter still says it, so
    // the Design tab reports it instead of losing it.
    const role = /^\uFEFF?---\r?\n[\s\S]*?^["']?design-role["']?[ \t]*:[ \t]*["']?(system|flow|asset)["']?[ \t]*\r?$/m.exec(text)?.[1] as BoardDesignRole | undefined;
    summary = { name: slug, description: '', elements: 0, corrupt: (err as Error).message, ...(role ? { role } : {}) };
  }
  const read: CachedSummary = { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, summary, designRefs, ...(themeFrom ? { themeFrom } : {}), ...(themeFromSlug ? { themeFromSlug } : {}), ...(assetHead ? { assetHead } : {}) };
  summaryCache.set(file, read);
  return read;
}

/**
 * Read every new or changed board into the caches above, a yield after each: the server runs this
 * in slices first, so the list and the design state that follow find every board already read.
 */
export function* warmWhiteboards(root: string): Steps<void> {
  for (const { slug, file } of boardFiles(root)) {
    try {
      const { role, kind } = boardSummary(slug, file, statSync(file)).summary;
      if ((role && role !== 'asset') || kind) whiteboardRev(root, slug);
    } catch { /* gone meanwhile: the list skips it too */ }
    yield;
  }
}

/** A Studio asset board's frontmatter as the last list read it, or null when its file moved since (never change it). */
export function assetFrontmatter(root: string, slug: string): Record<string, unknown> | null {
  const file = boardFileOf(root, slug);
  const hit = summaryCache.get(file);
  if (!hit?.assetHead) return null;
  try {
    const st = statSync(file);
    return st.mtimeMs === hit.mtimeMs && st.ctimeMs === hit.ctimeMs && st.size === hit.size ? hit.assetHead : null;
  } catch { return null; }
}

/** The path {@link resolveWhiteboardPath} gives a listed board, without its checks: a cache key only. */
function boardFileOf(root: string, slug: string): string {
  return resolve(whiteboardsDir(root), slug, `${slug}${BOARD_SUFFIX}`);
}

/** What a list row reads out of the board's bytes; the rest comes from the folder and a stat. */
type BoardSummaryBody = Pick<WhiteboardSummary, 'name' | 'description' | 'elements' | 'corrupt' | 'group' | 'kind' | 'role'>;

/**
 * A board's list row, cached by mtime + size like {@link whiteboardRev}: the dashboard re-pulls
 * the list every 15 s and on every focus, and parsing every board on each pull made a vault's
 * biggest board the price of every refresh. A write changes the mtime, so a changed board is
 * always parsed again.
 */
const summaryCache = new Map<string, CachedSummary>();

interface CachedSummary {
  mtimeMs: number;
  /** The change time, asked of {@link assetHead} only: a same-size edit that kept its mtime is still seen. */
  ctimeMs: number;
  size: number;
  summary: BoardSummaryBody;
  designRefs: Record<string, string[]>;
  themeFrom?: BoardThemeFrom;
  themeFromSlug?: string;
  /** A Studio asset board's frontmatter: the Library reads its `studio` block from here. */
  assetHead?: Record<string, unknown>;
}

/** A board whose name says it holds the theme and the parts (used only when no board is named by `theme-from`). */
const SYSTEM_NAME = /(^|-)(system|sistem|design-system|tasarim-sistemi|components|bilesenler|bilesenleri|tema|theme)(-|$)/;

/**
 * Blocker 12: being a design board is the board's TYPE (`kind: design`), never only the removable
 * `design-role` frontmatter key. A design board without a role (a copy, a move or a sync that
 * dropped the key; Acme's boards never had one) is read as:
 * - the project's system, when no board says `design-role: system`: the design board most named by
 *   the others' `theme-from` (ties by slug), else the first whose slug names a system or theme;
 * - a flow, otherwise.
 * An explicit role always wins; an `archive-of` board is already `archive`. Rows are replaced, the
 * cache's rows are never mutated. Read-only: `design repair` writes the result down.
 *
 * The board the system takes its themes from (`sources`: frontmatter `theme-from` or an older
 * board's source card) is the system's theme home: a tokens board beside a parts board, as in
 * dreamcontext's own brain (pwa-00-tokens beside pwa-01-components). It gets no role, so it is
 * never an empty flow; the system draws its themes from it.
 */
/** A sidebar folder's top level (`PWA/Eski` → `PWA`), or null for a board in no folder. */
export function topFolder(group: string | null | undefined): string | null {
  const top = (group ?? '').split('/')[0]?.trim();
  return top ? top : null;
}

export function inferDesignRoles(rows: WhiteboardSummary[], themeRefs: ReadonlyMap<string, string>, sources: ReadonlyMap<string, string> = themeRefs): void {
  const bare = rows.filter((r) => r.kind === 'design' && !r.role && !r.corrupt);
  if (bare.length === 0) return;
  let system: string | null = rows.find((r) => r.role === 'system')?.slug ?? null;
  if (!system) {
    const bareSlugs = new Set(bare.map((r) => r.slug));
    const votes = new Map<string, number>();
    for (const [from, to] of themeRefs) {
      if (from !== to && bareSlugs.has(to)) votes.set(to, (votes.get(to) ?? 0) + 1);
    }
    const ranked = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    system = ranked[0]?.[0] ?? bare.find((r) => SYSTEM_NAME.test(r.slug))?.slug ?? null;
  }
  const home = system ? sources.get(system) : undefined;
  const themeHome = home !== system ? home : undefined; // a board naming itself is no theme home
  // A flow is a section of a design, and a design is a folder (owner, 2026-12-09: "one design").
  // Once any board says its role, a bare design board is a flow only where the design lives: in a
  // folder a written role or the system sits in, or in no folder when the system sits in none.
  // Anywhere else it is a design board drawn in the system's theme (an agent's plan mockup), never
  // a design on Studio's Home. With no written role at all every bare board reads as before.
  const written = rows.filter((r) => (r.role === 'system' || r.role === 'flow') && !r.roleInferred);
  const sysRow = rows.find((r) => r.slug === system);
  const homes = new Set([...written, ...(sysRow ? [sysRow] : [])].map((r) => topFolder(r.group)).filter((g): g is string => !!g));
  const inDesign = (r: WhiteboardSummary): boolean => {
    if (written.length === 0 || r.slug === system) return true;
    const top = topFolder(r.group);
    return top ? homes.has(top) : !!sysRow && !topFolder(sysRow.group);
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.kind !== 'design' || r.role || r.corrupt || r.slug === themeHome) continue;
    if (!inDesign(r)) continue;
    rows[i] = { ...r, role: r.slug === system ? 'system' : 'flow', roleInferred: true };
  }
}

/** One board's library references (D14): `lib/master` -> the ids of its instances drawing it. */
export interface BoardDesignRefs { slug: string; name: string; refs: Record<string, string[]>; themeFrom?: BoardThemeFrom; /** The frontmatter `theme-from` (set even before a card draws in it). */ themeFromSlug?: string }

/** T1: the board a board takes its themes from, and how many of its design cards draw in them. */
export interface BoardThemeFrom { slug: string; cards: number }

/**
 * Every board's library references, from the list's rev-keyed summary cache (D14): a board that
 * did not change since the last list is not read again. Never part of the list rows themselves.
 * `rows`: a list taken in this same tick, so it is not walked again.
 */
export function boardDesignRefs(root: string, rows: readonly WhiteboardSummary[] = listWhiteboards(root)): BoardDesignRefs[] {
  const out: BoardDesignRefs[] = [];
  for (const row of rows) {
    const hit = summaryCache.get(boardFileOf(root, row.slug));
    if (hit && (Object.keys(hit.designRefs).length || hit.themeFrom || hit.themeFromSlug)) out.push({ slug: row.slug, name: row.name, refs: hit.designRefs, ...(hit.themeFrom ? { themeFrom: hit.themeFrom } : {}), ...(hit.themeFromSlug ? { themeFromSlug: hit.themeFromSlug } : {}) });
  }
  return out;
}

const MAX_SLUG = 64;

function slugBase(name: string): string {
  return slugify(name).slice(0, MAX_SLUG).replace(/-+$/, '') || 'board';
}

/**
 * Create a board (D15): slug from `slugify` cut to 64 chars, `board` when the name folds to
 * nothing, `-2`, `-3`… on collision. The display name is kept verbatim in the frontmatter.
 */
export function createWhiteboard(
  root: string,
  name: string,
  description = '',
  opts: { group?: string | null; by?: GroupAuthor; design?: boolean } = {},
): { slug: string; path: string } {
  const display = name.trim();
  if (!display) throw new WhiteboardValidationError('a whiteboard needs a name');
  // Checked before any folder is made: a refused group must not leave an empty folder holding the slug.
  const asked = opts.group === undefined ? null : parseGroupInput(opts.group);
  const group = asked === null ? null : adoptGroupSpelling(root, asked, null);
  const base = ensureWhiteboardsDir(root);
  const stem = slugBase(display);
  for (let n = 1; n < 10_000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const slug = `${stem.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (RESERVED_SLUGS.has(slug)) continue;
    const dir = join(base, slug);
    try {
      // Non-recursive: EEXIST (a live board, a symlink, a stray file) moves on to the next suffix,
      // and two concurrent creates of the same name can never share a folder.
      mkdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    const file = join(dir, `${slug}${BOARD_SUFFIX}`);
    const board = emptyWhiteboard(display, description);
    if (group) board.frontmatter = { ...board.frontmatter, group, [GROUP_BY_KEY]: opts.by ?? 'owner' };
    if (opts.design) board.frontmatter = { ...board.frontmatter, [DESIGN_KIND_KEY]: DESIGN_KIND };
    writeFileSync(file, serializeWhiteboard(board), { encoding: 'utf-8', flag: 'wx' });
    return { slug, path: file };
  }
  throw new WhiteboardValidationError(`could not find a free slug for '${display}'`);
}

/**
 * Make sure the default "Control Panel" board exists (A15); returns its slug and whether this
 * call created it. Runs under the board's own lockfile — the one `mutateWhiteboard` takes — so
 * two concurrent callers create it exactly once, and neither returns before the file is
 * written. An existing `control-panel` board is the default whatever its display name.
 */
export async function ensureDefaultWhiteboard(root: string): Promise<{ slug: string; created: boolean }> {
  const { slug, name } = DEFAULT_WHITEBOARD;
  const exists = () => {
    try {
      resolveWhiteboardPath(root, slug);
      return true;
    } catch (err) {
      if (err instanceof WhiteboardNotFoundError) return false;
      throw err;
    }
  };
  if (exists()) return { slug, created: false };
  const base = ensureWhiteboardsDir(root);
  const lockPath = join(base, '.locks', `${slug}.lock`);
  const held = await acquireFileLockWithin(lockPath, { waitMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS });
  if (!held) throw new WhiteboardLockError(`whiteboard '${slug}' is busy (another write holds its lock); try again`);
  try {
    if (exists()) return { slug, created: false };
    const dir = join(base, slug);
    // A symlink or a stray file at the slug is never written through; a plain empty folder
    // (a half-finished create) is filled in.
    if (isSymlink(dir)) throw new WhiteboardValidationError(`whiteboards/${slug} is a symlink; refusing to create the default board through it`);
    try {
      mkdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (!lstatSync(dir).isDirectory()) throw new WhiteboardValidationError(`whiteboards/${slug} is not a folder; refusing to create the default board`);
    }
    const file = join(dir, `${slug}${BOARD_SUFFIX}`);
    if (isSymlink(file)) throw new WhiteboardValidationError(`whiteboards/${slug}/${slug}${BOARD_SUFFIX} is a symlink; refusing to write through it`);
    try {
      writeFileSync(file, serializeWhiteboard(emptyWhiteboard(name, '')), { encoding: 'utf-8', flag: 'wx' });
    } catch (err) {
      // A `whiteboard create "Control Panel"` that raced us (it takes no lock) got there first.
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return { slug, created: false };
      throw err;
    }
    return { slug, created: true };
  } finally {
    releaseFileLock(lockPath);
  }
}

// ─── mutate ───────────────────────────────────────────────────────────────

export interface MutateOptions {
  /** Server origin, so a web widget URL pointing back at the dashboard is refused (D7). */
  selfOrigin?: string;
  /** How long a write waits for a lock whose holder does not change. */
  lockWaitMs?: number;
  /** The most a write waits in all while the lock keeps changing hands (a moving queue). */
  lockMaxWaitMs?: number;
  /**
   * Runs inside the board's lock once this call is settled: after the rename when it wrote
   * (`changed`), or after deciding nothing changed. The quick-edit journal hangs off it, so a
   * record is appended only for a write that landed and no other write can slip between them.
   */
  onCommitted?: (result: MutateResult) => void;
  /**
   * Refuse (413, nothing written) a write that GROWS the board past this many bytes by more than
   * `growSlack` (default 0). A write that keeps or shrinks the size, or barely grows a board
   * already over it (a moved shape's longer number), still lands: a big board stays editable.
   */
  maxBytes?: number;
  growSlack?: number;
  /**
   * Runs inside the board's lock after the new bytes are built and checked, BEFORE the rename,
   * only when something changes. A throw here writes nothing (the guest-change record is written
   * here first, so a board change without its undo record never lands).
   */
  beforeRename?: (next: Whiteboard, out: string) => void;
  /** The clock tombstones are aged by (tests). */
  now?: number;
}

export interface MutateResult {
  board: Whiteboard;
  rev: string;
  /** The rev of the bytes this write read under the lock, before its change. */
  before: string;
  /** False when the serialized result equalled the bytes on disk and nothing was written. */
  changed: boolean;
  /** How many old tombstones this write dropped from the file (merge.ts `pruneTombstones`). */
  purged: number;
}

/** An element's identity, `version:versionNonce`: the one test of "touched" (merge, quick edit, undo). */
export function identityKey(el: WhiteboardElement): string {
  return `${el.version}:${typeof el.versionNonce === 'number' ? el.versionNonce : 0}`;
}

/**
 * Tombstones do not pile up forever (a large real board was 8796 of 9650 elements): every write
 * drops the old ones (merge.ts `TOMBSTONE_KEEP_MS`) it did not itself touch ({@link pruneTombstones}) and records each id and
 * version in the board's purge ledger, so a stale copy of one is refused by the merge instead of
 * coming back; ledger entries leave after a day. A deletion an Undo can still take back (a quick
 * edit or a guest round not undone) keeps its tombstone: the undo restores over it.
 * Returns how many tombstones left.
 */
function purgeOldTombstones(root: string, slug: string, board: Whiteboard, now: number, before: ReadonlyMap<string, string>): number {
  let dropped = 0;
  let ledger = board.purged ?? {};
  if (hasPrunable(board.elements, { now, before })) {
    const pruned = pruneTombstones(board.elements, { now, before, keep: undoPins(root, slug) });
    if (pruned.dropped) {
      board.elements = pruned.elements;
      ledger = unionLedgers(ledger, pruned.purged);
      dropped = pruned.dropped;
    }
  }
  ledger = expireLedger(ledger, now);
  if (Object.keys(ledger).length) board.purged = ledger;
  else delete board.purged;
  return dropped;
}

/**
 * Every element an Undo still on offer would put back (`changed` of a quick edit or guest round
 * not undone). Read raw here, not through quick-edit.ts or guest-journal.ts (they import this
 * file); an unreadable record pins nothing, and a superset only keeps a tombstone longer.
 */
function undoPins(root: string, slug: string): Set<string> {
  const pins = new Set<string>();
  const add = (rec: unknown, open: (r: Record<string, unknown>) => boolean) => {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return;
    const r = rec as Record<string, unknown>;
    if (!open(r) || !Array.isArray(r.changed)) return;
    for (const id of r.changed) if (typeof id === 'string') pins.add(id);
  };
  try {
    const file = quickJournalPath(root, slug);
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf-8').split('\n')) {
        if (!line.trim()) continue;
        try { add(JSON.parse(line), (r) => r.undone !== true); } catch { /* skipped */ }
      }
    }
  } catch { /* a refused journal path pins nothing */ }
  try {
    const dir = guestJournalDir(root);
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!name.startsWith(`${slug}.`) || !name.endsWith('.json')) continue;
        const m = /^([A-Za-z0-9]{12})\.(\d{1,7})$/.exec(name.slice(slug.length + 1, -'.json'.length));
        if (!m) continue;
        try { add(JSON.parse(readFileSync(guestRecordPath(root, slug, m[1], Number(m[2])), 'utf-8')), (r) => r.undoneAt === null || r.undoneAt === undefined); } catch { /* skipped */ }
      }
    }
  } catch { /* a refused records folder pins nothing */ }
  return pins;
}

/**
 * The single write path. `fn` receives a private copy of the parsed board and returns the new
 * board (or mutates the copy and returns nothing). A board that fails to parse is never
 * written over (D12); a board that does not exist is never re-created (D11).
 */
export async function mutateWhiteboard(
  root: string,
  slug: string,
  fn: (board: Whiteboard) => Whiteboard | void,
  opts: MutateOptions = {},
): Promise<MutateResult> {
  const { dir, file } = resolveWhiteboardPath(root, slug);
  const base = ensureWhiteboardsDir(root);
  const lockPath = join(base, '.locks', `${slug}.lock`);
  // Parallel writers (several sessions converting one big board) take turns: a writer waits as
  // long as the queue moves, so a write is never refused only because others came first.
  const held = await acquireFileLockWithin(lockPath, {
    waitMs: opts.lockWaitMs ?? LOCK_WAIT_MS,
    staleMs: LOCK_STALE_MS,
    whileMoving: { maxWaitMs: opts.lockMaxWaitMs ?? LOCK_MAX_WAIT_MS },
  });
  if (!held) throw new WhiteboardLockError(`whiteboard '${slug}' is busy (another write holds its lock); try again`);
  try {
    // Re-resolve under the lock: the board may have been deleted while we waited.
    resolveWhiteboardPath(root, slug);
    const raw = readFileSync(file, 'utf-8');
    const current = parseWhiteboard(raw);
    const before = new Map(current.elements.map((e) => [e.id, identityKey(e)]));
    const draft = structuredClone(current);
    const next = fn(draft) ?? draft;

    const seen = new Set<string>();
    for (const el of next.elements) {
      if (seen.has(el.id)) throw new WhiteboardValidationError(`duplicate element id: ${el.id}`);
      seen.add(el.id);
      // Only what this write changes is validated: a hand-made board holding something Phase 1
      // would refuse (an image from Obsidian) stays editable around it.
      if (before.get(el.id) !== identityKey(el)) validateElement(el, { selfOrigin: opts.selfOrigin });
    }
    next.elements = stripTombstones(next.elements);
    const purged = purgeOldTombstones(root, slug, next, opts.now ?? Date.now(), before);

    // serializeWhiteboard proves by round trip that the bytes read back as exactly this board
    // (G11: a label holding its own `## Drawing` + json fence is refused there, for every writer).
    const out = serializeWhiteboard(next);
    const beforeRev = sha1(raw);
    if (out === raw) {
      const same: MutateResult = { board: current, rev: beforeRev, before: beforeRev, changed: false, purged: 0 };
      opts.onCommitted?.(same);
      return same;
    }
    if (opts.maxBytes !== undefined) {
      const outBytes = Buffer.byteLength(out, 'utf-8');
      if (outBytes > opts.maxBytes && outBytes - Buffer.byteLength(raw, 'utf-8') > (opts.growSlack ?? 0)) {
        throw new WhiteboardTooLargeError(`the board would be ${outBytes} bytes (max ${opts.maxBytes})`);
      }
    }
    opts.beforeRename?.(next, out);
    const tmp = join(dir, `.${slug}${BOARD_SUFFIX}.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(tmp, out, 'utf-8');
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    const done: MutateResult = { board: parseWhiteboard(out), rev: sha1(out), before: beforeRev, changed: true, purged };
    opts.onCommitted?.(done);
    return done;
  } finally {
    releaseFileLock(lockPath);
  }
}

/**
 * Rename a board: its display name (frontmatter `name`, verbatim) changes, its slug does not,
 * so tabs, agent homes (`whiteboard:` in a manifest) and links keep pointing at it.
 */
function checkBoardName(name: string): string {
  const display = name.trim();
  if (!display) throw new WhiteboardValidationError('a whiteboard needs a name');
  if (display.length > 200) throw new WhiteboardValidationError('a whiteboard name is at most 200 characters');
  // One line of text: a control or line-separator character would not survive the YAML round trip.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(display)) {
    throw new WhiteboardValidationError('a whiteboard name is one line of text, without control characters');
  }
  return display;
}

export async function renameWhiteboard(root: string, slug: string, name: string): Promise<{ slug: string; name: string; rev: string }> {
  const display = checkBoardName(name);
  const { board, rev } = await mutateWhiteboard(root, slug, (b) => {
    b.frontmatter = { ...b.frontmatter, name: display };
  });
  return { slug, name: boardName(board, slug), rev };
}

// ─── groups (the board explorer) ─────────────────────────────────────────

/**
 * A board's explorer group is its own frontmatter (`group`), so the team, another machine and
 * agents all see it, and brain sync merges it per key. `group-by` records who placed it
 * (pattern: the agent must not undo what the owner just did): an agent's write over an owner's
 * placement is refused with `owner_grouped` unless forced, and the owner taking a board out of
 * a group keeps `group-by: owner`, so the board stays his choice.
 */
export const GROUP_KEY = 'group';
export const GROUP_BY_KEY = 'group-by';
export type GroupAuthor = 'owner' | 'agent';

/** The most-carried spelling among `votes`, then the smallest string; null when none voted. */
function pickSpelling(votes: Map<string, number>): string | null {
  let best: string | null = null;
  let bestN = 0;
  for (const [spelling, n] of votes) {
    if (n > bestN || (n === bestN && best !== null && spelling < best)) { best = spelling; bestN = n; }
  }
  return best;
}

/**
 * The spelling a folder path lands under, one level at a time: the top folder takes the spelling
 * of an existing folder that folds the same way ("pazarlama/Reklamlar" -> "Pazarlama/Reklamlar"),
 * and a sub-folder the spelling of an existing sub-folder of that same top folder. Among several
 * spellings of one fold, the one most boards carry, then the smallest string: the same rule the
 * explorer uses to show it. `skip` is the board being written, which never votes; a board in
 * `ignore` (a folder being renamed away) never votes either.
 */
export function adoptGroupSpelling(root: string, name: string, skip: string | null, ignore?: (b: WhiteboardSummary) => boolean): string {
  // Level by level, at any depth: level i takes the spelling most boards whose path matches the
  // name's first i+1 parts (by fold) carry; a level no board has keeps the spelling given.
  const parts = folderParts(name);
  const keys = parts.map(foldGroup);
  const votes = parts.map(() => new Map<string, number>());
  for (const b of listWhiteboards(root)) {
    if (b.slug === skip || !b.group || ignore?.(b)) continue;
    const bParts = folderParts(b.group);
    for (let i = 0; i < parts.length && i < bParts.length; i += 1) {
      if (foldGroup(bParts[i]) !== keys[i]) break;
      votes[i].set(bParts[i], (votes[i].get(bParts[i]) ?? 0) + 1);
    }
  }
  return parts.map((p, i) => pickSpelling(votes[i]) ?? p).join(FOLDER_SEP);
}

export interface SetGroupOptions {
  by: GroupAuthor;
  /** The group the caller saw (`null` = ungrouped). A mismatch is `stale_group`; absent = no check. */
  expect?: string | null;
  /** Let an agent write over the owner's placement. */
  force?: boolean;
  /** Use an existing group's spelling (default). A rename resolves its name once and passes false. */
  adopt?: boolean;
}

function applyGroup(b: Whiteboard, slug: string, group: string | null, opts: SetGroupOptions): void {
  const current = readGroup(b.frontmatter[GROUP_KEY]);
  if (opts.expect !== undefined && opts.expect !== current) {
    throw new WhiteboardConflictError('stale_group', `'${slug}' is in ${current === null ? 'no group' : `'${current}'`} now, not ${opts.expect === null ? 'ungrouped' : `'${opts.expect}'`}; look again`);
  }
  if (opts.by === 'agent' && b.frontmatter[GROUP_BY_KEY] === 'owner' && !opts.force) {
    throw new WhiteboardConflictError('owner_grouped', `the owner placed '${slug}' ${current === null ? 'outside any group' : `in '${current}'`}; pass --force only if the owner asked for this move`);
  }
  if (current === group && b.frontmatter[GROUP_KEY] === group) return;
  const fm = { ...b.frontmatter };
  if (group === null) {
    delete fm[GROUP_KEY];
    // The owner's "out of the group" is still his placement; only an agent's clear forgets who.
    if (opts.by === 'owner') fm[GROUP_BY_KEY] = 'owner';
    else delete fm[GROUP_BY_KEY];
  } else {
    fm[GROUP_KEY] = group;
    fm[GROUP_BY_KEY] = opts.by;
  }
  b.frontmatter = fm;
}

/** Put a board in a group (`null` = out of its group). One locked write; see {@link SetGroupOptions}. */
export async function setWhiteboardGroup(
  root: string,
  slug: string,
  group: unknown,
  opts: SetGroupOptions,
): Promise<{ slug: string; group: string | null; rev: string }> {
  const asked = parseGroupInput(group);
  const target = asked !== null && opts.adopt !== false ? adoptGroupSpelling(root, asked, slug) : asked;
  const { board, rev } = await mutateWhiteboard(root, slug, (b) => applyGroup(b, slug, target, opts));
  return { slug, group: readGroup(board.frontmatter[GROUP_KEY]), rev };
}

/**
 * A board's name and group in ONE write (the dashboard's PATCH), so the two never land apart.
 * `name` / `group` absent = left alone.
 */
export async function patchWhiteboardMeta(
  root: string,
  slug: string,
  patch: { name?: string; group?: unknown; expectGroup?: string | null; by: GroupAuthor },
): Promise<{ slug: string; name: string; group: string | null; rev: string }> {
  const display = patch.name === undefined ? undefined : checkBoardName(patch.name);
  const hasGroup = 'group' in patch;
  const asked = hasGroup ? parseGroupInput(patch.group) : null;
  const target = hasGroup && asked !== null ? adoptGroupSpelling(root, asked, slug) : asked;
  const { board, rev } = await mutateWhiteboard(root, slug, (b) => {
    if (display !== undefined) b.frontmatter = { ...b.frontmatter, name: display };
    if (hasGroup) applyGroup(b, slug, target, { by: patch.by, expect: patch.expectGroup });
  });
  return { slug, name: boardName(board, slug), group: readGroup(board.frontmatter[GROUP_KEY]), rev };
}

/** Is `group` the folder `key` (folded) or one of its sub-folders? */
function inFolder(group: string, key: string): boolean {
  const g = foldGroup(group);
  return g === key || g.startsWith(`${key}${FOLDER_SEP}`);
}

/**
 * Rename a folder, or move it into any other folder (folders nest as deep as the owner likes).
 * Every board in the folder AND in its sub-folders moves with it: "Pazarlama" -> "Marketing"
 * takes "Pazarlama/Reklamlar" to "Marketing/Reklamlar". `to` may name a top folder or a folder
 * at any depth ("Pazarlama/Reklamlar" -> "Ürün" makes it a top folder; "Funnel" ->
 * "Pazarlama/Funnel" puts it inside). `to: null` deletes the folder and nothing else: its
 * contents come out one level, into the folder it sat in (a top folder's boards to no folder,
 * its sub-folders become top folders). A move into itself, or one that would make any path
 * longer than {@link GROUP_PATH_MAX}, is refused before any board is touched.
 *
 * The new name is resolved ONCE, before any board is touched: a case-, accent- or ı-only change
 * ("Satis" -> "Satış") is taken as typed, and only a name that folds to a DIFFERENT existing
 * folder adopts its spelling. The boards are found by fold, so every spelling of the folder
 * moves, and each is written with its own current value as `expect`, under its own lock: a board
 * the owner dragged out meanwhile is skipped, never overwritten. Idempotent: a retry moves
 * whatever is left.
 */
export async function renameWhiteboardGroup(
  root: string,
  from: unknown,
  to: unknown,
  opts: { by: GroupAuthor; force?: boolean },
): Promise<{ from: string; to: string | null; moved: string[]; skipped: string[]; failed: { slug: string; reason: string }[] }> {
  if (from === null) throw new WhiteboardValidationError('name the folder to rename');
  const source = parseGroupInput(from) as string;
  const asked = parseGroupInput(to);
  const key = foldGroup(source);
  const boards = listWhiteboards(root).filter((b) => b.group && inFolder(b.group, key));
  const sourceDepth = folderParts(source).length;
  if (asked !== null && inFolder(asked, key) && foldGroup(asked) !== key) {
    throw new WhiteboardValidationError(`'${source}' cannot go inside itself`);
  }
  if (asked !== null) {
    // Every path under the folder moves with it: its boards' and its empty folders' alike.
    const below = [...boards.map((b) => b.group as string), ...readGroupsFile(root).empty.filter((g) => inFolder(g, key))];
    const longest = Math.max(0, ...below.map((g) => groupLength(folderParts(g).slice(sourceDepth).join(FOLDER_SEP))));
    if (groupLength(asked) + (longest > 0 ? longest + 1 : 0) > GROUP_PATH_MAX) {
      throw new WhiteboardValidationError(`moving '${source}' there would make a folder path longer than ${GROUP_PATH_MAX} characters`);
    }
  }
  // The new spelling, against folders other than the one being renamed (a case-only change is taken as typed).
  const target = asked !== null && foldGroup(asked) !== key
    ? adoptGroupSpelling(root, asked, null, (b) => !!b.group && inFolder(b.group, key))
    : asked;
  // The folder a deleted folder's contents fall into, in the spelling the boards under it carry
  // (the deleted folder's own boards vote too: they carry the parent's spelling).
  const up = parentFolder(source);
  const parent = up !== null ? adoptGroupSpelling(root, up, null) : null;
  const moved: string[] = [];
  const skipped: string[] = [];
  const failed: { slug: string; reason: string }[] = [];
  for (const b of boards) {
    const current = b.group as string;
    const rest = folderParts(current).slice(sourceDepth);
    const next = target !== null
      ? [...folderParts(target), ...rest].join(FOLDER_SEP)
      : rest.length > 0 ? [...(parent !== null ? folderParts(parent) : []), ...rest].join(FOLDER_SEP) : parent;
    try {
      // A sub-folder lifted one level (a deleted parent) adopts an existing folder's spelling there.
      const write = target === null && rest.length > 0 && next !== null ? adoptGroupSpelling(root, next, b.slug, (x) => !!x.group && inFolder(x.group, key)) : next;
      await setWhiteboardGroup(root, b.slug, write, { by: opts.by, force: opts.force, expect: current, adopt: false });
      moved.push(b.slug);
    } catch (err) {
      if (err instanceof WhiteboardConflictError && err.code === 'stale_group') { skipped.push(b.slug); continue; }
      failed.push({ slug: b.slug, reason: err instanceof WhiteboardConflictError ? err.code : (err as Error).message });
    }
  }
  // The folder keeps its place in the explorer under its new name (a delete drops it), and its
  // empty sub-folders move with it. Best-effort: the boards moved, a busy order file must not
  // turn that into an error.
  if (failed.length === 0) {
    try { await renameInGroupOrder(root, source, target); } catch { /* order is a preference */ }
  }
  return { from: source, to: target, moved, skipped, failed };
}

// ─── trash ────────────────────────────────────────────────────────────────

/**
 * A deleted board is never removed: its folder moves to `whiteboards/.trash/<slug>-<ms>/`, and
 * the trash carries its own `*` .gitignore, so the history stays on this machine and never
 * travels to teammates through brain sync. {@link restoreWhiteboard} brings it back.
 */
export const TRASH_DIR = '.trash';
const TRASH_ENTRY_RE = /^([a-z0-9][a-z0-9-]*)-(\d{10,})$/;

export interface TrashedWhiteboard {
  /** The trash folder's name, `<slug>-<ms>`: what {@link restoreWhiteboard} takes. */
  id: string;
  slug: string;
  name: string;
  elements: number;
  deletedAt: string;
}

function trashDir(root: string): string {
  return join(whiteboardsDir(root), TRASH_DIR);
}

/**
 * The newest trash entry of a board that is no longer live, or null (a readdir, no read: the
 * library poll asks it for a library that went away, so its box can offer "restore").
 */
export function trashedEntryOf(root: string, slug: string): string | null {
  let entries: string[];
  try {
    if (!lstatSync(trashDir(root)).isDirectory()) return null;
    entries = readdirSync(trashDir(root));
  } catch {
    return null;
  }
  let best: { id: string; ms: number } | null = null;
  for (const id of entries) {
    const m = TRASH_ENTRY_RE.exec(id);
    if (!m || m[1] !== slug) continue;
    const ms = Number(m[2]);
    if (!best || ms > best.ms) best = { id, ms };
  }
  return best?.id ?? null;
}

function ensureTrashDir(root: string): string {
  const trash = trashDir(root);
  if (isSymlink(trash) || (existsSync(trash) && !lstatSync(trash).isDirectory())) {
    throw new WhiteboardValidationError('whiteboards/.trash is not a plain folder; refusing to move a board into it');
  }
  if (!existsSync(trash)) mkdirSync(trash);
  const ignore = join(trash, '.gitignore');
  if (isSymlink(ignore)) throw new WhiteboardValidationError('whiteboards/.trash/.gitignore is a symlink; refusing to write through it');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n', 'utf-8');
  return trash;
}

export async function withBoardLock<T>(root: string, slug: string, fn: () => T): Promise<T> {
  const base = ensureWhiteboardsDir(root);
  const lockPath = join(base, '.locks', `${slug}.lock`);
  const held = await acquireFileLockWithin(lockPath, { waitMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS });
  if (!held) throw new WhiteboardLockError(`whiteboard '${slug}' is busy (another write holds its lock); try again`);
  try {
    return fn();
  } finally {
    releaseFileLock(lockPath);
  }
}

/**
 * Move a board into the trash. Taken under the board's own lock, so a write in flight either
 * lands before the move or finds the board gone, never a half-moved folder.
 */
export async function trashWhiteboard(root: string, slug: string): Promise<{ id: string }> {
  resolveWhiteboardPath(root, slug);
  return withBoardLock(root, slug, () => {
    const { dir } = resolveWhiteboardPath(root, slug);
    const trash = ensureTrashDir(root);
    let ms = Date.now();
    while (existsSync(join(trash, `${slug}-${ms}`))) ms++;
    const id = `${slug}-${ms}`;
    renameSync(dir, join(trash, id));
    // A board made again under this slug starts with no quick-edit history.
    dropQuickJournal(root, slug);
    dropGuestJournal(root, slug);
    return { id };
  });
}

/** A trash entry's folder and board file, refusing anything not plain and contained. */
function resolveTrashEntry(root: string, id: string): { dir: string; file: string; slug: string; ms: number } | null {
  const m = TRASH_ENTRY_RE.exec(id);
  if (!m || !isValidWhiteboardSlug(m[1])) return null;
  const trash = trashDir(root);
  try {
    if (!lstatSync(trash).isDirectory()) return null;
  } catch {
    return null;
  }
  const dir = safeChildPath(trash, id);
  if (!dir || isSymlink(dir)) return null;
  const file = safeChildPath(dir, `${m[1]}${BOARD_SUFFIX}`);
  if (!file) return null;
  try {
    if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) return null;
  } catch {
    return null;
  }
  return { dir, file, slug: m[1], ms: Number(m[2]) };
}

/** The trash, newest first. A board that does not parse is listed under its slug. */
export function listTrashedWhiteboards(root: string): TrashedWhiteboard[] {
  let entries: string[];
  try {
    if (!lstatSync(trashDir(root)).isDirectory()) return [];
    entries = readdirSync(trashDir(root));
  } catch {
    return [];
  }
  const out: TrashedWhiteboard[] = [];
  for (const id of entries) {
    const entry = resolveTrashEntry(root, id);
    if (!entry) continue;
    let name = entry.slug;
    let elements = 0;
    try {
      const board = parseWhiteboard(readFileSync(entry.file, 'utf-8'));
      name = boardName(board, entry.slug);
      elements = board.elements.filter((e) => e.isDeleted !== true).length;
    } catch { /* listed by slug: it can still be restored and fixed by hand */ }
    out.push({ id, slug: entry.slug, name, elements, deletedAt: new Date(entry.ms).toISOString() });
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** The comments file beside a board (comments.ts COMMENTS_SUFFIX; a test pins them equal). */
export const COMMENTS_FILE_SUFFIX = '.comments.json';

/**
 * Bring a trashed board back. It returns under its old slug when that is free; a board made
 * since under the same slug keeps it, and the restored one takes `<slug>-2`, `-3`….
 */
export async function restoreWhiteboard(root: string, id: string): Promise<{ slug: string }> {
  const first = resolveTrashEntry(root, id);
  if (!first) throw new WhiteboardNotFoundError(`nothing in the trash named '${id}'`);
  const base = ensureWhiteboardsDir(root);
  const free = (slug: string) => !RESERVED_SLUGS.has(slug) && !existsSync(join(base, slug)) && !isSymlink(join(base, slug));
  for (let n = 1; n < 10_000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const slug = `${first.slug.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!free(slug)) continue;
    const done = await withBoardLock(root, slug, () => {
      if (!free(slug)) return false;
      const entry = resolveTrashEntry(root, id);
      if (!entry) throw new WhiteboardNotFoundError(`nothing in the trash named '${id}'`);
      const dir = join(base, slug);
      renameSync(entry.dir, dir);
      if (slug !== entry.slug) {
        renameSync(join(dir, `${entry.slug}${BOARD_SUFFIX}`), join(dir, `${slug}${BOARD_SUFFIX}`));
        // Every file named for the board follows it (its comments, W3): a plain file only,
        // never a link. The comments file name is spelled here so store.ts imports no comments code.
        const oldComments = join(dir, `${entry.slug}${COMMENTS_FILE_SUFFIX}`);
        if (existsSync(oldComments) && !isSymlink(oldComments) && lstatSync(oldComments).isFile()) {
          renameSync(oldComments, join(dir, `${slug}${COMMENTS_FILE_SUFFIX}`));
        }
      }
      return true;
    });
    if (done) return { slug };
  }
  throw new WhiteboardValidationError(`could not find a free slug to restore '${first.slug}'`);
}

// ─── the quick-edit journal ───────────────────────────────────────────────

/**
 * Where a board's quick edits are recorded (plan C3): `whiteboards/.locks/quick/<slug>.jsonl`.
 * `.locks/` is ignored by every vault's `whiteboards/.gitignore`, old ones included, and `quick/`
 * carries its own `*` .gitignore too. Every hop is lstat-checked and the realpath must stay inside
 * `whiteboards/`: a symlinked `.locks`, `quick` or journal is refused, never followed.
 */
export function quickJournalPath(root: string, slug: string, opts: { create?: boolean } = {}): string {
  if (!isValidWhiteboardSlug(slug)) throw new WhiteboardNotFoundError(`invalid whiteboard slug '${slug}'`);
  const base = opts.create ? ensureWhiteboardsDir(root) : whiteboardsDir(root);
  const locks = join(base, '.locks');
  const quick = join(locks, 'quick');
  const refuse = (what: string) => new WhiteboardValidationError(`whiteboards/${what} is not a plain folder or file; refusing the quick-edit journal`);
  for (const [p, what] of [[base, ''], [locks, '.locks'], [quick, '.locks/quick']] as const) {
    if (isSymlink(p)) throw refuse(what);
    if (existsSync(p)) {
      if (!lstatSync(p).isDirectory()) throw refuse(what);
    } else if (opts.create) {
      mkdirSync(p);
    }
  }
  if (opts.create) {
    const ignore = join(quick, '.gitignore');
    if (isSymlink(ignore)) throw refuse('.locks/quick/.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n', 'utf-8');
  }
  const file = safeChildPath(quick, `${slug}.jsonl`);
  if (!file) throw refuse(`.locks/quick/${slug}.jsonl`);
  if (isSymlink(file)) throw refuse(`.locks/quick/${slug}.jsonl`);
  if (existsSync(file) && !lstatSync(file).isFile()) throw refuse(`.locks/quick/${slug}.jsonl`);
  if (existsSync(quick)) {
    const realBase = realPath(base);
    if (!realPath(quick).startsWith(realBase + sep)) throw refuse('.locks/quick');
  }
  return file;
}

/** Drop a board's quick-edit journal (the board was deleted). Never throws: a refused path is left. */
export function dropQuickJournal(root: string, slug: string): void {
  try {
    rmSync(quickJournalPath(root, slug), { force: true });
  } catch { /* nothing to drop, or a path we refuse to touch */ }
}

// ─── the guest-change records (wb-paylasim-yetki D5) ─────────────────────

/** A share id (registry.ts: 12 characters of [A-Za-z0-9]). */
export const GUEST_SHARE_ID_RE = /^[A-Za-z0-9]{12}$/;

/**
 * The folder of a board's guest-change records, `whiteboards/.locks/guest/` (gitignored with every
 * `.locks/`, and carrying its own `*` .gitignore). Lives here, beside the quick journal, so
 * `trashWhiteboard` can drop a board's records without importing guest-journal.ts. Every hop is
 * lstat-checked and the realpath must stay inside `whiteboards/`: a symlink is refused.
 */
export function guestJournalDir(root: string, opts: { create?: boolean } = {}): string {
  const base = opts.create ? ensureWhiteboardsDir(root) : whiteboardsDir(root);
  const locks = join(base, '.locks');
  const guest = join(locks, 'guest');
  const refuse = (what: string) => new WhiteboardValidationError(`whiteboards/${what} is not a plain folder or file; refusing the guest-change records`);
  for (const [p, what] of [[base, ''], [locks, '.locks'], [guest, '.locks/guest']] as const) {
    if (isSymlink(p)) throw refuse(what);
    if (existsSync(p)) {
      if (!lstatSync(p).isDirectory()) throw refuse(what);
    } else if (opts.create) {
      mkdirSync(p);
    }
  }
  if (opts.create) {
    const ignore = join(guest, '.gitignore');
    if (isSymlink(ignore)) throw refuse('.locks/guest/.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n', 'utf-8');
  }
  if (existsSync(guest)) {
    const realBase = realPath(base);
    if (!realPath(guest).startsWith(realBase + sep)) throw refuse('.locks/guest');
  }
  return guest;
}

/** One record's file: `<slug>.<share>.<round>.json`, checked like the folder. */
export function guestRecordPath(root: string, slug: string, share: string, round: number, opts: { create?: boolean } = {}): string {
  if (!isValidWhiteboardSlug(slug)) throw new WhiteboardNotFoundError(`invalid whiteboard slug '${slug}'`);
  if (!GUEST_SHARE_ID_RE.test(share) || !Number.isInteger(round) || round < 1 || round > 1_000_000) {
    throw new WhiteboardValidationError('not a guest-change record');
  }
  const dir = guestJournalDir(root, opts);
  const name = `${slug}.${share}.${round}.json`;
  const file = safeChildPath(dir, name);
  if (!file || isSymlink(file) || (existsSync(file) && !lstatSync(file).isFile())) {
    throw new WhiteboardValidationError(`whiteboards/.locks/guest/${name} is not a plain file; refusing it`);
  }
  return file;
}

/** Drop every guest-change record of a board (it was deleted). Never throws. */
export function dropGuestJournal(root: string, slug: string): void {
  try {
    const dir = guestJournalDir(root);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${slug}.`) || !name.endsWith('.json')) continue;
      const rest = name.slice(slug.length + 1, -'.json'.length);
      if (!/^[A-Za-z0-9]{12}\.\d{1,7}$/.test(rest)) continue;
      const file = join(dir, name);
      if (!isSymlink(file)) rmSync(file, { force: true });
    }
  } catch { /* nothing to drop, or a path we refuse to touch */ }
}
