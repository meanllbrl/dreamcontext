import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import matter from 'gray-matter';
import { generateId, slugify } from '../id.js';
import { mergeRice, normalizeRice, type RiceInput } from '../rice.js';
import type { SetupConfig } from '../setup-config.js';
import { outwardSyncBlocked } from '../outward-sync-gate.js';
import { ApiAdapter } from './api-adapter.js';
import {
  bodyToDescription,
  dueDateFromClickUp,
  dueDateToClickUp,
  startDateFromClickUp,
  startDateToClickUp,
  foldAscii,
  priorityFromClickUp,
  priorityToClickUp,
  splitChangelogEntries,
  resolveStatusFromClickUp,
  subStatusTag,
  statusToClickUp,
  tagsFromClickUp,
  tagsToClickUp,
  serverTimeMs,
  type ClickUpComment,
  type ClickUpTask,
} from './clickup-map.js';
import {
  decodeFieldValue,
  encodeFieldValue,
  isPullable,
  localFieldValue,
  matchCustomFields,
  buildSpecs,
  userProvisionDefs,
  BUILTIN_FIELD_KEYS,
  RECOMMENDED_FIELD_DEFS,
  RICE_KEYS,
  type ClickUpFieldDef,
  type ClickUpFieldValue,
  type FieldBinding,
} from './clickup-fields.js';
import { customFieldsFor, loadTaskOverride, type CustomFieldDef } from '../overrides.js';
import { keyFromDcLabel, parentOf, SHIPPED_STATUS_KEYS } from '../task-status.js';
import { getActivePlanningVersion } from '../active-version.js';
import { getExistingReleases } from '../release-discovery.js';
import { recordDashboardChange, type FieldChange } from '../change-tracker.js';
import { clickupMemberMap, resolveActor, resolveActorToken } from './identity.js';
import { foreignProjectOf, projectScopeId, projectTag } from './provenance.js';
import { writeClickUpToken, resolveClickUpToken, maskToken } from './secrets.js';
import { BACKLOG_TAG, LocalTaskBackend } from './local.js';
import { changelogEntriesMissingFrom, changelogEntriesToPost, merge3Bodies, mergeScalar, planAssigneeHeal, unionChangelog } from './merge.js';
import { localOnlyFieldsFromSnapshot, preserveLocalOnlyFields } from './local-only.js';
import { SyncLedger, hashContent, membersStale, reconcileRenamedTasks, matchLocalTaskForRemote } from './sync-state.js';
import { liveParentOf, parentsFirst, pulledParent, withBaseParent } from './subtask-link.js';
import {
  BOOTSTRAP_PUSH_THRESHOLD,
  type AddChangelogOptions,
  type AssigneeDrift,
  type CreateTaskInput,
  type InsertSectionOptions,
  type RemoteMember,
  type SyncDirection,
  type SyncOptions,
  type SyncProgressEvent,
  type SyncReport,
  type TaskData,
  type TokenStatus,
  type UpdateFieldsOptions,
} from './types.js';

// ─── person:<slug> tags ↔ assignees bridge ──────────────────────────────────
// dreamcontext leans on person tags for assignment: a task may carry any number
// of `person:<slug>` tags, and each maps to a real ClickUp assignee. On push the
// full set becomes the remote `assignees`; on pull the remote assignees come
// back as person tags. person: tags never leave the mirror as plain tags —
// ClickUp has real assignees instead. The legacy single `assignee` frontmatter
// field is still read (folded into the set) so pre-existing tasks keep working.

const PERSON_TAG_PREFIX = 'person:';

function stripPersonTags(tags: string[]): string[] {
  return tags.filter((t) => !t.startsWith(PERSON_TAG_PREFIX));
}

function personTagSlugs(tags: string[]): string[] {
  return tags
    .filter((t) => t.startsWith(PERSON_TAG_PREFIX))
    .map((t) => t.slice(PERSON_TAG_PREFIX.length))
    .filter(Boolean);
}

function withPersonTags(tags: string[], assignees: string[]): string[] {
  const out = stripPersonTags(tags);
  for (const slug of assignees) if (slug) out.push(`${PERSON_TAG_PREFIX}${slug}`);
  return out;
}

/**
 * The assignee SET for a task: every `person:<slug>` tag, plus the legacy
 * single `assignee` frontmatter field if present (back-compat). Returned
 * sorted + de-duped so the value is order-stable for JSON-equality merges.
 */
function assigneeSlugsOf(raw: Record<string, unknown> | null, tags: string[]): string[] {
  const set = new Set(personTagSlugs(tags));
  const legacy = ((raw?.assignee as string | null | undefined) ?? null);
  if (legacy) set.add(legacy);
  return [...set].sort();
}

/**
 * Slug for a remote display name. Ascii-folds before slugify so
 * "Kerem Yılmaz" → "kerem-yilmaz" (plain slugify would mangle the
 * dotless ı into a dash).
 */
export function memberSlug(name: string): string {
  return slugify(foldAscii(name));
}

/**
 * ClickUp task backend — issue #11.
 *
 * Direct ClickUp REST v2 via the generic ApiAdapter — NO MCP dependency
 * anywhere; works headless (git hooks, post-sleep, cron).
 *
 * Architecture: the gitignored `state/*.md` MIRROR is the read path (so
 * recall.ts + snapshot.ts keep working with ZERO changes), and every local
 * mutation lands in the mirror first + enqueues a write-ahead op. Network I/O
 * happens ONLY inside `sync()` — mutations never block on the network, and an
 * offline session degrades to "pending push" instead of failing.
 */

export interface ClickUpBackendDeps {
  /** Injectable adapter (tests use a mocked transport). */
  adapter?: ApiAdapter;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const CLICKUP_BASE_URL = 'https://api.clickup.com/api/v2';

// ClickUp's hard limit is 100 requests/minute per token. Pace BELOW it so a
// large burst (the post-sleep push of every reconciled task) self-throttles
// under the ceiling instead of tipping into 429s at the window edge — the sync
// just takes a little longer. The headroom also absorbs client/server window
// skew and any concurrent requests sharing the token.
const CLICKUP_RATE_PER_MINUTE = 90;
// Survive transient 429/5xx past the throttle: exponential backoff honouring
// Retry-After (handled in ApiAdapter). 5 attempts covers a full rate window.
const CLICKUP_MAX_RETRIES = 5;

export class ClickUpTaskBackend extends LocalTaskBackend {
  readonly name: string = 'clickup';

  protected readonly ledger: SyncLedger;
  private adapterInstance: ApiAdapter | null = null;
  /** Suppresses queue/attribution while sync() writes remote state into the mirror. */
  protected applyingRemote = false;

  constructor(
    protected readonly contextRoot: string,
    protected readonly config: SetupConfig | null,
    protected readonly deps: ClickUpBackendDeps = {},
  ) {
    super(join(contextRoot, 'state'));
    this.ledger = new SyncLedger(contextRoot);
  }

  protected nowMs(): number {
    return (this.deps.now ?? Date.now)();
  }

  protected get projectRoot(): string {
    return dirname(this.contextRoot);
  }

  /**
   * The canonical version spellings a lowercased ClickUp tag folds back onto
   * (#184) — RELEASES.json plus the active sprint. Deliberately NOT "any version
   * string seen on a local task": that would let one typo'd task capture every
   * pull. An unregistered version simply stays as ClickUp returned it.
   *
   * Memoised for the life of the backend: the pull calls this once per task.
   */
  private knownVersionsMemo: string[] | null = null;
  protected knownVersions(): string[] {
    if (this.knownVersionsMemo) return this.knownVersionsMemo;
    const out = new Set<string>();
    try {
      for (const r of getExistingReleases(this.contextRoot)) {
        if (r.version) out.add(r.version);
      }
    } catch { /* no/!readable RELEASES.json — nothing to canonicalize against */ }
    try {
      const active = getActivePlanningVersion(this.contextRoot);
      if (active) out.add(active);
    } catch { /* same */ }
    this.knownVersionsMemo = [...out];
    return this.knownVersionsMemo;
  }

  /**
   * This project's stable provenance id (#177) — stamped on every pushed row and
   * compared against a pulled row's `dcproject:` tag to tell native from foreign.
   * Memoised; null only when no id can be derived at all (never in practice —
   * the basename fallback always yields one).
   */
  private projectIdMemo: string | null | undefined;
  protected myProjectId(): string | null {
    if (this.projectIdMemo === undefined) {
      this.projectIdMemo = projectScopeId(this.config, this.projectRoot);
    }
    return this.projectIdMemo;
  }

  /** Append this project's `dcproject:` stamp to a remote tag set (no-op when no id). */
  protected withProjectStamp(tags: string[]): string[] {
    const id = this.myProjectId();
    return id ? [...tags, projectTag(id)] : tags;
  }

  protected getAdapter(): ApiAdapter {
    if (this.deps.adapter) return this.deps.adapter;
    if (!this.adapterInstance) {
      const token = resolveActorToken(this.projectRoot, this.contextRoot, this.config);
      if (!token) {
        throw new Error('No ClickUp token configured. Run `dreamcontext config clickup-token`.');
      }
      this.adapterInstance = new ApiAdapter({
        baseUrl: CLICKUP_BASE_URL,
        authHeaders: () => ({ Authorization: token.token }),
        ratePerMinute: CLICKUP_RATE_PER_MINUTE,
        maxRetries: CLICKUP_MAX_RETRIES,
        fetchImpl: this.deps.fetchImpl,
        now: this.deps.now,
        sleep: this.deps.sleep,
      });
    }
    return this.adapterInstance;
  }

  protected requireListId(): string {
    const listId = this.config?.clickup?.listId;
    if (!listId) {
      throw new Error('No ClickUp list configured. Run `dreamcontext config clickup-list <teamId> <spaceId> <listId>`.');
    }
    return listId;
  }

  /** Mark a local mutation: pending push + WAL entry (op-id keyed, idempotent). */
  protected recordLocalMutation(slug: string, kind: 'create' | 'push'): void {
    if (this.applyingRemote) return;
    const ts = this.nowMs();
    this.ledger.enqueue({ id: generateId('op'), kind, slug, ts });
    this.ledger.updateTaskSync(slug, { pendingPush: true, lastLocalChangeAt: ts });
  }

  // ── Mutations: mirror-first + WAL ─────────────────────────────────────────

  async create(input: CreateTaskInput): Promise<TaskData> {
    const task = await super.create(input);
    if (!this.applyingRemote) {
      const actor = resolveActor(this.config);
      if (actor) {
        await super.updateFields(task.slug, { created_by: actor, updated_by: actor });
      }
      this.recordLocalMutation(task.slug, 'create');
    }
    return (await super.get(task.slug))!;
  }

  /** A locked owner write (accept, link move) carries the actor, like updateFields. */
  protected lockedWriteStamp(): Record<string, unknown> {
    if (this.applyingRemote) return {};
    const actor = resolveActor(this.config);
    return actor ? { updated_by: actor } : {};
  }

  /** Queue the push only when a locked write landed: a refused accept queues nothing. */
  protected afterLockedWrite(slug: string): void {
    this.recordLocalMutation(slug, 'push');
  }

  async updateFields(
    slug: string,
    fields: Record<string, unknown>,
    opts?: UpdateFieldsOptions,
  ): Promise<TaskData> {
    let withActor = fields;
    if (!this.applyingRemote) {
      const actor = resolveActor(this.config);
      if (actor && fields.updated_by === undefined) {
        withActor = { ...fields, updated_by: actor };
      }
    }
    const task = await super.updateFields(slug, withActor, opts);
    this.recordLocalMutation(slug, 'push');
    return task;
  }

  async insertSection(
    slug: string,
    sectionName: string,
    content: string,
    opts: InsertSectionOptions,
  ): Promise<void> {
    await super.insertSection(slug, sectionName, content, opts);
    this.recordLocalMutation(slug, 'push');
  }

  async addChangelog(slug: string, entry: string, opts?: AddChangelogOptions): Promise<void> {
    await super.addChangelog(slug, entry, opts);
    this.recordLocalMutation(slug, 'push');
  }

  remoteLinked(slug: string): boolean {
    return !!this.ledger.remoteIdFor(slug);
  }

  async delete(slug: string, opts: { absorbedBy?: string; reason?: string } = {}): Promise<void> {
    const remoteId = this.ledger.remoteIdFor(slug);
    await super.delete(slug, opts);
    // Drop every local trace NOW; the remote deletion replays on next sync.
    this.ledger.removeMapping(slug);
    this.ledger.removeTaskSync(slug);
    this.ledger.dequeueFor(slug, Number.MAX_SAFE_INTEGER);
    if (remoteId && !this.applyingRemote) {
      this.ledger.enqueue({ id: generateId('op'), kind: 'delete', slug, ts: this.nowMs(), remoteId });
    }
  }

  async rename(slug: string, newName: string): Promise<string> {
    // Move the file + rewrite the name (the local backend also enqueues a push
    // op under the OLD slug via our updateFields override).
    const newSlug = await super.rename(slug, newName);
    // Re-key the ledger (map + sync-state + queued ops) so the SAME ClickUp task
    // is matched by its stable dcId and UPDATED on next sync — never duplicated.
    if (newSlug !== slug && !this.applyingRemote) this.ledger.migrateSlug(slug, newSlug);
    return newSlug;
  }

  // ── Members (assignee candidates) ────────────────────────────────────────

  private membersRefreshed = false;

  /** Container meta rarely changes — refresh at most once per hour. */
  private static readonly META_REFRESH_MS = 60 * 60 * 1000;
  /** Deletions are rare — full id sweeps at most once per 2 minutes. */
  private static readonly RECONCILE_MS = 2 * 60 * 1000;
  /** A sync lock older than this belongs to a dead process — break it. */
  private static readonly LOCK_STALE_MS = 3 * 60 * 1000;

  /** Progress sink for the CURRENT sync() run only — see SyncOptions.onProgress. */
  protected progress: ((ev: SyncProgressEvent) => void) | null = null;

  /**
   * Best-effort meta refresh (members + statuses + field defs = 3 GETs).
   * Throttled to once per hour across processes; `force` (listMembers,
   * provision) bypasses. Failure never breaks sync.
   */
  protected async refreshMembers(adapter: ApiAdapter, listId: string, force = false): Promise<void> {
    if (this.membersRefreshed) return;
    if (!force) {
      const last = this.ledger.readThrottle('lastMetaRefreshAt');
      if (last !== null && this.nowMs() - last < ClickUpTaskBackend.META_REFRESH_MS) {
        this.membersRefreshed = true;
        return; // cached meta is fresh enough — saves 3 requests per sync
      }
    }
    this.membersRefreshed = true;
    this.ledger.writeThrottle('lastMetaRefreshAt', this.nowMs());
    try {
      const res = await adapter.request<{ members?: Array<{ id: number | string; username?: string; email?: string }> }>(
        'GET',
        `/list/${listId}/member`,
      );
      const map: Record<string, { id: string; name: string; email?: string }> = {};
      for (const m of res.members ?? []) {
        const name = m.username ?? String(m.id);
        map[memberSlug(name)] = { id: String(m.id), name, ...(m.email ? { email: m.email } : {}) };
      }
      if (Object.keys(map).length > 0) this.ledger.writeMembers(map);
    } catch { /* members are a convenience — never fail the sync */ }
    try {
      // The list's status SET (custom per list) — status pushes map against
      // it so we never PUT a status the list rejects with a 400.
      const list = await adapter.request<{ statuses?: Array<{ status?: string }> }>(
        'GET',
        `/list/${listId}`,
      );
      const statuses = (list.statuses ?? []).map((x) => x.status ?? '').filter(Boolean);
      if (statuses.length > 0) this.ledger.writeListStatuses(statuses);
    } catch { /* status cache is a convenience too */ }
    try {
      // Custom field defs — the bridge for urgency/summary/RICE/feature/….
      // Creating a matching field on the list is all it takes to opt in.
      const res = await adapter.request<{ fields?: ClickUpFieldDef[] }>(
        'GET',
        `/list/${listId}/field`,
      );
      this.ledger.writeCustomFields((res.fields ?? []) as unknown as Array<Record<string, unknown>>);
    } catch { /* field bridge is opt-in — absence is fine */ }
  }

  private _userFieldDefs?: CustomFieldDef[];
  /** Override-declared custom fields targeting ClickUp (cached per instance). */
  protected userFieldDefs(): CustomFieldDef[] {
    if (this._userFieldDefs === undefined) {
      const ov = loadTaskOverride(this.contextRoot);
      this._userFieldDefs = ov ? customFieldsFor(ov.customFields, 'clickup') : [];
    }
    return this._userFieldDefs;
  }

  protected fieldBindings(): FieldBinding[] {
    return matchCustomFields(
      this.ledger.readCustomFields<ClickUpFieldDef>(),
      buildSpecs(this.userFieldDefs()),
    );
  }

  /**
   * Member list for the configured container. Tries a live refresh; when
   * offline/unconfigured it falls back to the cached set rather than
   * returning empty (the assignee picker must keep working offline).
   */
  async listMembers(): Promise<RemoteMember[]> {
    // A cached roster answers at once and refreshes behind the answer (GitHub's listMembers).
    const cached = () => Object.entries(this.ledger.readMembers())
      .map(([slug, m]) => ({ slug, id: m.id, name: m.name, email: m.email }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
    const refresh = async () => {
      try {
        const adapter = this.getAdapter();
        const listId = this.requireListId();
        this.membersRefreshed = false;
        await this.refreshMembers(adapter, listId, true);
      } catch { /* fall back to the cache */ }
    };
    const have = cached();
    if (have.length === 0) {
      await refresh();
      return cached();
    }
    if (membersStale(this.ledger.readThrottle('lastMetaRefreshAt'), this.nowMs())) void refresh();
    return have;
  }

  /** Person slug → remote member id: explicit config mapping first, then the cache. */
  protected memberIdFor(slug: string): string | null {
    const configured = clickupMemberMap(this.contextRoot, this.config)[slug];
    if (configured) return configured;
    return this.ledger.readMembers()[slug]?.id ?? null;
  }

  /** Remote member id → person slug: config mapping first, then the cache. */
  protected slugForMemberId(id: string): string | null {
    for (const [slug, memberId] of Object.entries(clickupMemberMap(this.contextRoot, this.config))) {
      if (memberId === id) return slug;
    }
    for (const [slug, m] of Object.entries(this.ledger.readMembers())) {
      if (m.id === id) return slug;
    }
    return null;
  }

  /**
   * Create the recommended custom fields on the list (verified live:
   * POST /list/:id/field works on ClickUp v2). Skips fields the bridge
   * already binds; refreshes the cache so the next sync uses them at once.
   *
   * `{ dryRun: true }` reports what WOULD be created (`created`) vs what already
   * exists, creating NOTHING and skipping backfill — the Settings preview.
   */
  async provisionRemote(opts?: { dryRun?: boolean }): Promise<{ created: string[]; existing: string[]; backfilled: number; errors: string[] }> {
    // A copied brain (or sync switched off) never writes fields or values to the real list.
    const held = opts?.dryRun === true ? null : outwardSyncBlocked(dirname(this.contextRoot));
    if (held) return { created: [], existing: [], backfilled: 0, errors: [`skipped: ${held}.`] };
    const dryRun = opts?.dryRun === true;
    const adapter = this.getAdapter();
    const listId = this.requireListId();

    // Fresh defs → which recommended keys are already bound?
    this.membersRefreshed = false;
    await this.refreshMembers(adapter, listId, true);

    const { created, existing, errors } = await this.createMissingFields(adapter, listId, dryRun);

    // Preview mode: report the delta only; never mutate (no creation, no backfill).
    if (dryRun) {
      return { created, existing, backfilled: 0, errors };
    }

    // BACKFILL: already-synced tasks have no hash drift, so the delta push
    // would never fill fresh fields. Write the local value wherever the
    // remote field is still EMPTY — idempotent by construction.
    let backfilled = 0;
    const bindings = this.fieldBindings();
    if (bindings.length > 0) {
      for (const mapEntry of this.ledger.readMap()) {
        const task = await this.getLocal(mapEntry.slug);
        if (!task) continue;
        let remoteTask: ClickUpTask;
        try {
          remoteTask = await adapter.request<ClickUpTask>('GET', `/task/${mapEntry.remoteId}`);
        } catch {
          continue; // unreachable remote task — sync will surface it later
        }
        const remoteFields = (remoteTask.custom_fields ?? []) as unknown as ClickUpFieldValue[];
        for (const binding of bindings) {
          const value = localFieldValue(task.raw, binding.key);
          if (value === null) continue;
          const rf = remoteFields.find((f) => f.id === binding.field.id);
          if (rf && rf.value !== undefined && rf.value !== null && rf.value !== '') continue;
          const encoded = encodeFieldValue(binding, value);
          if (encoded === null) continue;
          try {
            await adapter.request('POST', `/task/${mapEntry.remoteId}/field/${binding.field.id}`, {
              body: { value: encoded },
            });
            backfilled++;
          } catch (err) {
            errors.push(`${mapEntry.slug}.${binding.key}: ${(err as Error).message ?? err}`);
          }
        }
      }
      if (backfilled > 0) {
        // Our writes bumped remote date_updated — settle the watermark with a
        // pull (no-op merges: the values came from the local files).
        await this.sync('pull');
      }
    }
    return { created, existing, backfilled, errors };
  }

  /**
   * Field-creation core, shared by `provisionRemote` (the manual button) and
   * `sync()` (auto-provision). Reads the CURRENTLY cached field bindings — the
   * caller is responsible for refreshing them first — so it adds no network when
   * nothing is missing. `dryRun` reports the delta without POSTing anything.
   * Never backfills and never triggers a nested sync (so it is safe to call from
   * inside `sync()`).
   */
  private async createMissingFields(
    adapter: ApiAdapter,
    listId: string,
    dryRun: boolean,
  ): Promise<{ created: string[]; existing: string[]; errors: string[] }> {
    const bound = new Set(this.fieldBindings().map((b) => b.key));
    const created: string[] = [];
    const existing: string[] = [];
    const errors: string[] = [];

    // Recommended fields + every override-declared custom field. A field whose
    // folded name already binds on the list is REUSED (reported `existing`),
    // never recreated — the user's "use it if it's already there" requirement.
    const provisionDefs: Array<{ key: string; name: string; type: string; options?: string[] }> = [
      ...RECOMMENDED_FIELD_DEFS,
      ...userProvisionDefs(this.userFieldDefs()),
    ];

    for (const def of provisionDefs) {
      if (bound.has(def.key)) {
        existing.push(def.name);
        continue;
      }
      if (dryRun) {
        created.push(def.name); // would create — preview only
        continue;
      }
      try {
        await adapter.request('POST', `/list/${listId}/field`, {
          body: {
            name: def.name,
            type: def.type,
            ...(def.options
              ? { type_config: { options: def.options.map((name) => ({ name })) } }
              : {}),
          },
        });
        created.push(def.name);
      } catch (err) {
        errors.push(`${def.name}: ${(err as Error).message ?? err}`);
      }
    }

    if (!dryRun && created.length > 0) {
      this.membersRefreshed = false;
      await this.refreshMembers(adapter, listId, true); // re-cache with the new defs
    }

    return { created, existing, errors };
  }

  /** Pickable lists for the Settings onboarding (token resolved internally). */
  async discoverContainers(): Promise<Array<{ ids: Record<string, string>; path: string; name: string }>> {
    const token = resolveActorToken(this.projectRoot, this.contextRoot, this.config);
    if (!token) return [];
    const lists = await discoverClickUpListsInternal(token.token, this.deps);
    return lists.map((l) => ({
      ids: { teamId: l.teamId, spaceId: l.spaceId, listId: l.listId },
      path: `${l.teamName} / ${l.spaceName}${l.folderName ? ` / ${l.folderName}` : ''} / ${l.listName}`,
      name: l.listName,
    }));
  }

  /** Settings "Test connection": authenticate and fetch the token's user. */
  async testConnection(): Promise<{ ok: true; user: string } | { ok: false; error: string }> {
    try {
      const adapter = this.getAdapter();
      const res = await adapter.request<{ user?: { username?: string; id?: number | string } }>('GET', '/user');
      return { ok: true, user: String(res.user?.username ?? res.user?.id ?? 'unknown') };
    } catch (err) {
      return { ok: false, error: (err as Error).message ?? String(err) };
    }
  }

  /** Settings inline API-key entry: persist the token into the secrets store. */
  setToken(token: string): void {
    writeClickUpToken(this.projectRoot, token);
  }

  /** Settings "key set ✓" indicator: resolved token status, masked. */
  tokenStatus(): TokenStatus {
    const resolved = resolveClickUpToken(this.projectRoot);
    return resolved
      ? { set: true, source: resolved.source, masked: maskToken(resolved.token) }
      : { set: false, source: null, masked: null };
  }

  // ── Sync engine ───────────────────────────────────────────────────────────

  async sync(direction: SyncDirection = 'both', opts: SyncOptions = {}): Promise<SyncReport> {
    const report: SyncReport = {
      backend: this.name,
      direction,
      pushed: 0,
      pulled: 0,
      created: 0,
      deleted: 0,
      mirrorDeleted: 0,
      mirrorRemapped: 0,
      commentsAdded: 0,
      conflicts: [],
      pendingQueue: 0,
      errors: [],
      failedPushes: [],
      warnings: [],
      reconciled: 0,
      watermark: null,
      noop: false,
    };

    // A copied brain (or sync switched off) never writes to the real remote.
    const held = outwardSyncBlocked(dirname(this.contextRoot));
    if (held) {
      report.skipped = 'held';
      report.heldReason = held;
      report.pendingQueue = this.ledger.readQueue().length;
      return report;
    }

    // ONE sync engine per project: manual CLI, git hooks, post-sleep, and
    // the dashboard button can all fire concurrently — the loser yields.
    if (!this.ledger.acquireSyncLock(this.nowMs(), ClickUpTaskBackend.LOCK_STALE_MS)) {
      report.skipped = 'locked';
      report.pendingQueue = this.ledger.readQueue().length;
      report.watermark = this.ledger.readSyncState().watermark;
      return report;
    }
    this.progress = opts.onProgress ?? null;

    try {
      // Heal renamed tasks FIRST (#77): re-key the ledger from any stale slug to
      // the renamed file's current slug (matched by stable dcId) before either
      // direction runs — so push UPDATEs the same remote task (no duplicate) and
      // pull resolves it by the live slug (no resurrected mirror).
      const renamed = reconcileRenamedTasks(this.ledger, this.liveTaskIdentities());
      for (const r of renamed) {
        report.warnings.push(`renamed: ${r.from} → ${r.to} (remapped to existing remote task; no duplicate created)`);
      }
      // The remote-list memo is scoped to ONE sync — it exists so the two
      // reconcile passes share a fetch, not so a reused backend instance can
      // serve last sync's tasks.
      this.remoteListMemo = null;
      // Bind the derived caches to the list they describe BEFORE anything reads
      // them (#184): whichever path repointed `clickup.listId` — `--keep`, the
      // dashboard config PATCH, a hand-edited config — the cached statuses of the
      // OLD list must not survive into this sync.
      try {
        const moved = this.ledger.adoptContainer(`list:${this.requireListId()}`);
        if (moved.switched) {
          report.warnings.push(
            `sync target moved (${moved.from} → list:${this.requireListId()}): dropped the cached statuses/members/fields of the old list and reset the pull watermark — this sync re-reads the new list in full. Local task mirrors are KEPT (never deleted) and re-created in the new list; nothing is silently lost.`,
          );
        }
      } catch { /* config errors surface below via pull/push */ }
      // Member cache refresh (assignee candidates) — best-effort, 1 request.
      // `--refresh-meta` bypasses the hourly throttle so a status just added in
      // the ClickUp UI is picked up now rather than up to an hour from now.
      try {
        await this.refreshMembers(this.getAdapter(), this.requireListId(), opts.refreshMeta === true);
      } catch { /* config errors surface below via pull/push */ }
      // Auto-provision the recommended custom fields so a push always has
      // somewhere to write — the user shouldn't have to remember the button.
      // Reads the just-refreshed field cache, so it costs ZERO network in the
      // steady state (everything already bound); only the first sync after the
      // list is configured actually creates fields. Best-effort: a failure here
      // must never break the sync.
      try {
        await this.createMissingFields(this.getAdapter(), this.requireListId(), false);
      } catch (err) {
        // Best-effort, but never silent: surface the failure in the report so a
        // missing remote field isn't a mystery (#dashboard-custom-fields review).
        report.errors.push('auto-provision: ' + ((err as Error).message ?? err));
      }
      if (direction === 'pull' || direction === 'both') {
        await this.pullRemote(report);
      }
      if (direction === 'push' || direction === 'both') {
        await this.pushLocal(report);
      }
      // Heal pre-existing assignee drift LAST (#78): after push has settled any
      // local-first changes, adopt the remote assignee set for tasks whose drift
      // sits below the watermark (so a normal delta pull would never re-examine
      // them). Opt-in (`--reconcile`) because it costs a full remote fetch.
      if (opts.reconcile) {
        await this.reconcileAssignees(report);
        // Same below-the-watermark blind spot, different facet (#184): a version
        // tag added remotely after import. Shares the assignee pass's full fetch.
        await this.reconcileVersions(report);
      }
    } catch (err) {
      // Total failures (missing token/list, auth) — never throw out of sync():
      // hooks and post-sleep depend on sync being unable to break the caller.
      report.errors.push((err as Error).message ?? String(err));
    } finally {
      this.progress = null;
      this.ledger.releaseSyncLock();
    }

    report.pendingQueue = this.ledger.readQueue().length;
    report.watermark = this.ledger.readSyncState().watermark;
    // Surface WHERE the overwritten mirrors were kept — a backup nobody is told
    // about is not a recovery path (state/ has no git history to fall back on).
    report.mirrorBackupDir = this.ledger.prePullBackupDir();
    return report;
  }

  // ── PUSH (local → ClickUp) ────────────────────────────────────────────────

  /**
   * Watermark-based push: collect tasks changed since their last successful
   * sync (WAL slugs ∪ hash drift, which also catches hand edits), then ONE
   * field-level PUT per task (create for unmapped), changelog entries →
   * comments. Idempotent: a re-run right after a successful push sends
   * nothing.
   */
  protected async pushLocal(report: SyncReport): Promise<void> {
    const adapter = this.getAdapter();
    const listId = this.requireListId();

    // Replay queued deletions first (a 404 means it is already gone — done).
    for (const op of this.ledger.readQueue().filter((q) => q.kind === 'delete')) {
      try {
        await adapter.request('DELETE', `/task/${op.remoteId}`);
        report.deleted++;
        this.ledger.dequeueFor(op.slug, op.ts);
      } catch (err) {
        if ((err as { kind?: string }).kind === 'not_found') {
          this.ledger.dequeueFor(op.slug, op.ts);
        } else {
          report.errors.push(`delete ${op.slug}: ${(err as Error).message ?? err}`);
        }
      }
    }

    const state = this.ledger.readSyncState();
    const candidates = new Set(
      this.ledger.readQueue().filter((q) => q.kind !== 'delete').map((q) => q.slug),
    );
    for (const file of this.taskFiles()) {
      const slug = basename(file, '.md');
      const entry = state.tasks[slug];
      const hash = hashContent(readFileSync(file, 'utf-8'));
      if (!entry?.localHash || entry.localHash !== hash) candidates.add(slug);
      // A synced sub-task ClickUp does not hold under its parent (pushed as a
      // separate item before sub-tasks synced, or never checked): push it so the
      // link is settled, even with no local edit.
      else if (this.ledger.remoteIdFor(slug)) {
        const parent = this.liveParentFor(slug);
        const parentRemote = parent ? this.ledger.remoteIdFor(parent) : null;
        if (parentRemote && entry.remote_parent !== parentRemote && entry.remote_parent_refused !== parentRemote) {
          candidates.add(slug);
        }
      }
    }

    // Parents before their sub-tasks: a subtask's create names its parent's
    // ClickUp id, so the parent has to exist remotely first.
    const sorted = parentsFirst([...candidates].sort(), (s) => this.liveParentFor(s));
    // Bulk first sync (connecting a backend to a mature brain): with this many
    // never-synced tasks, pushTask switches to its low-request-count shape —
    // fields inline on the create, pre-existing changelog history kept local.
    const neverSynced = sorted.filter((s) => !this.ledger.remoteIdFor(s)).length;
    const bootstrap = neverSynced >= BOOTSTRAP_PUSH_THRESHOLD;
    if (bootstrap) {
      report.warnings.push(
        `bulk first sync: ${neverSynced} never-synced task(s) — custom fields ride each create call, and ` +
        `pre-existing changelog history stays local (entries written from now on sync as comments normally).`,
      );
    }
    this.progress?.({ phase: 'push', current: 0, total: sorted.length, bootstrap });
    let done = 0;
    for (const slug of sorted) {
      // Heartbeat: a bulk push runs far past LOCK_STALE_MS — keep the lock
      // visibly alive so concurrent triggers yield instead of breaking it. A
      // false return means a rival broke our stale lock while we stalled —
      // abort rather than run two engines on one ledger; unpushed tasks stay
      // drifted and re-sync next run.
      if (!this.ledger.touchSyncLock(this.nowMs())) {
        const remaining = sorted.slice(done);
        report.failedPushes.push(...remaining);
        report.errors.push(
          `push aborted: sync lock ownership lost mid-run (this process stalled and another sync took over) — ${remaining.length} task(s) left for the next sync.`,
        );
        break;
      }
      try {
        await this.pushTask(slug, adapter, listId, report, bootstrap);
      } catch (err) {
        // The task stays drifted (no last_synced bump) and will be re-selected
        // next run — but record it so callers never read a partial push as done.
        report.failedPushes.push(slug);
        report.errors.push(`push ${slug}: ${(err as Error).message ?? err}`);
      }
      this.progress?.({ phase: 'push', current: ++done, total: sorted.length, slug, bootstrap });
    }
  }

  /** Does any task here sit under `slug`? */
  protected hasLiveChildren(slug: string): boolean {
    return this.taskFiles().some((f) => this.liveParentFor(basename(f, '.md')) === slug);
  }

  /** The live parent a task pushes under (subtask-link.ts), null for a top-level or dangling link. */
  protected liveParentFor(slug: string): string | null {
    const path = this.taskPath(slug);
    if (!existsSync(path)) return null;
    try {
      const raw = matter(readFileSync(path, 'utf-8')).data as Record<string, unknown>;
      return liveParentOf(slug, raw, (s) => existsSync(this.taskPath(s)));
    } catch {
      return null;
    }
  }

  protected async pushTask(
    slug: string,
    adapter: ApiAdapter,
    listId: string,
    report: SyncReport,
    bootstrap = false,
  ): Promise<void> {
    const path = this.taskPath(slug);
    if (!existsSync(path)) {
      // The task file is gone (deleted or renamed away): its queued writes can never replay.
      this.ledger.dropWritesForMissing(slug);
      return;
    }
    const task = (await super.get(slug))!;
    const enqueueCutoff = this.nowMs();

    // SUB-TASKS ride as ClickUp subtasks of their parent's task, never as a
    // second top-level task. The parent is pushed first (pushLocal orders it);
    // when it still has no ClickUp id (its own push failed), a NEW sub-task
    // waits rather than land top-level — it stays drifted and retries next sync.
    const parentSlug = liveParentOf(slug, task.raw, (s) => existsSync(this.taskPath(s)));
    const parentRemote = parentSlug ? this.ledger.remoteIdFor(parentSlug) : null;
    if (parentSlug && !parentRemote && !this.ledger.remoteIdFor(slug) && !this.ledger.entryForDcId(task.id)) {
      report.warnings.push(
        `push ${slug}: waits for its parent '${parentSlug}', which is not on ClickUp yet — ` +
        `it is created as a subtask of it on a later sync, never as a separate task.`,
      );
      return;
    }
    let remoteParent: string | null | undefined = this.ledger.taskSync(slug)?.remote_parent;

    const entry = this.ledger.taskSync(slug);
    const baseEntries = entry?.base_snapshot
      ? changelogEntriesOfBody(entry.base_snapshot.body)
      : [];
    const currentEntries = splitChangelogEntries(task.changelog);
    const newEntries = changelogEntriesMissingFrom(currentEntries, baseEntries);

    // assignees: every person:<slug> tag (plus the legacy assignee field),
    // mapped to ClickUp member ids. A slug that maps to NO member is NOT
    // silently dropped — it is surfaced as a warning (otherwise an all-unmapped
    // create sends an empty assignee set and ClickUp defaults the assignee to
    // the API-token owner, with no signal to the user).
    const assigneeIds: number[] = [];
    const unmappedAssignees: string[] = [];
    for (const s of assigneeSlugsOf(task.raw, task.tags)) {
      const id = this.memberIdFor(s);
      if (id !== null) assigneeIds.push(Number(id));
      else unmappedAssignees.push(s);
    }
    if (unmappedAssignees.length > 0) {
      report.warnings.push(
        `push ${slug}: assignee ${unmappedAssignees.map((s) => `person:${s}`).join(', ')} ` +
        `maps to no ClickUp member — left unassigned (add them to the list, or map with ` +
        `\`dreamcontext config clickup-member <slug> <id>\`).`,
      );
    }

    // Map the status against the list's actual status set; an unmappable
    // status is OMITTED (the remote keeps its value) instead of 400-ing.
    const listStatuses = this.ledger.readListStatuses();
    const statusDefs = this.statusDefs();
    const mappedStatus = statusToClickUp(task.status, listStatuses, statusDefs);
    // Omitting the status is safe on an UPDATE but NOT honest on a CREATE: with
    // no status in the payload ClickUp stamps the list's first open status, so
    // an in_progress task silently materialises as e.g. 'backlog' and looks like
    // data loss (#184/#178). The push can't do better — the list genuinely has no
    // matching status — but it must not stay quiet about it.
    if (mappedStatus === null && listStatuses.length > 0) {
      // A DECLARED status falls back to its PARENT's spellings, so reaching here
      // means the list carries none of the FOUR shipped statuses' names either —
      // a genuinely unusual list, not a missing declared status.
      const def = statusDefs.find((d) => d.key === task.status);
      const under = def && !SHIPPED_STATUS_KEYS.includes(def.key)
        ? ` (declared in overrides/task.md as "${def.label}", under \`${parentOf(statusDefs, def.key)}\`)`
        : '';
      report.warnings.push(
        `push ${slug}: status '${task.status}'${under} matches none of the list's statuses ` +
        `(${listStatuses.join(', ')}) — not even its parent's — so ClickUp will stamp its first open status instead. ` +
        `ClickUp's API cannot create statuses: give the list a status matching one of ` +
        `${SHIPPED_STATUS_KEYS.join('/')} in the ClickUp UI (or declare a \`clickup:\` alias), then re-run ` +
        `\`dreamcontext tasks sync --refresh-meta\`.`,
      );
    }
    // start_date + due_date ride the same single PUT/POST (both NATIVE ClickUp
    // fields). Each is sent when set, or as null to CLEAR one the remote already
    // had (so clears propagate). Backlog tasks are undated by rule → both null.
    const isBacklog = task.tags.some((t) => t.toLowerCase() === BACKLOG_TAG);
    const dueLocal = isBacklog ? null : ((task.raw.due_date as string | null | undefined) ?? null);
    const startLocal = isBacklog ? null : ((task.raw.start_date as string | null | undefined) ?? null);
    const baseSnapshotFm = entry?.base_snapshot
      ? (matter(entry.base_snapshot.body).data as Record<string, unknown>)
      : null;
    const baseFmDue = (baseSnapshotFm?.due_date as string | null | undefined) ?? null;
    const baseFmStart = (baseSnapshotFm?.start_date as string | null | undefined) ?? null;
    const fields = {
      name: task.name,
      description: bodyToDescription(task.body),
      ...(mappedStatus !== null ? { status: mappedStatus } : {}),
      priority: priorityToClickUp(task.priority),
      ...(startLocal !== null || baseFmStart !== null
        ? { start_date: startDateToClickUp(startLocal), start_date_time: false }
        : {}),
      ...(dueLocal !== null || baseFmDue !== null
        ? { due_date: dueDateToClickUp(dueLocal), due_date_time: false }
        : {}),
    };

    let remoteId = this.ledger.remoteIdFor(slug);
    if (!remoteId) {
      // Rename-safe join (#77): the slug may have changed, but the STABLE dcId
      // still maps to an existing remote task. Re-key the ledger and UPDATE it
      // rather than CREATE a duplicate. (The sync() pre-pass normally heals this
      // first; this is the per-task safety net so the create branch is only ever
      // taken for a genuinely new, never-synced task.)
      const byDcId = this.ledger.entryForDcId(task.id);
      if (byDcId && byDcId.slug !== slug) {
        this.ledger.migrateSlug(byDcId.slug, slug);
        remoteId = byDcId.remoteId;
      }
    }
    // Mapped at call start = a previous push already created the remote task.
    // If its base_snapshot is missing, that push died between the create and
    // the ledger write — its changelog history predates the mapping, so it
    // must stay local (backfilling NOW would flood/duplicate comments).
    const wasMapped = remoteId !== null && remoteId !== undefined;
    let serverTime: number | null = null;
    // Tag/field endpoints bump date_updated without returning it — refetch
    // once at the end so the watermark covers our own writes (no echo pull).
    let needsTimestampRefetch = false;
    /** A tag add/remove that genuinely failed — the task stays pending (see below). */
    let tagOpsFailed = false;
    /** A sub-task move that failed — the task stays pending so it is retried. */
    let parentLinkPending = false;
    /** The parent link ClickUp refused this push (null = a link landed; undefined = no attempt). */
    let refusedParent: string | null | undefined;
    const bindings = this.fieldBindings();
    // True once a CREATE carried its custom fields inline — the per-field
    // fallback loop below must then skip them (they're already on the task).
    let fieldsInlined = false;

    if (!remoteId) {
      // CREATE: one POST carries everything — fields + tags + assignees + the
      // bound custom-field values inline (`custom_fields: [{id, value}]`, which
      // POST /list/:id/task accepts). Inlining collapses what used to be one
      // request per field plus a timestamp refetch into the single create call —
      // the difference between a bulk first sync fitting the rate budget or not.
      const inlineFields = bindings
        .map((b) => ({ id: b.field.id, value: encodeFieldValue(b, localFieldValue(task.raw, b.key)) }))
        .filter((f) => f.value !== null && f.value !== undefined);
      const createBody = {
        ...fields,
        // person: tags stay local — the remote has real assignees.
        // dcproject: stamps the row so a shared-list pull can tell it apart (#177).
        tags: this.withProjectStamp(tagsToClickUp(stripPersonTags(task.tags), task.version, task.status, this.statusDefs())),
        assignees: assigneeIds,
        // A sub-task is created as a ClickUp subtask of its parent (same list).
        ...(parentRemote ? { parent: parentRemote } : {}),
      };
      let created: ClickUpTask;
      try {
        created = await adapter.request<ClickUpTask>('POST', `/list/${listId}/task`, {
          body: { ...createBody, ...(inlineFields.length > 0 ? { custom_fields: inlineFields } : {}) },
        });
        fieldsInlined = inlineFields.length > 0;
      } catch (err) {
        // A list can reject inline values (e.g. a field deleted since the meta
        // cache refresh) — the task itself must still be created, so retry once
        // WITHOUT them and let the per-field loop below settle what it can.
        // ONLY on a validation reject (400/422): any other failure (timeout,
        // exhausted 429/5xx retries) must propagate to failedPushes — a blind
        // re-POST after a timeout whose first attempt actually landed would
        // create a remote duplicate (multi-review Major).
        const status = (err as { status?: number }).status;
        if (inlineFields.length === 0 || (status !== 400 && status !== 422)) throw err;
        created = await adapter.request<ClickUpTask>('POST', `/list/${listId}/task`, { body: createBody });
      }
      remoteId = created.id;
      this.ledger.recordMapping({ slug, dcId: task.id, backend: this.name, remoteId });
      serverTime = serverTimeMs(created.date_updated);
      remoteParent = created.parent !== undefined ? (created.parent ?? null) : (parentRemote ?? null);
      report.created++;
    } else {
      // Diff against the base snapshot: assignees and tags are the only
      // fields ClickUp's PUT cannot fully express, so they need deltas.
      const baseFm = entry?.base_snapshot
        ? (matter(entry.base_snapshot.body).data as Record<string, unknown>)
        : null;
      const baseAssigneeIds = (baseFm
        ? assigneeSlugsOf(baseFm, ((baseFm.tags as string[]) ?? []))
        : []
      )
        .map((s) => this.memberIdFor(s))
        .filter((id): id is string => id !== null)
        .map(Number);
      const add = assigneeIds.filter((id) => !baseAssigneeIds.includes(id));
      const rem = baseAssigneeIds.filter((id) => !assigneeIds.includes(id));
      const assigneePatch = add.length > 0 || rem.length > 0
        ? { assignees: { add, rem } }
        : {};

      // UPDATE: ONE field-level PUT per task (rate-limit friendly by design).
      const updated = await adapter.request<ClickUpTask>('PUT', `/task/${remoteId}`, {
        body: { ...fields, ...assigneePatch },
      });
      serverTime = serverTimeMs(updated.date_updated);
      report.pushed++;
      if (updated.parent !== undefined) remoteParent = updated.parent ?? null;

      // SUB-TASK LINK. The PUT response says where the task sits now. A sub-task
      // that is top-level on ClickUp (pushed before subtasks synced) or under
      // another parent is moved under its parent's task — both ids come from
      // this project's own map, so the target is never a guess. Never deleted,
      // never re-created: a failed move is reported and retried next sync.
      if (parentRemote && remoteParent !== parentRemote) {
        try {
          const moved = await adapter.request<ClickUpTask>('PUT', `/task/${remoteId}`, { body: { parent: parentRemote } });
          serverTime = serverTimeMs(moved.date_updated) ?? serverTime;
          // Record what ClickUp SAYS it holds, never what was asked: a recorded
          // parent the remote does not have would let a later pull clear the
          // local link (subtask-link.ts).
          const now = moved.parent !== undefined ? (moved.parent ?? null) : parentRemote;
          if (now === parentRemote) {
            report.warnings.push(
              `relinked: ${slug} is now a ClickUp subtask of '${parentSlug}' (it was ${remoteParent ? 'under another task' : 'a separate task'}).`,
            );
            refusedParent = null;
          } else {
            report.warnings.push(
              `push ${slug}: ClickUp accepted the move under '${parentSlug}' but did not make it a subtask — ` +
              `it stays where it is (not retried until its parent changes).`,
            );
            refusedParent = parentRemote;
          }
          remoteParent = now;
        } catch (err) {
          // A rejected move (4xx) is ClickUp's answer: not retried until the parent
          // changes. A transport failure (already retried by the adapter) is.
          const refused = (err as { kind?: string }).kind === 'invalid';
          report.warnings.push(
            `push ${slug}: could not make it a subtask of '${parentSlug}' on ClickUp (${(err as Error).message ?? err}) — ` +
            `it stays where it is; ${refused ? 'not retried until its parent changes' : 'retried next sync'}.`,
          );
          if (refused) refusedParent = parentRemote;
          else parentLinkPending = true;
        }
      } else if (parentSlug && !parentRemote) {
        report.warnings.push(
          `push ${slug}: its parent '${parentSlug}' is not on ClickUp yet — it becomes a subtask once the parent syncs.`,
        );
        parentLinkPending = true;
      } else if (!parentSlug && typeof remoteParent === 'string') {
        report.warnings.push(
          `push ${slug}: it is no longer a sub-task here, but ClickUp's API cannot turn a subtask back into a task — ` +
          `move it out in ClickUp if you want it top-level there.`,
        );
      }

      // Tag deltas: ClickUp's PUT carries no tags — changed tags go through
      // the per-tag endpoints. person: tags stay local (assignees above).
      const toAdd: string[] = [];
      const toRemove: string[] = [];

      // Non-version tags diff against the base snapshot, so remote-only tags
      // (added in ClickUp) survive until a merge reconciles them.
      if (baseFm) {
        const baseTags = stripPersonTags(((baseFm.tags as string[]) ?? []));
        const desiredTags = stripPersonTags(task.tags);
        toAdd.push(...desiredTags.filter((t) => !baseTags.includes(t)));
        toRemove.push(...baseTags.filter((t) => !desiredTags.includes(t)));
      }

      // version: is single-valued — at most ONE version:<v> may exist remotely.
      // The base-snapshot diff alone misses a stale version tag whenever the
      // snapshot's version drifted from the actual remote tag (e.g. the version
      // was changed via a bound custom FIELD rather than the tag). Reconcile
      // against the LIVE remote tags carried in the PUT response so a version
      // change never leaves an orphaned version:<v> behind.
      const desiredVersionTag = task.version ? `version:${task.version}` : null;
      const liveTagNames = (updated.tags ?? []).map((t) => t.name).filter(Boolean);
      for (const live of liveTagNames) {
        if (live.startsWith('version:') && live !== desiredVersionTag && !toRemove.includes(live)) {
          toRemove.push(live);
        }
      }
      if (desiredVersionTag && !liveTagNames.includes(desiredVersionTag) && !toAdd.includes(desiredVersionTag)) {
        toAdd.push(desiredVersionTag);
      }

      // dc:<key> is the SUB-STATUS carrier and is single-valued exactly like
      // version:. ClickUp only ever receives the status's PARENT, so this tag is
      // the only thing that tells a declared child (`cancelled`) apart from the
      // shipped parent (`completed`) on the way back. Reconcile against the LIVE
      // remote tags so a status change never leaves a stale `dc:*` behind — a
      // stale one would be ignored on pull (it no longer agrees with the list
      // status) but would still read as a lie on the ClickUp board.
      const desiredSubTag = subStatusTag(task.status, this.statusDefs());
      for (const live of liveTagNames) {
        if (keyFromDcLabel(live) !== null && live !== desiredSubTag && !toRemove.includes(live)) {
          toRemove.push(live);
        }
      }
      if (desiredSubTag && !liveTagNames.includes(desiredSubTag) && !toAdd.includes(desiredSubTag)) {
        toAdd.push(desiredSubTag);
      }

      // dcproject: is a static stamp — self-heal it onto rows this project owns
      // but pushed before provenance shipped (#177). Never removed here: a row we
      // push is ours, so we only ever ensure OUR stamp is present.
      const myStamp = this.myProjectId() ? projectTag(this.myProjectId()!) : null;
      if (myStamp && !liveTagNames.includes(myStamp) && !toAdd.includes(myStamp)) {
        toAdd.push(myStamp);
      }

      // TAG-OP REPLAY SEMANTICS. Each tag is its own request, so this loop can
      // die half-applied. Letting it throw used to abort the whole push before
      // its ledger write, which left `base_snapshot` at the PRE-push state: the
      // retry recomputed the SAME delta and re-sent tag ops that had already
      // landed. So the loop is tolerant instead — an op that fails is recorded,
      // never fatal, and the remaining tags still get their chance:
      //
      //  • add of a tag the task already carries → ClickUp treats it as a no-op;
      //  • remove of a tag the task no longer carries → 404 / no-op.
      //
      // Both are exactly what a replay re-sends, so replay is safe by
      // construction; if a provider ever disagrees, the error is caught here and
      // reported rather than wedging the push. A GENUINE failure keeps the task
      // pending (see `tagOpsFailed` at the bookkeeping below), so the delta is
      // retried on the next sync rather than being silently forgotten.
      const tagOpFailures: string[] = [];
      const tagOp = async (method: 'POST' | 'DELETE', tag: string): Promise<void> => {
        try {
          await adapter.request(method, `/task/${remoteId}/tag/${encodeURIComponent(tag)}`);
        } catch (err) {
          // 'not_found' on a REMOVE is the already-applied case, not a failure.
          if (method === 'DELETE' && (err as { kind?: string }).kind === 'not_found') return;
          tagOpFailures.push(`${method === 'POST' ? '+' : '−'}${tag}: ${(err as Error).message ?? err}`);
        }
      };
      for (const tag of toAdd) await tagOp('POST', tag);
      for (const tag of toRemove) await tagOp('DELETE', tag);
      if (tagOpFailures.length > 0) {
        tagOpsFailed = true;
        report.warnings.push(
          `push ${slug}: ${tagOpFailures.length} tag op(s) failed (${tagOpFailures.join('; ')}) — the rest of the ` +
          `task was pushed; the tag delta is kept pending and retried on the next sync.`,
        );
      }
      if (toAdd.length > 0 || toRemove.length > 0) needsTimestampRefetch = true;
    }

    // Custom-field deltas (urgency, summary, RICE, feature, …): write only
    // the keys whose value moved vs the base snapshot — and only for fields
    // that actually EXIST on the list. Skipped entirely when the create above
    // already carried the values inline.
    if (bindings.length > 0 && !fieldsInlined) {
      const baseFmFields = entry?.base_snapshot
        ? (matter(entry.base_snapshot.body).data as Record<string, unknown>)
        : null;
      for (const binding of bindings) {
        const localVal = localFieldValue(task.raw, binding.key);
        const baseVal = baseFmFields ? localFieldValue(baseFmFields, binding.key) : null;
        if (localVal === baseVal) continue;
        const encoded = encodeFieldValue(binding, localVal);
        if (encoded === null && localVal !== null) continue; // unmappable dropdown option
        try {
          await adapter.request('POST', `/task/${remoteId}/field/${binding.field.id}`, {
            body: { value: encoded },
          });
          needsTimestampRefetch = true;
        } catch (err) {
          report.errors.push(`field ${binding.key} on ${slug}: ${(err as Error).message ?? err}`);
        }
      }
    }

    if (needsTimestampRefetch) {
      // Watermark hygiene only — an echo pull merges to a no-op via
      // base_snapshot, so a failed refetch must never fail the whole push
      // (which would strand the task drifted with its create already done).
      try {
        const fresh = await adapter.request<ClickUpTask>('GET', `/task/${remoteId}`);
        serverTime = serverTimeMs(fresh.date_updated) ?? serverTime;
      } catch { /* keep the last known serverTime */ }
    }

    // Changelog → comments (union-merged remotely; only entries the remote
    // hasn't seen yet, so re-runs post nothing). Bulk first sync keeps a
    // never-synced task's pre-existing history LOCAL: posting months of entries
    // as comments floods the remote (and every assignee's notifications) and
    // multiplies the request count. base_snapshot below absorbs them, so only
    // entries written after this sync become comments.
    const backfillChangelog = !(!entry?.base_snapshot && (bootstrap || wasMapped));
    let toPost = backfillChangelog ? newEntries : [];
    // The base is what THIS machine posted. Another machine's history (a teammate's,
    // or the 0.33.0 journals folded back onto the card) may already be comments the
    // base never saw: ask the remote itself before posting, so nothing posts twice
    // whatever this machine's ledger says. Only a task that existed before this push
    // can hold comments; one created just now costs no request.
    if (toPost.length > 0 && wasMapped) {
      const remoteComments = await this.fetchTaskComments(adapter, remoteId);
      toPost = changelogEntriesToPost(toPost, currentEntries, remoteComments);
    }
    for (const entryText of toPost) {
      const comment = await adapter.request<{ id: string; date?: string }>(
        'POST',
        `/task/${remoteId}/comment`,
        { body: { comment_text: entryText } },
      );
      serverTime = serverTimeMs(comment.date) ?? serverTime;
      report.commentsAdded++;
    }

    // Success bookkeeping. last_synced_at is ClickUp SERVER time — never the
    // local clock; when the server omitted it we keep the previous value.
    //
    // A FAILED TAG OP is the one case where the new base may not claim the whole
    // task landed: the base is what the next push diffs its tag set against, so
    // recording the post-push local tags would make the failed add/remove
    // disappear forever (silently). Instead the base keeps the PREVIOUS tag set
    // — everything else (body, fields, changelog entries already posted) is
    // absorbed, so nothing re-sends or duplicates — and the task is re-queued so
    // the next sync recomputes exactly the tag delta that did not land. Replaying
    // it is safe: the tag ops above tolerate an already-applied op.
    const raw = readFileSync(path, 'utf-8');
    const withTags = tagOpsFailed ? renderWithBaseTags(raw, entry?.base_snapshot?.body ?? null) : raw;
    // A subtask move left to retry has not landed: the base keeps the old parent.
    const newBase = parentLinkPending ? withBaseParent(withTags, entry?.base_snapshot?.body ?? null) : withTags;
    this.ledger.updateTaskSync(slug, {
      last_synced_at: serverTime ?? entry?.last_synced_at ?? 0,
      base_snapshot: { hash: hashContent(newBase), body: newBase },
      localHash: hashContent(raw),
      pendingPush: tagOpsFailed || parentLinkPending,
      ...(remoteParent !== undefined ? { remote_parent: remoteParent } : {}),
      ...(refusedParent !== undefined ? { remote_parent_refused: refusedParent } : {}),
    });
    // NOTE: the push must NOT advance the global pull watermark (#185). The
    // watermark's contract is "I have PULLED everything up to T" — it gates
    // `date_updated_gt`. A push proves only "I WROTE at T", which is a different
    // fact. Advancing it here silently skipped every remote change older than our
    // own write that we had not pulled yet: teammate pushes at T1, we push at
    // T2 > T1 without pulling, and their task is excluded from every future delta
    // pull. Forever, with no error — the pull just reports `pulled 0`.
    //
    // Echo suppression (the reason this was here) does not need the watermark:
    // base_snapshot + localHash are written right above, so re-pulling our own
    // write merges to a no-op. Per-task `last_synced_at` stays — that IS per-task
    // bookkeeping, not the global pull gate.
    this.ledger.dequeueFor(slug, enqueueCutoff);
    // Re-queue AFTER the dequeue (which clears ops at or below `enqueueCutoff`),
    // so a tag delta that failed is actually retried instead of being dropped
    // together with the op that triggered this push.
    if (tagOpsFailed) {
      this.ledger.enqueue({ id: `tag-retry-${slug}-${enqueueCutoff}`, kind: 'push', slug, ts: enqueueCutoff + 1 });
    }
    // Same for a sub-task link that did not land: the queue re-selects the task.
    if (parentLinkPending && !tagOpsFailed) {
      this.ledger.enqueue({ id: `parent-retry-${slug}-${enqueueCutoff}`, kind: 'push', slug, ts: enqueueCutoff + 1 });
    }
  }

  /** ClickUp returns a task's comments 25 at a time, newest first. */
  private static readonly COMMENT_PAGE = 25;
  /** A push's duplicate check reads at most this many pages (1,000 comments). */
  private static readonly COMMENT_PAGES_MAX = 40;

  /**
   * Every comment on a task, as text: page by page with ClickUp's `start` /
   * `start_id` (the oldest comment of the page before). Stops on a short page, a
   * page with no comment not yet seen, or the page cap.
   */
  private async fetchTaskComments(adapter: ApiAdapter, remoteId: string): Promise<string[]> {
    const seen = new Set<string>();
    const out: string[] = [];
    let cursor: { start: string; start_id: string } | null = null;
    for (let page = 0; page < ClickUpTaskBackend.COMMENT_PAGES_MAX; page++) {
      const res: { comments?: ClickUpComment[] } = await adapter.request<{ comments?: ClickUpComment[] }>(
        'GET',
        `/task/${remoteId}/comment`,
        cursor ? { query: cursor } : undefined,
      );
      const batch = res.comments ?? [];
      const fresh = batch.filter((c) => !seen.has(c.id));
      for (const c of fresh) {
        seen.add(c.id);
        const text = (c.comment_text ?? '').trim();
        if (text) out.push(text);
      }
      const oldest = batch[batch.length - 1];
      if (batch.length < ClickUpTaskBackend.COMMENT_PAGE || fresh.length === 0 || !oldest?.date) break;
      cursor = { start: oldest.date, start_id: oldest.id };
    }
    return out;
  }

  // ── PULL (ClickUp → local) ────────────────────────────────────────────────

  /**
   * Delta pull: only tasks with `date_updated > watermark` (SERVER time) are
   * fetched. Each is merged into the mirror per the field-class rules:
   * changelog = comment union (conflict-free); scalars = LWW; prose = 3-way
   * with base_snapshot; missing base → ClickUp wins + local copy preserved
   * under state/.conflicts/ and surfaced. Nothing is ever silently lost.
   */
  protected async pullRemote(report: SyncReport): Promise<void> {
    const adapter = this.getAdapter();
    const listId = this.requireListId();
    const watermark = this.ledger.readSyncState().watermark;

    const remoteTasks: ClickUpTask[] = [];
    // When the watermark is null the delta fetch returns EVERYTHING — reuse
    // those ids for deletion reconciliation instead of fetching again.
    const fullSetIds: Set<string> | null = watermark === null ? new Set<string>() : null;
    for (let page = 0; ; page++) {
      const res = await adapter.request<{ tasks?: ClickUpTask[]; last_page?: boolean }>(
        'GET',
        `/list/${listId}/task`,
        {
          query: {
            page,
            include_closed: true,
            // A ClickUp subtask is left OUT of a list read unless asked for, so a
            // synced sub-task would read as remotely deleted without this.
            subtasks: true,
            ...(watermark !== null ? { date_updated_gt: watermark } : {}),
          },
        },
      );
      const batch = res.tasks ?? [];
      if (fullSetIds) for (const t of batch) fullSetIds.add(t.id);
      // Client-side watermark guard: the real API treats `date_updated_gt`
      // as >= (observed live), which would echo the newest task on every
      // pull forever. Filter strictly-greater here so convergence never
      // depends on the server's comparison semantics.
      remoteTasks.push(
        ...batch.filter((t) => {
          const ts = serverTimeMs(t.date_updated);
          return watermark === null || ts === null || ts > watermark;
        }),
      );
      if (res.last_page !== false || batch.length === 0) break;
    }

    // Top-level tasks before subtasks: a subtask new in this batch resolves its
    // parent through the map, so the parent has to be mapped first.
    remoteTasks.sort((a, b) => (a.parent ? 1 : 0) - (b.parent ? 1 : 0));

    const pendingDeletes = this.ledger.pendingDeleteRemoteIds();
    this.progress?.({ phase: 'pull', current: 0, total: remoteTasks.length });
    let pullDone = 0;
    // Poison-pill guard: the batch is NOT sorted by time, so anything this run
    // fails to ingest caps the watermark below its timestamp (see noteUnapplied).
    this.ledger.beginPullBatch(this.nowMs());
    for (let i = 0; i < remoteTasks.length; i++) {
      const remote = remoteTasks[i];
      // Long-pull heartbeat (see pushLocal). Aborting on lost ownership is safe:
      // every task we did not reach stays ABOVE the (capped) watermark and
      // re-fetches on the next delta pull.
      if (!this.ledger.touchSyncLock(this.nowMs())) {
        for (const left of remoteTasks.slice(i)) this.ledger.noteUnapplied(serverTimeMs(left.date_updated));
        report.errors.push('pull aborted: sync lock ownership lost mid-run (this process stalled and another sync took over) — remaining tasks re-fetch next pull.');
        break;
      }
      if (!pendingDeletes.has(remote.id)) { // deleted locally — do not resurrect
        try {
          await this.applyRemoteTask(remote, adapter, report);
        } catch (err) {
          // NOT ingested → the watermark may not pass it, or this task silently
          // drops out of every future delta pull.
          this.ledger.noteUnapplied(serverTimeMs(remote.date_updated));
          report.errors.push(`pull ${remote.id}: ${(err as Error).message ?? err}`);
        }
      }
      this.progress?.({ phase: 'pull', current: ++pullDone, total: remoteTasks.length });
    }
    // A failure discovered AFTER a newer task already advanced the watermark has
    // to pull it back down — do that once, at the end of the batch.
    this.ledger.enforceUnappliedFloor();

    // ── Remote-deletion reconciliation ──────────────────────────────────────
    // A deleted remote task produces NO delta event — it just vanishes from
    // the list. Diff the id-map against the FULL remote id set; any mapped
    // task missing remotely was deleted on the remote side.
    await this.reconcileRemoteDeletions(adapter, listId, pendingDeletes, report, fullSetIds);
  }

  protected async reconcileRemoteDeletions(
    adapter: ApiAdapter,
    listId: string,
    pendingDeletes: Set<string>,
    report: SyncReport,
    knownFullSet: Set<string> | null,
  ): Promise<void> {
    const map = this.ledger.readMap();
    if (map.length === 0) return;

    // Request budget: the sweep is FREE when the delta already fetched the
    // full set (null watermark); otherwise it runs at most once per 2 minutes
    // (deletions are rare; commit-hook bursts collapse to one sweep).
    let remoteIds: Set<string>;
    if (knownFullSet) {
      remoteIds = knownFullSet;
    } else {
      const last = this.ledger.readThrottle('lastReconcileAt');
      if (last !== null && this.nowMs() - last < ClickUpTaskBackend.RECONCILE_MS) return;
      // Full id sweep — if ANY page fails, skip reconciliation entirely: a
      // partial set must never be read as "everything else was deleted".
      remoteIds = new Set<string>();
      try {
        for (let page = 0; ; page++) {
          const res = await adapter.request<{ tasks?: ClickUpTask[]; last_page?: boolean }>(
            'GET',
            `/list/${listId}/task`,
            { query: { page, include_closed: true, subtasks: true } },
          );
          const batch = res.tasks ?? [];
          for (const t of batch) remoteIds.add(t.id);
          if (res.last_page !== false || batch.length === 0) break;
        }
      } catch {
        return; // offline / flaky — try again next sync
      }
    }
    this.ledger.writeThrottle('lastReconcileAt', this.nowMs());

    // TARGET SWITCH, not a remote deletion. While a remap is pending, a map entry
    // that points at the OLD container's remote id is absent from the NEW one
    // because the target moved — not because the user deleted a task. This sweep
    // now runs against an AUTHORITATIVE full remote set (a switch nulls the
    // watermark, so `knownFullSet` is populated), so once we finish the loop the
    // stale mappings are resolved and the intent can be cleared.
    const remapMode = this.ledger.pendingContainerRemap();

    for (const entry of map) {
      if (remoteIds.has(entry.remoteId)) continue;
      if (pendingDeletes.has(entry.remoteId)) continue; // our own deletion in flight

      // Deleting the mirror here would nuke every task the moment the target is
      // repointed (via `--keep`, the dashboard config PATCH, or a hand-edited
      // config). Instead we KEEP the file and drop only the stale mapping/sync
      // state; this same sync's push re-creates the task in the new container
      // (migrate semantics), so the `--keep`-but-wrong / dashboard / hand-edit
      // paths all become non-destructive. Genuinely-moved tasks (`--keep`
      // truthful) keep the same remote id, so they ARE present in the new
      // container and never reach this branch.
      if (remapMode) {
        this.ledger.removeMapping(entry.slug);
        this.ledger.removeTaskSync(entry.slug);
        this.ledger.dequeueFor(entry.slug, Number.MAX_SAFE_INTEGER);
        report.mirrorRemapped++;
        report.warnings.push(
          `task '${entry.slug}' was mapped to the previous sync target and is not in the new one — its local mirror is KEPT and will be re-created in the new container on this sync's push (not deleted).`,
        );
        continue;
      }

      const path = this.taskPath(entry.slug);

      try {
        if (existsSync(path)) {
          // Never silently lose local edits: if the mirror moved since the
          // last sync, preserve a copy before honoring the remote deletion.
          const raw = readFileSync(path, 'utf-8');
          const syncEntry = this.ledger.taskSync(entry.slug);
          const localChanged = !syncEntry?.localHash || hashContent(raw) !== syncEntry.localHash;
          if (localChanged) {
            const savedTo = this.saveConflictCopy(entry.slug, raw, null);
            report.conflicts.push({ slug: entry.slug, savedTo, reason: 'remote_deleted' });
          }
          // Even an unchanged mirror is unrecoverable once removed (gitignored).
          this.ledger.backupMirror(entry.slug, raw);
          this.applyingRemote = true;
          try {
            await super.delete(entry.slug);
          } finally {
            this.applyingRemote = false;
          }
        }
        this.ledger.removeMapping(entry.slug);
        this.ledger.removeTaskSync(entry.slug);
        this.ledger.dequeueFor(entry.slug, Number.MAX_SAFE_INTEGER);
        report.mirrorDeleted++;

        // Consolidation must see outside deletions too.
        try {
          recordDashboardChange(this.contextRoot, {
            entity: 'task',
            action: 'delete',
            target: `state/${entry.slug}.md`,
            summary: `Remote sync deleted task '${entry.slug}' (removed on ${this.name})`,
          });
        } catch { /* the journal must never break a sync */ }
      } catch (err) {
        report.errors.push(`reconcile ${entry.slug}: ${(err as Error).message ?? err}`);
      }
    }

    // The stale mappings from the switch are now resolved against an authoritative
    // remote set — clear the intent so ordinary remote deletions reconcile normally
    // again on the next sync.
    if (remapMode) this.ledger.clearPendingContainerRemap();
  }

  protected async applyRemoteTask(
    remote: ClickUpTask,
    adapter: ApiAdapter,
    report: SyncReport,
  ): Promise<void> {
    const remoteTime = serverTimeMs(remote.date_updated);

    // ECHO GATE (#185) — skip a remote state we ourselves just wrote.
    //
    // Echo suppression used to ride on the GLOBAL pull watermark: the push
    // advanced it past its own writes so the next delta pull wouldn't see them.
    // That silently dropped a COLLABORATOR's older, unpulled change out of every
    // future pull — their task's date_updated sat below a watermark our own push
    // had jumped. Suppression has to be per-task, because "I wrote this task at
    // T" is a fact about ONE task, not about the whole list.
    //
    // `last_synced_at` is the server time of the remote state we last ingested or
    // wrote for THIS task, so `remoteTime <= last_synced_at` means we are looking
    // at our own write (or a state already merged). A real edit by someone else
    // always advances date_updated beyond it. Cheap, precise, and it lets the
    // watermark go back to meaning only "I have pulled everything up to T".
    const known = this.ledger.slugForRemoteId(remote.id);
    if (known !== null && remoteTime !== null) {
      const seenAt = this.ledger.taskSync(known)?.last_synced_at ?? 0;
      if (seenAt > 0 && remoteTime <= seenAt) {
        this.ledger.advanceWatermark(remoteTime);
        return; // not a change — never count or journal our own echo
      }
    }

    // PROVENANCE (#177) — a shared list pulls every project's rows. `foreign` is
    // set when the row's `dcproject:` stamp names ANOTHER project; null for a
    // native or unstamped row. Under `scope: 'project'` a foreign row is skipped
    // outright (never imported); otherwise it is imported but marked so it is
    // visibly foreign in the snapshot and `tasks list`.
    const remoteTagNames = (remote.tags ?? []).map((t) => t.name).filter(Boolean);
    const foreign = foreignProjectOf(remoteTagNames, this.myProjectId());
    if (foreign && this.config?.clickup?.scope === 'project') {
      // Skip WITHOUT advancing the watermark: the global watermark must never
      // jump on a row we didn't ingest, or an older unpulled native task could
      // slip below it. Re-seen next delta pull, skipped again — cheap (no fetch).
      return;
    }

    const commentsRes = await adapter.request<{ comments?: ClickUpComment[] }>(
      'GET',
      `/task/${remote.id}/comment`,
    );
    const remoteEntries = (commentsRes.comments ?? [])
      .map((c) => (c.comment_text ?? '').trim())
      .filter(Boolean);

    const { tags: remoteTags, version: remoteVersion } = tagsFromClickUp(remote.tags, this.knownVersions());
    // The `dc:<key>` tag carries a DECLARED sub-status the list status itself
    // cannot express; it only wins while it still agrees with that list status,
    // so a human's move in ClickUp always beats a stale tag.
    let remoteStatus = resolveStatusFromClickUp(
      remote.status?.status,
      (remote.tags ?? []).map((t) => t.name).filter(Boolean),
      this.statusDefs(),
    );
    const remotePriority = priorityFromClickUp(remote.priority);
    const remoteDesc = (remote.description ?? '').replace(/\r\n/g, '\n').trim();
    const remoteDue = dueDateFromClickUp(remote.due_date);
    const remoteStart = startDateFromClickUp(remote.start_date);
    // Every remote assignee maps back to a person:<slug> tag (sorted + deduped
    // for order-stable merges). dreamcontext leans on person tags, not a single
    // assignee field, so the full set round-trips.
    const remoteAssignees: string[] = [
      ...new Set(
        (remote.assignees ?? []).map(
          (a) =>
            this.slugForMemberId(String(a.id)) ??
            memberSlug(String(a.username ?? a.id)),
        ),
      ),
    ].sort();

    let slug = this.ledger.slugForRemoteId(remote.id);

    // FALLBACK MATCH (#204) — the map entry for this remote task is missing
    // (e.g. a team-merge conflict on `.tasks-map.json`), but the local mirror
    // may still exist. Re-link by exact name before falling through to the
    // create-new path, so a lost mapping re-links instead of duplicating.
    //
    // GUARD: `pull` runs BEFORE `push` (see `sync()`), so a freshly-created,
    // never-synced local task has no map entry either — the matcher's only
    // exclusion (claimed by a DIFFERENT remoteId) can't see it. Without this
    // guard, an unrelated remote task that merely shares its name would get
    // re-linked to it, 3-way-merging two unrelated tasks' content (base null)
    // and binding future pushes to the wrong remote. A genuine #204 orphan
    // corrupts the COMMITTED `.tasks-map.json` but leaves the machine-local
    // `.tasks-sync.json` intact, so only accept the match when the candidate
    // has PRIOR sync history on this machine (`taskSync().base_snapshot` set)
    // — a never-synced creation has none and safely falls through to `-N`.
    if (!slug) {
      const match = matchLocalTaskForRemote(this.ledger, this.liveTaskDescriptors(), {
        remoteId: remote.id,
        name: remote.name,
      });
      if (match && this.ledger.taskSync(match.slug)?.base_snapshot) {
        slug = match.slug;
        this.ledger.recordMapping({ slug: match.slug, dcId: match.dcId, backend: this.name, remoteId: remote.id });
        try {
          recordDashboardChange(this.contextRoot, {
            entity: 'task',
            action: 'update',
            target: `state/${slug}.md`,
            summary: `Re-linked orphaned mirror '${slug}' to remote task (${this.name}) — .tasks-map.json entry was missing`,
          });
        } catch { /* the journal must never break a sync */ }
      }
    }

    if (!slug || !existsSync(this.taskPath(slug))) {
      // NEW remote task (or vanished mirror) → create the mirror file.
      //
      // REBUILD, not create: when the mapping survived but the FILE is gone, the
      // remote payload alone cannot restore the task's local-only fields
      // (`objectives:` above all) — no remote carries them. The ledger still
      // holds the last synced bytes of that exact mirror, so rebuild from BOTH.
      const rebuiltFrom = slug ? localOnlyFieldsFromSnapshot(this.ledger.taskSync(slug)?.base_snapshot?.body) : {};
      slug = slug ?? this.uniqueSlugFor(remote.name);
      // A ClickUp subtask lands as a sub-task of its parent's mirror, never as a
      // new top-level task.
      const linked = this.pulledParentFor(slug, remote, null, undefined, undefined, report);
      const fm: Record<string, unknown> = {
        id: generateId('task'),
        name: remote.name,
        description: remote.name,
        priority: remotePriority,
        urgency: 'medium',
        status: remoteStatus,
        created_at: dateOf(serverTimeMs(remote.date_created) ?? remoteTime),
        updated_at: dateOf(remoteTime),
        tags: withPersonTags(remoteTags, remoteAssignees),
        parent_task: linked,
        related_feature: null,
        version: remoteVersion,
        rice: null,
        start_date: remoteStart,
        due_date: remoteDue,
        created_by: 'clickup',
        updated_by: 'clickup',
        // Foreign provenance (#177): only present when the row belongs to another
        // project sharing this list — never on native rows, so `tasks list` and
        // the snapshot stay clean for the common single-project case.
        ...(foreign ? { source_project: foreign } : {}),
        ...rebuiltFrom,
      };
      if (Object.keys(rebuiltFrom).length > 0) {
        report.warnings.push(
          `pull ${slug}: the local mirror file was missing and has been REBUILT from ${this.name} — ` +
          `local-only field(s) ${Object.keys(rebuiltFrom).sort().join(', ')} were restored from the last sync snapshot ` +
          `(the remote does not carry them; verify them before relying on the task).`,
        );
      }
      const written = this.writeMirror(slug, fm, remoteDesc, remoteEntries);
      this.ledger.recordMapping({ slug, dcId: fm.id as string, backend: this.name, remoteId: remote.id });
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? 0,
        base_snapshot: { hash: hashContent(written), body: written },
        localHash: hashContent(written),
        pendingPush: false,
        ...(remote.parent !== undefined ? { remote_parent: remote.parent ?? null } : {}),
      });
      this.ledger.advanceWatermark(remoteTime);
      report.pulled++;
      // Remote-originated changes must reach consolidation too: tasks are
      // editable from outside, so the sleep ledger journals every pull.
      try {
        recordDashboardChange(this.contextRoot, {
          entity: 'task',
          action: 'create',
          target: `state/${slug}.md`,
          summary: `Remote sync created task '${slug}' (from ${this.name})`,
        });
      } catch { /* the journal must never break a sync */ }
      return;
    }

    // EXISTING mirror → merge.
    const path = this.taskPath(slug);
    const entry = this.ledger.taskSync(slug);
    const localRaw = readFileSync(path, 'utf-8');
    const local = (await this.getLocal(slug))!;
    const localChanged = entry?.localHash ? hashContent(localRaw) !== entry.localHash : true;
    const localChangedAt = entry?.lastLocalChangeAt ?? null;

    const base = entry?.base_snapshot?.body ?? null;
    const baseParsed = base !== null ? matter(base) : null;
    const baseFm = (baseParsed?.data ?? null) as Record<string, unknown> | null;
    const baseDesc = baseParsed ? bodyToDescription(baseParsed.content.trim()).trim() : null;
    const baseTagInfo = baseFm
      ? {
          tags: stripPersonTags(((baseFm.tags as string[]) ?? [])),
          version: (baseFm.version as string | null) ?? null,
          assignees: assigneeSlugsOf(baseFm, ((baseFm.tags as string[]) ?? [])),
        }
      : null;

    // ── changelog: union (conflict-free by construction) ──
    const localEntries = splitChangelogEntries(local.changelog);
    const mergedEntries = unionChangelog(localEntries, remoteEntries);
    const localOnlyEntries = changelogEntriesMissingFrom(localEntries, remoteEntries);

    // ── prose: 3-way with base; missing base → ClickUp wins + conflict copy ──
    const localDesc = bodyToDescription(local.body).trim();
    let mergedDesc = remoteDesc;
    let proseLocalKept = false;
    const conflicts: Array<'missing_base' | 'both_changed'> = [];

    if (!localChanged) {
      mergedDesc = remoteDesc;
    } else if (baseDesc === null) {
      if (localDesc !== remoteDesc) {
        conflicts.push('missing_base');
      }
      mergedDesc = remoteDesc;
    } else {
      const res = merge3Bodies(baseDesc, localDesc, remoteDesc);
      mergedDesc = res.merged.trim();
      proseLocalKept = res.localChangesKept;
      if (res.conflictSections.length > 0) conflicts.push('both_changed');
    }

    // Status equivalence: when the remote raw status is exactly what WE would
    // push for the local status (e.g. local `in_review` mapped onto a list
    // without a review status as "in progress"), the remote did not really
    // move — don't let the folded value overwrite the richer local one.
    const remoteRawStatus = remote.status?.status ? foldAscii(remote.status.status) : null;
    const wouldPush = statusToClickUp(local.status, this.ledger.readListStatuses(), this.statusDefs());
    if (remoteRawStatus !== null && wouldPush !== null && foldAscii(wouldPush) === remoteRawStatus) {
      remoteStatus = local.status;
    }

    // ── scalars: last-write-wins (server time vs recorded local mutation) ──
    const scalar = <T,>(baseV: T | undefined, localV: T, remoteV: T) =>
      mergeScalar(baseV, localV, remoteV, localChanged ? localChangedAt : null, remoteTime);

    const statusM = scalar(baseFm?.status as string | undefined, local.status, remoteStatus);
    const priorityM = scalar(baseFm?.priority as string | undefined, local.priority, remotePriority);
    const nameM = scalar(baseFm?.name as string | undefined, local.name, remote.name);
    const tagsM = scalar(baseTagInfo?.tags, stripPersonTags(local.tags), remoteTags);
    const versionM = scalar(baseTagInfo?.version, local.version, remoteVersion);
    // assignees are ClickUp-authoritative; the local mirror still wins when the
    // remote side did not move (a pending local assignment awaiting push). The
    // whole SET is merged LWW (slugs sorted → order-stable JSON equality).
    const assigneeM = scalar(
      baseTagInfo?.assignees,
      assigneeSlugsOf(local.raw, local.tags),
      remoteAssignees,
    );

    // ── custom fields: decode remote values, per-field LWW like other scalars ──
    const bindings = this.fieldBindings();
    const remoteFields = (remote.custom_fields ?? []) as unknown as ClickUpFieldValue[];
    const fieldWinners: Array<{ key: string; value: string | number | null; winner: 'local' | 'remote' | 'none' }> = [];
    const remoteFieldState: Record<string, string | number | null> = {};
    for (const binding of bindings) {
      if (!isPullable(binding)) continue;
      const rf = remoteFields.find((f) => f.id === binding.field.id);
      if (!rf) continue; // task payload didn't carry the field
      const remoteVal = decodeFieldValue(rf, binding);
      remoteFieldState[binding.key] = remoteVal;
      const localVal = localFieldValue(local.raw, binding.key);
      const baseVal = baseFm ? localFieldValue(baseFm, binding.key) : undefined;
      const merged = scalar(baseVal, localVal, remoteVal);
      fieldWinners.push({ key: binding.key, value: merged.value, winner: merged.winner });
    }

    const dueM = scalar(
      ((baseFm?.due_date as string | null | undefined) ?? null) as string | null,
      ((local.raw.due_date as string | null | undefined) ?? null),
      remoteDue,
    );
    const startM = scalar(
      ((baseFm?.start_date as string | null | undefined) ?? null) as string | null,
      ((local.raw.start_date as string | null | undefined) ?? null),
      remoteStart,
    );

    const scalarResults = [statusM, priorityM, nameM, tagsM, versionM, assigneeM, dueM, startM];
    const anyLocalWin = scalarResults.some((r) => r.winner === 'local')
      || fieldWinners.some((r) => r.winner === 'local');
    const anyRemoteWin = scalarResults.some((r) => r.winner === 'remote')
      || fieldWinners.some((r) => r.winner === 'remote');
    const remoteAddedEntries = mergedEntries.length > localEntries.length;
    const remoteContributed = anyRemoteWin || remoteAddedEntries || mergedDesc !== localDesc;

    // ── conflicts: preserve the losing local copy, surface it ──
    for (const reason of conflicts) {
      const savedTo = this.saveConflictCopy(slug, localRaw, remoteTime);
      report.conflicts.push({ slug, savedTo, reason });
    }

    // ── write the merged mirror ──
    const fm: Record<string, unknown> = {
      ...local.raw,
      name: nameM.value,
      status: statusM.value,
      priority: priorityM.value,
      tags: withPersonTags(tagsM.value, assigneeM.value),
      version: versionM.value,
      // Product rule: backlog ⇒ undated (applies to remote-originated state too).
      start_date: tagsM.value.some((t) => t.toLowerCase() === BACKLOG_TAG) ? null : startM.value,
      due_date: tagsM.value.some((t) => t.toLowerCase() === BACKLOG_TAG) ? null : dueM.value,
      updated_at: remoteContributed && remoteTime !== null ? dateOf(remoteTime) : local.updated_at,
      // updated_by records the WINNER of the merge.
      updated_by: anyRemoteWin || conflicts.length > 0
        ? 'clickup'
        : (local.raw.updated_by ?? null),
    };
    // Lean on person tags: a legacy single `assignee` field (spread from
    // local.raw) is folded into the tag set above, so drop it from the mirror.
    delete fm.assignee;
    // Apply custom-field winners (rice subfields rebuild the block — score
    // is always recomputed locally, never trusted from the remote).
    const ricePatch: RiceInput = {};
    let riceTouched = false;
    const customPatch: Record<string, string | number | null> = {};
    for (const fw of fieldWinners) {
      if ((RICE_KEYS as string[]).includes(fw.key)) {
        if (fw.value !== localFieldValue(local.raw, fw.key as never)) riceTouched = true;
        (ricePatch as Record<string, unknown>)[fw.key] = fw.value ?? undefined;
        continue;
      }
      if (fw.key === 'version') {
        fm.version = fw.value; // a bound version FIELD outranks the version tag
        continue;
      }
      if (!BUILTIN_FIELD_KEYS.has(fw.key)) {
        customPatch[fw.key] = fw.value; // override-declared custom field
        continue;
      }
      fm[fw.key] = fw.value;
    }
    if (riceTouched) {
      fm.rice = mergeRice(normalizeRice(local.raw.rice), ricePatch);
    }
    if (Object.keys(customPatch).length > 0) {
      fm.custom_fields = {
        ...((local.raw.custom_fields as Record<string, unknown>) ?? {}),
        ...customPatch,
      };
    }

    // LOCAL-ONLY GUARD — the merge may only author the fields this sync maps:
    // the static remote-owned set PLUS whatever the list's bound custom fields
    // actually carried this time (ClickUp can bind `description`,
    // `related_feature`, `rice`, … — clearing one of THOSE from the remote is a
    // legitimate merge outcome). Everything else — `objectives:` first — has no
    // remote representation, and `state/` is gitignored, so a field dropped here
    // is gone for good. Restore it AND name it, so a mapping regression is loud.
    const boundKeys = fieldWinners.map((fw) =>
      (RICE_KEYS as string[]).includes(fw.key) ? 'rice'
        : BUILTIN_FIELD_KEYS.has(fw.key) ? fw.key
        : 'custom_fields');
    const guarded = preserveLocalOnlyFields(local.raw, fm, boundKeys);
    for (const key of guarded.rescued) fm[key] = guarded.fm[key];
    if (guarded.rescued.length > 0) {
      report.warnings.push(
        `pull ${slug}: local-only field(s) ${guarded.rescued.sort().join(', ')} would have been dropped by the ` +
        `${this.name} merge and were preserved — these have no remote representation; please report this.`,
      );
    }
    // The sub-task link is the one local field ClickUp DOES carry (a subtask's
    // `parent`); it moves only when ClickUp moved it (subtask-link.ts).
    fm.parent_task = this.pulledParentFor(
      slug,
      remote,
      local.parent_task ?? null,
      baseFm ? ((baseFm.parent_task as string | null | undefined) ?? null) : undefined,
      entry?.remote_parent,
      report,
    );

    // The mirror is about to be rewritten with remote-derived content and has no
    // git history to fall back on — keep the pre-pull bytes first. Only when the
    // bytes actually MOVE: a no-op merge writing a copy of itself would push a
    // real backup out of the keep window.
    const rendered = this.renderMirror(fm, mergedDesc, mergedEntries);
    if (rendered !== localRaw) this.ledger.backupMirror(slug, localRaw);
    const written = this.writeMirrorContent(slug, rendered);

    // ── bookkeeping: base reflects the REMOTE state so surviving local
    //    changes still diff (and push) against it. ──
    // A local re-parent waiting to push: the base keeps the OLD parent, so a second
    // pull before the push still sees the move as local (same rule as GitHub).
    const parentPending = this.pullParentPending;
    const keptLocal = anyLocalWin || proseLocalKept || localOnlyEntries.length > 0 || parentPending;
    if (keptLocal) {
      const remoteFmOverrides: Record<string, unknown> = {};
      const remoteCustom: Record<string, unknown> = {};
      let remoteRice = normalizeRice(fm.rice);
      for (const [key, value] of Object.entries(remoteFieldState)) {
        if ((RICE_KEYS as string[]).includes(key)) {
          remoteRice = mergeRice(remoteRice, { [key]: value ?? undefined } as RiceInput);
        } else if (key === 'version') {
          remoteFmOverrides.version = value;
        } else if (!BUILTIN_FIELD_KEYS.has(key)) {
          remoteCustom[key] = value;
        } else {
          remoteFmOverrides[key] = value;
        }
      }
      const remoteCustomOverride = Object.keys(remoteCustom).length > 0
        ? { custom_fields: { ...((fm.custom_fields as Record<string, unknown>) ?? {}), ...remoteCustom } }
        : {};
      const remoteRender = this.renderMirror(
        { ...fm, ...(parentPending ? { parent_task: (baseFm?.parent_task as string | null | undefined) ?? null } : {}), name: remote.name, status: remoteStatus, priority: remotePriority, tags: withPersonTags(remoteTags, remoteAssignees), version: remoteVersion, start_date: remoteTags.some((t) => t.toLowerCase() === BACKLOG_TAG) ? null : remoteStart, due_date: remoteTags.some((t) => t.toLowerCase() === BACKLOG_TAG) ? null : remoteDue, ...remoteFmOverrides, ...remoteCustomOverride, rice: remoteRice },
        remoteDesc,
        remoteEntries,
      );
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? entry?.last_synced_at ?? 0,
        base_snapshot: { hash: hashContent(remoteRender), body: remoteRender },
        localHash: hashContent(remoteRender),
        pendingPush: true,
        ...(remote.parent !== undefined ? { remote_parent: remote.parent ?? null } : {}),
      });
    } else {
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? entry?.last_synced_at ?? 0,
        base_snapshot: { hash: hashContent(written), body: written },
        localHash: hashContent(written),
        pendingPush: false,
        ...(remote.parent !== undefined ? { remote_parent: remote.parent ?? null } : {}),
      });
      this.ledger.dequeueFor(slug, this.nowMs());
    }

    this.ledger.advanceWatermark(remoteTime);
    report.pulled++;

    // Journal what the REMOTE changed (winners only) into the sleep ledger —
    // consolidation has to see outside edits exactly like dashboard edits.
    try {
      const remoteFieldChanges: FieldChange[] = [];
      const namedScalars: Array<[string, { winner: string; value: unknown }, unknown]> = [
        ['status', statusM, local.status],
        ['priority', priorityM, local.priority],
        ['name', nameM, local.name],
        ['tags', tagsM, stripPersonTags(local.tags)],
        ['version', versionM, local.version],
        ['assignees', assigneeM, assigneeSlugsOf(local.raw, local.tags)],
        ['due_date', dueM, (local.raw.due_date as string | null | undefined) ?? null],
        ['start_date', startM, (local.raw.start_date as string | null | undefined) ?? null],
      ];
      for (const [field, merged, from] of namedScalars) {
        if (merged.winner === 'remote') {
          remoteFieldChanges.push({
            field,
            from: from as FieldChange['from'],
            to: merged.value as FieldChange['to'],
          });
        }
      }
      for (const fw of fieldWinners) {
        if (fw.winner === 'remote') {
          remoteFieldChanges.push({
            field: fw.key,
            from: localFieldValue(local.raw, fw.key as never) as FieldChange['from'],
            to: fw.value as FieldChange['to'],
          });
        }
      }
      if (remoteAddedEntries) {
        remoteFieldChanges.push({ field: 'changelog', from: null, to: null });
      }
      if (mergedDesc !== localDesc) {
        remoteFieldChanges.push({ field: 'body', from: null, to: null });
      }

      if (remoteFieldChanges.length > 0) {
        const fieldNames = remoteFieldChanges.map((f) => f.field).join(', ');
        // With `fields` set, the ledger coalesces + rebuilds the summary from
        // the net field diffs — exactly what consolidation needs to read.
        recordDashboardChange(this.contextRoot, {
          entity: 'task',
          action: 'update',
          target: `state/${slug}.md`,
          field: fieldNames,
          fields: remoteFieldChanges,
          summary: `Remote sync updated task '${slug}' (${fieldNames})`,
        });
      }
      if (conflicts.length > 0) {
        // Conflicts get their own entry (no `fields`) so the pointer to the
        // preserved copy survives verbatim into the sleep ledger.
        recordDashboardChange(this.contextRoot, {
          entity: 'task',
          action: 'update',
          target: `state/${slug}.md`,
          field: 'conflict',
          summary: `Remote sync conflict on '${slug}' (${conflicts.join(', ')}) — ClickUp version kept, local copy preserved under state/.conflicts/`,
        });
      }
    } catch { /* the journal must never break a sync */ }
  }

  // ── Reconcile passes (#78 assignees, #184 version) ────────────────────────

  /**
   * EVERY task on the list, paged. Memoised for the life of the backend so the
   * assignee (#78) and version (#184) reconcile passes of one sync share a single
   * full fetch — this is the expensive call that makes `--reconcile` opt-in, and
   * paying it twice for two facets of the same payload would be waste.
   */
  private remoteListMemo: ClickUpTask[] | null = null;
  private async fetchAllRemote(adapter: ApiAdapter, listId: string): Promise<ClickUpTask[]> {
    if (this.remoteListMemo) return this.remoteListMemo;
    const all: ClickUpTask[] = [];
    for (let page = 0; ; page++) {
      const res = await adapter.request<{ tasks?: ClickUpTask[]; last_page?: boolean }>(
        'GET',
        `/list/${listId}/task`,
        { query: { page, include_closed: true, subtasks: true } }, // closed tasks and subtasks drift too
      );
      const batch = res.tasks ?? [];
      all.push(...batch);
      if (res.last_page !== false || batch.length === 0) break;
    }
    this.remoteListMemo = all;
    return all;
  }

  /** remoteId → sorted person-slug assignee set, for EVERY task on the list. */
  private async fetchRemoteAssigneeMap(adapter: ApiAdapter, listId: string): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const t of await this.fetchAllRemote(adapter, listId)) {
      out.set(
        t.id,
        [...new Set(
          (t.assignees ?? []).map(
            (a) => this.slugForMemberId(String(a.id)) ?? memberSlug(String(a.username ?? a.id)),
          ),
        )].sort(),
      );
    }
    return out;
  }

  /**
   * Read-only assignee-drift scan (#78): mapped tasks whose remote assignee set
   * differs from local `person:` tags and that a `--reconcile` would safely heal
   * (remote moved, local did not — pending/diverged tasks are left for a normal
   * sync). Hits the network (full list fetch + a fresh member refresh).
   */
  async detectAssigneeDrift(): Promise<AssigneeDrift[]> {
    const adapter = this.getAdapter();
    const listId = this.requireListId();
    // Fresh id→slug mapping so a member assigned only in the ClickUp UI resolves.
    this.membersRefreshed = false;
    await this.refreshMembers(adapter, listId, true);
    const remoteMap = await this.fetchRemoteAssigneeMap(adapter, listId);

    const out: AssigneeDrift[] = [];
    for (const entry of this.ledger.readMap()) {
      const remote = remoteMap.get(entry.remoteId);
      if (remote === undefined) continue; // remote gone — deletion path owns it
      const local = await this.getLocal(entry.slug);
      if (!local) continue;
      const localAssignees = assigneeSlugsOf(local.raw, local.tags);
      const syncEntry = this.ledger.taskSync(entry.slug);
      const baseFm = syncEntry?.base_snapshot
        ? (matter(syncEntry.base_snapshot.body).data as Record<string, unknown>)
        : null;
      const baseAssignees = baseFm ? assigneeSlugsOf(baseFm, ((baseFm.tags as string[]) ?? [])) : null;
      if (planAssigneeHeal(localAssignees, baseAssignees, remote, !!syncEntry?.pendingPush) === 'heal') {
        out.push({ slug: entry.slug, local: localAssignees, remote });
      }
    }
    return out;
  }

  /**
   * Apply the assignee-drift heal: for each safely-healable task, replace its
   * `person:` tags with the remote set and re-baseline the ledger so the next
   * sync sees it as settled (no echo push, no re-pull). Idempotent.
   */
  protected async reconcileAssignees(report: SyncReport): Promise<void> {
    let drift: AssigneeDrift[];
    try {
      drift = await this.detectAssigneeDrift();
    } catch (err) {
      report.errors.push(`reconcile assignees: ${(err as Error).message ?? err}`);
      return;
    }
    for (const d of drift) {
      try {
        const local = await this.getLocal(d.slug);
        if (!local) continue;
        const newTags = withPersonTags(local.tags, d.remote);
        // Remote-origin write: applyingRemote suppresses the WAL/attribution so
        // the heal does not enqueue a push back at the remote we just read.
        this.applyingRemote = true;
        try {
          await super.updateFields(d.slug, {
            tags: newTags,
            updated_by: this.name,
            ...(local.raw.assignee != null ? { assignee: null } : {}),
          });
        } finally {
          this.applyingRemote = false;
        }
        const newRaw = readFileSync(this.taskPath(d.slug), 'utf-8');
        const entry = this.ledger.taskSync(d.slug);
        this.ledger.updateTaskSync(d.slug, {
          last_synced_at: entry?.last_synced_at ?? 0,
          base_snapshot: { hash: hashContent(newRaw), body: newRaw },
          localHash: hashContent(newRaw),
          pendingPush: false,
        });
        report.reconciled++;
        try {
          recordDashboardChange(this.contextRoot, {
            entity: 'task',
            action: 'update',
            target: `state/${d.slug}.md`,
            field: 'assignees',
            fields: [{ field: 'assignees', from: d.local, to: d.remote }],
            summary: `Reconciled assignees on '${d.slug}' from ${this.name} (${d.remote.map((s) => `person:${s}`).join(', ') || 'unassigned'})`,
          });
        } catch { /* the journal must never break a sync */ }
      } catch (err) {
        report.errors.push(`reconcile ${d.slug}: ${(err as Error).message ?? err}`);
      }
    }
  }

  // ── Version reconcile (#184) ──────────────────────────────────────────────

  /**
   * Adopt the remote `version:` tag for mapped tasks the delta pull cannot reach.
   *
   * A version label added in ClickUp AFTER a task was imported does not advance
   * that task's `date_updated` past the sync watermark in any way the delta pull
   * will revisit, so the version never lands locally — the task keeps `version:
   * null` and silently drops out of the Current Sprint board while ClickUp shows
   * it in the sprint. The only signal was noticing it missing (#184/#179).
   *
   * Deliberately conservative, mirroring the assignee heal: adopt ONLY where the
   * remote has a version and local does not. A local version that differs is real
   * divergence and belongs to the normal merge; a pending push must not be
   * clobbered by the value we just read. Idempotent.
   */
  protected async reconcileVersions(report: SyncReport): Promise<void> {
    let remote: ClickUpTask[];
    try {
      remote = await this.fetchAllRemote(this.getAdapter(), this.requireListId());
    } catch (err) {
      report.errors.push(`reconcile versions: ${(err as Error).message ?? err}`);
      return;
    }
    const known = this.knownVersions();
    const byId = new Map(remote.map((t) => [t.id, t]));

    for (const entry of this.ledger.readMap()) {
      const remoteTask = byId.get(entry.remoteId);
      if (!remoteTask) continue; // remote gone — the deletion path owns it
      try {
        const { version: remoteVersion } = tagsFromClickUp(remoteTask.tags, known);
        if (!remoteVersion) continue;
        const local = await this.getLocal(entry.slug);
        if (!local) continue;
        const localVersion = (local.raw.version as string | null | undefined) ?? null;
        if (localVersion !== null) continue; // local has a value — not ours to overwrite
        if (this.ledger.taskSync(entry.slug)?.pendingPush) continue; // local write in flight

        this.applyingRemote = true;
        try {
          await super.updateFields(entry.slug, { version: remoteVersion, updated_by: this.name });
        } finally {
          this.applyingRemote = false;
        }
        const newRaw = readFileSync(this.taskPath(entry.slug), 'utf-8');
        const syncEntry = this.ledger.taskSync(entry.slug);
        this.ledger.updateTaskSync(entry.slug, {
          last_synced_at: syncEntry?.last_synced_at ?? 0,
          base_snapshot: { hash: hashContent(newRaw), body: newRaw },
          localHash: hashContent(newRaw),
          pendingPush: false,
        });
        report.reconciled++;
        try {
          recordDashboardChange(this.contextRoot, {
            entity: 'task',
            action: 'update',
            target: `state/${entry.slug}.md`,
            field: 'version',
            fields: [{ field: 'version', from: null, to: remoteVersion }],
            summary: `Reconciled version on '${entry.slug}' from ${this.name} (${remoteVersion})`,
          });
        } catch { /* the journal must never break a sync */ }
      } catch (err) {
        report.errors.push(`reconcile version ${entry.slug}: ${(err as Error).message ?? err}`);
      }
    }
  }

  /** Read the mirror without any remote bookkeeping (super.get under a clear name). */
  /** Set by the last {@link pulledParentFor}: a local re-parent waiting to push was kept. */
  private pullParentPending = false;

  /** The `parent_task` a pulled task ends with (subtask-link.ts pulledParent). */
  protected pulledParentFor(
    slug: string,
    remote: ClickUpTask,
    localParent: string | null,
    baseParent: string | null | undefined,
    lastRemoteParent: string | null | undefined,
    report: SyncReport,
  ): string | null {
    const res = pulledParent({
      slug,
      localParent,
      baseParent,
      remoteParentId: remote.parent === undefined ? undefined : (remote.parent ?? null),
      lastRemoteParent,
      slugForRemoteId: (id) => this.ledger.slugForRemoteId(id),
      parentOfLocal: (s) => this.liveParentFor(s),
      hasLocalChildren: (s) => this.hasLiveChildren(s),
    });
    if (res.warning) report.warnings.push(res.warning);
    this.pullParentPending = res.localWins === true;
    return res.parent;
  }

  protected getLocal(slug: string): Promise<TaskData | null> {
    return super.get(slug);
  }

  protected uniqueSlugFor(name: string): string {
    const baseSlug = slugify(name) || 'task';
    let candidate = baseSlug;
    let n = 1;
    while (existsSync(this.taskPath(candidate))) {
      n++;
      candidate = `${baseSlug}-${n}`;
    }
    return candidate;
  }

  /** Compose a mirror file (frontmatter + prose body + Changelog section). */
  protected renderMirror(
    fm: Record<string, unknown>,
    desc: string,
    changelogEntries: string[],
  ): string {
    const changelog = changelogEntries.length > 0
      ? `## Changelog\n<!-- LIFO: newest at top -->\n\n${changelogEntries.join('\n\n')}\n`
      : '';
    const body = `${desc.trim()}\n${changelog ? `\n${changelog}` : ''}`;
    return matter.stringify(body, fm);
  }

  protected writeMirror(
    slug: string,
    fm: Record<string, unknown>,
    desc: string,
    changelogEntries: string[],
  ): string {
    return this.writeMirrorContent(slug, this.renderMirror(fm, desc, changelogEntries));
  }

  /** Write already-composed mirror bytes (callers that render first to diff them). */
  protected writeMirrorContent(slug: string, content: string): string {
    this.applyingRemote = true;
    try {
      writeFileSync(this.taskPath(slug), content, 'utf-8');
    } finally {
      this.applyingRemote = false;
    }
    return content;
  }

  /** Preserve a losing local copy under state/.conflicts/ — never silent loss. */
  protected saveConflictCopy(slug: string, localRaw: string, remoteTime: number | null): string {
    const dir = this.ledger.conflictsDir();
    mkdirSync(dir, { recursive: true });
    const stamp = remoteTime ?? this.nowMs();
    let path = join(dir, `${slug}-${stamp}.md`);
    let n = 1;
    while (existsSync(path)) {
      n++;
      path = join(dir, `${slug}-${stamp}-${n}.md`);
    }
    writeFileSync(path, localRaw, 'utf-8');
    return path;
  }
}

/** Epoch-ms (server time) → YYYY-MM-DD frontmatter date. */
function dateOf(ms: number | null): string {
  return new Date(ms ?? 0).toISOString().split('T')[0];
}

/**
 * The pushed mirror, but with `tags:` rolled back to the previous base snapshot.
 *
 * Used when a per-tag endpoint failed mid-push: everything else DID land and
 * must be absorbed by the new base (or the next push re-sends it and duplicates
 * changelog comments), while the tag set must keep diffing against what the
 * remote actually has, so the failed add/remove is recomputed and retried.
 * A missing/unparseable previous base leaves the tags as pushed — there is
 * nothing better to diff against, and the version/dcproject reconciliation
 * below still self-heals against the LIVE remote tag set.
 */
function renderWithBaseTags(raw: string, previousBase: string | null): string {
  if (!previousBase) return raw;
  try {
    const current = matter(raw);
    const baseTags = (matter(previousBase).data as Record<string, unknown>).tags;
    if (baseTags === undefined) return raw;
    return matter.stringify(current.content, { ...(current.data as Record<string, unknown>), tags: baseTags });
  } catch {
    return raw;
  }
}

/** Extract the changelog entries from a stored base-snapshot body. */
function changelogEntriesOfBody(body: string): string[] {
  const lines = body.split('\n');
  const section: string[] = [];
  let inChangelog = false;
  for (const line of lines) {
    const h = line.match(/^(#{2})\s+(.+)$/);
    if (h) {
      inChangelog = h[2].trim().toLowerCase() === 'changelog';
      continue;
    }
    if (inChangelog) section.push(line);
  }
  return splitChangelogEntries(section.join('\n'));
}

/** One pickable list, with its full workspace path (onboarding picker). */
export interface DiscoveredList {
  teamId: string;
  teamName: string;
  spaceId: string;
  spaceName: string;
  listId: string;
  listName: string;
  folderName?: string;
}

/**
 * Enumerate every list the token can see (workspaces → spaces → lists,
 * folderless + foldered). Used by the guided onboarding so nobody has to
 * hunt ids out of URLs. Explicit-command path — the request count
 * (1 + 2×spaces) is fine there.
 */
export async function discoverClickUpLists(
  token: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<DiscoveredList[]> {
  return discoverClickUpListsInternal(token, deps);
}

async function discoverClickUpListsInternal(
  token: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<DiscoveredList[]> {
  const adapter = new ApiAdapter({
    baseUrl: CLICKUP_BASE_URL,
    authHeaders: () => ({ Authorization: token }),
    fetchImpl: deps.fetchImpl,
  });
  const out: DiscoveredList[] = [];
  const teams = await adapter.request<{ teams?: Array<{ id: string; name?: string }> }>('GET', '/team');
  for (const team of teams.teams ?? []) {
    const spaces = await adapter.request<{ spaces?: Array<{ id: string; name?: string }> }>(
      'GET', `/team/${team.id}/space`,
    );
    for (const space of spaces.spaces ?? []) {
      const base = {
        teamId: String(team.id),
        teamName: team.name ?? String(team.id),
        spaceId: String(space.id),
        spaceName: space.name ?? String(space.id),
      };
      const folderless = await adapter.request<{ lists?: Array<{ id: string; name?: string }> }>(
        'GET', `/space/${space.id}/list`,
      );
      for (const l of folderless.lists ?? []) {
        out.push({ ...base, listId: String(l.id), listName: l.name ?? String(l.id) });
      }
      const folders = await adapter.request<{ folders?: Array<{ id: string; name?: string; lists?: Array<{ id: string; name?: string }> }> }>(
        'GET', `/space/${space.id}/folder`,
      );
      for (const f of folders.folders ?? []) {
        for (const l of f.lists ?? []) {
          out.push({ ...base, listId: String(l.id), listName: l.name ?? String(l.id), folderName: f.name });
        }
      }
    }
  }
  return out;
}

/**
 * Factory used by getTaskBackend(). Always returns the backend when
 * taskBackend=clickup — mirror reads/writes work offline; only sync() needs
 * the token/list and reports (never throws) when they are missing.
 */
export function createClickUpBackend(
  contextRoot: string,
  config: SetupConfig | null,
  deps: ClickUpBackendDeps = {},
): ClickUpTaskBackend {
  return new ClickUpTaskBackend(contextRoot, config, deps);
}
