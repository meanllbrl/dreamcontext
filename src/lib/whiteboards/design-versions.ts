/**
 * Numbered screen versions (blocker 10): a screen master is never overwritten in place. Before a
 * write changes a screen (its HTML or its meta), the version it replaces is kept as `v<n>` beside
 * the board, in `<board dir>/.screen-versions/<master>.json`; `design version list` shows them
 * and `design version restore` brings one back (keeping the current one first, so a restore is
 * itself undoable). Nothing here ever deletes a version.
 *
 * Paths: the board folder comes from `resolveWhiteboardPath` (lstat, no symlinked folder); the
 * versions folder and file are lstat-checked and refused when they are symlinks.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesignMaster } from './design.js';
import { MASTER_NAME_RE } from './design.js';
import { WhiteboardValidationError } from './errors.js';
import { designOf } from './design-ops.js';
import type { Whiteboard } from './format.js';
import { resolveWhiteboardPath } from './store.js';

const DIR = '.screen-versions';

export interface ScreenVersion {
  /** 1, 2, 3 … in the order they were kept. */
  n: number;
  /** When it was replaced (ISO). */
  at: string;
  master: DesignMaster;
  html: string;
  /** Set on a version kept by a restore: the version that was brought back over it. */
  restoredTo?: number;
}

interface VersionFile {
  versions: ScreenVersion[];
  /** When the screen was first drawn on the board (ISO); absent on a file written before 2026-12-26. */
  created?: string;
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function fileOf(root: string, slug: string, name: string, make: boolean): string {
  if (!MASTER_NAME_RE.test(name)) throw new WhiteboardValidationError(`invalid master name '${name}'`);
  const { dir } = resolveWhiteboardPath(root, slug);
  const vdir = join(dir, DIR);
  if (isSymlink(vdir)) throw new WhiteboardValidationError(`${slug}/${DIR} is a symlink; refused`);
  if (make) mkdirSync(vdir, { recursive: true });
  const file = join(vdir, `${name}.json`);
  if (isSymlink(file)) throw new WhiteboardValidationError(`${slug}/${DIR}/${name}.json is a symlink; refused`);
  return file;
}

/** One screen's versions file: its kept versions, oldest first ([] when none), and when it was created. */
export function screenHistory(root: string, slug: string, name: string): { versions: ScreenVersion[]; created: string | null } {
  const file = fileOf(root, slug, name, false);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch {
    return { versions: [], created: null };
  }
  let parsed: VersionFile;
  try {
    parsed = JSON.parse(raw) as VersionFile;
  } catch (err) {
    // Never treated as empty: the next write would replace every kept version.
    throw new WhiteboardValidationError(`${slug}/${DIR}/${name}.json does not parse (${(err as Error).message}); fix or move it before writing '${name}' again`);
  }
  const versions = Array.isArray(parsed?.versions) ? parsed.versions.filter((v) => v && typeof v.n === 'number' && typeof v.html === 'string' && v.master && typeof v.master === 'object') : [];
  return { versions, created: typeof parsed?.created === 'string' ? parsed.created : null };
}

/** Every kept version of one screen, oldest first ([] when none). */
export function listScreenVersions(root: string, slug: string, name: string): ScreenVersion[] {
  return screenHistory(root, slug, name).versions;
}

function writeHistory(root: string, slug: string, name: string, history: VersionFile): void {
  const file = fileOf(root, slug, name, true);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(history, null, 1));
  renameSync(tmp, file);
}

/** Same screen? (HTML and meta both; key order of the meta does not count.) */
function same(a: { master: DesignMaster; html: string }, b: { master: DesignMaster; html: string }): boolean {
  if (a.html !== b.html) return false;
  const norm = (m: DesignMaster) => JSON.stringify(Object.keys(m).sort().map((k) => [k, (m as unknown as Record<string, unknown>)[k]]));
  return norm(a.master) === norm(b.master);
}

/**
 * Keep `prev` (the screen as it is now) as the next version, when `next` changes it. Returns the
 * kept version's number, or null when nothing changed. Written atomically (tmp + rename).
 */
export function keepScreenVersion(
  root: string,
  slug: string,
  prev: { master: DesignMaster; html: string },
  next: { master: DesignMaster; html: string },
  extra: { restoredTo?: number } = {},
): number | null {
  if (same(prev, next)) return null;
  const { versions, created } = screenHistory(root, slug, prev.master.name);
  const n = versions.reduce((m, v) => Math.max(m, v.n), 0) + 1;
  versions.push({ n, at: new Date().toISOString(), master: prev.master, html: prev.html, ...(extra.restoredTo ? { restoredTo: extra.restoredTo } : {}) });
  writeHistory(root, slug, prev.master.name, { versions, ...(created ? { created } : {}) });
  return n;
}

/** One kept version by number, or a refusal naming the ones there are. */
export function screenVersion(root: string, slug: string, name: string, n: number): ScreenVersion {
  const all = listScreenVersions(root, slug, name);
  const hit = all.find((v) => v.n === n);
  if (!hit) throw new WhiteboardValidationError(`'${name}' on ${slug} has no v${n} (kept: ${all.map((v) => `v${v.n}`).join(', ') || 'none yet'})`);
  return hit;
}

/** Levels whose masters are screens of a flow (the ones that keep versions). */
const VERSIONED = new Set(['screen', 'frame']);

/**
 * Call inside the write's `mutateWhiteboard`, BEFORE `upsertMaster`: when `next` replaces a screen
 * that is on the board and changes it, the screen as it is now is kept as the next version. A
 * screen that was not on the board gets its creation time instead (design-changes.ts reads it).
 */
export function keepBeforeUpsert(root: string, slug: string, board: Whiteboard, next: { master: DesignMaster; html: string }, extra: { restoredTo?: number } = {}): number | null {
  const cur = designOf(board).masters.get(next.master.name);
  if (!cur) {
    if (next.master.level && VERSIONED.has(next.master.level)) {
      writeHistory(root, slug, next.master.name, { versions: listScreenVersions(root, slug, next.master.name), created: new Date().toISOString() });
    }
    return null;
  }
  const level = cur.master.level ?? next.master.level;
  if (!level || !VERSIONED.has(level)) return null;
  return keepScreenVersion(root, slug, { master: cur.master, html: cur.html }, next, extra);
}
