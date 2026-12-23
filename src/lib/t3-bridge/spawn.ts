/**
 * The chat server's side of a bridge pane: the login-shell line that starts the bridge child, and
 * which thread a reopened pane resumes. No Effect here (the server imports it on every spawn).
 */
import { homedir } from 'node:os';
import { codexCachedModels, codexDefaultModel } from './registry.js';
import { isOpenRouterId } from '../model-id.js';
import { CODEX_THREAD_RE, codexThreadOwnership } from './codex-threads.js';
import { isCodexAccountId } from './accounts.js';
import { isInstanceAccountId, isInstanceTool, type InstanceTool } from '../instance-accounts.js';
import { instanceThreadAccount } from './instance-threads.js';

/** A path that may sit inside double quotes in a login-shell script: no quote, `$`, backtick or backslash. */
export function isScriptSafePath(p: string): boolean {
  return p.length > 0 && p.length < 1024 && /^\/[A-Za-z0-9._\/ +@,=-]*$/.test(p);
}

/**
 * The same question on win32, where the bridge child is started with an argv array and no shell
 * ({@link bridgeChatCommand}): a drive-absolute path with no double quote, line break or NUL. Any
 * letter passes (`C:\Users\Öğretmen\…`); the POSIX allowlist refused every Windows path, so every
 * Codex and Antigravity pane on Windows was refused before it started.
 */
export function isWin32ArgvSafePath(p: string): boolean {
  return p.length > 0 && p.length < 1024 && /^[A-Za-z]:[\\/][^"\r\n\0]*$/u.test(p);
}

const pathSafeFor = (platform: NodeJS.Platform) => (platform === 'win32' ? isWin32ArgvSafePath : isScriptSafePath);

const TOKEN_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PANE_RE = /^[0-9a-f-]{36}$/i;

export interface BridgeScriptInput {
  /** `claude` = T3's Claude driver, behind the Claude engine setting. */
  readonly tool: 'codex' | 'claude' | InstanceTool;
  readonly model: string;
  readonly effort: string;
  readonly mode: string;
  readonly pane: string;
  readonly resume: string;
  /** The Claude briefing argv pair (`--append-system-prompt-file <path>`), reused as the briefing. */
  readonly briefingArg: readonly string[];
  /** Folders a sandboxed turn may also write (linked code repos). */
  readonly extraRoots?: readonly string[];
  /** A non-#0 Codex account (plan r5 §4b). */
  readonly account?: string;
  /** An earlier thread whose end a fresh thread carries (a move to another account). */
  readonly carry?: string;
  /** A Super child's lean MCP subset (`{ mcpServers }`, written by lean-mcp.ts). */
  readonly mcpConfig?: string;
  /** A Super child: nothing else from the owner's Codex config (launch.ts `codexStrictArgs`). */
  readonly strictMcp?: boolean;
  /** The owner's MCP servers from the app's stores (a normal chat). */
  readonly storeMcp?: boolean;
  /** A Super child on a tool with no sandbox. */
  readonly unattended?: boolean;
  readonly node?: string;
  readonly cli?: string;
  readonly home?: string;
}

/** `exec "<node>" "<cli>" t3-chat …` for `chatSpawnCommand`, or null when a path is not safe. */
export function bridgeChatScript(i: BridgeScriptInput): string | null {
  const c = bridgeChatCommand(i, 'darwin');
  return c ? `exec ${[c.file, ...c.args].map((a) => `"${a}"`).join(' ')}` : null;
}

/**
 * The bridge child as a program and its argv: what win32 spawns directly (no login shell there,
 * see `chatSpawnCommand`), and what the POSIX script quotes. Null when a path is not safe for
 * `platform`'s way of starting it.
 */
export function bridgeChatCommand(i: BridgeScriptInput, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } | null {
  const safe = pathSafeFor(platform);
  const node = i.node ?? process.execPath;
  const cli = i.cli ?? (process.env.DREAMCONTEXT_CLI || process.argv[1] || '');
  if (!safe(node) || !safe(cli)) return null;
  // No model asked for: the account's own default (config.toml), else the first model Codex
  // cached for this login. Never a guessed id (a ChatGPT login refuses unknown models).
  // An OpenRouter id (`vendor/model`) runs only on Codex (D1); it has a `/`, so TOKEN_RE alone would drop it
  // and the chat would silently run on the account's default model.
  const model = TOKEN_RE.test(i.model) || (i.tool === 'codex' && isOpenRouterId(i.model)) ? i.model : i.tool === 'claude' || isInstanceTool(i.tool) ? null : codexDefaultModel(i.home ?? homedir()) ?? codexCachedModels(i.home ?? homedir())[0]?.id ?? null;
  const briefIdx = i.briefingArg.indexOf('--append-system-prompt-file');
  const briefing = briefIdx >= 0 ? i.briefingArg[briefIdx + 1] ?? '' : '';
  const args = ['t3-chat', '--tool', i.tool, '--mode', TOKEN_RE.test(i.mode) ? i.mode : 'default'];
  if (model) args.push('--model', model);
  if (TOKEN_RE.test(i.effort)) args.push('--effort', i.effort);
  if (PANE_RE.test(i.pane)) args.push('--pane', i.pane);
  if (isInstanceTool(i.tool) ? TOKEN_RE.test(i.resume) : CODEX_THREAD_RE.test(i.resume)) args.push('--resume', i.resume);
  if (briefing && safe(briefing)) args.push('--briefing-file', briefing);
  // A root that is not shell-safe is left out, never quoted around: the sandbox only gets narrower.
  const roots = (i.extraRoots ?? []).filter(safe);
  if (i.tool === 'codex' && i.account && isCodexAccountId(i.account)) args.push('--account', i.account);
  if (isInstanceTool(i.tool) && i.account && isInstanceAccountId(i.account)) args.push('--account', i.account);
  if (isInstanceTool(i.tool) && i.carry && TOKEN_RE.test(i.carry)) args.push('--carry', i.carry);
  if ((i.tool === 'codex' || isInstanceTool(i.tool)) && i.mcpConfig && safe(i.mcpConfig)) args.push('--mcp-config', i.mcpConfig);
  if (i.tool === 'codex' && i.strictMcp) args.push('--strict-mcp');
  if ((i.tool === 'codex' || isInstanceTool(i.tool)) && i.storeMcp && !i.strictMcp) args.push('--store-mcp');
  if (isInstanceTool(i.tool) && i.unattended) args.push('--unattended');
  // Last: `--extra-root` takes every value after it.
  if (roots.length) args.push('--extra-root', ...roots);
  return { file: node, args: [cli, ...args] };
}

/**
 * The thread a reopened bridge pane resumes: the one the tab map recorded for it, only when it
 * is this project's (a foreign or unresolvable thread is never resumed) and no live pane holds it.
 * '' = start a fresh thread.
 */
export function bridgeResumeTarget(o: {
  tool: 'codex' | InstanceTool;
  mapped: string;
  resumeId: string;
  projectRoot: string;
  held: ReadonlySet<string>;
  codexHome?: string;
  /** The account this open runs on, and the one the tab map says holds the thread: a thread
   *  lives in one account's private profile. */
  accountId?: string;
  mappedAccount?: string;
  home?: string;
}): string {
  // These tools' threads live in the account's private profile, with no cwd we could read: a thread
  // is resumed from this project's tab map, or from its own file, which names project and account.
  if (isInstanceTool(o.tool)) {
    const account = o.accountId || 'primary';
    // Not in the tab map any more (pruned, or the pane moved on): a History row names its thread,
    // which is taken only when its own file says it is this project's, on this account.
    const thread = o.mapped || (instanceThreadAccount(o.resumeId, o.projectRoot, o.home ?? homedir()) === account ? o.resumeId : '');
    if (o.mapped && (o.mappedAccount || 'primary') !== account) return '';
    // A live pane holds its pane id, not its thread: a second open would be a second writer.
    if (o.held.has(o.resumeId)) return '';
    return TOKEN_RE.test(thread) && !o.held.has(thread) ? thread : '';
  }
  for (const c of [o.mapped, o.resumeId]) {
    if (!c || !CODEX_THREAD_RE.test(c) || o.held.has(c)) continue;
    if (codexThreadOwnership(c, o.projectRoot, o.codexHome) === 'owned') return c;
  }
  return '';
}
