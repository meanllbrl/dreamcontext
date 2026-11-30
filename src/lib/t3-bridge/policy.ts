/**
 * Our chat permission modes → T3's runtime policy for a Codex turn (plan r5 §6).
 *
 * Load-bearing rule: our `auto` maps to T3's `auto-accept-edits` (approvals reviewer `user`,
 * approval policy `on-request`), NEVER to T3's `auto`. T3's `auto` sets
 * `approvalsReviewer: "auto_review"`, a model that approves sandbox escapes and blocked network
 * access, and a runtime policy cannot override it — every rule below would become best-effort.
 * `codex-runtime-policy.test.ts` pins the `turn/start` parameters per mode.
 *
 * In auto the sandbox is `workspaceWrite` with ONLY these writable roots: the project, its linked
 * code repos (and their worktrees), and a private per-process temp folder. Shared `$TMPDIR` and
 * `/tmp` are excluded, network is off (so the dashboard port is unreachable), and anything under
 * `~/.dreamcontext` is refused as a root even when it was asked for.
 */
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import nodePath, { isAbsolute, join } from 'node:path';
import { linkedWritableRoots, ownWorktrees } from './roots.js';
import { memberFileWriteTarget, ownerStoreWriteTarget } from '../agents/member-file-guard.js';
import { movesGuardedPlace } from '../agent-runtime/adapters/gemini/gate.js';
import { isMarketingEnvPath } from '../marketing/path-guards.js';
import type { SurfacePolicy } from '../agent-runtime/contract.js';
import { isCodeConfigPath, isGeminiRead, pathValuesOf, readDeniedPath, runFolderInScope, treeHoldsDenied, writeAllowForms } from '../agent-runtime/core/surface-policy.js';
import { plainCommands } from './headless-envelope.js';

export type ChatPermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';
export type T3RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';

export interface CodexRuntimePolicy {
  readonly runtimeMode: T3RuntimeMode;
  readonly interactionMode: 'default' | 'plan';
  readonly cwd: string | null;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
}

export interface PolicyInput {
  readonly mode: string;
  readonly cwd: string;
  /** Extra roots the session may write (linked code repos, their worktrees). */
  readonly extraRoots?: readonly string[];
  /** The private per-process temp folder handed to Codex as TMPDIR. */
  readonly privateTmp?: string | null;
  readonly home?: string;
}

/**
 * Our modes → T3's Claude runtime modes, one to one: unlike Codex, T3's `auto` here IS Claude's
 * own auto mode, the one our chats run today. Claude keeps its own permission rules, so no
 * sandbox policy is added on top (`--permission-mode` semantics stay Claude's).
 */
export function claudeRuntimePolicy(input: { mode: string; cwd: string }): CodexRuntimePolicy {
  const mode = normalizeMode(input.mode);
  const cwd = input.cwd || null;
  switch (mode) {
    case 'bypassPermissions': return { runtimeMode: 'full-access', interactionMode: 'default', cwd };
    case 'auto': return { runtimeMode: 'auto', interactionMode: 'default', cwd };
    case 'acceptEdits': return { runtimeMode: 'auto-accept-edits', interactionMode: 'default', cwd };
    case 'plan': return { runtimeMode: 'approval-required', interactionMode: 'plan', cwd };
    default: return { runtimeMode: 'approval-required', interactionMode: 'default', cwd };
  }
}

/**
 * Antigravity (Gemini) has no OS sandbox, so the roots, network and deny rules of Codex's `auto`
 * cannot hold in the agent itself. It runs in its native mode in which it asks the bridge for
 * every edit and command, whatever our mode (plan gemini-esitlik D10): the bridge answers each one
 * under the session's surface policy ({@link geminiBridgeVerdict}), and the profile's gate hook
 * holds what never reaches the bridge (reads, searches, web, MCP). What the policy leaves to
 * `unlisted` becomes the owner's card in a chat, his item in a Super child, a refusal elsewhere.
 */
export function instanceRuntimePolicy(input: { mode: string; cwd: string }): CodexRuntimePolicy {
  // Bypass too: T3 fixes the agent's mode once, at session start, so a `yolo` agent would stay so
  // after the owner turned Bypass off. The agent always asks, and the bridge answers under the policy.
  return { runtimeMode: 'approval-required', interactionMode: normalizeMode(input.mode) === 'plan' ? 'plan' : 'default', cwd: input.cwd || null };
}

// ─── The Gemini answerer's rule (plan gemini-esitlik D10, S6, S9) ─────────────────

/** The Super crew surfaces: the only ones whose write roots hold linked repos (Claude's `ordinaryWork`). */
export const SUPER_CREW_SURFACES: readonly string[] = ['super', 'super-child'];

/**
 * D10's roots for a Gemini session: the working folder, the policy's `--add-dir` roots and the
 * session's own private temp folder, plus the linked repos and their worktrees on the Super crew
 * surfaces only. `writableRoots` drops `~/.dreamcontext`, the home and a filesystem root.
 */
export function geminiWriteRoots(
  policy: Pick<SurfacePolicy, 'surface' | 'extraRoots'>,
  o: { cwd: string; privateTmp?: string | null; home?: string; linked?: (projectRoot: string) => string[] },
): string[] {
  const linked = SUPER_CREW_SURFACES.includes(policy.surface)
    ? (() => { try { return (o.linked ?? ((p: string) => linkedWritableRoots(p, o.home ? { home: o.home } : {})))(o.cwd); } catch { return []; } })()
    : [];
  return writableRoots({ mode: 'auto', cwd: o.cwd, extraRoots: [...policy.extraRoots, ...linked], privateTmp: o.privateTmp ?? null, ...(o.home ? { home: o.home } : {}) })
    .map((r) => realOrSelf(r));
}

/** What the bridge does with one Gemini call. `owner`: admitted, but a gate the owner holds names it. */
export type BridgeVerdict =
  | { kind: 'allow' }
  | { kind: 'refuse'; why: string }
  | { kind: 'owner'; why: string }
  | { kind: 'unlisted'; why: string };

export interface BridgeVerdictCtx {
  /** The session's working folder. */
  readonly cwd: string;
  /** D10's roots ({@link geminiWriteRoots}), absolute and realpath'd. */
  readonly roots: readonly string[];
  /** The env the agent's commands run with (its `PATH` decides R2). */
  readonly env: NodeJS.ProcessEnv;
  /** Every place an agent session may write (`agentPlaces`), for R2. */
  readonly places: readonly string[];
  readonly home?: string;
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch']);
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

function realOrSelf(p: string): string {
  try { return realpathSync.native(p); } catch { return nodePath.resolve(p); }
}

/** The real path of `p`, or of its nearest existing ancestor with the rest joined on. */
function nearestRealPath(p: string): string {
  let cur = nodePath.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try { return join(realpathSync.native(cur), ...rest.reverse()); } catch { /* go up */ }
    const parent = nodePath.dirname(cur);
    if (parent === cur) return nodePath.resolve(p);
    rest.push(nodePath.basename(cur));
    cur = parent;
  }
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
 * P3: every path a call touches, absolute: the canonical `file_path` (a relative one too, which
 * `pathValuesOf` would not take as a path) and every path value under any key at any depth.
 */
export function callPaths(input: unknown, cwd: string, home?: string): string[] {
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
 * S6: a `shell.allow` rule admits exactly one parsed command, its program word literal (no path,
 * no `VAR=` prefix), its words starting with the rule's words, and the same `PATH` rule as the
 * read set (the program word can never resolve to a file an agent wrote).
 */
export function shellAllowMatch(command: string, allow: readonly string[], env: NodeJS.ProcessEnv, places: readonly string[]): boolean {
  if (!allow.length || typeof command !== 'string') return false;
  const cmds = plainCommands(command.trim());
  if (!cmds || cmds.length !== 1) return false;
  const words = cmds[0]!;
  const prog = words[0] ?? '';
  if (!prog || prog.includes('/') || prog.includes('\\') || prog.includes('=')) return false;
  // R2 through the one read-set function: `true` is in the set, so this is the PATH rule alone.
  if (!isGeminiRead('true', env, places)) return false;
  return allow.some((rule) => {
    const want = rule.trim().split(/\s+/).filter(Boolean);
    return want.length > 0 && want.length <= words.length && want.every((w, i) => words[i] === w);
  });
}

/**
 * D10's order for one call the Gemini agent asks the bridge about, under `policy`:
 *  1. a hard deny (`denied`, `readDeny`) refuses;
 *  2. a call a field admits is allowed, unless a gate the owner holds names it (`bypassNeedsOwner`:
 *     the profile's hooks file, the owner's stores, member files, marketing tokens) → `owner`;
 *  3. everything else follows `unlisted` (the caller reads it by the run kind).
 * Every edit is judged by its real path; `roots` and `write.allow` never admit `~/.dreamcontext`
 * or a `CODE_CONFIG` path, and a write with no path that can be judged is not admitted.
 */
export function geminiBridgeVerdict(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx): BridgeVerdict {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const denied = (k: SurfacePolicy['denied'][number]): boolean => policy.denied.includes(k);
  const admitted = (): BridgeVerdict => (bypassNeedsOwner(tool, input, ctx.cwd)
    ? { kind: 'owner', why: 'This needs the owner: it touches a file only he may change.' }
    : { kind: 'allow' });
  const unlisted = (why: string): BridgeVerdict => ({ kind: 'unlisted', why });

  if (WRITE_TOOLS.has(tool)) {
    if (denied('write')) return { kind: 'refuse', why: 'Edits are not allowed on this run.' };
    if (policy.write.scope === 'any') return admitted();
    // P3: an edit is admitted only when EVERY path it names is (a move's target, a second file).
    const paths = callPaths(input, ctx.cwd, ctx.home);
    if (!paths.length) return unlisted('This edit names no file that can be judged.');
    for (const path of paths) {
      const real = nearestRealPath(path);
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
    if (command && shellAllowMatch(command, policy.shell.allow, ctx.env, ctx.places) && runFolderInScope(rec.cwd ?? rec.Cwd, ctx.cwd, ctx.roots)) return admitted();
    return unlisted('This command is not one this session runs on its own (git included, on Gemini).');
  }
  if (NETWORK_TOOLS.has(tool)) {
    if (denied('network') || !policy.network) return denied('network') ? { kind: 'refuse', why: 'The web is not allowed on this run.' } : unlisted('The web is off at this level; Bypass allows it.');
    return admitted();
  }
  if (tool.startsWith('mcp__')) {
    if (denied('mcp')) return { kind: 'refuse', why: 'Tool servers (MCP) are not allowed on this run.' };
    return policy.mcp ? admitted() : unlisted('Tool servers (MCP) are off at this level; Bypass allows them.');
  }
  if (SUBAGENT_TOOLS.has(tool)) {
    if (denied('subagents')) return { kind: 'refuse', why: 'Sub-agents are not allowed on this run.' };
    return policy.subagents ? admitted() : unlisted('Sub-agents are off on this run.');
  }
  if (READ_TOOLS.has(tool)) {
    // P3: every path value is judged; a search or listing with none is never judged as the workspace.
    const search = tool !== 'Read';
    const spelledPaths = callPaths(input, ctx.cwd, ctx.home);
    if (!spelledPaths.length) {
      if (search) return { kind: 'refuse', why: 'This search names no folder that can be judged: name one.' };
      return unlisted('This read names no file that can be judged.');
    }
    const d = policy.readDeny;
    const reach = [realOrSelf(ctx.cwd), ...policy.extraRoots.map(realOrSelf)];
    for (const spelled of spelledPaths) {
      const path = nearestRealPath(spelled);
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

/**
 * What Bypass still brings to the owner: the writes Claude's PreToolUse hook refuses even in bypass
 * (marketing tokens, AI Team member files). This tool has no hooks, so the card is the gate.
 */
export function bypassNeedsOwner(tool: string, input: unknown, cwd: string): boolean {
  const record = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const path = typeof record.file_path === 'string' ? record.file_path : '';
  // An edit that names no real path cannot be judged, so the owner judges it.
  if (tool === 'Edit' && !/[\\/]/.test(path)) return true;
  return /marketing[\\/]+\.env/i.test(JSON.stringify(record))
    || /config[\\/]+hooks\.json/i.test(JSON.stringify(record))
    // The owner's permission and approval stores (G3): a call that so much as names them is his
    // to judge, like the token file above, since this tool has no hook reading the shell for us.
    || OWNER_STORE_NAMED.test(JSON.stringify(record))
    || (!!path && isMarketingEnvPath(isAbsolute(path) ? path : join(cwd, path)))
    || movesGuardedPlace(tool, record, cwd)
    || !!memberFileWriteTarget(tool, record, cwd)
    || !!ownerStoreWriteTarget(tool, record, cwd);
}

/** The grant store, the share-edge key (plan tahta-uyku-kopya D12) or the approval registry, named anywhere in a call's input. */
const OWNER_STORE_NAMED = /(?:\.dreamcontext|dreamc~\d)[\\/]+(?:grants\b|share-edge\b|automations\.json|bin\b|app-cli\.json|update-channel\.json|agents\.json)/i;

/**
 * The agent-writable roots a grant's script form is judged against (grants `EligibleCtx.roots`):
 * the project, its linked repos and their worktrees, and the temp folders. ONE list for the
 * writer of a grant and both enforcers: a script outside it, or an interpreter inside it, is
 * Allow once only. A root that cannot be read is left out, which only asks again, never allows more.
 */
export function grantRoots(project: string, o: { home?: string; tmp?: readonly string[] } = {}): string[] {
  const out: string[] = [];
  const add = (p: string | null | undefined): void => {
    if (!p || !isAbsolute(p)) return;
    let real = p;
    try { real = realpathSync.native(p); } catch { return; }
    if (!out.includes(real)) out.push(real);
  };
  add(project);
  try { for (const r of linkedWritableRoots(project, o.home ? { home: o.home } : {})) add(r); } catch { /* the project alone */ }
  // The project's own worktrees (a child delegated with `--worktree` works in one).
  try { for (const r of ownWorktrees(project)) add(r); } catch { /* none */ }
  for (const t of o.tmp ?? ['/tmp', '/private/tmp', tmpdir()]) add(t);
  return out;
}

/** Normalize anything the client may send to one of our five modes (unknown → `default`). */
export function normalizeMode(mode: string): ChatPermissionMode {
  return mode === 'acceptEdits' || mode === 'plan' || mode === 'auto' || mode === 'bypassPermissions' ? mode : 'default';
}

/** The path flavour a check runs in: the host's, or `path.win32` / `path.posix` in a test. */
export type PathApi = Pick<typeof nodePath, 'isAbsolute' | 'resolve' | 'join' | 'parse' | 'sep'>;
/** Windows paths compare without case (`C:\Users\X\.DreamContext` is the same folder). */
const pathKey = (p: PathApi, s: string): string => (p.sep === '\\' ? s.toLowerCase() : s);

/** True when `p` is `~/.dreamcontext` or inside it: never a writable root for a sandboxed tool. */
export function isUnderDreamcontextHome(p: string, home: string = homedir(), paths: PathApi = nodePath): boolean {
  const base = pathKey(paths, paths.resolve(paths.join(home, '.dreamcontext')));
  const abs = pathKey(paths, paths.resolve(p));
  return abs === base || abs.startsWith(base + paths.sep);
}

/** The writable roots for a sandboxed (auto / acceptEdits) Codex turn. */
export function writableRoots(input: PolicyInput, paths: PathApi = nodePath): string[] {
  const home = input.home ?? homedir();
  const roots = [input.cwd, ...(input.extraRoots ?? []), ...(input.privateTmp ? [input.privateTmp] : [])];
  const out: string[] = [];
  for (const r of roots) {
    if (!r || !paths.isAbsolute(r)) continue;
    const abs = paths.resolve(r);
    if (isUnderDreamcontextHome(abs, home, paths)) continue;
    // A root that wide is no sandbox at all: `/`, a Windows drive (`C:\`) or share root, the home.
    if (abs === paths.parse(abs).root || pathKey(paths, abs) === pathKey(paths, paths.resolve(home))) continue;
    if (!out.some((o) => pathKey(paths, o) === pathKey(paths, abs))) out.push(abs);
  }
  return out;
}

export function codexRuntimePolicy(input: PolicyInput): CodexRuntimePolicy {
  const mode = normalizeMode(input.mode);
  const cwd = input.cwd || null;
  switch (mode) {
    case 'bypassPermissions':
      // The same trust as Claude bypass: full access, no approvals.
      return { runtimeMode: 'full-access', interactionMode: 'default', cwd };
    case 'auto':
    case 'acceptEdits':
      return {
        runtimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        cwd,
        approvalPolicy: 'on-request',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: writableRoots(input),
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
      };
    case 'plan':
      return { runtimeMode: 'approval-required', interactionMode: 'plan', cwd };
    default:
      return { runtimeMode: 'approval-required', interactionMode: 'default', cwd };
  }
}
