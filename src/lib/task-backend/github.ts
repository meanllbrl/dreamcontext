import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import matter from 'gray-matter';
import { generateId, slugify } from '../id.js';
import type { SetupConfig } from '../setup-config.js';
import { outwardSyncBlocked } from '../outward-sync-gate.js';
import { ApiAdapter } from './api-adapter.js';
import { foldAscii } from '../fold-ascii.js';
import {
  bodyToIssueBody,
  composeIssueBody,
  capIssueProse,
  isCappedIssueProse,
  parseDatesBlock,
  stripDatesBlock,
  renderFieldsBlock,
  parseFieldsBlock,
  stripFieldsBlock,
  renderSubtasksBlock,
  parseSubtasksBlock,
  stripSubtasksBlock,
  issueNumberFromUrl,
  urlInRepo,
  deleteToGitHub,
  githubTimeMs,
  githubTimeIso,
  labelNamesOf,
  labelsFromGitHub,
  labelsToGitHub,
  splitChangelogEntries,
  statusFromGitHub,
  statusToGitHub,
  unknownDcLabels,
  DELETED_SENTINEL,
  type GitHubComment,
  type GitHubIssue,
} from './github-map.js';
import { recommendedLabels } from './github-fields.js';
import { isTerminal, statusSetFingerprint } from '../task-status.js';
import {
  ASSETS_BRANCH,
  assetRemotePath,
  assetRemoteUrl,
  extractImageRefs,
  isLocalImageRef,
  resolveLocalImagePath,
  rewriteImageRefs,
} from './github-assets.js';
import { sniffImageType } from '../image-sniff.js';
import { createHash } from 'node:crypto';
import { customFieldsFor, loadTaskOverride, type CustomFieldDef } from '../overrides.js';
import { recordDashboardChange, type FieldChange } from '../change-tracker.js';
import { resolveActor } from './identity.js';
import { writeGitHubToken, maskToken } from './secrets.js';
import { clearProjectGitHubDemotion, resolveGitHubCredential } from '../git-sync/auth-store.js';
import { GitHubAuthSession, githubApiAdapter, type GitHubAuthSessionDeps } from '../git-sync/token-fallback.js';
import { BACKLOG_TAG, LocalTaskBackend } from './local.js';
import { changelogEntriesMissingFrom, changelogEntriesToPost, merge3Bodies, mergeScalar, planAssigneeHeal, unionChangelog } from './merge.js';
import { localOnlyFieldsFromSnapshot, preserveLocalOnlyFields } from './local-only.js';
import { liveParentOf, parentsFirst, pulledParent, withBaseParent } from './subtask-link.js';
import { SyncLedger, hashContent, membersStale, reconcileRenamedTasks, matchLocalTaskForRemote } from './sync-state.js';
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
// Same shape as the ClickUp backend: a task carries any number of
// `person:<slug>` tags, and each maps to a GitHub assignee. On GitHub the
// member "id" is the login itself — so the slug→login resolution is just the
// member cache (collaborators), and an unknown login is skipped gracefully.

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
 * The assignee SET for a task: every `person:<slug>` tag plus the legacy single
 * `assignee` frontmatter field (back-compat). Sorted + de-duped for order-stable
 * JSON-equality merges.
 */
function assigneeSlugsOf(raw: Record<string, unknown> | null, tags: string[]): string[] {
  const set = new Set(personTagSlugs(tags));
  const legacy = (raw?.assignee as string | null | undefined) ?? null;
  if (legacy) set.add(legacy);
  return [...set].sort();
}

/**
 * Slug for a GitHub login. Ascii-folds before slugify so non-ascii logins fold
 * the same way ClickUp display names do — parity with `clickup.ts` memberSlug.
 */
export function memberSlug(name: string): string {
  return slugify(foldAscii(name));
}

/**
 * GitHub Issues task backend.
 *
 * Plain Issues over REST v3 via the generic ApiAdapter — NO GraphQL/Projects-v2
 * (that is a Tier-2 follow-up). Mirrors the ClickUp backend's architecture: the
 * gitignored `state/*.md` mirror is the read path, every local mutation lands in
 * the mirror first + enqueues a write-ahead op, and network I/O happens ONLY
 * inside `sync()`.
 *
 * The single behavioral divergence from ClickUp is delete: GitHub REST cannot
 * hard-delete an issue, so `delete()` SOFT-deletes by closing the issue as
 * `not_planned` (replayed from the WAL like every other op). Inbound, a
 * `not_planned` close removes the local mirror (soft-delete symmetry).
 */

export interface GitHubBackendDeps {
  /** Injectable adapter (tests use a mocked transport). */
  adapter?: ApiAdapter;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Injectable credential-session deps (tests record the flag writes and demotions). */
  authSessionDeps?: Partial<GitHubAuthSessionDeps>;
}


// GitHub's primary REST limit is 5000 requests/hour (~83/min). Pace BELOW it so
// a large burst self-throttles under the ceiling rather than tipping into
// secondary-rate-limit 403s at the window edge.
const GITHUB_RATE_PER_MINUTE = 80;
// Survive transient 429/5xx/secondary limits past the throttle. 5 attempts of
// exponential backoff (honouring Retry-After, handled in ApiAdapter).
const GITHUB_MAX_RETRIES = 5;
// GitHub's secondary rate limit punishes WRITE bursts independently of the
// per-minute ceiling above (observed: 4 content-creation ops queued during
// `sleep done` tripped it, needing 90s + 10min retries). Spacing writes by 1s
// self-throttles under that limit instead of hitting it and backing off.
const GITHUB_MIN_WRITE_INTERVAL_MS = 1000;

/** GitHub REST auth headers — Bearer token + the pinned API version. */
function githubAuthHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

interface SettleInput {
  slug: string;
  parentSlug: string | null;
  parentRemote: string | null;
  remoteId: string;
  issueId: number | undefined;
  /** What GitHub holds now (from the PATCH response, else the ledger). */
  remoteParent: string | null | undefined;
  /** The ledger's `remote_parent` BEFORE this push: what this machine last saw or wrote. */
  recordedParent: string | null | undefined;
  /** The ledger's `remote_parent_refused` (a push refusal: a parent id, or `unlink:<id>`). */
  refusedParent: string | null | undefined;
  /** The ledger's `remote_parent_unmirrored` (a parent the pull declined to mirror). */
  unmirrored: string | null | undefined;
  created: boolean;
  adapter: ApiAdapter;
  owner: string;
  repo: string;
  report: SyncReport;
}

interface SettleResult {
  remoteParent: string | null | undefined;
  pending: boolean;
  refused?: string | null;
  unmirrored?: null;
  viaList?: boolean;
  /** Drop the ledger's `remote_parent`: GitHub showed a parent we never recorded. */
  forget?: boolean;
}

/** A parent issue in ANOTHER repo of the owner: never mapped, never changed, never recorded. */
const FOREIGN_PARENT = '#foreign';

export class GitHubTaskBackend extends LocalTaskBackend {
  readonly name: string = 'github';

  protected readonly ledger: SyncLedger;
  private adapterInstance: ApiAdapter | null = null;
  /** Suppresses queue/attribution while sync() writes remote state into the mirror. */
  protected applyingRemote = false;

  constructor(
    protected readonly contextRoot: string,
    protected readonly config: SetupConfig | null,
    protected readonly deps: GitHubBackendDeps = {},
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

  private _userFieldDefs?: CustomFieldDef[];
  /** Override-declared custom fields targeting GitHub (cached per instance). */
  protected userFieldDefs(): CustomFieldDef[] {
    if (this._userFieldDefs === undefined) {
      const ov = loadTaskOverride(this.contextRoot);
      this._userFieldDefs = ov ? customFieldsFor(ov.customFields, 'github') : [];
    }
    return this._userFieldDefs;
  }

  /** `select` fields ride as `<key>:<value>` labels. */
  protected selectFieldDefs(): CustomFieldDef[] {
    return this.userFieldDefs().filter((d) => d.type === 'select');
  }

  /** text / number / date fields ride in the `<!-- dc:fields -->` body block. */
  protected bodyFieldDefs(): CustomFieldDef[] {
    return this.userFieldDefs().filter((d) => d.type !== 'select');
  }

  /** Read a custom-field value off raw task frontmatter (null when unset). */
  protected customFieldValue(raw: Record<string, unknown>, key: string): string | null {
    const cf = (raw.custom_fields ?? null) as Record<string, unknown> | null;
    const v = cf?.[key];
    if (v === undefined || v === null) return null;
    const s = String(v).trim();
    return s === '' || s === 'null' ? null : s;
  }

  protected getToken(): string | null {
    return this.authSession()?.token ?? null;
  }

  /** C2: the run's credential with the dead-token heal (C1 order for purpose `tasks`). */
  private session: GitHubAuthSession | null | undefined;
  protected authSession(): GitHubAuthSession | null {
    if (this.session === undefined) {
      const cred = resolveGitHubCredential({ projectRoot: this.projectRoot, purpose: 'tasks' });
      this.session = cred ? new GitHubAuthSession(cred, 'tasks', this.projectRoot, this.deps.authSessionDeps) : null;
    }
    return this.session;
  }

  /** True once GitHub refused the credential with a 401 nothing could heal (D7: stop the run). */
  protected authDead(): boolean {
    return this.session?.authDead === true;
  }

  protected getAdapter(): ApiAdapter {
    if (this.deps.adapter) return this.deps.adapter;
    if (!this.adapterInstance) {
      const session = this.authSession();
      if (!session) {
        throw new Error('No GitHub token: sign in with GitHub in Settings → GitHub.');
      }
      this.adapterInstance = githubApiAdapter({
        // Read per request: the session swaps to the sign-in after a heal.
        authHeaders: () => githubAuthHeaders(session.token),
        authObserver: {
          onSuccess: () => session.noteSuccess(),
          onReject: (kind) => session.handleReject(kind),
          onRetryReject: (kind) => session.handleRetryReject(kind === 'auth' || kind === 'forbidden' || kind === 'rate_limited' ? kind : 'other'),
          isDead: () => session.authDead,
        },
        ratePerMinute: GITHUB_RATE_PER_MINUTE,
        maxRetries: GITHUB_MAX_RETRIES,
        minWriteIntervalMs: GITHUB_MIN_WRITE_INTERVAL_MS,
        fetchImpl: this.deps.fetchImpl,
        now: this.deps.now,
        sleep: this.deps.sleep,
      });
    }
    return this.adapterInstance;
  }

  /** The configured `owner/repo` coordinates, or throw (analogous to requireListId). */
  protected requireRepo(): { owner: string; repo: string } {
    const owner = this.config?.github?.owner;
    const repo = this.config?.github?.repo;
    if (!owner || !repo) {
      throw new Error('No GitHub repo configured. Run `dreamcontext config github-repo <owner> <repo>`.');
    }
    return { owner, repo };
  }

  private issuesPath(owner: string, repo: string): string {
    return `/repos/${owner}/${repo}/issues`;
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

  /**
   * SOFT delete (the one divergence from ClickUp): drop every local trace now,
   * and enqueue a delete op carrying the remoteId. On replay the op closes the
   * issue as `not_planned` — GitHub REST cannot hard-delete, and a soft close
   * preserves issue history + reopenability.
   */
  async delete(slug: string, opts: { absorbedBy?: string; reason?: string } = {}): Promise<void> {
    const remoteId = this.ledger.remoteIdFor(slug);
    await super.delete(slug, opts);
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
    // Re-key the ledger (map + sync-state + queued ops) so the SAME issue is
    // matched by its stable dcId and UPDATED on next sync — never duplicated.
    if (newSlug !== slug && !this.applyingRemote) this.ledger.migrateSlug(slug, newSlug);
    return newSlug;
  }

  // ── Members (assignee candidates = repo collaborators) ────────────────────

  private membersRefreshed = false;

  private static readonly META_REFRESH_MS = 60 * 60 * 1000;
  private static readonly RECONCILE_MS = 2 * 60 * 1000;
  private static readonly LOCK_STALE_MS = 3 * 60 * 1000;

  /** Progress sink for the CURRENT sync() run only — see SyncOptions.onProgress. */
  protected progress: ((ev: SyncProgressEvent) => void) | null = null;

  /** GitHub's hard cap on an issue body (chars) — a longer POST/PATCH 422s. */
  private static readonly MAX_ISSUE_BODY_CHARS = 65_536;
  /** Head-room under the limit: GitHub counts characters, JS counts UTF-16 units. */
  private static readonly ISSUE_BODY_MARGIN = 1_024;

  /**
   * Best-effort collaborator cache refresh (1 GET). Throttled to once per hour
   * across processes; `force` (listMembers, provision) bypasses. Failure never
   * breaks sync. On GitHub the member "id" IS the login.
   */
  protected async refreshMembers(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    force = false,
  ): Promise<void> {
    if (this.membersRefreshed) return;
    if (!force) {
      const last = this.ledger.readThrottle('lastMetaRefreshAt');
      if (last !== null && this.nowMs() - last < GitHubTaskBackend.META_REFRESH_MS) {
        this.membersRefreshed = true;
        return;
      }
    }
    this.membersRefreshed = true;
    this.ledger.writeThrottle('lastMetaRefreshAt', this.nowMs());
    try {
      const collaborators = await this.fetchCollaborators(adapter, owner, repo);
      const map: Record<string, { id: string; name: string }> = {};
      for (const c of collaborators) {
        if (!c.login) continue;
        map[memberSlug(c.login)] = { id: c.login, name: c.login };
      }
      if (Object.keys(map).length > 0) this.ledger.writeMembers(map);
    } catch { /* collaborators are a convenience — never fail the sync */ }
  }

  private async fetchCollaborators(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
  ): Promise<Array<{ login: string; id?: number }>> {
    const out: Array<{ login: string; id?: number }> = [];
    for (let page = 1; ; page++) {
      const batch = await adapter.request<Array<{ login: string; id?: number }>>(
        'GET',
        `/repos/${owner}/${repo}/collaborators`,
        { query: { per_page: 100, page } },
      );
      const items = Array.isArray(batch) ? batch : [];
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }

  /**
   * Repo collaborators for the assignee picker. With a cached roster it answers from the cache
   * at once and refreshes it behind the answer (at most every five minutes, `MEMBERS_LIVE_MS`): the
   * picker is asked on every app open, and a live GitHub round trip plus two rewrites of the
   * sync state held the open. With no cache it waits for the live refresh; offline or
   * unconfigured it falls back to the cache rather than returning empty.
   */
  async listMembers(): Promise<RemoteMember[]> {
    const cached = () => Object.entries(this.ledger.readMembers())
      .map(([slug, m]) => ({ slug, id: m.id, name: m.name }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
    const refresh = async () => {
      try {
        const adapter = this.getAdapter();
        const { owner, repo } = this.requireRepo();
        this.membersRefreshed = false;
        await this.refreshMembers(adapter, owner, repo, true);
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

  /** Person slug → GitHub login (the cached collaborator login). */
  protected loginForSlug(slug: string): string | null {
    return this.ledger.readMembers()[slug]?.id ?? null;
  }

  /** GitHub login → person slug: the cached collaborator slug, else the folded login. */
  protected slugForLogin(login: string): string {
    for (const [slug, m] of Object.entries(this.ledger.readMembers())) {
      if (m.id === login) return slug;
    }
    return memberSlug(login);
  }

  /**
   * Create the recommended `dc:*` / convention labels that don't already exist
   * (GET labels → POST missing). Idempotent: an existing name is skipped.
   *
   * `{ dryRun: true }` reports what WOULD be created (`created`) vs what already
   * exists, creating NOTHING — the Settings preview.
   */
  async provisionRemote(opts?: { dryRun?: boolean }): Promise<{ created: string[]; existing: string[]; backfilled: number; errors: string[] }> {
    // A copied brain (or sync switched off) never creates labels on the real repo.
    const held = opts?.dryRun === true ? null : outwardSyncBlocked(dirname(this.contextRoot));
    if (held) return { created: [], existing: [], backfilled: 0, errors: [`skipped: ${held}.`] };
    const adapter = this.getAdapter();
    const { owner, repo } = this.requireRepo();
    const { created, existing, errors } = await this.createMissingLabels(adapter, owner, repo, opts?.dryRun === true);
    return { created, existing, backfilled: 0, errors };
  }

  /**
   * Label-creation core, shared by `provisionRemote` (the manual button) and
   * `sync()` (auto-provision). Lists the repo labels (GET) then POSTs the
   * missing recommended ones. `dryRun` reports the delta without POSTing. Safe to
   * call from inside `sync()` (no nested sync, no throw).
   */
  private async createMissingLabels(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    dryRun: boolean,
  ): Promise<{ created: string[]; existing: string[]; errors: string[] }> {
    const created: string[] = [];
    const existing: string[] = [];
    const errors: string[] = [];

    const present = new Set<string>();
    try {
      for (let page = 1; ; page++) {
        const batch = await adapter.request<Array<{ name?: string }>>(
          'GET',
          `/repos/${owner}/${repo}/labels`,
          { query: { per_page: 100, page } },
        );
        const items = Array.isArray(batch) ? batch : [];
        for (const l of items) if (l.name) present.add(l.name.toLowerCase());
        if (items.length < 100) break;
      }
    } catch (err) {
      errors.push(`list labels: ${(err as Error).message ?? err}`);
    }

    // Recommended labels + one label per option of every override-declared
    // `select` custom field (`<key>:<option>`). An existing name is REUSED, not
    // recreated (present-set check + 422 swallow) — the reuse-if-exists rule.
    const fieldLabels = this.selectFieldDefs().flatMap((d) =>
      (d.options ?? []).map((opt) => ({
        name: `${d.key}:${opt}`,
        color: 'ededed',
        description: `dreamcontext custom field: ${d.name}`,
      })),
    );

    // Every status of the loaded set (shipped + declared) gets its `dc:<key>`
    // label in its declared colour — the auto-create half of declarable statuses.
    for (const def of [...recommendedLabels(this.statusDefs()), ...fieldLabels]) {
      if (present.has(def.name.toLowerCase())) {
        existing.push(def.name);
        continue;
      }
      if (dryRun) {
        created.push(def.name); // would create — preview only
        continue;
      }
      try {
        await adapter.request('POST', `/repos/${owner}/${repo}/labels`, {
          body: { name: def.name, color: def.color, description: def.description },
        });
        created.push(def.name);
      } catch (err) {
        // A 422 means the label already exists (concurrent provision / casing) —
        // treat it as existing rather than an error.
        if ((err as { status?: number }).status === 422) existing.push(def.name);
        else errors.push(`${def.name}: ${(err as Error).message ?? err}`);
      }
    }

    return { created, existing, errors };
  }

  /** Pickable repos for the Settings onboarding (token resolved internally). */
  async discoverContainers(): Promise<Array<{ ids: Record<string, string>; path: string; name: string }>> {
    const token = this.getToken();
    if (!token) return [];
    const repos = await discoverGitHubReposInternal(token, this.deps);
    return repos.map((r) => ({
      ids: { owner: r.owner, repo: r.name },
      path: r.full_name,
      name: r.name,
    }));
  }

  /** Settings "Test connection": authenticate and fetch the token's user. */
  async testConnection(): Promise<{ ok: true; user: string } | { ok: false; error: string }> {
    try {
      const adapter = this.getAdapter();
      const res = await adapter.request<{ login?: string; id?: number }>('GET', '/user');
      return { ok: true, user: String(res.login ?? res.id ?? 'unknown') };
    } catch (err) {
      return { ok: false, error: (err as Error).message ?? String(err) };
    }
  }

  /** Settings inline API-key entry: persist the token into the secrets store. */
  setToken(token: string): void {
    writeGitHubToken(this.projectRoot, token);
    clearProjectGitHubDemotion(this.projectRoot);
    this.session = undefined;
    this.adapterInstance = null;
  }

  /** Settings "key set ✓" indicator: resolved token status, masked. */
  tokenStatus(): TokenStatus {
    const resolved = resolveGitHubCredential({ projectRoot: this.projectRoot, purpose: 'tasks' });
    return resolved
      ? { set: true, source: resolved.source === 'project' ? 'secrets' : resolved.source, masked: maskToken(resolved.token) }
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

    if (!this.ledger.acquireSyncLock(this.nowMs(), GitHubTaskBackend.LOCK_STALE_MS)) {
      report.skipped = 'locked';
      report.pendingQueue = this.ledger.readQueue().length;
      report.watermark = this.ledger.readSyncState().watermark;
      return report;
    }
    this.progress = opts.onProgress ?? null;

    try {
      // Heal renamed tasks FIRST (#77): re-key the ledger from any stale slug to
      // the renamed file's current slug (matched by stable dcId) before either
      // direction runs — so push UPDATEs the same issue (no duplicate) and pull
      // resolves it by the live slug (no resurrected mirror).
      const renamed = reconcileRenamedTasks(this.ledger, this.liveTaskIdentities());
      for (const r of renamed) {
        report.warnings.push(`renamed: ${r.from} → ${r.to} (remapped to existing remote task; no duplicate created)`);
      }
      try {
        const { owner, repo } = this.requireRepo();
        // Same provenance guard as ClickUp (#184): repointing `github.owner/repo`
        // must not carry the old repo's cached collaborators/labels or its pull
        // watermark into a different issue tracker.
        const moved = this.ledger.adoptContainer(`github:${owner}/${repo}`);
        if (moved.switched) {
          report.warnings.push(
            `sync target moved (${moved.from} → github:${owner}/${repo}): dropped the cached members/fields of the old repo and reset the pull watermark — this sync re-reads the new repo in full. Local task mirrors are KEPT (never deleted) and re-created in the new repo; nothing is silently lost.`,
          );
        }
        await this.refreshMembers(this.getAdapter(), owner, repo);
        // Auto-provision the recommended labels so a push always has them with
        // proper colors (GitHub would otherwise auto-create them gray). Throttled
        // to once per hour (a labels GET per sync would be wasteful), best-effort:
        // a failure here must never break the sync.
        //
        // The throttle is BYPASSED when the project's status set changed since
        // the last provision (a status declared in overrides/task.md between two
        // windows): its `dc:<key>` label must exist, in its declared colour,
        // before the PATCH that applies it — the pull/push below runs after.
        const lastProvision = this.ledger.readThrottle('lastLabelProvisionAt');
        const statusFp = statusSetFingerprint(this.statusDefs());
        const provisionedFor = this.ledger.readThrottle('labelProvisionStatusSet');
        if (
          lastProvision === null
          || this.nowMs() - lastProvision >= GitHubTaskBackend.META_REFRESH_MS
          || provisionedFor !== statusFp
        ) {
          this.ledger.writeThrottle('lastLabelProvisionAt', this.nowMs());
          this.ledger.writeThrottle('labelProvisionStatusSet', statusFp);
          await this.createMissingLabels(this.getAdapter(), owner, repo, false);
        }
      } catch (err) {
        // Best-effort, but never silent: surface the failure in the report so a
        // missing remote label isn't a mystery (#dashboard-custom-fields review).
        report.errors.push('auto-provision: ' + ((err as Error).message ?? err));
      }
      if (direction === 'pull' || direction === 'both') {
        await this.pullRemote(report);
      }
      if (direction === 'push' || direction === 'both') {
        await this.pushLocal(report);
      }
      // Heal pre-existing assignee drift LAST (#78): adopt the remote assignee
      // set for tasks whose drift sits below the watermark (a normal delta pull
      // never re-examines them). Opt-in (`--reconcile`) — costs a full fetch.
      if (opts.reconcile) {
        await this.reconcileAssignees(report);
      }
    } catch (err) {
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

  // ── PUSH (local → GitHub) ────────────────────────────────────────────────

  protected async pushLocal(report: SyncReport): Promise<void> {
    const adapter = this.getAdapter();
    const { owner, repo } = this.requireRepo();

    // Replay queued soft-deletes first: close the issue as `not_planned`.
    // A 404 means the issue is already gone — done.
    for (const op of this.ledger.readQueue().filter((q) => q.kind === 'delete')) {
      try {
        const patch = deleteToGitHub();
        await adapter.request('PATCH', `${this.issuesPath(owner, repo)}/${op.remoteId}`, {
          body: { state: patch.state, state_reason: patch.state_reason },
        });
        report.deleted++;
        this.ledger.dequeueFor(op.slug, op.ts);
      } catch (err) {
        if ((err as { kind?: string }).kind === 'not_found') {
          this.ledger.dequeueFor(op.slug, op.ts);
        } else if (this.authDead()) {
          // D7: GitHub refused the credential and nothing could heal it: stop, say it once.
          report.errors.push(`delete ${op.slug}: ${(err as Error).message ?? err}`);
          return;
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
      // A synced sub-task GitHub does not hold under its parent (pushed as a
      // separate item before sub-tasks synced, or never checked): push it so the
      // link is settled, even with no local edit.
      else if (this.ledger.remoteIdFor(slug)) {
        const parent = this.liveParentFor(slug);
        const parentRemote = parent ? this.ledger.remoteIdFor(parent) : null;
        if (parentRemote && entry.remote_parent !== parentRemote && entry.remote_parent_refused !== parentRemote) {
          candidates.add(slug);
        }
        // …and one no longer a sub-task here that GitHub still holds under a parent
        // (an unlink whose push a pull got to first).
        else if (
          !parent && typeof entry.remote_parent === 'string'
          && entry.remote_parent_refused !== `unlink:${entry.remote_parent}`
          && entry.remote_parent_unmirrored !== entry.remote_parent
        ) {
          candidates.add(slug);
        }
      }
    }

    // Parents before their sub-tasks: a sub-issue is attached to its parent's
    // issue, so the parent has to exist on GitHub first.
    const sorted = parentsFirst([...candidates].sort(), (s) => this.liveParentFor(s));
    this.parentsToRefresh.clear();
    // Bulk first sync (connecting a repo to a mature brain): with this many
    // never-synced tasks, pushTask keeps pre-existing changelog history local —
    // months of entries as issue comments would flood every subscriber's
    // notifications and multiply the request count under GitHub's write limits.
    const neverSynced = sorted.filter((s) => !this.ledger.remoteIdFor(s)).length;
    const bootstrap = neverSynced >= BOOTSTRAP_PUSH_THRESHOLD;
    if (bootstrap) {
      report.warnings.push(
        `bulk first sync: ${neverSynced} never-synced task(s) — pre-existing changelog history stays local ` +
        `(entries written from now on sync as comments normally).`,
      );
    }
    this.progress?.({ phase: 'push', current: 0, total: sorted.length, bootstrap });
    let done = 0;
    for (const slug of sorted) {
      // Heartbeat: a bulk push runs far past LOCK_STALE_MS — keep the lock
      // visibly alive so concurrent triggers yield instead of breaking it. A
      // false return means a rival broke our stale lock while we stalled —
      // abort rather than run two engines on one ledger (see ClickUp adapter).
      if (!this.ledger.touchSyncLock(this.nowMs())) {
        const remaining = sorted.slice(done);
        report.failedPushes.push(...remaining);
        report.errors.push(
          `push aborted: sync lock ownership lost mid-run (this process stalled and another sync took over) — ${remaining.length} task(s) left for the next sync.`,
        );
        break;
      }
      try {
        await this.pushTask(slug, adapter, owner, repo, report, bootstrap);
      } catch (err) {
        report.failedPushes.push(slug);
        report.errors.push(`push ${slug}: ${(err as Error).message ?? err}`);
        if (this.authDead()) {
          // D7: one refused credential is enough: the rest stay queued for the next sync.
          report.failedPushes.push(...sorted.slice(done + 1));
          break;
        }
      }
      this.progress?.({ phase: 'push', current: ++done, total: sorted.length, slug, bootstrap });
    }
    // Sub-issues fallback only: a parent whose task list gained a sub-task this
    // run re-sends its body so the list names it.
    if (this.authDead()) { this.parentsToRefresh.clear(); return; }
    for (const parent of [...this.parentsToRefresh]) {
      try {
        await this.pushTask(parent, adapter, owner, repo, report, bootstrap);
      } catch (err) {
        report.errors.push(`push ${parent} (sub-task list): ${(err as Error).message ?? err}`);
      }
    }
    this.parentsToRefresh.clear();
  }

  /** Parents whose fallback sub-task list must be re-sent at the end of this push. */
  private parentsToRefresh = new Set<string>();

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

  /** The sub-issues API said "not here" within the last day → use the body task list. */
  private static readonly SUB_ISSUES_RETRY_MS = 24 * 60 * 60 * 1000;
  protected subIssuesFallback(): boolean {
    const at = this.ledger.readThrottle('subIssuesUnavailableAt');
    return at !== null && this.nowMs() - at < GitHubTaskBackend.SUB_ISSUES_RETRY_MS;
  }

  /** The fallback task list for a parent: its mapped sub-tasks' issue numbers. */
  protected subtasksBlockFor(slug: string): string {
    // While the fallback is on, every mapped sub-task is listed. After its window,
    // the list still carries each link that was MADE through it (`remote_parent_via_list`):
    // those links exist nowhere else on GitHub, so dropping them from the body
    // would lose them for every teammate.
    const inWindow = this.subIssuesFallback();
    const state = this.ledger.readSyncState();
    if (!inWindow && !Object.values(state.tasks).some((e) => e.remote_parent_via_list)) return '';
    const children: Array<{ number: number; done: boolean }> = [];
    for (const file of this.taskFiles()) {
      const child = basename(file, '.md');
      if (child === slug || this.liveParentFor(child) !== slug) continue;
      const remote = this.ledger.remoteIdFor(child);
      if (!remote) continue;
      if (!inWindow && !state.tasks[child]?.remote_parent_via_list) continue;
      let status = 'todo';
      try { status = String((matter(readFileSync(file, 'utf-8')).data as Record<string, unknown>).status ?? 'todo'); } catch { /* keep todo */ }
      children.push({ number: Number(remote), done: isTerminal(this.statusDefs(), status) });
    }
    children.sort((a, b) => a.number - b.number);
    return renderSubtasksBlock(children);
  }

  /** The parent issue number GitHub holds for an issue: a string, null (none), or undefined (could not tell). */
  private async fetchParentNumber(adapter: ApiAdapter, owner: string, repo: string, remoteId: string): Promise<string | null | undefined> {
    try {
      const parent = await adapter.request<GitHubIssue>('GET', `${this.issuesPath(owner, repo)}/${remoteId}/parent`);
      if (parent?.number === undefined) return null;
      // A parent in ANOTHER repo is not one of ours: never touched, never mapped.
      return urlInRepo(parent.repository_url ?? parent.url, owner, repo) ? String(parent.number) : FOREIGN_PARENT;
    } catch (err) {
      return (err as { kind?: string }).kind === 'not_found' ? null : undefined;
    }
  }

  /**
   * Put the issue where its task sits: a sub-issue of its parent's issue, or
   * top-level. Both ids come from this project's own map, so the target is never
   * a guess, and nothing is ever deleted or re-created. Returns the parent
   * GitHub now holds and whether the link still has to be retried.
   */
  private async settleSubIssue(a: SettleInput): Promise<SettleResult> {
    const res = await this.settleSubIssueOnce(a);
    // A push refusal is about ONE target (link to X, or unlink from Y). Once the
    // task wants something else, the refusal is over, so a later return to that
    // target is pushed again instead of being held back for good.
    const want = a.parentRemote ?? (typeof a.remoteParent === 'string' ? `unlink:${a.remoteParent}` : null);
    if (res.refused === undefined && a.refusedParent && a.refusedParent !== want) res.refused = null;
    return res;
  }

  private async settleSubIssueOnce(a: SettleInput): Promise<SettleResult> {
    const { slug, parentSlug, parentRemote, remoteId, adapter, owner, repo, report } = a;
    let remoteParent = a.remoteParent;
    if (parentSlug && !parentRemote) {
      report.warnings.push(`push ${slug}: its parent '${parentSlug}' is not on GitHub yet — it becomes a sub-issue once the parent syncs.`);
      return { remoteParent, pending: true };
    }
    // Top-level here and nothing recorded about GitHub: nothing to settle, no request spent.
    if (!parentRemote && remoteParent === undefined) return { remoteParent, pending: false };
    // Local and GitHub agree: any earlier refusal of this parent is over.
    if (parentRemote === remoteParent) {
      return { remoteParent, pending: false, ...(parentRemote ? { refused: null, unmirrored: null } : {}) };
    }

    if (!parentRemote && typeof remoteParent === 'string' && remoteParent !== FOREIGN_PARENT) {
      // A remote parent the pull declined to mirror (too deep, unmapped): the
      // local "no parent" is not an unlink. The teammate's link is never undone.
      if (remoteParent === a.unmirrored) return { remoteParent, pending: false };
      // GitHub shows a parent this machine never recorded: a remote change not
      // pulled yet, not something the user removed here. Never undone; the record
      // is dropped so the next pull reads it fresh (adopts or declines it).
      if (remoteParent !== a.recordedParent) return { remoteParent: undefined, pending: false, forget: true };
    }

    // Leaving a parent we recorded: re-send that parent's body in EITHER mode, so
    // a fallback task list naming this issue (from a fallback window now over,
    // or never noticed) cannot bring the old link back on a later pull.
    const leaving = typeof remoteParent === 'string' ? this.ledger.slugForRemoteId(remoteParent) : null;
    if (leaving && leaving !== parentSlug) this.parentsToRefresh.add(leaving);
    if (parentRemote && this.subIssuesFallback()) {
      // The link lives in the parent's task list: no sub-issues call is made.
      this.parentsToRefresh.add(parentSlug!);
      return { remoteParent: parentRemote, pending: false, unmirrored: null, viaList: true };
    }
    // An unlink still tries the API in fallback mode: the old link may have been a
    // real sub-issue (a 404 below means it was not, which is done too).
    if (remoteParent === undefined) remoteParent = await this.fetchParentNumber(adapter, owner, repo, remoteId);
    if (remoteParent === undefined) {
      report.warnings.push(`push ${slug}: could not read its parent issue on GitHub — the sub-issue link is retried next sync.`);
      return { remoteParent, pending: true };
    }
    // Local and GitHub agree: any earlier refusal of this parent is over.
    if (parentRemote === remoteParent) {
      return { remoteParent, pending: false, ...(parentRemote ? { refused: null, unmirrored: null } : {}) };
    }

    let issueId = a.issueId;
    if (issueId === undefined) {
      const fresh = await adapter.request<GitHubIssue>('GET', `${this.issuesPath(owner, repo)}/${remoteId}`);
      issueId = fresh.id;
    }
    if (issueId === undefined) {
      report.warnings.push(`push ${slug}: GitHub returned no issue id — the sub-issue link is retried next sync.`);
      return { remoteParent, pending: true };
    }

    if (parentRemote) {
      try {
        await adapter.request('POST', `${this.issuesPath(owner, repo)}/${parentRemote}/sub_issues`, {
          body: { sub_issue_id: issueId, ...(remoteParent ? { replace_parent: true } : {}) },
        });
        if (!a.created) {
          report.warnings.push(
            `relinked: ${slug} is now a sub-issue of '${parentSlug}' (#${parentRemote}); it was ${remoteParent ? `under #${remoteParent}` : 'a separate issue'}.`,
          );
        }
        return { remoteParent: parentRemote, pending: false, refused: null, unmirrored: null, viaList: false };
      } catch (err) {
        const kind0 = (err as { kind?: string }).kind;
        // A 404 means "no sub-issues API here" ONLY when the parent issue itself
        // is there; a deleted or transferred parent (404/410) is a refusal.
        const apiMissing = kind0 === 'not_found' && await this.issueExists(adapter, owner, repo, parentRemote);
        const kind = kind0 === 'not_found' && !apiMissing ? 'invalid' : kind0;
        if (apiMissing) {
          // The repo's GitHub has no sub-issues API (an older Enterprise Server):
          // list the sub-task in the parent's body instead, and say so.
          this.ledger.writeThrottle('subIssuesUnavailableAt', this.nowMs());
          this.parentsToRefresh.add(parentSlug!);
          report.warnings.push(
            `push ${slug}: GitHub's sub-issues API is not available for this repo — listed it as a task in ` +
            `'${parentSlug}' (#${parentRemote}) body instead of a real sub-issue (retried as a sub-issue after a day).`,
          );
          return { remoteParent: parentRemote, pending: false, unmirrored: null, viaList: true };
        }
        // A 4xx is GitHub refusing this link (a limit, a cycle, a stale record):
        // retrying the same call changes nothing, so it is recorded as refused and
        // not re-selected until the parent changes. A transport failure retries.
        const refused = kind === 'invalid';
        report.warnings.push(
          `push ${slug}: could not make it a sub-issue of '${parentSlug}' (#${parentRemote}): ${(err as Error).message ?? err} — ` +
          `it stays where it is; ${refused ? 'not retried until its parent changes' : 'retried next sync'}.`,
        );
        return refused ? { remoteParent, pending: false, refused: parentRemote } : { remoteParent, pending: true };
      }
    }

    // Under a parent in another repo: not ours to change. Recorded as "no parent of
    // ours", so the unlink re-select stops matching instead of re-pushing every sync.
    if (remoteParent === FOREIGN_PARENT) return { remoteParent: null, pending: false, viaList: false };
    // No parent here any more, but GitHub still holds one: take it out (never deleted).
    try {
      await adapter.request('DELETE', `${this.issuesPath(owner, repo)}/${remoteParent}/sub_issue`, {
        body: { sub_issue_id: issueId },
      });
      return { remoteParent: null, pending: false, viaList: false };
    } catch (err) {
      const kind = (err as { kind?: string }).kind;
      // Not there any more: already done.
      if (kind === 'not_found') return { remoteParent: null, pending: false, viaList: false };
      report.warnings.push(`push ${slug}: could not take it out of #${remoteParent} on GitHub: ${(err as Error).message ?? err}.`);
      // A refused unlink is recorded so the push does not re-select it every sync.
      return kind === 'invalid' ? { remoteParent, pending: false, refused: `unlink:${remoteParent}` } : { remoteParent, pending: true };
    }
  }

  /** Does issue #n exist in this repo? (False on any failure: never read as "API missing" on a guess.) */
  private async issueExists(adapter: ApiAdapter, owner: string, repo: string, n: string): Promise<boolean> {
    try {
      await adapter.request<GitHubIssue>('GET', `${this.issuesPath(owner, repo)}/${n}`);
      return true;
    } catch {
      return false;
    }
  }

  protected async pushTask(
    slug: string,
    adapter: ApiAdapter,
    owner: string,
    repo: string,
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

    // SUB-TASKS ride as GitHub sub-issues of their parent's issue, never as a
    // second top-level issue. The parent is pushed first (pushLocal orders it);
    // when it still has no issue (its own push failed), a NEW sub-task waits
    // rather than land top-level — it stays drifted and retries next sync.
    const parentSlug = liveParentOf(slug, task.raw, (s) => existsSync(this.taskPath(s)));
    const parentRemote = parentSlug ? this.ledger.remoteIdFor(parentSlug) : null;
    if (parentSlug && !parentRemote && !this.ledger.remoteIdFor(slug) && !this.ledger.entryForDcId(task.id)) {
      report.warnings.push(
        `push ${slug}: waits for its parent '${parentSlug}', which is not on GitHub yet — ` +
        `it is created as a sub-issue of it on a later sync, never as a separate issue.`,
      );
      return;
    }

    const entry = this.ledger.taskSync(slug);
    const baseEntries = entry?.base_snapshot
      ? changelogEntriesOfBody(entry.base_snapshot.body)
      : [];
    const currentEntries = splitChangelogEntries(task.changelog);
    const newEntries = changelogEntriesMissingFrom(currentEntries, baseEntries);

    // assignees: every person:<slug> tag (plus the legacy field), resolved to
    // GitHub logins via the collaborator cache. A slug that resolves to NO
    // collaborator is surfaced as a warning rather than silently dropped (GitHub
    // ignores unknown assignees on write — never a 4xx abort, but the user must
    // still be told the assignment did not land).
    const assignees: string[] = [];
    const unmappedAssignees: string[] = [];
    for (const s of assigneeSlugsOf(task.raw, task.tags)) {
      const login = this.loginForSlug(s);
      if (login !== null) assignees.push(login);
      else unmappedAssignees.push(s);
    }
    if (unmappedAssignees.length > 0) {
      report.warnings.push(
        `push ${slug}: assignee ${unmappedAssignees.map((s) => `person:${s}`).join(', ')} ` +
        `is not a collaborator on this repo — left unassigned (invite them, or use a ` +
        `\`person:<slug>\` matching their GitHub login).`,
      );
    }

    // The FULL computed label set (PATCH labels REPLACES the whole set on
    // GitHub, so we always send everything the map derives for this task — a
    // `backlog` tag rides verbatim as a label, no special-casing needed).
    // Override-declared `select` custom fields ride here as `<key>:<value>`.
    const labels = labelsToGitHub({
      tags: stripPersonTags(task.tags),
      priority: task.priority,
      urgency: task.urgency,
      version: task.version,
      status: task.status,
      selectFields: this.selectFieldDefs().map((d) => ({
        key: d.key,
        value: this.customFieldValue(task.raw, d.key),
      })),
    });

    // GitHub has no native date fields, so start/due ride INSIDE the issue body
    // as a marked block (the only way they reliably sync over plain REST).
    // Backlog tasks are undated by rule → no block. Non-select custom fields
    // ride in their own `<!-- dc:fields -->` body block alongside the dates.
    const fieldsBlock = renderFieldsBlock(
      this.bodyFieldDefs().map((d) => ({ name: d.name, value: this.customFieldValue(task.raw, d.key) })),
    );
    const isBacklog = task.tags.some((t) => t.toLowerCase() === BACKLOG_TAG);
    const startLocal = isBacklog ? null : ((task.raw.start_date as string | null | undefined) ?? null);
    const dueLocal = isBacklog ? null : ((task.raw.due_date as string | null | undefined) ?? null);
    // Local images embedded in the body (agent-drops, screenshots) can't render
    // on GitHub — upload them to the assets branch and rewrite each reference to
    // its hosted URL, WIRE-ONLY (the mirror keeps the canonical local path).
    const prose = await this.uploadAndRewriteImages(bodyToIssueBody(task.body), adapter, owner, repo, report);
    const subtasksBlock = this.subtasksBlockFor(slug);
    let body = composeIssueBody(prose, startLocal, dueLocal, fieldsBlock, subtasksBlock);

    // GitHub rejects issue bodies over 65,536 chars with a 422. A task file is never split
    // to fit a limit, so the ISSUE carries a capped copy: the prose cut to fit, with a
    // marked footer naming the full local file. The pull sees that marker and never reads
    // the capped prose back over the canonical local body.
    const max = GitHubTaskBackend.MAX_ISSUE_BODY_CHARS - GitHubTaskBackend.ISSUE_BODY_MARGIN;
    const capped = body.length > max;
    if (capped) {
      const full = body.length;
      const blocksOnly = composeIssueBody('', startLocal, dueLocal, fieldsBlock, subtasksBlock).length;
      const localPath = `_dream_context/state/${slug}.md`;
      body = composeIssueBody(
        capIssueProse(prose, max - blocksOnly - 4, localPath),
        startLocal, dueLocal, fieldsBlock, subtasksBlock,
      );
      if (body.length > max) {
        report.warnings.push(
          `push ${slug}: body is ${full} chars and its dates, fields and sub-task blocks alone leave no room under GitHub's ` +
          `${GitHubTaskBackend.MAX_ISSUE_BODY_CHARS}-char issue limit; skipped.`,
        );
        return;
      }
      report.warnings.push(
        `push ${slug}: body is ${full} chars, over GitHub's ${GitHubTaskBackend.MAX_ISSUE_BODY_CHARS}-char issue limit; ` +
        `the issue shows the first part and names the full local file (the task itself is unchanged).`,
      );
    }

    let remoteId = this.ledger.remoteIdFor(slug);
    if (!remoteId) {
      // Rename-safe join (#77): the slug may have changed, but the STABLE dcId
      // still maps to an existing issue. Re-key the ledger and UPDATE it rather
      // than CREATE a duplicate. (The sync() pre-pass normally heals this first;
      // this is the per-task safety net so the create branch is only ever taken
      // for a genuinely new, never-synced task.)
      const byDcId = this.ledger.entryForDcId(task.id);
      if (byDcId && byDcId.slug !== slug) {
        this.ledger.migrateSlug(byDcId.slug, slug);
        remoteId = byDcId.remoteId;
      }
    }
    // Mapped at call start = a previous push already created the issue. A
    // missing base_snapshot then means that push died before its ledger write —
    // the changelog history predates the mapping and must stay local (see the
    // matching rule in the ClickUp adapter).
    const wasMapped = remoteId !== null && remoteId !== undefined;
    let serverTime: number | null = null;
    let issueId: number | undefined;
    let remoteParent: string | null | undefined = entry?.remote_parent;

    if (!remoteId) {
      // CREATE: one POST carries title + body + labels + assignees. A brand-new
      // issue is always OPEN; the status patch below settles closed/reopened.
      const created = await adapter.request<GitHubIssue>('POST', this.issuesPath(owner, repo), {
        body: { title: task.name, body, labels, assignees },
      });
      remoteId = String(created.number);
      this.ledger.recordMapping({ slug, dcId: task.id, backend: this.name, remoteId });
      serverTime = githubTimeMs(created.updated_at);
      issueId = created.id;
      remoteParent = null; // a fresh issue is top-level until attached below
      report.created++;

      // If the local status closes the issue, PATCH it now (a fresh issue is
      // open). statusToGitHub maps done/cancelled-kind→closed/completed; open
      // states are a no-op (already open + labels applied); an unknown status
      // key carries no state at all.
      const patch = statusToGitHub(task.status, { statuses: this.statusDefs() });
      if (patch.state === 'closed') {
        const closed = await adapter.request<GitHubIssue>(
          'PATCH',
          `${this.issuesPath(owner, repo)}/${remoteId}`,
          { body: { state: patch.state, state_reason: patch.state_reason } },
        );
        serverTime = githubTimeMs(closed.updated_at) ?? serverTime;
      }
    } else {
      // UPDATE: ONE PATCH carries title + body + the full label set + assignees
      // + the state/state_reason for the status. We detect a reopen (the base
      // snapshot was TERMINAL — done or cancelled, both closed on GitHub — and the
      // local task is now live) so GitHub records `state_reason: reopened` rather
      // than a bare open. For an UNKNOWN status key the patch carries no state,
      // so the issue's open/closed state is left untouched.
      const defs = this.statusDefs();
      const baseFm = entry?.base_snapshot
        ? (matter(entry.base_snapshot.body).data as Record<string, unknown>)
        : null;
      const wasClosed = isTerminal(defs, baseFm?.status as string | undefined);
      const reopening = wasClosed && !isTerminal(defs, task.status);
      const patch = statusToGitHub(task.status, { reopen: reopening, statuses: defs });

      const updated = await adapter.request<GitHubIssue>(
        'PATCH',
        `${this.issuesPath(owner, repo)}/${remoteId}`,
        {
          body: {
            title: task.name,
            body,
            labels,
            assignees,
            ...(patch.state ? { state: patch.state } : {}),
            ...(patch.state_reason ? { state_reason: patch.state_reason } : {}),
          },
        },
      );
      serverTime = githubTimeMs(updated.updated_at) ?? serverTime;
      issueId = updated.id;
      if (updated.parent_issue_url !== undefined) {
        const n = issueNumberFromUrl(updated.parent_issue_url);
        remoteParent = n === null
          // A fallback link is not visible here: "no parent" says nothing about it.
          ? (entry?.remote_parent_via_list ? remoteParent : null)
          : (urlInRepo(updated.parent_issue_url, owner, repo) ? String(n) : FOREIGN_PARENT);
      }
      report.pushed++;
    }

    const link = await this.settleSubIssue({
      slug, parentSlug, parentRemote, remoteId, issueId, remoteParent,
      recordedParent: entry?.remote_parent,
      refusedParent: entry?.remote_parent_refused,
      unmirrored: entry?.remote_parent_unmirrored,
      created: !wasMapped, adapter, owner, repo, report,
    });
    remoteParent = link.remoteParent === FOREIGN_PARENT ? undefined : link.remoteParent;

    // Changelog → issue comments (union-merged remotely; only entries the remote
    // hasn't seen yet, so re-runs post nothing). Bulk first sync keeps a
    // never-synced task's pre-existing history LOCAL (see pushLocal) —
    // base_snapshot below absorbs it, so only future entries become comments.
    const backfillChangelog = !(!entry?.base_snapshot && (bootstrap || wasMapped));
    let toPost = backfillChangelog ? newEntries : [];
    // The base is what THIS machine posted. Another machine's history (a teammate's,
    // or the 0.33.0 journals folded back onto the card) may already be comments the
    // base never saw: ask the remote itself before posting, so nothing posts twice
    // whatever this machine's ledger says. Only an issue that existed before this
    // push can hold comments; one created just now costs no request.
    if (toPost.length > 0 && wasMapped) {
      const remoteComments = (await this.fetchIssueComments(adapter, owner, repo, remoteId))
        .map((c) => (c.body ?? '').trim())
        .filter(Boolean);
      toPost = changelogEntriesToPost(toPost, currentEntries, remoteComments);
    }
    for (const entryText of toPost) {
      const comment = await adapter.request<GitHubComment>(
        'POST',
        `${this.issuesPath(owner, repo)}/${remoteId}/comments`,
        { body: { body: entryText } },
      );
      serverTime = githubTimeMs(comment.created_at) ?? serverTime;
      report.commentsAdded++;
    }

    const raw = readFileSync(path, 'utf-8');
    // A link left to retry has not landed: the base keeps the old parent (see withBaseParent).
    const newBase = link.pending ? withBaseParent(raw, entry?.base_snapshot?.body ?? null) : raw;
    this.ledger.updateTaskSync(slug, {
      last_synced_at: serverTime ?? entry?.last_synced_at ?? 0,
      base_snapshot: { hash: hashContent(newBase), body: newBase },
      localHash: hashContent(raw),
      pendingPush: link.pending,
      ...(remoteParent !== undefined ? { remote_parent: remoteParent } : {}),
      ...(link.refused !== undefined ? { remote_parent_refused: link.refused } : {}),
      ...(link.unmirrored !== undefined ? { remote_parent_unmirrored: link.unmirrored } : {}),
      // Forget a parent GitHub showed but this machine never recorded (see settleSubIssue).
      ...(link.forget ? { remote_parent: undefined } : {}),
      ...(link.viaList !== undefined ? { remote_parent_via_list: link.viaList } : {}),
      capped_push: capped ? true : undefined,
    });
    // Same rule as the ClickUp backend (#185): a push must not advance the global
    // pull watermark. "I wrote at T" is not "I have pulled everything up to T",
    // and conflating them silently drops a collaborator's older, unpulled change
    // out of every future delta pull. Echo is absorbed by base_snapshot/localHash.
    this.ledger.dequeueFor(slug, enqueueCutoff);
    // A sub-issue link that did not land: re-queue so the next sync retries it.
    if (link.pending) {
      this.ledger.enqueue({ id: `parent-retry-${slug}-${enqueueCutoff}`, kind: 'push', slug, ts: enqueueCutoff + 1 });
    }
  }

  // ── Image assets (local task images → hosted GitHub URLs) ─────────────────

  /** Max bytes for an uploaded task image (matches the agent-drop cap). */
  private static readonly MAX_ASSET_BYTES = 25 * 1024 * 1024;

  /**
   * Resolve every LOCAL image reference in `prose` to a hosted GitHub URL,
   * uploading new bytes to the assets branch and rewriting the WIRE body. The
   * mirror is never touched; a failed/unresolvable image keeps its reference
   * as-is and surfaces a warning — a broken image must never abort a task push.
   * Byte-stable (zero network) when the body embeds no local image.
   */
  protected async uploadAndRewriteImages(
    prose: string,
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    report: SyncReport,
  ): Promise<string> {
    const dests = [...new Set(extractImageRefs(prose).map((r) => r.dest))].filter(isLocalImageRef);
    if (dests.length === 0) return prose;

    const map = new Map<string, string>();
    for (const dest of dests) {
      try {
        const url = await this.uploadLocalImage(dest, adapter, owner, repo);
        if (url) map.set(dest, url);
        else report.warnings.push(`image "${dest}" did not resolve to a local image file — left as-is (it will not render on GitHub).`);
      } catch (err) {
        report.warnings.push(`image "${dest}" upload failed: ${(err as Error).message ?? err} — left as-is.`);
      }
    }
    if (map.size === 0) return prose;
    return rewriteImageRefs(prose, (d) => map.get(d) ?? null);
  }

  /**
   * Resolve a local image destination to its bytes — CONTAINED to the project
   * root, SIZE-GATED before the read, and confirmed to be a real image by magic
   * bytes. Returns null (never throws, never reads out-of-root or oversized
   * files) for anything that isn't a contained, in-range, genuine image, so a
   * remotely-pulled body can't drive an arbitrary-file read or an OOM.
   */
  private resolveImageBytes(
    localUrl: string,
  ): { bytes: Buffer; type: ReturnType<typeof sniffImageType>; contentSha: string } | null {
    // Hard boundary: only files inside the project root are eligible (blocks an
    // absolute path or `../` traversal injected via a pulled issue body).
    const abs = resolveLocalImagePath(localUrl, [this.projectRoot, this.contextRoot], this.projectRoot);
    if (!abs) return null;
    let size: number;
    try { size = statSync(abs).size; } catch { return null; }
    // Reject by size BEFORE buffering the file (a naive read-then-check would let
    // a huge file OOM the process — the same discipline agent-drop.ts enforces).
    if (size === 0 || size > GitHubTaskBackend.MAX_ASSET_BYTES) return null;
    let bytes: Buffer;
    try { bytes = readFileSync(abs); } catch { return null; }
    const type = sniffImageType(bytes);
    if (!type) return null; // referenced as an image but isn't one — never upload arbitrary bytes
    const contentSha = createHash('sha1').update(bytes).digest('hex');
    return { bytes, type, contentSha };
  }

  /**
   * Upload one local image to the assets branch and return its hosted URL (or
   * null when the path doesn't resolve to a contained, real image). Idempotent:
   * the same authored path reuses its bridge entry without touching the network
   * or disk; identical bytes under a different path reuse the prior upload.
   */
  private async uploadLocalImage(
    localUrl: string,
    adapter: ApiAdapter,
    owner: string,
    repo: string,
  ): Promise<string | null> {
    const cached = this.ledger.assetForLocalUrl(localUrl);
    if (cached) return cached.remoteUrl;

    const resolved = this.resolveImageBytes(localUrl);
    if (!resolved || !resolved.type) return null;
    const { bytes, type, contentSha } = resolved;

    const byContent = this.ledger.assetForContentSha(contentSha);
    if (byContent) {
      this.ledger.recordAsset({ ...byContent, localUrl });
      return byContent.remoteUrl;
    }

    const remotePath = assetRemotePath(contentSha, type);
    await this.ensureAssetsBranch(adapter, owner, repo);
    await this.putAssetContent(adapter, owner, repo, remotePath, bytes, contentSha);
    const remoteUrl = assetRemoteUrl(owner, repo, remotePath);
    this.ledger.recordAsset({ localUrl, contentSha, remotePath, remoteUrl });
    return remoteUrl;
  }

  /**
   * Pull-side bridge recovery (mirror of push's content-addressed 422 dedup):
   * when the gitignored `assets` cache was lost (a fresh checkout / reset) the
   * reverse-map can't turn a hosted asset URL back into its local path, which
   * would spuriously churn the image line and flag a `missing_base` conflict.
   *
   * Re-derive the bridge from the EXISTING local mirror: for each contained
   * local image whose content-addressed hosted URL actually appears in the
   * remote body, re-record the mapping. Content-addressing makes this safe — an
   * entry is only re-created when the local bytes genuinely correspond to the
   * URL the remote already serves, so a not-yet-pushed local image is never
   * falsely marked uploaded.
   */
  private rebuildAssetBridgeFromLocal(owner: string, repo: string, localBody: string, remoteStripped: string): void {
    if (!remoteStripped.includes(`/raw/${ASSETS_BRANCH}/`)) return;
    const dests = [...new Set(extractImageRefs(localBody).map((r) => r.dest))].filter(isLocalImageRef);
    for (const dest of dests) {
      if (this.ledger.assetForLocalUrl(dest)) continue;
      const resolved = this.resolveImageBytes(dest);
      if (!resolved || !resolved.type) continue;
      const remotePath = assetRemotePath(resolved.contentSha, resolved.type);
      const remoteUrl = assetRemoteUrl(owner, repo, remotePath);
      if (!remoteStripped.includes(remoteUrl)) continue; // only bridge images actually present remotely
      this.ledger.recordAsset({ localUrl: dest, contentSha: resolved.contentSha, remotePath, remoteUrl });
    }
  }

  /** Commit the bytes to the assets branch (Contents API). A 422 == already present. */
  private async putAssetContent(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    remotePath: string,
    bytes: Buffer,
    contentSha: string,
  ): Promise<void> {
    try {
      await adapter.request('PUT', `/repos/${owner}/${repo}/contents/${remotePath}`, {
        body: {
          message: `chore(dreamcontext): task image ${contentSha.slice(0, 12)}`,
          content: bytes.toString('base64'),
          branch: ASSETS_BRANCH,
        },
      });
    } catch (err) {
      // 422 == the content-addressed path already exists (a prior run committed
      // it; the local ledger may have been wiped). The bytes are identical by
      // construction, so reuse the existing blob rather than fail the push.
      if ((err as { status?: number }).status !== 422) throw err;
    }
  }

  /**
   * Ensure the dedicated assets branch exists — created off the default branch's
   * HEAD so the default branch's tree and history stay untouched. Confirmed once
   * then cached in the ledger; a concurrent-create 422 is benign.
   */
  private async ensureAssetsBranch(adapter: ApiAdapter, owner: string, repo: string): Promise<void> {
    if (this.ledger.assetsBranchReady()) return;
    try {
      await adapter.request('GET', `/repos/${owner}/${repo}/git/ref/heads/${ASSETS_BRANCH}`);
      this.ledger.markAssetsBranchReady();
      return;
    } catch (err) {
      if ((err as { kind?: string }).kind !== 'not_found') throw err;
    }
    const repoInfo = await adapter.request<{ default_branch?: string }>('GET', `/repos/${owner}/${repo}`);
    const defaultBranch = repoInfo.default_branch || 'main';
    const baseRef = await adapter.request<{ object?: { sha?: string } }>(
      'GET',
      `/repos/${owner}/${repo}/git/ref/heads/${defaultBranch}`,
    );
    const sha = baseRef.object?.sha;
    if (!sha) throw new Error(`could not resolve ${defaultBranch} HEAD to create the asset branch`);
    try {
      await adapter.request('POST', `/repos/${owner}/${repo}/git/refs`, {
        body: { ref: `refs/heads/${ASSETS_BRANCH}`, sha },
      });
    } catch (err) {
      if ((err as { status?: number }).status !== 422) throw err; // 422 == created concurrently
    }
    this.ledger.markAssetsBranchReady();
  }

  /** Reverse the wire transform on pull: map any hosted asset URL back to its local path. */
  protected mapRemoteImagesToLocal(body: string): string {
    if (!body.includes(`/raw/${ASSETS_BRANCH}/`)) return body;
    return rewriteImageRefs(body, (dest) => this.ledger.localUrlForRemoteUrl(dest));
  }

  // ── PULL (GitHub → local) ────────────────────────────────────────────────

  protected async pullRemote(report: SyncReport): Promise<void> {
    const adapter = this.getAdapter();
    const { owner, repo } = this.requireRepo();
    const watermark = this.ledger.readSyncState().watermark;
    const sinceIso = githubTimeIso(watermark);

    const remoteIssues: GitHubIssue[] = [];
    // When the watermark is null the delta fetch returns EVERYTHING — reuse
    // those numbers for deletion reconciliation instead of fetching again.
    const fullSetIds: Set<string> | null = watermark === null ? new Set<string>() : null;
    // PAGE-NUMBER pagination: start at page 1, increment until a page returns
    // fewer than per_page items (the adapter exposes no headers, so Link-header
    // pagination is intentionally not used). The issues endpoint also returns
    // PRs — every item with a `pull_request` field is a PR; filter them OUT.
    const perPage = 100;
    for (let page = 1; ; page++) {
      const batch = await adapter.request<Array<GitHubIssue & { pull_request?: unknown }>>(
        'GET',
        this.issuesPath(owner, repo),
        {
          query: {
            state: 'all',
            per_page: perPage,
            page,
            ...(sinceIso !== null ? { since: sinceIso } : {}),
          },
        },
      );
      const items = Array.isArray(batch) ? batch : [];
      const issuesOnly = items.filter((i) => i.pull_request === undefined);
      if (fullSetIds) for (const i of issuesOnly) fullSetIds.add(String(i.number));
      // Client-side watermark guard: GitHub's `since` is inclusive (>=), which
      // would echo the newest issue on every pull. Keep ONLY strictly-greater.
      remoteIssues.push(
        ...issuesOnly.filter((i) => {
          const ts = githubTimeMs(i.updated_at);
          return watermark === null || ts === null || ts > watermark;
        }),
      );
      if (items.length < perPage) break;
    }

    // Where each pulled issue sits: a sub-issue of which parent, or top-level.
    // Top-level issues go first, so a sub-issue new in this batch finds its
    // parent already mapped.
    this.pullParentHints = await this.collectParentHints(adapter, owner, repo, remoteIssues);
    remoteIssues.sort((a, b) =>
      (this.pullParentHints.get(String(a.number)) ? 1 : 0) - (this.pullParentHints.get(String(b.number)) ? 1 : 0));

    const pendingDeletes = this.ledger.pendingDeleteRemoteIds();
    this.progress?.({ phase: 'pull', current: 0, total: remoteIssues.length });
    let pullDone = 0;
    // Poison-pill guard: the batch is NOT sorted by time, so anything this run
    // fails to ingest caps the watermark below its timestamp (see noteUnapplied).
    this.ledger.beginPullBatch(this.nowMs());
    for (let i = 0; i < remoteIssues.length; i++) {
      const issue = remoteIssues[i];
      // Long-pull heartbeat; abort on lost ownership — every issue we did not
      // reach stays ABOVE the (capped) watermark and re-fetches next pull.
      if (!this.ledger.touchSyncLock(this.nowMs())) {
        for (const left of remoteIssues.slice(i)) this.ledger.noteUnapplied(githubTimeMs(left.updated_at));
        report.errors.push('pull aborted: sync lock ownership lost mid-run (this process stalled and another sync took over) — remaining issues re-fetch next pull.');
        break;
      }
      if (!pendingDeletes.has(String(issue.number))) { // deleted locally — skip
        try {
          await this.applyRemoteIssue(issue, adapter, owner, repo, report);
        } catch (err) {
          // NOT ingested → the watermark may not pass it, or this issue silently
          // drops out of every future delta pull.
          this.ledger.noteUnapplied(githubTimeMs(issue.updated_at));
          report.errors.push(`pull #${issue.number}: ${(err as Error).message ?? err}`);
        }
      }
      this.progress?.({ phase: 'pull', current: ++pullDone, total: remoteIssues.length });
    }
    // A failure discovered AFTER a newer issue already advanced the watermark
    // has to pull it back down — do that once, at the end of the batch.
    this.ledger.enforceUnappliedFloor();

    await this.reconcileRemoteDeletions(adapter, owner, repo, pendingDeletes, report, fullSetIds);
  }

  protected async reconcileRemoteDeletions(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    pendingDeletes: Set<string>,
    report: SyncReport,
    knownFullSet: Set<string> | null,
  ): Promise<void> {
    const map = this.ledger.readMap();
    if (map.length === 0) return;

    let remoteIds: Set<string>;
    if (knownFullSet) {
      remoteIds = knownFullSet;
    } else {
      const last = this.ledger.readThrottle('lastReconcileAt');
      if (last !== null && this.nowMs() - last < GitHubTaskBackend.RECONCILE_MS) return;
      remoteIds = new Set<string>();
      try {
        const perPage = 100;
        for (let page = 1; ; page++) {
          const batch = await adapter.request<Array<GitHubIssue & { pull_request?: unknown }>>(
            'GET',
            this.issuesPath(owner, repo),
            { query: { state: 'all', per_page: perPage, page } },
          );
          const items = Array.isArray(batch) ? batch : [];
          for (const i of items) if (i.pull_request === undefined) remoteIds.add(String(i.number));
          if (items.length < perPage) break;
        }
      } catch {
        return; // offline / flaky — try again next sync
      }
    }
    this.ledger.writeThrottle('lastReconcileAt', this.nowMs());

    // TARGET SWITCH, not a remote deletion. While a remap is pending, a map entry
    // that points at the OLD repo's issue number is absent from the NEW one because
    // the target moved — not because the issue was deleted. This sweep runs against
    // an AUTHORITATIVE full remote set (a switch nulls the watermark, so
    // `knownFullSet` is populated), so once the loop finishes the stale mappings
    // are resolved and the intent can be cleared.
    const remapMode = this.ledger.pendingContainerRemap();

    for (const entry of map) {
      if (remoteIds.has(entry.remoteId)) continue;
      if (pendingDeletes.has(entry.remoteId)) continue;

      // Deleting the mirror here would nuke every task the moment `github.owner/repo`
      // is repointed (the dashboard config PATCH or a hand-edited config). Instead we
      // KEEP the file and drop only the stale mapping/sync state; this same sync's
      // push re-creates the issue in the new repo (migrate semantics). Genuinely
      // moved work keeps its number only within the same repo, so a real repo switch
      // never leaves a valid mapping here.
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
          const raw = readFileSync(path, 'utf-8');
          const syncEntry = this.ledger.taskSync(entry.slug);
          const localChanged = !syncEntry?.localHash || hashContent(raw) !== syncEntry.localHash;
          if (localChanged) {
            const savedTo = this.saveConflictCopy(entry.slug, raw, null);
            report.conflicts.push({ slug: entry.slug, savedTo, reason: 'remote_deleted' });
          }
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

    // Stale mappings from the switch are resolved against an authoritative remote
    // set — clear the intent so ordinary remote deletions reconcile normally again.
    if (remapMode) this.ledger.clearPendingContainerRemap();
  }

  /** Issue number → parent issue number (null = top-level) for the current pull; absent = unknown. */
  private pullParentHints = new Map<string, string | null>();
  /** Issues whose hint came from a fallback task list (the link lives only there). */
  private pullHintsFromList = new Set<string>();
  /** Issue number → the remote parent this pull refused to mirror (subtask-link.ts `refused`). */
  private pullRefusals = new Map<string, string>();
  /** Issues whose local link this pull found (or made) equal to GitHub's. */
  private pullAgreed = new Set<string>();
  /** Issues whose local link changed since the last sync and was kept (subtask-link.ts `localWins`). */
  private pullLocalWins = new Set<string>();

  /**
   * What GitHub says about each pulled issue's parent: `parent_issue_url` when
   * the payload carries it, the sub-issue list of every pulled parent
   * (`sub_issues_summary.total > 0`), and, in the fallback, the task list in a
   * parent's body. An issue none of these mention stays unknown, and an unknown
   * parent never changes a local link.
   */
  private async collectParentHints(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    issues: GitHubIssue[],
  ): Promise<Map<string, string | null>> {
    const hints = new Map<string, string | null>();
    this.pullHintsFromList.clear();
    this.pullRefusals.clear();
    this.pullAgreed.clear();
    this.pullLocalWins.clear();
    for (const issue of issues) {
      if (issue.parent_issue_url === undefined) continue;
      const n = issueNumberFromUrl(issue.parent_issue_url);
      if (n !== null) {
        // A parent in another repo is unknown here, never this repo's same number.
        if (urlInRepo(issue.parent_issue_url, owner, repo)) hints.set(String(issue.number), String(n));
        continue;
      }
      // "No parent" cannot see a link that lives only in a fallback task list.
      const slug = this.ledger.slugForRemoteId(String(issue.number));
      if (slug && this.ledger.taskSync(slug)?.remote_parent_via_list) continue;
      hints.set(String(issue.number), null);
    }
    for (const issue of issues) {
      if (!issue.sub_issues_summary?.total) continue;
      try {
        for (let page = 1; ; page++) {
          const batch = await adapter.request<GitHubIssue[]>(
            'GET',
            `${this.issuesPath(owner, repo)}/${issue.number}/sub_issues`,
            { query: { per_page: 100, page } },
          );
          const items = Array.isArray(batch) ? batch : [];
          for (const child of items) {
            if (urlInRepo(child.repository_url ?? child.url, owner, repo)) hints.set(String(child.number), String(issue.number));
          }
          if (items.length < 100) break;
        }
      } catch { /* this parent's children stay unknown — never read as top-level */ }
    }
    // The fallback task list names a parent that a `null` parent_issue_url
    // cannot know about (the link never went through the sub-issues API).
    for (const issue of issues) {
      for (const n of parseSubtasksBlock(issue.body)) {
        if (!hints.get(String(n))) {
          hints.set(String(n), String(issue.number));
          this.pullHintsFromList.add(String(n));
        }
      }
    }
    return hints;
  }

  /** The `parent_task` a pulled issue ends with (subtask-link.ts pulledParent). */
  protected pulledParentFor(
    slug: string,
    remoteId: string,
    localParent: string | null,
    baseParent: string | null | undefined,
    lastRemoteParent: string | null | undefined,
    report: SyncReport,
  ): string | null {
    const res = pulledParent({
      slug,
      localParent,
      baseParent,
      remoteParentId: this.pullParentHints.has(remoteId) ? this.pullParentHints.get(remoteId)! : undefined,
      lastRemoteParent,
      slugForRemoteId: (id) => this.ledger.slugForRemoteId(id),
      parentOfLocal: (s) => this.liveParentFor(s),
      hasLocalChildren: (s) => this.hasLiveChildren(s),
    });
    if (res.warning) report.warnings.push(res.warning);
    if (res.refused) this.pullRefusals.set(remoteId, res.refused);
    if (res.localWins) this.pullLocalWins.add(remoteId);
    // The local link now matches GitHub's: an earlier refusal of that parent is over.
    const hint = this.pullParentHints.get(remoteId);
    if (!res.refused && res.parent && hint && this.ledger.remoteIdFor(res.parent) === hint) this.pullAgreed.add(remoteId);
    return res.parent;
  }

  /** The ledger patch recording what this pull saw of the issue's parent (nothing when unknown). */
  private remoteParentPatch(remoteId: string): {
    remote_parent?: string | null;
    remote_parent_via_list?: boolean;
    remote_parent_unmirrored?: string | null;
  } {
    if (!this.pullParentHints.has(remoteId)) return {};
    const refused = this.pullRefusals.get(remoteId);
    const hint = this.pullParentHints.get(remoteId)!;
    // GitHub shows no parent: any earlier "declined to mirror" mark is over.
    const unmirroredOver = hint === null || this.pullAgreed.has(remoteId);
    // A local re-parent waiting to push keeps what this machine had recorded, so
    // the push never mistakes a remote change for the link the user removed.
    if (this.pullLocalWins.has(remoteId)) return unmirroredOver ? { remote_parent_unmirrored: null } : {};
    return {
      remote_parent: hint,
      // Every machine that READ a link from the fallback list keeps writing that
      // list, not only the machine that made it.
      remote_parent_via_list: this.pullHintsFromList.has(remoteId),
      // A parent the pull refused to mirror is never "unlinked" by the push.
      ...(refused ? { remote_parent_unmirrored: refused } : unmirroredOver ? { remote_parent_unmirrored: null } : {}),
    };
  }

  protected async applyRemoteIssue(
    issue: GitHubIssue,
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    report: SyncReport,
  ): Promise<void> {
    const remoteId = String(issue.number);
    const remoteTime = githubTimeMs(issue.updated_at);

    // closed + not_planned → soft-delete: remove the local mirror (symmetry
    // with our own delete()). Detect via the map's DELETED_SENTINEL. This branch
    // is the ONLY reader of not_planned and is untouched by declared statuses.
    const remoteStatusRaw = statusFromGitHub(issue, this.statusDefs());
    if (remoteStatusRaw === DELETED_SENTINEL) {
      await this.applyRemoteSoftDelete(remoteId, remoteTime, report);
      return;
    }
    let remoteStatus = remoteStatusRaw;
    // SCHEMA DRIFT, non-destructive: a `dc:*` label naming a status this machine's
    // set does not declare (another machine pulled a newer overrides/task.md).
    // The status is recorded as the best-known fallback (completed for a closed
    // issue, todo for an open one), nothing is deleted, and it self-corrects on
    // the first sync after this machine pulls the override. Say so.
    const driftLabels = unknownDcLabels(issue.labels, this.statusDefs());
    if (driftLabels.length > 0) {
      report.warnings.push(
        `pull #${remoteId}: label ${driftLabels.join(', ')} names a status this project's status set does not declare — ` +
        `recorded as '${remoteStatus}' instead (nothing deleted). Pull the latest overrides/task.md to sync it exactly.`,
      );
    }

    // ECHO GATE (#185) — skip a remote state we ourselves just wrote. Per-task,
    // because the push no longer advances the global pull watermark: doing so
    // silently dropped a collaborator's older, unpulled change out of every
    // future delta pull. `last_synced_at` is the server time of the remote state
    // we last ingested or wrote for THIS issue, so anything at or below it is our
    // own echo; a real edit by someone else always advances `updated_at` past it.
    // Placed after the soft-delete branch so deletion semantics are untouched.
    const knownSlug = this.ledger.slugForRemoteId(remoteId);
    if (knownSlug !== null && remoteTime !== null) {
      const seenAt = this.ledger.taskSync(knownSlug)?.last_synced_at ?? 0;
      if (seenAt > 0 && remoteTime <= seenAt) {
        this.ledger.advanceWatermark(remoteTime);
        return;
      }
    }

    const remoteComments = await this.fetchIssueComments(adapter, owner, repo, remoteId);
    const remoteEntries = remoteComments
      .map((c) => (c.body ?? '').trim())
      .filter(Boolean);

    const selectDefs = this.selectFieldDefs();
    const bodyDefs = this.bodyFieldDefs();
    const { tags: remoteTags, priority: remotePriority, urgency: remoteUrgency, version: remoteVersion, customFields: remoteSelectFields } =
      labelsFromGitHub(issue.labels, selectDefs.map((d) => d.key));
    // Dates + custom fields live in marked blocks inside the issue body — parse
    // them out, then strip the blocks so the prose that goes into the 3-way
    // merge is block-free.
    const normalizedIssueBody = (issue.body ?? '').replace(/\r\n/g, '\n');
    const { start: remoteStartRaw, due: remoteDueRaw } = parseDatesBlock(normalizedIssueBody);
    const remoteBodyFields = parseFieldsBlock(normalizedIssueBody, bodyDefs);
    // Combined remote custom-field state (select labels + body block), keyed by
    // local field key. Values are coerced back to the declared type so a NUMBER
    // field that round-trips through the string body block (8 → "8") does not
    // read as a remote "change" against the numeric local value on every pull.
    const remoteCustomFields: Record<string, string | number> = {};
    for (const [k, v] of Object.entries({ ...remoteSelectFields, ...remoteBodyFields })) {
      const def = this.userFieldDefs().find((d) => d.key === k);
      remoteCustomFields[k] = def?.type === 'number' && Number.isFinite(Number(v)) ? Number(v) : v;
    }
    const remoteBacklog = remoteTags.some((t) => t.toLowerCase() === BACKLOG_TAG);
    const remoteStart = remoteBacklog ? null : remoteStartRaw;
    const remoteDue = remoteBacklog ? null : remoteDueRaw;
    // Map any hosted asset URL we uploaded back to its canonical local path, so
    // an image reference reads identically on both sides and never churns merge.
    // (For an EXISTING mirror the bridge is first re-derived from local — see the
    // re-map below — so a wiped `assets` cache can't manufacture a false conflict.)
    const remoteStripped = stripSubtasksBlock(stripFieldsBlock(stripDatesBlock(normalizedIssueBody))).trim();
    let remoteBody = this.mapRemoteImagesToLocal(remoteStripped);
    // Every assignee login maps back to a person:<slug> tag. Guard the resolve
    // path so a non-collaborator / unknown login is skipped, not a crash.
    const remoteAssignees: string[] = [
      ...new Set(
        (issue.assignees ?? [])
          .map((a) => {
            try {
              return a?.login ? this.slugForLogin(a.login) : null;
            } catch {
              return null;
            }
          })
          .filter((s): s is string => Boolean(s)),
      ),
    ].sort();

    let slug = this.ledger.slugForRemoteId(remoteId);

    // FALLBACK MATCH (#204) — the map entry for this remote issue is missing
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
        remoteId,
        name: issue.title,
      });
      if (match && this.ledger.taskSync(match.slug)?.base_snapshot) {
        slug = match.slug;
        this.ledger.recordMapping({ slug: match.slug, dcId: match.dcId, backend: this.name, remoteId });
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
      // NEW remote issue (or vanished mirror) → create the mirror file.
      //
      // REBUILD, not create: when the mapping survived but the FILE is gone (a
      // lost `state/` file, a `.tasks-map.json` team-merge re-slug, a crashed
      // write), the remote payload alone cannot restore the task's local-only
      // fields — `objectives:` above all — because no remote carries them. The
      // ledger still holds the last synced bytes of that exact mirror, so
      // rebuild from BOTH: remote for everything the remote owns, snapshot for
      // everything only the mirror ever knew.
      const rebuiltFrom = slug ? localOnlyFieldsFromSnapshot(this.ledger.taskSync(slug)?.base_snapshot?.body) : {};
      slug = slug ?? this.uniqueSlugFor(issue.title);
      // A sub-issue lands as a sub-task of its parent's mirror, never as a new top-level task.
      const linked = this.pulledParentFor(slug, remoteId, null, undefined, undefined, report);
      const fm: Record<string, unknown> = {
        id: generateId('task'),
        name: issue.title,
        description: issue.title,
        priority: remotePriority,
        urgency: remoteUrgency ?? 'medium',
        status: remoteStatus,
        created_at: dateOf(githubTimeMs(issue.created_at) ?? remoteTime),
        updated_at: dateOf(remoteTime),
        tags: withPersonTags(remoteTags, remoteAssignees),
        parent_task: linked,
        related_feature: null,
        version: remoteVersion,
        rice: null,
        start_date: remoteStart,
        due_date: remoteDue,
        created_by: 'github',
        updated_by: 'github',
        ...(Object.keys(remoteCustomFields).length > 0 ? { custom_fields: remoteCustomFields } : {}),
        ...rebuiltFrom,
      };
      if (Object.keys(rebuiltFrom).length > 0) {
        report.warnings.push(
          `pull ${slug}: the local mirror file was missing and has been REBUILT from ${this.name} — ` +
          `local-only field(s) ${Object.keys(rebuiltFrom).sort().join(', ')} were restored from the last sync snapshot ` +
          `(the remote does not carry them; verify them before relying on the task).`,
        );
      }
      const written = this.writeMirror(slug, fm, remoteBody, remoteEntries);
      this.ledger.recordMapping({ slug, dcId: fm.id as string, backend: this.name, remoteId });
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? 0,
        base_snapshot: { hash: hashContent(written), body: written },
        localHash: hashContent(written),
        pendingPush: false,
        ...this.remoteParentPatch(remoteId),
      });
      this.ledger.advanceWatermark(remoteTime);
      report.pulled++;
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
    // Re-derive the image bridge from the local mirror before the merge sees the
    // remote body, so a lost `assets` cache doesn't leave hosted URLs unmapped
    // (which would churn the image line and raise a spurious missing_base).
    this.rebuildAssetBridgeFromLocal(owner, repo, local.body, remoteStripped);
    remoteBody = this.mapRemoteImagesToLocal(remoteStripped);
    const localChanged = entry?.localHash ? hashContent(localRaw) !== entry.localHash : true;
    const localChangedAt = entry?.lastLocalChangeAt ?? null;

    const base = entry?.base_snapshot?.body ?? null;
    const baseParsed = base !== null ? matter(base) : null;
    const baseFm = (baseParsed?.data ?? null) as Record<string, unknown> | null;
    const baseBody = baseParsed ? bodyToIssueBody(baseParsed.content.trim()).trim() : null;
    // A capped issue (body over GitHub's limit) holds only the first part of the prose: the local
    // file stays the prose's truth. Read the remote prose as UNCHANGED (the base), so the capped
    // copy never overwrites the local body and a local prose edit still counts as unsent.
    if (entry?.capped_push || isCappedIssueProse(remoteBody)) remoteBody = baseBody ?? bodyToIssueBody(local.body).trim();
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

    // ── prose: 3-way with base; missing base → GitHub wins + conflict copy ──
    const localBody = bodyToIssueBody(local.body).trim();
    let mergedBody = remoteBody;
    let proseLocalKept = false;
    const conflicts: Array<'missing_base' | 'both_changed'> = [];

    if (!localChanged) {
      mergedBody = remoteBody;
    } else if (baseBody === null) {
      if (localBody !== remoteBody) conflicts.push('missing_base');
      mergedBody = remoteBody;
    } else {
      const res = merge3Bodies(baseBody, localBody, remoteBody);
      mergedBody = res.merged.trim();
      proseLocalKept = res.localChangesKept;
      if (res.conflictSections.length > 0) conflicts.push('both_changed');
    }

    // Status equivalence: when the local status would push to exactly this
    // remote open sub-status, the remote did not really move — keep the richer
    // local status (e.g. local `todo` vs a remote open with no dc: label).
    if (issue.state === 'open') {
      const localPushLabels = labelsToGitHub({ status: local.status });
      const remoteLabelSet = labelNamesOf(issue.labels);
      const localSub = localPushLabels.find((l) => l.toLowerCase().startsWith('dc:'));
      const remoteSub = remoteLabelSet.find((l) => l.toLowerCase().startsWith('dc:'));
      if ((localSub ?? null) === (remoteSub ?? null)) {
        remoteStatus = isTerminal(this.statusDefs(), local.status) ? remoteStatus : local.status;
      }
    }

    const scalar = <T,>(baseV: T | undefined, localV: T, remoteV: T) =>
      mergeScalar(baseV, localV, remoteV, localChanged ? localChangedAt : null, remoteTime);

    const statusM = scalar(baseFm?.status as string | undefined, local.status, remoteStatus);
    const priorityM = scalar(baseFm?.priority as string | undefined, local.priority, remotePriority);
    const urgencyM = scalar(
      (baseFm?.urgency as string | undefined),
      local.urgency,
      remoteUrgency ?? local.urgency,
    );
    const nameM = scalar(baseFm?.name as string | undefined, local.name, issue.title);
    const tagsM = scalar(baseTagInfo?.tags, stripPersonTags(local.tags), remoteTags);
    const versionM = scalar(baseTagInfo?.version, local.version, remoteVersion);
    const assigneeM = scalar(
      baseTagInfo?.assignees,
      assigneeSlugsOf(local.raw, local.tags),
      remoteAssignees,
    );
    // Dates round-trip through the issue-body block (parsed above), merged LWW
    // just like the other scalars so a clear or an edit propagates either way.
    const dueM = scalar(
      (baseFm?.due_date as string | null | undefined) ?? null,
      (local.raw.due_date as string | null | undefined) ?? null,
      remoteDue,
    );
    const startM = scalar(
      (baseFm?.start_date as string | null | undefined) ?? null,
      (local.raw.start_date as string | null | undefined) ?? null,
      remoteStart,
    );

    // Custom fields (select labels + body block) — per-field LWW like the dates.
    const declaredFieldKeys = [...selectDefs, ...bodyDefs].map((d) => d.key);
    const localCustom = (local.raw.custom_fields ?? {}) as Record<string, unknown>;
    const baseCustom = (baseFm?.custom_fields ?? null) as Record<string, unknown> | null;
    const customFieldsM: Record<string, string | number | null> = { ...localCustom } as Record<string, string | number | null>;
    const remoteCustomBase: Record<string, string | number | null> = { ...localCustom } as Record<string, string | number | null>;
    let anyCustomLocalWin = false;
    let anyCustomRemoteWin = false;
    for (const key of declaredFieldKeys) {
      const baseV = (baseCustom?.[key] as string | number | null | undefined) ?? null;
      const localV = (localCustom[key] as string | number | null | undefined) ?? null;
      const remoteV = (remoteCustomFields[key] as string | number | undefined) ?? null;
      const m = scalar<string | number | null>(baseV, localV, remoteV);
      customFieldsM[key] = m.value;
      remoteCustomBase[key] = remoteV;
      if (m.winner === 'local') anyCustomLocalWin = true;
      if (m.winner === 'remote') anyCustomRemoteWin = true;
    }

    const scalarResults = [statusM, priorityM, urgencyM, nameM, tagsM, versionM, assigneeM, dueM, startM];
    const anyLocalWin = scalarResults.some((r) => r.winner === 'local') || anyCustomLocalWin;
    const anyRemoteWin = scalarResults.some((r) => r.winner === 'remote') || anyCustomRemoteWin;
    const remoteAddedEntries = mergedEntries.length > localEntries.length;
    const remoteContributed = anyRemoteWin || remoteAddedEntries || mergedBody !== localBody;

    for (const reason of conflicts) {
      const savedTo = this.saveConflictCopy(slug, localRaw, remoteTime);
      report.conflicts.push({ slug, savedTo, reason });
    }

    const merged: Record<string, unknown> = {
      ...local.raw,
      name: nameM.value,
      status: statusM.value,
      priority: priorityM.value,
      urgency: urgencyM.value,
      tags: withPersonTags(tagsM.value, assigneeM.value),
      version: versionM.value,
      start_date: tagsM.value.some((t) => t.toLowerCase() === BACKLOG_TAG)
        ? null
        : startM.value,
      due_date: tagsM.value.some((t) => t.toLowerCase() === BACKLOG_TAG)
        ? null
        : dueM.value,
      updated_at: remoteContributed && remoteTime !== null ? dateOf(remoteTime) : local.updated_at,
      updated_by: anyRemoteWin || conflicts.length > 0 ? 'github' : (local.raw.updated_by ?? null),
      ...(declaredFieldKeys.length > 0 ? { custom_fields: customFieldsM } : {}),
    };
    delete merged.assignee;

    // LOCAL-ONLY GUARD — the merge above may only author the fields this backend
    // maps; `objectives:` and everything else the remote cannot express must
    // come out of the merge exactly as it went in. `state/` is gitignored, so a
    // field dropped here is gone for good (2026-07-27: 72 task→objective links
    // lost in one pull). The guard restores anything the merge would have lost
    // AND names it, so a mapping regression is loud instead of silent.
    const guarded = preserveLocalOnlyFields(local.raw, merged);
    if (guarded.rescued.length > 0) {
      report.warnings.push(
        `pull ${slug}: local-only field(s) ${guarded.rescued.sort().join(', ')} would have been dropped by the ` +
        `${this.name} merge and were preserved — these have no remote representation; please report this.`,
      );
    }
    const fm = guarded.fm;
    // The sub-task link is the one local field GitHub DOES carry (sub-issues);
    // it moves only when GitHub moved it (subtask-link.ts).
    fm.parent_task = this.pulledParentFor(
      slug,
      remoteId,
      local.parent_task ?? null,
      baseFm ? ((baseFm.parent_task as string | null | undefined) ?? null) : undefined,
      entry?.remote_parent,
      report,
    );

    // The mirror is about to be rewritten with remote-derived content and has no
    // git history to fall back on — keep the pre-pull bytes first. Only when the
    // bytes actually MOVE: a no-op merge writing a copy of itself would push a
    // real backup out of the keep window.
    const rendered = this.renderMirror(fm, mergedBody, mergedEntries);
    if (rendered !== localRaw) this.ledger.backupMirror(slug, localRaw);
    const written = this.writeMirrorContent(slug, rendered);

    // A local re-parent waiting to push (subtask-link.ts `localWins`): the base keeps
    // the OLD parent, so every later pull still sees the move as local and pending.
    // Writing the merged parent into the base would let a second pull before the
    // push read GitHub's parent as a fresh remote change and drop the move.
    const parentPending = this.pullLocalWins.has(remoteId);
    const baseParentKept = parentPending ? { parent_task: (baseFm?.parent_task as string | null | undefined) ?? null } : {};
    const keptLocal = anyLocalWin || proseLocalKept || localOnlyEntries.length > 0 || parentPending;
    if (keptLocal) {
      const remoteRender = this.renderMirror(
        {
          ...fm,
          ...baseParentKept,
          name: issue.title,
          status: remoteStatus,
          priority: remotePriority,
          urgency: remoteUrgency ?? fm.urgency,
          tags: withPersonTags(remoteTags, remoteAssignees),
          version: remoteVersion,
          start_date: remoteTags.some((t) => t.toLowerCase() === BACKLOG_TAG)
            ? null
            : remoteStart,
          due_date: remoteTags.some((t) => t.toLowerCase() === BACKLOG_TAG)
            ? null
            : remoteDue,
          ...(declaredFieldKeys.length > 0 ? { custom_fields: remoteCustomBase } : {}),
        },
        remoteBody,
        remoteEntries,
      );
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? entry?.last_synced_at ?? 0,
        base_snapshot: { hash: hashContent(remoteRender), body: remoteRender },
        localHash: hashContent(remoteRender),
        pendingPush: true,
        ...this.remoteParentPatch(remoteId),
      });
    } else {
      this.ledger.updateTaskSync(slug, {
        last_synced_at: remoteTime ?? entry?.last_synced_at ?? 0,
        base_snapshot: { hash: hashContent(written), body: written },
        localHash: hashContent(written),
        pendingPush: false,
        ...this.remoteParentPatch(remoteId),
      });
      this.ledger.dequeueFor(slug, this.nowMs());
    }

    this.ledger.advanceWatermark(remoteTime);
    report.pulled++;

    try {
      const remoteFieldChanges: FieldChange[] = [];
      const namedScalars: Array<[string, { winner: string; value: unknown }, unknown]> = [
        ['status', statusM, local.status],
        ['priority', priorityM, local.priority],
        ['urgency', urgencyM, local.urgency],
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
      if (remoteAddedEntries) remoteFieldChanges.push({ field: 'changelog', from: null, to: null });
      if (mergedBody !== localBody) remoteFieldChanges.push({ field: 'body', from: null, to: null });

      if (remoteFieldChanges.length > 0) {
        const fieldNames = remoteFieldChanges.map((f) => f.field).join(', ');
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
        recordDashboardChange(this.contextRoot, {
          entity: 'task',
          action: 'update',
          target: `state/${slug}.md`,
          field: 'conflict',
          summary: `Remote sync conflict on '${slug}' (${conflicts.join(', ')}) — GitHub version kept, local copy preserved under state/.conflicts/`,
        });
      }
    } catch { /* the journal must never break a sync */ }
  }

  /**
   * Inbound soft-delete: a closed+not_planned issue is the delete signal —
   * remove the local mirror (symmetry with our own `delete()`), preserving any
   * unsaved local edits to .conflicts/ first.
   */
  protected async applyRemoteSoftDelete(
    remoteId: string,
    remoteTime: number | null,
    report: SyncReport,
  ): Promise<void> {
    const slug = this.ledger.slugForRemoteId(remoteId);
    if (!slug) {
      // Never mapped locally → nothing to delete; just advance the watermark so
      // the close event isn't re-fetched forever.
      this.ledger.advanceWatermark(remoteTime);
      return;
    }
    const path = this.taskPath(slug);
    try {
      if (existsSync(path)) {
        const raw = readFileSync(path, 'utf-8');
        const syncEntry = this.ledger.taskSync(slug);
        const localChanged = !syncEntry?.localHash || hashContent(raw) !== syncEntry.localHash;
        if (localChanged) {
          const savedTo = this.saveConflictCopy(slug, raw, remoteTime);
          report.conflicts.push({ slug, savedTo, reason: 'remote_deleted' });
        }
        // Even an unchanged mirror is unrecoverable once removed (gitignored).
        this.ledger.backupMirror(slug, raw);
        this.applyingRemote = true;
        try {
          await super.delete(slug);
        } finally {
          this.applyingRemote = false;
        }
      }
      this.ledger.removeMapping(slug);
      this.ledger.removeTaskSync(slug);
      this.ledger.dequeueFor(slug, Number.MAX_SAFE_INTEGER);
      this.ledger.advanceWatermark(remoteTime);
      report.mirrorDeleted++;
      try {
        recordDashboardChange(this.contextRoot, {
          entity: 'task',
          action: 'delete',
          target: `state/${slug}.md`,
          summary: `Remote sync deleted task '${slug}' (closed as not_planned on ${this.name})`,
        });
      } catch { /* the journal must never break a sync */ }
    } catch (err) {
      report.errors.push(`soft-delete ${slug}: ${(err as Error).message ?? err}`);
    }
  }

  private async fetchIssueComments(
    adapter: ApiAdapter,
    owner: string,
    repo: string,
    remoteId: string,
  ): Promise<GitHubComment[]> {
    const out: GitHubComment[] = [];
    const perPage = 100;
    for (let page = 1; ; page++) {
      const batch = await adapter.request<GitHubComment[]>(
        'GET',
        `${this.issuesPath(owner, repo)}/${remoteId}/comments`,
        { query: { per_page: perPage, page } },
      );
      const items = Array.isArray(batch) ? batch : [];
      out.push(...items);
      if (items.length < perPage) break;
    }
    return out;
  }

  // ── Assignee reconcile (#78) ──────────────────────────────────────────────

  /** remoteId (issue number) → sorted person-slug assignee set, for every issue. */
  private async fetchRemoteAssigneeMap(adapter: ApiAdapter, owner: string, repo: string): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const perPage = 100;
    for (let page = 1; ; page++) {
      const batch = await adapter.request<Array<GitHubIssue & { pull_request?: unknown }>>(
        'GET',
        this.issuesPath(owner, repo),
        { query: { state: 'all', per_page: perPage, page } },
      );
      const items = Array.isArray(batch) ? batch : [];
      for (const i of items) {
        if (i.pull_request !== undefined) continue; // PRs are not tasks
        out.set(
          String(i.number),
          [...new Set(
            (i.assignees ?? [])
              .map((a) => {
                try {
                  return a?.login ? this.slugForLogin(a.login) : null;
                } catch {
                  return null;
                }
              })
              .filter((s): s is string => Boolean(s)),
          )].sort(),
        );
      }
      if (items.length < perPage) break;
    }
    return out;
  }

  /**
   * Read-only assignee-drift scan (#78): mapped tasks whose remote assignee set
   * differs from local `person:` tags and that a `--reconcile` would safely heal
   * (remote moved, local did not). Hits the network (full issue list + member refresh).
   */
  async detectAssigneeDrift(): Promise<AssigneeDrift[]> {
    const adapter = this.getAdapter();
    const { owner, repo } = this.requireRepo();
    await this.refreshMembers(adapter, owner, repo, true); // fresh login→slug
    const remoteMap = await this.fetchRemoteAssigneeMap(adapter, owner, repo);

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
   * Apply the assignee-drift heal: replace each healable task's `person:` tags
   * with the remote set and re-baseline the ledger so the next sync sees it as
   * settled (no echo push, no re-pull). Idempotent.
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

  /** Read the mirror without any remote bookkeeping (super.get under a clear name). */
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
    body: string,
    changelogEntries: string[],
  ): string {
    const changelog = changelogEntries.length > 0
      ? `## Changelog\n<!-- LIFO: newest at top -->\n\n${changelogEntries.join('\n\n')}\n`
      : '';
    const composed = `${body.trim()}\n${changelog ? `\n${changelog}` : ''}`;
    return matter.stringify(composed, fm);
  }

  protected writeMirror(
    slug: string,
    fm: Record<string, unknown>,
    body: string,
    changelogEntries: string[],
  ): string {
    return this.writeMirrorContent(slug, this.renderMirror(fm, body, changelogEntries));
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

/** One pickable repo, with its full path (onboarding picker). */
export interface DiscoveredRepo {
  owner: string;
  name: string;
  full_name: string;
}

/**
 * Enumerate every repo the token can see (`GET /user/repos`, page-number
 * paginated). Used by the guided onboarding so nobody has to type ids.
 */
export async function discoverGitHubRepos(
  token: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<DiscoveredRepo[]> {
  return discoverGitHubReposInternal(token, deps);
}

async function discoverGitHubReposInternal(
  token: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<DiscoveredRepo[]> {
  const adapter = githubApiAdapter({
    authHeaders: () => githubAuthHeaders(token),
    fetchImpl: deps.fetchImpl,
  });
  const out: DiscoveredRepo[] = [];
  const perPage = 100;
  for (let page = 1; ; page++) {
    const batch = await adapter.request<Array<{ name?: string; full_name?: string; owner?: { login?: string } }>>(
      'GET',
      '/user/repos',
      { query: { per_page: perPage, page } },
    );
    const items = Array.isArray(batch) ? batch : [];
    for (const r of items) {
      if (r.name && r.owner?.login) {
        out.push({ owner: r.owner.login, name: r.name, full_name: r.full_name ?? `${r.owner.login}/${r.name}` });
      }
    }
    if (items.length < perPage) break;
  }
  return out;
}

/**
 * Factory used by getTaskBackend(). Always returns the backend when
 * taskBackend=github — mirror reads/writes work offline; only sync() needs the
 * token/repo and reports (never throws) when they are missing.
 */
export function createGitHubBackend(
  contextRoot: string,
  config: SetupConfig | null,
  deps: GitHubBackendDeps = {},
): GitHubTaskBackend {
  return new GitHubTaskBackend(contextRoot, config, deps);
}
