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
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import nodePath, { isAbsolute, join } from 'node:path';
import { linkedWritableRoots, ownWorktrees } from './roots.js';
import { memberFileWriteTarget, ownerStoreWriteTarget } from '../agents/member-file-guard.js';
import { movesGuardedPlace } from '../agent-runtime/adapters/gemini/gate.js';
import { isMarketingEnvPath } from '../marketing/path-guards.js';
import type { SurfacePolicy } from '../agent-runtime/contract.js';
import { isGeminiRead } from '../agent-runtime/core/surface-policy.js';
import { bridgeVerdict, type BridgeVerdict, type BridgeVerdictCtx } from '../agent-runtime/core/policy-verdict.js';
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

// The bridge's verdict lives in core (plan codex-her-yerde K2); its names stay reachable here.
export type { BridgeVerdict, BridgeVerdictCtx } from '../agent-runtime/core/policy-verdict.js';
export { absGlobMatch, wireCallPaths as callPaths } from '../agent-runtime/core/policy-verdict.js';

function realOrSelf(p: string): string {
  try { return realpathSync.native(p); } catch { return nodePath.resolve(p); }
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
 * The Gemini answerer: core's {@link bridgeVerdict} (plan codex-her-yerde K2), kept under its
 * old name for its callers and tests.
 */
export function geminiBridgeVerdict(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx): BridgeVerdict {
  return bridgeVerdict(policy, tool, input, ctx);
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

// ─── Codex policy starts (plan codex-her-yerde K1, D3, S-C8) ─────────────────────

/** The commit folders of a linked worktree's git common dir: never `config`, `hooks` or `info`. */
const COMMIT_DIRS = ['objects', 'refs', 'logs'] as const;

/**
 * When `cwd` is a linked git worktree (`.git` is a file naming `<common>/worktrees/<name>`), the
 * folders a commit there writes: `<common>/objects`, `refs`, `logs` and `worktrees/<name>`.
 * Anything else (a plain repo, no repo, an unreadable `.git`) adds nothing.
 */
export function linkedWorktreeCommitRoots(cwd: string): string[] {
  let text = '';
  try {
    const dotGit = join(cwd, '.git');
    if (!lstatSync(dotGit).isFile()) return [];
    text = readFileSync(dotGit, 'utf-8');
  } catch { return []; }
  const m = /^gitdir:\s*(.+)$/m.exec(text);
  if (!m) return [];
  const gitdir = realOrSelf(nodePath.resolve(cwd, m[1]!.trim()));
  const parent = nodePath.dirname(gitdir);
  if (nodePath.basename(parent) !== 'worktrees') return [];
  const common = nodePath.dirname(parent);
  return [...COMMIT_DIRS.map((d) => join(common, d)), gitdir];
}

/** Is `p` a brain folder (`_dream_context`, or inside one)? Never a sandbox root (K1). */
const isBrainPath = (p: string): boolean => /(?:^|[\\/])_dream_context(?:[\\/]|$)/.test(p);

/**
 * K1, S-C8: the sandbox roots of a Codex policy start. The policy's write roots only
 * ({@link geminiWriteRoots}: cwd, its `--add-dir` roots, the private temp, linked repos on the
 * Super crew surfaces) when it writes inside roots; the folders of its `write.allow` globs when it
 * writes only there; none when it writes nothing. Never a brain folder; in a linked worktree the
 * four commit folders of its git common dir are added so a step can commit.
 */
export function codexPolicyRoots(
  policy: SurfacePolicy,
  o: { cwd: string; privateTmp?: string | null; home?: string; linked?: (projectRoot: string) => string[] },
): string[] {
  if (policy.denied.includes('write')) return [];
  const base = policy.write.scope === 'roots' || policy.write.scope === 'any'
    ? geminiWriteRoots(policy, o)
    : policy.write.allow.map((g) => { const cut = g.search(/[*?[\]{}]/); return cut < 0 ? nodePath.dirname(g) : nodePath.dirname(g.slice(0, cut) + 'x'); })
      .filter((d) => isAbsolute(d));
  if (!base.length) return [];
  const extra = policy.write.scope === 'none' ? [] : linkedWorktreeCommitRoots(o.cwd);
  return writableRoots({ mode: 'auto', cwd: base[0]!, extraRoots: [...base.slice(1), ...extra], ...(o.home ? { home: o.home } : {}) })
    .filter((r) => !isBrainPath(r));
}

/**
 * D3: the runtime policy of a Codex policy start, from the mode `codexModeFor` chose. `auto` is
 * Codex Auto on K1's roots (asks only to escalate); `default` is Codex's ask-every-command shape
 * (`untrusted`), writing only inside `write.allow`'s folders, read-only when it has none;
 * `bypassPermissions` (interactive only, `codexModeFor`) is full access.
 */
export function codexPolicyRuntime(input: { mode: string; cwd: string; policy: SurfacePolicy; privateTmp?: string | null; home?: string }): CodexRuntimePolicy {
  const mode = normalizeMode(input.mode);
  const cwd = input.cwd || null;
  const roots = codexPolicyRoots(input.policy, { cwd: input.cwd, privateTmp: input.privateTmp ?? null, ...(input.home ? { home: input.home } : {}) });
  const sandbox = roots.length
    ? { type: 'workspaceWrite', writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
    : { type: 'readOnly' };
  if (mode === 'bypassPermissions' && input.policy.run === 'interactive') return { runtimeMode: 'full-access', interactionMode: 'default', cwd };
  if (mode === 'plan') return { runtimeMode: 'approval-required', interactionMode: 'plan', cwd, approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly' } };
  if (mode === 'auto' && roots.length) return { runtimeMode: 'auto-accept-edits', interactionMode: 'default', cwd, approvalPolicy: 'on-request', sandboxPolicy: sandbox };
  return { runtimeMode: 'approval-required', interactionMode: 'default', cwd, approvalPolicy: 'untrusted', sandboxPolicy: sandbox };
}
