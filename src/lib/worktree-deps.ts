import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { superWorktreeRoot } from './super/store.js';

/**
 * The npm dependencies of a worktree (root, `dashboard/`, `desktop/`: every package folder with
 * its own `package-lock.json`, at the top or one level down).
 *
 * Field 2026-11-27: Super children in their own worktrees found the dashboard's node_modules
 * missing (`@tanstack/react-query`) or deleted mid-job, and symlinked the main checkout's (shared,
 * mutable deps across branches) or skipped the dashboard typecheck. Two causes: the worktree seed
 * cloned only the ROOT node_modules, and only when the main checkout sat on the very lockfile of
 * the worktree's start (it rarely does: it is on another branch); and the janitor stripped an
 * ended child's build output at once, though the Super resumes ended children.
 *
 * So: a new worktree gets every package folder's node_modules as an APFS clone when the source
 * checkout's INSTALL fits the worktree's lockfile (`seedWorktreeDeps`), and every heavy step
 * (`builder heavy`, `builder test`) first makes sure each folder's install matches its lockfile,
 * cloning or running `npm ci` when it does not (`ensureWorktreeDeps`). Never a symlink: a child's
 * install must never write into another checkout.
 *
 * Field 2026-11-28: four children found `@codemirror/*` missing in dashboard/node_modules. The
 * dashboard had gained 23 packages (CodeMirror and its Lezer deps); the main checkout still held
 * its October install (it sits on its own branch, rightly untouched), and the fit test let up to
 * 10% of the lockfile be absent, so 23 of 407 passed as "fits": the stale install was cloned into
 * every new worktree and read as "ok" before every heavy step. Now an install fits only when it
 * has EVERY non-optional package of the lockfile (a real install on this Mac has all of them), and
 * the clone source is any checkout of the repo whose install fits (the main one first, then its
 * other worktrees), so a new worktree arrives ready even while the main checkout is behind.
 */

export const LOCKFILE = 'package-lock.json';
/** How long one APFS clone may take before it is given up and its half removed. */
export const NODE_MODULES_CLONE_MS = 25_000;
/** At most this many copies per package folder: a source that changed mid-copy is retried from the next. */
export const CLONE_ATTEMPTS = 3;
/** How long one `npm ci` may take. */
export const NPM_CI_MS = 10 * 60_000;

export type DepState = 'ok' | 'cloned' | 'installed' | 'missing' | 'failed';
export interface DepDir {
  /** The package folder, relative to the worktree ('' = its root). */
  dir: string;
  state: DepState;
  why: string;
}

/**
 * The installed packages of the hidden lockfile npm keeps in node_modules agree with the
 * lockfile: every package it lists has the lockfile's version, and every package the lockfile
 * needs is there. Only optional ones may be absent (another platform's binaries are never
 * installed; npm marks them optional).
 */
export function installMatchesLock(lockText: string, hiddenText: string): boolean {
  try {
    const lock = (JSON.parse(lockText) as { packages?: Record<string, { version?: string; optional?: boolean }> }).packages ?? {};
    const hidden = (JSON.parse(hiddenText) as { packages?: Record<string, { version?: string }> }).packages ?? {};
    const wanted = Object.entries(lock).filter(([k, v]) => k.startsWith('node_modules/') && !v.optional);
    const have = Object.keys(hidden);
    if (have.length === 0 || wanted.length === 0) return false;
    if (!have.every((k) => lock[k] !== undefined && lock[k].version === hidden[k].version)) return false;
    return wanted.every(([k]) => hidden[k] !== undefined);
  } catch {
    return false;
  }
}

/** A package folder's lockfile path is `package-lock.json` or `<one folder>/package-lock.json`. */
const PACKAGE_LOCK_RE = /^(?:([^/.][^/]*)\/)?package-lock\.json$/;

const readText = (p: string) => fsp.readFile(p, 'utf-8').catch(() => null);

/** Read-only git, with the safe flags super/worktrees.ts gives every git call (no hooks, no fsmonitor, no prompt). */
function git(cwd: string, args: readonly string[], timeout = 30_000): Promise<{ code: number; stdout: string }> {
  return new Promise((done) => {
    execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
      cwd, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }, (err, stdout) => {
      done({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, stdout: String(stdout ?? '') });
    });
  });
}

/** The package folders on disk: the root, and each first-level folder, with a lockfile. */
export async function packageDirsOnDisk(top: string): Promise<string[]> {
  const out: string[] = [];
  try { if ((await fsp.lstat(join(top, LOCKFILE))).isFile()) out.push(''); } catch { /* none at the root */ }
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fsp.readdir(top, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
    try { if ((await fsp.lstat(join(top, e.name, LOCKFILE))).isFile()) out.push(e.name); } catch { /* not a package */ }
  }
  return out.sort();
}

/** `checkout`'s node_modules for `dir` and its hidden lockfile's time, when it is a real folder whose install fits `lockText`. */
async function fittingIn(checkout: string, dir: string, lockText: string, seen: Map<string, boolean>): Promise<{ src: string; mtimeMs: number } | null> {
  const src = join(checkout, dir, 'node_modules');
  try {
    const st = await fsp.lstat(src);
    if (!st.isDirectory()) return null;
  } catch { return null; }
  const hiddenPath = join(src, '.package-lock.json');
  const st = await fsp.lstat(hiddenPath).catch(() => null);
  if (!st?.isFile()) return null;
  const hidden = await readText(hiddenPath);
  if (hidden === null) return null;
  // Clones of one install share one hidden lockfile: each text is judged once.
  let fits = seen.get(hidden);
  if (fits === undefined) { fits = installMatchesLock(lockText, hidden); seen.set(hidden, fits); }
  return fits ? { src, mtimeMs: st.mtimeMs } : null;
}

/** Every checkout of the repo: `source` (the main one) first, then its other worktrees, `self` left out. */
async function checkoutsOf(source: string, self: string): Promise<string[]> {
  const out = [source];
  const r = await git(source, ['worktree', 'list', '--porcelain']);
  if (r.code !== 0) return out;
  const me = await fsp.realpath(self).catch(() => self);
  const src = await fsp.realpath(source).catch(() => source);
  for (const line of r.stdout.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const p = line.slice('worktree '.length).trim();
    const real = await fsp.realpath(p).catch(() => null);
    if (real && real !== me && real !== src && !out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * A copy of an install that fits `lockText`, made at `dest` (which must not exist): the main
 * checkout's when it fits, else the first other worktree's that does. A source whose hidden
 * lockfile changed while it was copied (an npm run there) is thrown away and the next is tried;
 * a clone that failed or ran past its time ends the search (the next install is as big, so it
 * would run as long), and at most CLONE_ATTEMPTS copies are made. The source is only ever read.
 * Null when none fits or no copy came out whole.
 */
async function cloneFitting(source: string, self: string, dir: string, lockText: string, dest: string, timeoutMs: number): Promise<string | null> {
  const seen = new Map<string, boolean>();
  let attempts = 0;
  for (const checkout of await checkoutsOf(source, self)) {
    const fit = await fittingIn(checkout, dir, lockText, seen);
    if (!fit) continue;
    await fsp.rm(dest, { recursive: true, force: true });
    attempts++;
    const ok = await clone(fit.src, dest, timeoutMs);
    const after = await fsp.lstat(join(fit.src, '.package-lock.json')).catch(() => null);
    if (ok && after?.mtimeMs === fit.mtimeMs) return checkout;
    await fsp.rm(dest, { recursive: true, force: true }).catch(() => undefined);
    if (!ok || attempts >= CLONE_ATTEMPTS) return null;
  }
  return null;
}

function clone(src: string, dest: string, timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    execFile('cp', ['-c', '-R', src, dest], { timeout: timeoutMs }, (err) => done(!err));
  });
}

const fromWhere = (source: string, from: string) => from === source ? 'the main checkout' : `the worktree ${from}`;

/**
 * A new worktree's node_modules, one APFS clone (`cp -c`) per package folder, when an install of
 * the repo's (the source checkout's, else another worktree's) provably fits the lockfile at the
 * worktree's start (`sha`). Anything else
 * (not macOS, no install that fits, a clone that fails or runs long) does nothing but say why;
 * the first heavy step installs it (`ensureWorktreeDeps`). Clone only, so creating a worktree
 * stays fast.
 */
export async function seedWorktreeDeps(sourcePath: string, worktreePath: string, sha: string, o: { platform?: NodeJS.Platform; timeoutMs?: number } = {}): Promise<DepDir[]> {
  const listed = await git(sourcePath, ['ls-tree', '-r', '--name-only', sha]);
  if (listed.code !== 0) return [];
  const dirs = listed.stdout.split('\n').map((l) => PACKAGE_LOCK_RE.exec(l.trim())).filter((m): m is RegExpExecArray => m !== null).map((m) => m[1] ?? '');
  const out: DepDir[] = [];
  // The clone is built in the worktree's own git folder, outside its work tree (plan delegate-hiz):
  // the seed now runs while the child already works there, and a `git add -A` would take a
  // half-made `node_modules.dc-new` beside the real one. Same volume, so the rename stays atomic.
  const gd = await git(worktreePath, ['rev-parse', '--absolute-git-dir']);
  const building = gd.code === 0 && gd.stdout.trim() ? join(gd.stdout.trim(), 'dc-deps-new') : null;
  for (const dir of dirs.sort()) {
    const rel = dir ? `${dir}/${LOCKFILE}` : LOCKFILE;
    if ((o.platform ?? process.platform) !== 'darwin') { out.push({ dir, state: 'missing', why: 'not macOS (no APFS clone)' }); continue; }
    const dest = join(worktreePath, dir, 'node_modules');
    try { await fsp.lstat(dest); out.push({ dir, state: 'ok', why: 'the worktree already has node_modules' }); continue; } catch { /* free */ }
    const shown = await git(sourcePath, ['show', `${sha}:${rel}`]);
    if (shown.code !== 0) { out.push({ dir, state: 'missing', why: `no ${rel} at the worktree's start` }); continue; }
    await fsp.mkdir(dirname(dest), { recursive: true });
    // Built aside and renamed in: a kill mid-clone never leaves a partial node_modules.
    const beside = building ? join(building, dir || '_root') : `${dest}.dc-new`;
    if (building) await fsp.mkdir(building, { recursive: true });
    const from = await cloneFitting(sourcePath, worktreePath, dir, shown.stdout, beside, o.timeoutMs ?? NODE_MODULES_CLONE_MS);
    if (from === null) { out.push({ dir, state: 'missing', why: 'no checkout of this repo has an install that fits this lockfile (or its clone failed)' }); continue; }
    if (await fsp.rename(beside, dest).then(() => true, () => false)) {
      out.push({ dir, state: 'cloned', why: `cloned from ${fromWhere(sourcePath, from)}` });
    } else {
      await fsp.rm(beside, { recursive: true, force: true }).catch(() => undefined);
      out.push({ dir, state: 'missing', why: 'the cloned node_modules could not be moved into place; removed' });
    }
  }
  return out;
}

/**
 * {@link seedWorktreeDeps} under the worktree's dep-repair lock (plan delegate-hiz): the seed runs in
 * the background while the child already works, so a heavy step's `ensureWorktreeDeps` in the child
 * waits for it instead of cloning the same folders beside it. A lock someone else holds now means a
 * repair is running there already: the seed does nothing.
 */
export async function seedWorktreeDepsLocked(sourcePath: string, worktreePath: string, sha: string): Promise<DepDir[]> {
  const gd = await git(worktreePath, ['rev-parse', '--absolute-git-dir']);
  if (gd.code !== 0 || !gd.stdout.trim()) return seedWorktreeDeps(sourcePath, worktreePath, sha);
  return (await withDepsLock(gd.stdout.trim(), 0, () => seedWorktreeDeps(sourcePath, worktreePath, sha))) ?? [];
}

/** The main checkout of the worktree at `top` (where its common git dir lives); null in a main checkout itself. */
export async function sourceCheckoutOf(top: string): Promise<string | null> {
  try { if ((await fsp.lstat(join(top, '.git'))).isDirectory()) return null; } catch { return null; }
  const r = await git(top, ['rev-parse', '--git-common-dir']);
  if (r.code !== 0) return null;
  const common = r.stdout.trim();
  const abs = resolve(top, common); // git prints `/` on Windows too: the native spelling
  return basename(abs) === '.git' ? dirname(abs) : null;
}

export type NpmCi = (dir: string) => Promise<{ ok: boolean; why: string }>;

/** `npm ci` in `dir` (the lockfile, exactly), its output kept short in the why. */
export const npmCi: NpmCi = (dir) => new Promise((done) => {
  const win = process.platform === 'win32';
  execFile(win ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: dir, timeout: NPM_CI_MS, maxBuffer: 64 * 1024 * 1024, shell: win }, (err, _out, stderr) => {
    if (!err) { done({ ok: true, why: 'npm ci' }); return; }
    const last = String(stderr ?? '').trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    done({ ok: false, why: `npm ci failed${last ? `: ${last.slice(0, 300)}` : ''}` });
  });
});

/** How long a check waits for another check's dep repair in the same worktree. */
export const DEPS_LOCK_WAIT_MS = 3 * NPM_CI_MS + 60_000;
/** A failed `npm ci` is not retried on the same lockfile for this long (a network blip passes). */
export const NPM_CI_RETRY_MS = 30 * 60_000;

const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One dep repair at a time per worktree, whatever line the check came through (the fast and shared
 * lines take no checkout lock): a `mkdir` lock in the worktree's own git dir, its holder's pid
 * inside. A dead holder's lock is taken over. Null when the wait ran out.
 */
async function withDepsLock<T>(gitDir: string, waitMs: number, fn: () => Promise<T>): Promise<T | null> {
  const lock = join(gitDir, 'dc-deps.lock');
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      await fsp.mkdir(lock);
      await fsp.writeFile(join(lock, 'pid'), String(process.pid));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = Number((await readText(join(lock, 'pid')))?.trim());
      let age = 0;
      try { age = Date.now() - (await fsp.stat(lock)).mtimeMs; } catch { continue; }
      // No pid yet: a holder between mkdir and its write; give it a few seconds.
      if (Number.isNaN(pid) ? age > 10_000 : !alive(pid)) {
        // Renamed away first: of two waiters only one moves it, the other's rename fails.
        const gone = `${lock}.stale-${process.pid}-${Date.now()}`;
        try { await fsp.rename(lock, gone); } catch { continue; }
        await fsp.rm(gone, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= until) return null;
      await sleep(500);
    }
  }
  try { return await fn(); } finally { await fsp.rm(lock, { recursive: true, force: true }).catch(() => undefined); }
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Before a heavy step in a LINKED worktree: every package folder's node_modules matches its
 * lockfile. A folder that has none, a stale one, a half-finished one, or a symlink into another
 * checkout gets a clone of an install that fits (the main checkout's, else another worktree's),
 * else `npm ci`. A main
 * checkout is never touched (its deps are the owner's). Never throws; each folder says what
 * happened.
 *
 * One repair at a time per worktree (withDepsLock), and a repair is never trusted until it
 * finished: a `<dir>.pending` mark in the worktree's git dir is written before node_modules is
 * touched and removed after it is whole, so a killed clone or install is redone, never read as
 * fine. A clone is made beside the folder and renamed in. An `npm ci` that failed on this exact
 * lockfile is not re-run at every check: `<dir>.failed` holds the lockfile's hash and the time, and
 * the install is tried again after NPM_CI_RETRY_MS.
 */
export async function ensureWorktreeDeps(top: string, o: { platform?: NodeJS.Platform; ci?: NpmCi; source?: string | null; timeoutMs?: number; lockWaitMs?: number } = {}): Promise<DepDir[]> {
  const source = o.source !== undefined ? o.source : await sourceCheckoutOf(top);
  if (source === null) return [];
  const gd = await git(top, ['rev-parse', '--absolute-git-dir']);
  if (gd.code !== 0 || !gd.stdout.trim()) return [];
  const marks = join(gd.stdout.trim(), 'dc-deps');
  const done = await withDepsLock(gd.stdout.trim(), o.lockWaitMs ?? DEPS_LOCK_WAIT_MS, async () => {
    await fsp.mkdir(marks, { recursive: true });
    const out: DepDir[] = [];
    for (const dir of await packageDirsOnDisk(top)) {
      try { out.push(await ensureOne(top, dir, source, marks, o)); } catch (err) { out.push({ dir, state: 'failed', why: (err as Error).message }); }
    }
    return out;
  });
  return done ?? [{ dir: '', state: 'failed', why: 'another check in this worktree kept repairing its deps past the wait' }];
}

async function ensureOne(top: string, dir: string, source: string, marks: string, o: { platform?: NodeJS.Platform; ci?: NpmCi; timeoutMs?: number }): Promise<DepDir> {
  const lockText = await readText(join(top, dir, LOCKFILE));
  if (lockText === null) return { dir, state: 'ok', why: 'no lockfile any more' };
  const mark = (kind: 'pending' | 'failed') => join(marks, `${dir || '_root'}.${kind}`);
  const nm = join(top, dir, 'node_modules');
  // What a killed clone left beside it goes every time: git does not ignore it, `git add -A` would take it.
  await fsp.rm(`${nm}.dc-new`, { recursive: true, force: true });
  let st: import('node:fs').Stats | null = null;
  try { st = await fsp.lstat(nm); } catch { /* none */ }
  let unfinished = (await readText(mark('pending'))) !== null;
  if (unfinished && st?.isDirectory() && !st.isSymbolicLink()) {
    // npm writes node_modules/.package-lock.json last: newer than the mark and matching = finished
    // (by hand, or by a later run), so both marks go.
    const [m, h] = await Promise.all([fsp.stat(mark('pending')).catch(() => null), fsp.stat(join(nm, '.package-lock.json')).catch(() => null)]);
    const hidden = m && h && h.mtimeMs > m.mtimeMs ? await readText(join(nm, '.package-lock.json')) : null;
    if (hidden !== null && installMatchesLock(lockText, hidden)) {
      await fsp.rm(mark('pending'), { force: true });
      await fsp.rm(mark('failed'), { force: true });
      unfinished = false;
    }
  }
  let why = 'no node_modules';
  if (st?.isSymbolicLink()) {
    // A link into another checkout shares one mutable install across branches: replace it.
    await fsp.unlink(nm);
    why = 'node_modules was a link into another checkout';
  } else if (st?.isDirectory()) {
    const hidden = unfinished ? null : await readText(join(nm, '.package-lock.json'));
    if (hidden !== null && installMatchesLock(lockText, hidden)) return { dir, state: 'ok', why: 'matches its lockfile' };
    why = unfinished ? 'an earlier repair did not finish' : 'node_modules does not match its lockfile';
  } else if (st) {
    return { dir, state: 'failed', why: 'node_modules is not a folder; left as is' };
  }
  if ((o.platform ?? process.platform) === 'darwin') {
    const beside = `${nm}.dc-new`;
    const from = await cloneFitting(source, top, dir, lockText, beside, o.timeoutMs ?? NODE_MODULES_CLONE_MS);
    if (from !== null) {
      await fsp.writeFile(mark('pending'), 'clone\n');
      await fsp.rm(nm, { recursive: true, force: true });
      await fsp.rename(beside, nm);
      await fsp.rm(mark('pending'), { force: true });
      await fsp.rm(mark('failed'), { force: true });
      return { dir, state: 'cloned', why: `${why}: cloned from ${fromWhere(source, from)}` };
    }
  }
  const hash = hashOf(lockText);
  const memo = (await readText(mark('failed')))?.trim().split(' ');
  const memoAge = Date.now() - Number(memo?.[1]);
  if (memo?.[0] === hash && memoAge >= 0 && memoAge < NPM_CI_RETRY_MS) {
    return { dir, state: 'failed', why: `${why}: npm ci failed on this same lockfile less than ${NPM_CI_RETRY_MS / 60_000} min ago; it is tried again after that, or run it in ${dir || '.'} to see why` };
  }
  await fsp.writeFile(mark('pending'), 'npm ci\n');
  const r = await (o.ci ?? npmCi)(join(top, dir));
  if (r.ok) {
    await fsp.rm(mark('pending'), { force: true });
    await fsp.rm(mark('failed'), { force: true });
    return { dir, state: 'installed', why: `${why}: ${r.why}` };
  }
  await fsp.writeFile(mark('failed'), `${hash} ${Date.now()}\n`);
  return { dir, state: 'failed', why: `${why}: ${r.why}` };
}

/**
 * The heavy step's hook (`builder heavy`, `builder test`): a worktree under the agents' worktree
 * root (`~/.claude-worktrees`, Super children's and other agents') gets its deps before the check.
 * Anywhere else (the owner's own checkouts and worktrees) it does nothing. Prints a line only
 * when it acted.
 */
export async function ensureDepsBeforeHeavy(cwd: string, note: (line: string) => void, o: Parameters<typeof ensureWorktreeDeps>[1] & { root?: string } = {}): Promise<void> {
  try {
    const r = await git(cwd, ['rev-parse', '--show-toplevel']);
    if (r.code !== 0 || !r.stdout.trim()) return;
    const top = r.stdout.trim();
    const root = await fsp.realpath(o.root ?? superWorktreeRoot()).catch(() => null);
    const realTop = await fsp.realpath(top).catch(() => top);
    if (!root || !realTop.startsWith(root + sep)) return;
    const pending = await ensureWorktreeDeps(top, o);
    const line = depsLine(pending);
    if (line) note(line);
  } catch { /* the check itself will say what is missing */ }
}

/** One line for a heavy step's output: only what was not already fine. */
export function depsLine(rows: readonly DepDir[]): string | null {
  const acted = rows.filter((r) => r.state !== 'ok');
  if (!acted.length) return null;
  return `deps: ${acted.map((r) => `${r.dir || '.'} ${r.state} (${r.why})`).join('; ')}`;
}
