import type { FiledBy, FilingBasis } from '../filing-basis.js';
import type { RiceFields } from '../rice.js';
import type { ObjectiveLiveness, PrioritySuggestion, RiceKey, RicePart, SuggestionInput } from '../priority-suggestion.js';
import type { TaskFilter, TaskRecord } from '../task-query.js';

/**
 * Pluggable task backend — issue #11.
 *
 * Callers (CLI verbs in src/cli/commands/tasks.ts, server routes in
 * src/server/routes/tasks.ts, post-sleep flows) never touch the filesystem or
 * HTTP for task data directly; they resolve a backend via `getTaskBackend()`
 * and speak this interface. `local` is the current file implementation;
 * Remote backends speak REST via the generic ApiAdapter. Nothing
 * provider-specific may appear in this file — that is the boundary test for
 * adding more backends later.
 */

/** Task frontmatter fields (raw YAML values as stored in state/*.md). */
export interface TaskFrontmatter {
  id: string;
  name: string;
  description: string;
  priority: string;
  urgency: string;
  status: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  parent_task: string | null;
  related_feature: string | null;
  version: string | null;
  rice: RiceFields | null;
  /** Optional planned START of the task's date range (YYYY-MM-DD). */
  start_date?: string | null;
  /** Optional due/END date (YYYY-MM-DD). Absent on tasks that never set one. */
  due_date?: string | null;
  /**
   * Objective slugs this task serves (many-to-many; see src/lib/objectives-store.ts).
   * LOCAL-ONLY: deliberately NOT mapped by any remote sync backend — a string[]
   * would be mangled into a single remote label. It survives sync round-trips
   * untouched because updateFields merges frontmatter.
   */
  objectives?: string[] | null;
  /** Remote identity — present only for synced tasks on a remote backend. */
  assignee?: string | null;
  /**
   * The AGENT this task is assigned to (`agents/<slug>.md`), never a person:
   * people are `person:<slug>` tags and the `assignee` above. LOCAL-ONLY — it is
   * not in `REMOTE_MAPPED_TASK_FIELDS`, so no backend pushes it and every pull
   * preserves it.
   */
  agent?: string | null;
  created_by?: string | null;
  updated_by?: string | null;
  /**
   * Project provenance (#177) — set ONLY on a synced row that a shared remote
   * container reports as belonging to ANOTHER project (its `dcproject:` stamp
   * names a different project than this one). Absent on native and unstamped
   * rows. Makes a foreign task visibly foreign in the snapshot and `tasks list`.
   */
  source_project?: string | null;
  /**
   * User-defined custom fields (override-declared, see src/lib/overrides.ts).
   * A flat key→value map keyed by the field's snake_case key. Absent on tasks
   * in projects without a `_dream_context/overrides/task.md`.
   */
  custom_fields?: Record<string, string | number | null> | null;
}

/** Lightweight listing row. Identical to the normalized TaskRecord the CLI uses. */
export type TaskSummary = TaskRecord;

/** Full task view (frontmatter + parsed sections + body). */
export interface TaskData {
  slug: string;
  id: string;
  name: string;
  description: string;
  priority: string;
  urgency: string;
  status: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  parent_task: string | null;
  related_feature: string | null;
  version: string | null;
  rice: RiceFields | null;
  /** The agent's RICE/link proposal (local-only). Absent when the task has none. */
  priority_suggestion?: PrioritySuggestion;
  start_date: string | null;
  due_date: string | null;
  /** Objective slugs this task serves (many-to-many, local-only). Empty when none. */
  objectives: string[];
  assignee: string | null;
  /** The agent this task is assigned to, when its frontmatter names a valid
   *  agent slug. Absent otherwise (never a person — see TaskFrontmatter.agent). */
  agent?: string;
  /** User-defined custom-field values (override-declared). Empty when none. */
  custom_fields: Record<string, string | number | null>;
  /** Who opened the task (`human | agent | sleep | plan`), null on tasks older than the field. */
  filed_by: FiledBy | null;
  /** Why it was opened (lib/filing-basis.ts), null when nothing was recorded. */
  filing_basis: FilingBasis | null;
  /** The owner approved this agent-opened task (lib/task-filing-approval.ts). Local-only. Absent
   *  until approved, so a task nobody approved is the exact object it always was. */
  filing_approved?: { at: string };
  why: string;
  user_stories: string;
  acceptance_criteria: string;
  constraints: string;
  technical_details: string;
  notes: string;
  changelog: string;
  sections: string[];
  /** Body with surrounding whitespace trimmed (dashboard display form). */
  body: string;
  /**
   * Body EXACTLY as stored (untrimmed). Needed by callers that diff the body
   * for no-op detection (dashboard PATCH body) — trimming would change which
   * writes are detected as changes.
   */
  rawBody: string;
  /** Raw frontmatter as parsed — change-tracking diffs raw values, not normalized ones. */
  raw: Record<string, unknown>;
}

/** Section keys accepted by insertSection (matches SECTION_MAP in section-insert.ts). */
export type TaskSection =
  | 'why'
  | 'user_stories'
  | 'acceptance_criteria'
  | 'constraints'
  | 'technical_details'
  | 'notes'
  | 'changelog';

export interface CreateTaskInput {
  name: string;
  description?: string;
  priority?: string;
  urgency?: string;
  status?: string;
  tags?: string[];
  why?: string;
  version?: string | null;
  rice?: RiceFields | null;
  start_date?: string | null;
  due_date?: string | null;
  /** Objective slugs this task serves (many-to-many, local-only). */
  objectives?: string[];
  /** Seed user-defined custom-field values at creation (override-declared). */
  custom_fields?: Record<string, string | number | null>;
  /**
   * Local-only frontmatter written INSIDE the create lock, in the same first write as the
   * template: `parent_task`, `filed_by`, `filing_basis`. A second write after the create would
   * leave a window where a reader sees a sub-task with no parent, and would re-serialize the
   * whole YAML. Remote backends call `super.create`, so these land in the file and never reach
   * the remote (local-only.ts).
   */
  local_fields?: Record<string, unknown>;
  /**
   * Which historical template produced the file. The CLI and the dashboard
   * have always written different task skeletons (full template with Workflow
   * mermaid vs. the compact inline one); preserving both byte-exactly is an
   * M1 golden-test requirement, so the variant rides the input.
   */
  variant: 'cli' | 'dashboard';
}

export interface InsertSectionOptions {
  /** 'top' = LIFO (right after header), 'bottom' = before next section. */
  position: 'top' | 'bottom';
  /** Replace template placeholder lines on first real insert (CLI behavior). */
  replacePlaceholders?: boolean;
}

export interface AddChangelogOptions {
  /**
   * When the task has no `## Changelog` section: create it at the end of the
   * card and put the entry under it (CLI behavior) instead of throwing
   * (server-route behavior). Never appends into the last section.
   */
  createIfMissing?: boolean;
}

export interface UpdateFieldsOptions {
  /** Replace the entire markdown body in the same write (dashboard body edit). */
  body?: string;
}

/** How a fuzzy task name resolved against the backend's slugs. */
export type SlugResolution =
  | { kind: 'match'; slug: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' };

export type SyncDirection = 'push' | 'pull' | 'both';

export interface SyncOptions {
  /**
   * Heal pre-existing drift in one pass (#78, #184). The normal delta pull is
   * watermark-gated, so a remote-side change made BELOW the watermark is never
   * re-examined and never reaches the local mirror. With this set, the sync
   * re-fetches every mapped remote task regardless of the delta window and adopts
   * the remote value wherever local hasn't itself diverged. No-op for the local
   * backend; idempotent (a second run heals nothing).
   *
   * Covers assignees (#78) and tags/version (#184) — the latter because a version
   * label added remotely after import lands below the watermark and would
   * otherwise never propagate, silently dropping the task off the sprint board.
   */
  reconcile?: boolean;

  /**
   * Force a refresh of the cached container meta (statuses, members, field defs)
   * instead of honouring the once-per-hour throttle (#184).
   *
   * The caches are invalidated automatically when the sync TARGET moves, but the
   * container can also change under a stable target — someone adds the missing
   * status in the provider's UI — and until the throttle lapses the sync keeps
   * mapping against the set it cached an hour ago. The only workaround used to be
   * hand-editing the sync ledger, a file agents are explicitly told not to touch.
   * No-op for the local backend.
   */
  refreshMeta?: boolean;

  /**
   * Called as the sync processes tasks, so interactive callers can render a
   * progress bar instead of going silent — a bulk first sync of a mature brain
   * runs for many minutes, and silence reads as "sync is broken". Fired once at
   * each phase start (`current: 0`) and once per task processed. Never fired by
   * the local backend.
   */
  onProgress?: (event: SyncProgressEvent) => void;
}

/** One tick of sync progress — see {@link SyncOptions.onProgress}. */
export interface SyncProgressEvent {
  phase: 'push' | 'pull';
  /** Tasks processed so far in this phase (0 on the phase-start event). */
  current: number;
  /** Total tasks this phase will process. */
  total: number;
  /** Slug of the task just processed (absent on the phase-start event and on pull). */
  slug?: string;
  /** True when this push is a bulk first sync (≥ threshold never-synced tasks). */
  bootstrap?: boolean;
}

/**
 * A push with at least this many never-synced tasks is a BULK FIRST SYNC
 * (connecting a backend to an already-mature brain): creates carry their custom
 * fields inline and the pre-existing changelog history stays local instead of
 * flooding the remote as comments.
 */
export const BOOTSTRAP_PUSH_THRESHOLD = 20;

/** A task whose remote assignees differ from its local `person:<slug>` tags (#78). */
export interface AssigneeDrift {
  slug: string;
  /** Local assignee person-slugs (current `person:` tags + legacy field), sorted. */
  local: string[];
  /** Remote assignee person-slugs, sorted — what a `--reconcile` pass would adopt. */
  remote: string[];
}

export interface SyncConflict {
  slug: string;
  /** Where the losing local copy was preserved (state/.conflicts/...). */
  savedTo: string;
  reason: 'missing_base' | 'both_changed' | 'remote_deleted';
}

export interface SyncReport {
  backend: string;
  direction: SyncDirection;
  pushed: number;
  pulled: number;
  created: number;
  /** Remote tasks deleted (propagated local deletions). */
  deleted: number;
  /** Local mirrors removed because the task was deleted on the remote. */
  mirrorDeleted: number;
  /**
   * Local mirrors PRESERVED (not deleted) whose stale mapping was dropped because
   * the sync target changed and their old-container remote id is absent from the
   * NEW container. Without this the deletion sweep read a target switch as a mass
   * remote deletion and nuked every mirror; here the file is kept and re-created
   * in the new container by the same sync's push (migrate semantics). Always 0
   * unless the container switched this sync.
   */
  mirrorRemapped: number;
  commentsAdded: number;
  conflicts: SyncConflict[];
  pendingQueue: number;
  errors: string[];
  /**
   * Slugs whose push FAILED this run (after the adapter exhausted its retries).
   * Distinct from `errors` (free-form, also covers pull/delete/field failures):
   * a non-empty list means the local→remote sync is INCOMPLETE, so callers must
   * surface it loudly rather than report success.
   */
  failedPushes: string[];
  /**
   * Non-fatal data-quality warnings surfaced by a sync (e.g. a `person:<slug>`
   * assignee tag that resolves to no remote member, so it was left unassigned
   * rather than silently falling back to the API-token owner). The task itself
   * still synced — distinct from `errors`/`failedPushes` — but the user must be
   * told, never silently dropped. Callers surface these loudly.
   */
  warnings: string[];
  /** Remote server-time watermark after this sync (epoch ms), if any. */
  watermark: number | null;
  /**
   * Where this pull kept the mirrors it overwrote or removed
   * (`state/.pre-pull-<stamp>/`), or null when it changed nothing. `state/` is
   * gitignored, so a rewritten mirror has no git history to recover from — the
   * path has to reach the user, not just the disk.
   */
  mirrorBackupDir?: string | null;
  /**
   * Tasks whose local assignees were HEALED to the remote set by a `--reconcile`
   * pass (#78). Always 0 unless `SyncOptions.reconcile` was set; a non-zero count
   * means below-watermark assignee drift was found and fixed.
   */
  reconciled: number;
  /** True when nothing had to be done (also the local backend's constant result). */
  noop: boolean;
  /**
   * Set when the sync did not run at all: another sync holds the lock, or the
   * outward-sync gate held it (`held`, a copied brain or sync switched off; `heldReason` says why).
   */
  skipped?: 'locked' | 'held';
  heldReason?: string;
}

export interface TaskBackend {
  /** Backend id ('local' | a remote backend id). */
  readonly name: string;

  list(filter?: TaskFilter): Promise<TaskSummary[]>;
  get(slug: string): Promise<TaskData | null>;
  /** Every task's full view in `list()` order, read without blocking the server. Read-only
   *  values. Optional: a caller without it falls back to `list()` + `get()` per task. */
  readAll?(): Promise<readonly TaskData[]>;
  create(input: CreateTaskInput): Promise<TaskData>;
  updateFields(
    slug: string,
    fields: Partial<TaskFrontmatter> & Record<string, unknown>,
    opts?: UpdateFieldsOptions,
  ): Promise<TaskData>;
  insertSection(
    slug: string,
    sectionName: string,
    content: string,
    opts: InsertSectionOptions,
  ): Promise<void>;
  /** `entry` is the fully formatted changelog block (callers own the label format). */
  addChangelog(slug: string, entry: string, opts?: AddChangelogOptions): Promise<void>;
  /** `by` is the change's author label (`owner`, `agent:<slug>`, …; lib/task-history.ts). */
  complete(slug: string, summary?: string, opts?: { by?: string }): Promise<TaskData>;
  /**
   * Delete a task (remote backends propagate the deletion on sync).
   *
   * `absorbedBy` records WHERE the work went when the task was merged into
   * another rather than dropped — it is written into the tombstone ledger so a
   * later sleep cycle re-files nothing that somebody deliberately consolidated.
   */
  delete(slug: string, opts?: { absorbedBy?: string; reason?: string }): Promise<void>;
  /**
   * Is this task linked to a task on the remote (a delete would reach it on the next sync)?
   * Absent on the local backend, which has no remote.
   */
  remoteLinked?(slug: string): boolean;
  /**
   * Rename a task: rewrite its name, move its file to the new name-derived slug,
   * and (on remote backends) re-key the sync mapping by the stable dcId so the
   * SAME remote task is updated on the next sync — never duplicated (#77).
   * Returns the resulting slug (unchanged when only the display name changed).
   */
  rename(slug: string, newName: string): Promise<string>;
  /** Resolve a human-entered name to a slug (exact → prefix → substring). */
  resolveSlug(name: string): Promise<SlugResolution>;
  /** Two-way sync with the remote. No-op for the local backend. */
  sync(direction?: SyncDirection, opts?: SyncOptions): Promise<SyncReport>;
  /**
   * Read-only scan for assignee drift (#78): mapped tasks whose remote assignees
   * differ from their local `person:` tags and that a `--reconcile` would heal.
   * Hits the network (full remote fetch). Absent on local (no remote to compare).
   */
  detectAssigneeDrift?(): Promise<AssigneeDrift[]>;
  /** Remote connectivity probe (Settings "Test connection"). Absent on local. */
  testConnection?(): Promise<ConnectionTestResult>;
  /**
   * Persist the remote API token into this backend's gitignored secrets store
   * (never `.config.json`). Throws if the secret could not be written safely.
   * Absent on local (no remote to authenticate against).
   */
  setToken?(token: string): void;
  /**
   * Report whether an API token is configured (and where it comes from), masked
   * — never the raw secret. Drives the Settings "key set ✓" indicator. Absent on
   * local.
   */
  tokenStatus?(): TokenStatus;
  /** People with access to the remote container (assignee candidates). Absent on local. */
  listMembers?(): Promise<RemoteMember[]>;
  /**
   * Create the recommended remote structure (custom fields / labels). Absent on
   * local. With `{ dryRun: true }` NOTHING is created or backfilled — the result
   * reports what WOULD be created (`created`) vs what already exists, so the UI
   * can preview the change before committing to it.
   */
  provisionRemote?(opts?: { dryRun?: boolean }): Promise<RemoteProvisionResult>;
  /** Enumerate pickable remote containers (lists/boards). Absent on local. */
  discoverContainers?(): Promise<RemoteContainer[]>;

  /**
   * Store an agent's RICE/link suggestion in `priority_suggestion` (never in
   * `rice` / `objectives`). The owner-value refusal and the write run in ONE task
   * lock against a fresh read; throws SuggestionError on a refusal. Does not bump
   * `updated_at`.
   */
  suggestPriority(slug: string, input: SuggestionInput, liveness: readonly ObjectiveLiveness[], opts?: { again?: boolean }): Promise<TaskData>;
  /**
   * Accept the stored suggestion whose identity is `at`: applies only its effective
   * part plus the owner's `edits`, RICE and link together in one write. Throws
   * SuggestionError('suggestion_changed') on a stale `at` and writes nothing.
   */
  acceptSuggestion(slug: string, at: string, edits: RicePart, liveness: readonly ObjectiveLiveness[]): Promise<TaskAcceptResult>;
  /** Dismiss the stored suggestion whose identity is `at`. */
  dismissSuggestion(slug: string, at: string): Promise<TaskData>;
  /**
   * Move ONE objective link (drag on the priority board) against a fresh read
   * under the lock: other links, including ones added meanwhile, stay. Returns
   * the undo op computed from what actually changed.
   */
  moveObjectiveLink(slug: string, op: ObjectiveLinkMove, liveness: readonly ObjectiveLiveness[]): Promise<ObjectiveLinkMoveResult>;
}

export interface TaskAcceptResult {
  outcome: 'applied' | 'already_applied' | 'nothing_to_apply';
  task: TaskData;
  /** The suggested link pointed at a done or missing objective and was dropped. */
  linkDropped: string | null;
  /** RICE keys that were empty and are filled now. */
  filled: RiceKey[];
}

export interface ObjectiveLinkMove {
  /** The link to remove (the card's source column), or null. */
  remove?: string | null;
  /** The objective to link, or null (drop on Unlinked). */
  add?: string | null;
  /** Position for `add` (undo restores the original position). */
  index?: number;
  /** An undo: `add` only has to exist (a done objective may be restored). */
  undo?: boolean;
}

export interface ObjectiveLinkMoveResult {
  task: TaskData;
  changed: boolean;
  /** 'already_linked': the drop target was already linked; only the source link was removed. */
  note: 'already_linked' | null;
  undo: ObjectiveLinkMove;
}

/** A pickable remote container with its human-readable path. */
export interface RemoteContainer {
  /** Opaque ids the config needs (provider-specific meanings). */
  ids: Record<string, string>;
  /** e.g. "Acme / ACME ALL / INBOX-ACME". */
  path: string;
  name: string;
}

export interface RemoteProvisionResult {
  /** Field names created on the remote container (under `dryRun`: would be created). */
  created: string[];
  /** Recommended fields that already existed (matched by name). */
  existing: string[];
  /** Field values backfilled onto already-synced tasks. */
  backfilled: number;
  errors: string[];
}

/** A person with access to the remote task container. */
export interface RemoteMember {
  /** Stable kebab-case slug derived from the remote display name (ascii-folded). */
  slug: string;
  /** Remote member id (assignee mapping). */
  id: string;
  name: string;
  email?: string;
}

export type ConnectionTestResult =
  | { ok: true; user: string }
  | { ok: false; error: string };

/** Masked API-token status for the Settings page (never carries the raw token). */
export interface TokenStatus {
  set: boolean;
  /** Where the resolved token came from, or null when none is configured. */
  source: 'env' | 'secrets' | 'global' | null;
  /** Last-4 masked token (e.g. "••••••••1234"), or null when none is set. */
  masked: string | null;
}

/** Lightweight sync status for dashboard badges / doctor output. */
export interface TaskSyncStatus {
  backend: string;
  /** Tasks flagged pending-push (local changes not yet on the remote). */
  pendingPush: number;
  /** Queued write-ahead ops awaiting replay. */
  queuedOps: number;
  /** Preserved conflict copies under state/.conflicts/. */
  conflicts: number;
  /** Remote server-time watermark (epoch ms) of the last sync. */
  watermark: number | null;
  /**
   * Ledger files found unreadable and moved aside (names under state/.conflicts/, newest first): their
   * bytes are kept there, so merge bases can be recovered by hand. Absent when there are none.
   */
  movedLedgers?: string[];
}

/** Error a backend throws for structured failures callers map to exit codes / HTTP. */
export class TaskBackendError extends Error {
  constructor(
    public readonly code:
      | 'not_found'
      | 'already_exists'
      | 'invalid_input'
      | 'write_error'
      | 'remote_error'
      | 'corrupt_ledger',
    message: string,
  ) {
    super(message);
    this.name = 'TaskBackendError';
  }
}
