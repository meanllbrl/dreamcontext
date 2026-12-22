/**
 * One chat session on a T3 provider adapter (plan r5 §3), with plain async edges.
 *
 * This is the only module that runs Effect: it builds the runtime the vendored adapter needs,
 * opens T3's `CodexAdapterV2` session, and turns our chat verbs (send, steer, interrupt, answer,
 * new thread, mode, model) into adapter calls. Every adapter event goes through `ToWire` and out
 * as Claude stream-json frames through `emit`.
 */
import { isOpenRouterId } from '../model-id.js';
import { appendFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import {
  ClaudeSettings,
  CodexSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type ProviderApprovalDecision,
} from '@t3tools/contracts';
import * as IdAllocator from '@t3tools/provider-core/server/IdAllocator';
import * as McpProviderSessions from '@t3tools/provider-core/server/McpProviderSessions';
import type * as ProviderAdapter from '@t3tools/provider-core/server/ProviderAdapter';
import * as ProviderEventLoggers from '@t3tools/provider-core/server/ProviderEventLoggers';
import { DEFAULT_SIGNAL_EXPORT } from '@t3tools/shared/observability';
import * as OtelEnvironment from '@t3tools/shared/otelEnvironment';
import * as CodexAdapterV2 from '@t3tools/server/orchestration-v2/Adapters/CodexAdapterV2';
import { materializeCodexShadowHome, resolveCodexHomeLayout } from '@t3tools/server/provider/Drivers/CodexHomeLayout';
import type * as ServerConfig from '@t3tools/server/config';
import * as Crypto from 'effect/Crypto';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as References from 'effect/References';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import { bypassNeedsOwner, claudeRuntimePolicy, codexPolicyRoots, codexPolicyRuntime, codexRuntimePolicy, geminiBridgeVerdict, geminiWriteRoots, grantRoots, instanceRuntimePolicy, type BridgeVerdictCtx, type CodexRuntimePolicy } from './policy.js';
import { codexPolicyAnswer } from './codex-answer.js';
import { tmpdir } from 'node:os';
import type { SurfacePolicy } from '../agent-runtime/contract.js';
import { agentPlaces } from '../agent-runtime/core/surface-policy.js';
import { cwdInRoots, realProcSys, whoAmI, type ProcSys } from '../grants/binding.js';
import { match } from '../grants/match.js';
import { realResolver, type Resolver } from '../grants/eligible.js';
import { consumeOnce, listGrants } from '../grants/store.js';
import type { Grant } from '../grants/types.js';
import type { BridgeRefusalFrame } from '../assistant/chat-registry.js';
import { ANTIGRAVITY_DEFAULT_MODEL } from '@t3tools/contracts';
import { pictureAttachments } from './pictures.js';
import { antigravityInstanceId } from '../antigravity-accounts.js';
import { isInstanceTool, type InstanceTool } from '../instance-accounts.js';
import { ToWire, type WireFrame } from './to-wire.js';
import { wordsWithContext } from './context.js';
import type { AcpMcpServer } from './launch.js';
import { claudeCommand, shellWord, SpawnGuardError } from '../claude-launch.js';
import type { ClaudeKit } from './claude-kit.js';
import { toolLabelFor } from '../openrouter/launch.js';
import type { ClaudeAgentSdkQueryRunner } from '@t3tools/server/orchestration-v2/Adapters/ClaudeAdapterV2';

export type ClientFactory = CodexAdapterV2.CodexAppServerClientFactoryShape;

export interface BridgeSessionOptions {
  /** `claude` = T3's Claude driver, only behind the Claude engine setting (plan r5 §5). */
  readonly tool: 'codex' | 'claude' | InstanceTool;
  readonly cwd: string;
  readonly model: string;
  /** The window of a model before its run reported one (context-window.ts). */
  readonly windowOf?: (model: string) => number | null;
  readonly effort?: string;
  readonly mode: string;
  /** The pane's stable id: T3's app thread id, so every T3 id stays scoped to this pane. */
  readonly paneId: string;
  /** A native Codex thread to resume (a reopened pane). */
  readonly resumeNativeThreadId?: string;
  /** Codex binary (default `codex` on PATH). */
  readonly binaryPath?: string;
  /** Codex `-c` launch arguments (developer instructions, profiles). */
  readonly launchArgs?: string;
  /** A non-#0 Codex account (plan r5 §4b): `homePath ~/.codex` + its private `shadowHomePath`.
   *  Absent = account #0, `~/.codex` itself. */
  readonly codexHome?: { readonly homePath: string; readonly shadowHomePath: string };
  /** The account of a tool whose accounts are T3 instances. Absent = #0. */
  readonly accountId?: string;
  /** Stdio servers for an ACP session (the brain); Codex's come on `launchArgs`. */
  readonly mcpServers?: readonly AcpMcpServer[];
  /** The bridge is being ended: a start under way stops here rather than at its limit. */
  readonly abortOpen?: AbortSignal;
  /** Nobody is watching: the file the gate hook touches, read before anything is allowed. */
  readonly gateBeat?: string;
  /** How long a start may take before it is refused. Default {@link OPEN_LIMIT_MS}. */
  readonly openLimitMs?: number;
  /** How long an Antigravity turn may stay silent before it is stopped. Default {@link FIRST_WORD_LIMIT_MS}. */
  readonly firstWordLimitMs?: number;
  /** A live limit update from the account (T3 `onUsageLimits`): windows as T3 builds them. */
  readonly onUsageLimits?: (update: { readonly windows: ReadonlyArray<unknown>; readonly checkedAt: string }) => void;
  /** The environment the Codex process inherits (already scrubbed by the caller). */
  readonly env: NodeJS.ProcessEnv;
  /** dreamcontext's T3 state root (`~/.dreamcontext/t3`). Logs go under `logs/` (0700). */
  readonly stateRoot: string;
  readonly extraRoots?: readonly string[];
  readonly privateTmp?: string | null;
  /** Tests only: the exact policy a recorded transcript expects on `turn/start`. */
  readonly runtimePolicyOverride?: CodexRuntimePolicy;
  /** The adapter's event stream ended while the session was open (Codex died): the caller ends
   *  the bridge. An open turn has already been closed with an error `result`. */
  readonly onFatal?: (message: string) => void;
  /** T3's Claude driver (`tool: 'claude'`): only the Claude engine's own bundle holds it. */
  readonly claudeKit?: ClaudeKit;
  /** Tests inject T3's replay client here; production spawns `codex app-server`. */
  readonly clientFactory?: ClientFactory;
  /** Folders Codex lists skills from, beside its own (codex-skills.ts): set once, right after `initialized`. */
  readonly skillRoots?: readonly string[];
  /** Codex: the thread this session starts is never stored ({@link withEphemeralThreads}). */
  readonly ephemeral?: boolean;
  readonly emit: (frame: WireFrame) => void;
  /** A sub-agent's step, for its card's drill-in (subagent-log.ts). */
  readonly onSidechain?: (taskId: string, frame: WireFrame) => void;
  /** The tool started compacting this thread. */
  readonly onCompacting?: () => void;
  /** A frame that is not chat output (bridge diagnostics) — never anything secret. */
  readonly log?: (line: string) => void;
  /** Tests only: the process table, disk and store the grant check reads (default: the real ones). */
  readonly grants?: BridgeGrantDeps;
  /**
   * The surface policy this session runs under (plan gemini-esitlik D18). On a tool whose agent
   * asks the bridge for every edit and command (Antigravity), every such ask is answered under it
   * ({@link policyAnswer}). On Codex only a policy start carries it (plan codex-her-yerde D1): its
   * runtime comes from the policy (`codexPolicyRuntime`) and its asks are answered by D4
   * (`codexPolicyAnswer`). Absent = today's answers (the mode alone): a degraded start (S1) and
   * every other Codex start.
   */
  readonly surface?: SurfacePolicy;
}

/** What the bridge does with one ask under a policy: answer it, or let the owner's card draw. */
export type PolicyAnswer =
  | { action: 'allow' }
  | { action: 'deny'; message: string }
  | { action: 'card' }
  /** Declined, and said on the stream so the registry turns it into the owner's item (K2). */
  | { action: 'owner-item'; message: string };

/** The words a declined ask the owner could have allowed leaves for the agent (an unattended run). */
export const OWNER_ITEM_MESSAGE = 'This needs the owner, and this run has no owner watching. Leave it, and say so in your report.';

/**
 * D10 for one ask: {@link geminiBridgeVerdict}'s answer, read by the run kind. What the policy
 * leaves to `unlisted: ask` is the owner's card in an interactive run, his item in a supervised one
 * (a Super child, no card waits), and a refusal with its reason in a headless one. What a gate he
 * holds names (`owner`) is the same. A hard refusal always carries its reason.
 */
export function policyAnswer(policy: SurfacePolicy, tool: string, input: unknown, ctx: BridgeVerdictCtx): PolicyAnswer {
  const v = geminiBridgeVerdict(policy, tool, input, ctx);
  if (v.kind === 'allow') return { action: 'allow' };
  if (v.kind === 'refuse') return { action: 'deny', message: `Refused: ${v.why}` };
  const leftTo = v.kind === 'owner' ? 'ask' : policy.run === 'headless' && policy.unlisted === 'ask' ? 'deny' : policy.unlisted;
  if (leftTo === 'allow') return { action: 'allow' };
  if (leftTo === 'deny') return { action: 'deny', message: `Refused: ${v.why} Finish without it, and say what you could not do.` };
  if (policy.run === 'interactive') return { action: 'card' };
  if (policy.run === 'supervised') return { action: 'owner-item', message: `${v.why} ${OWNER_ITEM_MESSAGE}` };
  return { action: 'deny', message: `Refused: ${v.why} Finish without it, and say what you could not do.` };
}

/**
 * A headless run's document lists what was refused (`permission_denials`, as `claude -p` does).
 * The bridge answers such a request itself, so `run.ts` never sees it: it is said on the stream as
 * a `dc_denial` frame, for a headless policy only (a consumer that does not know the subtype ignores it).
 */
function noteDenial(opts: Pick<BridgeSessionOptions, 'surface' | 'emit'>, req: { tool_name?: unknown; input?: unknown }): void {
  if (opts.surface?.run !== 'headless') return;
  opts.emit({ type: 'system', subtype: 'dc_denial', tool_name: String(req.tool_name ?? ''), tool_input: req.input ?? {} });
}

/** The card's words for a command run in another folder than the session's (Build notes, round 8). */
export function cwdNote(input: unknown, sessionCwd: string): string | null {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const at = typeof rec.cwd === 'string' ? rec.cwd : typeof rec.Cwd === 'string' ? rec.Cwd : '';
  if (!at || at === sessionCwd) return null;
  return `Klasör: ${at}`;
}

// ─── Grants at the bridge (uye-bildirim K3, G1 for Codex and Antigravity) ─────────────────────

export interface BridgeGrantDeps {
  sys?: ProcSys;
  resolve?: Resolver;
  home?: string;
  now?: number;
  roots?: (project: string) => string[];
}

/**
 * The owner's grant that answers this approval request, spent when it is a one-shot, or null.
 * The bridge IS the bound process (the server spawned `dreamcontext t3-chat` itself and wrote
 * its binding by pid), so `whoAmI` in bridge mode reads no environment and no argument: a
 * `t3-chat` an agent starts itself, whatever it forges, has no binding and gets nothing.
 * Never in plan mode, never for a question, and never for what `bypassNeedsOwner` names (the
 * gates the hook would refuse first). Anything unreadable is null: the request goes on as before.
 */
export function bridgeGrantFor(
  req: { tool_name?: unknown; input?: unknown },
  ctx: { cwd: string; mode: string },
  deps: BridgeGrantDeps = {},
): Grant | null {
  try {
    if (ctx.mode === 'plan') return null;
    const tool = typeof req.tool_name === 'string' ? req.tool_name : '';
    if (!tool || tool === 'AskUserQuestion') return null;
    if (bypassNeedsOwner(tool, req.input, ctx.cwd)) return null;
    const opts = deps.home ? { home: deps.home } : {};
    const sys = deps.sys ?? realProcSys();
    // The project is the binding's (K3 "Identity"); the cwd only has to sit inside its roots.
    const binding = whoAmI({}, sys, { mode: 'bridge', ...opts });
    if (!binding) return null;
    const grants = listGrants(binding.project, opts);
    if (!grants.length) return null;
    const roots = (deps.roots ?? ((p: string) => grantRoots(p, opts)))(binding.project);
    const here = sys.realpath(ctx.cwd);
    if (!here || !cwdInRoots(here, roots)) return null;
    const g = match(grants, {
      project: binding.project, pin: binding.pin, ...(binding.member ? { member: binding.member } : {}), tool, input: req.input,
    }, {
      project: binding.project, roots, cwd: here, resolve: deps.resolve ?? realResolver(),
      ...(deps.home ? { home: deps.home } : {}), ...(deps.now !== undefined ? { now: deps.now } : {}),
    });
    if (!g) return null;
    if (g.scope === 'once' && !consumeOnce(g.id, opts)) return null;
    return g;
  } catch {
    return null;
  }
}

/** The refusal frame a call denied unattended leaves on the stream (chat-registry.ts
 *  `bridgeRefusalFrame`, which K2 reads): built here, so the bridge process never loads the
 *  server's registry. `t3-bridge-grants.test.ts` pins it equal to the registry's builder. */
export function unattendedRefusalFrame(tool: string, input: unknown, message: string, toolUseId?: string): BridgeRefusalFrame {
  return {
    type: 'system', subtype: 'permission_denied', decision_reason_type: 'bridge',
    tool_name: tool, ...(toolUseId ? { tool_use_id: toolUseId } : {}), tool_input: input, message,
  };
}

/**
 * The launch arguments of a Claude engine pane: the caller's own, plus the launcher's `flag`
 * settings file (`--settings <path>`, plan D12). Refuses when the caller already passes
 * `--settings`, so the session has exactly one settings value. The path is single-quoted
 * ({@link shellWord}): T3's `parseCliArgs` reads it back as one word even under a HOME with a space.
 */
export function claudeBridgeLaunchArgs(existing?: string, home?: string): string {
  if (existing && /(^|\s)--settings(\s|=|$)/.test(existing)) throw new SpawnGuardError('flag', 'a Claude pane already carries --settings');
  const cmd = claudeCommand('flag', [], { bin: 'word', ...(home ? { home } : {}) });
  const settings = `--settings ${shellWord(cmd.settingsPath!)}`;
  return existing && existing.trim() ? `${existing.trim()} ${settings}` : settings;
}

const decodeCodexSettings = Schema.decodeSync(CodexSettings);
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const TOOL_LABEL: Record<BridgeSessionOptions['tool'], string> = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' };
export const toolLabel = (tool: BridgeSessionOptions['tool']): string => TOOL_LABEL[tool];
/** The run's name in the bridge's own lines: "OpenRouter" for a Codex run on an OpenRouter id (D7). */
export const runLabel = (tool: BridgeSessionOptions['tool'], model?: string | null): string => toolLabelFor(tool, model, toolLabel);

/** The agent's own question before it loads a project's `.agents/hooks.json`. */
const WORKSPACE_TRUST_QUESTION = /trust the authors of this workspace/i;

/** A start the tool never finished: a dead sign-in or a stuck process answers nothing at all. */
export const OPEN_LIMIT_MS = 120_000;
const CLOSE_LIMIT_MS = 5_000;

/** The tool neither started nor refused in time. Its message is what the owner reads. */
export class BridgeOpenTimeout extends Error {
  constructor(tool: BridgeSessionOptions['tool'], ms: number, model?: string | null) {
    const label = runLabel(tool, model);
    super(`${label} did not answer within ${Math.round(ms / 1000)} seconds, so this chat was stopped. If its sign-in has expired, sign in again from the model picker, then open this chat again.`);
  }
}

function hasToolUse(frame: WireFrame): boolean {
  if (frame.type !== 'assistant') return false;
  const content = (frame.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) && content.some((b) => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_use');
}

function hiddenText(frame: WireFrame): string {
  const content = (frame.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('');
}

/** The fixed `ServerConfig` T3's adapter reads: paths under our state root, no telemetry. */
export function bridgeServerConfig(stateRoot: string, cwd: string): ServerConfig.ServerConfig['Service'] {
  const stateDir = join(stateRoot, 'state');
  const logsDir = join(stateRoot, 'logs');
  const providerLogsDir = join(logsDir, 'provider');
  for (const d of [stateRoot, stateDir, logsDir, providerLogsDir, join(stateDir, 'attachments')]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    try { chmodSync(d, 0o700); } catch { /* best effort */ }
  }
  return {
    logLevel: 'Error',
    traceMinLevel: 'Info',
    traceTimingEnabled: false,
    traceBatchWindowMs: 200,
    traceMaxBytes: 10 * 1024 * 1024,
    traceMaxFiles: 1,
    otelEnvironment: OtelEnvironment.none,
    otlpTracesUrl: undefined,
    otlpMetricsUrl: undefined,
    otlpLogsUrl: undefined,
    otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
    otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
    otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
    mode: 'web',
    port: 0,
    host: undefined,
    cwd,
    baseDir: stateRoot,
    staticDir: undefined,
    devUrl: undefined,
    devAllowedOrigins: [],
    noBrowser: true,
    startupPresentation: 'headless',
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
    desktopBootstrapToken: undefined,
    autoBootstrapProjectFromCwd: false,
    logWebSocketEvents: false,
    stateDir,
    dbPath: join(stateDir, 'unused.sqlite'),
    keybindingsConfigPath: join(stateDir, 'keybindings.json'),
    settingsPath: join(stateDir, 'settings.json'),
    environmentThemesDir: join(stateDir, 'themes'),
    providerStatusCacheDir: join(stateRoot, 'caches'),
    worktreesDir: join(stateRoot, 'worktrees'),
    attachmentsDir: join(stateDir, 'attachments'),
    browserArtifactsDir: join(stateDir, 'browser-artifacts'),
    logsDir,
    serverTracePath: join(logsDir, 'server.trace.ndjson'),
    providerLogsDir,
    providerEventLogPath: join(providerLogsDir, 'events.log'),
    terminalLogsDir: join(logsDir, 'terminals'),
    anonymousIdPath: join(stateDir, 'anonymous-id'),
    environmentIdPath: join(stateDir, 'environment-id'),
    serverRuntimeStatePath: join(stateDir, 'server-runtime.json'),
    secretsDir: join(stateDir, 'secrets'),
  };
}

/** The runtime layer: Node services, T3's id allocator and MCP sessions, no provider event logs. */
/** The Codex settings for one account, as `createCodexAdapterV2` derives them: a shadow home is
 *  laid out (T3's `materializeCodexShadowHome`) and becomes the home Codex runs with. */
const codexAccountSettings = (settings: typeof CodexSettings.Type) => Effect.gen(function* () {
  const layout = yield* resolveCodexHomeLayout(settings);
  yield* materializeCodexShadowHome(layout);
  return { ...settings, homePath: layout.effectiveHomePath ?? '' } as typeof CodexSettings.Type;
});

type InstanceKit = typeof import('./instances.js');

/**
 * The factory's client, plus our skill folders: `skills/extraRoots/set` rides the moment the
 * adapter says `initialized` (the app-server refuses it before), so the first thread already
 * lists them. The roots live only as long as this app-server; a refusal (or no answer in 5 s)
 * leaves Codex's own list and the chat opens anyway.
 */
export function withSkillRoots(inner: ClientFactory, roots: readonly string[]): ClientFactory {
  if (!roots.length) return inner;
  return {
    open: (input) => Effect.map(inner.open(input), (client) => ({
      ...client,
      notify: ((method: string, payload: unknown) => (client.notify as (m: string, p: unknown) => Effect.Effect<void, unknown>)(method, payload).pipe(
        Effect.tap(() => (method === 'initialized'
          ? client.request('skills/extraRoots/set', { extraRoots: [...roots] }).pipe(Effect.timeout('5 seconds'), Effect.ignore)
          : Effect.void)),
      )) as typeof client.notify,
    })),
  };
}

/**
 * The factory's client, whose `thread/start` asks for an ephemeral thread: Codex then writes neither a
 * rollout nor a row (with the whole prompt) in its state database. Deleting the rollout later left the row.
 */
export function withEphemeralThreads(inner: ClientFactory): ClientFactory {
  return {
    open: (input) => Effect.map(inner.open(input), (client) => ({
      ...client,
      request: ((method: string, payload: unknown) => (client.request as (m: string, p: unknown) => unknown)(
        method, method === 'thread/start' ? { ...(payload as object), ephemeral: true } : payload,
      )) as typeof client.request,
    })),
  };
}

function bridgeLayer(clientFactory: ClientFactory | undefined, kit: ClaudeKit | undefined, instance?: { kit: InstanceKit; config: ServerConfig.ServerConfig['Service'] }, skillRoots: readonly string[] = [], ephemeral = false) {
  const base = Layer.mergeAll(
    NodeServices.layer,
    IdAllocator.layer,
    // `bridgeServerConfig` says Error, and stdout is the stream-json channel: T3's warnings stay off it.
    Layer.succeed(References.MinimumLogLevel, 'Error'),
    Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, ProviderEventLoggers.NoOpProviderEventLoggers),
  );
  const inner = clientFactory
    ? Layer.succeed(CodexAdapterV2.CodexAppServerClientFactory, CodexAdapterV2.CodexAppServerClientFactory.of(clientFactory))
    : CodexAdapterV2.layerAppServerClientFactory.pipe(Layer.provide(base));
  const factory = skillRoots.length || ephemeral
    ? Layer.effect(CodexAdapterV2.CodexAppServerClientFactory, Effect.gen(function* () {
      const f = yield* CodexAdapterV2.CodexAppServerClientFactory;
      return CodexAdapterV2.CodexAppServerClientFactory.of(withSkillRoots(ephemeral ? withEphemeralThreads(f) : f, skillRoots));
    })).pipe(Layer.provide(inner))
    : inner;
  const layer = Layer.mergeAll(base, McpProviderSessions.layer, factory);
  if (instance) return Layer.mergeAll(layer, instance.kit.instanceLayer(instance.config).pipe(Layer.provide(base)));
  return kit ? Layer.merge(layer, kit.layerRunner.pipe(Layer.provide(Layer.merge(base, kit.layerPorts)))) : layer;
}

type Runtime = ManagedRuntime.ManagedRuntime<
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | CodexAdapterV2.CodexAppServerClientFactory
  | ClaudeAgentSdkQueryRunner
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | Path.Path,
  never
>;

/** How long a Stop waits for the agent to end the turn before the bridge closes it. */
export const STOP_CONFIRM_MS = 5_000;

/**
 * An Antigravity turn that says nothing at all this long is stuck, not thinking. Measured on agent
 * 1.4.1 (3 Nov 2026): a tool server that hangs on the agent's handshake holds the turn with no event
 * past "running" for minutes, and the owner saw "Working… 207s". A turn that thinks or runs a tool
 * sends events within seconds; only one that never began is stopped, and the owner is told why.
 */
export const FIRST_WORD_LIMIT_MS = 90_000;

/** Events that come before the agent said anything: the turn opened, the thread was renamed. */
const BEFORE_FIRST_WORD = new Set(['provider_turn.updated', 'provider_thread.updated']);

export class BridgeSession {
  readonly wire: ToWire;
  private readonly opts: BridgeSessionOptions;
  private runtime: Runtime | null = null;
  private scope: Scope.Closeable | null = null;
  private session: ProviderAdapter.ProviderAdapterV2SessionRuntime | null = null;
  private providerThread: OrchestrationV2ProviderThread | null = null;
  private mode: string;
  private model: string;
  private effort: string;
  private runOrdinal = 0;
  private activeRun: { runId: RunId; providerTurnId: string | null } | null = null;
  /** The turn a Stop closed itself ({@link closeAfterStop}): its late end, known by its provider
   *  turn id, draws no second result and never closes the run that came after it. */
  private stoppedTurn: string | null = null;
  /** Resolves once the active run has its provider turn id (or ended): a Stop or a steer that
   *  arrives before Codex reported the turn running waits for it instead of being lost. */
  private turnKnown: { promise: Promise<void>; resolve: () => void } | null = null;
  /** The first-word limit of the owner's running turn ({@link FIRST_WORD_LIMIT_MS}). */
  private firstWord: ReturnType<typeof setTimeout> | null = null;
  /** Runs the bridge ended itself (their result is out): a late failure of one draws nothing. */
  private readonly endedRuns = new WeakSet<object>();
  private closed = false;
  /** Requests answered for Bypass: their cancel frames are nobody's to read. */
  private readonly bypassAnswered = new Set<string>();
  /** The native thread already has a turn on disk. The run counter is per process, so it cannot
   *  say this for a reopened pane or a fresh thread; T3's Claude driver picks resume by it. */
  private nativeHasTurns = false;
  /** A hidden turn (the tab-title follow-up): its frames are read here, never emitted. */
  private hidden: { text: string; finished: Promise<void>; finish: () => void; stopping: boolean } | null = null;
  /** T3's attachment folder: a picture the owner sent is copied here and named on the turn. */
  private attachmentsDir = '';

  private constructor(opts: BridgeSessionOptions) {
    this.opts = opts;
    this.mode = opts.mode;
    this.model = opts.model;
    this.effort = opts.effort ?? '';
    this.wire = new ToWire({ tool: opts.tool, model: opts.model, cwd: opts.cwd, permissionMode: opts.mode, threadId: opts.paneId, ...(opts.windowOf ? { windowOf: opts.windowOf } : {}), ...(opts.onSidechain ? { onSidechain: opts.onSidechain } : {}), ...(opts.onCompacting ? { onCompacting: opts.onCompacting } : {}) });
  }

  static async open(opts: BridgeSessionOptions): Promise<BridgeSession> {
    const s = new BridgeSession(opts);
    const ms = opts.openLimitMs ?? OPEN_LIMIT_MS;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BridgeOpenTimeout(opts.tool, ms, opts.model)), ms);
      opts.abortOpen?.addEventListener('abort', () => reject(new Error('the chat was closed')), { once: true });
    });
    try {
      await Promise.race([s.start(), limit]);
      return s;
    } catch (err) {
      // Bounded too: closing asks the same process that did not answer.
      let closeTimer: NodeJS.Timeout | undefined;
      await Promise.race([s.close(), new Promise((r) => { closeTimer = setTimeout(r, CLOSE_LIMIT_MS); })]);
      clearTimeout(closeTimer);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private get threadId(): ThreadId {
    return ThreadId.make(this.opts.paneId);
  }

  private get instanceId() {
    if (isInstanceTool(this.opts.tool)) return ProviderInstanceId.make(antigravityInstanceId(this.opts.accountId ?? ''));
    return this.opts.claudeKit?.instanceId ?? CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID;
  }

  private get driver() {
    if (isInstanceTool(this.opts.tool)) return ProviderDriverKind.make(this.opts.tool);
    return this.opts.claudeKit?.driver ?? CodexAdapterV2.CODEX_DRIVER_KIND;
  }

  private modelSelection(): ModelSelection {
    // These tools name their reasoning in the model id; an empty model is the tool's own default.
    if (isInstanceTool(this.opts.tool)) return { instanceId: this.instanceId, model: this.model || ANTIGRAVITY_DEFAULT_MODEL } as ModelSelection;
    return {
      instanceId: this.instanceId,
      model: this.model,
      ...(this.effort ? { options: [{ id: this.opts.tool === 'claude' ? 'effort' : 'reasoningEffort', value: this.effort }] } : {}),
    } as ModelSelection;
  }

  policy(): CodexRuntimePolicy {
    if (this.opts.runtimePolicyOverride) return this.opts.runtimePolicyOverride;
    if (this.opts.tool === 'claude') return claudeRuntimePolicy({ mode: this.mode, cwd: this.opts.cwd });
    if (isInstanceTool(this.opts.tool)) return instanceRuntimePolicy({ mode: this.mode, cwd: this.opts.cwd });
    if (this.codexPolicy()) return codexPolicyRuntime({ mode: this.mode, cwd: this.opts.cwd, policy: this.opts.surface!, privateTmp: this.opts.privateTmp ?? null });
    return codexRuntimePolicy({ mode: this.mode, cwd: this.opts.cwd, extraRoots: this.opts.extraRoots, privateTmp: this.opts.privateTmp ?? null });
  }

  private runtimePolicy(): ProviderAdapter.ProviderAdapterV2RuntimePolicy {
    return this.policy() as ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  }

  private run<A, E>(effect: Effect.Effect<A, E, never>): Promise<A> {
    if (!this.runtime) throw new Error('bridge session is not open');
    return this.runtime.runPromise(effect);
  }

  private async start(): Promise<void> {
    const { opts } = this;
    const serverConfig = bridgeServerConfig(opts.stateRoot, opts.cwd);
    this.attachmentsDir = serverConfig.attachmentsDir;
    // Loaded only for these tools: their driver reaches `node:sqlite`, which a Codex pane never needs.
    const instanceKit = isInstanceTool(opts.tool) ? await import('./instances.js') : null;
    this.runtime = ManagedRuntime.make(bridgeLayer(opts.clientFactory, opts.claudeKit, instanceKit ? { kit: instanceKit, config: serverConfig } : undefined, opts.tool === 'codex' ? opts.skillRoots : [], opts.tool === 'codex' && opts.ephemeral === true)) as unknown as Runtime;
    const scope = await this.runtime.runPromise(Scope.make());
    this.scope = scope;
    // A Claude engine pane reaches Claude through the vendored SDK adapter, which reads a
    // `--settings <file>` launch argument as its SDK settings (ClaudeAdapterV2 readLaunchArgSettings).
    // The launcher's `flag` file goes there, so this session carries the share-edge deny (plan D12).
    const launchArgs = opts.tool === 'claude' ? claudeBridgeLaunchArgs(opts.launchArgs) : opts.launchArgs;
    const settingsInput = {
      enabled: true,
      ...(opts.binaryPath ? { binaryPath: opts.binaryPath } : {}),
      ...(launchArgs ? { launchArgs } : {}),
      ...(opts.codexHome && opts.tool === 'codex' ? { homePath: opts.codexHome.homePath, shadowHomePath: opts.codexHome.shadowHomePath } : {}),
    };
    const onUsageLimits = opts.onUsageLimits;
    const threadId = this.threadId;
    const runtimePolicy = this.runtimePolicy();
    const modelSelection = this.modelSelection();
    const resumeNative = opts.resumeNativeThreadId;
    const providerSessionId = ProviderSessionId.make(`dc-${opts.paneId}`);
    // What the agent really runs on, its own default included (Antigravity with no model asked):
    // every later `system/init` names it, so the chat's composer and its Super card show it. The
    // selection we send stays as asked, so an account default keeps following the account.
    const runsOn = (model: string): void => { if (/^[A-Za-z0-9._[\]-]{1,80}$/.test(model) || isOpenRouterId(model)) this.wire.setModel(model, true); };
    const open = Effect.gen(function* () {
      const kit = opts.tool === 'claude' ? opts.claudeKit : undefined;
      const adapter = instanceKit ? (yield* instanceKit.createInstance({
        tool: opts.tool as InstanceTool,
        accountId: opts.accountId ?? '',
        ...(opts.binaryPath ? { binaryPath: opts.binaryPath } : {}),
        ...(opts.mcpServers?.length ? { mcpServers: opts.mcpServers } : {}),
        onModel: runsOn,
      })).orchestrationAdapter : kit ? yield* kit.make({
        instanceId: kit.instanceId,
        settings: decodeClaudeSettings(settingsInput),
        environment: opts.env,
        attachmentsDir: serverConfig.attachmentsDir,
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        crypto: yield* Crypto.Crypto,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        queryRunner: yield* kit.Runner,
      }) : yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        // What T3's `createCodexAdapterV2` does before it builds the adapter: lay the account's
        // shadow home out (authOverlay) and run Codex with CODEX_HOME = that home.
        settings: yield* codexAccountSettings(decodeCodexSettings(settingsInput)),
        ...(onUsageLimits ? { onUsageLimits: (u: { windows: ReadonlyArray<unknown>; checkedAt: string }) => Effect.sync(() => onUsageLimits(u)) } : {}),
        environment: opts.env,
        clientFactory: yield* CodexAdapterV2.CodexAppServerClientFactory,
        crypto: yield* Crypto.Crypto,
        fileSystem: yield* FileSystem.FileSystem,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        serverConfig,
      });
      return yield* adapter.openSession({ threadId, providerSessionId, modelSelection, runtimePolicy });
    }).pipe(Effect.provideService(Scope.Scope, scope)) as Effect.Effect<ProviderAdapter.ProviderAdapterV2SessionRuntime, unknown, never>;
    this.session = await this.runtime.runPromise(open);
    const session = this.session;
    // Every adapter event, translated and printed, for the life of the session.
    this.runtime.runFork(
      Stream.runForEach(session.events, (event) => Effect.sync(() => this.onEvent(event))).pipe(
        Effect.catchCause((cause) => Effect.sync(() => this.opts.log?.(`t3 event stream ended: ${String(cause).slice(0, 300)}`))),
        // Ended while open = Codex is gone: close the open turn loudly, then end the bridge.
        Effect.ensuring(Effect.sync(() => { if (!this.closed) this.fatal(`${runLabel(this.opts.tool, this.opts.model)} stopped running.`); })),
        Effect.provideService(Scope.Scope, scope),
      ),
    );
    if (resumeNative) {
      const pt = this.providerThreadFor(resumeNative, providerSessionId);
      this.providerThread = await this.run(session.resumeThread({ providerThread: pt, threadId, modelSelection, runtimePolicy }));
    } else {
      this.providerThread = await this.run(session.ensureThread({ threadId, modelSelection, runtimePolicy }));
    }
    this.wire.sessionId = this.providerThread.nativeThreadRef?.nativeId ?? '';
    this.wire.providerThreadId = this.providerThread.id;
    this.nativeHasTurns = !!resumeNative;
  }

  /** A provider thread record for a native Codex thread we hold only by id (a reopened pane). */
  private providerThreadFor(nativeId: string, providerSessionId: ProviderSessionId): OrchestrationV2ProviderThread {
    const now = DateTime.makeUnsafe(Date.now());
    return {
      id: IdAllocator.derive.providerThread({ driver: this.driver, nativeThreadId: nativeId }),
      driver: this.driver,
      providerInstanceId: this.instanceId,
      providerSessionId,
      appThreadId: this.threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver: this.driver, nativeId, strength: 'strong' },
      nativeConversationHeadRef: null,
      status: 'idle',
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    } as OrchestrationV2ProviderThread;
  }

  private fatal(message: string): void {
    if (this.hidden) {
      this.activeRun = null;
      this.turnKnown?.resolve();
      this.endHidden();
    } else if (this.activeRun) {
      this.opts.emit({
        type: 'result', subtype: 'error_during_execution', is_error: true, result: message,
        num_turns: 0, total_cost_usd: 0, usage: {}, session_id: this.wire.sessionId, dc_tool: this.opts.tool,
      });
      this.endedRuns.add(this.activeRun);
      this.activeRun = null;
      this.turnKnown?.resolve();
    }
    this.opts.onFatal?.(message);
  }

  /**
   * Opt-in event trace (`DREAMCONTEXT_T3_EVENTS=<file>`): which thread each event is on and what
   * kind it is, never its text. How a tool's sub-agent steps are told apart was read off this.
   */
  private traceEvent(event: ProviderAdapter.ProviderAdapterV2Event): void {
    const file = this.opts.env?.DREAMCONTEXT_T3_EVENTS;
    if (!file) return;
    const e = event as unknown as Record<string, any>;
    const item = e.turnItem;
    const row = {
      t: e.type,
      ...(item ? { thread: item.threadId, item: item.type, id: String(item.id).slice(-40), status: item.status, parent: item.parentItemId ?? undefined, child: item.childThreadId ?? undefined, ptid: item.providerThreadId } : {}),
      ...(e.threadId ? { thread: e.threadId } : {}),
      ...(e.providerThread ? { app: e.providerThread.appThreadId, pt: e.providerThread.id } : {}),
      ...(e.providerThreadId ? { pt: e.providerThreadId } : {}),
      ...(e.subagent ? { sub: e.subagent.id, child: e.subagent.childThreadId, status: e.subagent.status, prompt: (e.subagent.prompt ?? '').length } : {}),
      ...(e.providerTurn ? { turn: e.providerTurn.status } : {}),
      ...(e.status && !item ? { status: e.status } : {}),
    };
    try { appendFileSync(file, JSON.stringify(row) + '\n'); } catch { /* best effort */ }
  }

  /** Wait (bounded) until the active run has its provider turn id. */
  private async awaitTurnId(ms = 15_000): Promise<void> {
    if (!this.activeRun || this.activeRun.providerTurnId || !this.turnKnown) return;
    await Promise.race([this.turnKnown.promise, new Promise((r) => setTimeout(r, ms))]);
  }

  private onEvent(event: ProviderAdapter.ProviderAdapterV2Event): void {
    this.traceEvent(event);
    // The agent said something: the turn is alive, whatever it does next and however long.
    if (this.firstWord && !BEFORE_FIRST_WORD.has(event.type)) this.clearFirstWord();
    // A sub-agent's turn (its own thread) is never the run a Stop or a steer is for.
    const childTurn = event.type === 'provider_turn.updated' && !!event.threadId && event.threadId !== this.threadId;
    if (event.type === 'provider_turn.updated' && !childTurn && this.activeRun && event.providerTurn.status === 'running') {
      this.activeRun.providerTurnId = event.providerTurn.id;
      this.turnKnown?.resolve();
    }
    if (event.type === 'provider_thread.updated' && this.providerThread && event.providerThread.id === this.providerThread.id) {
      this.providerThread = event.providerThread;
    }
    const lateEnd = event.type === 'turn.terminal' && this.stoppedTurn !== null && event.providerTurnId === this.stoppedTurn;
    // Nothing of it reaches the wire: its result was drawn at the Stop, and its card closing would
    // cancel the cards of the run that came after it.
    if (lateEnd) { this.stoppedTurn = null; return; }
    for (const frame of this.wire.translate(event)) {
      if (this.answeredForBypass(frame)) continue;
      if (this.answeredByGrant(frame)) continue;
      if (!this.hidden) { this.opts.emit(frame); continue; }
      if (frame.type === 'assistant') this.hidden.text += hiddenText(frame);
      // It was told to run no tools: an approval card, or any tool at all, ends it, out of sight.
      if ((frame.type === 'control_request' || hasToolUse(frame)) && !this.hidden.stopping) {
        this.hidden.stopping = true;
        void this.interrupt().catch(() => undefined);
      }
    }
    if (event.type === 'turn.terminal' && (!this.providerThread || event.providerThreadId === this.providerThread.id)) {
      if (event.status === 'completed') this.nativeHasTurns = true;
      this.activeRun = null;
      this.turnKnown?.resolve();
      this.endHidden();
    }
  }

  /**
   * Bypass: the bridge says yes, so the mode is read at every request and turning Bypass off holds
   * from the next one. The gated writes still reach the owner. Antigravity asks for every edit and
   * command; Codex in full access asks only for what its own sandbox does not cover (an MCP or app
   * tool's approval, a permissions request), and that ask is the same yes a Claude Bypass gives
   * (2026-12-21: a Codex Super in Bypass put a card up for `super delegate`). A hidden turn runs no
   * tools, so its ask is never answered here.
   */
  private answeredForBypass(frame: WireFrame): boolean {
    const instance = isInstanceTool(this.opts.tool);
    // The owner's own chat in Bypass (no policy, or an interactive one): Codex's ask is his yes.
    // A supervised or headless run keeps its policy's answers, Bypass or not.
    const ownerBypass = !instance && !this.hidden && this.mode === 'bypassPermissions' && (!this.opts.surface || this.opts.surface.run === 'interactive');
    if (!ownerBypass && this.codexPolicy()) return this.answeredByCodexPolicy(frame);
    if (!instance && !ownerBypass) return false;
    const id = typeof frame.request_id === 'string' ? frame.request_id : '';
    if (frame.type === 'control_cancel_request') return this.bypassAnswered.delete(id);
    if (frame.type !== 'control_request' || !id) return false;
    const req = frame.request as { subtype?: unknown; tool_name?: unknown; input?: unknown } | undefined;
    if (instance && this.opts.gateBeat !== undefined && req?.subtype === 'can_use_tool') return this.answeredUnattended(id, req);
    if (instance && this.opts.surface && req?.subtype === 'can_use_tool' && req.tool_name !== 'AskUserQuestion') return this.answeredByPolicy(id, req);
    if (this.mode !== 'bypassPermissions') return false;
    if (req?.subtype !== 'can_use_tool' || req.tool_name === 'AskUserQuestion') return false;
    if (bypassNeedsOwner(String(req.tool_name), req.input, this.opts.cwd)) return false;
    this.bypassAnswered.add(id);
    void this.answer(id, { behavior: 'allow' }).catch((err) => this.opts.log?.(`bypass answer failed: ${String(err).slice(0, 200)}`));
    return true;
  }

  /**
   * A Super child: no card waits for anybody. A real question goes to the Super Agent's queue like
   * any child's. The agent's question about a project's own hooks is answered no: they stay off.
   * Anything else needs proof the gate ran for this session, and what the gate leaves to the owner
   * is refused here, since there is no owner.
   */
  private answeredUnattended(id: string, req: { tool_name?: unknown; input?: unknown }): boolean {
    const deny = (message: string): boolean => {
      this.bypassAnswered.add(id);
      noteDenial(this.opts, req);
      void this.answer(id, { behavior: 'deny', message }).catch((err) => this.opts.log?.(`child answer failed: ${String(err).slice(0, 200)}`));
      return true;
    };
    if (req.tool_name === 'AskUserQuestion') return WORKSPACE_TRUST_QUESTION.test(JSON.stringify(req.input ?? {})) ? deny('Not in an unattended run.') : false;
    const toolUseId = typeof (req as { tool_use_id?: unknown }).tool_use_id === 'string' ? (req as { tool_use_id: string }).tool_use_id : undefined;
    // The policy first (S9: before the gate-beat allow): a call it refuses or leaves to the owner
    // never runs, whether or not the gate ran.
    if (this.opts.surface) {
      const a = policyAnswer(this.opts.surface, String(req.tool_name ?? ''), req.input, this.policyCtx());
      if (a.action === 'deny') return deny(a.message);
      if (a.action === 'owner-item' || a.action === 'card') {
        const message = a.action === 'owner-item' ? a.message : OWNER_ITEM_MESSAGE;
        if (typeof req.tool_name === 'string' && req.tool_name) this.opts.emit({ ...unattendedRefusalFrame(req.tool_name, req.input, message, toolUseId) });
        return deny(message);
      }
    }
    if (!existsSync(this.opts.gateBeat!)) {
      deny('The write gate did not run.');
      this.fatal(`${runLabel(this.opts.tool, this.opts.model)} stopped: its write gate did not run, so this child must not go on.`);
      return true;
    }
    if (bypassNeedsOwner(String(req.tool_name), req.input, this.opts.cwd)) {
      const message = OWNER_ITEM_MESSAGE;
      // Said on the stream too, in the shape Claude Code uses for its own refusals: the server's
      // registry turns it into the owner's item (K2), so this stop is never silent.
      if (typeof req.tool_name === 'string' && req.tool_name) this.opts.emit({ ...unattendedRefusalFrame(req.tool_name, req.input, message, toolUseId) });
      return deny(message);
    }
    this.bypassAnswered.add(id);
    void this.answer(id, { behavior: 'allow' }).catch((err) => this.opts.log?.(`child answer failed: ${String(err).slice(0, 200)}`));
    return true;
  }

  /** A Codex start that runs under its surface policy (plan codex-her-yerde D1). */
  private codexPolicy(): boolean {
    return this.opts.tool === 'codex' && !!this.opts.surface;
  }

  /**
   * A Codex policy start (D4): Codex's sandbox judged first, and what it asks about is answered
   * here by the surface's named verbs and `write.allow`; the rest is the owner's card (interactive)
   * or refused with its reason (headless). `accept` only: `answer` sends allow as one acceptance.
   */
  private answeredByCodexPolicy(frame: WireFrame): boolean {
    const id = typeof frame.request_id === 'string' ? frame.request_id : '';
    if (frame.type === 'control_cancel_request') return this.bypassAnswered.delete(id);
    if (frame.type !== 'control_request' || !id) return false;
    const req = frame.request as { subtype?: unknown; tool_name?: unknown; input?: unknown; description?: unknown } | undefined;
    if (req?.subtype !== 'can_use_tool' || req.tool_name === 'AskUserQuestion') return false;
    const policy = this.opts.surface!;
    const untrusted = this.policy().approvalPolicy === 'untrusted';
    const a = codexPolicyAnswer(policy, String(req.tool_name ?? ''), req.input, this.policyCtx(), { untrusted, changePaths: this.wire.changePathsOf(id) }, OWNER_ITEM_MESSAGE);
    if (a.action === 'card') {
      const note = cwdNote(req.input, this.opts.cwd);
      if (note) req.description = typeof req.description === 'string' && req.description ? `${note}\n${req.description}` : note;
      return false;
    }
    if (a.action === 'owner-item' && typeof req.tool_name === 'string' && req.tool_name) {
      const toolUseId = typeof (req as { tool_use_id?: unknown }).tool_use_id === 'string' ? (req as { tool_use_id: string }).tool_use_id : undefined;
      this.opts.emit({ ...unattendedRefusalFrame(req.tool_name, req.input, a.message, toolUseId) });
    }
    this.bypassAnswered.add(id);
    if (a.action !== 'allow') noteDenial(this.opts, req);
    const answer = a.action === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: a.message };
    void this.answer(id, answer).catch((err) => this.opts.log?.(`policy answer failed: ${String(err).slice(0, 200)}`));
    return true;
  }

  /** D10's roots and places, built once per session (the policy does not change in a process). */
  private verdictCtx: BridgeVerdictCtx | null = null;
  private policyCtx(): BridgeVerdictCtx {
    if (this.verdictCtx) return this.verdictCtx;
    const policy = this.opts.surface!;
    const tmp = [...(this.opts.privateTmp ? [this.opts.privateTmp] : []), tmpdir(), '/tmp', '/private/tmp', '/var/tmp'];
    this.verdictCtx = {
      cwd: this.opts.cwd,
      // K1: a Codex policy start's roots are its sandbox roots (never the brain, never a repo's config).
      roots: this.codexPolicy()
        ? codexPolicyRoots(policy, { cwd: this.opts.cwd, privateTmp: this.opts.privateTmp ?? null })
        : geminiWriteRoots(policy, { cwd: this.opts.cwd, privateTmp: this.opts.privateTmp ?? null }),
      env: this.opts.env,
      places: agentPlaces({ projectRoot: this.opts.cwd, policy, env: this.opts.env, tmp }),
    };
    return this.verdictCtx;
  }

  /**
   * An interactive or headless session with a policy (D10): the policy answers what it admits or
   * refuses; what it leaves to the owner draws his card (interactive) or is refused (headless).
   * The card for a command run in another folder says which (`cwdNote`).
   */
  private answeredByPolicy(id: string, req: { tool_name?: unknown; input?: unknown; description?: unknown }): boolean {
    const a = policyAnswer(this.opts.surface!, String(req.tool_name ?? ''), req.input, this.policyCtx());
    if (a.action === 'card') {
      const note = cwdNote(req.input, this.opts.cwd);
      if (note) (req as { description?: unknown }).description = typeof req.description === 'string' && req.description ? `${note}\n${req.description}` : note;
      return false;
    }
    this.bypassAnswered.add(id);
    if (a.action !== 'allow') noteDenial(this.opts, req);
    const answer = a.action === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: a.message };
    void this.answer(id, answer).catch((err) => this.opts.log?.(`policy answer failed: ${String(err).slice(0, 200)}`));
    return true;
  }

  /**
   * A permission request the owner already answered with a grant (G1): allowed here, before any
   * card is drawn. Every tool on the bridge (Codex, Antigravity, T3's Claude engine) takes this
   * one path. A hidden turn runs no tools, so it is never answered here.
   */
  private answeredByGrant(frame: WireFrame): boolean {
    if (this.hidden || frame.type !== 'control_request') return false;
    const id = typeof frame.request_id === 'string' ? frame.request_id : '';
    const req = frame.request as { subtype?: unknown; tool_name?: unknown; input?: unknown } | undefined;
    if (!id || req?.subtype !== 'can_use_tool') return false;
    const g = bridgeGrantFor(req, { cwd: this.opts.cwd, mode: this.mode }, this.opts.grants);
    if (!g) return false;
    this.bypassAnswered.add(id);
    this.opts.log?.(`allowed on the owner's ${g.scope} grant`);
    void this.answer(id, { behavior: 'allow' }).catch((err) => this.opts.log?.(`grant answer failed: ${String(err).slice(0, 200)}`));
    return true;
  }

  /** The hidden turn is really over: frames from here on are the owner's. */
  private endHidden(): void {
    const hidden = this.hidden;
    this.hidden = null;
    hidden?.finish();
  }

  private appThread(now: DateTime.Utc): OrchestrationV2AppThread {
    const id = this.threadId;
    return {
      createdBy: 'user',
      creationSource: 'web',
      id,
      projectId: ProjectId.make(`project-${id}`),
      title: 'dreamcontext chat',
      providerInstanceId: this.instanceId,
      modelSelection: this.modelSelection(),
      runtimeMode: this.policy().runtimeMode,
      interactionMode: this.policy().interactionMode,
      branch: null,
      worktreePath: null,
      activeProviderThreadId: this.providerThread!.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    } as OrchestrationV2AppThread;
  }

  /** Is a turn the owner can see running? A hidden one is not: nothing waits on its `result`. */
  get busy(): boolean {
    return this.activeRun !== null && !this.hidden;
  }

  /**
   * One owner message. Idle: it starts a turn. Mid-turn: it steers the running turn (the same
   * behaviour Claude's CLI gives a user frame written mid-turn). `appContext` rides as untrusted
   * additional context, never as developer instructions.
   */
  async send(text: string, appContext: ReadonlyArray<{ key: string; text: string }> = []): Promise<void> {
    const session = this.session;
    const providerThread = this.providerThread;
    if (!session || !providerThread || this.closed) return;
    // A hidden turn that would not stop: this message must not steer into it, unseen.
    const hidden = this.hidden;
    if (hidden) await Promise.race([hidden.finished, new Promise((r) => setTimeout(r, 10_000))]);
    if (this.hidden) {
      for (const frame of this.wire.beginTurn()) this.opts.emit(frame);
      this.opts.emit({
        type: 'result', subtype: 'error_during_execution', is_error: true, result: `${runLabel(this.opts.tool, this.opts.model)} is still finishing. Send that again in a moment.`,
        num_turns: 0, total_cost_usd: 0, usage: {}, session_id: this.wire.sessionId, dc_tool: this.opts.tool,
      });
      return;
    }
    // Only Codex's adapter reads `appContext`, as untrusted entries. Everywhere else it rides after
    // the owner's words, in the user message (context.ts `wordsWithContext`).
    // Pictures are read from the owner's own words, never from context merged in after them.
    const message = this.turnMessage(this.opts.tool !== 'codex' ? wordsWithContext(text, appContext) : text, text);
    // A message right after the turn started steers it once Codex reported it running.
    await this.awaitTurnId();
    if (this.activeRun?.providerTurnId) {
      await this.run(session.steerTurn({
        threadId: this.threadId,
        runId: this.activeRun.runId,
        providerThread,
        providerTurnId: this.activeRun.providerTurnId as never,
        message,
      }));
      return;
    }
    for (const frame of this.wire.beginTurn()) this.opts.emit(frame);
    const starting = this.startRun(message, appContext);
    // startRun set the run synchronously: the limit is the run's, whenever startTurn resolves.
    const run = this.activeRun;
    this.armFirstWord();
    const failure = await starting;
    // A run the bridge already ended (the limit, a dead tool) has had its result: no second one.
    if (failure && !(run && this.endedRuns.has(run))) {
      if (!this.activeRun) this.clearFirstWord();
      this.opts.emit({
        type: 'result', subtype: 'error_during_execution', is_error: true,
        result: `${runLabel(this.opts.tool, this.opts.model)} could not start the turn: ${failure}`,
        num_turns: 0, total_cost_usd: 0, usage: {}, session_id: this.wire.sessionId, dc_tool: this.opts.tool,
      });
    }
  }

  private turnMessage(text: string, ownerWords: string = text): ProviderAdapter.ProviderAdapterV2TurnMessage {
    return {
      messageId: MessageId.make(`msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`),
      text,
      // The owner's pictures (`[Picture N: path]` lines) as images the tool sees (TABLO row 12).
      attachments: this.attachmentsDir ? pictureAttachments(ownerWords, this.opts.cwd, this.attachmentsDir) : [],
      createdBy: 'user' as const,
      creationSource: 'web' as const,
    } as ProviderAdapter.ProviderAdapterV2TurnMessage;
  }

  /** Start a turn. Resolves with why it could not start, or null. */
  private async startRun(
    message: ProviderAdapter.ProviderAdapterV2TurnMessage,
    appContext: ReadonlyArray<{ key: string; text: string }>,
    op: 'startTurn' | 'compactThread' = 'startTurn',
  ): Promise<string | null> {
    const session = this.session!;
    const providerThread = this.providerThread!;
    // The turn held on async questions goes on in this run: cards still open are no longer asked.
    if (this.wire.holding && !this.hidden) for (const frame of this.wire.dropAsyncAsks()) this.opts.emit(frame);
    this.wire.runStarts();
    const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.runOrdinal += 1;
    const runId = RunId.make(`run-${stamp}`);
    this.activeRun = { runId, providerTurnId: null };
    let resolveKnown = (): void => undefined;
    this.turnKnown = { promise: new Promise<void>((r) => { resolveKnown = r; }), resolve: () => resolveKnown() };
    const now = DateTime.makeUnsafe(Date.now());
    const input: ProviderAdapter.ProviderAdapterV2TurnInput = {
      appThread: this.appThread(now),
      threadId: this.threadId,
      runId,
      runOrdinal: this.runOrdinal,
      providerTurnOrdinal: this.runOrdinal,
      attemptId: RunAttemptId.make(`attempt-${stamp}`),
      rootNodeId: NodeId.make(`node-${stamp}`),
      providerThread,
      message,
      modelSelection: this.modelSelection(),
      runtimePolicy: this.runtimePolicy(),
      nativeThreadHasTurns: this.nativeHasTurns,
      ...(appContext.length ? { appContext } : {}),
    };
    const run = op === 'compactThread' && session.compactThread ? session.compactThread(input) : session.startTurn(input);
    const exit = await this.runtime!.runPromiseExit(run);
    if (Exit.isFailure(exit)) {
      // Only its own run: one the bridge already ended may have a successor by now.
      if (this.activeRun?.runId === runId) {
        this.activeRun = null;
        this.turnKnown?.resolve();
      }
      return String(exit.cause).slice(0, 400);
    }
    return null;
  }

  /** Can this tool compact a thread when asked (`/compact`)? Codex can; ACP has no such verb. */
  get canCompact(): boolean {
    return !!this.session?.compactThread && !isInstanceTool(this.opts.tool);
  }

  /** `/compact`: the tool's own compaction, as a turn the pane sees start and end. */
  async compact(): Promise<void> {
    if (!this.session || !this.providerThread || this.closed || this.activeRun) return;
    for (const frame of this.wire.beginTurn()) this.opts.emit(frame);
    const failure = await this.startRun(this.turnMessage('/compact'), [], 'compactThread');
    if (failure) {
      this.opts.emit({
        type: 'result', subtype: 'error_during_execution', is_error: true,
        result: `${runLabel(this.opts.tool, this.opts.model)} could not compact: ${failure}`,
        num_turns: 0, total_cost_usd: 0, usage: {}, session_id: this.wire.sessionId, dc_tool: this.opts.tool,
      });
    }
  }

  /**
   * How many tools each named server shows in the tool's live session (Codex: its app-server's own
   * server status). null = no answer in time (still starting); a refused ask is 0; a tool with no such channel gives an empty map.
   */
  async mcpToolCounts(names: readonly string[], ms = 5_000): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>();
    const apps = this.session?.mcpApps;
    const thread = this.providerThread;
    if (!apps || !thread || this.closed) return out;
    // Every server at once: one slow server costs the ask its limit once, not once per server.
    const counts = await Promise.all(names.map((server) => {
      const ask = this.run(apps.listTools({ providerThread: thread, server })).then((tools) => tools.length);
      const late = new Promise<null>((r) => { setTimeout(() => r(null), ms).unref(); });
      // A refusal is an answer (no tools: failed); only running out of time is "not yet" (null).
      return Promise.race([ask, late]).catch(() => 0);
    }));
    names.forEach((server, i) => out.set(server, counts[i]));
    return out;
  }

  /** Stop one sub-agent (the card's `stop_task`). False = the tool cannot, or no such card. */
  async stopSubagent(taskId: string): Promise<boolean> {
    const session = this.session;
    const native = this.wire.nativeTaskIdFor(taskId);
    if (!session?.stopSubagent || !this.providerThread || !native) return false;
    await this.run(session.stopSubagent({ providerThread: this.providerThread, nativeTaskId: native }));
    return true;
  }

  /**
   * One turn nobody sees: what it wrote comes back, none of its frames go out. Only from idle.
   * Told to stop after `ms`. One that still has not ended 20 s later means the tool is stuck:
   * the session ends like any dead tool, and the pane offers Resume.
   */
  async hiddenTurn(text: string, ms = 45_000): Promise<string> {
    // A turn held on an async question is the owner's still: nothing runs under it unseen.
    if (this.closed || this.activeRun || this.hidden || this.wire.holding || !this.session || !this.providerThread) return '';
    let finish = (): void => undefined;
    const finished = new Promise<void>((r) => { finish = r; });
    const hidden = { text: '', finished, finish, stopping: false };
    this.hidden = hidden;
    const timer = setTimeout(() => { void this.cancelHidden(); }, ms);
    const deadline = setTimeout(() => { if (this.hidden === hidden) this.fatal(`${runLabel(this.opts.tool, this.opts.model)} stopped responding.`); }, ms + 20_000);
    try {
      const failure = await this.startRun(this.turnMessage(text), []);
      if (failure) this.endHidden();
      else await finished;
    } finally {
      clearTimeout(timer);
      clearTimeout(deadline);
    }
    return hidden.text;
  }

  /**
   * The owner came back first: a hidden turn gives way, waiting at most 5 s. One that has not
   * ended by then STAYS hidden until its own terminal: clearing it early would draw its frames
   * and let its `result` close the owner's turn on the server's books.
   */
  async cancelHidden(): Promise<void> {
    const hidden = this.hidden;
    if (!hidden) return;
    hidden.stopping = true;
    await Promise.race([
      this.interrupt().catch(() => undefined).then(() => hidden.finished),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  }

  /** Stop the running turn. Resolves once Codex accepted the interrupt (or nothing was running). */
  async interrupt(): Promise<void> {
    const session = this.session;
    // A Stop while the chat waits on an async question: nothing runs, the held turn just ends.
    if (!this.activeRun && this.wire.holding) {
      for (const frame of this.wire.endHeld()) this.opts.emit(frame);
      return;
    }
    // A Stop right after a send waits for Codex to report the turn, then stops it.
    await this.awaitTurnId();
    const run = this.activeRun;
    if (!session || !this.providerThread || !run?.providerTurnId) return;
    // Counted from the Stop, not from the agent's answer: an ACP agent's cancel can take 15 s to
    // come back (measured on the mock, 2 Nov) and the owner is waiting from the click.
    this.closeAfterStop(run);
    await this.run(session.interruptTurn({ providerThread: this.providerThread, providerTurnId: run.providerTurnId as never }));
  }

  /**
   * An agent that never confirms a Stop must not hold the pane: the turn stays open and the
   * owner's next message would wait behind it (an ACP agent cannot take one mid-turn). Measured on
   * the scenario tour (2 Nov): the interrupt ended with "All fibers interrupted" and no turn end.
   * If the run is still the open one {@link STOP_CONFIRM_MS} after the Stop, it is closed here; a late end
   * from the agent (known by its turn id) then reaches nothing, and never ends the run after it.
   */
  private closeAfterStop(run: NonNullable<BridgeSession['activeRun']>): void {
    setTimeout(() => { this.closeRun(run); }, STOP_CONFIRM_MS).unref();
  }

  /**
   * Antigravity only (ACP: no message joins a running turn, so a stuck one holds every next
   * message too). Started with the owner's turn; the agent's first event ends it.
   */
  private armFirstWord(): void {
    this.clearFirstWord();
    const run = this.activeRun;
    if (!run || !isInstanceTool(this.opts.tool)) return;
    const ms = this.opts.firstWordLimitMs ?? FIRST_WORD_LIMIT_MS;
    this.firstWord = setTimeout(() => { this.firstWord = null; this.stopSilentTurn(run, ms); }, ms);
    this.firstWord.unref?.();
  }

  private clearFirstWord(): void {
    if (this.firstWord) clearTimeout(this.firstWord);
    this.firstWord = null;
  }

  /** The turn never began: the owner hears why in plain words, and the turn ends like a Stop. */
  private stopSilentTurn(run: NonNullable<BridgeSession['activeRun']>, ms: number): void {
    if (this.closed || this.hidden || this.activeRun !== run) return;
    const tool = runLabel(this.opts.tool, this.opts.model);
    this.opts.emit({
      type: 'assistant',
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: `${tool} did not start answering within ${Math.round(ms / 1000)} seconds, so this turn was stopped. A tool server that does not answer it holds every turn this way: Settings > Tool servers shows which one. Open a new chat to try again.` }] },
      parent_tool_use_id: null, session_id: this.wire.sessionId,
    });
    void this.stopWhenKnown(run).catch(() => undefined);
  }

  /**
   * A run whose start is still under way is never closed by hand: its late events would reach the
   * pane and the next run. It is stopped once the agent names the turn; one that never does within
   * the bound is a dead tool, and the session ends (the pane offers Resume).
   */
  private async stopWhenKnown(run: NonNullable<BridgeSession['activeRun']>): Promise<void> {
    await this.awaitTurnId();
    if (this.closed || this.hidden || this.activeRun !== run) return;
    const session = this.session;
    if (!session || !this.providerThread || !run.providerTurnId) { this.fatal(`${runLabel(this.opts.tool, this.opts.model)} stopped responding.`); return; }
    this.closeAfterStop(run);
    await this.run(session.interruptTurn({ providerThread: this.providerThread, providerTurnId: run.providerTurnId as never }));
  }

  /** End a run the agent did not end: its open cards close and the wire's turn ends. */
  private closeRun(run: NonNullable<BridgeSession['activeRun']>): void {
    if (this.closed || this.hidden || this.activeRun !== run) return;
    this.stoppedTurn = run.providerTurnId;
    // The end the agent never sent, read like a real one: its open cards close and the wire's
    // turn ends, so the next message is not taken for a step of this one.
    const end = {
      type: 'turn.terminal', driver: this.opts.tool, providerThreadId: this.providerThread?.id, providerTurnId: run.providerTurnId,
      runOrdinal: this.runOrdinal, status: 'interrupted', failure: null, threadDisposition: 'reusable',
    } as unknown as ProviderAdapter.ProviderAdapterV2Event;
    for (const frame of this.wire.translate(end)) this.opts.emit(frame);
    this.endedRuns.add(run);
    this.activeRun = null;
    this.turnKnown?.resolve();
    this.clearFirstWord();
  }

  /**
   * The owner answered an approval or a question card. Returns the words a synchronous question
   * turned down WITH a reason still owes the tool ("I did not pick an option. …": "Unclear? Ask
   * again", or a card the server handed back for pointing off itself, card-standalone.ts): a
   * question's answer has no field for words, and only the caller knows whether this tool can
   * take a message into its running turn (ACP cannot: stdio holds it to the turn's end).
   */
  async answer(requestId: string, response: { behavior?: string; updatedInput?: unknown; message?: string }): Promise<string | null> {
    const session = this.session;
    if (!session) return null;
    // Codex's async question: the tool already ended its turn and reads the answer as the next
    // message, so the pick goes as one (the held turn goes on in that run).
    if (this.wire.isAsyncAsk(requestId)) {
      const settled = this.wire.settleAsyncAsk(requestId, response);
      for (const frame of settled.frames) this.opts.emit(frame);
      if (settled.send) await this.send(settled.send);
      return null;
    }
    const t3Id = this.wire.t3RequestId(requestId);
    const questions = this.wire.questionsByRequest.has(t3Id);
    const allow = response.behavior === 'allow';
    const input: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput = questions
      // A dismissed question goes back with no answers (T3 takes no decision on a question).
      ? { requestId: t3Id as never, answers: allow ? this.wire.answersFor(requestId, response.updatedInput) : {} }
      : { requestId: t3Id as never, decision: (allow ? 'accept' : 'decline') as ProviderApprovalDecision, ...(response.message ? { feedback: response.message } : {}) };
    await this.run(session.respondToRuntimeRequest(input));
    // A plain dismissal (the server's default "Denied") owes no words.
    const said = response.message?.trim();
    return questions && !allow && said && said !== 'Denied' ? `I did not pick an option. ${said}` : null;
  }

  /**
   * Eco rotation (`/clear`): a fresh native thread on the SAME instance. The new thread id goes
   * out on a `system/init` (the server's handoff run leaves `clearing` on it, and the Super latch
   * reads it as the clear having happened).
   */
  async newThread(): Promise<string> {
    const session = this.session;
    if (!session) return '';
    // A question held from the old thread is not the new thread's: its turn ends here.
    if (this.wire.holding) for (const frame of this.wire.endHeld()) this.opts.emit(frame);
    this.providerThread = await this.run(session.ensureThread({
      threadId: this.threadId,
      modelSelection: this.modelSelection(),
      runtimePolicy: this.runtimePolicy(),
      forceNewNativeThread: true,
    }));
    this.wire.sessionId = this.providerThread.nativeThreadRef?.nativeId ?? '';
    this.wire.providerThreadId = this.providerThread.id;
    this.nativeHasTurns = false;
    this.wire.resetContext();
    this.opts.emit(this.wire.init({ dc_rotated: true }));
    // `/clear` was written as a user turn (the server opened one for it), and Claude closes that
    // turn with a `result`; so does the bridge, or the pane would count a turn open forever.
    this.opts.emit({
      type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, duration_ms: 0,
      total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, session_id: this.wire.sessionId, dc_tool: this.opts.tool,
      dc_synthetic: true,
    });
    return this.wire.sessionId;
  }

  setMode(mode: string): void {
    this.mode = mode;
    this.wire.setPermissionMode(mode);
  }

  /** The next turn's reasoning effort (the composer's live effort switch). */
  setEffort(effort: string): void {
    this.effort = effort;
  }

  setModel(model: string): void {
    this.model = model;
    this.wire.setModel(model);
  }

  get nativeThreadId(): string {
    return this.wire.sessionId;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearFirstWord();
    this.hidden?.finish();
    try {
      if (this.scope && this.runtime) await this.runtime.runPromise(Scope.close(this.scope, Exit.void));
    } catch { /* closing anyway */ }
    try { await this.runtime?.dispose(); } catch { /* closing anyway */ }
  }
}
