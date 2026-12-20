/**
 * The bridge's answer to an ask of a Codex policy start (plan codex-her-yerde D4, S-C2).
 *
 * Codex's own sandbox and approval policy judge first (D3): at Codex Auto an ask is an escalation,
 * on the `untrusted` shape Codex asks for in-sandbox commands too. The bridge admits ONLY:
 *  - one plain command matching the surface's named verbs (`codexSurfaceVerbs`), with Codex's
 *    shell wrapper (`/bin/zsh -lc '<cmd>'`, `bash -c "<cmd>"`) taken off exactly once, whose run
 *    folder is inside the policy's roots;
 *  - on the `untrusted` shape, a read by the read set when the policy's shell runs reads;
 *  - a file change whose EVERY file is inside `write.allow` (on `untrusted`, or inside the roots).
 * The answer is `accept` only (`session.answer` maps allow to it): never a session-wide allowance.
 * Everything else: the owner's card (interactive), his item (supervised), refused with its reason
 * (headless). The policy's own `unlisted: allow` never admits an ask on Codex.
 */
import { isAbsolute, join, sep } from 'node:path';
import type { SurfacePolicy } from '../agent-runtime/contract.js';
import { absGlobMatch, bridgeVerdict, realOf, type BridgeVerdict, type BridgeVerdictCtx } from '../agent-runtime/core/policy-verdict.js';
import { callRunFoldersInScope, isCodeConfigPath, isGeminiRead, writeAllowForms } from '../agent-runtime/core/surface-policy.js';
import { codexSurfaceVerbs } from '../agent-runtime/adapters/codex/verbs.js';
import { plainCommands } from './headless-envelope.js';
import { bypassNeedsOwner, isUnderDreamcontextHome, shellAllowMatch } from './policy.js';

/** What the bridge does with one ask: the same shapes as `policyAnswer` (session.ts). */
export type CodexPolicyAnswer =
  | { action: 'allow' }
  | { action: 'deny'; message: string }
  | { action: 'card' }
  | { action: 'owner-item'; message: string };

/** Codex's shell wrapper program (`/bin/zsh`, `bash`, `/usr/bin/sh`). */
const CODEX_SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh)$/;

/**
 * The command inside Codex's shell wrapper, taken off exactly once: `/bin/zsh -lc 'X'` → `X`;
 * an unwrapped single command as it is. Null for anything else: a chain, a wrapper inside a
 * wrapper, a wrapper with other flags, or a command that does not parse as plain words.
 */
export function unwrapCodexShell(command: string): string | null {
  const trimmed = typeof command === 'string' ? command.trim() : '';
  if (!trimmed) return null;
  const outer = plainCommands(trimmed);
  if (!outer || outer.length !== 1) return null;
  const w = outer[0]!;
  if (!CODEX_SHELL.test(w[0] ?? '')) return trimmed;
  if (w.length !== 3 || (w[1] !== '-lc' && w[1] !== '-c')) return null;
  const inner = w[2]!.trim();
  const again = inner ? plainCommands(inner) : null;
  if (!again || again.length !== 1 || CODEX_SHELL.test(again[0]![0] ?? '')) return null;
  return inner;
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

export interface CodexAnswerOptions {
  /** The start runs Codex's ask-every-command shape (`untrusted`), not Codex Auto. */
  readonly untrusted: boolean;
  /** Every file a file-change ask writes, or null when the bridge never saw its change. */
  readonly changePaths: readonly string[] | null;
}

/** D4's verdict for one ask; `allow` is the only admission, the rest follows the run kind. */
export function codexBridgeVerdict(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx, o: CodexAnswerOptions): BridgeVerdict {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const unlisted = (why: string): BridgeVerdict => ({ kind: 'unlisted', why });
  if (tool === 'Bash') {
    if (policy.denied.includes('shell')) return { kind: 'refuse', why: 'Commands are not allowed on this run.' };
    const raw = typeof rec.command === 'string' ? rec.command : '';
    const command = unwrapCodexShell(raw);
    if (!command) return unlisted('This command is not one this session runs on its own: one plain command, in at most one shell wrapper.');
    if (shellAllowMatch(command, codexSurfaceVerbs(policy), ctx.env, ctx.places) && callRunFoldersInScope(rec, ctx.cwd, ctx.roots)) return { kind: 'allow' };
    if (o.untrusted && policy.shell.base === 'reads' && isGeminiRead(command, ctx.env, ctx.places)) return { kind: 'allow' };
    return unlisted('This command is not one this session runs on its own.');
  }
  if (WRITE_TOOLS.has(tool)) {
    if (policy.denied.includes('write')) return { kind: 'refuse', why: 'Edits are not allowed on this run.' };
    const paths = o.changePaths;
    if (!paths || !paths.length) return unlisted('This change names no full list of files that can be judged.');
    for (const spelled of paths) {
      const path = isAbsolute(spelled) ? spelled : join(ctx.cwd, spelled);
      const real = realOf(path);
      if (isUnderDreamcontextHome(real, ctx.home) || isUnderDreamcontextHome(path, ctx.home)) return unlisted('An edit inside ~/.dreamcontext is never automatic.');
      if (isCodeConfigPath(real) || isCodeConfigPath(path)) return unlisted('An edit of a repository\'s config (.git, .gitattributes, .gitmodules, the agent\'s own config) is never automatic.');
      const inAllow = policy.write.allow.some((g) => writeAllowForms(g).some((form) => absGlobMatch(form, real)));
      const inRoots = o.untrusted && (policy.write.scope === 'roots' || policy.write.scope === 'any') && ctx.roots.some((r) => inside(real, r));
      if (!inAllow && !inRoots) return unlisted('This edit is outside the folders this session may change on its own.');
      if (bypassNeedsOwner('Write', { file_path: path }, ctx.cwd)) return { kind: 'owner', why: 'This needs the owner: it touches a file only he may change.' };
    }
    return { kind: 'allow' };
  }
  // Anything else Codex asks about (a tool server, the web, a sub-agent): its hard refusals stand,
  // and nothing more is admitted here.
  const v = bridgeVerdict(policy, tool, input, ctx);
  return v.kind === 'refuse' ? v : unlisted(v.kind === 'allow' ? `${tool || 'This tool'} asked Codex for more than its sandbox gives.` : v.why);
}

/** D4 for one ask, read by the run kind (`policyAnswer`'s mapping, with no `unlisted: allow`). */
export function codexPolicyAnswer(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx, o: CodexAnswerOptions, ownerItemMessage: string): CodexPolicyAnswer {
  const v = codexBridgeVerdict(policy, tool, input, ctx, o);
  if (v.kind === 'allow') return { action: 'allow' };
  if (v.kind === 'refuse') return { action: 'deny', message: `Refused: ${v.why}` };
  if (policy.run === 'interactive') return { action: 'card' };
  if (policy.run === 'supervised') return { action: 'owner-item', message: `${v.why} ${ownerItemMessage}` };
  return { action: 'deny', message: `Refused: ${v.why} Finish without it, and say what you could not do.` };
}
