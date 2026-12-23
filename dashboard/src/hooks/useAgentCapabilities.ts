import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isMacPhoneSurface, phoneAllows } from '../lib/phoneSurface';
import { pollMs } from '../lib/windowActivity';
import { CAPS_KEPT_KEY, keptQuery } from '../lib/keptAnswer';
import type { Capabilities } from '../components/sleepy/agentSession';
import {
  FALLBACK_MODEL_CONFIG, type ModelConfig, type SessionStats, type UsageLimitsResponse,
  type UsageLimitWire,
} from '../lib/agentComposer';
import type { GoalLiveResponse } from '../lib/goalLive';
import type { TeammatesResponse } from '../components/sleepy/chat/teammates';
import type { CouncilLiveResponse } from '../lib/councilLive';
import { isDefaultTool, rememberRuntimeTools, type RuntimeTool, type RuntimeToolsResponse } from '../lib/runtimeTools';

/**
 * Every query below that polls pins its own `refetchInterval` rather than inheriting one: a
 * backgrounded project's `QueryClient` has no default interval (`lib/instanceQueryClient.ts`),
 * but session-stats/goal-live/council-live back a background chip's live badge and must keep
 * polling while their pane works. Since W2 (plan yeniden-indirme-kok C10/C11) they poll ONLY
 * while that pane's turn or run works; machine-state reads poll never and are re-read on focus
 * return and when a tab comes forward.
 *
 * Each interval is a FUNCTION through `pollMs` (lib/windowActivity.ts), so it is re-read on
 * every tick: ×4 slower while the window is visible but unfocused, ×2 in Light mode, and
 * React Query skips it while the window is hidden.
 */

/**
 * Agent prerequisite probe (`GET /api/agent/capabilities`) — desktop gate + node-pty
 * + claude CLI presence. Shared, cached (react-query dedups with any other reader), and
 * refetched every 30s so a just-installed prerequisite flips to ready without a reload.
 * Used by the header's Sleep tracker to enable/disable "Run sleep agent".
 */
export function useAgentCapabilities() {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-capabilities'],
    ...keptQuery(CAPS_KEPT_KEY, () => api.get<Capabilities>('/agent/capabilities')),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * The hands-free phone's hold-to-talk (task the-hands-free-phone-sends-a-voice-message…): on Mac
 * mode's phone only, and only while the Mac has local dictation installed — its takes are
 * transcribed there (`POST /api/agent/voice/stt`, the one voice route the phone reaches).
 *
 * Every chat pane calls this, so it is a PASSIVE reader of the shared capabilities cache: off the
 * phone it never fetches (`enabled: false`), and it runs no interval of its own anywhere (one
 * timer per mounted pane would multiply the poll). The surface's own subscriber keeps the cache
 * fresh; a pane mounting over a stale entry refreshes it once.
 */
export function usePhoneDictation(): boolean {
  const api = useApi();
  const phone = isMacPhoneSurface();
  const { data } = useQuery({
    queryKey: ['agent-capabilities'],
    ...keptQuery(CAPS_KEPT_KEY, () => api.get<Capabilities>('/agent/capabilities')),
    enabled: phone,
    staleTime: 30_000,
    retry: false,
  });
  return phone && data?.dictation === true;
}

/**
 * A normal chat's panel Terminal tab (owner 3 Dec): a PASSIVE reader of the shared capabilities
 * cache, like `usePhoneDictation` (no interval of its own per pane). True only where a PTY can
 * open here: the desktop app with an embedded terminal, never Mac mode's phone or tunnel.
 */
export function usePanelTerminalOk(): boolean {
  const api = useApi();
  const phone = isMacPhoneSurface();
  const { data } = useQuery({
    queryKey: ['agent-capabilities'],
    ...keptQuery(CAPS_KEPT_KEY, () => api.get<Capabilities>('/agent/capabilities')),
    enabled: !phone,
    staleTime: 30_000,
    retry: false,
  });
  return !phone && !!data?.desktop && !!data.embeddedTerminal;
}

/**
 * The agent can be spawned in-app only when it's desktop AND the prerequisites of the
 * ACTIVE agent screen are met. The terminal needs node-pty; the Chat view is a headless
 * stream-json bridge with no PTY at all, so `embeddedTerminal` is not its prerequisite —
 * gating on it would grey out "Run sleep agent" on a machine where node-pty failed to
 * build even though chat spawns fine. Mirrors AgentSurface's own `claudeReady`, which is
 * what actually decides whether the spawn goes through.
 */
export function isSleepAgentReady(caps: Capabilities | undefined, chatView = false): boolean {
  if (!(caps?.desktop && caps.claudeCli)) return false;
  return chatView || !!caps.embeddedTerminal;
}

/**
 * Model + effort options the Claude CLI offers, plus the user's CURRENT defaults
 * (`GET /api/agent/model-config`). The options list is static per CLI version, but the
 * defaults track the user's live `/model` / `/effort` choices (persisted to
 * `~/.claude/settings.json`), so we refetch periodically and on window focus rather than
 * caching forever — otherwise the composer freezes at whatever model/effort the app booted
 * with (the old `staleTime: Infinity` bug that pinned it to opus/high). Falls back to a
 * minimal known set if the endpoint isn't reachable (e.g. non-desktop). Consumed by the
 * composer strip's model/effort pickers.
 */
// W2 (plan yeniden-indirme-kok C11): machine-state reads (models, tools, accounts,
// capabilities, usage caps) carry NO interval. They are `outside` the change hub, so React
// Query's own focus refetch re-reads them when the window comes back into focus or a tab comes
// forward (instanceQueryClient: `outside` queries keep refetchOnWindowFocus). A pane's own run
// state (stats, goal, council, teammates, session facts) polls only while that pane's turn or
// run is working, and reads once more when it stops.
export function useAgentModelConfig(account = '') {
  const api = useApi();
  // C4: the list of the account the chat runs on; '' = the account new chats start on.
  const path = account ? `/agent/model-config?account=${encodeURIComponent(account)}` : '/agent/model-config';
  return useQuery({
    queryKey: ['agent-model-config', account],
    queryFn: () => api.get<ModelConfig>(path),
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    retry: false,
    placeholderData: FALLBACK_MODEL_CONFIG,
  });
}

const EMPTY_STATS: SessionStats = { contextTokens: null, contextLimit: null, costUsd: null };

/**
 * A live agent's context-window footprint + API-rate cost estimate
 * (`GET /api/agent/session-stats?claudeId=…`), polled while the session is live so the
 * composer readout tracks the running conversation. Disabled (no polling) for a shell,
 * a dormant tab, or before a claudeId exists. Consumed per pane by {@link AgentComposerBar}.
 */
export function useAgentSessionStats(claudeId: string | undefined, enabled: boolean, busy = false) {
  const api = useApi();
  const q = useQuery({
    queryKey: ['agent-session-stats', claudeId],
    queryFn: () => api.get<SessionStats>(`/agent/session-stats?claudeId=${encodeURIComponent(claudeId!)}`),
    enabled: enabled && !!claudeId,
    // The transcript only grows while the pane's turn runs: 5 s then, nothing while it rests.
    refetchInterval: enabled && busy ? () => pollMs(5_000) : false,
    staleTime: 4_000,
    retry: false,
    placeholderData: EMPTY_STATS,
  });
  useReadAfterTurn(q.refetch, enabled && !!claudeId, busy);
  return q;
}

/** A pane's turn just ended: read once more, so the reading shows the turn's last word. */
function useReadAfterTurn(refetch: () => unknown, enabled: boolean, busy: boolean): void {
  const was = useRef(busy);
  useEffect(() => {
    if (was.current && !busy && enabled) void refetch();
    was.current = busy;
  }, [busy, enabled, refetch]);
}

/** Nothing found — see `usageLimits`: an absent cap draws no bar, never an empty one. */
const NO_USAGE_LIMITS: UsageLimitsResponse = { limits: [], fetchedAtMs: null };

/**
 * The ACCOUNT's 5-hour and weekly caps (`GET /api/agent/usage-limits`), for the composer's
 * usage popover.
 *
 * Deliberately NOT folded into `useAgentSessionStats`, and the difference is the whole
 * design: session-stats is per-conversation and polls every 5s, while these numbers belong
 * to the account, are shared by every pane in every project, and only move as fast as Claude
 * Code refreshes its own cache. Keying by `claudeId` at the 5s cadence would re-read the same
 * file N times a tick for N open panes and learn nothing new.
 *
 * The query key carries the ACCOUNT, and nothing else — not the pane, not the conversation.
 * Panes on the same account share one cache entry, so concurrent fetches dedupe and the 60s
 * timer is shared rather than per-observer; panes on DIFFERENT accounts no longer share a
 * reading, which is the bug this argument fixes. Until 2026-09-07 every pane was shown the
 * PRIMARY account's bars: measured on the owner's machine, 98% session on a popover whose pane
 * was actually running at 3%. Falls back to an empty list, which draws no bars at all.
 */
export function useUsageLimits(enabled: boolean, accountId = '') {
  const api = useApi();
  const path = accountId
    ? '/agent/usage-limits?account=' + encodeURIComponent(accountId)
    : '/agent/usage-limits';
  return useQuery({
    queryKey: ['agent-usage-limits', accountId],
    queryFn: () => api.get<UsageLimitsResponse>(path),
    enabled,
    staleTime: 55_000,
    retry: false,
    placeholderData: NO_USAGE_LIMITS,
  });
}

// ─── Multi-account ───────────────────────────────────────────────────────────────────

/** One connected account. MIRRORED from `src/server/routes/agent-accounts.ts` (`AccountWire`);
 *  change one side, change the other. */
export interface ClaudeAccountWire {
  id: string;
  email: string;
  organizationName: string;
  tier: string;
  preferred: boolean;
  isPrimary: boolean;
  /** `other-account`: its directory is signed in as `signedInAs`, so no reading is drawn. */
  state: 'ok' | 'needs-relogin' | 'other-account';
  signedInAs?: string;
  limits: UsageLimitWire[];
  fetchedAtMs: number | null;
  /** The usage data says this account has no 5-hour window (absent on an older server). */
  noSessionWindow?: true;
  /** The plan as the account's own profile names it ("Ultra"); `tier` is the sign-in type. */
  planName?: string;
  /** The API refused this account; it stays out until then (epoch ms). */
  refusedUntil?: number;
  refusedWindow?: 'session' | 'weekly';
  /** "Only mine": unattended agent work never starts on it. Absent on an older server. */
  ownerOnly?: boolean;
}

/** How auto-switch picks the next account. Mirrors `SwitchStrategy` on the server. */
export type SwitchStrategy = 'score' | 'sequential';

/** The `score` strategy's coefficients. Mirrors `SwitchWeights` on the server. */
export interface SwitchWeights {
  session: number;
  weekly: number;
  order: number;
}

export interface ClaudeAccountsResponse {
  accounts: ClaudeAccountWire[];
  /** Where a new chat would open now (the server's own spawn decision). Absent on an older server. */
  nextSessionAccountId?: string | null;
  autoSwitch: boolean;
  switchStrategy: SwitchStrategy;
  switchWeights: SwitchWeights;
  /** Account protection: unattended agent work starts only under this percent on both windows. */
  agentThreshold?: number;
  /** When unattended agent work waits for an account, the time it wakes (epoch ms); null otherwise. */
  agentWaitUntil?: number | null;
}

const NO_ACCOUNTS: ClaudeAccountsResponse = {
  accounts: [],
  autoSwitch: true,
  switchStrategy: 'score',
  switchWeights: { session: 1, weekly: 2, order: 5 },
};

/**
 * The connected accounts (`GET /api/agent/accounts`).
 *
 * Same shape of decision as `useUsageLimits` above and for the same reason: accounts are
 * machine-global, not per conversation, so the key carries no id and every pane's picker
 * subscribes to ONE cache entry. The cadence is slower still — the register only changes when
 * a person adds, removes or re-prefers an account — so this polls at five minutes rather than
 * one. The route reads each account's already-cached numbers and deliberately does NOT probe,
 * so this is a few file reads, not N spawns.
 *
 * Falls back to an EMPTY list, which every consumer renders as no picker at all: a machine
 * with one account must not learn that a picker exists.
 */
export function useClaudeAccounts(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-claude-accounts'],
    queryFn: () => api.get<ClaudeAccountsResponse>('/agent/accounts'),
    enabled,
    // Every chat turn writes its account's usage to disk (claude-usage-meter.ts): the panel is
    // re-read on focus return and when its tab comes forward, never on a timer (W2 C11).
    staleTime: 20_000,
    retry: false,
    placeholderData: NO_ACCOUNTS,
  });
}

// ─── Codex accounts (Track T W2) ─────────────────────────────────────────────────────
// MIRRORED from `src/server/routes/agent-tool-accounts.ts` (`ToolAccountWire`).

/** One T3 usage window as read (monthly and credit windows included), for the Stats screen. */
export interface ToolUsageWindow {
  id: string;
  kind: string;
  label: string;
  usedPercent: number;
  resetsAt?: string;
  windowDurationMins?: number;
}

export interface ToolAccountWire {
  id: string;
  /** The tool's wire id (`/api/agent-runtime/tools`). */
  tool: string;
  email: string;
  planType: string;
  isPrimary: boolean;
  preferred: boolean;
  state: 'ok' | 'needs-relogin';
  limits: UsageLimitWire[];
  fetchedAtMs: number | null;
  windows: ToolUsageWindow[];
  refusedUntil?: number;
  refusedWindow?: 'session' | 'weekly';
}

export interface ToolAccountsResponse {
  tool: string;
  accounts: ToolAccountWire[];
  nextSessionAccountId?: string | null;
  autoSwitch?: boolean;
  /** `~/.codex` was removed from the list and is still signed in: it can be added back. */
  primaryHidden?: boolean;
  /** Signed-in account folders with no row (a sign-in that outlived its server); adopt brings them in. */
  orphans?: number;
}

/** A Google account's name here: the sign-in stays unread, so a stable part of its id tells them
 *  apart. Never its position: the owner reorders these, and a number would then point elsewhere. */
export function googleAccountLabel(a: Pick<ToolAccountWire, 'id' | 'isPrimary'>, t: (key: string) => string): string {
  return a.isPrimary ? t('settings.antigravityAccounts.thisMachine') : t('settings.antigravityAccounts.named').replace('{id}', a.id.slice(-4));
}

const NO_TOOL_ACCOUNTS: ToolAccountsResponse = { tool: '', accounts: [] };

/** Every Codex account with its cached windows. The route never probes; Refresh does. */
export function useCodexAccounts(enabled: boolean) {
  return useToolAccounts('codex', enabled);
}

/** The same, for any tool with accounts of its own (its wire id). */
export function useToolAccounts(tool: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: [`agent-${tool}-accounts`],
    queryFn: () => api.get<ToolAccountsResponse>(`/agent/accounts/${tool}`),
    enabled,
    staleTime: 20_000,
    retry: false,
    placeholderData: NO_TOOL_ACCOUNTS,
  });
}

// ─── The pinned shelf's two reads ────────────────────────────────────────────────────
//
// Both shapes are MIRRORED from the server (`src/server/routes/agent-shelf.ts` for
// TaskProgress, `src/lib/session-facts.ts` for SessionFacts) — the same convention
// `SessionStats` and `UsageLimitsResponse` already follow in `lib/agentComposer.ts`. Change
// one side, change the other; the route's own unit tests pin the server half.

/** Why a run's progress could not simply be reported. Every non-`ok` state carries a
 *  `notice`: the row degrades loudly, never into a blank or a NaN. */
export type TaskProgressState = 'ok' | 'unknown-slug' | 'no-criteria' | 'all-done' | 'unreadable';

/** ONE acceptance criterion. The list is the panel's whole content: a header reading `8/20`
 *  above two rows was the defect (owner, 2026-08-24). */
export interface ProgressCriterion {
  done: boolean;
  text: string;
  /** The `### ` milestone heading this criterion sits under, or null when ungrouped. */
  group: string | null;
}

export interface TaskProgress {
  slug: string;
  state: TaskProgressState;
  /** 0-100 for `ok`/`all-done`; NULL for every degenerate state. */
  percent: number | null;
  done: number;
  total: number;
  /** The first unticked criterion — what is in flight. */
  now: string | null;
  /** The newest task-changelog bullet — what was just done. */
  last: string | null;
  /** EVERY criterion, in document order — `criteria.length === total`. Empty when degenerate. */
  criteria: ProgressCriterion[];
  /** How many criteria the route dropped at its cap. Rendered, never swallowed. */
  truncated: number;
  /** The task file's mtime in ms. The since-last-write clock is derived from this — it is the
   *  one liveness signal that moves whether or not the percent does, so a run that has stalled
   *  looks different from one that is working. */
  updatedAt: number;
  notice: string | null;
}

export interface SessionFacts {
  branch: string | null;
  /** The repository's default branch, or null when it cannot be established. What lets the
   *  chip say "this is a leftover branch on the main checkout" instead of just naming it. */
  defaultBranch: string | null;
  worktree: boolean;
  mainRoot: string | null;
  /** The worktree's own directory name, when `worktree` is true. With several open at once,
   *  WHICH one is the question the bare marker could not answer. */
  worktreeName: string | null;
  worktreeAllowed: boolean;
  /** False when git is unavailable or this is not a work tree — the shelf then shows no
   *  branch chip at all rather than an empty one. */
  isRepo: boolean;
  /** Writes landing in a DIFFERENT governed checkout than the one above — the answer for a
   *  session whose agent never declared where its work is. The chip is MARKED with it and
   *  keeps its label: the shelf reports the disagreement, it never follows it. */
  elsewhere: { dir: string; name: string; count: number } | null;
  /** Dev servers the app closed under this chat to free memory: their pinned address is dead. */
  closedServers?: Array<{ port: number; at: number }>;
}

const UNKNOWN_SESSION_FACTS: SessionFacts = {
  branch: null, defaultBranch: null, worktree: false, mainRoot: null, worktreeName: null,
  worktreeAllowed: false, isRepo: false, elsewhere: null,
};

/**
 * A run's progress, DERIVED FROM DISK (`GET /api/agent/task-progress?slug=…`), for the quest
 * map's title and criteria meter. Polled at 4s because it tracks the task file as the run edits
 * it. `slug` is null when the chat runs no task, which disables the query outright.
 */
export function useTaskProgress(slug: string | null, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-task-progress', slug],
    queryFn: () => api.get<TaskProgress>(`/agent/task-progress?slug=${encodeURIComponent(slug!)}`),
    enabled: enabled && !!slug,
    refetchInterval: enabled && slug ? () => pollMs(4_000) : false,
    staleTime: 3_000,
    retry: false,
  });
}

/**
 * Which branch/worktree THIS SESSION is working in (`GET /api/agent/session-facts`), for the
 * shelf's resting tag line.
 *
 * 15s, not 4s: a branch changes when a human switches it, or when the agent enters a worktree
 * — both orders of magnitude slower than a task file changes during a run.
 *
 * ── The query key carries the session id, and that is a REVERSAL ──────────────────────
 * It used to carry nothing, on the reasoning that "these facts belong to the CHECKOUT, so
 * every pane in this project subscribes to one cache entry". The premise was wrong: a session
 * does not stay in the checkout it was spawned in. `EnterWorktree` moves it, Develop mode's
 * briefing invites it to, and one shared cache entry cannot describe two panes in two
 * worktrees — it just shows both of them whichever answer arrived last. The dedupe that
 * bought is not worth a fact that is wrong; the server still memoises its `git` calls (12s,
 * under this poll) so concurrent panes on the SAME checkout still cost one fork.
 *
 * A null `sessionId` still asks — the server answers for the project root, which is the
 * pre-move behaviour and the right answer for a pane that has not moved.
 */
export function useSessionFacts(enabled: boolean, sessionId: string | null, busy = false, serverPinned = false) {
  const api = useApi();
  const q = useQuery({
    queryKey: ['agent-session-facts', sessionId ?? ''],
    queryFn: () => api.get<SessionFacts>(
      sessionId ? `/agent/session-facts?session=${encodeURIComponent(sessionId)}` : '/agent/session-facts'),
    enabled,
    // A branch moves when the agent enters a worktree (in its turn) or a human switches it
    // (focus return re-reads it): 15 s while the turn runs, once after it.
    // An idle pane with a dev server pinned asks once a minute: the app may close that server.
    refetchInterval: enabled && (busy || serverPinned) ? () => pollMs(busy ? 15_000 : 60_000) : false,
    staleTime: 12_000,
    retry: false,
    placeholderData: UNKNOWN_SESSION_FACTS,
  });
  useReadAfterTurn(q.refetch, enabled, busy);
  return q;
}

const GOAL_LIVE_INACTIVE: GoalLiveResponse = { active: false };

/**
 * The vault's goal-skill live run state for THIS pane (`GET /api/agent/goal-live`),
 * polled while a live agent backs the pane. The server scopes by session: a stamped
 * run that belongs to another conversation returns `{active:false}` here, so the
 * panel only ever renders above the orchestrator's own composer. Cheap poll — the
 * server just reads one small JSON file.
 */
export function useAgentGoalLive(claudeId: string | undefined, enabled: boolean, busy = false) {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-goal-live', claudeId],
    queryFn: () => api.get<GoalLiveResponse>(`/agent/goal-live?claudeId=${encodeURIComponent(claudeId!)}`),
    // Not served on the phone (phoneSurface.ts): no poll there at all.
    enabled: enabled && !!claudeId && phoneAllows('GET', '/api/agent/goal-live'),
    // 2 s while a run is live, and while the pane's own turn is running (a run starts from a
    // turn here and stamps its file partway in: a 15 s tick would show it late). An idle pane does
    // not poll; the turn's end reads once more (useReadAfterTurn). Shared key: one busy observer
    // speeds the whole query.
    refetchInterval: enabled && phoneAllows('GET', '/api/agent/goal-live')
      ? (q) => (q.state.data?.active || busy ? pollMs(2_000) : false)
      : false,
    staleTime: 1_500,
    retry: false,
    placeholderData: GOAL_LIVE_INACTIVE,
  });
}

const NO_TEAMMATES: TeammatesResponse = { teammates: [] };

/**
 * This pane's headless teammates (`GET /api/agent/teammates`): the `claude -p` runs its quest
 * registered, plus the ones its own calls launched with `--session-id` (the server confirms
 * those against the pane's own transcript). Polled whether or not the pane's own session is
 * still open: a builder outlives the conversation that started it, and that is exactly when
 * the reader most needs to see it.
 *
 * `mentioned` is every id the conversation's own calls name (a launch, a registration). It is
 * part of the key, so the call that starts or registers a builder is read at once instead of
 * at the next slow tick: a short builder could otherwise finish before it was ever seen.
 */
export function useHeadlessTeammates(claudeId: string | undefined, launched: readonly string[], mentioned: readonly string[], busy = false) {
  const api = useApi();
  const key = launched.join(',');
  return useQuery({
    queryKey: ['agent-teammates', claudeId, key, mentioned.join(',')],
    queryFn: () => api.get<TeammatesResponse>(
      `/agent/teammates?claudeId=${encodeURIComponent(claudeId!)}${key ? `&launched=${encodeURIComponent(key)}` : ''}`,
    ),
    enabled: !!claudeId,
    refetchInterval: (q) => {
      if (q.state.data?.teammates?.some((t) => t.status === 'running')) return pollMs(3_000);
      // A teammate starts from the pane's own turn: 6 s while it runs, then the change hub
      // (agent-teammates is hub-bound) and the running cadence above take over.
      return busy ? pollMs(6_000) : false;
    },
    staleTime: 2_000,
    retry: false,
    placeholderData: (prev) => prev ?? NO_TEAMMATES,
  });
}

const COUNCIL_LIVE_INACTIVE: CouncilLiveResponse = { active: false };

/**
 * The vault's council debate live state for THIS pane (`GET /api/agent/council-live`),
 * polled while a live agent backs the pane. Same session scoping as goal-live: a run
 * stamped for another conversation returns `{active:false}` here, so the chamber
 * panel only renders above the orchestrator's own composer. Shared query key → the
 * panel and the dock badge dedupe into one poll per conversation.
 */
export function useAgentCouncilLive(claudeId: string | undefined, enabled: boolean, busy = false) {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-council-live', claudeId],
    queryFn: () => api.get<CouncilLiveResponse>(`/agent/council-live?claudeId=${encodeURIComponent(claudeId!)}`),
    // Not served on the phone (phoneSurface.ts): no poll there at all.
    enabled: enabled && !!claudeId && phoneAllows('GET', '/api/agent/council-live'),
    // 2 s while a debate is live or the pane's turn is running (see useAgentGoalLive).
    refetchInterval: enabled && phoneAllows('GET', '/api/agent/council-live')
      ? (q) => (q.state.data?.active || busy ? pollMs(2_000) : false)
      : false,
    staleTime: 1_500,
    retry: false,
    placeholderData: COUNCIL_LIVE_INACTIVE,
  });
}

/** One tool a chat can run on (`GET /api/agent/tools`, src/lib/t3-bridge/registry.ts). */
export interface AgentToolInfo {
  /** The tool's wire id (`/api/agent-runtime/tools` `storedIds[0] ?? id`). */
  tool: string;
  label: string;
  ready: boolean;
  installed: boolean;
  signedIn: boolean;
  /** A Node at the bridge floor exists on this machine. Absent on an older server. */
  nodeOk?: boolean;
  /** Codex's file is there and `--version` answered. */
  runs?: boolean;
  /** Older than dreamcontext was run against. */
  outdated?: boolean;
  defaultModel: string | null;
  models: { id: string; label: string; efforts: string[]; defaultEffort: string | null }[];
  /** The account this list is of, when and where it came from (model-catalog.ts). */
  account?: string;
  asOf?: number | null;
  source?: 'tool' | 'tool-cache' | 'build';
}

/**
 * The tools a chat can run on (Track T W1: Claude and Codex) with their readiness and models.
 * Read from disk on the server (no process, no model call), so a 30 s poll is cheap; an
 * unreachable endpoint (an older server) is an empty list, and the menu then shows Claude only.
 */
export function useAgentTools(account = '') {
  const api = useApi();
  // C4: Codex's and Antigravity's lists of the account the chat runs on; '' = the start account.
  const path = account ? `/agent/tools?account=${encodeURIComponent(account)}` : '/agent/tools';
  return useQuery({
    queryKey: ['agent-tools', account],
    queryFn: () => api.get<{ tools: AgentToolInfo[] }>(path).then((r) => r.tools),
    staleTime: 10_000,
    retry: false,
    placeholderData: [] as AgentToolInfo[],
  });
}

/** Codex's models as the composer's model menu reads them (its efforts are its own). */
export function codexModelConfig(info: AgentToolInfo | undefined): ModelConfig | null {
  if (!info || isDefaultTool(info.tool) || info.models.length === 0) return null;
  const efforts = [...new Set(info.models.flatMap((m) => m.efforts))];
  const def = info.models.find((m) => m.id === info.defaultModel) ?? info.models[0]!;
  return {
    models: info.models.map((m) => ({ id: m.id, label: m.label })),
    efforts,
    defaultModel: def.id,
    defaultEffort: def.defaultEffort ?? efforts[0] ?? '',
    isToolList: true,
  };
}

/** One account's models as `GET /api/agent/model-catalog` serves them (Settings > Models). */
export interface CatalogAccountModels {
  accountId: string;
  /** When the tool last named this list (ms); null = it never has. */
  asOf: number | null;
  source: 'tool' | 'tool-cache' | 'build';
  subscription: string | null;
  models: { id: string; label: string; legacy: boolean; isDefault: boolean }[];
  /** The last probe failed (the list shown is the earlier one, or the offline floor). */
  lastError: boolean;
  lastErrorAt?: number | null;
}

export type ModelCatalogResponse = { tools: Partial<Record<string, CatalogAccountModels[]>> };

/**
 * Each tool's models per signed-in account (model-listesi-abonelik): the one muted line on every
 * account card in Settings > Models. Read from the server's catalog file; a stale entry is
 * re-asked in the background there, so a 60 s poll picks up a new answer.
 */
export function useModelCatalog(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-model-catalog'],
    queryFn: () => api.get<ModelCatalogResponse>('/agent/model-catalog'),
    enabled,
    staleTime: 15_000,
    retry: false,
  });
}

const NO_RUNTIME_TOOLS: RuntimeTool[] = [];

/**
 * Every registered tool as data (`GET /api/agent-runtime/tools`, plan gemini-esitlik C5): label,
 * readiness, capability states, accounts and models with their live capacity marks. The one read
 * the pickers, the grey fallback line and the greyed "not on this tool" controls take their facts
 * from, so a tool the dashboard never heard of appears without an edit here.
 *
 * Shared key, so every pane subscribes to one cache entry. 30 s like `/agent/tools` (marks last
 * 15 minutes, so a minute's lag never shows a model wrongly). The newest list is also kept in
 * `lib/runtimeTools.ts` for the plain functions that read it outside a hook. An unreachable route
 * (an older server) is an empty list: every control then stays as it always was.
 */
export function useRuntimeTools() {
  const api = useApi();
  return useQuery({
    queryKey: ['agent-runtime-tools'],
    queryFn: () => api.get<RuntimeToolsResponse>('/agent-runtime/tools').then((r) => {
      const tools = Array.isArray(r?.tools) ? r.tools : [];
      rememberRuntimeTools(tools);
      return tools;
    }),
    staleTime: 10_000,
    retry: false,
    placeholderData: NO_RUNTIME_TOOLS,
  });
}
