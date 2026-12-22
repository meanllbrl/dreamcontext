/**
 * What each unattended surface may do on Codex and on Antigravity (plan r5 §6, W4 Lane B; night
 * lane 2, 2026-11-02). One row per surface, read by the callers and pinned by
 * `permission-envelope.test.ts`: a run on another tool is never wider than the same surface on
 * Claude, and no Codex row ever reaches full access, because the owner's rule is that nothing
 * outside the vault opens up (Claude's `bypassPermissions` for an automation stays a Claude thing).
 *
 * Codex: `auto` = workspace-write on the project and its linked repos, network off, every approval
 * declined; `default` = read-only, every approval declined.
 *
 * Antigravity has no OS sandbox (policy.ts `instanceRuntimePolicy`): the agent asks before every
 * edit and command, and the bridge is what answers. `write` = the bridge says yes once the write
 * gate has proved it ran (session.ts `answeredUnattended`), and refuses what the gate leaves to the
 * owner: the same reach as Claude's `bypassPermissions` on these surfaces, never more. `read` = no
 * edit at all, and a command only when it is a plain read (`isPlainReadCommand`): Claude's
 * read-only tools.
 *
 * `null` = Claude only, with the reason. The caller refuses rather than running the row wider.
 *
 * Plan gemini-esitlik W1 Lane C: the Codex and Antigravity cells live in the adapters'
 * `capabilities.json` (`surfaces`), one cell per surface; this file is a façade over them until
 * W2 moves the callers onto the adapters. The Claude rule, the brain write path and `strict` stay
 * here. A cell's `mode` is the tool's mode; a `no` cell's `why` is the refusal.
 *
 * No Effect here: the runner, the server and the tests import it.
 */
import codexCapabilities from '../agent-runtime/adapters/codex/capabilities.json' with { type: 'json' };
import geminiCapabilities from '../agent-runtime/adapters/gemini/capabilities.json' with { type: 'json' };

export type HeadlessSurface =
  | 'automation' | 'agent' | 'light' | 'verdict' | 'sleep' | 'super-child'
  | 'board-agent' | 'task-step' | 'approval-question' | 'builder' | 'peer' | 'ask' | 'ask-write' | 'board-quick';

export interface HeadlessEnvelope {
  /** The rule this surface has on Claude. */
  readonly claude: string;
  /** Its Codex mode (policy.ts), or null when it stays on Claude. */
  readonly codex: 'auto' | 'default' | null;
  /** Its Antigravity flavour, or null when it stays on Claude. */
  readonly antigravity: 'write' | 'read' | null;
  /** The brain's MCP write path. */
  readonly brain: boolean;
  /** No MCP from the owner's Codex config and no web search: Claude runs this surface so too. */
  readonly strict?: boolean;
  readonly why?: string;
  /** Why Antigravity cannot run it, when it cannot: the agent's own limit. */
  readonly antigravityWhy?: string;
}

/** What stays here: the Claude rule, the brain write path, `strict`. */
const BASE: Readonly<Record<HeadlessSurface, Pick<HeadlessEnvelope, 'claude' | 'brain' | 'strict'>>> = {
  automation: { claude: 'bypassPermissions', brain: true },
  agent: { claude: 'bypassPermissions', brain: true },
  light: { claude: 'read-only tools', brain: false, strict: true },
  verdict: { claude: 'bypassPermissions, resumed', brain: true },
  sleep: { claude: 'bypassPermissions without WebFetch, WebSearch, MCP', brain: true, strict: true },
  'super-child': { claude: 'the project\'s MCP set, the chat mode', brain: true },
  'board-agent': { claude: 'read denies on credential folders', brain: false },
  'task-step': { claude: 'its level, a pinned session id', brain: false },
  'approval-question': { claude: 'plan mode, no orchestration tools', brain: false, strict: true },
  builder: { claude: 'allowlisted tools, forked sessions', brain: false },
  peer: { claude: 'auto, in the other project', brain: true },
  ask: { claude: 'read-only tools', brain: false, strict: true },
  'board-quick': { claude: 'dontAsk: read the brain\'s pages (not its secrets or private folders) and run `dreamcontext memory recall` on this vault only; no settings, no MCP, one JSON answer the server applies', brain: false, strict: true },
  'ask-write': { claude: 'acceptEdits in the project', brain: true, strict: true },
};

/** One adapter cell as `capabilities.json` writes it: `CapState & { mode?: string }`. */
interface SurfaceCell { readonly state?: unknown; readonly why?: unknown; readonly mode?: unknown }

function cellOf(file: unknown, surface: string): SurfaceCell | null {
  const surfaces = (file as { surfaces?: Record<string, unknown> } | null)?.surfaces;
  const cell = surfaces && typeof surfaces === 'object' ? surfaces[surface] : undefined;
  return cell && typeof cell === 'object' ? cell as SurfaceCell : null;
}

/** The cell's mode when the surface runs (`yes`, `partial`, `emulated`), else null. */
function modeOf<M extends string>(cell: SurfaceCell | null, allowed: readonly M[]): M | null {
  if (!cell || cell.state === 'no') return null;
  return typeof cell.mode === 'string' && (allowed as readonly string[]).includes(cell.mode) ? cell.mode as M : null;
}

const whyOf = (cell: SurfaceCell | null): string | undefined => (cell && typeof cell.why === 'string' && cell.why ? cell.why : undefined);

function envelopeRow(surface: HeadlessSurface): HeadlessEnvelope {
  const codexCell = cellOf(codexCapabilities, surface);
  const geminiCell = cellOf(geminiCapabilities, surface);
  const codex = modeOf(codexCell, ['auto', 'default'] as const);
  const antigravity = modeOf(geminiCell, ['write', 'read'] as const);
  const why = whyOf(codexCell);
  // A Gemini reason is the refusal only when the surface does not run there; a cell that is
  // missing altogether is a refusal too, never a wider run.
  const antigravityWhy = antigravity ? undefined : whyOf(geminiCell) ?? `${surface} has no Gemini cell in capabilities.json.`;
  return {
    claude: BASE[surface].claude,
    codex,
    antigravity,
    brain: BASE[surface].brain,
    ...(BASE[surface].strict ? { strict: true } : {}),
    ...(why ? { why } : {}),
    ...(antigravityWhy ? { antigravityWhy } : {}),
  };
}

export const HEADLESS_ENVELOPES: Readonly<Record<HeadlessSurface, HeadlessEnvelope>> = Object.freeze(
  Object.fromEntries((Object.keys(BASE) as HeadlessSurface[]).map((s) => [s, envelopeRow(s)])) as Record<HeadlessSurface, HeadlessEnvelope>,
);

export type HeadlessTool = 'codex' | 'antigravity';

/** This surface's mode on `tool`, or null when it stays on Claude. */
export function envelopeMode(surface: HeadlessSurface, tool: HeadlessTool): string | null {
  const row = HEADLESS_ENVELOPES[surface];
  if (!row) return null;
  return tool === 'antigravity' ? row.antigravity : row.codex;
}

/** Why `surface` cannot run on `tool`, or '' when it can. */
export function envelopeRefusal(surface: HeadlessSurface, tool: HeadlessTool): string {
  const row = HEADLESS_ENVELOPES[surface];
  if (!row) return `${surface} is not a headless surface.`;
  if (envelopeMode(surface, tool)) return '';
  return (tool === 'antigravity' ? row.antigravityWhy : row.why) ?? `${surface} runs on Claude only.`;
}

/** Programs a read-only run may start: each only prints. */
/** Not `tree` (`-o` writes a file) nor `file` (`-C` writes one): every name here has no flag that writes. */
export const READ_PROGRAMS: ReadonlySet<string> = new Set(['cat', 'head', 'tail', 'ls', 'grep', 'wc', 'pwd', 'stat', 'diff', 'find', 'echo', 'printf', 'true']);
/** The only paths a program may be named by: the system's own folders. */
export const SYSTEM_BIN = /^\/(?:usr\/)?bin\/([a-z]+)$/;
/** `find`'s flags that run a program or write a file. */
export const FIND_RUNS_OR_WRITES = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/;
/** `sed -n '<a>[,<b>]p' <files>`: only prints. */
export const isSedPrint = (words: readonly string[]): boolean =>
  words[0] !== undefined && words[1] === '-n' && /^\d+(?:,\d+)?p$/.test(words[2] ?? '') && words.slice(3).every((w) => !w.startsWith('-'));
/** `git` and `dreamcontext` subcommands that only read. */
const READ_GIT = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame']);
/** Not `snapshot` (it counts trigger firings into `.sleep.json`), `roadmap` (it rewrites the board file)
 *  nor `automations list|show` (they repair `.gitignore` first). */
export const READ_DC = /^(?:memory recall|knowledge (?:index|show|list|read)|tasks (?:list|show|get)|features (?:list|show)|bookmark list|changelog list|insights? (?:list|show)|lab (?:list|show)|theses list|peer list|super (?:read|jobs|status)|agents (?:list|show)|--version|--help)\b/;

/**
 * `c` cut at its unquoted `&&`, `||`, `;` and `|` into commands of words, quotes taken off; null
 * when anything else could run or write: an unquoted redirect, `$`, backtick, backslash, bracket
 * or newline, a `$` / backtick / backslash inside double quotes, an unclosed quote, a lone `&`.
 * Single quotes hold everything literally, as the shell does.
 */
export function plainCommands(c: string): string[][] | null {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let q: "'" | '"' | null = null;
  const endWord = () => { if (inWord) words.push(word); word = ''; inWord = false; };
  const endCommand = (): boolean => { endWord(); if (!words.length) return false; out.push(words); words = []; return true; };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]!;
    if (q) {
      if (ch === q) { q = null; continue; }
      if (q === '"' && (ch === '$' || ch === '`' || ch === '\\')) return null;
      word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { q = ch; inWord = true; continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if ((ch === '&' && c[i + 1] === '&') || (ch === '|' && c[i + 1] === '|')) { if (!endCommand()) return null; i++; continue; }
    if (ch === ';' || ch === '|') { if (!endCommand()) return null; continue; }
    if (/[&<>`$\\\n\r(){}]/.test(ch)) return null;
    word += ch;
    inWord = true;
  }
  if (q || !endCommand()) return null;
  return out;
}

/** One command that only reads: a reading program, and none of its flags that write or run. */
function readsOnly(words: readonly string[]): boolean {
  // `X=/bin/cat rm -rf ~` is an assignment and then `rm`: a first word with `=` is never a program
  // name, and a path is only one of the system's own (`/bin/cat`), never `./cat` or `/tmp/x/cat`.
  const first = words[0]!;
  if (first.includes('=')) return false;
  const sys = first.match(SYSTEM_BIN);
  if (first.includes('/') && !sys) return false;
  const prog = sys ? sys[1]! : first;
  if (READ_PROGRAMS.has(prog)) return !(prog === 'find' && words.some((w) => FIND_RUNS_OR_WRITES.test(w)));
  // `sed -n '<a>,<b>p' <files>` only prints; any other script (`w`, `e`, `-i`) is refused.
  if (prog === 'sed') return isSedPrint(words);
  // The flags that force a diff driver or textconv are refused; one the owner set in git config
  // still runs, and a read-only run cannot write git config.
  if (prog === 'git') return READ_GIT.has(words[1] ?? '') && !words.some((w) => /^--output\b|^-o|^--ext-diff\b|^--textconv\b/.test(w));
  if (prog === 'dreamcontext') return READ_DC.test(words.slice(1).join(' '));
  return false;
}

/**
 * True when `command` only reads: one plain reading program, or several chained with `&&`, `||`,
 * `;` or `|` (Codex chains its reads: a real turn sent `sed -n '1,240p' a && printf '\\n---\\n' &&
 * sed -n '1,80p' b`), each of them a reading program, with no redirect, no substitution and no
 * flag that writes (`find -delete`, `-exec`). Anything else is refused on a read-only run, a
 * sentence-shaped false refusal being far cheaper than a write.
 */
export function isPlainReadCommand(command: string): boolean {
  let c = command.trim();
  // Codex runs every command as `/bin/zsh -lc "<command>"`: judge the command inside. Inside the
  // double-quoted form nothing may expand: no `$` or backtick anywhere in it.
  const wrapped = c.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(?:'([^']*)'|"([^"]*)")$/);
  if (wrapped) {
    if (wrapped[2] !== undefined && /[$`]/.test(wrapped[2])) return false;
    c = (wrapped[1] ?? wrapped[2] ?? '').trim();
  }
  if (!c) return false;
  const commands = plainCommands(c);
  return !!commands && commands.length <= 8 && commands.every(readsOnly);
}

export interface CodexRunArgs {
  readonly surface: HeadlessSurface;
  readonly prompt: string;
  /** The tool the turn runs on. Absent = Codex. */
  readonly tool?: HeadlessTool;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly account?: string | null;
  /** The run removes its own session when it ends. */
  readonly ephemeral?: boolean;
  /** A native thread to continue. */
  readonly resume?: string | null;
  readonly extraRoots?: readonly string[];
  /** The turn in a file instead of argv (a quick edit's ~60k prompt is past Windows' 32k cap). */
  readonly promptFile?: string;
}

/** `dreamcontext t3-run …`, after the CLI's path. The prompt rides whole in one `=` argument, so a
 *  prompt that starts with a dash is still its value. */
export function codexRunArgs(a: CodexRunArgs): string[] {
  const out = ['t3-run', '--surface', a.surface, a.promptFile ? `--prompt-file=${a.promptFile}` : `--prompt=${a.prompt}`];
  if (a.tool === 'antigravity') out.push('--tool', 'antigravity');
  if (a.model) out.push('--model', a.model);
  if (a.effort) out.push('--effort', a.effort);
  if (a.account) out.push('--account', a.account);
  if (a.ephemeral) out.push('--ephemeral');
  if (a.resume) out.push('--resume', a.resume);
  // Last: `--extra-root` takes every value after it.
  if (a.extraRoots?.length) out.push('--extra-root', ...a.extraRoots);
  return out;
}

/** The same command for either tool: what every runner calls. */
export const toolRunArgs = (a: CodexRunArgs & { tool: HeadlessTool }): string[] => codexRunArgs(a);

/** A Claude alias or id means nothing to Codex: the account's own default answers instead. */
export function codexModelOf(model: string | null | undefined): string | null {
  if (!model) return null;
  return /^(opus|sonnet|haiku|fable|claude)\b/i.test(model) ? null : model;
}

/** The same for any tool: a Claude name never reaches another vendor. */
export const toolModelOf = codexModelOf;
