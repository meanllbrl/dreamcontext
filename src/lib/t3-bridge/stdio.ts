/**
 * The bridge child's stdio loop: `dreamcontext t3-chat` reads the stream-json frames our chat
 * server writes to a `claude` child and drives a BridgeSession; it prints Claude stream-json back.
 *
 * Input frames handled (exactly what agent-chat.ts writes to its child):
 *   - `user`                    → a turn, or a steer when one is running; `/clear` alone rotates
 *                                 into a fresh thread (Eco handoff, plan §4d)
 *   - `control_response`        → the owner's answer to an approval or question card
 *   - `control_request` interrupt / set_model / set_permission_mode → done, then acked
 *   - control_request stop_task → one sub-agent stopped when the tool can (Codex), else an error
 *   - control_request mcp_status → the servers the session holds, answered beside the queue
 *   - any other control_request → acked with an error (rewind, MCP: not on this tool yet)
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexChildEnv, codexCommand } from '../codex-bin.js';
import { BridgeOpenTimeout, BridgeSession, toolLabel, type BridgeSessionOptions } from './session.js';
import { isOpenRouterId } from '../model-id.js';
import { contextWindowOf } from '../context-window.js';
import { openRouterEffort, openRouterModel } from '../openrouter/catalog.js';
import { codexTakesCatalog, writeRunCatalog } from '../openrouter/codex-catalog.js';
import { OPENROUTER_KEY_ENV, openRouterKey } from '../openrouter/key.js';
import { NO_KEY_LINE, OWNER_EXCLUDE_UNREAD_LINE, isModelMetadataNotice, isOpenRouterLine, notConnectedLine, openRouterErrorLine, openRouterLaunch, ownerShellExclude, statusInError, toolLabelFor } from '../openrouter/launch.js';
import { syncAntigravitySkills } from '../antigravity-skills.js';
import { syncAntigravityRoles } from '../agent-runtime/adapters/gemini/roles.js';
import { findPackageDir } from '../catalog.js';
import { codexRoleArgs, prepareCodexKit, type CodexKit, type CodexKitOptions } from '../codex-skills.js';
import { toolNote, toolText } from '../tool-text.js';
import { GATE_BEAT_ENV, syncAntigravityGate } from '../agent-runtime/adapters/gemini/gate.js';
import { codexEscalationNote, codexSurfaceVerbs } from '../agent-runtime/adapters/codex/verbs.js';
import { HOST_RELAY_ENV, spawnCliRunner, startHostRelay } from '../agent-runtime/adapters/codex/host-relay.js';
import { codexPolicyRoots } from './policy.js';
import { agentPlaces, isGeminiRead } from '../agent-runtime/core/surface-policy.js';
import { checkAcpServers } from '../antigravity-mcp.js';
import { INSTANCE_PRIMARY_ID, isInstanceAccountId, isInstanceTool } from '../instance-accounts.js';
import { carriedText, recordThreadTurn } from './instance-threads.js';
import { antigravityFailureKind } from './to-wire.js';
import { MAX_DEVELOPER_INSTRUCTIONS, acpBrainMcpServer, codexConfigArg, acpLeanMcpServers, acpStoreServers, claudeLaunchArgs, codexBrainMcpArgs, codexLaunchArgs, codexLeanMcpArgs, codexStrictArgs, leanMcpNames, parseCodexMcpList, scrubbedCodexEnv, type CodexListedServer } from './launch.js';
import { codexInstanceSettings, isCodexAccountId } from './accounts.js';
import { HIDDEN_TITLE_PROMPT, TabTitler, titleBlock, titleIn } from './tab-title.js';
import type { WireFrame } from './to-wire.js';
import { fitCodexContext, type BrainContext } from './context.js';
import { appendSubagentStep } from './subagent-log.js';
import { isInjectedUserText } from './codex-history.js';
import { isCardFeedbackText } from '../chat-view-spec.js';
import { expandSlash, slashCommandNames } from './slash.js';
import { codexStorePlan, planArgv, planLaunchArgs, probeCodexMcp, type CodexLiveServer } from '../codex-mcp.js';
import { POLICY_GATE_ENV, SURFACE_ENV, capacityStep, capacityUntil, defaultSentId, getAdapter, markCapacity, shortPolicy, type FallbackFrame, type ModelInfo, type SurfacePolicy } from '../agent-runtime/index.js';

export type AppContext = { key: string; text: string };

/** How many times one owner turn climbs the capacity ladder before it stops (D6). */
export const CHAT_LADDER_MAX = 6;

/**
 * One owner turn's ladder bookkeeping in a chat (D6; end review r1+r2, class fallback-outlives-its-turn).
 *
 * A rung the ladder took answers for as long as the grey line and the picker say, never longer:
 *  - When the ladder first moves off the owner's choice, that choice is remembered, `''` (the
 *    account's default, a pane started with no `--model`) included, with the id that was refused.
 *  - At each later owner turn the choice comes back only once the refused id's capacity mark (the
 *    one the picker reads, 15 minutes) has expired: while it is live the chat stays on the fallback
 *    (the footer "… 15 dakika sonra yeniden denenir" is then exactly true, and no turn pays a known
 *    refusal again); the check repeats at every owner turn until it restores.
 *  - The owner's own `set_model` always wins and drops the pending restore.
 *  - A turn the owner stopped is never sent again on another rung, and an attempt that belongs to
 *    an earlier turn (it was waiting on the model list when the owner sent a new message) is dropped.
 */
export class ChatLadderTurn<P = unknown> {
  /** The owner's words of this turn, sent again on the next rung; null = nothing to repeat. */
  prompt: P | null = null;
  /** The tools this turn ran (a refused turn that ran one is never retried). */
  tools: string[] = [];
  /** The exact ids tried in this turn. */
  tried = new Set<string>();
  rungs = 0;
  /** Bumped at every owner turn: a ladder attempt carries the turn it belongs to. */
  turn = 0;
  /** The owner's choice the ladder moved off (`''` = the account default) and the id refused; null = none pending. */
  private pending: { choice: string; refused: string } | null = null;
  private stopped = false;

  /** `isMarked(model)`: a live capacity mark for that exact id on this account (injectable: tests pass a clock). */
  constructor(private readonly isMarked: (model: string) => boolean = () => false) {}

  /**
   * A new owner turn: its bookkeeping starts over. Returns the owner's choice to set back before
   * the turn is sent (`{ model: '' }` = the account default), or null: nothing moved, or the
   * refused id's mark is still live (then it stays pending and is asked again next turn).
   */
  beginOwnerTurn(prompt: P): { model: string } | null {
    this.turn += 1;
    this.stopped = false;
    this.prompt = prompt;
    this.tools = [];
    this.tried = new Set();
    this.rungs = 0;
    if (!this.pending) return null;
    if (this.pending.refused && this.isMarked(this.pending.refused)) return null;
    const back = { model: this.pending.choice };
    this.pending = null;
    return back;
  }

  /** The owner picked a model himself: his pick stands, nothing is set back. */
  ownerSetModel(): void { this.pending = null; }

  /** The owner pressed Stop in this turn. */
  ownerStopped(): void { this.stopped = true; }

  /** May this turn's capacity result go again on another rung? Never after a Stop, never an aborted end. */
  mayRetry(frame: { terminal_reason?: unknown }): boolean {
    return !this.stopped && frame.terminal_reason !== 'aborted';
  }

  /** Is an attempt started in `turn` still this turn's (no owner message came since)? */
  current(turn: number): boolean { return turn === this.turn; }

  /**
   * The ladder moves the session off `current` (the model in force, `''` = the account default,
   * refused as `refused`) to `next`. The first move away from the owner's choice is the one
   * remembered; later rungs, in this turn or while the restore waits, never overwrite it.
   */
  moved(current: string, next: string, refused: string = current): void {
    if (!this.pending) this.pending = { choice: current, refused };
    this.rungs += 1;
    this.tried.add(next);
    this.tools = [];
  }
}

/**
 * One capacity refusal in a chat (D6, C5): the next rung on the same account, as the exact model id
 * to send, and the frame the pane draws as the grey line. The refused id is matched against the
 * account's models (a model alone, or a model at one of its efforts). A turn that ran a tool, a
 * model not in the list, or no rung left: `next` null, the frame's `to` null (stopped). Never
 * another account (S5), never a rung already tried in this turn.
 */
export function chatCapacityStep(i: {
  tool: string; account: string; refused: string; models: ModelInfo[]; familyOrder: string[];
  ranTools: readonly string[]; tried?: ReadonlySet<string>; home?: string;
}): { next: string | null; frame: FallbackFrame } {
  let model = i.refused;
  let effort: string | null = null;
  for (const m of i.models) {
    if (m.id === i.refused) { model = m.id; effort = null; break; }
    const e = m.efforts.find((x) => defaultSentId(m.id, x.id) === i.refused);
    if (e) { model = m.id; effort = e.id; break; }
  }
  const tried = i.tried ?? new Set<string>();
  // A rung this turn already tried counts as marked, whether or not its mark reached the file.
  const models = i.models.map((m) => ({ ...m, efforts: m.efforts.map((e) => (tried.has(defaultSentId(m.id, e.id)) ? { ...e, capacityUntil: Number.MAX_SAFE_INTEGER } : e)) }));
  const step = capacityStep({ tool: i.tool, account: i.account, model, effort, models, familyOrder: i.familyOrder, ranTools: i.ranTools, ...(i.home ? { home: i.home } : {}) });
  const next = step.next ? defaultSentId(step.next.model, step.next.effort) : null;
  if (next && tried.has(next)) return { next: null, frame: { ...step.frame, to: null } };
  return { next, frame: step.frame };
}

/** The ack of a live mode switch on a tool whose policy rides its process env (D10). */
export const OR_MODEL_REOPENS = 'An OpenRouter model change reopens this chat with the new model.';
export const MODE_SWITCH_REOPENS = 'The permission mode changes on a fresh process: this conversation reopens with the new mode.';

/** S1's one degraded start: an interactive Bypass whose gate hook could not be set up. */
export const GEMINI_GATE_LOSS_NOTICE = "Gemini'nin kapısı kurulamadı: okumalar ve web serbest, her düzenleme ve komut sana sorulur.";

/**
 * S1 (plan gemini-esitlik C4): a start whose gate hook could not be set up is refused, whatever its
 * run kind. The one exception is an interactive run whose policy is Table A's Bypass row with
 * nothing taken away (`fullBypass`): it starts at `default`, every edit and command a card, with
 * the notice. An unattended run is always refused: nobody would answer the cards.
 */
export function gateStartRule(o: {
  gate: { ok: true } | { ok: false; reason: string } | null;
  policy: SurfacePolicy;
  fullBypass: boolean;
  unattended?: boolean;
  label: string;
}): { refuse: string } | { degrade: boolean; notice: string | null } {
  if (!o.gate || o.gate.ok) return { degrade: false, notice: null };
  if (!o.unattended && o.policy.run === 'interactive' && o.fullBypass) return { degrade: true, notice: GEMINI_GATE_LOSS_NOTICE };
  return { refuse: `${o.label} did not start: its write gate could not be set up (${o.gate.reason}).` };
}

/**
 * The surface policy a bridge start runs under (D18): the one `t3-chat` or `t3-run` computed from
 * the start's spec. A start that names none (an older server's line) is `SHORT_READ_POLICY`,
 * narrowest: the bridge never derives a policy itself.
 */
export function bridgePolicy(args: Pick<StdioArgs, 'surface' | 'mode' | 'cwd'>): SurfacePolicy {
  return args.surface ?? shortPolicy('chat');
}

/**
 * A Codex policy start (plan codex-her-yerde D1): a Codex start whose spec `t3-chat` or `t3-run`
 * read into a policy. Only the five opened surfaces name a spec on Codex; every other Codex start
 * runs exactly as before.
 */
export function isCodexPolicyStart(args: Pick<StdioArgs, 'tool' | 'surface' | 'policyStart'>): boolean {
  return args.tool === 'codex' && !!args.surface && args.policyStart === true;
}

/**
 * D7: the run marker, set only on a Codex policy start; an inherited one is always dropped, so a
 * start that is not one never asks the Mac-wide Codex gate to enforce a policy it does not run.
 */
export function withPolicyMarker(env: NodeJS.ProcessEnv, policyStart: boolean): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  if (policyStart) out[POLICY_GATE_ENV] = '1';
  else delete out[POLICY_GATE_ENV];
  return out;
}

/**
 * Whether a Gemini start offers MCP servers (the brain, the owner's stores, a child's lean set):
 * only when its policy has `mcp: true` (D18).
 */
export const instanceOffersMcp = (_args: Pick<StdioArgs, 'surface'>, policy: SurfacePolicy): boolean => policy.mcp;

export interface StdioArgs {
  readonly tool: BridgeSessionOptions['tool'];
  readonly cwd: string;
  readonly model: string;
  readonly effort?: string;
  /** A chat: with no `effort`, an OpenRouter model's own default is sent, as the chat's chip shows. */
  readonly sendDefaultEffort?: boolean;
  readonly mode: string;
  readonly paneId: string;
  readonly resume?: string;
  readonly briefingFile?: string;
  readonly extraRoots?: readonly string[];
  readonly binaryPath?: string;
  /** A non-#0 Codex account id (plan r5 §4b). Absent = account #0, `~/.codex`. */
  readonly account?: string;
  /** An earlier thread whose end this fresh thread carries (a move to another account). */
  readonly carry?: string;
  /** A Super child's lean MCP subset (launch.ts `codexLeanMcpArgs`). */
  readonly mcpConfig?: string;
  /** Nothing from the owner's Codex config: no MCP servers, no web search (`codexStrictArgs`). */
  readonly strictMcp?: boolean;
  /** The owner's MCP servers from the app's stores: a chat's, as Claude gets `--mcp-config`. */
  readonly storeMcp?: boolean;
  /** Nobody is watching (a Super child on a tool with no sandbox): no card, and no gate no run. */
  readonly unattended?: boolean;
  /**
   * The surface policy core computed for this start (D18). It reaches the agent's gate as
   * `DREAMCONTEXT_SURFACE`, always overwriting an inherited value. Absent = {@link bridgePolicy}.
   */
  readonly surface?: SurfacePolicy;
  /**
   * Codex only (plan codex-her-yerde D1): `surface` came from the start's own spec, so this start
   * runs under it (mode, sandbox roots, marker, asks). A Codex start without it runs as before,
   * whatever `surface` says (`t3-run` names every run's policy for its env only).
   */
  readonly policyStart?: boolean;
  /** Codex: start a thread that is never stored (a run that leaves no session behind). */
  readonly ephemeral?: boolean;
}

export interface StdioDeps {
  readonly input: NodeJS.ReadableStream;
  readonly write: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  /** T3's Claude driver: only the Claude engine's child has it (claude-kit.ts). */
  readonly claudeKit?: BridgeSessionOptions['claudeKit'];
  /** Tests: a replay client instead of `codex app-server`. */
  readonly clientFactory?: BridgeSessionOptions['clientFactory'];
  readonly runtimePolicyOverride?: BridgeSessionOptions['runtimePolicyOverride'];
  /** Tests: what a Codex chat reads (skills, roles); production lays it out under ~/.dreamcontext/codex. */
  readonly codexKit?: (o: CodexKitOptions) => CodexKit;
  /** Tests: stands in for `codex mcp list --json`. */
  readonly listMcp?: () => CodexListedServer[] | null;
  /** Tests: does the installed Codex read our model list? */
  readonly takesCatalog?: (file: string) => boolean;
  /** Tests: stands in for a transient Codex's `mcpServerStatus/list` (the sign-in state per server). */
  readonly probeAuth?: typeof probeCodexMcp;
  /** Called by `/clear` after the fresh thread opened (consumes the handoff record). What it
   *  returns rides the NEXT turn as untrusted app context (the handoff banner). */
  readonly onRotated?: (nativeThreadId: string) => AppContext[] | void;
  /** The real child (main.ts): end the session on SIGTERM/SIGINT. Never in tests. */
  readonly handleSignals?: boolean;
  /** Tests: stands in for asking each tool server. */
  readonly checkServers?: typeof checkAcpServers;
  /** Called once the session holds its thread (records pane → thread for resume). */
  readonly onReady?: (nativeThreadId: string) => void;
  /** Does this pane's tab still want a name from its agent? Absent = never (tests, headless). */
  readonly tabWantsTitle?: () => boolean;
  /** Called on every agent frame of a turn (an `assistant` or a tool's `user` frame): the pane's
   *  thread is mapped as soon as the tool has written it (eco.ts `onProgress`). */
  readonly onProgress?: (nativeThreadId: string) => void;
  /** Called on every `result` (Eco measurement). What it returns rides the next turn. */
  readonly onResult?: (session: BridgeSession, frame: WireFrame) => AppContext[] | void;
  /** Tests: a start that never answers is refused sooner. */
  readonly openLimitMs?: number;
  /** The brain (context.ts): the snapshot at session start and after `/clear`, the prompt hook on
   *  every owner turn. Absent = no brain (tests, the T3 Claude engine). */
  readonly brain?: Pick<BrainContext, 'session' | 'prompt' | 'drain'> & Partial<Pick<BrainContext, 'takeNotice' | 'edited' | 'onStopBlock' | 'compacting'>>;
  /** The thread's transcript on disk (Codex's rollout, Antigravity's conversation), for the hooks. */
  readonly transcriptFor?: (nativeThreadId: string) => string | null;
}

const userText = (frame: Record<string, unknown>): string => {
  const msg = frame.message as { content?: unknown } | undefined;
  const content = msg?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text')
    .map((b) => b.text)
    .join('');
};

/** Every message down an error's causes: T3 wraps the one that says why. */
function causeChain(err: unknown): string[] {
  const out: string[] = [];
  let at: unknown = err;
  for (let i = 0; i < 8 && at; i++) {
    out.push(String((at as { detail?: unknown }).detail ?? (at as { message?: unknown }).message ?? at));
    at = (at as { cause?: unknown }).cause;
  }
  return out;
}

/** T3's own typed answer, anywhere down the causes. */
function requiresSignIn(err: unknown): boolean {
  let at: unknown = err;
  for (let i = 0; i < 8 && at; i++) {
    if ((at as { requiresSignIn?: unknown }).requiresSignIn === true) return true;
    at = (at as { cause?: unknown }).cause;
  }
  return false;
}

const CLOSE_LIMIT_MS = 5_000;
const MCP_LIST_LIMIT_MS = 15_000;

/** Run until stdin ends. Resolves with the exit code. */
/** How long a Stop's ack waits for the agent before it goes out anyway (the server kills at 5 s). */
const ACK_STOP_MS = 1_000;
/** How long a stopped message waits for its hook to print what it has; later than this, it still reaches the next turn. */
const STOPPED_HOOK_MS = 2_000;

/**
 * One Codex server's `mcp_status` row from the tools its live thread shows. Tools = connected;
 * an answer with none = failed. No answer yet (the thread is not open, or the server is still
 * starting and the ask ran out of time) is `pending`, never `failed`: a fresh chat's servers take
 * seconds to start, and a `failed` there told the pane, the health hook and the agent that working
 * servers were broken, and stopped the server's settle polling while they were still starting.
 */
export function codexMcpRow(name: string, count: number | null | undefined, needsAuth = false): Record<string, unknown> {
  if (typeof count !== 'number') return { name, scope: 'dynamic', status: 'pending' };
  // No tools, and Codex's own server status says it holds no sign-in: the state a Claude chat shows too.
  if (count === 0 && needsAuth) return { name, scope: 'dynamic', status: 'needs-auth' };
  return { name, scope: 'dynamic', status: count > 0 ? 'connected' : 'failed', tools: Array.from({ length: count }, () => ({})) };
}

/** The MCP status ask, which is answered beside the frame queue. */
function isMcpStatusAsk(obj: object): obj is Record<string, unknown> {
  const frame = obj as { type?: unknown; request?: unknown };
  return frame.type === 'control_request' && !!frame.request && typeof frame.request === 'object' && (frame.request as { subtype?: unknown }).subtype === 'mcp_status';
}

/**
 * Where the words a turned-down question owes the tool go (`BridgeSession.answer`): an instance
 * tool (ACP: Antigravity) takes no message into a running turn, so they wait for its end, with
 * no line to the owner (they are not his); otherwise they go now (Codex steers them in).
 */
export function owedWordsRoute(tool: string, busy: boolean): 'hold' | 'send' {
  return isInstanceTool(tool) && busy ? 'hold' : 'send';
}

/** A top-level assistant frame's text blocks, joined. */
function assistantText(frame: WireFrame): string {
  const content = (frame.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : '')).join('').trim();
}

/**
 * The words a failed turn shows in the pane. The pane draws a turn's text, never its `result`, and
 * Claude Code says its own failures as text ("You've hit your session limit…"); a bridge tool's
 * failure lived only in the `result`, so a Codex refusal ended the turn in silence and the owner
 * read the one limit on screen, Claude's, as the reason (2026-11-11). Every failed turn is
 * therefore said first, as a `<synthetic>` line naming its tool. A Stop says nothing (the owner
 * did it), nor does a failure the turn already put in words, nor a sub-agent's.
 */
export function failureNotice(frame: WireFrame, label: string, shownText: string): WireFrame | null {
  if (frame.type !== 'result' || frame.is_error !== true || frame.parent_tool_use_id || frame.terminal_reason === 'aborted') return null;
  const said = typeof frame.result === 'string' ? frame.result.trim() : '';
  if (!said || said === 'Interrupted' || (shownText && shownText.includes(said))) return null;
  const text = said.toLowerCase().includes(label.toLowerCase()) ? said : `${label}: ${said}`;
  return {
    type: 'assistant',
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] },
    parent_tool_use_id: null,
    session_id: frame.session_id ?? '',
  };
}

/**
 * The host relay of a start (host-relay.ts), or null: a Codex policy start whose surface has named
 * verbs, in a sandbox that writes its private temp, runs those verbs on the host whatever the model
 * asks. Bypass has no sandbox to leave; Plan and a read-only start (a review step) have no folder
 * both sides can write, so they keep the escalation note alone.
 */
export function hostRelayPlan(o: { policyStart: boolean; mode: string; policy: SurfacePolicy; cwd: string; privateTmp: string; env: NodeJS.ProcessEnv }): { dir: string; verbs: string[]; roots: string[] } | null {
  if (!o.policyStart || o.mode === 'bypassPermissions' || o.mode === 'plan') return null;
  // The relay admits nothing an escalation ask of the same verb would not (codexBridgeVerdict):
  // commands allowed on the run, and R2, every PATH folder outside where the agent writes, since
  // the host run looks up `git` and the rest on the session's PATH.
  if (o.policy.denied.includes('shell')) return null;
  const places = agentPlaces({ projectRoot: o.cwd, policy: o.policy, env: o.env, tmp: [o.privateTmp, tmpdir(), '/tmp', '/private/tmp', '/var/tmp'] });
  if (!isGeminiRead('true', o.env, places)) return null;
  const verbs = codexSurfaceVerbs(o.policy);
  if (!verbs.length) return null;
  const roots = codexPolicyRoots(o.policy, { cwd: o.cwd, privateTmp: o.privateTmp });
  let tmp = o.privateTmp;
  try { tmp = realpathSync.native(o.privateTmp); } catch { /* as given */ }
  return roots.includes(tmp) ? { dir: join(o.privateTmp, 'dc-relay'), verbs, roots } : null;
}

export async function runBridgeStdio(args: StdioArgs, deps: StdioDeps): Promise<number> {
  const home = deps.home ?? homedir();
  // Codex by absolute path, with a PATH its launcher's `env node` resolves on: what the readiness
  // row promised is what starts. Test doubles (a replay client) start nothing, so resolve nothing.
  const realCodex = args.tool === 'codex' && !deps.clientFactory;
  const binaryPath = args.binaryPath ?? (realCodex ? codexCommand({ home }) : undefined);
  const childEnv = realCodex ? codexChildEnv(deps.env) : deps.env;
  // An OpenRouter model (plan openrouter-modeller D1, D2): a Codex start whose model has the
  // OpenRouter shape. The owner reads "OpenRouter", never Codex, in every line this bridge writes.
  const orId = args.tool === 'codex' && isOpenRouterId(args.model) ? args.model : null;
  const shownTool = toolLabelFor(args.tool, args.model, toolLabel);
  // Opt-in frame trace for debugging a bridge pane (`DREAMCONTEXT_T3_DEBUG=<file>`): frame types
  // and subtypes only, never their text.
  const debugFile = deps.env.DREAMCONTEXT_T3_DEBUG;
  const trace = (dir: string, f: Record<string, unknown>): void => {
    if (!debugFile) return;
    const req = (f.request ?? f.response) as { subtype?: unknown; request_id?: unknown } | undefined;
    try { appendFileSync(debugFile, `${new Date().toISOString()} ${dir} ${String(f.type)}${f.subtype ? `/${String(f.subtype)}` : ''}${req?.subtype ? ` ${String(req.subtype)}` : ''}${req?.request_id ? ` ${String(req.request_id).slice(-12)}` : ''}\n`); } catch { /* best effort */ }
  };
  const keepsThread = isInstanceTool(args.tool) && !args.ephemeral;
  const titler = new TabTitler(deps.tabWantsTitle ?? (() => false));
  /** A turn just ended with the tab unnamed: ask once, out of sight, then send only the name. */
  const nameTab = async (): Promise<void> => {
    const title = titleIn(await session.hiddenTurn(HIDDEN_TITLE_PROMPT));
    // `<synthetic>`: a local reply, not a turn starting; the pane stays idle.
    if (title) emit({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: titleBlock(title) }] }, parent_tool_use_id: null, session_id: session.nativeThreadId });
  };
  /** The last words the pane was shown in this turn: a failure already said there is not repeated. */
  let shownText = '';
  /** The model the session runs on now (`set_model` moves it), for a capacity mark. */
  let currentModel = args.model;
  /** A `set_model` to or from an OpenRouter model (plan openrouter-modeller D6): never a live switch. */
  const orModelSwitch = (m: unknown): boolean => typeof m === 'string' && !!m && m !== currentModel && (!!orId || isOpenRouterId(m));
  const emit = (frame: WireFrame): void => {
    // No server capacity for the model (to-wire.ts `dc_capacity`): it is marked for 15 minutes on
    // this account (C5), keyed by the exact id the server named, else the one sent.
    if (frame.type === 'result' && !frame.parent_tool_use_id && frame.dc_capacity && typeof frame.dc_capacity === 'object') {
      const named = (frame.dc_capacity as { model?: unknown }).model;
      const model = typeof named === 'string' && named ? named : currentModel;
      if (model) markCapacity('gemini', instanceAccount ?? INSTANCE_PRIMARY_ID, model, { home });
    }
    const notice = failureNotice(frame, shownTool, shownText);
    if (notice) emit(notice);
    trace('out', frame);
    deps.write(JSON.stringify(frame) + '\n');
    if (frame.type === 'assistant' && !frame.parent_tool_use_id) shownText = assistantText(frame) || shownText;
    if (frame.type === 'result' && !frame.parent_tool_use_id) shownText = '';
    // After the frame, on a later tick: the session clears its run only once this `result` is out.
    if (titler.observe(frame)) setImmediate(() => { nameTab().catch((err) => { trace('err', { type: String(err).slice(0, 200) }); }); });
  };
  // A private temp folder for this process: Codex's only writable temp (plan §6).
  const privateTmp = mkdtempSync(join(tmpdir(), 'dc-codex-'));
  /** App context owed to the next turn (a handoff banner, an Eco nudge). */
  const pending: AppContext[] = [];
  const owe = (ctx: AppContext[] | void): void => { if (ctx) pending.push(...ctx); };
  /** Local answers (an `/effort` sent mid-turn) owed AFTER the running turn's result: the server
   *  counts a turn per result, so answering early would close the running turn on its books. */
  const heldAnswers: WireFrame[] = [];
  /** Owner messages sent while an Antigravity turn ran: ACP cannot steer a running turn, so each
   *  waits for the turn's end and then goes in as the next turn (TABLO row 3). */
  const heldMessages: string[] = [];
  /** A local answer the pane reads as the agent's, keeping its books (`<synthetic>`). */
  const say = (text: string): void => emit({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: session?.nativeThreadId ?? '' });
  /** A local reply to a command the server opened a turn for: its text, then a synthetic result. */
  const answerLocally = (text: string): void => {
    const answer: WireFrame[] = [
      { type: 'assistant', message: { role: 'assistant', model: args.model, content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: session.nativeThreadId },
      { type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, total_cost_usd: 0, usage: {}, session_id: session.nativeThreadId, dc_tool: args.tool, dc_synthetic: true },
    ];
    // A turn held on an async question is still open on the server's books too.
    if (session.busy || session.wire.holding) heldAnswers.push(...answer);
    else for (const f of answer) emit(f);
  };
  /** Edit cards open in this turn (tool_use id → file): a clean result runs the edit checks (row 11). */
  const openEdits = new Map<string, string>();
  const noteEdit = (frame: WireFrame): void => {
    if (!deps.brain?.edited || frame.parent_tool_use_id) return;
    const content = (frame.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const b of content as Array<Record<string, any>>) {
      if (frame.type === 'assistant' && b?.type === 'tool_use' && b.name === 'Edit' && typeof b.input?.file_path === 'string') openEdits.set(String(b.id), b.input.file_path);
      if (frame.type === 'user' && b?.type === 'tool_result' && openEdits.has(String(b.tool_use_id))) {
        const file = openEdits.get(String(b.tool_use_id))!;
        openEdits.delete(String(b.tool_use_id));
        if (b.is_error !== true) deps.brain.edited(session.nativeThreadId, file);
      }
    }
  };
  /** Codex died: stop reading stdin so the bridge exits (non-zero) and the pane shows it ended. */
  let endInput: (() => void) | null = null;
  /** A tool without Codex's app context: has this thread really had the snapshot? */
  let brainSent = false;
  let fatal = false;
  let session: BridgeSession;
  // The account this pane runs on: its private home and its file credential store.
  // An OpenRouter run has no account: it runs on the primary Codex home (D2), whatever `args.account` says.
  const account = !orId && args.tool === 'codex' && args.account && isCodexAccountId(args.account) ? codexInstanceSettings(home, args.account) : null;
  // C2: an OpenRouter start is refused before anything spawns when the model is not connected or
  // there is no key; else its key is read here, once, and goes ONLY into the app-server env below.
  const orRow = orId ? openRouterModel(orId, home) : null;
  const orKey = orRow ? openRouterKey(home) : null;
  if (orId && (!orRow || !orKey)) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: !orRow ? notConnectedLine(orId) : NO_KEY_LINE, num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool });
    rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  // An OpenRouter model runs at a level it lists. With none asked, only a chat sends the model's own
  // default (its chip shows it); a headless run (sleep, an eval) names none and sends none.
  const startEffort = orRow && (args.effort || args.sendDefaultEffort) ? openRouterEffort(orRow, args.effort) : args.effort;
  // His own excludes are carried over (the override replaces Codex's array); excludes this reader
  // cannot read refuse the start: a third party's shell never sees what he chose to hide.
  const own = orRow ? ownerShellExclude(home) : null;
  if (own?.unread) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: OWNER_EXCLUDE_UNREAD_LINE, num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool });
    rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  // The model's real window reaches Codex only through a list of ours (codex-catalog.ts).
  const takesCatalog = deps.takesCatalog ?? ((file: string) => !!binaryPath && codexTakesCatalog({ bin: binaryPath, file, env: scrubbedCodexEnv(childEnv), cwd: args.cwd, home }));
  const orCatalog = orRow ? writeRunCatalog(privateTmp, orRow.id, orRow.contextLength) : null;
  const orPairs = orRow && own ? openRouterLaunch({ model: orRow.id, contextLength: orRow.contextLength, ownerExclude: own.exclude, catalogFile: orCatalog && takesCatalog(orCatalog) ? orCatalog : null }) : [];
  // A narrow surface hears from Codex which servers exist, and starts with none but its own.
  const listMcp = deps.listMcp ?? (() => {
    const r = spawnSync(binaryPath ?? (process.platform === 'win32' ? 'codex.cmd' : 'codex'), ['mcp', 'list', '--json'], { cwd: args.cwd, env: scrubbedCodexEnv(childEnv), encoding: 'utf-8', timeout: MCP_LIST_LIMIT_MS, shell: process.platform === 'win32' });
    return r.status === 0 ? parseCodexMcpList(r.stdout) : null;
  });
  // S-C4: a Codex policy start whose policy has no tool servers starts with none but its own.
  const strictArgs = (args.strictMcp || (isCodexPolicyStart(args) && !args.surface!.mcp)) && args.tool === 'codex'
    ? codexStrictArgs(
      listMcp(),
      [...(deps.brain ? ['dreamcontext'] : []), ...leanMcpNames(args.mcpConfig)],
    )
    : '';
  if (strictArgs === null) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Codex did not start: one of the MCP servers in its config could not be switched off for this run.', num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool });
    rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  const instanceAccount = isInstanceTool(args.tool) && args.account && isInstanceAccountId(args.account) ? args.account : null;
  // The skills go in the account's profile as a chat opens, so no project and no sign-in owes a step.
  const skills = isInstanceTool(args.tool) ? syncAntigravitySkills(instanceAccount ?? INSTANCE_PRIMARY_ID, { home }) : null;
  // Lane 2 seam: Claude's roles as the account's sub-agents (adapters/gemini/roles.ts), same moment.
  if (isInstanceTool(args.tool)) syncAntigravityRoles(instanceAccount ?? INSTANCE_PRIMARY_ID, { home });
  // Codex: our skills, the project's and the owner's Claude skills, and Claude's agents as roles,
  // all under ~/.dreamcontext/codex, pointed at for this app-server only (codex-skills.ts).
  // A replay client (tests) answers only what it recorded: it gets the kit only when one is given.
  const kitOf = deps.codexKit ?? (deps.clientFactory ? null : prepareCodexKit);
  const codexKit = args.tool === 'codex' && kitOf ? kitOf({ home, cwd: args.cwd }) : null;
  const toolSkills = skills ?? codexKit?.skills ?? null;
  let skillsLoss = toolSkills && !toolSkills.ok ? `${shownTool} is running without dreamcontext's skills: ${toolSkills.reason}.` : null;
  // The gate hook, the same way: per account profile, as a chat opens (adapters/gemini/gate.ts).
  const gate = isInstanceTool(args.tool) ? syncAntigravityGate(instanceAccount ?? INSTANCE_PRIMARY_ID, { node: process.execPath, cli: deps.env.DREAMCONTEXT_CLI || process.argv[1] || '', home }) : null;
  // The surface policy (D18): what the caller computed, else the chat row of this mode.
  const policy = bridgePolicy(args);
  // A Codex policy start (plan codex-her-yerde D1, D3): only a start whose spec `t3-chat` read.
  // Every other Codex start keeps today's mode, roots, env and asks.
  const codexPolicyStart = isCodexPolicyStart(args);
  const mapped = isInstanceTool(args.tool) || codexPolicyStart ? getAdapter(args.tool)?.permissions.map(policy) : undefined;
  if (codexPolicyStart && (!mapped || 'refused' in mapped)) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: mapped && 'refused' in mapped ? mapped.refused : 'Codex is not a registered tool.', num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool });
    rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  const rule = gateStartRule({ gate, policy, fullBypass: !!mapped && 'mode' in mapped && mapped.mode === 'bypassPermissions', unattended: args.unattended, label: shownTool });
  if ('refuse' in rule) {
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: rule.refuse, num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool });
    rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  // No gate, no Bypass: the owner's card stands in, and the owner hears why (S1's one exception).
  const gateLoss = rule.degrade ? rule.notice : null;
  // D3: a Codex policy start runs in the mode its policy maps to; Plan stays Plan (narrowest).
  const startMode = gateLoss ? 'default'
    : codexPolicyStart && mapped && 'mode' in mapped && args.mode !== 'plan' ? mapped.mode
      : args.mode;
  let gateNotice = gateLoss;
  // D7: the run marker tells the Mac-wide Codex gate this session's policy is its to enforce.
  if (codexPolicyStart) deps.env[POLICY_GATE_ENV] = '1';
  else delete deps.env[POLICY_GATE_ENV];
  const gateBeat = args.unattended ? join(privateTmp, 'gate-beat') : '';
  if (gateBeat) deps.env[GATE_BEAT_ENV] = gateBeat;
  // The agent and its gate hook inherit the policy; an inherited value is always overwritten, so
  // a `dreamcontext ask` started from a chat runs under its own policy, never the chat's.
  const surfaceJson = JSON.stringify(policy);
  deps.env[SURFACE_ENV] = surfaceJson;
  const offersMcp = !isInstanceTool(args.tool) || instanceOffersMcp(args, policy);
  // The agent inherits this: the hook knows it is one of ours, and keeps the heavy-step limit.
  if (isInstanceTool(args.tool)) deps.env.DREAMCONTEXT_CONTEXT_BY = 'bridge';
  const brainServer = isInstanceTool(args.tool) && deps.brain && offersMcp
    ? acpBrainMcpServer({ node: process.execPath, cli: deps.env.DREAMCONTEXT_CLI || process.argv[1] || '', root: args.cwd, tabSession: deps.env.DREAMCONTEXT_TAB_SESSION, marks: deps.env })
    : null;
  const storePlan = args.storeMcp && args.tool === 'codex' && !args.strictMcp
    ? codexStorePlan({ home, projectRoot: args.cwd, node: process.execPath, cli: deps.env.DREAMCONTEXT_CLI || process.argv[1] || '', listed: listMcp()?.map((s) => s.name) ?? null })
    : null;
  const mcpNode = process.execPath;
  const mcpCli = deps.env.DREAMCONTEXT_CLI || process.argv[1] || '';
  // The owner's servers ride `session/new` as the brain does; a child gets its lean subset only.
  const askedServers = !isInstanceTool(args.tool) || !offersMcp ? [] : [
    ...(args.storeMcp && !args.strictMcp ? acpStoreServers(codexStorePlan({ home, projectRoot: args.cwd, node: mcpNode, cli: mcpCli, listed: [] }).routes, { node: mcpNode, cli: mcpCli }) : []),
    ...(args.mcpConfig ? acpLeanMcpServers(args.mcpConfig, { node: mcpNode, cli: mcpCli }) : []),
  ];
  // One server that will not start refuses every turn of the session (antigravity-mcp.ts): each is
  // asked first, and one that does not answer stays out and the owner hears which.
  const checked = askedServers.length ? await (deps.checkServers ?? checkAcpServers)(askedServers, { env: deps.env }) : new Map<string, string>();
  const keptServers = askedServers.filter((s) => checked.get(s.name) === 'connected');
  const leftServers = askedServers.filter((s) => checked.get(s.name) !== 'connected').map((s) => s.name);
  let serversNotice = leftServers.length ? `${shownTool} is running without ${leftServers.join(', ')}: ${leftServers.length > 1 ? 'they' : 'it'} did not answer, or asked for a sign-in this tool cannot do. Settings > Tool servers shows why.` : null;
  const instanceServers = [...(brainServer ? [brainServer] : []), ...keptServers];
  /**
   * The servers this chat was given, as the tool's session reports them. Antigravity: the brain and
   * what the check before `session/new` found (a server left out stays out for the session). Codex:
   * its own app-server's server status, asked of the live thread (`codexMcpRow`: no answer yet is
   * `pending`); a store server the plan left out is `failed`.
   */
  const mcpStatusRows = async (): Promise<Record<string, unknown>[]> => {
    if (isInstanceTool(args.tool)) {
      return [
        ...(brainServer ? [{ name: brainServer.name, status: 'connected', scope: 'dynamic' }] : []),
        ...askedServers.map((s) => {
          const said = checked.get(s.name);
          return { name: s.name, scope: 'dynamic', status: said === 'connected' ? 'connected' : said === 'needs-auth' ? 'needs-auth' : 'failed' };
        }),
      ];
    }
    if (args.tool !== 'codex') return [];
    const names = [...new Set([...(deps.brain ? ['dreamcontext'] : []), ...leanMcpNames(args.mcpConfig), ...(storePlan?.routes.map((r) => r.name) ?? [])])];
    const counts = await session.mcpToolCounts(names);
    // A server that answered with no tools may just be signed out: Codex's own status says which.
    const silent = names.filter((n) => counts.get(n) === 0);
    const auth = silent.length ? codexSignedOut() : null;
    return [
      ...names.map((name) => {
        // Never wait for the sign-in read: until it lands a tool-less server is pending (the settle asks again).
        if (counts.get(name) === 0 && auth?.rows === undefined) return { name, scope: 'dynamic', status: 'pending' };
        return codexMcpRow(name, counts.get(name), auth?.rows?.some((r) => r.name === name && r.authStatus === 'not_logged_in') === true);
      }),
      ...(storePlan?.left ?? []).filter((l) => !names.includes(l.name)).map((l) => ({ name: l.name, scope: 'dynamic', status: 'failed' })),
    ];
  };
  // One transient Codex tells which tool-less servers hold no sign-in. Read in the background, one at a
  // time, refreshed after 15 s; the status ask answers from the last read and never waits for it.
  // rows: undefined = no read finished yet, null = the read failed (the old `failed`).
  let authRead: { at: number; rows: CodexLiveServer[] | null | undefined } = { at: 0, rows: undefined };
  let authFlight = false;
  const codexSignedOut = (): { rows: CodexLiveServer[] | null | undefined } => {
    if (!authFlight && Date.now() - authRead.at > 15_000) {
      authFlight = true;
      void (deps.probeAuth ?? probeCodexMcp)({ bin: binaryPath ?? (process.platform === 'win32' ? 'codex.cmd' : 'codex'), argv: storePlan ? planArgv(storePlan) : [], env: scrubbedCodexEnv(childEnv), cwd: args.cwd, deadlineMs: 20_000 })
        .catch(() => null)
        .then((rows) => { authRead = { at: Date.now(), rows }; authFlight = false; });
    }
    return authRead;
  };
  const relayPlan = hostRelayPlan({ policyStart: codexPolicyStart, mode: startMode, policy, cwd: args.cwd, privateTmp, env: childEnv });
  const relayDir = relayPlan?.dir ?? '';
  const launchArgs = isInstanceTool(args.tool) ? '' : args.tool === 'claude'
    ? claudeLaunchArgs({ briefingFile: args.briefingFile })
    : [
      account?.launchArgs ?? '',
      ...orPairs.map((p) => codexConfigArg(p.key, p.value)),
      codexLaunchArgs({ ...(args.briefingFile ? { briefingFile: args.briefingFile } : {}), ...(orRow ? { label: orRow.name } : {}), note: [toolNote('codex', { roles: codexKit?.roles.map((r) => r.name) ?? [], ...(toolSkills?.ok ? { skills: toolSkills.names } : {}) }), codexPolicyStart ? codexEscalationNote(policy) : ''].filter(Boolean).join('\n\n') }),
      codexKit ? codexRoleArgs(codexKit.roles) : '',
      strictArgs,
      // S-C4: a Codex policy start with no web has no web search either (strict already says so).
      codexPolicyStart && !policy.network && !strictArgs ? codexConfigArg('web_search', '"disabled"') : '',
      // The brain's write path (§4a): only with a brain, i.e. when the chat gets its context.
      deps.brain ? codexBrainMcpArgs({ node: process.execPath, cli: deps.env.DREAMCONTEXT_CLI || process.argv[1] || '', root: args.cwd, tabSession: deps.env.DREAMCONTEXT_TAB_SESSION, marks: deps.env }) : '',
      args.mcpConfig ? codexLeanMcpArgs(args.mcpConfig, { node: process.execPath, cli: deps.env.DREAMCONTEXT_CLI || process.argv[1] || '' }) : '',
      storePlan ? planLaunchArgs(storePlan) : '',
    ].filter(Boolean).join(' ');
  /**
   * The capacity ladder in a chat (plan gemini-esitlik D6, C5, criterion 16): a turn the tool
   * refused for lack of server capacity (to-wire.ts `dc_capacity`) that ran no tool goes again,
   * the same words in the same conversation, on the next rung of the same account; the pane gets
   * the grey line as the C5 frame. A refusal after a tool ran, or with no rung left, ends the turn
   * with the frame's `to: null` (and its `ranTools`). Never another account.
   */
  // The refused id's capacity mark decides when the owner's choice comes back (the same mark the picker reads).
  const ladder = new ChatLadderTurn<{ text: string; context: AppContext[] }>((model) => {
    const id = getAdapter(args.tool)?.id;
    return !!id && capacityUntil(id, instanceAccount ?? INSTANCE_PRIMARY_ID, model, { home }) !== null;
  });
  const ladderTakes = (frame: WireFrame): boolean => {
    if (frame.type === 'assistant' && !frame.parent_tool_use_id) {
      const content = (frame.message as { content?: unknown } | undefined)?.content;
      if (Array.isArray(content)) for (const b of content as Array<Record<string, unknown>>) if (b?.type === 'tool_use' && typeof b.name === 'string') ladder.tools.push(b.name);
      return false;
    }
    if (!isInstanceTool(args.tool) || frame.type !== 'result' || frame.parent_tool_use_id || frame.dc_synthetic || !frame.dc_capacity || typeof frame.dc_capacity !== 'object') return false;
    // A turn the owner stopped ends as it ended: never sent again on another rung.
    if (!ladder.mayRetry(frame)) return false;
    const adapter = getAdapter(args.tool);
    if (!adapter) return false;
    const named = (frame.dc_capacity as { model?: unknown }).model;
    const refused = typeof named === 'string' && named ? named : currentModel;
    const account = instanceAccount ?? INSTANCE_PRIMARY_ID;
    const ranTools = [...new Set(ladder.tools)];
    const prompt = ladder.prompt;
    ladder.tried.add(refused);
    // A turn that ran a tool, or one we cannot repeat, stops here: the frame says so, then the result.
    if (!prompt || ranTools.length || ladder.rungs >= CHAT_LADDER_MAX) {
      emit(chatCapacityStep({ tool: adapter.id, account, refused, models: [], familyOrder: adapter.familyOrder, ranTools, tried: ladder.tried, home }).frame as unknown as WireFrame);
      return false;
    }
    if (refused) markCapacity(adapter.id, account, refused, { home });
    const attemptTurn = ladder.turn;
    void (async () => {
      const models = await adapter.models(account).catch(() => [] as ModelInfo[]);
      // The owner sent a new message while the rungs were read: this attempt is the old turn's and
      // is dropped (no move, no send), so the old words never run behind the new turn.
      if (!ladder.current(attemptTurn)) return;
      // A Stop that came while the rungs were read: the turn ends as it is.
      if (!ladder.mayRetry(frame)) { onSessionFrame(frame, true); return; }
      const step = chatCapacityStep({ tool: adapter.id, account, refused, models, familyOrder: adapter.familyOrder, ranTools, tried: ladder.tried, home });
      emit(step.frame as unknown as WireFrame);
      if (!step.next) { onSessionFrame(frame, true); return; }
      ladder.moved(currentModel, step.next, refused);
      session.setModel(step.next);
      currentModel = step.next;
      chain = chain.then(() => session.send(prompt.text, prompt.context)).catch((err) => {
        emit({ type: 'system', subtype: 'bridge_error', message: String(err).slice(0, 400), dc_tool: args.tool });
        onSessionFrame(frame, true);
      });
    })();
    return true;
  };
  /** Every frame the session emits, in order (the ladder may hold a capacity result back). */
  function onSessionFrame(frame: WireFrame, skipLadder = false): void {
    if (orRow) {
      // D7: Codex's "Model metadata for <id> not found" item is not the owner's to read.
      if (frame.type === 'assistant' && isModelMetadataNotice(assistantText(frame))) { trace('drop', { type: 'model metadata notice' }); return; }
      // D10: a failed turn says what OpenRouter did in our words, never an upstream body.
      // Only the turn's own failure (to-wire's `dc_turn_failed`): a Stop, a "send that again" line
      // or a local start failure keeps its words (review r1 edge-cases, error-line-overmatch).
      if (frame.type === 'result' && frame.is_error && frame.dc_turn_failed === true && typeof frame.result === 'string' && frame.result && !isOpenRouterLine(frame.result)) {
        frame = { ...frame, result: openRouterErrorLine(statusInError(frame.result), orRow.name) };
      }
    }
    if (!skipLadder && !orRow && ladderTakes(frame)) return;
    emit(frame);
    noteEdit(frame);
    if (session && !frame.dc_synthetic && (frame.type === 'assistant' || frame.type === 'user')) deps.onProgress?.(session.nativeThreadId);
    if (keepsThread && frame.type === 'assistant' && (frame.message as { model?: unknown } | undefined)?.model !== '<synthetic>') {
      const content = (frame.message as { content?: unknown } | undefined)?.content;
      const said = Array.isArray(content) ? content.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('') : '';
      recordThreadTurn(session?.nativeThreadId ?? '', args.cwd, 'assistant', said, home, args.account);
    }
    // A refused or failed turn may never have put the snapshot in the thread: the next one carries it.
    if (frame.type === 'result' && frame.is_error) brainSent = false;
    // A synthetic result (the /clear or /effort answer) is not a turn Codex ran: it records nothing.
    if (frame.type === 'result' && !frame.dc_synthetic) owe(deps.onResult?.(session, frame));
    // A local answer held behind a running turn goes out after that turn's own result.
    if (frame.type === 'result' && !frame.dc_synthetic && heldAnswers.length) for (const f of heldAnswers.splice(0)) emit(f);
    // Messages that waited for this turn go in now, as one turn, the way a steer joins one.
    if (frame.type === 'result' && !frame.dc_synthetic && heldMessages.length) {
      const text = heldMessages.splice(0).join('\n\n');
      setImmediate(() => { chain = chain.then(() => handle({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })).catch(() => undefined); });
    }
  }
  // Before the open: a pane closed during a stuck start must still end the agent T3 started.
  const opening = new AbortController();
  let opened = false;
  const onSignal = (): void => {
    if (!opened) { opening.abort(); return; }
    // A Codex that ignores the close must not hold the exit: the app-server ends at stdin's EOF.
    setTimeout(() => { process.exit(0); }, CLOSE_LIMIT_MS).unref();
    void session.close().finally(() => { relay?.stop(); rmSync(privateTmp, { recursive: true, force: true }); process.exit(0); });
  };
  if (deps.handleSignals) { process.once('SIGTERM', onSignal); process.once('SIGINT', onSignal); }
  const agentEnv = withPolicyMarker({ ...scrubbedCodexEnv(childEnv), TMPDIR: privateTmp, ...(args.tool !== 'claude' ? { DREAMCONTEXT_AGENT_TOOL: args.tool, DREAMCONTEXT_AGENT_ACCOUNT: orId ? '' : args.account ?? '' } : {}), ...(deps.brain ? { DREAMCONTEXT_CONTEXT_BY: 'bridge' } : {}), [SURFACE_ENV]: surfaceJson, ...(relayDir ? { [HOST_RELAY_ENV]: relayDir } : {}) }, codexPolicyStart);
  /** The host relay, once started: it stops wherever the private temp goes. */
  let relay: { stop: () => void } | null = null;
  const relayCli = deps.env.DREAMCONTEXT_CLI || process.argv[1] || '';
  if (relayPlan && relayCli) {
    try {
      relay = startHostRelay({ dir: relayPlan.dir, verbs: relayPlan.verbs, roots: relayPlan.roots, env: agentEnv, run: spawnCliRunner(process.execPath, relayCli), log: (line) => trace('relay', { type: line.slice(0, 120) }) });
    } catch (err) { trace('err', { type: `host relay: ${String(err).slice(0, 160)}` }); }
  }
  try {
    session = await BridgeSession.open({
      abortOpen: opening.signal,
      tool: args.tool,
      cwd: args.cwd,
      model: args.model,
      windowOf: (model) => contextWindowOf({ tool: args.tool, model, home, ...(account ? { codexDir: account.shadowHomePath } : {}) }),
      ...(startEffort ? { effort: startEffort } : {}),
      mode: startMode,
      paneId: args.paneId || randomUUID(),
      ...(args.resume ? { resumeNativeThreadId: args.resume } : {}),
      ...(binaryPath ? { binaryPath } : {}),
      launchArgs,
      ...(account ? { codexHome: { homePath: account.homePath, shadowHomePath: account.shadowHomePath } } : {}),
      ...(instanceAccount ? { accountId: instanceAccount } : {}),
      ...(instanceServers.length ? { mcpServers: instanceServers } : {}),
      ...(deps.openLimitMs ? { openLimitMs: deps.openLimitMs } : {}),
      ...(gateBeat ? { gateBeat } : {}),
      // D10: the agent asks the bridge for every edit and command, answered under the policy. A
      // degraded start (S1) has none: every ask is the owner's card, as the notice says.
      // A Codex policy start's asks are answered under its policy too (plan codex-her-yerde D4).
      ...((isInstanceTool(args.tool) && !gateLoss && args.surface) || codexPolicyStart ? { surface: policy } : {}),
      // The account's live windows, for the server's switch and the Settings bars (never a secret).
      onUsageLimits: (u) => orId ? undefined : emit({ type: 'system', subtype: 'dc_usage', dc_tool: args.tool, windows: u.windows, checked_at: u.checkedAt }),
      // DREAMCONTEXT_CONTEXT_BY: the bridge injects the brain, so a project's opt-in `.codex/hooks.json`
      // stays quiet in this session (its `.env` gate still runs; hook.ts beginCodexHookFormat).
      // DREAMCONTEXT_AGENT_TOOL: a dreamcontext command the agent runs prints in its words (tool-text.ts).
      // S2 (plan gemini-esitlik D11): the window's key rides this env and nothing else. The chat
      // server put DREAMCONTEXT_WINDOW_TOKEN and DREAMCONTEXT_WINDOW_URL in this bridge's own env
      // (agent-chat.ts `mintWindowToken`); they pass on to the agent and so to its shell, where
      // `dreamcontext super <verb>` sends the token as a header. Never argv. A headless run
      // (`t3-run`) strips both before it starts (gemini adapter `runGeminiHeadless`).
      // C2: the OpenRouter key rides this env only (the app-server's), never the relay's or argv.
      env: orKey ? { ...agentEnv, [OPENROUTER_KEY_ENV]: orKey } : agentEnv,
      stateRoot: join(home, '.dreamcontext', 't3'),
      extraRoots: args.extraRoots ?? [],
      privateTmp,
      ...(deps.claudeKit ? { claudeKit: deps.claudeKit } : {}),
      ...(deps.clientFactory ? { clientFactory: deps.clientFactory } : {}),
      ...(args.ephemeral ? { ephemeral: true } : {}),
      ...(codexKit?.skillRoots.length ? { skillRoots: codexKit.skillRoots } : {}),
      ...(deps.runtimePolicyOverride ? { runtimePolicyOverride: deps.runtimePolicyOverride } : {}),
      onFatal: (message) => {
        emit({ type: 'system', subtype: 'bridge_error', message, dc_tool: args.tool });
        endInput?.();
      },
      // A sub-agent's steps, where its card's drill-in reads them (subagent-log.ts).
      onSidechain: (taskId, frame) => { if (session) appendSubagentStep(home, session.nativeThreadId, args.cwd, taskId, frame); },
      // Codex announces a compaction as it starts: the PreCompact hook digests the thread first.
      onCompacting: () => { if (session) deps.brain?.compacting?.(session.nativeThreadId, deps.transcriptFor?.(session.nativeThreadId) ?? null); },
      emit: (frame) => { onSessionFrame(frame); },
    });
  } catch (err) {
    // A timeout measured nothing about the sign-in: its text must not read as a refusal from the tool.
    const signedOut = !(err instanceof BridgeOpenTimeout) && isInstanceTool(args.tool) && (requiresSignIn(err) || causeChain(err).some((m) => antigravityFailureKind(m) === 'signed-out'));
    emit({
      type: 'result', subtype: 'error_during_execution', is_error: true,
      result: signedOut ? `${shownTool} is signed out. Sign in from the model picker, then open this chat again.`
        : err instanceof BridgeOpenTimeout ? err.message
          : `${shownTool} did not start: ${String(err).slice(0, 400)}`,
      num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: args.tool, ...(signedOut ? { dc_signed_out: true } : {}),
    });
    if (deps.handleSignals) { process.off('SIGTERM', onSignal); process.off('SIGINT', onSignal); }
    relay?.stop(); rmSync(privateTmp, { recursive: true, force: true });
    return 1;
  }
  opened = true;
  session.wire.slashCommands = slashCommandNames(args.tool, args.cwd, home);
  // The thread id is known before any turn: announce it, so a reopened pane can be resumed.
  // NOT a `system/init`: the server opens a turn on an init it did not ask for ("an idle child
  // emits no init"), so the thread is announced on its own frame the client ignores.
  emit({ type: 'system', subtype: 'dc_thread', session_id: session.nativeThreadId, dc_tool: args.tool, dc_ready: true });
  deps.onReady?.(session.nativeThreadId);
  // A pane that moved to an account which cannot hold its thread opens fresh, with the old end.
  if (isInstanceTool(args.tool) && args.carry) {
    const text = carriedText(args.carry, args.cwd, home);
    if (text) {
      owe([{ key: 'dreamcontext-previous-thread', text }]);
      // Kept with the new thread, so a second move still carries it.
      recordThreadTurn(session.nativeThreadId, args.cwd, 'carried', text, home, args.account, args.carry);
    }
  }

  const ack = (requestId: unknown, error?: string, response: Record<string, unknown> = {}): void => {
    if (typeof requestId !== 'string') return;
    emit(error
      ? { type: 'control_response', response: { subtype: 'error', request_id: requestId, error } }
      : { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  };

  // One frame at a time: a steer must not race the turn it steers. The snapshot is read first,
  // so the first turn already carries it.
  // A tool with no launch argument for it gets the chat-surface briefing with a thread's first turn.
  const briefingOwed = (): AppContext[] => {
    if (!isInstanceTool(args.tool)) return [];
    // A project's own skills are read where they are: copying them would be a step per project.
    // The owner's own skills too (TABLO row 4): read where they are, like the project's.
    const skillDirs = [
      ...(existsSync(join(args.cwd, '.claude', 'skills')) ? ["This project's skills are in .claude/skills/<name>/SKILL.md."] : []),
      ...(existsSync(join(home, '.claude', 'skills')) ? [`The owner's own skills are in ${join(home, '.claude', 'skills')}/<name>/SKILL.md.`] : []),
    ];
    const own: AppContext[] = skillDirs.length
      ? [{ key: 'dreamcontext-project-skills', text: `${skillDirs.join(' ')} When one covers the work, read it first. A message that starts with /<name> asks for that skill.` }]
      : [];
    // A sub-agent of this agent starts with none of this (TABLO row 8, real turn 2 Nov: "No
    // dreamcontext project brain or snapshot in context"): it is told how to get the brain itself.
    // Its shell also starts outside the project (in a skills folder, measured 3 Nov): the folder is named.
    own.push({ key: 'dreamcontext-subagents', text: `Your sub-agents (invoke_subagent) start without this project's brain or these notes, and their shell starts outside the project. Begin every task you give one with: "This project's folder is ${args.cwd}: run every shell command with Cwd set to it and read files by their path in it. First run \`dreamcontext snapshot\` there and read what it prints; it is this project's memory."` });
    // The note says where a role's file is, for a project role made with define_subagent.
    const roleDirs = [findPackageDir('agents'), join(home, '.claude', 'agents'), join(args.cwd, '.claude', 'agents')].filter((d): d is string => !!d && existsSync(d));
    own.push({ key: 'dreamcontext-tools', text: toolNote('antigravity', { roleDirs, ...(toolSkills?.ok ? { skills: toolSkills.names } : {}) }) });
    if (!args.briefingFile) return own;
    try {
      const text = readFileSync(args.briefingFile, 'utf-8').slice(0, MAX_DEVELOPER_INSTRUCTIONS);
      return text.trim() ? [{ key: 'dreamcontext-briefing', text: toolText(text, 'antigravity') }, ...own] : own;
    } catch {
      return own;
    }
  };
  owe(briefingOwed());
  // Only Codex drops a repeated snapshot itself. Here it rides the words, so it goes once a thread,
  // and again after the tool compacted (the snapshot went with its context).
  const onceAThread = (ctx: AppContext[]): AppContext[] => {
    if (!isInstanceTool(args.tool)) return ctx;
    const out = brainSent ? ctx.filter((c) => c.key !== 'dreamcontext-brain') : ctx;
    if (out.some((c) => c.key === 'dreamcontext-brain')) brainSent = true;
    return out;
  };
  // The Stop hook found type errors in what this turn edited: the turn goes on once, with its
  // reason, as Claude's does when its Stop hook blocks (the next Stop does not block again).
  if (deps.brain && 'onStopBlock' in deps.brain) {
    deps.brain.onStopBlock = (reason) => {
      chain = chain.then(() => handle({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Stop hook feedback:\n${reason}` }] } })).catch(() => undefined);
    };
  }
  let chain: Promise<void> = deps.brain
    ? deps.brain.session(args.resume ? 'resume' : 'startup', session.nativeThreadId).catch(() => undefined)
    : Promise.resolve();
  /**
   * A Stop before a message reached the agent (it waits for a hook: the session's, or its own with a recall
   * judge of up to 30 s) is answered beside the queue. `arrived` numbers the frames, `unsent` holds the
   * messages on their way to the agent, and every one up to `stoppedUpTo` ends without reaching it.
   */
  let hookWait: AbortController | null = null;
  let arrived = 0;
  let stoppedUpTo = 0;
  const unsent = new Set<number>();
  /** What stopped messages leave for the next turn: their words, and what their hook had printed (it prints some blocks once). One entry, as Codex keeps one per key. */
  let stopped: string[] = [];
  const oweStopped = (text: string): void => {
    if (isInjectedUserText(text)) return;
    if (keepsThread) recordThreadTurn(session.nativeThreadId, args.cwd, 'user', text, home, args.account);
    stopped.push(`This message arrived, then the owner pressed Stop before you saw it. Do not act on it unless they ask:\n${expandSlash(text, args.cwd, home) ?? text}`);
  };
  /** `/effort`, `/compact` and `/clear` are answered here, never by the agent: a Stop does not undo them. */
  const isBridgeCommand = (text: string): boolean => /^\/(?:effort\s+[a-z]{1,16}|compact|clear)$/.test(text.trim());
  const handle = async (frame: Record<string, unknown>, seq = Infinity): Promise<void> => {
    trace('in ', frame);
    const words = frame.type === 'user' ? userText(frame) : '';
    const isStopped = (): boolean => seq <= stoppedUpTo && !isBridgeCommand(words);
    if (words && isStopped()) { oweStopped(words); return; }
    // The owner came back while a hidden turn runs: it gives way, nothing they send waits on it.
    if (frame.type === 'user' || frame.type === 'control_request') await session.cancelHidden();
    if (frame.type === 'user') {
      const text = words;
      if (!text) return;
      // The composer's live effort switch arrives as `/effort <level>`, a CLI-local command that
      // Claude answers itself: so does the bridge, without a Codex turn (the server opened one).
      const effort = /^\/effort\s+([a-z]{1,16})\s*$/.exec(text.trim());
      if (effort) {
        // Antigravity names its reasoning in the model id and takes no effort: saying "set" would be false.
        if (isInstanceTool(args.tool)) {
          answerLocally(`${shownTool} has no effort setting: each of its models names how hard it thinks. Pick one in the model picker.`);
          return;
        }
        const level = orRow ? openRouterEffort(orRow, effort[1]) : effort[1]!;
        if (!level) { answerLocally(`${orRow!.name} has no effort setting.`); return; }
        session.setEffort(level);
        answerLocally(`Set effort level to ${level}`);
        return;
      }
      if (text.trim() === '/compact') {
        if (session.canCompact && !session.busy) { await session.compact(); return; }
        answerLocally(session.canCompact
          ? `${shownTool} is busy: send /compact again when this turn ends.`
          : `${shownTool} has no compact command: it compacts by itself when its context fills, and the brain is sent again after.`);
        return;
      }
      // ACP takes no message into a running turn: this one waits for the turn's end (row 3).
      // A skipped card told back (card-feedback.ts) is written only at a clean, idle turn end; busy
      // now means the owner spoke first, so it is stale. Never held nor steered in: held texts are
      // joined into one owner turn and announced to the owner, and this text is neither his nor for him.
      if (session.busy && isCardFeedbackText(text)) return;
      if (isInstanceTool(args.tool) && session.busy) {
        heldMessages.push(text);
        say(`${shownTool} cannot take a message while it works: this one goes in as soon as the turn ends.`);
        return;
      }
      if (text.trim() === '/clear') {
        const id = await session.newThread();
        brainSent = false;
        stopped = [];
        session.wire.takeCompacted();
        owe(briefingOwed());
        owe(deps.onRotated?.(id));
        // A fresh thread starts with a fresh snapshot, as SessionStart(source=clear) gives Claude.
        await deps.brain?.session('clear', id).catch(() => undefined);
        return;
      }
      // The tool compacted: a fresh snapshot, as SessionStart(source=compact) gives Claude. Before a
      // steer it waits: that message carries no context.
      if (!session.busy && session.wire.takeCompacted()) {
        brainSent = false;
        // Antigravity only shows it after: its digest is taken now, from the full conversation file.
        if (isInstanceTool(args.tool)) deps.brain?.compacting?.(session.nativeThreadId, deps.transcriptFor?.(session.nativeThreadId) ?? null);
        // The briefing rode the words too (no developer channel on ACP), so it went with them (row 14).
        owe(briefingOwed());
        await deps.brain?.session('compact', session.nativeThreadId).catch(() => undefined);
      }
      // A `/name` of the project's or the owner's: a command's body or a skill to read (slash.ts).
      session.wire.slashCommands = slashCommandNames(args.tool, args.cwd, home);
      const expanded = expandSlash(text, args.cwd, home);
      // The agent's own commands (`/plan`, `/usage`, `/logout`) must arrive alone to be commands.
      const nativeCommand = !expanded && isInstanceTool(args.tool) && /^\/[a-z]+$/.test(text.trim());
      // A steer joins the running turn as Claude's mid-turn message does: no hook, no context.
      if (isStopped()) { oweStopped(text); return; }
      let brain: AppContext[] = [];
      if (!session.busy && !nativeCommand && deps.brain) {
        const waiting = new AbortController();
        hookWait = waiting;
        const hook = deps.brain.prompt(text, session.nativeThreadId, waiting.signal).catch((): AppContext[] => []);
        const ended = new Promise<null>((r) => { waiting.signal.addEventListener('abort', () => { setTimeout(() => r(null), STOPPED_HOOK_MS).unref(); }, { once: true }); });
        // This thread's list: a hook that ends after a `/clear` writes to the old one.
        const left = stopped;
        const printed = hook.then((ctx) => { if (waiting.signal.aborted) left.push(...ctx.map((c) => c.text)); return ctx; });
        brain = await Promise.race([printed, ended]) ?? [];
        if (hookWait === waiting) hookWait = null;
        if (waiting.signal.aborted) { oweStopped(text); return; }
      }
      unsent.delete(seq);
      // Lost context is said, once, in the owner's own chat: `<synthetic>` keeps the pane's books as they are.
      const notice = [deps.brain?.takeNotice?.(), skillsLoss, gateNotice, serversNotice].filter(Boolean).join('\n\n');
      skillsLoss = null;
      gateNotice = null;
      serversNotice = null;
      if (notice) emit({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: notice }] }, parent_tool_use_id: null, session_id: session.nativeThreadId });
      // A hidden turn the server wrote (a skipped card told back, card-feedback.ts) is no owner text.
      if (keepsThread && !isInjectedUserText(text)) recordThreadTurn(session.nativeThreadId, args.cwd, 'user', text, home, args.account);
      const context = session.busy || nativeCommand ? [] : [...titler.nudge(), ...pending.splice(0), ...(stopped.length ? [{ key: 'dreamcontext-stopped', text: stopped.splice(0).join('\n\n') }] : []), ...onceAThread(brain)];
      // A new owner turn (never a steer into a running one) is what the ladder repeats on capacity.
      // A rung a capacity refusal took stays only while the refused model's 15-minute mark is live
      // (the picker's footer says so); once it has expired this turn goes on the owner's own choice
      // again, so its `system/init` names it (D6).
      if (!session.busy) {
        const back = ladder.beginOwnerTurn({ text: expanded ?? text, context });
        // `back.model` may be '' (the account default): set exactly that; the session reads '' as
        // its default model, as it did at start (session.ts `modelSelection`).
        if (back && back.model !== currentModel) { session.setModel(back.model); currentModel = back.model; }
      }
      await session.send(expanded ?? text, args.tool === 'codex' ? fitCodexContext(context) : context);
      return;
    }
    if (frame.type === 'control_response') {
      const r = frame.response as { request_id?: unknown; response?: Record<string, unknown>; subtype?: string } | undefined;
      if (typeof r?.request_id !== 'string') return;
      const body = r.response ?? {};
      const owed = await session.answer(r.request_id, {
        behavior: r.subtype === 'error' ? 'deny' : String(body.behavior ?? 'deny'),
        updatedInput: body.updatedInput,
        ...(typeof body.message === 'string' ? { message: body.message } : {}),
      });
      if (!owed) return;
      if (owedWordsRoute(args.tool, session.busy) === 'hold') heldMessages.push(owed);
      else await session.send(owed);
      return;
    }
    if (frame.type === 'control_request') {
      const req = (frame.request ?? {}) as Record<string, unknown>;
      switch (req.subtype) {
        case 'interrupt': {
          // Always acked, and within a second: the server's watchdog kills a child whose Stop is
          // not answered in 5 s, and an ACP agent's cancel can take 15 s to come back. The turn's
          // end still follows: the agent's own, or the bridge's after STOP_CONFIRM_MS.
          ladder.ownerStopped();
          const stopping = session.interrupt().then(() => undefined, (err: unknown) => String(err).slice(0, 200));
          const early = await Promise.race([stopping, new Promise<'pending'>((r) => { setTimeout(() => r('pending'), ACK_STOP_MS).unref(); })]);
          // A late refusal is not the owner's news: the turn ends either way (the agent's own end,
          // or the bridge's), and the mock's cancel answers with an error even as it ends the turn.
          ack(frame.request_id, early === 'pending' ? undefined : early);
          return;
        }
        case 'set_model':
          // D6: an OpenRouter model change reopens the chat.
          if (orModelSwitch(req.model)) { ack(frame.request_id, OR_MODEL_REOPENS); return; }
          // The owner's pick always wins over a model the ladder put in: nothing is set back.
          if (typeof req.model === 'string' && req.model) { session.setModel(req.model); currentModel = req.model; ladder.ownerSetModel(); }
          // The new model's window rides the answer, so the ring moves with the pick, not a turn later.
          ack(frame.request_id, undefined, { context_window: session.wire.contextWindow });
          return;
        case 'stop_task': {
          // One sub-agent's card asked to stop. The tool says whether it can (Codex can close one).
          const done = typeof req.task_id === 'string' ? await session.stopSubagent(req.task_id).catch(() => false) : false;
          ack(frame.request_id, done ? undefined : `${shownTool} cannot stop that sub-agent alone: Stop ends the whole turn.`);
          return;
        }
        case 'set_permission_mode':
          // D10: the policy lives in this process's env (the agent's gate reads it), so a switch on
          // a tool that takes it is refused here: the pane's fallback reopens the same conversation
          // (`session/load`) on a fresh process that carries the new policy.
          if ((isInstanceTool(args.tool) && args.surface) || codexPolicyStart) {
            ack(frame.request_id, MODE_SWITCH_REOPENS);
            return;
          }
          // No gate: Bypass stays off, whatever the composer sends.
          if (typeof req.mode === 'string' && !gateLoss) session.setMode(req.mode);
          ack(frame.request_id);
          return;
        default:
          ack(frame.request_id, `${String(req.subtype)} is not available on ${args.tool} yet`);
      }
    }
  };

  /**
   * The MCP card and the tab's server health ask this as they ask Claude (mcp-live.ts), and the
   * server polls it after every turn: Claude's raw shape, read and redacted by the server like
   * Claude's own answer. Answered beside the queue, never in it: it must not stop the hidden
   * tab-title turn or hold the owner's next message behind a slow server.
   */
  let asides: Promise<void> = Promise.resolve();
  const answerMcpStatus = async (frame: Record<string, unknown>): Promise<void> => {
    trace('in ', frame);
    const servers = await mcpStatusRows().catch(() => []);
    if (typeof frame.request_id === 'string') emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { mcpServers: servers } } });
  };

  // The server ends a pane with SIGTERM (then SIGKILL): `onSignal` closes the session first, which
  // ends the child T3 spawned in its own group, and removes the private temp folder.
  await new Promise<void>((resolve) => {
    let buf = '';
    deps.input.on('data', (chunk: Buffer | string) => {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj: unknown;
        try { obj = JSON.parse(line); } catch { continue; }
        if (!obj || typeof obj !== 'object') continue;
        if (isMcpStatusAsk(obj)) { const ask = answerMcpStatus(obj).catch(() => undefined); asides = asides.then(() => ask); continue; }
        const seq = ++arrived;
        // In the queue this Stop would wait for a hook past the server's 5 s watchdog, which then ends the whole
        // chat. With a turn running it goes through the queue: it stops that turn.
        const f = obj as { type?: unknown; request_id?: unknown; request?: { subtype?: unknown } };
        if (f.type === 'control_request' && f.request?.subtype === 'interrupt' && (hookWait || (unsent.size > 0 && !session.busy))) {
          trace('in ', obj as Record<string, unknown>);
          stoppedUpTo = seq;
          unsent.clear();
          hookWait?.abort();
          hookWait = null;
          ladder.ownerStopped();
          ack(f.request_id);
          // The same end a Stop gives a running turn (to-wire.ts); the agent ran nothing.
          emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Interrupted', terminal_reason: 'aborted', num_turns: 0, total_cost_usd: 0, usage: {}, session_id: session.nativeThreadId, dc_tool: args.tool });
          continue;
        }
        const words = f.type === 'user' ? userText(obj as Record<string, unknown>) : '';
        if (words && !isBridgeCommand(words)) unsent.add(seq);
        chain = chain.then(() => handle(obj as Record<string, unknown>, seq)).catch((err) => {
          emit({ type: 'system', subtype: 'bridge_error', message: String(err).slice(0, 400), dc_tool: args.tool });
        }).finally(() => { unsent.delete(seq); });
      }
    });
    endInput = () => { fatal = true; resolve(); };
    deps.input.on('end', () => resolve());
    deps.input.on('close', () => resolve());
  });
  await chain.catch(() => undefined);
  await asides;
  if (deps.handleSignals) { process.off('SIGTERM', onSignal); process.off('SIGINT', onSignal); }
  await deps.brain?.drain().catch(() => undefined);
  await session.close();
  relay?.stop(); rmSync(privateTmp, { recursive: true, force: true });
  return fatal ? 1 : 0;
}
