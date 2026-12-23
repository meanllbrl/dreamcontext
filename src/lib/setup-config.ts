import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PlatformId } from './platforms.js';
import { sanitizeModel } from './claude-args.js';
import { KNOWN_SLEEP_MODEL_VALUES } from './model-facts.js';
import { isMemoryV2 } from './memory-version.js';

const CONFIG_REL_PATH = '_dream_context/state/.config.json';

/**
 * Plan hafiza-v2-ayar C2: the project's brain runs today's memory (V1). The config and the
 * brain-local file are read the way 8a99127b4 read them on a V1 brain (the four specialist pins
 * kept, the approved auto-sleep block), so a V1 round trip changes nothing.
 */
function onMemoryV1(projectRoot: string): boolean {
  return !isMemoryV2(join(projectRoot, '_dream_context'));
}

/** The first read of this project happened (plan ilk-acilis C13/D13): written once, never
 *  edited or cleared; its presence means "never offer it again" on any Mac. */
export interface FirstReadClaim {
  /** The Super child id that did the read. */
  job: string;
  /** ISO time the child started. */
  at: string;
}

export interface SetupConfig {
  platforms: PlatformId[];
  /**
   * @deprecated Skill packs are gone (2026-11-11): every skill dreamcontext ships is core.
   * Nothing reads this any more; it is preserved verbatim so a rewrite never drops what an
   * older release recorded.
   */
  packs: string[];
  multiProduct: false | string[];
  /**
   * @deprecated Retired in 0.23.0 — the roster moved to `people/people.json`
   * (`src/lib/people-store.ts`), which owns `slug → {name, emails[], role?}`
   * instead of bare display names. Parsing is KEPT so a pre-0.23 config still
   * loads for the migration to read; the 0.23.0 migration then deletes the key
   * via `deleteSetupConfigKeys`. Nothing new should read or write this.
   * `peopleIdentity` (below) is NOT retired — it is a side-table of external
   * system ids keyed by slug, not a roster.
   */
  people?: string[];
  setupVersion: string;
  /**
   * When true (the default), dreamcontext disables Claude Code's native
   * auto-memory (`autoMemoryEnabled: false` in `.claude/settings.json`) so that
   * dreamcontext is the single source of project memory. Set false to keep
   * Claude's native MEMORY.md alongside dreamcontext.
   */
  disableNativeMemory: boolean;
  /**
   * Where tasks live (issue #11). Absent ⇒ "local" — existing projects with no
   * field behave exactly as before. "clickup" routes task verbs through the
   * ClickUp remote backend with a gitignored local mirror. "github" routes them
   * through the GitHub Issues remote backend (same local-mirror pattern).
   */
  taskBackend?: 'local' | 'clickup' | 'github';
  /**
   * The Advanced Config switch behind the setup prompt. true ⇒ a remote task
   * backend is in use (taskBackend says which one).
   */
  cloudTaskManagement?: boolean;
  /** Remote coordinates + options for the ClickUp backend (issue #11). */
  clickup?: ClickUpConfig;
  /** Remote coordinates + options for the GitHub Issues backend. */
  github?: GitHubConfig;
  /**
   * Per-person remote identity, keyed by the person slug from `people`.
   * Additive: people without an entry simply have no remote identity yet.
   */
  peopleIdentity?: Record<string, PersonIdentity>;
  /**
   * @deprecated RETIRED — nothing reads this. The federation read gate is now the
   * CONNECTION itself: if A is wired to B, A can read B. Parsed and round-tripped
   * only so an existing `.config.json` is not silently rewritten without a key it
   * still carries; no code branches on it.
   */
  shareable?: boolean;
  /** Cloud collaboration for the brain repo (github-cloud-collaboration-brain-repo-sync). */
  brainRepo?: BrainRepoConfig;
  /**
   * Linked CODE repos this brain governs (bare products with no `_dream_context/`
   * of their own). SHARED half of the two-layer design: `{name, gitRemoteUrl}`
   * only — NEVER a local path (that lives machine-globally in
   * `~/.dreamcontext/linked-repos.json`, keyed by canonical URL). This list rides
   * to teammates in `.config.json`; each machine resolves it to a local path via
   * the home registry. Orthogonal to `multiProduct`. Absent ⇒ no linked repos.
   */
  linkedRepos?: LinkedRepo[];
  /**
   * Stable identity for THIS project's synced task rows (#177). Optional escape
   * hatch: when set it pins the value used to stamp/scope rows on a shared
   * remote container, surviving a folder rename or a repo move. Absent ⇒ the id
   * is DERIVED (first `linkedRepos` URL, else the project folder basename) — see
   * `projectScopeId`. Slug-safe; provenance slugifies it either way.
   */
  projectId?: string;
  /**
   * Proactive learning layer (thesis lifecycle, re-tested by the sleep coordinator).
   * Gates sleep dispatch, CLI/snapshot noise, and the dashboard Hypotheses
   * nav item + page. Default OFF: absent ⇒ disabled (opt-in per project,
   * enabled via `dreamcontext theses enable`).
   */
  learning?: LearningConfig;
  /**
   * Per-brain sleep tuning (thresholds, specialist model/effort, task cap).
   * Absent ⇒ every shipped default applies — see {@link SleepConfig}.
   */
  sleep?: SleepConfig;
  /**
   * Opt-in context handoff — the agent is NUDGED (never forced) past a context
   * threshold to write its state into the task and continue in a fresh session.
   * Measured on 120 real sessions: cache_read is 97.4% of billed input and the
   * same work under a 200k reset bills 2.2–2.6× fewer input tokens than growing
   * to 1M. Absent ⇒ OFF, and the hooks do zero extra work.
   *
   * TWO rungs, not one: FIRM from `nudgeAt`, SEVERE from `hardAt` — the same two
   * edges the composer paints its bands on ({@link CONTEXT_BAND_EDGES}).
   *
   * This is the VAULT default (it rides to teammates) and the only switch for
   * terminal/CLI sessions. A desktop Chat pane overrides it per pane via its tab
   * file, seeded from this Mac's Eco mode (`~/.dreamcontext/agent-ui.json` `ecoMode`,
   * `ecoModeDefault` in context-watch.ts); only the ladder is taken from here.
   */
  contextHandoff?: ContextHandoffConfig;
  /**
   * Agents and automations ride the brain sync (AI Team v2, wave B1). One brain-level switch,
   * turned on from the migration notice and never written false: the `config-json` merge ORs it.
   * Each machine still holds its own agents back until its owner confirms the notice THERE (an
   * M0 fact in `~/.dreamcontext/local/`, never in this file).
   */
  agentSync?: true;
  /** See {@link FirstReadClaim}. Only `src/lib/first-read.ts` writes it. */
  firstRead?: FirstReadClaim;
}

/**
 * Context-handoff switch + ladder (see `SetupConfig.contextHandoff`). Every field
 * is optional on disk and defaulted by {@link resolveContextHandoff} — a partial
 * or hand-edited block must degrade to a sane ladder, never to a broken one.
 */
export interface ContextHandoffConfig {
  /** Opt-in. Absent ⇒ false. */
  enabled?: boolean;
  /** Main-chain context tokens at which the FIRM nudge starts. Default 300_000. */
  nudgeAt?: number;
  /** Main-chain context tokens at which the nudge turns SEVERE. Default 650_000. */
  hardAt?: number;
  /** Token distance between repeat nudges. Default 100_000. */
  remindEvery?: number;
  /**
   * A Super child's own ladder ({@link CHILD_HANDOFF_DEFAULTS}): the same three numbers, each
   * optional. Absent = the child defaults, never the human ladder above.
   */
  child?: { nudgeAt?: number; hardAt?: number; remindEvery?: number };
}

/** Resolved handoff ladder — every field present. */
export interface ResolvedContextHandoff {
  enabled: boolean;
  nudgeAt: number;
  hardAt: number;
  remindEvery: number;
}

/**
 * The two context-window edges, and THE OWNER of both numbers.
 *
 * They are one thing wearing two hats, which is why they live in one place: the
 * composer paints a ring per band, and the nudge changes REGISTER at the same two
 * points. When those drifted apart the gauge said "calm" at 300k while the nudge was
 * already pushing at 200k — the surface and the behaviour told the user different
 * stories about the same session.
 *
 * `dashboard/src/lib/agentComposer.ts` cannot import from `src/` (separate bundle),
 * so it MIRRORS this array; `tests/unit/context-bands.test.ts` fails the build the
 * moment the two disagree. See knowledge/patterns/mirror-with-drift-test.md.
 */
export const CONTEXT_BAND_EDGES: readonly [number, number] = [300_000, 650_000];

export const CONTEXT_HANDOFF_DEFAULTS: ResolvedContextHandoff = {
  enabled: false,
  nudgeAt: CONTEXT_BAND_EDGES[0],
  hardAt: CONTEXT_BAND_EDGES[1],
  remindEvery: 100_000,
};

/**
 * A Super child's ladder: firm from 250k, severe from 400k, again every 50k. Measured on this
 * Mac (2026-11-22, 509 children): a hand-off at 250k cuts the tokens a child re-reads by ~20%
 * against 300k at no dollar cost, and a child's work is one job, not a conversation the owner
 * wants kept. Owner chats, terminal sessions and the Super's own pane keep the human ladder.
 */
export const CHILD_HANDOFF_DEFAULTS: Omit<ResolvedContextHandoff, 'enabled'> = {
  nudgeAt: 250_000,
  hardAt: 400_000,
  remindEvery: 50_000,
};

/**
 * Sanity floors for a HAND-TYPED threshold. Enforced at the CLI write boundary
 * (`dreamcontext config context-handoff --nudge-at/--remind-every`), NOT inside
 * `resolveContextHandoff`.
 *
 * WHY THE SPLIT (deviation from the plan's parenthetical — read this before
 * "fixing" it). The plan put these floors inside the resolver AND asked the
 * runtime verification to drive a scratch vault at `nudgeAt 3000 /
 * remindEvery 2000`. Those two cannot both hold: a resolver floor of 20_000
 * rewrites 3000 to the 200_000 default, and the runtime run could never fire a
 * nudge at all. The floors are a typo guard for a human typing `--nudge-at 200`,
 * which is exactly a write-boundary concern; the resolver's job is to survive a
 * partial or corrupt block. Splitting them satisfies BOTH acceptance criteria —
 * `config context-handoff` still refuses an absurd ladder, and a test fixture
 * that writes `.config.json` / a tab file directly can still use a tiny one.
 */
export const CONTEXT_HANDOFF_MIN_NUDGE_AT = 20_000;
export const CONTEXT_HANDOFF_MIN_REMIND_EVERY = 10_000;

/**
 * Pure defaulter: a partial/invalid `contextHandoff` block resolves to the shipped
 * ladder. Non-number, NaN, non-finite and non-positive values all fall back — the
 * hook that reads this runs on every Edit/Write, so it must never be handed a
 * threshold that makes `ctx >= nudgeAt` true on turn one. Positive numbers are
 * honoured as written (see the floors above for why they are not clamped here).
 */
export function resolveContextHandoff(cfg: ContextHandoffConfig | null | undefined): ResolvedContextHandoff {
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  const nudgeAt = num(cfg?.nudgeAt, CONTEXT_HANDOFF_DEFAULTS.nudgeAt);
  return {
    enabled: cfg?.enabled === true,
    nudgeAt,
    // The ONE clamp in this resolver, and it is an ordering invariant rather than a
    // taste: a `hardAt` below `nudgeAt` would make the severe band start before the
    // firm one and every nudge would open at full volume. Someone who raises
    // `nudgeAt` past 650k is asking to be told late, so when they are told it is
    // already serious — `hardAt` follows `nudgeAt` up rather than inverting.
    hardAt: Math.max(num(cfg?.hardAt, CONTEXT_HANDOFF_DEFAULTS.hardAt), nudgeAt),
    remindEvery: num(cfg?.remindEvery, CONTEXT_HANDOFF_DEFAULTS.remindEvery),
  };
}

/**
 * A Super child's ladder from `contextHandoff.child`, defaulted field by field to
 * {@link CHILD_HANDOFF_DEFAULTS} (never to the human ladder), with the same `hardAt >= nudgeAt`
 * clamp. `enabled` is the block's own switch, as {@link resolveContextHandoff} reads it.
 */
export function resolveChildHandoff(cfg: ContextHandoffConfig | null | undefined): ResolvedContextHandoff {
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  const c = cfg?.child && typeof cfg.child === 'object' ? cfg.child : undefined;
  const nudgeAt = num(c?.nudgeAt, CHILD_HANDOFF_DEFAULTS.nudgeAt);
  return {
    enabled: cfg?.enabled === true,
    nudgeAt,
    hardAt: Math.max(num(c?.hardAt, CHILD_HANDOFF_DEFAULTS.hardAt), nudgeAt),
    remindEvery: num(c?.remindEvery, CHILD_HANDOFF_DEFAULTS.remindEvery),
  };
}

/**
 * The ladder fitted to the running model's window. A window of 1M or more, or an unknown one, keeps
 * it as written. On a smaller one both rungs land before the point where the tool compacts by itself
 * (~90% of the window; Codex measured at 94%): firm up to 68k and severe up to 45k ahead of it, the
 * same leads Claude's learned compaction points use (context-watch.ts), as shares of a small window
 * so a tiny one still has two rungs. Only ever lowers a rung; fitting twice changes nothing.
 *
 * MIRRORED in dashboard/src/lib/agentComposer.ts (tests/unit/context-window.test.ts).
 */
export function fitLadderToWindow<T extends { nudgeAt: number; hardAt: number; remindEvery?: number }>(ladder: T, window: number | null | undefined): T {
  if (!window || !Number.isFinite(window) || window <= 0 || window >= 1_000_000) return ladder;
  const end = window * 0.9;
  const nudgeAt = Math.floor(Math.min(ladder.nudgeAt, end - Math.min(68_000, end * 0.4)));
  const hardAt = Math.floor(Math.max(nudgeAt, Math.min(ladder.hardAt, end - Math.min(45_000, end * 0.25))));
  if (nudgeAt === ladder.nudgeAt && hardAt === ladder.hardAt) return ladder;
  return {
    ...ladder, nudgeAt, hardAt,
    ...(ladder.remindEvery === undefined ? {} : { remindEvery: Math.min(ladder.remindEvery, Math.max(10_000, hardAt - nudgeAt)) }),
  };
}

/** Proactive learning layer switch (see `SetupConfig.learning`). */
export interface LearningConfig {
  enabled: boolean;
}

/**
 * The sleep agent whose model/effort are tunable per brain: the one coordinator (plan
 * hafiza-yeni-yon D10). Its model is the Sleep line in Settings › Models.
 */
export const SLEEP_SPECIALISTS = [
  'sleep-coordinator',
] as const;

/**
 * The four specialists the coordinator replaced (D10, D21). A brain that still carries a per-helper
 * override for one of them has it mapped onto the Sleep line on read: the strongest model and the
 * strongest effort set among the four, unless the line already holds its own (D20).
 */
export const MERGED_SLEEP_SPECIALISTS = ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn'] as const;

/**
 * Specialists dreamcontext once shipped and has retired. They are no longer
 * tunable, dispatched or installed; the name is kept so code that must stay
 * compatible with older brains (a config still carrying an override for one)
 * can recognise it. An override for a retired name in `.config.json` is dropped
 * by the parser (the four merged ones are mapped onto the Sleep line first).
 */
export const RETIRED_SLEEP_SPECIALISTS = ['sleep-federation', 'sleep-migration', ...MERGED_SLEEP_SPECIALISTS] as const;
export type SleepSpecialist = (typeof SLEEP_SPECIALISTS)[number];

export function isSleepSpecialist(v: unknown): v is SleepSpecialist {
  return typeof v === 'string' && (SLEEP_SPECIALISTS as readonly string[]).includes(v);
}

/** Effort levels a sleep specialist may run at. Deliberately NARROWER than the
 *  launcher's `EFFORT_LEVELS` (no xhigh/max): the owner scoped sleep to low/medium/high. */
export const SLEEP_EFFORT_LEVELS = ['low', 'medium', 'high'] as const;
export type SleepEffort = (typeof SLEEP_EFFORT_LEVELS)[number];

/**
 * Model ids the UI offers and `sleep config set` accepts without a flag.
 *
 * This is an EXISTENCE contract, not a security one — `sanitizeModel` already
 * makes any value shell-safe. Its job is to catch the typo (`claude-opus5`)
 * at the moment it is typed rather than as a specialist that dies mid-cycle.
 * `--allow-unknown` is the escape hatch for a model this build predates.
 */
export const KNOWN_SLEEP_MODELS: readonly string[] = KNOWN_SLEEP_MODEL_VALUES;

export interface SleepSpecialistConfig {
  model?: string;
  effort?: SleepEffort;
}

/**
 * What one specialist actually runs on: its own pin, else the Sleep line, else
 * nothing (the packaged frontmatter stays). Per field, so a helper that pins
 * only its model still follows the line's effort. Every reader that injects or
 * fingerprints a specialist's model goes through here, so the agent file, the
 * auto-sleep consent and Settings can never disagree about what will run.
 */
export function effectiveSpecialist(
  config: SleepConfig | null | undefined,
  name: SleepSpecialist,
): SleepSpecialistConfig | undefined {
  const own = config?.specialists?.[name];
  const model = own?.model ?? config?.model;
  const effort = own?.effort ?? config?.effort;
  if (model === undefined && effort === undefined) return undefined;
  return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
}

/** How strong a model id is, for mapping old helper overrides (D20): opus > sonnet > haiku > anything else. */
export function sleepModelStrength(model: string): number {
  const m = model.toLowerCase();
  if (m.includes('opus')) return 3;
  if (m.includes('sonnet')) return 2;
  if (m.includes('haiku')) return 1;
  return 0;
}

const EFFORT_STRENGTH: Record<SleepEffort, number> = { low: 0, medium: 1, high: 2 };

/** The strongest model and effort among the merged helpers' overrides (D20), each absent when none was set. */
export function mergedHelperOverride(src: Record<string, unknown>): SleepSpecialistConfig {
  let model: string | undefined;
  let effort: SleepEffort | undefined;
  for (const name of MERGED_SLEEP_SPECIALISTS) {
    const v = src[name];
    if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
    const e = v as Record<string, unknown>;
    const m = typeof e.model === 'string' ? sanitizeModel(e.model) : '';
    if (m && (model === undefined || sleepModelStrength(m) > sleepModelStrength(model))) model = m;
    if (typeof e.effort === 'string' && (SLEEP_EFFORT_LEVELS as readonly string[]).includes(e.effort)) {
      const ef = e.effort as SleepEffort;
      if (effort === undefined || EFFORT_STRENGTH[ef] > EFFORT_STRENGTH[effort]) effort = ef;
    }
  }
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/**
 * Per-brain sleep settings (`.config.json` `sleep: {}`) — SYNCED to teammates.
 *
 * Machine-local switches (auto-sleep on/off + trigger) deliberately do NOT live
 * here; they are in `BrainLocalState.autoSleep` so one laptop turning background
 * sleep on can never start a cycle on somebody else's.
 *
 * Every field is optional and an absent/invalid field falls back to the shipped
 * default, so a zero-config brain behaves byte-for-byte as it did before this
 * block existed.
 */
export interface SleepConfig {
  /** Debt levels. Must satisfy drowsy < sleepy < mustSleep or the whole set is ignored. */
  thresholds?: { drowsy?: number; sleepy?: number; mustSleep?: number };
  /**
   * The Sleep LINE: the model every specialist follows unless it pins its own
   * (`specialists.<name>.model`). Absent = each specialist keeps its packaged
   * frontmatter, exactly as before the line existed. Read through
   * {@link effectiveSpecialist}, never directly.
   */
  model?: string;
  /** The Sleep line's effort; followed per field the same way as {@link SleepConfig.model}. */
  effort?: SleepEffort;
  /** Model/effort override per specialist, injected into the agent frontmatter at install. */
  specialists?: Partial<Record<SleepSpecialist, SleepSpecialistConfig>>;
  /** How many NEW tasks one sleep cycle may file (the curator chore is exempt). */
  maxNewTasksPerCycle?: number;
}

/** A governed CODE repo, SHARED across the team — name (per-project label) + canonical GitHub URL. NEVER a path. */
export interface LinkedRepo {
  /** Per-project display label (e.g. `api`). Not globally unique — the URL is the join key. */
  name: string;
  /** Canonical GitHub remote (`https://github.com/owner/repo.git`). The globally-unique key. */
  gitRemoteUrl: string;
}

export interface BrainRepoConfig {
  /**
   * `full-repo` — the WHOLE project folder (code + `.claude` + `_dream_context/`)
   * is the synced unit; full auto-sync against the project's existing `origin`
   * on the CURRENT branch. This is the only pushing mode. `in-tree` — the brain
   * is nested inside the code repo; commit-only, NEVER auto-pushes. Absent ⇒
   * `in-tree` (the safe default for every project that hasn't turned cloud sync
   * on).
   */
  mode: 'in-tree' | 'full-repo';
  /**
   * v3.3 MASTER SWITCH — cloud sync is COMPLETELY OPTIONAL. Explicit value
   * always wins. When ABSENT, the default is DERIVED: ON iff the project is
   * already GitHub-connected (code repo's `origin` remote is a github.com URL,
   * OR `taskBackend==='github'`, OR a `brainRepo.remote` is configured); OFF
   * otherwise (new/unconnected projects — stays off until the user configures
   * it via Settings or `dreamcontext brain enable`). See `resolveBrainSyncEnabled`.
   */
  enabled?: boolean;
  /** Auto-sync on `sleep done`. Default true for `full-repo`, false for `in-tree`. Gated by `enabled`. */
  autoSync?: boolean;
}

/**
 * Machine-local pointer for the brain-repo sync engine — NEVER tracked in
 * `.config.json` (which rides to teammates); lives at
 * `_dream_context/state/.brain-local.json`, gitignored.
 */
export interface BrainLocalState {
  /**
   * The real path this brain's outward syncs were set up for on THIS machine (see
   * `outward-sync-gate.ts`): a folder copy carries the original's path and stays offline.
   */
  anchorPath?: string;
  /** Absolute path to the paired code repo on THIS machine — must never be pushed. */
  codeRepoPath?: string;
  lastSyncedSha?: string;
  lastFetchAt?: number;
  /**
   * When THIS machine last finished a full sync (fetch, merge, push) with the remote in step:
   * `pushed`, or a clean `noop`. The desktop server's 24-hour background sync reads it
   * (brain-auto-sync.ts); machine-local, so one Mac's push never hides another's silence.
   */
  lastFullSyncAt?: number;
  /** Commits actually merged in on the last pull (P2 rename). */
  pulledUpdates?: number;
  /** A pull deferred an agent-class conflict to /dream-sync (P2). */
  pendingAgentMerge?: boolean;
  /**
   * C2 (github-cloud-collaboration-brain-repo-sync M3): a pull-only merge
   * touched task-referencing files under a remote task backend. The
   * BACKGROUND path (session-start detached pull) cannot auto-run the task
   * backend sync itself (best-effort, non-blocking) — it surfaces this flag so
   * the NEXT session-start instructs the user to run `dreamcontext tasks sync`.
   * The foreground path (`sleep done`) auto-runs the sync instead and never
   * needs this flag to persist.
   */
  needsTaskSync?: boolean;
  /**
   * SHA-256 of a per-project GitHub token DEMOTED for brain sync: the token
   * failed auth/permission against the origin while the global sign-in worked,
   * so cloud sync prefers the global tier while THIS exact token is present.
   * The token itself is never deleted — it may belong to the task backend
   * (a repo-scoped PAT). A newly entered token (different hash) wins again.
   * Only ever a hash — the raw value never lands in this 0644 file.
   */
  demotedTokenSha256?: string;
  /**
   * The one GitHub credential's demotion markers (github-baglanti D2): SHA-256 of the
   * per-project `github.token` per purpose it failed for while the sign-in worked.
   * `all` = GitHub said 401 (the token is dead everywhere); a purpose key = a 403 for that
   * purpose only. Only hashes; a newly entered token (different hash) wins again.
   */
  githubDemoted?: { all?: string; brain?: string; tasks?: string; browse?: string };
  /**
   * WHICH PERSON is at this keyboard (`people whoami --set <slug>`) — rung 2 of
   * the resolution ladder in `people-resolve.ts`. Machine identity, so it lives
   * in the one gitignored machine-local file and is NEVER written to the synced
   * brain. Written ONLY by an explicit `--set`, never auto-persisted: resolution
   * stays deterministic instead of mysteriously sticky. Validated (charset +
   * roster membership) on write AND on read — a hand-edit or a bad merge must
   * not be able to feed a path segment into `personFilePath`.
   */
  activePersonSlug?: string;
  /**
   * Background auto-sleep, MACHINE-LOCAL by design (Workstream C).
   *
   * Deliberately NOT in `.config.json`: a synced boolean would let one laptop's
   * "yes, sleep for me" start unattended headless cycles on every teammate's
   * machine. On by default with no approval (plan hafiza-yeni-yon D8): no block
   * means on at {@link DEFAULT_SLEEP_TRIGGER}; see {@link resolveAutoSleep}.
   */
  /**
   * RETIRED 2026-11-08: the per-project Eco mode default. Eco mode is now one setting for this
   * Mac (`agent-ui.json` `ecoMode`, ON by default), and nothing reads or writes this field any
   * more. Still parsed so an older file stays valid and a newer build could read it; never
   * consulted on the spawn path.
   */
  contextHandoffDefault?: boolean;
  /**
   * On a V2 brain: this Mac's background-sleep switch (D8). On a V1 brain the stored value is
   * 8a99127b4's approved block ({@link AutoSleepSettingV1}); V1 code reads it through
   * memory-v1/setup-config.ts.
   */
  autoSleep?: AutoSleepSetting;
  /** ISO time this Mac pressed "Move to V2" (plan hafiza-v2-ayar D7): machine-local, gitignored. */
  memoryV2PressedAt?: string;
}

/** The sleep score at which a background sleep starts, unless this Mac set its own (plan hafiza-yeni-yon D8). */
export const DEFAULT_SLEEP_TRIGGER = 100;
/** The display bands of the sleep bar, as shares of the trigger (D8: today's drowsy/sleepy/must-sleep ratios). */
export const SLEEP_BAND_SHARES = { drowsy: 0.4, sleepy: 0.67 } as const;

/**
 * This Mac's background-sleep switch (D8): on by default, a number to start at, nothing to approve.
 * `approvedAt` / `approvedFingerprint` are what an older release wrote; they are read and ignored.
 */
export interface AutoSleepSetting {
  enabled: boolean;
  /** The sleep score at which a Stop hook starts a background sleep. */
  trigger: number;
  /** Set when the stored block could not be read: it reads as off. */
  unreadable?: true;
  approvedAt?: string;
  approvedFingerprint?: string;
}

/** A stored trigger as the number it means: a number in range, or an older release's level name. */
export function triggerNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 1000) return raw;
  if (typeof raw === 'string' && /^\s*\d{1,4}\s*$/.test(raw)) return triggerNumber(Number(raw));
  if (raw === 'must-sleep') return DEFAULT_SLEEP_TRIGGER;
  if (raw === 'sleepy') return Math.round(DEFAULT_SLEEP_TRIGGER * SLEEP_BAND_SHARES.sleepy);
  return null;
}

/**
 * Read a stored `autoSleep` block (D8): `enabled:false` in any shape is off; a readable on block keeps
 * its trigger (an older level name becomes its number); anything else present is unreadable, so off.
 */
export function parseAutoSleepBlock(auto: unknown): AutoSleepSetting {
  if (auto && typeof auto === 'object' && !Array.isArray(auto)) {
    const a = auto as Record<string, unknown>;
    const trigger = a.trigger === undefined ? DEFAULT_SLEEP_TRIGGER : triggerNumber(a.trigger);
    if (a.enabled === false) return { enabled: false, trigger: trigger ?? DEFAULT_SLEEP_TRIGGER };
    if (a.enabled === true && trigger !== null) {
      return {
        enabled: true, trigger,
        ...(typeof a.approvedAt === 'string' ? { approvedAt: a.approvedAt } : {}),
        ...(typeof a.approvedFingerprint === 'string' ? { approvedFingerprint: a.approvedFingerprint } : {}),
      };
    }
  }
  return { enabled: false, trigger: DEFAULT_SLEEP_TRIGGER, unreadable: true };
}

/**
 * Whether background sleep is on for this Mac, and at what score (D8): no block is on at the
 * default trigger; a block reads as {@link parseAutoSleepBlock} says.
 */
export function resolveAutoSleep(local: BrainLocalState | null | undefined): { enabled: boolean; trigger: number; explicit: boolean } {
  const a = local?.autoSleep;
  if (!a) return { enabled: true, trigger: DEFAULT_SLEEP_TRIGGER, explicit: false };
  return { enabled: a.enabled && !a.unreadable, trigger: a.trigger, explicit: true };
}

/** The block every off switch writes (D8): always `{enabled:false}`, block or no block. */
export function autoSleepOffBlock(local: BrainLocalState | null | undefined): AutoSleepSetting {
  return { enabled: false, trigger: local?.autoSleep?.trigger ?? DEFAULT_SLEEP_TRIGGER };
}

export interface ClickUpConfig {
  teamId?: string;
  spaceId?: string;
  listId?: string;
  /** Where changelog entries land remotely. Comments are the natural ClickUp fit. */
  changelogTarget?: 'comments';
  /**
   * Shared-list scope filter (#177). `'all'` (the default, back-compat) pulls
   * every row in the list. `'project'` skips importing rows stamped as belonging
   * to ANOTHER project (`dcproject:<other>`), so two projects can share one list
   * without cross-contaminating their brains. Unstamped rows are always pulled
   * (we can't prove ownership, so we never silently drop them).
   */
  scope?: 'all' | 'project';
}

export interface GitHubConfig {
  /** Repo owner (user or org login). The pickable "container" is `owner/repo`. */
  owner?: string;
  /** Repo name. */
  repo?: string;
  /** Where changelog entries land remotely. Comments are the natural GitHub fit. */
  changelogTarget?: 'comments';
}

export interface PersonIdentity {
  /** Optional role label (seedable from knowledge/team_owners.md). */
  role?: string;
  /** ClickUp member id for assignee mapping. */
  clickupMemberId?: string;
  /** Env var holding this person's API token (per-user rate limits). */
  tokenEnv?: string;
  /**
   * GitHub login this person signs into dreamcontext with (github-cloud-
   * collaboration-brain-repo-sync C3). Drives `mapLoginToPerson` — the brain
   * commit author tier layered ON TOP of the M1 git-identity tiering.
   */
  githubLogin?: string;
}

function sanitizeClickUp(raw: unknown): ClickUpConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: ClickUpConfig = {};
  if (typeof o.teamId === 'string') out.teamId = o.teamId;
  if (typeof o.spaceId === 'string') out.spaceId = o.spaceId;
  if (typeof o.listId === 'string') out.listId = o.listId;
  if (o.changelogTarget === 'comments') out.changelogTarget = o.changelogTarget;
  if (o.scope === 'all' || o.scope === 'project') out.scope = o.scope;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeGitHub(raw: unknown): GitHubConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: GitHubConfig = {};
  if (typeof o.owner === 'string') out.owner = o.owner;
  if (typeof o.repo === 'string') out.repo = o.repo;
  if (o.changelogTarget === 'comments') out.changelogTarget = o.changelogTarget;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeBrainRepo(raw: unknown): BrainRepoConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  // Any value other than 'full-repo' (including the removed legacy 'separate')
  // resolves to the safe 'in-tree' baseline — no migration, no notice.
  const mode: BrainRepoConfig['mode'] = o.mode === 'full-repo' ? 'full-repo' : 'in-tree';
  const out: BrainRepoConfig = { mode };
  if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
  if (typeof o.autoSync === 'boolean') out.autoSync = o.autoSync;
  return out;
}

function sanitizeLearning(raw: unknown): LearningConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.enabled !== 'boolean') return undefined;
  return { enabled: o.enabled };
}

/** Positive integer in `[min, max]`, else undefined. Never throws — a garbage
 *  config must degrade to defaults, not break the Stop hook. */
function sanitizeIntInRange(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return undefined;
  return raw >= min && raw <= max ? raw : undefined;
}

/**
 * Gate the `sleep: {}` block. DEFENSIVE BY CONSTRUCTION: every invalid field is
 * DROPPED (so it falls back to its default) and nothing here ever throws — this
 * runs inside `readSetupConfig`, which the Stop hook calls on every turn.
 *
 * Monotonicity is NOT enforced here (a partial override is legal: setting only
 * `mustSleep` is the common case). `resolveSleepThresholds` merges over the
 * defaults and rejects a non-monotonic RESULT, which is the only place the full
 * ordering is knowable.
 */
function sanitizeSleep(raw: unknown): SleepConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: SleepConfig = {};

  if (o.thresholds !== null && typeof o.thresholds === 'object' && !Array.isArray(o.thresholds)) {
    const t = o.thresholds as Record<string, unknown>;
    const thresholds: NonNullable<SleepConfig['thresholds']> = {};
    for (const key of ['drowsy', 'sleepy', 'mustSleep'] as const) {
      const v = sanitizeIntInRange(t[key], 1, 1000);
      if (v !== undefined) thresholds[key] = v;
    }
    if (Object.keys(thresholds).length > 0) out.thresholds = thresholds;
  }

  const lineModel = typeof o.model === 'string' ? sanitizeModel(o.model) : '';
  if (lineModel) out.model = lineModel;
  if (typeof o.effort === 'string' && (SLEEP_EFFORT_LEVELS as readonly string[]).includes(o.effort)) {
    out.effort = o.effort as SleepEffort;
  }

  if (o.specialists !== null && typeof o.specialists === 'object' && !Array.isArray(o.specialists)) {
    const src = o.specialists as Record<string, unknown>;
    const specialists: NonNullable<SleepConfig['specialists']> = {};
    // D20: an override of one of the four merged helpers maps onto the Sleep line (strongest wins),
    // unless the line holds its own choice already.
    const merged = mergedHelperOverride(src);
    if (merged.model && out.model === undefined) out.model = merged.model;
    if (merged.effort && out.effort === undefined) out.effort = merged.effort;
    for (const [name, value] of Object.entries(src)) {
      // Unknown specialist names are dropped, not carried.
      if (!isSleepSpecialist(name)) continue;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      const entry: SleepSpecialistConfig = {};
      // Same gate as every `claude --model` spawn — one regex, no second copy.
      const model = typeof v.model === 'string' ? sanitizeModel(v.model) : '';
      if (model) entry.model = model;
      if (typeof v.effort === 'string' && (SLEEP_EFFORT_LEVELS as readonly string[]).includes(v.effort)) {
        entry.effort = v.effort as SleepEffort;
      }
      if (Object.keys(entry).length > 0) specialists[name] = entry;
    }
    if (Object.keys(specialists).length > 0) out.specialists = specialists;
  }

  // 0 is legal and means "file no tasks at all" (the curator chore stays exempt).
  const cap = sanitizeIntInRange(o.maxNewTasksPerCycle, 0, 50);
  if (cap !== undefined) out.maxNewTasksPerCycle = cap;

  return Object.keys(out).length > 0 ? out : undefined;
}

/** The four specialists a V1 brain tunes (8a99127b4's `SLEEP_SPECIALISTS`). */
export const SLEEP_SPECIALISTS_V1 = ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn'] as const;

/**
 * 8a99127b4's `sanitizeSleep`, for a V1 brain (plan hafiza-v2-ayar C2): the four specialist pins
 * are kept as they are, never mapped onto the Sleep line. Returned in the V2 shape's type; its
 * `specialists` keys are the four V1 names (read them through memory-v1/setup-config.ts).
 */
export function sanitizeSleepV1(raw: unknown): SleepConfig | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: SleepConfig = {};

  if (o.thresholds !== null && typeof o.thresholds === 'object' && !Array.isArray(o.thresholds)) {
    const t = o.thresholds as Record<string, unknown>;
    const thresholds: NonNullable<SleepConfig['thresholds']> = {};
    for (const key of ['drowsy', 'sleepy', 'mustSleep'] as const) {
      const v = sanitizeIntInRange(t[key], 1, 1000);
      if (v !== undefined) thresholds[key] = v;
    }
    if (Object.keys(thresholds).length > 0) out.thresholds = thresholds;
  }

  const lineModel = typeof o.model === 'string' ? sanitizeModel(o.model) : '';
  if (lineModel) out.model = lineModel;
  if (typeof o.effort === 'string' && (SLEEP_EFFORT_LEVELS as readonly string[]).includes(o.effort)) {
    out.effort = o.effort as SleepEffort;
  }

  if (o.specialists !== null && typeof o.specialists === 'object' && !Array.isArray(o.specialists)) {
    const src = o.specialists as Record<string, unknown>;
    const specialists: Record<string, SleepSpecialistConfig> = {};
    for (const [name, value] of Object.entries(src)) {
      // Unknown specialist names are dropped, not carried.
      if (!(SLEEP_SPECIALISTS_V1 as readonly string[]).includes(name)) continue;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      const entry: SleepSpecialistConfig = {};
      // Same gate as every `claude --model` spawn — one regex, no second copy.
      const model = typeof v.model === 'string' ? sanitizeModel(v.model) : '';
      if (model) entry.model = model;
      if (typeof v.effort === 'string' && (SLEEP_EFFORT_LEVELS as readonly string[]).includes(v.effort)) {
        entry.effort = v.effort as SleepEffort;
      }
      if (Object.keys(entry).length > 0) specialists[name] = entry;
    }
    if (Object.keys(specialists).length > 0) out.specialists = specialists as NonNullable<SleepConfig['specialists']>;
  }

  // 0 is legal and means "file no tasks at all" (the curator chore stays exempt).
  const cap = sanitizeIntInRange(o.maxNewTasksPerCycle, 0, 50);
  if (cap !== undefined) out.maxNewTasksPerCycle = cap;

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Keep ONLY `{name, gitRemoteUrl}` (both non-empty strings) per entry — a
 * hand-injected `path` (or any other stray key) is DROPPED, so a local path can
 * never leak into the shared, pushed config (defense-in-depth on the
 * path-never-tracked invariant). Does NOT canonicalize (that would couple this
 * file to git-sync and risk a circular import); `linkRepo` persists canonical and
 * `resolveLinkedRepos`/the snapshot render canonical. Absent/empty ⇒ undefined.
 */
function sanitizeLinkedRepos(raw: unknown): LinkedRepo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: LinkedRepo[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.name !== 'string' || typeof e.gitRemoteUrl !== 'string') continue;
    if (!e.name.trim() || !e.gitRemoteUrl.trim()) continue;
    out.push({ name: e.name, gitRemoteUrl: e.gitRemoteUrl });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizePeopleIdentity(raw: unknown): Record<string, PersonIdentity> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, PersonIdentity> = {};
  for (const [slug, val] of Object.entries(raw as Record<string, unknown>)) {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) continue;
    const v = val as Record<string, unknown>;
    const id: PersonIdentity = {};
    if (typeof v.role === 'string') id.role = v.role;
    if (typeof v.clickupMemberId === 'string') id.clickupMemberId = v.clickupMemberId;
    if (typeof v.tokenEnv === 'string') id.tokenEnv = v.tokenEnv;
    if (typeof v.githubLogin === 'string') id.githubLogin = v.githubLogin;
    out[slug] = id;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function configPath(projectRoot: string): string {
  return join(projectRoot, CONFIG_REL_PATH);
}

/**
 * Keep only the fields we understand, each independently validated — this object is
 * rebuilt field by field on every read, so anything not named here is DROPPED (and
 * would be dropped again on the next `updateSetupConfig` write, silently losing a
 * user's setting). Returns undefined for an absent/empty block so the config file
 * stays clean for a project that never touched the feature.
 */
function sanitizeContextHandoff(raw: unknown): ContextHandoffConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Partial<ContextHandoffConfig>;
  const out: ContextHandoffConfig = {};
  if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
  if (typeof o.nudgeAt === 'number' && Number.isFinite(o.nudgeAt)) out.nudgeAt = o.nudgeAt;
  if (typeof o.hardAt === 'number' && Number.isFinite(o.hardAt)) out.hardAt = o.hardAt;
  if (typeof o.remindEvery === 'number' && Number.isFinite(o.remindEvery)) out.remindEvery = o.remindEvery;
  if (o.child && typeof o.child === 'object' && !Array.isArray(o.child)) {
    const c = o.child as Record<string, unknown>;
    const child: NonNullable<ContextHandoffConfig['child']> = {};
    for (const k of ['nudgeAt', 'hardAt', 'remindEvery'] as const) {
      if (typeof c[k] === 'number' && Number.isFinite(c[k])) child[k] = c[k] as number;
    }
    if (Object.keys(child).length > 0) out.child = child;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeFirstRead(raw: unknown): FirstReadClaim | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.job !== 'string' || !o.job.trim() || typeof o.at !== 'string') return undefined;
  return { job: o.job, at: o.at };
}

export function readSetupConfig(projectRoot: string): SetupConfig | null {
  const path = configPath(projectRoot);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<SetupConfig>;
    return {
      platforms: Array.isArray(parsed.platforms) ? parsed.platforms as PlatformId[] : [],
      packs: Array.isArray(parsed.packs) ? parsed.packs.filter((p): p is string => typeof p === 'string') : [],
      multiProduct: Array.isArray(parsed.multiProduct)
        ? parsed.multiProduct.filter((p): p is string => typeof p === 'string')
        : false,
      // Absent / non-array ⇒ undefined (single-person). Filter to strings so a
      // malformed roster can never leak non-string entries downstream.
      people: Array.isArray(parsed.people)
        ? parsed.people.filter((p): p is string => typeof p === 'string')
        : undefined,
      setupVersion: typeof parsed.setupVersion === 'string' ? parsed.setupVersion : '0.0.0',
      // Default true: absent in legacy configs means "disable native memory".
      disableNativeMemory:
        typeof parsed.disableNativeMemory === 'boolean' ? parsed.disableNativeMemory : true,
      // Absent / unknown value ⇒ undefined (treated as "local" everywhere).
      taskBackend:
        parsed.taskBackend === 'local' || parsed.taskBackend === 'clickup' || parsed.taskBackend === 'github'
          ? parsed.taskBackend
          : undefined,
      cloudTaskManagement:
        typeof parsed.cloudTaskManagement === 'boolean' ? parsed.cloudTaskManagement : undefined,
      clickup: sanitizeClickUp(parsed.clickup),
      github: sanitizeGitHub(parsed.github),
      peopleIdentity: sanitizePeopleIdentity(parsed.peopleIdentity),
      // Retired flag, preserved verbatim so a rewrite never drops it silently.
      shareable: typeof parsed.shareable === 'boolean' ? parsed.shareable : undefined,
      brainRepo: sanitizeBrainRepo(parsed.brainRepo),
      linkedRepos: sanitizeLinkedRepos(parsed.linkedRepos),
      // Absent / blank / non-string ⇒ undefined (identity is derived downstream).
      projectId:
        typeof parsed.projectId === 'string' && parsed.projectId.trim() ? parsed.projectId.trim() : undefined,
      learning: sanitizeLearning(parsed.learning),
      sleep: onMemoryV1(projectRoot) ? sanitizeSleepV1(parsed.sleep) : sanitizeSleep(parsed.sleep),
      contextHandoff: sanitizeContextHandoff(parsed.contextHandoff),
      agentSync: (parsed as { agentSync?: unknown }).agentSync === true ? true : undefined,
      firstRead: sanitizeFirstRead((parsed as { firstRead?: unknown }).firstRead),
    };
  } catch {
    return null;
  }
}

export function writeSetupConfig(projectRoot: string, config: SetupConfig): void {
  const path = configPath(projectRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

/** The raw object in `.config.json`, or {} when it is absent or not a JSON object. */
function readRawSetupConfig(projectRoot: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(configPath(projectRoot), 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * Merge new values into existing config (or create new). Returns final config.
 * `undefined` fields are left untouched.
 *
 * Every top-level key this CLI does not model is written back exactly as it was
 * (plan npmsiz-beta C12): the file is shared, and a newer CLI (a Beta teammate's) may have
 * added keys this older one does not know. A rewrite here must not drop them. A key this CLI
 * DOES model but reads as malformed is dropped, never copied back raw: its sanitiser is the
 * guard (a rejected linkedRepos entry may carry a local path the shared file must not hold).
 */
export function updateSetupConfig(
  projectRoot: string,
  patch: Partial<SetupConfig>,
): SetupConfig {
  const existing = readSetupConfig(projectRoot) ?? {
    platforms: [],
    packs: [],
    multiProduct: false,
    setupVersion: '0.0.0',
    disableNativeMemory: true,
  };
  const next: SetupConfig = {
    platforms: patch.platforms ?? existing.platforms,
    packs: patch.packs ?? existing.packs,
    multiProduct: patch.multiProduct ?? existing.multiProduct,
    people: patch.people ?? existing.people,
    setupVersion: patch.setupVersion ?? existing.setupVersion,
    disableNativeMemory: patch.disableNativeMemory ?? existing.disableNativeMemory,
    taskBackend: patch.taskBackend ?? existing.taskBackend,
    cloudTaskManagement: patch.cloudTaskManagement ?? existing.cloudTaskManagement,
    clickup: patch.clickup ?? existing.clickup,
    github: patch.github ?? existing.github,
    peopleIdentity: patch.peopleIdentity ?? existing.peopleIdentity,
    shareable: patch.shareable ?? existing.shareable,
    brainRepo: patch.brainRepo ?? existing.brainRepo,
    linkedRepos: patch.linkedRepos ?? existing.linkedRepos,
    projectId: patch.projectId ?? existing.projectId,
    learning: patch.learning ?? existing.learning,
    sleep: patch.sleep ?? existing.sleep,
    contextHandoff: patch.contextHandoff ?? existing.contextHandoff,
    // Never written false: once on, a rewrite keeps it on.
    agentSync: patch.agentSync ?? existing.agentSync,
    // Written once: an existing claim is never replaced by a patch.
    firstRead: existing.firstRead ?? patch.firstRead,
  };
  // Keys this CLI models come from `next` only: one it read as malformed is dropped, never
  // copied back raw (a rejected linkedRepos entry may carry a local path the shared file must not).
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(readRawSetupConfig(projectRoot))) if (!(k in next)) out[k] = v;
  for (const [k, v] of Object.entries(next)) if (v !== undefined) out[k] = v;
  writeSetupConfig(projectRoot, out as unknown as SetupConfig);
  return next;
}

/**
 * Physically DELETE keys from `.config.json`.
 *
 * `updateSetupConfig`'s `patch.X ?? existing.X` merge cannot express deletion —
 * `undefined` means "leave alone" by design — so a retiring key (0.23.0's
 * `people`) needs its own verb. Operates on the RAW parsed object rather than a
 * `SetupConfig` round-trip so that any key this module does not model survives
 * the rewrite untouched.
 *
 * No-op when the file is absent, or when none of `keys` is present (so a
 * re-run of the migration that owns this leaves the file byte-identical).
 * THROWS on a present-but-unparseable config: silently rewriting a file we
 * could not read would destroy it.
 */
export function deleteSetupConfigKeys(projectRoot: string, keys: Array<keyof SetupConfig>): void {
  const path = configPath(projectRoot);
  if (!existsSync(path)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (err) {
    throw new Error(`${CONFIG_REL_PATH} is not valid JSON — refusing to rewrite it: ${(err as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const raw = parsed as Record<string, unknown>;
  let removed = false;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      delete raw[key];
      removed = true;
    }
  }
  if (!removed) return;
  writeFileSync(path, JSON.stringify(raw, null, 2) + '\n', 'utf-8');
}

/**
 * Proactive learning layer gate. Default OFF: absent config, absent
 * `learning`, or `enabled !== true` all resolve to disabled — the layer is
 * opt-in per project (see `SetupConfig.learning`).
 */
export function isLearningEnabled(config: SetupConfig | null | undefined): boolean {
  return config?.learning?.enabled === true;
}

// ─── Brain-local state (machine-local, gitignored — never tracked) ──────────

const BRAIN_LOCAL_REL_PATH = '_dream_context/state/.brain-local.json';

function brainLocalPath(projectRoot: string): string {
  return join(projectRoot, BRAIN_LOCAL_REL_PATH);
}

/** Read `.brain-local.json`. Missing / corrupt ⇒ `{}` (never throws). */
export function readBrainLocal(projectRoot: string): BrainLocalState {
  const path = brainLocalPath(projectRoot);
  if (!existsSync(path)) return {};
  const v1 = onMemoryV1(projectRoot);
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<BrainLocalState>;
    const out: BrainLocalState = {};
    if (typeof parsed.anchorPath === 'string' && parsed.anchorPath) out.anchorPath = parsed.anchorPath;
    if (typeof parsed.codeRepoPath === 'string') out.codeRepoPath = parsed.codeRepoPath;
    if (typeof parsed.lastSyncedSha === 'string') out.lastSyncedSha = parsed.lastSyncedSha;
    if (typeof parsed.lastFetchAt === 'number') out.lastFetchAt = parsed.lastFetchAt;
    if (typeof parsed.lastFullSyncAt === 'number' && Number.isFinite(parsed.lastFullSyncAt)) out.lastFullSyncAt = parsed.lastFullSyncAt;
    if (typeof parsed.pulledUpdates === 'number') out.pulledUpdates = parsed.pulledUpdates;
    if (typeof parsed.pendingAgentMerge === 'boolean') out.pendingAgentMerge = parsed.pendingAgentMerge;
    if (typeof parsed.needsTaskSync === 'boolean') out.needsTaskSync = parsed.needsTaskSync;
    if (typeof parsed.demotedTokenSha256 === 'string') out.demotedTokenSha256 = parsed.demotedTokenSha256;
    const gd = parsed.githubDemoted;
    if (gd && typeof gd === 'object' && !Array.isArray(gd)) {
      const marks: NonNullable<BrainLocalState['githubDemoted']> = {};
      for (const k of ['all', 'brain', 'tasks', 'browse'] as const) {
        if (typeof gd[k] === 'string') marks[k] = gd[k];
      }
      out.githubDemoted = marks;
    }
    if (typeof parsed.activePersonSlug === 'string') out.activePersonSlug = parsed.activePersonSlug;
    if (typeof parsed.contextHandoffDefault === 'boolean') out.contextHandoffDefault = parsed.contextHandoffDefault;
    // This Mac pressed "Move to V2" (plan hafiza-v2-ayar D7): kept in both versions, so a V1 write
    // between the press and its mark never drops it.
    if (typeof parsed.memoryV2PressedAt === 'string') out.memoryV2PressedAt = parsed.memoryV2PressedAt;
    if (v1) {
      // 8a99127b4 on a V1 brain: validated field by field; a half-written or hand-edited block
      // is left out (off), and no block means off.
      const auto = parseAutoSleepBlockV1(parsed.autoSleep);
      if (auto) out.autoSleep = auto as unknown as AutoSleepSetting;
      return out;
    }
    // Background auto-sleep (D8): no block reads as on; a block that is present but cannot be read
    // reads as off, and `enabled:false` in any shape is off.
    if ('autoSleep' in parsed && parsed.autoSleep !== undefined) out.autoSleep = parseAutoSleepBlock(parsed.autoSleep);
    return out;
  } catch {
    // 8a99127b4 on a V1 brain: a corrupt file reads as `{}`.
    if (v1) return {};
    // A file that is there but cannot be read: background sleep reads as off (D8), never as a silent yes.
    return { autoSleep: { enabled: false, trigger: DEFAULT_SLEEP_TRIGGER, unreadable: true } };
  }
}

/** The approved auto-sleep block a V1 brain stores (8a99127b4's shape). */
export interface AutoSleepSettingV1 {
  enabled: boolean;
  /** Debt level at which a Stop hook may dispatch a background cycle. */
  trigger: 'must-sleep' | 'sleepy';
  approvedAt: string;
  approvedFingerprint: string;
}

/** 8a99127b4's field-by-field read of the auto-sleep block; null when anything is off. */
export function parseAutoSleepBlockV1(auto: unknown): AutoSleepSettingV1 | null {
  if (!auto || typeof auto !== 'object' || Array.isArray(auto)) return null;
  const a = auto as Record<string, unknown>;
  if (
    typeof a.enabled === 'boolean'
    && (a.trigger === 'must-sleep' || a.trigger === 'sleepy')
    && typeof a.approvedAt === 'string'
    && typeof a.approvedFingerprint === 'string'
  ) {
    return { enabled: a.enabled, trigger: a.trigger, approvedAt: a.approvedAt, approvedFingerprint: a.approvedFingerprint };
  }
  return null;
}

/**
 * Merge-write `.brain-local.json` (0644 — not a secret, but never tracked: brain-repo `.gitignore` covers it).
 * Atomic (a unique temp file, then rename): the file also holds the auto-sleep consent and
 * `codeRepoPath`, and since Settings → Eco mode writes it too, a write cut short must never
 * leave it half-written, which `readBrainLocal` would read as `{}`.
 */
export function writeBrainLocal(projectRoot: string, patch: Partial<BrainLocalState>): BrainLocalState {
  const existing = readBrainLocal(projectRoot);
  const next: BrainLocalState = { ...existing, ...patch };
  // The "could not be read" mark is a reading, never a stored value: the block it marks is written as off.
  if (next.autoSleep?.unreadable) next.autoSleep = { enabled: false, trigger: next.autoSleep.trigger };
  const path = brainLocalPath(projectRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return next;
}

/**
 * Multi-person status is DERIVED, never persisted: a project is multi-person iff
 * its roster lists more than one human. Absent/short roster ⇒ single-person.
 * Mirrors the `multiProduct` length check so every surface gates identically.
 *
 * @deprecated Retired in 0.23.0 with `SetupConfig.people` — use
 * `isMultiPersonVault(contextRoot)` from `people-store.ts`, which reads the real
 * roster. Retained ONLY so the 0.23.0 migration can read a legacy config and so
 * the wave-2 call sites (`snapshot.ts`, `tasks.ts`) keep compiling until they
 * are re-pointed.
 */
// SUNSET: remove in 0.24.0
export function isMultiPerson(config: SetupConfig | null | undefined): boolean {
  return (config?.people?.length ?? 0) > 1;
}
