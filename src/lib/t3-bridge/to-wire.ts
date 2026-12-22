/**
 * T3 adapter events → the Claude stream-json frames our chat already reads (plan r5 §3).
 *
 * The bridge child (`dreamcontext t3-chat`) prints these frames on stdout exactly where
 * `claude -p --output-format stream-json` would, so the chat server relays them unchanged and
 * the client's `chatProtocol.ts` parses them with no tool-specific code.
 *
 * STATEFUL, because T3's events are not deltas: an `assistant_message` / `reasoning` turn item
 * arrives again and again carrying the FULL text so far (`streaming: true`), and a runtime
 * request carries no tool name, input or question: those live on the turn item it is joined to.
 * So this keeps, per turn item, the text already sent (to diff the next update into a delta)
 * and, per native item, the tool call it belongs to (to name an approval card).
 *
 * Pure: no I/O, no Effect. `session.ts` feeds it events and writes the frames it returns.
 */
import { createHash } from 'node:crypto';
import type { ProviderAdapterV2Event } from '@t3tools/provider-core/server/ProviderAdapter';
import type { OrchestrationV2TurnItem } from '@t3tools/contracts';
import { GEMINI_CAPACITY_RE, geminiCapacityReply, geminiFailureKind, geminiQuotaReply } from '../agent-runtime/adapters/gemini/outcome.js';

/** The neutral turn wire (plan gemini-esitlik D3): named in the contract, re-exported here. */
export type { WireFrame } from '../agent-runtime/contract.js';
import type { WireFrame } from '../agent-runtime/contract.js';

type TurnItem = OrchestrationV2TurnItem;
type ToolCall = { toolUseId: string; name: string; input: Record<string, unknown> };

const TERMINAL_ITEM = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

export interface ToWireOptions {
  /** The tool this session drives, stamped on `system/init` (`dc_tool`). */
  readonly tool: string;
  readonly model: string;
  readonly cwd: string;
  readonly permissionMode: string;
  /**
   * The chat's own app thread (the pane id). A turn item on any other thread is a sub-agent's
   * step: it goes under that sub-agent's card, never into the chat. Absent = one thread (tests).
   */
  readonly threadId?: string;
  /** The window of `model` before its run reported one (context-window.ts). Absent = unknown. */
  readonly windowOf?: (model: string) => number | null;
  /** The tool started compacting the chat's thread (Codex announces it; the PreCompact hook runs). */
  readonly onCompacting?: () => void;
  /** A sub-agent step, for its drill-in (`subagent-log.ts`). The frame is what the card replays. */
  readonly onSidechain?: (taskId: string, frame: WireFrame) => void;
}

/** One sub-agent the tool started, drawn as Claude draws its Agent call (plan: TABLO row 41). */
/** One entry of the background roster, in the CLI's own shape. */
interface BackgroundEntry { task_id: string; task_type: string; description: string; persistent?: true }

/** A main-thread tool call as a roster entry: a command is a shell, a sub-agent an agent. */
function backgroundEntry(item: TurnItem, call: { name: string; input: Record<string, unknown> }, taskId: string): BackgroundEntry {
  const input = call.input;
  const description = typeof input.description === 'string' && input.description.trim()
    ? input.description
    : typeof input.command === 'string' ? input.command : call.name;
  return {
    task_id: taskId,
    task_type: item.type === 'subagent' ? 'local_agent' : item.type === 'command_execution' ? 'local_bash' : 'local_tool',
    description: description.slice(0, 300),
    // Codex's own flag for a watch with no end (CodexAdapterV2 isPersistentCodexDynamicTool).
    ...(input.persistent === true ? { persistent: true as const } : {}),
  };
}

interface SubRun {
  readonly itemId: string;
  readonly toolUseId: string;
  /** The card's id: short and `[a-z0-9-]`, which the drill-in route accepts (agent-chat.ts). */
  readonly taskId: string;
  childThreadId: string | null;
  description: string;
  prompt: string;
  /** The prompt came from the sub-agent's own first message: nothing overwrites it. */
  promptFromChild: boolean;
  steps: number;
  ended: boolean;
}

/** `/root/context_check` (a Codex agent path) reads as `context check`. */
function subagentName(title: string | null | undefined): string {
  const t = (title ?? '').trim();
  if (!t) return 'Sub-agent';
  const last = t.startsWith('/') ? t.split('/').filter(Boolean).pop() ?? t : t;
  return last.replace(/_/g, ' ');
}

/** A one-line label for a step, as the card's live activity. */
function stepLabel(call: { name: string; input: Record<string, unknown> }): string {
  const i = call.input;
  const detail = [i.command, i.file_path, i.pattern, i.query, i.description].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const line = detail ? `${call.name} ${detail.replace(/\s+/g, ' ').trim()}` : call.name;
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/**
 * T3's ACP adapter has no failure class for these, so Antigravity's own words are read. The one
 * classifier is the Gemini adapter's (plan gemini-esitlik D5, `adapters/gemini/outcome.ts`); this
 * pure module imports it directly, as it imports nothing that does I/O. `capacity` = Google had no
 * server capacity for the model (never a limit: the account is not blocked).
 */
export function antigravityFailureKind(message: string): 'capacity' | 'limit' | 'signed-out' | null {
  return geminiFailureKind(message);
}

/**
 * Antigravity answers a turn past its quota with a normal reply, not a failure (real turn,
 * 2 Nov 2026: "Usage Limit Reached\n\nYou have reached your current quota for this period. Your
 * limit will reset in 6 days, 17 hours."). Read as the limit it is, with the reset it names, only
 * when the whole reply is that (D5). `null` = not that reply; `{ resetsAtMs: null }` = the limit,
 * reset unknown.
 */
export function antigravityQuotaReply(text: string, now: number): { resetsAtMs: number | null } | null {
  return geminiQuotaReply(text, now);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Is this Codex's own usage-limit sentence? ("You've hit your usage limit …") */
export const isCodexLimitText = (text: string): boolean => /\bhit your usage limit\b/i.test(text);

/**
 * When Codex's usage-limit sentence says the account is free again, as epoch ms, else null.
 * Codex prints the reset in the machine's local time, and this process runs on that machine:
 *  - another day: "try again at Nov 24th, 2026 7:09 PM"
 *  - the same day: "try again at 7:09 PM" (a time already past is tomorrow's)
 *  - older Codex: "Try again in 2 days 3 hours 15 minutes"
 * The rate-limit snapshot T3 reads is the first source; this is for a refusal that came without one.
 */
export function codexLimitResetMs(text: string, now: number): number | null {
  if (typeof text !== 'string' || !isCodexLimitText(text)) return null;
  const at = /try again at\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+)?(\d{1,2}):(\d{2})\s*([AP])\.?M\.?/i.exec(text);
  if (at) {
    const hour = (Number(at[4]) % 12) + (at[6]!.toUpperCase() === 'P' ? 12 : 0);
    const minute = Number(at[5]);
    if (hour > 23 || minute > 59) return null;
    if (at[1]) {
      const month = MONTHS.indexOf(at[1].toLowerCase());
      const day = Number(at[2]);
      if (month < 0 || day < 1 || day > 31) return null;
      const d = new Date(Number(at[3]), month, day, hour, minute);
      return d.getMonth() === month ? d.getTime() : null;
    }
    const d = new Date(now);
    d.setHours(hour, minute, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const within = /try again in\s+((?:\d+\s*(?:days?|hours?|minutes?|mins?|seconds?|secs?)[,\s]*(?:and\s+)?)+)/i.exec(text);
  if (!within) return null;
  const unit: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
  let ms = 0;
  for (const [, n, u] of within[1]!.matchAll(/(\d+)\s*(day|hour|min|sec)/gi)) ms += Number(n) * unit[u![0]!.toLowerCase()]!;
  return ms > 0 ? now + ms : null;
}

export function toolCallFor(item: TurnItem): { name: string; input: Record<string, unknown> } | null {
  switch (item.type) {
    case 'command_execution':
      // T3's own fallback title ("Ran command") is no description of the step: without it the row says
      // "Ran a command" or "Couldn't run a command" with the command itself (toolAction.ts).
      return { name: 'Bash', input: { command: item.input, ...(item.title && !/^ran command$/i.test(item.title.trim()) ? { description: item.title } : {}) } };
    case 'file_change': {
      // Codex reports a unified diff (`diffStr`); an Edit card with `patch` draws it as a diff.
      if (item.oldStr !== undefined || item.newStr !== undefined) {
        return { name: 'Edit', input: { file_path: item.fileName, old_string: item.oldStr ?? '', new_string: item.newStr ?? '' } };
      }
      return { name: 'Edit', input: { file_path: item.fileName, ...(item.diffStr ? { patch: item.diffStr } : {}) } };
    }
    case 'web_search':
      return { name: 'WebSearch', input: { query: (item.patterns ?? []).join(' ') } };
    case 'file_search':
      return { name: 'Grep', input: { pattern: item.pattern ?? '' } };
    case 'dynamic_tool':
      return { name: item.toolName ? `mcp__${item.toolName}` : 'mcp__tool', input: isRecord(item.input) ? item.input : { input: item.input } };
    case 'subagent':
      return { name: 'Agent', input: { description: subagentName(item.title), prompt: item.prompt } };
    default:
      return null;
  }
}

/** What a read row says when Antigravity ended it with another step's refusal. */
export const UNREPORTED_READ = "Antigravity did not report this read's result: it ended the call with a later step's error, about another file.";

/**
 * Antigravity leaves a sub-agent's `view_file` calls open and fails every one with the NEXT step's
 * error (real run 2026-11-04: eight reads failed with "Access to path <package.json> is denied";
 * Antigravity's own transcript shows seven answered and one, gate.js, refused for its own path). The
 * stream never carries a native read's real outcome, so a refusal naming ANOTHER path is replaced by
 * a note that the result is unknown; the row stays failed, never a success nothing confirms. A
 * refusal naming the read's own path is left exactly as sent. Here, not in the vendored T3 adapter:
 * vendor files change only through `src/vendor/t3/patches`, and those are capped.
 */
export function readFailureText(input: unknown, output: string): string {
  const denied = /Access to path \\?["']([^"'\\]+)\\?["'] is denied/.exec(output)?.[1];
  if (denied === undefined || !isRecord(input)) return output;
  const own = [input.AbsolutePath, input.absolute_path, input.path, input.file_path].filter((v): v is string => typeof v === 'string' && !!v);
  return own.length && !own.includes(denied) ? UNREPORTED_READ : output;
}

function toolResultText(item: TurnItem): { text: string; isError: boolean } {
  switch (item.type) {
    case 'command_execution':
      return {
        text: item.output ?? (item.outputOmitted ? '(output withheld)' : ''),
        // A declined or stopped command never ran: an error, so the card does not read as a success.
        isError: item.status !== 'completed' || (item.exitCode !== undefined && item.exitCode !== 0) || item.outputIndicatesFailure === true,
      };
    case 'file_change':
      return { text: item.status === 'failed' ? `Could not change ${item.fileName}` : `Changed ${item.fileName}`, isError: item.status === 'failed' };
    case 'web_search':
      return { text: (item.results ?? []).map((r) => [r.title, r.url].filter(Boolean).join(' ')).join('\n'), isError: item.status === 'failed' };
    case 'file_search':
      return { text: (item.results ?? []).map((r) => r.fileName).join('\n'), isError: item.status === 'failed' };
    case 'dynamic_tool': {
      const text = typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '');
      const failed = item.status === 'failed';
      return { text: failed && item.toolName === 'Read' ? readFailureText(item.input, text) : text, isError: failed };
    }
    case 'subagent':
      return { text: item.result ?? item.progress ?? '', isError: item.status === 'failed' };
    default:
      return { text: '', isError: false };
  }
}

/**
 * A tool's question has no description field (Codex, Antigravity): what it writes above the
 * question (the plan summary a Plan chat must give, plan-question.ts) becomes the card's
 * description, the last line its question. A one-line question, or one whose last line is not
 * a question, stays as it is.
 */
export function splitQuestionLead(text: string): { question: string; description?: string } {
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length < 2) return { question: text };
  const last = lines[lines.length - 1].trim();
  if (!/[?？]$/u.test(last) || last.length > 400) return { question: text };
  const description = lines.slice(0, -1).join('\n').trim();
  return description ? { question: last, description } : { question: last };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One stateful translator per bridge session. */
/** A context this small has nothing to compact. */
const CONTEXT_FALL_FLOOR = 100_000;
const CONTEXT_FALL_RATIO = 0.6;

export class ToWire {
  private readonly opts: ToWireOptions;
  /** Text already sent per streaming item (turn item id → text). */
  private readonly sentText = new Map<string, string>();
  /** The content-block index each open streaming item uses in this turn. */
  private readonly blockIndex = new Map<string, number>();
  private nextIndex = 0;
  /** Tool calls already opened (turn item id → call), so the result closes the same card. */
  private readonly toolCalls = new Map<string, ToolCall>();
  /** The tool call a native item started (native item id → call): an approval names it. */
  private readonly toolByNative = new Map<string, ToolCall>();
  /** Every file a native file change touches (native item id → paths, a move's source too). */
  private readonly changePathsByNative = new Map<string, string[]>();
  /** A file-change ask's full file list, by the card id the client sees (plan codex-her-yerde D4). */
  private readonly askChangePaths = new Map<string, readonly string[] | null>();
  private readonly closedItems = new Set<string>();
  /** The chat's own tool calls (never a sub-agent's steps) still open, by turn item id. */
  private readonly mainOpen = new Map<string, BackgroundEntry>();
  /** Work a finished turn left running (a Codex background terminal, a sub-agent Antigravity runs
   *  on): sent as Claude's `system:background_tasks_changed` roster, so the server holds the chat
   *  as working until it ends, exactly as it does for Claude (owner 2026-11-23: a child whose turn
   *  ended on "waiting" was reported done while its job still ran). */
  private readonly background = new Map<string, BackgroundEntry>();
  /** Approval / question cards open on the client, by T3 runtime request id. */
  private readonly openAsks = new Set<string>();
  /**
   * T3 runtime request ids run past 200 characters, which the chat server refuses as an answer's
   * id (agent-chat.ts `answer`). The client sees a short one (`t3r-<n>`); `t3RequestId` maps back.
   */
  private readonly wireIds = new Map<string, string>();
  private readonly t3Ids = new Map<string, string>();
  private nextAsk = 0;
  private wireIdFor(t3Id: string): string {
    let id = this.wireIds.get(t3Id);
    if (!id) {
      id = `t3r-${++this.nextAsk}`;
      this.wireIds.set(t3Id, id);
      this.t3Ids.set(id, t3Id);
    }
    return id;
  }
  /** The T3 runtime request id behind a card id the client answered (or the id itself). */
  t3RequestId(wireId: string): string {
    return this.t3Ids.get(wireId) ?? wireId;
  }
  /** Questions per request, so an AskUserQuestion answer maps back to T3 question ids. */
  readonly questionsByRequest = new Map<string, ReadonlyArray<{ id: string; question: string }>>();
  /**
   * Codex's async questions (`request_user_input_async`): the tool ends its turn right after
   * asking and takes the answer as the next message. The chat waits on them as it waits on
   * Claude's AskUserQuestion: the turn's `result` is held until every one is answered, so the
   * card, the chat's status and a Super child's queue item all stay open. T3 request ids.
   */
  private readonly asyncAsks = new Set<string>();
  /** The `result` held while {@link asyncAsks} wait. */
  private heldResult: WireFrame | null = null;
  /** The answers given so far to the held questions, as the words the tool gets next. */
  private readonly asyncAnswers: string[] = [];
  private turnOpen = false;
  private lastAssistantText = '';
  /** This turn's tokens, as T3 reported them last. */
  private turnUsage: { input: number; cached: number; output: number } | null = null;
  /** The model context in use, from `provider_thread.updated` (`contextUsage.usedTokens`). */
  contextTokens = 0;
  /** The window the running model reported (`contextUsage.maxTokens`). */
  private reportedWindow: number | null = null;
  /** The model the latest turn started on; null before the first. A pick made mid-turn is the next turn's. */
  private turnModel: string | null = null;
  /** The last usage reported with a window, and the model whose turn reported it. */
  private lastUsage: { used: number; max: number; model: string } | null = null;
  /** The running model's window: what its run reported, else what is known of the model, else null. */
  get contextWindow(): number | null {
    return this.reportedWindow ?? this.opts.windowOf?.(this.opts.model) ?? null;
  }
  /** The tool compacted since {@link takeCompacted} last asked: what we sent may be gone. */
  private compacted = false;
  /** The most context seen since the last compaction. */
  private peakTokens = 0;
  /** The native thread id (`system/init` `session_id`). */
  sessionId = '';
  /** The chat's own provider thread: a terminal for any other thread is a sub-agent's. */
  providerThreadId = '';
  /** Sub-agents by their turn item id, by the thread they run on, and by T3's node id. */
  private readonly subRuns = new Map<string, SubRun>();
  private readonly runByChild = new Map<string, SubRun>();
  /** A sub-agent's steps that came before its card (ACP sends the prompt first), by thread. */
  private readonly earlySteps = new Map<string, TurnItem[]>();
  /** Statuses a sub-agent reached: Antigravity ends one as `idle` once it ran. */
  private readonly ranSubs = new Set<string>();
  /** What `subagent.updated` said about a sub-agent before (or after) its turn item. */
  private readonly subNotes = new Map<string, { prompt: string; title: string | null; childThreadId: string | null; result: string | null; nativeTaskId: string | null }>();
  /** The card id → the sub-agent's T3 node id, so a Stop on the card finds the tool's own task. */
  private readonly nodeByTask = new Map<string, string>();
  private readonly compactionsSeen = new Set<string>();
  /** Plan cards open in this turn (`plan.updated`), closed at its end. */
  private readonly openPlans = new Set<string>();
  /** What this tool's `/` menu offers (slash.ts), on every `system/init`. */
  slashCommands: string[] = [];

  /** The tool's own id for the sub-agent behind a card, or null. */
  nativeTaskIdFor(taskId: string): string | null {
    const node = this.nodeByTask.get(taskId);
    return node ? this.subNotes.get(node)?.nativeTaskId ?? null : null;
  }
  private turnStartedAt = 0;

  constructor(opts: ToWireOptions) {
    this.opts = opts;
  }

  /** The `system/init` every turn opens with (the server counts turns and reads `session_id` from it). */
  init(extra: Record<string, unknown> = {}): WireFrame {
    return {
      type: 'system',
      subtype: 'init',
      session_id: this.sessionId,
      model: this.opts.model,
      cwd: this.opts.cwd,
      permissionMode: this.opts.permissionMode,
      tools: [],
      // Never an empty list the tool did not mean: the client takes a list as the whole menu.
      ...(this.slashCommands.length ? { slash_commands: this.slashCommands } : {}),
      dc_tool: this.opts.tool,
      ...extra,
    };
  }

  /** `running`: the tool says the turn itself runs on it, not that the next one will. */
  setModel(model: string, running = false): void {
    // Another model's window is not this one's.
    if (model !== this.opts.model) this.reportedWindow = null;
    if (running && this.turnModel !== null) this.turnModel = model;
    (this.opts as { model: string }).model = model;
  }

  setPermissionMode(mode: string): void {
    (this.opts as { permissionMode: string }).permissionMode = mode;
  }

  /**
   * Antigravity says nothing when it compacts by itself: its agent has no `/compact` and sends no
   * compaction update, so T3's event never fires there, and only its context falling tells. Real
   * turns only rose (26k to 824k over a thread), so a fall this deep is not noise, and a wrong call
   * costs one repeated snapshot. `used` is the size of the last model call.
   */
  private noteUsed(used: number): void {
    this.contextTokens = used;
    if (this.opts.tool !== 'antigravity') return;
    if (this.peakTokens >= CONTEXT_FALL_FLOOR && used < this.peakTokens * CONTEXT_FALL_RATIO) {
      this.compacted = true;
      this.peakTokens = used;
    } else if (used > this.peakTokens) this.peakTokens = used;
  }

  /** Codex sends it with every usage update; an ACP agent only when it knows its window. */
  private noteWindow(used: number | null | undefined, max: number | null | undefined): void {
    if (typeof max !== 'number' || max <= 0) return;
    // An ACP agent opens a turn by repeating the last usage it had: still the model's that reported it.
    if (this.lastUsage?.used !== (used ?? 0) || this.lastUsage.max !== max) {
      this.lastUsage = { used: used ?? 0, max, model: this.turnModel ?? this.opts.model };
    }
    // A turn begun before a model pick reports the old model's window, not the picked one's.
    if (this.lastUsage.model === this.opts.model) this.reportedWindow = max;
  }

  /** A fresh thread: nothing measured yet. */
  resetContext(): void {
    this.contextTokens = 0;
    this.peakTokens = 0;
  }

  /** Did the tool compact since the last ask? Asking clears it. */
  takeCompacted(): boolean {
    const was = this.compacted;
    this.compacted = false;
    return was;
  }

  /** A run starts on the model picked now, also when it goes on in a turn a question held open. */
  runStarts(): void {
    this.turnModel = this.opts.model;
  }

  /** A turn is starting: open it with `system/init` (once). */
  beginTurn(now: number = Date.now()): WireFrame[] {
    if (this.turnOpen) return [];
    this.turnOpen = true;
    this.turnModel = this.opts.model;
    this.turnStartedAt = now;
    // Calls a turn left open that never reached the roster (it was stopped or failed) are not this turn's.
    this.mainOpen.clear();
    this.nextIndex = 0;
    this.blockIndex.clear();
    this.lastAssistantText = '';
    return [this.init()];
  }

  /** Translate one T3 event. Returns the frames to print, in order. */
  translate(event: ProviderAdapterV2Event, now: number = Date.now()): WireFrame[] {
    switch (event.type) {
      case 'provider_thread.updated': {
        // A sub-agent's thread: its context is not the chat's.
        if (this.isChildThread(event.providerThread.appThreadId)) return [];
        const used = event.providerThread.contextUsage?.usedTokens;
        if (typeof used === 'number' && used > 0) this.noteUsed(used);
        this.noteWindow(used, event.providerThread.contextUsage?.maxTokens);
        const native = event.providerThread.nativeThreadRef?.nativeId;
        if (native && !this.sessionId) this.sessionId = native;
        return [];
      }
      case 'provider_turn.updated': {
        // A sub-agent's turn starting is a step of its card, not a turn of the chat.
        if (this.isChildThread(event.threadId)) return [];
        // Codex reports the context of its last request per turn (`last.totalTokens`); T3's
        // orchestrator copies it onto the thread's `contextUsage`, which we read above too.
        const opened = event.providerTurn.status === 'running' ? this.beginTurn(now) : [];
        const usage = event.providerTurn.tokenUsage;
        const used = usage?.usedTokens;
        if (typeof used === 'number' && used > 0) this.noteUsed(used);
        this.noteWindow(used, usage?.maxTokens);
        // What a headless run's cost estimate reads (run.ts). A chat never looks at it.
        if (usage && (usage.inputTokens !== undefined || usage.outputTokens !== undefined)) {
          this.turnUsage = { input: usage.inputTokens ?? 0, cached: usage.cachedInputTokens ?? 0, output: usage.outputTokens ?? 0 };
        }
        return opened;
      }
      case 'subagent.updated': {
        const t = event.subagent;
        const prior = this.subNotes.get(t.id);
        this.subNotes.set(t.id, {
          prompt: t.prompt || prior?.prompt || '',
          title: t.title ?? prior?.title ?? null,
          childThreadId: t.childThreadId ?? prior?.childThreadId ?? null,
          result: t.result ?? prior?.result ?? null,
          nativeTaskId: t.nativeTaskRef?.nativeId ?? prior?.nativeTaskId ?? null,
        });
        return [];
      }
      case 'turn_item.updated': {
        const item = event.turnItem;
        // A sub-agent's own step: under its card, and never a turn of the chat.
        if (this.isChildThread(item.threadId)) return this.childItem(item);
        if (item.type === 'compaction' && item.status === 'completed') this.compacted = true;
        if (item.type === 'compaction' && !this.compactionsSeen.has(item.id)) {
          this.compactionsSeen.add(item.id);
          this.opts.onCompacting?.();
        }
        // A sub-agent that ends after the chat's turn did (Antigravity's run on) closes its card
        // without opening a turn the server would wait on.
        if (item.type === 'subagent') return [...(this.subRuns.has(item.id) ? [] : this.beginTurn(now)), ...this.subagentItem(item)];
        return [...this.beginTurn(now), ...this.item(item)];
      }
      case 'runtime_request.updated': {
        const req = event.runtimeRequest;
        if (req.status !== 'pending' && this.openAsks.has(req.id)) {
          this.openAsks.delete(req.id);
          return [{ type: 'control_cancel_request', request_id: this.wireIdFor(req.id) }];
        }
        return [];
      }
      case 'plan.updated': {
        // The tool's own plan (Codex in Plan mode writes a `proposed_plan`): drawn as Claude's plan
        // card draws one, the plan as markdown (TABLO row 20). A to-do list arrives as its own item.
        const plan = event.plan;
        if (plan.kind !== 'proposed_plan' || !plan.markdown.trim() || this.isChildThread(plan.threadId)) return [];
        const toolUseId = `toolu_plan_${plan.id}`;
        this.openPlans.add(toolUseId);
        return [...this.beginTurn(now), {
          type: 'assistant',
          message: { id: `msg_plan_${plan.id}`, role: 'assistant', model: this.opts.model, content: [{ type: 'tool_use', id: toolUseId, name: 'ExitPlanMode', input: { plan: plan.markdown } }] },
          parent_tool_use_id: null,
          session_id: this.sessionId,
        }];
      }
      case 'turn.terminal':
        // A sub-agent's turn ending: its card closes on its own item, the chat's turn runs on.
        if (this.providerThreadId && event.providerThreadId !== this.providerThreadId) return [];
        return this.terminal(event, now);
      default:
        return [];
    }
  }

  /** Is this app thread a sub-agent's (not the chat's own)? */
  private isChildThread(threadId: string | null | undefined): boolean {
    return !!this.opts.threadId && !!threadId && threadId !== this.opts.threadId;
  }

  /** The sub-agent a step on `threadId` belongs to. A thread not seen yet is the newest open
   *  sub-agent's that has none: its turn item names the thread a moment after it starts. */
  private runFor(threadId: string): SubRun | null {
    const known = this.runByChild.get(threadId);
    if (known) return known;
    // A thread a sub-agent was announced on whose card is not drawn yet: its card claims it.
    if ([...this.subNotes.values()].some((n) => n.childThreadId === threadId)) return null;
    const open = [...this.subRuns.values()].filter((r) => !r.ended && !r.childThreadId);
    const run = open[open.length - 1] ?? null;
    if (run) {
      run.childThreadId = threadId;
      this.runByChild.set(threadId, run);
    }
    return run;
  }

  /** The card's live line: what it is doing now, and how many steps it took. */
  private progress(run: SubRun, p: { activity?: string; lastTool?: string; summary?: string }): WireFrame {
    return {
      type: 'system',
      subtype: 'task_progress',
      task_id: run.taskId,
      tool_use_id: run.toolUseId,
      ...(p.activity ? { description: p.activity } : {}),
      ...(p.lastTool ? { last_tool_name: p.lastTool } : {}),
      ...(p.summary ? { summary: p.summary } : {}),
      usage: { tool_uses: run.steps },
      session_id: this.sessionId,
    };
  }

  /** The Agent call and its `task_started`, as Claude's CLI sends them: the card's identity. */
  private announce(run: SubRun): WireFrame[] {
    const input = { description: run.description, prompt: run.prompt };
    this.toolCalls.set(run.itemId, { toolUseId: run.toolUseId, name: 'Agent', input });
    return [
      {
        type: 'assistant',
        message: { id: `msg_${run.itemId}`, role: 'assistant', model: this.opts.model, content: [{ type: 'tool_use', id: run.toolUseId, name: 'Agent', input }] },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      },
      {
        type: 'system',
        subtype: 'task_started',
        task_id: run.taskId,
        tool_use_id: run.toolUseId,
        description: run.description,
        ...(run.prompt ? { prompt: run.prompt } : {}),
        task_type: 'local_agent',
        session_id: this.sessionId,
      },
    ];
  }

  /** A sub-agent the chat's agent started: one card, filled in as the tool tells more. */
  private subagentItem(item: Extract<TurnItem, { type: 'subagent' }>): WireFrame[] {
    const note = this.subNotes.get(String(item.subagentId));
    const prompt = item.prompt || note?.prompt || '';
    const named = subagentName(item.title ?? note?.title);
    const out: WireFrame[] = [];
    let run = this.subRuns.get(item.id);
    if (!run) {
      run = {
        itemId: item.id,
        toolUseId: `toolu_${item.id}`,
        taskId: `t3-${createHash('sha256').update(item.id).digest('hex').slice(0, 20)}`,
        childThreadId: null,
        description: named,
        prompt,
        promptFromChild: false,
        steps: 0,
        ended: false,
      };
      this.subRuns.set(item.id, run);
      this.nodeByTask.set(run.taskId, String(item.subagentId));
      this.mainOpen.set(item.id, { task_id: run.taskId, task_type: 'local_agent', description: run.description });
      out.push(...this.announce(run));
      const call = this.toolCalls.get(item.id);
      if (call && item.nativeItemRef?.nativeId) this.toolByNative.set(item.nativeItemRef.nativeId, call);
    } else {
      const better = !run.promptFromChild && !!prompt && prompt !== run.prompt;
      const renamed = named !== 'Sub-agent' && named !== run.description;
      if (better) run.prompt = prompt;
      if (renamed) run.description = named;
      if ((better || renamed) && !run.ended) out.push(...this.announce(run));
    }
    const child = item.childThreadId ?? note?.childThreadId ?? null;
    if (child && run.childThreadId !== child) {
      run.childThreadId = child;
      this.runByChild.set(child, run);
    }
    // Its steps that came first, now under its card.
    if (child && this.earlySteps.has(child)) {
      const held = this.earlySteps.get(child)!;
      this.earlySteps.delete(child);
      for (const step of held) out.push(...this.childItem(step));
    }
    if (item.status === 'running') this.ranSubs.add(item.id);
    // Antigravity leaves a sub-agent that finished `idle` (it could be woken again): it ran, so it ended.
    const terminal = TERMINAL_ITEM.has(item.status) || (item.status === 'idle' && this.ranSubs.has(item.id));
    if (item.progress && !terminal && !run.ended) out.push(this.progress(run, { activity: item.progress }));
    if (terminal && !run.ended) {
      run.ended = true;
      this.closedItems.add(item.id);
      const result = item.result ?? note?.result ?? item.progress ?? '';
      const status = item.status === 'completed' || item.status === 'idle' ? 'completed' : item.status === 'failed' ? 'failed' : 'stopped';
      const summary = result.trim().split('\n')[0]?.slice(0, 200) ?? '';
      out.push({
        type: 'system',
        subtype: 'task_notification',
        task_id: run.taskId,
        tool_use_id: run.toolUseId,
        status,
        ...(summary ? { summary } : {}),
        usage: { tool_uses: run.steps },
        session_id: this.sessionId,
      });
      out.push({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: run.toolUseId, content: [{ type: 'text', text: result }], is_error: item.status === 'failed' }] },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      });
      out.push(...this.closedMain(item.id));
    }
    return out;
  }

  /**
   * A sub-agent's own step. Its words and tool calls go to the card's drill-in (`onSidechain`),
   * and the card hears what it is doing now; none of it reaches the chat, where a sub-agent's
   * text would read as the main agent's. A card it asks the owner still goes to the owner.
   */
  private childItem(item: TurnItem): WireFrame[] {
    if (item.type === 'approval_request') return this.approval(item);
    if (item.type === 'user_input_request') return this.question(item);
    const run = this.runFor(String(item.threadId));
    if (!run) {
      // Before its card: kept (bounded) until the card names this thread.
      const held = this.earlySteps.get(String(item.threadId)) ?? [];
      if (held.length < 50) held.push(item);
      this.earlySteps.set(String(item.threadId), held);
      return [];
    }
    const side = (frame: WireFrame): void => { this.opts.onSidechain?.(run.taskId, frame); };
    if (item.type === 'user_message') {
      const text = item.text ?? '';
      if (run.promptFromChild || !text.trim()) return [];
      run.prompt = text;
      run.promptFromChild = true;
      side({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: run.toolUseId });
      return run.ended ? [] : this.announce(run);
    }
    if (item.type === 'assistant_message' || item.type === 'reasoning') {
      if ((item.streaming && !TERMINAL_ITEM.has(item.status)) || this.closedItems.has(item.id)) return [];
      this.closedItems.add(item.id);
      const text = item.text ?? '';
      if (!text.trim()) return [];
      const thinking = item.type === 'reasoning';
      side({
        type: 'assistant',
        message: { id: `msg_${item.id}`, role: 'assistant', model: this.opts.model, content: [thinking ? { type: 'thinking', thinking: text, signature: '' } : { type: 'text', text }] },
        parent_tool_use_id: run.toolUseId,
      });
      if (thinking || run.ended) return [];
      return [this.progress(run, { summary: text.trim().split('\n')[0]!.slice(0, 200) })];
    }
    // A sub-agent of the sub-agent: its steps are this card's too.
    if (item.type === 'subagent' && item.childThreadId && !this.runByChild.has(item.childThreadId)) this.runByChild.set(item.childThreadId, run);
    const call = toolCallFor(item);
    if (!call) return [];
    this.noteChangePaths(item);
    const out: WireFrame[] = [];
    let open = this.toolCalls.get(item.id);
    if (!open) {
      open = { toolUseId: `toolu_${item.id}`, ...call };
      this.toolCalls.set(item.id, open);
      if (item.nativeItemRef?.nativeId) this.toolByNative.set(item.nativeItemRef.nativeId, open);
      run.steps += 1;
      side({
        type: 'assistant',
        message: { id: `msg_${item.id}`, role: 'assistant', model: this.opts.model, content: [{ type: 'tool_use', id: open.toolUseId, name: open.name, input: open.input }] },
        parent_tool_use_id: run.toolUseId,
      });
      if (!run.ended) out.push(this.progress(run, { activity: stepLabel(open), lastTool: open.name }));
    }
    if (TERMINAL_ITEM.has(item.status) && !this.closedItems.has(item.id)) {
      this.closedItems.add(item.id);
      const { text, isError } = toolResultText(item);
      side({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: open.toolUseId, content: [{ type: 'text', text }], is_error: isError }] },
        parent_tool_use_id: run.toolUseId,
      });
    }
    return out;
  }

  private item(item: TurnItem): WireFrame[] {
    if (item.type === 'assistant_message' || item.type === 'reasoning') return this.streamingText(item);
    if (item.type === 'todo_list') return this.todo(item);
    if (item.type === 'approval_request') return this.approval(item);
    if (item.type === 'user_input_request') return this.question(item);
    const call = toolCallFor(item);
    if (!call) return [];
    this.noteChangePaths(item);
    const out: WireFrame[] = [];
    let open = this.toolCalls.get(item.id);
    if (!open) {
      open = { toolUseId: `toolu_${item.id}`, ...call };
      this.toolCalls.set(item.id, open);
      if (item.nativeItemRef?.nativeId) this.toolByNative.set(item.nativeItemRef.nativeId, open);
      if (!TERMINAL_ITEM.has(item.status)) this.mainOpen.set(item.id, backgroundEntry(item, call, open.toolUseId));
      out.push({
        type: 'assistant',
        message: { id: `msg_${item.id}`, role: 'assistant', model: this.opts.model, content: [{ type: 'tool_use', id: open.toolUseId, name: open.name, input: open.input }] },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      });
    }
    if (TERMINAL_ITEM.has(item.status) && !this.closedItems.has(item.id)) {
      this.closedItems.add(item.id);
      const { text, isError } = toolResultText(item);
      out.push({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: open.toolUseId, content: [{ type: 'text', text }], is_error: isError }] },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      });
      out.push(...this.closedMain(item.id, isError ? 'failed' : 'completed'));
    }
    return out;
  }

  /** A main-thread call ended: off the open list, and off the roster when a past turn left it
   *  running (the roster shrinks: the server owes the turn its notification opens). */
  private closedMain(itemId: string, status?: 'completed' | 'failed'): WireFrame[] {
    this.mainOpen.delete(itemId);
    const entry = this.background.get(itemId);
    if (!entry) return [];
    this.background.delete(itemId);
    // A shell's end, as the CLI reports one (a sub-agent's card already sent its own).
    const note: WireFrame[] = status && entry.task_type !== 'local_agent'
      ? [{ type: 'system', subtype: 'task_notification', task_id: entry.task_id, status, summary: entry.description.split('\n')[0]!.slice(0, 200), session_id: this.sessionId }]
      : [];
    return [...note, this.rosterFrame()];
  }

  /** The roster as Claude's CLI sends it (`system:background_tasks_changed`); empty is a value. */
  private rosterFrame(): WireFrame {
    return { type: 'system', subtype: 'background_tasks_changed', tasks: [...this.background.values()], session_id: this.sessionId };
  }

  /** What still runs in the background (the roster), for tests and the bridge. */
  get backgroundCount(): number {
    return this.background.size;
  }

  private streamingText(item: Extract<TurnItem, { type: 'assistant_message' | 'reasoning' }>): WireFrame[] {
    const thinking = item.type === 'reasoning';
    const full = item.text ?? '';
    const sent = this.sentText.get(item.id) ?? '';
    const out: WireFrame[] = [];
    if (this.closedItems.has(item.id)) return out;
    let index = this.blockIndex.get(item.id);
    if (index === undefined && (full.length > 0 || !item.streaming)) {
      index = this.nextIndex++;
      this.blockIndex.set(item.id, index);
      out.push({
        type: 'stream_event',
        event: { type: 'content_block_start', index, content_block: thinking ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' } },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      });
    }
    // Cumulative text: send only what is new. A rewrite (text no longer extends what was sent)
    // cannot be expressed as a delta; the final `assistant` frame below carries the truth.
    if (index !== undefined && full.length > sent.length && full.startsWith(sent)) {
      const delta = full.slice(sent.length);
      this.sentText.set(item.id, full);
      out.push({
        type: 'stream_event',
        event: { type: 'content_block_delta', index, delta: thinking ? { type: 'thinking_delta', thinking: delta } : { type: 'text_delta', text: delta } },
        parent_tool_use_id: null,
        session_id: this.sessionId,
      });
    }
    if (!item.streaming || TERMINAL_ITEM.has(item.status)) {
      this.closedItems.add(item.id);
      if (index !== undefined) {
        out.push({ type: 'stream_event', event: { type: 'content_block_stop', index }, parent_tool_use_id: null, session_id: this.sessionId });
      }
      if (full.length > 0) {
        if (!thinking) this.lastAssistantText = full;
        out.push({
          type: 'assistant',
          message: {
            id: `msg_${item.id}`,
            role: 'assistant',
            model: this.opts.model,
            content: [thinking ? { type: 'thinking', thinking: full, signature: '' } : { type: 'text', text: full }],
            // The context the model is holding, so the server's Eco measurement and the ring read it
            // the same way they read Claude's (`contextTokensFromUsage`).
            usage: { input_tokens: this.contextTokens, output_tokens: 0 },
          },
          // The window that context sits in; null = nobody knows (the ring then shows no percent).
          dc_context_window: this.contextWindow,
          parent_tool_use_id: null,
          session_id: this.sessionId,
        });
      }
    }
    return out;
  }

  private todo(item: Extract<TurnItem, { type: 'todo_list' }>): WireFrame[] {
    const todos = item.steps.map((s) => ({
      content: s.text,
      activeForm: s.text,
      status: s.status === 'completed' ? 'completed' : s.status === 'running' ? 'in_progress' : 'pending',
    }));
    const toolUseId = `toolu_${item.id}_${item.updatedAt ? String(item.updatedAt.epochMilliseconds) : '0'}`;
    return [{
      type: 'assistant',
      message: { id: `msg_${item.id}`, role: 'assistant', model: this.opts.model, content: [{ type: 'tool_use', id: toolUseId, name: 'TodoWrite', input: { todos } }] },
      parent_tool_use_id: null,
      session_id: this.sessionId,
    }];
  }

  private approval(item: Extract<TurnItem, { type: 'approval_request' }>): WireFrame[] {
    if (item.status !== 'waiting' && item.status !== 'pending') return [];
    if (this.openAsks.has(item.requestId)) return [];
    this.openAsks.add(item.requestId);
    const native = item.nativeItemRef?.nativeId;
    const call = native ? this.toolByNative.get(native) : undefined;
    const fallback = item.requestKind === 'file-change'
      // Codex words a file-change prompt as "<add|update|delete> <path>".
      ? { name: 'Edit', input: { file_path: (item.prompt ?? '').replace(/^(add|update|delete|move)\s+/i, '') } }
      : item.requestKind === 'command'
        ? { name: 'Bash', input: { command: item.prompt ?? '' } }
        : { name: item.appName ? `mcp__${item.appName}` : 'Permission', input: { request: item.prompt ?? item.requestKind } };
    const name = call?.name ?? fallback.name;
    const input = call?.input ?? fallback.input;
    if (item.requestKind === 'file-change') this.askChangePaths.set(this.wireIdFor(item.requestId), native ? this.changePathsByNative.get(native) ?? null : null);
    return [{
      type: 'control_request',
      request_id: this.wireIdFor(item.requestId),
      request: {
        subtype: 'can_use_tool',
        tool_name: name,
        input,
        ...(call ? { tool_use_id: call.toolUseId } : {}),
        ...(item.reason || item.prompt ? { description: item.reason ?? item.prompt } : {}),
      },
    }];
  }

  /** A native file change's every path (its moves' sources too), kept for the ask that may follow. */
  private noteChangePaths(item: TurnItem): void {
    if (item.type !== 'file_change' || !item.nativeItemRef?.nativeId) return;
    const paths = (item.changes ?? []).flatMap((c) => [c.path, ...(c.oldPath ? [c.oldPath] : [])]);
    if (!paths.includes(item.fileName)) paths.unshift(item.fileName);
    this.changePathsByNative.set(item.nativeItemRef.nativeId, paths);
  }

  /**
   * Every file a file-change ask (by its card id) would write, or null when the change it belongs
   * to was never seen: a patch is admitted only when each of its files is (plan codex-her-yerde D4).
   */
  changePathsOf(wireId: string): readonly string[] | null {
    return this.askChangePaths.get(wireId) ?? null;
  }

  private question(item: Extract<TurnItem, { type: 'user_input_request' }>): WireFrame[] {
    if (item.status !== 'waiting' && item.status !== 'pending') return [];
    if (this.openAsks.has(item.requestId)) return [];
    this.openAsks.add(item.requestId);
    if (item.responseMode === 'message') this.asyncAsks.add(item.requestId);
    // Lines above the question (a Plan child's summary, plan-question.ts) are its description:
    // the card's title stays the question. The answer comes back keyed by that shorter text.
    // Two questions the split would make the same text keep their whole text (answers key by it).
    const cut = item.questions.map((q) => ({ q, ...splitQuestionLead(q.question) }));
    const split = new Set(cut.map((c) => c.question)).size === cut.length ? cut : item.questions.map((q) => ({ q, question: q.question, description: undefined }));
    this.questionsByRequest.set(item.requestId, split.map(({ q, question }) => ({ id: q.id, question })));
    return [{
      type: 'control_request',
      request_id: this.wireIdFor(item.requestId),
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        requires_user_interaction: true,
        input: {
          questions: split.map(({ q, question, description }) => ({
            question,
            ...(description ? { description } : {}),
            header: q.header.slice(0, 12),
            multiSelect: q.multiSelect ?? false,
            // T3 fills a missing description with the label (Codex's async options are bare labels): no echo.
            // A preview (a Plan drawing the owner approves) rides through: dropping it asked him
            // to approve a screen he never saw. Codex's own question tool has none to send.
            options: q.options.map((o) => ({
              label: o.label,
              ...(o.description && o.description !== o.label ? { description: o.description } : {}),
              ...(typeof o.preview === 'string' && o.preview ? { preview: o.preview } : {}),
            })),
          })),
        },
      },
    }];
  }

  private terminal(event: Extract<ProviderAdapterV2Event, { type: 'turn.terminal' }>, now: number): WireFrame[] {
    const out: WireFrame[] = [];
    // A plan card is done when its turn is: the owner reads it and picks the next mode.
    for (const id of this.openPlans) {
      out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Plan written. Switch to Develop to build it.' }], is_error: false }] }, parent_tool_use_id: null, session_id: this.sessionId });
    }
    this.openPlans.clear();
    const ok = event.status === 'completed';
    // An async question outlives the turn that asked it, but only a turn that finished.
    const holding = ok && this.asyncAsks.size > 0;
    // Cards still open when the turn ends can no longer be answered.
    for (const id of this.openAsks) {
      if (holding && this.asyncAsks.has(id)) continue;
      out.push({ type: 'control_cancel_request', request_id: this.wireIdFor(id) });
    }
    this.openAsks.clear();
    if (holding) for (const id of this.asyncAsks) this.openAsks.add(id);
    else { this.asyncAsks.clear(); this.asyncAnswers.length = 0; }
    const failure = event.status === 'failed' ? event.failure : null;
    // A usage-limit refusal (T3 `failure.class === 'usage_limit'`): the server's switch reads it
    // like Claude's refusal frame, with the reset T3 knows (plan r5 §4d "Limit detection").
    const agy = this.opts.tool === 'antigravity';
    const kind = agy ? antigravityFailureKind(failure?.message ?? '') : null;
    const quota = ok && agy ? antigravityQuotaReply(this.lastAssistantText, now) : null;
    // No server capacity for the model (D5): a reply that IS the sentence, or a failure naming it.
    // Never a success, never a limit: the stdio bridge marks the model for 15 minutes (C5).
    const capacity = agy
      ? (ok ? geminiCapacityReply(this.lastAssistantText, this.opts.model) : kind === 'capacity' ? { model: GEMINI_CAPACITY_RE.exec(failure?.message ?? '')?.[1] || this.opts.model } : null)
      : null;
    // Codex's own refusal sentence counts too, and names the reset when T3 had no snapshot of it.
    const codexText = this.opts.tool === 'codex' && failure ? failure.message ?? '' : '';
    const limited = failure?.class === 'usage_limit' || kind === 'limit' || !!quota || isCodexLimitText(codexText);
    const snapshotReset = failure?.class === 'usage_limit' && failure.resetAt ? Date.parse(failure.resetAt) : NaN;
    const limitResetMs = Number.isFinite(snapshotReset) ? snapshotReset : quota?.resetsAtMs ?? codexLimitResetMs(codexText, now) ?? NaN;
    // A Gemini refusal reply is a turn that did no work: never ok (criterion 5).
    const refusedReply = ok && (!!quota || !!capacity);
    const result: WireFrame = {
      type: 'result',
      subtype: ok && !refusedReply ? 'success' : 'error_during_execution',
      is_error: !ok || refusedReply,
      result: ok ? this.lastAssistantText : failure?.message ?? (event.status === 'interrupted' ? 'Interrupted' : event.status),
      ...(event.status === 'interrupted' || event.status === 'cancelled' ? { terminal_reason: 'aborted' } : {}),
      num_turns: 1,
      duration_ms: this.turnStartedAt ? now - this.turnStartedAt : 0,
      total_cost_usd: 0,
      usage: { input_tokens: this.contextTokens, output_tokens: 0 },
      dc_context_window: this.contextWindow,
      session_id: this.sessionId,
      dc_tool: this.opts.tool,
      ...(this.turnUsage ? { dc_turn_usage: this.turnUsage } : {}),
      ...(limited ? { dc_limit: { resetsAtMs: Number.isFinite(limitResetMs) ? limitResetMs : null } } : {}),
      ...(capacity ? { dc_capacity: { model: capacity.model } } : {}),
      ...(kind === 'signed-out' ? { dc_signed_out: true } : {}),
      // The turn failed on the provider's side (not a Stop, not a refusal reply): the one frame
      // an OpenRouter chat puts in its own words (D10); every bridge line passes through as written.
      ...(!ok && event.status !== 'interrupted' && event.status !== 'cancelled' ? { dc_turn_failed: true } : {}),
    };
    if (holding) {
      // The turn stays open on the wire until the owner answers: no `result` yet.
      this.heldResult = result;
      return out;
    }
    this.heldResult = null;
    // A finished turn's calls still open run on past it (a Codex background terminal ends later
    // and its end opens a new turn; Antigravity runs a sub-agent on): that is the roster, sent
    // before the result as Claude's CLI does. A stopped or failed turn's calls are cut with it.
    if (ok && this.mainOpen.size) {
      for (const [id, entry] of this.mainOpen) this.background.set(id, entry);
      out.push(this.rosterFrame());
    }
    this.mainOpen.clear();
    out.push(result);
    this.turnOpen = false;
    return out;
  }

  /** Is the chat waiting on an async question (a finished turn whose `result` is held)? */
  get holding(): boolean {
    return this.heldResult !== null;
  }

  /** Is this card (the client's id) an async question? */
  isAsyncAsk(wireId: string): boolean {
    return this.asyncAsks.has(this.t3RequestId(wireId));
  }

  /**
   * The owner answered (or closed) an async question card. Once every held question is settled:
   * the words to send the tool as the next message, or, with no answer at all, the held `result`
   * that ends the turn on the wire.
   */
  settleAsyncAsk(wireId: string, response: { behavior?: string; updatedInput?: unknown; message?: string }): { send: string | null; frames: WireFrame[] } {
    const t3Id = this.t3RequestId(wireId);
    if (!this.asyncAsks.delete(t3Id)) return { send: null, frames: [] };
    this.openAsks.delete(t3Id);
    // A plain dismissal reaches us as the server's default deny ("Denied"): no words for the tool.
    const said = response.message?.trim();
    const words = response.behavior === 'allow'
      ? asyncAnswerText(this.questionsByRequest.get(t3Id) ?? [], response.updatedInput)
      : (said && said !== 'Denied' ? `I did not pick an option. ${said}` : '');
    if (words) this.asyncAnswers.push(words);
    if (this.asyncAsks.size) return { send: null, frames: [] };
    const send = this.asyncAnswers.splice(0).join('\n\n');
    if (send) return { send, frames: [] };
    return { send: null, frames: this.endHeld() };
  }

  /**
   * A new run starts while the questions wait (the owner wrote instead of picking, a compaction):
   * their cards close and the held `result` goes; the turn stays open for the run that continues it.
   */
  dropAsyncAsks(): WireFrame[] {
    const out: WireFrame[] = [];
    for (const id of this.asyncAsks) {
      this.openAsks.delete(id);
      out.push({ type: 'control_cancel_request', request_id: this.wireIdFor(id) });
    }
    this.asyncAsks.clear();
    this.asyncAnswers.length = 0;
    this.heldResult = null;
    return out;
  }

  /** End a held turn without an answer (Stop, or every card closed): its cards close, its `result` goes. */
  endHeld(): WireFrame[] {
    const result = this.heldResult;
    const out = this.dropAsyncAsks();
    if (!result) return out;
    // The model may have been picked while the question waited.
    out.push({ ...result, dc_context_window: this.contextWindow });
    this.turnOpen = false;
    return out;
  }

  /** Is a turn open (between its `system/init` and its `result`)? */
  get busy(): boolean {
    return this.turnOpen;
  }

  /** Map an AskUserQuestion answer (`{answers: {questionText: label}}`) back to T3's question ids. */
  answersFor(requestId: string, updatedInput: unknown): Record<string, string> {
    const qs = this.questionsByRequest.get(this.t3RequestId(requestId)) ?? [];
    const given = isRecord(updatedInput) && isRecord(updatedInput.answers) ? updatedInput.answers : {};
    const out: Record<string, string> = {};
    for (const q of qs) {
      const a = given[q.question];
      if (typeof a === 'string' && a.length) out[q.id] = a;
    }
    return out;
  }
}

/**
 * The owner's pick on an async question, as the message the tool reads next: each question with
 * its answer, and his note when he typed one (`annotations[question].notes`).
 */
export function asyncAnswerText(questions: ReadonlyArray<{ id: string; question: string }>, updatedInput: unknown): string {
  const given = isRecord(updatedInput) && isRecord(updatedInput.answers) ? updatedInput.answers : {};
  const notes = isRecord(updatedInput) && isRecord(updatedInput.annotations) ? updatedInput.annotations : {};
  const lines: string[] = [];
  for (const q of questions) {
    const a = given[q.question];
    if (typeof a !== 'string' || !a.trim()) continue;
    const note = isRecord(notes[q.question]) && typeof (notes[q.question] as Record<string, unknown>).notes === 'string'
      ? String((notes[q.question] as Record<string, unknown>).notes).trim() : '';
    lines.push(`${q.question}\nMy answer: ${a.trim()}${note ? `\nMy note: ${note}` : ''}`);
  }
  return lines.join('\n\n');
}
