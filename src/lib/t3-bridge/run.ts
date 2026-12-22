/**
 * A headless run on Codex or Antigravity (plan r5 §6, W4 Lane B; night lane 2): one thread, one
 * turn, and one JSON document on stdout in the shape `claude -p --output-format json` prints, so
 * the automation runner's parser, cost record and limit switch read it unchanged.
 *
 * It drives the same `runBridgeStdio` a chat pane uses, over an in-memory pipe: same adapter, same
 * policy, same brain. `dreamcontext t3-run`; the server and the runner never load this file.
 *
 * Who answers an approval (headless-envelope.ts):
 *  - Codex: nobody, on a writing surface: every approval is declined; the sandbox is the reach. A
 *    read-only surface allows a plain read command (Codex reads through its shell), nothing else.
 *  - Antigravity `write`: the bridge, once the write gate proved it ran (`unattended`), exactly as
 *    for a Super child. What it leaves to the owner is refused, since there is no owner.
 *  - Antigravity `read`: this file, under the surface's policy (plan gemini-esitlik D18): a read
 *    the policy admits, a command only when `isGeminiRead` admits it (never `git`), no edit.
 *
 * Plan gemini-esitlik W1 Lane B: the surface policy is computed here from the run's own flags
 * (`policyForSpec`), never read from an inherited `DREAMCONTEXT_SURFACE`, and handed to the bridge,
 * which writes it into the agent's env. A Gemini refusal reply (quota, no server capacity) is never
 * a finished turn: the document says so (`dc_limit`, `dc_capacity`), and names the tools the turn
 * ran (`dc_ran_tools`) so the ladder retries only a turn that ran none (D6). The thread id goes to
 * stderr as `{"dc_receipt":"<id>"}` the moment it is known (D12's start receipt).
 */
import { PassThrough } from 'node:stream';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { estimateGptCostUsd } from '../model-facts.js';
import { isOpenRouterId } from '../model-id.js';
import { openRouterTurnCost } from '../openrouter/catalog.js';
import { forgetProbe } from '../antigravity-mcp.js';
import { BrainContext } from './context.js';
import { findCodexRollout } from './codex-threads.js';
import { forgetThreadRecord } from './instance-threads.js';
import { NO_ENV_GATE, codexEnvGateReady } from './env-gate.js';
import { HEADLESS_ENVELOPES, envelopeMode, envelopeRefusal, isPlainReadCommand, type HeadlessSurface, type HeadlessTool } from './headless-envelope.js';
import { writeGeminiTranscript as writeAntigravityTranscript } from '../agent-runtime/adapters/gemini/history.js';
import { codexCachedModels, codexDefaultModel } from './registry.js';
import { runBridgeStdio, type StdioDeps } from './stdio.js';
import type { WireFrame } from './to-wire.js';
import { agentPlaces, getAdapter, isGeminiRead, markCapacity, pathValuesOf, policyForSpec, readDeniedPath, callRunFoldersInScope, treeHoldsDenied, type SurfacePolicy } from '../agent-runtime/index.js';

export interface T3RunOptions {
  cwd: string;
  prompt: string;
  surface: HeadlessSurface;
  /** Absent = Codex. */
  tool?: HeadlessTool;
  model?: string;
  effort?: string;
  account?: string;
  /** Leave no stored session behind, a stopped run's neither. Ignored with `resume`. */
  ephemeral?: boolean;
  resume?: string;
  extraRoot?: string[];
  /**
   * P2: the surface's policy, computed by `t3-run` from the spec it was handed (`--surface-spec`).
   * When set it is the run's policy as it is, never widened; absent = derived from the flags.
   */
  policy?: SurfacePolicy;
}

/** Remove one Antigravity thread's stored session: its conversation files and our record. Best effort. */
export function forgetThread(thread: string, account?: string, home: string = homedir()): void {
  if (!thread) return;
  try { forgetThreadRecord(thread, home); forgetProbe(thread, account || 'primary', home); } catch { /* left for the tool's own upkeep */ }
}

const DECLINED = 'This run has nobody to approve that. Finish without it, and say what you could not do.';
const READ_ONLY = 'Refused: this run is read-only. Edits are refused. A command runs only when every program in it reads (cat, head, ls, grep, find, sed -n, printf, git log/diff/show/status, dreamcontext memory recall / tasks list), alone or chained with &&, |, ;, and with no redirect, $ or backtick. Retry with reads only.';

/** Gemini's own refusal on a read-only run, by what its policy lets through (never git). */
export function geminiReadOnlyText(policy: SurfacePolicy): string {
  const where = policy.read === 'cwd' ? 'files inside the working folder' : 'files';
  if (policy.shell.base === 'none' && policy.shell.allow.length === 0) {
    return `Refused: this run is read-only and runs no command. Edits are refused too. Read ${where} with your file tools, and say what you could not do.`;
  }
  return `Refused: this run is read-only. Edits are refused. A command runs only when every program in it reads (cat, head, tail, ls, grep, find, wc, sed -n, printf, dreamcontext memory recall / tasks list), alone or chained with &&, |, ;, and with no redirect, $ or backtick. git does not run here. Retry with reads only.`;
}

/** What the read-only check needs to judge a Gemini call under its policy. */
export interface ReadOnlyScope {
  readonly tool: HeadlessTool;
  readonly policy: SurfacePolicy;
  readonly env: NodeJS.ProcessEnv;
  /** Every place an agent session may write (`agentPlaces`), for the read set's PATH rule. */
  readonly places: readonly string[];
  readonly cwd: string;
}

const inside = (child: string, parent: string): boolean => {
  const r = relative(parent, child);
  return r === '' || (!!r && !r.startsWith('..') && !isAbsolute(r) && !r.startsWith(`..${sep}`));
};

/**
 * The real location of `p`: its nearest existing ancestor resolved through every link, the rest
 * joined on (a path not created yet still lands where its folder really is). Every read check
 * compares these, never the spelling: a link inside the working folder to `~/.aws` is `~/.aws`.
 */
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

const GLOB_CHARS = /[*?[\]{}]/;

/** A path's folder when it holds a glob (`/a/b/**\/*.ts` → `/a/b`); a plain path is itself. */
function globFolder(p: string): string {
  const cut = p.search(GLOB_CHARS);
  if (cut < 0) return p;
  const head = p.slice(0, cut);
  return head.endsWith('/') || head.endsWith('\\') ? head.slice(0, -1) || sep : dirname(head);
}

/** The keys a read-only call may carry: Claude's read tools' own, and the Gemini names a bridged call keeps. */
const READ_PATH_KEYS = ['file_path', 'path', 'AbsolutePath', 'SearchPath', 'DirectoryPath', 'SearchDirectory', 'TargetDirectories'] as const;
const READ_OPTION_KEYS = new Set([
  'pattern', 'glob', 'output_mode', '-A', '-B', '-C', '-n', '-i', 'type', 'head_limit', 'offset', 'limit', 'multiline', 'pages', 'ignore',
  'Query', 'Pattern', 'Includes', 'Recursive', 'MatchPerLine', 'CaseInsensitive', 'IsRegex', 'StartLine', 'EndLine',
]);

/**
 * Every place a read-only call reads (P3, `pathValuesOf`): each path-like value under any key, each
 * string under a path key (relative ones from the working folder), and a glob in `pattern`/`glob`
 * resolved from the folder it searches (`../other/**` reads the sibling folder); each cut to its
 * folder when it holds a glob. Null when the call names none it must, or holds a value the check
 * cannot read: a Read with no file, a non-string under a path key, or (scoped) a key the check does
 * not know, where a folder could hide. A Grep, Glob or LS with no folder searches the working
 * folder, as on Claude.
 */
function readPathsOf(toolName: string, input: unknown, cwd: string, scoped: boolean): string[] | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rec = input as Record<string, unknown>;
  if (scoped && Object.keys(rec).some((k) => !(READ_PATH_KEYS as readonly string[]).includes(k) && !READ_OPTION_KEYS.has(k))) return null;
  const keyed: string[] = [];
  for (const k of READ_PATH_KEYS) {
    const v = rec[k];
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x !== 'string' || !x) return null;
      keyed.push(x);
    }
  }
  const expand = (v: string, base: string): string => resolve(base, v === '~' ? homedir() : v.startsWith('~/') ? join(homedir(), v.slice(2)) : v);
  const named = [...new Set([...pathValuesOf(rec), ...keyed])].map((v) => expand(v, cwd));
  if (toolName === 'Read' && !named.length) return null;
  const bases = named.length ? named : [resolve(cwd)];
  const globs = [rec.pattern, rec.glob]
    .filter((g): g is string => typeof g === 'string' && !!g && (isAbsolute(g) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(g)))
    .flatMap((g) => (isAbsolute(g) ? [g] : bases.map((b) => resolve(b, g))));
  const out = [...new Set([...named, ...globs].map(globFolder))];
  return out.length ? out : [resolve(cwd)];
}

/** Is `real` inside the working folder or an extra root, each compared by its real location? */
function insideRoots(real: string, cwd: string, extraRoots: readonly string[]): boolean {
  return [cwd, ...extraRoots].some((root) => inside(real, realOf(resolve(root))));
}

/** One plain command matching an allowed prefix (S6): a literal program word, no operator, no path. */
function allowedPrefix(command: string, allow: readonly string[], env: NodeJS.ProcessEnv, places: readonly string[]): boolean {
  if (!allow.length || /[;&|<>`$\\\n\r(){}]/.test(command)) return false;
  // The same PATH rule as the read set: `true` is in the set, so this is false only for the PATH.
  if (!isGeminiRead('true', env, places)) return false;
  const words = command.trim().split(/\s+/);
  if (!words[0] || words[0].includes('/') || words[0].includes('=')) return false;
  // R1: git is never admitted on Gemini by a rule either, by name or by any path ending in it.
  if (/(?:^|[\\/])git(?:\.exe)?$/i.test(words[0])) return false;
  return allow.some((p) => {
    const want = p.trim().split(/\s+/);
    return want.length > 0 && want.every((w, i) => words[i] === w);
  });
}

/**
 * What a read-only run allows. Codex (or no scope): reads, searches and plain read commands,
 * exactly as before (D7). Gemini: what its policy admits (D18), a command only through
 * `isGeminiRead` or an allowed prefix, never an edit.
 */
export function readOnlyAllows(toolName: string, input: unknown, scope?: ReadOnlyScope): boolean {
  const command = (input && typeof input === 'object' ? (input as { command?: unknown }).command : null);
  if (!scope || scope.tool !== 'antigravity') {
    if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob' || toolName === 'LS') return true;
    if (toolName !== 'Bash') return false;
    return typeof command === 'string' && isPlainReadCommand(command);
  }
  const { policy, env, places, cwd } = scope;
  if (toolName === 'Read' || toolName === 'Grep' || toolName === 'Glob' || toolName === 'LS') {
    // P3: judged on EVERY place the call names, by the core's one path and tree rule.
    const paths = readPathsOf(toolName, input, cwd, !!policy.readDeny || policy.read === 'cwd');
    if (!paths) return false;
    // A listing returns the names in a folder: it takes the tree check, like a search, so a
    // denied folder's file names never come back (end review r1).
    const tree = toolName === 'Grep' || toolName === 'Glob' || toolName === 'LS';
    return paths.every((spelled) => {
      if (policy.readDeny) {
        if (tree ? treeHoldsDenied(spelled, policy.readDeny) !== 'clean' : readDeniedPath(spelled, policy.readDeny)) return false;
      }
      return policy.read === 'anywhere' || insideRoots(realOf(spelled), cwd, policy.extraRoots);
    });
  }
  if (toolName !== 'Bash' || typeof command !== 'string') return false;
  if (policy.denied.includes('shell')) return false;
  if (policy.shell.base === 'all') return true;
  if (policy.shell.base === 'reads' && isGeminiRead(command, env, places)) return true;
  // S6: a prefix rule admits the command only where it runs inside the session's folders
  // (`runFolderInScope`, the gate's and the answerer's one rule); any other folder is refused here.
  return allowedPrefix(command, policy.shell.allow, env, places) && callRunFoldersInScope(input, cwd, policy.extraRoots);
}

/** `write` and the fakes stand in for stdout and Codex in tests. */
export interface RunDeps extends Partial<Pick<StdioDeps, 'clientFactory' | 'runtimePolicyOverride' | 'home' | 'listMcp' | 'takesCatalog'>> {
  readonly write?: (line: string) => void;
  /** Where the start receipt goes (default stderr). */
  readonly writeErr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly brain?: StdioDeps['brain'] | null;
  /** Tests stand in for the `.env` gate check. */
  readonly envGate?: boolean;
  /** Tests stand in for the Antigravity transcript Stop reads. */
  readonly transcriptOf?: (thread: string) => string | null;
}

/**
 * Antigravity answers an account out of quota with a normal reply, not an error (measured on agent
 * 1.4.1, 2026-11-02: "Usage Limit Reached … Your limit will reset in 6 days, 18 hours."). A run
 * must not read that as work done: it is a limit, with the reset when the text names one. The one
 * classifier is the Gemini adapter's (D5); this name stays for its importers.
 */
export function antigravityQuotaReply(text: unknown, now: number = Date.now()): { resetsAtMs: number | null } | null {
  if (typeof text !== 'string') return null;
  // `now` rides along for the reset; the Gemini classifier reads it (outcome.ts `classifyGemini`).
  const input: { text: string; exitCode: number; now: number } = { text, exitCode: 0, now };
  const o = getAdapter('antigravity')?.classify(input);
  return o?.kind === 'limit' ? { resetsAtMs: o.resetsAt } : null;
}

/** How long the document's run may take to close once the turn is over. */
const CLOSE_LIMIT_MS = 10_000;

/** The run's surface policy, from its own flags: never an inherited env value (D18). */
export function runPolicy(o: Pick<T3RunOptions, 'surface' | 'cwd' | 'extraRoot' | 'policy'>): SurfacePolicy {
  if (o.policy) return o.policy;
  return policyForSpec({ surface: o.surface, cwd: o.cwd, projectRoot: o.cwd, ...(o.extraRoot?.length ? { addDirs: o.extraRoot } : {}) });
}

/**
 * Whether this run is a Codex policy start, and its mode (plan codex-her-yerde D1, D3): only a run
 * whose spec `t3-run` read (`o.policy`) on a surface the Codex adapter opens (a task step, a
 * builder). Its mode is the one its policy maps to, never full access (headless); a policy Codex
 * cannot hold is refused. Every other run keeps its envelope row's mode.
 */
export function codexRunStart(tool: HeadlessTool, o: Pick<T3RunOptions, 'surface' | 'policy'>, policy: SurfacePolicy, rowMode: string): { policyStart: boolean; mode: string } | { refused: string } {
  const adapter = tool === 'codex' ? getAdapter('codex') : undefined;
  if (!adapter || !o.policy || adapter.takesPolicy?.({ surface: o.surface }) !== true) return { policyStart: false, mode: rowMode };
  const mapped = adapter.permissions.map(policy);
  if ('refused' in mapped) return { refused: mapped.refused };
  return { policyStart: true, mode: mapped.mode === 'bypassPermissions' ? 'auto' : mapped.mode };
}

export async function runT3Headless(o: T3RunOptions, deps: RunDeps = {}): Promise<number> {
  const tool: HeadlessTool = o.tool === 'antigravity' ? 'antigravity' : 'codex';
  const label = tool === 'antigravity' ? 'Antigravity' : 'Codex';
  const mode = envelopeMode(o.surface, tool);
  const print = deps.write ?? ((line: string) => { process.stdout.write(line); });
  const printErr = deps.writeErr ?? ((line: string) => { process.stderr.write(line); });
  const say = (doc: Record<string, unknown>, code: number): number => { print(JSON.stringify(doc) + '\n'); return code; };
  const fail = (result: string): Record<string, unknown> => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result, session_id: null, total_cost_usd: 0, num_turns: 0, duration_ms: 0, permission_denials: [], dc_tool: tool });
  if (!mode) return say(fail(`${o.surface} runs on Claude only. ${envelopeRefusal(o.surface, tool)}`.trim()), 1);
  const envelope = HEADLESS_ENVELOPES[o.surface];
  // Antigravity's own gate (its PreToolUse hook) is laid out by the bridge as the session opens and
  // proved per request (session.ts); Codex's is the project's trusted hooks.json, checked here.
  if (tool === 'codex' && !(deps.envGate ?? codexEnvGateReady(o.cwd, deps.home, undefined, o.account))) return say(fail(NO_ENV_GATE), 1);
  // A read-only surface reads on both tools: Codex reads through its shell, so a declined command
  // would leave it blind. A plain read is allowed. The bridge cannot tell Codex's first ask from its
  // ask to retry outside the sandbox (the frame carries the command only), so the gate is what
  // holds: a command it allows only reads, and a read outside the read-only sandbox is the same
  // read (that sandbox already reads the whole disk). Nothing that writes or reaches the network
  // passes isPlainReadCommand, sandboxed or not.
  const env = deps.env ?? process.env;
  const policy = runPolicy(o);
  // A Codex policy start (plan codex-her-yerde D1, D3): a run whose spec `t3-run` read (`o.policy`)
  // on a surface that takes the policy runs in the mode its policy maps to, never full access
  // (headless), and the bridge answers its asks under it (D4). Every other Codex run keeps its row.
  const start = codexRunStart(tool, o, policy, mode);
  if ('refused' in start) return say(fail(start.refused), 1);
  const { policyStart, mode: runMode } = start;
  const readOnly = !policyStart && ((tool === 'antigravity' && mode === 'read') || (tool === 'codex' && mode === 'default'));
  // The read set's PATH rule judges the agent's PATH against every place a session may write.
  const scope: ReadOnlyScope | undefined = tool === 'antigravity'
    ? { tool, policy, env, places: agentPlaces({ projectRoot: o.cwd, policy, env }), cwd: o.cwd }
    : undefined;
  const refusal = tool === 'antigravity' ? geminiReadOnlyText(policy) : READ_ONLY;
  // Antigravity: '' = the account's own default model.
  const model = tool === 'antigravity' ? (o.model ?? '') : o.model || codexDefaultModel() || codexCachedModels()[0]?.id || 'gpt-5.5';
  const started = Date.now();
  const input = new PassThrough();
  const denials: unknown[] = [];
  /** Tool calls the turn made, by name, for the ladder's "ran a tool" rule (D6). */
  const ranTools: string[] = [];
  // Codex stores nothing for an ephemeral thread; Antigravity has no such start, so its files are removed. On exit,
  // not after the turn: a SIGTERM ends the process from inside the bridge (stdio.ts `onSignal`), the agent closed by then.
  const ephemeral = !!o.ephemeral && !o.resume;
  if (ephemeral && tool === 'antigravity') process.once('exit', () => forgetThread(thread, o.account, deps.home));
  let result = null as WireFrame | null;
  let bridgeError = '';
  let thread = '';
  /** Replies the model wrote: a run with more than one did work a resume can continue. */
  let replies = 0;
  let printed = false;
  /** A Gemini turn's verdict beyond what the wire already marked (a failure the wire did not read). */
  const refusedOf = (r: WireFrame): { dc_limit?: { resetsAtMs: number | null }; dc_capacity?: { model: string } } => {
    if (tool !== 'antigravity' || r.dc_limit || r.dc_capacity) return {};
    const outcome = getAdapter('antigravity')?.classify({ text: typeof r.result === 'string' ? r.result : '', exitCode: r.is_error === true ? 1 : 0, model });
    if (outcome?.kind === 'limit') return { dc_limit: { resetsAtMs: outcome.resetsAt } };
    if (outcome?.kind === 'capacity') return { dc_capacity: { model: outcome.model } };
    return {};
  };
  /** The document goes out the moment the turn ends: a slow close must not cost the result. */
  const finish = (frame: WireFrame): void => {
    printed = true;
    const extra = refusedOf(frame);
    const r: WireFrame = extra.dc_limit || extra.dc_capacity ? { ...frame, ...extra, subtype: 'error_during_execution', is_error: true } : frame;
    const usage = r.dc_turn_usage as { input?: number; cached?: number; output?: number } | undefined;
    say({
      type: 'result',
      subtype: r.subtype,
      is_error: r.is_error === true,
      result: r.result,
      session_id: r.session_id ?? thread,
      // An estimate at list prices: a ChatGPT login pays by its plan, not by the token. An OpenRouter
      // model is priced from its connected row (plan openrouter-modeller D11).
      total_cost_usd: usage && tool === 'codex' ? (isOpenRouterId(model) ? openRouterTurnCost(model, usage) : estimateGptCostUsd(model, usage)) : null,
      num_turns: Math.max(1, replies),
      duration_ms: Date.now() - started,
      permission_denials: denials,
      dc_tool: tool,
      ...(usage ? { usage: { input_tokens: usage.input ?? 0, cache_read_input_tokens: usage.cached ?? 0, output_tokens: usage.output ?? 0 } } : {}),
      ...(r.dc_limit ? { dc_limit: r.dc_limit } : {}),
      ...(r.dc_capacity ? { dc_capacity: r.dc_capacity } : {}),
      ...(tool === 'antigravity' ? { dc_ran_tools: [...ranTools] } : {}),
    }, 0);
  };
  let closed: () => void = () => undefined;
  const closeLimit = new Promise<number>((resolve) => { closed = () => { setTimeout(() => resolve(result?.is_error === true ? 1 : 0), CLOSE_LIMIT_MS).unref(); }; });
  const onFrame = (line: string): void => {
    let frame: WireFrame;
    try { frame = JSON.parse(line) as WireFrame; } catch { return; }
    if (typeof frame.session_id === 'string' && frame.session_id) {
      // D12: the receipt, once, the moment the thread is known (before the turn on a fresh start).
      if (!thread && tool === 'antigravity') printErr(`${JSON.stringify({ dc_receipt: frame.session_id })}\n`);
      thread = frame.session_id;
    }
    // A request the bridge refused by the surface's policy itself (session.ts `noteDenial`).
    if (frame.type === 'system' && frame.subtype === 'dc_denial') { denials.push({ tool_name: frame.tool_name, tool_input: frame.tool_input ?? {} }); return; }
    if (frame.type === 'control_request') {
      const req = frame.request as { subtype?: unknown; tool_name?: unknown; input?: unknown } | undefined;
      if (req?.subtype !== 'can_use_tool') return;
      const name = typeof req.tool_name === 'string' ? req.tool_name : '';
      const allow = readOnly && readOnlyAllows(name, req.input, scope);
      if (!allow) denials.push({ tool_name: name, tool_input: req.input ?? {} });
      const response = allow ? { behavior: 'allow' } : { behavior: 'deny', message: readOnly ? refusal : DECLINED };
      input.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } }) + '\n');
      return;
    }
    if (frame.type === 'system' && frame.subtype === 'bridge_error' && typeof frame.message === 'string') bridgeError = frame.message;
    if (frame.type === 'assistant') {
      replies += 1;
      const content = (frame.message as { content?: unknown } | undefined)?.content;
      if (Array.isArray(content)) {
        for (const b of content as Array<Record<string, unknown>>) if (b?.type === 'tool_use' && typeof b.name === 'string') ranTools.push(b.name);
      }
    }
    if (frame.type === 'result' && !frame.dc_synthetic && !result) {
      const extra = refusedOf(frame);
      result = extra.dc_limit || extra.dc_capacity ? { ...frame, ...extra, is_error: true } : frame;
      // The wire did not read this one (the bridge marks what it did): the model is marked here (C5).
      if (extra.dc_capacity?.model) markCapacity('gemini', o.account || 'primary', extra.dc_capacity.model, deps.home ? { home: deps.home } : {});
      finish(frame); closed(); input.end();
    }
  };

  input.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: o.prompt }] } }) + '\n');
  const brain = deps.brain !== undefined ? deps.brain : envelope.brain ? new BrainContext({ cwd: o.cwd, env, tool, account: o.account }) : null;
  const transcriptOf = deps.transcriptOf ?? ((thread: string) => tool === 'antigravity'
    ? writeAntigravityTranscript(thread, o.account || 'primary', { ...(deps.home ? { home: deps.home } : {}), cwd: o.cwd })
    : findCodexRollout(thread, deps.home ? join(deps.home, '.codex') : undefined));
  const code = await Promise.race([closeLimit, runBridgeStdio(
    {
      tool,
      cwd: o.cwd,
      model,
      ...(o.effort ? { effort: o.effort } : {}),
      // Antigravity always asks; `write` is answered by the gate-proved bridge, `read` here.
      mode: tool === 'antigravity' ? 'default' : runMode,
      paneId: '',
      ...(o.resume ? { resume: o.resume } : {}),
      extraRoots: o.extraRoot ?? [],
      ...(o.account ? { account: o.account } : {}),
      ...(envelope.strict ? { strictMcp: true } : {}),
      ...(tool === 'antigravity' && mode === 'write' ? { unattended: true } : {}),
      // The bridge writes it into the agent's env, overwriting anything inherited.
      surface: policy,
      ...(policyStart ? { policyStart: true } : {}),
      ...(ephemeral ? { ephemeral: true } : {}),
    },
    {
      input,
      write: onFrame,
      env,
      handleSignals: true,
      ...(deps.home ? { home: deps.home } : {}),
      ...(deps.clientFactory ? { clientFactory: deps.clientFactory } : {}),
      ...(deps.listMcp ? { listMcp: deps.listMcp } : {}),
      ...(deps.takesCatalog ? { takesCatalog: deps.takesCatalog } : {}),
      ...(deps.runtimePolicyOverride ? { runtimePolicyOverride: deps.runtimePolicyOverride } : {}),
      ...(brain ? { brain } : {}),
      onResult: (session, frame) => {
        (brain as BrainContext | null)?.turnEnded?.(session.nativeThreadId, transcriptOf(session.nativeThreadId), typeof frame.result === 'string' ? frame.result : '');
      },
    },
  )]);
  const r = result;
  if (!r || !printed) return say({ ...fail(bridgeError || `${label} ended before the turn did.`), session_id: thread || null, duration_ms: Date.now() - started }, code || 1);
  return r.is_error === true ? 1 : 0;
}
