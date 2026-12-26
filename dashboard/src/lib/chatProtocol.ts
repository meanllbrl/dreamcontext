/**
 * Pure NDJSON → typed-event parser for the Agent Chat view (beta). Translates the raw
 * stream-json frames a headless `claude -p --output-format stream-json` process emits
 * into a small typed `ChatEvent` union the chat UI renders from, and builds the reply
 * frames the UI sends back over the control channel.
 *
 * Zero imports, no side effects — every export is a pure function over its arguments, so
 * this module is unit-testable against inline NDJSON fixtures with no server/DOM/WS in
 * the loop. `agent-chat.ts` (the WS relay) and `chatSession.ts` (the client engine) both
 * depend on this as the single source of truth for the frame shapes.
 *
 * Frame vocabulary is the empirically-verified `claude` CLI 2.1.218 stream-json protocol
 * (spike results, task_nQb0y85X): `system:init`, `stream_event` (raw Anthropic SSE deltas),
 * `assistant` (full API message, one content block per frame), `control_request`
 * (`can_use_tool` — permission prompts AND AskUserQuestion, discriminated by
 * `requires_user_interaction`), `result` (final turn summary), plus assorted noise frames
 * (`system:hook_started`/`hook_response`/`status`/`thinking_tokens`, `rate_limit_event`)
 * that MUST be tolerated, never thrown on. `parseChatLine`/`toChatEvent` never throw on any
 * well-formed JSON object — an unrecognized shape degrades to `{kind:'ignored'}` rather than
 * crashing the relay or the UI's event loop.
 */
import { narrationText } from './narration';

// ─── Typed events ────────────────────────────────────────────────────────────────

export interface QuestionOption {
  label: string;
  description?: string;
  /** A self-contained HTML fragment to compare this option by (the CLI's `preview`, sent
   *  because the chat spawn sets `CLAUDE_CODE_QUESTION_PREVIEW_FORMAT=html`). */
  preview?: string;
}

/** How a question is answered. `choice` (the CLI's default) picks from `options`; `text`
 *  and `number` carry no options at all — they exist only while the spawn sets
 *  `CLAUDE_CODE_QUESTION_EXTENDED`. */
export type QuestionKind = 'choice' | 'text' | 'number';

export interface QuestionSpec {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
  kind?: QuestionKind;
  /** One helper line under the question — the "why am I being asked" the card shows. */
  description?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
}

/**
 * One assistant turn's token footprint, straight off the `assistant` frame's
 * `message.usage`. `total` is the sum the CONTEXT WINDOW actually holds — fresh input +
 * both cache buckets + the output just produced — which is the same arithmetic the server
 * does over a flushed transcript (agent-terminal.ts's `computeSessionStats`).
 *
 * Why the client needs its own copy: Claude Code ≥2.1.x flushes a live session's transcript
 * only on exit/rotation, so `GET /api/agent/session-stats` reports nulls for the entire life
 * of a chat — the stream is the ONLY live source of these numbers.
 */
export interface TurnUsage {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
  /** input + cacheCreation + cacheRead + output — how full the window is after this turn. */
  total: number;
  /** The model that ran the turn, for picking a Claude model's 200K vs 1M window. */
  model?: string;
  /** The window as a bridge tool's run reported it; null = unknown. Absent on Claude's frames. */
  window?: number | null;
}

/** Running totals the CLI reports for a task, on both `task_progress` (live, once per tool
 *  use) and `task_notification` (final). `durationMs` is the CLI's own measure of how long
 *  the task ran — preferred over any wall-clock the client could compute. */
export interface TaskUsage {
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
}

/**
 * The Agent tool's OWN structured result, lifted off the `tool_use_result` sibling that
 * rides alongside `message` on the top-level `user` tool_result frame. This is the only
 * channel that reports which model a sub-agent actually ran on — no `task_*` frame carries
 * it (verified against CLI 2.1.220's own zod schemas and a live spike; see
 * {@link fromToolUseResult}).
 *
 * Two shapes arrive, and both are handled because both are real:
 *   • `async_launched` — the default (agents run in the background), so this lands
 *     IMMEDIATELY after `task_started` and gives the row its model while it is still
 *     running. Carries `resolvedModel` only.
 *   • `completed` — a `run_in_background:false` dispatch, landing at the very end with the
 *     full accounting: `resolvedModel`, `totalDurationMs`, `totalTokens`,
 *     `totalToolUseCount` (and `modelsUsed` when the run swapped models mid-flight).
 */
export interface SubAgentResult {
  /** The CLI's own agent id — identical to `task_id` on the `task_*` frames (verified), so
   *  it correlates a result back to its run even without a `tool_use_id`. */
  agentId?: string;
  /** Full model id the sub-agent actually ran on, e.g. `claude-haiku-4-5-20251001`. */
  resolvedModel?: string;
  /** Ordered distinct models used; length > 1 means the run swapped models mid-flight. */
  modelsUsed?: string[];
  totalDurationMs?: number;
  totalTokens?: number;
  totalToolUseCount?: number;
}

/** One entry of the CLI's live background-shell roster (`system:background_tasks_changed`). */
export interface BackgroundTaskEntry {
  taskId: string;
  /** `local_bash` for a backgrounded shell command. Carried verbatim so a future task type
   *  can be told apart rather than assumed to be a shell. */
  taskType?: string;
  description?: string;
}

/** A pane's resolved context-handoff ladder, as the server sees it on disk. The two
 *  thresholds ride along because the composer WORDS the ECO lamp from them — the UI
 *  exposes on/off only, but it has to say where the nudge turns firm and where it
 *  turns severe. `nudgeAt`/`hardAt` are the composer's band edges (CONTEXT_BAND_EDGES,
 *  owned by src/lib/setup-config.ts); the literals below are only the last-resort
 *  fallback for a frame from an older server that does not send them. */
/** One frame of the session's headless browser, as `browser-mirror.ts` sends it. `data` is a
 *  base64 JPEG; `width`/`height` are the page's CSS size, which the view reserves as its ratio. */
export interface BrowserFrame {
  data: string;
  width: number;
  height: number;
  url: string;
  title: string;
  at: number;
  /** Chrome's screencast metadata (the panel browser maps a click back to page pixels with it). */
  metadata?: { deviceWidth: number; deviceHeight: number; offsetTop: number; pageScaleFactor: number };
}

/**
 * Where the agent just clicked or typed on its browser's page, in the page's CSS pixels (the
 * agent cursor, src/server/browser-pointer.ts). `secret`: typing into a password field.
 */
export interface BrowserPointer {
  kind: 'click' | 'type';
  x: number;
  y: number;
  box: [number, number, number, number] | null;
  vw: number;
  vh: number;
  secret: boolean;
  at: number;
}

/** The Super panel's browser, as its server module reports it (src/server/panel-browser.ts). */
export interface PanelBrowserState {
  state: 'idle' | 'starting' | 'live' | 'closed' | 'failed';
  reason?: string;
  title?: string;
  url?: string;
  superActing?: { verb: string; at: number };
  /** The browser's tabs, in the order they opened, and the shown one's id. */
  tabs?: PanelBrowserTab[];
  tab?: string;
  /** The owner's fluid mode. */
  fluid?: boolean;
  /** An agent opened an address as a tab: `show` = bring the Browser tab forward. */
  opened?: { at: number; show: boolean };
}

export interface PanelBrowserTab { id: string; url: string; title: string }

/** Text from the server drawn as text only: capped, control and bidi characters stripped (C10). */
export function plainLine(v: unknown, max = 120): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '').slice(0, max) : '';
}

/** A context handoff as the server watches it happen (src/lib/handoff-progress.ts). MIRRORED
 *  from the server's `HandoffRun` wire shape; change one side, change the other. `id` is the
 *  run's start time and its identity: a replayed frame updates the same card. */
export interface HandoffProgress {
  id: number;
  stage: 'clearing' | 'resuming' | 'done' | 'failed';
  task: string;
  title: string;
  contextTokens?: number;
  postTokens?: number;
  message?: string;
  /** `super`: the Super Agent's handoff, written to its own file — the card names no task. */
  kind?: 'super';
}

export interface ContextHandoffState {
  enabled: boolean;
  nudgeAt: number;
  hardAt: number;
  remindEvery: number;
  /** A person flipped THIS pane's switch. False: the pane follows this Mac's Eco mode live. */
  chosen?: boolean;
}

/**
 * What a pane's ECO lamp shows: the pane's own switch when a person chose it, otherwise this
 * Mac's Eco mode as Settings holds it NOW, so turning Eco on in Settings lights every open chat
 * in every project at once, the same way the hooks read it (src/lib/context-watch.ts).
 */
export function shownContextHandoff(state: ContextHandoffState | undefined, machineEco: boolean): ContextHandoffState | undefined {
  if (!state || state.chosen) return state;
  return state.enabled === machineEco ? state : { ...state, enabled: machineEco };
}

export type ChatEvent =
  | { kind: 'init'; sessionId: string; model?: string; permissionMode?: string; capabilities?: string[]; version?: string; slashCommands?: string[] }
  /** The pane's context-handoff toggle as the SERVER has it on disk. Sent TWICE: once at
   *  connect (alongside the cached slash-commands — this server's established way of
   *  augmenting the CLI's own `init`, which cannot carry a dreamcontext field), so a
   *  RESUMED pane shows server truth rather than a remembered click; and again after every
   *  `setContextHandoff`, so the switch is confirmation rather than optimism. */
  | { kind: 'context-handoff'; state: ContextHandoffState }
  /** A context handoff moving through its stages — the chat draws it live. */
  | { kind: 'handoff-progress'; run: HandoffProgress }
  /** One frame of the session's headless browser (server: src/server/browser-mirror.ts). Not
   *  conversation state: chatSession hands it to `chat/browserLiveStore.ts` before the reducer, so
   *  a frame never re-renders the transcript. */
  | { kind: 'browser-frame'; frame: BrowserFrame; source?: 'panel' }
  /** That browser went away (closed by the agent, or its session ended). */
  | { kind: 'browser-closed' }
  | { kind: 'browser-pointer'; pointer: BrowserPointer }
  /** The Super panel's browser state (super-sag-panel C10): its frames ride `browser-frame` with source panel. */
  | { kind: 'panel-browser-state'; state: PanelBrowserState }
  /** The Super Agent's spoken turn opened (read its answer aloud) or ended. */
  | { kind: 'voice-turn'; open: boolean }
  /** The CLI's authoritative roster of tasks STILL RUNNING in the background, pushed on
   *  every change (empirically verified on CLI 2.1.220: fires when a `run_in_background`
   *  Bash starts, and again with `tasks: []` when the last one ends).
   *
   *  Load-bearing for two things the `task_*` frames alone can't do: it is the only frame
   *  that says a shell is still alive RIGHT NOW (so a roster that lost an entry without a
   *  terminal `task_updated` — a shell reaped with the process — can be reconciled), and it
   *  carries entries for shells whose `task_started` we never saw. It deliberately does NOT
   *  carry terminal state: a finished task simply drops out of `tasks`, so completion still
   *  comes from `task-updated`/`task-notification`. */
  | { kind: 'background-tasks'; tasks: BackgroundTaskEntry[] }
  /** A `Task`/`Agent`-tool sub-agent was dispatched. Empirically verified on CLI
   *  2.1.218/2.1.220 (real Agent-tool spikes): the sub-agent's own assistant text/thinking
   *  is NEVER streamed to the parent, so its NARRATIVE can only be reconstructed from this
   *  frame + `task-updated`/`task-progress`/`task-notification` below.
   *
   *  Its TOOL CALLS, however, ARE streamed to the parent — as ordinary `assistant`
   *  tool_use frames (and `user` tool_result frames) carrying a top-level
   *  `parent_tool_use_id`. Those are deliberately dropped from the parent transcript
   *  (see {@link frameParent}) rather than rendered: this card is the sub-agent's
   *  representation here, and its step-by-step belongs in the drill-in. */
  | { kind: 'task-started'; taskId: string; toolUseId?: string; description: string; subagentType?: string; taskType?: string; prompt?: string }
  /** A lifecycle status patch for an already-started task (e.g. `status:'completed'`). */
  | { kind: 'task-updated'; taskId: string; status?: string; endTime?: number }
  /** Live progress for a still-running task, emitted once per tool use (verified on CLI
   *  2.1.220: 7 frames over a ~68s run). The ONLY channel that reports what a sub-agent is
   *  doing right now — `activity` is a fresh description of the current step ("Running List
   *  directory contents of /usr/share"), NOT the task's static name — plus running usage
   *  totals. `usage.durationMs` here is the CLI's own measure of the run so far. */
  | { kind: 'task-progress'; taskId: string; toolUseId?: string; activity?: string; subagentType?: string; lastToolName?: string; summary?: string; usage?: TaskUsage }
  /** The sub-agent's own run finished (or reported progress): final status, a short
   *  summary, and usage totals. `outputFile` (the sub-agent's own transcript path) is
   *  carried through but is NOT trusted/used client-side — the drill-in transcript is
   *  fetched via the server-derived `?subagent=` history route instead (see
   *  agent-chat.ts), never from this client-visible path. */
  | { kind: 'task-notification'; taskId: string; toolUseId?: string; status?: string; outputFile?: string; summary?: string; usage?: TaskUsage }
  | { kind: 'block-start'; index: number; blockType: 'text' | 'thinking' | 'tool_use'; toolName?: string; toolUseId?: string; toolInput?: unknown; parentToolUseId?: string }
  | { kind: 'text-delta'; index: number; text: string }
  | { kind: 'thinking-delta'; index: number; text: string }
  | { kind: 'block-stop'; index: number }
  | { kind: 'assistant-tool-use'; toolUseId: string; name: string; input: unknown; parentToolUseId?: string; turnUsage?: TurnUsage }
  /** The full-message echo of a text/thinking content block on an `assistant` frame. LOAD-
   *  BEARING for short replies: the CLI often emits NO `text_delta` at all for a brief text
   *  block (observed empirically — "pong" arrived only in the assistant frame), so the echo
   *  is the AUTHORITATIVE full text that upgrades (or, for synthetic local-command replies
   *  like "Set effort level to low", creates) the transcript item. */
  | { kind: 'assistant-text'; text: string; synthetic: boolean; parentToolUseId?: string; turnUsage?: TurnUsage; narration?: boolean }
  | { kind: 'assistant-thinking'; text: string; turnUsage?: TurnUsage }
  /** The CLI is compacting the conversation (`system/status` with `status:'compacting'`). A big
   *  window takes minutes to summarise, so the transcript says so instead of looking stuck. */
  | { kind: 'compact-start' }
  /** A compaction failed (`system/status` back to null with `compact_result` other than
   *  `success`). A success needs no frame of its own: `compact-boundary` follows it. */
  | { kind: 'compact-failed' }
  /** The conversation was compacted (`system/compact_boundary`, captured from CLI 2.1.261):
   *  everything above this line is now a summary to the model. Token counts are absent when
   *  the CLI leaves `compact_metadata` out. */
  | { kind: 'compact-boundary'; trigger?: 'manual' | 'auto'; preTokens?: number; postTokens?: number }
  /** The summary the compaction wrote: the `isSynthetic` user frame right after the boundary,
   *  whose text starts with {@link COMPACT_SUMMARY_PREFIX}. Raw, preamble included. */
  | { kind: 'compact-summary'; text: string }
  /** The CLI has no usable credentials, so the turn never reached the API. Empirically
   *  verified against CLI 2.1.220 in an isolated unauthenticated HOME: the frame is an
   *  ordinary `assistant` text block carrying `model:'<synthetic>'`, `is_api_error_message:
   *  true` and `error:'authentication_failed'`, with the text "Not logged in · Please run
   *  /login" (and a matching `result` frame with `terminal_reason:'api_error'`).
   *
   *  Split out from `assistant-text` because the remedy is not in this surface at all: the
   *  headless engine answers `/login` with "/login isn't available in this environment."
   *  (also verified) — the OAuth flow only exists in the interactive TUI. The UI turns this
   *  into a sign-in card that opens a terminal session instead of showing the user a dead end. */
  | { kind: 'auth-required'; text: string }
  /** The machine signed into a DIFFERENT Claude account while this session was open. The
   *  process behind it read its credentials at startup and is still using the old ones, so
   *  it has to be restarted to follow — `restart` is the server's judgement on whether doing
   *  so would actually help (see claude-auth-watch.ts's `isRestartable`: only a confirmed
   *  sign-in qualifies; restarting onto a signed-out or unknown state makes things worse).
   *  `identity` is a display label ("someone@example.com · team"), possibly empty. */
  | { kind: 'auth-changed'; identity: string; restart: boolean; loggedIn: boolean | null }
  /**
   * A DELIBERATE cross-account move, decided by us — not the machine changing under us.
   *
   * Deliberately a SEPARATE frame from `auth-changed`, and the reason is load-bearing:
   * `auth-changed` is produced by the single-HOME watcher's identity fingerprint, and a switch
   * between two sandboxes never touches `~/.claude.json`, so that fingerprint could not move
   * even in principle. A frame reusing it would never fire.
   *
   * `switched: true`  → the turn was HELD; restart this conversation on `accountId` at the turn
   *                     boundary and resubmit `pendingTexts` (else `pendingText`). The frame
   *                     may arrive AGAIN for the same move — with a longer list, or with
   *                     `turnInFlight: false` at the boundary; the latest copy is the truth.
   *                     The user is TOLD which account —
   *                     the billed account never changes silently.
   * `switched: false` → nothing changed and the turn already went out on the current account.
   *                     `reason` says why: `all_exhausted` (no account serves; with `earliestResetAt`, so the
   *                     surface can say WHEN work resumes), `all_near` (none under the switch line, but this one still serves), `stayed_put`, or
   *                     `auto_switch_disabled`.
   *
   * `limit_near` is a FORECAST — the percentage is approaching the threshold. `limit_hit` is
   * an OBSERVATION: the API refused THIS turn and said so on the stream. `limit_known` is a
   * REMEMBERED observation: an earlier turn was refused, so this one moves before trying.
   * The last two exist because the forecast was measured wrong on 2026-09-05 (a refused
   * account read 6% three minutes later), and a surface that only forecasts cannot recover.
   * `come_home` is the one move nothing forced: an account higher in the owner's list can serve
   * again and the conversation is still small, so it goes back while the move is cheap.
   */
  /** Which account the server ACTUALLY spawned this process on. Differs from the session's
   *  requested `accountId` when none was requested and the default skipped a full one. */
  | { kind: 'account-active'; accountId: string }
  | { kind: 'app-chat' }
  | {
      kind: 'account-switch';
      switched: boolean;
      reason: 'limit_near' | 'limit_hit' | 'limit_known' | 'needs_relogin' | 'all_exhausted'
        | 'stayed_put' | 'switch_stalled' | 'auto_switch_disabled' | 'come_home' | 'resumed_at_reset' | 'all_near';
      accountId: string;
      fromAccountId?: string;
      email?: string;
      organizationName?: string;
      sessionPercent?: number;
      /** The destination's weekly window, so the banner never names only the cheap one. */
      weeklyPercent?: number;
      earliestResetAt?: number;
      rejected?: Array<{ id: string; why: string; until?: number }>;
      pendingText?: string;
      /** EVERY owner message held for this restart, oldest first (`pendingText` is the first).
       *  A message typed while the restart is owed joins it instead of going out on the account
       *  being left, so the frame is re-sent with the longer list. */
      pendingTexts?: string[];
      /** Those of `pendingTexts` the owner SPOKE (the Super Agent answers them aloud, K1). */
      pendingSpoken?: string[];
      /** The winner is signed in but publishes no usage numbers — there is no percent behind
       *  this choice, and the banner must say so rather than imply a measured one. */
      unmeasured?: boolean;
      /**
       * Whether a turn is REALLY running inside the CLI, as the SERVER sees it.
       *
       * The restart gate must read this and not the session's own `busy`: `busy` is set
       * optimistically the instant a user frame is written to the socket, so a message the
       * server is HOLDING leaves the client believing a turn is in flight when none is — and
       * a gate waiting for that boundary would wait forever, announcing a switch that never
       * happens. `true` means a genuinely in-flight turn (a steer that landed mid-turn), and
       * then waiting is correct: it was authorized by the old credentials and finishes on them.
       */
      turnInFlight?: boolean;
    }
  /** `parentToolUseId` present ⇒ this is a result for a tool a SUB-AGENT called, not the
   *  main agent (the parent's own final Agent-tool result carries none — spike-verified),
   *  so the parent transcript must not open or close a card for it. */
  | { kind: 'tool-result'; toolUseId: string; content: unknown; isError: boolean; agentResult?: SubAgentResult; parentToolUseId?: string;
      /** EVERY `tool_result.tool_use_id` the frame carried, present only when it carried more
       *  than this event's own (parallel tools answer in one frame). Read only to settle a
       *  permission card whose tool already got its result (see `settledToolUseIds`). */
      settledToolUseIds?: string[] }
  /** A user frame whose FIRST block is not a tool_result but that still answers tools: only
   *  the ids, so a permission card for one of them can be dropped. Never draws a card. */
  | { kind: 'tool-uses-settled'; toolUseIds: string[] }
  /** The CLI withdrew a `can_use_tool` request it sent (`control_cancel_request`), e.g. its
   *  stdin closed ("Stream closed"): the card for it is dead and must go. */
  | { kind: 'request-cancelled'; requestId: string }
  /** The server's word on which requests the CLI still waits on (`_meta/open_requests`, told
   *  whenever one leaves, whoever settled it). Every card not named is dead and goes. */
  | { kind: 'open-requests'; requestIds: string[] }
  /** A `control_response` ack for a control request WE sent (set_model / rewind_conversation).
   *  `payload` is the CLI's nested `response` object when present (e.g. rewind's
   *  `{rewound, prefillText, precedingAssistantUuid, error?}`). */
  | { kind: 'control-ack'; requestId: string; ok: boolean; payload?: Record<string, unknown>; error?: string }
  /** `requiresInteraction` marks a request the CLI flagged `requires_user_interaction` that
   *  nonetheless carried NEITHER a plan nor a single parseable question — the answerable
   *  fallback (see {@link fromControlRequest}). It is what tells the session never to
   *  auto-allow this one from "always allow this session": the CLI asked for a person. */
  | { kind: 'permission-request'; requestId: string; toolName: string; displayName?: string; input: unknown; description?: string; suggestions?: unknown[]; toolUseId?: string; requiresInteraction?: boolean; decisionReason?: string; decisionReasonType?: string; suppressAlwaysAllow?: boolean }
  /** `title` is the one-line context the card leads with; `source` is `metadata.source`
   *  (`"swipe"` asks for the swipe deck); `input` is the request verbatim, echoed back on
   *  answer so nothing the parser did not model is lost on the way to the tool. */
  | { kind: 'question'; requestId: string; toolName: string; questions: QuestionSpec[]; title?: string; source?: string; input?: unknown }
  /** ExitPlanMode's approval gate — a `can_use_tool` request flagged
   *  `requires_user_interaction` whose input is `{plan, planFilePath}` rather than
   *  `{questions}` (captured on CLI 2.1.220). Answering it `allow` is what actually leaves
   *  plan mode: the very next tool call writes to disk. */
  | { kind: 'plan-review'; requestId: string; toolName: string; plan: string; planFilePath?: string; input: unknown }
  | { kind: 'result'; success: boolean; text?: string; costUsd?: number; usage?: Record<string, unknown>; numTurns?: number; permissionDenials?: unknown[]; turnUsage?: TurnUsage }
  /** The server's cached slash-command list for this project, sent at connect. Carries the
   *  same payload `init.slashCommands` does; whichever arrives later wins. */
  | { kind: 'slash-commands'; commands: string[] }
  /** The opening prompt the SERVER auto-submitted for us (a sleep / brain-resolve / delegate
   *  spawn), echoed back so the transcript can render it as the first user message — the
   *  client never types it, and with `promptToken` never even sees it. */
  | { kind: 'prompt-echo'; text: string }
  | { kind: 'meta-exit'; code: number | null }
  | { kind: 'meta-error'; message: string }
  /** The dreamcontext Assistant's relay: a UI verb the server sent DOWN the assistant's own chat
   *  socket for the notch to execute (src/lib/assistant/relay.ts). Only the `__assistant__`
   *  session ever receives one; the notch answers with an `assistant_command_result` frame. */
  | { kind: 'assistant-command'; id: string; verb: string; args: Record<string, unknown> }
  /** Window control: a verb this chat's OWN agent ran (`dreamcontext window …`), sent down
   *  its socket for the pane holding it to run against the surface (src/lib/window-control.ts).
   *  Answered with a `window_command_result` frame. */
  | { kind: 'window-command'; id: string; verb: string; args: Record<string, unknown> }
  /** A Super Agent verb only the window can run (`delegate`, `answer`), sent down the SUPER
   *  chat's own socket (src/lib/window-control.ts `sendSuperCommand`). Answered with a
   *  `super_command_result` frame. */
  /** `superId` (plan-r10 1): which super's record the verb is for, `m:<member slug>` for a member's
   *  own Super; absent = `main` (MIRROR of superTypes.ts `SuperId`; this file imports nothing). */
  | { kind: 'super-command'; id: string; verb: string; args: Record<string, unknown>; superId?: 'main' | `m:${string}` }
  /** The server asks the window to PARK this chat under machine load (or `super end`): the
   *  window re-checks, answers `park_result`, and on yes closes the process and turns the tab
   *  dormant (src/server/chat-park.ts). Never a window verb, so no agent can name another tab.
   *  `end` (`super end`): close the tab instead of keeping it dormant. `force`: the owner asked,
   *  a running turn or background work does not refuse it. */
  | { kind: 'park-request'; id: string; reason: string; focusGraceMs?: number; end?: boolean; force?: boolean; overShells?: boolean }
  /** The vault's Super Agent state, pushed by the server on every change (never polled). The
   *  payload is read with `readSuperStateView` (lib/superTypes.ts) where it is used. */
  | { kind: 'super-state'; state: Record<string, unknown> }
  /** The Super Agent's stage as a REMOTE screen may see it (hands-free sekmeler W2), pushed to the
   *  Super's mirrors on every change: the server's allowlisted view, read with
   *  `remoteStageState` (super/remoteStage.ts) where it is used. */
  | { kind: 'super-stage'; state: Record<string, unknown> }
  /** The turn that just opened was injected by the super inbox: render it as an event chip. */
  | { kind: 'super-event'; eventKind: string; child: string; batch?: { batch: string; items: Array<{ item: string; child: string; kind: string }> } }
  /** A Super Agent verb landed (AC16): the stage shows it, `ids` are the cards it touched. */
  | { kind: 'super-cue'; verb: string; ids: string[] }
  /** The owner's words typed on ANOTHER surface of the same Super Agent chat (the phone's mirror,
   *  or the window when the phone watches): drawn as the owner's own bubble. */
  | { kind: 'owner-echo'; text: string; ref?: string; source?: 'telegram' }
  /** A verb only the Telegram hub sends (`hub_command`, W1 contract A2/B3): never a window verb,
   *  answered with its own `hub_command_result` frame. */
  | { kind: 'hub-command'; id: string; verb: string; args: Record<string, unknown> }
  /** Pictures the Super Agent opened on the Mac's stage, sent to a phone mirror only (the phone
   *  has no stage): project-relative refs, at most six. `snapshot`: what the stage held as the
   *  phone joined, not a new open (lib/super/phone-mirror.ts `stageMediaFrame`). */
  | { kind: 'stage-media'; items: Array<{ ref: string; title?: string }>; snapshot: boolean }
  /** The Super Agent's agenda, sent to a phone mirror only (lib/super/phone-mirror.ts
   *  `superDigestFrame`): the frame as it came, read by superTypes.ts `readSuperDigest`. */
  | { kind: 'super-digest'; body: Record<string, unknown> }
  /** The server's fresh-session branch guard reporting what it did to the working tree.
   *  `warn` for a refusal, `info` for a move it made. See `fromMeta`. */
  | { kind: 'branch-start'; tone: 'info' | 'warn'; message: string }
  /** A turn moved to another model or account, or the move stopped (`system/dc_fallback`, plan
   *  gemini-esitlik C5). Drawn as one grey line where it happened (Banners `FallbackLine`). */
  | { kind: 'fallback'; frame: FallbackWire }
  | { kind: 'ignored'; rawType: string };

// ─── Render urgency ───────────────────────────────────────────────────────────────

/**
 * The event kinds a renderer may safely COALESCE into one commit per frame — the
 * high-frequency arms that carry a fraction of a message each. Everything not listed is
 * urgent by construction, which is the load-bearing default: a kind added to `ChatEvent`
 * later must delay nothing until somebody has decided it is safe to delay.
 */
const COALESCABLE_KINDS: ReadonlySet<ChatEvent['kind']> = new Set<ChatEvent['kind']>([
  // One per streamed token.
  'text-delta',
  'thinking-delta',
  // Block framing brackets those deltas — same rate, same nothing-to-act-on.
  'block-start',
  'block-stop',
  // A fan-out of sub-agents emits these continuously for the whole run.
  'task-progress',
  'background-tasks',
  // Noise the reducer discards anyway.
  'ignored',
]);

/**
 * Does this event need to reach the screen THIS tick, or may it ride the next frame?
 *
 * Urgent means "the user is waiting to act on it, or the turn's shape just changed": a
 * permission card, a question, a plan to approve, the result frame, the process exiting, a
 * missing credential. Delaying any of those by even a frame is user-visible latency on an
 * interaction — the exact thing coalescing must never buy performance with.
 *
 * Pure, and deliberately kind-only: the decision must not depend on session state, so the
 * same frame always answers the same way.
 */
export function isUrgentChatEvent(ev: ChatEvent): boolean {
  return !COALESCABLE_KINDS.has(ev.kind);
}

// ─── Client → server control frames ───────────────────────────────────────────────

export type ClientControl =
  /** `voice`: the owner spoke this message (the Super Agent answers aloud, K1). `voiceTake`:
   *  the dictated take this message is, sent unchanged — the server binds it and tells the
   *  agent, which may then retranscribe it (`dreamcontext voice retry`). `sayId`: the message's own
   *  id; the server takes it once and answers `said`. */
  | { type: 'user'; text: string; voice?: true; voiceTake?: string; sayId?: string }
  | { type: 'answer'; requestId: string; behavior: 'allow' | 'deny'; updatedInput?: unknown; message?: string }
  | { type: 'interrupt' }
  /** MCP (task mcp-management): sign a server in / restart it / read the status again, through
   *  this chat's own CLI process. The server refuses them unless a desktop window holds the chat. */
  | { type: 'mcpConnect'; name: string }
  | { type: 'mcpReconnect'; name: string }
  | { type: 'mcpRefresh' }
  /** Live model switch — the server translates this into a `set_model` control_request
   *  (verified on CLI 2.1.218: accepts aliases AND full ids, re-emits `system:init` with
   *  the new model). `requestId` is CLIENT-generated so the `control-ack` can be matched. */
  | { type: 'setModel'; requestId: string; model: string }
  /** Live effort switch — the server translates this into a `/effort <level>` user frame
   *  (no `set_reasoning_effort` control exists on 2.1.218; the slash command works headlessly
   *  and yields a synthetic assistant "Set effort level to <level>" echo). */
  | { type: 'setEffort'; effort: string }
  /** Per-PANE context-handoff toggle. The server writes this pane's tab file (which the
   *  hooks read) AND the vault's machine-local default (which seeds the NEXT new pane),
   *  then echoes a `context-handoff` event back so the switch reflects SERVER truth
   *  rather than the click. Deliberately not an `AgentSettings` field: `agent-ui.json`
   *  is one machine-wide file, so a default stored there would leak the toggle into
   *  every vault on the machine and override a team that opted out in `.config.json`. */
  | { type: 'setContextHandoff'; enabled: boolean }
  /** Live permission-mode switch — the server translates this into a `set_permission_mode`
   *  control_request (`mode: 'auto' | 'bypassPermissions'`). Present on CLI 2.1.220's
   *  headless engine; the ack (matched by this CLIENT-generated `requestId`) is what tells
   *  the caller whether the switch actually landed, so a rejection can fall back to
   *  respawning the same conversation in the new mode. */
  | { type: 'setPermissionMode'; requestId: string; mode: 'auto' | 'bypass' }
  /** Stop a background shell — the server translates this into a `stop_task`
   *  control_request (`{subtype:'stop_task', task_id}`), which the CLI honours with zero
   *  model tokens (empirically verified on 2.1.220).
   *
   *  No `requestId`: the ack is worthless as confirmation — the CLI answers
   *  `{subtype:'success', response:{}}` even for a task_id that does not exist — so there
   *  is nothing for a client-generated id to usefully match. The REAL confirmation is the
   *  `task-updated`/`background-tasks` frames that follow, which the reducer applies. */
  | { type: 'stopTask'; taskId: string }
  /** Rewind the conversation to just BEFORE the user message with this transcript uuid —
   *  translated into a `rewind_conversation` control_request (`interrupt_if_running: true`).
   *  Conversation-only: the CLI does NOT restore files through this channel. */
  | { type: 'rewind'; requestId: string; targetUuid: string }
  /** The notch declares this socket the Assistant's SURFACE — the channel the relay sends UI
   *  verbs down. Ignored by the server on every session but `__assistant__`. */
  | { type: 'assistant_surface' }
  /** The notch's answer to one relayed `assistant-command`. */
  | { type: 'assistant_command_result'; id: string; ok: boolean; result?: unknown; error?: string }
  /** The window's answer to one `window-command`. */
  | { type: 'window_command_result'; id: string; ok: boolean; result?: unknown; error?: string }
  /** The window's answer to one `super-command`. */
  | { type: 'super_command_result'; id: string; ok: boolean; result?: unknown; error?: string }
  /** The window's answer to one `hub-command` (its own frame, so a `window_command_result` never
   *  settles it; W1 contract B3, the shape agreed with W2). */
  | { type: 'hub_command_result'; id: string; result: { ok: true; [k: string]: unknown } | { ok: false; error: string; [k: string]: unknown } }
  /** The owner looked at or typed in this tab (at most once per 30 s): the load sweep leaves
   *  it alone for 2 min. */
  | { type: 'focus' }
  /** Queued rows the owner took back (deleted, edited away, held): the server drops a super
   *  child's disk copy of them (src/lib/super/outbox.ts). */
  | { type: 'queue_dropped'; texts: string[] }
  /** The window's answer to one `park-request`. */
  | { type: 'park_result'; id: string; ok: boolean; error?: string };

// ─── Small object-shape helpers (kept local — this module takes no dependencies) ───

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function bool(v: unknown): boolean {
  return v === true;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function ignored(rawType: string): ChatEvent {
  return { kind: 'ignored', rawType };
}

// ─── system:init ─────────────────────────────────────────────────────────────────

function fromSystemInit(obj: Record<string, unknown>): ChatEvent {
  const sessionId = str(obj.session_id) ?? '';
  const capabilities = Array.isArray(obj.capabilities)
    ? obj.capabilities.filter((c): c is string => typeof c === 'string')
    : undefined;
  // The CLI's own list of user-invocable commands, WITHOUT the leading slash — built-ins,
  // project commands and plugin/skill commands alike, exactly what its TUI menu offers. It
  // is per-session (a project's `.claude/commands/` differs from the next one's), so it can
  // only come from this frame; there is no static list to hardcode against.
  const slashCommands = Array.isArray(obj.slash_commands)
    ? obj.slash_commands.filter((c): c is string => typeof c === 'string' && !!c)
    : undefined;
  return {
    kind: 'init',
    sessionId,
    slashCommands,
    model: str(obj.model),
    permissionMode: str(obj.permissionMode),
    capabilities,
    version: str(obj.claude_code_version),
  };
}

// ─── system:task_* (sub-agent lifecycle — state 9) ─────────────────────────────────
//
// Empirically verified on CLI 2.1.218 (task_nQb0y85X round 3) and re-spiked whole on
// 2.1.220: a dispatched sub-agent's stream carries `system:task_started` → a top-level
// `user` frame (parent_tool_use_id + prompt echo, intentionally NOT surfaced as its own
// event — the delegated prompt is already carried on `task-started.prompt`) → the
// sub-agent's OWN tool_use/tool_result frames, each stamped with the same top-level
// `parent_tool_use_id` and dropped from the parent transcript (see {@link frameParent}) →
// `system:task_progress` (one per tool use — the live heartbeat that legitimately reports
// what it is doing) → `system:task_updated` → `system:task_notification` → a final `user`
// tool_result with NO parent_tool_use_id: the parent's own Agent-call result (handled by
// `fromUserFrame`/`fromAssistant` as an ordinary `tool-result`, correlated client-side by
// `toolUseId`). A missing `task_id` (or, for task_started, a missing `description`)
// degrades to `ignored` rather than emitting a half-formed event nothing downstream can
// key by.

function fromTaskStarted(obj: Record<string, unknown>): ChatEvent {
  const taskId = str(obj.task_id);
  const description = str(obj.description);
  if (!taskId || !description) return ignored('system:task_started');
  return {
    kind: 'task-started',
    taskId,
    toolUseId: str(obj.tool_use_id),
    description,
    subagentType: str(obj.subagent_type),
    taskType: str(obj.task_type),
    prompt: str(obj.prompt),
  };
}

function fromTaskUpdated(obj: Record<string, unknown>): ChatEvent {
  const taskId = str(obj.task_id);
  if (!taskId) return ignored('system:task_updated');
  const patch = isRecord(obj.patch) ? obj.patch : {};
  return {
    kind: 'task-updated',
    taskId,
    status: str(patch.status),
    endTime: typeof patch.end_time === 'number' ? patch.end_time : undefined,
  };
}

/** `{total_tokens, tool_uses, duration_ms}` → {@link TaskUsage}. Shared by the progress and
 *  notification frames, which carry the identical shape. */
function taskUsageOf(obj: Record<string, unknown>): TaskUsage | undefined {
  const raw = isRecord(obj.usage) ? obj.usage : undefined;
  if (!raw) return undefined;
  return {
    totalTokens: typeof raw.total_tokens === 'number' ? raw.total_tokens : undefined,
    toolUses: typeof raw.tool_uses === 'number' ? raw.tool_uses : undefined,
    durationMs: typeof raw.duration_ms === 'number' ? raw.duration_ms : undefined,
  };
}

/**
 * `system:task_progress` — the live heartbeat for a running task. Its `description` is the
 * CURRENT step, not the task's name, so it is mapped to `activity` rather than being allowed
 * anywhere near the row's title (overwriting the title with it would make a run rename itself
 * on every tool call).
 */
function fromTaskProgress(obj: Record<string, unknown>): ChatEvent {
  const taskId = str(obj.task_id);
  if (!taskId) return ignored('system:task_progress');
  return {
    kind: 'task-progress',
    taskId,
    toolUseId: str(obj.tool_use_id),
    activity: str(obj.description),
    subagentType: str(obj.subagent_type),
    lastToolName: str(obj.last_tool_name),
    summary: str(obj.summary),
    usage: taskUsageOf(obj),
  };
}

/**
 * `system:background_tasks_changed` → the running roster. An entry without a `task_id` is
 * dropped (nothing downstream could key by it) rather than invalidating the whole frame; an
 * EMPTY roster is a meaningful, load-bearing value (it is how "the last shell just ended"
 * is reported), so unlike the `task_*` mappers this one never degrades to `ignored` for
 * lack of entries.
 */
function fromBackgroundTasksChanged(obj: Record<string, unknown>): ChatEvent {
  const raw = Array.isArray(obj.tasks) ? obj.tasks : [];
  const tasks: BackgroundTaskEntry[] = [];
  for (const t of raw) {
    if (!isRecord(t)) continue;
    const taskId = str(t.task_id);
    if (!taskId) continue;
    tasks.push({ taskId, taskType: str(t.task_type), description: str(t.description) });
  }
  return { kind: 'background-tasks', tasks };
}

function fromTaskNotification(obj: Record<string, unknown>): ChatEvent {
  const taskId = str(obj.task_id);
  if (!taskId) return ignored('system:task_notification');
  const usage = taskUsageOf(obj);
  return {
    kind: 'task-notification',
    taskId,
    toolUseId: str(obj.tool_use_id),
    status: str(obj.status),
    outputFile: str(obj.output_file),
    summary: str(obj.summary),
    usage,
  };
}

// ─── Sub-agent attribution (`parent_tool_use_id`) ─────────────────────────────────
//
// WHERE THE FIELD ACTUALLY LIVES: on the FRAME, never on the content block. Verified on
// CLI 2.1.220 by spiking a real Agent dispatch and dumping every frame — a sub-agent's
// tool call arrives as an ordinary `assistant` frame with top-level
// `parent_tool_use_id: <the Agent call's id>` while its `content[0].parent_tool_use_id` is
// absent. Reading the block was the bug that leaked every sub-agent tool call into the
// parent transcript: the extraction always came back undefined, so nothing downstream
// could tell a sub-agent's Read/Bash from the main agent's own.
//
// The block-level read is kept as a fallback (a future CLI may mirror it there) but the
// frame is authoritative.

/** The spawning `Agent`/`Task` call's `tool_use_id` when this FRAME belongs to a
 *  sub-agent's own turn, else undefined. The single gate for "is this the main agent?". */
function frameParent(frame: Record<string, unknown>): string | undefined {
  return str(frame.parent_tool_use_id);
}

// ─── stream_event (raw Anthropic SSE event) ────────────────────────────────────────

/**
 * `content_block_start` carries the block's TYPE and, for a tool_use block, its name/id/
 * input/parent — everything the UI needs to open a tool card the moment the block begins
 * (before any delta arrives). Non-text/thinking/tool_use block types (there are none in the
 * documented set today, but a future addition must degrade safely) fall through to `ignored`.
 */
function fromContentBlockStart(event: Record<string, unknown>): ChatEvent {
  const index = typeof event.index === 'number' ? event.index : 0;
  const block = isRecord(event.content_block) ? event.content_block : {};
  const blockType = str(block.type);
  if (blockType === 'text') return { kind: 'block-start', index, blockType: 'text' };
  if (blockType === 'thinking') return { kind: 'block-start', index, blockType: 'thinking' };
  if (blockType === 'tool_use') {
    return {
      kind: 'block-start',
      index,
      blockType: 'tool_use',
      toolName: str(block.name),
      toolUseId: str(block.id),
      toolInput: 'input' in block ? block.input : undefined,
      parentToolUseId: str(block.parent_tool_use_id),
    };
  }
  return ignored('stream_event:content_block_start:' + (blockType ?? 'unknown'));
}

function fromContentBlockDelta(event: Record<string, unknown>): ChatEvent {
  const index = typeof event.index === 'number' ? event.index : 0;
  const delta = isRecord(event.delta) ? event.delta : {};
  const deltaType = str(delta.type);
  if (deltaType === 'text_delta' && typeof delta.text === 'string') {
    return { kind: 'text-delta', index, text: delta.text };
  }
  if (deltaType === 'thinking_delta' && typeof delta.thinking === 'string') {
    return { kind: 'thinking-delta', index, text: delta.thinking };
  }
  // signature_delta, input_json_delta (tool-arg streaming), and any future delta kind —
  // the chat UI does not render these; tolerate and drop.
  return ignored('stream_event:content_block_delta:' + (deltaType ?? 'unknown'));
}

function fromStreamEvent(obj: Record<string, unknown>): ChatEvent {
  const event = isRecord(obj.event) ? obj.event : null;
  if (!event) return ignored('stream_event:missing_event');
  const type = str(event.type) ?? '';
  const parent = frameParent(obj);
  // A SUB-AGENT's partial messages are dropped WHOLE, not attributed. Two reasons, both
  // structural: this surface represents a sub-agent by its `SubAgentCard` (its transcript is
  // read by drilling in), and `index` is scoped to the emitting message — a sidechain's
  // block 0 and the main agent's block 0 are different blocks, so letting them share the
  // reducer's `openBlocksByIndex` map would splice a sub-agent's deltas into the parent's own
  // text bubble. The CLI does not stream sidechain partials today (spike-verified on 2.1.220:
  // only whole `assistant` frames arrive); this keeps that from becoming a corruption bug the
  // day it does.
  if (parent) return ignored('stream_event:subagent');
  switch (type) {
    case 'content_block_start':
      return fromContentBlockStart(event);
    case 'content_block_delta':
      return fromContentBlockDelta(event);
    case 'content_block_stop': {
      const index = typeof event.index === 'number' ? event.index : 0;
      return { kind: 'block-stop', index };
    }
    // message_start / message_delta / message_stop carry only outer-message bookkeeping
    // (stop_reason, usage running totals) that duplicates what `result` already reports —
    // no UI surface reads them today, so they are tolerated noise.
    case 'message_start':
    case 'message_delta':
    case 'message_stop':
      return ignored('stream_event:' + type);
    default:
      return ignored('stream_event:' + (type || 'unknown'));
  }
}

// ─── assistant (full API message; one content block per frame) ────────────────────

/**
 * An `assistant` frame's `message.content` is normally a single-element array (Claude
 * Code emits one content block per frame). A `tool_use` block surfaces as
 * `assistant-tool-use` — the fallback path for tool calls that don't arrive via
 * `content_block_start` (belt-and-suspenders handling). A
 * `tool_result` block (present on a USER-role frame echoing a tool's output back to the
 * model) surfaces as `tool-result`. A text/thinking block surfaces as
 * `assistant-text`/`assistant-thinking` — the AUTHORITATIVE full-block echo (the CLI can
 * skip `text_delta`s entirely for short replies, so this is not a duplicate: it is the
 * only guaranteed carrier of the block's complete text). Only the FIRST recognized block
 * in the array is translated — Claude Code's one-block-per-frame contract means a second
 * block, if ever present, would need its own frame; translating just the first keeps this
 * a 1:1 mapping and avoids silently dropping a caller that expects one event per line.
 */
function n(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** The window a bridge tool's frame names: a size, null when unknown, absent on Claude's frames. */
function windowOn(frame: Record<string, unknown>): { window?: number | null } {
  const w = frame.dc_context_window;
  return w === undefined ? {} : { window: typeof w === 'number' && w > 0 ? w : null };
}

/**
 * `message.usage` off an ASSISTANT frame → {@link TurnUsage}. Returns undefined for
 * anything else, which is what keeps a user frame's tool_result echo (routed through the
 * same block extraction) and a `<synthetic>` local-command reply from being mistaken for a
 * real turn. A frame carrying `parent_tool_use_id` is a SUB-AGENT's turn: its tokens live
 * in that sub-agent's own window, not the conversation's, so it is skipped too — the same
 * distinction the server makes with the transcript's `isSidechain`.
 */
function usageOf(frame: Record<string, unknown>, message: Record<string, unknown>): TurnUsage | undefined {
  if (message.role !== 'assistant' || message.model === '<synthetic>') return undefined;
  if (frameParent(frame)) return undefined;
  const u = message.usage;
  if (!isRecord(u)) return undefined;
  const input = n(u.input_tokens);
  const cacheCreation = n(u.cache_creation_input_tokens);
  const cacheRead = n(u.cache_read_input_tokens);
  const output = n(u.output_tokens);
  const total = input + cacheCreation + cacheRead + output;
  if (total <= 0) return undefined;
  return { input, cacheCreation, cacheRead, output, total, model: str(message.model), ...windowOn(frame) };
}

/**
 * The `tool_use_result` SIBLING of `message` on a top-level `user` tool_result frame →
 * {@link SubAgentResult}, when it is an Agent-tool result. Empirically verified on CLI
 * 2.1.220 (both dispatch modes spiked):
 *
 *   async  → `{isAsync, status:'async_launched', agentId, description, resolvedModel,
 *             prompt, outputFile, canReadOutputFile}`
 *   sync   → `{status:'completed', agentId, agentType, content, resolvedModel,
 *             totalDurationMs, totalTokens, totalToolUseCount, usage, toolStats}`
 *
 * Gated on `agentId`, which every Agent-tool result carries and no other tool's result does
 * — so a Bash or Read result's own `tool_use_result` (a completely different shape) can
 * never be mistaken for a sub-agent's accounting. Returns undefined for everything else.
 *
 * NOTE: reasoning effort is deliberately absent — it appears on NO channel the CLI exposes
 * (not `task_*`, not here, not the sub-agent's own sidechain transcript, not the
 * SubagentStart hook payload), and the Agent tool has no `effort` parameter. A run's effort
 * is therefore unknowable client-side and is never displayed rather than guessed from the
 * parent session's level.
 */
function fromToolUseResult(obj: Record<string, unknown>): SubAgentResult | undefined {
  const raw = isRecord(obj.tool_use_result) ? obj.tool_use_result : undefined;
  if (!raw) return undefined;
  const agentId = str(raw.agentId);
  if (!agentId) return undefined;
  const modelsUsed = Array.isArray(raw.modelsUsed)
    ? raw.modelsUsed.filter((m): m is string => typeof m === 'string' && !!m)
    : undefined;
  return {
    agentId,
    resolvedModel: str(raw.resolvedModel),
    modelsUsed: modelsUsed?.length ? modelsUsed : undefined,
    totalDurationMs: typeof raw.totalDurationMs === 'number' ? raw.totalDurationMs : undefined,
    totalTokens: typeof raw.totalTokens === 'number' ? raw.totalTokens : undefined,
    totalToolUseCount: typeof raw.totalToolUseCount === 'number' ? raw.totalToolUseCount : undefined,
  };
}

/**
 * Whether an `assistant` frame is the CLI's "no usable credentials" notice rather than a
 * model reply. Exported for the unit fixtures: the shape is the CLI's, not ours, so it is
 * pinned by a test against the real frame captured from an unauthenticated run.
 *
 * `error === 'authentication_failed'` is the CLI's own discriminant and the primary gate.
 * The text probe is the fallback for the same condition worded differently by a later CLI
 * (an expired OAuth token and a rejected API key both land here) — it is deliberately
 * narrow: only an `is_api_error_message` frame that names `/login` as the remedy qualifies,
 * so a model that merely mentions logging in can never be mistaken for one.
 */
export function isAuthFailure(frame: Record<string, unknown>, text: string): boolean {
  if (str(frame.error) === 'authentication_failed') return true;
  return bool(frame.is_api_error_message) && /(^|\s)\/login\b/.test(text);
}

/**
 * A step's result without the bytes of its pictures. A screenshot the agent looked at comes back
 * as base64 text (100 KB to 1 MB each, 10 to 23 MB in one real chat), and the window kept every one
 * for as long as the chat was open, though no row draws it: an opened step printed the base64 as
 * text. The block stays, saying what it was; the replay already cuts such a value short
 * (`HISTORY_MAX_VALUE_CHARS`).
 */
export function withoutPictureBytes(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((b) => {
    const source = isRecord(b) && b.type === 'image' && isRecord(b.source) ? b.source : null;
    if (!source || typeof source.data !== 'string') return b;
    return { ...(b as object), source: { ...source, data: `[picture, ${Math.max(1, Math.round((source.data.length * 3) / 4096))} KB]` } };
  });
}

function fromAssistant(obj: Record<string, unknown>): ChatEvent {
  const message = isRecord(obj.message) ? obj.message : {};
  const content = message.content;
  if (!Array.isArray(content) || content.length === 0) return ignored('assistant:no_content');
  const block = content.find((c) => isRecord(c)) as Record<string, unknown> | undefined;
  if (!block) return ignored('assistant:no_content');
  const blockType = str(block.type);
  const turnUsage = usageOf(obj, message);
  // FRAME first, block as fallback — see the `frameParent` note. This is what tells a
  // sub-agent's own Read/Bash from the main agent's; reading only the block (which never
  // carries it) is what leaked every sub-agent tool call into the parent transcript.
  const parentToolUseId = frameParent(obj) ?? str(block.parent_tool_use_id);
  if (blockType === 'tool_use' && typeof block.name === 'string' && typeof block.id === 'string') {
    return {
      kind: 'assistant-tool-use',
      toolUseId: block.id,
      name: block.name,
      input: 'input' in block ? block.input : undefined,
      parentToolUseId,
      turnUsage,
    };
  }
  if (blockType === 'tool_result' && typeof block.tool_use_id === 'string') {
    return {
      kind: 'tool-result',
      toolUseId: block.tool_use_id,
      content: 'content' in block ? withoutPictureBytes(block.content) : undefined,
      isError: bool(block.is_error),
      agentResult: fromToolUseResult(obj),
      parentToolUseId,
    };
  }
  if (blockType === 'text' && typeof block.text === 'string' && block.text) {
    // Credentials, not content: this text is a local notice about a turn that never ran, and
    // its fix lives in the terminal surface (see the `auth-required` doc comment). The `error`
    // discriminant is the CLI's own; the text probe is the belt-and-braces for a future
    // wording of the same condition that drops the field but still names the command.
    if (isAuthFailure(obj, block.text)) return { kind: 'auth-required', text: block.text };
    // `<synthetic>` marks a locally-generated reply (e.g. `/effort`'s "Set effort level to
    // low") — no stream deltas ever accompany it, so the reducer appends it as a done item.
    //
    // `parentToolUseId` rides along HERE for the same reason it rides on the two branches
    // above, and its absence was a real gap rather than a deliberate omission: the value is
    // computed once, a few lines up, and was simply not attached to this branch. The tool
    // branches have been dropping sub-agent frames since the leak was found; the TEXT branch
    // could not, because the event had nowhere to carry the answer. So a sub-agent's text
    // block arriving as a top-level `assistant` frame rendered in the main transcript as if
    // this conversation had said it — and in assistant mode it would then be SPOKEN as the
    // main conversation's own words, out of order with the real turn. Fixed before the speech
    // queue was wired to this event, deliberately: wiring first would have made a rendering
    // bug audible before it was fixed.
    return {
      kind: 'assistant-text',
      text: block.text,
      synthetic: message.model === '<synthetic>',
      parentToolUseId,
      turnUsage,
    };
  }
  // A narration is words to the owner in a `thinking` block (lib/narration.ts): drawn as text.
  const narration = narrationText(block);
  if (narration) return { kind: 'assistant-text', text: narration, synthetic: false, parentToolUseId, turnUsage, narration: true };
  if (blockType === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
    return { kind: 'assistant-thinking', text: block.thinking, turnUsage };
  }
  return ignored('assistant:' + (blockType ?? 'unknown'));
}

/**
 * How the server's live browser frame starts on the wire: `JSON.stringify({ type: '_meta',
 * ...frame })` with the frame's `subtype` first (src/server/browser-mirror.ts). A fast path only:
 * a frame written any other way still parses the long way.
 */
export const BROWSER_FRAME_PREFIX = '{"type":"_meta","subtype":"browser_frame"';

/** How Claude Code opens the summary message a compaction leaves behind (CLI 2.1.261). Live
 *  frames carry only `isSynthetic` beside it; the transcript adds `isCompactSummary`. */
export const COMPACT_SUMMARY_PREFIX = 'This session is being continued from a previous conversation';

/**
 * A top-level `user` frame carries either a tool_result echo (rendered — routed through
 * the same block extraction as `assistant`), or local-command/synthetic chatter
 * (`<local-command-stdout>…` strings, `isSynthetic` continuation nudges) that the UI does
 * not render. Critically, a user frame's TEXT block must NOT surface as `assistant-text` —
 * so this wrapper only lets tool_result extractions through.
 */
function fromUserFrame(obj: Record<string, unknown>): ChatEvent {
  const message = isRecord(obj.message) ? obj.message : {};
  if (obj.isSynthetic === true && typeof message.content === 'string' && message.content.startsWith(COMPACT_SUMMARY_PREFIX)) {
    return { kind: 'compact-summary', text: message.content };
  }
  const ev = fromAssistant(obj);
  const ids = toolResultIds(message.content);
  if (ev.kind === 'tool-result') {
    return ids.length > 1 || (ids.length === 1 && ids[0] !== ev.toolUseId) ? { ...ev, settledToolUseIds: ids } : ev;
  }
  return ids.length ? { kind: 'tool-uses-settled', toolUseIds: ids } : ignored('user:non_tool_result');
}

/** Every `tool_result.tool_use_id` in a user frame's content, in order, without repeats. */
export function toolResultIds(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const b of content) {
    if (isRecord(b) && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && b.tool_use_id && !out.includes(b.tool_use_id)) out.push(b.tool_use_id);
  }
  return out;
}

/** Every tool_use id a parsed event says got its result (empty for any other event). */
export function settledToolUseIds(ev: ChatEvent): string[] {
  if (ev.kind === 'tool-uses-settled') return ev.toolUseIds;
  if (ev.kind === 'tool-result') return ev.settledToolUseIds ?? (ev.toolUseId ? [ev.toolUseId] : []);
  return [];
}

// ─── control_request (permission prompts + AskUserQuestion) ───────────────────────

/**
 * The interaction discriminator: `requires_user_interaction === true` on the request payload
 * marks a `can_use_tool` request the CLI wants a PERSON to answer, rather than a plain
 * tool-permission prompt (verified empirically — the field is absent/false on ordinary
 * Write/Bash/etc. prompts). It does NOT mean "AskUserQuestion": ExitPlanMode carries the
 * same flag with a wholly different payload (see {@link parsePlan}), so the flag selects the
 * INTERACTIVE family and the input's shape picks the member.
 *
 * A malformed `questions` array (missing/non-array, or an entry missing `question`/
 * `options`) is dropped from the list rather than throwing.
 */
function parseQuestions(input: unknown): QuestionSpec[] {
  if (!isRecord(input) || !Array.isArray(input.questions)) return [];
  const out: QuestionSpec[] = [];
  for (const q of input.questions) {
    if (!isRecord(q)) continue;
    const question = str(q.question);
    if (!question) continue;
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const options: QuestionOption[] = rawOptions
      .filter((o): o is Record<string, unknown> => isRecord(o) && typeof o.label === 'string')
      .map((o) => ({ label: o.label as string, description: str(o.description), preview: str(o.preview) || undefined }));
    const kind: QuestionKind = q.kind === 'text' || q.kind === 'number' ? q.kind : 'choice';
    // A choice question with nothing to choose is unanswerable; text/number never have options.
    if (kind === 'choice' && options.length === 0) continue;
    out.push({
      question,
      header: str(q.header),
      options: kind === 'choice' ? options : [],
      multiSelect: bool(q.multiSelect),
      kind,
      description: str(q.description) || undefined,
      placeholder: str(q.placeholder) || undefined,
      min: num(q.min),
      max: num(q.max),
      step: num(q.step),
      defaultValue: num(q.defaultValue),
      unit: str(q.unit) || undefined,
    });
  }
  return out;
}

/**
 * ExitPlanMode's payload — `{plan: "<markdown>", planFilePath: "~/.claude/plans/….md"}`,
 * captured verbatim from CLI 2.1.220. Shape-keyed rather than name-keyed, for the same
 * reason the question/permission split is: the flag names the family, the payload names the
 * member, and a future interactive tool that presents a plan gets the right card for free.
 */
function parsePlan(input: unknown): { plan: string; planFilePath?: string } | null {
  if (!isRecord(input)) return null;
  const plan = str(input.plan);
  return plan ? { plan, planFilePath: str(input.planFilePath) } : null;
}

function fromControlRequest(obj: Record<string, unknown>): ChatEvent {
  const requestId = str(obj.request_id) ?? '';
  const request = isRecord(obj.request) ? obj.request : {};
  const subtype = str(request.subtype);
  if (subtype !== 'can_use_tool') return ignored('control_request:' + (subtype ?? 'unknown'));

  const toolName = str(request.tool_name) ?? '';
  const input = request.input;
  const interactive = bool(request.requires_user_interaction);
  if (interactive) {
    const plan = parsePlan(input);
    if (plan) return { kind: 'plan-review', requestId, toolName, plan: plan.plan, planFilePath: plan.planFilePath, input };
    const questions = parseQuestions(input);
    if (questions.length) {
      const rec = isRecord(input) ? input : {};
      const meta = isRecord(rec.metadata) ? rec.metadata : {};
      return {
        kind: 'question', requestId, toolName, questions, input,
        title: str(rec.title)?.trim() || undefined,
        source: str(meta.source)?.trim() || undefined,
      };
    }
    // Neither shape. This USED to emit a `question` with an empty list, which rendered a
    // survey card with no question, no options and a dead Submit — the turn could not be
    // answered from Chat at all (owner report 07-26: ExitPlanMode, before it had a card of
    // its own, landed here). Falling through to the permission card instead means the
    // worst case for ANY future interactive tool this parser doesn't know is a card that
    // still shows the raw request and can still answer it, never a card that strands the turn.
  }
  return {
    kind: 'permission-request',
    requestId,
    toolName,
    displayName: str(request.display_name),
    input,
    description: str(request.description),
    suggestions: Array.isArray(request.permission_suggestions) ? request.permission_suggestions : undefined,
    toolUseId: str(request.tool_use_id),
    requiresInteraction: interactive || undefined,
    // Why the CLI asks, in its own words (2.1.318: `safetyCheck` + "Dangerous rm operation not
    // ruled out…" for a command it could not parse). `suppress_always_allow_rule`: the CLI will
    // not let a remembered "always allow" answer this one, so neither may the session.
    decisionReason: str(request.decision_reason),
    decisionReasonType: str(request.decision_reason_type),
    suppressAlwaysAllow: bool(request.suppress_always_allow_rule) || undefined,
  };
}

// ─── control_response (ack for a control request WE sent) ──────────────────────────

/**
 * `{"type":"control_response","response":{"subtype":"success"|"error","request_id":…,
 *  "response":{…}?, "error":…?}}` — the CLI's ack envelope for `set_model` /
 * `rewind_conversation` / `interrupt` control requests (verified on 2.1.218). Surfaced so
 * chatSession can match its own client-generated request ids; acks for requests we don't
 * track (e.g. the server's interrupt) are simply never matched and fall through harmlessly.
 */
function fromControlResponse(obj: Record<string, unknown>): ChatEvent {
  const resp = isRecord(obj.response) ? obj.response : {};
  const requestId = str(resp.request_id) ?? '';
  if (!requestId) return ignored('control_response:no_request_id');
  return {
    kind: 'control-ack',
    requestId,
    ok: str(resp.subtype) === 'success',
    payload: isRecord(resp.response) ? resp.response : undefined,
    error: str(resp.error),
  };
}

// ─── result (final turn summary) ───────────────────────────────────────────────────

function fromResult(obj: Record<string, unknown>): ChatEvent {
  const success = !bool(obj.is_error);
  // A bridge tool's result names the context as the turn left it (Codex counts a message only after
  // its text, so the last `assistant` frame is one step behind). Claude's own `usage` here is the
  // whole turn's bill, never a context size, and carries no window.
  const turnUsage = obj.dc_context_window === undefined ? undefined : usageOf(obj, { role: 'assistant', usage: obj.usage });
  return {
    kind: 'result',
    success,
    text: str(obj.result),
    costUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined,
    usage: isRecord(obj.usage) ? (obj.usage as Record<string, unknown>) : undefined,
    numTurns: typeof obj.num_turns === 'number' ? obj.num_turns : undefined,
    permissionDenials: Array.isArray(obj.permission_denials) ? obj.permission_denials : undefined,
    ...(turnUsage ? { turnUsage } : {}),
  };
}

// ─── _meta (server-relay lifecycle frames — not a claude-native frame type) ────────

function fromMeta(obj: Record<string, unknown>): ChatEvent {
  const subtype = str(obj.subtype);
  if (subtype === 'exit') {
    return { kind: 'meta-exit', code: typeof obj.code === 'number' ? obj.code : null };
  }
  if (subtype === 'error') {
    return { kind: 'meta-error', message: str(obj.message) ?? 'Unknown error' };
  }
  // The server replaying this project's LAST known command list at connect time, because
  // the CLI withholds `system:init` until a turn starts — without it, `/` would do nothing
  // on the first message of every session. See agent-chat.ts's slash-cache note.
  if (subtype === 'slash_commands') {
    const commands = Array.isArray(obj.commands)
      ? obj.commands.filter((c): c is string => typeof c === 'string' && !!c)
      : [];
    return commands.length ? { kind: 'slash-commands', commands } : ignored('_meta:slash_commands');
  }
  if (subtype === 'app_chat') return { kind: 'app-chat' };
  if (subtype === 'account_active') {
    const accountId = str(obj.accountId);
    return accountId ? { kind: 'account-active', accountId } : ignored('_meta:account_active');
  }
  // The opening prompt the server submitted on our behalf (see agent-chat.ts's echo note).
  if (subtype === 'prompt_echo') {
    const text = str(obj.text);
    return text ? { kind: 'prompt-echo', text } : ignored('_meta:prompt_echo');
  }
  // Read strictly: anything but a list of ids is dropped, so a malformed frame never clears a
  // card the CLI still waits on.
  if (subtype === 'open_requests') {
    const ids = obj.requestIds;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return ignored('_meta:open_requests');
    return { kind: 'open-requests', requestIds: ids as string[] };
  }
  // The user signed into another Claude account (server-detected — claude-auth-watch.ts).
  // `restart` and `loggedIn` are read STRICTLY: anything that is not a literal `true` /
  // boolean is the conservative answer, because the fallback for both is "do nothing to a
  // running session", and a malformed frame must never be the thing that kills one.
  // What the fresh-session branch guard did to the working tree, or declined to do
  // (src/lib/session-start-branch.ts). Only the outcomes that are NEWS are sent, so anything
  // that arrives here is worth putting in front of the user: `switched` mutated their checkout,
  // `blocked-dirty` left them somewhere they were told new sessions would not start.
  // The pane's context-handoff toggle as the SERVER wrote it. Read strictly: a
  // malformed frame must leave the switch showing what it showed before, never flip it.
  if (subtype === 'context_handoff') {
    const st = obj.state && typeof obj.state === 'object' ? obj.state as Record<string, unknown> : null;
    if (!st || typeof st.enabled !== 'boolean') return ignored('_meta:context_handoff');
    return {
      kind: 'context-handoff',
      state: {
        enabled: st.enabled,
        nudgeAt: typeof st.nudgeAt === 'number' && st.nudgeAt > 0 ? st.nudgeAt : 300_000,
        hardAt: typeof st.hardAt === 'number' && st.hardAt > 0 ? st.hardAt : 650_000,
        remindEvery: typeof st.remindEvery === 'number' && st.remindEvery > 0 ? st.remindEvery : 100_000,
        chosen: st.chosen === true,
      },
    };
  }
  // Read strictly: an unknown stage is dropped rather than guessed at, because the card it
  // drives says what happened to the user's conversation.
  if (subtype === 'handoff_progress') {
    const stage = obj.stage;
    if (typeof obj.id !== 'number' || (stage !== 'clearing' && stage !== 'resuming' && stage !== 'done' && stage !== 'failed')) {
      return ignored('_meta:handoff_progress');
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
    const contextTokens = num(obj.contextTokens);
    const postTokens = num(obj.postTokens);
    return {
      kind: 'handoff-progress',
      run: {
        id: obj.id,
        stage,
        task: str(obj.task) ?? '',
        title: str(obj.title) ?? str(obj.task) ?? '',
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(postTokens === undefined ? {} : { postTokens }),
        ...(str(obj.message) ? { message: str(obj.message)! } : {}),
        ...(obj.kind === 'super' ? { kind: 'super' as const } : {}),
      },
    };
  }
  if (subtype === 'branch_start') {
    const message = str(obj.message);
    if (!message) return ignored('_meta:branch_start');
    // Read strictly, and default to the non-alarming tone: an unrecognised kind from a newer
    // server must not paint an ordinary message as a refusal.
    const kind = obj.kind === 'blocked-dirty' || obj.kind === 'failed' ? 'warn' : 'info';
    return { kind: 'branch-start', tone: kind, message };
  }
  if (subtype === 'account_switch') {
    const rejected = Array.isArray(obj.rejected)
      ? obj.rejected.flatMap((r) => {
          const o = r && typeof r === 'object' ? r as Record<string, unknown> : null;
          const id = str(o?.id);
          const why = str(o?.why);
          const until = typeof o?.until === 'number' && Number.isFinite(o.until) ? o.until : undefined;
          return id && why ? [{ id, why, ...(until === undefined ? {} : { until }) }] : [];
        })
      : undefined;
    const reason = obj.reason;
    return {
      kind: 'account-switch',
      switched: obj.switched === true,
      reason: reason === 'limit_near' || reason === 'limit_hit' || reason === 'limit_known'
        || reason === 'needs_relogin' || reason === 'all_exhausted' || reason === 'stayed_put'
        || reason === 'switch_stalled' || reason === 'come_home' || reason === 'resumed_at_reset' || reason === 'all_near'
        ? reason
        : 'auto_switch_disabled',
      accountId: str(obj.accountId) ?? '',
      ...(str(obj.fromAccountId) ? { fromAccountId: str(obj.fromAccountId)! } : {}),
      ...(str(obj.email) ? { email: str(obj.email)! } : {}),
      ...(str(obj.organizationName) ? { organizationName: str(obj.organizationName)! } : {}),
      ...(typeof obj.sessionPercent === 'number' ? { sessionPercent: obj.sessionPercent } : {}),
      ...(typeof obj.weeklyPercent === 'number' ? { weeklyPercent: obj.weeklyPercent } : {}),
      ...(typeof obj.earliestResetAt === 'number' ? { earliestResetAt: obj.earliestResetAt } : {}),
      ...(rejected && rejected.length > 0 ? { rejected } : {}),
      ...(str(obj.pendingText) ? { pendingText: str(obj.pendingText)! } : {}),
      ...(Array.isArray(obj.pendingTexts) && obj.pendingTexts.some((t) => str(t))
        ? { pendingTexts: obj.pendingTexts.flatMap((t) => (str(t) ? [str(t)!] : [])) }
        : {}),
      ...(Array.isArray(obj.pendingSpoken) && obj.pendingSpoken.some((t) => str(t))
        ? { pendingSpoken: obj.pendingSpoken.flatMap((t) => (str(t) ? [str(t)!] : [])) }
        : {}),
      ...(obj.unmeasured === true ? { unmeasured: true } : {}),
      ...(typeof obj.turnInFlight === 'boolean' ? { turnInFlight: obj.turnInFlight } : {}),
    };
  }
  if (subtype === 'auth_changed') {
    return {
      kind: 'auth-changed',
      identity: str(obj.identity) ?? '',
      restart: obj.restart === true,
      loggedIn: typeof obj.loggedIn === 'boolean' ? obj.loggedIn : null,
    };
  }
  if (subtype === 'window_command') {
    const id = str(obj.id);
    const verb = str(obj.verb);
    if (!id || !verb) return ignored('_meta:window_command');
    return { kind: 'window-command', id, verb, args: isRecord(obj.args) ? obj.args : {} };
  }
  if (subtype === 'park') {
    const id = str(obj.id);
    if (!id) return ignored('_meta:park');
    const grace = typeof obj.focusGraceMs === 'number' && Number.isFinite(obj.focusGraceMs) ? obj.focusGraceMs : undefined;
    return {
      kind: 'park-request', id, reason: str(obj.reason) ?? 'machine', ...(grace !== undefined ? { focusGraceMs: grace } : {}),
      ...(obj.end === true ? { end: true } : {}), ...(obj.force === true ? { force: true } : {}),
      ...(obj.overShells === true ? { overShells: true } : {}),
    };
  }
  if (subtype === 'super_command') {
    const id = str(obj.id);
    const verb = str(obj.verb);
    if (!id || !verb) return ignored('_meta:super_command');
    // A member's Super names itself; anything else is main's (a malformed id is no member).
    const sid = typeof obj.superId === 'string' && /^m:[a-z0-9][a-z0-9-]{0,99}$/.test(obj.superId) ? obj.superId as `m:${string}` : undefined;
    return { kind: 'super-command', id, verb, args: isRecord(obj.args) ? obj.args : {}, ...(sid ? { superId: sid } : {}) };
  }
  if (subtype === 'super_state') {
    return isRecord(obj.state) ? { kind: 'super-state', state: obj.state } : ignored('_meta:super_state');
  }
  if (subtype === 'super_stage') {
    return isRecord(obj.state) ? { kind: 'super-stage', state: obj.state } : ignored('_meta:super_stage');
  }
  if (subtype === 'super_cue') {
    const verb = str(obj.verb);
    if (!verb) return ignored('_meta:super_cue');
    const ids = Array.isArray(obj.ids) ? obj.ids.filter((x): x is string => typeof x === 'string').slice(0, 48) : [];
    return { kind: 'super-cue', verb, ids };
  }
  if (subtype === 'stage_media') {
    const items = Array.isArray(obj.items)
      ? (obj.items as unknown[]).filter(isRecord).slice(0, 6)
        .map((i) => ({ ref: str(i.ref) ?? '', title: str(i.title) }))
        .filter((i, n, all) => i.ref && !i.ref.startsWith('/') && !i.ref.split('/').includes('..') && all.findIndex((j) => j.ref === i.ref) === n)
        .map((i) => (i.title ? { ref: i.ref, title: i.title } : { ref: i.ref }))
      : [];
    return items.length ? { kind: 'stage-media', items, snapshot: obj.snapshot === true } : ignored('_meta:stage_media');
  }
  if (subtype === 'super_digest') return { kind: 'super-digest', body: obj };
  if (subtype === 'owner_echo') {
    const raw = str(obj.text);
    if (!raw || !raw.trim()) return ignored('_meta:owner_echo');
    // A Telegram turn names its ref on the frame (B1, C1); a resubmit the window sent itself is
    // echoed raw, with the sentinel pair still in front (F3): either way the bubble shows the body.
    const claim = parseTelegramClaim(raw);
    const text = claim.body.trim();
    if (!text) return ignored('_meta:owner_echo');
    const frameRef = typeof obj.ref === 'string' && TG_REF_SHAPE.test(obj.ref) ? obj.ref : null;
    const ref = frameRef ?? claim.ref;
    const telegram = obj.source === 'telegram' || claim.ref !== null;
    return { kind: 'owner-echo', text, ...(ref && telegram ? { ref, source: 'telegram' as const } : {}) };
  }
  if (subtype === 'hub_command') {
    const id = str(obj.id);
    const verb = str(obj.verb);
    if (!id || !verb) return ignored('_meta:hub_command');
    return { kind: 'hub-command', id, verb, args: isRecord(obj.args) ? obj.args : {} };
  }
  if (subtype === 'super_event') {
    const eventKind = str(obj.kind);
    if (!eventKind) return ignored('_meta:super_event');
    // A batch (plan r4 D10) names its id and every item it carries; anything else is dropped.
    const batchId = str(obj.batch);
    const items = Array.isArray(obj.items)
      ? (obj.items as unknown[]).filter(isRecord).slice(0, 8)
        .map((i) => ({ item: str(i.item) ?? '', child: str(i.child) ?? '', kind: str(i.kind) ?? '', ...(str(i.team) ? { team: str(i.team) as string } : {}) }))
        .filter((i) => i.item && i.child && i.kind)
      : [];
    return {
      kind: 'super-event', eventKind, child: str(obj.child) ?? '',
      ...(eventKind === 'batch' && batchId ? { batch: { batch: batchId, items } } : {}),
    };
  }
  if (subtype === 'assistant_command') {
    const id = str(obj.id);
    const verb = str(obj.verb);
    if (!id || !verb) return ignored('_meta:assistant_command');
    return { kind: 'assistant-command', id, verb, args: isRecord(obj.args) ? obj.args : {} };
  }
  // Read strictly: a frame missing its image or its size draws nothing rather than a box of
  // the wrong shape (the view reserves its ratio from width/height before the image decodes).
  if (subtype === 'browser_frame') {
    const data = str(obj.data);
    const width = typeof obj.width === 'number' && obj.width > 0 ? obj.width : 0;
    const height = typeof obj.height === 'number' && obj.height > 0 ? obj.height : 0;
    if (!data || !width || !height) return ignored('_meta:browser_frame');
    const md = isRecord(obj.metadata) ? obj.metadata : null;
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const metadata = md ? { deviceWidth: num(md.deviceWidth, width), deviceHeight: num(md.deviceHeight, height), offsetTop: num(md.offsetTop, 0), pageScaleFactor: num(md.pageScaleFactor, 1) || 1 } : undefined;
    return {
      kind: 'browser-frame',
      frame: { data, width, height, url: str(obj.url) ?? '', title: str(obj.title) ?? '', at: typeof obj.at === 'number' ? obj.at : 0, ...(metadata ? { metadata } : {}) },
      ...(obj.source === 'panel' ? { source: 'panel' as const } : {}),
    };
  }
  if (subtype === 'browser_pointer') {
    const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const kind = obj.kind === 'click' || obj.kind === 'type' ? obj.kind : null;
    if (!kind || !fin(obj.x) || !fin(obj.y) || !fin(obj.vw) || !fin(obj.vh) || obj.vw <= 0 || obj.vh <= 0) return ignored('_meta:browser_pointer');
    const b = Array.isArray(obj.box) && obj.box.length === 4 && obj.box.every(fin) ? obj.box as [number, number, number, number] : null;
    return { kind: 'browser-pointer', pointer: { kind, x: obj.x, y: obj.y, box: b, vw: obj.vw, vh: obj.vh, secret: obj.secret === true, at: Date.now() } };
  }
  if (subtype === 'browser_state') {
    if (obj.source === 'panel') {
      const s = obj.state;
      if (s !== 'idle' && s !== 'starting' && s !== 'live' && s !== 'closed' && s !== 'failed') return ignored('_meta:browser_state');
      const acting = isRecord(obj.superActing) && typeof obj.superActing.at === 'number' ? { verb: plainLine(obj.superActing.verb, 60), at: obj.superActing.at } : undefined;
      const tabs = Array.isArray(obj.tabs)
        ? obj.tabs.slice(0, 40).filter((t): t is Record<string, unknown> => isRecord(t) && typeof t.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(t.id))
          .map((t) => ({ id: t.id as string, url: plainLine(t.url, 2048), title: plainLine(t.title) }))
        : undefined;
      const opened = isRecord(obj.opened) && typeof obj.opened.at === 'number' ? { at: obj.opened.at, show: obj.opened.show === true } : undefined;
      return {
        kind: 'panel-browser-state',
        state: {
          state: s,
          ...(typeof obj.reason === 'string' ? { reason: plainLine(obj.reason, 40) } : {}),
          ...(typeof obj.title === 'string' ? { title: plainLine(obj.title) } : {}),
          ...(typeof obj.url === 'string' ? { url: plainLine(obj.url, 2048) } : {}),
          ...(acting ? { superActing: acting } : {}),
          ...(tabs ? { tabs } : {}),
          ...(typeof obj.tab === 'string' && tabs?.some((t) => t.id === obj.tab) ? { tab: obj.tab } : {}),
          ...(typeof obj.fluid === 'boolean' ? { fluid: obj.fluid } : {}),
          ...(opened ? { opened } : {}),
        },
      };
    }
    return obj.state === 'closed' ? { kind: 'browser-closed' } : ignored('_meta:browser_state');
  }
  // A spoken owner message to the Super Agent was written / its turn ended (K1).
  if (subtype === 'voice_turn') return { kind: 'voice-turn', open: true };
  if (subtype === 'voice_turn_end') return { kind: 'voice-turn', open: false };
  return ignored('_meta:' + (subtype ?? 'unknown'));
}

// ─── the C5 fallback frame (plan gemini-esitlik) ────────────────────────────────────

/** The C5 frame as the chat receives it (`system` / `dc_fallback`). */
export interface FallbackSide { model: string; effort: string | null; account: string | null }
export interface FallbackWire {
  reason: 'capacity' | 'limit';
  from: FallbackSide;
  to: FallbackSide | null;
  ranTools: string[];
  /** The adapter's own sentence, when the frame carries one: it wins over the words below. */
  text?: string;
}

/** A frame object read off the wire, or null when it is not a C5 fallback frame. */
export function fallbackOf(obj: Record<string, unknown>): FallbackWire | null {
  if (obj.type !== 'system' || obj.subtype !== 'dc_fallback') return null;
  if (obj.reason !== 'capacity' && obj.reason !== 'limit') return null;
  const side = (s: unknown): FallbackSide | null => {
    if (!s || typeof s !== 'object') return null;
    const r = s as Record<string, unknown>;
    if (typeof r.model !== 'string') return null;
    return { model: r.model, effort: typeof r.effort === 'string' ? r.effort : null, account: typeof r.account === 'string' ? r.account : null };
  };
  const from = side(obj.from);
  if (!from) return null;
  const to = obj.to === null ? null : side(obj.to);
  if (obj.to !== null && !to) return null;
  const ranTools = Array.isArray(obj.ranTools) ? obj.ranTools.filter((x): x is string => typeof x === 'string') : [];
  return { reason: obj.reason, from, to, ranTools, ...(typeof obj.text === 'string' && obj.text.trim() ? { text: obj.text.trim() } : {}) };
}


// ─── system (init, or noise) ────────────────────────────────────────────────────────

function fromSystem(obj: Record<string, unknown>): ChatEvent {
  const subtype = str(obj.subtype);
  if (subtype === 'init') return fromSystemInit(obj);
  if (subtype === 'task_started') return fromTaskStarted(obj);
  if (subtype === 'task_updated') return fromTaskUpdated(obj);
  if (subtype === 'task_progress') return fromTaskProgress(obj);
  if (subtype === 'task_notification') return fromTaskNotification(obj);
  if (subtype === 'background_tasks_changed') return fromBackgroundTasksChanged(obj);
  if (subtype === 'compact_boundary') {
    const meta = isRecord(obj.compact_metadata) ? obj.compact_metadata : {};
    const trigger = str(meta.trigger);
    return {
      kind: 'compact-boundary',
      trigger: trigger === 'manual' || trigger === 'auto' ? trigger : undefined,
      preTokens: num(meta.pre_tokens),
      postTokens: num(meta.post_tokens),
    };
  }
  if (subtype === 'dc_fallback') {
    const frame = fallbackOf(obj);
    return frame ? { kind: 'fallback', frame } : ignored('system:dc_fallback');
  }
  if (subtype === 'status' && obj.status === 'compacting') return { kind: 'compact-start' };
  if (subtype === 'status' && typeof obj.compact_result === 'string' && obj.compact_result !== 'success') {
    return { kind: 'compact-failed' };
  }
  // hook_started / hook_response / status / thinking_tokens / any other subtype —
  // observed or future noise the parser must tolerate (global hooks + status pings
  // fire during a headless run).
  return ignored('system:' + (subtype ?? 'unknown'));
}

// ─── Top-level dispatch ─────────────────────────────────────────────────────────────

/**
 * Translate one parsed stream-json line into a typed `ChatEvent`. Never throws on a
 * well-formed JSON object — any frame type/shape this module doesn't recognize (including
 * `rate_limit_event`, and any future frame type the CLI adds) degrades to `{kind:'ignored',
 * rawType}` rather than crashing the relay or the UI's event loop.
 *
 * `rate_limit_event` being IGNORED HERE is not the same as unread: the SERVER reads it (and
 * the richer refusal frame beside it) in `claude-limit-signal.ts` and answers with an
 * `account_switch` meta frame, which this module does parse. The rendering side has nothing
 * useful to do with the raw event, and drawing both it and the banner would say the same
 * thing twice.
 */
export function toChatEvent(obj: Record<string, unknown>): ChatEvent {
  const type = str(obj.type) ?? '';
  switch (type) {
    case 'system':
      return fromSystem(obj);
    case 'stream_event':
      return fromStreamEvent(obj);
    case 'assistant':
      return fromAssistant(obj);
    // A `tool_result` content block is echoed back to the model on a top-level
    // `type:'user'` frame (Messages API convention — confirmed against this repo's
    // own transcript parser at agent-terminal.ts:591). `fromUserFrame` routes user
    // frames through the same block extraction but lets ONLY tool_result through —
    // a user frame's text (synthetic nudges, `<local-command-stdout>`) must never
    // render as an assistant bubble.
    case 'user':
      return fromUserFrame(obj);
    case 'control_request':
      return fromControlRequest(obj);
    case 'control_response':
      return fromControlResponse(obj);
    // The CLI withdrew a request it had sent (Claude Code 2.1.316 does this when its stdin
    // closes): the card for it is dead.
    case 'control_cancel_request': {
      const requestId = str(obj.request_id);
      return requestId ? { kind: 'request-cancelled', requestId } : ignored('control_cancel_request:no_id');
    }
    case 'result':
      return fromResult(obj);
    case '_meta':
      return fromMeta(obj);
    default:
      return ignored(type || 'unknown');
  }
}

/**
 * Parse one raw NDJSON line into a typed event. Returns `null` for an empty/whitespace
 * line or a line that isn't valid JSON (a partial line mid-stream, or transport noise) —
 * the caller (chatSession's line buffer) should simply skip a `null` result, exactly like
 * the terminal NDJSON parser already does.
 */
export function parseChatLine(line: string): ChatEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(obj)) return null;
  return toChatEvent(obj);
}

// ─── AskUserQuestion answer builder ─────────────────────────────────────────────────

/**
 * Build the `updatedInput` payload for an AskUserQuestion `allow` response: the ORIGINAL
 * questions input echoed back, plus an `answers` record mapping each question's text to
 * the chosen label(s). Per the spike findings, the shape is load-bearing — a plain allow
 * echo or a per-question `answer` field both yield "The user did not answer the questions"
 * (the turn ends gracefully but the answer is lost), so this must stay exactly
 * `{questions: [...], answers: {<question text>: <label|comma-joined labels>}}`.
 * A multiSelect question's picked value is treated as an already comma-joined string (the
 * caller is responsible for joining multiple chosen labels before calling this).
 *
 * `extra.notes` becomes `annotations: {<question text>: {notes}}` — the CLI renders it to
 * the model as `notes: …` after the pick, and a question with a note and NO pick still
 * reaches it as `(no option selected) notes: …`. `extra.input` is the request as it
 * arrived: echoed first so `title`/`metadata` and every option field the parser does not
 * model (and so would silently drop) go back exactly as they came.
 */
// ─── Telegram turns (W1 contract D1/E1/E4; MIRRORED from src/lib/telegram/contract.ts) ───
//
// A Telegram text travels as `SENTINEL + ref + SENTINEL + text` so its ref rides every hold path.
// This module takes no imports, so the sentinel rule is mirrored here; tests/unit/
// telegram-window.test.ts runs both copies over the same inputs and fails when they differ.

/** The private-use code point framing a Telegram ref (contract `TG_SENTINEL`). */
export const TG_SENTINEL_CHAR = '\uE0A7';
/** The Super's ref shape (contract `TG_REF_RE`). */
export const TG_REF_SHAPE = /^[0-9a-z]{6}$/;

/** Every sentinel removed: what the composer does to owner-typed text before it is queued (F3). */
export function stripSentinelChars(text: string): string {
  return text.split(TG_SENTINEL_CHAR).join('');
}

/** THE sentinel rule: a LEADING well-formed pair parsed once. The ref is a claim for display only
 *  (the server decides routing against its own store); the body never shows a sentinel. */
export function parseTelegramClaim(text: string): { ref: string | null; body: string } {
  if (text.startsWith(TG_SENTINEL_CHAR)) {
    const end = text.indexOf(TG_SENTINEL_CHAR, 1);
    const ref = end > 0 ? text.slice(1, end) : '';
    if (end > 0 && TG_REF_SHAPE.test(ref)) return { ref, body: stripSentinelChars(text.slice(end + 1)) };
  }
  return { ref: null, body: stripSentinelChars(text) };
}

/** A text as the window shows it: held and pending chips, echoes, the composer re-fill (D1). */
export function stripTgPrefix(text: string): string {
  return parseTelegramClaim(text).body;
}

// One copy for the window and the server's own delivery (src/lib/super/request-answer.ts).
export { buildQuestionAnswer } from '../../../src/lib/super/request-answer.js';
