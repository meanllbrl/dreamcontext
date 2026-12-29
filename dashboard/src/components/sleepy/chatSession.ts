import { chatModelSource } from '../../lib/agentSettings';
import { ApiClient } from '../../api/client';
import { SpeechQueue, type SpokenChunk, type StopReason } from '../../lib/voice/speechQueue';
import { turnTrace } from '../../lib/voice/turnTrace';
import { registerUnsentSource } from '../../lib/unsentText';
import { readAloudEnabled } from '../../lib/voice/readAloud';
import { stopAnyReply } from '../../lib/voice/replyPlayer';
import { lendContext as lendCueContext } from '../../lib/voice/cuePlayer';
import { splitNotchCue, stripNotchCue, presentationOf, type NotchCue } from '../../lib/notchCue';
import { splitReplyMark, type ReplySection } from '../../lib/replyMark';
import { contextLimitFor, contextReading, type ContextUsage } from '../../lib/agentComposer';
import { isDefaultTool } from '../../lib/runtimeTools';
import { DEFAULT_CHAT_MODE, type ChatMode } from '../../lib/chatModes';
import { chatAgentFor, isStageChat } from '../../lib/chatAgentBinding';
import { appChatParam } from '../../lib/chatAppBinding';
import { chatToolFor, chatToolParam, type ChatTool } from '../../lib/chatToolBinding';
import { raiseAskAttention } from '../../lib/attention';
import {
  parseChatLine, BROWSER_FRAME_PREFIX, buildQuestionAnswer, isUrgentChatEvent, settledToolUseIds, parseTelegramClaim, TG_REF_SHAPE, TG_SENTINEL_CHAR,
  type ChatEvent, type QuestionSpec, type ClientControl, type HandoffProgress, type FallbackWire,
} from '../../lib/chatProtocol';
import { isHubVerb, planHubAnswer, runHtmlSnapshot, runHubHandover, runHubRenderCard } from '../../lib/hubCommands';
import { applyCardsFrame } from '../../lib/cardRecords';
import { postToSession } from './chat/postToSession';
import type { TermStatus } from './agentSession';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import { softFocus } from '../../lib/softFocus';
import { APP_PING, APP_PONG, MAC_CLOSE_HANDED_OVER, MAC_CLOSE_MODE_ENDED, MAC_CLOSE_SIGNED_OUT, PAGE_PARAM, REATTACH_EVICT, REATTACH_PASSIVE, SAID, SAY_AGAIN } from '../handsfree/macContract';
import { watchLink } from './chat/linkWatch';
import { agentRunRunning, runStatusFrom, startSubAgentRun, bashCommandFor, type SubAgentRun } from './chat/chatEntities';
import * as queue from './chat/chatQueue';
import { claimParked, releaseParked, saveParked } from './chat/parkedQueueStore';
import { typedOwnFor } from './chat/composerScratch';
import { typedAnswerFor } from './chat/typedAnswer';
import { dropBrowserLive, isBrowserTool, pushBrowserAction, pushBrowserFrame, pushBrowserPointer } from './chat/browserLiveStore';
import { applyChatPanel, noteChatPanelReattach } from './chat/chatPanelStore';
import { clearPanelBrowser, panelLiveKey, setPanelBrowser } from './super/panelBrowserStore';
import { createNotifyCoalescer } from './chat/notifyCoalescer';
import { leanMcpParam, superEventText } from './super/superHandover';
import { createChildAlarmGate } from './super/childAlarm';
import { turnAnswersOwner } from './super/superUnread';
import { readSuperDigest, type SuperDigestWire, type SuperId } from '../../lib/superTypes';
import { dropSettledSurveyDrafts } from './chat/surveyDrafts';
import { recordPhoneEvent } from '../../lib/phoneConnLog';
import { isDesktop as isDesktopShell, openExternalUrl } from '../../lib/desktop';
import type { McpConnectState, McpLiveServer } from '../../lib/mcpWire';
import { clearRefused } from './chat/mcpRows';
import { keepChatTranscript, keepSuperTranscript, readKeptChatTranscript, readKeptSuperTranscript, onTranscriptKept } from './super/superKept';
import { phoneKeepPending } from '../../lib/phoneKeep';

/** The chat's own live MCP status (task mcp-management): the server's last `mcp_status`. */
export interface McpChatStatus { servers: McpLiveServer[]; at: number }
/** A sign-in in flight per server name, as the server reports it. */
export type McpChatAuth = Record<string, { state: McpConnectState; host?: string }>;

/**
 * The imperative engine behind a Chat session (beta) — the headless stream-json peer of
 * {@link createSession} (agentSession.ts). Where a terminal session bridges a WebSocket to
 * node-pty/xterm (raw bytes, no structure), a chat session bridges a WebSocket to a
 * headless `claude -p --output-format stream-json` process (typed NDJSON events, see
 * `lib/chatProtocol.ts` for the frame vocabulary) and reduces them into a
 * {@link ConversationModel} the chat UI renders from.
 *
 * Framework-free by design, mirroring agentSession.ts: this is a different cognitive layer
 * from the React orchestration in AgentSurface/ChatPane. Like a terminal session, a chat
 * session owns a DETACHED `container` — AgentSurface (wave 3) portals `<ChatPane>` into it
 * the same way it homes a terminal's xterm container, so the session survives becoming
 * minimized, moving between panes, and the overlay collapsing/expanding.
 *
 * ── Two notification channels ──────────────────────────────────────────────────────
 * `subscribe(cb)` fires on every APPLIED event (drives ChatPane's own re-render — including
 * a single streamed token) so the transcript feels live. The constructor's `notify`
 * parameter (`bumpStatus` in AgentSurface) fires only on a COARSE transition — busy, asking,
 * status, or attention flipping — exactly mirroring agentSession.ts's `markActivity`/
 * `onSettle` split, so per-token deltas never thrash the surface-level re-render (tabs, dock
 * chips, roster). Frames that translate to `{kind:'ignored'}` (hook chatter, status pings,
 * rate-limit events) touch neither channel — nothing changed, so nothing fires.
 *
 * ── Reducer notes ──────────────────────────────────────────────────────────────────
 * `content_block_start` for a `tool_use` block typically carries an EMPTY/partial `input`
 * (the real arguments stream via `input_json_delta`, which chatProtocol.ts deliberately
 * drops as noise — the chat UI doesn't need token-by-token JSON). The AUTHORITATIVE source
 * for a tool call's name+input is the `assistant` frame's full-message echo
 * (`assistant-tool-use`), which always carries the complete input. So a tool card opened by
 * `block-start` is a placeholder (status running, name possibly blank) that
 * `assistant-tool-use` upgrades in place — never a second card. `openBlocksByIndex` is keyed
 * by the raw stream index and is scoped to the CURRENT assistant message only: indices
 * restart at 0 for every new message (Claude Code emits `message_start`…`message_stop` per
 * turn-of-generation, and a tool round-trip can produce several messages within one logical
 * turn). Delta/stop events for an index we never saw start (a message boundary we didn't
 * observe) are dropped rather than throwing — same defensive posture as chatProtocol.ts.
 */

// ─── Conversation model ─────────────────────────────────────────────────────────────

export interface ChatUserItem {
  kind: 'user';
  id: string;
  text: string;
  ts: number;
  /** The message's transcript uuid (`~/.claude/projects/<slug>/<uuid>.jsonl` entry) — the
   *  rewind anchor. Present on history-seeded items immediately; backfilled onto live-sent
   *  items from the transcript after each turn (the protocol never echoes them back). */
  uuid?: string;
  /** Written INTO a turn that was already running (see {@link ChatSession.steer}) rather than
   *  starting one. Worth marking, because this is the one item whose position in the
   *  transcript runs ahead of the truth: it appears the moment it goes on the wire, while the
   *  CLI only folds it in at the next tool boundary, so the tool calls rendered just below it
   *  were decided before it was read. */
  steered?: true;
  /** A turn the Super Agent's inbox injected (`super_event`), drawn as a small event chip. The
   *  server wrote the real text into the process; this item stands for it live, so it never
   *  matches a transcript row and the uuid backfill skips it. */
  superEvent?: string;
  /** Pictures the Super Agent opened on the Mac's stage, as a phone mirror sees them (it has no
   *  stage): drawn as a strip, never a bubble. Live only, like `superEvent`; `text` is empty.
   *  NOT a message anyone sent: Retry never resends it, rewind never anchors on it, and its
   *  arrival never counts as the owner moving on or as a send to scroll to. `snapshot`: what the
   *  stage held as the phone joined, not a new open. */
  stageMedia?: Array<{ ref: string; title?: string }>;
  stageSnapshot?: true;
  /** A dictated message sent with its take (plan pwa-liquid-glass C5): the phone finds the take's
   *  audio by this ref. Live sends only; a history-seeded item has none (the replay drops it). */
  voiceTake?: { ref: string };
  /** A Telegram turn (W3, plan C1/E1): its ref, from the history item, the live `owner_echo` or
   *  a resubmitted text's leading sentinel pair. Every ref resolver reads `it.ref ?? msgRef(text)`,
   *  so the Super's `re:<ref>` answer links under this message. `text` never holds the sentinel. */
  ref?: string;
  source?: 'telegram';
  /** Typed on the Super Agent's other surface (`owner_echo`), not sent from this pane: drawn like
   *  any of his messages, but no send here, so it never moves this pane's view (scroll rule 1). */
  echo?: true;
  /** Sent by the queue's own drain (`maybeFlushQueue`), minutes after his press: the press moved
   *  the Super view (ChatPane `onQueued`), so this arrival never moves it again (scroll rule 1). */
  queued?: true;
  /** His own send that waited on the wire as his bubble (`outbox`): the press moved the view, so this
   *  arrival keeps a reader who scrolled away since where he is (ChatPane). */
  waited?: true;
  /** An opening prompt the server submitted for this chat (`prompt_echo`: sleep, a delegate run,
   *  brain-resolve): drawn as his message so the run shows what it was asked, but no send of his,
   *  so it never stops the view at its answer (ChatPane `lastOwnItem`). */
  serverPrompt?: true;
}
export interface ChatTextItem {
  kind: 'text'; id: string; index: number; text: string; done: boolean; ts: number;
  /** In a Super view: the owner messages this block answers, by reference (its
   *  `<!-- re:<ref> -->` head, which `text` never holds). Absent: no mark. */
  replyTo?: string[];
  /** In a Super view: where each line-start mark's section starts in `text`, with the refs it
   *  named (`splitReplyMark`'s sections). Absent: no section. */
  replySections?: ReplySection[];
  /** Closed by the turn's end (`result`, exit, error) rather than its own block-stop: the
   *  stream was cut. Its late full echo replaces it in place. */
  cut?: true;
}
/** One Assistant text block as the notch should show it (`ChatSession.onPresent`). A block with
 *  no cue is an answer: `present`, not staying. */
export interface NotchPresentation { itemId: string; kind: NotchCue['kind']; stay: boolean; text: string }
export interface ChatThinkingItem {
  kind: 'thinking'; id: string; index: number; text: string; done: boolean; ts: number;
  /** Closed by the turn's end, not its own block-stop (see `ChatTextItem.cut`). */
  cut?: true;
}
/** A tool call THIS conversation's agent made. There is deliberately no `parentToolUseId`
 *  field: a sub-agent's tool calls never become items at all (the reducer drops every frame
 *  carrying one), so the transcript is main-agent-only by construction. The field used to
 *  exist here and was never populated — `parent_tool_use_id` lives on the FRAME, not the
 *  content block the parser was reading — which made the leak look handled while every
 *  sub-agent Read/Bash rendered as if the main agent had run it. */
export interface ChatToolItem {
  kind: 'tool';
  id: string;
  toolUseId: string;
  name: string;
  input: unknown;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  endedAt?: number;
  result?: unknown;
  /** An Agent call whose sub-agent drove this chat's browser: its card hosts the live view. */
  browses?: boolean;
}
/** One ordered item in the transcript: a user message, an assistant text/thinking block
 *  (streamed in place as deltas arrive), or a tool call card (opened by block-start/
 *  assistant-tool-use, closed by tool-result). Rendered top-to-bottom by ChatPane. */
/** A compaction: the line above which the model now reads only a summary. `running` while
 *  the CLI writes it (minutes, on a big window), then the token drop and the summary itself,
 *  which a person never sees otherwise: the CLI hands it to the model as a hidden message. */
export interface ChatCompactItem {
  kind: 'compact';
  id: string;
  status: 'running' | 'done' | 'error';
  ts: number;
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  /** The summary body, preamble and resume instructions cut (`compactSummaryBody`). */
  summary?: string;
}
export type ChatItem = ChatUserItem | ChatTextItem | ChatThinkingItem | ChatToolItem | ChatCompactItem;

/**
 * The part of a compaction summary worth reading: Claude Code wraps it in a preamble ("This
 * session is being continued… Summary:") and a tail of instructions to the model ("If you need
 * specific details… Continue the conversation…"). Both cut; a text in another shape is
 * returned trimmed, whole, rather than guessed at.
 */
export function compactSummaryBody(raw: string): string {
  let body = raw;
  const head = body.match(/^This session is being continued[^\n]*\n+(?:Summary:\s*\n)?/);
  if (head) body = body.slice(head[0].length);
  const tail = body.search(/\n(?:If you need specific details from before compaction|Please continue the conversation|Continue the conversation from where it left off)/);
  if (tail >= 0) body = body.slice(0, tail);
  return body.trim();
}

export interface PendingPermission {
  kind: 'permission';
  requestId: string;
  toolName: string;
  displayName?: string;
  input: unknown;
  description?: string;
  suggestions?: unknown[];
  toolUseId?: string;
  /** The CLI's own reason for asking (`decision_reason`) and its kind (`decision_reason_type`). */
  decisionReason?: string;
  decisionReasonType?: string;
  /** The CLI refuses an "always allow" for this request (`suppress_always_allow_rule`). */
  suppressAlwaysAllow?: boolean;
}
export interface PendingQuestion {
  kind: 'question';
  requestId: string;
  toolName: string;
  questions: QuestionSpec[];
  /** The one-line context the card leads with ("what we were doing"). */
  title?: string;
  /** `metadata.source` — `"swipe"` draws the card as a swipe deck. */
  source?: string;
  /** A Super `ask`'s body: what the answer is about (a draft a yes sends), drawn in the card. */
  body?: string;
  /** The request verbatim, echoed back on answer (see `buildQuestionAnswer`). */
  input?: unknown;
}
/** ExitPlanMode's approval gate — the plan Claude wants to act on, awaiting an allow (leave
 *  plan mode and build it) or a deny (keep planning). `input` is the original request payload,
 *  echoed back verbatim on allow exactly as a permission answer does. */
export interface PendingPlan {
  kind: 'plan';
  requestId: string;
  toolName: string;
  plan: string;
  planFilePath?: string;
  input: unknown;
}
/** A permission prompt, an AskUserQuestion card or a plan approval awaiting the user's answer,
 *  keyed by the control channel's `requestId`. `session.asking` is true whenever this array is
 *  non-empty. */
export type PendingItem = PendingPermission | PendingQuestion | PendingPlan;

/** One message the user DELIBERATELY held back (the composer's ⌥⏎, once its ⇡ disc) rather than handing to the
 *  running turn — kept client-side and sent, in order, as each turn settles. Note this is no
 *  longer where ⏎-while-busy lands: that steers into the turn in flight, and the queue is for
 *  the other intent, "not this turn, the next one". Re-exported from chatQueue.ts (which owns
 *  the rules, testably) so consumers have one import for the model. */
export type QueuedMessage = queue.QueuedMessage;

/** Runs one relayed Assistant UI verb. `null` = delegated to a vault window. */
export type AssistantCommandHandler = (cmd: { id: string; verb: string; args: Record<string, unknown> }) =>
  Promise<{ ok: true; result?: unknown } | { ok: false; error: string } | null>;

/** Runs one window-control verb this chat's own agent issued (`dreamcontext window …`). */
/** The window's verdict on a park request: refuse with why, or yes plus the step that closes
 *  the process and turns the tab dormant, run right after the answer is on the wire. */
export type ParkVerdict =
  | { ok: true; commit: () => void }
  | { ok: false; error: 'busy' | 'asking' | 'background' | 'queued' | 'focused' | 'refused' };
/** `focusGraceMs`: how recently looked-at or typed-in counts as the owner's, as the server
 *  applies it (2 min; a verify run shortens it), capped at 2 min here. */
export type ParkHandler = (req: { reason: string; focusGraceMs: number; end?: boolean; force?: boolean; overShells?: boolean }) => ParkVerdict;
export const PARK_FOCUS_GRACE_MS = 2 * 60_000;
/** The grace a park frame asks for, never longer than {@link PARK_FOCUS_GRACE_MS}. */
export function parkGraceOf(asked: unknown): number {
  return typeof asked === 'number' && Number.isFinite(asked) && asked >= 0 ? Math.min(asked, PARK_FOCUS_GRACE_MS) : PARK_FOCUS_GRACE_MS;
}
/** The window sends `focus` at most this often per chat (the server's grace is 2 min). */
export const FOCUS_FRAME_THROTTLE_MS = 30_000;

/** `superId`: the super a Super verb is for, set only when its frame names a member's
 *  (`m:<slug>`); absent = main, and main's command is exactly `{ verb, args }` as before. */
export type WindowCommandHandler = (cmd: { verb: string; args: Record<string, unknown>; superId?: SuperId }) =>
  Promise<{ ok: true; result?: unknown } | { ok: false; error: string }>;

/** Runs one Super Agent verb only the window can run (`delegate`, `answer`) — sent down the
 *  SUPER chat's own socket as `super_command`, answered with `super_command_result`. */
export type SuperCommandHandler = WindowCommandHandler;

/** What the server pushes about the Super Agent down its own socket: the whole state after
 *  every store write, and the kind of each turn its inbox opens. Never conversation state. */
/** Owner texts that were SPOKEN when an account switch held them, keyed by the pane's
 *  conversation: the restarted session (a new closure) sends them with `voice: true`. */
const spokenCarry = new Map<string, Set<string>>();

export type SuperSignal =
  | { kind: 'state'; state: Record<string, unknown> }
  /** A remote screen's stage (`super_stage`, the server's allowlisted view). */
  | { kind: 'stage'; state: Record<string, unknown> }
  | { kind: 'event'; eventKind: string; child: string }
  | { kind: 'cue'; verb: string; ids: string[] };

export interface ChatResultInfo {
  success: boolean;
  text?: string;
  costUsd?: number;
  usage?: Record<string, unknown>;
  numTurns?: number;
  permissionDenials?: unknown[];
}

/** The full reduced state of one chat conversation — what {@link ChatSession.getModel}
 *  returns and what ChatPane renders from. Immutable: every reducer step produces a NEW
 *  object (new top-level fields, new `items`/`pending` array references where changed) so a
 *  consumer holding a stale reference never sees it mutate out from under it. */
/**
 * WHICH notice this is — the identity a dismissal is remembered by.
 *
 * "The same message" is not the same rendered sentence: the destination's percentages tick
 * between turns, and a card that came back because 79% became 80% would be the same nuisance
 * the reader just closed. What makes two notices the same is what the reader was told: this
 * outcome, moving from this account to that one. Change either account, or the reason, and it
 * is genuinely new and shows again.
 */
export function accountSwitchKey(move: {
  switched: boolean;
  reason: string;
  accountId: string;
  fromAccountId?: string;
}): string {
  return [move.switched ? 'moved' : 'stayed', move.reason, move.fromAccountId || '', move.accountId].join('|');
}

export interface ConversationModel {
  items: ChatItem[];
  /** Items replayed from the on-disk transcript when this session RESUMED an existing
   *  conversation (`--resume` never re-emits past frames, so without this a resumed chat
   *  opens blank). Kept SEPARATE from `items` so the async fetch can land at any time
   *  without shifting the positions `openBlocksByIndex`/`toolCardPos` recorded for live
   *  items. Rendered above `items` behind an "earlier conversation" divider. */
  history: ChatItem[];
  /** True while a resumed session's transcript replay is still on its way (absent once it has
   *  landed, empty or not, and on a fresh session). Live frames can arrive before it: whatever
   *  must judge the whole transcript (the Super pane's first landing) waits for this to clear. */
  historyPending?: boolean;
  /** What is drawn is the copy this window (on the phone: this phone) kept, and the server's
   *  read of it failed: the pane says so in one short line while the read is tried again. */
  historyKept?: boolean;
  /** Nothing is on screen from the past and the server has not given it: its reads failed, or one
   *  has been out past {@link HISTORY_OVERDUE_MS}. Asked again on its own; {@link ChatSession.retryHistory}
   *  asks at once. A late answer still lands. */
  historyFailed?: boolean;
  /** The history has an earlier conversation still to load: one this pane took over by a context
   *  handoff (super-gecmis-kayip). For the owner the pane is ONE conversation, so its pages land at
   *  the head of `history` as he reads up ({@link ChatSession.loadOlderHistory}), never behind a
   *  divider. */
  historyMore?: true;
  /** An earlier conversation's page is on its way. */
  historyOlderLoading?: true;
  /** The first row of each conversation joined into `history` after the oldest: where a handoff
   *  opened a new one. Drawn as nothing; an event turn of the one before ends there. */
  historyBreaks?: string[];
  pending: PendingItem[];
  /** Messages submitted while a turn was in flight, oldest first — drained one per turn by
   *  `maybeFlushQueue`. Editable and removable until they go out (see {@link ChatSession.enqueue}).
   *  Lives on the MODEL, not in the composer, so it survives minimize/restore and a re-home
   *  exactly as the draft does, and so the flush can happen where the busy edge is observed. */
  queued: QueuedMessage[];
  /** The auto-drain is suspended: the user pressed Stop, and firing the next queued message
   *  the instant that interrupt lands would read as "Stop didn't stop". The rows stay put and
   *  the strip offers Send now / Clear — nothing is sent behind the user's back, and nothing
   *  they typed is thrown away. Cleared by any deliberate send or an explicit resume. */
  queuePaused?: boolean;
  lastResult?: ChatResultInfo;
  /** Set by a `_meta/error` relay frame (e.g. the child failed to spawn), a failed model switch
   *  or a failed rewind. Not cleared by later output: the card stays where it happened
   *  (`lastErrorAt`) and the turns after it flow in below, which is what retires it. */
  lastError?: string;
  /** `items.length` when `lastError` was set — where its card sits in the transcript. */
  lastErrorAt?: number;
  /** What the server's fresh-session branch guard did to the working tree, when it did
   *  something or refused to (src/lib/session-start-branch.ts). Held on the conversation rather
   *  than appended as an item because it is a property of how this session STARTED, not a turn
   *  in it — and because a `git checkout` the user did not ask for is not something to let
   *  scroll away. Dismissable: `dismissBranchNotice` clears it. `at` is `items.length` on
   *  arrival — 0 on a fresh session — so the card heads the session it describes and the
   *  turns flow in below it rather than under it. */
  branchNotice?: { tone: 'info' | 'warn'; message: string; at?: number };
  /** The context handoff this pane is going through (or just went through), drawn live as a
   *  staged card. `dismissed` survives a replay of the SAME run (same `id`), so a reattach
   *  does not reopen a receipt the reader closed. `at` is where it happened: `items.length`
   *  when the run's first frame landed, kept across its later stages, so the card stays in
   *  the transcript at that point and the resumed session's turns flow in BELOW it. */
  handoff?: HandoffProgress & { dismissed?: boolean; at?: number };
  /** This pane's context-handoff toggle, as the SERVER has it on disk. Arrives on connect
   *  (the augmented init) and again after every toggle, so the switch is always showing
   *  server truth rather than an optimistic click — unlike `effort`, this one IS queryable,
   *  because it lives in a file the server owns. Absent until the first frame lands. */
  contextHandoff?: { enabled: boolean; nudgeAt: number; hardAt: number; remindEvery: number; chosen?: boolean };
  /** Composer draft text — `sendText` appends to it (skill-chip / file-path inserts); the
   *  composer itself owns clearing it on submit by calling `send()` then setting it back to
   *  '' is the CALLER's job (see `send`'s own draft-clear below) — ChatPane reads this to
   *  seed/restore the textarea when a session is minimized then reopened. */
  draft: string;
  /** Bumped whenever the SESSION (not the composer) replaces `draft` wholesale — today only
   *  a successful rewind, which prefills the rewound message for re-editing. The composer's
   *  textarea state is local (see ChatPane's composer note); it watches this epoch to know
   *  when to adopt `draft` instead of its own text. */
  draftEpoch: number;
  /** Why `draftEpoch` last moved: `'rewind'` when the draft is a sent message read back (the
   *  composer turns its headers into chips once, then {@link ChatSession.clearDraftEpochReason}),
   *  anything else an external append (`sendText`: a file drop, a respawn's carried draft) whose
   *  tokens are matched as they stand. Absent: external. */
  draftEpochReason?: 'rewind' | 'external';
  capabilities: string[];
  model?: string;
  permissionMode?: string;
  /** Every user-invocable slash command THIS session offers (no leading slash), as reported
   *  by `system:init` — built-ins, the project's own `.claude/commands/`, and plugin/skill
   *  commands. Feeds the composer's `/` autocomplete. Empty until the handshake lands. */
  slashCommands?: string[];
  /** How full the context window is, reduced from every assistant frame's `message.usage`
   *  (see chatProtocol's {@link TurnUsage}). The server's `/agent/session-stats` cannot
   *  supply this for a LIVE chat — Claude Code ≥2.1.x flushes the transcript only on
   *  exit/rotation — so the stream is the only source, and this is what the composer's
   *  meter reads. Undefined until the first turn reports usage. */
  context?: ContextUsage;
  /** Sub-agent runs reduced from the `task-started`/`task-progress`/`task-updated`/
   *  `task-notification` ChatEvents (contract C7, state 9) — the ONLY channel that carries a
   *  sub-agent's NARRATIVE: its own text/thinking is never streamed to the parent
   *  (spike-verified). Its TOOL CALLS are streamed to the parent, stamped with a top-level
   *  `parent_tool_use_id`, and are dropped rather than rendered — a run is represented here
   *  by one row whose live `activity` says what it is doing, with the step-by-step behind the
   *  drill-in. Rendered by `SubAgentCard`; the spawning tool's own `ChatToolItem` is
   *  suppressed by the UI via `subAgentToolUseIds` (chatEntities.ts), keyed by `toolUseId` —
   *  not by tool name, since the CLI streams the tool as `Agent` (aliased with `Task`). */
  subAgents: SubAgentRun[];
  /** When the CURRENT turn went in flight (`Date.now()` at the `busy` false→true edge, or
   *  at construction for a server-submitted prompt), cleared when it settles. `busy` alone
   *  says a turn is running; this says for how long — what the working indicator's elapsed
   *  readout reads while the transcript has nothing to show yet (the CLI can take seconds
   *  to spawn + run SessionStart hooks before its first frame). */
  turnStartedAt?: number;
  /** Set by the `meta-exit` relay frame (the child process actually exited) — distinct
   *  from a network drop (`ws.onclose`/`onerror`, which never populate this), so the UI
   *  can show a "Session ended" + Resume banner only for a real process exit. */
  exited?: { code: number | null };
  /** The CLI reported it has no usable credentials, so the turn never reached the API
   *  (chatProtocol's `auth-required`). Carries the CLI's own notice text. Never cleared in
   *  place: signing in happens in ANOTHER session (the interactive TUI — chat cannot run the
   *  OAuth flow), and the recovery path is respawning this conversation, which builds a fresh
   *  model. See ChatPane's SignInBanner. */
  authRequired?: { text: string };
  /**
   * The machine signed into a DIFFERENT Claude account while this conversation was open
   * (chatProtocol's `auth-changed`, pushed by the server's account watcher).
   *
   * The process behind this chat read its credentials at startup, so it is still running as
   * the previous account — every turn from here on is billed to and rate-limited by an
   * account the user believes they left. The cure is a respawn on the SAME conversation id
   * (`AgentSurface.resumeChatSession`), which is why this is recorded on the model rather
   * than acted on here: the reducer knows a restart is due, the surface owns the restarting,
   * and the wait for a turn boundary happens between the two.
   *
   * Sticky by design. It is set once and never cleared: the only thing that clears it is the
   * restart, which replaces this model entirely.
   */
  authChanged?: { identity: string; restart: boolean; loggedIn: boolean | null };
  /**
   * A DELIBERATE account move we decided on — recorded here so the surface can SHOW it. The
   * billed account never changes silently, so this is the record that gets drawn.
   *
   * Distinct from `authChanged` beside it: that one is "the machine's account changed under
   * us", detected by a fingerprint over `~/.claude.json`, which a sandbox-to-sandbox switch
   * never touches. `AgentSurface.armAccountSwitch` is the half that restarts.
   */
  accountSwitch?: {
    switched: boolean;
    reason: 'limit_near' | 'limit_hit' | 'limit_known' | 'needs_relogin' | 'all_exhausted' | 'come_home'
      | 'stayed_put' | 'switch_stalled' | 'auto_switch_disabled' | 'resumed_at_reset' | 'all_near';
    accountId: string;
    fromAccountId?: string;
    email?: string;
    organizationName?: string;
    sessionPercent?: number;
    /** The destination's WEEKLY window. Dropping it here made the banner's "name both
     *  windows" behaviour unreachable: `chatProtocol` parsed it, the reducer discarded it,
     *  and `tsc` stayed quiet because narrowing an optional field is not a type error. */
    weeklyPercent?: number;
    earliestResetAt?: number;
    /** The winner is signed in but publishes no usage numbers — the banner says so. */
    unmeasured?: boolean;
    rejected?: Array<{ id: string; why: string; until?: number }>;
    pendingText?: string;
    /** Every held owner message, oldest first — see the protocol event. */
    pendingTexts?: string[];
    /** The SERVER's answer to "is a turn really running?" — see the frame's own note. The
     *  restart gate reads this instead of `session.busy`, which is set optimistically. */
    turnInFlight?: boolean;
    /** CLOSED BY THE READER. The notice is kept in the model — the restart gate reads this
     *  same field and a dismissal must never cancel a switch or strand the held turn — but
     *  the banner is not drawn. */
    dismissed?: boolean;
    /** Where the move happened: `items.length` when this notice (by `accountSwitchKey`)
     *  first arrived. A re-announcement of the same notice keeps it, so the card stays where
     *  the switch happened and scrolls away with the turns before it. */
    at?: number;
  };
  /**
   * The notice the reader has already closed, as an identity rather than a flag.
   *
   * Owner, 2026-09-14: "kapata basıyorum … aynı mesaj aynı kartta aynı şekilde gözükmeye
   * devam ediyor … kapattığım zaman gitsin ve aynı mesaj olduğu sürece hesap değişmediği
   * sürece bir daha gelmesin". A switch is announced once but ARRIVES more than once — the
   * restart carries the notice onto the session it creates, and the server re-announces a
   * standing refusal on later turns — so clearing the field could only ever hide it until the
   * next copy landed. What is remembered is WHICH notice was closed, so the same one stays
   * closed and a genuinely different one (another account, another reason) still shows.
   */
  accountSwitchDismissed?: string;
  /**
   * Each time a turn moved to another model (no capacity) or another account (a limit), or the
   * move stopped (plan gemini-esitlik C5, D6), with where it happened (`items.length` when its
   * frame arrived). Drawn as one grey line in place, never a card: the answer under it is the news.
   */
  fallbacks?: Array<{ at: number; frame: FallbackWire }>;
  /**
   * The account this process REALLY runs on, as the server spawned it. A session that asked
   * for none (`accountId === ''`) does not necessarily get the preferred one: the default
   * skips an account the cache already shows as full. Read this, not `accountId`, to SHOW the
   * account; `accountId` stays what was asked for, so a respawn re-decides the default.
   */
  activeAccountId?: string;
}

// ─── Public session API (contract C4) ──────────────────────────────────────────────

export interface ChatSession {
  id: string;
  bypass: boolean;
  kind: 'chat';
  /** The Claude conversation UUID — mirrors agentSession.ts's Session.claudeId: set at
   *  construction, never re-derived from the server's `init` frame (which may differ only
   *  when a fresh-pin fallback occurred, exactly like the terminal). */
  claudeId: string;
  container: HTMLDivElement;
  status: TermStatus;
  /** The link has been down for LINK_LOST_MS (chat/linkWatch.ts) of time ON SCREEN: the one fact every
   *  "Reconnecting…" is drawn from. A drop or a return that heals before that is never said. */
  linkLost?: boolean;
  /** This chat is a Super Agent child of a handed-over project and this screen only WATCHES it
   *  (the server closed this socket 4403, or joined it as a watch-only mirror): no composer and
   *  no "Buraya al", which would only reopen into another 4403. Cleared by an ordinary reattach
   *  (after the take-back). */
  handedOver: boolean;
  /** Phone only: this chat is (or stops being) the one on the phone's screen. The server skips
   *  the push for a chat the phone shows right now, so it is told on every change, on every
   *  (re)attach and when the page itself hides or shows. A no-op off the phone. */
  setOnScreen: (onScreen: boolean) => void;
  /** True once the `system:init` handshake has been observed (distinct from the terminal's
   *  DOM-mount meaning of `opened` — chat has no DOM-open step; the portal mount IS "open"). */
  opened: boolean;
  busy: boolean;
  asking: boolean;
  attention: boolean;
  /** Agents this conversation started (sub-agents, headless teammates) are still running. Read
   *  from the model at every read, so it cannot outlive the runs; only teammates (a poll the pane
   *  owns) arrive through {@link ChatSession.setAgentsWorking}. */
  readonly agentsWorking: boolean;
  /** Agents of THIS live process that run on after its turn: a sub-agent or a headless
   *  teammate (`agentsWorking`), false once the process exited. A restart in place (a mode
   *  change, an account move) waits for them as it waits for the turn: the new process does not
   *  inherit them, the old one is ended with them inside (field 2026-12-02: `super update --mode
   *  develop` restarted two children at their turn's end, their background builders and
   *  reviewers died, both read done, then gone). A plain background shell does NOT hold a
   *  restart (owner 2026-12-03): a dev server runs for hours and would lock it for good. */
  readonly agentWork: boolean;
  /** Not on screen: garaged, or its pane's overlay folded (AgentSurface's placement pass sets it).
   *  Turning it OFF fires the subscribers once, so a pane that held its renders while hidden
   *  (chat/hiddenRenderGate.ts) catches up before it paints. */
  minimized: boolean;
  /** The owner sees it right now (ownerSees.ts): nothing it does is news. */
  seen: boolean;
  /** An app's conversation, in whichever pane: its text draws no remote media. */
  appChat?: boolean;
  capabilities: string[];
  model: string;
  effort: string;
  /**
   * Which Claude ACCOUNT this process is running on, '' when the default was used.
   *
   * `readonly` for the same reason `mode` is, and it is worth being explicit about because the
   * account picker LOOKS like the model picker: an account is `CLAUDE_CONFIG_DIR`, read ONCE
   * at spawn, and there is no `set_account` control request. `setModel` beside it is a LIVE,
   * in-process request; copying its shape here would produce either a silent no-op or a
   * respawn hidden under a control that promises not to restart. Changing the account means
   * respawning the conversation (`AgentSurface.changeChatAccount`), which produces a NEW
   * session object rather than mutating this one.
   */
  readonly accountId: string;
  /** The composer's own chip and draft bucket, for a host whose conversation id is not the
   *  right key (a whiteboard agent card: a dragged board element lands in the card's bucket
   *  before any conversation exists). Absent = the conversation id. */
  scratchId?: string;
  /**
   * How this conversation's agent is BRIEFED to work — the per-mode system-prompt append the
   * server writes at spawn (`src/server/chat-modes.ts`).
   *
   * `readonly`, unlike `bypass` beside it, and the difference is the point: a permission mode
   * can be switched on a LIVE process (`set_permission_mode`, see `setPermissionMode` below),
   * so this object's copy has to be kept in lockstep with the CLI's. A mode cannot — a system
   * prompt is fixed when the process starts. Changing one therefore means respawning the
   * conversation under the new brief (`AgentSurface.changeChatMode`), which produces a NEW
   * session object rather than mutating this one. Making the field readonly is what stops a
   * future "just set it and re-render" from silently claiming a brief the process never got.
   */
  readonly mode: ChatMode;
  /** The automation agent this conversation speaks as (the composer's agent picker), or `''`
   *  for plain Claude. Read at spawn from `chatAgentFor(claudeId)`, so it follows the
   *  conversation through every respawn; readonly for the reason `mode` is. */
  readonly agent: string;
  /** The tool this conversation runs on: `''` = Claude, `codex` = Codex through the T3 bridge.
   *  Read at spawn from `chatToolFor(claudeId)`; readonly for the reason `mode` is. */
  readonly tool: ChatTool;
  /** This pane shows the Super Agent's conversation although its mode is not `super`: the
   *  hands-free phone's mirror (AgentSurface `openSuperOnPhone`). Client-only, never sent. */
  readonly superMirror: boolean;
  /** The settings the conversation really runs on, told to a tab that joined its running process
   *  before the phone's roster (which holds them) was read. The process is not touched: what this
   *  object says, and what a reconnect or a respawn of it asks for, stop being the defaults. */
  adoptLaunch: (launch: { bypass: boolean; mode?: ChatMode; agent?: string; model?: string; effort?: string; account?: string }) => void;
  ensureOpen: () => void;
  fitAndResize: () => void;
  applyZoom: (zoom: number) => void;
  /** Append text to the composer draft WITHOUT submitting (skill trigger / dropped file
   *  path) — mirrors agentSession.ts's terminal `sendText`, but there is no PTY to write
   *  into: this appends to `ConversationModel.draft` and bumps `draftEpoch` so the
   *  composer's textarea adopts the appended value (see {@link ChatSession.syncDraft}). */
  sendText: (data: string) => void;
  /** Mirror the composer's CURRENT textarea content into `ConversationModel.draft` on
   *  every keystroke. Free typing is composer-local state; without this mirror, an
   *  external `sendText` (file drop, page-level skill insert) would append to a STALE
   *  model draft and the epoch adoption would clobber what the user had typed. */
  syncDraft: (text: string) => void;
  /** The composer read a rewound draft back as chips: the next adoption is external again, so a
   *  remount never converts it twice. Mirror only, no epoch bump. */
  clearDraftEpochReason: () => void;
  /** Take down the fresh-session branch notice ({@link ConversationModel.branchNotice}).
   *  Dismissable because it reports a one-time event: once read, it is history. */
  dismissBranchNotice: () => void;
  /** Take down the handoff card once it has finished. */
  dismissHandoff: () => void;
  /** The conversations this one took over by handoffs, back to the one holding `since` (epoch
   *  ms), as chat items, oldest first; never this one's own. An agenda line's filter reads them
   *  when its messages predate this conversation (ajanda-baglar). With `before` (the oldest time
   *  the pane holds), this conversation's own words said before it come first. Words only; empty
   *  when there are none, null when the read failed (so it is asked again). */
  loadEarlier?: (since: number, before?: number) => Promise<ChatItem[] | null>;
  /** Load the next earlier conversation of this pane's handoff chain to the head of the history
   *  ({@link ConversationModel.historyMore}). One page in flight at a time; a no-op when none is
   *  left. */
  loadOlderHistory?: () => void;
  /** Ask for the past again now ({@link ConversationModel.historyFailed}'s Retry). */
  retryHistory?: () => void;
  /** Take down the account-switch notice. Dismissable for the same reason the branch notice
   *  is: it reports a one-time event, and once read it is history. */
  dismissAccountSwitch: () => void;
  /**
   * Seed the account-switch notice on a session that did NOT receive the frame itself.
   *
   * Load-bearing, not a convenience: the switch frame arrives on the OLD session, which is
   * then disposed and replaced. Without carrying the notice across, the very restart that
   * proves the feature works would ALSO erase the only thing that tells the user their billed
   * account moved — and "the billed account never changes silently" is a constraint of this
   * feature. Same reasoning as `carryDraftInto` in AgentSurface.
   */
  noteAccountSwitch: (
    move: NonNullable<ConversationModel['accountSwitch']>,
    /** The dismissal carried from the session this one replaces. */
    dismissed?: string,
  ) => void;
  /** Focus the composer's input element, if `setFocusTarget` has registered one (a no-op
   *  before the pane mounts, or after it unmounts — same as focusing a not-yet-open
   *  terminal). See {@link ChatSession.setFocusTarget} for why this is a ref-registration
   *  rather than a DOM CustomEvent on `container`. */
  focus: () => void;
  /** `respawn`: this conversation is restarted in place (an account, mode or Resume change): the
   *  server ends it here even while another screen has it open, instead of handing it over. */
  dispose: (opts?: { respawn?: boolean }) => void;
  /** Fires on EVERY applied event (including a single streamed token) — drives ChatPane's
   *  live re-render. Returns an unsubscribe function. */
  subscribe: (cb: () => void) => () => void;
  /** The current reduced conversation state (a fresh object per mutating event — see
   *  {@link ConversationModel}'s header note). */
  getModel: () => ConversationModel;
  /** This chat's MCP servers as its OWN process reports them (null until the first reading). */
  mcp: McpChatStatus | null;
  /** Sign-ins in flight, by server name. */
  mcpAuth: McpChatAuth;
  /** Bumped on every MCP change, so a component can skip the per-token notifications. */
  mcpVersion: number;
  /** A tab name the server derived from the owner's first message (`_meta/tab_title`), or null.
   *  The surface applies it only to a tab still carrying its default name. */
  offeredTitle: string | null;
  /** Sign a server in through this chat's own CLI (`mcp_authenticate`): the browser opens at the
   *  CLI's https URL, the row turns green when the CLI says so. Desktop window only. */
  mcpConnect: (name: string) => void;
  /** Restart a failed server (`mcp_reconnect`) — never a sign-in. */
  mcpReconnect: (name: string) => void;
  /** Ask the process for a fresh reading. */
  mcpRefresh: () => void;
  /** Submit a user message: sends the `user` control frame and appends it to the
   *  transcript optimistically (the protocol never echoes the user's own text back). False =
   *  the frame was not written (the socket is not open). */
  send: (text: string) => boolean;
  /**
   * Hand a message to the turn ALREADY in flight — the composer's ⏎ while `busy`. The CLI
   * folds it in at its next tool boundary (measured on 2.1.220: same turn, one `result`), so
   * a correction lands in seconds instead of waiting out a long turn.
   *
   * Returns FALSE when this is not such a moment — a card is open, the process is gone, the
   * socket is shut — and the caller is expected to {@link enqueue} instead rather than let
   * the text evaporate.
   */
  steer: (text: string) => boolean;
  /** Whether {@link steer} would land right now, for callers that must decide BEFORE they
   *  have text to send (labelling ⏎, enabling a row's "Send now"). */
  canSteer: () => boolean;
  /** Park a message for the NEXT turn — the composer's ⌥⏎ (once its ⇡ button), deliberately distinct from
   *  ⏎ now that ⏎ steers. Appends to `conv.queued`; `maybeFlushQueue` sends it when the
   *  in-flight turn settles. Whitespace-only text is ignored, exactly as `send` ignores it.
   *
   *  `steerWhenPossible` marks a row that is here only because {@link steer} refused — it
   *  still wants the first opening rather than the end of the turn, and `maybeFlushQueue`
   *  gives it one as soon as there is one. Callers falling back from a refused steer should
   *  always pass it; ⌥⏎ never does. */
  enqueue: (text: string, opts?: { steerWhenPossible?: boolean; resubmit?: boolean; outbox?: boolean }) => void;
  /** Hold the queue as Stop does (a no-op when it is empty). For a respawn carrying over the
   *  rows of a session whose queue the user had paused: the rows come along, the pause too. */
  pauseQueue: () => void;
  /** Send ONE queued row this instant — the row's "Send now". Steers when a turn is running,
   *  sends when none is; leaves the rest of the queue's order and pause untouched. */
  sendQueuedNow: (id: string) => void;
  /** Rewrite a queued message in place. Empty/whitespace text REMOVES the row — "select all,
   *  delete, save" is how anyone expects to drop a message they no longer want, and a queue
   *  holding an empty entry would send a frame the CLI rejects. */
  editQueued: (id: string, text: string) => void;
  /** Drop one queued message (its ✕), or every queued message when `id` is omitted. */
  removeQueued: (id?: string) => void;
  /** Resume a queue paused by `interrupt()` and drain it if the session is idle — the strip's
   *  "Send now". A no-op while a turn is still running (the pause is lifted, and the normal
   *  turn-settled drain takes it from there). */
  flushQueue: () => void;
  /** The dreamcontext Assistant's notch makes THIS session its relay surface: the handler runs
   *  every UI verb the server sends down the socket and its answer goes back up it. `null`
   *  withdraws it. A handler that resolves `null` has DELEGATED the command (a vault window
   *  will post the result to the server itself), so nothing is sent back from here. Only
   *  meaningful on the `__assistant__` session; the server ignores the frames elsewhere. */
  setCommandHandler: (fn: AssistantCommandHandler | null) => void;
  /**
   * The owner's words that the HOST answers itself, before the agent ever sees them: `fn` gets
   * every message `send`, `steer` and `enqueue` are handed and returns true when it took it (the
   * notch's "allow" / "deny" for a waiting permission, Notch.tsx). A taken message is not sent,
   * not drawn and not queued. `null` withdraws it.
   */
  setOwnerWordsHook: (fn: ((text: string) => boolean) | null) => void;
  /** The surface that draws this chat runs the window verbs its agent sends
   *  (`dreamcontext window …`). Without one, every verb answers `no_window`. */
  setWindowHandler: (fn: WindowCommandHandler | null) => void;
  /** The surface that draws this chat decides a park request (src/server/chat-park.ts).
   *  Without one every request is refused. */
  setParkHandler: (fn: ParkHandler | null) => void;
  /** Tell the server the owner is looking at or typing in this chat (throttled to one frame
   *  per {@link FOCUS_FRAME_THROTTLE_MS}). */
  markFocus: () => void;
  /** Something a park would lose: a turn, a card waiting, agents this conversation started,
   *  a background shell, or queued messages not sent yet. */
  /** `overShells`: a running background shell does not count (a park under critical memory). */
  hasLiveWork: (overShells?: boolean) => boolean;
  /** What a park refusal names while {@link hasLiveWork}. */
  liveWorkError: () => 'asking' | 'busy' | 'background' | 'queued';
  /** The Super Agent's window-side verbs (`delegate`, `answer`). Only the super chat gets one;
   *  without it every `super_command` answers `no_window`. */
  setSuperHandler: (fn: SuperCommandHandler | null) => void;
  /** Follow the `super_state` / `super_event` pushes on this socket. Returns the unsubscribe. */
  onSuper: (fn: (signal: SuperSignal) => void) => () => void;
  /** The Super Agent's agenda as the Mac last told this phone mirror (a `super_digest` frame);
   *  null before the first one, and always on any session that is not a `superMirror`. */
  readonly superDigest: SuperDigestWire | null;
  /** Follow {@link superDigest}: fires at once with the current value, then on every new one.
   *  Returns the unsubscribe. */
  onSuperDigest: (fn: (digest: SuperDigestWire | null) => void) => () => void;
  /**
   * A child of a handed-over Super Agent (D16): its question raises NO alarm — no chime, no
   * banner, no Dock bounce, no attention badge — because the Super Agent's queue decides what
   * reaches the owner, and raises the one alarm itself. Set from every `super_state`; `null`
   * while the project's record is not read yet, which holds an ask's alarm (super/childAlarm.ts).
   */
  superChild: boolean;
  setSuperChild: (on: boolean | null) => void;
  /** Called with the composer's text on every keystroke (`syncDraft`). The Super Agent's chat
   *  uses it for the owner-activity lease; the text itself never leaves the window. */
  setDraftListener: (fn: ((text: string) => void) | null) => void;
  /** The stage's header for the owner's next message (`[About task <slug>]` while a member's
   *  task strip is up); null = none. */
  setAboutHeader?: (fn: ((text: string) => string) | null) => void;
  /** Answer a pending permission request (or a plain non-question `can_use_tool` prompt).
   *  FALSE when the answer could not be written (the socket is not open): the card stays, and
   *  the caller says so instead of reporting an answer nobody received. TRUE after a write,
   *  which is not proof it arrived (there is no ack frame). */
  answer: (requestId: string, opts: { behavior: 'allow' | 'deny'; updatedInput?: unknown; message?: string }) => boolean;
  /** Answer a pending AskUserQuestion card — builds the load-bearing `{questions, answers}`
   *  updatedInput shape via `buildQuestionAnswer` and allows it. Same return as {@link answer}. */
  answerQuestion: (requestId: string, questions: QuestionSpec[], picked: Record<string, string>, notes?: Record<string, string>) => boolean;
  /** The owner tapped something that needs the wire while it is down (a card's Submit): try
   *  again about a second after the last attempt instead of waiting out the backoff, and give
   *  up on an attempt that has hung for more than {@link HUNG_ATTEMPT_MS}. Never faster than
   *  the backoff floor; a no-op while open, taken over or ended. */
  reconnectSoon: () => void;
  /** The Mac answered something else while this chat waits out its backoff: try now. Never
   *  touches an attempt already on its way (a busy Mac may just be slow to open it). */
  retryIfWaiting?: () => void;
  /** Ask the server to interrupt the in-flight turn (Stop button while busy). */
  interrupt: () => void;
  /** Silence spoken audio and bank the autoplay activation. Called by the composer's mic
   *  button, synchronously inside the press handler (see the implementation for why both
   *  jobs have to happen there). A no-op outside assistant mode. */
  bargeInSpeech: () => void;
  /** The next message written with exactly this text was spoken (`voice: true`). */
  armSpoken: (text: string) => void;
  /** A message written with exactly this text is the dictated take `ref`, sent unchanged:
   *  its frame carries `voiceTake`. Optional — a host without dictation never calls it. */
  armVoiceTake?: (text: string, ref: string) => void;
  /** When the owner last typed in this composer (epoch ms, 0 = never). */
  typedAt: () => number;
  /**
   * Subscribe to "is this turn speaking", for the composer's speaking controls. Returns the
   * unsubscribe; fires immediately with the current value.
   *
   * A SUBSCRIPTION rather than a field on the conversation model: speech starts and stops on
   * the audio queue's own clock, not on a server frame, so routing it through the model would
   * mean inventing a reducer action for something no frame produces. Outside assistant mode
   * there is no queue, and this reports a permanent `false`.
   */
  onSpeaking: (fn: (speaking: boolean) => void) => () => void;
  /**
   * Subscribe to WHICH chunk is being spoken right now, for the transcript's marker. Returns
   * the unsubscribe; fires immediately with the current value, `null` when nothing is.
   *
   * The same shape and the same reasoning as {@link onSpeaking}: playback runs on the audio
   * queue's own clock, not on a server frame, so there is no reducer action to hang it on.
   * The chunk carries the transcript item its words came from, which is what lets the right
   * message mark itself and every other one ignore the event.
   */
  onSpokenChunk: (fn: (chunk: SpokenChunk | null) => void) => () => void;
  /**
   * Subscribe to how each of the Assistant's text blocks wants to be SHOWN (its notch cue,
   * `lib/notchCue.ts`): fired on every change of a block's text, never while its head may still
   * be a cue. Assistant mode only; elsewhere it never fires. Returns the unsubscribe.
   */
  onPresent: (fn: (p: NotchPresentation) => void) => () => void;
  /** Live model switch (`set_model` control request — verified on CLI 2.1.218). Applies to
   *  the NEXT turn; the CLI re-emits `system:init` with the new model, which updates
   *  `session.model`/`conv.model`, and the `control-ack` confirms or surfaces an error. */
  setModel: (model: string) => void;
  /** Live effort switch (a `/effort <level>` user frame — no effort control request exists
   *  on 2.1.218). The CLI answers with a synthetic "Set effort level to <level>" bubble. */
  setEffort: (level: string) => void;
  setContextHandoff: (enabled: boolean) => void;
  /** Flip THIS running conversation between Auto (`auto`) and Bypass
   *  (`bypassPermissions`) without restarting it — a `set_permission_mode` control request
   *  (present on CLI 2.1.220's headless engine; the CLI validates the mode string and acks).
   *
   *  `onFail` fires when the switch demonstrably did NOT land: the socket is closed, or the
   *  CLI rejected the request. Rejection is the NORMAL case in one direction, not an
   *  older-CLI edge: 2.1.220 refuses every live switch INTO bypass ("the session was not
   *  launched with --dangerously-skip-permissions"), while a switch back to `auto` lands.
   *  So this fallback is what actually delivers Bypass on a running chat. The caller's is to
   *  respawn this SAME conversation id with `--resume` under the new mode — see
   *  AgentSurface's `changeChatPermissionMode`. It is never called on success, so a caller
   *  that respawns unconditionally would be throwing away a working live switch. */
  setPermissionMode: (mode: 'auto' | 'bypass', onFail?: () => void) => void;
  /** Stop a background shell (`stop_task` control request — verified on CLI 2.1.220). Costs
   *  no model tokens: the CLI kills the child itself and reports it on the roster/task frames
   *  this session already reduces, so the tray updates from the CLI's own account of what
   *  happened rather than from an optimistic local edit. No completion callback, because the
   *  CLI's ack is not evidence — it answers success even for an unknown task id. */
  stopTask: (taskId: string) => void;
  /** Rewind the conversation to just BEFORE this user item (transcript-uuid anchored;
   *  fetches/refreshes the uuid mapping first if the item hasn't one yet). On success the
   *  transcript truncates locally and the rewound message prefills the composer draft —
   *  UNLESS `asRetry` is true (contract C7; see {@link ChatSession.retry}), in which case
   *  the prefill is resent immediately instead of being left in the composer for the user
   *  to re-edit. CONVERSATION-ONLY: files changed after that point are NOT restored. */
  rewind: (itemId: string, asRetry?: boolean) => Promise<void>;
  /** Retry an assistant turn (state 11's hover ⟳ Retry): rewinds to just before the
   *  message's immediately preceding user item and immediately resends its text — a
   *  rewind-and-resend, not a plain rewind. Internally `rewind(userItemId, true)`
   *  (contract C7); a no-op if no preceding user item exists (e.g. the very first turn,
   *  or the assistant item id is unknown). */
  retry: (assistantItemId: string) => Promise<void>;
  /** A saved transcript with no process behind it: nothing here can be rewound or resent. */
  savedOnly?: true;
  /** The Super's chat before the server confirmed its record (transcriptSession.ts): no process yet,
   *  what he sends is held for the live chat that takes over. */
  waits?: true;
  /** This live chat took a waiting one's place on screen. */
  tookOver?: true;
  /** `ComposerHost.holdsTake`: only a waiting chat asks. */
  holdsTake?: (on: boolean) => void;
  /** The pane that drew this conversation before this one hands its view over here; the new pane
   *  opens on it (ChatPane), once. */
  openAt?: ChatViewAt | null;
  /** Set by the pane that draws this session: where its view stands now ({@link ChatViewAt}). */
  viewAt?: (() => ChatViewAt | null) | null;
  /** Session-scoped "Always allow this session" (state 6's permission card checkbox):
   *  every future permission request for this EXACT tool name auto-allows without ever
   *  pushing a card. Client-side only — no protocol change. Never applies to an
   *  AskUserQuestion `question` event, which is parsed as a wholly distinct `ChatEvent`
   *  kind and never reaches the `permission-request` gate this consults. */
  alwaysAllow: (toolName: string) => void;
  clearAttention: () => void;
  /** Report whether this conversation's agents are still running; notifies the surface on a
   *  change only. */
  setAgentsWorking: (working: boolean) => void;
  /** Register (or clear, with `null`) the composer's focusable element so `focus()` has a
   *  target. Chosen over dispatching a CustomEvent on `container`: `container` isn't
   *  guaranteed to be attached to the document when `focus()` is called (a minimized chat's
   *  container lives in the garage), and a DOM event needs a listener wired on mount anyway
   *  — a plain ref-registration hook is simpler, type-safe, and needs no event bus. */
  setFocusTarget: (el: HTMLElement | null) => void;
  /** Register (or clear, with `null`) the transcript's "re-measure yourself" hook, which
   *  `fitAndResize` calls — the chat analogue of a terminal refitting its grid. AgentSurface
   *  fires `fitAndResize` on every foreground session after ANY layout move (split, combine,
   *  tab switch, overlay expand), one frame after the container has
   *  been re-appended into its slot.
   *
   *  Load-bearing for a re-home specifically: `appendChild`-ing the container into a new slot
   *  resets `scrollTop` on every scroller inside it to 0, and if the new slot happens to
   *  MEASURE the same as the old one, the pane's ResizeObserver never fires — so nothing
   *  would ever put the transcript back at the bottom. That is the "opening a window threw
   *  the transcript somewhere in the middle" report; a size-change-triggered observer cannot
   *  cover it, because the defining property of this case is that no size changed. */
  setTranscriptRepin: (fn: (() => void) | null) => void;
}

/**
 * One line describing what an ask actually WANTS, for the OS notification banner that
 * fires when the user is in another app (see lib/attention.ts).
 *
 * A question gives its first `question` (the `header` is a 12-char chip like "Auth method"
 * — too terse to act on from a banner); a plan review has no question text at all, so it
 * says what the card says. Multi-question asks name only the first: the banner exists to
 * get you back to the app, not to reproduce the card.
 */
/** A tool call's input as an object (a browser step's `element`, `text`, `url`), else none. */
function isPlainInput(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function askSummary(entry: PendingQuestion | PendingPlan): string {
  if (entry.kind === 'plan') return 'A plan is waiting for your approval.';
  const question = entry.questions[0]?.question ?? '';
  // The title is the context a banner otherwise lacks — with several sessions running, the
  // question alone ("Which one?") does not say which piece of work it belongs to.
  return entry.title ? `${entry.title} — ${question}` : question;
}

/** One transcript item the resume replay reads (`/agent/chat-history`'s wire,
 *  `src/lib/transcript-history.ts`). */
export interface HistoryEntry {
  kind: 'user' | 'text' | 'thinking' | 'tool' | 'compact';
  uuid?: string;
  text?: string;
  toolUseId?: string;
  name?: string;
  input?: unknown;
  status?: 'done' | 'error';
  result?: unknown;
  /** The transcript row's time, epoch ms (`transcript-history.ts`); absent on an older server. */
  at?: number;
  endAt?: number;
  /** A `compact` entry's token drop and what started it. */
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  /** A user entry written by the Telegram hub (`<owner-msg … via="telegram"/>`, plan B2). */
  source?: 'telegram';
  ref?: string;
  /** A dictated user entry: its `<voice-take>` ref (the phone's voice bubble plays its audio). */
  voiceTake?: string;
}

/** One conversation's page of `/agent/chat-history`: its rows, which conversation it is, and the
 *  one it took over by a context handoff (the next page up), when there is one. */
export interface HistoryPage {
  items: HistoryEntry[];
  session?: string;
  older?: string;
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A chat-history answer as a page; anything malformed reads as no rows and no chain. */
export function pageOf(r: unknown): HistoryPage {
  const o = (r && typeof r === 'object' ? r : {}) as { items?: unknown; session?: unknown; older?: unknown };
  const id = (v: unknown) => (typeof v === 'string' && CONVERSATION_ID.test(v) ? v : undefined);
  const session = id(o.session);
  const older = id(o.older);
  return { items: Array.isArray(o.items) ? (o.items as HistoryEntry[]) : [], ...(session ? { session } : {}), ...(older ? { older } : {}) };
}

/** How many rows the first paint holds before it stops pulling earlier conversations in: a fresh
 *  conversation after a handoff is a handful of steps, never a page to read on its own. */
export const CHAIN_FILL_MIN = 60;
/** How long the first paint waits for those earlier conversations. Each is its own request: on a
 *  busy Mac that answers in 9 s, three of them kept the chat empty for 40 s (2026-12-26). Past this
 *  the answer in hand is drawn and the earlier ones join above it as they come. */
export const CHAIN_FILL_GRACE_MS = 250;
/** A past that has not come in this long is said not to have, with a Retry; it is still waited for.
 *  Under the client's own request deadline (25 s, api/client.ts), and counted over the whole wait. */
export const HISTORY_OVERDUE_MS = 20_000;
/** How far the phone's clock may stand from the Mac's when a row is judged written during a wait. */
const CLOCK_SLACK_MS = 2_000;

/** A row of an earlier conversation: shown, never a rewind anchor (it is not this conversation's). */
function withoutAnchor(it: ChatItem): ChatItem {
  if (it.kind !== 'user' || !it.uuid) return it;
  const { uuid: _drop, ...rest } = it;
  return rest as ChatItem;
}

/** The server's continue turn after a context handoff (`lib/transcript-history.ts`
 *  `isHandoffContinueText`, which the server already drops): a copy kept by an older build may
 *  still hold it, and it is never the owner's message. */
const HANDOFF_CONTINUE_RE = /^Handoff: (?:you are the Super Agent's fresh session|you are this Super child's fresh session|continue task )/;
export function isHandoffContinueText(text: string): boolean {
  return HANDOFF_CONTINUE_RE.test(text.trimStart());
}

/** The index of the last compaction card `match` accepts, or -1. */
function lastCompactIndex(items: readonly ChatItem[], match: (c: ChatCompactItem) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'compact' && match(it)) return i;
  }
  return -1;
}

/** A replayed transcript item as a chat item. Pure, so the replay's times are testable. */
export function historyChatItem(h: HistoryEntry, idStr: string): ChatItem | null {
  // 0 is "no time": the quest model reads it that way, never as the epoch.
  const at = typeof h.at === 'number' && h.at > 0 ? h.at : 0;
  const endAt = typeof h.endAt === 'number' && h.endAt > 0 ? h.endAt : at;
  if (h.kind === 'user' && typeof h.text === 'string') {
    if (isHandoffContinueText(h.text)) return null;
    const telegram = h.source === 'telegram' && typeof h.ref === 'string' && TG_REF_SHAPE.test(h.ref);
    const vt = typeof h.voiceTake === 'string' && /^vt_[0-9a-f]{32}$/.test(h.voiceTake) ? h.voiceTake : null;
    return { kind: 'user', id: idStr, text: h.text, ts: at, uuid: h.uuid, ...(telegram ? { ref: h.ref, source: 'telegram' as const } : {}), ...(vt ? { voiceTake: { ref: vt } } : {}) };
  }
  if (h.kind === 'text' && typeof h.text === 'string') {
    return { kind: 'text', id: idStr, index: -1, text: h.text, done: true, ts: at };
  }
  if (h.kind === 'thinking' && typeof h.text === 'string') {
    return { kind: 'thinking', id: idStr, index: -1, text: h.text, done: true, ts: at };
  }
  if (h.kind === 'compact') {
    return {
      kind: 'compact', id: idStr, status: 'done', ts: at, trigger: h.trigger,
      preTokens: h.preTokens, postTokens: h.postTokens,
      ...(typeof h.text === 'string' && h.text ? { summary: compactSummaryBody(h.text) } : {}),
    };
  }
  if (h.kind === 'tool' && typeof h.toolUseId === 'string') {
    return {
      kind: 'tool', id: idStr, toolUseId: h.toolUseId, name: h.name ?? '', input: h.input,
      status: h.status === 'error' ? 'error' : 'done', startedAt: at, endedAt: endAt, result: h.result,
    };
  }
  return null;
}

/** A replayed Super row as the Super chat draws it: its words and which messages it answers, never the mark. */
export function superHistoryItem(it: ChatItem | null): ChatItem | null {
  if (!it || it.kind !== 'text') return it;
  const split = splitReplyMark(it.text);
  if (split.pending) return it;
  return {
    ...it, text: split.body,
    ...(split.refs.length ? { replyTo: split.refs } : {}),
    ...(split.sections.length ? { replySections: split.sections } : {}),
  };
}

/** What makes a replayed row the same row in another read of the same transcript. */
export function historyRowKey(it: ChatItem): string {
  if (it.kind === 'tool') return `tool|${it.toolUseId}`;
  if (it.kind === 'user' && it.uuid) return `user|${it.uuid}`;
  const at = 'ts' in it ? it.ts : 0;
  return `${it.kind}|${at}|${'text' in it && typeof it.text === 'string' ? it.text : ''}`;
}

/** The server's read of a transcript whose kept tail is already drawn: a row that is in both keeps
 *  the id it was drawn under, so React keeps its element and the reader stays on it. */
export function keepRowIds(drawn: readonly ChatItem[], next: ChatItem[]): ChatItem[] {
  if (!drawn.length) return next;
  const ids = new Map<string, string[]>();
  for (const it of drawn) { const k = historyRowKey(it); const l = ids.get(k); if (l) l.push(it.id); else ids.set(k, [it.id]); }
  // From the end: the kept copy is the transcript's tail, so a repeated row pairs with the newest.
  const out = [...next];
  for (let i = out.length - 1; i >= 0; i--) { const id = ids.get(historyRowKey(out[i]))?.pop(); if (id) out[i] = { ...out[i], id }; }
  return out;
}

/** Where a chat's view stood when another pane of the SAME conversation took over from it: the row
 *  at the top (its {@link historyRowKey}) and how far under the edge; no `row` = it was at the end.
 *  `landed`: the opening's jump to the first unread was already made there. */
export interface ChatViewAt { row?: string; offset?: number; landed: boolean }

// ─── Reconnect + replay (pure helpers) ─────────────────────────────────────────────────

/** Waits between reconnect attempts after a dropped socket; the last value repeats. */
export const RECONNECT_BACKOFF_MS = [1000, 2000, 5000, 10000, 30000] as const;
/** A resumed chat whose transcript read came back empty asks again after each of these (about
 *  9 s in all) before it settles as empty (C1: no false "Say something to start"). */
export const RESUME_EMPTY_RETRY_MS = [600, 1200, 2500, 5000] as const;
/** The first history read has settled: nothing about it is pending, kept or failed any more. */
const SEEDED = { historyPending: undefined, historyKept: undefined, historyFailed: undefined } as const;
/** Failed first reads before the chat says so (about 3 s): a blip never flashes the line. */
const HISTORY_FAILED_AFTER = 2;
/** One attempt (a WS upgrade, a chat-history fetch) that has not answered in this long is
 *  abandoned and retried on the backoff — the cloud's port forwarder can hang a request. */
export const CONNECT_TIMEOUT_MS = 15000;
/** This page, so the server knows a socket and the one replacing it are the same screen. */
const PAGE_ID = Math.random().toString(36).slice(2, 12);
/** How long a socket must stay open before the backoff starts again from its first rung. An
 *  open that drops at once is part of the same outage: resetting on the open edge made an
 *  open-then-drop loop retry every second forever (the jumping phone chat, 2026-10-23). */
export const STABLE_OPEN_MS = 5000;
/** A CONNECTING attempt older than this is given up on when the owner taps for a reconnect. */
export const HUNG_ATTEMPT_MS = 3000;
/** Out of sight at least this long, the socket is checked on the way back: iOS freezes a
 *  backgrounded app within seconds, and its socket dies while still saying OPEN. */
export const RETURN_VERIFY_AFTER_MS = 2000;
/** A socket that has not answered a return's check in this long gets a RIVAL beside it: whichever
 *  is usable first carries the chat. A late answer is not a dead link, so the old socket is never
 *  closed for being late, only once the rival is open. */
export const RETURN_RIVAL_MS = 600;
/** How long a Stop pressed during that check is still meant for the turn he saw. */
export const HELD_STOP_MS = 8000;
/** At most this many messages wait for the server's answer. */
const UNHEARD_MAX = 20;
/** This page's server answers for his messages (it says so on every join). An older one takes them in
 *  silence, so what it took is never kept: the update that replaces it would take them all again. */
let serverAnswers = false;
const newSayId = (): string => globalThis.crypto?.randomUUID?.()
  ?? `say-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
/** A drop within this long of a return reconnects at once instead of on the backoff. */
export const RETURN_FAST_MS = 5000;

/**
 * What a return to the screen does to the chat's socket, pure:
 * - `reconnect`: a reconnect was waiting on the backoff; it goes now.
 * - `verify`: an open socket after a real absence (or a network/bfcache return) is asked whether
 *   it is alive (APP_PING) before anything is written into it.
 * - `replace`: an attempt hung while the page was away is replaced (reconnectSoon's rule).
 * - `none`: a glance away, or an end state whose own banner is the answer.
 */
export function returnAction(o: {
  hiddenMs: number; forced: boolean; socket: 'open' | 'connecting' | 'closed'; timerPending: boolean; sinceAttemptMs: number;
}): 'reconnect' | 'verify' | 'replace' | 'none' {
  const away = o.forced || o.hiddenMs >= RETURN_VERIFY_AFTER_MS;
  if (o.timerPending) return o.sinceAttemptMs >= RECONNECT_BACKOFF_MS[0] || away ? 'reconnect' : 'none';
  if (!away) return 'none';
  if (o.socket === 'open') return 'verify';
  if (o.socket === 'connecting') return o.sinceAttemptMs > HUNG_ATTEMPT_MS ? 'replace' : 'none';
  return 'none';
}

/** A restart in place of this chat must wait: a turn runs, a card waits, or an agent of its
 *  process runs on (`agentWork`). THE one gate of every window restart that waits for a
 *  boundary (a mode change, an account move, a sign-in change), so none ends a process that
 *  still holds a sub-agent. A background shell never holds it (it may run for hours). */
export function restartWaits(chat: Pick<ChatSession, 'busy' | 'asking' | 'agentWork'>): boolean {
  return chat.busy || chat.asking || chat.agentWork;
}

/** The server's `_meta/reattached` frame (agent-chat.ts), or null for anything else. Its
 *  `_meta/turn_state` frame reads the same way: the server's word that nothing is running,
 *  sent when a Stop was acked and no `result` followed (an idle CLI sends none). */
export function readReattachedFrame(raw: string): { adopted: boolean; busy: boolean; watchOnly?: boolean } | null {
  try {
    const o = JSON.parse(raw) as { type?: unknown; subtype?: unknown; adopted?: unknown; busy?: unknown; watchOnly?: unknown };
    if (o?.type !== '_meta' || (o.subtype !== 'reattached' && o.subtype !== 'turn_state')) return null;
    // `watchOnly` rides only on a reattach (a turn_state says nothing about who holds the chat).
    return { adopted: o.adopted === true, busy: o.busy === true, ...(o.subtype === 'reattached' ? { watchOnly: o.watchOnly === true } : {}) };
  } catch { return null; }
}

function isServerRefusal(raw: string): boolean {
  try {
    const o = JSON.parse(raw) as { type?: unknown; subtype?: unknown };
    return o?.type === 'dc_meta' && o.subtype === 'error';
  } catch { return false; }
}

/** What identifies one transcript entry across the live stream and the replay: a tool by its
 *  id, a message by its text. */
function replayKey(it: ChatItem): string {
  if (it.kind === 'tool') return `x:${it.toolUseId}`;
  if (it.kind === 'user') return `u:${it.text.trim()}`;
  if (it.kind === 'compact') return `c:${(it.summary ?? '').slice(0, 200)}`;
  return `${it.kind === 'text' ? 't' : 'th'}:${it.text.trim()}`;
}

/** Does transcript entry `t` record live item `l`? A block still streaming when the socket
 *  dropped matches its finished version by prefix. */
function sameEntry(t: ChatItem, l: ChatItem): boolean {
  if (t.kind !== l.kind) return false;
  // A compaction still being written has no summary yet: any recorded one is it.
  if (l.kind === 'compact' && l.summary === undefined) return true;
  if ((l.kind === 'text' || l.kind === 'thinking') && !l.done && (t.kind === 'text' || t.kind === 'thinking')) {
    return t.text.trim().startsWith(l.text.trim());
  }
  return replayKey(t) === replayKey(l);
}

/** A row whose place on screen runs ahead of the transcript's: his words written into a running turn
 *  (here or on the other surface) are recorded only at the next tool boundary, after rows drawn
 *  below them; a picture strip is never recorded. */
function runsAhead(l: ChatItem): boolean {
  return l.kind === 'user' && !!(l.steered || l.echo || l.stageMedia);
}

/**
 * Fold a fresh transcript replay into what the pane already shows, so every entry appears
 * ONCE. The transcript becomes the history; a live item stays live only when the transcript
 * does not record it yet (it streamed after the reconnect, or has not been flushed).
 *
 * Live items are the conversation's tail, in order, so they are matched as a subsequence of
 * the transcript. The anchor is whichever occurrence of the first live item lets the most
 * live items match, so a repeated message ("devam") cannot pin the match to the wrong turn.
 * A live item with no transcript entry before the last matched one is dropped (the transcript
 * is authoritative for that span); everything after the last match is kept.
 *
 * On a `firstRead` every live row was written since the chat opened, so the rows of
 * {@link runsAhead} are matched on their own, anywhere after the last match before them, and one
 * the transcript does not hold stays live: it is not recorded yet (review 82ae103a9). A reconnect
 * cannot tell that from a row its answer no longer holds (past its window, before a handoff, a
 * slash command), so there the transcript stays authoritative (review 91bd1857a).
 *
 * Returns, per kept live item, its old index, so position bookkeeping can be remapped, and
 * `twins`: each transcript row that takes a live row's place, under the live row's id.
 */
export function mergeReplay(transcript: ChatItem[], live: ChatItem[], firstRead = false): { history: ChatItem[]; kept: number[]; twins: ChatItem[] } {
  if (!live.length) return { history: transcript, kept: [], twins: [] };
  const ahead = (l: ChatItem) => firstRead && runsAhead(l);
  const ordered = live.map((_, i) => i).filter((i) => !ahead(live[i]));
  /** Live index → the transcript row that records it. */
  const matchFrom = (start: number): Map<number, number> => {
    const hits = new Map<number, number>();
    let j = start;
    for (const i of ordered) {
      let k = j;
      while (k < transcript.length && !sameEntry(transcript[k], live[i])) k++;
      if (k < transcript.length) { hits.set(i, k); j = k + 1; }
    }
    return hits;
  };
  let best = new Map<number, number>();
  for (let s = 0; ordered.length && s < transcript.length; s++) {
    if (!sameEntry(transcript[s], live[ordered[0]]) && s !== 0) continue;
    const hits = matchFrom(s);
    if (hits.size >= best.size) best = hits;
  }
  const taken = new Set(best.values());
  let after = -1;
  for (let i = 0; i < live.length; i++) {
    const l = live[i];
    if (!ahead(l)) { after = best.get(i) ?? after; continue; }
    if (l.kind === 'user' && l.stageMedia) continue;
    const k = transcript.findIndex((t, at) => at > after && !taken.has(at) && sameEntry(t, l));
    if (k >= 0) { best.set(i, k); taken.add(k); }
  }
  const lastHit = Math.max(-1, ...best.keys());
  const kept = live.map((_, i) => i).filter((i) => !best.has(i) && (i > lastHit || ahead(live[i])));
  return { history: transcript, kept, twins: [...best].map(([i, k]) => ({ ...transcript[k], id: live[i].id })) };
}

const isStep = (it: ChatItem | undefined): boolean => it?.kind === 'tool' || it?.kind === 'thinking';

/**
 * What is history and what stays live, so that a stretch of steps is never cut in two: a transcript
 * read while the steps ran holds only the first of them, and drawn as history those would leave the
 * line he may be reading in. They stay live, whole and in the order on screen, until a read holds
 * them all. `history` names the rows it took from `live` by their live ids; `kept` are the live
 * indexes it does not hold. `head`, the conversation's first recorded row, never moves; without one
 * (just handed off) every row is an earlier conversation's, and stays there.
 */
export function splitAtSteps(history: ChatItem[], live: readonly ChatItem[], kept: readonly number[], head: string | null): { history: ChatItem[]; items: ChatItem[] } {
  const whole = { history, items: kept.map((i) => live[i]) };
  // A picture strip or a steer he wrote runs ahead of the transcript: it does not say where that ends.
  const first = kept.find((i) => !runsAhead(live[i]));
  if (!head || first === undefined || !isStep(live[first])) return whole;
  const wasLive = new Set(live.map((it) => it.id));
  let end = history.length;
  // Either side may hold a step the other does not (a thought), so the whole stretch is walked.
  for (let i = history.length - 1; i >= 0 && isStep(history[i]); i -= 1) {
    if (history[i].id === head) return whole;
    if (wasLive.has(history[i].id)) end = i;
  }
  const steps = history.slice(end);
  const stays = new Set(kept);
  const items: ChatItem[] = [];
  live.forEach((it, i) => {
    if (i === first) items.push(...steps.splice(0));
    if (stays.has(i)) { items.push(it); return; }
    const at = steps.findIndex((row) => row.id === it.id);
    if (at >= 0) items.push(...steps.splice(0, at + 1));
  });
  return { history: history.slice(0, end), items };
}

/** A member Super's `delegate` frame carries `crewTicket` (opaque, the server's): the window binds
 *  it to the child's id before spawning it, and the child's connection takes it as `crewTicket`. */
const crewTickets = new Map<string, string>();
const MAX_CREW_TICKET = 512;

/** Bind a delegate's crew ticket to the child about to be spawned. Anything not a non-empty
 *  string (main's frames carry none) binds nothing. */
export function bindCrewTicket(claudeId: string, ticket: unknown): void {
  if (!claudeId || typeof ticket !== 'string' || !ticket || ticket.length > MAX_CREW_TICKET) return;
  crewTickets.set(claudeId, ticket);
}

/** The child's `&crewTicket=` query, or '' (no ticket bound). Taken: the binding dies here. */
export function takeCrewTicketParam(claudeId: string): string {
  const ticket = crewTickets.get(claudeId);
  if (ticket === undefined) return '';
  crewTickets.delete(claudeId);
  return `&crewTicket=${encodeURIComponent(ticket)}`;
}

// ─── Session factory ────────────────────────────────────────────────────────────────

let chatSessionSeq = 0;

/**
 * `promptToken`/`initialPrompt`/`deferPrompt` mirror agentSession.ts's `createSession`
 * exactly (AC3 parity — a chat session can be delegated to with a large prompt the same way
 * a terminal agent can): `promptToken` wins over an inline `initialPrompt` when both are
 * set, and `deferPrompt` only matters when a prompt exists at all. Chat has no PTY readline,
 * so unlike the terminal's client-side "type without submit" fallback, an initial prompt is
 * ALWAYS delivered server-side (submitted as the first user frame, or parked for the
 * UserPromptSubmit hook when deferred) — there is no client-side injection path here.
 */
/**
 * Spawn one chat session against `vault` — the project this conversation belongs to, passed in
 * rather than read from a module global. One window now holds several live projects, so an
 * "active vault" module read would open the stream in whichever project the user last clicked;
 * the vault also names this session's alarm source, which is what lets a background project's
 * chip raise the user (see `pushAsk` below). Empty string = no project pinned.
 */
/**
 * The owner's model picks, per conversation (plan eco-plus D3, `chatModelSource` in agentSettings):
 * written ONLY by a real pick event ({@link noteChatModelPick}), never inferred from a spawn's
 * arguments. Every spawn of a conversation with no pick here tags its URL `modelSource=saved`, so
 * the server's Eco Plus lowers it; a picked one sends no tag (`pick`). Kept in localStorage so a
 * pick, an escalated `--model opus` child among them, survives the app's relaunch and restore.
 */
const MODEL_PICKS_KEY = 'dc.chatModelPicks.v1';
const MAX_MODEL_PICKS = 400;
let modelPicks: Map<string, string> | null = null;
function picks(): Map<string, string> {
  if (modelPicks) return modelPicks;
  modelPicks = new Map();
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(MODEL_PICKS_KEY) ?? '[]') as unknown;
    if (Array.isArray(raw)) for (const e of raw) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') modelPicks.set(e[0], e[1]);
  } catch { /* unreadable = no picks: Eco Plus applies, the safe saving default */ }
  return modelPicks;
}
/** A real pick event: the model picker, a composer model changed on purpose, an explicit `--model`. */
export function noteChatModelPick(claudeId: string, model: string): void {
  if (!claudeId || !model) return;
  const m = picks();
  m.delete(claudeId);
  m.set(claudeId, model);
  // Oldest first: a long-lived window never grows this without bound.
  while (m.size > MAX_MODEL_PICKS) m.delete(m.keys().next().value as string);
  try { globalThis.localStorage?.setItem(MODEL_PICKS_KEY, JSON.stringify([...m])); } catch { /* in memory still holds it */ }
}
/**
 * A new conversation that carries another one's model (an agent switch, the Develop hand-off) carries
 * its pick RECORD with it: an event copied, not inferred. No record on the old one = none on the new.
 */
export function carryChatModelPick(from: string, to: string): void {
  const m = picks().get(from);
  if (m) noteChatModelPick(to, m);
}
export function chatModelPicked(claudeId: string): boolean {
  return picks().has(claudeId);
}
/** Test seam: forget every pick (and the in-memory copy of the stored ones). */
export function resetChatModelPicks(): void {
  modelPicks = null;
}
export function chatModelSourceParam(claudeId: string): string {
  const s = chatModelSource(chatModelPicked(claudeId));
  return s === 'pick' ? '' : `&modelSource=${s}`;
}

export function createChatSession(
  vault: string,
  bypass: boolean,
  notify: () => void,
  claudeId: string,
  resume = false,
  model = '',
  effort = '',
  initialPrompt = '',
  promptToken = '',
  deferPrompt = false,
  mode: ChatMode = DEFAULT_CHAT_MODE,
  accountId = '',
  origin: '' | 'assistant' = '',
  /** A whiteboard agent card's own conversation: the agent and the board it sits on. The
   *  server decides everything else from these two (lib/whiteboards/card-chat.ts). */
  card: { agent: string; board: string } | null = null,
  /** How a RESUME first opens: '' = as before (a respawn replaces the process); 'passive' = an
   *  automatic restore (adopt a detached chat, never evict another screen); '1' = an explicit tap
   *  that takes the chat from whichever screen holds it ("Mac'te açık" in the drawer). */
  reattach: '' | typeof REATTACH_EVICT | typeof REATTACH_PASSIVE = '',
  /** A Super Agent's delegated child (orchestration plan r5 D14): `--strict-mcp-config` and only
   *  these of the user's MCP servers ([] = none). Null = every other chat, its URL unchanged. */
  leanMcp: readonly string[] | null = null,
  /** `ChatSession.superMirror`: the phone opened the Super Agent's conversation. */
  superMirror = false,
): ChatSession {
  const id = `chat-${++chatSessionSeq}`;
  const container = document.createElement('div');
  container.className = 'agent-pane-chat';
  // `/agent/chat-history` is per-vault (not on the server's agnostic list), and this factory
  // is framework-free — no `useApi()` here — so the client is built once from the vault this
  // session was spawned against, exactly as its own WS URL below is.
  const api = new ApiClient(vault);

  // ── WS URL (contract C2) — same param conventions as agentSession.ts:268-305, plus
  //    `effort` (chat sets it at spawn via `--effort`; the terminal only ever switches it
  //    live via `/effort`, so it never appears in the terminal's own URL builder). ──
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // Only a caller that asked: the roster restore sends `passive`, the drawer's tap `1`. A respawn
  // (account, permission mode, Resume) must NOT reattach — it replaces the process on purpose.
  const firstReattach = resume ? reattach : '';
  const idParam = (resume ? `&resume=${encodeURIComponent(claudeId)}` : `&sessionId=${encodeURIComponent(claudeId)}`)
    + (firstReattach ? `&reattach=${firstReattach}` : '');
  let modelParam = (model ? `&model=${encodeURIComponent(model)}` : '') + chatModelSourceParam(claudeId);
  let effortParam = effort ? `&effort=${encodeURIComponent(effort)}` : '';
  // Omitted for `basic`, not sent as `&mode=basic`: the server's `sanitizeChatMode` already
  // resolves an absent param to the same value, so the default costs no bytes and every
  // pre-mode caller's URL is unchanged byte-for-byte. A mode that IS in the URL therefore
  // always means somebody asked for one.
  let modeParam = mode !== DEFAULT_CHAT_MODE ? `&mode=${encodeURIComponent(mode)}` : '';
  // Omitted when empty, like `mode`: an absent `account` means "resolve the default" on the
  // server (the preferred account, else account #0), so a single-account machine's URL is
  // unchanged byte-for-byte and an `account` in the URL always means somebody chose one.
  let accountParam = accountId ? `&account=${encodeURIComponent(accountId)}` : '';
  // Set only for a chat the Assistant started in this project (the doorbell's openChat). The
  // server reads it as "delegated": cheaper recall and a medium effort default — it grants no
  // capability, so a forged one costs nothing. A respawn of this chat re-derives the marker on
  // the server from its --resume id; nothing else ever sends it.
  const originParam = origin ? `&origin=${origin}` : '';
  // On BOTH URLs: a reconnect that found its child gone respawns it, and must respawn it as
  // the same card (its agent's identity and its board's scope), never as a plain chat.
  const cardParam = card ? `&cardAgent=${encodeURIComponent(card.agent)}&cardBoard=${encodeURIComponent(card.board)}` : '';
  // The agent this Chat tab speaks as, on BOTH URLs for the same reason. Never beside a card.
  const agent = card ? '' : chatAgentFor(claudeId);
  let agentParam = agent ? `&chatAgent=${encodeURIComponent(agent)}` : '';
  // An agent's stage conversation: the server records its first accepted one as the stage's home.
  const stageParam = agent && isStageChat(claudeId) ? '&stage=1' : '';
  // On BOTH URLs too: a reconnect that respawns a lean child must respawn it lean.
  const leanParam = leanMcpParam(leanMcp);
  // A member Super's delegated child: the server's crew ticket for it (taken once, at spawn), on
  // BOTH URLs like `lean`. '' for every other chat, so their URLs are unchanged byte-for-byte.
  const crewParam = takeCrewTicketParam(claudeId);
  // The tool this conversation runs on (Track T), on BOTH URLs: a reconnect that respawns a Codex
  // pane must respawn it on Codex. '' for Claude, so a Claude URL is unchanged byte-for-byte.
  const toolParam = chatToolParam(claudeId);
  // An app's conversation, on BOTH URLs: a reconnect goes through the app gate again.
  const appParam = appChatParam(claudeId);
  const bypassParam = bypass ? '1' : '0';
  const serverSubmitsPrompt = !!initialPrompt || !!promptToken;
  const promptParam = !serverSubmitsPrompt
    ? ''
    : promptToken
      ? `&promptToken=${encodeURIComponent(promptToken)}`
      : `&prompt=${encodeURIComponent(initialPrompt)}`;
  const deferParam = serverSubmitsPrompt && deferPrompt ? '&deferPrompt=1' : '';
  const url = `${proto}://${location.host}/api/agent/chat?vault=${encodeURIComponent(vault)}`
    + `&bypass=${bypassParam}${idParam}${modelParam}${effortParam}${modeParam}${accountParam}${originParam}${promptParam}${deferParam}${cardParam}${agentParam}${stageParam}${leanParam}${crewParam}${toolParam}${appParam}&${PAGE_PARAM}=${PAGE_ID}`;
  /** The reconnect after a DROPPED socket: the same conversation, `reattach` so the server
   *  adopts the live child instead of spawning a twin — PASSIVE, because it is automatic: a
   *  live screen holding the chat is never evicted by it (the server answers 4409 instead).
   *  "Buraya al" sends the evicting `1`. Never carries the opening prompt (it already went
   *  out) nor `origin` (the server re-derives it). `bypass` is read now, not at construction:
   *  a live permission switch may have moved it. */
  const reconnectUrl = (how: typeof REATTACH_EVICT | typeof REATTACH_PASSIVE = REATTACH_PASSIVE): string => `${proto}://${location.host}/api/agent/chat?vault=${encodeURIComponent(vault)}`
    + `&bypass=${session.bypass ? '1' : '0'}&resume=${encodeURIComponent(claudeId)}&reattach=${how}&${PAGE_PARAM}=${PAGE_ID}`
    + `${modelParam}${effortParam}${modeParam}${accountParam}${cardParam}${agentParam}${stageParam}${leanParam}${crewParam}${toolParam}${appParam}`;
  // Reassigned by every reconnect attempt; handlers check they belong to the CURRENT socket.
  let ws = new WebSocket(url);

  let itemSeq = 0;
  const nextItemId = () => `item-${++itemSeq}`;
  // Position in `conv.items` of the block currently streaming at a given raw stream index.
  // Cleared on block-stop — index numbering restarts at 0 for every new assistant message,
  // so a stale entry must never survive into the next message's block-start.
  const openBlocksByIndex = new Map<number, number>();
  // toolUseId -> position in `conv.items`, so tool-result / assistant-tool-use (which key by
  // toolUseId, not stream index) can find and update the card in O(1) regardless of which
  // frame created it first.
  const toolCardPos = new Map<string, number>();

  // ── Assistant mode: speech ────────────────────────────────────────────────────────────
  //
  // Gated on the mode, so every other session allocates nothing and the branches below are
  // dead code for them. `mode` is `readonly` on a session and changing it respawns a NEW
  // session object (`AgentSurface.changeChatMode`), so there is no mid-session switch to
  // defend against — the queue simply dies with the session that owned it. The guard is kept
  // anyway because it is one comparison and it states the invariant where it is relied on.
  // `claudeId` identifies this pane to the server's audio-focus ledger: one conversation is
  // one pane is one speaker claimant. Two assistant panes are two ids, and exactly one of
  // them is granted the speaker for any given turn (`lib/voice/audioFocus.ts`).
  const speech = mode === 'assistant' || mode === 'super'
    ? new SpeechQueue(claudeId, undefined, undefined, { surface: mode })
    : null;
  // Its unlocked context plays the "Anlayamadım" cue when the cue's own is still suspended.
  const unlendCue = speech ? lendCueContext(() => speech.audioContext) : null;
  /** Super: the server said a spoken owner message is being answered (`voice_turn`), until
   *  `voice_turn_end`. Only text streamed in between is read; the client never arms it on its
   *  own (an event turn may be running when the owner speaks). */
  let voiceTurn = false;
  /** The text of the next spoken message (`armSpoken`). */
  let spokenNext: string | null = null;
  /** Dictated messages armed with their take (`armVoiceTake`): text → ref, consumed on send.
   *  Bounded; lives in this closure, so a pane restarted by an account switch has none. */
  const voiceTakes = new Map<string, string>();

  /**
   * How many characters of each TEXT ITEM have already been handed to the speech queue,
   * keyed by the reducer's OWN item id and never by the raw stream `index`.
   *
   * The index would be wrong in a way that only shows up on a real conversation: `block-start`
   * creates a new item per index, and indices restart at 0 for EVERY message, so a tool
   * round-trip produces a second text block at index 0 and index-keyed state would diff block
   * B against block A's leftovers — speaking the wrong slice of the wrong paragraph.
   *
   * The no-delta case (AC8) is TWO items, not one item upgraded: `block-stop` marks the empty
   * item `done` before `assistant-text` arrives, the "last non-done item of this kind" match
   * below fails, and a NEW item is appended. Per-item tracking is right either way — the
   * first item contributed 0 characters and the second is spoken in full, exactly once.
   */
  const spokenChars = new Map<string, number>();

  // ── Assistant mode: notch cues (lib/notchCue.ts) ─────────────────────────────────────
  // Each text block may open with an invisible cue line saying how the notch shows it. The
  // RAW text is kept here per item; the item itself only ever holds the body, so the transcript,
  // the speech queue and the notch all see the same words. A progress block is never spoken.
  const cueRaw = new Map<string, string>();
  const cues = new Map<string, NotchCue | null>();
  const presentListeners = new Set<(p: NotchPresentation) => void>();
  // ── Super view: reply marks (lib/replyMark.ts) ───────────────────────────────────────
  // The Super opens an answer with `<!-- re:<ref> -->` naming the owner messages it answers.
  // Same shape as the notch cue: the raw text is kept per item, the item holds the body (so
  // the transcript, speech and Copy never see the mark) and `replyTo` the refs. On the
  // hands-free phone the Super's conversation is a `superMirror` session, not mode `super`.
  const superView = mode === 'super' || superMirror;
  const replyRefs = new Map<string, string[]>();
  const replySecs = new Map<string, ReplySection[]>();
  /** A text item with its reply refs and sections as the text parsed so far (absent: none). */
  function withReplyTo(it: ChatTextItem): ChatTextItem {
    const refs = superView ? replyRefs.get(it.id) : undefined;
    const secs = superView ? replySecs.get(it.id) : undefined;
    const { replyTo: _r, replySections: _s, ...rest } = it;
    if (!refs && !secs) return it.replyTo || it.replySections ? rest : it;
    return { ...rest, ...(refs ? { replyTo: refs } : {}), ...(secs ? { replySections: secs } : {}) };
  }
  /** The body to store for item `itemId` given its full raw text (identity outside assistant
   *  mode and a Super view). */
  function cueBody(itemId: string, raw: string): string {
    if (superView) {
      cueRaw.set(itemId, raw);
      const split = splitReplyMark(raw);
      if (split.refs.length) replyRefs.set(itemId, split.refs); else replyRefs.delete(itemId);
      if (split.sections.length) replySecs.set(itemId, split.sections); else replySecs.delete(itemId);
      return split.body;
    }
    if (mode !== 'assistant') return raw;
    cueRaw.set(itemId, raw);
    const split = splitNotchCue(raw);
    if (split.pending) { cues.delete(itemId); return ''; }
    cues.set(itemId, split.cue);
    return split.body;
  }
  /** The turn ended (`result`, exit, error) with text or thinking still open: a stream cut
   *  without its block-stop (Stop, a relay error, an exit). Close them, so a caret stops and a
   *  reply's strip or heads show as they would on replay; a delta arriving later finds no open
   *  block and drops. Speech is not touched: the turn's own end already settled it. */
  function closeOpenBlocks(): void {
    openBlocksByIndex.clear();
    if (!conv.items.some((it) => (it.kind === 'text' || it.kind === 'thinking') && !it.done)) return;
    const items = conv.items.map((it) => (
      it.kind === 'text' && !it.done ? { ...it, done: true, cut: true as const }
        : it.kind === 'thinking' && !it.done ? { ...it, done: true, cut: true as const } : it
    ));
    conv = { ...conv, items };
  }
  /** The raw text an item has received so far (its body, outside assistant mode and a Super view). */
  function rawOf(itemId: string, body: string): string {
    return mode === 'assistant' || superView ? (cueRaw.get(itemId) ?? body) : body;
  }
  function presentBlock(itemId: string, body: string): void {
    if (mode !== 'assistant' || !body.trim() || !cues.has(itemId)) return;
    // The cue, with the owner's open-and-stay rule enforced on top of it (`presentationOf`).
    const shown = presentationOf(cues.get(itemId) ?? null, body);
    const p: NotchPresentation = { itemId, kind: shown.kind, stay: shown.stay, text: body };
    for (const fn of [...presentListeners]) {
      try { fn(p); } catch { /* a listener's failure is its own */ }
    }
  }

  /** The Super Agent speaks only the answer to a spoken question (K1), and only while the
   *  speech switch is on (owner, 2026-10-21: "sesli konuşma sadece açılınca gelmeli"). Off, the
   *  text is consumed unspoken: no `/tts`, whatever the server armed. */
  function speakSuperTail(itemId: string, full: string, already: number): void {
    if (voiceTurn && readAloudEnabled()) speech?.push(full.slice(already), itemId);
    spokenChars.set(itemId, full.length);
  }

  /** Speak the part of `full` that item `itemId` has not contributed yet. */
  function speakTail(itemId: string, full: string): void {
    if (!speech) return;
    const already = spokenChars.get(itemId) ?? 0;
    if (full.length <= already) return;
    if (mode === 'super') { speakSuperTail(itemId, full, already); return; }
    // A progress line is shown, never read: the Assistant marked it as thinking out loud.
    if (cues.get(itemId)?.kind === 'progress') { spokenChars.set(itemId, full.length); return; }
    // Read aloud is opt-in (the composer's switch). Off means nothing reaches the queue, so
    // no `/tts` fetch and no music hold. The text still counts as consumed, so switching it
    // on mid-reply speaks from here on instead of replaying what was skipped.
    if (!readAloudEnabled()) { spokenChars.set(itemId, full.length); return; }
    // Tagged with the ITEM, so the transcript can mark the sentence that is being spoken.
    speech.push(full.slice(already), itemId);
    spokenChars.set(itemId, full.length);
  }

  // Control requests THIS client sent and is awaiting a control-ack for, keyed by the
  // client-generated request id (contract: the server echoes it into the CLI frame).
  let ctrlSeq = 0;
  const pendingRewinds = new Map<string, string>(); // requestId -> user item id
  const pendingModels = new Map<string, string>();  // requestId -> requested model
  // requestId -> the requested permission mode + the caller's respawn fallback, run only if
  // the CLI rejects the switch (see ChatSession.setPermissionMode).
  const pendingModes = new Map<string, { mode: 'auto' | 'bypass'; onFail?: () => void }>();
  // requestIds from `rewind(itemId, true)` (i.e. called by `retry`) — a matching ack must
  // truncate-then-resend instead of leaving the prefill sitting in the composer (C7).
  const pendingRetries = new Set<string>();
  // "Always allow this session" (state 6) — tool names the user has session-scoped
  // auto-allowed; consulted ONLY by the `permission-request` reducer arm.
  const sessionAllow = new Set<string>();

  let queuedSeq = 0;
  /** His own words for each queued row the Composer marked, by row id (C3). A row's entry dies
   *  when it is sent, edited, removed, or no longer in the queue. */
  const queuedOwn = new Map<string, string>();

  let conv: ConversationModel = {
    items: [], history: [], pending: [], queued: [], draft: '', draftEpoch: 0, capabilities: [], subAgents: [],
    historyPending: resume || undefined,
    // A server-submitted prompt (delegation, promptToken, sleep/brain spawns) means a turn is
    // ALREADY in flight before this client sends anything — see `busy` below.
    turnStartedAt: serverSubmitsPrompt ? Date.now() : undefined,
  };

  // The phone keeps its queue across a reload (r1 A): a message parked while the Mac sleeps waits
  // hours, and iOS may close the page meanwhile. The store mirrors the live queue, rows and paused
  // state together (`persistParked`). The live session OWNS the entry (`claimParked`): it gets the
  // rows back and is the only writer; `dispose` releases it, the entry keeping this queue for the
  // chat's next session. The Mac's own window keeps today's memory-only queue.
  let parkDurable = isMacPhoneSurface();
  if (parkDurable) {
    const back = claimParked(vault, claudeId, id, Date.now());
    if (!back.owned) parkDurable = false;
    else if (back.rows.length > 0) {
      conv = {
        ...conv,
        queued: back.rows.map((r) => ({ id: `q-${id}-${++queuedSeq}`, text: r.text, ts: r.ts, ...(r.steerWhenPossible ? { steerWhenPossible: true as const } : {}), ...(r.outbox ? { outbox: true as const } : {}) })),
        ...(back.paused ? { queuePaused: true } : {}),
      };
    }
  }
  let parkedSaved: { queued: QueuedMessage[]; paused: boolean } = { queued: conv.queued, paused: !!conv.queuePaused };
  function persistParked(): void {
    if (!parkDurable) return;
    const paused = !!conv.queuePaused;
    if (conv.queued === parkedSaved.queued && paused === parkedSaved.paused) return;
    parkedSaved = { queued: conv.queued, paused };
    saveParked(vault, claudeId, conv.queued, paused);
  }

  /** A message queued behind a running turn lives only here: a self-started reload asks first. */
  const unregisterUnsent = registerUnsentSource(() => conv.queued.length > 0);

  const subscribers = new Set<() => void>();
  const fireSubscribers = () => {
    subscribers.forEach((cb) => { try { cb(); } catch { /* a broken subscriber must not kill the session */ } });
  };
  /** At most one subscriber fire per animation frame for the high-frequency arms (see
   *  notifyCoalescer.ts). Every OTHER path — user actions, and any urgent event — goes
   *  through `.flush()`, which fires synchronously AND cancels whatever this had queued. */
  const renderFlush = createNotifyCoalescer(fireSubscribers);

  let focusTarget: HTMLElement | null = null;
  let transcriptRepin: (() => void) | null = null;
  let draftListener: ((text: string) => void) | null = null;
  /** When the owner last typed in this composer (the Super stage holds new cards meanwhile, G1). */
  let lastTypedAt = 0;
  let disposed = false;
  // A handed-over Super Agent's child raises nothing; one whose record is not read yet waits.
  const childAlarm = createChildAlarmGate<Parameters<typeof raiseAskAttention>[0]>({
    raise: (alarm, deferred) => {
      if (deferred) applyAndNotify(() => { session.attention = true; });
      else session.attention = true;
      raiseAskAttention(alarm);
    },
    stillAsking: () => !disposed && conv.pending.some((p) => p.kind === 'question' || p.kind === 'plan'),
  });

  // ── Phone: is this chat on screen (the server's push suppression, D2) ──────────────────
  let onScreen = false;
  function sendVisibility(): void {
    if (!isMacPhoneSurface() || ws.readyState !== WebSocket.OPEN) return;
    const visible = onScreen && typeof document !== 'undefined' && document.visibilityState === 'visible';
    try { ws.send(JSON.stringify({ type: 'visibility', visible })); } catch { /* the next open says it again */ }
  }
  const onPageVisibility = () => sendVisibility();
  if (isMacPhoneSurface() && typeof document !== 'undefined') document.addEventListener('visibilitychange', onPageVisibility);

  /** The pane's teammate poll says one runs (see `agentsWorking`). */
  let teammatesWorking = false;
  const session: ChatSession = {
    id, bypass, kind: 'chat', claudeId, container,
    status: 'connecting',
    handedOver: false,
    setOnScreen: (v: boolean) => { onScreen = v; sendVisibility(); },
    opened: false,
    // Busy from the first instant when the SERVER submits the opening prompt: the turn is
    // running before any frame arrives, so the working indicator, the dock chip and the
    // "don't inject into a busy session" guards must all see it (a spawn with no prompt
    // stays idle — it is genuinely waiting for the user).
    busy: serverSubmitsPrompt, asking: false, attention: false, minimized: false, seen: false,
    get agentsWorking() { return teammatesWorking || agentRunRunning(conv.subAgents); },
    // An exited process holds nothing any more: a run its exit never settled is no wait (a
    // queued restart must still happen once it is gone).
    get agentWork() { return !conv.exited && (teammatesWorking || agentRunRunning(conv.subAgents)); },
    superChild: false,
    capabilities: [],
    model,
    effort,
    mode,
    agent,
    tool: chatToolFor(claudeId),
    superMirror,
    accountId,
    adoptLaunch: (l) => {
      // A read-only field changes here alone: the process was started with these, this object was not.
      Object.assign(session, {
        bypass: l.bypass, ...(l.mode ? { mode: l.mode } : {}), ...(l.agent ? { agent: l.agent } : {}),
        ...(l.model ? { model: l.model } : {}), ...(l.effort ? { effort: l.effort } : {}), ...(l.account ? { accountId: l.account } : {}),
      });
      if (l.model) modelParam = `&model=${encodeURIComponent(l.model)}` + chatModelSourceParam(claudeId);
      if (l.effort) effortParam = `&effort=${encodeURIComponent(l.effort)}`;
      if (l.mode) modeParam = l.mode !== DEFAULT_CHAT_MODE ? `&mode=${encodeURIComponent(l.mode)}` : '';
      if (l.account) accountParam = `&account=${encodeURIComponent(l.account)}`;
      if (l.agent) agentParam = `&chatAgent=${encodeURIComponent(l.agent)}`;
    },
    ensureOpen: () => { /* no DOM-open step — the AgentSurface portal mount IS "open" */ },
    // No terminal grid to refit — the transcript's equivalent is "you were just moved or
    // resized; put the view back where it belongs" (see `setTranscriptRepin`).
    fitAndResize: () => { transcriptRepin?.(); },
    applyZoom,
    sendText,
    syncDraft,
    clearDraftEpochReason,
    dismissBranchNotice,
    dismissHandoff,
    dismissAccountSwitch,
    noteAccountSwitch,
    focus: () => { softFocus(focusTarget); },
    dispose,
    subscribe,
    getModel: () => conv,
    mcp: null,
    mcpAuth: {},
    mcpVersion: 0,
    offeredTitle: null,
    mcpConnect: (name: string) => mcpAction('mcpConnect', name),
    mcpReconnect: (name: string) => mcpAction('mcpReconnect', name),
    mcpRefresh: () => { sendControl({ type: 'mcpRefresh' }); },
    send,
    steer,
    canSteer: steerable,
    enqueue,
    pauseQueue,
    editQueued,
    removeQueued,
    sendQueuedNow,
    flushQueue,
    answer,
    answerQuestion,
    reconnectSoon,
    retryIfWaiting,
    setCommandHandler,
    setOwnerWordsHook,
    setWindowHandler,
    setParkHandler,
    markFocus,
    hasLiveWork,
    liveWorkError,
    setSuperHandler,
    onSuper,
    superDigest: null,
    onSuperDigest,
    setSuperChild: (on: boolean | null) => {
      childAlarm.set(on);
      session.superChild = childAlarm.child;
    },
    setDraftListener: (fn) => { draftListener = fn; },
    setAboutHeader: (fn) => { aboutHeader = fn; },
    interrupt,
    bargeInSpeech,
    armSpoken: (text: string) => { spokenNext = text.trim() || null; },
    armVoiceTake: (text: string, ref: string) => {
      const clean = text.trim();
      if (!clean || !/^vt_[0-9a-f]{32}$/.test(ref)) return;
      voiceTakes.set(clean, ref);
      while (voiceTakes.size > 8) voiceTakes.delete(voiceTakes.keys().next().value as string);
    },
    typedAt: () => lastTypedAt,
    onSpeaking,
    onSpokenChunk,
    onPresent,
    setModel,
    setEffort,
    setContextHandoff,
    setPermissionMode,
    stopTask,
    rewind,
    retry,
    alwaysAllow,
    loadEarlier,
    loadOlderHistory: () => { void loadOlderPage(); },
    retryHistory: () => {
      if (!conv.historyFailed) return;
      applyAndNotify(() => { conv = { ...conv, historyFailed: undefined }; });
      askHistoryNow?.();
    },
    clearAttention,
    setAgentsWorking,
    setFocusTarget: (el) => { focusTarget = el; },
    setTranscriptRepin: (fn) => { transcriptRepin = fn; },
  };

  // ── Coarse-transition notification (see file header) ──────────────────────────────
  function snapshot() {
    return { busy: session.busy, asking: session.asking, status: session.status, attention: session.attention };
  }
  /**
   * @param coalesce Whether this mutation may ride the next animation frame instead of
   *   committing now. Only the socket's own reducer ever passes `true`, and only for an
   *   event {@link isUrgentChatEvent} cleared as high-frequency — every user-initiated
   *   mutation (send, answer, rewind, a dropped file) keeps the default and paints
   *   synchronously, so an optimistic bubble is never a frame late.
   */
  function applyAndNotify(mutate: () => void, coalesce = false): void {
    const before = snapshot();
    mutate();
    persistParked();
    // The turn clock starts on the busy edge and stops when the turn settles. Derived here
    // rather than in each reducer arm so EVERY path that flips busy (send, block-start, an
    // assistant frame with no deltas, result, exit, error, socket close) gets it for free.
    if (before.busy !== session.busy) {
      conv = { ...conv, turnStartedAt: session.busy ? Date.now() : undefined };
    }
    const after = snapshot();
    const coarseChanged = before.busy !== after.busy || before.asking !== after.asking
      || before.status !== after.status || before.attention !== after.attention;
    // A coarse flip is the session becoming busy/idle/asking/closed — the surface's dock
    // chips and the pane's own working indicator both turn on it, so it paints NOW no matter
    // how the caller classified the event. This is also the backstop the urgency table
    // leans on: an unrecognised high-frequency arm that nonetheless moves the turn's state
    // can't be deferred, whatever `coalesce` says.
    if (coalesce && !coarseChanged) renderFlush.schedule();
    else renderFlush.flush();
    if (coarseChanged) notify();
  }

  function subscribe(cb: () => void): () => void {
    subscribers.add(cb);
    return () => { subscribers.delete(cb); };
  }

  /**
   * Push a card that ASKS the user something directly — a question or a plan to approve —
   * onto `pending`, raising the user only on the edge where none was pending before.
   *
   * `others` is `pending` already stripped of this `requestId` (a re-sent request replaces
   * its own card rather than stacking a twin). Shared by both arms so the two can never
   * drift on which edge counts: a plan landing while a question is open must not chime a
   * second time, and vice versa — it is one interruption, not two.
   */
  /** Drop every PERMISSION card whose `toolUseId` is in `ids`: its tool already has a result,
   *  so the CLI no longer waits on it. A question or plan card carries no tool_use id and is
   *  never dropped here. */
  function dropSettledPermissions(ids: readonly string[]): void {
    if (ids.length === 0) return;
    const pending = conv.pending.filter((p) => !(p.kind === 'permission' && !!p.toolUseId && ids.includes(p.toolUseId)));
    if (pending.length === conv.pending.length) return;
    conv = { ...conv, pending };
    session.asking = conv.pending.length > 0;
  }

  function pushAsk(others: PendingItem[], entry: PendingQuestion | PendingPlan): void {
    const hadAskBefore = conv.pending.some((p) => p.kind === 'question' || p.kind === 'plan');
    conv = { ...conv, pending: [...others, entry] };
    session.asking = conv.pending.length > 0;
    // A handed-over Super Agent's child is quiet (D16): its queue decides what reaches the
    // owner and raises the ONE alarm itself, so nothing here chimes, banners, bounces or badges.
    if (!hadAskBefore) {
      // Chat is the one surface that can put the actual words in the banner: the ask
      // arrives as structured JSON, so what the notification shows is what the card shows.
      // `source` is this session's own VAULT: it is what the chip strip keys a background
      // project's alarm off, so a title here would silence the wrong project's chip.
      // `sessionId` makes the banner a link to THIS chat tab. `notch`: the notch's glance
      // lists this chat's question, so an open notch takes it instead of a banner.
      childAlarm.ask({ source: vault, detail: askSummary(entry), sessionId: session.claudeId, notch: true });
    }
  }

  function applyZoom(zoom: number): void {
    try { container.style.setProperty('--chat-zoom', String(zoom > 0 ? zoom : 1)); } catch { /* detached */ }
  }

  function sendText(data: string): void {
    if (!data) return;
    // Bumping draftEpoch makes the composer ADOPT the appended draft — an external insert
    // (file drop, page-level skill chip) reaches the visible textarea, not just the model.
    // Safe because `syncDraft` keeps the model mirroring the textarea on every keystroke,
    // so append-then-adopt can never lose free-typed text.
    conv = { ...conv, draft: conv.draft + data, draftEpoch: conv.draftEpoch + 1, draftEpochReason: 'external' };
    renderFlush.flush();
  }

  function clearDraftEpochReason(): void {
    if (conv.draftEpochReason === 'rewind') conv = { ...conv, draftEpochReason: 'external' };
  }

  function syncDraft(text: string): void {
    // Mirror only — no subscriber fire (a per-keystroke transcript re-render buys nothing)
    // and no epoch bump (the textarea already shows this text; adoption would be a no-op).
    conv = { ...conv, draft: text };
    lastTypedAt = Date.now();
    try { draftListener?.(text); } catch { /* a listener never breaks typing */ }
  }

  function dismissHandoff(): void {
    if (!conv.handoff || conv.handoff.dismissed) return;
    conv = { ...conv, handoff: { ...conv.handoff, dismissed: true } };
    renderFlush.flush();
  }

  function dismissBranchNotice(): void {
    if (!conv.branchNotice) return;
    conv = { ...conv, branchNotice: undefined };
    renderFlush.flush();
  }

  function dismissAccountSwitch(): void {
    if (!conv.accountSwitch || conv.accountSwitch.dismissed) return;
    // MARKED, NOT DELETED. `AgentSurface.armAccountSwitch` reads this same field to perform
    // the restart, and the restart can still be waiting for a turn boundary when the reader
    // closes the card — deleting it there cancelled the switch and took the held message with
    // it. The banner reads `dismissed`; the restart does not.
    conv = {
      ...conv,
      accountSwitch: { ...conv.accountSwitch, dismissed: true },
      accountSwitchDismissed: accountSwitchKey(conv.accountSwitch),
    };
    renderFlush.flush();
  }

  function noteAccountSwitch(
    move: NonNullable<ConversationModel['accountSwitch']>,
    /** The dismissal carried from the session this one replaces, so a notice the reader
     *  closed before the restart landed does not come back on the other side of it. */
    dismissed?: string,
  ): void {
    // The held texts are dropped on the way in: on THIS session they have already been
    // resubmitted, so keeping them would invite a second send.
    const { pendingText: _drop, pendingTexts: _dropAll, ...rest } = move;
    const closed = dismissed ?? conv.accountSwitchDismissed;
    // The carried `at` counted the OLD session's items; on this one the switch happened
    // before anything it holds, which is wherever its own transcript stands now.
    const anchored = { ...rest, at: conv.items.length };
    conv = {
      ...conv,
      accountSwitch: closed === accountSwitchKey(rest) ? { ...anchored, dismissed: true } : anchored,
      ...(closed === undefined ? {} : { accountSwitchDismissed: closed }),
    };
    renderFlush.flush();
  }

  /** The window a reading divides by: Claude's own rule, or what another tool's run sent (null = unknown). */
  function windowFor(used: number, model: string | undefined, sent: number | null | undefined): number | null {
    return sent ?? (isDefaultTool(session.tool) ? contextLimitFor(used, model) : null);
  }

  // ── Reducer: one parsed ChatEvent → conversation model + derived-state mutation ────
  function applyEvent(ev: ChatEvent): void {
    // Every assistant frame restates the whole turn's token footprint, so the LAST one to
    // arrive is how full the window is right now — reduced here, before the per-kind arms,
    // so all three assistant event kinds feed the meter without repeating themselves.
    const usage = 'turnUsage' in ev ? ev.turnUsage : undefined;
    if (usage) {
      turnTrace.usage(vault, { input: usage.input, cacheRead: usage.cacheRead, cacheCreation: usage.cacheCreation, model: usage.model });
      conv = { ...conv, context: contextReading(usage.total, windowFor(usage.total, usage.model ?? session.model, usage.window)) };
    }
    switch (ev.kind) {
      case 'init': {
        session.opened = true;
        if (ev.capabilities) session.capabilities = ev.capabilities;
        if (ev.model) session.model = ev.model;
        conv = {
          ...conv,
          capabilities: ev.capabilities ?? conv.capabilities,
          model: ev.model ?? conv.model,
          permissionMode: ev.permissionMode ?? conv.permissionMode,
          // Kept from the PREVIOUS init if this one omits it: the CLI re-emits `system:init`
          // after a live `set_model`, and dropping the command list on that re-emit would
          // silently kill the composer's `/` menu mid-conversation.
          slashCommands: ev.slashCommands ?? conv.slashCommands,
        };
        return;
      }
      case 'account-active': {
        conv = { ...conv, activeAccountId: ev.accountId };
        return;
      }
      case 'app-chat': {
        session.appChat = true;
        return;
      }
      case 'slash-commands': {
        // The server's cached list, replayed at connect. A real `init` later in this stream
        // carries the same field and overwrites it — same source either way.
        conv = { ...conv, slashCommands: ev.commands };
        return;
      }
      case 'block-start': {
        session.busy = true;
        if (ev.blockType === 'text') {
          const item: ChatTextItem = { kind: 'text', id: nextItemId(), index: ev.index, text: '', done: false, ts: Date.now() };
          openBlocksByIndex.set(ev.index, conv.items.length);
          conv = { ...conv, items: [...conv.items, item] };
        } else if (ev.blockType === 'thinking') {
          const item: ChatThinkingItem = { kind: 'thinking', id: nextItemId(), index: ev.index, text: '', done: false, ts: Date.now() };
          openBlocksByIndex.set(ev.index, conv.items.length);
          conv = { ...conv, items: [...conv.items, item] };
        } else if (ev.blockType === 'tool_use') {
          // Authoritative name/input arrives via `assistant-tool-use` (see file header) —
          // this only opens a running placeholder if one doesn't already exist.
          // A sub-agent's block never reaches here today (chatProtocol drops sidechain
          // stream_events whole, because `index` is per-message and would collide), but the
          // guard is repeated so the "no sub-agent tool in the parent transcript" invariant
          // holds in the reducer itself, not only upstream.
          if (ev.parentToolUseId) return;
          const toolUseId = ev.toolUseId ?? nextItemId();
          const existingPos = toolCardPos.get(toolUseId);
          if (existingPos === undefined) {
            const item: ChatToolItem = {
              kind: 'tool', id: nextItemId(), toolUseId, name: ev.toolName ?? '', input: ev.toolInput,
              status: 'running', startedAt: Date.now(),
            };
            openBlocksByIndex.set(ev.index, conv.items.length);
            toolCardPos.set(toolUseId, conv.items.length);
            conv = { ...conv, items: [...conv.items, item] };
          } else {
            openBlocksByIndex.set(ev.index, existingPos);
          }
        }
        return;
      }
      case 'text-delta':
      case 'thinking-delta': {
        turnTrace.mark(vault, 'firstToken');
        if (ev.kind === 'text-delta') turnTrace.mark(vault, 'firstText');
        const pos = openBlocksByIndex.get(ev.index);
        if (pos === undefined) return; // delta for a block we never saw start — drop safely
        const items = conv.items.slice();
        const cur = items[pos];
        if (cur && (cur.kind === 'text' || cur.kind === 'thinking')) {
          const next = cur.kind === 'text' ? cueBody(cur.id, rawOf(cur.id, cur.text) + ev.text) : cur.text + ev.text;
          items[pos] = cur.kind === 'text' ? withReplyTo({ ...cur, text: next }) : { ...cur, text: next };
          conv = { ...conv, items };
          // Fed live, so speech starts on the first closed sentence rather than at the end of
          // the turn. Thinking is never spoken.
          if (cur.kind === 'text') { speakTail(cur.id, next); presentBlock(cur.id, next); }
        }
        return;
      }
      case 'block-stop': {
        const pos = openBlocksByIndex.get(ev.index);
        openBlocksByIndex.delete(ev.index);
        if (pos === undefined) return;
        const items = conv.items.slice();
        const cur = items[pos];
        if (cur && (cur.kind === 'text' || cur.kind === 'thinking')) {
          items[pos] = { ...cur, done: true };
          conv = { ...conv, items };
          // A block's end is a sentence's end: speak what the chunker held (`endBlock`).
          if (cur.kind === 'text') speech?.endBlock();
        }
        return;
      }
      case 'assistant-tool-use': {
        session.busy = true;
        if (!ev.parentToolUseId) turnTrace.toolUse(vault);
        // Its browser steps, a sub-agent's too (one browser per process), feed the browser card's
        // action line and "Son adımlar" (browserLiveStore's activity), never the transcript.
        if (isBrowserTool(ev.name)) pushBrowserAction(session.id, { id: ev.toolUseId, tool: ev.name, input: isPlainInput(ev.input) ? ev.input : {}, at: Date.now() });
        // A SUB-AGENT's own tool call. The CLI streams these to the parent (spike-verified),
        // but they are the sub-agent's work, not this conversation's: the run is already
        // represented by ONE `SubAgentCard` row whose live `activity` says what it is doing,
        // and its step-by-step is what drilling in shows. Rendering them here put three
        // parallel agents' Reads and Bashes into the main transcript with nothing marking
        // whose they were — the isolation the user dispatched them for, undone in the UI.
        if (ev.parentToolUseId) {
          // ...except that a sub-agent's BROWSER call drives this chat's own browser (one MCP
          // server per process), which the owner must be able to watch: its Agent call is
          // marked, and that card hosts the live view (`lastBrowserToolId`).
          const parentPos = isBrowserTool(ev.name) ? toolCardPos.get(ev.parentToolUseId) : undefined;
          const parent = parentPos !== undefined ? conv.items[parentPos] : undefined;
          if (parentPos !== undefined && parent && parent.kind === 'tool' && !parent.browses) {
            const items = conv.items.slice();
            items[parentPos] = { ...parent, browses: true };
            conv = { ...conv, items };
          }
          return;
        }
        const existingPos = toolCardPos.get(ev.toolUseId);
        if (existingPos !== undefined) {
          const items = conv.items.slice();
          const cur = items[existingPos];
          if (cur && cur.kind === 'tool') {
            items[existingPos] = { ...cur, name: ev.name, input: ev.input };
            conv = { ...conv, items };
          }
        } else {
          const item: ChatToolItem = {
            kind: 'tool', id: nextItemId(), toolUseId: ev.toolUseId, name: ev.name, input: ev.input,
            status: 'running', startedAt: Date.now(),
          };
          toolCardPos.set(ev.toolUseId, conv.items.length);
          conv = { ...conv, items: [...conv.items, item] };
        }
        return;
      }
      case 'assistant-text':
      case 'assistant-thinking': {
        // A short block can arrive with no deltas at all; its full echo is then the first text.
        if (ev.kind === 'assistant-text' && !ev.synthetic && !ev.parentToolUseId) turnTrace.mark(vault, 'firstText');
        // The authoritative full-block echo (see chatProtocol.ts's fromAssistant note): the
        // CLI can emit NO deltas at all for a short block, so the still-streaming item is
        // upgraded to the complete text here. If no item of this kind is open (a synthetic
        // local-command reply, or a spawn without partial messages), append a finished one —
        // unless the last finished item of this kind already carries this exact text (the
        // echo raced AFTER block-stop; appending would duplicate the streamed bubble).
        const kind = ev.kind === 'assistant-text' ? 'text' : 'thinking';
        // A SUB-AGENT's own text block, guarded the way the tool arms at the two `case`s
        // above already are. Until `parentToolUseId` was attached to this event
        // (chatProtocol.ts's `fromAssistant`, text branch) this arm had no way to ask the
        // question, so a sub-agent's prose arriving as a top-level `assistant` frame landed
        // in the main transcript unattributed. Assistant mode raises the stakes rather than
        // creating them: the speech queue reads text items, so an unguarded one would be read
        // ALOUD as this conversation's own words, interleaved with the real turn.
        //
        // Scoped to `assistant-text` on purpose. The thinking arm shares this code path but
        // not the exposure — thinking is never spoken — and widening the guard to it would
        // change what the transcript renders for a reason this work has not established.
        if (ev.kind === 'assistant-text' && ev.parentToolUseId) return;
        if (!(ev.kind === 'assistant-text' && ev.synthetic)) session.busy = true;
        // A narration (words to the owner the CLI streamed as a thinking block, lib/narration.ts):
        // the still-open thinking item it streamed into becomes this text, never a second copy.
        if (ev.kind === 'assistant-text' && ev.narration) {
          const at = conv.items.length - 1 - [...conv.items].reverse().findIndex((it) => it.kind === 'thinking' && (!it.done || it.text.trim() === ev.text));
          if (at < conv.items.length) {
            const cur = conv.items[at] as ChatThinkingItem;
            const items = conv.items.slice();
            const made = withReplyTo({ kind: 'text', id: cur.id, index: cur.index, text: cueBody(cur.id, ev.text), done: true, ts: cur.ts } as ChatTextItem);
            items[at] = made;
            conv = { ...conv, items };
            speakTail(made.id, made.text); speech?.endBlock(); presentBlock(made.id, made.text);
            return;
          }
        }
        let pos = -1;
        for (let i = conv.items.length - 1; i >= 0; i--) {
          const it = conv.items[i];
          if (it.kind === kind) { pos = it.done ? -1 : i; break; }
        }
        if (pos >= 0) {
          const items = conv.items.slice();
          const cur = items[pos] as ChatTextItem | ChatThinkingItem;
          const body = kind === 'text' ? cueBody(cur.id, ev.text) : ev.text;
          items[pos] = cur.kind === 'text' ? withReplyTo({ ...cur, text: body }) : { ...cur, text: body };
          conv = { ...conv, items };
          // The echo is the AUTHORITATIVE full block. Only the tail beyond what this item
          // already contributed is spoken, so a reply that DID stream is not read twice.
          if (kind === 'text') { speakTail(cur.id, body); speech?.endBlock(); presentBlock(cur.id, body); }
        } else {
          const last = [...conv.items].reverse().find((it) => it.kind === kind);
          const echoed = kind !== 'text' ? ev.text
            : superView ? splitReplyMark(ev.text).body : mode === 'assistant' ? stripNotchCue(ev.text) : ev.text;
          // A late echo belongs to the same turn: once the owner has written since, the same words
          // are a new reply (a tool refusing twice says it twice), never a duplicate.
          const ownerSince = !!last && conv.items.slice(conv.items.lastIndexOf(last) + 1).some((it) => it.kind === 'user');
          if (last && !ownerSince && (last as ChatTextItem | ChatThinkingItem).text === echoed) return;
          // The full echo of a block the turn's end cut short: it replaces that block in place,
          // never a second copy. Only the cut block itself (written, and nothing of his after
          // it), so a later turn's echo never lands on an old one. Not spoken: its turn is over.
          const at = last ? conv.items.lastIndexOf(last) : -1;
          if (last && (last as ChatTextItem | ChatThinkingItem).cut && last.kind === kind
            && (last as ChatTextItem | ChatThinkingItem).text && echoed.startsWith((last as ChatTextItem | ChatThinkingItem).text)
            && !conv.items.slice(at + 1).some((it) => it.kind === 'user')) {
            const items = conv.items.slice();
            items[at] = last.kind === 'text' ? withReplyTo({ ...last, text: cueBody(last.id, ev.text) }) : { ...(last as ChatThinkingItem), text: ev.text };
            conv = { ...conv, items };
            return;
          }
          const id = nextItemId();
          const made: ChatTextItem | ChatThinkingItem = {
            kind, id, index: -1, text: kind === 'text' ? cueBody(id, ev.text) : ev.text, done: true, ts: Date.now(),
          };
          const item = made.kind === 'text' ? withReplyTo(made) : made;
          conv = { ...conv, items: [...conv.items, item] };
          // AC8's case: a short reply the CLI sent with NO deltas at all. This is a fresh
          // item that has contributed nothing, so it is spoken in full — once.
          if (kind === 'text') { speakTail(item.id, item.text); speech?.endBlock(); presentBlock(item.id, item.text); }
        }
        return;
      }
      case 'auth-required': {
        // The turn is OVER — it never reached the API. The CLI does send a `result` frame
        // after this one, but clearing busy here too keeps the working indicator from
        // outliving a turn that already failed if that frame is ever dropped. The notice text
        // itself is NOT appended as an assistant bubble: it names a command this surface can't
        // run, so it would read as advice that doesn't work. The banner says what to do
        // instead.
        session.busy = false;
        conv = { ...conv, authRequired: { text: ev.text } };
        clearResubmit();
        return;
      }
      case 'auth-changed': {
        // Recorded, NOT acted on — and `busy` is deliberately untouched. A turn that is
        // already in flight was authorized by the old credentials and will finish on them;
        // interrupting it here would throw away work to save nothing (the restart has to
        // wait for a turn boundary either way). See `authChanged`'s note and
        // AgentSurface's `armAuthRestart`, which is the half that restarts.
        conv = { ...conv, authChanged: { identity: ev.identity, restart: ev.restart, loggedIn: ev.loggedIn } };
        return;
      }
      case 'account-switch': {
        if (mode === 'super' && ev.pendingSpoken?.length) spokenCarry.set(claudeId, new Set(ev.pendingSpoken));
        // Recorded, NOT acted on here — and `busy` is untouched, exactly as `auth-changed`
        // leaves it. The server HELD the turn before sending this, so nothing is in flight
        // on the old account; `AgentSurface.armAccountSwitch` performs the restart at the
        // turn boundary and resubmits `pendingText`.
        // A notice the reader has already closed does not re-open. The server announces a
        // standing refusal again on later turns and the restart carries the notice onto the
        // session it creates, so the SAME card arrives more than once by design.
        const arrived = {
          switched: ev.switched,
          reason: ev.reason,
          accountId: ev.accountId,
          ...(ev.fromAccountId ? { fromAccountId: ev.fromAccountId } : {}),
        };
        const reclosed = conv.accountSwitchDismissed === accountSwitchKey(arrived);
        // The same notice announced again keeps its place; a new one lands where we are now.
        const prior = conv.accountSwitch;
        const at = prior && prior.at !== undefined && accountSwitchKey(prior) === accountSwitchKey(arrived)
          ? prior.at
          : conv.items.length;
        conv = {
          ...conv,
          accountSwitch: {
            switched: ev.switched,
            reason: ev.reason,
            accountId: ev.accountId,
            ...(reclosed ? { dismissed: true } : {}),
            ...(ev.fromAccountId ? { fromAccountId: ev.fromAccountId } : {}),
            ...(ev.email ? { email: ev.email } : {}),
            ...(ev.organizationName ? { organizationName: ev.organizationName } : {}),
            ...(ev.sessionPercent === undefined ? {} : { sessionPercent: ev.sessionPercent }),
            ...(ev.weeklyPercent === undefined ? {} : { weeklyPercent: ev.weeklyPercent }),
            ...(ev.earliestResetAt === undefined ? {} : { earliestResetAt: ev.earliestResetAt }),
            ...(ev.unmeasured ? { unmeasured: true } : {}),
            ...(ev.rejected ? { rejected: ev.rejected } : {}),
            ...(ev.pendingText ? { pendingText: ev.pendingText } : {}),
            ...(ev.pendingTexts ? { pendingTexts: ev.pendingTexts } : {}),
            // (the spoken ones ride to the restarted session through `spokenCarry`, below)
            ...(ev.turnInFlight === undefined ? {} : { turnInFlight: ev.turnInFlight }),
            at,
          },
        };
        return;
      }
      case 'control-ack': {
        applyControlAck(ev);
        return;
      }
      case 'task-started': {
        // A dispatched sub-agent (state 9) — the frame that carries its IDENTITY (its own
        // text/thinking is never streamed to the parent; see the file header note). Folded in
        // as an upsert keyed by task_id, NOT appended: a backgrounded agent is announced by
        // the `background_tasks_changed` roster FIRST, so the run usually already exists by
        // now and a blind append showed every backgrounded agent twice (see
        // `startSubAgentRun` for the captured frame order).
        session.busy = true;
        const run: SubAgentRun = {
          taskId: ev.taskId,
          toolUseId: ev.toolUseId,
          name: ev.description,
          subagentType: ev.subagentType,
          taskType: ev.taskType,
          // Only a shell task has a command to recover — and recovering it is what lets a
          // backgrounded `claude -p` be presented as the agent it is rather than as an
          // anonymous shell (see chatEntities' `isHeadlessAgentShell`).
          command: ev.taskType === 'local_bash'
            ? bashCommandFor([conv.items, conv.history], ev.toolUseId, ev.description)
            : undefined,
          prompt: ev.prompt,
          status: 'running',
          startedAt: Date.now(),
        };
        conv = { ...conv, subAgents: startSubAgentRun(conv.subAgents, run) };
        return;
      }
      case 'task-updated': {
        const idx = conv.subAgents.findIndex((r) => r.taskId === ev.taskId);
        if (idx === -1) return; // a status patch for a task we never saw start — drop safely
        const runs = conv.subAgents.slice();
        const cur = runs[idx];
        const status = runStatusFrom(ev.status, cur.status);
        runs[idx] = {
          ...cur,
          status,
          // A run that just reached a terminal state needs an end time even when the frame
          // omitted one, or its duration would keep ticking after it stopped.
          endedAt: ev.endTime ?? cur.endedAt ?? (status !== 'running' ? Date.now() : undefined),
        };
        conv = { ...conv, subAgents: runs };
        return;
      }
      case 'task-progress': {
        // The live heartbeat: what the run is doing now + running usage totals. Its
        // `activity` NEVER touches `name` — the row's title is what the task was dispatched
        // as, not the step it happens to be on.
        const idx = conv.subAgents.findIndex((r) => r.taskId === ev.taskId);
        if (idx === -1) return; // progress for a task we never saw start — drop safely
        const runs = conv.subAgents.slice();
        const cur = runs[idx];
        runs[idx] = {
          ...cur,
          toolUseId: cur.toolUseId ?? ev.toolUseId,
          subagentType: cur.subagentType ?? ev.subagentType,
          activity: ev.activity ?? cur.activity,
          lastToolName: ev.lastToolName ?? cur.lastToolName,
          summary: ev.summary ?? cur.summary,
          usage: ev.usage ?? cur.usage,
        };
        conv = { ...conv, subAgents: runs };
        return;
      }
      case 'task-notification': {
        // Final (or progress) report for a sub-agent run: status, summary, usage.
        // `outputFile` is deliberately NOT consumed here (contract C7) — the drill-in
        // transcript is fetched via the server-derived `?subagent=` history route, never
        // from this client-visible path.
        const idx = conv.subAgents.findIndex((r) => r.taskId === ev.taskId);
        if (idx === -1) return;
        const runs = conv.subAgents.slice();
        const cur = runs[idx];
        runs[idx] = {
          ...cur,
          toolUseId: cur.toolUseId ?? ev.toolUseId,
          status: runStatusFrom(ev.status, cur.status),
          summary: ev.summary ?? cur.summary,
          usage: ev.usage ?? cur.usage,
          endedAt: cur.endedAt ?? Date.now(),
        };
        conv = { ...conv, subAgents: runs };
        return;
      }
      case 'background-tasks': {
        // The CLI's authoritative roster of shells STILL RUNNING. Two jobs, and neither is
        // "replace the list" — the roster carries no terminal state and drops a task the
        // moment it ends, so treating it as the source of truth would delete every finished
        // shell (and its still-readable output) from the tray.
        //
        //   1. Adopt a shell we never saw start (its `task_started` was missed, or the
        //      conversation was resumed into a live roster).
        //   2. Reconcile a shell that VANISHED from the roster without ever sending a
        //      terminal frame — reaped with the process, say. Left alone it would spin as
        //      "running" forever, which is the same class of bug as the killed-status
        //      fall-through this arm's `runStatusFrom` fixed.
        const live = new Set(ev.tasks.map((t) => t.taskId));
        const known = new Set(conv.subAgents.map((r) => r.taskId));
        const adopted: SubAgentRun[] = ev.tasks
          .filter((t) => !known.has(t.taskId))
          .map((t) => {
            const taskType = t.taskType ?? 'local_bash';
            return {
              taskId: t.taskId,
              name: t.description ?? 'Background shell',
              taskType,
              // Shell tasks only — the roster also carries `local_agent` entries, and a
              // description-matched command on one of those would be a coincidence, not a
              // fact. No tool_use_id here either, so this often finds nothing: the row then
              // starts as a shell and is promoted the moment `task_started` lands with the id.
              command: taskType === 'local_bash'
                ? bashCommandFor([conv.items, conv.history], undefined, t.description)
                : undefined,
              status: 'running' as const,
              startedAt: Date.now(),
            };
          });
        const reconciled = conv.subAgents.map((r) => (
          // Only ever a SHELL, and only one this roster could have spoken for: an agent run
          // is not tracked here at all, so its absence says nothing.
          r.status === 'running' && r.taskType === 'local_bash' && !live.has(r.taskId)
            ? { ...r, status: 'stopped' as const, endedAt: r.endedAt ?? Date.now() }
            : r
        ));
        if (adopted.length === 0 && reconciled.every((r, i) => r === conv.subAgents[i])) return;
        conv = { ...conv, subAgents: [...reconciled, ...adopted] };
        return;
      }
      case 'request-cancelled': {
        // The CLI withdrew the request (its stdin closed: "Stream closed"): whatever card it
        // drew is dead, of any kind, and answering it would write into nothing.
        if (!conv.pending.some((p) => p.requestId === ev.requestId)) return;
        conv = { ...conv, pending: conv.pending.filter((p) => p.requestId !== ev.requestId) };
        session.asking = conv.pending.length > 0;
        return;
      }
      case 'open-requests': {
        // The server's truth: a card for a request settled anywhere but here (the server's own
        // answer while this window slept, another socket, a turn end) is dead.
        const pending = conv.pending.filter((p) => ev.requestIds.includes(p.requestId));
        if (pending.length === conv.pending.length) return;
        conv = { ...conv, pending };
        session.asking = conv.pending.length > 0;
        return;
      }
      case 'tool-uses-settled': {
        dropSettledPermissions(ev.toolUseIds);
        return;
      }
      case 'tool-result': {
        // A permission card whose tool already got its result is a ghost: the CLI gave up on
        // the request (e.g. 'Stream closed') and told the model. Every id the frame answered
        // counts (parallel tools share one frame), a sub-agent's result included.
        dropSettledPermissions(settledToolUseIds(ev));
        // The card half is skipped for a SUB-AGENT's result (its tool_use was never carded —
        // see the `assistant-tool-use` note). Load-bearing that this skips the whole block and
        // not just the update arm: the `else` below MATERIALIZES a card for an unknown
        // tool_use_id, so suppressing only the tool_use would have turned every sub-agent
        // result into a nameless card holding its raw output — a worse leak than the one it
        // fixed. The correlation below still runs: the parent's own Agent-call result carries
        // no parent_tool_use_id, and a nested dispatch's accounting is still worth stamping.
        if (!ev.parentToolUseId) {
          const pos = toolCardPos.get(ev.toolUseId);
          const cur = pos !== undefined ? conv.items[pos] : undefined;
          if (cur && cur.kind === 'tool') {
            const items = conv.items.slice();
            items[pos!] = { ...cur, status: ev.isError ? 'error' : 'done', result: ev.content, endedAt: Date.now() };
            conv = { ...conv, items };
          } else {
            // A result with no known card (shouldn't happen per the spike's observed frame
            // ordering, but never silently drop a result) — surface a minimal closed card.
            const item: ChatToolItem = {
              kind: 'tool', id: nextItemId(), toolUseId: ev.toolUseId, name: '', input: undefined,
              status: ev.isError ? 'error' : 'done', startedAt: Date.now(), endedAt: Date.now(), result: ev.content,
            };
            toolCardPos.set(ev.toolUseId, conv.items.length);
            conv = { ...conv, items: [...conv.items, item] };
          }
        }
        // Sub-agent correlation (state 9): the spawning tool's own final tool-result is
        // keyed by `toolUseId`, same as any other tool — stamp it onto the matching run
        // too, best-effort (the notification's `summary` already carries the human-facing
        // outcome; this is the raw content for the drill-in's degrade path).
        //
        // The frame's `tool_use_result` sibling rides along here as `agentResult`, and it is
        // the ONLY carrier of the run's model. It arrives on BOTH dispatch modes: for a
        // backgrounded agent (the default) it lands right after `task_started`, so the row
        // gets its model while the run is still going; for a synchronous one it lands at the
        // end with the full accounting. `agentId` is the same value as `task_id`, which is
        // what lets a result find its run even when the tool_use_id didn't match.
        const agentId = ev.agentResult?.agentId;
        const subIdx = conv.subAgents.findIndex((r) => (
          (!!ev.toolUseId && r.toolUseId === ev.toolUseId) || (!!agentId && r.taskId === agentId)
        ));
        if (subIdx !== -1) {
          const runs = conv.subAgents.slice();
          const cur = runs[subIdx];
          const res = ev.agentResult;
          runs[subIdx] = {
            ...cur,
            resultContent: ev.content,
            model: res?.resolvedModel ?? cur.model,
            modelsUsed: res?.modelsUsed ?? cur.modelsUsed,
            // Only the `completed` shape carries totals, and a live `task-progress` frame may
            // already have reported further — so each field defers to whatever is already
            // known rather than overwriting it with an absent value.
            usage: res && (res.totalTokens != null || res.totalToolUseCount != null || res.totalDurationMs != null)
              ? {
                totalTokens: res.totalTokens ?? cur.usage?.totalTokens,
                toolUses: res.totalToolUseCount ?? cur.usage?.toolUses,
                durationMs: res.totalDurationMs ?? cur.usage?.durationMs,
              }
              : cur.usage,
          };
          conv = { ...conv, subAgents: runs };
        }
        return;
      }
      case 'permission-request': {
        // "Always allow this session" (state 6) — auto-answer, no card ever pushed. This gate
        // lives ONLY on this arm: `question`/`plan-review` are structurally distinct ChatEvent
        // kinds (their own cases below) and never reach here. `requiresInteraction` is the
        // third interactive shape — one this parser didn't recognize — and it is exempt for
        // the same reason they are: the CLI asked for a person, so a remembered click on an
        // earlier prompt for the same tool name must not answer on their behalf.
        // Nor a request the CLI marked `suppress_always_allow_rule` (a safety check it runs even
        // in Bypass): an earlier tick on another Bash card must not answer it unseen.
        if (sessionAllow.has(ev.toolName) && !ev.requiresInteraction && !ev.suppressAlwaysAllow) {
          answer(ev.requestId, { behavior: 'allow', updatedInput: ev.input });
          return;
        }
        const pending = conv.pending.filter((p) => p.requestId !== ev.requestId);
        const entry: PendingPermission = {
          kind: 'permission', requestId: ev.requestId, toolName: ev.toolName, displayName: ev.displayName,
          input: ev.input, description: ev.description, suggestions: ev.suggestions, toolUseId: ev.toolUseId,
          ...(ev.decisionReason ? { decisionReason: ev.decisionReason } : {}),
          ...(ev.decisionReasonType ? { decisionReasonType: ev.decisionReasonType } : {}),
          ...(ev.suppressAlwaysAllow ? { suppressAlwaysAllow: true } : {}),
        };
        conv = { ...conv, pending: [...pending, entry] };
        session.asking = conv.pending.length > 0;
        return;
      }
      case 'question': {
        // Attention/chime fire only on a FRESH ask edge (0 pending asks -> 1+) — deliberately
        // narrower than `asking` (which any pending permission also sets): a permission prompt
        // is common even in Auto mode and would make the chime noisy; a direct question is
        // the "the strongest 'needs you' there is" signal (AC5).
        const pending = conv.pending.filter((p) => p.requestId !== ev.requestId);
        const entry: PendingQuestion = {
          kind: 'question', requestId: ev.requestId, toolName: ev.toolName, questions: ev.questions,
          title: ev.title, source: ev.source, input: ev.input,
        };
        pushAsk(pending, entry);
        return;
      }
      case 'plan-review': {
        // The plan Claude wants to act on (ExitPlanMode). Chimes on the same edge a question
        // does — it is the same interruption, and answering it is what leaves plan mode.
        const pending = conv.pending.filter((p) => p.requestId !== ev.requestId);
        const entry: PendingPlan = {
          kind: 'plan', requestId: ev.requestId, toolName: ev.toolName,
          plan: ev.plan, planFilePath: ev.planFilePath, input: ev.input,
        };
        pushAsk(pending, entry);
        return;
      }
      case 'result': {
        turnTrace.mark(vault, 'end');
        conv = {
          ...conv,
          lastResult: { success: ev.success, text: ev.text, costUsd: ev.costUsd, usage: ev.usage, numTurns: ev.numTurns, permissionDenials: ev.permissionDenials },
        };
        session.busy = false;
        closeOpenBlocks();
        // The turn is over, so a trailing partial chunk will never be closed by more text.
        speech?.flushTurn();
        // Finished while the owner was not looking -> flag the dock's attention badge,
        // mirroring agentSession.ts's onSettle (no chime here — only a fresh question chimes).
        // Only an answer to a prompt he typed (okunmadi-sayisi C10): a turn the server or the app
        // opened by itself (a run report, a continue, a super event) tells him nothing new.
        if (!session.seen && !session.attention && turnAnswersOwner(conv.items)) session.attention = true;
        return;
      }
      case 'prompt-echo': {
        // The server auto-submitted an opening prompt for us (sleep / brain-resolve /
        // delegate). Render it as the first user message so the transcript shows what the
        // agent was actually asked — chat has no visible readline the way the terminal does,
        // so without this the run looks like it started from nothing. Idempotent: a repeat
        // echo (reconnect) that matches the item we already hold is dropped rather than
        // stacking a duplicate bubble.
        const last = conv.items[conv.items.length - 1];
        if (last?.kind === 'user' && last.text === ev.text) return;
        const echoed: ChatUserItem = { kind: 'user', id: nextItemId(), text: ev.text, ts: Date.now(), serverPrompt: true };
        conv = { ...conv, items: [...conv.items, echoed] };
        // The turn is already in flight server-side — keep the working indicator honest even
        // if the CLI's first frame is still seconds away (hooks, spawn).
        session.busy = true;
        return;
      }
      case 'meta-exit': {
        session.busy = false;
        // The process is gone: a spoken turn it was answering ends with it.
        voiceTurn = false;
        closeOpenBlocks();
        // Distinguishes a real process exit from a network drop (ws.onclose/onerror never
        // set this) so the Session-ended banner shows only for the former.
        conv = { ...conv, exited: { code: ev.code } };
        return;
      }
      case 'context-handoff': {
        // Server truth, not a click. Never touches `busy`: like `branch-start`, this frame
        // says nothing about whether a turn is running.
        conv = { ...conv, contextHandoff: ev.state };
        return;
      }
      case 'handoff-progress': {
        // Never touches `busy`: the server opened the rotation's turns itself and the stream's
        // own frames report them. A replay of the run the reader already closed stays closed.
        // Every stage of one run keeps the place its first frame landed at.
        const same = conv.handoff?.id === ev.run.id ? conv.handoff : undefined;
        const keep = same?.dismissed;
        const at = same?.at ?? conv.items.length;
        conv = { ...conv, handoff: { ...ev.run, ...(keep ? { dismissed: true } : {}), at } };
        return;
      }
      case 'branch-start': {
        // Never touches `busy`: this frame is sent at connect time, alongside the slash-command
        // replay, and says nothing about whether a turn is running.
        conv = { ...conv, branchNotice: { tone: ev.tone, message: ev.message, at: conv.items.length } };
        return;
      }
      case 'meta-error': {
        // Also clears busy (beyond the literal "result/meta-exit" wording) — leaving busy
        // stuck true on a spawn/relay error would strand the composer disabled forever.
        session.busy = false;
        closeOpenBlocks();
        conv = { ...conv, lastError: ev.message, lastErrorAt: conv.items.length };
        return;
      }
      case 'compact-start': {
        session.busy = true;
        const item: ChatCompactItem = { kind: 'compact', id: nextItemId(), status: 'running', ts: Date.now() };
        conv = { ...conv, items: [...conv.items, item] };
        return;
      }
      case 'compact-failed': {
        const at = lastCompactIndex(conv.items, (c) => c.status === 'running');
        if (at < 0) return;
        const items = conv.items.slice();
        items[at] = { ...(items[at] as ChatCompactItem), status: 'error' };
        conv = { ...conv, items };
        return;
      }
      case 'compact-boundary': {
        // Fills the card `compact-start` opened; an auto-compaction the stream never announced
        // (or one that started before this socket) opens its own.
        const at = lastCompactIndex(conv.items, (c) => c.status === 'running');
        const base: ChatCompactItem = at >= 0
          ? conv.items[at] as ChatCompactItem
          : { kind: 'compact', id: nextItemId(), status: 'running', ts: Date.now() };
        const done: ChatCompactItem = { ...base, status: 'done', trigger: ev.trigger, preTokens: ev.preTokens, postTokens: ev.postTokens };
        const items = conv.items.slice();
        if (at >= 0) items[at] = done; else items.push(done);
        // The meter would otherwise keep showing the pre-compaction window until the next turn.
        const context = conv.context && ev.postTokens !== undefined
          ? contextReading(ev.postTokens, conv.context.limit)
          : conv.context;
        conv = { ...conv, items, context };
        return;
      }
      case 'compact-summary': {
        const at = lastCompactIndex(conv.items, (c) => c.summary === undefined);
        const summary = compactSummaryBody(ev.text);
        const items = conv.items.slice();
        if (at >= 0) items[at] = { ...(items[at] as ChatCompactItem), status: 'done', summary };
        else items.push({ kind: 'compact', id: nextItemId(), status: 'done', ts: Date.now(), summary });
        conv = { ...conv, items };
        return;
      }
      case 'fallback': {
        const prior = conv.fallbacks ?? [];
        const at = conv.items.length;
        // A reattach can replay the frame: the same step at the same place is drawn once.
        const key = JSON.stringify(ev.frame);
        if (prior.some((f) => f.at === at && JSON.stringify(f.frame) === key)) return;
        conv = { ...conv, fallbacks: [...prior, { at, frame: ev.frame }] };
        return;
      }
      case 'ignored':
      default:
        return;
    }
  }

  // ── Socket lifecycle: a dropped socket RECONNECTS, it does not end the session ─────
  //
  // On a phone the socket drops all the time (screen lock, background tab, Wi-Fi ↔ cellular,
  // the cloud's port forwarder dropping or hanging a request), so a close is the NORMAL case.
  // The server detaches the live `claude` child instead of ending it (agent-chat-live.ts),
  // and this side reconnects with `reattach=1` on the backoff below, with no Resume tap; what
  // streamed while away is replayed from chat-history. The Session-ended banner (status
  // `closed`) is kept for a REAL end: the process exited, or the server refused the session.
  /** How many reconnects have been tried since the socket was last open. */
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAttemptAt = Date.now();
  /** Bounds how long an account switch's held, already-sent rows stay out of sight
   *  (see `enqueue`). */
  let resubmitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bounds how long his sends waiting on the wire stay his bubbles (`outbox`, see `enqueue`). */
  let outboxTimer: ReturnType<typeof setTimeout> | null = null;
  /** When each outbox row started waiting here: every row gets the full bound from its own start. */
  const outboxSince = new Map<string, number>();
  // Rows restored from the parked store come back as his bubbles: the same bound from now.
  if (conv.queued.some((q) => q.outbox)) armOutboxBound();
  /** Arms the backoff reset once an open has lasted {@link STABLE_OPEN_MS}. */
  let stableTimer: ReturnType<typeof setTimeout> | null = null;
  /** How the current attempt attaches: a replacement for a hung one must ask the same way,
   *  or a "Buraya al" (evicting) attempt would come back passive and be refused 4409. */
  let attemptHow: typeof REATTACH_EVICT | typeof REATTACH_PASSIVE = REATTACH_PASSIVE;
  /** The current attempt is itself the replacement for one a tap gave up on: it is never
   *  abandoned in turn, so taps can never starve a slow but healthy upgrade. */
  let attemptAbandoned = false;
  /** The server reported an error on the current socket — the close that follows is an end
   *  (a spawn failure, an account refusal, a conversation held elsewhere), not a drop. */
  let sawServerError = false;
  /** This socket is a reconnect: its open edge replays what was missed. */
  let isReconnect = false;
  /** When the page went out of sight (null while on screen): a return's check needs how long. */
  let hiddenAt: number | null = typeof document !== 'undefined' && document.visibilityState === 'hidden' ? Date.now() : null;
  /** The last return to the screen that acted (a drop right after it reconnects at once). */
  let lastReturnAt = 0;
  /** A return's liveness check is in flight on the current socket (see `verifySocket`). */
  let verifying = false;
  let verifyTimer: ReturnType<typeof setTimeout> | null = null;
  let verifySeq = 0;
  /** The ping the running check waits on: an older one's late answer proves nothing about now. */
  let verifyN = 0;
  /** The socket opened beside one that has not answered a return's check yet. */
  let rival: WebSocket | null = null;
  /** Rivals of this check that failed: the backoff's rung for the next. */
  let rivalTries = 0;
  /** What he did while the socket was under its check (a card's answer, Stop), by key: written the
   *  moment a socket carries the chat, never into one that may be dead. */
  const whenReady = new Map<string, () => void>();
  /** His messages the server has not answered for yet, oldest first: the socket may have died with
   *  them inside (iOS tells a frozen page of an open whose socket is long gone). */
  const unheard = new Map<string, Record<string, unknown>>();
  /** Said again on the socket that carries the chat now, under the same id: taken once. */
  function sayUnheard(): void {
    for (const frame of unheard.values()) { try { ws.send(JSON.stringify({ ...frame, type: SAY_AGAIN })); } catch { return; } }
  }
  function runWhenReady(): void {
    const due = [...whenReady.values()];
    whenReady.clear();
    for (const run of due) run();
  }
  let rivalTimer: ReturnType<typeof setTimeout> | null = null;
  const link = watchLink((lost) => {
    if (disposed || !!session.linkLost === lost) return;
    applyAndNotify(() => { session.linkLost = lost; });
  });
  link.down(); // the first open is a wait like any other
  /** The socket can take a frame now: open, and not under a return's liveness check. */
  const socketReady = (): boolean => ws.readyState === WebSocket.OPEN && !verifying;

  function clearConnectTimer(): void {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
  }

  function clearStableTimer(): void {
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
  }

  /** Is `sock` the socket this session currently owns? A late event from an abandoned attempt
   *  must change nothing. */
  const isCurrentSocket = (sock: WebSocket): boolean => sock === ws;

  /** Wire one socket attempt. The parameter is named `ws` on purpose: inside, it is the
   *  attempt being wired, which may already have been superseded by the time it fires. */
  function bindSocket(ws: WebSocket): void {
    sawServerError = false;
    // A forwarder can hang an upgrade for minutes (W0, 2026-10-03): an attempt that has not
    // opened in time is abandoned, and its close schedules the next one.
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (isCurrentSocket(ws) && ws.readyState !== WebSocket.OPEN) { try { ws.close(); } catch { /* gone */ } }
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      if (!isCurrentSocket(ws)) return;
      clearConnectTimer();
      onSocketOpen();
    };
    ws.onmessage = (e) => { if (isCurrentSocket(ws)) onSocketMessage(e); };
    // Every error is followed by a close; the close decides.
    ws.onerror = () => { /* see onclose */ };
    ws.onclose = (e: CloseEvent) => { if (isCurrentSocket(ws)) onSocketClosed(e?.code ?? 0); };
  }

  /** The current socket carries the chat from here (its own open, or a rival taking over). */
  function onSocketOpen(): void {
    // NOT reset here: only an open that lasts climbs back down the backoff.
    clearStableTimer();
    stableTimer = setTimeout(() => { stableTimer = null; if (!disposed) reconnectAttempt = 0; }, STABLE_OPEN_MS);
    recordPhoneEvent('open', claudeId);
    link.up();
    applyAndNotify(() => { session.status = 'open'; session.linkLost = false; });
    // The page picked THIS socket: the server moves the chat off the page's older one on its first
    // frame and not before (`passiveAdopt`), so the two never choose differently.
    if (isReconnect) { try { ws.send(JSON.stringify({ type: APP_PING, n: ++verifySeq })); } catch { /* the close decides */ } }
    if (isReconnect) void replayMissed();
    sayUnheard();
    runWhenReady();
    // THE OPEN EDGE IS A DRAIN EDGE. Until this fires, `writeUser` refuses every frame
    // (`readyState !== OPEN`) — so anything queued before the socket came up would sit there
    // until the NEXT inbound frame happened to call `maybeFlushQueue`, and a session whose
    // first turn has not started yet may wait a long time for one. The account-switch restart
    // is the caller that made this matter: it hands the held turn to a session that is still
    // connecting, and that turn must go out the moment the wire exists. A reconnect is the
    // same edge: whatever was queued while the socket was away goes out now. Outside the
    // reducer, for the same reason the `onmessage` drain is: a drain SENDS a frame and
    // appends an item, which is a second mutation with its own notify.
    maybeFlushQueue();
    if (commandHandler) declareSurface();
    // Every (re)attach tells the server whether this chat is on the phone's screen.
    sendVisibility();
  }

  function onSocketClosed(code = 0): void {
    // First: a drop before the open settled must not reset the backoff behind its back.
    clearStableTimer();
    clearConnectTimer();
    // A return's check belonged to this socket: its close already answered it. A rival already on
    // its way is the reconnect, so it is kept for the end of this function.
    const onTheWay = rival;
    rival = null;
    endVerify();
    recordPhoneEvent('close', claudeId, { code });
    // A spoken turn's end may be lost with the socket: the server re-announces it on reattach.
    voiceTurn = false;
    const dropOnTheWay = (): void => { if (onTheWay) { try { onTheWay.close(); } catch { /* gone */ } } };
    if (disposed) { dropOnTheWay(); return; }
    // Another screen having this chat open never shuts this one out (owner 2026-12-20): the
    // server joins every screen beside the holder, so a 4409 (a full peer set, a replaced
    // mirror) is just a drop and the loop below reconnects.
    if (code === MAC_CLOSE_HANDED_OVER) {
      dropOnTheWay();
      // A Super Agent child now: this screen only watches it. Reconnecting would get 4403 again.
      applyAndNotify(() => { session.handedOver = true; ended(); clearResubmit(); });
      return;
    }
    if (code === MAC_CLOSE_MODE_ENDED && isMacPhoneSurface()) {
      dropOnTheWay();
      // Hands-free ended (Return, the auto-close): a kept phone stays paired. A reload lets the
      // service worker show the off page (write to the Mac, Uyandır), never the login page.
      try { location.reload(); } catch { /* not a browser */ }
      applyAndNotify(() => { ended(); clearResubmit(); });
      return;
    }
    if (code === MAC_CLOSE_SIGNED_OUT && isMacPhoneSurface()) {
      dropOnTheWay();
      // The phone was signed out ("Hepsini çıkar", a new password, a session device): to the login page.
      try { location.assign('/login?revoked=1'); } catch { /* not a browser */ }
      applyAndNotify(() => { ended(); clearResubmit(); });
      return;
    }
    if (conv.exited || sawServerError) {
      dropOnTheWay();
      applyAndNotify(() => { session.busy = false; session.asking = false; ended(); clearResubmit(); });
      return;
    }
    if (onTheWay && onTheWay.readyState === WebSocket.CONNECTING) {
      attemptAbandoned = false;
      attemptHow = REATTACH_PASSIVE;
      isReconnect = true;
      ws = onTheWay;
      bindSocket(ws);
      link.down();
      if (session.status !== 'connecting') applyAndNotify(() => { session.status = 'connecting'; });
      return;
    }
    scheduleReconnect();
  }

  /** The chat ended: its own banner says so, and no link is waited for any more. */
  function ended(): void {
    session.status = 'closed';
    session.linkLost = false;
    link.up();
  }

  /** Next attempt on the backoff (1, 2, 5, 10, then every 30 s). Never faster: a cloud
   *  tunnel is rate limited, and a locked phone may stay away for hours. `busy` and open
   *  cards are left as they are — the turn may well still be running on the server. */
  function scheduleReconnect(): void {
    if (disposed || reconnectTimer) return;
    // A drop found right after coming back to the screen is the frozen socket's: no wait.
    const delay = reconnectAttempt === 0 && Date.now() - lastReturnAt < RETURN_FAST_MS
      ? 0
      : RECONNECT_BACKOFF_MS[Math.min(reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    link.down();
    if (session.status !== 'connecting') applyAndNotify(() => { session.status = 'connecting'; });
    reconnectTimer = setTimeout(() => { reconnectTimer = null; reconnectNow(); }, delay);
  }

  function reconnectNow(how: typeof REATTACH_EVICT | typeof REATTACH_PASSIVE = REATTACH_PASSIVE): void {
    if (disposed) return;
    clearStableTimer();
    lastAttemptAt = Date.now();
    attemptAbandoned = false;
    attemptHow = how;
    isReconnect = true;
    recordPhoneEvent('attempt', claudeId);
    ws = new WebSocket(reconnectUrl(how));
    bindSocket(ws);
  }


  /** Coming back to the page (unlocking the phone) or regaining the network is the moment a
   *  reconnect is most likely to work, so a pending wait is cut short — at most once per
   *  backoff floor, so this can never turn into polling. */
  function onWake(e?: Event): void {
    if (typeof document === 'undefined') return;
    const now = Date.now();
    // An answer that reaches a frozen page says nothing about the link he comes back to: a check
    // under way counts for nothing once hidden, and asks again on the return.
    if (document.visibilityState === 'hidden') { if (hiddenAt === null) hiddenAt = now; verifyN = 0; return; }
    const hiddenMs = hiddenAt === null ? 0 : now - hiddenAt;
    hiddenAt = null;
    // The time away is not time without a link: the wait is counted from what he can see.
    if (hiddenMs > 0) link.restart();
    const how = returnAction({
      hiddenMs,
      // A page restored from the back-forward cache, or the network coming back, is a return too.
      forced: e?.type === 'online' || (e?.type === 'pageshow' && !!(e as PageTransitionEvent).persisted),
      socket: ws.readyState === WebSocket.OPEN ? 'open' : ws.readyState === WebSocket.CONNECTING ? 'connecting' : 'closed',
      timerPending: !!reconnectTimer,
      sinceAttemptMs: now - lastAttemptAt,
    });
    if (how === 'none') { if (verifying && hiddenMs > 0) askAgain(); return; }
    lastReturnAt = now;
    if (how === 'verify') { verifySocket(); return; }
    if (how === 'replace') { reconnectSoon(); return; }
    // 'reconnect': the wait is cut short, from the backoff's first rung again.
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    reconnectAttempt = 0;
    reconnectNow();
  }
  window.addEventListener('online', onWake);
  window.addEventListener('pageshow', onWake);
  document.addEventListener('visibilitychange', onWake);

  // ── Coming back: is the socket that says OPEN really alive? ──────────────────────
  // iOS freezes a backgrounded app; its socket dies with it but stays `OPEN` until something is
  // written into it, and a message sent then is lost with no error. So on a return the socket is
  // asked (APP_PING); until it answers, nothing is written into it (`socketReady`), a send waits
  // in the queue. No answer in RETURN_RIVAL_MS opens a second socket BESIDE it, and the first of the
  // two that can carry the chat does: a dead socket costs one connect, not a wait and then a
  // connect, and a live one that answers late is kept (2026-12-24: closing it at 2.5 s cut links
  // that were only slow, and put "Connecting…" on screen).
  function endVerify(): void {
    verifying = false;
    if (verifyTimer) { clearTimeout(verifyTimer); verifyTimer = null; }
    dropRival();
  }
  function dropRival(): void {
    if (rivalTimer) { clearTimeout(rivalTimer); rivalTimer = null; }
    const r = rival;
    rival = null;
    if (r) { try { r.close(); } catch { /* gone */ } }
  }
  /** The next rival goes now instead of on the backoff (a tap, a return, the Mac answered). One on
   *  its way is left alone unless it hangs. */
  function rivalNow(): void {
    if (rival && Date.now() - lastAttemptAt <= HUNG_ATTEMPT_MS) return;
    if (verifyTimer) { clearTimeout(verifyTimer); verifyTimer = null; }
    dropRival();
    openRival(ws);
  }
  function openRival(old: WebSocket): void {
    lastAttemptAt = Date.now();
    recordPhoneEvent('attempt', claudeId);
    const r = new WebSocket(reconnectUrl(REATTACH_PASSIVE));
    rival = r;
    /** The rival did not make it. The old socket is still only LATE, so it stays under its check and
     *  another rival goes on the backoff; the chat is not usable meanwhile, and says so in time. */
    const failed = (): void => {
      if (rival !== r) return;
      dropRival();
      if (disposed || !verifying || !isCurrentSocket(old)) return;
      if (session.status !== 'connecting') applyAndNotify(() => { session.status = 'connecting'; });
      const wait = RECONNECT_BACKOFF_MS[Math.min(rivalTries, RECONNECT_BACKOFF_MS.length - 1)];
      rivalTries += 1;
      verifyTimer = setTimeout(() => { verifyTimer = null; openRival(old); }, wait);
    };
    rivalTimer = setTimeout(failed, CONNECT_TIMEOUT_MS);
    r.onopen = () => {
      if (disposed || rival !== r || !isCurrentSocket(old)) { try { r.close(); } catch { /* gone */ } return; }
      rival = null; // it is the chat's socket now: endVerify must not close it
      endVerify();
      clearStableTimer();
      attemptAbandoned = false;
      attemptHow = REATTACH_PASSIVE;
      isReconnect = true;
      ws = r;
      bindSocket(r);
      clearConnectTimer();
      try { old.close(); } catch { /* gone */ }
      onSocketOpen();
    };
    r.onclose = failed;
  }
  /** A check already under way, asked anew: only an answer to THIS question counts from here. */
  function askAgain(): void {
    verifyN = ++verifySeq;
    try { ws.send(JSON.stringify({ type: APP_PING, n: verifyN })); } catch { /* the rival decides */ }
  }
  function verifySocket(): void {
    if (disposed || ws.readyState !== WebSocket.OPEN) return;
    if (verifying) { askAgain(); if (rival || rivalTries > 0) rivalNow(); return; }
    const sock = ws;
    verifying = true;
    rivalTries = 0;
    link.down();
    const n = ++verifySeq;
    verifyN = n;
    try { sock.send(JSON.stringify({ type: APP_PING, n })); } catch { endVerify(); replaceDeadSocket(sock); return; }
    verifyTimer = setTimeout(() => {
      verifyTimer = null;
      if (!verifying || !isCurrentSocket(sock)) return;
      openRival(sock);
    }, RETURN_RIVAL_MS);
  }
  function onAppPong(raw: string): void {
    if (!verifying || !raw.includes(`"n":${verifyN}}`)) return;
    endVerify();
    link.up();
    if (session.linkLost || session.status !== 'open') applyAndNotify(() => { session.linkLost = false; session.status = 'open'; });
    runWhenReady();
    // Whatever was sent while the check ran goes out now.
    maybeFlushQueue();
  }
  /** A socket that cannot even be asked is dead: closed FIRST (a server that still hears it detaches
   *  the chat at once), then a fresh attempt, from the backoff's first rung. */
  function replaceDeadSocket(sock: WebSocket): void {
    if (disposed) return;
    try { sock.close(); } catch { /* gone */ }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    reconnectAttempt = 0;
    link.down();
    if (session.status !== 'connecting') applyAndNotify(() => { session.status = 'connecting'; });
    reconnectNow();
  }

  /** See {@link ChatSession.reconnectSoon}. Unlike {@link onWake}, a tap inside the floor is
   *  DEFERRED to the floor, never dropped: the owner is holding an answer that waits for it. */
  function reconnectSoon(): void {
    if (disposed) return;
    const now = Date.now();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      const wait = Math.max(0, lastAttemptAt + RECONNECT_BACKOFF_MS[0] - now);
      reconnectTimer = setTimeout(() => { reconnectTimer = null; reconnectNow(); }, wait);
      return;
    }
    if (verifying) { if (rivalTries > 0) rivalNow(); return; }
    if (ws.readyState === WebSocket.CONNECTING) {
      if (attemptAbandoned || now - lastAttemptAt <= HUNG_ATTEMPT_MS) return;
      // Close the hung attempt FIRST (the server then skips the holder probe); `reconnectNow`
      // replaces `ws`, so this attempt's late close fails `isCurrentSocket` and schedules nothing.
      const hung = ws;
      const how = attemptHow;
      try { hung.close(); } catch { /* gone */ }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      reconnectNow(how);
      attemptAbandoned = true;
      return;
    }
    // Open: nothing to do. Closed with no timer armed (taken over, exited, refused): that
    // state's own banner is the answer, not a reconnect.
  }

  function retryIfWaiting(): void {
    if (verifying) { if (!rival && rivalTries > 0) rivalNow(); return; }
    if (reconnectTimer) reconnectSoon();
  }

  /**
   * A live browser frame, taken: it goes to its view's store (never the transcript) and the
   * server hears it was taken, so it sends the next one only now (browser-mirror frameAck). One
   * frame in flight: a busy window drops stale pictures at the server instead of piling them up
   * in this socket ahead of its input answers and the chat (task tarayici-smooth-kasma).
   */
  function onBrowserFrame(ev: Extract<ChatEvent, { kind: 'browser-frame' }>): void {
    const panel = ev.source === 'panel';
    if (!panel) pushBrowserFrame(session.id, ev.frame);
    else if (mode === 'super') pushBrowserFrame(panelLiveKey(vault), ev.frame);
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'frame_ack', ...(panel ? { source: 'panel' } : {}) })); } catch { /* the server's wait runs out */ }
    }
  }

  function onSocketMessage(e: MessageEvent): void {
    const raw = typeof e.data === 'string' ? e.data : '';
    if (!raw) return;
    // The biggest and most frequent message (a base64 picture, up to 30 a second): straight to
    // the parser, past the substring scans below, each of which would read the whole picture.
    if (raw.startsWith(BROWSER_FRAME_PREFIX)) {
      const ev = parseChatLine(raw);
      if (ev?.kind === 'browser-frame') onBrowserFrame(ev);
      return;
    }
    // The answer to this side's liveness check (coming back to the screen): transport only.
    if (raw.length < 120 && raw.includes(`"${APP_PONG}"`)) { onAppPong(raw); return; }
    if (raw.length < 200 && raw.includes(`"subtype":"${SAID}"`)) {
      try { const m = JSON.parse(raw) as { type?: unknown; id?: unknown }; if (m.type === '_meta') { serverAnswers = true; unheard.delete(String(m.id)); return; } } catch { /* not it */ }
    }
    // The chat's MCP status and sign-ins (task mcp-management): session state, never transcript.
    if (raw.includes('"subtype":"mcp_')) {
      if (applyMcpFrame(raw)) return;
    }
    // The tab's name, derived by the server from the owner's first message: surface state only.
    if (raw.includes('"subtype":"tab_title"')) {
      try {
        const f = JSON.parse(raw) as { type?: unknown; subtype?: unknown; title?: unknown };
        if (f.type === '_meta' && f.subtype === 'tab_title') {
          if (typeof f.title === 'string' && f.title.trim()) {
            session.offeredTitle = f.title;
            applyAndNotify(() => { /* the tab's name lives on the session, not the transcript */ });
          }
          return;
        }
      } catch { /* not ours */ }
    }
    // The server's run/secret card records (plan I1): what this chat's cards match against.
    if (raw.includes('"subtype":"cards"')) {
      try {
        const f = JSON.parse(raw) as { type?: unknown; subtype?: unknown; session?: unknown; cards?: unknown };
        if (f.type === '_meta' && f.subtype === 'cards' && applyCardsFrame(f.session, f.cards)) return;
      } catch { /* not ours */ }
    }
    // This chat's right panel (task normal-sohbet-super-in-sag-panelini-paylasir, C5): what its
    // agent presented. Kept out of the conversation model, like the browser's frames.
    if (raw.includes('"subtype":"chat_panel"')) {
      try {
        const f = JSON.parse(raw) as { type?: unknown; subtype?: unknown; stage?: unknown };
        if (f.type === '_meta' && f.subtype === 'chat_panel' && applyChatPanel(session.claudeId, f.stage)) return;
      } catch { /* not ours */ }
    }
    // The server's answer to a reattach — not a protocol event, so it never reaches the parser.
    if (raw.includes('"reattached"') || raw.includes('"turn_state"')) {
      const frame = readReattachedFrame(raw);
      if (frame) {
        applyReattached(frame.busy, frame.watchOnly);
        // Panel pushes sent while this socket was down are lost: its panel reads the stage again.
        if (frame.adopted && raw.includes('"reattached"')) noteChatPanelReattach(session.claudeId);
        return;
      }
    }
    // A refusal before any spawn (an unknown account, a conversation held elsewhere) arrives as
    // `dc_meta`, which the parser does not read — but it, too, makes the close an end.
    if (raw.includes('"dc_meta"') && isServerRefusal(raw)) sawServerError = true;
    const ev = parseChatLine(raw);
    if (ev?.kind === 'meta-error') sawServerError = true;
    // Noise (hook chatter, status pings, rate-limit events) and unparseable lines touch
    // neither notification channel — nothing changed, so nothing re-renders.
    if (!ev || ev.kind === 'ignored') return;
    // A relayed Assistant verb is not conversation state: it never reaches the reducer.
    if (ev.kind === 'assistant-command') { void runCommand(ev); return; }
    // Nor is a window verb: the surface runs it and the answer goes back up the socket.
    if (ev.kind === 'window-command') { void runWindowCommand(ev); return; }
    // The Telegram hub's verbs: their own subtype and result frame (W1 contract A2, B3).
    if (ev.kind === 'hub-command') { void runHubCommand(ev); return; }
    if (ev.kind === 'park-request') { runPark(ev); return; }
    // The Super Agent's window-side verbs, the same way (their own subtype and result frame).
    if (ev.kind === 'super-command') { void runSuperCommand(ev); return; }
    // The Super Agent's state is the surface's, never this conversation's.
    if (ev.kind === 'super-state') { emitSuper({ kind: 'state', state: ev.state }); return; }
    if (ev.kind === 'super-stage') { emitSuper({ kind: 'stage', state: ev.state }); return; }
    // An inbox-opened turn: the server is about to write it; stand for it with a chip.
    if (ev.kind === 'super-event') {
      applyAndNotify(() => {
        const item: ChatUserItem = {
          kind: 'user', id: `super-${id}-${++superEventSeq}`, text: superEventText(ev.eventKind, ev.child, ev.batch),
          ts: Date.now(), superEvent: ev.eventKind,
        };
        conv = { ...conv, items: [...conv.items, item] };
      });
      emitSuper({ kind: 'event', eventKind: ev.eventKind, child: ev.child });
      return;
    }
    // The Super Agent opened pictures on the Mac's stage (phone mirror only): a strip in the
    // chat. A join snapshot repeats on every reconnect, so refs already drawn are skipped.
    if (ev.kind === 'stage-media') {
      const shown = new Set<string>();
      for (const it of [...conv.history, ...conv.items]) {
        if (it.kind === 'user' && it.stageMedia) for (const m of it.stageMedia) shown.add(m.ref);
      }
      const fresh = ev.snapshot ? ev.items.filter((m) => !shown.has(m.ref)) : ev.items;
      if (!fresh.length) return;
      applyAndNotify(() => {
        const item: ChatUserItem = { kind: 'user', id: nextItemId(), text: '', ts: Date.now(), stageMedia: fresh, ...(ev.snapshot ? { stageSnapshot: true as const } : {}) };
        conv = { ...conv, items: [...conv.items, item] };
      });
      return;
    }
    // The owner typed on the Super Agent's other surface: their bubble here too, in order.
    if (ev.kind === 'owner-echo') {
      applyAndNotify(() => {
        const item: ChatUserItem = {
          kind: 'user', id: nextItemId(), text: ev.text, ts: Date.now(), echo: true,
          ...(ev.ref && ev.source === 'telegram' ? { ref: ev.ref, source: 'telegram' as const } : {}),
        };
        conv = { ...conv, items: [...conv.items, item] };
      });
      return;
    }
    // Nor is a browser frame: it feeds the small live window in the browser step and nothing else,
    // so six frames a second never re-render the transcript (chat/browserLiveStore.ts).
    // The Super panel's browser is the window's, not this session's: its own key (super-sag-panel C7).
    if (ev.kind === 'browser-frame') { onBrowserFrame(ev); return; }
    if (ev.kind === 'panel-browser-state') { if (mode === 'super') { setPanelBrowser(vault, ev.state); panelHeld = true; } return; }
    if (ev.kind === 'browser-closed') { dropBrowserLive(session.id); return; }
    // Where the agent clicked or typed: the cursor on its browser card, beside the frames.
    if (ev.kind === 'browser-pointer') { pushBrowserPointer(session.id, ev.pointer); return; }
    // The agenda (phone mirror only: a desktop session reads the record itself and drops it).
    if (ev.kind === 'super-digest') {
      if (!superMirror) return;
      const d = readSuperDigest(ev.body);
      // The running rows move without the key (their lines, every few seconds).
      if (!d || (d.key === superDigest?.key && JSON.stringify(d.running) === JSON.stringify(superDigest?.running))) return;
      superDigest = d;
      for (const fn of [...digestListeners]) {
        try { fn(d); } catch (err) { console.warn('[chat] digest listener failed:', err); }
      }
      return;
    }
    if (ev.kind === 'super-cue') { emitSuper({ kind: 'cue', verb: ev.verb, ids: ev.ids }); return; }
    if (ev.kind === 'voice-turn') {
      if (mode !== 'super') return;
      if (ev.open && !voiceTurn) {
        // What streamed before this frame belongs to an earlier turn: it is never read.
        for (const it of conv.items) if (it.kind === 'text') spokenChars.set(it.id, Math.max(spokenChars.get(it.id) ?? 0, it.text.length));
      }
      if (!ev.open && voiceTurn) speech?.flushTurn();
      voiceTurn = ev.open;
      return;
    }
    // The ONE place coalescing is allowed: a socket frame nobody is waiting to act on can
    // ride the next paint instead of forcing a React commit per streamed token.
    applyAndNotify(() => applyEvent(ev), !isUrgentChatEvent(ev));
    if (ev.kind === 'question') recordPhoneEvent('ask', claudeId, { requestId: ev.requestId });
    // A `result` after an answer means the answer was taken: a lost one is re-sent by the
    // server on reattach BEFORE any `result`. So the picks of a question no longer open go.
    // So do the picks of a card the server or the CLI closed (settled elsewhere, cancelled).
    if (ev.kind === 'result' || ev.kind === 'open-requests' || ev.kind === 'request-cancelled') dropSettledSurveyDrafts(claudeId, conv.pending.map((p) => p.requestId));
    // Outside the reducer on purpose: draining the queue SENDS a frame and appends an item,
    // which is a second mutation with its own notify — not something a reducer arm may do
    // mid-event. Cheap on every frame (four flag reads and an array length).
    maybeFlushQueue();
    // The turn just flushed to the transcript — backfill rewind-anchor uuids while idle.
    if (ev.kind === 'result') void syncTranscriptUuids();
  }
  bindSocket(ws);

  /** The server bound this socket to the live child (`busy` = a turn is still running) or,
   *  when the child had already exited, to a fresh resume (`busy` false). Idle means no card
   *  can still be waiting: the CLI only asks inside a turn, and a still-open ask is re-sent by
   *  the server right after this frame. */
  function applyReattached(busy: boolean, watchOnly?: boolean): void {
    recordPhoneEvent('reattached', claudeId, { busy });
    // Bound: a take in flight took the chat (a watch-only join is no take).
    applyAndNotify(() => {
      session.busy = busy;
      // Joined a turn already running: Claude started long ago, and its `system:init` went out
      // before this socket, so it never comes here. Without this the live line said "Starting
      // Claude…" for the whole turn on a reopened phone (owner 2026-12-11).
      if (busy) session.opened = true;
      if (watchOnly !== undefined) session.handedOver = watchOnly;
      if (!busy) {
        session.asking = false;
        if (conv.pending.length) conv = { ...conv, pending: [] };
      }
    });
    maybeFlushQueue();
  }

  /**
   * Write one user message onto the wire and show it in the transcript. The single place a
   * `user` frame leaves this client, shared by `send` (start a turn) and `steer` (cut into
   * the one already running) — the two differ only in what they may claim afterwards.
   */
  function writeUser(text: string, opts: { steered: boolean; own?: string | null }): boolean {
    const clean = text.trim();
    if (!clean || !socketReady()) return false;
    // Spoken now, or spoken before an account switch restarted this pane (`spokenCarry`).
    const carried = spokenCarry.get(claudeId);
    const saidAloud = (spokenNext !== null && spokenNext === clean) || !!carried?.delete(clean);
    if (carried && carried.size === 0) spokenCarry.delete(claudeId);
    spokenNext = null;
    // A message is SENT spoken only while the speech switch is on, and never from the phone,
    // which plays nothing. Sent as typed text, the server adds no `<owner-voice>` block and
    // arms no voice turn, so the reply keeps its usual length and nobody reads it aloud.
    const spoken = saidAloud && readAloudEnabled() && !isMacPhoneSurface();
    const take = voiceTakes.get(clean);
    voiceTakes.delete(clean);
    const frame: Extract<ClientControl, { type: 'user' }> = {
      type: 'user', text: clean, sayId: newSayId(), ...(spoken ? { voice: true as const } : {}), ...(take ? { voiceTake: take } : {}),
    };
    // The Composer's mark (learning loop C3, contract D): only a draft he typed carries
    // `typed: true` and `own` (his words without any chip's block, quote or path). Nothing else
    // that writes through here (a queue row he edited, `window send`, a resubmit) sets it.
    const own = opts.own?.trim();
    const wire = own ? { ...frame, typed: true as const, own } : frame;
    try { ws.send(JSON.stringify(wire)); } catch { return false; }
    if (serverAnswers) unheard.set(frame.sayId as string, wire);
    if (unheard.size > UNHEARD_MAX) unheard.delete(unheard.keys().next().value as string);
    turnTrace.mark(vault, 'sent');
    // The frame carried the text as it came (a resubmitted Telegram turn keeps its sentinel pair,
    // so the server honours its ref again, E1); the bubble shows the body and keeps the ref.
    const claim = parseTelegramClaim(clean);
    applyAndNotify(() => {
      const item: ChatUserItem = {
        kind: 'user', id: nextItemId(), text: claim.body.trim() || clean, ts: Date.now(),
        ...(opts.steered ? { steered: true as const } : {}),
        ...(draining ? { queued: true as const } : {}),
        ...(waitedSend ? { waited: true as const } : {}),
        ...(claim.ref ? { ref: claim.ref, source: 'telegram' as const } : {}),
        ...(take ? { voiceTake: { ref: take } } : {}),
      };
      conv = {
        ...conv,
        items: [...conv.items, item],
        // The draft is the mirror of the box he is writing in (`syncDraft`), and it goes only
        // when it IS this text (a carried draft sent as is). A queued row leaving at a turn's
        // end, a resubmit, a window send: none of them is what is in the box, and clearing the
        // mirror there made the next ↩ quote (built from the mirror) replace an hour-long draft
        // with the quote alone (user report 2026-12-21). The composer resets the mirror itself
        // after its own sends.
        ...(conv.draft.trim() === clean ? { draft: '' } : {}),
        // A deliberate send lifts a pause: the user has just said "carry on", so the queue
        // behind this message is wanted again. A STEER says no such thing — it is one message
        // handed to the turn in flight, and the rows Stop held back stay held.
        ...(opts.steered ? {} : { queuePaused: undefined }),
      };
      session.busy = true;
    });
    return true;
  }

  /** See {@link ChatSession.setOwnerWordsHook}. */
  let ownerWordsHook: ((text: string) => boolean) | null = null;
  function setOwnerWordsHook(fn: ((text: string) => boolean) | null): void {
    ownerWordsHook = fn;
  }
  function ownerWordsTaken(text: string, typed = false): boolean {
    const clean = text.trim();
    if (!clean) return false;
    if (ownerWordsHook) {
      try { if (ownerWordsHook(clean) === true) return true; } catch { /* not taken by the host */ }
    }
    // A question card waits: his words are its answer (typedAnswer.ts), sent through the card's
    // own answer, so the card closes with them. A socket that cannot take it leaves the message
    // to the normal send or queue path, never lost.
    // Only words HE typed in the Composer now (its armed mark, `typedOwnFor`) answer a card: a
    // `super send`, a run report, a receipt, a retry or a re-sent row is never his answer, and
    // waits behind the card as before (review r1, answer provenance).
    // His own words (the Composer's mark), never the About block, quote or paths it sent with them.
    // Under a return's check nothing can be written yet: his words take the queue, which he sees and
    // which outlives a reload, never the held answer in memory.
    const own = typed && !verifying ? typedOwnFor(text) : null;
    const answer = own ? typedAnswerFor(conv.pending, own) : null;
    return !!answer && answerQuestion(answer.requestId, answer.questions, answer.picked, answer.notes);
  }

  /** What the stage wants on top of the owner's next message (a member's task strip:
   *  `[About task <slug>]`, plan-r10 1c); null = nothing. Read at the send, so the strip in view
   *  at that moment decides. */
  let aboutHeader: ((text: string) => string) | null = null;
  function withAbout(text: string): string {
    // A resubmitted Telegram turn keeps its sentinel pair in front: nothing is put before it.
    if (!aboutHeader || text.startsWith(TG_SENTINEL_CHAR)) return text;
    try { return aboutHeader(text); } catch { return text; }
  }

  /** `own`: his words for a queued row the Composer marked; else the Composer's armed mark for
   *  exactly this text (`typedOwnFor`), else none. */
  function send(text: string, own?: string | null): boolean {
    if (ownerWordsTaken(text, !!typedOwnFor(text))) return true;
    // A return's liveness check is running: the words wait in the queue and go out the moment
    // the socket answers (or its replacement opens), never into a socket that may be dead.
    // The same while a reconnect's socket is still opening: its open edge drains the queue.
    // Drawn as his sent bubble meanwhile (`outbox`), never a row of the queue strip.
    if ((verifying && ws.readyState === WebSocket.OPEN) || (isReconnect && ws.readyState === WebSocket.CONNECTING)) {
      enqueue(text, { steerWhenPossible: true, outbox: true });
      return true;
    }
    return writeUser(withAbout(text), { steered: false, own: own ?? typedOwnFor(text) });
  }

  /**
   * Hand a message to the turn ALREADY in flight. Returns false when this is not a moment the
   * message would reach it, so the caller can fall back to queueing rather than silently
   * dropping the user's text (Composer.tsx does exactly that).
   *
   * `busy` is already true here; `writeUser` setting it again is a no-op the turn clock's
   * false→true edge never sees.
   */
  function steer(text: string, own?: string | null): boolean {
    if (ownerWordsTaken(text, !!typedOwnFor(text))) return true;
    if (!steerable()) return false;
    // The owner just changed the subject mid-turn. Whatever is still playing belongs to the
    // answer they are talking over.
    silenceSpeech('steer');
    return writeUser(withAbout(text), { steered: true, own: own ?? typedOwnFor(text) });
  }

  /**
   * THE stop-and-clear entry point for spoken audio, called from exactly three places: the
   * mic press (see {@link bargeInSpeech}), {@link interrupt}, and {@link steer}.
   *
   * The last two are the ones that get forgotten, and forgetting them is worse than having no
   * barge-in at all: hitting Stop or steering would leave the abandoned answer playing to the
   * end, so the agent audibly keeps arguing a point the owner has already retracted.
   *
   * `resume()` immediately after `stop()` is deliberate and safe. `stop()` bumps the queue's
   * generation, so the abandoned turn's in-flight fetch bails on its own when it lands; the
   * flag only needs to be back down for the NEXT turn, which may begin in the same breath.
   */
  function silenceSpeech(reason: StopReason = 'barge-in'): void {
    speech?.stop(reason);
    speech?.resume();
    // A spoken reply playing by itself (any mode, a pane with no queue too) stops with him, and
    // one still being made or not yet arrived in this turn no longer starts by itself.
    stopAnyReply();
  }

  /**
   * What the mic button calls, SYNCHRONOUSLY inside its own press handler.
   *
   * Two jobs in one call because both have to happen in that handler. Silencing is barge-in.
   * `unlock()` banks WebKit's user activation on the shared audio element — by the time the
   * agent's first sentence arrives we are many async hops from a real gesture, and autoplay
   * is only permitted from inside one. Without it the first chunk of the first answer after
   * launch is silently blocked, and the mode looks broken exactly once per session.
   */
  function bargeInSpeech(): void {
    speech?.unlock();
    silenceSpeech();
  }

  /** See the field's doc. With no queue (any mode but assistant) the answer is a settled
   *  `false` — the subscriber still gets its one call, so it never waits for an event that
   *  cannot arrive. */
  function onPresent(fn: (p: NotchPresentation) => void): () => void {
    presentListeners.add(fn);
    return () => { presentListeners.delete(fn); };
  }

  function onSpeaking(fn: (speaking: boolean) => void): () => void {
    if (!speech) { fn(false); return () => {}; }
    return speech.onSpeaking(fn);
  }

  /** See the field's doc. Outside assistant mode nothing is ever spoken, so the answer is a
   *  settled `null` — the subscriber still gets its one call. */
  function onSpokenChunk(fn: (chunk: SpokenChunk | null) => void): () => void {
    if (!speech) { fn(null); return () => {}; }
    return speech.onChunk(fn);
  }

  /** Whether {@link steer} would land right now — read by the composer to label ⏎ honestly
   *  and by the queue strip to enable/disable each row's "Send now". */
  function steerable(): boolean {
    return queue.canSteer({
      busy: session.busy,
      asking: session.asking,
      ended: !!conv.exited || !!conv.authRequired,
      socketOpen: socketReady(),
    });
  }

  // ── Message queue (submitted while a turn was in flight) ──────────────────────────

  function enqueue(text: string, opts?: { steerWhenPossible?: boolean; resubmit?: boolean; outbox?: boolean }): void {
    if (ownerWordsTaken(text, !opts?.resubmit && !!typedOwnFor(text))) return;
    // A row the Composer queued keeps its mark until it is sent (C3); a resubmit never has one.
    const own = opts?.resubmit ? null : typedOwnFor(text);
    // THE rule for "only the wire is in the way" (sohbet-anlik-acilis r1, outbox-mark-lost): a
    // row that wanted to go into the running turn now and is held back by nothing but a socket
    // that is verifying or not open is his sent bubble, whoever queued it (the composer's steer
    // fallback, a respawn's carry). A paused queue, an open card or an ended chat is not the wire.
    const wireOnly = !!opts?.steerWhenPossible && !opts?.resubmit && !conv.queuePaused && !socketReady()
      && queue.canSteer({ busy: session.busy, asking: session.asking, ended: !!conv.exited || !!conv.authRequired, socketOpen: true });
    const outbox = !!opts?.outbox || wireOnly;
    applyAndNotify(() => {
      const qid = `q-${id}-${++queuedSeq}`;
      const next = queue.appendQueued(conv.queued, text, qid, Date.now(), { ...opts, outbox });
      if (next !== conv.queued) {
        conv = { ...conv, queued: next };
        if (own) queuedOwn.set(qid, own);
      }
    });
    // A held row the owner already sent stays out of sight only while it can still go out by
    // itself; a socket that has not opened within the connect timeout turns it back into an
    // ordinary row. STATE, not a render-time clock: the timer notifies, so the pane redraws.
    if (opts?.resubmit && !resubmitTimer && !disposed) {
      resubmitTimer = setTimeout(() => {
        resubmitTimer = null;
        if (!disposed && conv.queued.some((q) => q.resubmit)) applyAndNotify(() => clearResubmit());
      }, CONNECT_TIMEOUT_MS);
    }
    if (outbox) armOutboxBound();
  }

  /** His bubble waiting on the wire is his bubble only while the wire may come back soon: past
   *  the connect timeout (the Mac asleep, a reconnect backing off) it becomes an ordinary strip
   *  row he can edit, send now or drop (sohbet-anlik-acilis r1, outbox-no-takeback). The same
   *  bound as a held `resubmit` row; the timer notifies, so the pane redraws. Each row is timed
   *  from its OWN start (r2: one shared timer cut a later row short), the timer aims at the
   *  earliest deadline, and a row that left the queue drops out of the count. */
  function armOutboxBound(): void {
    if (outboxTimer) { clearTimeout(outboxTimer); outboxTimer = null; }
    if (disposed) return;
    const now = Date.now();
    const live = new Set<string>();
    for (const q of conv.queued) {
      if (!q.outbox) continue;
      live.add(q.id);
      if (!outboxSince.has(q.id)) outboxSince.set(q.id, now);
    }
    for (const id of [...outboxSince.keys()]) if (!live.has(id)) outboxSince.delete(id);
    if (outboxSince.size === 0) return;
    const first = Math.min(...outboxSince.values());
    outboxTimer = setTimeout(() => {
      outboxTimer = null;
      if (disposed) return;
      const at = Date.now();
      const due = new Set<string>();
      for (const [id, since] of outboxSince) if (at - since >= CONNECT_TIMEOUT_MS) due.add(id);
      if (due.size > 0 && conv.queued.some((q) => q.outbox && due.has(q.id))) {
        for (const id of due) outboxSince.delete(id);
        applyAndNotify(() => { conv = { ...conv, queued: queue.withoutOutbox(conv.queued, due) }; });
        persistParked();
      }
      armOutboxBound();
    }, Math.max(0, first + CONNECT_TIMEOUT_MS - now));
  }

  function ownOfQueued(qid: string): string | null {
    return queuedOwn.get(qid) ?? null;
  }

  /** Every held row becomes an ordinary, visible, editable row (see `chatQueue.visibleQueued`).
   *  Mutates `conv`: call it inside `applyAndNotify` (or the reducer). */
  function clearResubmit(): void {
    if (resubmitTimer) { clearTimeout(resubmitTimer); resubmitTimer = null; }
    if (conv.queued.some((q) => q.resubmit)) conv = { ...conv, queued: queue.withoutResubmit(conv.queued) };
  }

  /** Tell the server which queued texts the owner took back (see ClientControl `queue_dropped`). */
  function noteQueueDropped(texts: string[]): void {
    if (texts.length) sendControl({ type: 'queue_dropped', texts: texts.slice(0, 50) });
  }

  function pauseQueue(): void {
    if (conv.queued.length > 0) {
      noteQueueDropped(conv.queued.map((q) => q.text));
      applyAndNotify(() => { conv = { ...conv, queuePaused: true }; clearResubmit(); });
    }
  }

  function editQueued(qid: string, text: string): void {
    const was = conv.queued.find((q) => q.id === qid)?.text;
    if (was !== undefined && was !== text) noteQueueDropped([was]);
    // An edited row is no longer the draft the Composer marked.
    if (was !== text) queuedOwn.delete(qid);
    applyAndNotify(() => { setQueued(queue.editQueued(conv.queued, qid, text)); });
  }

  function removeQueued(qid?: string): void {
    noteQueueDropped(conv.queued.filter((q) => qid === undefined || q.id === qid).map((q) => q.text));
    applyAndNotify(() => { setQueued(queue.removeQueued(conv.queued, qid)); });
  }

  /**
   * Send ONE queued row this instant instead of waiting for its turn — the row's "Send now".
   * Steers into the running turn when there is one, and is an ordinary send when there is not,
   * so the button means the same thing either side of the busy edge.
   *
   * Only this row jumps: the rest of the queue keeps its order and, if Stop paused it, stays
   * paused. Picking one message out of the strip is not "resume everything".
   */
  function sendQueuedNow(qid: string): void {
    const at = conv.queued.findIndex((q) => q.id === qid);
    if (at < 0) return;
    const row = conv.queued[at];
    if (session.busy ? !steerable() : ws.readyState !== WebSocket.OPEN) return;
    // Dropped from the strip and appended to the transcript in one visible step, exactly as
    // `maybeFlushQueue` does it — and put BACK WHERE IT WAS on the one failure `writeUser` can
    // still report (a socket that closed between the guard and the write), so neither the
    // message nor the order the strip was showing is lost.
    applyAndNotify(() => { conv = { ...conv, queued: conv.queued.filter((q) => q.id !== qid) }; });
    if (session.busy ? steer(row.text, ownOfQueued(qid)) : send(row.text, ownOfQueued(qid))) { queuedOwn.delete(qid); return; }
    applyAndNotify(() => {
      const restored = [...conv.queued];
      restored.splice(Math.min(at, restored.length), 0, row);
      conv = { ...conv, queued: restored };
    });
  }

  /** Commit a new queue, dropping the pause with the last row: there is nothing left to hold
   *  back, and a "paused" strip with no rows describes a state that no longer exists. */
  function setQueued(queued: QueuedMessage[]): void {
    conv = { ...conv, queued, queuePaused: queued.length > 0 ? conv.queuePaused : undefined };
    for (const qid of [...queuedOwn.keys()]) if (!queued.some((q) => q.id === qid)) queuedOwn.delete(qid);
  }

  function flushQueue(): void {
    applyAndNotify(() => { conv = { ...conv, queuePaused: undefined }; });
    maybeFlushQueue();
  }

  /** True only while the queue's drain writes a row (the `queued` mark on its item). */
  let draining = false;
  /** True only while an outbox row is written (the `waited` mark on its item). */
  let waitedSend = false;
  /**
   * Send the next queued message if this is the moment for it. Called after every applied
   * socket frame (i.e. wherever a busy→idle edge can be observed) rather than from inside the
   * `result` arm, so a turn that ends any OTHER way — a relay error, an interrupt's result —
   * drains the queue too, and so the reducer keeps its "one event, one mutation" shape.
   *
   * Deliberately one message per turn, not a concatenated batch: each queued message is its
   * own instruction and deserves its own turn, which is also what makes the strip's ordering
   * mean anything.
   *
   * Two flushes, tried in that order — see the two intents in chatQueue.ts's header. First any
   * row that only landed in the queue because ⏎ could not steer it at the time; those are owed
   * the first opening, and without this pass a card open at the wrong moment would quietly
   * turn a steer back into a wait-for-the-turn-to-end, which is the whole bug.
   */
  /** An outbox row is his send from this pane that only waited on the wire: its bubble is an
   *  own send (`ownSend.isOwnSend`), never a queue drain's `queued` item. */
  function asOwnSend(row: queue.QueuedMessage, write: () => boolean): boolean {
    if (!row.outbox) return write();
    const was = draining;
    draining = false;
    waitedSend = true;
    try { return write(); } finally { draining = was; waitedSend = false; }
  }
  function maybeFlushQueue(): void {
    const was = draining;
    draining = true;
    try { flushOne(); } finally { draining = was; }
  }
  function flushOne(): void {
    const owed = queue.nextAutoSteer(conv.queued, {
      busy: session.busy,
      asking: session.asking,
      paused: conv.queuePaused,
      ended: !!conv.exited || !!conv.authRequired,
      socketOpen: socketReady(),
    });
    if (owed) {
      applyAndNotify(() => { conv = { ...conv, queued: conv.queued.filter((q) => q.id !== owed.id) }; });
      if (asOwnSend(owed, () => steer(owed.text, ownOfQueued(owed.id)))) queuedOwn.delete(owed.id);
      else applyAndNotify(() => { conv = { ...conv, queued: [owed, ...conv.queued] }; });
      return;
    }
    const drainable = queue.shouldDrainQueue({
      busy: session.busy,
      asking: session.asking,
      paused: conv.queuePaused,
      // A dead or credential-less session must not silently swallow the queue: the rows stay,
      // and Resume + "Send now" is the recovery path.
      ended: !!conv.exited || !!conv.authRequired,
      socketOpen: socketReady(),
      queueLength: conv.queued.length,
    });
    if (!drainable) return;
    const next = conv.queued[0];
    if (!next) return;
    // Dropped from the queue and appended as a real user item in one visible step — the
    // restore below covers the one case `send` can still refuse (a socket that closed between
    // the guard above and the write), so a message is never lost to a failed send.
    const remaining = conv.queued.slice(1);
    conv = { ...conv, queued: remaining };
    if (asOwnSend(next, () => send(next.text, ownOfQueued(next.id)))) queuedOwn.delete(next.id);
    else conv = { ...conv, queued: [next, ...conv.queued] };
    persistParked();
    if (resubmitTimer && !conv.queued.some((q) => q.resubmit)) { clearTimeout(resubmitTimer); resubmitTimer = null; }
    if (outboxTimer) armOutboxBound();
  }

  function answer(requestId: string, opts: { behavior: 'allow' | 'deny'; updatedInput?: unknown; message?: string }): boolean {
    // Not written = not answered: the card STAYS. Removing it anyway (the old "optimistic"
    // path) lost the answer on a dropped phone socket — the server still held the request and
    // re-sent it on reattach, and the card came back empty.
    // The first moments of a return's check: held for the socket that wins. Once a rival failed the
    // link is down like any other, and the card itself holds the answer.
    // An answer already held is replaced by his newer one, whatever became of the link meanwhile.
    if (whenReady.has(requestId) || (verifying && session.status === 'open')) { whenReady.set(requestId, () => { answer(requestId, opts); }); return true; }
    if (verifying || ws.readyState !== WebSocket.OPEN) { recordPhoneEvent('submit-held', claudeId, { requestId, reason: 'offline' }); return false; }
    const frame: ClientControl = { type: 'answer', requestId, behavior: opts.behavior, updatedInput: opts.updatedInput, message: opts.message };
    try { ws.send(JSON.stringify(frame)); } catch { recordPhoneEvent('submit-held', claudeId, { requestId, reason: 'unsent' }); return false; }
    // Optimistic local removal after the write: the protocol has no "answer accepted" ack frame.
    applyAndNotify(() => {
      conv = { ...conv, pending: conv.pending.filter((p) => p.requestId !== requestId) };
      session.asking = conv.pending.length > 0;
    });
    // Answering the last open card can itself be the moment the session becomes drainable (a
    // card that outlived its turn's `result` frame) — normally the guard just returns.
    maybeFlushQueue();
    return true;
  }

  function answerQuestion(requestId: string, questions: QuestionSpec[], picked: Record<string, string>, notes?: Record<string, string>): boolean {
    const item = conv.pending.find((p): p is PendingQuestion => p.kind === 'question' && p.requestId === requestId);
    return answer(requestId, { behavior: 'allow', updatedInput: buildQuestionAnswer(questions, picked, { input: item?.input, notes }) });
  }

  /** Both of his Stops (the turn, one background command) leave here, once: now, or, with the link
   *  being checked or taken up again, on the socket that carries the chat. */
  function sendStop(key: string, frame: ClientControl, goodForMs = Infinity): void {
    if (session.status === 'closed') return;
    if (socketReady()) { sendControl(frame); return; }
    const at = Date.now();
    whenReady.set(key, () => { if (Date.now() - at < goodForMs) sendControl(frame); });
  }

  function interrupt(): void {
    // Before the socket check, on purpose: Stop must silence the audio even when the socket
    // has already gone away, or a dead session keeps talking.
    silenceSpeech('stopped');
    // Stop turns a held, already-sent row back into one the owner can see and edit.
    if (conv.queued.some((q) => q.resubmit)) applyAndNotify(() => clearResubmit());
    if (session.status === 'closed') return;
    // It is for the turn he saw: one held longer than this could end a later turn.
    sendStop('interrupt', { type: 'interrupt' }, HELD_STOP_MS);
    // Stop means stop — including whatever was lined up behind this turn. The queue is held,
    // not dropped: the interrupt's own `result` frame is a busy→idle edge, and without this the
    // next queued message would go out in the same breath as the interrupt.
    if (conv.queued.length > 0) applyAndNotify(() => { conv = { ...conv, queuePaused: true }; });
  }

  // ── Live model / effort switches ────────────────────────────────────────────────────
  // ── The Assistant relay surface (notch only) ────────────────────────────────────
  let commandHandler: AssistantCommandHandler | null = null;
  function declareSurface(): void {
    sendControl({ type: 'assistant_surface' });
  }
  function setCommandHandler(fn: AssistantCommandHandler | null): void {
    const was = commandHandler;
    commandHandler = fn;
    // Declared once per socket open; `onopen` re-declares for a handler set before the wire.
    if (fn && !was && ws.readyState === WebSocket.OPEN) declareSurface();
  }
  async function runCommand(cmd: { id: string; verb: string; args: Record<string, unknown> }): Promise<void> {
    const handler = commandHandler;
    let out: Awaited<ReturnType<AssistantCommandHandler>>;
    try {
      out = handler ? await handler(cmd) : { ok: false, error: 'no_surface' };
    } catch (err) {
      out = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (out === null) return; // delegated — a vault window answers the server directly
    sendControl(out.ok
      ? { type: 'assistant_command_result', id: cmd.id, ok: true, result: out.result ?? null }
      : { type: 'assistant_command_result', id: cmd.id, ok: false, error: out.error });
  }

  // ── Window control (every project chat) ──────────────────────────────────────────
  let windowHandler: WindowCommandHandler | null = null;
  function setWindowHandler(fn: WindowCommandHandler | null): void { windowHandler = fn; }
  async function runWindowCommand(cmd: { id: string; verb: string; args: Record<string, unknown> }): Promise<void> {
    let out: Awaited<ReturnType<WindowCommandHandler>>;
    // A hub verb never arrives as a window verb: one that does is ignored (contract A2).
    if (isHubVerb(cmd.verb)) {
      sendControl({ type: 'window_command_result', id: cmd.id, ok: false, error: 'unknown_verb' });
      return;
    }
    try {
      out = windowHandler ? await windowHandler({ verb: cmd.verb, args: cmd.args }) : { ok: false, error: 'no_window' };
    } catch (err) {
      out = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    sendControl(out.ok
      ? { type: 'window_command_result', id: cmd.id, ok: true, result: out.result ?? null }
      : { type: 'window_command_result', id: cmd.id, ok: false, error: out.error });
  }

  // ── The Telegram hub's verbs (hub_command, src/lib/telegram/contract.ts) ────────────
  /** `answer_pending` answers only a card pending on THIS chat, through the same `answer` the Mac
   *  card calls; `html_snapshot` hands the server's page to the shell's sealed renderer. */
  async function runHubCommand(cmd: { id: string; verb: string; args: Record<string, unknown> }): Promise<void> {
    let result: { ok: true; [k: string]: unknown } | { ok: false; error: string; [k: string]: unknown };
    try {
      if (cmd.verb === 'answer_pending') {
        const plan = planHubAnswer(cmd.args, conv.pending);
        if (!plan.ok) result = { ok: false, error: plan.error };
        else {
          const written = answer(plan.requestId, { behavior: plan.behavior, updatedInput: plan.updatedInput, message: plan.message });
          result = written ? { ok: true } : { ok: false, error: 'offline' };
        }
      } else if (cmd.verb === 'run_report') {
        // A run the SERVER owned ended (plan H5): its report goes in as the Mac card's did.
        const rep = (cmd.args.report ?? null) as { text?: unknown } | null;
        const text = typeof rep?.text === 'string' ? rep.text : '';
        if (cmd.args.sessionId !== session.claudeId || !text.startsWith('[ran in chat]') || text.length > 20_000) result = { ok: false, error: 'bad_args' };
        // Acked ONLY when the chat took it (sahip-karti-yerinde K6): a dead socket answers
        // `offline`, so the server keeps the report held and delivers it on the next mount.
        else result = postToSession(session, text) ? { ok: true } : { ok: false, error: 'offline' };
      } else if (cmd.verb === 'html_snapshot') {
        const invoke = isDesktopShell() ? (await import('@tauri-apps/api/core')).invoke as (c: string, a: Record<string, unknown>) => Promise<unknown> : null;
        result = await runHtmlSnapshot(cmd.args, invoke);
      } else if (cmd.verb === 'interrupt') {
        // Telegram's /dur: exactly what Esc does (interrupt + hold the queue), one interrupt.
        if (ws.readyState !== WebSocket.OPEN) result = { ok: false, error: 'offline' };
        else { interrupt(); result = { ok: true }; }
      } else if (cmd.verb === 'super_handover') {
        result = await runHubHandover(vault, cmd.args);
      } else if (cmd.verb === 'render_card') {
        result = await runHubRenderCard(vault, cmd.args);
      } else {
        result = { ok: false, error: 'unsupported' };
      }
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : 'failed' };
    }
    sendControl({ type: 'hub_command_result', id: cmd.id, result });
  }

  // ── Parking under load (src/server/chat-park.ts) ──────────────────────────────────
  let parkHandler: ParkHandler | null = null;
  function setParkHandler(fn: ParkHandler | null): void { parkHandler = fn; }
  function hasLiveWork(overShells = false): boolean {
    // Queued composer rows (a paused queue included) die with the process: they count as work.
    return session.busy || session.asking || session.agentsWorking
      || conv.queued.length > 0
      || (!overShells && conv.subAgents.some((r) => r.status === 'running'));
  }
  /** Why a park is refused. A waiting composer row is no background job: said as what it is. */
  function liveWorkError(): 'asking' | 'busy' | 'background' | 'queued' {
    if (session.asking) return 'asking';
    if (session.busy) return 'busy';
    return session.agentsWorking || conv.subAgents.some((r) => r.status === 'running') ? 'background' : 'queued';
  }
  function runPark(req: { id: string; reason: string; focusGraceMs?: number; end?: boolean; force?: boolean; overShells?: boolean }): void {
    let verdict: ParkVerdict;
    // `force` (`super end --force`, only on the owner's word): live work does not refuse it.
    // `overShells` (critical memory, a child that only waits on a heavy step): its shell does not.
    if (!req.force && hasLiveWork(req.overShells)) verdict = { ok: false, error: liveWorkError() };
    else {
      try {
        verdict = parkHandler
          ? parkHandler({ reason: req.reason, focusGraceMs: parkGraceOf(req.focusGraceMs), ...(req.end ? { end: true } : {}), ...(req.force ? { force: true } : {}), ...(req.overShells ? { overShells: true } : {}) })
          : { ok: false, error: 'refused' };
      }
      catch { verdict = { ok: false, error: 'refused' }; }
    }
    sendControl(verdict.ok
      ? { type: 'park_result', id: req.id, ok: true }
      : { type: 'park_result', id: req.id, ok: false, error: verdict.error });
    if (verdict.ok) verdict.commit();
  }
  let lastFocusFrameAt = 0;
  function markFocus(): void {
    const now = Date.now();
    if (now - lastFocusFrameAt < FOCUS_FRAME_THROTTLE_MS) return;
    if (sendControl({ type: 'focus' })) lastFocusFrameAt = now;
  }

  // ── The Super Agent (its own chat only: the server sends these frames nowhere else) ──
  let superHandler: SuperCommandHandler | null = null;
  let superEventSeq = 0;
  const superListeners = new Set<(signal: SuperSignal) => void>();
  /** This Super session reported the panel browser: its teardown clears the window's copy. */
  let panelHeld = false;
  let superDigest: SuperDigestWire | null = null;
  const digestListeners = new Set<(digest: SuperDigestWire | null) => void>();
  function onSuperDigest(fn: (digest: SuperDigestWire | null) => void): () => void {
    digestListeners.add(fn);
    try { fn(superDigest); } catch (err) { console.warn('[chat] digest listener failed:', err); }
    return () => { digestListeners.delete(fn); };
  }
  function setSuperHandler(fn: SuperCommandHandler | null): void { superHandler = fn; }
  function onSuper(fn: (signal: SuperSignal) => void): () => void {
    superListeners.add(fn);
    return () => { superListeners.delete(fn); };
  }
  function emitSuper(signal: SuperSignal): void {
    for (const fn of [...superListeners]) {
      try { fn(signal); } catch (err) { console.warn('[chat] super listener failed:', err); }
    }
  }
  async function runSuperCommand(cmd: { id: string; verb: string; args: Record<string, unknown>; superId?: SuperId }): Promise<void> {
    let out: Awaited<ReturnType<SuperCommandHandler>>;
    try {
      // A member's frame names its super; main's carries none and goes on as `{ verb, args }`.
      const forSuper = cmd.superId && cmd.superId !== 'main' ? { superId: cmd.superId } : {};
      out = superHandler ? await superHandler({ verb: cmd.verb, args: cmd.args, ...forSuper }) : { ok: false, error: 'no_window' };
    } catch (err) {
      out = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    sendControl(out.ok
      ? { type: 'super_command_result', id: cmd.id, ok: true, result: out.result ?? null }
      : { type: 'super_command_result', id: cmd.id, ok: false, error: out.error });
  }

  /** One `_meta` MCP frame from the server. True when it was one (and was applied). */
  function applyMcpFrame(raw: string): boolean {
    let f: { type?: unknown; subtype?: unknown; servers?: unknown; at?: unknown; name?: unknown; url?: unknown; host?: unknown; state?: unknown; message?: unknown };
    try { f = JSON.parse(raw) as typeof f; } catch { return false; }
    if (f.type !== '_meta' || typeof f.subtype !== 'string' || !f.subtype.startsWith('mcp_')) return false;
    if (f.subtype === 'mcp_status' && Array.isArray(f.servers)) {
      session.mcp = { servers: f.servers as McpLiveServer[], at: typeof f.at === 'number' ? f.at : Date.now() };
      // A server the CLI now calls connected ends its sign-in, whatever the last frame said.
      for (const s of session.mcp.servers) {
        if (s.status === 'connected' && session.mcpAuth[s.name]) session.mcpAuth = { ...session.mcpAuth, [s.name]: { state: 'connected' } };
      }
    } else if (f.subtype === 'mcp_auth_url' && typeof f.name === 'string' && typeof f.url === 'string') {
      // https only, and only once per sign-in: the server already refused anything else.
      if (/^https:\/\//.test(f.url)) void openExternalUrl(f.url);
      session.mcpAuth = { ...session.mcpAuth, [f.name]: { state: 'opening', host: typeof f.host === 'string' ? f.host : undefined } };
    } else if (f.subtype === 'mcp_connect' && typeof f.name === 'string' && typeof f.state === 'string') {
      const prev = session.mcpAuth[f.name];
      session.mcpAuth = { ...session.mcpAuth, [f.name]: { state: f.state as McpConnectState, host: prev?.host } };
    } else if (f.subtype === 'mcp_error') {
      // A refusal (a phone-held socket, a bad name): the sign-in it answers did not start, so its
      // row (or every row still "opening") goes back to a button instead of waiting forever.
      session.mcpAuth = clearRefused(session.mcpAuth, typeof f.name === 'string' ? f.name : undefined);
    } else {
      return true;
    }
    session.mcpVersion += 1;
    applyAndNotify(() => { /* MCP state lives on the session, not the transcript */ });
    return true;
  }

  function mcpAction(type: 'mcpConnect' | 'mcpReconnect', name: string): void {
    if (!name) return;
    if (!sendControl({ type, name })) return;
    session.mcpAuth = { ...session.mcpAuth, [name]: { state: 'opening' } };
    session.mcpVersion += 1;
    applyAndNotify(() => { /* MCP state lives on the session */ });
  }

  function sendControl(frame: ClientControl): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try { ws.send(JSON.stringify(frame)); return true; } catch { return false; }
  }

  function setModel(model: string): void {
    if (!model) return;
    const requestId = `sm-${id}-${++ctrlSeq}`;
    // Registered before the send, for the same reason as `setPermissionMode` above.
    pendingModels.set(requestId, model);
    // A live pick IS a pick event: every later respawn of this conversation keeps it (Eco Plus never lowers it).
    noteChatModelPick(claudeId, model);
    if (!sendControl({ type: 'setModel', requestId, model })) pendingModels.delete(requestId);
  }

  /** Stop a background shell. Fire-and-forget by design: the CLI acks `success` even for a
   *  task id that never existed, so there is nothing to match an ack against — the truthful
   *  update arrives as `background_tasks_changed` + `task_updated{status:'killed'}`, which the
   *  reducer applies. Nothing is marked stopped locally on the strength of having asked. */
  function stopTask(taskId: string): void {
    if (!taskId) return;
    sendStop(`stop:${taskId}`, { type: 'stopTask', taskId });
  }

  function setPermissionMode(mode: 'auto' | 'bypass', onFail?: () => void): void {
    const requestId = `pm-${id}-${++ctrlSeq}`;
    // Register BEFORE sending. An ack can only be matched against an entry that already
    // exists, and registering afterwards leaves a window in which a same-tick delivery finds
    // an empty map and silently drops the response.
    pendingModes.set(requestId, { mode, onFail });
    if (!sendControl({ type: 'setPermissionMode', requestId, mode })) {
      pendingModes.delete(requestId);
      onFail?.();
    }
  }

  function setEffort(level: string): void {
    if (!level || !sendControl({ type: 'setEffort', effort: level })) return;
    // No queryable effort state exists (unlike model, which the re-emitted init reports) —
    // reflect the choice optimistically; the CLI's synthetic "Set effort level to <level>"
    // bubble is the visible confirmation.
    session.effort = level;
  }

  /** Ask the server to flip this pane's context-handoff toggle. Deliberately does NOT
   *  update `conv` — the server echoes a `context-handoff` frame with what it actually
   *  wrote, and that echo is the only thing allowed to move the switch. A toggle whose
   *  file write failed must snap back, not sit there claiming a setting nobody has. */
  function setContextHandoff(enabled: boolean): void {
    sendControl({ type: 'setContextHandoff', enabled });
  }

  // ── Rewind (conversation-only, transcript-uuid anchored) ──────────────────────────
  function applyControlAck(ev: { requestId: string; ok: boolean; payload?: Record<string, unknown>; error?: string }): void {
    const modeReq = pendingModes.get(ev.requestId);
    if (modeReq !== undefined) {
      pendingModes.delete(ev.requestId);
      if (ev.ok) {
        // The live switch landed: this conversation is now genuinely running under the new
        // mode, so the session's own flag must agree — a later resume/"continue in terminal"
        // reads `bypass` from here, and a stale value would silently downgrade the mode.
        session.bypass = modeReq.mode === 'bypass';
        // Mirror the server's `permissionModeFor` exactly — Auto is the CLI's `auto` mode,
        // NOT `acceptEdits` (which asks on every non-edit command).
        conv = { ...conv, permissionMode: modeReq.mode === 'bypass' ? 'bypassPermissions' : 'auto' };
        return;
      }
      // Rejected (an older CLI with no `set_permission_mode` handler). Say nothing in the
      // transcript — the caller's fallback respawns this conversation under the new mode,
      // and an error banner for something the app immediately fixes is just noise.
      modeReq.onFail?.();
      return;
    }
    const modelReq = pendingModels.get(ev.requestId);
    if (modelReq !== undefined) {
      pendingModels.delete(ev.requestId);
      if (ev.ok) {
        session.model = modelReq; // the re-emitted system:init confirms/normalizes it
        // The same tokens against the new model's window, at once.
        if (conv.context) {
          const w = ev.payload?.context_window;
          conv = { ...conv, context: contextReading(conv.context.used, windowFor(conv.context.used, modelReq, typeof w === 'number' ? w : null)) };
        }
      }
      else conv = { ...conv, lastError: `Model switch failed: ${ev.error ?? 'rejected by the CLI'}`, lastErrorAt: conv.items.length };
      return;
    }
    const itemId = pendingRewinds.get(ev.requestId);
    if (itemId === undefined) return; // an ack we don't track (e.g. the server's interrupt)
    pendingRewinds.delete(ev.requestId);
    // Set.delete returns whether the id was present — one step to both check AND clear.
    const isRetry = pendingRetries.delete(ev.requestId);
    const rewound = ev.ok && ev.payload?.rewound === true;
    if (!rewound) {
      const reason = ev.error
        ?? (typeof ev.payload?.error === 'string' ? ev.payload.error : 'the CLI rejected it');
      conv = { ...conv, lastError: `Rewind failed: ${reason}`, lastErrorAt: conv.items.length };
      return;
    }
    const prefillRaw = ev.payload?.prefillText;
    // The rewound user message (and everything after it) leaves the transcript; its text
    // prefills the composer for re-editing — exactly the TUI rewind's behavior (or, for a
    // retry, is resent immediately instead — see below).
    const inItems = conv.items.findIndex((it) => it.id === itemId);
    const target = inItems >= 0
      ? conv.items[inItems]
      : conv.history.find((it) => it.id === itemId);
    const prefill = typeof prefillRaw === 'string' && prefillRaw
      ? prefillRaw
      : (target?.kind === 'user' ? target.text : '');
    if (inItems >= 0) {
      conv = { ...conv, items: conv.items.slice(0, inItems) };
    } else {
      const inHist = conv.history.findIndex((it) => it.id === itemId);
      if (inHist >= 0) conv = { ...conv, history: conv.history.slice(0, inHist), items: [] };
    }
    openBlocksByIndex.clear();
    toolCardPos.clear(); // positions may now be stale — future results fall back to fresh cards
    session.busy = false;
    session.asking = false;
    if (isRetry) {
      // Retry (contract C7): truncate exactly like any rewind, but write NEITHER `draft`
      // NOR bump `draftEpoch` — the composer's local textarea (which only adopts a new
      // `draft` on an epoch bump) must never show this prefill. `send()` resends it
      // immediately instead, which sets `draft` back to '' itself (a no-op, since we never
      // wrote it here) and appends the fresh user item — so the composer stays empty.
      conv = { ...conv, pending: [], lastResult: undefined, lastError: undefined, lastErrorAt: undefined };
      send(prefill);
      return;
    }
    conv = { ...conv, pending: [], lastResult: undefined, lastError: undefined, lastErrorAt: undefined, draft: prefill, draftEpoch: conv.draftEpoch + 1, draftEpochReason: 'rewind' };
  }

  /**
   * @param asRetry When true (only `retry()` passes this), a successful ack truncates and
   *   then immediately RESENDS the prefill instead of leaving it in the composer — see
   *   `applyControlAck`'s `isRetry` branch. Internal-facing; ordinary callers (the hover
   *   "Rewind" affordance) omit it.
   */
  async function rewind(itemId: string, asRetry = false): Promise<void> {
    const find = (): ChatUserItem | undefined => {
      const it = conv.items.find((x) => x.id === itemId) ?? conv.history.find((x) => x.id === itemId);
      return it?.kind === 'user' ? it : undefined;
    };
    let target = find();
    if (!target) return;
    if (!target.uuid) {
      await syncTranscriptUuids();
      target = find();
    }
    if (!target?.uuid) {
      applyAndNotify(() => {
        conv = { ...conv, lastError: 'Rewind unavailable: this message has not reached the transcript yet — try again in a moment.', lastErrorAt: conv.items.length };
      });
      return;
    }
    const requestId = `rw-${id}-${++ctrlSeq}`;
    if (sendControl({ type: 'rewind', requestId, targetUuid: target.uuid })) {
      pendingRewinds.set(requestId, itemId);
      if (asRetry) pendingRetries.add(requestId);
    }
  }

  /** Retry (state 11): rewind to just before the nearest preceding user item, then resend
   *  it — see `rewind`'s `asRetry` param and `applyControlAck`'s `isRetry` branch for the
   *  no-stale-prefill mechanics (contract C7). Searches `history` then `items` in that
   *  order (chronological — history is always the earlier segment) so it works whether
   *  the assistant turn being retried is from a resumed session's replay or a live one. */
  async function retry(assistantItemId: string): Promise<void> {
    const all: ChatItem[] = [...conv.history, ...conv.items];
    const idx = all.findIndex((it) => it.id === assistantItemId);
    if (idx < 0) return;
    let userItem: ChatUserItem | undefined;
    for (let i = idx - 1; i >= 0; i--) {
      const it = all[i];
      if (it.kind === 'user' && !it.stageMedia) { userItem = it; break; }
    }
    if (!userItem) return; // no preceding user message (e.g. the very first turn) — no-op
    await rewind(userItem.id, true);
  }

  /** "Always allow this session" (state 6) — session-scoped, client-side only. */
  function alwaysAllow(toolName: string): void {
    if (toolName) sessionAllow.add(toolName);
  }

  // ── Transcript history (resume replay + rewind-anchor uuids) ───────────────────────

  async function fetchTranscriptHistory(): Promise<HistoryEntry[]> {
    return (await readTranscriptHistory()) ?? [];
  }

  /** The transcript, or null when the server did not answer (a starved Mac, a cut link). */
  async function readTranscriptHistory(): Promise<HistoryEntry[] | null> {
    return (await readTranscriptPage())?.items ?? null;
  }

  /** Reads of the current conversation are numbered as they are ASKED: one asked earlier never
   *  replaces what one asked later brought, whichever answers last ({@link landedSeq}). */
  let askSeq = 0;
  /** The number of the read the chain and the screen follow. */
  let landedSeq = 0;

  /** The current conversation's transcript with its place in the handoff chain, or null. */
  async function readTranscriptPage(): Promise<(HistoryPage & { seq: number }) | null> {
    const seq = ++askSeq;
    try {
      const r = await api.get<HistoryPage & { appChat?: boolean }>(`/agent/chat-history?claudeId=${encodeURIComponent(claudeId)}${chatToolParam(claudeId)}`);
      // Set before the items enter the model: an image must not paint ahead of the socket's word.
      if (r?.appChat) session.appChat = true;
      return { ...pageOf(r), seq };
    } catch (err) {
      // A refusal (4xx: the project left the phone's list, signed out) is an answer: it settles,
      // never "reconnecting" forever. No answer or a 5xx is the link or a starved Mac: null.
      const status = (err as { status?: unknown })?.status;
      return typeof status === 'number' && status >= 400 && status < 500 ? { items: [], seq } : null;
    }
  }

  // ── The handoff chain (super-gecmis-kayip) ─────────────────────────────────────────
  // A context handoff starts a new Claude conversation in this pane; for the owner it is still ONE
  // conversation (2026-12-11: "Mesaj geçmişi kayboluyor"). The history is the current
  // conversation's transcript with the earlier ones of its chain above it, one whole conversation
  // per page, newest first: the first paint holds enough to read, the rest lands as he reads up.
  /** Which conversation the current page is (null: not known yet, or an older server). */
  let chainHead: string | null = null;
  /** The next earlier conversation to load, or null when none is left. */
  let olderCursor: string | null = null;
  /** The earlier conversations' rows already loaded, oldest first, and their wire entries (kept). */
  let olderItems: ChatItem[] = [];
  let olderRaw: HistoryEntry[] = [];
  /** The first row of each loaded earlier conversation, oldest first, and of the current one. */
  let olderHeads: string[] = [];
  let currentHead: string | null = null;
  /** The {@link chainHead} the screen draws (null: none drawn yet). */
  let drawnHead: string | null = null;
  /** The oldest conversation loaded (an agenda line's earlier read starts from it). */
  let olderOldest: string | null = null;
  let olderInFlight: Promise<boolean> | null = null;
  /** Every conversation of the chain already read (the current one too). */
  let chainSeen = new Set<string>();

  /** The server named which conversation answered: a new head (a handoff happened) starts the
   *  chain over from it. True when the head moved. */
  function noteChainHead(page: HistoryPage): boolean {
    if (!page.session) return false;
    if (page.session === chainHead) {
      // The log line can land after the first read of a fresh conversation: learned late, kept.
      if (!olderOldest && !olderCursor && page.older) olderCursor = page.older;
      return false;
    }
    chainHead = page.session;
    chainSeen = new Set([page.session]);
    olderCursor = page.older && page.older !== page.session ? page.older : null;
    olderItems = [];
    olderRaw = [];
    olderHeads = [];
    currentHead = null;
    olderOldest = null;
    olderInFlight = null;
    return true;
  }

  /** Read the next earlier conversation and put it ahead of the loaded ones. False: nothing left
   *  or the read failed (asked again on the next gesture). */
  function fetchOlder(): Promise<boolean> {
    if (olderInFlight) return olderInFlight;
    const want = olderCursor;
    const head = chainHead;
    if (!want) return Promise.resolve(false);
    olderInFlight = (async () => {
      try {
        const r = await api.get<HistoryPage>(`/agent/chat-history?claudeId=${encodeURIComponent(claudeId)}${chatToolParam(claudeId)}&session=${encodeURIComponent(want)}`);
        if (disposed || head !== chainHead || want !== olderCursor) return false;
        const page = pageOf(r);
        // An earlier conversation is read, never rewound into: its rows carry no rewind anchor.
        // One already on screen (a kept copy, or drawn before a handoff) keeps its id, whether it
        // stands there with its anchor or without: it is never drawn a second time.
        const read = page.items.map(toChatItem).filter((x): x is ChatItem => !!x);
        const rows = keepRowIds(conv.history, keepRowIds(conv.history, read).map(withoutAnchor));
        olderItems = [...rows, ...olderItems];
        olderRaw = [...page.items, ...olderRaw];
        if (rows.length) olderHeads = [rows[0].id, ...olderHeads];
        olderOldest = want;
        chainSeen.add(want);
        // A loop in the handoff log ends the walk: a conversation is never paged twice.
        olderCursor = page.older && !chainSeen.has(page.older) ? page.older : null;
        return true;
      } catch { return false; } finally { olderInFlight = null; }
    })();
    return olderInFlight;
  }

  /** Load earlier conversations until the history holds {@link CHAIN_FILL_MIN} rows to read (a
   *  fresh conversation after a handoff has only a few), or the chain ends. */
  async function fillOlder(current: number): Promise<void> {
    while (olderCursor && olderItems.length + current < CHAIN_FILL_MIN) {
      if (!(await fetchOlder())) return;
    }
  }

  /** The history to draw: the loaded earlier conversations, then the current one. `above`: rows of a
   *  kept copy that stand for the earlier ones not read yet. */
  function joinHistory(current: ChatItem[], above: ChatItem[] = []): Pick<ConversationModel, 'history' | 'historyMore' | 'historyBreaks'> {
    currentHead = current.length ? current[0].id : null;
    drawnHead = chainHead;
    return { history: withOlder(above.length ? [...above, ...current] : current), historyMore: olderCursor ? true : undefined, historyBreaks: breaksNow() };
  }

  /** The rows on screen of the conversations before the current one, while some are still unread: they
   *  stand for those until they are read, so a new answer never takes them away. Never rows of the
   *  current conversation itself: a long one's answer holds its newest rows only, so over a kept copy
   *  (no known first row) only an answer short enough to be whole tells the two apart. */
  function shownAbove(current: ChatItem[]): ChatItem[] {
    if (!olderCursor) return [];
    const fresh = new Set(current.map((it) => it.id));
    const head = currentHead ? conv.history.findIndex((it) => it.id === currentHead) : -1;
    if (head < 0 && current.length >= CHAIN_FILL_MIN) return [];
    const at = head >= 0 ? head : conv.history.findIndex((it) => fresh.has(it.id));
    return (at < 0 ? conv.history : conv.history.slice(0, at)).map(withoutAnchor);
  }

  /** The earlier conversations come along with the first paint when the Mac is quick
   *  ({@link CHAIN_FILL_GRACE_MS}); with no row at all to show, it waits for the first that has one. */
  async function fillBeforePaint(current: number): Promise<void> {
    await Promise.race([fillOlder(current), new Promise((done) => setTimeout(done, CHAIN_FILL_GRACE_MS))]);
    while (!disposed && !current && !conv.history.length && !olderItems.length && olderInFlight) await olderInFlight;
  }

  /** Where each joined conversation after the oldest one opens (ConversationModel.historyBreaks). */
  function breaksNow(): string[] | undefined {
    if (!olderItems.length) return undefined;
    const ids = [...olderHeads.slice(1), ...(currentHead ? [currentHead] : [])];
    return ids.length ? ids : undefined;
  }

  async function loadOlderPage(): Promise<void> {
    if (!olderCursor || olderInFlight || disposed) return;
    applyAndNotify(() => { conv = { ...conv, historyOlderLoading: true }; });
    const head = chainHead;
    await fetchOlder();
    if (!disposed) drawOlder(head);
  }

  /** `base` with the loaded earlier conversations as one block, in their own order, right above the
   *  current one. A kept copy's rows of conversations not read yet stay above the block while there is
   *  little else to read; past that, and once the whole chain is read, it alone is what came before
   *  (a kept row can be an old one of a long conversation just read, whose page holds only its end). */
  function withOlder(base: ChatItem[]): ChatItem[] {
    if (!olderItems.length) return base;
    const loaded = new Set(olderItems.map((it) => it.id));
    const at = currentHead ? base.findIndex((it) => it.id === currentHead) : -1;
    const before = at < 0 ? base : base.slice(0, at);
    const short = olderItems.length + (at < 0 ? 0 : base.length - at) < CHAIN_FILL_MIN;
    return [...(olderCursor && short ? before.filter((it) => !loaded.has(it.id)) : []), ...olderItems, ...(at < 0 ? [] : base.slice(at))];
  }

  /** Draw what {@link fetchOlder} brought for the chain of `head`. A handoff meanwhile moved it: the
   *  replay that saw the handoff draws the new chain. */
  function drawOlder(head: string | null): void {
    if (head !== chainHead) { applyAndNotify(() => { conv = { ...conv, historyOlderLoading: undefined }; }); return; }
    applyAndNotify(() => {
      conv = { ...conv, history: withOlder(conv.history), historyMore: olderCursor ? true : undefined, historyBreaks: breaksNow(), historyOlderLoading: undefined };
    });
    keepJoined();
  }

  /** {@link fillOlder} behind a chat that is already drawn: each earlier one joins as it comes. */
  async function fillOlderBehind(current: number): Promise<void> {
    const head = chainHead;
    while (olderCursor && olderItems.length + current < CHAIN_FILL_MIN) {
      applyAndNotify(() => { conv = { ...conv, historyOlderLoading: true }; });
      const ok = await fetchOlder();
      if (disposed) return;
      drawOlder(head);
      if (!ok || head !== chainHead) return;
    }
  }

  /** The kept copy holds the joined history, so a reopen draws the earlier conversations at once. */
  let currentRaw: HistoryEntry[] = [];
  function keepJoined(): void {
    if (!vault || !currentRaw.length) return;
    const all = olderRaw.length ? [...olderRaw, ...currentRaw] : currentRaw;
    if (superView) keepSuperTranscript(vault, claudeId, all, undefined, agent || 'main');
    keepChatTranscript(vault, claudeId, all, { appChat: !!session.appChat });
  }

  async function loadEarlier(since: number, before?: number): Promise<ChatItem[] | null> {
    if (!Number.isFinite(since) || since <= 0) return [];
    const upTo = before !== undefined && Number.isFinite(before) && before > 0 ? `&before=${Math.floor(before)}` : '';
    // The pane already holds the earlier conversations it loaded: the read goes on from the oldest.
    const from = olderOldest ? `&from=${encodeURIComponent(olderOldest)}` : '';
    try {
      const r = await api.get<{ items: HistoryEntry[] }>(`/agent/chat-history?claudeId=${encodeURIComponent(claudeId)}${chatToolParam(claudeId)}&earlier=${Math.floor(since)}${upTo}${from}`);
      if (!Array.isArray(r?.items)) return null;
      return r.items.map(toChatItem).filter((x): x is ChatItem => !!x);
    } catch { return null; }
  }

  function toChatItem(h: HistoryEntry): ChatItem | null {
    const it = historyChatItem(h, `hist-${++itemSeq}`);
    if (!it || it.kind !== 'text') return it;
    if (superView) return superHistoryItem(it);
    // A replayed Assistant block keeps its words, never its notch cue (lib/notchCue.ts).
    return mode === 'assistant' ? { ...it, text: stripNotchCue(it.text) } : it;
  }

  /** Ends the first read's wait, or asks beside a hung one (Retry). */
  let askHistoryNow: (() => void) | null = null;
  /** Resume replay: `--resume` never re-emits past frames, so a resumed chat would open
   *  blank without this. Lands in `conv.history` (never `items`) so the async arrival can't
   *  shift positions the live reducer bookkeeping recorded. */
  async function seedHistory(): Promise<void> {
    const pause = (ms: number) => new Promise<void>((r) => {
      const go = () => { clearTimeout(timer); askHistoryNow = null; r(); };
      const timer = setTimeout(go, ms);
      askHistoryNow = () => { arm(); go(); };
    });
    let overdue: ReturnType<typeof setTimeout> | undefined;
    const sayFailed = () => {
      if (disposed || !conv.historyPending) return;
      if (keptShown) { if (!conv.historyKept) applyAndNotify(() => { conv = { ...conv, historyKept: true }; }); }
      else if (!conv.historyFailed) applyAndNotify(() => { conv = { ...conv, historyFailed: true }; });
    };
    /** One clock over the whole wait, however many reads it takes; Retry starts it again. */
    const arm = () => { clearTimeout(overdue); overdue = setTimeout(sayFailed, HISTORY_OVERDUE_MS); };
    /** One read; Retry asks beside one still out: the first answer wins. */
    const read = () => new Promise<Awaited<ReturnType<typeof readTranscriptPage>>>((done) => {
      let out = 0;
      const ask = () => {
        out += 1;
        void readTranscriptPage().then((page) => {
          out -= 1;
          if (page === null && out > 0) return;
          askHistoryNow = null;
          done(page);
        });
      };
      askHistoryNow = () => { arm(); ask(); };
      ask();
    });
    const since = Date.now();
    /** The Mac answered with nothing yet: whatever comes later was written since. */
    let readEmpty = false;
    // The conversation draws its kept tail at once (super/superKept.ts; on the phone it outlives
    // a reload, lib/phoneKeep.ts); the server's transcript replaces it below. A Super keeps one
    // copy per Super (main's, or the member's this chat speaks as); any other chat its own.
    let keptShown = false;
    const showKept = () => {
      if (!vault) return;
      // By the conversation's own id first: whether this chat reads as a Super mirror or a
      // member's (superMirrorIds, chatAgentBinding) can be learned only after a reload's first
      // frame, and a copy kept under one slot must still be found under the other.
      const own = readKeptChatTranscript(vault, claudeId);
      const items = own?.items ?? (superView ? readKeptSuperTranscript(vault, claudeId, undefined, agent || 'main') : null);
      // An app chat's copy is drawn under the app-chat rule from its first frame, never ahead of it.
      if (own?.appChat) session.appChat = true;
      const shown = (items ?? []).map(toChatItem).filter((x): x is ChatItem => !!x);
      if (shown.length) { keptShown = true; applyAndNotify(() => { conv = { ...conv, history: shown, historyFailed: undefined }; }); }
    };
    if (vault) {
      // The phone reads its kept copies back beside the first render (lib/phoneKeep.ts): a chat
      // seeded in that moment (one restored by a reload) waits for that read, bounded, first.
      const pendingKeep = phoneKeepPending();
      if (pendingKeep) { await pendingKeep; if (disposed) return; }
      showKept();
    }
    // Another read of this conversation (the list's read ahead, the waiting pane's) can answer
    // before this one, asked later: its rows are drawn then, never held for a second late answer.
    const offKept = onTranscriptKept((v, id) => {
      if (disposed) { offKept(); return; }
      if (v === vault && id === claudeId && conv.historyPending && !conv.history.length && !conv.items.length) showKept();
    });
    // Still pending while the read is out: the server's answer is what settles it. A failed read
    // is asked again (slower each time) until the server answers. Meanwhile a kept copy on screen
    // stays and says so; with nothing kept the chat says its past did not come, never that it is new.
    arm();
    const stop = () => { offKept(); clearTimeout(overdue); };
    const backoff = (attempt: number) => pause(RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)]);
    for (let attempt = 0; ; attempt++) {
      const page = await read();
      if (disposed) { stop(); return; }
      // A reconnect's replay asked later already drew this chat: this answer is the older one.
      if (!conv.historyPending && (page === null || page.seq < landedSeq)) { stop(); return; }
      if (page === null) {
        if (keptShown || attempt >= HISTORY_FAILED_AFTER) sayFailed();
        await backoff(attempt);
        if (disposed) { stop(); return; }
        continue;
      }
      // One asked later landed but has drawn nothing yet: ask again, never go back to the older.
      if (page.seq < landedSeq) {
        await backoff(attempt);
        if (disposed || !conv.historyPending) { stop(); return; }
        continue;
      }
      const got = page.items;
      // A resumed chat HAS a past: an empty first read is the Mac still writing it (the
      // phone opened the chat right after its resume, telefon-premium-cita C1/D3: it drew "Say
      // something to start" for good). Ask again a few times before calling it empty; live words
      // arriving meanwhile end the wait.
      if (resume && got.length === 0 && !keptShown && attempt < RESUME_EMPTY_RETRY_MS.length
        && conv.items.length === 0 && conv.pending.length === 0) {
        readEmpty = true;
        await pause(RESUME_EMPTY_RETRY_MS[attempt]);
        if (disposed || !conv.historyPending) { stop(); return; }
        continue;
      }
      landedSeq = page.seq;
      const rows = got.map(toChatItem).filter((x): x is ChatItem => !!x);
      // A conversation that took over another by a handoff: the earlier one comes along before the
      // first paint whenever this one alone is too short to read (super-gecmis-kayip), if it is quick.
      noteChainHead(page);
      await fillBeforePaint(rows.length);
      if (disposed) { stop(); return; }
      // A replay asked later landed meanwhile: what it drew stays; nothing drawn yet, ask again.
      if (landedSeq !== page.seq) {
        if (conv.historyPending) await backoff(attempt);
        if (disposed || !conv.historyPending) { stop(); return; }
        continue;
      }
      stop();
      const items = keepRowIds(conv.history, rows);
      // The earlier conversations are still on their way, and what is on screen holds them: its rows
      // stay above the new answer until they are read, so nothing is held back and nothing goes away.
      const above = olderItems.length + items.length < CHAIN_FILL_MIN ? shownAbove(items) : [];
      currentRaw = got;
      keepJoined();
      // Settled either way: an empty or unreadable transcript is a seed too (historyPending).
      // A late answer can hold what was written since the chat opened, which is live already: folded,
      // never drawn twice. Folded only with rows written during the wait: a repeated "devam" would
      // match the old one and take the new bubble off the screen (review 0792eae82).
      if (items.length && conv.items.length) {
        const written = got.filter((h) => (h.at ?? 0) >= since - CLOCK_SLACK_MS).map(toChatItem).filter((x): x is ChatItem => !!x);
        applyReplay(got, readEmpty ? items : written, above);
        applyAndNotify(() => { conv = { ...conv, ...SEEDED }; });
      } else {
        const joined = joinHistory(items, above);
        applyAndNotify(() => { conv = { ...conv, ...(joined.history.length ? joined : { historyMore: joined.historyMore }), ...SEEDED }; });
      }
      void fillOlderBehind(items.length);
      return;
    }
  }

  /**
   * After a reconnect: replay what streamed while the socket was away. The live child kept
   * writing its transcript, so chat-history has it; {@link mergeReplay} folds it in so nothing
   * shows twice. Each fetch has its own timeout and is retried on the reconnect backoff (the
   * forwarder can drop or hang a request), never faster. A later reconnect supersedes it.
   */
  let replayGen = 0;
  async function replayMissed(): Promise<void> {
    const gen = ++replayGen;
    for (let attempt = 0; ; attempt++) {
      const seq = ++askSeq;
      let page: HistoryPage | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const r = await Promise.race([
          api.get<HistoryPage & { appChat?: boolean }>(`/agent/chat-history?claudeId=${encodeURIComponent(claudeId)}${chatToolParam(claudeId)}`),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), CONNECT_TIMEOUT_MS); }),
        ]);
        if (r?.appChat) session.appChat = true;
        page = pageOf(r);
      } catch { page = null; } finally { clearTimeout(timer); }
      if (disposed || gen !== replayGen) return;
      if (page) {
        // A read asked later has landed, or there is nothing to replay: the chain stays as it is.
        if (seq < landedSeq) return;
        if (!page.items.length && !(page.older && page.session !== chainHead)) return;
        landedSeq = seq;
        noteChainHead(page);
        // A handoff while the socket was away: the transcript is a new conversation now, and the
        // one he was reading comes back above it (it was the whole history before this fix), so what
        // is on screen stays until that one is read: live words of the earlier one are folded into it,
        // never beside it. Nothing drawn and nothing live yet: as the first read paints.
        const first = drawnHead === null && !conv.items.length;
        const moved = chainHead !== drawnHead;
        if (moved) {
          await (first ? fillBeforePaint(page.items.length) : fillOlder(page.items.length));
          if (disposed || gen !== replayGen || landedSeq !== seq) return;
        }
        currentRaw = page.items.length ? page.items : currentRaw;
        const rows = keepRowIds(conv.history, page.items.map(toChatItem).filter((x): x is ChatItem => !!x));
        applyReplay(page.items, undefined, moved && !first ? [] : shownAbove(rows));
        if (conv.historyPending && conv.history.length && chainHead === drawnHead) applyAndNotify(() => { conv = { ...conv, ...SEEDED }; });
        if (first) void fillOlderBehind(page.items.length);
        return;
      }
      if (attempt >= RECONNECT_BACKOFF_MS.length - 1) return;
      await new Promise((r) => setTimeout(r, RECONNECT_BACKOFF_MS[attempt]));
      if (disposed || gen !== replayGen) return;
    }
  }

  /** `matchIn`: the only rows a live item may be matched with, on a first read (absent: a
   *  reconnect's replay, matched with the whole joined chain). */
  function applyReplay(entries: HistoryEntry[], matchIn?: ChatItem[], above: ChatItem[] = []): void {
    // A row already on screen keeps its id: the view follows and holds rows by it, and a chat whose
    // rows all came back under new ids stopped following its end.
    const current = keepRowIds(conv.history, entries.map(toChatItem).filter((x): x is ChatItem => !!x));
    // No rows: nothing to replay, unless a handoff just opened this conversation. What was on screen,
    // his live words too, is then in the earlier ones just read.
    if (!current.length && (currentHead || !olderItems.length)) return;
    // Matched against the whole chain: a live row of the conversation before a handoff is in an
    // earlier page now, and must not stay behind as a second copy at the bottom.
    const { history: transcript, historyMore } = joinHistory(current, above);
    const { kept, twins } = mergeReplay(matchIn ?? transcript, conv.items, !!matchIn);
    // A live row that moves into the history keeps its id, so it stays the same element on screen: a
    // reader on it is held there when the past lands above him (gecmis-gec-gelince). Not one whose
    // row the history already draws: that row keeps its own.
    const drawn = new Set(conv.history.map(historyRowKey));
    const named = keepRowIds(twins.filter((it) => !drawn.has(historyRowKey(it))), transcript);
    const renamed = new Map(transcript.flatMap((it, i) => (it.id === named[i].id ? [] : [[it.id, named[i].id] as const])));
    if (renamed.size) {
      const now = (id: string) => renamed.get(id) ?? id;
      olderItems = olderItems.map((it) => (renamed.has(it.id) ? { ...it, id: now(it.id) } : it));
      olderHeads = olderHeads.map(now);
      if (currentHead) currentHead = now(currentHead);
    }
    const historyBreaks = breaksNow();
    const { history, items } = splitAtSteps(named, conv.items, kept, currentHead);
    const at = new Map(items.map((it, i) => [it.id, i]));
    const nowAt = (pos: number) => at.get(conv.items[pos]?.id);
    // Live position bookkeeping follows the items that stayed; a block whose item is recorded
    // simply starts a fresh card if more of it streams. A recorded step that stays live still
    // takes its result.
    const stays = new Set(kept);
    for (const [index, pos] of [...openBlocksByIndex]) {
      const next = stays.has(pos) ? nowAt(pos) : undefined;
      if (next === undefined) openBlocksByIndex.delete(index); else openBlocksByIndex.set(index, next);
    }
    for (const [toolId, pos] of [...toolCardPos]) {
      const next = nowAt(pos);
      if (next === undefined) toolCardPos.delete(toolId); else toolCardPos.set(toolId, next);
    }
    applyAndNotify(() => { conv = { ...conv, history, items, historyMore, historyBreaks }; });
  }

  /** Backfill transcript uuids onto live-sent user items (the protocol never echoes them),
   *  matching text from the END of both sequences — the live items are always the
   *  transcript's tail. Called lazily after each turn and before an anchor-less rewind. */
  let uuidSyncInFlight: Promise<void> | null = null;
  function syncTranscriptUuids(): Promise<void> {
    if (uuidSyncInFlight) return uuidSyncInFlight;
    uuidSyncInFlight = (async () => {
      try {
        const entries = (await fetchTranscriptHistory()).filter((h) => h.kind === 'user' && h.uuid);
        if (disposed || !entries.length) return;
        const items = conv.items.slice();
        let changed = false;
        let e = entries.length - 1;
        for (let i = items.length - 1; i >= 0 && e >= 0; i--) {
          const it = items[i];
          // A super event chip stands for text the server wrote; it matches no row, and a
          // search for it would run past every older row and stop the backfill there.
          if (it.kind !== 'user' || it.superEvent || it.stageMedia) continue;
          while (e >= 0 && entries[e].text !== it.text) e--;
          if (e < 0) break;
          if (!it.uuid) { items[i] = { ...it, uuid: entries[e].uuid }; changed = true; }
          e--;
        }
        if (changed) applyAndNotify(() => { conv = { ...conv, items }; });
      } finally {
        uuidSyncInFlight = null;
      }
    })();
    return uuidSyncInFlight;
  }

  function clearAttention(): void {
    if (!session.attention) return;
    applyAndNotify(() => { session.attention = false; });
  }

  function setAgentsWorking(working: boolean): void {
    if (teammatesWorking === working || disposed) return;
    teammatesWorking = working;
    // Nothing in the transcript changed, so no render flush: only the surface's tab and dock
    // chip turn on this.
    notify();
  }

  function dispose(opts?: { respawn?: boolean }): void {
    childAlarm.dispose();
    if (disposed) return;
    disposed = true;
    unregisterUnsent();
    // A queued trailing flush would otherwise fire into subscribers whose component is on
    // its way out — and, worse, keep this whole closure alive for a frame after the pane
    // that owned it stopped existing.
    // The stored queue (phone) keeps this session's last rows for the chat's next session; this
    // one stops writing it. FIRST, before any teardown step that could throw, so a dead session
    // never keeps owning the entry.
    if (parkDurable) {
      parkDurable = false;
      try { saveParked(vault, claudeId, conv.queued, !!conv.queuePaused); } finally { releaseParked(vault, claudeId, id); }
    }
    renderFlush.cancel();
    speech?.dispose();
    unlendCue?.();
    dropBrowserLive(session.id);
    if (panelHeld) clearPanelBrowser(vault);
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    clearConnectTimer();
    clearStableTimer();
    if (resubmitTimer) { clearTimeout(resubmitTimer); resubmitTimer = null; }
    if (outboxTimer) { clearTimeout(outboxTimer); outboxTimer = null; }
    window.removeEventListener('online', onWake);
    window.removeEventListener('pageshow', onWake);
    document.removeEventListener('visibilitychange', onWake);
    endVerify();
    link.up();
    document.removeEventListener('visibilitychange', onPageVisibility);
    // Goodbye on purpose: the server ends the child as it always did on a closed tab, instead
    // of keeping it detached for a reattach that will never come.
    if (ws.readyState === WebSocket.OPEN) { try { ws.send(JSON.stringify(opts?.respawn ? { type: 'end', respawn: true } : { type: 'end' })); } catch { /* closing */ } }
    try { ws.close(); } catch { /* already closing */ }
    try { container.remove(); } catch { /* already detached */ }
  }

  // `minimized` as an accessor: shown again (true -> false) fires the subscribers, so a pane
  // whose renders were held while hidden draws its current state in the same placement pass.
  Object.defineProperty(session, 'superDigest', { enumerable: true, configurable: true, get: () => superDigest });
  let minimizedFlag = false;
  Object.defineProperty(session, 'minimized', {
    enumerable: true,
    configurable: true,
    get: () => minimizedFlag,
    set: (v: boolean) => {
      const shown = minimizedFlag && !v;
      minimizedFlag = !!v;
      if (shown && !disposed) renderFlush.flush();
    },
  });

  // A resumed conversation replays its transcript into `conv.history` (fire-and-forget —
  // an empty/missing transcript just leaves history empty, exactly like a fresh session).
  if (resume) void seedHistory();

  return session;
}
