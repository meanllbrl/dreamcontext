// THE environment of every hook or CLI the harness or the public slice starts (plan hafiza-en-iyi C5,
// SG2, SG3). The one place it is defined: the landed delivery replay and every W2 runner call it.
//
// Exports (stable, W2 lanes import them by these names):
//   hookEnv({ scratchHome, binDir, profile?, extra?, at?, base? }) -> Record<string, string>
//       1. the caller's shell env cleaned (lib.cleanEnv: every CLAUDE*, DREAMCONTEXT_*, GIT_*, NODE_OPTIONS,
//          token and session/spawn marker of the calling session gone; CODEX_* and ANTIGRAVITY_* too),
//       2. the measurement's own settings (clock preload, MEMORY_EVAL_AT, DREAMCONTEXT_RECALL_TIMING=1),
//       3. the surface profile, then `extra`,
//       4. LAST, always winning: HOME = scratchHome, PATH = binDir first (then node's folder and the system
//          folders, never the caller's PATH), and the switches of ISOLATION_SWITCHES.
//       A profile or extra naming any key of RESERVED_KEYS throws (HookEnvRefused). binDir must hold an
//       executable `claude` and `npm` (installBin), or it throws: a missing shim would let a judge call
//       fall through to a real `claude` with no booking (SG3).
//   installBin(binDir, { claude?, npmRecorder }) -> { claude, npm, npmLog, claudeLog }
//       writes extensionless executables. `claude` runs the given node script (the private shim or the
//       public stub) with the original argv; without one, a refusing `claude` that logs and exits 1.
//       `npm` only appends its argv as one line to `<binDir>/npm-calls.log` and exits 1.
//   npmCalls(binDir) -> string[]   the recorder's lines
//
// What the recording `npm` can and cannot see (r3 reviews): it catches build A's `npm install -g`
// (A's dist sits outside the global prefix, so the upgrade runs plain `npm` from PATH). It never sees
// `npm view` (run with node's own folder first) nor build B's upgrade (the absolute `<prefix>/bin/npm`).
// For B the switches below are the guard and the entry-sha re-read (C5 installedBuild) is the tripwire.
// App update needs no switch of its own: `maybeTriggerAppUpdate()` runs only inside the
// `DREAMCONTEXT_VERSION_CHECK !== '0'` block of the prompt hook (asserted by memory-bench-hook-env.test.ts).

import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, cleanEnv, mkdir0700 } from '../lib.js';

export const CLOCK = join(REPO, 'scripts', 'memory-eval', 'clock.mjs');

/** Applied last on every hook: no version check (and with it no app update), no upgrade, no live server, no brain sync. */
export const ISOLATION_SWITCHES: Readonly<Record<string, string>> = Object.freeze({
  DREAMCONTEXT_VERSION_CHECK: '0',
  DREAMCONTEXT_AUTO_UPGRADE: '0',
  DREAMCONTEXT_RECALL_VIA_SERVER: '0',
  DREAMCONTEXT_BRAIN_SYNC: '0',
});

/**
 * Keys no surface profile or extra may set: the isolation (HOME, PATH, the switches), the clock
 * preload, and the judge binary override, which would route a model call past the shim (SG3).
 */
export const RESERVED_KEYS: readonly string[] = Object.freeze([
  'HOME', 'PATH', ...Object.keys(ISOLATION_SWITCHES),
  'NODE_OPTIONS', 'MEMORY_EVAL_AT', 'DREAMCONTEXT_RECALL_JUDGE_BIN',
]);

/** System folders after the bin folder and node's own: enough for git, ps, sh; the caller's PATH never travels. */
export const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export class HookEnvRefused extends Error {}

export interface HookEnvInput {
  scratchHome: string;
  binDir: string;
  /** The surface profile (surface-env.ts row): the variables the app sets for that surface. */
  profile?: Readonly<Record<string, string>>;
  /** A run's own variables (e.g. DREAMCONTEXT_MEMORY_HOOK=0 for a warming prompt). */
  extra?: Readonly<Record<string, string>>;
  /** The turn's time for the clock preload; omitted = real time. */
  at?: string;
  /** The shell env to clean (default process.env). */
  base?: NodeJS.ProcessEnv;
  /** Node's folder on PATH (default the running node's). */
  nodeDir?: string;
}

function refuseReserved(where: string, o: Readonly<Record<string, string>> | undefined): void {
  for (const k of Object.keys(o ?? {})) {
    if (RESERVED_KEYS.includes(k)) throw new HookEnvRefused(`${where} may not set ${k}: hookEnv sets it last (isolation, SG2/SG3)`);
  }
}

function isExecutable(p: string): boolean {
  try { const st = statSync(p); return st.isFile() && (st.mode & 0o111) !== 0; } catch { return false; }
}

export function hookEnv(i: HookEnvInput): Record<string, string> {
  refuseReserved('surface profile', i.profile);
  refuseReserved('extra', i.extra);
  if (!i.scratchHome) throw new HookEnvRefused('hookEnv: no scratch HOME');
  if (!i.binDir) throw new HookEnvRefused('hookEnv: no bin folder');
  for (const exe of ['claude', 'npm']) {
    if (!isExecutable(join(i.binDir, exe))) throw new HookEnvRefused(`hookEnv: ${join(i.binDir, exe)} is missing or not executable (installBin first)`);
  }
  const cleaned = cleanEnv({}, i.base ?? process.env);
  for (const k of Object.keys(cleaned)) if (/^(CODEX_|ANTIGRAVITY_)/.test(k)) delete cleaned[k];
  const nodeDir = i.nodeDir ?? dirname(process.execPath);
  const env: Record<string, string> = {
    ...cleaned,
    NODE_OPTIONS: `--import=${pathToFileURL(CLOCK).href}`,
    DREAMCONTEXT_RECALL_TIMING: '1',
    ...(i.at ? { MEMORY_EVAL_AT: i.at } : {}),
    ...(i.profile ?? {}),
    ...(i.extra ?? {}),
  };
  if (!i.at) delete env.MEMORY_EVAL_AT;
  env.HOME = i.scratchHome;
  env.PATH = [i.binDir, nodeDir, ...SYSTEM_PATH].filter((p, n, a) => p && a.indexOf(p) === n).join(':');
  Object.assign(env, ISOLATION_SWITCHES);
  return env;
}

// ─── the bin folder ─────────────────────────────────────────────────────────

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export interface InstalledBin { claude: string; npm: string; npmLog: string; claudeLog: string }

/**
 * Writes `claude` and `npm` into binDir as extensionless executables (PATH lookup finds only a file
 * named exactly that). `claude`: `node <script> "$@"` for the given shim or stub; without one, a
 * refusing `claude`. `npm`: records its argv and fails.
 */
export function installBin(binDir: string, o: { claude?: string; npmRecorder: true; node?: string }): InstalledBin {
  mkdir0700(binDir);
  const node = o.node ?? process.execPath;
  const claude = join(binDir, 'claude');
  const npm = join(binDir, 'npm');
  const npmLog = join(binDir, 'npm-calls.log');
  const claudeLog = join(binDir, 'claude-refused.log');
  if (o.claude !== undefined && !existsSync(o.claude)) throw new HookEnvRefused(`installBin: ${o.claude} does not exist`);
  writeFileSync(claude, o.claude !== undefined
    ? `#!/bin/sh\nexec ${shq(node)} ${shq(o.claude)} "$@"\n`
    : `#!/bin/sh\nprintf '%s\\n' "claude refused: no shim installed" >> ${shq(claudeLog)}\necho "claude: no shim installed in this bin folder (memory bench)" >&2\nexit 1\n`);
  writeFileSync(npm, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${shq(npmLog)}\necho "npm: disabled in a memory bench replay" >&2\nexit 1\n`);
  chmodSync(claude, 0o755);
  chmodSync(npm, 0o755);
  return { claude, npm, npmLog, claudeLog };
}

/** Every call the recording `npm` saw, one argv line each. */
export function npmCalls(binDir: string): string[] {
  try { return readFileSync(join(binDir, 'npm-calls.log'), 'utf-8').split('\n').filter(Boolean); } catch { return []; }
}
