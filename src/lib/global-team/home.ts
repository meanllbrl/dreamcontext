import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { openToOthers } from '../file-identity.js';

/**
 * THE GLOBAL TEAM'S HOME (plan ekip-penceresi-v2 C5): a hidden machine vault where the owner talks
 * to a GLOBAL member without a project. A normal `_dream_context/` at `~/.dreamcontext/global-team/`,
 * reached by ONE reserved name ({@link GLOBAL_TEAM_VAULT}) through the same reserved-vault table as
 * the Assistant's `__assistant__` (`src/lib/vaults.ts` RESERVED_VAULTS), never in `vaults.json`.
 *
 * It counts as PRESENT only while it is READY ({@link globalHomeReady}): a real 0700 directory,
 * our marker written after `setup` succeeded, and every PreToolUse gate of the shipped hook table in
 * its `.claude/settings.json`. A half-made, out-of-date or foreign home is refused by every door
 * (REST, the chat socket, the spawn) until `POST /api/global-team/open` repairs it.
 *
 * `home` is injectable everywhere (pattern-test-isolation-injectable).
 */

export const GLOBAL_TEAM_VAULT = '__global__';

export function isGlobalTeamVault(name: unknown): boolean {
  return name === GLOBAL_TEAM_VAULT;
}

/** `~/.dreamcontext/global-team`: the general chat's cwd. */
export function globalTeamProjectRoot(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'global-team');
}

export function globalTeamContextRoot(home: string = homedir()): string {
  return join(globalTeamProjectRoot(home), '_dream_context');
}

/** Written ONLY after `setup` succeeded: the home is ours and its gates are installed. */
export function globalHomeMarkerPath(home: string = homedir()): string {
  return join(globalTeamProjectRoot(home), '.dreamcontext-home.json');
}

/** A `{ matcher, command }` pair a ready home's settings must carry. */
export interface HookPair { matcher: string; command: string }

/** The PreToolUse `{matcher, command}` pairs a settings file carries. */
export function settingsPreToolPairs(settingsPath: string): HookPair[] {
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf-8')) as { hooks?: { PreToolUse?: unknown } };
    const groups = Array.isArray(raw?.hooks?.PreToolUse) ? raw.hooks!.PreToolUse as unknown[] : [];
    const out: HookPair[] = [];
    for (const g of groups) {
      if (!g || typeof g !== 'object') continue;
      const matcher = typeof (g as { matcher?: unknown }).matcher === 'string' ? (g as { matcher: string }).matcher : '';
      const hooks = Array.isArray((g as { hooks?: unknown }).hooks) ? (g as { hooks: unknown[] }).hooks : [];
      for (const h of hooks) {
        const command = h && typeof h === 'object' && typeof (h as { command?: unknown }).command === 'string' ? (h as { command: string }).command : '';
        if (command) out.push({ matcher, command });
      }
    }
    return out;
  } catch { return []; }
}

/** True only for a real (not symlinked) directory owned by this user and closed to others. */
function realPrivateDir(path: string): boolean {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    return !openToOthers(st.mode);
  } catch { return false; }
}

/**
 * G4: the ONE readiness check every door uses. (a) the home is a real 0700 directory, (b) our marker
 * exists, (c) its `.claude/settings.json` carries every PreToolUse pair of the shipped table
 * (`pairs` = `install-skill.ts` `PRE_TOOL_USE_ENTRIES`; the server's `globalHomeIsReady` passes it,
 * this low-level module imports no CLI).
 */
export function globalHomeReady(home: string, pairs: readonly HookPair[]): boolean {
  const root = globalTeamProjectRoot(home);
  if (!realPrivateDir(root)) return false;
  if (!existsSync(join(root, '_dream_context'))) return false;
  try { if (!lstatSync(globalHomeMarkerPath(home)).isFile()) return false; } catch { return false; }
  // No table injected (a bare library caller): readiness cannot be proven, so the home is not ready.
  if (!pairs.length) return false;
  const have = settingsPreToolPairs(join(root, '.claude', 'settings.json'));
  return pairs.every((p) => have.some((h) => h.matcher === p.matcher && h.command === p.command));
}

/** Make the home's folder (0700, never through a symlink). False when a symlink or a file sits there. */
export function ensureGlobalHomeDir(home: string = homedir()): boolean {
  const root = globalTeamProjectRoot(home);
  try {
    const st = lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  } catch {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  try { chmodSync(root, 0o700); } catch { return false; }
  return realPrivateDir(root);
}

export function writeGlobalHomeMarker(home: string = homedir(), now: Date = new Date()): void {
  writeFileSync(globalHomeMarkerPath(home), JSON.stringify({ kind: 'global-team-home', at: now.toISOString() }, null, 2) + '\n', { mode: 0o600 });
}

/** True when `path` IS the global home (realpath compare, a symlink to it counts). */
export function isGlobalHomePath(path: string, home: string = homedir()): boolean {
  const root = globalTeamProjectRoot(home);
  const r = resolve(path);
  if (r === root) return true;
  try { return realpathSync(r) === realpathSync(root); } catch { return false; }
}

/**
 * The paragraph a global member's general chat adds to its briefing (Decision 10). The fence stays
 * (no project brain written from here, no helpers here); work in a project runs THERE through
 * `super project` (owner 14 Dec: "global team'deki agent neden iş yapamıyor veya paslayamıyor").
 */
export const GLOBAL_HOME_BRIEFING = [
  'You are talking without a project (the Global team chat). Reading a project (its files, `dreamcontext memory recall --vault <name>`) you do right here.',
  'You never write a project\'s brain from here and you cannot start helpers here. So work in a project (a change, a fix, anything that writes its brain or needs helpers) you never send the owner off to do himself: start it there with `dreamcontext super project <project> "<the job, complete and self-contained>"` (the project\'s name in the side menu, or its folder). It runs at once in that project as you, with that project\'s brain, tools and helpers, with nothing for him to approve; tell him in one sentence that it started and where, and its result comes back to this chat by itself (event=project-result), which you then tell him. When the project is unclear, ask which one in one line.',
].join('\n');
