/**
 * The memory-tags sidecar (plan kural-yeri C3, decision 3): `core/memory-tags.json`.
 *
 * The prose of `core/0.soul.md`, `core/2.memory.md` and `people/<slug>.md` stays hand-editable; each
 * bullet is one record of the memory index whose id is derived from its file and lead (`bulletId`), so
 * two clones derive the same id. Its tags (event paths, severity, always, links) live here, one entry
 * per record id, naming the source `file`. In git: merged per id, the newest `at` wins
 * ({@link mergeMemoryTags}), and a removal is a tombstone entry, so an undo on one clone survives a
 * sync with another.
 *
 * Who sees what (C5): {@link readMemoryTags} returns only entries whose `file` this machine indexes:
 * project files, and the gated person's own `people/<slug>.md`. Another person's entries stay in the
 * file as data; they are never returned, listed, moved or dropped here.
 *
 * Every write goes through {@link writeMemoryTag}: under the sidecar's own lock, re-read, one entry set,
 * temp + rename. An entry this CLI cannot read is kept verbatim (never rewritten away) and listed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { withFileLockSync } from './file-lock.js';
import { keyPath, realPath } from './real-path.js';
import { isSafePersonSlug } from './people-store.js';
import type { MemoryLink, MemorySeverity } from './memory-record.js';

export const MEMORY_TAGS_REL = 'core/memory-tags.json';
export const MEMORY_TAGS_VERSION = 1;

export interface MemoryTag {
  file: string;
  paths?: string[];
  severity?: MemorySeverity;
  always?: boolean;
  links?: MemoryLink[];
  at: string;
  run?: string;
  removed?: true;
}

export class MemoryTagsError extends Error {
  constructor(message: string, readonly code: 'unsafe' | 'unreadable') {
    super(message);
    this.name = 'MemoryTagsError';
  }
}

const SEVERITIES = new Set(['critical', 'high', 'normal', 'low']);
const LINK_KINDS = new Set(['same', 'contradicts', 'supersedes']);

/** A context-root-relative file path that names nothing outside the vault. */
export function isSafeTagFile(file: unknown): file is string {
  if (typeof file !== 'string' || !file || file.length > 512) return false;
  if (isAbsolute(file) || file.includes('\\') || file.includes('\0')) return false;
  return file.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** The entry when it passes the schema, else null (a malformed entry is skipped and listed). */
export function validTag(raw: unknown): MemoryTag | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isSafeTagFile(r.file)) return null;
  if (typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) return null;
  if (r.removed !== undefined && r.removed !== true) return null;
  if (r.paths !== undefined && !(Array.isArray(r.paths) && r.paths.every((p) => typeof p === 'string'))) return null;
  if (r.severity !== undefined && !(typeof r.severity === 'string' && SEVERITIES.has(r.severity))) return null;
  if (r.always !== undefined && typeof r.always !== 'boolean') return null;
  if (r.run !== undefined && typeof r.run !== 'string') return null;
  if (r.links !== undefined && !(Array.isArray(r.links) && r.links.every((l) => !!l && typeof l === 'object'
    && typeof (l as MemoryLink).id === 'string' && LINK_KINDS.has((l as MemoryLink).kind)))) return null;
  const tag: MemoryTag = { file: r.file, at: r.at };
  if (r.paths !== undefined) tag.paths = [...(r.paths as string[])];
  if (r.severity !== undefined) tag.severity = r.severity as MemorySeverity;
  if (r.always !== undefined) tag.always = r.always as boolean;
  if (r.links !== undefined) tag.links = (r.links as MemoryLink[]).map((l) => ({ kind: l.kind, id: l.id }));
  if (r.run !== undefined) tag.run = r.run as string;
  if (r.removed === true) tag.removed = true;
  return tag;
}

// ─── A migration's write yields (plan hafiza-uyum-goc D8, C4) ──────────────

/** A run of the automatic or hand-run first tagging pass (`migrate-…`). */
export function isMigrationRun(run: string | undefined): boolean {
  return typeof run === 'string' && run.startsWith('migrate-');
}

/** The migration run an `undo-migrate-<r>` write reverses, else null. */
export function undoneMigrationRun(run: string | undefined): string | null {
  return typeof run === 'string' && run.startsWith('undo-migrate-') ? run.slice('undo-'.length) : null;
}

/**
 * True when entry `a` takes the place of `b` for one id. One rule for every write a migration makes:
 * it never replaces a value a person or sleep set (whatever their `at`), and its undo replaces only
 * what that run wrote. Everything else: the newest `at` wins.
 */
export function tagReplaces(a: MemoryTag, b: MemoryTag): boolean {
  const aUndo = undoneMigrationRun(a.run);
  const bUndo = undoneMigrationRun(b.run);
  const aHuman = !isMigrationRun(a.run) && !aUndo;
  const bHuman = !isMigrationRun(b.run) && !bUndo;
  const newer = Date.parse(a.at) > Date.parse(b.at);
  if (isMigrationRun(a.run) && bHuman) return false;
  if (isMigrationRun(b.run) && aHuman) return true;
  if (aUndo) return b.run === aUndo || (!!bUndo && newer);
  // An undo reverses only its own run: another run's guess (or a person's value) takes its place in
  // either merge order; two undos: the newer.
  if (bUndo) return a.run !== bUndo && (aHuman || isMigrationRun(a.run) || newer);
  return newer;
}

function sidecarPath(contextRoot: string): string {
  return join(contextRoot, MEMORY_TAGS_REL);
}

function isSymlink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Refuse a sidecar (or its `core/` folder) that is a link, or whose real place leaves the vault (G2). */
function assertSafe(contextRoot: string): void {
  const dir = join(contextRoot, 'core');
  const file = sidecarPath(contextRoot);
  for (const p of [dir, file]) if (isSymlink(p)) throw new MemoryTagsError(`${p} is a symlink: refused`, 'unsafe');
  if (existsSync(contextRoot) && existsSync(dir)) {
    const root = realPath(contextRoot);
    const real = realPath(dir);
    if (real !== root && !real.startsWith(root + sep)) throw new MemoryTagsError(`${dir} leaves the vault: refused`, 'unsafe');
  }
}

/** The stored object: version and the raw entries (as written, readable or not). */
interface SidecarFile { version: number; entries: Record<string, unknown> }

function parseSidecar(text: string): SidecarFile {
  if (!text.trim()) return { version: MEMORY_TAGS_VERSION, entries: {} };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new MemoryTagsError(`${MEMORY_TAGS_REL} does not parse: ${(e as Error).message}`, 'unreadable'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MemoryTagsError(`${MEMORY_TAGS_REL} is not an object`, 'unreadable');
  const r = raw as Record<string, unknown>;
  const entries = r.entries && typeof r.entries === 'object' && !Array.isArray(r.entries) ? r.entries as Record<string, unknown> : {};
  return { version: typeof r.version === 'number' ? r.version : MEMORY_TAGS_VERSION, entries };
}

function serializeSidecar(f: SidecarFile): string {
  const entries: Record<string, unknown> = {};
  for (const id of Object.keys(f.entries).sort()) entries[id] = f.entries[id];
  return `${JSON.stringify({ version: f.version, entries }, null, 2)}\n`;
}

function readSidecar(contextRoot: string): SidecarFile {
  assertSafe(contextRoot);
  let text: string;
  try { text = readFileSync(sidecarPath(contextRoot), 'utf-8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: MEMORY_TAGS_VERSION, entries: {} };
    throw new MemoryTagsError(`${MEMORY_TAGS_REL} cannot be read: ${(e as Error).message}`, 'unreadable');
  }
  return parseSidecar(text);
}

/** All entries incl. tombstones and other persons' (data level, for merge, undo and the run log). Never throws. */
export function readMemoryTagsRaw(contextRoot: string): { entries: Record<string, MemoryTag>; invalid: string[] } {
  let f: SidecarFile;
  try { f = readSidecar(contextRoot); } catch (e) { return { entries: {}, invalid: [`${MEMORY_TAGS_REL}: ${(e as Error).message}`] }; }
  const entries: Record<string, MemoryTag> = {};
  const invalid: string[] = [];
  for (const [id, raw] of Object.entries(f.entries)) {
    const tag = validTag(raw);
    if (tag) entries[id] = tag;
    else invalid.push(id);
  }
  return { entries, invalid };
}

/**
 * True when this machine indexes `file`: anything outside `people/`, and of `people/` only the gated
 * person's own person file. Another person's file is theirs: kept as data, never returned.
 */
export function indexedHere(file: string, gate: string | null): boolean {
  if (!isSafeTagFile(file)) return false;
  if (!file.startsWith('people/')) return true;
  return !!gate && isSafePersonSlug(gate) && file === `people/${gate}.md`;
}

/** Entries whose `file` this machine indexes; tombstones not returned. Never throws. */
export function readMemoryTags(contextRoot: string, gate: string | null): Map<string, MemoryTag> {
  const out = new Map<string, MemoryTag>();
  const { entries } = readMemoryTagsRaw(contextRoot);
  for (const id of Object.keys(entries).sort()) {
    const tag = entries[id]!;
    if (tag.removed || !indexedHere(tag.file, gate)) continue;
    out.set(id, tag);
  }
  return out;
}

function lockPath(contextRoot: string, home: string): string {
  let real = contextRoot;
  try { real = keyPath(contextRoot); } catch { /* not there yet */ }
  const tag = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return join(home, '.dreamcontext', 'locks', `memory-tags-${tag}.lock`);
}

/**
 * Under the sidecar lock: re-read, set one entry (or a tombstone: `removed: true`), write (temp +
 * rename). Every other entry, readable or not, is written back as it was. Returns the previous entry
 * (for the run log), or null when there was none or it was not readable. Throws on an unsafe path,
 * an unreadable file (never written over), or an entry that fails the schema.
 */
export function writeMemoryTag(
  contextRoot: string,
  id: string,
  tag: Omit<MemoryTag, 'at'> & { at?: string },
  opts: { now?: Date; home?: string } = {},
): MemoryTag | null {
  if (!id || typeof id !== 'string' || id.length > 200 || /[\s\0]/.test(id)) throw new MemoryTagsError(`"${id}" is not a record id`, 'unsafe');
  const entry = validTag({ ...tag, at: tag.at ?? (opts.now ?? new Date()).toISOString() });
  if (!entry) throw new MemoryTagsError(`the tag for ${id} is not well formed`, 'unreadable');
  const home = opts.home ?? homedir();
  const lock = lockPath(contextRoot, home);
  mkdirSync(join(home, '.dreamcontext', 'locks'), { recursive: true, mode: 0o700 });
  return withFileLockSync(lock, () => {
    const f = readSidecar(contextRoot);
    const previous = validTag(f.entries[id]);
    // A migration's tag never lands over a person's or sleep's, and its undo only over its own run (D8).
    if (previous && (isMigrationRun(entry.run) || undoneMigrationRun(entry.run)) && !tagReplaces(entry, previous)) {
      throw new MemoryTagsError(`${id}: its tags were set by ${previous.run ?? 'a person'}; a migration does not replace them`, 'unsafe');
    }
    f.entries[id] = entry;
    f.version = MEMORY_TAGS_VERSION;
    mkdirSync(join(contextRoot, 'core'), { recursive: true });
    assertSafe(contextRoot);
    const file = sidecarPath(contextRoot);
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, serializeSidecar(f), 'utf-8');
    renameSync(tmp, file);
    return previous;
  });
}

/**
 * Brain sync's merge of two (or three) sides: per id the readable entry with the newest `at` wins
 * (a tombstone is an entry like any other), except that a migration's entry never wins over a person's
 * or sleep's and its undo only over its own run's ({@link tagReplaces}); an id with no readable entry keeps the first side's raw
 * value. A side that does not parse adds nothing; null when no side parses.
 */
export function mergeMemoryTags(sides: readonly string[]): string | null {
  const parsed: SidecarFile[] = [];
  for (const s of sides) {
    try { parsed.push(parseSidecar(s)); } catch { /* conflict markers or garbage: adds nothing */ }
  }
  if (parsed.length === 0) return null;
  const best = new Map<string, MemoryTag>();
  const rawFirst = new Map<string, unknown>();
  for (const f of parsed) {
    for (const [id, raw] of Object.entries(f.entries)) {
      if (!rawFirst.has(id)) rawFirst.set(id, raw);
      const tag = validTag(raw);
      if (!tag) continue;
      const have = best.get(id);
      if (!have || tagReplaces(tag, have)) best.set(id, tag);
    }
  }
  const entries: Record<string, unknown> = {};
  for (const [id, raw] of rawFirst) entries[id] = best.get(id) ?? raw;
  return serializeSidecar({ version: MEMORY_TAGS_VERSION, entries });
}
