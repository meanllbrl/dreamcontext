/**
 * Codex at the Mac-wide PreToolUse gate (plan codex-her-yerde D6, D7, S-C6).
 *
 * The gate runs for every Codex session on this Mac (`~/.codex/hooks.json`), the owner's own
 * included. It judges a call under a surface policy only on a policy start: the bridge sets
 * `DREAMCONTEXT_POLICY_GATE` next to `DREAMCONTEXT_SURFACE` there (D7). With the marker, a
 * missing or malformed policy is the short read policy; without it, today's gates alone run.
 *
 * On a policy start the gate acts on the policy's hard refusals only (`deny`): what the policy
 * leaves `unlisted` is Codex's own approval policy's to decide (D2, D3), whose asks the bridge
 * answers by the policy (D4). Measured on 0.164 (W1 P5): the hook fails OPEN on a timeout, a
 * crash or garbage, so no opened surface rests on this gate alone (S-C4).
 *
 * Light: the hook loads this on every tool call, so it imports no feature module.
 */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { POLICY_GATE_ENV, type SurfacePolicy } from '../../contract.js';
import { callPlaces, policyVerdict, realOf, type CallKind, type CanonicalCall } from '../../core/policy-verdict.js';
import { isCodeConfigPath } from '../../core/surface-policy.js';

export { POLICY_GATE_ENV };

/** One Codex call in the Claude shape the older gates read. */
export interface ClaudeShapedCall { readonly toolName: string; readonly toolInput: Record<string, unknown> }

/** The text a Codex shell or patch call carries, whatever key it rode in. */
function rawOf(toolInput: Record<string, unknown>): string {
  return [toolInput.command, toolInput.patch, toolInput.input, toolInput.cmd]
    .map((v) => (Array.isArray(v) ? v.join(' ') : typeof v === 'string' ? v : ''))
    .find((v) => v) ?? '';
}

const SHELL_TOOLS = new Set(['shell', 'exec_command', 'local_shell']);

/**
 * A Codex tool call in the Claude shape the gates read: a patch becomes one Write/Edit per file
 * (a move's target included), a shell call becomes Bash. Anything else is returned as it came.
 */
export function codexToolCallsAsClaude(toolName: string, toolInput: Record<string, unknown>): ClaudeShapedCall[] {
  const raw = rawOf(toolInput);
  if (toolName === 'apply_patch' || /\*\*\* Begin Patch/.test(raw)) {
    const out: ClaudeShapedCall[] = [];
    const re = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) out.push({ toolName: m[1] === 'Add File' || m[1] === 'Move to' ? 'Write' : 'Edit', toolInput: { file_path: m[2]!.trim() } });
    return out.length ? out : [{ toolName, toolInput }];
  }
  if (SHELL_TOOLS.has(toolName)) return [{ toolName: 'Bash', toolInput: { command: raw } }];
  return [{ toolName, toolInput }];
}

/** A Codex tool's kind for the policy (D6). Tools that act on nothing pass. */
export function codexToolKind(toolName: string): CallKind {
  if (SHELL_TOOLS.has(toolName) || toolName === 'Bash') return 'shell';
  if (toolName === 'apply_patch' || toolName === 'Write' || toolName === 'Edit') return 'write';
  if (/^mcp__/.test(toolName)) return 'mcp';
  if (toolName === 'spawn_agent') return 'subagent';
  if (toolName === 'view_image') return 'read';
  if (toolName === 'web_search') return 'network';
  if (toolName === 'write_stdin' || toolName === 'update_plan') return 'benign';
  return 'unknown';
}

/** The run folder a Codex shell call names (`workdir`), as the policy's run-folder key. */
const runFolderArgs = (toolInput: Record<string, unknown>): Record<string, unknown> =>
  (typeof toolInput.workdir === 'string' && toolInput.workdir.trim() ? { cwd: toolInput.workdir } : {});

/**
 * Every call of one Codex tool call in the policy's terms: a patch is one write per file, so a
 * patch is admitted only when every file is.
 */
export function codexCanonicalCalls(toolName: string, toolInput: Record<string, unknown>, cwd: string, home: string = homedir()): CanonicalCall[] {
  const base = { workspace: cwd, cwd, skills: [] as string[], tree: false, browses: false, commandLine: true };
  const kind = codexToolKind(toolName);
  if (kind === 'write' && toolName === 'apply_patch') {
    return codexToolCallsAsClaude(toolName, toolInput).map((c) => {
      const args = c.toolName === 'apply_patch' ? {} : c.toolInput;
      return { ...base, kind: 'write' as const, name: toolName, args, places: () => callPlaces(args, ['file_path'], cwd, home) };
    });
  }
  if (kind === 'shell') {
    const command = rawOf(toolInput);
    const args = runFolderArgs(toolInput);
    return [{ ...base, kind, name: toolName, args, command: command || undefined, places: () => ({ paths: [], keyed: false, unreadable: false }) }];
  }
  const keys = kind === 'read' ? ['path'] : ['file_path'];
  return [{ ...base, kind, name: toolName, args: toolInput, places: () => callPlaces(toolInput, keys, cwd, home) }];
}

/** The marker is set but the start's policy could not be read (S-C4): only what it allows runs. */
export const CODEX_UNREADABLE_POLICY_REFUSAL = 'Refused: this run\'s policy could not be read, so nothing beyond the narrowest policy runs. Finish without it, and say what you could not do.';
/** K2: a repository's config is a hard refusal on Codex, where an in-sandbox patch never asks. */
export const CODEX_CODE_CONFIG_REFUSAL = 'Refused: an edit of a repository\'s config (.git, .gitattributes, .gitmodules, the agent\'s own config) is never automatic on Codex. Leave it, and say so.';

/** Does a write call land in a repository's config? Judged inside the run folder, so a parent folder's name never counts. */
function writesCodeConfig(call: CanonicalCall, cwd: string): boolean {
  const { paths } = call.places();
  return paths.some((p) => [p, realOf(p)].some((abs) => {
    const rel = relative(cwd, abs);
    return isCodeConfigPath(rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : abs);
  }));
}

/**
 * The policy's hard refusal of one Codex call, or null (D6): the first refused call of a patch
 * refuses it. Hard refusals: the policy's `deny`, a write to a repository's config (K2), and, with
 * the policy unreadable (`unreadable`), anything the short policy does not allow (S-C4). Anything
 * else `unlisted` passes to Codex's own approval policy.
 */
export function codexPolicyRefusal(toolName: string, toolInput: Record<string, unknown>, cwd: string, g: { policy: SurfacePolicy; env: NodeJS.ProcessEnv; home?: string; unreadable?: boolean }): string | null {
  const home = g.home ?? homedir();
  for (const call of codexCanonicalCalls(toolName, toolInput, cwd, home)) {
    const v = policyVerdict(call, { policy: g.policy, env: g.env, home });
    if (v.kind === 'deny') return v.reason;
    if (v.kind === 'allow') continue;
    if (g.unreadable) return CODEX_UNREADABLE_POLICY_REFUSAL;
    if (call.kind === 'write' && writesCodeConfig(call, cwd)) return CODEX_CODE_CONFIG_REFUSAL;
  }
  return null;
}

/** The Codex files that hold the gate and its trust: `config.toml` and `hooks.json` of `~/.codex` and of every account home. */
const CODEX_CONFIG = /^(?:\.codex|\.dreamcontext\/codex-accounts\/[^/]+)\/(?:config\.toml|hooks\.json)$/i;

/** Is `abs` (as spelled, or where it really lands) one of Codex's gate files (S-C6)? */
export function isCodexGateFile(abs: string, home: string = homedir()): boolean {
  const forms = [resolve(abs), realOf(abs)].map((p) => p.replace(/\\/g, '/'));
  const homes = [home, realOf(home)].map((h) => resolve(h).replace(/\\/g, '/'));
  return forms.some((p) => homes.some((h) => p.startsWith(`${h}/`) && CODEX_CONFIG.test(p.slice(h.length + 1))));
}

/** Words of a shell line that name Codex's gate files or their folders by text (a move, a delete, a copy over). */
const CODEX_GATE_WORDS = /(?:^|[\s'"=])(?:~|\$HOME|\$\{HOME\})?[^\s'"]*\/\.codex(?:\/(?:config\.toml|hooks\.json))?\/?(?=$|[\s'";|&)])|\.dreamcontext\/codex-accounts\b/;
const MOVERS = /(?:^|[;&|(\s])(?:mv|rm|rmdir|unlink|cp|ln|rsync|ditto|tee|truncate|install)\b|>\s*\S|\bsed\s+-i\b|\bperl\s+-[a-z]*i/;

/** Does this shell line move, remove or write over Codex's gate files or the folders that hold them (S-C6)? */
export function shellTouchesCodexGate(command: string): boolean {
  if (typeof command !== 'string' || !command) return false;
  return CODEX_GATE_WORDS.test(command) && MOVERS.test(command);
}
