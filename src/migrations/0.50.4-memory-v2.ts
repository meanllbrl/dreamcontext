import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { withFileLockSync } from '../lib/file-lock.js';
import { appendLedger, isApplied, readLedger } from '../lib/migration-ledger.js';
import { dreamcontextVersion } from '../lib/manifest.js';
import { MEMORY_TAGS_REL } from '../lib/memory-tags.js';
import { realPath } from '../lib/real-path.js';
import { LEARNED_RULES_VIEW_REL, RULES_JSON_REL } from '../lib/rules-store.js';
import {
  appendRunEntry, migrateVault, newRunId, runChanges, type MigrateOpts, type MigrateResult,
} from '../cli/commands/memory-tag.js';
import type { Migration, MigrationStepResult } from './types.js';

/**
 * Migration 0.50.4: an old brain moves into the new memory on its own (plan hafiza-uyum-goc D7-D10).
 *
 * The one stateful step an old brain lacks is the first tagging pass: event paths and audience on its
 * rules and soul/memory/person bullets, written to the two id-keyed stores (`core/memory-tags.json`,
 * the rule stores) where every value carries its run id. Everything else of the new model reads old
 * data as it is. What one pass does not finish is sleep's ongoing tagging work.
 *
 * `everyRun`: every local cut carries the same version number, so a range migration would never fire
 * on a brain already stamped 0.50.4. A done brain costs one ledger read.
 *
 * Done, cheapest first: (1) the ledger's `memory-v2/done` marker; (2) a trace of a tagging pass in the
 * brain's own stores (a sidecar entry or rule event whose run is `migrate-…` or `sleep-…`); his general
 * store `~/.dreamcontext/me/rules.json` is never read for it (every brain on the Mac shares it);
 * (3) `init` writes the marker (a new brain is born in the new shape).
 *
 * Commit point: the backup is the only retried failure. No backup -> no brain write, `failedCount`,
 * no marker. Once the first brain write lands, the run IS the migration: later failures go to
 * `leftForSleep`, the marker is written, never `failedCount`. One run id, one `memory undo <run>`.
 */

export const MEMORY_V2_VERSION = '0.50.4';
/** The done marker's ledger step: distinct from the runner's own entry for {@link MEMORY_V2_STEP}. */
export const MEMORY_V2_DONE = 'memory-v2/done';
export const MEMORY_V2_STEP = 'memory-v2/tag-pass';
/** Above the measured pass time on a real brain (seconds), far below "a dead holder". */
const LOCK_STALE_MS = 10 * 60_000;
const BACKUP_SUBDIR = join('.dreamcontext', 'backups', 'memory-migration');

export interface MemoryV2Opts {
  home?: string;
  now?: Date;
  /** Test seam: the pass itself (default {@link migrateVault}). */
  migrate?: (root: string, opts: MigrateOpts) => MigrateResult;
  /** Test seam: the backup writer (default {@link backupBrain}). */
  backup?: (root: string, run: string, home: string, now: Date) => string;
}

// ─── Done checks ────────────────────────────────────────────────────────────

export function memoryV2Marked(root: string): boolean {
  return isApplied(readLedger(root), MEMORY_V2_VERSION, MEMORY_V2_DONE);
}

/** Write the done marker (idempotent). `init` calls it for a brain born in the new shape. */
export function markMemoryV2Done(root: string, summary: string, filesTouched: string[] = []): void {
  appendLedger(root, {
    version: MEMORY_V2_VERSION, step: MEMORY_V2_DONE, executor: 'detected', timestamp: new Date().toISOString(), filesTouched, summary,
  });
}

const tracedRun = (run: unknown): boolean => typeof run === 'string' && (run.startsWith('migrate-') || run.startsWith('sleep-'));

function regularFileText(file: string): string | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return null;
    return readFileSync(file, 'utf-8');
  } catch { return null; }
}

function storeHasTrace(file: string, match: (run: unknown) => boolean): boolean {
  const text = regularFileText(file);
  if (!text) return false;
  try {
    const s = JSON.parse(text) as { rules?: Array<{ events?: Array<{ run?: unknown }> }> };
    return (s.rules ?? []).some((r) => (r.events ?? []).some((e) => match(e?.run)));
  } catch { return false; }
}

/** Some write in this brain's own stores (sidecar, project and person rule stores) carries a matching run. */
function brainStoresHaveRun(root: string, match: (run: unknown) => boolean): boolean {
  const side = regularFileText(join(root, MEMORY_TAGS_REL));
  if (side) {
    try {
      const entries = (JSON.parse(side) as { entries?: Record<string, { run?: unknown }> }).entries ?? {};
      if (Object.values(entries).some((e) => match(e?.run))) return true;
    } catch { /* unreadable: no trace from it */ }
  }
  if (storeHasTrace(join(root, RULES_JSON_REL), match)) return true;
  const people = join(root, 'people');
  try {
    if (lstatSync(people).isDirectory()) {
      for (const slug of readdirSync(people)) {
        if (storeHasTrace(join(people, slug, 'rules.json'), match)) return true;
      }
    }
  } catch { /* no people/ */ }
  return false;
}

/** A tagging pass (`migrate-` or `sleep-` run) left its mark in this brain's own stores. */
export function hasTaggingTrace(root: string): boolean {
  return brainStoresHaveRun(root, tracedRun);
}

// ─── Backup (D9) ────────────────────────────────────────────────────────────

export function backupRoot(home: string): string {
  return join(home, BACKUP_SUBDIR);
}

interface Manifest {
  vault: string;
  cli: string;
  run: string;
  started: string;
  completed: boolean;
  partial?: number;
  aborted?: string;
}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

function writeManifest(dir: string, m: Manifest): void {
  const file = join(dir, 'manifest.json');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(m, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Copy what the pass may touch into `~/.dreamcontext/backups/memory-migration/<vault>-<stamp>-<run>/`
 * (0700; his 0600 files stay 0600; links never followed), then the manifest. Throws when any part
 * cannot be copied: the caller then writes nothing to the brain. Returns the folder.
 */
export function backupBrain(root: string, run: string, home: string, now: Date): string {
  const base = backupRoot(home);
  for (const p of [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'backups'), base]) {
    if (isLink(p)) throw new Error(`${p} is a link: refused`);
  }
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const dir = join(base, `${basename(dirname(root)) || 'brain'}-${stamp}-${run}`);
  mkdirSync(dir, { mode: 0o700 }); // exclusive: an existing folder throws
  chmodSync(dir, 0o700);
  const vaultReal = realPath(root);
  const inVault = (p: string): boolean => { const r = realPath(p); return r === vaultReal || r.startsWith(vaultReal + sep); };
  const noLinks = (src: string): boolean => !isLink(src);
  for (const rel of ['core', 'people']) {
    const src = join(root, rel);
    if (!existsSync(src)) continue;
    if (isLink(src) || !inVault(src)) throw new Error(`${rel}/ is a link or leaves the brain: refused`);
    cpSync(src, join(dir, 'brain', rel), { recursive: true, filter: noLinks, preserveTimestamps: true });
  }
  for (const rel of ['state/.config.json', LEARNED_RULES_VIEW_REL]) {
    const src = join(root, rel);
    // A linked parent folder (knowledge/patterns -> elsewhere) is not the brain: never read through it.
    if (!existsSync(src) || isLink(src) || !inVault(src)) continue;
    mkdirSync(dirname(join(dir, 'brain', rel)), { recursive: true });
    cpSync(src, join(dir, 'brain', rel), { preserveTimestamps: true });
  }
  const me = join(home, '.dreamcontext', 'me');
  for (const name of ['rules.json', 'preferences.md']) {
    const src = join(me, name);
    if (isLink(me) || !existsSync(src) || isLink(src)) continue;
    mkdirSync(join(dir, 'me'), { recursive: true, mode: 0o700 });
    cpSync(src, join(dir, 'me', name), { preserveTimestamps: true });
    chmodSync(join(dir, 'me', name), statSync(src).mode & 0o777);
  }
  writeManifest(dir, { vault: vaultReal, cli: dreamcontextVersion(), run, started: now.toISOString(), completed: false });
  return dir;
}

/** This vault's backups whose run never finished its bookkeeping (killed after its first write). */
function openManifests(root: string, home: string): Array<{ dir: string; m: Manifest }> {
  const base = backupRoot(home);
  let vaultReal = root;
  try { vaultReal = realPath(root); } catch { /* compare as given */ }
  const out: Array<{ dir: string; m: Manifest }> = [];
  try {
    if (isLink(base)) return out;
    for (const name of readdirSync(base)) {
      const dir = join(base, name);
      const text = regularFileText(join(dir, 'manifest.json'));
      if (!text) continue;
      try {
        const m = JSON.parse(text) as Manifest;
        if (m.vault === vaultReal && m.completed === false && !m.aborted) out.push({ dir, m });
      } catch { /* not ours */ }
    }
  } catch { /* no backups yet */ }
  return out;
}

// ─── The pass ───────────────────────────────────────────────────────────────

/** The brain's last commit time (its fork point for an older CLI's newest-wins merge), else its newest file. */
export function brainForkTime(root: string): Date {
  try {
    const iso = execFileSync('git', ['-C', root, 'log', '-1', '--format=%cI'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
    const t = Date.parse(iso);
    if (iso && !Number.isNaN(t)) return new Date(t);
  } catch { /* no git */ }
  let newest = 0;
  for (const rel of ['core/0.soul.md', 'core/2.memory.md', MEMORY_TAGS_REL, RULES_JSON_REL]) {
    try { newest = Math.max(newest, lstatSync(join(root, rel)).mtimeMs); } catch { /* absent */ }
  }
  return newest > 0 ? new Date(newest) : new Date();
}

/** sha of every regular file under core/ and people/ plus the legacy view: what the pass may change. */
function fingerprint(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.set(p, createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(join(root, 'core'));
  walk(join(root, 'people'));
  const legacy = join(root, LEARNED_RULES_VIEW_REL);
  const text = regularFileText(legacy);
  if (text !== null) out.set(legacy, createHash('sha256').update(text).digest('hex'));
  return out;
}

function changedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [p, h] of after) if (before.get(p) !== h) out.push(p);
  for (const p of before.keys()) if (!after.has(p)) out.push(p);
  return out.sort();
}

const GITATTR_LINE = 'records.jsonl merge=union';

/** `core/.gitattributes` gets `records.jsonl merge=union` (a pull of another Mac's records unions). */
function ensureRecordsUnion(root: string, run: string | null, home: string): string | null {
  const file = join(root, 'core', '.gitattributes');
  if (isLink(file) || isLink(join(root, 'core'))) return null;
  const text = existsSync(file) ? regularFileText(file) : '';
  if (text === null) return null;
  if (text.split(/\r?\n/).some((l) => l.trim() === GITATTR_LINE)) return null;
  const next = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${GITATTR_LINE}\n`;
  writeFileSync(file, next, 'utf-8');
  if (run) {
    try { appendRunEntry(root, run, { kind: 'notice', id: 'gitattributes', file: 'core/.gitattributes', previous: text || null, next, at: new Date().toISOString() }, home); } catch { /* it stays either way */ }
  }
  return file;
}

const tilde = (p: string, home: string): string => (p.startsWith(home + sep) ? `~/${relative(home, p)}` : p);

function summaryLine(n: number, left: number, backup: string, run: string, home: string): string {
  return `Memory moved to the new format: ${n} rules and notes tagged. Nothing was removed. Backup: ${tilde(backup, home)}. Undo: dreamcontext memory undo ${run}.${left > 0 ? ` ${left} left for the next sleep.` : ''}`;
}

export interface TagPassOpts {
  home: string;
  now: Date;
  /**
   * Where the pass's backup lives. A folder that already exists (an activation press made it, D6.3),
   * or a writer called with the run id only when there is something to tag (the update path).
   */
  backupDir: string | ((run: string) => string);
  /** Test seam: the pass itself (default {@link migrateVault}). */
  migrate?: (root: string, opts: MigrateOpts) => MigrateResult;
}

export type TagPassResult = MigrationStepResult & {
  /** 0 = clean; 1 = nothing was written (no backup, or every write failed): retry later. */
  failedCount: number;
  /** Rules and bullets tagged by this pass. */
  tagged: number;
  /** What this pass left for the next sleep's tagging. */
  leftForSleep: number;
  /** The pass's run id, when it wrote. */
  run?: string;
  /** The backup folder the pass used, when it made or was given one. */
  backupDir?: string;
};

/**
 * The tagging pass itself (plan hafiza-v2-ayar C4): no lock and no version guard. The caller holds
 * `memory-v2.lock` (the update step below, or an activation press). Writes the done marker on every
 * outcome but a failure before the first brain write.
 */
export function tagPass(root: string, opts: TagPassOpts): TagPassResult {
  const step = MEMORY_V2_STEP;
  const { home, now } = opts;
  const clean = (summary: string): TagPassResult => ({ step, filesTouched: [], summary, detected: true, failedCount: 0, tagged: 0, leftForSleep: 0 });

  // (2) A tagging pass already ran here: done. A run killed after its first write finishes its bookkeeping.
  if (hasTaggingTrace(root)) {
    const open = openManifests(root, home);
    for (const { dir, m } of open) {
      ensureRecordsUnion(root, m.run, home);
      try { writeManifest(dir, { ...m, completed: true, partial: m.partial ?? 0 }); } catch { /* the marker still lands */ }
    }
    const s = open.length > 0
      ? `Memory move finished (an earlier run stopped halfway: ${open.map((o) => o.m.run).join(', ')}); the rest is the next sleep's tagging`
      : 'Memory is already in the new format (tagged by sleep or an earlier migration)';
    markMemoryV2Done(root, s);
    return clean(s);
  }

  const migrate = opts.migrate ?? migrateVault;
  const passOpts: MigrateOpts = { home, now, dedupe: false, move: false, files: false, stampAt: brainForkTime(root) };
  const plan = migrate(root, { ...passOpts, dryRun: true });
  if (plan.tagged.length === 0 && plan.audience.length === 0) {
    const s = 'Memory is already in the new format (nothing to tag)';
    markMemoryV2Done(root, s);
    return clean(s);
  }

  const run = newRunId('migrate', now);
  let backup: string;
  try {
    backup = typeof opts.backupDir === 'string' ? opts.backupDir : opts.backupDir(run);
  } catch (e) {
    return { step, filesTouched: [], detected: false, failedCount: 1, tagged: 0, leftForSleep: 0, summary: `Memory move waits: the backup could not be written (${(e as Error).message}). It is tried again on the next update.` };
  }

  const before = fingerprint(root);
  let res: MigrateResult | null = null;
  let thrown: string | null = null;
  try { res = migrate(root, { ...passOpts, run }); } catch (e) { thrown = (e as Error).message; }
  const changes = runChanges(root, run, home);
  // The run log OR the brain's own stores: a store write whose run-log line failed still counts.
  const wrote = changes.tags.length + changes.ruleTags.length > 0 || brainStoresHaveRun(root, (r) => r === run);
  const failures = [...(res?.failed ?? []), ...(thrown ? [`the pass stopped: ${thrown}`] : [])];

  if (!wrote && failures.length > 0) {
    // Never reached the commit point: the same as a failed backup. The copy is kept (D9: backups are
    // never deleted; it holds only core/, people/ and a few files) and marked so no later run reads
    // it as a move left halfway.
    try {
      writeManifest(backup, { vault: realPath(root), cli: dreamcontextVersion(), run, started: now.toISOString(), completed: false, aborted: `nothing was written: ${failures[0]}` });
    } catch { /* the copy stays either way */ }
    return { step, filesTouched: [], detected: false, failedCount: 1, tagged: 0, leftForSleep: 0, backupDir: backup, summary: `Memory move waits: nothing could be written (${failures[0]}). It is tried again on the next update.` };
  }

  if (wrote) ensureRecordsUnion(root, run, home);
  const left = [...(res?.leftForSleep ?? []), ...failures];
  const n = new Set([...(res?.tagged ?? []).map((t) => t.id), ...(res?.audience ?? []).map((a) => a.id)]).size;
  const summary = summaryLine(n, left.length, backup, run, home);
  try {
    writeManifest(backup, { vault: realPath(root), cli: dreamcontextVersion(), run, started: now.toISOString(), completed: true, ...(left.length > 0 ? { partial: left.length } : {}) });
  } catch { /* the backup's copy is complete; only its note is stale */ }
  const touched = changedFiles(before, fingerprint(root));
  markMemoryV2Done(root, `${summary} Run ${run}.`, touched);
  return { step, filesTouched: touched.length > 0 ? touched : [join(root, 'core')], detected: false, summary, failedCount: 0, tagged: n, leftForSleep: left.length, run, backupDir: backup };
}

/** Strip the pass-only fields: the runner sees a plain step result, as before the split. */
function asStep(r: TagPassResult): MigrationStepResult {
  const out: MigrationStepResult = { step: r.step, filesTouched: r.filesTouched, summary: r.summary, detected: r.detected };
  if (r.failedCount > 0) out.failedCount = r.failedCount;
  return out;
}

/** The step (exported for tests and the proof); `root` is the `_dream_context/` directory. */
export function runMemoryV2(root: string, opts: MemoryV2Opts = {}): MigrationStepResult {
  const step = MEMORY_V2_STEP;
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const clean = (summary: string): MigrationStepResult => ({ step, filesTouched: [], summary, detected: true });
  if (!existsSync(join(root, 'core'))) return clean('No brain core here: nothing to move');
  if (memoryV2Marked(root)) return clean('Memory is already in the new format');

  const locks = join(root, 'state', '.locks');
  try { mkdirSync(locks, { recursive: true }); } catch { return clean('The migration lock folder cannot be made: it runs next time'); }
  try {
    return withFileLockSync(join(locks, 'memory-v2.lock'), () => {
      if (memoryV2Marked(root)) return clean('Memory is already in the new format');
      const backup = opts.backup ?? backupBrain;
      return asStep(tagPass(root, { home, now, migrate: opts.migrate, backupDir: (run) => backup(root, run, home, now) }));
    }, { waitMs: 0, staleMs: LOCK_STALE_MS });
  } catch (e) {
    if (/^Busy:/.test((e as Error).message)) return clean('Another run is moving this memory now');
    // Never a crash that reaches `update`. A write that already landed leaves its trace, so the next
    // run finishes through done check (2); before that, this is a retry like a failed backup.
    return { step, filesTouched: [], detected: false, failedCount: 1, summary: `Memory move waits: ${(e as Error).message}. It is tried again on the next update.` };
  }
}

export const migration0504MemoryV2: Migration = {
  version: MEMORY_V2_VERSION,
  everyRun: true,
  steps: [(root: string): MigrationStepResult => runMemoryV2(root)],
};
