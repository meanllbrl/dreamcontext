import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { readBrainLocal, readSetupConfig, writeBrainLocal } from './setup-config.js';
import { listVaults } from './vaults.js';
import { realPath as diskRealPath } from './real-path.js';

/**
 * The one gate every OUTWARD sync passes (task sync to GitHub/ClickUp, brain repo
 * sync): it answers why this brain must not write to a remote right now, or null.
 *
 * Root cause it closes (2026-12-14): a brain folder copied elsewhere (a measurement,
 * a backup, a sleep eval) carries its `.config.json` and the project's GitHub key,
 * so a sleep in the copy wrote comments and labels into the REAL issues. Nothing
 * told a brain which folder its integrations belong to.
 *
 * - `DREAMCONTEXT_BRAIN_SYNC=0` and the sleep-eval flag turn every outward sync off.
 * - The anchor: a brain's real path, kept in the machine-local `.brain-local.json`
 *   (gitignored, so a clone or a teammate's checkout starts without one). A folder
 *   copy carries the ORIGINAL path in that file, so its path differs and it stays offline.
 * - A brain with no anchor yet (every brain before this gate, or a copy made before
 *   its original first synced) records its own path only when no OTHER registered
 *   project on this machine syncs to the same place (GitHub repo, ClickUp list, git
 *   origin). The registry is read under both the current HOME and the account's real
 *   home, so a fake HOME (a measurement run) still sees the real projects.
 * - A brain MOVED on purpose leaves its recorded home empty, so it records the new one by
 *   itself; `dreamcontext brain adopt` re-homes a copy whose original still exists.
 */
export function outwardSyncBlocked(projectRoot: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.DREAMCONTEXT_BRAIN_SYNC === '0') return 'DREAMCONTEXT_BRAIN_SYNC=0 is set';
  if (env.DREAMCONTEXT_SLEEP_EVAL !== undefined && env.DREAMCONTEXT_SLEEP_EVAL !== '') return 'a sleep eval is running';
  const here = realPath(projectRoot);
  const anchor = readBrainLocal(projectRoot).anchorPath;
  if (anchor) {
    if (realPath(anchor) === here) return null;
    // The recorded home still holds a brain: this folder is its copy. A home that is gone means
    // the brain was MOVED: it records its new home below (unless a registered project syncs there).
    if (existsSync(join(anchor, '_dream_context'))) return copyLine(anchor);
  }
  const original = registeredTwin(here);
  if (original) return copyLine(original);
  try {
    writeBrainLocal(projectRoot, { anchorPath: here });
  } catch {
    // A read-only brain cannot record its home; it is not a copy of a registered project, so it syncs.
  }
  return null;
}

/** Record this folder as the brain's home (after the owner moved it on purpose). */
export function adoptBrainAnchor(projectRoot: string): string {
  const here = realPath(projectRoot);
  writeBrainLocal(projectRoot, { anchorPath: here });
  return here;
}

function copyLine(original: string): string {
  return `this brain is a copy of ${original}, so it does not sync outward (to make this folder the brain's home: \`dreamcontext brain adopt\`)`;
}

/** Where a brain writes outward: its task board and its git origin. */
function outwardTargets(projectRoot: string): string[] {
  const out: string[] = [];
  try {
    const cfg = readSetupConfig(projectRoot);
    if (cfg?.github?.owner && cfg.github.repo) out.push(`github:${cfg.github.owner}/${cfg.github.repo}`.toLowerCase());
    if (cfg?.clickup?.listId) out.push(`clickup:${cfg.clickup.listId}`);
  } catch { /* unreadable config: no task target */ }
  const origin = gitOrigin(projectRoot);
  if (origin) out.push(`git:${origin}`);
  return out;
}

/** The origin url from `.git/config`, read as text (no git process); null when absent. */
function gitOrigin(projectRoot: string): string | null {
  let text: string;
  try { text = readFileSync(join(projectRoot, '.git', 'config'), 'utf-8'); } catch { return null; }
  const m = /\[remote "origin"\]([^[]*)/.exec(text);
  const url = m ? /^\s*url\s*=\s*(\S+)/m.exec(m[1])?.[1] : undefined;
  return url ? url.replace(/\.git$/, '').toLowerCase() : null;
}

/** A registered project at ANOTHER path that syncs to one of this brain's targets, else null. */
function registeredTwin(here: string): string | null {
  const mine = outwardTargets(here);
  if (mine.length === 0) return null;
  // The account's real home is the authority on which projects are real: a fake HOME (a
  // measurement run) may register its own copy, and that must not vouch for it.
  let realHome = homedir();
  if (!homesForTests) {
    try { realHome = userInfo().homedir; } catch { /* no passwd entry: HOME is all we have */ }
  }
  const homes = homesForTests ?? [...new Set([realHome, homedir()])];
  const trusted = homesForTests ? homesForTests[0] : realHome;
  const others: string[] = [];
  for (const home of homes) {
    for (const v of listVaults(home)) {
      let path: string;
      try { path = diskRealPath(v.path); } catch { continue; }
      if (path === here) {
        // A project registered in the real home is a real one, never a copy, whoever else shares its board.
        if (home === trusted) return null;
        continue;
      }
      others.push(path);
    }
  }
  return others.find((path) => outwardTargets(path).some((t) => mine.includes(t))) ?? null;
}

let homesForTests: string[] | null = null;
/** Tests: read the project registry only under these homes (null restores the real ones). */
export function setOutwardGateHomesForTests(homes: string[] | null): void {
  homesForTests = homes;
}

function realPath(p: string): string {
  try { return diskRealPath(p); } catch { return resolve(p); }
}
