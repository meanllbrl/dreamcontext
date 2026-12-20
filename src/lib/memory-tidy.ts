import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { ensureGitignoreEntries } from './gitignore.js';
import { dreamcontextVersion } from './manifest.js';
import { isMemoryV2 } from './memory-version.js';
import { realPath } from './real-path.js';
import { RULES_BACKUP_DIR_REL } from './rules-store.js';

/**
 * The tidy of old memory leftovers (plan core-ekrani-v2 D14, brief hafiza-artik-kok): run on every
 * `update` and every sleep (the last step of the every-run 0.50.4 migration), on every brain of every
 * Mac, so nothing the old memory left behind builds up again. Idempotent; never throws.
 *
 * In the brain:
 * - the old single-file recall cache (`.recall-cache/corpus.json`, `corpus-*.text` and their temp
 *   files): no reader since the sharded `v9/` store (recall-corpus-cache.ts); an older CLI rebuilds its
 *   own. Deleted, on every brain. `v9/` is never touched.
 * - on V2 only: a rules `.bak` an older CLI wrote beside its store inside git (`core/RULES.json.bak`,
 *   `people/<slug>/rules.json.bak`, `agents/<slug>.rules.json.bak`) moves into `state/.rules-bak/`
 *   (git-ignored by its own `.gitignore`) and leaves the git index; the brain's `.gitignore` gains those
 *   names, so an older CLI on another Mac cannot track one again.
 * - on V2 only: the old cloud index ({@link OLD_CLOUD_INDEX_FILES}) moves into a backup folder.
 *
 * On this Mac (`~/.dreamcontext/`):
 * - the old-format peer caches (`recall-cache/<key>/corpus.json`, `corpus-*.text`, temp files): deleted;
 *   their `v9/` stays.
 * - memory-migration backups a test run left (their manifest names a vault in the temp folder that no
 *   longer exists): deleted. A backup of a real brain is never touched.
 */

const BACKUP_SUBDIR = join('.dreamcontext', 'backups', 'memory-migration');

/**
 * The old cloud index (`voyage-4.*`) and the never-shipped meaning-space map (`space.json`): no code
 * has read them since cloud search left recall (b10333480), and they weigh ~70 MB. Archived into a
 * backup folder (`brain/.embeddings/`), never deleted. The e5 store, its old `cache.json`, the dedup
 * log and the health file stay (the task twin check and the near-duplicate check read them).
 */
export const OLD_CLOUD_INDEX_FILES = ['voyage-4.f32', 'voyage-4.json', 'voyage-4.meta.json', 'space.json'] as const;

/** The rules backups an older CLI wrote beside a store inside the brain (relative to the context root). */
export const LEGACY_RULES_BAK_GLOBS = ['core/RULES.json.bak', 'people/*/rules.json.bak', 'agents/*.rules.json.bak'] as const;

export interface TidyReport {
  /** Old cache files deleted (brain and peer caches). */
  cacheDeleted: number;
  /** Bytes those files held. */
  cacheBytes: number;
  /** Rules `.bak` files moved into `state/.rules-bak/` (context-root relative). */
  bakMoved: string[];
  /** Of those, the ones taken out of the git index. */
  untracked: string[];
  /** Old cloud index files archived, with the folder. */
  archived: { files: string[]; bytes: number; dir: string } | null;
  /** Test backup folders deleted. */
  testBackupsDeleted: number;
  testBackupBytes: number;
  /** What could not be done (never a failure of the update). */
  failed: string[];
}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const isFile = (p: string): boolean => { try { return lstatSync(p).isFile(); } catch { return false; } };

function inside(parent: string, p: string): boolean {
  try {
    const rp = realPath(parent);
    const r = realPath(p);
    return r === rp || r.startsWith(rp + sep);
  } catch { return false; }
}

function treeBytes(p: string): number {
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    let n = 0;
    for (const name of readdirSync(p)) n += treeBytes(join(p, name));
    return n;
  } catch { return 0; }
}

/** An old-format corpus cache file name (format 5-8), or one of its atomic-write temp files. */
export function isOldCorpusCacheFile(name: string): boolean {
  return /^corpus(?:\.json|-[^/]*\.text)(?:\..+)?$/.test(name);
}

/** Delete the old-format corpus files directly inside `dir` (never a folder, never a link). */
function deleteOldCorpus(dir: string, out: TidyReport): void {
  if (!existsSync(dir) || isLink(dir)) return;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!isOldCorpusCacheFile(name)) continue;
    const p = join(dir, name);
    if (!isFile(p)) continue;
    try {
      const size = statSync(p).size;
      unlinkSync(p);
      out.cacheDeleted++;
      out.cacheBytes += size;
    } catch (e) { out.failed.push(`${p}: ${(e as Error).message}`); }
  }
}

/** Move {@link OLD_CLOUD_INDEX_FILES} into `<backupDir>/brain/.embeddings/`. Links and non-files are left. Never throws. */
export function archiveOldCloudIndex(root: string, backupDir: string): { files: string[]; bytes: number } {
  const out = { files: [] as string[], bytes: 0 };
  const dir = join(root, '.embeddings');
  if (!backupDir || !existsSync(dir) || isLink(dir)) return out;
  for (const name of OLD_CLOUD_INDEX_FILES) {
    const src = join(dir, name);
    try {
      const st = lstatSync(src);
      if (!st.isFile()) continue;
      const dest = join(backupDir, 'brain', '.embeddings', name);
      if (existsSync(dest)) continue; // never over an earlier copy
      mkdirSync(dirname(dest), { recursive: true });
      try {
        renameSync(src, dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
        copyFileSync(src, dest);
        if (lstatSync(dest).size !== st.size) { rmSync(dest, { force: true }); continue; }
        unlinkSync(src);
      }
      out.files.push(name);
      out.bytes += st.size;
    } catch { /* absent or unmovable: it stays where it is */ }
  }
  return out;
}

function hasOldCloudIndex(root: string): boolean {
  const dir = join(root, '.embeddings');
  if (isLink(dir)) return false;
  return OLD_CLOUD_INDEX_FILES.some((n) => isFile(join(dir, n)));
}

/** A new backup folder for the tidy's archive (0700, a closed manifest naming the real vault). */
function tidyBackupDir(root: string, home: string, now: Date): string {
  const base = join(home, BACKUP_SUBDIR);
  for (const p of [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'backups'), base]) {
    if (isLink(p)) throw new Error(`${p} is a link: refused`);
  }
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const run = `tidy-${randomBytes(3).toString('hex')}`;
  const dir = join(base, `${basename(dirname(root)) || 'brain'}-${stamp}-${run}`);
  mkdirSync(dir, { mode: 0o700 });
  const manifest = { vault: realPath(root), cli: dreamcontextVersion(), run, started: now.toISOString(), completed: true };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  return dir;
}

/** The legacy rules `.bak` files present in the brain (context-root relative, `/`-separated). */
function legacyRulesBaks(root: string): string[] {
  const out: string[] = [];
  const add = (rel: string): void => { if (isFile(join(root, rel)) && inside(root, join(root, rel))) out.push(rel); };
  add('core/RULES.json.bak');
  const people = join(root, 'people');
  if (existsSync(people) && !isLink(people)) {
    try { for (const slug of readdirSync(people)) add(`people/${slug}/rules.json.bak`); } catch { /* unreadable: nothing */ }
  }
  const agents = join(root, 'agents');
  if (existsSync(agents) && !isLink(agents)) {
    try { for (const name of readdirSync(agents)) if (name.endsWith('.rules.json.bak')) add(`agents/${name}`); } catch { /* nothing */ }
  }
  return out;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
  } catch { return null; }
}

/** Move the legacy `.bak` files into `state/.rules-bak/` and take the tracked ones out of the index. */
function tidyRulesBaks(root: string, out: TidyReport): void {
  const baks = legacyRulesBaks(root);
  if (baks.length === 0) return;
  const state = join(root, 'state');
  const dir = join(root, RULES_BACKUP_DIR_REL);
  if (isLink(state) || isLink(dir)) { out.failed.push(`${dir} is a link: the rules backups stay where they are`); return; }
  try {
    mkdirSync(dir, { recursive: true });
    if (!inside(root, dir)) { out.failed.push(`${dir} leaves the brain`); return; }
    const ignore = join(dir, '.gitignore');
    if (!existsSync(ignore) && !isLink(ignore)) writeFileSync(ignore, '*\n', 'utf-8');
  } catch (e) { out.failed.push(`${dir}: ${(e as Error).message}`); return; }
  const top = git(root, ['rev-parse', '--show-toplevel'])?.trim() || null;
  for (const rel of baks) {
    const src = join(root, rel);
    const dest = join(dir, `${rel.split('/').join('__')}.legacy.bak`);
    if (isLink(dest)) { out.failed.push(`${dest} is a link`); continue; }
    // Out of the index first: when that fails the file stays where it is, so the next run tries again.
    let untracked = false;
    if (top) {
      const inRepo = relative(realPath(top), join(realPath(root), rel)).split(sep).join('/');
      const tracked = inRepo.startsWith('..') ? null : git(top, ['ls-files', '--', inRepo]);
      if (tracked && tracked.trim()) {
        if (git(top, ['rm', '--cached', '-q', '--ignore-unmatch', '--', inRepo]) === null) {
          out.failed.push(`${rel}: could not be taken out of the git index (next update tries again)`);
          continue;
        }
        untracked = true;
      }
    }
    try {
      // An earlier legacy copy is replaced: a .bak is only the last good copy.
      renameSync(src, dest);
      out.bakMoved.push(rel);
      if (untracked) out.untracked.push(rel);
    } catch (e) { out.failed.push(`${rel}: ${(e as Error).message}`); }
  }
}

/** The brain's `.gitignore` names the legacy `.bak` files (an older CLI on another Mac still writes them). */
function ensureBakIgnored(root: string, out: TidyReport): void {
  try {
    if (isLink(join(root, '.gitignore'))) return;
    ensureGitignoreEntries(root, [...LEGACY_RULES_BAK_GLOBS], { comment: 'dreamcontext: rule backups an older CLI writes beside the store (never synced)' });
  } catch (e) { out.failed.push(`.gitignore: ${(e as Error).message}`); }
}

/** The temp folders a test run makes its vaults in. */
function tempRoots(): string[] {
  const out = new Set<string>(['/tmp/', '/private/tmp/', '/private/var/folders/', '/var/folders/']);
  try { out.add(`${tmpdir()}${sep}`); out.add(`${realPath(tmpdir())}${sep}`); } catch { /* the defaults above */ }
  return [...out];
}

/** Delete memory-migration backups whose manifest names a vault in a temp folder that is gone. */
function tidyTestBackups(home: string, out: TidyReport): void {
  const base = join(home, BACKUP_SUBDIR);
  for (const p of [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'backups'), base]) if (isLink(p)) return;
  if (!existsSync(base)) return;
  const temps = tempRoots();
  let names: string[] = [];
  try { names = readdirSync(base); } catch { return; }
  for (const name of names) {
    const dir = join(base, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      const mf = join(dir, 'manifest.json');
      if (!isFile(mf)) continue;
      const m = JSON.parse(readFileSync(mf, 'utf-8')) as { vault?: unknown };
      const vault = typeof m.vault === 'string' ? m.vault : '';
      if (!vault || !temps.some((t) => vault.startsWith(t))) continue;
      if (existsSync(vault)) continue; // a live vault in a temp folder: maybe someone's, kept
      const bytes = treeBytes(dir);
      rmSync(dir, { recursive: true, force: true });
      out.testBackupsDeleted++;
      out.testBackupBytes += bytes;
    } catch (e) { out.failed.push(`${dir}: ${(e as Error).message}`); }
  }
}

/** Old-format peer caches under `~/.dreamcontext/recall-cache/<key>/`. */
function tidyPeerCaches(home: string, out: TidyReport): void {
  const base = join(home, '.dreamcontext', 'recall-cache');
  if (isLink(join(home, '.dreamcontext')) || isLink(base) || !existsSync(base)) return;
  let names: string[] = [];
  try { names = readdirSync(base); } catch { return; }
  for (const name of names) {
    const dir = join(base, name);
    try { if (!lstatSync(dir).isDirectory()) continue; } catch { continue; }
    deleteOldCorpus(dir, out);
  }
}

export interface TidyOpts {
  home?: string;
  now?: Date;
  /** Skip this Mac's part (`~/.dreamcontext/`): tests of the brain part alone. */
  brainOnly?: boolean;
}

/** Run the tidy on one brain (`root` is its `_dream_context/`) and this Mac. Never throws. */
export function runMemoryTidy(root: string, opts: TidyOpts = {}): TidyReport {
  const out: TidyReport = { cacheDeleted: 0, cacheBytes: 0, bakMoved: [], untracked: [], archived: null, testBackupsDeleted: 0, testBackupBytes: 0, failed: [] };
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  try {
    if (existsSync(root) && !isLink(root)) {
      const cache = join(root, '.recall-cache');
      if (inside(root, cache)) deleteOldCorpus(cache, out);
      if (isMemoryV2(root)) {
        tidyRulesBaks(root, out);
        ensureBakIgnored(root, out);
        if (hasOldCloudIndex(root)) {
          try {
            const dir = tidyBackupDir(root, home, now);
            const a = archiveOldCloudIndex(root, dir);
            out.archived = { ...a, dir };
            if (a.files.length === 0) rmSync(dir, { recursive: true, force: true });
          } catch (e) { out.failed.push(`old cloud index: ${(e as Error).message}`); }
        }
      }
    }
    if (!opts.brainOnly) {
      tidyPeerCaches(home, out);
      tidyTestBackups(home, out);
    }
  } catch (e) { out.failed.push((e as Error).message); }
  return out;
}

/** One line for the update's summary; '' when nothing was done. */
export function tidySummary(r: TidyReport): string {
  const parts: string[] = [];
  const mb = (n: number): string => `${(n / 1_048_576).toFixed(1)} MB`;
  if (r.cacheDeleted > 0) parts.push(`${r.cacheDeleted} old cache files deleted (${mb(r.cacheBytes)})`);
  if (r.bakMoved.length > 0) parts.push(`${r.bakMoved.length} rule backups moved out of git${r.untracked.length ? ` (${r.untracked.length} untracked: commit the deletion)` : ''}`);
  if (r.archived && r.archived.files.length > 0) parts.push(`old cloud index archived (${mb(r.archived.bytes)}) to ${r.archived.dir}`);
  if (r.testBackupsDeleted > 0) parts.push(`${r.testBackupsDeleted} test backup folders deleted (${mb(r.testBackupBytes)})`);
  return parts.length ? `Memory tidy: ${parts.join('; ')}.` : '';
}
