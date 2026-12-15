/**
 * One verdict for a surface policy, for every tool that runs under one (plan codex-her-yerde K2,
 * moved from the Gemini gate and the bridge's answerer, not rewritten):
 *  - {@link policyVerdict}: what a PreToolUse gate decides for one call, in D10's order. The
 *    adapter turns its own tool call into a {@link CanonicalCall} (the kind, the places it names,
 *    the command); the rule below names no tool.
 *  - {@link bridgeVerdict}: what the bridge answers when the agent asks about one call, on the
 *    wire's canonical (Claude-shaped) tool names.
 *
 * Light: the gate hook loads this on every tool call, so it imports no feature module. The
 * bridge's `t3-bridge/policy.ts` imports this module back; both sides use the other's names only
 * inside functions, so the cycle is harmless under ESM.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import nodePath, { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { plainCommands } from '../../t3-bridge/headless-envelope.js';
import { bypassNeedsOwner, geminiWriteRoots as bridgeWriteRoots, isUnderDreamcontextHome, shellAllowMatch } from '../../t3-bridge/policy.js';
import type { DeniedKind, SurfacePolicy } from '../contract.js';
import { agentPlaces, callRunFoldersInScope, isCodeConfigPath, isGeminiRead, pathValuesOf, readDeniedPath, treeHoldsDenied, writeAllowForms } from './surface-policy.js';

// ─── The gate's verdict ───────────────────────────────────────────────────────────

/** What one tool call does, as the policy reads it. `benign` acts on nothing. */
export type CallKind = 'benign' | 'read' | 'list' | 'search' | 'network' | 'subagent' | 'mcp' | 'write' | 'shell' | 'unknown';

/** Every place a call names (P3): absolute, a glob cut to its folder. */
export interface CallPlaces {
  readonly paths: string[];
  /** A string sat under one of the tool's own path keys. */
  readonly keyed: boolean;
  /** A path key held something that is not a string. */
  readonly unreadable: boolean;
}

/** One tool call in the terms the policy judges, built by the adapter from its own call. */
export interface CanonicalCall {
  readonly kind: CallKind;
  /** The agent's own tool name, for a refusal's text only. */
  readonly name: string;
  /** The call's arguments: its run folder keys (`cwd`, `Cwd`) are read for a command. */
  readonly args: Record<string, unknown>;
  /** The places a read, listing, search or write names ({@link callPlaces}); asked only where judged. */
  readonly places: () => CallPlaces;
  /** A search, or a listing of a whole tree. */
  readonly tree: boolean;
  /** A shell call's text: a whole command line, or input typed into a running command. */
  readonly command?: string | undefined;
  /** True when {@link command} is a whole command line, false when it is input to a running one. */
  readonly commandLine: boolean;
  /** A sub-agent that browses the web. */
  readonly browses: boolean;
  /** The session's working folder. */
  readonly workspace: string;
  /** Where the call runs, else the working folder. */
  readonly cwd: string;
  /** The tool's own skills folders, readable under read denies (already checked by the adapter). */
  readonly skills: readonly string[];
}

/**
 * `allow`: some field admits the call (it still passes every other gate of the hook). `deny`: a
 * hard refusal. `unlisted`: nothing admitted and nothing refused, so the policy's `unlisted`
 * decides; `reason` is the refusal when it does not allow, `toBridge` marks an edit or a command
 * (which the bridge can still answer).
 */
export type PolicyVerdict =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'unlisted'; reason: string; toBridge: boolean };

export interface PolicyVerdictEnv {
  readonly policy: SurfacePolicy;
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  /** Tests: the places an agent may write (`agentPlaces`), else computed for shell calls only. */
  readonly places?: readonly string[];
  /** Tests: the linked repos of the Super crew surfaces, else `linkedWritableRoots`. */
  readonly linkedRoots?: readonly string[];
}

export const NARROWER_SEARCH = 'Refused: this search is too wide to check against the credential denies here; search a narrower folder.';

/** The private temp folder the bridge gave the agent (`stdio.ts`, `mkdtemp(<tmp>/dc-codex-)`), never the OS temp itself. */
const PRIVATE_TMP = /^dc-codex-[A-Za-z0-9]{6}$/;

const insidePath = (child: string, parent: string): boolean => {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** `p` resolved through every link of its nearest existing ancestor, the rest joined on. */
export function realOf(p: string): string {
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

const GLOB_CHARS = /[*?[\]{}]/;

/** One path as the agent spelled it (`~`, a `file://` URI, relative to `base`), made absolute. */
export const expandAt = (p: string, base: string, home: string): string => {
  const uri = /^file:\/\//i.test(p) ? (() => { try { return decodeURIComponent(new URL(p).pathname); } catch { return p; } })() : p;
  const raw = uri === '~' ? home : uri.startsWith('~/') ? join(home, uri.slice(2)) : uri;
  return isAbsolute(raw) ? resolve(raw) : resolve(base, raw);
};

/** A glob's folder (`/a/b/**\/*.md` → `/a/b`); a plain path is itself. */
function globFolder(p: string): string {
  const cut = p.search(GLOB_CHARS);
  if (cut < 0) return p;
  const head = p.slice(0, cut);
  return head.endsWith('/') || head.endsWith('\\') ? head.slice(0, -1) || '/' : dirname(head);
}

/**
 * Every place a call reads or writes (P3): each path-like value under any key, plus each string
 * under one of `keys` (a relative one is resolved from `cwd`), each made absolute, a glob cut to
 * its folder. Order kept, duplicates dropped.
 */
export function callPlaces(args: Record<string, unknown>, keys: readonly string[], cwd: string, home: string): CallPlaces {
  const raw: string[] = [...pathValuesOf(args)];
  let keyed = false;
  let unreadable = false;
  for (const k of keys) {
    const v = args[k];
    if (v === undefined) continue;
    const list = Array.isArray(v) ? v : [v];
    for (const x of list) {
      if (typeof x === 'string' && x.trim()) { keyed = true; raw.push(x.trim()); } else unreadable = true;
    }
  }
  const paths: string[] = [];
  for (const r of raw) {
    const abs = globFolder(expandAt(r, cwd, home));
    if (!paths.includes(abs)) paths.push(abs);
  }
  return { paths, keyed, unreadable };
}

/** Words that start another program in front of the one named after them. */
const HISTORY_LEADERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'nice', 'sudo', 'timeout', 'xargs']);

/**
 * Does `command` run `dreamcontext history` (S3: refused on every policy with read denies)?
 * Judged on the parsed program words (`plainCommands`, quotes taken off), so `"dreamcontext"
 * history` and `/opt/bin/dreamcontext history` are caught; a line the parser cannot read is
 * judged on its raw text, any `history` word in it counting.
 */
export function runsHistory(command: string): boolean {
  if (typeof command !== 'string') return false;
  const commands = plainCommands(command.trim());
  if (!commands) return /\bdreamcontext\b/.test(command) && /\bhistory\b/.test(command);
  return commands.some((words) => {
    const w = [...words];
    while (w.length && (HISTORY_LEADERS.has(basename(w[0]!)) || /^[A-Za-z_]\w*=/.test(w[0]!) || /^-/.test(w[0]!))) w.shift();
    return w.length >= 2 && basename(w[0]!).replace(/\.(?:exe|cmd|js)$/i, '') === 'dreamcontext' && w[1] === 'history';
  });
}

/** One plain command matching an allowed prefix (S6, the answerer's `shellAllowMatch`); never `git` (R1). */
function allowedPrefix(command: string, allow: readonly string[], env: NodeJS.ProcessEnv, places: () => readonly string[]): boolean {
  if (!allow.length) return false;
  const first = plainCommands(command.trim())?.[0]?.[0] ?? '';
  if (/^git(?:\.exe)?$/i.test(first)) return false;
  return shellAllowMatch(command, allow, env, places());
}

/** The session's private temp folder from the agent's env (`TMPDIR`), only when it is the bridge's own. */
export const privateTmpOf = (env: NodeJS.ProcessEnv): string | null =>
  typeof env.TMPDIR === 'string' && PRIVATE_TMP.test(basename(env.TMPDIR.replace(/[\\/]+$/, ''))) ? env.TMPDIR : null;

/** D10's write roots, by the answerer's rule (`geminiWriteRoots` of `policy.ts`), realpath'd. */
export function policyWriteRoots(workspace: string, g: PolicyVerdictEnv): string[] {
  return bridgeWriteRoots(g.policy, {
    cwd: workspace,
    privateTmp: privateTmpOf(g.env),
    ...(g.home ? { home: g.home } : {}),
    ...(g.linkedRoots ? { linked: () => [...g.linkedRoots!] } : {}),
  }).map(realOf);
}

/** Is a write of `spelled` inside D10's roots or a `write.allow` glob, and never a code-config or `~/.dreamcontext` path? */
function writeAdmitted(spelled: string, call: CanonicalCall, g: PolicyVerdictEnv): boolean {
  const home = g.home ?? homedir();
  const abs = expandAt(spelled, call.cwd, home);
  const real = realOf(abs);
  if (isUnderDreamcontextHome(real, home) || isUnderDreamcontextHome(abs, home) || isUnderDreamcontextHome(real, realOf(home))) return false;
  // Where the edit really lands, as the roots below: a link under an allowed folder that points
  // outside it never admits the write (end review r1, path judged by its spelling).
  if (g.policy.write.allow.some((glob) => writeAllowForms(glob).some((form) => globRe(form).test(real)))) {
    // A glob names its own place; the code-config rule holds on the whole path inside it (a
    // `.git`, `.agent` or `.antigravity` segment anywhere, as the answerer's rule in policy.ts).
    return !isCodeConfigPath(real) && !isCodeConfigPath(abs);
  }
  if (g.policy.write.scope !== 'roots') return false;
  const root = policyWriteRoots(call.workspace, g).find((r) => insidePath(real, r));
  return !!root && !isCodeConfigPath(relative(root, real));
}

const MODE_THAT_ALLOWS: Record<string, string> = {
  read: 'Auto or Bypass allows it',
  shell: 'Auto allows plain reads, Bypass every command',
  write: 'Auto allows edits inside the project, Bypass every edit',
};

/**
 * What a gate decides for one call under the surface's policy, in D10's order:
 *  1. a hard deny (`readDeny`, a `denied` kind, `history` under read denies, an unknown tool under
 *     an allowlist or a non-empty `denied`) is refused;
 *  2. a call some field admits is `allow`;
 *  3. every other call is `unlisted`, which the adapter reads by its own rule.
 * Never throws: an error is a refusal.
 */
export function policyVerdict(call: CanonicalCall, g: PolicyVerdictEnv): PolicyVerdict {
  try {
    return verdictOf(call, g);
  } catch {
    return { kind: 'deny', reason: 'Refused: the gate could not judge this call under the surface\'s policy.' };
  }
}

function verdictOf(call: CanonicalCall, g: PolicyVerdictEnv): PolicyVerdict {
  const p = g.policy;
  const home = g.home ?? homedir();
  const kind = call.kind;
  const label = `this surface (${p.surface})`;
  const hard = (what: string): PolicyVerdict => ({ kind: 'deny', reason: `Refused by ${label}: ${what}.` });
  const denied = (k: DeniedKind): boolean => p.denied.includes(k);
  /** Step 3: what nothing admitted and nothing refused. `toBridge`: an edit or a command, which the bridge answers. */
  const unlisted = (what: string, area: string, toBridge: boolean): PolicyVerdict => ({
    kind: 'unlisted',
    toBridge,
    reason: p.unlisted === 'ask'
      ? `Refused by ${label}: ${what} is not allowed in this mode (${MODE_THAT_ALLOWS[area] ?? 'Bypass allows it'}). Ask the owner to switch the mode if it is needed.`
      : `Refused by ${label}: ${what} is not allowed on this run. Finish without it, and say what you could not do.`,
  });

  if (kind === 'benign') return { kind: 'allow' };

  // Reads, listings, searches: judged on EVERY place the call names (P3), never on one key.
  if (kind === 'read' || kind === 'list' || kind === 'search') {
    const scoped = !!p.readDeny || p.read === 'cwd';
    const { paths, keyed, unreadable } = call.places();
    if (unreadable) return hard('the gate could not read which path this call reads');
    if (scoped && !paths.length) return hard(kind === 'read' ? 'the gate could not find which file this call reads' : 'this call names its folder under no key the gate knows; name the folder (SearchPath or DirectoryPath)');
    if (scoped && kind !== 'read' && !keyed) return hard('this call names its folder under no key the gate knows; name the folder (SearchPath or DirectoryPath)');
    if (!scoped) return { kind: 'allow' };
    for (const target of paths) {
      // The tool's own skills folders: readable inside them, never their parents; every other
      // deny still holds on where a file really is.
      const skill = call.skills.find((k) => insidePath(resolve(target), resolve(k)));
      const deny = p.readDeny && skill
        ? { ...p.readDeny, homeDirs: p.readDeny.homeDirs.filter((d) => !insidePath(resolve(skill), resolve(d)) && !insidePath(realOf(skill), realOf(d))) }
        : p.readDeny;
      if (deny) {
        if (call.tree) {
          const t = treeHoldsDenied(target, deny, { home });
          if (t === 'too-big') return { kind: 'deny', reason: NARROWER_SEARCH };
          if (t === 'denied') return hard('this folder holds credential files this surface may not read; search a folder without them');
        } else if (readDeniedPath(target, deny)) {
          return hard('this path holds credentials this surface may not read');
        }
      }
      if (p.read === 'cwd' && !skill) {
        const real = realOf(target);
        const within = [call.workspace, ...p.extraRoots].some((r) => insidePath(real, realOf(r)));
        if (!within) return unlisted('reading outside the working folder', 'read', false);
      }
    }
    return { kind: 'allow' };
  }

  // Network, MCP, sub-agents.
  if (kind === 'network') {
    if (denied('network')) return hard('web tools are denied on this run');
    return p.network ? { kind: 'allow' } : unlisted('web access', 'network', false);
  }
  if (kind === 'mcp') {
    if (denied('mcp')) return hard('MCP tools are denied on this run');
    return p.mcp ? { kind: 'allow' } : unlisted('an MCP tool', 'mcp', false);
  }
  if (kind === 'subagent') {
    if (denied('subagents')) return hard('sub-agents are denied on this run');
    if (call.browses) {
      if (denied('network')) return hard('web tools are denied on this run');
      if (!p.network) return unlisted('web access', 'network', false);
    }
    return p.subagents ? { kind: 'allow' } : unlisted('a sub-agent', 'subagents', false);
  }

  // Writes: every place the call names must be admitted (P3), not only its first key.
  if (kind === 'write') {
    if (denied('write')) return hard('edits are denied on this run');
    const { paths, keyed, unreadable } = call.places();
    if (!keyed || unreadable || !paths.length) return hard('the gate could not find which file this call changes');
    if (p.write.scope === 'any') return { kind: 'allow' };
    return paths.every((w) => writeAdmitted(w, call, g)) ? { kind: 'allow' } : unlisted('this edit', 'write', true);
  }

  // Commands.
  if (kind === 'shell') {
    if (denied('shell')) return hard('commands are denied on this run');
    const command = call.command;
    if (command === undefined) return hard('the gate could not read this command');
    if (p.readDeny && runsHistory(command)) return hard('`dreamcontext history` is not available on a surface with credential read denies');
    let places: readonly string[] | null = g.places ?? null;
    const placesOf = (): readonly string[] => (places ??= agentPlaces({ projectRoot: call.workspace, policy: p, env: g.env }));
    if (call.commandLine) {
      if (p.shell.base === 'all') return operandsClean(command, call, p, home) ? { kind: 'allow' } : hard('this command names a path this surface may not read');
      if (p.shell.base === 'reads' && isGeminiRead(command, g.env, placesOf())) {
        return operandsClean(command, call, p, home) ? { kind: 'allow' } : hard('this command reads a path this surface may not read');
      }
      // S6: a prefix rule admits the command only where it runs inside the session's folders (the
      // CLI it starts finds its vault from its `Cwd`): any other folder follows `unlisted`.
      if (allowedPrefix(command, p.shell.allow, g.env, placesOf) && callRunFoldersInScope(call.args, call.workspace, policyWriteRoots(call.workspace, g))) return { kind: 'allow' };
    } else if (p.shell.base === 'all') {
      return { kind: 'allow' };
    }
    return unlisted('this command', 'shell', true);
  }

  // A tool nothing here knows: refused under an allowlist or a non-empty `denied` (S6, S9).
  if (p.denied.length || p.shell.allow.length || p.write.allow.length) return hard(`the tool ${call.name} is not known to the gate, and this run allows only what it lists`);
  return unlisted(`the tool ${call.name}`, 'unknown', false);
}

/**
 * Under read denies, a command's path operands are judged by the same rule as a file tool's path
 * (S9). A glob or an unparsable line there cannot be judged, so it is refused.
 */
function operandsClean(command: string, call: CanonicalCall, p: SurfacePolicy, home: string): boolean {
  if (!p.readDeny) return true;
  const commands = plainCommands(command.trim());
  if (!commands) return false;
  for (const words of commands) {
    for (const w of words.slice(1)) {
      if (w.startsWith('-')) continue;
      if (/[*?[\]{}]/.test(w)) return false;
      if (readDeniedPath(expandAt(w, call.cwd, home), p.readDeny)) return false;
    }
  }
  return true;
}

// ─── The bridge's verdict (plan gemini-esitlik D10, S6, S9) ───────────────────────

/** What the bridge does with one call. `owner`: admitted, but a gate the owner holds names it. */
export type BridgeVerdict =
  | { kind: 'allow' }
  | { kind: 'refuse'; why: string }
  | { kind: 'owner'; why: string }
  | { kind: 'unlisted'; why: string };

export interface BridgeVerdictCtx {
  /** The session's working folder. */
  readonly cwd: string;
  /** D10's roots (`geminiWriteRoots`), absolute and realpath'd. */
  readonly roots: readonly string[];
  /** The env the agent's commands run with (its `PATH` decides R2). */
  readonly env: NodeJS.ProcessEnv;
  /** Every place an agent session may write (`agentPlaces`), for R2. */
  readonly places: readonly string[];
  readonly home?: string;
}

const WIRE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const WIRE_READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const WIRE_NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch']);
const WIRE_SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

function realOrSelf(p: string): string {
  try { return realpathSync.native(p); } catch { return nodePath.resolve(p); }
}

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(nodePath.sep) ? parent : parent + nodePath.sep);

/** An absolute glob (`/out/**`, `/out/report.md`) matched against an absolute path. */
export function absGlobMatch(glob: string, path: string): boolean {
  if (!isAbsolute(glob) || !isAbsolute(path)) return false;
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') { re += '.*'; i += 1; continue; }
    if (ch === '*') { re += '[^/]*'; continue; }
    if (ch === '?') { re += '[^/]'; continue; }
    re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

/** The file a write call names, absolute against `cwd`, or '' when it names none. */
function writePath(input: Record<string, unknown>, cwd: string): string {
  const raw = typeof input.file_path === 'string' ? input.file_path.trim() : typeof input.notebook_path === 'string' ? input.notebook_path.trim() : '';
  if (!raw) return '';
  return isAbsolute(raw) ? raw : join(cwd, raw);
}

/** The wire's content keys: what an edit writes or describes, never where. */
const WIRE_CONTENT_KEYS = new Set(['old_string', 'new_string', 'content', 'patch', 'new_source', 'description', 'edits']);

/** One path value (`pathValuesOf`'s shapes: absolute, `~`, `./`, `../`, a `file://` URI) made absolute against `cwd`. */
function absPathValue(v: string, cwd: string, home: string = homedir()): string {
  let p = v.trim();
  if (/^file:\/\//i.test(p)) { p = p.replace(/^file:\/\//i, ''); try { p = decodeURIComponent(p); } catch { /* as written */ } }
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return isAbsolute(p) ? p : join(cwd, p);
}

/**
 * P3: every path a wire call touches, absolute: the canonical `file_path` (a relative one too,
 * which `pathValuesOf` would not take as a path) and every path value under any key at any depth.
 */
export function wireCallPaths(input: unknown, cwd: string, home?: string): string[] {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: string[] = [];
  const first = writePath(rec, cwd);
  if (first) out.push(first);
  // A search's own folder key, relative or not (Claude's Grep/Glob/LS shape).
  if (typeof rec.path === 'string' && rec.path.trim()) { const p = absPathValue(rec.path, cwd, home); if (!out.includes(p)) out.push(p); }
  // The canonical (Claude-shaped) content keys the wire carries are text, never a target: the
  // core helper skips Gemini's own content keys, these are the wire's (to-wire.ts canonicalTool).
  const targets: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) if (!WIRE_CONTENT_KEYS.has(k)) targets[k] = v;
  let values: string[] = [];
  try { values = pathValuesOf(targets); } catch { values = []; }
  for (const v of values) {
    const abs = absPathValue(v, cwd, home);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

/**
 * D10's order for one call the agent asks the bridge about, under `policy`:
 *  1. a hard deny (`denied`, `readDeny`) refuses;
 *  2. a call a field admits is allowed, unless a gate the owner holds names it (`bypassNeedsOwner`:
 *     the profile's hooks file, the owner's stores, member files, marketing tokens) → `owner`;
 *  3. everything else follows `unlisted` (the caller reads it by the run kind).
 * Every edit is judged by its real path; `roots` and `write.allow` never admit `~/.dreamcontext`
 * or a `CODE_CONFIG` path, and a write with no path that can be judged is not admitted.
 */
export function bridgeVerdict(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx): BridgeVerdict {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const denied = (k: SurfacePolicy['denied'][number]): boolean => policy.denied.includes(k);
  const admitted = (): BridgeVerdict => (bypassNeedsOwner(tool, input, ctx.cwd)
    ? { kind: 'owner', why: 'This needs the owner: it touches a file only he may change.' }
    : { kind: 'allow' });
  const unlisted = (why: string): BridgeVerdict => ({ kind: 'unlisted', why });

  if (WIRE_WRITE_TOOLS.has(tool)) {
    if (denied('write')) return { kind: 'refuse', why: 'Edits are not allowed on this run.' };
    if (policy.write.scope === 'any') return admitted();
    // P3: an edit is admitted only when EVERY path it names is (a move's target, a second file).
    const paths = wireCallPaths(input, ctx.cwd, ctx.home);
    if (!paths.length) return unlisted('This edit names no file that can be judged.');
    for (const path of paths) {
      const real = realOf(path);
      if (isUnderDreamcontextHome(real, ctx.home) || isUnderDreamcontextHome(path, ctx.home)) return unlisted('An edit inside ~/.dreamcontext is never automatic.');
      if (isCodeConfigPath(real) || isCodeConfigPath(path)) return unlisted('An edit of a repository\'s config (.git, .gitattributes, .gitmodules, the agent\'s own config) is never automatic.');
      const inRoots = policy.write.scope === 'roots' && ctx.roots.some((r) => inside(real, r));
      // Where the edit really lands, as `inRoots`: a link under an allowed folder that points
      // outside it never admits the write (end review r1, path judged by its spelling).
      const inAllow = policy.write.allow.some((g) => writeAllowForms(g).some((form) => absGlobMatch(form, real)));
      if (!inRoots && !inAllow) return unlisted('This edit is outside the folders this session may change on its own.');
    }
    return admitted();
  }
  if (tool === 'Bash') {
    if (denied('shell')) return { kind: 'refuse', why: 'Commands are not allowed on this run.' };
    const command = typeof rec.command === 'string' ? rec.command : '';
    if (policy.shell.base === 'all') return admitted();
    if (command && policy.shell.base === 'reads' && isGeminiRead(command, ctx.env, ctx.places)) return admitted();
    // S6: a prefix rule admits the command only where it runs inside the session's folders (the
    // CLI it starts finds its vault from that folder): any other `cwd` follows `unlisted`.
    if (command && shellAllowMatch(command, policy.shell.allow, ctx.env, ctx.places) && callRunFoldersInScope(rec, ctx.cwd, ctx.roots)) return admitted();
    return unlisted('This command is not one this session runs on its own (git included, on Gemini).');
  }
  if (WIRE_NETWORK_TOOLS.has(tool)) {
    if (denied('network') || !policy.network) return denied('network') ? { kind: 'refuse', why: 'The web is not allowed on this run.' } : unlisted('The web is off at this level; Bypass allows it.');
    return admitted();
  }
  if (tool.startsWith('mcp__')) {
    if (denied('mcp')) return { kind: 'refuse', why: 'Tool servers (MCP) are not allowed on this run.' };
    return policy.mcp ? admitted() : unlisted('Tool servers (MCP) are off at this level; Bypass allows them.');
  }
  if (WIRE_SUBAGENT_TOOLS.has(tool)) {
    if (denied('subagents')) return { kind: 'refuse', why: 'Sub-agents are not allowed on this run.' };
    return policy.subagents ? admitted() : unlisted('Sub-agents are off on this run.');
  }
  if (WIRE_READ_TOOLS.has(tool)) {
    // P3: every path value is judged; a search or listing with none is never judged as the workspace.
    const search = tool !== 'Read';
    const spelledPaths = wireCallPaths(input, ctx.cwd, ctx.home);
    if (!spelledPaths.length) {
      if (search) return { kind: 'refuse', why: 'This search names no folder that can be judged: name one.' };
      return unlisted('This read names no file that can be judged.');
    }
    const d = policy.readDeny;
    const reach = [realOrSelf(ctx.cwd), ...policy.extraRoots.map(realOrSelf)];
    for (const spelled of spelledPaths) {
      const path = realOf(spelled);
      // Core's one rule (`readDeniedPath`): the spelled path AND its real place, each against the
      // deny list's spelled and real forms (a `~/.aws` linked elsewhere is still `~/.aws`).
      if (d && readDeniedPath(spelled, d)) {
        return { kind: 'refuse', why: 'This file holds credentials: it is never read on this run.' };
      }
      if (search && d) {
        const tree = treeHoldsDenied(spelled, d, ctx.home ? { home: ctx.home } : {});
        if (tree === 'denied') return { kind: 'refuse', why: 'This folder holds credentials: it is never searched on this run.' };
        if (tree === 'too-big') return { kind: 'refuse', why: 'This folder is too big to check: search a narrower folder.' };
      }
      if (policy.read !== 'anywhere' && !reach.some((r) => inside(path, r))) return unlisted('This read is outside the working folder.');
    }
    return admitted();
  }
  // An unknown tool (or the bridge's `Permission` stand-in): refused on a policy that takes
  // something away, else left to `unlisted` (S9).
  if (policy.denied.length) return { kind: 'refuse', why: `${tool || 'This tool'} is not allowed on this run.` };
  return unlisted(`${tool || 'This tool'} is not one this session runs on its own.`);
}
