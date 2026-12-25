/**
 * What the release checks (checks.mjs) and the publish (publish.mjs) agree on: which code a check
 * stands for, and where its receipt lives. Plain node and git: the publish runs in a checkout with
 * no node_modules.
 *
 * A receipt is bound to the CODE, not to the commit: sha256 over every tracked file of the commit
 * (path, mode, blob) except {@link RECORD_FILES}, the records ABOUT the code that a release adds
 * after the version was installed. Any other changed byte is another code and has no receipt.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const REPO_SLUG = 'meanllbrl/dreamcontext';

/** No build, package or test reads these; the two receipts are checked by their own gates. */
export const RECORD_FILES = Object.freeze(['CHANGELOG.md', 'eval/load-gate/RECEIPT.json', 'eval/memory-gate/RECEIPT.json']);

/** Every check a release needs, in the order they run. The load measurement is last: it waits for a calm Mac. */
export const STEPS = Object.freeze(['typecheck', 'typecheck-dashboard', 'tests', 'rust', 'rehearsal', 'load']);

export const VERSION_RE = /^\d+\.\d+\.\d+$/;

export const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const treeRows = (root, rev, path = []) => git(root, ['ls-tree', '-r', '-z', '--full-tree', rev, ...path]).split('\0').filter(Boolean);
const pathOf = (row) => row.slice(row.indexOf('\t') + 1);

/** The code hash of a commit (or a bare tree). */
export function codeHash(root, rev = 'HEAD') {
  const h = createHash('sha256').update('dreamcontext-release-code-v1\n');
  for (const row of treeRows(root, rev)) if (!RECORD_FILES.includes(pathOf(row))) h.update(`${row}\0`);
  return h.digest('hex');
}

/**
 * The Rust side of a commit, with the version written out of the three files a bump touches: a
 * version bump alone does not compile and test the shell again.
 */
export function rustHash(root, version, rev = 'HEAD') {
  const h = createHash('sha256').update('dreamcontext-release-rust-v1\n');
  for (const row of treeRows(root, rev, ['desktop/src-tauri'])) {
    const path = pathOf(row);
    if (/\/(?:Cargo\.toml|Cargo\.lock|tauri\.conf\.json)$/.test(path)) h.update(`${path}\0${git(root, ['show', `${rev}:${path}`]).replaceAll(`"${version}"`, '"<version>"')}\0`);
    else h.update(`${row}\0`);
  }
  return h.digest('hex');
}

/** In the repo's common git dir: every worktree shares it, and nothing in it is ever committed. */
export function storeDir(root) {
  return join(resolve(root, git(root, ['rev-parse', '--git-common-dir'])), 'dc-release-checks');
}

export function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export const receiptPath = (store, hash) => join(store, `${hash}.json`);

/** The receipt of a code, or null (none, unreadable, or written for another code). */
export function readReceipt(store, hash) {
  const r = readJson(receiptPath(store, hash));
  return r && r.v === 1 && r.codeHash === hash && r.steps && typeof r.steps === 'object' ? r : null;
}

/** The steps this receipt does not prove, each with why. */
export function missingSteps(receipt, steps = STEPS) {
  return steps.filter((s) => receipt?.steps?.[s]?.ok !== true)
    .map((s) => ({ step: s, why: receipt?.steps?.[s]?.why ?? (receipt ? 'has not run' : 'no checks ran on this code') }));
}

/** Tracked files changed in the working tree, the records aside. */
export function changedFiles(root) {
  return git(root, ['diff', '--name-only', 'HEAD']).split('\n').filter((f) => f && !RECORD_FILES.includes(f));
}

/** The version surfaces that do not say `version` (desktop-release refuses a tag over any of the five). */
export function wrongSurfaces(root, version) {
  const read = (f) => { try { return readFileSync(join(root, f), 'utf-8'); } catch { return ''; } };
  const json = (f) => { try { return JSON.parse(read(f)).version ?? null; } catch { return null; } };
  const has = {
    'package.json': json('package.json'),
    'desktop/package.json': json('desktop/package.json'),
    'desktop/src-tauri/tauri.conf.json': json('desktop/src-tauri/tauri.conf.json'),
    'desktop/src-tauri/Cargo.toml': /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(read('desktop/src-tauri/Cargo.toml'))?.[1] ?? null,
    'desktop/src-tauri/Cargo.lock': /^name = "dreamcontext-desktop"\nversion = "([^"]+)"/m.exec(read('desktop/src-tauri/Cargo.lock'))?.[1] ?? null,
  };
  return Object.entries(has).filter(([, v]) => v !== version).map(([f, v]) => `${f} says ${v}`);
}
