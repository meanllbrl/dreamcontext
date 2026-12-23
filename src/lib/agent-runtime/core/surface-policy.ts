/**
 * The surface policy (plan gemini-esitlik D18, C7): what one launch may do, computed from the
 * argv the same launch has on Claude, so no adapter restates a surface's limits by hand.
 *
 * Two sources:
 *  - `SHORT_READ_POLICY` (contract.ts, the owner's pick, never derived) for the four short
 *    read-only surfaces and an unset or malformed value;
 *  - `policyOf(claudeSurfaceArgv(spec), runKindOf(spec.surface, spec), spec.surface)` for every
 *    other surface: Table A's baseline for the permission mode, the allow rules widening it,
 *    `--tools` narrowing it, the deny rules applied last and hard.
 *
 * Any argv token outside the vocabulary below makes the policy `SHORT_READ_POLICY` at runtime
 * (`vocabularyMisses` names it; the parity test fails on it).
 *
 * This file imports no feature module (the gate hook loads it on every tool call): `policyForSpec`,
 * which needs the Claude builders, lives in `core/policy-for-spec.ts`.
 *
 * Also here, the one source of Gemini's read set (`isGeminiRead`, S6/S9) and of the code-running
 * config paths no auto-allowed edit may touch (`CODE_CONFIG`).
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { FIND_RUNS_OR_WRITES, READ_DC, READ_PROGRAMS, SYSTEM_BIN, isSedPrint, plainCommands } from '../../t3-bridge/headless-envelope.js';
import { linkedWritableRoots, ownWorktrees } from '../../t3-bridge/roots.js';
import {
  SHORT_READ_POLICY, type DeniedKind, type ReadDeny, type RunKind, type SurfacePolicy, type SurfaceSpec,
} from '../contract.js';

// ─── Table A: one baseline per permission mode (C7) ─────────────────────────────

type Row = {
  readonly read: SurfacePolicy['read'];
  readonly write: SurfacePolicy['write']['scope'];
  readonly shell: SurfacePolicy['shell']['base'];
  readonly network: boolean;
  readonly mcp: boolean;
  readonly subagents: boolean;
  /** `unlisted` as interactive / supervised / headless. */
  readonly unlisted: readonly [SurfacePolicy['unlisted'], SurfacePolicy['unlisted'], SurfacePolicy['unlisted']];
};

/** C7 Table A, verbatim. `reads` = `isGeminiRead`; `roots` = D10's roots. */
export const TABLE_A: Readonly<Record<'bypassPermissions' | 'auto' | 'acceptEdits' | 'default' | 'dontAsk' | 'plan', Row>> = {
  bypassPermissions: { read: 'anywhere', write: 'any', shell: 'all', network: true, mcp: true, subagents: true, unlisted: ['allow', 'allow', 'allow'] },
  auto: { read: 'anywhere', write: 'roots', shell: 'reads', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
  acceptEdits: { read: 'cwd', write: 'roots', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
  default: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
  dontAsk: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['deny', 'deny', 'deny'] },
  plan: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['deny', 'deny', 'deny'] },
};

const RUN_INDEX: Record<RunKind, 0 | 1 | 2> = { interactive: 0, supervised: 1, headless: 2 };

/** `SHORT_READ_POLICY`, a fresh copy, under `surface` when one is given. */
export const shortPolicy = (surface?: string): SurfacePolicy => clonePolicy(surface ? { ...SHORT_READ_POLICY, surface } : SHORT_READ_POLICY);

function clonePolicy(p: SurfacePolicy): SurfacePolicy {
  return {
    ...p,
    readDeny: p.readDeny ? { homeDirs: [...p.readDeny.homeDirs], homeFiles: [...p.readDeny.homeFiles], anywhere: [...p.readDeny.anywhere] } : null,
    write: { scope: p.write.scope, allow: [...p.write.allow] },
    extraRoots: [...p.extraRoots],
    shell: { base: p.shell.base, allow: [...p.shell.allow] },
    denied: [...p.denied],
  };
}

/** The mode's Table A row as a policy; none or an unknown mode = `SHORT_READ_POLICY`. */
export function baselineOf(mode: string | null | undefined, run: RunKind, surface = ''): SurfacePolicy {
  const row = mode && Object.prototype.hasOwnProperty.call(TABLE_A, mode) ? TABLE_A[mode as keyof typeof TABLE_A] : null;
  if (!row) return shortPolicy(surface || undefined);
  return {
    surface, run, read: row.read, readDeny: null,
    write: { scope: row.write, allow: [] }, extraRoots: [],
    shell: { base: row.shell, allow: [] },
    network: row.network, mcp: row.mcp, subagents: row.subagents,
    denied: [], unlisted: row.unlisted[RUN_INDEX[run]],
  };
}

// ─── Run kinds (the core surface table) ─────────────────────────────────────────

/** Surfaces an owner sits in. The board agent's conversation form (card chat) is one too. */
export const INTERACTIVE_SURFACES: readonly string[] = ['chat', 'super', 'card-chat'];
export const SUPERVISED_SURFACES: readonly string[] = ['super-child'];

/** Never from a caller: the table decides (D18). Everything not listed is headless. */
export function runKindOf(surface: string, spec?: SurfaceSpec): RunKind {
  if (spec?.superChild === true || SUPERVISED_SURFACES.includes(surface)) return 'supervised';
  if (INTERACTIVE_SURFACES.includes(surface)) return 'interactive';
  if (surface === 'board-agent' && spec?.boardForm === 'conversation') return 'interactive';
  return 'headless';
}

// ─── The argv vocabulary (D18) ───────────────────────────────────────────────────

/** Flags that carry no permission and take one value, which is consumed. */
const VALUE_FLAGS = new Set([
  '--input-format', '--output-format', '--permission-prompt-tool', '--model', '--effort', '--resume', '--session-id',
  '--agents', '--append-system-prompt', '--append-system-prompt-file', '--setting-sources',
]);
/** Flags that carry no permission and take no value. */
const BARE_FLAGS = new Set(['--verbose', '--include-partial-messages', '--fork-session', '--strict-mcp-config', '--no-session-persistence']);
/** Variadic flags that carry no permission: every value up to the next flag is consumed. */
const VARIADIC_FLAGS = new Set(['--mcp-config']);

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch']);
const NOOP_ALLOW = new Set(['TodoWrite', 'ToolSearch', 'BashOutput', 'TaskOutput']);
const SUBAGENT_TOOLS = new Set(['Agent', 'Task', 'Workflow']);
/** Denials that take nothing the policy grants: Claude's plan mode, and the three tools a Super's
 *  delegated child goes without (plan baslangic-baglami D3: listing peers, /loop wake-ups). */
const NOOP_DENY = new Set(['EnterPlanMode', 'ExitPlanMode', 'ListAgents', 'ScheduleWakeup']);
/** Denying one of these turns sub-agents off. `Workflow` alone does not: `Agent` still runs them. */
const SUBAGENT_DENY = new Set(['Agent', 'Task']);
const DENIED_ORDER: readonly DeniedKind[] = ['write', 'shell', 'network', 'mcp', 'subagents'];

/**
 * One `--allowedTools` / `--disallowedTools` value cut into rules, at commas and whitespace
 * outside parentheses: the three shapes the launch sites use (one space-joined value,
 * `BUILDER_ALLOWED_TOOLS`; one comma-joined value, `TASK_DOER_ALLOWED`; separate words, each a
 * rule that holds spaces inside its parentheses, `boardScopeArgs`).
 */
export function splitRules(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur) out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

interface Parsed {
  mode: string | null;
  allow: string[];
  deny: string[];
  tools: string[] | null;
  addDirs: string[];
  misses: string[];
}

function parseArgv(argv: readonly string[]): Parsed {
  const p: Parsed = { mode: null, allow: [], deny: [], tools: null, addDirs: [], misses: [] };
  const isFlag = (t: string | undefined): boolean => typeof t === 'string' && t.startsWith('--');
  const takeVariadic = (i: number): [string[], number] => {
    const vals: string[] = [];
    let j = i + 1;
    while (j < argv.length && !isFlag(argv[j])) { vals.push(argv[j]!); j += 1; }
    return [vals, j - 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i]!;
    if (t === '-p' || t === '--print') {
      // The prompt after `-p` is a value, never a token (a stream-json run has none).
      if (i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) i += 1;
      continue;
    }
    if (t === '--permission-mode') {
      if (i + 1 >= argv.length) { p.misses.push(t); continue; }
      p.mode = argv[i + 1]!; i += 1; continue;
    }
    if (t === '--allowedTools' || t === '--allowed-tools' || t === '--disallowedTools' || t === '--disallowed-tools') {
      const [vals, end] = takeVariadic(i);
      if (!vals.length) p.misses.push(t);
      const rules = vals.flatMap(splitRules);
      (t.startsWith('--allowed') ? p.allow : p.deny).push(...rules);
      i = end; continue;
    }
    if (t === '--tools') {
      if (i + 1 >= argv.length) { p.misses.push(t); continue; }
      p.tools = splitRules(argv[i + 1]!); i += 1; continue;
    }
    if (t === '--add-dir') {
      const [vals, end] = takeVariadic(i);
      if (!vals.length) p.misses.push(t);
      p.addDirs.push(...vals);
      i = end; continue;
    }
    if (VALUE_FLAGS.has(t)) {
      if (i + 1 >= argv.length) { p.misses.push(t); continue; }
      i += 1; continue;
    }
    if (BARE_FLAGS.has(t)) continue;
    if (VARIADIC_FLAGS.has(t)) { i = takeVariadic(i)[1]; continue; }
    p.misses.push(t);
  }
  return p;
}

const BASH_PREFIX = /^Bash\((.+):\*\)$/;
const ABS_WRITE = /^(?:Write|Edit)\(\/(\/.+)\)$/;
const READ_RULE = /^Read\((.+)\)$/;
const GLOB_CHARS = /[*?[\]{}]/;

function denyReadInto(d: ReadDeny, value: string): void {
  const abs = value.startsWith('//') ? value.slice(1) : value;
  const push = (list: string[], v: string): void => { if (!list.includes(v)) list.push(v); };
  if (!abs.startsWith('/')) { push(d.anywhere, abs); return; }
  // A root-anchored `**/x` (light-run.ts) is the same pattern as a bare `**/x` (board-scope.ts).
  if (abs.startsWith('/**/')) { push(d.anywhere, abs.slice(1)); return; }
  if (abs.endsWith('/**') && !GLOB_CHARS.test(abs.slice(0, -3))) { push(d.homeDirs, abs.slice(0, -3)); return; }
  if (!GLOB_CHARS.test(abs)) { push(d.homeFiles, abs); return; }
  push(d.anywhere, abs);
}

/** Which rules or flags of `argv` are outside D18's vocabulary (each one = `SHORT_READ_POLICY`). */
export function vocabularyMisses(argv: readonly string[]): string[] {
  const p = parseArgv(argv);
  const misses = [...p.misses];
  for (const r of p.allow) {
    if (READ_TOOLS.has(r) || WRITE_TOOLS.has(r) || NETWORK_TOOLS.has(r) || NOOP_ALLOW.has(r) || r === 'Bash') continue;
    if (BASH_PREFIX.test(r) || ABS_WRITE.test(r)) continue;
    misses.push(`--allowedTools ${r}`);
  }
  for (const r of p.deny) {
    if (NETWORK_TOOLS.has(r) || WRITE_TOOLS.has(r) || SUBAGENT_TOOLS.has(r) || NOOP_DENY.has(r) || r === 'Bash') continue;
    if (/^mcp__/.test(r) || READ_RULE.test(r)) continue;
    misses.push(`--disallowedTools ${r}`);
  }
  for (const d of p.addDirs) if (!isAbsolute(d)) misses.push(`--add-dir ${d}`);
  if (p.tools) for (const r of p.tools) if (!(READ_TOOLS.has(r) || WRITE_TOOLS.has(r) || NETWORK_TOOLS.has(r) || NOOP_ALLOW.has(r) || SUBAGENT_TOOLS.has(r) || r === 'Bash')) misses.push(`--tools ${r}`);
  return misses;
}

/**
 * D18's derivation: baseline (Table A), allow rules widen, `--tools` keeps only what it lists,
 * deny rules apply last and hard. Any token outside the vocabulary, or no known permission mode,
 * gives `SHORT_READ_POLICY`.
 */
export function policyOf(argv: readonly string[], run: RunKind, surface: string): SurfacePolicy {
  if (vocabularyMisses(argv).length) return shortPolicy(surface);
  const p = parseArgv(argv);
  const pol = baselineOf(p.mode, run, surface);
  if (!p.mode || !Object.prototype.hasOwnProperty.call(TABLE_A, p.mode)) return pol;
  const addUnique = (list: string[], v: string): void => { if (!list.includes(v)) list.push(v); };

  // 2. Allow rules widen.
  for (const r of p.allow) {
    if (READ_TOOLS.has(r)) pol.read = 'anywhere';
    else if (WRITE_TOOLS.has(r)) { if (pol.write.scope === 'none') pol.write.scope = 'roots'; }
    else if (r === 'Bash') pol.shell.base = 'all';
    else if (NETWORK_TOOLS.has(r)) pol.network = true;
    else if (BASH_PREFIX.test(r)) addUnique(pol.shell.allow, BASH_PREFIX.exec(r)![1]!);
    else if (ABS_WRITE.test(r)) addUnique(pol.write.allow, ABS_WRITE.exec(r)![1]!);
  }
  for (const d of p.addDirs) addUnique(pol.extraRoots, d);

  // `--tools` keeps only the listed tools: what it does not grant takes its narrowest value.
  if (p.tools) {
    const has = (set: ReadonlySet<string>): boolean => p.tools!.some((t) => set.has(t));
    if (!has(READ_TOOLS)) pol.read = 'cwd';
    if (!has(WRITE_TOOLS)) pol.write = { scope: 'none', allow: [] };
    if (!p.tools.includes('Bash')) pol.shell = { base: 'none', allow: [] };
    if (!has(NETWORK_TOOLS)) pol.network = false;
    pol.mcp = false;
    if (!has(SUBAGENT_TOOLS)) pol.subagents = false;
    pol.unlisted = 'deny';
  }

  // 3. Deny rules, hard and last.
  const denied = new Set<DeniedKind>();
  for (const r of p.deny) {
    if (NETWORK_TOOLS.has(r)) { denied.add('network'); pol.network = false; }
    else if (/^mcp__/.test(r)) { denied.add('mcp'); pol.mcp = false; }
    else if (r === 'Bash') { denied.add('shell'); pol.shell = { base: 'none', allow: [] }; }
    else if (WRITE_TOOLS.has(r)) { denied.add('write'); pol.write = { scope: 'none', allow: [] }; }
    else if (SUBAGENT_DENY.has(r)) { denied.add('subagents'); pol.subagents = false; }
    else if (READ_RULE.test(r)) {
      pol.readDeny ??= { homeDirs: [], homeFiles: [], anywhere: [] };
      denyReadInto(pol.readDeny, READ_RULE.exec(r)![1]!);
    }
  }
  pol.denied = DENIED_ORDER.filter((k) => denied.has(k));
  return pol;
}

// ─── Code-running config (S9) ────────────────────────────────────────────────────

/**
 * Paths whose content runs code on the owner's own later act, never admitted by `roots` or
 * `write.allow`: any `.git` segment (a repo's config, hooks, a worktree's `.git` file), git's
 * attribute and module files, and the Gemini agent's own project config folder. That folder's
 * name is not yet pinned from a real turn: `.agent` and `.antigravity` stand in until W2 pins it
 * in `antigravity-gate.test.ts`.
 */
export const CODE_CONFIG = Object.freeze({
  segments: ['.git', '.agent', '.antigravity'] as readonly string[],
  names: ['.gitattributes', '.gitmodules'] as readonly string[],
});

export function isCodeConfigPath(p: string): boolean {
  if (typeof p !== 'string' || !p) return false;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.some((s) => CODE_CONFIG.segments.includes(s) || CODE_CONFIG.names.includes(s));
}

// ─── Gemini's read set (D18 R1-R3, S6) ───────────────────────────────────────────

/**
 * The commands a Gemini `reads` policy admits, pinned literally by the test: a program joins
 * only through a reviewed change that states it reads no config file that runs code.
 *
 * `dreamcontext` verbs: `READ_DC` of headless-envelope.ts, minus `agents list|show`.
 * W1 confirm step (Build notes, round 8), checked on this build base:
 *  - `memory recall` posts to the running server (`memory.ts` `/api/recall/prompt`) and else
 *    searches locally (BM25 / a warm hybrid index); it starts no `claude` and no `callDir()`.
 *  - The prompt hook's recall judge is off on Antigravity (`hook.ts`), so no judge child starts
 *    from the agent's env (whose TMPDIR is the bridge's private temp, inside the roots).
 *  - `agents list|show` run `git config user.email` and `git log -1` through `git-sync/git.ts`
 *    `run()` when an agent change is pending, with no safe-config arguments, in the folder the
 *    vault resolves from the agent's `Cwd`: a planted `_dream_context/` there could steer git at
 *    a planted repository. So they are dropped from Gemini's set (Codex keeps `READ_DC` as is, D7).
 *  - The other verbs read brain files and print; none starts a child process.
 * `history` and `t3-run` are on no read list.
 */
export const READ_SET = Object.freeze({
  programs: Object.freeze(['cat', 'diff', 'echo', 'find', 'grep', 'head', 'ls', 'printf', 'pwd', 'stat', 'tail', 'true', 'wc']) as readonly string[],
  sed: 'sed -n <a>[,<b>]p',
  dreamcontext: Object.freeze([
    'memory recall', 'knowledge index|show|list|read', 'tasks list|show|get', 'features list|show', 'bookmark list',
    'changelog list', 'insight(s) list|show', 'lab list|show', 'theses list', 'peer list', 'super read|jobs|status',
    '--version', '--help',
  ]) as readonly string[],
});

/** `READ_DC` verbs Gemini does not take (see `READ_SET`). */
const GEMINI_DC_DROPPED = /^agents\b/;

/**
 * The one more `dreamcontext` read Gemini takes, exactly this shape: a Gemini sub-agent's first
 * step, its type's SubagentStart briefing (D13, `roles.ts`). Pinned by its own test until the
 * `READ_SET` pin is next edited. Checked on this build base (W2 fix round): the command reads no
 * stdin, `enterHookProject` only `chdir`s to the env's `CLAUDE_PROJECT_DIR` (an env the agent's
 * shell cannot set for its parent: a `VAR=` prefix is never a read), `generateSubagentBriefing`
 * and `deliverForTurn` read brain files and print, and nothing on the path imports
 * `child_process` or calls the recall judge (`snapshot.ts`, `rules-delivery.ts`, `hook-delivery.ts`
 * import none; `version-check.ts` is read through its cache only). It writes nothing.
 */
export const GEMINI_BRIEFING_READ = Object.freeze({ verb: 'hook subagent-start --agent-type <role>', role: /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/ });
const isBriefingRead = (rest: readonly string[]): boolean =>
  rest.length === 4 && rest[0] === 'hook' && rest[1] === 'subagent-start' && rest[2] === '--agent-type' && GEMINI_BRIEFING_READ.role.test(rest[3]!);

function geminiReadsOnly(words: readonly string[]): boolean {
  const first = words[0]!;
  // `X=/bin/cat rm -rf ~`: a first word with `=` is an assignment, never a program.
  if (first.includes('=')) return false;
  const sys = first.match(SYSTEM_BIN);
  if (first.includes('/') && !sys) return false;
  const prog = sys ? sys[1]! : first;
  // R1: git is never a read on Gemini, by name or by its system path.
  if (prog === 'git') return false;
  if (READ_SET.programs.includes(prog) && READ_PROGRAMS.has(prog)) return !(prog === 'find' && words.some((w) => FIND_RUNS_OR_WRITES.test(w)));
  if (prog === 'sed') return isSedPrint(words);
  if (prog === 'dreamcontext') {
    if (isBriefingRead(words.slice(1))) return true;
    const rest = words.slice(1).join(' ');
    return READ_DC.test(rest) && !GEMINI_DC_DROPPED.test(rest);
  }
  return false;
}

/** The real path of `p`, or of its nearest existing ancestor with the rest joined on. */
function nearestReal(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try { return join(realpathSync.native(cur), ...rest.reverse()); } catch { /* go up */ }
    const parent = dirname(cur);
    if (parent === cur) return resolve(p);
    rest.push(basename(cur));
    cur = parent;
  }
}

const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** R2: every `PATH` folder absolute, non-empty, and outside every place an agent may write. */
function pathIsSafe(path: string | undefined, places: readonly string[]): boolean {
  if (typeof path !== 'string' || !path) return false;
  for (const entry of path.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) return false;
    const forms = [resolve(entry), nearestReal(entry)];
    if (places.some((place) => forms.some((f) => within(f, place)))) return false;
  }
  return true;
}

/**
 * True when `command` is a read on Gemini (D18): every command of the chain (`plainCommands`, at
 * most 8) is in `READ_SET`; never `git` (R1); nothing at all when a `PATH` folder is unset,
 * relative, empty or inside `places` (R2: absolute, realpath'd, from `agentPlaces`).
 */
export function isGeminiRead(command: string, env: NodeJS.ProcessEnv, places: readonly string[]): boolean {
  if (typeof command !== 'string') return false;
  const c = command.trim();
  if (!c) return false;
  if (!pathIsSafe(env.PATH, places)) return false;
  const commands = plainCommands(c);
  return !!commands && commands.length > 0 && commands.length <= 8 && commands.every(geminiReadsOnly);
}

// ─── Which paths a call touches (P3, class gate-judges-a-path-other-than-the-one-the-tool-reads) ─

/** Keys whose value is content, never a place: skipped by {@link pathValuesOf}. */
export const CONTENT_KEYS: readonly string[] = Object.freeze([
  'CodeContent', 'ReplacementContent', 'ReplacementChunks', 'Content', 'Query', 'Instruction', 'Description', 'CommandLine',
]);

/** A value spelled like a path: absolute (`/…`, `C:\…`), `~`, `./`, `../`, or a `file://` URI. */
const PATH_LIKE = /^(?:\/|[a-z]:[\\/]|~(?:\/|$)|\.\.?(?:\/|$)|file:\/\/)/i;

/** `file:///a%20b` → `/a b`; anything unreadable as a URI is kept as written (and judged so). */
function decodeFileUri(v: string): string {
  if (!/^file:\/\//i.test(v)) return v;
  try {
    const u = new URL(v);
    return u.host && u.host !== 'localhost' ? v : decodeURIComponent(u.pathname);
  } catch { return v; }
}

/**
 * Every string value, and every string inside an array value, under ANY key at any depth (up to
 * 8 levels), that looks like a path, `file://` URIs decoded. The content keys
 * ({@link CONTENT_KEYS}) are skipped. Order kept, duplicates dropped. A caller judges a call on
 * EVERY value this returns, never on the first key it happens to know.
 */
export function pathValuesOf(args: unknown): string[] {
  const out: string[] = [];
  const add = (v: string): void => { const d = decodeFileUri(v.trim()); if (d && !out.includes(d)) out.push(d); };
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || v === undefined) return;
    if (typeof v === 'string') { if (PATH_LIKE.test(v.trim())) add(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!CONTENT_KEYS.includes(k)) walk(x, depth + 1);
    }
  };
  walk(args, 0);
  return out;
}

/**
 * S6, the run folder of a command a `shell.allow` prefix admits (end review r1, class
 * gemini-command-cwd-escapes-scope). A prefix rule is judged on the command's words, but the CLI
 * it starts finds its vault from the folder it runs in, so the folder is judged too: the command is
 * admitted only when its run folder, by its real path, is the session's working folder or inside
 * one of the policy's roots (each compared by its real path as well). A missing or empty run folder
 * is the working folder; a relative one is resolved against it; any other value is never in scope.
 * The caller sends an out-of-scope command to `unlisted`, exactly as an unlisted command.
 * One rule for the bridge's answerer (`geminiBridgeVerdict`), the gate hook (`verdictOf`) and the
 * headless read-only answerer (`readOnlyAllows`).
 */
export function runFolderInScope(runAt: unknown, workspace: string, roots: readonly string[]): boolean {
  if (runAt !== undefined && runAt !== null && typeof runAt !== 'string') return false;
  if (typeof workspace !== 'string' || !isAbsolute(workspace)) return false;
  const spelled = typeof runAt === 'string' ? runAt.trim() : '';
  const at = nearestReal(spelled ? resolve(workspace, spelled) : workspace);
  return [workspace, ...roots]
    .filter((r): r is string => typeof r === 'string' && isAbsolute(r))
    .some((r) => within(at, nearestReal(r)));
}

/** The keys a command call may name its run folder by (the bridge wire's `cwd`, the agent's own `Cwd`). */
export const RUN_FOLDER_KEYS: readonly string[] = Object.freeze(['cwd', 'Cwd']);

/**
 * {@link runFolderInScope} over EVERY run-folder field a call carries (end review r2): each of
 * {@link RUN_FOLDER_KEYS} present in `input`, whatever its type, must be in scope, so a harmless
 * `cwd` cannot cover a `Cwd` that names another project. A call with none runs in the workspace.
 */
export function callRunFoldersInScope(input: unknown, workspace: string, roots: readonly string[]): boolean {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const named = RUN_FOLDER_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(rec, k));
  if (!named.length) return runFolderInScope(undefined, workspace, roots);
  return named.every((k) => runFolderInScope(rec[k], workspace, roots));
}

/**
 * A `write.allow` glob in the forms a REAL target path is matched against: as written, and with its
 * literal folder (the part before the first glob character) resolved to its real path. An edit is
 * judged by where it really lands (end review r1: a link under an allowed folder that points
 * outside admits nothing), while an allowed folder spelled through a link (`/tmp` is `/private/tmp`
 * on macOS) still names itself.
 */
export function writeAllowForms(glob: string): string[] {
  if (typeof glob !== 'string' || !isAbsolute(glob)) return [];
  const cut = glob.search(/[*?[\]{}]/);
  const head = cut < 0 ? glob : glob.slice(0, cut);
  const folder = cut < 0 ? glob : head.endsWith('/') || head.endsWith('\\') ? head.slice(0, -1) || '/' : dirname(head);
  const realFolder = nearestReal(folder);
  const real = realFolder === folder ? glob : realFolder + glob.slice(folder.length);
  return real === glob ? [glob] : [glob, real];
}

/** Entries the tree check looks at, and how long it may take (well inside the gate hook's 15 s). */
export const TREE_CHECK_MAX_ENTRIES = 20_000;
export const TREE_CHECK_MAX_MS = 3_000;
/** Folders the tree check does not descend into; the check itself is never dropped. */
const TREE_SKIP: ReadonlySet<string> = new Set(['node_modules', '.git']);

/** A Claude-style glob as a regex over a path (`**` any depth, `*` and `?` inside one segment). */
function globRe(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') { out += '.*'; i += 1; if (glob[i + 1] === '/') i += 1; continue; }
    if (ch === '*') { out += '[^/]*'; continue; }
    if (ch === '?') { out += '[^/]'; continue; }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** One path against the `anywhere` patterns: `**` + `/x` by its name, anything else by its whole path. */
export function anywhereDenied(path: string, patterns: readonly string[]): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  return patterns.some((g) => (g.startsWith('**/') && !g.slice(3).includes('/') ? globRe(g.slice(3)).test(name) : globRe(g).test(path)));
}

/** Is a read of `p` refused by the read denies? Its spelling and its real place are both judged. */
export function readDeniedPath(p: string, deny: ReadDeny | null): boolean {
  if (!deny) return false;
  const forms = [resolve(p), nearestReal(p)];
  if (deny.homeDirs.some((d) => forms.some((f) => within(f, resolve(d)) || within(f, nearestReal(d))))) return true;
  if (deny.homeFiles.some((h) => forms.some((f) => f === resolve(h) || f === nearestReal(h)))) return true;
  return forms.some((f) => anywhereDenied(f, deny.anywhere));
}

/**
 * The one bounded tree check for a search or a recursive listing under read denies (S9): `denied`
 * when the root itself is denied, when a denied folder or file lies at or under it, when the tree
 * holds a name an `anywhere` pattern matches, or a link into a denied place; `too-big` past the
 * bound (the caller refuses: "search a narrower folder"); else `clean`. `node_modules` and `.git`
 * are not descended into. `~` in `root` is `home`.
 */
export function treeHoldsDenied(
  root: string,
  deny: ReadDeny,
  o: { home?: string; maxEntries?: number; maxMs?: number; now?: () => number } = {},
): 'clean' | 'denied' | 'too-big' {
  const home = o.home ?? process.env.HOME ?? '';
  const start = root === '~' ? home : root.startsWith('~/') ? join(home, root.slice(2)) : root;
  const rootSpelled = resolve(start);
  const rootReal = nearestReal(start);
  if (readDeniedPath(start, deny)) return 'denied';
  for (const d of [...deny.homeDirs, ...deny.homeFiles]) {
    if ([resolve(d), nearestReal(d)].some((x) => within(x, rootReal) || within(x, rootSpelled))) return 'denied';
  }
  const max = o.maxEntries ?? TREE_CHECK_MAX_ENTRIES;
  const now = o.now ?? Date.now;
  const until = now() + (o.maxMs ?? TREE_CHECK_MAX_MS);
  let seen = 0;
  const stack = [rootReal];
  while (stack.length) {
    const dir = stack.pop()!;
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (++seen > max || now() > until) return 'too-big';
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) { if (readDeniedPath(p, deny)) return 'denied'; continue; }
      if (anywhereDenied(p, deny.anywhere)) return 'denied';
      if (st.isDirectory() && !TREE_SKIP.has(n)) stack.push(p);
    }
  }
  return 'clean';
}

/** The folder a `write.allow` glob writes under (`/out/**` → `/out`). */
function globRoot(glob: string): string {
  const cut = glob.search(GLOB_CHARS);
  const head = cut < 0 ? glob : glob.slice(0, cut);
  return cut < 0 ? head : head.endsWith('/') || head.endsWith('\\') ? head.slice(0, -1) || sep : dirname(head);
}

/**
 * Every place an agent session may write, for R2 (absolute, realpath'd, deduplicated): the
 * project, its linked repos and their worktrees, its own worktrees, the policy's `extraRoots` and
 * `write.allow` folders, the bridge's temp folders (`tmp`, default the OS temp folders) and the
 * agent's `TMPDIR`.
 */
export function agentPlaces(o: { projectRoot: string; policy: SurfacePolicy; env: NodeJS.ProcessEnv; tmp?: string[] }): string[] {
  const out: string[] = [];
  const add = (p: string | null | undefined): void => {
    if (!p || !isAbsolute(p)) return;
    const real = nearestReal(p);
    if (!out.includes(real)) out.push(real);
  };
  add(o.projectRoot);
  try { for (const r of linkedWritableRoots(o.projectRoot)) add(r); } catch { /* the project alone */ }
  try { for (const r of ownWorktrees(o.projectRoot)) add(r); } catch { /* none */ }
  for (const r of o.policy.extraRoots) add(r);
  for (const g of o.policy.write.allow) add(globRoot(g));
  for (const t of o.tmp ?? [tmpdir(), '/tmp', '/private/tmp', '/var/tmp']) add(t);
  add(o.env.TMPDIR);
  return out;
}

// ─── The env value (C5) ──────────────────────────────────────────────────────────

const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isAbsArr = (v: unknown): v is string[] => isStrArr(v) && v.every((x) => isAbsolute(x));
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** `DREAMCONTEXT_SURFACE` read back with its schema checked, or null when it is missing or malformed. */
function readSurfacePolicy(raw: string | undefined | null): SurfacePolicy | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let v: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    v = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const write = v.write as Record<string, unknown> | null | undefined;
  const shell = v.shell as Record<string, unknown> | null | undefined;
  const rd = v.readDeny as Record<string, unknown> | null | undefined;
  const ok = typeof v.surface === 'string' && v.surface.length > 0 && v.surface.length <= 64
    && oneOf(v.run, ['interactive', 'supervised', 'headless'] as const)
    && oneOf(v.read, ['anywhere', 'cwd'] as const)
    && (rd === null || (!!rd && typeof rd === 'object' && isAbsArr(rd.homeDirs) && isAbsArr(rd.homeFiles) && isStrArr(rd.anywhere)))
    && !!write && typeof write === 'object' && oneOf(write.scope, ['none', 'roots', 'any'] as const) && isAbsArr(write.allow)
    && isAbsArr(v.extraRoots)
    && !!shell && typeof shell === 'object' && oneOf(shell.base, ['none', 'reads', 'all'] as const) && isStrArr(shell.allow)
    && typeof v.network === 'boolean' && typeof v.mcp === 'boolean' && typeof v.subagents === 'boolean'
    && Array.isArray(v.denied) && v.denied.every((d) => oneOf(d, DENIED_ORDER))
    && oneOf(v.unlisted, ['deny', 'ask', 'allow'] as const);
  if (!ok) return null;
  // A headless run never keeps `ask` (D18).
  const unlisted = v.run === 'headless' && v.unlisted === 'ask' ? 'deny' : v.unlisted as SurfacePolicy['unlisted'];
  return clonePolicy({
    surface: v.surface as string, run: v.run as RunKind, read: v.read as SurfacePolicy['read'],
    readDeny: rd ? { homeDirs: rd.homeDirs as string[], homeFiles: rd.homeFiles as string[], anywhere: rd.anywhere as string[] } : null,
    write: { scope: write!.scope as SurfacePolicy['write']['scope'], allow: write!.allow as string[] },
    extraRoots: v.extraRoots as string[],
    shell: { base: shell!.base as SurfacePolicy['shell']['base'], allow: shell!.allow as string[] },
    network: v.network as boolean, mcp: v.mcp as boolean, subagents: v.subagents as boolean,
    denied: v.denied as DeniedKind[], unlisted,
  });
}

/** `DREAMCONTEXT_SURFACE` read back: the schema checked, every failure `SHORT_READ_POLICY`. */
export function parseSurfacePolicy(raw: string | undefined | null): SurfacePolicy {
  return readSurfacePolicy(raw) ?? shortPolicy();
}

/** Does `raw` read back as a policy (not the short policy a failure falls to)? The Codex gate refuses harder without one (S-C4). */
export function surfacePolicyReadable(raw: string | undefined | null): boolean {
  return readSurfacePolicy(raw) !== null;
}
