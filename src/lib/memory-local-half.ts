import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectInstalledPlatforms, findPackageDir, platformSkillRoot } from './catalog.js';
import { acquireFileLock, releaseFileLock } from './file-lock.js';
import { memoryVersion } from './memory-version.js';
import type { PlatformId } from './platforms.js';

/**
 * The "local half" of a project's memory version (plan hafiza-v2-ayar, D8/C3): the installed
 * skills, agents, AGENTS.md block and managed CLAUDE.md block, in the version the brain runs.
 * `.claude/` is git-tracked and synced as code, so this half is shared, not per Mac.
 *
 * Done is judged by CONTENT, never by a one-time stamp, and only V2 carries a sign: the V2 main
 * tree's `skill/SKILL.md` ends with {@link MEMORY_V2_SKILL_MARKER}, and V2 installs add the
 * `sleep-coordinator` agent. The V1 overlay keeps 8a99127b4's bytes exactly (no marker), so every
 * install made by 0.50.5 or older already reads as V1 and is never touched.
 */

/** The line the V2 main tree's `skill/SKILL.md` ends with. The V1 overlay has none. */
export const MEMORY_V2_SKILL_MARKER = '<!-- dreamcontext-memory: v2 -->';

/** The agent only a V2 install has. */
export const SLEEP_COORDINATOR_AGENT = 'sleep-coordinator';

/** The local-half lock (`state/.locks/local-half.lock` under the brain): a repair takes it with waitMs 0. */
export const LOCAL_HALF_LOCK_REL = join('state', '.locks', 'local-half.lock');

export interface LocalHalfState {
  /** The core skill is installed for the platform (a regular file). */
  skill: boolean;
  /** `.claude/agents/sleep-coordinator.md` is present (a regular file). */
  coordinator: boolean;
  /** The installed core skill ends with the V2 marker. */
  v2Marker: boolean;
}

export interface LocalHalfResult {
  /** Project-relative paths written. */
  installed: string[];
  /** Project-relative paths removed. */
  removed: string[];
  /** Nothing ran: another repair holds the lock, or the skill is not installed here. */
  skipped?: 'busy' | 'not-installed';
}

const isRegularFile = (p: string): boolean => {
  try {
    const st = lstatSync(p);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
};

/** The last `n` bytes of a regular file, or '' when it cannot be read. One open, one read. */
function tail(p: string, n: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(p, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(n, size);
    if (len <= 0) return '';
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf-8');
  } catch {
    return '';
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** What the project's install looks like now: one stat per file and one 200-byte read. */
export function localHalfState(projectRoot: string, platform: PlatformId = 'claude'): LocalHalfState {
  const skillFile = join(platformSkillRoot(projectRoot, platform), 'dreamcontext', 'SKILL.md');
  const skill = isRegularFile(skillFile);
  const coordinator = isRegularFile(join(projectRoot, '.claude', 'agents', `${SLEEP_COORDINATOR_AGENT}.md`));
  const v2Marker = skill && tail(skillFile, 200).includes(MEMORY_V2_SKILL_MARKER);
  return { skill, coordinator, v2Marker };
}

/**
 * D8's repair rule. Never when the skill is not installed (Codex-only, or never installed). A V2
 * project is repaired when it lacks a V2 sign (the coordinator or the marker). A V1 project is
 * repaired only when it SHOWS a V2 sign, so an install made by 0.50.x is never touched.
 */
export function localHalfNeedsRepair(state: LocalHalfState, version: 1 | 2): boolean {
  if (!state.skill) return false;
  if (version === 2) return !state.coordinator || !state.v2Marker;
  return state.coordinator || state.v2Marker;
}

// ─── Templates by version ────────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));

export type MemoryTemplateName = 'CLAUDE.md' | 'init/0.soul.md';

/** The package's main template (the V2 text): `templates/<name>` in dist, `src/templates/<name>` in a checkout. */
function mainTemplatePath(name: MemoryTemplateName): string {
  const candidates = [
    join(__dirname, '..', 'templates', name),
    join(__dirname, '..', '..', 'templates', name),
    join(__dirname, 'templates', name),
    join(__dirname, '..', '..', 'src', 'templates', name),
    join(__dirname, '..', '..', '..', 'src', 'templates', name),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return candidates[0];
}

/**
 * The template a project of `version` is written from. V1: the overlay
 * `assets/memory-v1/templates/<name>` (8a99127b4's bytes) when the package carries it, else the main
 * tree. V2: the main tree.
 */
export function memoryTemplatePath(name: MemoryTemplateName, version: 1 | 2): string {
  if (version === 1) {
    const overlay = findPackageDir(join('assets', 'memory-v1', 'templates'), __dirname);
    if (overlay) {
      const p = join(overlay, name);
      if (existsSync(p)) return p;
    }
  }
  return mainTemplatePath(name);
}

/**
 * Bring the project's local half to its brain's version (D8): skills, agents, AGENTS.md and the
 * managed CLAUDE.md block. `memoryVersion` omitted = the project's own version. A V1 install equals
 * 8a99127b4's install and removes `sleep-coordinator`; a V2 install adds it and keeps the four
 * `sleep-*` agents. Runs under {@link LOCAL_HALF_LOCK_REL} with waitMs 0 ('busy' when held).
 *
 * Follows D8's rule ({@link localHalfNeedsRepair}): 'not-installed' when the core skill is not here
 * (Codex-only, never installed); nothing written when the install already reads as the version (a
 * 0.50.x install on a V1 brain is never touched). A repair runs the same core install `update` does
 * (skills, agents, hooks) in that version, records it in the install manifest, refreshes the managed
 * CLAUDE.md block when the project carries one and the AGENTS.md block when Codex is set up.
 */
export async function runMemoryLocalHalf(
  projectRoot: string,
  opts: { memoryVersion?: 1 | 2 } = {},
): Promise<LocalHalfResult> {
  const brain = join(projectRoot, '_dream_context');
  const version = opts.memoryVersion ?? memoryVersion(brain).version;
  const none: LocalHalfResult = { installed: [], removed: [] };
  const first = localHalfState(projectRoot);
  if (!first.skill) return { ...none, skipped: 'not-installed' };
  if (!localHalfNeedsRepair(first, version)) return none;
  if (!existsSync(brain)) return none; // no brain: no version to bring the install to, and no lock home

  const lock = join(brain, LOCAL_HALF_LOCK_REL);
  let held: boolean;
  try {
    held = acquireFileLock(lock, Date.now(), LOCAL_HALF_LOCK_STALE_MS, { verifyPidLiveness: true });
  } catch {
    held = false;
  }
  if (!held) return { ...none, skipped: 'busy' };
  try {
    // A racing repair may have finished between the first read and the lock.
    if (!localHalfNeedsRepair(localHalfState(projectRoot), version)) return none;

    const { installCoreForPlatform, getOrCreateManifest } = await import('../cli/commands/install-skill.js');
    const { refreshManagedInstructionsBlock } = await import('../cli/commands/install-claude-md.js');
    const { ensureAgentsMdBlock, AGENTS_MD_START } = await import('./install-agents-md.js');
    const { writeManifest } = await import('./manifest.js');

    const before = installedFiles(projectRoot);
    const manifest = getOrCreateManifest(projectRoot);
    for (const platform of detectInstalledPlatforms(projectRoot)) {
      await installCoreForPlatform(platform, projectRoot, manifest, { memoryVersion: version });
    }
    writeManifest(projectRoot, manifest);
    const after = installedFiles(projectRoot);

    const installed = [...after].filter(([rel, sha]) => before.get(rel) !== sha).map(([rel]) => rel);
    const removed = [...before.keys()].filter((rel) => !after.has(rel));

    try {
      const r = refreshManagedInstructionsBlock(projectRoot, 'claude', { memoryVersion: version });
      if (r.action === 'refreshed' || r.action === 'migrated') installed.push('CLAUDE.md');
    } catch { /* no template: the skills and agents above still landed */ }

    // AGENTS.md only where Codex is set up (the block is there): never created here.
    const agentsMd = join(projectRoot, 'AGENTS.md');
    try {
      if (isRegularFile(agentsMd) && readFileSync(agentsMd, 'utf-8').includes(AGENTS_MD_START)) {
        if (ensureAgentsMdBlock(projectRoot, { memoryVersion: version }) !== 'unchanged') installed.push('AGENTS.md');
      }
    } catch { /* left as it is */ }

    return { installed: installed.sort(), removed: removed.sort() };
  } finally {
    releaseFileLock(lock);
  }
}

/** Above any real repair's time, far below "a dead holder" (a dead pid is reclaimed at once anyway). */
const LOCAL_HALF_LOCK_STALE_MS = 5 * 60_000;

/** Every regular file under `.claude/skills` and `.claude/agents` with its sha256 (links never followed). */
function installedFiles(projectRoot: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) {
        try {
          out.set(relative(projectRoot, p).split(sep).join('/'), createHash('sha256').update(readFileSync(p)).digest('hex'));
        } catch { /* unreadable: not counted */ }
      }
    }
  };
  walk(join(projectRoot, '.claude', 'skills'));
  walk(join(projectRoot, '.claude', 'agents'));
  return out;
}
