/**
 * Sleep's tagging pass, written record by record through the CLI (plan kural-yeri decisions 3, 7, 14-17,
 * contracts C10, C12):
 *
 *   memory tag <id> --paths …      a bullet's tags in the sidecar, a file's in its own frontmatter
 *   memory dedupe <bullet> --keep  one home per principle: the bullet leaves the prose, the rule keeps it
 *   memory undo <run> [--item id]  reverses only that run's writes not changed since
 *   memory migrate                 the deterministic first pass (no agent): classify, move, dedupe
 *
 * Rules are tagged and moved by `learn edit|move --run <id>` (Lane B): their store events carry the run
 * id, so `memory undo` finds them by scanning the gated stores (the event history is the previous value).
 * Sidecar, frontmatter, dedupe and the soul notice are written here and recorded in the run log
 * (`~/.dreamcontext/memory-runs/<vault-hash>/<run>.json`, one entry per write with its previous value).
 *
 * No permission step anywhere (Q23): nothing waits for a yes. The sleep report lists each change with
 * one Undo. Every vault file is read only when it is a regular file whose real path stays in the vault,
 * re-read right before the write, and refused when it changed in between.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import matter from 'gray-matter';
import { ensureContextRoot } from '../../lib/context-path.js';
import { withFileLockSync } from '../../lib/file-lock.js';
import { foldAscii } from '../../lib/fold-ascii.js';
import { frontmatterList } from '../../lib/frontmatter.js';
import {
  MEMORY_REL, SOUL_REL, buildMemoryIndex, bumpMemoryIndexKey, hasTaggedRecord,
} from '../../lib/memory-index.js';
import { RECORDS_REL } from '../../lib/records-store.js';
import { MEMORY_ROOTS, MEMORY_TREE, isPersonRoot, splitPaths, treeText } from '../../lib/memory-paths.js';
import { placeRecord } from '../../lib/memory-place.js';
import {
  bulletId, isMemorySeverity, isRatingRecord, readLinks, splitBullets,
  type MemoryLink, type MemoryLinkKind, type MemoryRecord, type MemorySeverity,
} from '../../lib/memory-record.js';
import { indexedHere, isMigrationRun, readMemoryTagsRaw, undoneMigrationRun, validTag, writeMemoryTag, type MemoryTag } from '../../lib/memory-tags.js';
import { ownerWordsSlug, personGate, projectOwnerSlug } from '../../lib/person-gate.js';
import { keyPath, realPath } from '../../lib/real-path.js';
import {
  deriveRule, editRule, eventsOf, layerOf, meDir, moveRule, parseStore, personStoreRef, personalStoreRef, projectStoreRef, recordWithEvents,
  readStore, setsRuleField, setsTagField, undoMove, NO_CHANGE,
  type Actor, type AgentKind, type RuleEvent, type RuleRecord, type RuleView, type StoreRef,
} from '../../lib/rules-store.js';
import { derivedAudience } from '../../lib/rule-audience.js';
import { UPDATE_NOTICE_OPEN, UPDATE_NOTICE_CLOSE } from '../../lib/core-index.js';

// ─── Run ids and the run log (C10) ──────────────────────────────────────────

export const RUN_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** The run id the reversing writes of `memory undo <run>` carry. */
export const undoRunId = (run: string): string => `undo-${run}`.slice(0, 64);

export function isRunId(s: unknown): s is string {
  return typeof s === 'string' && RUN_ID_RE.test(s);
}

/** `<prefix>-<yyyymmdd>-<6 base36>`, e.g. `sleep-20261214-k3x9qa`. */
export function newRunId(prefix = 'run', now: Date = new Date()): string {
  const d = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Array.from(randomBytes(6), (b) => (b % 36).toString(36)).join('');
  return `${prefix}-${d}-${rand}`;
}

export type RunEntryKind = 'tag' | 'rule-edit' | 'move' | 'dedupe' | 'notice';

export interface RunEntry {
  kind: RunEntryKind;
  /** The record id (bullet `b-…`, `file:<rel>`) or `notice`. */
  id: string;
  /** Context-root-relative file the write touched. */
  file?: string;
  /** `sidecar` (a bullet's entry) or `frontmatter` (a file's header). */
  target?: 'sidecar' | 'frontmatter';
  /** The value before the write (null: there was none). */
  previous: unknown;
  /** The value the write left. */
  next: unknown;
  at: string;
}

export interface RunLog { v: 1; run: string; vault: string; started: string; entries: RunEntry[] }

function vaultHash(contextRoot: string): string {
  let real = resolve(contextRoot);
  try { real = keyPath(contextRoot); } catch { /* not there */ }
  return createHash('sha256').update(real).digest('hex').slice(0, 16);
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** `~/.dreamcontext/memory-runs/<vault-hash>`; null when a part of it is a link. */
export function memoryRunsDir(contextRoot: string, home: string = homedir(), create = false): string | null {
  const base = join(home, '.dreamcontext');
  const runs = join(base, 'memory-runs');
  const dir = join(runs, vaultHash(contextRoot));
  for (const p of [base, runs, dir]) if (isLink(p)) return null;
  if (create) {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return null; }
    if (isLink(dir)) return null;
  }
  return dir;
}

function runFile(contextRoot: string, run: string, home: string, create = false): string | null {
  if (!isRunId(run)) return null;
  const dir = memoryRunsDir(contextRoot, home, create);
  return dir ? join(dir, `${run}.json`) : null;
}

export function readRunLog(contextRoot: string, run: string, home: string = homedir()): RunLog | null {
  const file = runFile(contextRoot, run, home);
  if (!file || isLink(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as RunLog;
    return raw && raw.v === 1 && Array.isArray(raw.entries) ? raw : null;
  } catch { return null; }
}

function writeJsonPrivate(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
}

/** Append one entry under the run's lock (temp + rename). Throws when the log cannot be written. */
export function appendRunEntry(contextRoot: string, run: string, entry: RunEntry, home: string = homedir()): void {
  const file = runFile(contextRoot, run, home, true);
  if (!file) throw new Error(`the run log for ${run} cannot be written (a link under ~/.dreamcontext/memory-runs)`);
  const lockDir = join(home, '.dreamcontext', 'locks');
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  withFileLockSync(join(lockDir, `memory-run-${vaultHash(contextRoot)}.lock`), () => {
    if (isLink(file)) throw new Error(`${file} is a link: refused`);
    const log = readRunLog(contextRoot, run, home) ?? { v: 1 as const, run, vault: resolve(contextRoot), started: entry.at, entries: [] };
    log.entries.push(entry);
    writeJsonPrivate(file, log);
  });
}

/** Every run id with a log in this vault, oldest first. */
export function listRuns(contextRoot: string, home: string = homedir()): string[] {
  const dir = memoryRunsDir(contextRoot, home);
  if (!dir) return [];
  try {
    return readdirSync(dir).filter((n) => n.endsWith('.json') && isRunId(n.slice(0, -5))).map((n) => n.slice(0, -5))
      .map((run) => ({ run, started: readRunLog(contextRoot, run, home)?.started ?? '' }))
      .sort((a, b) => (a.started < b.started ? -1 : a.started > b.started ? 1 : 0)).map((r) => r.run);
  } catch { return []; }
}

// ─── The sleep run (sleep start writes it, sleep done reports it) ────────────

const SLEEP_CURRENT = 'sleep-current.json';
const REPORTED = 'reported.json';

export function openSleepMemoryRun(contextRoot: string, home: string = homedir(), now: Date = new Date()): string {
  const run = newRunId('sleep', now);
  const dir = memoryRunsDir(contextRoot, home, true);
  if (dir) { try { writeJsonPrivate(join(dir, SLEEP_CURRENT), { run, at: now.toISOString() }); } catch { /* the report then names no run */ } }
  return run;
}

export function currentSleepMemoryRun(contextRoot: string, home: string = homedir()): { run: string; at: string } | null {
  const dir = memoryRunsDir(contextRoot, home);
  if (!dir) return null;
  const file = join(dir, SLEEP_CURRENT);
  if (isLink(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { run?: unknown; at?: unknown };
    return isRunId(raw.run) ? { run: raw.run, at: typeof raw.at === 'string' ? raw.at : '' } : null;
  } catch { return null; }
}

/** True the first time any run of this vault is reported (the "Hafıza yeni yapıya taşındı" header); marks it. */
export function markRunReported(contextRoot: string, run: string, home: string = homedir()): boolean {
  const dir = memoryRunsDir(contextRoot, home, true);
  if (!dir) return false;
  const file = join(dir, REPORTED);
  let runs: string[] = [];
  try { if (!isLink(file)) runs = (JSON.parse(readFileSync(file, 'utf-8')) as { runs?: string[] }).runs ?? []; } catch { runs = []; }
  const first = runs.length === 0;
  if (!runs.includes(run)) {
    runs.push(run);
    try { writeJsonPrivate(file, { runs }); } catch { /* the header may show twice */ }
  }
  return first;
}

/** `sleep done`: the cycle's run is reported; the next `sleep start` opens a new one. */
export function clearSleepMemoryRun(contextRoot: string, home: string = homedir()): void {
  const dir = memoryRunsDir(contextRoot, home);
  if (!dir) return;
  try { const cur = join(dir, SLEEP_CURRENT); if (!isLink(cur) && existsSync(cur)) writeJsonPrivate(cur, {}); } catch { /* cleared next start */ }
}

/** The lines `sleep start` gives the sleep coordinator for this cycle's tagging pass (decision 15). Pure. */
export function memoryTaggingBrief(run: string, untagged: number, total: number): string[] {
  if (untagged === 0) {
    return [`Memory tagging (run ${run}): every memory carries an event path. A re-tag, move or dedupe still goes through the CLI with \`--run ${run}\`.`];
  }
  return [
    `Memory tagging (run ${run}): ${untagged} of ${total} memories carry no event path yet. Work list: \`dreamcontext memory index --untagged --json\`. The sleep coordinator tags core and person-file bullets, every rule, and knowledge, feature and pattern files. Give it the run id.`,
    `  Every write through the CLI with \`--run ${run}\`: rules \`dreamcontext learn edit <id> --paths <path...> --run ${run}\`; bullets and files \`dreamcontext memory tag <id> --paths <path...> --run ${run}\`; layer moves \`dreamcontext learn move <id> --to person|project --run ${run}\`; one home per principle \`dreamcontext memory dedupe <bullet id> --keep <rule id> --run ${run}\`.`,
    '  A pass cut off halfway resumes next sleep from the same list (a record already on its paths is not written again). Nothing waits for a yes: `sleep done` lists every change with its Undo.',
  ];
}

// ─── The once-only `.pre-migrate` copy of me/rules.json (C10) ───────────────

export function preMigratePath(home: string = homedir()): string {
  return join(meDir(home), 'rules.json.pre-migrate');
}

/** Copy `~/.dreamcontext/me/rules.json` aside once, before the first run that may write person-global. */
export function ensurePreMigrate(home: string = homedir()): boolean {
  const dir = meDir(home);
  const file = join(dir, 'rules.json');
  const copy = preMigratePath(home);
  if (isLink(dir) || isLink(file) || existsSync(copy) || isLink(copy)) return false;
  try {
    if (!lstatSync(file).isFile()) return false;
    copyFileSync(file, copy);
    chmodSync(copy, 0o600);
    return true;
  } catch { return false; }
}

// ─── Safe vault files ───────────────────────────────────────────────────────

class TagError extends Error {}

/** The file's absolute path and text, when it is a regular non-link file inside the vault. */
function readVault(contextRoot: string, rel: string): { abs: string; text: string } {
  if (!rel || rel.includes('\0') || rel.split('/').some((s) => s === '..' || s === '')) throw new TagError(`${rel}: not a vault path`);
  const abs = join(contextRoot, rel);
  let st;
  try { st = lstatSync(abs); } catch { throw new TagError(`${rel}: no such file`); }
  if (st.isSymbolicLink()) throw new TagError(`${rel} is a symlink: refused`);
  if (!st.isFile()) throw new TagError(`${rel} is not a file`);
  const root = realPath(contextRoot);
  const real = realPath(abs);
  if (!real.startsWith(root + sep)) throw new TagError(`${rel} leaves the vault: refused`);
  return { abs: real, text: readFileSync(real, 'utf-8') };
}

/** Write `next` only while the file still holds `expected` (re-read right before the write). */
function writeIfUnchanged(abs: string, expected: string, next: string): void {
  if (isLink(abs)) throw new TagError(`${abs} is a symlink: refused`);
  const now = readFileSync(abs, 'utf-8');
  if (now !== expected) throw new TagError(`${basename(abs)} changed while it was being written: nothing written, run it again`);
  const tmp = join(dirname(abs), `.${basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, next, 'utf-8');
  renameSync(tmp, abs);
}

// ─── Frontmatter header (a file's tags) ─────────────────────────────────────

const HEADER_RE = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export function headerOf(text: string): string | null {
  const m = HEADER_RE.exec(text);
  return m ? m[0] : null;
}

export interface FileTags { paths?: string[]; severity?: MemorySeverity; links?: MemoryLink[] }

export function fileTagsOf(text: string): FileTags {
  const h = headerOf(text);
  if (!h) return {};
  let data: Record<string, unknown> = {};
  try { data = matter(`${h.trimEnd()}\n`).data as Record<string, unknown>; } catch { return {}; }
  const out: FileTags = {};
  const paths = frontmatterList(data, 'paths');
  if (paths) out.paths = paths;
  if (isMemorySeverity(data.severity)) out.severity = data.severity;
  const { links } = readLinks(data.links);
  if (links.length > 0) out.links = links;
  return out;
}

const yamlLine: Record<keyof FileTags, (v: never) => string> = {
  paths: (v: string[]) => `paths: [${v.map((p) => JSON.stringify(p)).join(', ')}]`,
  severity: (v: string) => `severity: ${v}`,
  links: (v: MemoryLink[]) => `links: [${v.map((l) => `{kind: ${l.kind}, id: ${JSON.stringify(l.id)}}`).join(', ')}]`,
};

/**
 * The file's text with the named header keys set (undefined: removed); every other header line is
 * kept byte for byte. A file with no header gets one only when something is set.
 */
export function setHeaderKeys(text: string, set: Partial<Record<keyof FileTags, unknown>>): string {
  const keys = Object.keys(set) as (keyof FileTags)[];
  const header = headerOf(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const add = keys.filter((k) => set[k] !== undefined && !(Array.isArray(set[k]) && (set[k] as unknown[]).length === 0))
    .map((k) => yamlLine[k](set[k] as never));
  if (!header) return add.length === 0 ? text : `---${eol}${add.join(eol)}${eol}---${eol}${text}`;
  const close = /\r?\n---[ \t]*(?:\r?\n|$)$/.exec(header)!;
  const inner = header.slice(header.indexOf('\n') + 1, close.index).split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < inner.length; i++) {
    const line = inner[i]!;
    const k = keys.find((key) => new RegExp(`^${key}\\s*:`).test(line));
    if (!k) { kept.push(line); continue; }
    while (i + 1 < inner.length && /^(\s+\S|-\s|-$)/.test(inner[i + 1]!)) i++;
  }
  const body = [...kept, ...add];
  return `${header.slice(0, header.indexOf('\n') + 1)}${body.join(eol)}${close[0]}${text.slice(header.length)}`;
}

// ─── The soul update notice (decision 17) ───────────────────────────────────

export { UPDATE_NOTICE_OPEN, UPDATE_NOTICE_CLOSE };
export const UPDATE_NOTICE_LINE = 'This brain uses a newer dreamcontext memory; update the app.';

function noticeBlock(eol: string): string {
  return `${UPDATE_NOTICE_OPEN}${eol}${UPDATE_NOTICE_LINE}${eol}${UPDATE_NOTICE_CLOSE}${eol}`;
}

/**
 * Once a record is tagged, an older CLI shows one line in the soul asking to update (it never reads the
 * person stores or the sidecar). Inserted once, right after the soul's frontmatter. True when written.
 */
export function ensureUpdateNotice(contextRoot: string, run?: string, home: string = homedir()): boolean {
  let f;
  try { f = readVault(contextRoot, SOUL_REL); } catch { return false; }
  if (f.text.includes(UPDATE_NOTICE_OPEN)) return false;
  const eol = f.text.includes('\r\n') ? '\r\n' : '\n';
  const head = headerOf(f.text) ?? '';
  const block = noticeBlock(eol);
  const next = `${head}${block}${f.text.slice(head.length)}`;
  try { writeIfUnchanged(f.abs, f.text, next); } catch { return false; }
  if (run) {
    try { appendRunEntry(contextRoot, run, { kind: 'notice', id: 'notice', file: SOUL_REL, previous: null, next: block, at: new Date().toISOString() }, home); } catch { /* the notice stays; undo leaves it */ }
  }
  return true;
}

function removeUpdateNotice(contextRoot: string): boolean {
  let f;
  try { f = readVault(contextRoot, SOUL_REL); } catch { return false; }
  const re = new RegExp(`${UPDATE_NOTICE_OPEN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n${UPDATE_NOTICE_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n${UPDATE_NOTICE_CLOSE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`);
  if (!re.test(f.text)) return false;
  try { writeIfUnchanged(f.abs, f.text, f.text.replace(re, '')); return true; } catch { return false; }
}

// ─── Outcome ────────────────────────────────────────────────────────────────

export interface Outcome { code: number; lines: string[] }
const ok = (...lines: string[]): Outcome => ({ code: 0, lines });
const refuse = (...lines: string[]): Outcome => ({ code: 1, lines });

export interface WriteOpts { run?: string; home?: string; now?: Date }

function homeOf(o: { home?: string }): string { return o.home ?? homedir(); }

function indexFor(contextRoot: string, home: string): { gate: string | null; records: MemoryRecord[] } {
  const gate = personGate(contextRoot, home);
  return { gate, records: buildMemoryIndex(contextRoot, { gate, home }).records };
}

const isProseId = (id: string): boolean => id.startsWith('b-') || id.startsWith('file:');

function parseLinks(raw: readonly string[] | undefined): { links: MemoryLink[]; bad: string[] } {
  const links: MemoryLink[] = [];
  const bad: string[] = [];
  for (const s of raw ?? []) {
    const m = /^(same|contradicts|supersedes):(\S+)$/.exec(s.trim());
    if (m) links.push({ kind: m[1] as MemoryLinkKind, id: m[2]! });
    else bad.push(s);
  }
  return { links, bad };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// ─── memory tag ─────────────────────────────────────────────────────────────

export interface TagOpts extends WriteOpts {
  paths?: string[];
  severity?: string;
  always?: boolean;
  links?: string[];
  remove?: boolean;
  /** Test seam / migrate: an index already built for this vault and gate. */
  index?: { gate: string | null; records: MemoryRecord[] };
}

/**
 * Tag one bullet (sidecar) or one file (its frontmatter). A rule is tagged by `learn edit <id> --paths`.
 * Idempotent: the same tags already set write nothing. Every write lands in the run log.
 */
export function tagRecord(contextRoot: string, id: string, opts: TagOpts): Outcome {
  const home = homeOf(opts);
  const now = opts.now ?? new Date();
  if (opts.run !== undefined && !isRunId(opts.run)) return refuse(`--run "${opts.run}" is not a run id (lowercase letters, digits, dashes)`);
  const run = opts.run ?? newRunId('manual', now);
  if (!isProseId(id)) {
    return refuse(`${id} is not a bullet or file record: a rule is tagged with \`dreamcontext learn edit ${id} --paths <path...>\``);
  }
  let known: string[] = [];
  if (!opts.remove) {
    const { known: k, unknown } = splitPaths(opts.paths ?? []);
    if (unknown.length > 0) return refuse(`unknown event path${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. The tree:`, treeText());
    if (k.length === 0) return refuse('--paths is required (root or root/leaf). The tree:', treeText());
    known = k;
  }
  if (opts.severity !== undefined && !isMemorySeverity(opts.severity)) return refuse(`--severity must be critical, high, normal or low (got "${opts.severity}")`);
  const { links, bad } = parseLinks(opts.links);
  if (bad.length > 0) return refuse(`--links takes kind:id (same, contradicts, supersedes): ${bad.join(', ')}`);

  const idx = opts.index ?? indexFor(contextRoot, home);
  const rec = idx.records.find((r) => r.id === id);
  if (!rec && opts.remove && id.startsWith('b-')) {
    // An orphan: the bullet was rewritten, so its id names no bullet any more (doctor's
    // `memory-orphan-tags`). Its tag can still be retired; that is the one remedy for it.
    const raw = readMemoryTagsRaw(contextRoot).entries[id] ?? null;
    if (raw && !raw.removed && indexedHere(raw.file, idx.gate)) {
      try {
        const at = laterThan(raw.at, now);
        writeMemoryTag(contextRoot, id, { file: raw.file, removed: true, run, at }, { home });
        appendRunEntry(contextRoot, run, { kind: 'tag', target: 'sidecar', id, file: raw.file, previous: raw, next: validTag({ file: raw.file, removed: true, run, at }), at }, home);
        bumpMemoryIndexKey(contextRoot, home);
      } catch (e) {
        return refuse(`${id}: ${(e as Error).message}`);
      }
      return ok(`UNTAGGED ${id}: it named no bullet (run ${run})`, `Undo: dreamcontext memory undo ${run} --item ${id}`);
    }
  }
  if (!rec) return refuse(`no record ${id} here (\`dreamcontext memory index\` lists them; a person's own bullets are tagged only on that person's machine)`);
  if (rec.scope.startsWith('person:') && rec.scope !== `person:${idx.gate}`) return refuse(`${id} is ${rec.scope.slice(7)}'s: tagged only on that person's machine`);

  try {
    if (id.startsWith('b-')) {
      const file = rec.source.file;
      const raw = readMemoryTagsRaw(contextRoot).entries[id] ?? null;
      if (opts.remove) {
        if (!raw || raw.removed) return ok(`UNCHANGED ${id}: it has no tags`);
        const at = laterThan(raw.at, now);
        writeMemoryTag(contextRoot, id, { file, removed: true, run, at }, { home });
        appendRunEntry(contextRoot, run, { kind: 'tag', target: 'sidecar', id, file, previous: raw, next: validTag({ file, removed: true, run, at }), at }, home);
        bumpMemoryIndexKey(contextRoot, home);
        return ok(`UNTAGGED ${id} (run ${run})`, `Undo: dreamcontext memory undo ${run} --item ${id}`);
      }
      const want: Omit<MemoryTag, 'at'> = {
        file, paths: known,
        ...(opts.severity ? { severity: opts.severity as MemorySeverity } : raw && !raw.removed && raw.severity ? { severity: raw.severity } : {}),
        ...(opts.always !== undefined ? { always: opts.always } : raw && !raw.removed && raw.always !== undefined ? { always: raw.always } : {}),
        ...(links.length > 0 ? { links } : raw && !raw.removed && raw.links ? { links: raw.links } : {}),
      };
      if (raw && !raw.removed && raw.file === file && same(raw.paths, want.paths) && same(raw.severity, want.severity) && same(raw.always, want.always) && same(raw.links, want.links)) {
        return ok(`UNCHANGED ${id}: already on ${known.join(', ')}`);
      }
      const at = laterThan(raw?.at, now);
      writeMemoryTag(contextRoot, id, { ...want, run, at }, { home });
      appendRunEntry(contextRoot, run, { kind: 'tag', target: 'sidecar', id, file, previous: raw, next: validTag({ ...want, run, at }), at }, home);
    } else {
      const rel = id.slice('file:'.length);
      if (opts.always) return refuse('a file never rides `always` (decision 9): only his own always/never rules and identity bullets do');
      const f = readVault(contextRoot, rel);
      const cur = fileTagsOf(f.text);
      const set: Partial<Record<keyof FileTags, unknown>> = {};
      if (opts.remove) {
        if (cur.paths === undefined && cur.severity === undefined && cur.links === undefined) return ok(`UNCHANGED ${id}: it has no tags`);
        set.paths = undefined; set.severity = undefined; set.links = undefined;
      } else {
        if (!same(cur.paths, known)) set.paths = known;
        if (opts.severity && cur.severity !== opts.severity) set.severity = opts.severity;
        if (links.length > 0 && !same(cur.links, links)) set.links = links;
        if (Object.keys(set).length === 0) return ok(`UNCHANGED ${id}: already on ${known.join(', ')}`);
      }
      const next = setHeaderKeys(f.text, set);
      if (next === f.text) return ok(`UNCHANGED ${id}`);
      writeIfUnchanged(f.abs, f.text, next);
      appendRunEntry(contextRoot, run, {
        kind: 'tag', target: 'frontmatter', id, file: rel, previous: headerOf(f.text), next: headerOf(next), at: now.toISOString(),
      }, home);
    }
  } catch (e) {
    return refuse(`${id}: ${(e as Error).message}`);
  }
  if (!opts.remove) ensureUpdateNotice(contextRoot, run, home);
  bumpMemoryIndexKey(contextRoot, home);
  return ok(
    opts.remove ? `UNTAGGED ${id} (run ${run})` : `TAGGED ${id} ${known.join(',')} (run ${run})`,
    `Undo: dreamcontext memory undo ${run} --item ${id}`,
  );
}

/** An ISO time after `prev` (a sidecar merge keeps the newest `at`, so a rewrite must be newer). */
function laterThan(prev: string | undefined, now: Date): string {
  const p = prev ? Date.parse(prev) : NaN;
  const t = Number.isNaN(p) ? now.getTime() : Math.max(now.getTime(), p + 1);
  return new Date(t).toISOString();
}

// ─── memory dedupe ──────────────────────────────────────────────────────────

/** The soul bullets the positioning test guards: never removed by a dedupe. */
const GUARDED_HEADING = /^project identity$/i;
const GUARDED_TEXT = /persistent brain|remembers.*built|knows.*works|roadmap\s*framing|learning to act|human steering/i;

interface BulletAt { id: string; heading: string; start: number; count: number; text: string; lead: string }

function bulletsAt(rel: string, text: string): BulletAt[] {
  return splitBullets(text).map((b) => ({
    id: bulletId(rel, b.heading, b.lead, b.ordinal), heading: b.heading, start: b.line - 1, count: b.text.split('\n').length, text: b.text, lead: b.lead,
  }));
}

interface DedupeRecord { lines: string[]; heading: string; afterId: string | null; keep: string }

/** Remove a soul or memory bullet whose principle a rule already holds (decision 7). Recorded for Undo. */
export function dedupeBullet(contextRoot: string, id: string, keep: string, opts: WriteOpts & { index?: { gate: string | null; records: MemoryRecord[] } } = {}): Outcome {
  const home = homeOf(opts);
  const now = opts.now ?? new Date();
  if (opts.run !== undefined && !isRunId(opts.run)) return refuse(`--run "${opts.run}" is not a run id`);
  const run = opts.run ?? newRunId('manual', now);
  const idx = opts.index ?? indexFor(contextRoot, home);
  const rec = idx.records.find((r) => r.id === id);
  if (!rec || !id.startsWith('b-')) return refuse(`no bullet ${id} here`);
  if (rec.source.file !== SOUL_REL && rec.source.file !== MEMORY_REL) return refuse(`${id} is in ${rec.source.file}: only core/0.soul.md and core/2.memory.md bullets are deduped`);
  const rule = idx.records.find((r) => r.id === keep);
  if (!rule || rule.type !== 'rule' || isProseId(rule.id) || rule.status !== 'active') return refuse(`--keep must be an active rule id (got "${keep}")`);
  if (GUARDED_HEADING.test(rec.source.anchor ?? '') || GUARDED_TEXT.test(rec.text)) return refuse(`${id} is the soul's positioning bullet: it is never removed`);
  try {
    const f = readVault(contextRoot, rec.source.file);
    const eol = f.text.includes('\r\n') ? '\r\n' : '\n';
    const lines = f.text.split(/\r?\n/);
    const all = bulletsAt(rec.source.file, f.text);
    const i = all.findIndex((b) => b.id === id);
    if (i < 0) return refuse(`${id} is not in ${rec.source.file} any more`);
    const b = all[i]!;
    const prev = all.slice(0, i).reverse().find((x) => x.heading === b.heading) ?? null;
    const removed = lines.slice(b.start, b.start + b.count);
    if (!/^\s*(?:[-*+]|\d+[.)])\s+/.test(removed[0] ?? '')) return refuse(`${id}: its first line is not where the index says: nothing removed`);
    const next = [...lines.slice(0, b.start), ...lines.slice(b.start + b.count)].join(eol);
    writeIfUnchanged(f.abs, f.text, next);
    const record: DedupeRecord = { lines: removed, heading: b.heading, afterId: prev?.id ?? null, keep };
    appendRunEntry(contextRoot, run, { kind: 'dedupe', id, file: rec.source.file, previous: record, next: null, at: now.toISOString() }, home);
  } catch (e) {
    return refuse(`${id}: ${(e as Error).message}`);
  }
  bumpMemoryIndexKey(contextRoot, home);
  return ok(`DEDUPED ${id} (kept in rule ${keep}, run ${run})`, `Undo: dreamcontext memory undo ${run} --item ${id}`);
}

/** Put a deduped bullet back at its old anchor (after the bullet before it, or its section's end). */
function restoreBullet(contextRoot: string, file: string, id: string, rec: DedupeRecord): 'restored' | 'already' {
  const f = readVault(contextRoot, file);
  const eol = f.text.includes('\r\n') ? '\r\n' : '\n';
  const all = bulletsAt(file, f.text);
  if (all.some((b) => b.id === id)) return 'already';
  const lines = f.text.split(/\r?\n/);
  let at = -1;
  const after = rec.afterId ? all.find((b) => b.id === rec.afterId) : undefined;
  if (after) at = after.start + after.count;
  else {
    const headingRe = /^#{1,6}\s+(.*?)\s*#*\s*$/;
    const h = rec.heading ? lines.findIndex((l) => headingRe.exec(l)?.[1]?.trim() === rec.heading) : -1;
    if (h >= 0) {
      let end = lines.findIndex((l, n) => n > h && headingRe.test(l));
      if (end < 0) end = lines.length;
      while (end > h + 1 && lines[end - 1]!.trim() === '') end--;
      at = end;
    } else {
      at = lines.length;
      while (at > 0 && lines[at - 1]!.trim() === '') at--;
    }
  }
  const next = [...lines.slice(0, at), ...rec.lines, ...lines.slice(at)].join(eol);
  writeIfUnchanged(f.abs, f.text, next);
  return 'restored';
}

// ─── memory undo ────────────────────────────────────────────────────────────

export interface UndoResult extends Outcome { undone: string[]; skipped: string[] }

function gatedStores(contextRoot: string, gate: string | null, home: string): StoreRef[] {
  const refs: StoreRef[] = [projectStoreRef(contextRoot, home)];
  if (gate) { try { refs.push(personStoreRef(contextRoot, gate, home)); } catch { /* not on the roster */ } }
  refs.push(personalStoreRef(home));
  return refs;
}

function safeRead(ref: StoreRef): RuleRecord[] {
  try { return readStore(ref).rules; } catch { return []; }
}

const STATUS_OPS = new Set(['supersede', 'undo', 'keep', 'drop', 'restore', 'replace']);

/** A later event that changed the rule (its text, tags or status), not a move and not this run's own. */
function changesRule(e: RuleEvent, run: string): boolean {
  if (e.run === run || e.run === undoRunId(run)) return false;
  if (e.moved_from !== undefined || e.moved_to !== undefined) return false;
  if (e.op === 'same') return false;
  return setsTagField(e) || setsRuleField(e) || STATUS_OPS.has(e.op);
}

/**
 * Reverse a run (decision 16, C10, C12): its sidecar, frontmatter and dedupe writes from the run log,
 * its rule events from the gated stores. An item changed after the run is skipped and named; later
 * writes, in this vault or another, stay.
 */
export function undoRun(contextRoot: string, run: string, opts: { item?: string; home?: string; now?: Date } = {}): UndoResult {
  const home = homeOf(opts);
  const now = opts.now ?? new Date();
  const undone: string[] = [];
  const skipped: string[] = [];
  const lines: string[] = [];
  if (!isRunId(run)) return { code: 1, lines: [`"${run}" is not a run id`], undone, skipped };
  const tag = undoRunId(run);
  const want = (id: string): boolean => !opts.item || opts.item === id;
  const actor: Actor & { owner: boolean } = { by: 'owner', conversation: '', now, owner: true };

  // An explicit undo is the one place the `.pre-migrate` copy is used: only when me/rules.json does not parse.
  const meFile = join(meDir(home), 'rules.json');
  if (!opts.item && existsSync(preMigratePath(home)) && existsSync(meFile) && !isLink(meFile)) {
    let broken = false;
    try { parseStore(readFileSync(meFile, 'utf-8')); } catch { broken = true; }
    if (broken) {
      try { copyFileSync(preMigratePath(home), meFile); chmodSync(meFile, 0o600); lines.push('RESTORED ~/.dreamcontext/me/rules.json from its .pre-migrate copy (it did not parse)'); } catch (e) { lines.push(`~/.dreamcontext/me/rules.json does not parse and could not be restored: ${(e as Error).message}`); }
    }
  }

  // 1. The run log (newest first).
  const log = readRunLog(contextRoot, run, home);
  for (const e of [...(log?.entries ?? [])].reverse()) {
    if (e.kind === 'notice' || !want(e.id)) continue;
    try {
      if (e.kind === 'tag' && e.target === 'sidecar') {
        const cur = readMemoryTagsRaw(contextRoot).entries[e.id] ?? null;
        if (cur && cur.run === tag) continue;
        if (!same(cur, e.next)) { skipped.push(`${e.id}: its tags changed after the run`); continue; }
        const prev = e.previous ? validTag(e.previous) : null;
        const at = laterThan(cur?.at, now);
        if (prev && !prev.removed) {
          const { at: _a, ...rest } = prev; void _a;
          writeMemoryTag(contextRoot, e.id, { ...rest, run: tag, at }, { home });
        } else {
          writeMemoryTag(contextRoot, e.id, { file: e.file ?? cur?.file ?? '', removed: true, run: tag, at }, { home });
        }
        undone.push(e.id);
      } else if (e.kind === 'tag' && e.target === 'frontmatter' && e.file) {
        const f = readVault(contextRoot, e.file);
        const head = headerOf(f.text);
        if (head === e.previous) continue;
        if (head !== e.next) { skipped.push(`${e.id}: its frontmatter changed after the run`); continue; }
        const body = f.text.slice(head?.length ?? 0);
        writeIfUnchanged(f.abs, f.text, `${(e.previous as string | null) ?? ''}${body}`);
        undone.push(e.id);
      } else if (e.kind === 'dedupe' && e.file) {
        const r = restoreBullet(contextRoot, e.file, e.id, e.previous as DedupeRecord);
        if (r === 'restored') undone.push(e.id);
      }
    } catch (err) {
      skipped.push(`${e.id}: ${(err as Error).message}`);
    }
  }

  // 2. The rule stores: moves first (a move back copies the history, then its tags are reverted).
  const gate = personGate(contextRoot, home);
  for (const ref of gatedStores(contextRoot, gate, home)) {
    for (const rec of safeRead(ref)) {
      if (!want(rec.id)) continue;
      const events = eventsOf(rec);
      const moveIdx = events.findIndex((e) => e.run === run && e.moved_from !== undefined);
      if (moveIdx < 0) continue;
      const v = deriveRule(rec, now);
      if (v.moved_to) continue; // already moved back (or on again)
      if (events.slice(moveIdx + 1).some((e) => changesRule(e, run))) { skipped.push(`${rec.id}: changed after it was moved`); continue; }
      try {
        const r = undoMove(contextRoot, ref, rec, actor, home, { run });
        if (!r) { skipped.push(`${rec.id}: its last change is not the move`); continue; }
        if (!r.ok) { skipped.push(`${rec.id}: ${r.reason}`); continue; }
        undone.push(rec.id);
        lines.push(`MOVED BACK ${rec.id} -> ${events[moveIdx]!.moved_from}${r.rule.id !== rec.id ? ` as ${r.rule.id}` : ''}`);
      } catch (err) { skipped.push(`${rec.id}: ${(err as Error).message}`); }
    }
  }
  for (const ref of gatedStores(contextRoot, gate, home)) {
    for (const rec of safeRead(ref)) {
      const events = eventsOf(rec);
      const i = events.findIndex((e) => e.run === run && e.moved_from === undefined && e.moved_to === undefined && setsTagField(e));
      if (i < 0) continue;
      // `--item` names the rule; a fresh copy a move-back wrote carries a `same` link to it.
      const v = deriveRule(rec, now);
      if (opts.item && rec.id !== opts.item && !v.links.some((l) => l.kind === 'same' && l.id === opts.item)) continue;
      if (v.moved_to) continue;
      const later = events.slice(i + 1);
      if (later.some((e) => e.run === tag && setsTagField(e))) continue;
      if (later.some((e) => changesRule(e, run))) { skipped.push(`${rec.id}: changed after the run`); continue; }
      const before = deriveRule(recordWithEvents(rec, events.slice(0, i)), now);
      const writtenSeverity = events.slice(0, i).reverse().find((e) => isMemorySeverity(e.severity))?.severity;
      // A `same` link a move-back added stays: it names the copy this record came from.
      const moveLinks = v.links.filter((l) => l.kind === 'same' && !before.links.some((b) => same(b, l)));
      const r = editRule(ref, rec.id, {
        paths: before.paths, always: before.always, links: [...before.links, ...moveLinks], audience: before.audience,
        // Only a severity an event WROTE before the run comes back; a derived one stays derived (it
        // follows the roster), never frozen into the record by an undo.
        ...(writtenSeverity ? { severity: writtenSeverity } : {}),
        ...(before.key ? { key: before.key } : {}),
        ...(before.loadWhen ? { loadWhen: before.loadWhen } : {}),
        ...(before.learnedBy ? { learnedBy: before.learnedBy } : {}),
        run: tag,
      }, actor);
      if (r.ok) undone.push(rec.id);
      else if (r.reason !== NO_CHANGE) skipped.push(`${rec.id}: ${r.reason}`);
    }
  }

  // 3. The soul notice goes when nothing is tagged any more.
  if (!opts.item && log?.entries.some((e) => e.kind === 'notice')) {
    if (!hasTaggedRecord(contextRoot, { gate, home }) && removeUpdateNotice(contextRoot)) lines.push('The soul\'s update notice is removed (nothing is tagged any more).');
  }
  bumpMemoryIndexKey(contextRoot, home);
  const uniq = [...new Set(undone)];
  lines.unshift(`UNDONE ${run}: ${uniq.length} item${uniq.length === 1 ? '' : 's'} reversed${skipped.length ? `, ${skipped.length} skipped` : ''}`);
  for (const s of skipped) lines.push(`SKIPPED ${s}`);
  return { code: 0, lines, undone: uniq, skipped };
}

// ─── What a run changed (the sleep report) ──────────────────────────────────

export interface RunChanges {
  tags: Array<{ id: string; file: string; paths: string[]; removed: boolean }>;
  ruleTags: Array<{ id: string; title: string; paths: string[] }>;
  moves: Array<{ id: string; title: string; from: string; to: string }>;
  dedupes: Array<{ id: string; file: string; keep: string }>;
}

export function runChanges(contextRoot: string, run: string, home: string = homedir()): RunChanges {
  const out: RunChanges = { tags: [], ruleTags: [], moves: [], dedupes: [] };
  if (!isRunId(run)) return out;
  for (const e of readRunLog(contextRoot, run, home)?.entries ?? []) {
    if (e.kind === 'tag') {
      const next = e.next as { paths?: string[]; removed?: boolean } | string | null;
      const paths = e.target === 'frontmatter' ? fileTagsOf(String(next ?? '')).paths ?? [] : (next && typeof next === 'object' ? next.paths ?? [] : []);
      const removed = e.target === 'sidecar' ? !!(next && typeof next === 'object' && next.removed) : paths.length === 0;
      out.tags = out.tags.filter((t) => t.id !== e.id);
      out.tags.push({ id: e.id, file: e.file ?? '', paths, removed });
    } else if (e.kind === 'dedupe') {
      out.dedupes.push({ id: e.id, file: e.file ?? '', keep: (e.previous as DedupeRecord | null)?.keep ?? '' });
    }
  }
  const gate = personGate(contextRoot, home);
  for (const ref of gatedStores(contextRoot, gate, home)) {
    for (const rec of safeRead(ref)) {
      const evs = eventsOf(rec).filter((e) => e.run === run);
      if (evs.length === 0) continue;
      const v = deriveRule(rec);
      const move = evs.find((e) => e.moved_from !== undefined);
      if (move) out.moves.push({ id: rec.id, title: v.headline, from: move.moved_from!, to: layerOf(ref) });
      else if (!evs.some((e) => e.moved_to !== undefined) && evs.some(setsTagField)) out.ruleTags.push({ id: rec.id, title: v.headline, paths: v.paths });
    }
  }
  return out;
}

/** A teammate's project rule "for everyone" since `since`: the owner's report offers "Kişiye taşı". */
export function moveToPersonOffers(contextRoot: string, since: string | null, home: string = homedir()): Array<{ id: string; title: string; person: string }> {
  const gate = personGate(contextRoot, home);
  if (!gate) return [];
  const owner = projectOwnerSlug(contextRoot);
  if (owner && owner !== gate) return [];
  const out: Array<{ id: string; title: string; person: string }> = [];
  for (const rec of safeRead(projectStoreRef(contextRoot, home))) {
    const by = rec.created.person;
    if (!by || by === gate || (since && rec.created.at < since)) continue;
    const v = deriveRule(rec);
    if (v.status !== 'active' || v.moved_to) continue;
    out.push({ id: rec.id, title: v.headline, person: by });
  }
  return out;
}

/** At most this many "Geri al" lines; the rest are one count line with the undo-all command. */
export const REPORT_ITEM_LINES = 20;

const actions = (label: string, text: string): string[] => ['```dream-actions', JSON.stringify([{ label, action: 'ask', text }]), '```'];

/** The morning report's memory lines for one run (decision 16, AC14). Pure. */
export function runReportLines(run: string, c: RunChanges, opts: { first: boolean; offers?: Array<{ id: string; title: string; person: string }> }): string[] {
  const offers = opts.offers ?? [];
  const n = c.tags.length + c.ruleTags.length;
  if (n + c.moves.length + c.dedupes.length + offers.length === 0) return [];
  const L: string[] = [];
  if (opts.first && n + c.moves.length + c.dedupes.length > 0) L.push('Hafıza yeni yapıya taşındı');
  if (n + c.moves.length + c.dedupes.length > 0) {
    L.push(`Memory run ${run}: ${n} tagged, ${c.moves.length} moved, ${c.dedupes.length} removed as duplicates. Undo all: \`dreamcontext memory undo ${run}\`.`);
  }
  for (const m of c.moves) {
    L.push(`- Moved: ${m.title} (${m.from} -> ${m.to})`, '```dream-view', JSON.stringify({ type: 'learned', id: m.id }), '```');
  }
  const items: Array<{ id: string; line: string }> = [
    ...c.dedupes.map((d) => ({ id: d.id, line: `- Removed from ${d.file} (rule ${d.keep} keeps it): ${d.id}` })),
    ...c.ruleTags.map((r) => ({ id: r.id, line: `- Rule tagged ${r.paths.join(', ') || '(none)'}: ${r.title}` })),
    ...c.tags.map((t) => ({ id: t.id, line: t.removed ? `- Untagged: ${t.id} (${t.file})` : `- Tagged ${t.paths.join(', ')}: ${t.id} (${t.file})` })),
  ];
  for (const it of items.slice(0, REPORT_ITEM_LINES)) L.push(it.line, ...actions('Geri al', `dreamcontext memory undo ${run} --item ${it.id}`));
  if (items.length > REPORT_ITEM_LINES) {
    L.push(`- … ${items.length - REPORT_ITEM_LINES} more changes: \`dreamcontext memory index\` lists them; \`dreamcontext memory undo ${run} --item <id>\` undoes one.`);
  }
  for (const o of offers) {
    L.push(`- ${o.title} [${o.id}]: ${o.person} said it for everyone; it is a project rule now.`, ...actions('Kişiye taşı', `dreamcontext learn move ${o.id} --to person`));
  }
  return L;
}

// ─── The keyword classifier (memory migrate) ────────────────────────────────

/** Detector and craft vocabulary per leaf, folded ascii (Turkish included). Order breaks ties. */
const VOCABULARY: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['engineering/release', ['release', 'deploy', 'push', 'publish', 'npm publish', 'git push', 'changelog', 'vercel', 'surum', 'yayinla', 'yayin']],
  ['engineering/payments', ['payment', 'stripe', 'paddle', 'payrails', 'pricing', 'price', 'checkout', 'subscription', 'paywall', 'odeme', 'fiyat', 'abonelik']],
  ['engineering/security', ['security', 'secret', 'token', 'password', 'credential', 'auth', 'symlink', 'guvenlik', 'sifre', 'api key']],
  ['engineering/agents', ['agent', 'subagent', 'sub-agent', 'model', 'opus', 'sonnet', 'haiku', 'dispatch', 'reviewer', 'review', 'delegate', 'ajan']],
  ['engineering/test', ['test', 'vitest', 'e2e', 'qa']],
  ['engineering/code', ['code', 'refactor', 'typescript', 'function', 'commit', 'branch', 'lint', 'build', 'kod', 'bug']],
  ['design/video', ['video', 'remotion', 'ffmpeg', 'reel', 'render', 'klip']],
  ['design/creative', ['creative', 'image', 'banner', 'fal', 'elevenlabs', 'minimax', 'kreatif', 'reklam', 'gorsel', 'ad', 'ads']],
  ['design/ux', ['ux', 'flow', 'onboarding', 'user journey', 'akis', 'kullanici deneyimi']],
  ['design/ui', ['ui', 'design', 'screen', 'component', 'css', 'style', 'color', 'font', 'layout', 'button', 'dashboard', 'tasarim', 'ekran', 'renk', 'buton']],
  ['writing/email', ['email', 'e-mail', 'eposta', 'e-posta', 'mail']],
  ['writing/copy', ['copywriting', 'copy', 'headline', 'tagline', 'landing', 'slogan', 'metin']],
  ['writing/docs', ['readme', 'documentation', 'docs', 'doc', 'dokuman', 'belge']],
  ['communication/team', ['slack', 'telegram', 'whatsapp', 'message', 'teammate', 'team', 'mesaj', 'ekip']],
  ['communication/question', ['question', 'ask', 'soru', 'sor']],
  ['communication/owner', ['answer him', 'report to him', 'tell him', 'owner', 'sahip', 'cevap', 'yanit']],
  ['presentation/report', ['report', 'summary', 'rapor', 'ozet']],
  ['presentation/plan', ['plan', 'roadmap', 'planner']],
  ['presentation/board', ['board', 'diagram', 'whiteboard', 'excalidraw', 'tahta', 'cizim', 'diyagram']],
  ['presentation/mockup', ['mockup', 'wireframe', 'html', 'prototype']],
];

/** Description words too common to tell a leaf apart. */
const STOP = new Set(['when', 'writing', 'editing', 'making', 'changing', 'touching', 'running', 'answering', 'asking',
  'drawing', 'presenting', 'shaping', 'anything', 'attacker', 'could', 'reach', 'other', 'outside', 'session', 'choosing',
  'dispatching', 'messaging', 'posting', 'cutting', 'rendering', 'releasing', 'pushing', 'deploying', 'publishing',
  'reporting', 'order', 'what', 'user', 'does', 'next', 'page', 'work', 'paths', 'about']);

let vocabCache: Array<[string, string[]]> | null = null;
function vocabulary(): Array<[string, string[]]> {
  if (vocabCache) return vocabCache;
  vocabCache = VOCABULARY.map(([leaf, words]) => {
    const [root, name] = leaf.split('/') as [string, string];
    const desc = (MEMORY_TREE[root]?.[name] ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 5 && !STOP.has(w));
    return [leaf, [...new Set([...words, ...desc])]];
  });
  return vocabCache;
}

const foldWords = (s: string): string => ` ${foldAscii(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

function hits(text: string, words: readonly string[]): number {
  const toks = text.trim().split(' ').filter(Boolean);
  let n = 0;
  for (const w of words) {
    const k = foldWords(w);
    if (k.trim().includes(' ')) { if (text.includes(k)) n++; continue; }
    const kw = k.trim();
    if (!kw) continue;
    if (toks.some((t) => t === kw || (kw.length >= 4 && t.startsWith(kw) && t.length <= kw.length + 5))) n++;
  }
  return n;
}

/**
 * Event paths for a record from its words: the leaves whose vocabulary it uses (title words count
 * twice), best first, at most two. Pure; [] when nothing fits (the record stays untagged).
 */
export function classifyPaths(text: string, title: string): string[] {
  const body = foldWords(text);
  const head = foldWords(title);
  const scored: Array<{ leaf: string; s: number; i: number }> = [];
  vocabulary().forEach(([leaf, words], i) => {
    const s = hits(body, words) + 2 * hits(head, words);
    if (s > 0) scored.push({ leaf, s, i });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const best = scored[0]?.s ?? 0;
  return scored.filter((x) => x.s >= Math.max(1, best / 2)).slice(0, 2).map((x) => x.leaf);
}

// ─── memory migrate ─────────────────────────────────────────────────────────

export interface MigrateResult {
  run: string;
  dryRun: boolean;
  perRoot: Record<string, number>;
  tagged: Array<{ id: string; paths: string[] }>;
  moved: string[];
  deduped: Array<{ id: string; keep: string }>;
  untagged: string[];
  /** Rules this run gave the agents they are for (`audience`). */
  audience: Array<{ id: string; audience: AgentKind[] }>;
  leftForSleep: string[];
  failed: string[];
  /** Files left untagged because the run writes no frontmatter (`files: false`): sleep's tagging work. */
  filesLeft: string[];
  undo: string;
}

const foldRule = (s: string): string => foldAscii(s).toLowerCase().replace(/[*_`~]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The deterministic first tagging pass (owner, 14 Dec): the writes sleep makes, with no agent. Writes
 * this vault (project and the gate's person store, the sidecar, frontmatter, the soul notice), his
 * general store `~/.dreamcontext/me/rules.json` (tags only, copied aside once first) and the run log
 * under ~/.dreamcontext/memory-runs. Every rule gets its event paths and the agents it is for
 * (`audience`) here, never left for a later sleep. Idempotent: a second run writes nothing new.
 */
export interface MigrateOpts {
  run?: string;
  dryRun?: boolean;
  home?: string;
  now?: Date;
  /** false: no soul/memory bullet is removed as a duplicate of a rule (the automatic migration). Default true. */
  dedupe?: boolean;
  /** false: no rule changes layer (`learn move` stays sleep's). Default true. */
  move?: boolean;
  /** false: no knowledge/feature/pattern frontmatter is written (file tagging stays sleep's). Default true. */
  files?: boolean;
  /** The `at` the sidecar entries carry (the automatic migration stamps the brain's last commit time). */
  stampAt?: Date;
}

export function migrateVault(contextRoot: string, opts: MigrateOpts = {}): MigrateResult {
  const home = homeOf(opts);
  const now = opts.now ?? new Date();
  const run = opts.run ?? newRunId('migrate', now);
  if (!isRunId(run)) throw new TagError(`--run "${run}" is not a run id`);
  const dry = !!opts.dryRun;
  const doDedupe = opts.dedupe !== false;
  const doMove = opts.move !== false;
  const doFiles = opts.files !== false;
  const tagNow = opts.stampAt ?? now;
  const res: MigrateResult = {
    run, dryRun: dry, perRoot: Object.fromEntries(MEMORY_ROOTS.map((r) => [r, 0])), tagged: [], moved: [], deduped: [], untagged: [], audience: [], leftForSleep: [], failed: [], filesLeft: [],
    undo: `dreamcontext memory undo ${run}`,
  };
  const gate = personGate(contextRoot, home);
  const actor: Actor & { owner: boolean } = { by: 'migration', conversation: '', now, owner: true };
  let idx = { gate, records: buildMemoryIndex(contextRoot, { gate, home }).records };

  // (c) One home per principle: a soul or memory bullet that says what an active rule says.
  const ruleText = new Map<string, string>();
  for (const r of idx.records) {
    if (r.type !== 'rule' || isProseId(r.id) || r.status !== 'active') continue;
    for (const t of [r.text, r.title]) { const k = foldRule(t); if (k && !ruleText.has(k)) ruleText.set(k, r.id); }
  }
  for (const b of doDedupe ? idx.records : []) {
    if (!b.id.startsWith('b-') || (b.source.file !== SOUL_REL && b.source.file !== MEMORY_REL)) continue;
    const keep = ruleText.get(foldRule(b.text));
    if (!keep || GUARDED_HEADING.test(b.source.anchor ?? '') || GUARDED_TEXT.test(b.text)) continue;
    if (dry) { res.deduped.push({ id: b.id, keep }); continue; }
    const r = dedupeBullet(contextRoot, b.id, keep, { run, home, now, index: idx });
    if (r.code === 0) res.deduped.push({ id: b.id, keep }); else res.failed.push(...r.lines);
  }
  if (res.deduped.length > 0 && !dry) idx = { gate, records: buildMemoryIndex(contextRoot, { gate, home }).records };
  const deduped = new Set(res.deduped.map((d) => d.id));

  // (a) Every untagged record gets the paths its words name, and every rule (his general ones too)
  //     the agents it is for, in the same edit: nothing is left for a later sleep.
  const planned = new Map<string, string[]>();
  const views = new Map<string, Map<string, { view: RuleView; rec: RuleRecord }>>();
  const entryOf = (ref: StoreRef, id: string): { view: RuleView; rec: RuleRecord } | null => {
    let m = views.get(ref.file);
    if (!m) { m = new Map(safeRead(ref).map((rec) => [rec.id, { view: deriveRule(rec, now), rec }])); views.set(ref.file, m); }
    return m.get(id) ?? null;
  };
  const viewOf = (ref: StoreRef, id: string): RuleView | null => entryOf(ref, id)?.view ?? null;
  /** A person or sleep set this field (an empty list on purpose included): the pass leaves it (D8). */
  const setByOthers = (ref: StoreRef, id: string, field: 'paths' | 'audience'): boolean =>
    eventsOf(entryOf(ref, id)?.rec ?? { events: [] } as unknown as RuleRecord)
      .some((e) => e[field] !== undefined && !isMigrationRun(e.run) && !undoneMigrationRun(e.run));
  let preMigrated = false;
  // A bullet whose sidecar entry a person or sleep wrote (a deliberate removal included) is theirs (D8).
  const sidecar = readMemoryTagsRaw(contextRoot).entries;
  for (const r of idx.records) {
    if (deduped.has(r.id) || r.status === 'superseded') continue;
    if (r.scope === 'member') continue;
    // A record of the V2 store carries its paths from its own write (`memory write --paths`); it is no rule
    // and no bullet, so a tag here would fail ("no rule r-… in the project store") and stop the pass.
    if (r.source.file === RECORDS_REL) continue;
    if (isRatingRecord(r)) continue; // his ratings: never tagged, never a rule edit (plan puan-hafiza D5)
    if (!doFiles && r.id.startsWith('file:')) { if (r.paths.length === 0) res.filesLeft.push(r.id); continue; }
    if (r.id.startsWith('b-') && sidecar[r.id] && !isMigrationRun(sidecar[r.id]!.run)) continue;
    const fresh = r.paths.length === 0 ? classifyPaths(r.text, r.title) : [];
    const paths = r.paths.length > 0 ? r.paths : fresh;
    if (paths.length > 0) planned.set(r.id, paths);
    if (isProseId(r.id)) {
      if (fresh.length === 0) { if (r.paths.length === 0) res.untagged.push(r.id); continue; }
      let done = dry;
      if (!dry) {
        const o = tagRecord(contextRoot, r.id, { paths: fresh, run, home, now: tagNow, index: idx });
        done = o.code === 0;
        if (!done) res.failed.push(...o.lines);
      }
      if (done) countTagged(res, r.id, fresh);
      continue;
    }
    const ref = storeForRecord(contextRoot, r, gate, home);
    if (!ref) { if (r.paths.length === 0) res.leftForSleep.push(r.id); continue; }
    const v = viewOf(ref, r.id);
    const audience = v && v.audience.length === 0 && !setByOthers(ref, r.id, 'audience') ? derivedAudience({ scope: v.scope, headline: v.headline, text: v.text, paths }) : null;
    const ruleFresh = setByOthers(ref, r.id, 'paths') ? [] : fresh;
    if (ruleFresh.length === 0 && !audience) { if (r.paths.length === 0) res.untagged.push(r.id); continue; }
    let done = dry;
    if (!dry) {
      // His own store is copied aside once before the first write to it (C10).
      if (ref.scope === 'me' && !preMigrated) { ensurePreMigrate(home); preMigrated = true; }
      try {
        const e = editRule(ref, r.id, { ...(ruleFresh.length > 0 ? { paths: ruleFresh } : {}), ...(audience ? { audience } : {}), run }, actor);
        done = e.ok || e.reason === NO_CHANGE;
        if (!done) res.failed.push(`${r.id}: ${(e as { reason: string }).reason}`);
      } catch (err) { done = false; res.failed.push(`${r.id}: ${(err as Error).message}`); }
    }
    if (done && audience) res.audience.push({ id: r.id, audience });
    if (done && ruleFresh.length > 0) countTagged(res, r.id, ruleFresh);
    else if (ruleFresh.length === 0 && r.paths.length === 0) res.untagged.push(r.id);
  }

  // (b) A project rule on communication/ or presentation/ only, in the gate person's own words: his layer.
  if (gate && doMove) {
    const owner = ownerWordsSlug(contextRoot, home);
    for (const r of idx.records) {
      if (r.type !== 'rule' || isProseId(r.id) || r.scope !== 'project' || r.status !== 'active') continue;
      const paths = planned.get(r.id) ?? r.paths;
      if (paths.length === 0 || !paths.every((p) => isPersonRoot(p))) continue;
      if (r.learnedBy !== `person:${gate}` || !r.source.quote) continue;
      const place = placeRecord({ paths, speaker: owner === gate ? 'owner' : 'teammate', text: r.text, ownerSlug: owner }, idx.records);
      if (place.scope !== 'person') continue;
      if (dry) { res.moved.push(r.id); continue; }
      try {
        const m = moveRule(projectStoreRef(contextRoot, home), personStoreRef(contextRoot, gate, home), r.id, { run }, actor);
        if (m.ok) res.moved.push(r.id); else res.failed.push(`${r.id}: ${m.reason}`);
      } catch (e) { res.failed.push(`${r.id}: ${(e as Error).message}`); }
    }
  }

  if (!dry && (res.tagged.length > 0 || hasTaggedRecord(contextRoot, { gate, home }))) ensureUpdateNotice(contextRoot, run, home);
  if (!dry) bumpMemoryIndexKey(contextRoot, home);
  return res;
}

function countTagged(res: MigrateResult, id: string, paths: string[]): void {
  res.tagged.push({ id, paths });
  for (const root of new Set(paths.map((p) => p.split('/')[0]!))) res.perRoot[root] = (res.perRoot[root] ?? 0) + 1;
}

/**
 * The store a rule record lives in. His general store (`~/.dreamcontext/me`) too: a copy shares it with
 * the original, so a trial on a copy tags his real rules (tags only, undone by `memory undo <run>`, his
 * store copied aside once as `rules.json.pre-migrate`).
 */
function storeForRecord(contextRoot: string, r: MemoryRecord, gate: string | null, home: string): StoreRef | null {
  if (r.scope === 'project') return projectStoreRef(contextRoot, home);
  if (r.scope === 'person-global') return personalStoreRef(home);
  if (gate && r.scope === `person:${gate}`) { try { return personStoreRef(contextRoot, gate, home); } catch { return null; } }
  return null;
}

export function migrateLines(r: MigrateResult): string[] {
  const roots = MEMORY_ROOTS.map((root) => `${root} ${r.perRoot[root] ?? 0}`).join(', ');
  const L = [
    `${r.dryRun ? 'PLAN (nothing written)' : 'MIGRATED'} run ${r.run}: ${r.tagged.length} tagged (${roots}), ${r.moved.length} moved to the person layer, ${r.deduped.length} deduped, ${r.untagged.length} left untagged, ${r.audience.length} given their agents, ${r.leftForSleep.length} left for sleep.`,
  ];
  if (r.untagged.length) L.push(`Untagged (no path fits their words; sleep tags them): ${r.untagged.join(', ')}`);
  if (r.leftForSleep.length) L.push(`Left for sleep (another person's rules, not this machine's): ${r.leftForSleep.join(', ')}`);
  for (const f of r.failed) L.push(`FAILED ${f}`);
  if (!r.dryRun) L.push(`Undo: ${r.undo}`);
  return L;
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function print(o: Outcome, json: boolean | undefined): void {
  if (json) console.log(JSON.stringify(o, null, 2));
  else for (const l of o.lines) console.log(l);
  if (o.code !== 0) process.exitCode = o.code;
}

/** `memory tag|dedupe|undo|migrate` on the existing `memory` command. */
export function registerMemoryTag(memory: Command): void {
  memory
    .command('tag')
    .argument('<id>', 'Record id: a bullet (b-…) or a file (file:<path>); a rule is `learn edit <id> --paths`')
    .description('Tag a bullet or file with the event paths it is loaded on (sleep\'s tagging pass)')
    .option('--paths <paths...>', 'Event paths (root or root/leaf, e.g. design/ui engineering/release)')
    .option('--severity <s>', 'critical | high | normal | low')
    .option('--always', 'A bullet that rides at session start as one line (his always/never, identity)')
    .option('--links <links...>', 'kind:id (same, contradicts, supersedes)')
    .option('--run <id>', 'The tagging run (sleep gives one; without it a manual run is made)')
    .option('--remove', 'Remove its tags')
    .option('--json', 'JSON output')
    .action((id: string, o: { paths?: string[]; severity?: string; always?: boolean; links?: string[]; run?: string; remove?: boolean; json?: boolean }) => {
      print(tagRecord(ensureContextRoot(), id, o), o.json);
    });

  memory
    .command('dedupe')
    .argument('<bullet>', 'A core/0.soul.md or core/2.memory.md bullet id (b-…)')
    .description('Remove a bullet whose principle a rule already holds (one home per principle; undo restores it)')
    .requiredOption('--keep <rule>', 'The rule id that keeps it')
    .option('--run <id>', 'The tagging run')
    .option('--json', 'JSON output')
    .action((id: string, o: { keep: string; run?: string; json?: boolean }) => {
      print(dedupeBullet(ensureContextRoot(), id, o.keep, { run: o.run }), o.json);
    });

  memory
    .command('undo')
    .argument('<run>', 'The run id (the sleep report and every receipt name it)')
    .description('Reverse one tagging run (or one item of it); later writes stay')
    .option('--item <id>', 'Only this record')
    .option('--json', 'JSON output')
    .action((run: string, o: { item?: string; json?: boolean }) => {
      const r = undoRun(ensureContextRoot(), run, { item: o.item });
      print({ ...r }, o.json);
    });

  memory
    .command('migrate')
    .description('The first tagging pass with no agent: classify, move his clearly personal rules, dedupe; one run, one undo')
    .option('--run <id>', 'Run id (default migrate-<date>-<rand>)')
    .option('--dry-run', 'Print the plan, write nothing')
    .option('--json', 'JSON output')
    .action((o: { run?: string; dryRun?: boolean; json?: boolean }) => {
      try {
        const r = migrateVault(ensureContextRoot(), { run: o.run, dryRun: o.dryRun });
        if (o.json) console.log(JSON.stringify(r, null, 2));
        else for (const l of migrateLines(r)) console.log(l);
        if (r.failed.length > 0) process.exitCode = 1;
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });
}
