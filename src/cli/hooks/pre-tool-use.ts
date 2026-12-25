// The PreToolUse gate (`dreamcontext hook pre-tool-use`), apart from the rest of hook.ts.
//
// It runs before every Bash, Edit/Write, Agent and MCP call, so its start is on the agent's
// critical path, and the harness lets the call through unchecked when it passes the hook's
// timeout. hook.ts imports the whole CLI's recall, sleep, snapshot and server graph; this file
// imports only what the gate reads, so `src/cli/gate.ts` can bundle it alone (`dist/gate.js`):
// esbuild keeps only what the gate reaches, 2.4 MB against the CLI's 15 MB (measured 5 Dec 2026,
// see gate.ts). Never import hook.ts or another command module from here directly:
// `tests/unit/gate-bundle.test.ts` pins the imports and the built size.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { format as formatArgs } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { browserAny, chatBrowserRefusal, ciWaitAny, ciWatchIn, deployPollIn, directHeavy, heavyRefusalLead, heavySuggestion } from '../../lib/run-budget.js';
import { suiteRedOpen } from '../../lib/suite-record.js';
import { hookTool, setHookTool } from '../../lib/hook-tool.js';
import { GATE_BEAT_ENV, antigravityCallAsClaude, antigravitySkillsCwd, geminiPolicyVerdict, isAntigravityGateFile, movesGuardedPlace, shellTouchesGuarded } from '../../lib/agent-runtime/adapters/gemini/gate.js';
// The light core only (never `agent-runtime/index.js`, which loads every builder on each hook call).
import { POLICY_GATE_ENV, SURFACE_ENV } from '../../lib/agent-runtime/contract.js';
import { codexPolicyRefusal, codexToolCallsAsClaude, isCodexGateFile, shellTouchesCodexGate } from '../../lib/agent-runtime/adapters/codex/gate.js';
import { parseSurfacePolicy, surfacePolicyReadable } from '../../lib/agent-runtime/core/surface-policy.js';
import { resolveContextRoot } from '../../lib/context-path.js';
import { excalidrawHandWriteRefusal } from '../../lib/draw-intent.js';
import {
  hookAgentId, hookContextRoot, isActServed, isPathServed, markActServed, markServed, readStdinSync, writeStdoutSync,
} from '../../lib/hook-delivery.js';
import { ACT_TEXT_MAX_CHARS, actKind, actRefusal, appendToDispatch, deliverForTurn, stashDispatchJob, type ActKind } from '../../lib/rules-delivery.js';
import { actRow, detect, forSessionMember, guidePathsIn, injectionText, renderRecords } from '../../lib/memory-detectors.js';
import { recordsForPaths } from '../../lib/memory-index.js';
import type { MemoryRecord } from '../../lib/memory-record.js';
import { personGate } from '../../lib/person-gate.js';
import { sessionMember } from '../../lib/agents/session-member.js';
import { isMarketingEnvPath } from '../../lib/marketing/path-guards.js';
import { codexProjectOptedIn } from '../../lib/t3-bridge/codex-user-gate.js';
import { memberFileRefusal, memberFileWriteTarget, ownerStoreRefusal, ownerStoreWriteTarget, shareEdgeRefusal, shareEdgeTarget, shellWriteTarget } from '../../lib/agents/member-file-guard.js';
import { shellWipeRefusal } from '../../lib/shell-wipe-guard.js';
import { noteSimulatorBoot } from '../../lib/agent-simulators.js';
import { hostAppQuitRefusal } from '../../lib/host-app-quit-guard.js';
import { cwdInRoots, realProcSys, whoAmI, type ProcSys } from '../../lib/grants/binding.js';
import { match } from '../../lib/grants/match.js';
import { realResolver, type Resolver } from '../../lib/grants/eligible.js';
import { bindingsByConversation, consumeOnce, listGrants } from '../../lib/grants/store.js';
import type { Grant } from '../../lib/grants/types.js';
import { grantRoots } from '../../lib/t3-bridge/policy.js';
import { maybeNudge, tailRecords, ecoPlusInEffect, appendLowered } from '../../lib/context-watch.js';
import { MODEL_PIN_LINE, agentDefinitionModel, parentModelFrom, pinSubagentModel } from '../../lib/agent-model-pin.js';
import { ecoPlusDispatchModel } from '../../lib/eco-plus-dispatch.js';
import { listAgentTargets } from '../../lib/agents/store.js';
import { pendingGateCutNotes } from '../../lib/gate-cut.js';
import { lateRecallForCall } from '../../lib/recall-render.js';
import { configLinkRefusal } from '../../lib/config-link-path.js';
import { SLACK_AS_OWNER_ENV, othersJobAt, slackAsOwnerRefusal, slackAsOwnerStop, slackDirectMessage, slackNeverAsOwner, slackWriteTool, type SlackStop } from '../../lib/slack/as-owner.js';
import { scopeOfContextRoot } from '../../lib/telegram/config.js';
import { ownSlackApp } from '../../lib/slack/own-app.js';
import { listVaults } from '../../lib/vaults.js';
import { conversationKeysFromEnv } from '../../lib/owner-words.js';
import { isDelegatedSuperChild } from '../../lib/super/handoff-task.js';
import { ownerStepRefusal, ownerSteps, stepCovered } from '../../lib/super/owner-step.js';

/**
 * Gate 1d's last sentence (sahip-karti-yerinde K8): a refused heavy step can still be the
 * owner's one tap. The same text as builder.ts `HEAVY_OWNER_RUN_CARD_LINE` (pinned by test; not
 * imported, so the hook stays light).
 */
export const OWNER_RUN_CARD_LINE = 'Still needed? Ask the owner with a run card: post a dream-view run card whose command is the bare command (put any cd inside the command, e.g. cd <folder> && <command>; no absolute cwd). His one tap runs it once in your working folder, and its result comes back to you.';

// ─── The grant gate (uye-bildirim K3, G1, Claude) ──────────────────────────────────────────────


export interface GrantGateDeps {
  sys?: ProcSys;
  resolve?: Resolver;
  /** The home the store lives under (default: the real one). */
  home?: string;
  now?: number;
  roots?: (project: string) => string[];
}

/** Tests only: what the in-process action reads instead of the real process table and disk. */
let grantGateDeps: GrantGateDeps | null = null;
export function _setGrantGateDeps(d: GrantGateDeps | null): void { grantGateDeps = d; }

const GRANT_REASON: Record<Grant['scope'], string> = {
  once: 'The owner allowed exactly this call, once.',
  job: 'The owner allowed this for this job.',
  member: 'The owner always allows this for this AI Team member.',
};

/**
 * The owner's grant that lets this Claude call run without asking, or null. Identity comes ONLY
 * from a binding the server wrote for the process it spawned (`whoAmI`): no environment marker
 * and no argument counts, so a `claude` an agent starts itself gets nothing. The store is read
 * only after a binding was found, and fresh on every call, so a removed rule stops at the next
 * step. A one-shot is spent here: of two hooks racing on it, one wins and the other asks.
 * Plan mode is the envelope the owner chose: never widened. Anything unreadable is null, which
 * leaves the CLI's own ladder to decide.
 */
export function grantGateAllow(
  input: Record<string, unknown>,
  toolName: string,
  toolInput: Record<string, unknown>,
  deps: GrantGateDeps = grantGateDeps ?? {},
): { grant: Grant; reason: string } | null {
  try {
    if (input.permission_mode === 'plan') return null;
    const conversationId = typeof input.session_id === 'string' ? input.session_id : '';
    if (!conversationId || !toolName) return null;
    const opts = deps.home ? { home: deps.home } : {};
    // The cheap look first: an unbound session pays one directory read, never the process table.
    const candidates = bindingsByConversation(conversationId, opts);
    if (!candidates.length) return null;
    const sys = deps.sys ?? realProcSys();
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const here = sys.realpath(cwd);
    if (!here) return null;
    // The caller's project is the one the server bound the process to (proven by pid, start time
    // and the current conversation id), never read off the cwd: a child working in its own
    // worktree or a linked code repo is still that project's crew.
    const binding = whoAmI({ conversationId }, sys, { mode: 'hook', ...opts });
    if (!binding) return null;
    const grants = listGrants(binding.project, opts);
    if (!grants.length) return null;
    const roots = (deps.roots ?? ((p: string) => grantRoots(p, opts)))(binding.project);
    // The cwd only resolves the call's paths, and must sit where that project's agents work (the
    // project, its linked repos and their worktrees, its own worktrees, the temp folders):
    // a session that moved anywhere else is asked.
    if (!cwdInRoots(here, roots)) return null;
    const g = match(grants, {
      project: binding.project, pin: binding.pin, ...(binding.member ? { member: binding.member } : {}), tool: toolName, input: toolInput,
    }, {
      project: binding.project, roots, cwd: here, resolve: deps.resolve ?? realResolver(),
      ...(deps.home ? { home: deps.home } : {}), ...(deps.now !== undefined ? { now: deps.now } : {}),
    });
    if (!g) return null;
    if (g.scope === 'once' && !consumeOnce(g.id, opts)) return null;
    return { grant: g, reason: GRANT_REASON[g.scope] };
  } catch {
    return null;
  }
}

/**
 * May a PreToolUse answer change the call's input (`updatedInput`)? Not under auto mode: its
 * classifier reviewed the ORIGINAL input before any hook, and Claude Code refuses a call whose
 * input a hook changed afterwards ("gave no verdict … a hook changed this call's input"). Every
 * other mode has no review to invalidate. One predicate for every rewrite this hook makes.
 */
export function rewritesInput(input: Record<string, unknown> | null | undefined): boolean {
  return input?.permission_mode !== 'auto';
}

/**
 * The model a dispatch is pinned to, or null (untouched): only the Fable cases of
 * {@link pinSubagentModel}. The parent's model is read from this hook's own transcript tail, never
 * from the Eco nudge (which returns early with Eco off).
 */
export function dispatchModelPin(input: Record<string, unknown>, toolInput: Record<string, unknown>, home: string = homedir()): 'opus' | null {
  const requested = typeof toolInput.model === 'string' ? toolInput.model : null;
  const type = typeof toolInput.subagent_type === 'string' ? toolInput.subagent_type : '';
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  if (requested && requested.trim()) return pinSubagentModel({ requested, definition: 'unknown', parentModel: null });
  const definition = agentDefinitionModel(type, cwd, home);
  if (definition !== 'none') return null;
  const path = typeof input.transcript_path === 'string' ? input.transcript_path : '';
  const parentModel = path ? parentModelFrom(tailRecords(path, 256 * 1024) as unknown as Record<string, unknown>[]) : null;
  return pinSubagentModel({ requested: null, definition, parentModel });
}

export function readStdin(): Record<string, unknown> | null {
  try {
    const raw = readStdinSync();
    if (raw === null) return null;
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ─── `--format codex`: the same hooks, printed in Codex's hook shape (Track T W3) ──────────

/** Our hook subcommands → Codex's hook event names (`.codex/hooks.json`, Claude-compatible). */
export const CODEX_HOOK_EVENTS: Readonly<Record<string, string>> = {
  'session-start': 'SessionStart',
  'user-prompt-submit': 'UserPromptSubmit',
  'post-tool-use': 'PostToolUse',
  'pre-tool-use': 'PreToolUse',
  'pre-compact': 'PreCompact',
  'subagent-start': 'SubagentStart',
  stop: 'Stop',
};

/** Events whose plain-text answer Codex takes as `additionalContext`; the rest must answer in JSON. */
const CODEX_CONTEXT_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'SubagentStart']);

/**
 * What a Codex hook prints for what our handler printed. A handler that already answers in JSON
 * (a pre-tool-use deny, a stop block, a sub-agent briefing) is passed through; plain text becomes
 * `hookSpecificOutput.additionalContext` on the events that can carry it, and nothing on the rest.
 */
export function codexHookAnswer(event: string, printed: string): string {
  const text = printed.trim();
  if (!text) return '';
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return text + '\n';
    } catch { /* plain text that starts with a brace */ }
  }
  if (!CODEX_CONTEXT_EVENTS.has(event)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }) + '\n';
}

/**
 * `dreamcontext hook <name> --format codex`. Two rules, both only under this flag, so a Claude
 * hook (no flag) is untouched byte for byte:
 *   - DREAMCONTEXT_CONTEXT_BY=bridge (set on the `codex app-server` a desktop Codex chat runs): the
 *     bridge already injects the brain, so a project's opt-in `.codex/hooks.json` stays quiet —
 *     EXCEPT pre-tool-use, whose `.env` / member-file gates must always fire;
 *   - everything the handler prints is collected and written once, at exit, in Codex's shape.
 */
export function beginCodexHookFormat(name: string): void {
  if (process.env.DREAMCONTEXT_CONTEXT_BY === 'bridge' && name !== 'pre-tool-use') process.exit(0);
  const event = CODEX_HOOK_EVENTS[name] ?? '';
  // The snapshot reads this for its per-tool ceiling (snapshot-budget.ts). Process memory, so no
  // child of this hook (a background sleep, a headless Claude run) inherits it.
  setHookTool('codex');
  const lines: string[] = [];
  console.log = (...args: unknown[]) => { lines.push(formatArgs(...args)); };
  // A Stop ends the prompt hook (context.ts): what it already took once (a carried chat, a first-time block) still prints.
  if (name === 'user-prompt-submit') process.once('SIGTERM', () => process.exit(143));
  process.once('exit', () => {
    const out = withCodexNotice(codexHookAnswer(event, lines.join('\n')), codexHookNotice);
    if (out) writeStdoutSync(out);
  });
}

/** The S-C6 warning the owner's own `codex` shows instead of a refusal. */
export const CODEX_GATE_WARNING = 'Warning: this changes Codex\'s own settings or hooks file, which holds dreamcontext\'s gate. It runs here, in your own Codex; a session dreamcontext opens is refused.';

/** A warning a Codex hook shows the owner (`systemMessage`), merged into its one answer at exit. */
let codexHookNotice = '';
function noteCodexHook(text: string): void { codexHookNotice = text; }

/** `out` (a Codex hook answer, or '') with `notice` as its `systemMessage`; one JSON line, so a deny beside it is never lost. */
export function withCodexNotice(out: string, notice: string): string {
  if (!notice) return out;
  let answer: Record<string, unknown> = {};
  if (out.trim()) {
    try { answer = JSON.parse(out) as Record<string, unknown>; } catch { return out; }
  }
  return `${JSON.stringify({ ...answer, systemMessage: notice })}\n`;
}

/**
 * A hook start's `--format <f>`: Codex's or Antigravity's answer shape, set up before the handler
 * runs; anything else (no flag, `claude`) is Claude's. The one place the format is read, for the
 * full CLI's `hook` commands (hook.ts preAction) and the gate bundle (gate.ts) alike.
 */
export function beginHookFormat(name: string, format: unknown): void {
  if (format === 'codex') beginCodexHookFormat(name);
  if (format === 'antigravity') beginAntigravityHookFormat(name);
}

/**
 * `dreamcontext hook pre-tool-use --format antigravity`: only the gate runs in this format. The
 * agent reads `{decision, reason}`; empty stdout is an allow, anything else it cannot read a deny.
 */
export function beginAntigravityHookFormat(name: string): void {
  if (name !== 'pre-tool-use') process.exit(0);
  setHookTool('antigravity');
  const lines: string[] = [];
  console.log = (...args: unknown[]) => { lines.push(formatArgs(...args)); };
  process.once('exit', () => {
    if (!lines.length) return;
    let reason = '';
    try {
      const out = (JSON.parse(lines.join('\n')) as { hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown } }).hookSpecificOutput;
      if (out?.permissionDecision === 'deny') reason = String(out.permissionDecisionReason ?? 'Denied by dreamcontext.');
    } catch { reason = 'Denied by dreamcontext: the gate could not read its own answer.'; }
    if (reason) writeStdoutSync(`${JSON.stringify({ decision: 'deny', reason })}\n`);
  });
}

// A Codex tool call in the Claude shape the gates read lives with the Codex gate (codex-her-yerde D6).
export { codexToolCallsAsClaude };

/**
 * Is `sessionId` a Super (main's or a member's) of the brain at `contextRoot`? Read off the records
 * on disk, the `session` field only; false on anything unreadable. Only asked for a line that waits
 * on CI or runs a browser, so the ordinary call never reads a record.
 */
export function superSessionOnDisk(contextRoot: string, sessionId: string): boolean {
  if (!sessionId) return false;
  const files = [join(contextRoot, 'state', '.super-agent.json')];
  try {
    const dir = join(contextRoot, 'state', '.super', 'members');
    if (lstatSync(dir).isDirectory()) for (const n of readdirSync(dir)) if (n.endsWith('.json') && !n.endsWith('.read-marks.json')) files.push(join(dir, n));
  } catch { /* no member supers */ }
  for (const f of files) {
    try {
      const st = lstatSync(f);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
      const v = JSON.parse(readFileSync(f, 'utf-8')) as { session?: unknown };
      if (v.session === sessionId) return true;
    } catch { /* unreadable: not this one */ }
  }
  return false;
}

/**
 * Why this shell line is refused by the CI gate, or null (plan sirket-yavaslik D6). Every session:
 * a foreground `gh run watch`, `gh pr checks --watch` or `gh run` polling loop becomes
 * `dreamcontext ci wait`. A Super session: no CI wait of any kind and no browser run either; the
 * child waits and reports, and the owner's next message does not queue behind a watch.
 */
/**
 * Where a foreground CI watch is ours to refuse: the same sessions the heavy-step limit holds
 * (gate 1d). Our own children, a Claude session inside a dreamcontext project, a Codex or
 * Antigravity session in a project that opted in. The Mac-wide Codex and Antigravity hooks run in
 * every folder: the owner's own sessions elsewhere are not ours to hold (review r1).
 */
export function ciWatchGated(cwd: string): boolean {
  if (process.env.DREAMCONTEXT_CONTEXT_BY) return true;
  if (hookTool() !== null) return codexProjectOptedIn(cwd);
  return resolveContextRoot(cwd) !== null;
}

export function ciGateRefusal(command: string, cwd: string, sessionId: string): string | null {
  const wait = ciWaitAny(command);
  const browser = !wait && /playwright|puppeteer|shots|verify|node|tsx|bun/.test(command) && browserAny(command, cwd);
  if (wait || browser) {
    const root = resolveContextRoot(cwd);
    if (root && superSessionOnDisk(root, sessionId)) {
      return `Not run: a Super does not ${wait ? `wait on CI (${wait})` : 'run a browser'}. Give it to the child that owns the work (super delegate, or super update <child>) and read the result from its report; the owner's next message must not wait behind this.`;
    }
  }
  const watch = ciWatchIn(command);
  if (watch && ciWatchGated(cwd)) {
    return `Not run: ${watch} holds this session in the foreground and hits the tool's 600 s ceiling. Run: dreamcontext ci wait <run-id> (or --branch <branch>: every run of this checkout's HEAD) with the Bash tool's timeout 600000; it returns before the ceiling (exit 4 = still running: run the same command again).`;
  }
  const poll = deployPollIn(command);
  if (poll && ciWatchGated(cwd)) {
    return `Not run: ${poll} has no end when the deploy fails, in the foreground or the background. Wait once, bounded: dreamcontext ci wait --url <the deployed URL> [--expect "<text only the new version shows>"] (5 min, Bash timeout 600000; on a GitHub Actions deploy: ci wait --branch <branch>). It ends "live <url>", "up <url>" (not confirmed: check your shots) or "failed <url>" with the last answer: report that and stop.`;
  }
  return null;
}

// ─── The owner's Slack connector (owner 2026-12-23) ──────────────────────────────────────────

/**
 * Why this call is stopped as a Slack message in the owner's name, or null (slack/as-owner.ts). Only
 * for an agent with its OWN installed Slack app: a member (its run, its chat, its crew), the
 * project's Super, or a job that Super gave out. The owner's own chat with no such agent, and an
 * agent with no app, keep today's behaviour. A call that does not write to Slack returns before
 * anything is read. Whether it may go is the owner's turn, the kind of place and their word.
 */
export function slackConnectorRefusal(
  input: Record<string, unknown>,
  toolName: string,
  opts: { home?: string; env?: NodeJS.ProcessEnv } = {},
): string | null {
  if (!slackWriteTool(toolName)) return null;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const ids = [...new Set([typeof input.session_id === 'string' ? input.session_id : '', ...conversationKeysFromEnv(env)].filter(Boolean))];
  const run = !!env.DREAMCONTEXT_AUTOMATION_RUN;
  // The shell may stand in another folder that has a brain of its own (a code repo, a worktree), and a
  // child may have started in one: the project it began in, then every brain of this Mac, is asked too.
  // A member's name counts only in the first two: another project may have a member called the same.
  const here = [
    hookContextRoot(env, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined),
    env.CLAUDE_PROJECT_DIR ? resolveContextRoot(env.CLAUDE_PROJECT_DIR) : null,
  ].filter((r): r is string => !!r);
  const roots = new Set([...here, ...listVaults(home).map((v) => join(v.path, '_dream_context'))]);
  for (const root of roots) {
    const child = isDelegatedSuperChild(root, ids);
    const named = here.includes(root) ? sessionMember(env, root, home) : null;
    if (!named && !child && !ids.some((id) => superSessionOnDisk(root, id))) continue;
    const own = ownSlackApp(root, (named ?? sessionMember(env, root, home))?.slug ?? 'super', home);
    if (!own) continue;
    const project = scopeOfContextRoot(root);
    // Antigravity's call carries its arguments in its own shape.
    const args = input.tool_input ?? (input.toolCall as { args?: unknown } | undefined)?.args;
    const why: SlackStop | null = run
      ? slackNeverAsOwner(project, home) ? 'no' : env[SLACK_AS_OWNER_ENV] === '1' ? null : 'turn'
      : slackAsOwnerStop(ids, { direct: slackDirectMessage(toolName, args), project }, home);
    return why && slackAsOwnerRefusal({ tool: toolName, app: own.app.name, who: run ? 'routine' : child ? 'child' : 'agent', why });
  }
  return null;
}

/**
 * Why this call waits for the owner in a job somebody else asked for, or null (izin-varsayilan:
 * spending, publishing and deleting always ask him). The call is read first, so ordinary work never
 * opens a file; whose job it is comes only from the mark the server wrote (slack/as-owner.ts).
 */
export function othersStepRefusal(
  input: Record<string, unknown>, toolName: string, toolInput: Record<string, unknown>, opts: { home?: string; env?: NodeJS.ProcessEnv } = {},
): string | null {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
  const steps = ownerSteps(toolName, toolInput, { cwd: cwd ?? process.cwd(), home, env });
  if (!steps.length) return null;
  const ids = [...new Set([typeof input.session_id === 'string' ? input.session_id : '', ...conversationKeysFromEnv(env)].filter(Boolean))];
  const job = othersJobAt(ids, home);
  const stopped = job && steps.find((s) => !stepCovered(s, job.granted));
  if (!stopped) return null;
  const root = hookContextRoot(env, cwd);
  return ownerStepRefusal(stopped, !(root && ids.some((id) => superSessionOnDisk(root, id))));
}

// ─── Loading by event (plan kural-yeri C8, C9; decisions 10, 11) ─────────────────────────────

/** An inject row's answer: the context it adds, and the served mark written once it rides. */
export interface EventInject { text: string; serve: () => void }
export interface EventGateResult { refuse: string | null; inject: EventInject | null }

/**
 * The event half of the gate for one call. A `refuse` row on a path this agent was not served:
 * today's act lead, today's act text (its `at: act` rules and patterns) and the records on the path,
 * once; the mark is written before the refusal is returned, and a call whose mark cannot be written
 * is never held (its retry could not pass). An `inject` row: its records as context. A shell call
 * that runs `dreamcontext guide <paths>` serves those paths, unless the same command has a refuse row
 * (`guide … && git push` is still refused). Pure on nothing matching: no store is read.
 */
export function eventGate(
  input: Record<string, unknown>,
  toolName: string,
  toolInput: Record<string, unknown>,
  opts: { home?: string; env?: NodeJS.ProcessEnv } = {},
): EventGateResult {
  const none: EventGateResult = { refuse: null, inject: null };
  const sid = typeof input.session_id === 'string' ? input.session_id : '';
  if (!sid) return none;
  const act = actKind(toolName, toolInput);
  // Codex and Antigravity: today's act gate only (their PreToolUse injection is out of scope).
  const rows = !hookTool() ? detect(toolName, toolInput) : act ? [actRow(act)] : [];
  const guided = toolName === 'Bash' ? guidePathsIn(typeof toolInput.command === 'string' ? toolInput.command : '') : [];
  if (rows.length === 0 && guided.length === 0) return none;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const root = hookContextRoot(env, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined);
  if (!root) return none;
  const agent = hookAgentId(input);
  const member = sessionMember(env, root, home);
  let gate: string | null | undefined;
  const records = (paths: readonly string[]): MemoryRecord[] => {
    if (gate === undefined) gate = personGate(root, home);
    return forSessionMember(recordsForPaths(root, paths, { gate, home }), member?.slug);
  };

  const refuseRows = rows.filter((r) => r.mode === 'refuse');
  for (const row of refuseRows) {
    const unserved = row.paths.filter((p) => !isPathServed(root, sid, agent, p, home));
    if (unserved.length === 0) continue;
    const today = row.act && !isActServed(root, sid, agent, row.act, home)
      ? deliverForTurn(root, { ...input, tool_name: toolName, tool_input: toolInput, surface: 'act' }, { member, home }).moment
      : [];
    let recs: MemoryRecord[] | null;
    try { recs = records(unserved); } catch { recs = null; }
    const room = Math.max(1_000, ACT_TEXT_MAX_CHARS - today.reduce((n, l) => n + l.length + 1, 0));
    const recLines = recs === null
      ? [`- Its memory could not be read here: run \`dreamcontext guide ${unserved.join(' ')}\` first.`]
      : renderRecords(recs, unserved, room);
    const lines = [...today, ...recLines];
    if (lines.length === 0) continue;
    const text = actRefusal(row.label as ActKind, { always: [], moment: lines, matched: [], chars: 0, considered: 0 });
    if (!text) continue;
    if (!markActServed(root, sid, agent, row.act ?? null, row.paths, home)) continue;
    return { refuse: text, inject: null };
  }

  if (guided.length > 0 && refuseRows.length === 0) markServed(root, sid, agent, guided, home);

  const injectPaths: string[] = [];
  for (const row of rows) {
    if (row.mode !== 'inject') continue;
    for (const p of row.paths) {
      if (injectPaths.includes(p) || guided.some((g) => g === p || p.startsWith(`${g}/`))) continue;
      if (!isPathServed(root, sid, agent, p, home)) injectPaths.push(p);
    }
  }
  if (injectPaths.length === 0) return none;
  let text: string | null = null;
  try { text = injectionText(records(injectPaths), injectPaths); } catch { text = null; }
  if (!text) return none;
  return { refuse: null, inject: { text, serve: () => { markServed(root, sid, agent, injectPaths, home); } } };
}

/**
 * `dreamcontext hook pre-tool-use`: the per-call gate. Reads the call from stdin and prints a deny,
 * an allow with context, or nothing (allow).
 */
export function runPreToolUse(): void {
  const input = readStdin();
  const deny = (reason: string): void => {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  };
  // Antigravity has no sandbox: a call this gate cannot read is refused, never waved through.
  const agy = hookTool() === 'antigravity' ? (input ? antigravityCallAsClaude(input) : null) : undefined;
  if (agy === null) {
    // Named, so a refusal in a sub-agent's row says which call the gate could not read.
    const name = (input?.toolCall as { name?: unknown } | undefined)?.name;
    deny(`Denied by dreamcontext: the gate could not read this tool call${typeof name === 'string' && /^[\w.-]{1,64}$/.test(name) ? ` (${name})` : ''}.`);
    return;
  }
  if (agy && process.env[GATE_BEAT_ENV]) {
    try { writeFileSync(process.env[GATE_BEAT_ENV], ''); } catch { /* a child without its beat stops itself */ }
  }
  // A shell in a skills folder instead of the project (a sub-agent's starts there): run it again in
  // the project (agent-runtime/adapters/gemini/gate.ts antigravitySkillsCwd).
  const projectCwd = agy && input ? antigravitySkillsCwd(input) : null;
  if (projectCwd) {
    deny(`Not run: this command would run in a skills folder, not in the project. Run it again with Cwd set to ${projectCwd}.`);
    return;
  }
  if (!input) process.exit(0); // allow — no input means nothing to gate

  let toolName = typeof input.tool_name === 'string' ? input.tool_name : '';
  let toolInput = (typeof input.tool_input === 'object' && input.tool_input !== null)
    ? input.tool_input as Record<string, unknown>
    : {};
  // A Codex hook (`--format codex`): a patch or shell call is read as the Claude tool the gates
  // know. A patch touching several files is judged by the one a gate refuses, if any.
  if (hookTool() === 'codex') {
    const calls = codexToolCallsAsClaude(toolName, toolInput);
    const at = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    // S-C6: Codex's own gate and trust files (`~/.codex`, every account home), with or without
    // the policy marker: a session dreamcontext opened (every one goes through the bridge, which
    // sets DREAMCONTEXT_AGENT_TOOL) must not rewrite its gate. The owner's own `codex` in a
    // terminal gets a warning line instead: security never breaks his own tool.
    const codexGate = calls.find((c) => {
      const file = typeof c.toolInput.file_path === 'string' ? c.toolInput.file_path : '';
      const command = c.toolName === 'Bash' && typeof c.toolInput.command === 'string' ? c.toolInput.command : '';
      return (!!file && isCodexGateFile(resolve(at, file)))
        || (!!command && (shellTouchesCodexGate(command) || !!shellWriteTarget(command, at, (abs) => isCodexGateFile(abs))));
    });
    if (codexGate) {
      if (process.env.DREAMCONTEXT_AGENT_TOOL || process.env[POLICY_GATE_ENV]) {
        deny('Blocked: this changes Codex\'s own settings or hooks file, which holds dreamcontext\'s gate. Agents never change it; leave it and say so.');
        return;
      }
      noteCodexHook(CODEX_GATE_WARNING);
    }
    // D7: a policy start (the bridge's marker) is judged under its surface policy; a missing or
    // malformed policy there is the short read policy. No marker: today's gates alone.
    if (process.env[POLICY_GATE_ENV]) {
      const raw = process.env[SURFACE_ENV];
      const policy = parseSurfacePolicy(raw);
      const refusal = codexPolicyRefusal(toolName, toolInput, at, { policy, env: process.env, unreadable: !surfacePolicyReadable(raw) });
      if (refusal) { deny(refusal); return; }
    }
    const pick = calls.find((c) => shareEdgeTarget(c.toolName, c.toolInput))
      ?? calls.find((c) => isMarketingEnvPath(typeof c.toolInput.file_path === 'string' ? c.toolInput.file_path : ''))
      ?? calls.find((c) => memberFileWriteTarget(c.toolName, c.toolInput, at))
      ?? calls.find((c) => ownerStoreWriteTarget(c.toolName, c.toolInput, at))
      ?? calls[0]!;
    toolName = pick.toolName;
    toolInput = pick.toolInput;
  }
  // An ALLOWED call carries the Eco nudge (context-watch.ts). Edit/Write and a user prompt were
  // its only triggers, and a Super child runs one long turn of shell calls: measured 2026-11-08,
  // children past 300k had made 3-14 edits all session, so the first nudge came at 629-709k and
  // the next never did. This hook already runs before every Bash and Agent call, so the nudge
  // costs no extra process. Claude only: another tool's transcript is not ours to read.
  // The grant gate (uye-bildirim K3, G1) lives here, in the one exit every allowed call takes:
  // so it runs LAST, after each deny gate above had its say, and never beside a refusal.
  // Claude format only: an Antigravity hook never allows on a grant (the bridge decides, once),
  // and a Codex hook's allow means something else.
  let eventInject: EventInject | null = null;
  const allow = (updatedInput: Record<string, unknown> | null = null): never => {
    if (!hookTool()) {
      let nudge: string | null = null;
      try {
        const watchRoot = hookContextRoot();
        nudge = watchRoot ? maybeNudge(watchRoot, input as Record<string, unknown>) : null;
      } catch { /* the nudge is advisory — never let it touch the tool call */ }
      // An earlier call whose gate the harness cut at its timeout ran unchecked: said here, once,
      // when it would have been refused (gate-cut.ts). Advisory, like the nudge.
      let cut: string | null = null;
      try { cut = pendingGateCutNotes(input as Record<string, unknown>); } catch { cut = null; }
      // This turn's recall answer, when its judge finished after the prompt hook stopped waiting.
      let late: string | null = null;
      try { late = agy ? null : lateRecallForCall(input as Record<string, unknown>); } catch { late = null; }
      // An inject row's records (plan kural-yeri C8): served for this agent once they ride.
      let event: string | null = null;
      try {
        if (eventInject) { event = eventInject.text; eventInject.serve(); }
      } catch { event = null; }
      const context = [late, cut, event, nudge].filter((s): s is string => !!s).join('\n\n') || null;
      const granted = agy ? null : grantGateAllow(input as Record<string, unknown>, toolName, toolInput);
      // A dispatch's prompt carries his always and hot rules (learning loop C7, D8): merged into
      // the one answer, an existing grant kept, none added for the append.
      if (granted || context || (updatedInput && rewritesInput(input as Record<string, unknown>))) {
        console.log(JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            ...(granted ? { permissionDecision: 'allow', permissionDecisionReason: granted.reason } : {}),
            ...(context ? { additionalContext: context } : {}),
            ...(updatedInput && rewritesInput(input as Record<string, unknown>) ? { updatedInput } : {}),
          },
        }));
      }
    }
    process.exit(0);
  };
  if (agy) {
    toolName = agy.toolName;
    toolInput = agy.toolInput;
    input.cwd = agy.cwd;
    const path = typeof toolInput.file_path === 'string' ? resolve(agy.cwd, toolInput.file_path) : '';
    const command = toolName === 'Bash' && typeof toolInput.command === 'string' ? toolInput.command : '';
    // Its own gate first: nothing below matters once the hook can be rewritten.
    // A move, delete or copy-over of a protected file or a folder above it takes the file along.
    const call = input.toolCall as { name: string; args?: unknown };
    const raw = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
    if (movesGuardedPlace(command ? 'Bash' : call.name, command ? toolInput : raw, agy.cwd)) {
      deny('Blocked: this moves, removes or copies over a place that holds dreamcontext\'s write gate, its own program files or the Meta token file. Agents never do that; leave it and say so.');
      return;
    }
    if ((path && isAntigravityGateFile(path)) || (command && shellWriteTarget(command, agy.cwd, isAntigravityGateFile))) {
      deny('Blocked: this is dreamcontext\'s write gate for Antigravity. Agents never change it.');
      return;
    }
    // No sandbox here, so the shell is read for the token file too: Claude's rule names file
    // tools. Any brain's token file counts: the hook may run in another project.
    const tokenFile = (p: string): boolean => isMarketingEnvPath(p, agy.cwd) || /\/_dream_context\/marketing\/\.env$/i.test(p);
    if ((path && tokenFile(path)) || (command && (shellWriteTarget(command, agy.cwd, tokenFile) || shellTouchesGuarded(command)))) {
      deny('Blocked: this file holds Meta access tokens, or this command touches dreamcontext\'s gate or its own program files. Agents never write them: setup is `mk init`, and rotation is the owner\'s. To verify config, run `dreamcontext mk config check`.');
      return;
    }
    // S9 (plan gemini-esitlik D10, D18): the surface's own policy, from the env the bridge or
    // `t3-run` set. Missing, malformed or out of schema = SHORT_READ_POLICY (history refused).
    // A call the policy admits, or hands to the bridge, still passes every gate below.
    const workspaces = Array.isArray(input?.workspacePaths) ? input.workspacePaths : [];
    const workspace = typeof workspaces[0] === 'string' && workspaces[0] ? workspaces[0] : process.cwd();
    const verdict = geminiPolicyVerdict(
      // The other workspaces: only the profile's own skills folders among them are readable (gate.ts).
      { name: call.name, args: raw, workspace, cwd: agy.cwd, skills: workspaces.slice(1).filter((w): w is string => typeof w === 'string') },
      { policy: parseSurfacePolicy(process.env[SURFACE_ENV]), env: process.env },
    );
    if (verdict.kind === 'deny') {
      deny(verdict.reason);
      return;
    }
  }

  // Gate 0 (incident 2026-11-25): a shell command that could wipe a home folder, one directly under it or root, or a
  // heredoc whose body holds its own end line (the rest would run as commands), never runs.
  // Read on the raw text, every format, before any other gate (shell-wipe-guard.ts).
  if (toolName === 'Bash') {
    const wipe = shellWipeRefusal(typeof toolInput.command === 'string' ? toolInput.command : '');
    if (wipe) { deny(wipe); return; }
    // Inside the app, quitting or killing it ends this very session (incident 2026-11-29).
    const quit = hostAppQuitRefusal(typeof toolInput.command === 'string' ? toolInput.command : '');
    if (quit) { deny(quit); return; }
  }

  // Gate 1: block direct writes/edits to _dream_context/marketing/.env
  // (Edit, Write, MultiEdit). Token files must only be touched by `mk init`
  // or by the user manually outside an agent session.
  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit') {
    const filePath = typeof toolInput.file_path === 'string' ? toolInput.file_path : '';
    if (isMarketingEnvPath(filePath)) {
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: [
            'Blocked: _dream_context/marketing/.env holds Meta access tokens.',
            'Agents must never write this file directly — initial setup is `mk init`,',
            'and rotation is a manual user action outside an agent session.',
            'If you need to verify config, run `dreamcontext mk config check`.',
          ].join(' '),
        },
      }));
      return;
    }
    // (Gate 1b, the Develop lead-edit guard, was retired 2026-10-11: the lead builds now.)
  }

  // Gate 1c: an AI Team member's file is written through the CLI. A hand edit moves its
  // approval hash, stops its next run and hands the owner a card (`member-file-guard.ts`).
  const memberFile = memberFileWriteTarget(toolName, toolInput, typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd());
  if (memberFile) {
    console.log(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: memberFileRefusal(memberFile) },
    }));
    return;
  }

  // Gate 1s (plan tahta-uyku-kopya D12): the Cloudflare key of shared board copies. Read or
  // write, any format, before the grant gate: no grant opens it, and the owner never needs an
  // agent to touch it (the CLI and the app read it themselves).
  if (shareEdgeTarget(toolName, toolInput)) {
    deny(shareEdgeRefusal());
    return;
  }

  // Gate 1f (uye-bildirim G3): the owner's grant store and approval registry. A session that
  // wrote either could allow itself, so every format refuses it, before the grant gate is
  // reached (a grant never opens the door to the grants).
  const ownerStore = ownerStoreWriteTarget(toolName, toolInput, typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd());
  if (ownerStore) {
    deny(ownerStoreRefusal(ownerStore));
    return;
  }

  // Gate 1e: a hand-written Excalidraw scene goes back to the `draw` skill's builder. Every
  // tool: a Gemini write carries its content (`antigravityCallAsClaude`); a Codex patch carries
  // a path only, which the gate lets through. Only inside a dreamcontext project, so a Mac-wide
  // hook never judges a folder that is not one; anything unreadable is allowed (guidance, not safety).
  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit') {
    try {
      const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
      const refusal = resolveContextRoot(cwd) ? excalidrawHandWriteRefusal(toolName, toolInput) : null;
      if (refusal) {
        console.log(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal },
        }));
        return;
      }
    } catch {
      // fail open
    }
  }

  // Gate 1f2 (owner 2026-12-23): the owner's own Slack connector never writes for an agent that has
  // its own Slack app, unless the owner asked for their own name. Every format, before the act gate:
  // that one lets the retry through, this one does not. Unreadable = as before (fail open).
  try {
    // Antigravity's own name of the call: a file argument makes the gates above read it as an edit.
    const named = agy ? (input.toolCall as { name?: unknown }).name : toolName;
    const slack = slackConnectorRefusal(input as Record<string, unknown>, typeof named === 'string' ? named : toolName);
    if (slack) { deny(slack); return; }
  } catch { /* fail open */ }

  // Gate 1f3 (izin-varsayilan): in a job somebody else asked for, what spends, publishes or deletes
  // waits for the owner. Before the act gate too, which lets a retry through.
  try {
    const step = othersStepRefusal(input as Record<string, unknown>, toolName, toolInput);
    if (step) { deny(step); return; }
  } catch { /* fail open */ }

  // Gate 1g (learning loop D16d, C7): before something that cannot be taken back (a publish, a
  // push, a release, an MCP tool that sends), his `act` rules and the matching section of every
  // `at: act` pattern, opened in full. Context added to an allowed call is read only after it
  // ran, so the FIRST such call of a session is refused once with that text as the reason; the
  // retry passes. A call not on the list returns before any store is read; any error lets it through.
  //
  // Loading by event (plan kural-yeri C8, C9): the same gate, on the detector table. A refuse row
  // (release, outbound message, paid generation, payment) stops the first unserved call of THIS
  // agent once with today's lead text, today's act text and the records on its paths; an inject
  // row adds its records to the allowed call (merged into the one `allow()` answer below). Keyed
  // per (vault, session, agent): a sub-agent is served on its own, the main chain again after a
  // compaction. Codex and Antigravity keep today's act gate only.
  try {
    const event = eventGate(input as Record<string, unknown>, toolName, toolInput);
    if (event.refuse) { deny(event.refuse); return; }
    eventInject = event.inject;
  } catch { /* fail open: the act gate never blocks a call it could not read */ }

  // Gate 1c (plan sirket-yavaslik D6): no foreground CI watch past `ci wait`, and a Super
  // never waits on CI or runs a browser. Read only when the line could be one; any error lets
  // the call through.
  if (toolName === 'Bash') {
    try {
      const command = typeof toolInput.command === 'string' ? toolInput.command : '';
      const at = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
      const reason = ciGateRefusal(command, at, typeof input.session_id === 'string' ? input.session_id : '');
      if (reason) { deny(reason); return; }
    } catch { /* fail open */ }
  }

  // Gate 1c2 (2026-12-13, "şu tip sorular telefonu kitliyor"): a shell read of Claude's own saved
  // output through the account home's `projects` link stops on a permission card nothing can
  // lift; the same command on the real path never asks (config-link-path.ts). Claude only: the
  // link and the card are Claude Code's.
  if (toolName === 'Bash' && !hookTool() && !agy) {
    try {
      const reason = configLinkRefusal(typeof toolInput.command === 'string' ? toolInput.command : '');
      if (reason) { deny(reason); return; }
    } catch { /* fail open */ }
  }

  // Not a gate (2026-12-15): a simulator this agent boots is recorded, so the app's sweep can
  // shut it down once the agent is gone (lib/agent-simulators.ts). Never blocks the call. Only
  // Claude's session id is one the sweep can see live; any other tool's (a Codex thread) is
  // recorded as unknown, which keeps the simulator while the tab lives.
  // Only a command that runs now is noted: a boot refused below never happens, and one inside
  // `builder heavy` is noted by that command when it starts.
  const noteBoot = (command: string): void => {
    if (!command.includes('simctl') || /\bdreamcontext\s+builder\s+heavy\b/.test(command)) return;
    const claudeSession = !hookTool() && !agy && typeof input.session_id === 'string' ? input.session_id : null;
    noteSimulatorBoot(command, process.env, claudeSession, !hookTool() && !agy);
  };

  // Gate 1d: a heavy step goes through the lock and the repeat limit. Measured 2026-10-31:
  // 88% of them went straight past `builder`, so the limit would count almost nothing.
  if (toolName === 'Bash') {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    const kind = directHeavy(command, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined);
    if (!kind) { noteBoot(command); allow(); }
    const suggested = heavySuggestion(command, { redOpen: kind === 'suite' && suiteRedOpen(typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd()) });
    // The Mac-wide Codex hook runs in every Codex session in every folder: the owner's own
    // builds are not ours to hold. Our children and a project that opted in keep the limit.
    if (hookTool() === 'codex' && !process.env.DREAMCONTEXT_CONTEXT_BY && !codexProjectOptedIn(typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd())) { noteBoot(command); process.exit(0); } // allow
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: kind === 'browser' && process.env.DREAMCONTEXT_CHAT_TAB === '1'
          ? chatBrowserRefusal(command, suggested)
          : [
          heavyRefusalLead(command, kind ?? 'check', suggested),
          `Run it as: ${suggested}`,
          ...(kind === 'simulator' ? [] : ['A check that already passed on the same code prints its receipt instead of running (--fresh runs it anyway).']),
          kind === 'suite'
            ? 'The full suite runs once per release cut, after its build; a fix reruns only the red files (dreamcontext builder test --failed), never the whole suite again.'
            : kind === 'simulator'
              ? 'The simulator starts when its turn comes and closes with the work. Needed across several calls? Boot it alone the same way, and shut it down (xcrun simctl shutdown <device>) as soon as you are done.'
            : 'Changed files only? dreamcontext builder test <slug> --wave <n|final> --related <files> is faster.',
          OWNER_RUN_CARD_LINE,
        ].join(' '),
      },
    }));
    return;
  }

  // A dispatch's prompt with his always and hot rules appended; null on any error or when none ride.
  // Never under auto mode: its classifier reviews the call BEFORE this hook, and a changed input
  // is refused as unreviewed ("a hook changed this call's input after auto mode reviewed it"),
  // so a harmless Agent call was lost and its refusal reached the owner as an Allow card. The
  // same rules still reach the sub-agent through the SubagentStart hook (`subagent-start`).
  // The same one answer also pins the model off Fable (agent-model-pin.ts): an explicit Fable
  // model, or none under a Fable parent for an agent with no model of its own, becomes opus.
  const dispatchInput = (): Record<string, unknown> | null => {
        if (!rewritesInput(input as Record<string, unknown>)) {
          // The prompt stays as it is: keep it for the sub-agent's start, which picks the rules its
          // job is about (plan hiz-kural-cocuklara D2). Never throws.
          // Only inside a brain: a stash nobody's SubagentStart will read is a wasted write.
          if (typeof input.session_id === 'string' && typeof toolInput.prompt === 'string'
            && hookContextRoot(process.env, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined) !== null) {
            stashDispatchJob(input.session_id, typeof toolInput.subagent_type === 'string' ? toolInput.subagent_type : null, toolInput.prompt);
          }
          return null;
        }
    let prompt: string | null = null;
    try {
      const dRoot = hookContextRoot(process.env, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined);
      if (dRoot && typeof toolInput.prompt === 'string') {
        prompt = appendToDispatch(toolInput.prompt, deliverForTurn(dRoot, { ...input, surface: 'dispatch' }, { member: sessionMember(process.env, dRoot) })) || null;
      }
    } catch { prompt = null; }
    let model: 'opus' | null = null;
    try { model = dispatchModelPin(input as Record<string, unknown>, toolInput); } catch { model = null; }
    if (!prompt && !model) return null;
    const out: Record<string, unknown> = { ...toolInput };
    if (prompt) out.prompt = prompt;
    if (model) {
      out.model = model;
      const base = typeof out.prompt === 'string' ? out.prompt : '';
      out.prompt = base ? `${base}\n\n${MODEL_PIN_LINE}` : MODEL_PIN_LINE;
    }
    return out;
  };
  // Eco Plus (plan eco-plus D6, K4): an Opus/Fable dispatch runs on `sonnet`, the judges kept.
  // Computed apart from the prompt append and merged into the one `updatedInput`; sent even
  // when nothing is appended. Claude format only; any error leaves the dispatch as it is.
  const dispatchUpdate = (): Record<string, unknown> | null => {
    const appended = dispatchInput();
    if (hookTool() || agy) return appended;
    let rewrite: ReturnType<typeof ecoPlusDispatchModel> = null;
    try {
      // A kept-heavy tree (an escalated job) keeps its sub-agents too (ECO_PLUS_KEEP_ENV).
      if (ecoPlusInEffect()) {
        const dRoot = hookContextRoot(process.env, typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined);
        rewrite = ecoPlusDispatchModel(toolInput, true, {
          projectDir: process.env.CLAUDE_PROJECT_DIR || null,
          memberSlugs: () => { try { return dRoot ? listAgentTargets(dRoot).map((m) => m.slug) : []; } catch { return []; } },
        });
      }
    } catch { rewrite = null; }
    if (!rewrite) return appended;
    appendLowered({
      site: 'agent',
      agentType: typeof toolInput.subagent_type === 'string' ? toolInput.subagent_type : '',
      session: typeof input.session_id === 'string' ? input.session_id : undefined,
      from: rewrite.from,
      to: rewrite.model,
    });
    return { ...(appended ?? toolInput), model: rewrite.model };
  };
  if (toolName === 'Task') allow(dispatchUpdate());

  // Gate 2: redirect default Explore agent to dreamcontext-explore.
  if (toolName !== 'Agent') allow();

  const subagentType = typeof toolInput.subagent_type === 'string'
    ? toolInput.subagent_type : '';

  // Only gate the default Explore agent. Case/whitespace-tolerant so a casing
  // variant ("explore") still hits the gate, while never matching our own
  // redirect target ("dreamcontext-explore", which !== "explore").
  if (subagentType.trim().toLowerCase() !== 'explore') allow(dispatchUpdate());

  // Only gate when _dream_context/ exists (context-managed projects)
  const root = resolveContextRoot();
  if (!root) allow(dispatchUpdate()); // no context directory, default Explorer is fine

  // Block default Explorer and redirect to context-aware version
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: [
        'Default Explorer blocked: this project has _dream_context/ with curated context.',
        'Use Agent with subagent_type "dreamcontext-explore" instead.',
        'It checks context files first (data structures, tech stack, features) before searching the codebase,',
        'saving thousands of tokens. Pass the same prompt — it has identical search capabilities.',
      ].join(' '),
    },
  }));
}
