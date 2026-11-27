import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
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
 */

export const LOCKFILE = 'package-lock.json';
/** How long one APFS clone may take before it is given up and its half removed. */
export const NODE_MODULES_CLONE_MS = 25_000;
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
 * lockfile: every package it lists has the lockfile's version, and it lists nearly all of them
 * (a platform's optional packages are never installed).
 */
export function installMatchesLock(lockText: string, hiddenText: string): boolean {
  try {
    const lock = (JSON.parse(lockText) as { packages?: Record<string, { version?: string; optional?: boolean }> }).packages ?? {};
    const hidden = (JSON.parse(hiddenText) as { packages?: Record<string, { version?: string }> }).packages ?? {};
    const wanted = Object.entries(lock).filter(([k, v]) => k.startsWith('node_modules/') && !v.optional);
    const have = Object.keys(hidden);
    if (have.length === 0 || wanted.length === 0) return false;
    if (!have.every((k) => lock[k] !== undefined && lock[k].version === hidden[k].version)) return false;
    return wanted.filter(([k]) => hidden[k] !== undefined).length >= wanted.length * 0.9;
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

/** The source checkout's node_modules for `dir`, when it is a real folder whose install fits `lockText`. */
async function fittingSource(source: string, dir: string, lockText: string): Promise<string | null> {
  const src = join(source, dir, 'node_modules');
  try {
    const st = await fsp.lstat(src);
    if (!st.isDirectory()) return null;
  } catch { return null; }
  const hidden = await readText(join(src, '.package-lock.json'));
  return hidden !== null && installMatchesLock(lockText, hidden) ? src : null;
}

function clone(src: string, dest: string, timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    execFile('cp', ['-c', '-R', src, dest], { timeout: timeoutMs }, (err) => done(!err));
  });
}

/**
 * A new worktree's node_modules, one APFS clone (`cp -c`) per package folder, when the source
 * checkout's install provably fits the lockfile at the worktree's start (`sha`). Anything else
 * (not macOS, no install that fits, a clone that fails or runs long) does nothing but say why;
 * the first heavy step installs it (`ensureWorktreeDeps`). Clone only, so creating a worktree
 * stays fast.
 */
export async function seedWorktreeDeps(sourcePath: string, worktreePath: string, sha: string, o: { platform?: NodeJS.Platform; timeoutMs?: number } = {}): Promise<DepDir[]> {
  const listed = await git(sourcePath, ['ls-tree', '-r', '--name-only', sha]);
  if (listed.code !== 0) return [];
  const dirs = listed.stdout.split('\n').map((l) => PACKAGE_LOCK_RE.exec(l.trim())).filter((m): m is RegExpExecArray => m !== null).map((m) => m[1] ?? '');
  const out: DepDir[] = [];
  for (const dir of dirs.sort()) {
    const rel = dir ? `${dir}/${LOCKFILE}` : LOCKFILE;
    if ((o.platform ?? process.platform) !== 'darwin') { out.push({ dir, state: 'missing', why: 'not macOS (no APFS clone)' }); continue; }
    const dest = join(worktreePath, dir, 'node_modules');
    try { await fsp.lstat(dest); out.push({ dir, state: 'ok', why: 'the worktree already has node_modules' }); continue; } catch { /* free */ }
    const shown = await git(sourcePath, ['show', `${sha}:${rel}`]);
    if (shown.code !== 0) { out.push({ dir, state: 'missing', why: `no ${rel} at the worktree's start` }); continue; }
    const src = await fittingSource(sourcePath, dir, shown.stdout);
    if (!src) { out.push({ dir, state: 'missing', why: 'the source checkout has no install that fits this lockfile' }); continue; }
    await fsp.mkdir(dirname(dest), { recursive: true });
    // Built beside and renamed in: a kill mid-clone never leaves a partial node_modules.
    const beside = `${dest}.dc-new`;
    await fsp.rm(beside, { recursive: true, force: true });
    if (await clone(src, beside, o.timeoutMs ?? NODE_MODULES_CLONE_MS) && await fsp.rename(beside, dest).then(() => true, () => false)) {
      out.push({ dir, state: 'cloned', why: 'cloned from the source checkout' });
    } else {
      await fsp.rm(beside, { recursive: true, force: true }).catch(() => undefined);
      out.push({ dir, state: 'missing', why: 'the APFS clone failed or ran past its time; removed' });
    }
  }
  return out;
}

/** The main checkout of the worktree at `top` (where its common git dir lives); null in a main checkout itself. */
export async function sourceCheckoutOf(top: string): Promise<string | null> {
  try { if ((await fsp.lstat(join(top, '.git'))).isDirectory()) return null; } catch { return null; }
  const r = await git(top, ['rev-parse', '--git-common-dir']);
  if (r.code !== 0) return null;
  const common = r.stdout.trim();
  const abs = isAbsolute(common) ? common : resolve(top, common);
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
 * checkout gets a clone of the main checkout's install when that fits, else `npm ci`. A main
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
  const src = (o.platform ?? process.platform) === 'darwin' ? await fittingSource(source, dir, lockText) : null;
  if (src) {
    const beside = `${nm}.dc-new`;
    await fsp.rm(beside, { recursive: true, force: true });
    if (await clone(src, beside, o.timeoutMs ?? NODE_MODULES_CLONE_MS)) {
      await fsp.writeFile(mark('pending'), 'clone\n');
      await fsp.rm(nm, { recursive: true, force: true });
      await fsp.rename(beside, nm);
      await fsp.rm(mark('pending'), { force: true });
      await fsp.rm(mark('failed'), { force: true });
      return { dir, state: 'cloned', why: `${why}: cloned from the main checkout` };
    }
    await fsp.rm(beside, { recursive: true, force: true }).catch(() => undefined);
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
