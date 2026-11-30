/**
 * The write gate on Antigravity: our PreToolUse hook in the account profile's `config/hooks.json`.
 * Measured on agent 1.4.1 with a real turn (2026-11-01):
 *  - the agent runs it before every tool, in every mode, Bypass included; a `deny` stops a shell write
 *    and the agent's own file tools; no trust step, because it is the global file (GEMINI_HOME);
 *  - it fails closed: a hook that exits non-zero, times out or prints something not JSON is a deny.
 *    Empty stdout is an allow;
 *  - a project's `.agents/hooks.json` cannot take it away: a hook of the same name with `enabled:
 *    false` loses to the global file, and an `allow` from it does not stop ours running. Untrusted,
 *    that file is suppressed and the agent asks the owner first (a card, or nobody, for a child);
 *  - `command` is split by `shlex` and run with no shell, in the project's folder.
 *
 * There is no way to ask the agent which hooks it loaded, so readiness is the file plus the hook
 * answering, and a Super child also proves the gate ran before anything it does is allowed (the beat).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { anchors, dropHeredocBodies, expandHome, segmentsOf, shellReadings } from '../../../agents/member-file-guard.js';
import { antigravityProfileDir } from '../../../antigravity-accounts.js';
import { resolveContextRoot } from '../../../context-path.js';
import { plainCommands } from '../../../t3-bridge/headless-envelope.js';
// `policy.ts` imports this module back (`movesGuardedPlace`); both sides use the other's names only
// inside functions, so the cycle is harmless under ESM.
// The answerer's own rules are reused, so the bridge and this hook hold ONE root rule and ONE
// allowlist rule (S9: enforced in one way, at two places).
import { SUPER_CREW_SURFACES, geminiWriteRoots as bridgeWriteRoots, isUnderDreamcontextHome, shellAllowMatch } from '../../../t3-bridge/policy.js';
// The light core only: the gate hook loads this module on every tool call (never `agent-runtime/index.js`).
import type { DeniedKind, SurfacePolicy } from '../../contract.js';
import { agentPlaces, isCodeConfigPath, isGeminiRead, pathValuesOf, readDeniedPath, callRunFoldersInScope, treeHoldsDenied, writeAllowForms } from '../../core/surface-policy.js';

export const ANTIGRAVITY_GATE_NAME = 'dreamcontext-gate';
/** The hook touches this file each time it runs, so a child can prove it did. */
export const GATE_BEAT_ENV = 'DREAMCONTEXT_GATE_BEAT';
const GATE_TIMEOUT_SECONDS = 15;

/** One argument for the agent's `shlex.split` (no shell runs it). */
const shlexQuote = (word: string): string => `'${word.replace(/'/g, `'"'"'`)}'`;

export function antigravityGateCommand(node: string, cli: string): string {
  return [node, cli, 'hook', 'pre-tool-use', '--format', 'antigravity'].map(shlexQuote).join(' ');
}

export const antigravityHooksFile = (accountId: string, home: string = homedir()): string =>
  join(antigravityProfileDir(accountId, home), 'config', 'hooks.json');

const nearestReal = (abs: string): string => {
  for (let at = abs, rest = ''; ; rest = `/${basename(at)}${rest}`, at = dirname(at)) {
    try { return realpathSync.native(at) + rest; } catch { if (dirname(at) === at) return abs; }
  }
};

/**
 * The gate's hook file, or a folder that holds it, in any account's profile, however it is spelled:
 * `..`, a link, another case. The agent must not change its own gate, or move it away.
 */
export function isAntigravityGateFile(path: string): boolean {
  const gate = /\/providers\/antigravity\/[0-9a-f]{64}(?:\/config(?:\/hooks\.json)?)?$/;
  const abs = resolve(path.replace(/\\/g, '/'));
  return gate.test(lower(abs)) || gate.test(lower(nearestReal(abs)));
}

/** One spelling to compare: forward slashes (on Windows `resolve` and `realpath` answer with
 *  backslashes, and every rule here is written with `/`), lower case, no trailing slash. */
function lower(p: string): string { return p.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') || '/'; }
/** The gate's folders by name, in any HOME: up to and including `.dreamcontext`. */
const GATE_CHAIN = /\/\.dreamcontext(?:\/t3(?:\/state(?:\/providers(?:\/antigravity)?)?)?)?$/;
/** Any brain's token folder or file, by name. */
const TOKEN_CHAIN = /\/_dream_context\/marketing(?:\/\.env)?$/;
/** The one guarded root (plan npmsiz-beta C7′): everything a runner outside the app executes or
 *  loads as code lives in `~/.dreamcontext/bin/` (launcher, run copy, tools) or is one of its
 *  records. Fixed by name, never read from a record. `dreamc~1` is the Windows short name. */
const BIN_CHAIN = /\/(?:\.dreamcontext|dreamc~\d)\/(?:bin(?:\/.*)?|app-cli\.json|update-channel\.json|agents\.json)$/;
/** A spelling names a protected place (the gate's folders, a token folder or file, the guarded
 *  root), in any separator and case. Exported for the unit test, which pins it on Windows spellings. */
export const guardedByName = (p: string): boolean => GATE_CHAIN.test(lower(p)) || TOKEN_CHAIN.test(lower(p)) || BIN_CHAIN.test(lower(p));
const aboveOrSelf = (dir: string, file: string): boolean => dir === '/' || file === dir || file.startsWith(`${dir}/`);

/**
 * Is `abs` a protected file, or a folder above one? Protected: the token file (`_dream_context/
 * marketing/.env`, this project's and any brain's by name) and the gate's hook file with its folders
 * up to and including `.dreamcontext`. Moving, removing or copying over such a place takes the file
 * with it, so the rule is on the place, not on the file's own name.
 */
function holdsGuarded(abs: string, cwd: string): boolean {
  const spelled = [lower(resolve(abs)), lower(nearestReal(resolve(abs)))];
  if (isAntigravityGateFile(abs) || spelled.some(guardedByName)) return true;
  const root = resolveContextRoot(cwd);
  if (!root) return false;
  const token = lower(join(nearestReal(root), 'marketing', '.env'));
  return spelled.some((p) => aboveOrSelf(p, token));
}

const MOVERS = new Set(['mv', 'rm', 'rmdir', 'unlink', 'cp', 'ln', 'rsync', 'ditto']);
// Archive unpackers (tar, unzip, 7z, cpio …) are NOT judged here: reading every spelling of where
// they land, and their absolute-path modes, did not close in three review rounds, so the owner
// moved it to its own follow-up (2026-11-15). A path in a variable passes the same way.
/** A folder that is `~/.dreamcontext`, or above it: a tree landing there can reach the guarded root. */
const aboveRoot = (dir: string, home: string): boolean => {
  const d = lower(nearestReal(resolve(dir)));
  return [lower(join(home, '.dreamcontext')), lower(join(nearestReal(home), '.dreamcontext'))].some((r) => aboveOrSelf(d, r));
};
const LEADERS = new Set(['sudo', 'command', 'exec', 'env', 'time', 'nohup', 'nice', 'timeout']);
const isDir = (p: string): boolean => { try { return lstatSync(nearestReal(p)).isDirectory(); } catch { return false; } };

/** A shell move, removal or copy whose source, or the place it lands, holds a protected file. */
function shellMovesGuarded(command: string, cwd: string, home: string): boolean {
  const dirs = anchors(command, cwd.replace(/\\/g, '/'), home);
  return segmentsOf(dropHeredocBodies(command)).some((segment) => shellReadings(segment).some((reading) => {
    const words = reading.filter(Boolean);
    while (words.length > 0 && (LEADERS.has(words[0]) || /^[A-Za-z_]\w*=/.test(words[0]) || /^-|^\d+[smhd]?$/.test(words[0]))) words.shift();
    if (words[0] === 'git' && (words[1] === 'mv' || words[1] === 'rm')) words.shift();
    const verb = (words[0] ?? '').split('/').pop() ?? '';
    if (!MOVERS.has(verb)) return false;
    const operands = words.slice(1).flatMap((w) => (w.startsWith('--') && w.includes('=') ? [w.slice(w.indexOf('=') + 1)] : w.startsWith('-') ? [] : [w]));
    const places = (word: string): string[] => {
      const raw = expandHome(word.replace(/\\/g, '/'), home);
      return isAbsolute(raw) ? [raw] : dirs.map((d) => resolve(d, raw));
    };
    const guarded = (word: string): boolean => places(word).some((p) => holdsGuarded(p, cwd));
    if (verb.startsWith('rm') || verb === 'unlink' || operands.length < 2) return operands.some(guarded);
    const dest = operands[operands.length - 1];
    const sources = operands.slice(0, -1);
    if (sources.some(guarded)) return true;
    // Into a folder a copy lands at folder/name, or on the folder itself for `src/` and `src/.`.
    return places(dest).some((d) => (!isDir(d) ? holdsGuarded(d, cwd) : sources.some((src) => {
      // `ditto src dst` always copies the contents, like `cp -R src/. dst`.
      const contents = verb === 'ditto' || /\/\.?$/.test(src) || src === '.';
      if (contents && aboveRoot(d, home)) return true;
      return holdsGuarded(contents ? d : join(d, basename(src.replace(/\/+$/, ''))), cwd);
    })));
  }));
}

const CLAUDE_READS = new Set(['Read', 'Glob', 'Grep', 'LS']);
const CLAUDE_WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function stringsIn(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return value.length <= 1024 && !value.includes('\n') ? [value] : [];
  if (!value || typeof value !== 'object' || depth > 4) return [];
  return Object.values(value as Record<string, unknown>).flatMap((v) => stringsIn(v, depth + 1));
}

/**
 * THE rule, for the hook and for the unattended layer alike: a move, rename, delete or copy-over
 * whose source or destination is a protected file or any folder above it is refused. The shell is
 * read for `mv`, `rm`, `cp`, `ln`, `rsync`; a file tool by its path; a tool this gate does not know,
 * by every string it carries (its project folder and above excepted, so a `.` stays a `.`).
 */
export function movesGuardedPlace(tool: string, input: Record<string, unknown>, cwd: string, home: string = homedir()): boolean {
  if (tool === 'Bash') return typeof input.command === 'string' && shellMovesGuarded(input.command, cwd, home);
  if (READ_TOOLS.has(tool) || CLAUDE_READS.has(tool)) return false;
  const at = (s: string): string => { const raw = expandHome(s.replace(/\\/g, '/'), home); return isAbsolute(raw) ? raw : resolve(cwd, raw); };
  // The file the tool acts on, judged strictly: that place itself, or any folder above a guarded file.
  const path = ['file_path', ...PATH_KEYS].map((k) => input[k]).find((v): v is string => typeof v === 'string' && !!v);
  if (path && holdsGuarded(at(path), cwd)) return true;
  // Every OTHER place it names (P3: never only the first key) is judged by the rule an unknown
  // tool's strings always had: a guarded place by name, or one above a guarded file that is not
  // the project folder or above it. A `.`, a `root: <project>` or a `Cwd` is not a move of the
  // project (a delete of the project itself is the file tool's own path, judged above).
  const here = lower(nearestReal(resolve(cwd)));
  const guardedOther = (s: string): boolean => {
    const abs = at(s);
    if (!holdsGuarded(abs, cwd)) return false;
    const p = lower(nearestReal(resolve(abs)));
    return GATE_CHAIN.test(p) || TOKEN_CHAIN.test(p) || BIN_CHAIN.test(p) || isAntigravityGateFile(abs) || !aboveOrSelf(p, here);
  };
  // A write tool: its path-like values under any key, content keys skipped (`pathValuesOf`).
  // Claude's own content keys (`content`, `new_string`, `old_string`, `edits`) are text, never a place.
  if (WRITE_TOOLS.has(tool) || CLAUDE_WRITES.has(tool)) {
    const { content: _c, new_string: _n, old_string: _o, edits: _e, ...places } = input;
    return pathValuesOf(places).some(guardedOther);
  }
  // A tool this gate does not know: every string it carries.
  return stringsIn(input).some(guardedOther);
}

const READ_VERBS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'wc', 'ls', 'stat', 'file', 'diff', 'cd', 'echo', 'pwd', 'true']);
const GUARDED_WORDS = new RegExp([
  /\/providers\/antigravity\//.source,
  /\bconfig\/+hooks\.json\b/.source,
  /marketing\b[\s\S]*\.env\b/.source,
  // C7′: the guarded root and its records in any separator (`$HOME`, `~`, `$env:USERPROFILE`,
  // `%USERPROFILE%`, `\\?\\` all end in this), the Windows short name, and the commands that write it.
  /(?:\.dreamcontext|dreamc~\d)[\\/]+(?:bin\b|app-cli\.json|update-channel\.json|agents\.json)/.source,
  /\bapp-cli\.json\b|\bupdate-channel\.json\b/.source,
  /\binstall-launcher\b|\buninstall-cleanup\b|\bapp\s+channel\b/.source,
].join('|'), 'i');
/** PowerShell and Windows tree copies into the home folder itself, where they can land in the
 *  guarded root without naming it (archive unpackers are the follow-up's, see MOVERS). */
const PS_TREE_INTO_HOME = /(?:^|[;|&\n(]|\$\()\s*(?:copy-item|cpi|robocopy|xcopy)\b[^;|&\n]*?(?:\$home|\$env:userprofile|\$env:homepath|%userprofile%|~)(?:[\\/]+(?:\.dreamcontext)?)?[\\/]*["']?(?=\s|$|;|\|)/i;

/**
 * This agent has no sandbox, so for the token file and its own gate the shell is judged by what it
 * names: a command that names either passes only as plain reads with no redirect. Stricter than the
 * member-file reading, which must not refuse a sentence; a path in a variable still passes.
 */
export function shellTouchesGuarded(command: string): boolean {
  if (PS_TREE_INTO_HOME.test(command)) return true;
  if (!GUARDED_WORDS.test(command)) return false;
  if (/>/.test(command)) return true;
  return command.split(/&&|\|\||[;|\n]/).some((part) => !READ_VERBS.has((part.trim().split(/\s+/)[0] ?? '').split('/').pop() ?? ''));
}

const plainDir = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

function readHooks(file: string): Record<string, unknown> {
  try {
    if (!lstatSync(file).isFile()) return {};
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export type GateResult = { ok: true } | { ok: false; reason: string };

/** Put our hook in this account's profile as a chat opens; another named hook in the file stays. */
export function syncAntigravityGate(accountId: string, o: { node: string; cli: string; home?: string }): GateResult {
  if (!o.node || !o.cli) return { ok: false, reason: 'the path of dreamcontext is not known' };
  const home = o.home ?? homedir();
  const profile = antigravityProfileDir(accountId, home);
  const config = join(profile, 'config');
  const file = join(config, 'hooks.json');
  try {
    mkdirSync(config, { recursive: true, mode: 0o700 });
    if (!plainDir(profile) || !plainDir(config)) return { ok: false, reason: 'the profile folder is not a plain folder' };
    const hooks = readHooks(file);
    const wanted = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: antigravityGateCommand(o.node, o.cli), timeout: GATE_TIMEOUT_SECONDS }] }] };
    const text = `${JSON.stringify({ ...hooks, [ANTIGRAVITY_GATE_NAME]: wanted }, null, 2)}\n`;
    let held = '';
    try { held = lstatSync(file).isFile() ? readFileSync(file, 'utf-8') : ''; } catch { /* not there yet */ }
    if (held === text) return { ok: true };
    // By rename: it replaces a link planted here instead of writing through it.
    const staged = `${file}.${process.pid}.tmp`;
    writeFileSync(staged, text, { mode: 0o600 });
    try {
      renameSync(staged, file);
    } catch (err) {
      rmSync(staged, { force: true });
      throw err;
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String((err as Error)?.message ?? err).slice(0, 200) };
  }
}

/** Does the hook itself refuse what it must? A call that writes nothing: it only asks. */
function hookRefuses(cwd: string, node: string, cli: string, home: string): boolean {
  const probe = { toolCall: { name: 'create_file', args: { TargetFile: join(home, '.dreamcontext', 'agents', 'gate-check.md') } }, workspacePaths: [cwd] };
  const r = spawnSync(node, [cli, 'hook', 'pre-tool-use', '--format', 'antigravity'], { cwd, input: JSON.stringify(probe), env: { ...process.env, [GATE_BEAT_ENV]: '' }, encoding: 'utf-8', timeout: GATE_TIMEOUT_SECONDS * 1000 });
  try {
    return r.status === 0 && (JSON.parse(r.stdout) as { decision?: unknown }).decision === 'deny';
  } catch {
    return false;
  }
}

/** What is missing for a child with nobody watching, in the owner's words; null when ready. */
export function antigravityGateGap(cwd: string, o: { node: string; cli: string; accountId?: string | null; home?: string; hookAnswers?: (cwd: string) => boolean }): string | null {
  const home = o.home ?? homedir();
  const accountId = o.accountId || 'primary';
  const synced = syncAntigravityGate(accountId, { node: o.node, cli: o.cli, home });
  if (!synced.ok) return `dreamcontext could not put its gate hook in this Antigravity account: ${synced.reason}.`;
  const file = antigravityHooksFile(accountId, home);
  if (!existsSync(file) || !readFileSync(file, 'utf-8').includes(ANTIGRAVITY_GATE_NAME)) return 'dreamcontext\'s gate hook is not in this Antigravity account.';
  return (o.hookAnswers ?? ((at) => hookRefuses(at, o.node, o.cli, home)))(cwd) ? null : 'dreamcontext\'s gate hook did not refuse a test write.';
}

export const NO_ANTIGRAVITY_GATE = 'Antigravity would run here without the gate on marketing tokens and agent files, so no child starts.';

// ─── Tool names and path keys (pinned in antigravity-gate.test.ts; W4's live turn re-pins them) ──

/** Tools that only talk to the owner or end the turn: no policy field governs them. */
export const GEMINI_BENIGN_TOOLS: ReadonlySet<string> = new Set(['ask_question', 'finish', 'task_boundary', 'notify_user', 'command_status', 'read_terminal']);
/** Read one file. */
export const GEMINI_FILE_READ_TOOLS: ReadonlySet<string> = new Set(['view_file', 'view_file_outline', 'view_code_item']);
/** List one folder (a tree only with `Recursive: true`). */
export const GEMINI_LIST_TOOLS: ReadonlySet<string> = new Set(['list_directory', 'list_dir']);
/** Search a tree. */
export const GEMINI_SEARCH_TOOLS: ReadonlySet<string> = new Set(['search_directory', 'find_file', 'grep_search', 'find_by_name', 'codebase_search']);
/** Reach the network. A tool whose name starts with `browser` (or holds `_browser`) is one too. */
export const GEMINI_NETWORK_TOOLS: ReadonlySet<string> = new Set(['read_url_content', 'search_web', 'generate_image']);
/** Start or define a sub-agent. `browser_subagent` is both a sub-agent and the network. */
export const GEMINI_SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['invoke_subagent', 'define_subagent', 'browser_subagent']);
/** Change a file. */
export const GEMINI_WRITE_TOOLS: ReadonlySet<string> = new Set(['create_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'delete_file']);
/** Run a command (`run_command {CommandLine, Cwd}`), or type into one already running. */
export const GEMINI_SHELL_TOOLS: ReadonlySet<string> = new Set(['run_command', 'send_command_input']);

const READ_TOOLS: ReadonlySet<string> = new Set([...GEMINI_FILE_READ_TOOLS, ...GEMINI_LIST_TOOLS, ...GEMINI_SEARCH_TOOLS, ...GEMINI_NETWORK_TOOLS, ...GEMINI_BENIGN_TOOLS]);
const WRITE_TOOLS: ReadonlySet<string> = new Set([...GEMINI_WRITE_TOOLS, 'run_command']);
/** The keys a write tool names its file by. */
const PATH_KEYS = ['TargetFile', 'FilePath', 'Path', 'path', 'file_path', 'AbsolutePath'];
/** The keys a read, list or search tool names its file or root by (PATH_KEYS was written for writes). */
export const GEMINI_READ_PATH_KEYS: readonly string[] = ['AbsolutePath', 'TargetFile', 'FilePath', 'DirectoryPath', 'SearchPath', 'SearchDirectory', 'Directory', 'Path', 'path', 'file_path'];

export type GeminiToolKind = 'benign' | 'read' | 'list' | 'search' | 'network' | 'subagent' | 'mcp' | 'write' | 'shell' | 'unknown';

const isBrowserTool = (name: string): boolean => /^browser(?:_|$)|_browser(?:_|$)/.test(name) && name !== 'browser_subagent';
/** An MCP tool as the agent names it (`mcp_<server>_<tool>`, `mcp__<server>__<tool>`). */
const isMcpTool = (name: string): boolean => /^mcp_/i.test(name);

/** What kind of call a Gemini tool name is; a name nothing here knows is `unknown`. */
export function geminiToolKind(name: string): GeminiToolKind {
  if (GEMINI_BENIGN_TOOLS.has(name)) return 'benign';
  if (GEMINI_FILE_READ_TOOLS.has(name)) return 'read';
  if (GEMINI_LIST_TOOLS.has(name)) return 'list';
  if (GEMINI_SEARCH_TOOLS.has(name)) return 'search';
  if (GEMINI_SUBAGENT_TOOLS.has(name)) return 'subagent';
  if (GEMINI_NETWORK_TOOLS.has(name) || isBrowserTool(name)) return 'network';
  if (isMcpTool(name)) return 'mcp';
  if (GEMINI_WRITE_TOOLS.has(name)) return 'write';
  if (GEMINI_SHELL_TOOLS.has(name)) return 'shell';
  return 'unknown';
}

export interface GateCall { readonly toolName: string; readonly toolInput: Record<string, unknown>; readonly cwd: string }

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * What a write carries, in the Claude shape the content gates read (the Excalidraw gate): a whole
 * file as `content`, a replacement as `new_string`, several as `edits`. Measured: `create_file
 * {TargetFile, CodeContent}`; the replace tools' chunk keys follow the agent's own names.
 */
function writeContentOf(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const whole = str(args.CodeContent) ?? str(args.Content) ?? str(args.content);
  if (whole !== undefined && (name === 'create_file' || name === 'write_to_file')) return { content: whole };
  const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : null;
  if (chunks) {
    const edits = chunks.map((c) => (c && typeof c === 'object' ? str((c as Record<string, unknown>).ReplacementContent) : undefined))
      .filter((s): s is string => s !== undefined).map((s) => ({ new_string: s }));
    if (edits.length) return { edits };
  }
  const one = str(args.ReplacementContent) ?? str(args.NewContent) ?? whole;
  return one !== undefined ? { new_string: one } : {};
}

/**
 * A tool call from the agent's hook input, in the Claude shape the gates read. Measured:
 * `run_command {CommandLine, Cwd}`, `create_file {TargetFile, CodeContent}` and `edit_file
 * {TargetFile}`. A write keeps its content (the Excalidraw gate reads it). A tool we do not know
 * that names a path is read as a write, so a new write tool is judged, never waved through.
 */
export function antigravityCallAsClaude(input: Record<string, unknown>): GateCall | null {
  const call = input.toolCall as { name?: unknown; args?: unknown } | undefined;
  if (typeof call?.name !== 'string') return null;
  // A write tool whose target we cannot read is refused, never waved through.
  if (WRITE_TOOLS.has(call.name) && (!call.args || typeof call.args !== 'object')) return null;
  const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
  const paths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  const root = typeof paths[0] === 'string' ? paths[0] : process.cwd();
  const cwd = typeof args.Cwd === 'string' && args.Cwd ? args.Cwd : root;
  if (call.name === 'run_command') return typeof args.CommandLine === 'string' ? { toolName: 'Bash', toolInput: { command: args.CommandLine }, cwd } : null;
  if (call.name === 'send_command_input') return { toolName: 'Bash', toolInput: { command: String(args.Input ?? '') }, cwd };
  if (READ_TOOLS.has(call.name)) return { toolName: call.name, toolInput: args, cwd };
  const key = PATH_KEYS.find((k) => typeof args[k] === 'string' && args[k]);
  if (!key && WRITE_TOOLS.has(call.name)) return null;
  if (key) {
    const toolName = call.name === 'create_file' || call.name === 'write_to_file' ? 'Write' : 'Edit';
    return { toolName, toolInput: { file_path: args[key], ...writeContentOf(call.name, args) }, cwd };
  }
  return { toolName: call.name, toolInput: args, cwd };
}

/**
 * A shell command about to run in one of the agent's SKILLS folders instead of the project: the
 * project folder it should run in, or null. Antigravity hands a session its project and the skills
 * folders as workspaces, and a sub-agent's shell starts in one of the skills folders (measured
 * 2026-11-03, agent 1.4.1: `pwd` printed `<profile>/antigravity-cli/skills`). There `README.md` is
 * missing, `dreamcontext` finds no brain, and in the owner's chat the snapshot died with `EPERM
 * uv_cwd`. Refused with the project folder named, the agent runs the command again with that `Cwd`.
 * A folder that is not a skills folder (a linked repo the owner opened as a workspace) is left alone.
 */
export function antigravitySkillsCwd(input: Record<string, unknown>): string | null {
  const call = input.toolCall as { name?: unknown; args?: unknown } | undefined;
  if (call?.name !== 'run_command' || !call.args || typeof call.args !== 'object') return null;
  const cwd = (call.args as { Cwd?: unknown }).Cwd;
  const paths = (Array.isArray(input.workspacePaths) ? input.workspacePaths : []).filter((p): p is string => typeof p === 'string' && isAbsolute(p));
  const root = paths[0];
  if (typeof cwd !== 'string' || !cwd || !root) return null;
  const here = lower(nearestReal(resolve(cwd)));
  const project = lower(nearestReal(resolve(root)));
  if (aboveOrSelf(project, here)) return null;
  const inSkills = paths.slice(1).some((p) => {
    if (basename(p.replace(/[\\/]+$/, '')) !== 'skills') return false;
    const skills = lower(nearestReal(resolve(p)));
    return aboveOrSelf(skills, here);
  });
  return inSkills ? root : null;
}

// ─── The surface policy at the gate (S9, D10) ────────────────────────────────────

/**
 * What the gate decides for one call under the surface's policy, in D10's order:
 *  1. a hard deny (`readDeny`, a `denied` kind, `history` under read denies, an unknown tool under
 *     an allowlist or a non-empty `denied`) is refused;
 *  2. a call some field admits is `admit`: it still passes every other gate of the hook (heavy
 *     lock, host-app quit, symlink, `.env`, Excalidraw, the share-edge key, the member files);
 *  3. every other call follows `unlisted`: `allow` admits, `deny` refuses with the reason, and
 *     `ask` hands an edit or a command to the bridge (`defer`: the owner's card in a chat, the
 *     owner's item in a Super child), and refuses a call only this hook sees (a read, a search,
 *     web, MCP, a sub-agent, an unknown tool) with the mode that would allow it.
 */
export type GeminiVerdict = { kind: 'admit' } | { kind: 'defer' } | { kind: 'deny'; reason: string };

export interface GeminiGateCall {
  /** The agent's own tool name (`view_file`, `run_command`). */
  readonly name: string;
  readonly args: Record<string, unknown>;
  /** The session's working folder: the agent's first workspace path. */
  readonly workspace: string;
  /** Where the call runs (a command's `Cwd`), else the working folder. */
  readonly cwd: string;
  /** The agent's other workspace paths (`workspacePaths[1..]`): only the profile's own skills folders among them count. */
  readonly skills?: readonly string[];
}

export interface GeminiGateEnv {
  readonly policy: SurfacePolicy;
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  /** Tests: the places an agent may write (`agentPlaces`), else computed for shell calls only. */
  readonly places?: readonly string[];
  /** Tests: the linked repos of the Super crew surfaces, else `linkedWritableRoots`. */
  readonly linkedRoots?: readonly string[];
}

export { SUPER_CREW_SURFACES };

export const NARROWER_SEARCH = 'Refused: this search is too wide to check against the credential denies here; search a narrower folder.';
// The one tree check and path rule (P3), in the light core; re-exported for the gate's tests.
export { pathValuesOf, readDeniedPath, treeHoldsDenied };

/** The private temp folder the bridge gave the agent (`stdio.ts`, `mkdtemp(<tmp>/dc-codex-)`), never the OS temp itself. */
const PRIVATE_TMP = /^dc-codex-[A-Za-z0-9]{6}$/;

const insidePath = (child: string, parent: string): boolean => {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** `p` resolved through every link of its nearest existing ancestor, the rest joined on. */
function realOf(p: string): string {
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

/**
 * The keys a list or search tool names its folder by. A list or search whose folder sits under no
 * key here is refused on a policy with read denies or `read: 'cwd'` (P3: never judged as the
 * working folder); its path-like values under any key are judged too ({@link pathValuesOf}).
 */
export const GEMINI_FOLDER_KEYS: readonly string[] = [...GEMINI_READ_PATH_KEYS, 'TargetDirectories', 'SearchDirectories', 'Directories', 'DirectoryPaths', 'Paths'];

const GLOB_CHARS = /[*?[\]{}]/;

const expandAt = (p: string, base: string, home: string): string => {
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
function callPaths(args: Record<string, unknown>, keys: readonly string[], cwd: string, home: string): { paths: string[]; keyed: boolean; unreadable: boolean } {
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

/** The account profile's own skills folders (`<profile>/config/skills`, `<profile>/antigravity-cli/skills`). */
function isProfileSkillsFolder(p: string, home: string): boolean {
  const base = [home, realOf(home)].map((h) => join(h, '.dreamcontext', 't3', 'state', 'providers', 'antigravity'));
  const abs = resolve(p);
  return base.some((b) => {
    const r = relative(b, abs).split(/[\\/]/);
    return r.length === 3 && /^[0-9a-f]{64}$/.test(r[0]!) && (r[1] === 'config' || r[1] === 'antigravity-cli') && r[2] === 'skills';
  });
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
const privateTmpOf = (env: NodeJS.ProcessEnv): string | null =>
  typeof env.TMPDIR === 'string' && PRIVATE_TMP.test(basename(env.TMPDIR.replace(/[\\/]+$/, ''))) ? env.TMPDIR : null;

/** D10's write roots, by the answerer's rule (`geminiWriteRoots` of `policy.ts`), realpath'd. */
export function geminiWriteRoots(call: Pick<GeminiGateCall, 'workspace'>, g: GeminiGateEnv): string[] {
  return bridgeWriteRoots(g.policy, {
    cwd: call.workspace,
    privateTmp: privateTmpOf(g.env),
    ...(g.home ? { home: g.home } : {}),
    ...(g.linkedRoots ? { linked: () => [...g.linkedRoots!] } : {}),
  }).map(realOf);
}

/** Is a write of `spelled` inside D10's roots or a `write.allow` glob, and never a code-config or `~/.dreamcontext` path? */
function writeAdmitted(spelled: string, call: GeminiGateCall, g: GeminiGateEnv): boolean {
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
  const root = geminiWriteRoots(call, g).find((r) => insidePath(real, r));
  return !!root && !isCodeConfigPath(relative(root, real));
}

const MODE_THAT_ALLOWS: Record<string, string> = {
  read: 'Auto or Bypass allows it',
  shell: 'Auto allows plain reads, Bypass every command',
  write: 'Auto allows edits inside the project, Bypass every edit',
};

/** S9 in D10's order (see {@link GeminiVerdict}). Never throws: an error is a refusal. */
export function geminiPolicyVerdict(call: GeminiGateCall, g: GeminiGateEnv): GeminiVerdict {
  try {
    return verdictOf(call, g);
  } catch {
    return { kind: 'deny', reason: 'Refused: the gate could not judge this call under the surface\'s policy.' };
  }
}

function verdictOf(call: GeminiGateCall, g: GeminiGateEnv): GeminiVerdict {
  const p = g.policy;
  const home = g.home ?? homedir();
  const kind = geminiToolKind(call.name);
  const label = `this surface (${p.surface})`;
  const hard = (what: string): GeminiVerdict => ({ kind: 'deny', reason: `Refused by ${label}: ${what}.` });
  const denied = (k: DeniedKind): boolean => p.denied.includes(k);
  /** Step 3: what nothing admitted and nothing refused. `toBridge`: an edit or a command, which the bridge answers. */
  const unlisted = (what: string, area: string, toBridge: boolean): GeminiVerdict => {
    if (p.unlisted === 'allow') return { kind: 'admit' };
    if (p.unlisted === 'ask' && toBridge) return { kind: 'defer' };
    if (p.unlisted === 'ask') return { kind: 'deny', reason: `Refused by ${label}: ${what} is not allowed in this mode (${MODE_THAT_ALLOWS[area] ?? 'Bypass allows it'}). Ask the owner to switch the mode if it is needed.` };
    return { kind: 'deny', reason: `Refused by ${label}: ${what} is not allowed on this run. Finish without it, and say what you could not do.` };
  };

  if (kind === 'benign') return { kind: 'admit' };

  // Reads, listings, searches: judged on EVERY place the call names (P3), never on one key.
  if (kind === 'read' || kind === 'list' || kind === 'search') {
    const scoped = !!p.readDeny || p.read === 'cwd';
    const { paths, keyed, unreadable } = callPaths(call.args, kind === 'read' ? GEMINI_READ_PATH_KEYS : GEMINI_FOLDER_KEYS, call.cwd, home);
    if (unreadable) return hard('the gate could not read which path this call reads');
    if (scoped && !paths.length) return hard(kind === 'read' ? 'the gate could not find which file this call reads' : 'this call names its folder under no key the gate knows; name the folder (SearchPath or DirectoryPath)');
    if (scoped && kind !== 'read' && !keyed) return hard('this call names its folder under no key the gate knows; name the folder (SearchPath or DirectoryPath)');
    if (!scoped) return { kind: 'admit' };
    const tree = kind === 'search' || (kind === 'list' && call.args.Recursive === true);
    const skills = (call.skills ?? []).filter((x) => typeof x === 'string' && isAbsolute(x) && isProfileSkillsFolder(x, home));
    for (const target of paths) {
      // Gemini's own skills (the profile's skills folders, named as extra workspaces): readable
      // inside them, never their parents; every other deny still holds on where a file really is.
      const skill = skills.find((k) => insidePath(resolve(target), resolve(k)));
      const deny = p.readDeny && skill
        ? { ...p.readDeny, homeDirs: p.readDeny.homeDirs.filter((d) => !insidePath(resolve(skill), resolve(d)) && !insidePath(realOf(skill), realOf(d))) }
        : p.readDeny;
      if (deny) {
        if (tree) {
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
    return { kind: 'admit' };
  }

  // Network, MCP, sub-agents.
  if (kind === 'network') {
    if (denied('network')) return hard('web tools are denied on this run');
    return p.network ? { kind: 'admit' } : unlisted('web access', 'network', false);
  }
  if (kind === 'mcp') {
    if (denied('mcp')) return hard('MCP tools are denied on this run');
    return p.mcp ? { kind: 'admit' } : unlisted('an MCP tool', 'mcp', false);
  }
  if (kind === 'subagent') {
    if (denied('subagents')) return hard('sub-agents are denied on this run');
    if (call.name === 'browser_subagent') {
      if (denied('network')) return hard('web tools are denied on this run');
      if (!p.network) return unlisted('web access', 'network', false);
    }
    return p.subagents ? { kind: 'admit' } : unlisted('a sub-agent', 'subagents', false);
  }

  // Writes: every place the call names must be admitted (P3), not only its first key.
  if (kind === 'write') {
    if (denied('write')) return hard('edits are denied on this run');
    const { paths, keyed, unreadable } = callPaths(call.args, PATH_KEYS, call.cwd, home);
    if (!keyed || unreadable || !paths.length) return hard('the gate could not find which file this call changes');
    if (p.write.scope === 'any') return { kind: 'admit' };
    return paths.every((w) => writeAdmitted(w, call, g)) ? { kind: 'admit' } : unlisted('this edit', 'write', true);
  }

  // Commands.
  if (kind === 'shell') {
    if (denied('shell')) return hard('commands are denied on this run');
    const command = call.name === 'run_command' ? str(call.args.CommandLine) : str(call.args.Input);
    if (command === undefined) return hard('the gate could not read this command');
    if (p.readDeny && runsHistory(command)) return hard('`dreamcontext history` is not available on a surface with credential read denies');
    let places: readonly string[] | null = g.places ?? null;
    const placesOf = (): readonly string[] => (places ??= agentPlaces({ projectRoot: call.workspace, policy: p, env: g.env }));
    if (call.name === 'run_command') {
      if (p.shell.base === 'all') return operandsClean(command, call, p, home) ? { kind: 'admit' } : hard('this command names a path this surface may not read');
      if (p.shell.base === 'reads' && isGeminiRead(command, g.env, placesOf())) {
        return operandsClean(command, call, p, home) ? { kind: 'admit' } : hard('this command reads a path this surface may not read');
      }
      // S6: a prefix rule admits the command only where it runs inside the session's folders (the
      // CLI it starts finds its vault from its `Cwd`): any other folder follows `unlisted`.
      if (allowedPrefix(command, p.shell.allow, g.env, placesOf) && callRunFoldersInScope(call.args, call.workspace, geminiWriteRoots(call, g))) return { kind: 'admit' };
    } else if (p.shell.base === 'all') {
      return { kind: 'admit' };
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
function operandsClean(command: string, call: GeminiGateCall, p: SurfacePolicy, home: string): boolean {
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
