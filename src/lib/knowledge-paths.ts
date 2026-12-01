/**
 * Every rule for a knowledge path the app touches (C1 of the Knowledge notebook plan).
 *
 * No route or helper builds a knowledge path any other way. Knowledge content is untrusted
 * (agents and teammates write it, git sync delivers it), so a path is accepted only when
 * every hop from `knowledge/` is a real directory (never a symlink), the final realpath stays
 * inside realpath(`knowledge/`), and the target is a regular file.
 *
 * Existing shapes are law: any slug the index produces today is accepted (upper case, dots
 * inside a segment, `*.excalidraw`, nested folders). Only a name the APP generates from a
 * title goes through the stricter generated-name rule.
 */
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { slugify } from './id.js';
import { isExcalidrawPath } from './excalidraw-text.js';

export type PathFailure = 'invalid_path' | 'not_found' | 'symlink';

export class KnowledgePathError extends Error {
  constructor(public readonly code: PathFailure, message: string) {
    super(message);
  }
}

export function knowledgeDir(root: string): string {
  return join(root, 'knowledge');
}

/** The features folder: notes never move into it (a PRD is made by its own command). */
export const FEATURES_FOLDER = 'features';
/** The local trash folder (a dot folder: the index and recall glob with `dot:false`). */
export const TRASH_DIR = '.trash';
/** A root page may not be named this (it would read as the trash routes). */
export const RESERVED_ROOT_NAMES = new Set(['trash']);

/**
 * Shape of a slug or folder string: no '', NUL, `.`/`..` segment, a segment starting with `.`,
 * a backslash, or an absolute path. `allowEmpty` lets the root folder (`''`) through.
 */
export function shapeError(rel: string, allowEmpty = false): string | null {
  if (typeof rel !== 'string') return 'not a string';
  if (rel === '') return allowEmpty ? null : 'empty';
  if (rel.includes('\0')) return 'NUL byte';
  if (rel.includes('\\')) return 'backslash';
  if (rel.startsWith('/')) return 'absolute';
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return `segment "${seg}"`;
    if (seg.startsWith('.')) return `dot segment "${seg}"`;
  }
  return null;
}

function realKnowledgeDir(root: string): string {
  const dir = knowledgeDir(root);
  let st;
  try { st = lstatSync(dir); } catch { throw new KnowledgePathError('not_found', 'knowledge/ does not exist'); }
  if (st.isSymbolicLink()) throw new KnowledgePathError('symlink', 'knowledge/ is a symlink');
  if (!st.isDirectory()) throw new KnowledgePathError('not_found', 'knowledge/ is not a directory');
  return realpathSync(dir);
}

function contained(realBase: string, real: string): boolean {
  return real === realBase || real.startsWith(realBase + sep);
}

/**
 * lstat every hop of `rel` (folder segments) under `base`; every one must be a real directory.
 * Returns false when a hop is missing; throws on a symlink or a non-directory.
 */
function walkDirs(base: string, segs: string[]): boolean {
  let cur = base;
  for (const seg of segs) {
    cur = join(cur, seg);
    let st;
    try { st = lstatSync(cur); } catch { return false; }
    if (st.isSymbolicLink()) throw new KnowledgePathError('symlink', `symlink in path: ${seg}`);
    if (!st.isDirectory()) throw new KnowledgePathError('invalid_path', `not a folder: ${seg}`);
  }
  return true;
}

export interface ResolvedPage {
  slug: string;
  /** Absolute path as joined (`knowledge/<slug>.md`). */
  abs: string;
  /** The resolved realpath (lock key). */
  real: string;
}

/** Existing-shape rule: an existing page file, no symlink anywhere, contained. */
export function resolveExistingPage(root: string, slug: string): ResolvedPage {
  const why = shapeError(slug);
  if (why) throw new KnowledgePathError('invalid_path', `Invalid knowledge slug (${why})`);
  const realBase = realKnowledgeDir(root);
  const segs = slug.split('/');
  if (!walkDirs(knowledgeDir(root), segs.slice(0, -1))) {
    throw new KnowledgePathError('not_found', `Knowledge file not found: ${slug}`);
  }
  const abs = join(knowledgeDir(root), `${slug}.md`);
  let st;
  try { st = lstatSync(abs); } catch { throw new KnowledgePathError('not_found', `Knowledge file not found: ${slug}`); }
  if (st.isSymbolicLink()) throw new KnowledgePathError('symlink', 'symlinked page');
  if (!st.isFile()) throw new KnowledgePathError('not_found', `Not a page: ${slug}`);
  const real = realpathSync(abs);
  if (!contained(realBase, real)) throw new KnowledgePathError('invalid_path', 'outside knowledge/');
  return { slug, abs, real };
}

/** True when the slug lives in `features/` or below. */
export function isUnderFeatures(rel: string): boolean {
  return rel === FEATURES_FOLDER || rel.startsWith(`${FEATURES_FOLDER}/`);
}

/**
 * Folder rule (create, move): `''` (the root) or an existing directory under `knowledge/`,
 * lstat'ed per hop, contained, not `features/` or below, no dot segment. Returns the absolute dir.
 */
export function resolveFolder(root: string, folder: string): string {
  const why = shapeError(folder, true);
  if (why) throw new KnowledgePathError('invalid_path', `Invalid folder (${why})`);
  if (isUnderFeatures(folder)) throw new KnowledgePathError('invalid_path', 'Pages cannot be moved into features/');
  const realBase = realKnowledgeDir(root);
  if (folder === '') return knowledgeDir(root);
  if (!walkDirs(knowledgeDir(root), folder.split('/'))) {
    throw new KnowledgePathError('not_found', `Folder not found: ${folder}`);
  }
  const abs = join(knowledgeDir(root), folder);
  if (!contained(realBase, realpathSync(abs))) throw new KnowledgePathError('invalid_path', 'outside knowledge/');
  return abs;
}

/**
 * Origin rule (restore only): the folder a page came from, whatever it is (`features/`
 * included), lstat'ed per hop, contained, no dot segment. Returns null when it no longer
 * exists (the caller falls back to the root).
 */
export function resolveOriginFolder(root: string, folder: string): string | null {
  const why = shapeError(folder, true);
  if (why) throw new KnowledgePathError('invalid_path', `Invalid folder (${why})`);
  const realBase = realKnowledgeDir(root);
  if (folder === '') return knowledgeDir(root);
  try {
    if (!walkDirs(knowledgeDir(root), folder.split('/'))) return null;
  } catch {
    return null;
  }
  const abs = join(knowledgeDir(root), folder);
  if (!contained(realBase, realpathSync(abs))) return null;
  return abs;
}

/** Folder part of a slug (`''` at the root). */
export function folderOf(slug: string): string {
  const i = slug.lastIndexOf('/');
  return i < 0 ? '' : slug.slice(0, i);
}

/** Last segment of a slug. */
export function baseOf(slug: string): string {
  const i = slug.lastIndexOf('/');
  return i < 0 ? slug : slug.slice(i + 1);
}

/**
 * Suffix rule: insert `tag` before the kind suffix (`.excalidraw`), so `plan.excalidraw`
 * becomes `plan-restored.excalidraw` and a board keeps its kind.
 */
export function withSuffix(base: string, tag: string): string {
  const kind = base.endsWith('.excalidraw') ? '.excalidraw' : '';
  const stem = kind ? base.slice(0, -kind.length) : base;
  return `${stem}${tag}${kind}`;
}

/** The generated-name rule: one segment from a title; empty fold → `untitled-<date>`. */
export function generatedBaseName(title: string, date: string): string {
  const s = slugify(title ?? '');
  return s || `untitled-${date}`;
}

/** True when a page path is free (nothing at it, not even a dangling symlink). */
export function isFree(abs: string): boolean {
  try { lstatSync(abs); return false; } catch { return true; }
}

/**
 * Create an infrastructure folder (`knowledge/.trash`, `state/.locks`) under `root`, only
 * after an lstat of each existing hop shows no symlink. Returns the absolute path.
 */
export function ensureInfraDir(root: string, rel: string): string {
  let cur = root;
  for (const seg of rel.split('/')) {
    cur = join(cur, seg);
    let st;
    try { st = lstatSync(cur); } catch { st = null; }
    if (st) {
      if (st.isSymbolicLink()) throw new KnowledgePathError('symlink', `symlink at ${rel}`);
      if (!st.isDirectory()) throw new KnowledgePathError('invalid_path', `not a folder: ${rel}`);
      continue;
    }
    mkdirSync(cur);
  }
  return cur;
}

// Data-structures pages render as a schema (their ```sql fences); the reader's display rule.
const SQL_FENCE = /```sql\s*\n[\s\S]*?```/i;

/**
 * The one diagram predicate: an Excalidraw board, or a data-structures page the reader draws
 * as a schema. Diagram pages are read-only for body, move and trash (a board lives in a folder
 * with its tooling files); they can still be pinned and renamed.
 */
export function isDiagramPage(slug: string, body: string): boolean {
  if (isExcalidrawPath(`${slug}.md`)) return true;
  return slug.startsWith('data-structures/') && SQL_FENCE.test(body);
}
