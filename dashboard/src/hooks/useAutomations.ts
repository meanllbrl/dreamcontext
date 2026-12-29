import type { AgentFace } from '../../../src/lib/agents/figure.js';
import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { RequestError } from '../api/client';
import { phoneAllows } from '../lib/phoneSurface';
import { pollMs } from '../lib/windowActivity';
import type { ScheduleSlot } from '../../../src/lib/automations/types.js';
import type { PendingChange } from './useAgents';
import { notePhotoVersions } from '../components/agents/photoVersions';
import { useVaultId } from '../context/VaultContext';
import { shrinkPhoto } from '../lib/shrinkPhoto';

/**
 * Automations — the dashboard's read + "run now" + approve surface over
 * `/api/automations*` (T11, frozen). Mirrors `useLab.ts`'s shape: query hooks
 * for read state, mutation hooks that invalidate `['automations']` /
 * `['automations', slug]`. The run-now job (one per project, mirroring
 * `useSyncJob`/`tasks-sync-job`) polls its OWN query key since it isn't
 * slug-scoped.
 *
 * These types are hand-mirrored from `src/lib/automations/types.ts` and the
 * route handlers in `src/server/routes/automations.ts` / `src/server/automation-job.ts`
 * (frozen, read-only from here) — the dashboard has no import path into `src/`,
 * so the shapes are duplicated the same way `useLab.ts` duplicates lab's.
 */

export type RunStatus =
  | 'ok'
  | 'failed'
  | 'timeout'
  | 'blocked'
  | 'deferred'
  | 'orphaned'
  /** The run did not happen because a proposal is unanswered. Unlike every
   *  other non-`ok` status here it is NOT a fault — it is the scheduler waiting
   *  on the human — so it must never be badged as an error. */
  | 'awaiting-review'
  /** The run did not happen because the MANIFEST changed and nobody has
   *  re-approved it — the tripwire, not the run's own work. Also not a fault.
   *
   *  This member was MISSING from this mirror while `RUN_STATUSES` in
   *  `src/lib/automations/types.ts` carried it, so a card holding this status
   *  fell through `statusWord`'s `default` and printed the raw enum
   *  `awaiting-approval` at a human. `automations-card-status-parity.test.ts`
   *  now reads the BACKEND list as its source of truth so this cannot recur. */
  | 'awaiting-approval'
  /** A scheduled fire whose condition script did not hold (kosullu-otomasyon): no agent woke.
   *  Quiet, never a fault, and never the card's face (the last real run stays its status). */
  | 'condition-false'
  /** It ran and published, but never said whether its job worked (no RUN OK / RUN FAILED line):
   *  not a success, shown as its own word with the attention tone. */
  | 'unclear';
export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

/** Every slot the agent fires on (union) — the backend's own type, imported
 *  rather than mirrored so the two can never drift. */
export type AutomationScheduleSlot = ScheduleSlot;
export interface AutomationSchedule {
  slots: ScheduleSlot[];
}

/** Why `approved` is false — mirrors registry.ts's `ApprovalVerdict['reason']`. */
export type ApprovalReason = 'never-approved' | 'manifest-changed' | 'payload-format-changed' | 'not_owner';

export interface AutomationCacheSummary {
  status: RunStatus | null;
  lastRunAt: string | null;
  lastFireAt: string | null;
  durationMs: number | null;
  error: string | null;
  outputPath: string | null;
}

/** How an agent is triggered — mirrors `AutomationMode` in
 *  `src/lib/automations/types.ts`. `'call'` has no schedule, is never fired by
 *  the dispatcher, and therefore shows no pause switch (pausing something that
 *  never fires on its own is a switch with nothing behind it). */
export type AutomationMode = 'sched' | 'call';

/** One row from GET /api/automations. */
export interface AutomationSummary {
  slug: string;
  title: string;
  /** The agent this automation runs as: its own slug for an unsplit (legacy) file or an
   *  agent's own call target. Optional because an older backend sends none; read it as
   *  `s.agent ?? s.slug`. */
  agent?: string;
  /** That agent's display name (`s.agentTitle ?? s.title` on an older backend). */
  agentTitle?: string;
  /** The automation's `## Job`: what it asks of its agent on top of the agent's own prompt.
   *  `''` when it has none. */
  job?: string;
  /** `'agent'` for an agent's own call target, which this list still carries for threads
   *  and run history. Optional because an older backend sends none. */
  runKind?: 'automation' | 'agent';
  mode: AutomationMode;
  /** The agent has a photo that RESOLVES right now — server-checked, not just
   *  a string in its frontmatter. False ⇒ render initials. */
  hasPhoto: boolean;
  /** That photo's version, for its address (photoVersions.ts); absent from an older server. */
  photoVersion?: string | null;
  /** The agent's `## Prompt`, capped server-side. What it does, in the owner's
   *  own words — the dialog writes this field, so there is no second
   *  description to drift from the prompt. */
  description: string;
  /** `scheduleLabel` for a scheduled agent, 'When you call it' for an on-call
   *  one. Computed server-side so no surface words a cadence differently. */
  cadenceLabel: string;
  /** Its figure (stamped face, else the bare hash). Optional: an older server sends none. */
  face?: AgentFace;
  enabled: boolean;
  schedule: AutomationSchedule | null;
  scheduleLabel: string;
  /** Which slot is broken when the manifest's schedule does not parse. */
  scheduleError: string | null;
  /** The earliest upcoming fire across every slot (ISO); null when on-call,
   *  paused, or without a valid schedule. Server-computed. */
  nextFireAt: string | null;
  model: string | null;
  /** On the summary so the Edit dialog can prefill straight from the list
   *  rather than fetching the manifest and flashing a default first. */
  effort: 'low' | 'medium' | 'high' | null;
  /** The tool it runs on (a registered tool's stored id, e.g. `antigravity` for Gemini, D2), and the account it is pinned to. */
  tool?: string;
  account?: string | null;
  timeoutMinutes: number;
  catchupHours: number;
  approved: boolean;
  approvalReason: ApprovalReason | null;
  /** Approved, running on its last approved text, while a newer version waits for the owner's card. Optional: an older server sends none. */
  changeWaits?: boolean;
  /** What waits, said by name (onay-paneli D8): only while a change waits. Optional: an older server sends none. */
  pendingChange?: PendingChange | null;
  /** Copies of one Super schedule's job (onay-paneli C2): the first slug of the group, else null. */
  twinGroup?: string | null;
  cache: AutomationCacheSummary | null;
  review: 'off' | 'agent' | 'output';
  /** The question currently holding this automation, if any (either an
   *  unanswered approval-diff ask or an in-flow HITL stop). Live-computed
   *  server-side from the question store, never from `cache.status` — that
   *  reflects the last RUN, so it reads `ok` on the very run that created the
   *  question and stays `awaiting-review` after a human answers. Repointed
   *  from the retired review-card store; the field is named for what it now
   *  holds. */
  pendingQuestion: PendingQuestionSummary | null;
  /** The whiteboard this agent lives on and acts only on (its home board), or
   *  null for an agent with no home. Optional because a backend from before the
   *  field reads as "no home", which is what it was. */
  whiteboard?: string | null;
}

/**
 * A real automation: a job with a schedule, never an agent's own call target. The
 * Automations page shows only these (on-call agents live on the AI Team page), while
 * Messages and Files keep reading the whole list. An older backend sends no `runKind`;
 * its call targets are the `'call'` rows.
 */
export function isAutomationRow(s: AutomationSummary): boolean {
  // A member's on-call routine (bound to another slug) is a job too; a file of its own you only call is the member.
  return s.runKind !== 'agent' && (s.mode === 'sched' || (s.agent ?? s.slug) !== s.slug);
}

/**
 * The open question as the BOARD receives it — mirrors the route's
 * `PendingQuestionSummary`. Carries the question's own words and the session
 * that asked, because an id alone made the card unable to do either of the two
 * things a waiting verdict needs: say what is being asked, and open the
 * conversation where it can be answered.
 *
 * `sessionId` is the asking run's conversation, which is NOT the newest row in
 * `cache.history` — the gate that holds this automation refuses without
 * spawning, so it records `sessionId: null` every time it is hit. Anything
 * resolving "the chat for this question" must come through here.
 */
export interface PendingQuestionSummary {
  id: string;
  kind: 'approval' | 'flow-hitl';
  /** The scheduled fire the asking run answered for. Used as the chat header's
   *  "when": the asking run may have been evicted from the bounded history, so
   *  this is the only surviving timestamp for it. */
  runFiredAt: string;
  /** What the run is asking, in its own words. */
  question: string;
  /** The answers offered. Empty ⇒ free text. */
  choices: string[];
  /** The conversation to reopen, when there is one it is safe to offer. Null
   *  for an `'approval'` question (that session ran read-only and is discarded
   *  either way), AND for any question whose session this machine never bound —
   *  a question record can arrive over brain sync, and a uuid from one is not a
   *  capability this machine granted. Either way the question still renders;
   *  only the "Answer in chat" route is withheld. */
  sessionId: string | null;
  createdAt: string;
}

/** One recorded run attempt (or non-attempt) — mirrors `RunEvent`. */
export interface AutomationRunEvent {
  firedAt: string;
  startedAt: string;
  finishedAt: string;
  status: RunStatus;
  durationMs: number;
  outputPath: string | null;
  error: string | null;
  exitCode: number | null;
  sessionId: string | null;
  costUsd: number | null;
  numTurns: number | null;
  /** 0 does not mean "none occurred" on every status (e.g. an operator-killed
   *  run never collected telemetry) — never render this as a security signal. */
  permissionDenials: number;
}

/** The FULL cache record — unlike the list's trimmed `AutomationCacheSummary`,
 *  GET /api/automations/:slug sends the whole thing, history included. */
export interface AutomationCache {
  slug: string;
  lastRunAt: string | null;
  lastFireAt: string | null;
  status: RunStatus | null;
  durationMs: number | null;
  outputPath: string | null;
  error: string | null;
  exitCode: number | null;
  history: AutomationRunEvent[];
}

/**
 * The flow graph — mirrors `FlowGraph` in `src/lib/automations/types.ts`.
 *
 * `kind` is a plain `string`, NOT a union, and that is deliberate on both sides
 * of the wire: adding a connector must never require editing a type here and
 * recompiling. An unrecognised kind renders as a visibly unknown node rather
 * than being dropped — a diagram that silently omits a node lies about what the
 * automation does.
 */
export interface AutomationFlowNode {
  id: string;
  kind: string;
  label?: string;
  config?: Record<string, unknown>;
}

export interface AutomationFlowEdge {
  from: string;
  to: string;
  label?: string;
}

export interface AutomationFlowGraph {
  version: 'automation-flow/v1';
  nodes: AutomationFlowNode[];
  edges: AutomationFlowEdge[];
}

/** What an automation has LEARNED — mirrors `AutomationPattern`. Not hashed
 *  (it changes every run by design), but rendered: an input the operator
 *  cannot read would be the worst of both worlds. */
export interface AutomationPattern {
  playbook: string;
  lessons: { date: string; text: string }[];
}

/** Every approval-hashed field (`APPROVAL_DIFF_FIELDS`) — what
 *  `automation` on the detail response exposes for a full-field review (see
 *  `approve`'s CLI comment: the registry stores only a sha256, never prior
 *  values, so this is a full-field review every time, not an old-vs-new diff).
 *  Every hashed field MUST appear here and be rendered: a field the reviewer
 *  cannot see is a field that changes the hash invisibly. */
export interface AutomationManifestDetail {
  slug: string;
  title: string;
  enabled: boolean;
  schedule: AutomationSchedule | null;
  scheduleLabel: string;
  model: string | null;
  /** Hashed alongside `model` — both are execution-envelope levers on an
   *  already-approved prompt. `null` ⇒ `claude` picks its own default. */
  effort: string | null;
  timeoutMinutes: number;
  catchupHours: number;
  outputDir: string | null;
  /** Hashed, and among the heaviest to approve knowingly: it admits the
   *  automation's own self-written pattern into the run's input. */
  learning: boolean;
  /** Hashed. Does this automation stop and ask a human before its work takes
   *  effect — `off` (never), `agent` (the run decides), `output` (always, on
   *  the output document). The direction to read carefully is a mode being
   *  REMOVED: that is a gate someone deleted. */
  review: 'off' | 'agent' | 'output';
  /** Hashed. The ordered graph the run executes — `trigger → agent → hitl →
   *  report`. `null` when the manifest has no `## Flow` section, which is what
   *  every automation written before the section existed reads as, and what
   *  keeps their approvals byte-identical across the upgrade.
   *
   *  Read carefully in the same direction as `review`: a `hitl` node that has
   *  DISAPPEARED is a human gate someone deleted. */
  flow: AutomationFlowGraph | null;
  /** Hashed. The home board: the one whiteboard this agent may change, and
   *  the board every one of its turns is shown. Adding, removing or moving it
   *  is a change of where the agent can write, so it is reviewed like the
   *  rest. `null`, or absent on an older backend, means no home board. */
  whiteboard?: string | null;
  /** Hashed when non-empty: the automation's `## Job`, what it asks of its agent
   *  on top of the agent's own prompt. `''`, or absent on an older backend,
   *  means no job. */
  job?: string;
  /** Hashed when non-empty, LAST: its agent's `## Soul`, how it works. A bound
   *  automation's composed hash includes it, so an Approve here grants it too.
   *  `''`, or absent on an older backend, means no soul. */
  soul?: string;
  /** Hashed when not `balanced`, LAST: its agent's autonomy level, which decides the permission
   *  mode of every session it runs in. Absent on an older backend, which means `balanced`. */
  autonomy?: 'ask' | 'balanced' | 'free';
  /** Hashed when named, LAST: the MCP read tools a light job of it may call. */
  readTools?: string[];
  /** Hashed when named, LAST: the app tools (`<app>/<tool>`) a run may CHANGE things with unattended. */
  appTools?: string[];
  /** Hashed when set, LAST (super-rutin): `super` = a turn of the project's Super; `''` = headless. */
  target?: string;
  /** Hashed when `telegram`/`auto`, LAST: where the result goes; `''` = the Mac only. */
  reply?: string;
  /** Hashed when non-empty, LAST: the groups (`tg-group:<id>`) and channels (`slack:<id>`) the ok summary is also posted to. */
  post?: string[];
  /** Hashed when set, LAST (kosullu-otomasyon): the script a scheduled fire runs before the agent
   *  wakes; null = none. `conditionWake` false = wake when it is NOT true. */
  condition?: string | null;
  conditionWake?: boolean;
  conditionError?: string | null;
  tool?: string;
  /** Hashed when true, LAST: `scope: board`, the agent is limited to its home board.
   *  Absent on an older backend, which means not limited. */
  boardOnly?: boolean;
  prompt: string;
  outputInstructions: string;
  pattern: AutomationPattern;
}

/** One item of a run's replayed session — mirrors `ChatHistoryItem`. */
export interface AutomationSessionItem {
  kind: 'user' | 'text' | 'thinking' | 'tool';
  text?: string;
  name?: string;
  input?: unknown;
  status?: 'done' | 'error';
}

/** GET /api/automations/:slug/session — what the headless run actually did. */
export interface AutomationSession {
  runNumber: number;
  firedAt: string;
  status: RunStatus;
  error: string | null;
  costUsd: number | null;
  numTurns: number | null;
  permissionDenials: number;
  outputPath: string | null;
  sessionId: string | null;
  /** Null when claude never wrote one, or it was pruned — a normal state. */
  transcriptPath: string | null;
  items: AutomationSessionItem[];
  toolCounts: Record<string, number>;
  toolCalls: number;
  toolErrors: number;
}

/** Mirrors `ForeignRunEvidence` — runs in a SHARED automation's synced history
 *  that this machine's own session-binding store never recorded, i.e. runs
 *  that happened on some other machine. */
export interface AutomationForeignRuns {
  count: number;
  lastAt: string | null;
}

export interface AutomationDetail {
  automation: AutomationManifestDetail;
  approved: boolean;
  approvalReason: ApprovalReason | null;
  /** null ⇒ private manifest (no evidence either way), or an older backend.
   *  Rendered on the approve screen: approving a shared automation that
   *  already runs elsewhere runs it duplicated, and that must be consented to
   *  knowingly, never discovered later. */
  foreignRuns?: AutomationForeignRuns | null;
  /** Every hashed field as the CLI's approve prints it (`field: value` lines): what Approve
   *  grants. Absent on an older backend. */
  review?: string;
  /** The hash of the manifest this payload rendered: Approve sends it back as `shownHash`. */
  manifestHash?: string;
  cache: AutomationCache | null;
}

/** One completed-or-running run outcome — mirrors `RunOutcome`. */
export interface AutomationRunOutcome {
  slug: string;
  status: RunStatus;
  outputPath: string | null;
  error: string | null;
  durationMs: number;
  event: AutomationRunEvent | null;
  cache: AutomationCache | null;
  denials: number;
  costUsd: number | null;
}

/** The dashboard's "run now" job — one per project, mirrors `AutomationJobState`. */
export interface AutomationRunJob {
  id: string;
  slug: string;
  status: 'running' | 'success' | 'error';
  startedAt: number;
  finishedAt: number | null;
  outcome: AutomationRunOutcome | null;
  error: string | null;
  /** The thread root this job's fire belongs to, when the job was started by
   *  the `#agents` composer. `null` for a plain "run now". */
  runId?: string | null;
}

/** List every automation (for the board). Empty on an older backend / no route. */
/** `enabled: false` reads nothing (a Chat composer not bound to an agent asks for no list). */
export function useAutomations(opts: { enabled?: boolean } = {}) {
  const api = useApi();
  const { vault } = useVaultId();
  return useQuery({
    queryKey: ['automations'],
    queryFn: () => api.get<{ automations: AutomationSummary[] }>('/automations').then((r) => { notePhotoVersions(vault, 'automation', r.automations); return r.automations; }),
    retry: 0,
    // Refreshed by the change hub when its kinds move; a hidden project's drawer rows re-read
    // it through `onKindsMoved` (DrawerFactsBridge), never on a timer (W2 C10).
    enabled: opts.enabled ?? true,
  });
}

/** Full manifest (every hashed field for review) + approval state + cache/history. */
export function useAutomation(slug: string | null, opts: { fresh?: boolean } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: ['automations', slug],
    queryFn: () => api.get<AutomationDetail>(`/automations/${slug}`),
    enabled: !!slug,
    retry: 0,
    // `fresh`: re-read on every mount even inside the client's 5s staleTime, for a reader
    // that WRITES what it read back (the edit dialog) and so must never start from a copy.
    ...(opts.fresh ? { refetchOnMount: 'always' as const } : {}),
  });
}

/**
 * The claude session one run actually had — its turns, tool calls and
 * failures. `runNumber` is 1-based, newest first; null closes the drill-in.
 *
 * Not polled: a finished run's transcript never changes, and this reads a
 * multi-hundred-KB file off disk. `staleTime: Infinity` makes reopening the
 * same run free.
 */
export function useAutomationSession(slug: string | null, runNumber: number | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['automations', slug, 'session', runNumber],
    queryFn: () =>
      api
        .get<{ session: AutomationSession | null }>(`/automations/${slug}/session?run=${runNumber}`)
        .then((r) => r.session),
    enabled: !!slug && runNumber !== null,
    staleTime: Infinity,
    retry: 0,
  });
}

/** Poll the current "run now" job for this project. Fast while running (the
 *  sync-job precedent, `useTasks.ts`'s `useSyncJob`), idle otherwise — a
 *  headless `claude -p` run can take up to an hour, so idle polling must stop. */
export function useAutomationRunJob() {
  const api = useApi();
  return useQuery({
    queryKey: ['automations-run-job'],
    queryFn: () => api.get<{ job: AutomationRunJob | null }>('/automations/runs').then((r) => r.job),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? pollMs(800) : false),
    refetchOnWindowFocus: true,
  });
}

/** Start (or adopt) a "run now" job for one automation. Approval, the
 *  sleep-lock deferral, and the orphan guard are all enforced INSIDE the
 *  runner (server-side) — this mutation carries no prompt and no bypass. */
export function useRunAutomation() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (slug: string) =>
      api.post<{ job: AutomationRunJob; started: boolean }>(`/automations/${slug}/run`, {}),
    onSuccess: (_data, slug) => {
      queryClient.invalidateQueries({ queryKey: ['automations-run-job'] });
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', slug] });
    },
  });
}

/**
 * The machine-local scheduler's state — mirrors `DispatcherView` in
 * `src/server/routes/automations.ts`. Read-only; polled slowly so an install
 * done from the CLI in another window shows up here without a refresh.
 */
export interface AutomationDispatcher {
  supported: boolean;
  platform: string;
  /** Both files on disk AND booted into launchd — anything less never fires. */
  installed: boolean;
  /** Installed AND byte-current (a moved CLI leaves a stale wrapper behind). */
  current: boolean;
  bootstrapped: boolean;
  plistPresent: boolean;
  plistCurrent: boolean;
  wrapperPresent: boolean;
  wrapperCurrent: boolean;
  mismatch: boolean;
  resolvedBin: string | null;
  runningBin: string | null;
  logPath: string;
  logSizeBytes: number;
  /** Manifests can exist here (brain sync) with this project never registered. */
  projectRegistered: boolean;
  lastTickStartedAt: string | null;
  lastTickCompletedAt: string | null;
  notifier: { supported: boolean; present: boolean; current: boolean };
}

export interface DispatcherInstallResult {
  installed: boolean;
  method: 'bootstrap' | 'load' | 'none';
  /** A resolution mismatch refuses SOFTLY: nothing written, reason in here. */
  warnings: string[];
  notifier: { built: boolean; reason: string | null };
  dispatcher: AutomationDispatcher;
}

export function useAutomationDispatcher() {
  const api = useApi();
  return useQuery({
    queryKey: ['automations-dispatcher'],
    queryFn: () => api.get<{ dispatcher: AutomationDispatcher }>('/automations/dispatcher').then((r) => r.dispatcher),
    // `launchctl print` is a subprocess per call — poll on the minute, not the
    // second. Focus refetch covers "I just installed it from the CLI".
    refetchInterval: () => pollMs(60_000),
    refetchOnWindowFocus: true,
    retry: 0,
  });
}

/**
 * Turn the scheduler on for this machine — the dashboard half of
 * `dreamcontext automations install`. `force` overrides a resolution mismatch,
 * exactly as `--force` does; without it a mismatch writes nothing and comes
 * back in `warnings` for the human to decide on.
 *
 * Installing the dispatcher does NOT make anything run: each automation still
 * needs its own machine-local approval before the scheduler will execute it.
 */
export function useInstallDispatcher() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (opts: { force?: boolean } = {}) =>
      api.post<DispatcherInstallResult>('/automations/dispatcher/install', { force: opts.force === true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['automations-dispatcher'] });
      queryClient.invalidateQueries({ queryKey: ['automations'] });
    },
  });
}

/** Turn the scheduler back off. Manifests, approvals and run history all stay. */
export function useUninstallDispatcher() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: () =>
      api.post<{ bootedOut: boolean; removedNotifier: boolean; dispatcher: AutomationDispatcher }>(
        '/automations/dispatcher/uninstall',
        {},
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['automations-dispatcher'] });
      queryClient.invalidateQueries({ queryKey: ['automations'] });
    },
  });
}

/** Flip one automation's own `enabled` switch (CLI `automations enable|disable`).
 *  Not approval-relevant: `enabled` is not a hashed field, so a toggle never
 *  blocks an already-approved automation. */
export function useSetAutomationEnabled() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, enabled }: { slug: string; enabled: boolean }) =>
      api.post<{ automation: AutomationSummary }>(`/automations/${slug}/${enabled ? 'enable' : 'disable'}`, {}),
    onSuccess: (_data, { slug }) => {
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', slug] });
    },
  });
}

/**
 * What the New automation / Edit automation dialog sends. Every field optional on
 * the edit path (it is a PATCH in spirit), so a dialog that knows nothing about
 * `catchup_hours`, `shared`, `review` or the flow can never blank them by
 * omitting them.
 *
 * TWO CREATE SHAPES share this type. With `agent` set, the automation is a JOB
 * bound to that existing agent: the server takes `title`, `job` and the schedule
 * and ignores any identity field (prompt, model, effort are the agent's, edited
 * on the AI Team page); it answers 409 `agent_unapproved` while the agent is not
 * approved here for conversation. Without `agent`, it is the legacy self-contained
 * shape, where `prompt` is required.
 */
export interface AutomationDraft {
  title: string;
  /** The agent this automation runs as (its slug). */
  agent?: string;
  /** What this automation asks of its agent, on top of the agent's own prompt. */
  job?: string;
  /** The legacy shape's prompt; ignored when `agent` is set. */
  prompt?: string;
  /** Its tool and pinned Codex account; a changed tool waits for the owner's approval. */
  tool?: string;
  account?: string;
  mode: AutomationMode;
  /** Every time it fires. Wins over the one-slot `days`/`at`. */
  slots?: ScheduleSlot[];
  days?: 'daily' | Weekday[];
  at?: string;
  timeoutMinutes?: number;
  model?: string | null;
  effort?: 'low' | 'medium' | 'high' | null;
  /** The home board, set at CREATE only (the server never changes it on an
   *  update, and the edit dialog never sends it). */
  whiteboard?: string;
  /** "Ask me before it publishes": `agent` stops to ask, `off` never does. Edit only. */
  review?: 'off' | 'agent' | 'output';
  /** Edit only, his own automation: its results reach Telegram too (`telegram`) or not (`mac`). */
  reply?: 'telegram' | 'mac';
  /** Edit only: the groups and channels the ok summary is also posted to ([] = none). A new one
   *  goes with the owner key (slack-izin-profili C5). */
  post?: string[];
}

/**
 * Create an automation — writes the manifest and approves it ON THIS MACHINE,
 * which is why the dialog's button says exactly that. Invalidates the list, so
 * the new card appears without a refresh, and the roster, whose usage lists the
 * automations that run as each agent.
 */
export function useCreateAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (draft: AutomationDraft) =>
      api.post<{ automation: AutomationSummary }>('/automations', draft).then((r) => r.automation),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

/**
 * Edit an agent — re-hashes the manifest and RE-APPROVES it here, because
 * `prompt`, `model`, `effort` and `timeoutMinutes` are all approval-hashed and
 * an edit would otherwise leave the agent blocked until someone approved by
 * hand the change they had just typed.
 */
export function useUpdateAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, draft }: { slug: string; draft: Partial<AutomationDraft> }) =>
      // A save that names where the result goes carries the owner key (a new group or channel needs it).
      (draft.post !== undefined ? api.ownerPost<{ automation: AutomationSummary }>(`/automations/${slug}/update`, draft) : api.post<{ automation: AutomationSummary }>(`/automations/${slug}/update`, draft)).then((r) => r.automation),
    onSuccess: (_data, { slug }) => {
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', slug] });
      // An identity edit through an automation re-stamps its agent too.
      queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

/** Delete an agent — manifest, cache and photo, plus this machine's approval
 *  grant. Armed by a two-click confirm in the dialog footer, never a native
 *  `confirm()`. */
export function useDeleteAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (slug: string) =>
      api.post<{ ok: true; slug: string; agentKept?: string | null }>(`/automations/${slug}/delete`, {}),
    onSuccess: (_data, slug) => {
      // Never re-read the deleted one's own detail (a 404): an open row still watches it, so removing
      // it from the cache would refetch on the next render. Leave it as is; the row unmounts once the
      // list comes back without it, and the unwatched entry is collected.
      queryClient.invalidateQueries({ queryKey: ['automations'], predicate: (q) => q.queryKey[1] !== slug });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

/**
 * Upload an agent's photo — RAW BYTES, never a base64 JSON envelope: the
 * server types the file by its magic bytes, and a string it had to decode
 * first would only get in the way of that.
 *
 * Runs AFTER the create/update that settles the slug, because the photo is
 * stored as `<slug>.<ext>`. A failure here leaves an agent with initials,
 * never a half-written manifest.
 */
export function useUploadAgentPhoto() {
  const { vault } = useVaultId();
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, bytes }: { slug: string; bytes: Blob }) =>
      shrinkPhoto(bytes).then((small) => api.postBytes<{ automation: AutomationSummary }>(`/automations/${slug}/photo`, small)).then((r) => r.automation),
    onSuccess: (automation, { slug }) => {
      notePhotoVersions(vault, 'automation', [automation]);
      notePhotoVersions(vault, 'agent', [{ slug: automation.agent || slug, photoVersion: automation.photoVersion }]);
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', slug] });
      // The photo lands on the agent the automation runs as.
      queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

/** Approve the manifest as it currently stands (the same primitive the CLI's
 *  `approve -y` calls after the human reviews every hashed field in full —
 *  see `AutomationDetailPanel`, which renders that same review before this
 *  fires). */
/** True when an approve was refused because the script changed since the door drew it. */
export function isConditionUnseen(err: unknown): boolean {
  return err instanceof RequestError && err.code === 'condition_unseen';
}

/**
 * THE approve of a routine, for every door (the chat card, the AI Team row, the Super's band).
 * `shownHash` is required: the `manifestHash` of the payload the door drew, `undefined` only while
 * none was read. A condition is stamped only when the disk still holds it (kosullu-otomasyon C2);
 * a moved disk answers 409 `condition_unseen`, and then every read of that routine is refetched
 * here, so the door shows the new script and its Approve waits for that read.
 */
export interface ApproveAutomationArg {
  slug: string;
  shownHash: string | undefined;
  /** The chat the door sits in: a Super Agent hears the decision. */
  sessionId?: string;
  /** The chat card's "Approve and turn on". */
  enable?: boolean;
}
export function useApproveAutomation() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, shownHash, sessionId, enable }: ApproveAutomationArg) =>
      api.post<{ slug: string; approval: { manifestSha256: string; approvedAt: string; payloadVersion: string }; card?: unknown; told?: boolean }>(
        `/automations/${encodeURIComponent(slug)}/approve`,
        { ...(shownHash ? { shownHash } : {}), ...(sessionId ? { sessionId } : {}), ...(enable ? { enable } : {}) },
      ),
    onSuccess: (_data, arg) => {
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', arg.slug] });
    },
    onError: (err, arg) => {
      // The script moved under the door: re-read it (the detail and the card alike).
      if (isConditionUnseen(err)) void queryClient.invalidateQueries({ queryKey: ['automations', arg.slug] });
    },
  });
}

// ─── Flow graph ──────────────────────────────────────────────────────────────

/**
 * GET /api/automations/:slug/flow — mirrors `handleAutomationsFlow`. An
 * automation authored with a `## Flow` block returns it verbatim
 * (`derived: false`); one authored before the flow feature existed gets a
 * graph DERIVED from its own schedule/model/review fields (`derived: true`)
 * so the canvas is never empty. `flow` itself is never null on the wire.
 */
export interface AutomationFlowResponse {
  flow: AutomationFlowGraph;
  derived: boolean;
}

export function useAutomationFlow(slug: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['automations', slug, 'flow'],
    queryFn: () => api.get<AutomationFlowResponse>(`/automations/${slug}/flow`),
    enabled: !!slug,
    retry: 0,
  });
}

// ─── Questions (human-in-the-loop) ──────────────────────────────────────────

/** One correction a human gave a pending question, with what it taught —
 *  mirrors `QuestionSteer` in `src/lib/automations/types.ts`. */
export interface QuestionSteer {
  at: string;
  via: string;
  /** The human's words, verbatim. Never emitted as a command — it reaches a
   *  resumed session only as an instruction ordered after the answer. */
  text: string;
  lesson: string | null;
}

/**
 * A question awaiting (or having received) a human's answer — mirrors
 * `AutomationQuestion` in `src/lib/automations/types.ts`.
 *
 * `kind` is a SECURITY DISCRIMINATOR, not ergonomics: `'approval'` is the
 * sha256 approval tripwire wearing a dashboard face (the manifest changed
 * since it was last approved), while `'flow-hitl'` is an already-approved run
 * asking mid-flight about its own work. `useAnswerQuestion`'s input type
 * branches on this field so the two can never be answered with the wrong
 * shape — see that hook's doc comment.
 */
export interface AutomationQuestion {
  id: string;
  slug: string;
  /** The scheduled fire the asking run answered for. */
  runFiredAt: string;
  /** null ⇒ the run produced no session id (only possible for `'approval'`),
   *  so the question can be closed but never resumed. */
  sessionId: string | null;
  kind: 'approval' | 'flow-hitl';
  /** `telegram` only on records the retired per-routine Telegram channel wrote. */
  channel: 'chat' | 'telegram';
  /** What the human is being asked, in the run's own words. */
  question: string;
  /** The answers offered. Empty ⇒ free text. */
  choices: string[];
  state: 'pending' | 'answered' | 'expired';
  answeredAt: string | null;
  answeredVia: string | null;
  /** What the human chose or typed, verbatim. */
  answer: string | null;
  resolutionNote: string | null;
  resolutionError: string | null;
  /** Newest LAST — a steer trail reads as a conversation. */
  steers: QuestionSteer[];
  channelRefs: Record<string, string>;
  createdAt: string;
}

/**
 * Every question awaiting an answer, across every automation, oldest first —
 * mirrors `handleAutomationsQuestionsList`. Polled, for the reason the
 * retired review queue was: a question can be answered from a thread or the
 * CLI while this is open, and a stale list would keep offering controls for a
 * question someone already answered elsewhere. The engine's claim lock makes
 * that safe either way, but showing it is better than catching it.
 */
export function useAutomationQuestions() {
  const api = useApi();
  return useQuery({
    queryKey: ['automations-questions'],
    queryFn: () => api.get<{ questions: AutomationQuestion[] }>('/automations/questions').then((r) => r.questions),
    // An answer from a thread or the CLI moves the automations kind: the change hub re-reads it.
    refetchOnWindowFocus: true,
    retry: 0,
  });
}

/**
 * The input to `useAnswerQuestion` — a discriminated union on `kind`, on
 * purpose. Mirrors `handleAutomationsQuestionAnswer`'s own split: an
 * `'approval'` question takes an EXPLICIT `'approve' | 'reject'` decision and
 * nothing else (the server 400s on free text — a human typing "no, this looks
 * wrong" must never be read as consent), while a `'flow-hitl'` question is an
 * already-approved run asking about its own work, so free `answer` text is
 * the correct and only shape. Typing this as a union makes sending the wrong
 * shape to the wrong kind a compile error, not a 400 the caller has to catch.
 */
export type AnswerQuestionInput =
  | { id: string; kind: 'approval'; decision: 'approve' | 'reject' }
  | { id: string; kind: 'flow-hitl'; answer: string };

/** What answering an `'approval'` question produced — mirrors the route's
 *  approval branch. Never resumes the asking session (it is discarded either
 *  way, approved or not); `job`/`started` are present only when `approved` —
 *  the exact primitive `useRunAutomation` posts to, so there is one spawn
 *  path for a dashboard-initiated run, not two. */
export interface ApprovalAnswerResult {
  question: AutomationQuestion;
  status: 'ok';
  error: null;
  result: null;
  approved: boolean;
  job?: AutomationRunJob;
  started?: boolean;
}

/** What answering a `'flow-hitl'` question produced — mirrors `QuestionOutcome`. */
export interface FlowHitlAnswerResult {
  question: AutomationQuestion;
  status: 'ok' | 'failed' | 'timeout' | 'not-spawned' | 'refused';
  error: string | null;
  result: string | null;
}

export type AnswerQuestionResult = ApprovalAnswerResult | FlowHitlAnswerResult;

/** Answer one question — mirrors `handleAutomationsQuestionAnswer`. See
 *  `AnswerQuestionInput` for why the two kinds are not interchangeable. */
export function useAnswerQuestion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (input: AnswerQuestionInput) =>
      api.post<AnswerQuestionResult>(`/automations/questions/${input.id}`, {
        answer: input.kind === 'approval' ? input.decision : input.answer,
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['automations-questions'] });
      // The gate lifts (or the run resumes) the moment a question resolves, so
      // the board's per-automation state — `pendingQuestionId`, `approved` —
      // is stale too.
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['automations', data.question.slug] });
      // The feed carries the open question too (AI Team's composer answers it): an answered
      // one must leave it now, not at the next 15s poll.
      queryClient.invalidateQueries({ queryKey: ['automations-feed'] });
    },
  });
}

// ─── The #agents channel ───────────────────────────────────────────────────
//
// Mirrors `FeedMessage` / `FeedResult` in `src/lib/automations/feed.ts` and the
// three thread routes in `src/server/routes/automations.ts` (frozen, read-only
// from here) — the dashboard has no import path into `src/`, so the shapes are
// duplicated the way every other block in this file duplicates its backend.

/** The STATUS WORD a message shows. A word, never a badge (K26/K40). */
export type FeedStatus = 'running' | 'done' | 'unclear' | 'failed' | 'timeout' | 'needs-you' | 'skipped';

export interface FeedFile {
  /** Brain-relative — the server normalises an absolute cache path before it
   *  reaches here, so there is one spelling to open. */
  path: string;
  name: string;
}

export interface FeedMessage {
  /** `<slug>::<runId>`. Stable across polls: the React key AND the id the
   *  thread panel and the read ack are addressed by. */
  key: string;
  slug: string;
  title: string;
  /** The agent that spoke (its slug and name). Optional: absent on an older backend, where
   *  the automation and its agent were one file and `slug`/`title` say the same. */
  agent?: string;
  agentTitle?: string;
  hasPhoto: boolean;
  runId: string;
  at: string;
  status: FeedStatus;
  durationMs: number | null;
  costUsd: number | null;
  /** What the owner typed to call this agent, for a run that is an ASK rather
   *  than a scheduled fire. Renders ABOVE the agent's reply — one exchange,
   *  one message — and is never counted as a reply. */
  ask: { text: string; at: string; app?: string } | null;
  text: string;
  /** An older version cut that post when it saved it: the rest is gone. */
  cut?: true;
  /** `post` — the agent chose to say this. `result` — it said nothing and this
   *  is its document's opening line. `error` — it failed, and this is why. The
   *  reader is entitled to tell them apart, so the card does. */
  textFrom: 'post' | 'result' | 'error' | 'skipped' | 'none';
  /** A job the Super Agent gave this member (`super-quiet.ts`): it reports to the Super. Absent on
   *  an older server, which reads as the owner's. */
  superJob?: boolean;
  files: FeedFile[];
  /** The BODY post's figures — `automations post --kv`. At most
   *  `THREAD_SUMMARY_MAX_ROWS` (6) rows; null when the post carried none. */
  summary: ThreadSummaryRow[] | null;
  /** The open question this run is stopped on. A JOIN against the question
   *  store, not a field on any thread entry — a question's state changes when
   *  it is answered, and an entry is append-only. Null when nothing is asked. */
  question: { id: string; text: string; choices: string[] } | null;
  /** Waiting on the reader: the `needs-you` status word, or an open question.
   *  What the "Needs you" chip counts — derived server-side so the chip and the
   *  rows can never disagree. */
  needsYou: boolean;
  /** The rows the thread draws under its root — every authored entry except
   *  the root, plus the report when there is one. The server computes it, and
   *  the thread route returns the same number; nothing here adds to it. */
  replyCount: number;
  lastReplyAt: string | null;
  /** The run's published document, kept OUT of `files`: the thread shows it as
   *  the agent's report, and the Files view lists it. */
  document: FeedFile | null;
  /** The recorded run whose session backs this message — what "Open session"
   *  resolves by `firedAt`. The run itself for a recorded run; for a RESUMED turn
   *  (an @mention or reply to an agent with a session) the earlier run whose
   *  session it continued, since a resume records no row of its own. */
  sessionRunId: string | null;
  /** Whether "Open session" can work: a session backs it, and it is neither
   *  still running nor a fire that never ran. */
  sessionOpenable: boolean;
  unread: boolean;
  newestId: string | null;
}

export interface AgentFeed {
  messages: FeedMessage[];
  unreadBySlug: Record<string, number>;
  unreadTotal: number;
  /** Project-wide count of messages waiting on the reader. THE chip count —
   *  never re-derived client-side, or two screens would disagree about one
   *  channel the way `unread` already proved they can. */
  needsYouTotal: number;
  /** Every automation in the channel, with the agent that runs it (its slug and
   *  name). `agent`/`agentTitle` are optional for the same older-backend reason
   *  as on `FeedMessage`. Mirrors `AgentFeed.agents` in `src/lib/automations/feed.ts`. */
  agents: { slug: string; title: string; agent?: string; agentTitle?: string; hasPhoto: boolean }[];
  /** One entry per AGENT with a run in flight (an @mention, "run now", another tab),
   *  keyed by slug; `{}` when nothing runs. Rides on the feed so the channel shows who
   *  is busy with no poll of its own. Different agents run side by side; only the
   *  named agent's own slot refuses a new message. */
  runSlots: Record<string, { runId: string | null; startedAt: number }>;
  /** Every agent doing something right now, read from its run lock, so a scheduled
   *  run or a reply turn is as visible as one this window started. Absent on an
   *  older server. */
  working?: Record<string, AgentActivity>;
}

/** What one agent is doing right now. Mirrors `AgentActivity` in
 *  `src/server/automation-job.ts`. */
export interface AgentActivity {
  /** When the oldest turn in flight began, epoch ms. */
  since: number;
  /** The run whose thread that turn writes into, when the server knows it. */
  runId: string | null;
  /** Replies waiting behind a turn of their own conversation, oldest first. */
  queued: { entryId: string; runId: string }[];
  /** Every turn in flight, oldest first: an agent works on several things at once. */
  runs?: { runId: string | null; since: number }[];
  /** How many: what a row says. */
  count?: number;
}

/** One row of a posted summary — a figure that moved, not prose. Mirrors
 *  `ThreadSummaryRow` in `src/lib/automations/types.ts`. */
export interface ThreadSummaryRow {
  key: string;
  value: string;
}

export interface ThreadEntry {
  id: string;
  runId: string;
  kind: 'system' | 'agent' | 'user';
  event?: 'started' | 'ok' | 'unclear' | 'failed' | 'timeout' | 'asked' | 'replied' | 'skipped' | 'routine';
  at: string;
  text: string;
  /** An older version cut the text when it saved it: the rest is gone. */
  cut?: true;
  files?: string[];
  /** Figures posted with `--kv`. Absent, never empty. */
  summary?: ThreadSummaryRow[];
  via: 'runner' | 'cli' | 'dashboard' | 'chat' | 'assistant' | 'super' | 'app';
  /** `via: 'app'`: the app the words came from. Never shown as "You". */
  app?: string;
}

/**
 * The whole channel. Polled, because a badge that only moves on navigation is
 * a badge nobody trusts — an agent fires while you are looking at the page and
 * the message has to arrive on its own.
 *
 * Reading NEVER consumes unread server-side; the watermark moves only through
 * `useMarkThreadRead`, once a message has actually been on screen.
 */
export function useAgentFeed(
  /** True while a run this window started is still in flight. Fifteen seconds
   *  is the right cadence for catching up on work that happened while you were
   *  away; it is the wrong one for watching an agent you just called by hand,
   *  where the whole exchange can be over before the first poll lands. */
  live = false,
) {
  const api = useApi();
  return useQuery({
    queryKey: ['automations-feed'],
    queryFn: () => api.get<AgentFeed>('/automations/threads'),
    // Not served on the phone (phoneSurface.ts): no poll there at all.
    enabled: phoneAllows('GET', '/api/automations/threads'),
    // Fast while a run is in flight — one this window started, or one the feed
    // itself reports holding a slot — so its answer lands as it is written.
    // Otherwise the change hub refreshes it when the channel's files move (C4).
    refetchInterval: (query) => (
      live
      || Object.keys(query.state.data?.runSlots ?? {}).length > 0
      || Object.keys(query.state.data?.working ?? {}).length > 0
        ? pollMs(2_000) : false
    ),
    retry: 0,
  });
}

/**
 * The rail's badge: the channel's unread count and whether an agent works, without the feed's
 * messages (plan yeniden-indirme-kok C5). Fast while one works, else refreshed by the change hub.
 */
export function useAgentUnread() {
  const api = useApi();
  return useQuery({
    queryKey: ['automations', 'threads-unread'],
    queryFn: () => api.get<{ unread: number; working: boolean }>('/automations/threads/unread'),
    enabled: phoneAllows('GET', '/api/automations/threads/unread'),
    refetchInterval: (query) => (query.state.data?.working ? pollMs(2_000) : false),
    retry: 0,
  });
}

/** One run's thread, for the panel. Polled only while open. */
/** A run's whole published document — the detail behind the feed's one line.
 *  Served with the thread (never with the feed poll). */
export interface RunAnswer {
  path: string;
  text: string;
  truncated: boolean;
}

export function useAgentThread(slug: string | null, runId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['automations', slug, 'thread', runId],
    queryFn: () =>
      api.get<{
        slug: string;
        title: string;
        entries: ThreadEntry[];
        answer?: RunAnswer | null;
        /** The entry the panel draws as the root, so it is not listed again. */
        rootId?: string | null;
        /** The feed row's own count, from the same server function. */
        replyCount?: number;
        lastReplyAt?: string | null;
        /** What the agent is doing right now; null when it is idle. */
        working?: AgentActivity | null;
      }>(
        `/automations/${slug}/thread?run=${encodeURIComponent(runId ?? '')}`,
      ),
    enabled: !!slug && !!runId,
    // Fast while the agent works, so its posts and the end of the turn land as they happen;
    // otherwise the change hub refreshes it when the project's automations move (C4).
    refetchInterval: (query) => (query.state.data?.working ? pollMs(2_000) : false),
    retry: 0,
  });
}

/**
 * Advance this machine's read mark. MONOTONIC server-side, so firing this for
 * a message the user scrolled past on the way to an older one cannot rewind
 * anything.
 *
 * Deliberately does NOT invalidate the feed on success: re-fetching would
 * re-render the list under the reader's eyes the moment a message is marked
 * read, and the New divider would jump. The next poll picks it up.
 */
export function useMarkThreadRead() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (v: { slug: string; upToId: string }) =>
      api.post<{ unread: { count: number } }>('/automations/threads/read', v),
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ['automations', v.slug, 'thread'] });
    },
  });
}

/**
 * THE COMPOSER — call one agent by name with a message.
 *
 * Invalidates the feed on success, unlike `useMarkThreadRead` right above:
 * there the re-render would yank the list under someone reading, here it is
 * the entire point. The server writes the ask synchronously before it starts
 * the run, so the refetch this triggers already contains the message —
 * nothing optimistic, and nothing to reconcile if the run then refuses.
 */
export function useSayInChannel() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    // `board`: the whiteboard the message was sent from (an agent card), so the
    // turn is shown that board. Omitted everywhere else.
    // `model`/`effort`: a temporary pick for THIS turn only (AI Team), checked server-side
    // against the model list and never written to the agent.
    mutationFn: (v: { slug: string; text: string; board?: string; model?: string; effort?: string }) =>
      api.post<{
        /** `kind` says which of the two things the mention STARTED: a `run` is a
         *  fresh fire of a call-mode agent, a `reply` is a resume of a scheduled
         *  agent's latest session. Both land in the same channel; only the
         *  second has a turn to poll. */
        job: { id: string; slug?: string; status: string; kind: 'run' | 'reply' };
        started: boolean;
        runId: string;
        slug: string;
        mode: 'sched' | 'call';
        /** The agent was working: the message went into the thread of the run in
         *  flight and waits for that turn to end. */
        queued?: boolean;
      }>('/automations/threads/say', v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['automations-feed'] });
      queryClient.invalidateQueries({ queryKey: ['automations-run-job'] });
    },
  });
}

// ─── Replying in a run's thread ─────────────────────────────────────────────

/** One reply turn, as `GET /api/automations/reply-job/:id` reports it. Mirrors
 *  `ReplyJobState` in `src/server/automation-job.ts`. */
export interface ReplyJobState {
  id: string;
  slug: string;
  runId: string;
  entryId: string;
  status: 'running' | 'ok' | 'refused' | 'failed';
  /** While running: queued behind the turn ahead of it, or being read. */
  phase?: 'waiting' | 'delivering';
  /** The server's own sentence on a non-ok settle — never a generic "failed". */
  reason: string | null;
  startedAt: string;
  finishedAt: string | null;
}

/** How this machine's reply turn ended, for the composer's one-line note.
 *  `unknown` is the SERVER-RESTART case and is terminal: the job is gone, so
 *  nothing will ever report its outcome to this client. */
export interface ReplyDelivery {
  status: 'running' | 'ok' | 'refused' | 'failed' | 'unknown';
  /** The server's sentence, or null for `ok`/`running`. `unknown` carries none
   *  — the copy for it is `t('agents.thread.unknown')`, rendered by the view so
   *  the Turkish survives (this module holds no user-facing prose). */
  reason: string | null;
}

/** Cache key the poller writes its terminal state into. Read it with
 *  {@link useReplyDelivery} — see that hook for why this is a cache entry and
 *  not a field on the mutation. */
function replyDeliveryKey(slug: string, runId: string): readonly unknown[] {
  return ['automations', slug, 'reply-delivery', runId];
}

/** How often the client asks the server whether a reply turn has settled. */
const REPLY_POLL_MS = 2_000;

/**
 * Consecutive failed polls before the client stops asking.
 *
 * A 404 is terminal on its own (the job is gone), but every OTHER failure — the server down,
 * the socket refused, a proxy hiccup — used to retry every 2s for as long as the tab lived,
 * with nothing to stop it. Five is enough to ride out a restart or a blip and small enough
 * that a genuinely unreachable server costs ten seconds rather than the session. A SUCCESSFUL
 * poll resets it, so a long turn punctuated by the odd failure still runs to its real end.
 */
const REPLY_POLL_MAX_ERRORS = 5;

/**
 * THE REPLY. Post into one run's thread and follow the turn it starts.
 *
 * The mutation itself resolves the moment the server has written the `user`
 * entry and started the job (202) — the turn that answers it can take as long
 * as the automation's timeout, so the reply is a JOB and this polls it.
 *
 * WHY THE OUTCOME LANDS IN THE QUERY CACHE rather than on this mutation: the
 * mutation settles at 202, long before the turn does, so its own `data` can
 * never describe the outcome. The poll writes into
 * `['automations', slug, 'reply-delivery', runId]`, which {@link useReplyDelivery}
 * reads — that keeps the signature frozen for the surfaces coded against it
 * while giving the composer somewhere honest to read the result from.
 *
 * A 404 IS TERMINAL, NOT A RETRY. It means the server restarted while the turn
 * was running, so nothing on this machine will ever report the outcome: the
 * poller stops, the delivery reads `unknown`, and the thread is closed later by
 * the server's own reconciliation. Deliberately no re-send — a re-send would
 * deliver the same instruction twice.
 */
export function useReplyToAgentThread() {
  const queryClient = useQueryClient();
  const api = useApi();
  /**
   * The poll chain's own lifetime. `setTimeout` outlives the component that armed it, so
   * without these a user who navigates away mid-turn leaves a request loop running against a
   * cache nothing reads — and on a failing server, running for as long as the tab is open.
   * The timer handle is tracked so the cleanup can cancel the one that is pending, and the
   * flag stops the in-flight request from arming the next one after unmount.
   */
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  return useMutation<
    { entry: ThreadEntry; job: { id: string; status: string } },
    Error,
    { slug: string; runId: string; text: string; board?: string }
  >({
    mutationFn: ({ slug, runId, text, board }) =>
      api.post<{ entry: ThreadEntry; job: { id: string; status: string } }>(
        `/automations/${slug}/thread/reply`,
        // `board` only when sent from a board's agent card; absent, the body is unchanged.
        board ? { text, runId, board } : { text, runId },
      ),
    onSuccess: (data, { slug, runId }) => {
      // The `user` entry is already on disk, so the thread can show it now.
      queryClient.invalidateQueries({ queryKey: ['automations', slug, 'thread'] });
      queryClient.setQueryData<ReplyDelivery>(replyDeliveryKey(slug, runId), {
        status: 'running',
        reason: null,
      });

      const settle = (delivery: ReplyDelivery) => {
        queryClient.setQueryData<ReplyDelivery>(replyDeliveryKey(slug, runId), delivery);
        queryClient.invalidateQueries({ queryKey: ['automations', slug, 'thread'] });
        queryClient.invalidateQueries({ queryKey: ['automations-feed'] });
      };

      /** Arm the next tick, unless this hook's component has gone. */
      const again = (poll: () => void) => {
        if (!alive.current) return;
        timer.current = setTimeout(poll, REPLY_POLL_MS);
      };

      /** Consecutive failures. Reset by any answered poll — see the constant. */
      let errors = 0;

      const poll = async (): Promise<void> => {
        // The timer fired, so nothing is pending until the next `again`.
        timer.current = null;
        if (!alive.current) return;
        try {
          const { job } = await api.get<{ job: ReplyJobState }>(`/automations/reply-job/${data.job.id}`);
          errors = 0;
          if (job.status === 'running') {
            again(() => { void poll(); });
            return;
          }
          settle({ status: job.status, reason: job.reason });
        } catch (err) {
          // 404 — the job is gone with the process that owned it. Terminal.
          if ((err as { status?: number }).status === 404) {
            settle({ status: 'unknown', reason: null });
            return;
          }
          // Any OTHER failure is this one request, not the job — so try again
          // rather than declaring an outcome we did not observe. But only up to
          // the budget: past it the server is not answering, and an unbounded
          // retry would keep asking for as long as the tab is open. Settling as
          // `unknown` is the honest report — the turn may well have finished,
          // and this client can no longer find out.
          if (++errors >= REPLY_POLL_MAX_ERRORS) {
            settle({ status: 'unknown', reason: null });
            return;
          }
          again(() => { void poll(); });
        }
      };
      again(() => { void poll(); });
    },
  });
}

/** Read how the reply turn for `runId` ended. Undefined until one is sent. */
export function useReplyDelivery(slug: string | null, runId: string | null) {
  return useQuery<ReplyDelivery>({
    queryKey: replyDeliveryKey(slug ?? '', runId ?? ''),
    // Written by the poller in `useReplyToAgentThread`, never fetched: there is
    // no endpoint for "how did the last reply go", only for one job by id.
    queryFn: () => ({ status: 'running', reason: null }),
    enabled: false,
  });
}

/**
 * This project's `/` menu for a composer with no chat process behind it (the channel and
 * its thread panel). The server's cached list — the same one a new chat is handed at
 * connect — so the channel's menu and the chat's cannot drift apart. It changes only when a
 * chat turn reports a new list, so one read per page visit is plenty.
 */
export function useProjectSlashCommands() {
  const api = useApi();
  return useQuery({
    queryKey: ['agent', 'slash-commands'],
    queryFn: () => api.get<{ commands: string[] }>('/agent/slash-commands'),
    staleTime: 5 * 60_000,
    retry: 0,
  });
}
