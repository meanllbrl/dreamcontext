// Keep Spotlight off the worktrees dreamcontext creates.
//
// Measured 2026-12-15: 19 new worktrees and 24 node_modules trees in one night, and mdworker kept
// indexing them on a 16 GB Mac that was already swapping. A `.metadata_never_index` file at a
// folder's root tells Spotlight to skip it. The marker must never be committed: its name goes
// into the repo's shared `info/exclude` (every worktree of the repo reads it) BEFORE the file is
// written, so `git status` stays clean and `git add -A` never picks it up.

import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const NEVER_INDEX = '.metadata_never_index';
const EXCLUDE_LINE = `/${NEVER_INDEX}`;

function gitCommonDir(cwd: string): Promise<string | null> {
  return new Promise((done) => {
    execFile('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8', timeout: 10_000 }, (err, stdout) => {
      const out = err ? '' : String(stdout).trim();
      done(out ? (isAbsolute(out) ? out : resolve(cwd, out)) : null);
    });
  });
}

/** Append the marker's name to the repo's shared exclude file once. True when it is ignored. */
async function excludeMarker(worktreePath: string): Promise<boolean> {
  const common = await gitCommonDir(worktreePath);
  if (!common) return false;
  const info = join(common, 'info');
  const file = join(info, 'exclude');
  let text = '';
  try {
    const st = await fsp.lstat(file);
    if (!st.isFile()) return false; // never write through a link
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    await fsp.mkdir(info, { recursive: true });
  }
  if (text.split(/\r?\n/).some((l) => l.trim() === EXCLUDE_LINE || l.trim() === NEVER_INDEX)) return true;
  await fsp.appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}# Spotlight stays off dreamcontext worktrees\n${EXCLUDE_LINE}\n`);
  return true;
}

async function touchMarker(dir: string): Promise<void> {
  try {
    await fsp.writeFile(join(dir, NEVER_INDEX), '', { flag: 'wx' });
  } catch { /* already there, or not writable: a nicety */ }
}

/**
 * Mark a fresh worktree (and the folder that holds it) never-index. The worktree's marker is
 * written only once git ignores it. Never throws.
 */
export async function keepSpotlightOff(worktreePath: string, rootDir?: string): Promise<void> {
  try {
    if (rootDir) await touchMarker(rootDir); // outside any repo: nothing to ignore
    if (await excludeMarker(worktreePath)) await touchMarker(worktreePath);
  } catch { /* a nicety */ }
}
