import type { OwnerInboxRow } from './useAgents';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useApi, useVaultId } from '../context/VaultContext';
import type { ApiClient } from '../api/client';
import { pollMs } from '../lib/windowActivity';
import { buildStatusModel, DEFAULT_STATUSES, type StatusDef, type StatusModel } from '../lib/statusModel';

export type { StatusDef, StatusKind, StatusModel } from '../lib/statusModel';

export interface RiceFields {
  reach: number | null;
  impact: number | null;
  confidence: number | null;
  effort: number | null;
  score: number | null;
}

export type RiceInput = Partial<Omit<RiceFields, 'score'>>;

export interface Task {
  slug: string;
  id: string;
  name: string;
  description: string;
  priority: 'critical' | 'high' | 'medium' | 'low';
  urgency: 'critical' | 'high' | 'medium' | 'low';
  /** A status key of the project's status set (the shipped four + any declared in overrides/task.md). */
  status: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  parent_task: string | null;
  related_feature: string | null;
  /** Roadmap objectives this task serves (many-to-many, local-only — never synced). */
  objectives?: string[];
  version: string | null;
  start_date?: string | null;
  due_date?: string | null;
  assignee?: string | null;
  /** The AGENT this task is assigned to (its slug), never a person. Local-only: it never
   *  reaches ClickUp/GitHub or the members list. Absent when none. */
  agent?: string | null;
  custom_fields?: Record<string, string | number | null>;
  rice: RiceFields | null;
  /** The agent's RICE/link proposal (local-only); absent when none. Accept/dismiss: useObjectives.ts. */
  priority_suggestion?: {
    reach?: number; impact?: number; confidence?: number; effort?: number;
    objective?: string; no_objective?: boolean; why?: string;
    at: string; dismissed_at: string | null; accepted_at: string | null;
  };
  why: string;
  user_stories: string;
  acceptance_criteria: string;
  constraints: string;
  technical_details: string;
  notes: string;
  changelog: string;
  sections: string[];
  body: string;
  /** The board card's clip: top-level entries in `state/assets/<slug>/` and the first image. List only. */
  attachments?: { count: number; cover: string | null };
  /** Who opened the task (server: lib/filing-basis.ts). Null on tasks older than the field. */
  filed_by?: FiledBy | null;
  /** Why it was opened. Null when nothing was recorded (the owner's own tasks, older tasks). */
  filing_basis?: FilingBasis | null;
  /** The owner kept this agent-opened task ("Approve"), and when. Absent until approved. */
  filing_approved?: { at: string } | null;
  /** The owner's objection to this task and the rule sleep learned from it (newest), or null. */
  objection?: TaskObjection | null;
  /** Its agent job (AI Team v2): state, step, round, reviewer… Null when no agent was ever given
   *  it. The single-task read adds the deliveries and this machine's rows about it. */
  agent_job?: AgentJob | AgentJobDetail | null;
  /** Who moved its status, newest first. Single-task read only. */
  status_history?: StatusHistoryRow[];
  /** The remote a delete reaches: null on the local backend; `linked` = this task is on it. Single-task read only. */
  remote?: { backend: string; linked: boolean } | null;
}

/** Mirrors `AgentTaskState` (`src/lib/agents/task-jobs.ts`). */
export type AgentTaskState =
  | 'scheduled' | 'queued' | 'starting' | 'running' | 'waiting_owner'
  | 'blocked' | 'delivered' | 'stopped' | 'stalled' | 'stuck';
export type AgentTaskStep = 'plan' | 'work' | 'review' | 'rework';

/** Mirrors `AgentJob` (`src/lib/agents/task-job-api.ts`). Display only. */
export interface AgentJob {
  state: AgentTaskState | null;
  step: AgentTaskStep | null;
  round: number;
  cap: number;
  reviewer: string | null;
  workspace: 'code' | 'doc' | null;
  repo: string | null;
  startAt: string | null;
  queuedAt: string | null;
  reviewPassed: boolean;
  claimedMachine: string | null;
  reason: string | null;
}

export interface AgentJobDelivery {
  round: number;
  at: string;
  by: string;
  note: string;
  refs: Array<{ kind: 'doc' | 'board' | 'file' | 'branch'; path: string }>;
  branch: string | null;
  commits: string[];
}

export type { OwnerInboxRow };

export interface AgentJobDetail extends AgentJob {
  deliveries: AgentJobDelivery[];
  /** The live step's session on this machine: a question it asked is answered from the task. */
  sessionId: string | null;
  rows: OwnerInboxRow[];
}

/** Mirrors `StatusHistoryRow` (`src/lib/task-history.ts`). `by` is `owner`, `agent:<slug>`,
 *  `reviewer:<slug>`, `claude`, `sleep`, or null for an older heading. */
export interface StatusHistoryRow {
  date: string;
  to: string;
  by: string | null;
  reason: string | null;
}

export type FiledBy = 'human' | 'agent' | 'sleep' | 'plan';
export type FilingBasisKind = 'ask' | 'defect' | 'change' | 'bookmark' | 'plan' | 'note';
export interface FilingBasis {
  kind: FilingBasisKind;
  quote: string;
  session?: string;
  /** YYYY-MM-DD */
  at: string;
  verified: boolean;
}

export type ObjectionKind = 'subtask-of' | 'criterion-on' | 'duplicate-of' | 'not-a-task' | 'wrong-project';
/** The kinds that point at another task. */
export const OBJECTION_TARGETED: ReadonlySet<ObjectionKind> = new Set(['subtask-of', 'criterion-on', 'duplicate-of']);
/** Mirrors the server's floor (lib/task-objection.ts MIN_OBJECTION_NOTE_CHARS). */
export const MIN_OBJECTION_NOTE_CHARS = 15;

export interface TaskObjection {
  id: string;
  as: ObjectionKind;
  target: string | null;
  targetName: string | null;
  note: string;
  /** ISO timestamp the objection was made. */
  at: string;
  /** Not finished: the page offers "Finish" (the same request again). */
  pending: boolean;
  error: string | null;
  applied: { action: string; at: string } | null;
  /** The rule sleep learned from it, or null (not yet, or deleted by hand). */
  rule: { id: string; title: string; dont: string; do: string } | null;
}

/** Job states that move without the owner (mirrors `LIVE_STATES`, lib/taskAgentJob.ts). */
const LIVE_JOB_STATES: ReadonlySet<string> = new Set(['scheduled', 'queued', 'starting', 'running']);

interface TaskResponse {
  task: Task;
}

interface CreateTaskInput {
  name: string;
  description: string;
  priority: string;
  urgency?: string;
  tags?: string[];
  why?: string;
  version?: string;
  custom_fields?: Record<string, string | number | null>;
  /** Create it as a subtask of this task (inherits version + feature; `why` may be omitted). */
  parent_task?: string | null;
}

export interface UpdateTaskInput {
  slug: string;
  updates: Partial<Pick<Task, 'status' | 'priority' | 'urgency' | 'description' | 'tags' | 'name' | 'related_feature' | 'version' | 'due_date' | 'start_date' | 'assignee' | 'agent' | 'objectives' | 'body' | 'parent_task'>> & {
    rice?: RiceInput | null;
    custom_fields?: Record<string, string | number | null>;
  };
}

/** A project-declared custom field (from _dream_context/overrides/task.md). */
export interface CustomFieldDef {
  name: string;
  key: string;
  type: 'text' | 'number' | 'select' | 'date';
  /** Whether the agent must set this field on every task. */
  required?: boolean;
  options?: string[];
  sync: Array<'clickup' | 'github'>;
  /** System prompt telling the agent how to determine this field's value. */
  prompt?: string;
  /** Whether Claude asks the user for this value instead of inferring it. */
  ask?: boolean;
}

export interface AddCustomFieldInput {
  name: string;
  key?: string;
  type: 'text' | 'number' | 'select' | 'date';
  required?: boolean;
  options?: string[];
  sync?: Array<'clickup' | 'github'>;
  prompt?: string;
  ask?: boolean;
}

interface InsertTaskSectionInput {
  slug: string;
  section: string;
  content: string;
}

/**
 * One task as the LIGHT list carries it (`GET /api/tasks?view=summary`, server
 * lib/task-list-summary.ts): every frontmatter field and the agent job, `why` capped, and
 * `acceptance_criteria` cut to its checkbox lines (and the fence/comment lines around them), the
 * objection and the card's clip. No other section, no body: a task's own page reads those (`useTask`).
 */
export type TaskListItem = Omit<Task,
  'user_stories' | 'constraints' | 'technical_details' | 'notes' | 'changelog' | 'sections' | 'body'>;

/** The light list's query key: under `['tasks']`, so every task write that refreshes the list
 *  refreshes this too; an object, so no task slug can name it. */
export const TASK_LIST_KEY = ['tasks', { view: 'summary' }] as const;

/**
 * The light task list, for every surface that shows a task as a name, a status and a progress
 * bar (the Super screen, a member's task list, board widgets, link pickers). Task: opening a
 * project is slow: the full list was the whole text of every task (19.9 MB for 867 tasks),
 * refetched every 15 s while an agent worked. Polls every 15 s while a job is live.
 */
const taskListFn = (api: ApiClient) => () => api.get<{ tasks: TaskListItem[] }>('/tasks?view=summary');
const TASK_MEMBERS_KEY = ['task-members'] as const;
const taskMembersFn = (api: ApiClient) => () => api.get<{ members: RemoteMember[] }>('/tasks/members');

/**
 * Load the task board's data into the cache without drawing it: the board under the window's
 * first Chat loads while idle, so the first switch to it does not wait (useCoveredPageHold).
 */
export function prefetchTaskBoard(queryClient: QueryClient, api: ApiClient): void {
  void queryClient.prefetchQuery({ queryKey: TASK_LIST_KEY, queryFn: taskListFn(api) });
  void queryClient.prefetchQuery({ queryKey: TASK_MEMBERS_KEY, queryFn: taskMembersFn(api), staleTime: 5 * 60 * 1000 });
}

export function useTaskList() {
  const api = useApi();
  return useQuery({
    queryKey: TASK_LIST_KEY,
    queryFn: taskListFn(api),
    select: (data) => data.tasks,
    refetchInterval: (q) => ((q.state.data?.tasks ?? []).some((t) => LIVE_JOB_STATES.has(t.agent_job?.state ?? '')) ? pollMs(15_000) : false),
  });
}

export function useTask(slug: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['tasks', slug],
    queryFn: () => api.get<TaskResponse>(`/tasks/${slug}`),
    select: (data) => data.task,
    enabled: !!slug,
    // While its agent job moves on its own (scheduled, queued, running), the drawer follows it.
    refetchInterval: (q) => (LIVE_JOB_STATES.has(q.state.data?.task.agent_job?.state ?? '') ? pollMs(10_000) : false),
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => api.ownerPost<TaskResponse>('/tasks', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useUpdateTask() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, updates }: UpdateTaskInput) =>
      api.ownerPatch<TaskResponse>(`/tasks/${slug}`, updates),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', variables.slug] });
      // A task's `objectives` link feeds the roadmap rollup (progress, member tasks,
      // forecast) — refresh it so the roadmap reflects the change immediately.
      if (variables.updates.objectives !== undefined || variables.updates.rice !== undefined) {
        queryClient.invalidateQueries({ queryKey: ['roadmap'] });
      }
      // A `related_feature` change writes through to the target/previous feature's
      // `related_tasks` on disk (server: applyTaskFeatureLink) — data the /knowledge
      // endpoint serves. Invalidate it so any feature view reflects the new
      // membership immediately instead of showing stale links.
      if (variables.updates.related_feature !== undefined) {
        queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      }
      // An agent's usage (the Agents page's "Tasks" list) is derived from `agent:` fields.
      if (variables.updates.agent !== undefined) {
        queryClient.invalidateQueries({ queryKey: ['agents'] });
      }
    },
  });
}

/**
 * Did a status change come back refused because the task still has open sub-tasks? (409
 * `parent_has_open_children`.) The board and the drawer answer it in their own words, from the
 * task list they already hold (lib/taskObjection.ts openChildrenMessage), not the route's English.
 */
export function isOpenChildrenRefusal(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'parent_has_open_children';
}

/**
 * "Object to this task" (`POST /api/tasks/:slug/objection`). The same call finishes an
 * unfinished objection. Rejects with the route's RequestError (its `code` and message); the
 * dialog shows it in place.
 */
export function useObjectToTask() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation<{ outcome: 'applied' | 'already_applied'; task: Task | null }, Error, { slug: string; as: ObjectionKind; target: string | null; note: string }>({
    mutationFn: ({ slug, as, target, note }) =>
      api.post(`/tasks/${encodeURIComponent(slug)}/objection`, { as, target, note }),
    // Settled, not success: a step that failed midway still changed the task (and the ledger).
    onSettled: (_data, _err, { slug, target }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', slug] });
      if (target) queryClient.invalidateQueries({ queryKey: ['tasks', target] });
    },
  });
}

/** "Approve": keep a task an agent (or a sleep, or a plan) opened. The status never changes. */
export function useApproveFiling() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation<{ task: Task; already: boolean }, Error, { slug: string }>({
    mutationFn: ({ slug }) => api.post(`/tasks/${encodeURIComponent(slug)}/filing-approval`, {}),
    onSettled: (_data, _err, { slug }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', slug] });
    },
  });
}

/** Every refusal `POST /api/tasks/:slug/assign-agent` can answer with, by its `error` slug. */
export type AssignAgentRefusal =
  | 'agent_not_approved_to_run'
  | 'agent_disabled'
  | 'agent_busy'
  | 'unknown_task'
  | 'unknown_agent'
  | 'note_too_long'
  | 'missing_agent'
  | 'invalid_note'
  | 'invalid_path'
  | 'invalid_start'
  | 'invalid_workspace'
  | 'no_repo'
  | 'unknown_reviewer'
  | 'reviewer_is_agent'
  | 'not_owner'
  | 'tool_unsupported'
  | 'assign_failed';

const ASSIGN_REFUSALS: ReadonlySet<string> = new Set<AssignAgentRefusal>([
  'agent_not_approved_to_run', 'agent_disabled', 'agent_busy', 'unknown_task', 'unknown_agent',
  'note_too_long', 'missing_agent', 'invalid_note', 'invalid_path', 'invalid_start',
  'invalid_workspace', 'no_repo', 'unknown_reviewer', 'reviewer_is_agent', 'not_owner', 'tool_unsupported', 'assign_failed',
]);

/**
 * A refused assignment, TYPED, so the composer can branch on it rather than toast it. The one
 * that matters most is `agent_not_approved_to_run`: the composer answers it in place with the
 * agent's review and "Approve and assign", which a generic error toast would bury.
 * `code` is `'unknown'` for an answer the route never gives (a proxy page, a network failure).
 */
export class AssignAgentError extends Error {
  constructor(message: string, readonly code: AssignAgentRefusal | 'unknown', readonly status: number) {
    super(message);
    this.name = 'AssignAgentError';
  }
}

/** Turn whatever the request threw into an {@link AssignAgentError}. Pure, for the tests. */
export function toAssignAgentError(err: unknown): AssignAgentError {
  if (err instanceof AssignAgentError) return err;
  const e = err as { message?: unknown; code?: unknown; status?: unknown } | null;
  const message = typeof e?.message === 'string' && e.message ? e.message : 'The task could not be assigned.';
  const status = typeof e?.status === 'number' ? e.status : 0;
  const code = typeof e?.code === 'string' && ASSIGN_REFUSALS.has(e.code) ? e.code as AssignAgentRefusal : 'unknown';
  return new AssignAgentError(message, code, status);
}

/** What a started assignment answers (202). The run itself continues in the background. */
export interface AssignAgentResult {
  jobId: string;
  /** The run's thread id (its fire time, ISO). */
  runId: string;
  /** The task moved to its active status (only ever from an open-kind or missing status). */
  statusMoved: boolean;
  /** Where the job stands now: `starting` (it began), `scheduled` (a later start) or `queued`
   *  (the agent is busy). Absent from an older server. */
  state?: AgentTaskState;
}

/** What the composer sends beyond the agent and the note. */
export interface AssignAgentOptions {
  /** An absolute instant (ISO); absent = now. */
  startAt?: string;
  workspace?: 'code' | 'doc';
  repo?: string;
  /** An agent of the caller's that reviews the delivery; absent = the owner reviews. */
  reviewer?: string;
}

/**
 * "Assign to agent": set `agent:`, log it on the task, and start the agent's run on it. Refusals
 * reject with an {@link AssignAgentError}; nothing here shows a toast.
 */
export function useAssignTaskToAgent() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation<AssignAgentResult, AssignAgentError, { slug: string; agent: string; note?: string } & AssignAgentOptions>({
    mutationFn: async ({ slug, agent, note, ...opts }) => {
      const body: Record<string, string> = { agent };
      if (note && note.trim()) body.note = note;
      for (const k of ['startAt', 'workspace', 'repo', 'reviewer'] as const) if (opts[k]) body[k] = opts[k] as string;
      try {
        return await api.post<AssignAgentResult>(`/tasks/${encodeURIComponent(slug)}/assign-agent`, body);
      } catch (err) {
        throw toAssignAgentError(err);
      }
    },
    onSuccess: (_data, { slug }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', slug] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['automations-run-job'] });
      queryClient.invalidateQueries({ queryKey: ['automations-feed'] });
    },
  });
}

/** A task job action the drawer sends (`POST /api/tasks/:slug/agent-action`). */
export type TaskAgentAction =
  | 'start-now' | 'reschedule' | 'stop' | 'let-finish' | 'continue' | 'take-over' | 'approve-plan'
  | 'change-plan' | 'one-more-round' | 'cancel' | 'send-back' | 'complete';

/** Answer a task's agent job from the drawer: the same actions as its owner-inbox rows. */
export function useTaskAgentAction() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation<{ ok: true }, Error, { slug: string; action: TaskAgentAction; text?: string }>({
    mutationFn: ({ slug, action, text }) =>
      api.post<{ ok: true }>(`/tasks/${encodeURIComponent(slug)}/agent-action`, text ? { action, text } : { action }),
    onSettled: (_d, _e, { slug }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', slug] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

/** One entry of a task's attachment folder (`GET /api/tasks/:slug/assets`). */
export type TaskAssetKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';
export type TaskAssetEntry =
  | { name: string; path: string; kind: TaskAssetKind; size: number }
  | { name: string; path: string; kind: 'folder'; count: number };
export interface TaskAssetListing { entries: TaskAssetEntry[]; total: number; truncated: boolean }

export function useTaskAssets(slug: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['task-assets', slug],
    queryFn: () => api.get<TaskAssetListing>(`/tasks/${encodeURIComponent(slug)}/assets`),
    enabled: !!slug,
  });
}

/** What an upload is doing right now, for the progress tile. */
export interface TaskAssetUploadProgress { name: string; loaded: number; total: number }

/**
 * Upload one file to a task's attachments: the raw bytes as the body, the name in `?name=`.
 * XHR rather than fetch for upload progress. The vault rides in the `X-Dreamcontext-Vault`
 * HEADER, never `?vault=` (the server reads the query only on GET). Rejects with the route's
 * message (413 too large, 429 busy, 403 cross-site).
 */
export function useUploadTaskAsset(slug: string, onProgress?: (p: TaskAssetUploadProgress) => void) {
  const queryClient = useQueryClient();
  const { vault } = useVaultId();
  // The target task rides in the VARIABLES, fixed when the upload starts: a batch keeps going to
  // the task it was dropped on even if the drawer moves to another task meanwhile.
  return useMutation<{ name: string; size: number }, Error, { file: Blob; name: string; target?: string }>({
    mutationFn: ({ file, name, target = slug }) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/tasks/${encodeURIComponent(target)}/assets?name=${encodeURIComponent(name)}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      if (vault) xhr.setRequestHeader('X-Dreamcontext-Vault', vault);
      xhr.upload.onprogress = (e) => onProgress?.({ name, loaded: e.loaded, total: e.lengthComputable ? e.total : file.size });
      xhr.onload = () => {
        let body: { name?: string; size?: number; message?: string } = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* not json */ }
        if (xhr.status >= 200 && xhr.status < 300 && body.name) resolve({ name: body.name, size: body.size ?? file.size });
        else reject(new Error(body.message || `Upload failed (${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error('Upload failed: the connection dropped.'));
      xhr.send(file);
    }),
    onSettled: (_d, _e, vars) => {
      queryClient.invalidateQueries({ queryKey: ['task-assets', vars.target ?? slug] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    // A parent goes with its subtasks: `children` is the list the owner was SHOWN, and the server
    // deletes exactly that set or answers 409 with the live one. `reason` lands on every tombstone.
    mutationFn: ({ slug, reason, children }: { slug: string; reason?: string; children: string[] }) =>
      api.del<{ success: boolean; deleted: string[]; remote: string | null }>(`/tasks/${encodeURIComponent(slug)}`, { children, ...(reason ? { reason } : {}) }),
    // On a failure too: a partial delete removed some subtasks, and a 409 means the list moved.
    onSettled: (data) => {
      // The deleted tasks' own reads are dropped, never refetched: the open drawer and dialog are
      // still mounted at this point and would ask for a task that is gone (a 404).
      const gone = new Set(data?.deleted ?? []);
      queryClient.removeQueries({ queryKey: ['tasks'], predicate: (q) => q.queryKey.length === 2 && gone.has(String(q.queryKey[1])) });
      queryClient.invalidateQueries({ queryKey: ['tasks'], predicate: (q) => !(q.queryKey.length === 2 && gone.has(String(q.queryKey[1]))) });
      // A deleted task drops out of any objective's rollup — refresh the roadmap.
      queryClient.invalidateQueries({ queryKey: ['roadmap'] });
    },
  });
}

export interface RemoteMember {
  slug: string;
  id: string;
  name: string;
  email?: string;
}

export function useTaskMembers() {
  const api = useApi();
  return useQuery({
    queryKey: TASK_MEMBERS_KEY,
    queryFn: taskMembersFn(api),
    select: (d) => d.members,
    staleTime: 5 * 60 * 1000,
  });
}

export interface SyncStatus {
  backend: string;
  pendingPush: number;
  queuedOps: number;
  conflicts: number;
  watermark: number | null;
}

export function useSyncStatus() {
  const api = useApi();
  return useQuery({
    queryKey: ['tasks-sync-status'],
    queryFn: () => api.get<{ status: SyncStatus }>('/tasks/sync-status'),
    select: (d) => d.status,
    // No timer: the ledger, queue, conflicts and config it reads are `tasks`/`vault` files, so the
    // change hub re-reads it when one moves (W2 C12; the former 30 s only while the hub fails).
  });
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  created: number;
  deleted: number;
  mirrorDeleted: number;
  commentsAdded: number;
  conflicts: Array<{ slug: string; reason: string }>;
  errors: string[];
}

/**
 * Background sync job — the server-owned counterpart of useSyncTasks. A bulk
 * first sync (or a hard refresh) runs for minutes; the job lives in the server
 * process, so it keeps running when the user navigates away, and this poll
 * re-adopts it (with live progress) whenever the Tasks page is back.
 */
export interface SyncJob {
  id: string;
  kind: 'sync' | 'hard-refresh';
  status: 'running' | 'success' | 'error';
  phase: 'push' | 'pull' | null;
  current: number;
  total: number;
  bootstrap: boolean;
  attempt: number;
  startedAt: number;
  finishedAt: number | null;
  report: SyncReport | null;
  error: string | null;
  backupDir: string | null;
}

export function useSyncJob() {
  const api = useApi();
  return useQuery({
    queryKey: ['tasks-sync-job'],
    queryFn: () => api.get<{ job: SyncJob | null }>('/tasks/sync-jobs/current'),
    select: (d) => d.job,
    // Poll fast while a job runs so the progress bar is live; idle otherwise.
    refetchInterval: (query) => (query.state.data?.job?.status === 'running' ? pollMs(800) : false),
    refetchOnWindowFocus: true,
  });
}

export function useStartSyncJob() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (vars?: { hard?: boolean }) =>
      api.post<{ job: SyncJob; started: boolean }>('/tasks/sync-jobs', { direction: 'both', hard: !!vars?.hard }),
    onSuccess: (d) => {
      // Seed the poll cache so the bar appears immediately (no 800ms gap).
      queryClient.setQueryData(['tasks-sync-job'], { job: d.job });
      queryClient.invalidateQueries({ queryKey: ['tasks-sync-job'] });
    },
  });
}

export interface TaskOverridesResponse {
  present: boolean;
  customFields: CustomFieldDef[];
  /** The EFFECTIVE status set (shipped four + declared), sorted by order. */
  statuses: StatusDef[];
  /** The locked keys (cannot be removed or re-kinded). */
  shippedStatusKeys: string[];
  warnings: string[];
}

function useTaskOverridesQuery() {
  const api = useApi();
  return useQuery({
    queryKey: ['task-overrides'],
    queryFn: () => api.get<TaskOverridesResponse>('/task-overrides'),
    staleTime: 10 * 60 * 1000,
  });
}

/** The active task custom-field schema (from overrides/task.md). Empty when none. */
export function useTaskOverrides() {
  const q = useTaskOverridesQuery();
  return { ...q, data: q.data?.customFields ?? [] };
}

/**
 * The project's status model — column order, per-status label/colour and the
 * kind predicates (`isTerminal` & co). The shipped four until the override
 * query lands; every task view reads it instead of a hardcoded status list.
 */
export function useStatusModel(): StatusModel {
  const q = useTaskOverridesQuery();
  const statuses = q.data?.statuses;
  return useMemo(() => buildStatusModel(statuses && statuses.length > 0 ? statuses : DEFAULT_STATUSES), [statuses]);
}

export interface TaskOverrideDoc extends TaskOverridesResponse {
  raw: string;
}

export interface AddStatusInput {
  name: string;
  key?: string;
  kind?: 'open' | 'active' | 'review' | 'done' | 'cancelled';
  /** Which shipped status it lives under (the remote carrier). */
  parent?: string;
  order?: number;
  color?: string;
  /** Remote-backend (ClickUp) status-name aliases. */
  remoteAliases?: string[];
}

/** The RAW override markdown (for the Settings editor). */
export function useTaskOverrideDoc() {
  const api = useApi();
  return useQuery({
    queryKey: ['task-override-doc'],
    queryFn: () => api.get<TaskOverrideDoc>('/task-overrides/doc'),
  });
}

function invalidateOverrides(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ['task-overrides'] });
  queryClient.invalidateQueries({ queryKey: ['task-override-doc'] });
  queryClient.invalidateQueries({ queryKey: ['tasks'] });
}

/** Save the RAW override markdown. */
export function useSaveTaskOverrideDoc() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (raw: string) =>
      api.put<{ present: boolean; customFields: CustomFieldDef[]; warnings: string[] }>('/task-overrides/doc', { raw }),
    onSuccess: () => invalidateOverrides(queryClient),
  });
}

/** Add or replace one custom-field definition (project-wide schema). */
export function useAddCustomFieldDef() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (input: AddCustomFieldInput) =>
      api.post<{ customFields: CustomFieldDef[]; warnings: string[] }>('/task-overrides/fields', input),
    onSuccess: () => invalidateOverrides(queryClient),
  });
}

/** Remove a custom-field definition by id/key. */
export function useRemoveCustomFieldDef() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (key: string) =>
      api.del<{ customFields: CustomFieldDef[] }>(`/task-overrides/fields/${encodeURIComponent(key)}`),
    onSuccess: () => invalidateOverrides(queryClient),
  });
}

/** Add or replace one status definition (project-wide, written to overrides/task.md). */
export function useAddStatusDef() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (input: AddStatusInput) =>
      api.post<TaskOverridesResponse>('/task-overrides/statuses', input),
    onSuccess: () => invalidateOverrides(queryClient),
  });
}

/** Remove a declared status by key. The server answers 409 while tasks still carry it. */
export function useRemoveStatusDef() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (key: string) =>
      api.del<TaskOverridesResponse>(`/task-overrides/statuses/${encodeURIComponent(key)}`),
    onSuccess: () => invalidateOverrides(queryClient),
  });
}

/**
 * Feature PRDs for the related-feature picker, sourced from the knowledge index
 * (PRDs live at knowledge/features/**). `related_feature` stores the feature's
 * CANONICAL slug relative to the features dir — nested features keep their
 * folder prefix (`lina/checkout`), flat ones are the basename — matching what
 * the link engine (src/lib/feature-links.ts) writes and validates. Only the
 * `features/` root prefix is stripped. (ClickUp carries it as short text, so a
 * folder-qualified slug round-trips unchanged.)
 */
export function useFeatureOptions() {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge'],
    queryFn: () => api.get<{ entries: Array<{ slug: string; name?: string; type?: string }> }>('/knowledge'),
    select: (d) =>
      (d.entries ?? [])
        .filter((e) => e.slug.startsWith('features/'))
        .map((e) => {
          const slug = e.slug.slice('features/'.length);
          const base = e.slug.split('/').pop() ?? e.slug;
          return { slug, name: e.name === e.slug ? base : e.name };
        }),
    staleTime: 60_000,
  });
}

export function useAddTaskChangelog() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, content }: { slug: string; content: string }) =>
      api.post<{ success: boolean }>(`/tasks/${slug}/changelog`, { content }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

export function useInsertTaskSection() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, section, content }: InsertTaskSectionInput) =>
      api.post<{ success: boolean }>(`/tasks/${slug}/insert`, { section, content }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}
