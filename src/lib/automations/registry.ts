import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { FileCacheRefused, readFileCachedSync } from '../live-data/file-cache.js';
import { randomBytes, createHash } from 'node:crypto';
import {
  APPROVAL_DIFF_FIELDS,
  APPROVAL_PAYLOAD_VERSION,
  AutomationError,
  DEFAULT_AGENT_AUTONOMY,
  needsOwnerConsent,
  storedReply,
  type ApprovalPayloadFields,
  type ApprovalUse,
  type AutomationManifest,
  type AutomationSlot,
  type FlowGraph,
  type RunKind,
} from './types.js';
import { classifyAutomationSlot, contextRootOf } from '../agents/slot.js';
import { assertOwned, currentLogin, foreignOwner } from '../agents/owner.js';
import { GLOBAL_REGISTRY_KEY } from '../agents/scope.js';
import { overlayApprovedText, pruneApprovedTexts, readApprovedText, saveApprovedText } from './approved-text.js';
import { realPath } from '../real-path.js';
import { reservedVaultAtPath } from '../vaults.js';
import { conditionSha } from './condition.js';
import { showHiddenChars } from '../hidden-chars.js';

/**
 * Automations registry — the machine-local approval tripwire + project
 * registry, plus the dispatcher heartbeat. Mirrors `src/lib/linked-repos.ts`
 * EXACTLY for file mechanics: injectable `home` (defaults to `homedir()`),
 * atomic temp(pid+nonce)+rename writes, never-throw sanitizing reads.
 *
 * TYPES-ONLY import from `./types.js` — never `./store.js`. That keeps this
 * module home-injectable and layout-independent, testable against a literal
 * `AutomationManifest` object with no filesystem manifest required. The other
 * imports are `../agents/owner.js` (the `not_owner` verdict; it reads the
 * signed-in login through the injected home, no store) and `../agents/slot.js`, which imports no store either: the agent
 * approval writes re-classify the automation slot INSIDE their own registry
 * write, so they never trust a classification made earlier by a caller.
 *
 * Two files, deliberately separate:
 *  - `~/.dreamcontext/automations.json` — { projects: { <projectRoot>: { approvals } } }.
 *    Machine-local, never synced. Mutated only by explicit human actions
 *    (create/approve/revoke/register), so a lock-free read→mutate→rename is
 *    safe here exactly as it is in linked-repos.json.
 *  - `~/.dreamcontext/automations-tick.json` — the dispatcher heartbeat.
 *    Written automatically every ~minute by `tick`. Putting that on the
 *    SAME file as `approvals` would let a lost update (tick reads {A}, a user
 *    approves B and writes {A,B}, tick writes back its stale {A}) silently
 *    revert an approval the user just made — a worse instance of the exact
 *    reflexive-approval failure the tripwire exists to prevent. A separate
 *    file removes that race BY CONSTRUCTION: the two writers never share a
 *    rewrite unit, so no lock protocol is needed.
 */

// ─── Registry types ─────────────────────────────────────────────────────────

/** One slug's approval record. `payloadVersion` lets a future hash-format
 *  change force clean re-approval (`payload-format-changed`) instead of
 *  comparing two incomparable hashes. */
export interface ApprovalEntry {
  manifestSha256: string;
  approvedAt: string;
  payloadVersion: string;
  /** The home board the approved manifest named, when it named one. Recorded
   *  so the spawn path can refuse a manifest whose board disagrees with what a
   *  human here approved, even if the hash were somehow made to match. Absent
   *  for an ordinary agent and on every entry written before this field. */
  whiteboard?: string;
  /** The tool the approved manifest ran on, when it was not Claude (Track T W4): what tells a
   *  later save that the target is waiting for the owner, not merely edited. */
  tool?: string;
  /** One short hash per reviewed field (`APPROVAL_DIFF_FIELDS`, plus `mode`) of what was stamped,
   *  machine-local and OUTSIDE the hashed payload: what lets the one approval card name the fields
   *  a synced or waiting change moved (`changedApprovalFields`). Never part of the verdict, so an
   *  entry written before it existed judges exactly as before. */
  fieldHashes?: Record<string, string>;
  /**
   * Whether a home-board agent approved here is limited to its board (owner 2026-11-07: a home
   * board is a presentation surface, never a permission scope, unless the agent opts in with
   * `scope: board`). Written for every entry of a target that has a home board, OUTSIDE the
   * hashed payload:
   *   - `board` — the approved manifest says `scope: board`;
   *   - `open`  — it does not, and nothing holds it: it runs under its autonomy level;
   *   - `held`  — it does not, but it was a board agent before this field existed, and the owner
   *               has not yet said whether it should stay limited (`board-scope.ts`
   *               `boardScopeQuestion`): it stays limited until he answers.
   * Absent on an entry written before this field: such an entry of a board agent reads as `held`
   * (fail closed), so an upgrade widens nobody.
   */
  boardScope?: BoardScopeMarker;
  /**
   * Who consented to THIS hash, when it carries a field only the owner may approve (`target`,
   * a Telegram `reply`; `needsOwnerConsent`). Written only by the owner's page and his main
   * Super's `super schedule` verb (never a terminal: it cannot prove who is typing); every other
   * stamp site writes none, so
   * such a manifest stamped there reads as never-approved and waits for his card. Kept across a
   * re-stamp of the SAME hash. Outside the hashed payload.
   */
  consent?: ApprovalConsent;
  /**
   * The witness mark of a condition script (kosullu-otomasyon C2): the `conditionSha` of the
   * condition (and its wake switch) a HUMAN saw or wrote when this entry was stamped. A condition
   * runs only under an entry whose mark equals its sha. Written only by {@link approvalEntryFor},
   * only from a witness (the owner's own terminal, a card whose shown hash is the disk's) or
   * carried over unchanged from the entry it replaces. Outside the hashed payload.
   */
  conditionWitnessed?: string;
}

/**
 * Who saw a condition being approved. `owner-terminal`: the owner wrote it at his own terminal
 * (`create`/`edit` with no agent marker, `agentDriven` false). `shown`: a surface showed him the
 * manifest whose hash is `hash` (the CLI's `approve`, the Sleepy card, the AI Team approve). The
 * shown hash proves the view was fresh, not who sent it: the owner-page origin check stays the
 * boundary on the server.
 */
export type ConditionWitness = { kind: 'owner-terminal' } | { kind: 'shown'; hash: string };

/** Thrown when a manifest's condition would be stamped without a human witness, or the manifest
 *  cannot run at all (`conditionError`). Nothing is written. Callers leave the routine waiting
 *  for the owner's card. */
export class ConditionNeedsWitness extends AutomationError {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionNeedsWitness';
  }
}

/** See {@link ApprovalEntry.consent}. */
export type ApprovalConsent = 'owner-page' | 'super-verb';
const APPROVAL_CONSENTS: ReadonlySet<string> = new Set(['owner-page', 'super-verb']);

/** See {@link ApprovalEntry.boardScope}. */
export type BoardScopeMarker = 'board' | 'open' | 'held';
const BOARD_SCOPE_MARKERS: ReadonlySet<string> = new Set(['board', 'open', 'held']);

/** One project's approvals, keyed by automation slug. */
export interface ProjectRegistryEntry {
  approvals: Record<string, ApprovalEntry>;
  /**
   * Direct approvals of agents' CALL TARGETS, keyed by agent slug. A separate
   * map, never `approvals`: an agent and an automation may share a slug (a
   * migrated pair), and approving the agent must never overwrite the
   * automation's record. Absent on every registry written before agents existed.
   */
  agentApprovals?: Record<string, ApprovalEntry>;
}

/** On-disk shape of `~/.dreamcontext/automations.json`. Keyed by absolute
 *  project root (the directory containing `_dream_context/`). */
export interface AutomationsRegistry {
  projects: Record<string, ProjectRegistryEntry>;
}

/** On-disk shape of `~/.dreamcontext/automations-tick.json`. All-null when the
 *  dispatcher has never ticked (or the file is missing/malformed). */
export interface DispatcherHeartbeat {
  lastTickStartedAt: string | null;
  lastTickCompletedAt: string | null;
  lastTickDurationMs: number | null;
}

// ─── Paths ───────────────────────────────────────────────────────────────────

/** Path to the machine-global automations registry. Injectable `home` for testability. */
export function automationsRegistryPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'automations.json');
}

/** Path to the machine-global dispatcher heartbeat — a SEPARATE file from the
 *  registry (see the module doc for why). Injectable `home` for testability. */
export function dispatcherHeartbeatPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'automations-tick.json');
}

// ─── Atomic write helper (shared shape, pid+nonce temp name) ────────────────

/** Serialise `data` to a sibling temp file (pid + random nonce in the name so
 *  two writers never pick the same scratch path), then `rename` it over
 *  `filePath`. A reader never observes a half-written file. */
function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  renameSync(tmp, filePath);
}

// ─── Registry read (never throws, sanitizes) ────────────────────────────────

function isValidApprovalEntry(v: unknown): v is ApprovalEntry {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.manifestSha256 === 'string' &&
    e.manifestSha256.length > 0 &&
    typeof e.approvedAt === 'string' &&
    typeof e.payloadVersion === 'string' &&
    // Optional, but when present it must be a non-empty string. A malformed
    // value drops the entry (reads as never-approved): failing closed costs a
    // re-approval, failing open could unscope a board agent.
    (e.whiteboard === undefined || (typeof e.whiteboard === 'string' && e.whiteboard.length > 0)) &&
    (e.tool === undefined || typeof e.tool === 'string') &&
    // A malformed marker drops the entry (fail closed): a bad value must never read as `open`.
    (e.boardScope === undefined || (typeof e.boardScope === 'string' && BOARD_SCOPE_MARKERS.has(e.boardScope))) &&
    // Display data only: a malformed map drops the entry like any other bad field (fail closed).
    (e.fieldHashes === undefined || isFieldHashMap(e.fieldHashes)) &&
    (e.consent === undefined || (typeof e.consent === 'string' && APPROVAL_CONSENTS.has(e.consent))) &&
    (e.conditionWitnessed === undefined || (typeof e.conditionWitnessed === 'string' && /^[0-9a-f]{64}$/.test(e.conditionWitnessed)))
  );
}

function isFieldHashMap(v: unknown): v is Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v as Record<string, unknown>).every(([k, h]) => k.length > 0 && k.length <= 40 && typeof h === 'string' && h.length <= 64);
}

/** Keep only well-formed entries; a malformed sibling never costs the others. */
function sanitizeApprovalMap(raw: object): Record<string, ApprovalEntry> {
  const out: Record<string, ApprovalEntry> = {};
  for (const [slug, approval] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof slug === 'string' && slug.length > 0 && isValidApprovalEntry(approval)) out[slug] = approval;
  }
  return out;
}

/**
 * Read the automations registry. Missing file ⇒ `{ projects: {} }`; malformed
 * JSON ⇒ `{ projects: {} }` + a logged notice; a project entry whose
 * `approvals` isn't a plain object is dropped; within a project, an approval
 * entry that doesn't match {@link ApprovalEntry}'s shape is dropped — sibling
 * valid entries are kept. NEVER throws (a corrupt machine-global file must
 * never break a tick or a session-start glance).
 */
export function readAutomationsRegistry(home?: string): AutomationsRegistry {
  return structuredClone(registryView(home));
}

/** Sanitized registries, one per kept parse: built once each time the file changes. */
const sanitizedByParse = new WeakMap<object, AutomationsRegistry>();

/**
 * The registry for a caller that only READS it: shared and frozen, sanitized once per file
 * change instead of once per call (an agents listing asks it once per agent). Never hand it to a
 * writer: {@link readAutomationsRegistry} gives those a private copy.
 */
function registryView(home?: string): AutomationsRegistry {
  const filePath = automationsRegistryPath(home);
  let parsed: unknown;
  try {
    // Parsed again only when the file changed (plan canli-veri-katmani C6). The kept parse is
    // shared, so what is returned below is a private deep copy: callers change it in place, and a
    // write that then fails must never leave an approval in memory that is not on disk.
    parsed = readFileCachedSync(filePath, 'automations-registry', parseRegistryText);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { projects: {} };
    // A registry kept as a symbolic link (a dotfiles setup) is read the way it always was.
    if (err instanceof FileCacheRefused) {
      try { parsed = parseRegistryText(readFileSync(filePath, 'utf-8')); } catch { parsed = MALFORMED; }
    } else {
      parsed = MALFORMED;
    }
  }
  if (parsed === MALFORMED) {
    console.error('[dreamcontext] automations.json is malformed — treating registry as empty.');
    return { projects: {} };
  }
  if (!parsed || typeof parsed !== 'object') return sanitizeRegistry(parsed as null);
  let view = sanitizedByParse.get(parsed);
  if (!view) {
    view = deepFreezeRegistry(sanitizeRegistry(parsed as Partial<AutomationsRegistry>));
    sanitizedByParse.set(parsed, view);
  }
  return view;
}

function deepFreezeRegistry<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreezeRegistry((v as Record<string, unknown>)[k]);
  }
  return v;
}

const MALFORMED = Symbol('malformed');

function parseRegistryText(text: string): unknown {
  try { return JSON.parse(text) as unknown; } catch { return MALFORMED; }
}

function sanitizeRegistry(parsed: Partial<AutomationsRegistry> | null): AutomationsRegistry {
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.projects === null ||
    typeof parsed.projects !== 'object' ||
    Array.isArray(parsed.projects)
  ) {
    return { projects: {} };
  }
  const projects: Record<string, ProjectRegistryEntry> = {};
  for (const [projectRoot, entry] of Object.entries(parsed.projects as Record<string, unknown>)) {
    if (typeof projectRoot !== 'string' || projectRoot.length === 0) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rawApprovals = (entry as Record<string, unknown>).approvals;
    if (!rawApprovals || typeof rawApprovals !== 'object' || Array.isArray(rawApprovals)) continue;
    const approvals = sanitizeApprovalMap(rawApprovals);
    const rawAgent = (entry as Record<string, unknown>).agentApprovals;
    const agentApprovals =
      rawAgent && typeof rawAgent === 'object' && !Array.isArray(rawAgent) ? sanitizeApprovalMap(rawAgent) : {};
    projects[projectRoot] =
      Object.keys(agentApprovals).length > 0 ? { approvals, agentApprovals } : { approvals };
  }
  return { projects };
}

/** Where scratch folders live: a project registered there (a test, a one-off script) and gone
 *  since is dropped by the next registry write. */
function scratchRoots(): string[] {
  const roots = new Set<string>(['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']);
  const t = tmpdir();
  roots.add(t);
  try { roots.add(realpathSync(t)); } catch { /* unresolvable: the plain form stands */ }
  return [...roots].map((r) => (r.length > 1 && r.endsWith(sep) ? r.slice(0, -1) : r));
}

/** A registered project that is under a scratch root AND whose folder no longer exists (an
 *  `lstat` that says ENOENT: a folder this user may not read is not "gone"). */
function vanishedScratchProject(projectRoot: string, roots: readonly string[]): boolean {
  if (!roots.some((r) => projectRoot.startsWith(r + sep))) return false;
  try {
    lstatSync(projectRoot);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Persist the registry atomically (temp+rename, pid+nonce). */
export function writeAutomationsRegistry(registry: AutomationsRegistry, home?: string): void {
  // Inside this write, never as a write of its own (plan canli-veri-katmani Decision 8): vanished
  // scratch projects leave with it. An existing folder, or one outside a scratch root, never does.
  const roots = scratchRoots();
  const projects: Record<string, ProjectRegistryEntry> = {};
  for (const [root, entry] of Object.entries(registry.projects)) {
    if (!vanishedScratchProject(root, roots)) projects[root] = entry;
  }
  registry = { ...registry, projects };
  writeJsonAtomic(automationsRegistryPath(home), registry);
  // The last approved texts live as long as an approval names them (`approved-text.ts`).
  const keep = new Set<string>();
  for (const p of Object.values(registry.projects)) {
    for (const e of Object.values(p.approvals)) keep.add(e.manifestSha256);
    for (const e of Object.values(p.agentApprovals ?? {})) keep.add(e.manifestSha256);
  }
  pruneApprovedTexts(keep, home);
}

// ─── Project registration ───────────────────────────────────────────────────

/**
 * Resolve a project path to the key its approvals are ACTUALLY stored under.
 *
 * WHY THIS EXISTS. Approvals are keyed by project path, and two code paths
 * arrive at that path differently: the CLI derives it from `process.cwd()`,
 * which Node reports PHYSICALLY (symlinks already resolved), while a registered
 * vault stores whatever `resolve()` produced, which is lexical and leaves
 * symlinks intact. On macOS `/tmp` is a symlink to `/private/tmp`, and a project
 * behind ANY symlinked parent — a Dropbox or iCloud alias, a linked home, an
 * external volume — hits the same split. The symptom is silent and bad: the
 * dashboard reports every automation as "blocked — needs approval" while the
 * CLI, run from inside the project, says approved.
 *
 * LOOKUP-ONLY, and deliberately so. Canonicalising on WRITE would be tidier but
 * is a migration hazard pointing the other way: every approval already on disk
 * was keyed by whatever its writer passed, so rewriting the lookup to a
 * canonical form would orphan them all at once — the same silent
 * mass-unapproval, just triggered by an upgrade instead of a symlink. So writes
 * keep their existing key, and reads try, in order: the exact path, its
 * realpath, then any stored key that resolves to the same physical directory.
 * Strictly additive — nothing that resolved before stops resolving.
 */
function tryRealpath(p: string): string {
  try {
    return realPath(p);
  } catch {
    // Not resolvable (does not exist yet, or unreadable): fall back to the
    // input. A lookup that throws would be worse than one that misses.
    return p;
  }
}

/** How long a read-only lookup trusts a stored key's resolved path. */
const ALIAS_MEMO_MS = 10_000;
const aliasMemo = new Map<string, { real: string; at: number }>();

/** `tryRealpath` remembered for {@link ALIAS_MEMO_MS}: a lookup that misses the exact key resolves
 *  every stored key, and a registry holds hundreds. Only read-only lookups use it; a writer
 *  resolves afresh so it never forks a bucket on a stale answer. */
function memoRealpath(p: string): string {
  const now = Date.now();
  const hit = aliasMemo.get(p);
  if (hit && now - hit.at < ALIAS_MEMO_MS) return hit.real;
  const real = tryRealpath(p);
  if (aliasMemo.size > 4096) aliasMemo.clear();
  aliasMemo.set(p, { real, at: now });
  return real;
}

/** The stored key for this project, or null when it has none yet. */
function findProjectKey(registry: AutomationsRegistry, projectRoot: string, readOnly = false): string | null {
  if (registry.projects[projectRoot]) return projectRoot;
  // The global agents' bucket is a name, never a path to resolve (D1).
  if (projectRoot === GLOBAL_REGISTRY_KEY) return null;
  const resolve = readOnly ? memoRealpath : tryRealpath;
  const canonical = tryRealpath(projectRoot);
  if (canonical !== projectRoot && registry.projects[canonical]) return canonical;
  for (const stored of Object.keys(registry.projects)) {
    // Only a stored absolute path is an alias: the `global` bucket (D1) is a name, and resolving
    // it would read `<cwd>/global`, which a project folder (or a committed link) could be.
    if (stored === GLOBAL_REGISTRY_KEY || !isAbsolute(stored)) continue;
    if (stored !== projectRoot && resolve(stored) === canonical) return stored;
  }
  return null;
}

/** Idempotently register a project (create an empty approvals bucket if one
 *  doesn't already exist). Never clobbers an existing project's approvals. */
export function registerProject(projectRoot: string, home?: string): void {
  // A hidden machine vault (the Global team's home, plan ekip-penceresi-v2 Decision 11) is never a
  // scheduler root: no routine runs there.
  if (reservedVaultAtPath(projectRoot, home ?? homedir())) return;
  const registry = readAutomationsRegistry(home);
  if (findProjectKey(registry, projectRoot)) return;
  registry.projects[projectRoot] = { approvals: {} };
  writeAutomationsRegistry(registry, home);
}

/** Remove a project's entire registry entry (its approvals bucket included).
 *  Returns true iff a project entry was actually removed. */
export function unregisterProject(projectRoot: string, home?: string): boolean {
  const registry = readAutomationsRegistry(home);
  const key = findProjectKey(registry, projectRoot);
  if (key === null) return false;
  delete registry.projects[key];
  writeAutomationsRegistry(registry, home);
  return true;
}

/** Every project root currently registered on this machine. */
export function listRegisteredProjects(home?: string): string[] {
  return Object.keys(registryView(home).projects).filter((k) => k !== GLOBAL_REGISTRY_KEY && !reservedVaultAtPath(k, home ?? homedir()));
}

/** What {@link listDistinctProjects} answers. */
export interface DistinctProjects {
  /** One root per real brain, in registry order: the ones a scheduler pass works on. */
  roots: string[];
  /** Registered roots with no `_dream_context/` at all. */
  missing: string[];
  /** Registered roots skipped because their `_dream_context/` is the same folder as a kept root's. */
  aliases: Array<{ root: string; sameAs: string }>;
}

/**
 * Every registered project, each REAL BRAIN once (owner 2026-11-19, "Gece denemesi"). A code repo
 * whose `_dream_context` is a link to a brain registers under its own path, with its own empty
 * approvals bucket. Ticking both ran the brain's routines twice per fire: once approved, once
 * "never approved", and the refused copy went to the owner's phone as a false alarm.
 *
 * Two roots whose `_dream_context` resolves to the same folder are one project. The kept root is
 * the one whose bucket holds approvals (where the owner's yes actually lives), then the one whose
 * `_dream_context` is the real folder rather than a link, then the first registered. Only a root
 * whose bucket holds NO approval is skipped: one that holds its own yes (an older version could
 * approve through the link) keeps ticking, as it did, so no approved routine stops. Nothing is
 * moved or merged (owner 2026-11-19, review narrowed).
 */
export function listDistinctProjects(home?: string): DistinctProjects {
  const registry = registryView(home);
  const missing: string[] = [];
  const groups = new Map<string, string[]>();
  for (const root of Object.keys(registry.projects)) {
    if (root === GLOBAL_REGISTRY_KEY) continue;
    const ctx = join(root, '_dream_context');
    if (!existsSync(ctx)) { missing.push(root); continue; }
    const real = tryRealpath(ctx);
    const g = groups.get(real);
    if (g) g.push(root); else groups.set(real, [root]);
  }
  const holdsApprovals = (root: string): boolean => {
    const p = registry.projects[root];
    return Object.keys(p?.approvals ?? {}).length > 0 || Object.keys(p?.agentApprovals ?? {}).length > 0;
  };
  const isLink = (root: string): boolean => {
    try { return lstatSync(join(root, '_dream_context')).isSymbolicLink(); } catch { return true; }
  };
  const rank = (root: string): number => (holdsApprovals(root) ? 0 : 2) + (isLink(root) ? 1 : 0);
  const keep = new Set<string>();
  const aliases: DistinctProjects['aliases'] = [];
  for (const group of groups.values()) {
    // Stable: equal ranks keep registry order.
    const best = group.reduce((a, b) => (rank(b) < rank(a) ? b : a));
    keep.add(best);
    for (const r of group) {
      if (r === best) continue;
      if (holdsApprovals(r)) keep.add(r);
      else aliases.push({ root: r, sameAs: best });
    }
  }
  const roots = Object.keys(registry.projects).filter((r) => keep.has(r));
  return { roots, missing, aliases };
}

// ─── Approval payload (the tripwire's whole correctness claim) ──────────────

/** CRLF→LF, trim. `trim()` alone also collapses trailing blank lines (they
 *  are trailing whitespace), so no separate step is needed. */
function normalizeText(s: string): string {
  return s.replace(/\r\n/g, '\n').trim();
}

/**
 * A flow graph as ONE canonical string, so the hash tracks what the graph MEANS
 * rather than how its JSON happened to be typed.
 *
 * Key order is fixed by construction here rather than inherited from the parsed
 * object, and `label`/`config` are omitted when empty — so re-saving a manifest
 * through a formatter, or an editor that reorders JSON keys, does NOT re-block
 * an approved automation. Node and edge ORDER is preserved and significant: the
 * order is the wiring, and reordering nodes genuinely changes the graph.
 *
 * The reverse also has to hold, and is the point: any edit that changes what the
 * run does — a node added or removed, a kind changed, a `config` value edited, a
 * wire repointed — MUST change this string.
 */
export function canonicalFlowJson(graph: FlowGraph): string {
  return JSON.stringify({
    version: graph.version,
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      ...(n.label ? { label: n.label } : {}),
      ...(n.config && Object.keys(n.config).length > 0 ? { config: n.config } : {}),
    })),
    edges: graph.edges.map((e) => ({
      from: e.from,
      to: e.to,
      ...(e.label ? { label: e.label } : {}),
    })),
  });
}

/**
 * The fields the approval hash is computed over, in FIXED key order
 * (object-literal insertion order for string keys is guaranteed by the JS
 * spec, so `JSON.stringify` never reorders them). Everything else on the
 * manifest — title, enabled, schedule, catchup_hours, id, timestamps, body,
 * `shared` — is deliberately excluded: hashing the whole file would
 * false-block on a cosmetic edit (an `updated_at` bump, a YAML re-order, a
 * Changelog append), training reflexive approval, which destroys the
 * tripwire. `shared` specifically is a visibility flag, not an execution
 * lever — two machines may legitimately disagree about local publishing
 * intent, and hashing it would false-block for exactly the same reason.
 *
 * `effort` is OMITTED from the JSON literal entirely when null, rather than
 * serialized as `"effort":null` — so a manifest that never sets it hashes
 * BYTE-IDENTICAL to how it hashed before this field existed: the null case is
 * never gratuitously invalidated. Every non-null value DOES appear, in the
 * literal between `model` and `timeoutMinutes` (both execution-envelope
 * levers), so any change between two non-null levels — or between null and
 * any level — always changes the hash.
 */
export function canonicalApprovalPayload(m: AutomationManifest): string {
  const fields = {
    prompt: normalizeText(m.prompt),
    outputInstructions: normalizeText(m.outputInstructions),
    model: m.model,
    ...(m.effort !== null ? { effort: m.effort } : {}),
    timeoutMinutes: m.timeoutMinutes,
    outputDir: m.outputDir,
    // OMITTED when off, for the same byte-identity reason as `effort`: every
    // manifest written before this field existed reads `learning: false`, so
    // its already-approved hash must stay exactly what it was. An upgrade that
    // re-blocked every working automation would be a silent outage — blocked
    // runs notify nobody, by design (the blocked path passes notify: false, or
    // a still-due automation would alarm every 5 minutes).
    //
    // When it IS on, the hash changes and approval is required. That is the
    // point: turning it on lets the run read a file that rewrites itself, and
    // the run's own recorded lessons are never re-reviewed afterwards.
    ...(m.learning ? { learning: true } : {}),
    // OMITTED when 'off', same byte-identity reason as `effort` and `learning`:
    // every manifest written before review existed reads 'off', so its already
    // approved hash stays exactly what it was and an upgrade blocks nobody.
    //
    // Included otherwise, and the direction that earns the hash is REMOVAL. A
    // synced manifest whose `review` a teammate edits back to 'off' has had a
    // human gate deleted from it — the most consequential edit possible short
    // of rewriting the prompt — and it must block until someone here approves
    // that. Turning review ON costs a re-approval too (a hash is a pure
    // function of the manifest and cannot know the previous mode), which is
    // harmless: a local write verb re-approves on the spot, and a teammate
    // ADDING a gate that then blocks is failing in the safe direction.
    ...(m.review !== 'off' ? { review: m.review } : {}),
    // OMITTED when 'sched', included when 'call' — the same byte-identity
    // trick as `effort`/`learning`/`review`, and the same asymmetry of
    // DIRECTION as `review`'s.
    //
    // It was tempting to leave `mode` out entirely on the grounds that it is
    // the same class as `schedule` and `enabled`, which this payload already
    // excludes. That reasoning is wrong in ONE direction and it is the
    // direction that matters. `schedule` and `enabled` only ever change WHEN
    // an already-autonomous job fires; `call → sched` changes whether it may
    // fire unattended AT ALL. An agent the owner approved as "runs only when
    // I ask" could otherwise have a schedule bolted on by a teammate's synced
    // edit and start running headless on a timer with a byte-identical hash,
    // so `checkApproval` would keep saying yes and no human would ever see a
    // diff. That is precisely the manifest-changed-under-you case the
    // tripwire exists for.
    //
    // Omitting at 'sched' keeps every manifest written before this field
    // existed byte-identical (they all read 'sched'), so this can never block
    // anything on upgrade. The `sched → call` direction costs a re-approval
    // too, which is free: an on-call agent is not firing on a schedule, so a
    // block there stops nothing.
    ...(m.mode === 'call' ? { mode: m.mode } : {}),
    // OMITTED when absent, and LAST in the literal — the same byte-identity
    // reason as `effort`, `learning` and `review`, and the highest-stakes
    // instance of it. Every automation that exists today predates `## Flow`, so
    // every one of them reads `flow: null`; serializing a `"flow":null` key
    // would change all of their hashes at once and block every automation on the
    // machine on upgrade — and a blocked run notifies nobody, by design, so the
    // symptom would be the whole subsystem going silent.
    //
    // LAST specifically so that adding it cannot perturb the serialization of
    // any field before it. Appending is the only position that keeps a
    // flow-less manifest's payload byte-for-byte what it was.
    //
    // When a flow IS present the hash changes and approval is required, which is
    // the point: the graph decides what the prompt says and whether the run must
    // stop and ask, so a teammate's synced edit deleting a `hitl` node has
    // removed a human gate and must block until someone here re-approves.
    //
    // `undefined` is treated as absent alongside `null`, deliberately. Every
    // read path states `flow: null` explicitly, so an `undefined` here means a
    // hand-built manifest object (a test fixture, a future caller) — and the two
    // ways to be wrong are not symmetric. Treating it as ABSENT reproduces the
    // flow-less hash, which is the safe, byte-identical answer; treating it as
    // present would call `canonicalFlowJson(undefined)` and THROW, on the
    // runner's approval path, where a throw is an automation that stops running
    // and tells nobody. A hash function on that path has to be total.
    ...(m.flow !== null && m.flow !== undefined ? { flow: canonicalFlowJson(m.flow) } : {}),
    // OMITTED when absent, and after `flow` for the same append-only reason:
    // every manifest that exists today has no home board, so its payload stays
    // byte-for-byte what it was. Present, it decides the run's whole permission
    // envelope (scoped to one board vs unscoped), so adding, removing or
    // re-pointing it must block until someone here re-approves. `undefined` is
    // treated as absent for the same totality reason as `flow`.
    ...(m.whiteboard ? { whiteboard: m.whiteboard } : {}),
    // OMITTED when empty, and after `whiteboard` for the same append-only
    // reason: every manifest that exists today, and every agent's call target,
    // has no `## Job`, so its payload stays byte-for-byte what it was — the
    // property that lets a manifest split into agent + automation keep its
    // approval on every machine with no registry write. Present, it is part of
    // what the run is told to do, so editing it must block. Normalized BEFORE
    // the emptiness check, so a whitespace-only section reads as absent rather
    // than as a `"job":""` key that would change the hash for nothing.
    ...(jobText(m) ? { job: jobText(m) } : {}),
    // OMITTED when empty, and after `job` for the same append-only reason: no
    // manifest or agent that exists today has a `## Soul`, so its payload stays
    // byte-for-byte what it was and an upgrade re-blocks nobody (golden hashes in
    // tests/unit/agents-soul-hash.test.ts, P1). Present, it shapes how every run
    // and conversation behaves, so a synced edit must block until someone here
    // re-approves. Normalized before the emptiness check, like `job`.
    ...(soulText(m) ? { soul: soulText(m) } : {}),
    // OMITTED at the default `balanced` (and when absent), and LAST, for the same append-only
    // reason as `soul`: every agent that exists today reads `balanced`, so its payload stays
    // byte-for-byte what it was and an upgrade re-blocks nobody. `ask` or `free` decides the
    // permission mode of every session the agent runs in, so moving to either, or a synced edit
    // between them, must block until someone here re-approves.
    ...(m.autonomy && m.autonomy !== DEFAULT_AGENT_AUTONOMY ? { autonomy: m.autonomy } : {}),
    // OMITTED when empty, and LAST, for the same append-only reason: no agent names any today, so
    // nobody re-blocks. Present, it opens tools in a light job, so a synced edit must block.
    ...(m.readTools?.length ? { readTools: [...m.readTools].sort() } : {}),
    // OMITTED when empty, and LAST (Track T W2, plan r5 §4e): no automation names a fallback tool
    // today, so every hash stays byte-for-byte what it was. Present, it lets a run leave its own
    // tool, so adding or changing it re-approves exactly that automation.
    ...(m.fallbackTools?.length ? { fallbackTools: [...m.fallbackTools] } : {}),
    // OMITTED on Claude, and LAST (Track T W4): every automation that exists runs on Claude, so
    // every hash stays what it was. Present, it decides which vendor reads the prompt.
    ...(m.tool ? { tool: m.tool } : {}),
    // OMITTED when absent, and LAST, for the same append-only reason: no automation belongs to an
    // app today, so nobody re-blocks. Present, it decides which app's brief the run is given, so a
    // synced edit that adds, moves or removes it must block.
    ...(m.app ? { app: m.app } : {}),
    // OMITTED unless set, and LAST (owner 2026-11-07, `scope: board`): no manifest says it today,
    // so every hash, a home-board agent's included, stays byte-for-byte what it was and nobody
    // re-blocks. Present, it decides the agent's whole envelope (limited to its board vs its
    // autonomy level), so adding or removing it must block until someone here re-approves.
    ...(m.boardOnly === true ? { scope: 'board' } : {}),
    // OMITTED when absent or empty, and LAST (app-araclari §4.2; pattern: a new field in a consent
    // hash must not re-block everyone): no automation names one today, so every hash stays what
    // it was. Present, it lets an unattended run change things through an app.
    ...(m.appTools?.length ? { appTools: [...m.appTools].sort() } : {}),
    // OMITTED unless set, and LAST (super-rutin plan): no automation says either today, so every
    // hash stays byte-for-byte what it was. Present, they decide whether the run is a turn of the
    // Super session and whether its result leaves the Mac through Telegram.
    ...(m.target === 'super' ? { target: 'super' } : {}),
    ...(storedReply(m) ? { reply: storedReply(m) } : {}),
    // OMITTED when absent, and LAST (kosullu-otomasyon C2; pattern: a new field in a consent hash
    // must not re-block everyone): no routine has a condition today, so every hash stays what it
    // was. Present, it decides whether the agent wakes at all, and runs as a shell command here.
    ...(m.condition ? { condition: normalizeText(m.condition) } : {}),
    ...(m.condition && m.conditionWake === false ? { conditionWake: false } : {}),
    // OMITTED when absent or empty, and LAST (slack-izin-profili C5; pattern: a new field in a
    // consent hash must not re-block everyone). Present, the result leaves the Mac to a group or channel.
    ...(m.post?.length ? { post: [...m.post] } : {}),
  };
  return `${APPROVAL_PAYLOAD_VERSION}\n${JSON.stringify(fields)}`;
}

/** The normalized `## Job` text, `''` when absent. Total: a hand-built manifest
 *  without the field (a test fixture, an older caller) reads as no job. */
function jobText(m: AutomationManifest): string {
  return typeof m.job === 'string' ? normalizeText(m.job) : '';
}

/** The normalized `## Soul` text, `''` when absent. Total, like {@link jobText}. */
function soulText(m: AutomationManifest): string {
  return typeof m.soul === 'string' ? normalizeText(m.soul) : '';
}

/** sha256 hex of {@link canonicalApprovalPayload}. */
export function manifestHash(m: AutomationManifest): string {
  return createHash('sha256').update(canonicalApprovalPayload(m), 'utf8').digest('hex');
}

/** The raw (non-normalized) values of the hashed fields, for the CLI's
 *  `approve` diff. Reviewing only the prompt would let a `timeoutMinutes`,
 *  `effort`, or `outputDir` change sail through a "prompt unchanged" glance —
 *  `approve` MUST diff every one of these, never a subset. Unlike
 *  {@link canonicalApprovalPayload}, `effort` is always present here (as
 *  `null` when unset) — this shape is for DISPLAY, not hashing, so there is
 *  no byte-identity constraint to preserve. */
export function approvalFields(m: AutomationManifest): ApprovalPayloadFields {
  return {
    prompt: m.prompt,
    outputInstructions: m.outputInstructions,
    model: m.model,
    effort: m.effort,
    timeoutMinutes: m.timeoutMinutes,
    outputDir: m.outputDir,
    // Always present here (unlike the hash payload, which omits it when off):
    // this shape is for DISPLAY, and a reviewer must be able to see that
    // learning is on — that a run will read notes it wrote itself is the most
    // consequential thing on this list to approve knowingly.
    learning: m.learning,
    // Always present here too, for the mirror-image reason: the reviewer must
    // be able to see that a gate they were relying on is GONE. A removed
    // review mode renders as `agent → off` in the diff, which is exactly the
    // line this whole surface exists to make impossible to miss.
    review: m.review,
    // Always present (as null when absent), for the same DISPLAY reason: a
    // reviewer must be able to see that a graph exists and what it wires, since
    // the graph is what decides whether the run stops to ask.
    flow: m.flow,
    // Always present (as null when absent): a reviewer must see that the agent
    // is confined to a board, and that a confinement they relied on is gone.
    whiteboard: m.whiteboard ?? null,
    // Always present (as '' when absent): the reviewer reads what this job adds
    // to its agent's prompt.
    job: typeof m.job === 'string' ? m.job : '',
    // Always present (as '' when absent): the reviewer reads how the agent is
    // told to behave, beside what it is told to do.
    soul: typeof m.soul === 'string' ? m.soul : '',
    // Always present (as the default when absent): the reviewer sees how much it may decide alone.
    autonomy: m.autonomy ?? DEFAULT_AGENT_AUTONOMY,
    // Always present (as '' when absent): the reviewer reads which tools a light job may call.
    readTools: (m.readTools ?? []).join(', '),
    // Null on Claude, so an approval stored before this field reads the same and shows no change.
    tool: m.tool ?? null,
    // Always present (as '' when absent): the reviewer sees which app's brief the run gets.
    app: m.app ?? '',
    // Always present (false when absent): the reviewer sees whether a home-board agent is
    // limited to its board, or runs under its autonomy level.
    boardOnly: m.boardOnly === true,
    // Always present (as '' when absent): the reviewer reads which app tools may change things unattended.
    appTools: (m.appTools ?? []).join(', '),
    // Always present ('' at the default): the reviewer sees a Super turn or a Telegram outflow appear.
    target: m.target === 'super' ? 'super' : '',
    reply: storedReply(m) ?? '',
    // Always present ('' when none): the reviewer reads the script that runs before any agent.
    condition: m.condition ?? '',
    conditionWake: m.condition ? (m.conditionWake === false ? 'false' : 'true') : '',
    // Always present ('' when none): the reviewer sees a group or a Slack channel appear.
    post: (m.post ?? []).join(', '),
  };
}

// ─── The diff a human actually reviews ──────────────────────────────────────

/** One hashed field, rendered for review. `null` prints as the word, never as an
 *  empty string — "nothing set" and "set to empty" are different approvals. */
function renderApprovalValue(value: ApprovalPayloadFields[keyof ApprovalPayloadFields]): string {
  // `undefined` too: a stored-fields object written before a field existed
  // (`soul`) must render, not fall through to `canonicalFlowJson` and throw.
  if (value === undefined || value === null) return '(none)';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  // The only remaining member is `flow`, whose canonical form is what the hash
  // covers — so the diff shows exactly the bytes that decided it.
  return canonicalFlowJson(value as FlowGraph);
}

/**
 * A field-by-field diff of two approval payloads, for a human to read before
 * granting `bypassPermissions` again.
 *
 * Walks {@link APPROVAL_DIFF_FIELDS} rather than `Object.keys`, so the order is
 * the declared one and — more importantly — a field ADDED to the hash but not to
 * that list can never silently drop out of the review. Returns only what
 * CHANGED: a reviewer looking for the edit should not have to find it inside a
 * wall of identical lines.
 *
 * Empty string ⇒ nothing among the hashed fields differs. That is a real state
 * worth rendering honestly (the hash can also differ because the payload FORMAT
 * changed, which is `payload-format-changed`, not an edit).
 */
/**
 * Every hashed field, rendered for a human to read.
 *
 * A FULL REVIEW, not an old-vs-new diff, and that is forced rather than chosen:
 * the registry stores a sha256 and nothing else — no prior field values — so
 * there is no "before" to diff against. The hash can prove that SOMETHING
 * changed; it cannot say what. Surfaces must therefore show every field every
 * time (the CLI's `approve` and the dashboard's review panel both do), and any
 * copy describing this as a diff is lying to the reviewer about what they are
 * being shown.
 */
export function renderApprovalReview(fields: ApprovalPayloadFields): string {
  return APPROVAL_DIFF_FIELDS.map((field) => {
    const raw = renderApprovalValue(fields[field]);
    // The condition runs as a shell command: every hidden character is drawn as a visible escape.
    const value = field === 'condition' ? showHiddenChars(raw) : raw;
    return value.includes('\n') ? `${field}:\n  ${value.replace(/\n/g, '\n  ')}` : `${field}: ${value}`;
  }).join('\n');
}

export function approvalDiff(stored: ApprovalPayloadFields, current: ApprovalPayloadFields): string {
  const lines: string[] = [];
  for (const field of APPROVAL_DIFF_FIELDS) {
    const before = renderApprovalValue(stored[field]);
    const after = renderApprovalValue(current[field]);
    if (before === after) continue;
    lines.push(`${field}:`, `  - ${before.replace(/\n/g, '\n    ')}`, `  + ${after.replace(/\n/g, '\n    ')}`);
  }
  return lines.join('\n');
}

// ─── The gate itself ─────────────────────────────────────────────────────────

/** How an approved verdict was reached: the target's own record (`'self'`),
 *  an agent's legacy record (`'legacy-key'`, rule (b)), or a bound automation's
 *  approval lent for a conversation (rule (c)). */
export type ApprovalVia = 'self' | 'legacy-key' | { binding: string };

export type ApprovalVerdict =
  | { approved: true; entry: ApprovalEntry; via: ApprovalVia }
  | {
      approved: false;
      reason: 'never-approved' | 'manifest-changed' | 'payload-format-changed';
      expected: string | null;
      actual: string;
    }
  /**
   * Someone else's agent or automation: read-only here, never "needs approval". Returned FIRST,
   * before any own-entry or binding rule, so every run and chat path that asks this gate refuses
   * it, and an approval this machine held from before (a formerly `shared: true` slug) lends it
   * nothing. `owner` names who it belongs to.
   */
  | { approved: false; reason: 'not_owner'; owner: string; expected: null; actual: string };

/** One stored entry judged against the target's current hash. Order matters: a
 *  stored `payloadVersion` mismatch is reported BEFORE any hash comparison,
 *  since two different payload formats are not meaningfully comparable by hash
 *  at all — a future format change must force a full re-review, never a silent
 *  hash mismatch masquerading as a normal edit. */
function judgeEntry(entry: ApprovalEntry | null | undefined, actual: string): ApprovalVerdict {
  if (!entry) return { approved: false, reason: 'never-approved', expected: null, actual };
  if (entry.payloadVersion !== APPROVAL_PAYLOAD_VERSION) {
    return { approved: false, reason: 'payload-format-changed', expected: entry.manifestSha256, actual };
  }
  if (entry.manifestSha256 !== actual) {
    return { approved: false, reason: 'manifest-changed', expected: entry.manifestSha256, actual };
  }
  return { approved: true, entry, via: 'self' };
}

/** This project's bucket, found through any path alias, or undefined. */
function projectEntry(registry: AutomationsRegistry, projectRoot: string): ProjectRegistryEntry | undefined {
  const key = findProjectKey(registry, projectRoot);
  return key === null ? undefined : registry.projects[key];
}

/** A private copy of this project's bucket, read through the shared view: what a read-only
 *  caller gets, so it never pays for a copy of every other project's approvals. */
function projectEntryCopy(projectRoot: string, home?: string): ProjectRegistryEntry | undefined {
  const view = registryView(home);
  const key = findProjectKey(view, projectRoot, true);
  return key === null ? undefined : structuredClone(view.projects[key]);
}

/**
 * THE gate — the ONLY approval predicate. Every spawn path, every surface that
 * shows "approved", and every conversation with an agent asks this.
 *
 * An AUTOMATION (`runKind !== 'agent'`, which includes every hand-built or
 * legacy manifest) is approved exactly as it always was: `approvals[slug]`
 * against its current hash. `use` does not apply.
 *
 * An agent's CALL TARGET (`runKind: 'agent'`) is judged by three rules:
 *  (a) `agentApprovals[slug]` matches the full call-target hash — a direct grant.
 *  (b) ONLY while `agentApprovals[slug]` is absent and `m.legacyKey` is true (the
 *      automation slot is absent or an unsplit on-call file): the legacy record
 *      `approvals[slug]` matches. This is how an on-call agent approved before
 *      the split stays approved, with no registry write, on every machine.
 *  (c) ONLY for `use === 'identity'`: some bound automation is approved as it
 *      stands (`approvals[b.slug]` equals the hash the store computed for it).
 *      Its hash covers the agent's whole identity, which is all a conversation
 *      reads; a conversation is built from `identityOnly` and never reads call
 *      settings. The returned entry is the binding's, `whiteboard` included.
 *
 * The invariant: anything that EXECUTES an agent's call target needs this Mac's
 * direct approval of that exact hash; a bound automation's approval only lends
 * the agent its identity for conversations. `use` defaults to the strict `'run'`.
 *
 * Before all of that: a target whose owner (its agent's, or its routine's) is not
 * this machine's `login` is `not_owner`, read-only (AI Team v2 B1-4). `login`
 * defaults to the signed-in GitHub login of `home` (`agents/owner.ts`).
 */
export function checkApproval(
  projectRoot: string,
  m: AutomationManifest,
  home?: string,
  use: ApprovalUse = 'run',
  login: string = currentLogin(),
): ApprovalVerdict {
  const actual = manifestHash(m);
  const owner = foreignOwner(m, login);
  if (owner) return { approved: false, reason: 'not_owner', owner, expected: null, actual };
  // A global agent's grant lives in the machine's `global` bucket: one approval, every project (D1).
  const project = projectEntryCopy(m.agentScope === 'global' ? GLOBAL_REGISTRY_KEY : projectRoot, home);
  if (m.runKind !== 'agent') {
    const v = judgeEntry(project?.approvals[m.slug], actual);
    // A Super turn or a Telegram outflow runs only on a stamp the owner (or his own Super) gave
    // for this exact hash; any other stamp site leaves it waiting for his card (super-rutin C2).
    if (v.approved && needsOwnerConsent(m) && !v.entry.consent) return { approved: false, reason: 'never-approved', expected: null, actual };
    return v;
  }

  const direct = project?.agentApprovals?.[m.slug];
  let own: ApprovalVerdict;
  if (direct) {
    own = judgeEntry(direct, actual);
  } else if (m.legacyKey === true) {
    const legacy = judgeEntry(project?.approvals[m.slug], actual);
    own = legacy.approved ? { ...legacy, via: 'legacy-key' } : legacy;
  } else {
    own = { approved: false, reason: 'never-approved', expected: null, actual };
  }
  if (own.approved || use !== 'identity') return own;

  for (const binding of m.bindings ?? []) {
    const entry = project?.approvals[binding.slug];
    if (entry && entry.payloadVersion === APPROVAL_PAYLOAD_VERSION && entry.manifestSha256 === binding.sha256) {
      return { approved: true, entry, via: { binding: binding.slug } };
    }
  }
  return own;
}

/** What waits for the owner while a target keeps running on its last approved text. */
export interface PendingApprovalChange {
  /** The approved version it runs on (`expected`) and the version that waits (`actual`). */
  reason: 'manifest-changed';
  expected: string;
  actual: string;
}

/** {@link approvedTarget}'s answer: the verdict, the manifest to run, and what waits. */
export interface ApprovedTargetView {
  verdict: ApprovalVerdict;
  /** What a run or a conversation must be built from: `m` itself when it is approved as it
   *  stands, its last approved text overlaid when a change waits, `m` (refused) otherwise. */
  manifest: AutomationManifest;
  /** Set when a newer version waits for the owner and this one runs on the last approved text. */
  pending: PendingApprovalChange | null;
}

/**
 * THE ONE QUESTION "may this run here, and as what?" (owner 2026-11-08). A change the owner did not
 * make on this Mac (a teammate's synced edit, risky text a background run wrote) no longer stops a
 * member: while it waits for his card, the member and its routines run on the version he approved
 * last, kept on this Mac by its hash (`approved-text.ts`).
 *
 * Fails closed at every step: only `manifest-changed` falls back (never `never-approved`,
 * `payload-format-changed` or `not_owner`), only when a text is stored for the approved hash, and
 * only when the overlaid manifest passes {@link checkApproval} itself, so a stale or edited text
 * can never run. A caller that runs or talks to the target MUST build it from `manifest`.
 */
export function approvedTarget(
  projectRoot: string,
  m: AutomationManifest,
  home?: string,
  use: ApprovalUse = 'run',
  login: string = currentLogin(),
): ApprovedTargetView {
  const verdict = checkApproval(projectRoot, m, home, use, login);
  if (verdict.approved || verdict.reason !== 'manifest-changed' || !verdict.expected) {
    return { verdict, manifest: m, pending: null };
  }
  const text = readApprovedText(verdict.expected, home);
  if (!text) return { verdict, manifest: m, pending: null };
  const last = overlayApprovedText(m, text);
  if (manifestHash(last) !== verdict.expected) return { verdict, manifest: m, pending: null };
  const lastVerdict = checkApproval(projectRoot, last, home, use, login);
  if (!lastVerdict.approved) return { verdict, manifest: m, pending: null };
  return { verdict: lastVerdict, manifest: last, pending: { reason: 'manifest-changed', expected: verdict.expected, actual: verdict.actual } };
}

/**
 * True when `e` carries the one open offer to keep an old home-board agent on its board: a `held`
 * mark, or an entry of a board agent written before marks existed. It never limits the agent
 * (2026-11-09, `board-scope.ts` `boardLimited`). A `board` mark is NOT a hold: it
 * follows the manifest's own `scope: board`, so removing that field (an approved edit) opens it.
 */
export function boardHoldIn(e: ApprovalEntry | null | undefined): boolean {
  if (!e) return false;
  return e.boardScope === 'held' || (e.boardScope === undefined && !!e.whiteboard);
}

/**
 * The mark a new approval of `m` carries. `prev` is the entry it replaces, `agentEntry` the agent's
 * own call-target entry (a routine follows its agent): a hold in either is carried forward, so
 * re-approving an old board agent for an unrelated edit never widens it behind the owner's back.
 */
function boardScopeMarkFor(m: AutomationManifest, prev?: ApprovalEntry | null, agentEntry?: ApprovalEntry | null): BoardScopeMarker | undefined {
  if (!m.whiteboard) return undefined;
  if (m.boardOnly === true) return 'board';
  return boardHoldIn(prev) || boardHoldIn(agentEntry) ? 'held' : 'open';
}

/** The witness sha of `m`'s condition, or null when it has none. */
export function manifestConditionSha(m: AutomationManifest): string | null {
  return m.condition ? conditionSha(m.condition, m.conditionWake !== false) : null;
}

/** True when `m` has a condition that `entry`'s witness mark does not cover: such a target must
 *  never get a model-written approval question, and its answers stay unclaimed (C2). */
export function conditionNeedsWitness(m: AutomationManifest, entry: ApprovalEntry | null | undefined): boolean {
  // A condition that cannot run is never stamped (`conditionMarkFor` throws): it waits too.
  if (m.conditionError) return true;
  const sha = manifestConditionSha(m);
  return sha !== null && entry?.conditionWitnessed !== sha;
}

/**
 * The mark a new entry for `m` carries, or a throw. THE ONE place a condition's witness mark is
 * written: a manifest whose condition is not covered by a witness (or by `prev`'s own mark for the
 * same sha) is refused before anything is written.
 */
function conditionMarkFor(m: AutomationManifest, hash: string, prev?: ApprovalEntry | null, witness?: ConditionWitness): string | undefined {
  if (m.conditionError) {
    throw new ConditionNeedsWitness(`Not approved: its condition cannot run (${m.conditionError}).`);
  }
  const sha = manifestConditionSha(m);
  if (sha === null) return undefined;
  if (witness?.kind === 'owner-terminal') return sha;
  if (witness?.kind === 'shown') {
    if (witness.hash === hash) return sha;
    throw new ConditionNeedsWitness('Not approved: it changed since you looked. Reload it and approve what you see.');
  }
  if (prev?.conditionWitnessed === sha) return sha;
  throw new ConditionNeedsWitness('Not approved: its condition script waits for you. Approve it on its card, where you read the script.');
}

/** A fresh approval entry for `m` as it stands right now. */
function approvalEntryFor(m: AutomationManifest, now: Date, prev?: ApprovalEntry | null, agentEntry?: ApprovalEntry | null, consentGiven?: ApprovalConsent, witness?: ConditionWitness): ApprovalEntry {
  const boardScope = boardScopeMarkFor(m, prev, agentEntry);
  const hash = manifestHash(m);
  const conditionWitnessed = conditionMarkFor(m, hash, prev, witness);
  // Consent belongs to a hash: a new one names its giver; a re-stamp of the same hash keeps it.
  const consent = needsOwnerConsent(m) ? (consentGiven ?? (prev?.manifestSha256 === hash ? prev.consent : undefined)) : undefined;
  return {
    manifestSha256: manifestHash(m),
    approvedAt: now.toISOString(),
    payloadVersion: APPROVAL_PAYLOAD_VERSION,
    ...(m.whiteboard ? { whiteboard: m.whiteboard } : {}),
    ...(m.tool ? { tool: m.tool } : {}),
    fieldHashes: approvalFieldHashes(m),
    ...(boardScope ? { boardScope } : {}),
    ...(consent ? { consent } : {}),
    ...(conditionWitnessed ? { conditionWitnessed } : {}),
  };
}

/** The entry that speaks for agent `agent` in `project`: its call target's, else the legacy
 *  record its unsplit file (or a same-slug pair) keeps under `approvals`. */
function agentEntryIn(project: ProjectRegistryEntry | undefined, agent: string | undefined): ApprovalEntry | null {
  if (!project || !agent) return null;
  return project.agentApprovals?.[agent] ?? project.approvals[agent] ?? null;
}

/** Each reviewed field's short hash, as `approvalFields` shows it (and `mode`, hashed but not on the
 *  review list). Display data for the one approval card, never compared for the verdict. */
export function approvalFieldHashes(m: AutomationManifest): Record<string, string> {
  const fields = approvalFields(m) as unknown as Record<string, unknown>;
  const out: Record<string, string> = {};
  const keys: string[] = [...APPROVAL_DIFF_FIELDS, 'mode'];
  for (const k of keys) {
    const v = k === 'mode' ? (m.mode ?? 'call') : fields[k];
    out[k] = createHash('sha256').update(JSON.stringify(v ?? null), 'utf8').digest('hex').slice(0, 16);
  }
  return out;
}

/**
 * Which reviewed fields moved since this Mac last stamped `m`: the fields the one approval card
 * names ("Takımdan gelen değişiklik: prompt, readTools"). Null when nothing was ever stamped here,
 * or the stamp predates field hashes (the card then says it changed, without the list), or `m` is
 * approved as it stands (nothing waits).
 */
export function changedApprovalFields(projectRoot: string, m: AutomationManifest, home?: string): string[] | null {
  const verdict = checkApproval(projectRoot, m, home, 'run');
  if (verdict.approved || verdict.reason === 'not_owner') return null;
  const bucket = m.agentScope === 'global' ? GLOBAL_REGISTRY_KEY : projectRoot;
  const entry = getApproval(bucket, m.slug, home, m.runKind === 'agent' ? 'agent' : 'automation');
  if (!entry?.fieldHashes) return null;
  const now = approvalFieldHashes(m);
  return Object.keys(now).filter((k) => entry.fieldHashes![k] !== undefined && entry.fieldHashes![k] !== now[k]);
}

/** Slots in which `approvals[<slug>]` can only be the AGENT's own legacy record,
 *  never an automation's: nothing is there, an unsplit on-call file is there, or
 *  something unreadable is there (revoking is the fail-safe direction). */
const AGENT_OWNED_SLOTS: ReadonlySet<AutomationSlot> = new Set<AutomationSlot>(['absent', 'legacy-call', 'unreadable']);

/** Read the registry, run `mutate` on this project's bucket (created if
 *  missing), write it back. One read, one atomic write. */
function mutateProject<T>(projectRoot: string, home: string | undefined, mutate: (p: ProjectRegistryEntry) => T): T {
  const registry = readAutomationsRegistry(home);
  // Write under the key this project ALREADY has, so approving through an alias
  // lands beside its siblings instead of forking a second bucket.
  const key = findProjectKey(registry, projectRoot) ?? projectRoot;
  const project = registry.projects[key] ?? { approvals: {} };
  const result = mutate(project);
  if (project.agentApprovals && Object.keys(project.agentApprovals).length === 0) delete project.agentApprovals;
  registry.projects[key] = project;
  writeAutomationsRegistry(registry, home);
  return result;
}

/**
 * Record approval of `m` as it stands right now. Called by `create` (the local
 * human just authored it — auto-approve) and by `approve` (after the human
 * reviews every hashed field). `now` is injected for determinism.
 *
 * For an agent's call target it writes `agentApprovals[slug]`, and — in the SAME
 * registry write, with the automation slot re-classified right here rather than
 * trusted from the caller — deletes the legacy `approvals[slug]` whenever that
 * slot is absent, an unsplit on-call file, or unreadable. That record was the
 * agent's own, and leaving it would let a teammate resurrect the superseded
 * legacy file and run it on a stale approval (rule (b) is also skipped from now
 * on, because `agentApprovals[slug]` exists). A pair's automation record (slot
 * `'automation'`) is never touched.
 */
export function approveAutomation(projectRoot: string, m: AutomationManifest, now: Date, home?: string, consent?: ApprovalConsent, witness?: ConditionWitness): ApprovalEntry {
  // Someone else's member is read-only here: approving it would be running it by another door.
  assertOwned(m, m.agentTitle || m.title || m.slug);
  // The approved text is kept only AFTER the entry is built (a refused condition writes neither)
  // and BEFORE the registry write, whose prune keeps only what an approval names.
  if (m.agentScope === 'global') {
    return mutateProject(GLOBAL_REGISTRY_KEY, home, (project) => {
      const entry = approvalEntryFor(m, now, project.agentApprovals?.[m.slug], undefined, consent, witness);
      saveApprovedText(entry.manifestSha256, m, home);
      project.agentApprovals = { ...(project.agentApprovals ?? {}), [m.slug]: entry };
      return entry;
    });
  }
  return mutateProject(projectRoot, home, (project) => {
    const prev = m.runKind === 'agent' ? agentEntryIn(project, m.slug) : project.approvals[m.slug];
    const entry = approvalEntryFor(m, now, prev, agentEntryIn(project, m.agent || m.slug), consent, witness);
    saveApprovedText(entry.manifestSha256, m, home);
    if (m.runKind === 'agent') {
      project.agentApprovals = { ...(project.agentApprovals ?? {}), [m.slug]: entry };
      if (AGENT_OWNED_SLOTS.has(classifyAutomationSlot(contextRootOf(projectRoot), m.slug))) {
        delete project.approvals[m.slug];
      }
    } else {
      project.approvals[m.slug] = entry;
    }
    return entry;
  });
}

/**
 * Approve a SAME-SLUG pair's automation without costing its agent its run
 * approval. Called by one caller only: the store's `createAutomation`, when the
 * new automation takes its agent's slug.
 *
 * Writing `approvals[slug]` for the automation would overwrite the agent's
 * legacy record, so in the same write — when `agentApprovals[slug]` is absent and
 * `approvals[slug]` matches the agent's call target hash exactly (hash equality,
 * no slot check: the automation file already exists by now) — that record is
 * first copied into `agentApprovals[slug]`.
 */
export function approvePair(
  projectRoot: string,
  automation: AutomationManifest,
  agentTarget: AutomationManifest,
  now: Date,
  home?: string,
  witness?: ConditionWitness,
): ApprovalEntry {
  assertOwned(automation, automation.title || automation.slug);
  assertOwned(agentTarget, agentTarget.agentTitle || agentTarget.slug);
  if (
    automation.runKind === 'agent' ||
    agentTarget.runKind !== 'agent' ||
    automation.slug !== agentTarget.slug ||
    automation.agent !== agentTarget.slug
  ) {
    throw new AutomationError('approvePair needs an automation and the call target of the same-slug agent it runs as');
  }
  const agentHash = manifestHash(agentTarget);
  return mutateProject(projectRoot, home, (project) => {
    const slug = automation.slug;
    const entry = approvalEntryFor(automation, now, project.approvals[slug], agentEntryIn(project, agentTarget.slug), undefined, witness);
    saveApprovedText(entry.manifestSha256, automation, home);
    const legacy = project.approvals[slug];
    if (
      !project.agentApprovals?.[slug] &&
      legacy &&
      legacy.payloadVersion === APPROVAL_PAYLOAD_VERSION &&
      legacy.manifestSha256 === agentHash
    ) {
      project.agentApprovals = { ...(project.agentApprovals ?? {}), [slug]: { ...legacy } };
    }
    project.approvals[slug] = entry;
    return entry;
  });
}

/**
 * Revoke an agent's approvals when the agent is deleted. Always drops
 * `agentApprovals[slug]`. Drops `approvals[slug]` too UNLESS it is provably the
 * record of the automation now in that slot: the slot (re-classified here) is
 * `'automation'`, `currentAutomation` is that automation, it is NOT `mode: call`,
 * and the record matches its current composed hash. Anything else — absent,
 * unsplit on-call, unreadable, bound to another agent with a stale record —
 * revokes, because a surviving record is what would let a restored legacy file
 * run after its agent was deleted. Returns true iff anything was removed.
 */
export function revokeAgent(
  projectRoot: string,
  slug: string,
  currentAutomation: AutomationManifest | null,
  home?: string,
): boolean {
  const registry = readAutomationsRegistry(home);
  const project = projectEntry(registry, projectRoot);
  if (!project) return false;
  let changed = false;
  if (project.agentApprovals && slug in project.agentApprovals) {
    delete project.agentApprovals[slug];
    if (Object.keys(project.agentApprovals).length === 0) delete project.agentApprovals;
    changed = true;
  }
  const record = project.approvals[slug];
  if (record) {
    const keep =
      classifyAutomationSlot(contextRootOf(projectRoot), slug) === 'automation' &&
      currentAutomation !== null &&
      currentAutomation.slug === slug &&
      currentAutomation.runKind !== 'agent' &&
      currentAutomation.mode !== 'call' &&
      judgeEntry(record, manifestHash(currentAutomation)).approved;
    if (!keep) {
      delete project.approvals[slug];
      changed = true;
    }
  }
  if (changed) writeAutomationsRegistry(registry, home);
  return changed;
}

/** Remove one slug's approval (leaves the project's other approvals and its
 *  registration intact). `kind: 'agent'` removes the agent's direct grant from
 *  `agentApprovals` instead. Returns true iff an entry was actually removed. */
export function revokeApproval(projectRoot: string, slug: string, home?: string, kind: RunKind = 'automation'): boolean {
  const registry = readAutomationsRegistry(home);
  const project = projectEntry(registry, projectRoot);
  if (!project) return false;
  if (kind === 'agent') {
    if (!project.agentApprovals || !(slug in project.agentApprovals)) return false;
    delete project.agentApprovals[slug];
    if (Object.keys(project.agentApprovals).length === 0) delete project.agentApprovals;
  } else {
    if (!(slug in project.approvals)) return false;
    delete project.approvals[slug];
  }
  writeAutomationsRegistry(registry, home);
  return true;
}

/**
 * The raw stored approval entry for `slug`, or null if never approved.
 *
 * `kind: 'agent'` reads ONLY the agent's direct grant (`agentApprovals`), never
 * `approvals[slug]`: for a pair that is the automation's record, and a run
 * deciding whether to ask about an edit must not mistake it for a prior grant of
 * the agent's call target. The legacy fallback (rule (b)) lives in
 * {@link checkApproval} alone.
 */
export function getApproval(projectRoot: string, slug: string, home?: string, kind: RunKind = 'automation'): ApprovalEntry | null {
  const project = projectEntryCopy(projectRoot, home);
  if (!project) return null;
  return (kind === 'agent' ? project.agentApprovals?.[slug] : project.approvals[slug]) ?? null;
}

/** The entry that speaks for agent `agent` here: its call target's, else its legacy record. */
export function getAgentEntry(projectRoot: string, agent: string, home?: string): ApprovalEntry | null {
  return agentEntryIn(projectEntryCopy(projectRoot, home), agent);
}

/**
 * The owner's answer "let it work by its autonomy" to the board-scope question (`board-scope.ts`):
 * every held entry among `targets` (the agent's call target, its legacy record, its routines)
 * becomes `open`, in one registry write. An entry that is not held is left exactly as it is, so a
 * `board` mark (the manifest's own `scope: board`) is never opened by this. Returns how many moved.
 */
export function liftBoardHold(projectRoot: string, targets: readonly { kind: RunKind; slug: string }[], home?: string): number {
  return mutateProject(projectRoot, home, (project) => {
    let moved = 0;
    for (const t of targets) {
      // An agent's entry is its call target's, else the legacy record an agent split by 0.31.0
      // (or a same-slug pair) keeps under `approvals`: the same order `agentEntryIn` reads.
      const map = t.kind === 'agent' && project.agentApprovals?.[t.slug] ? project.agentApprovals : project.approvals;
      const e = map?.[t.slug];
      if (!e || !boardHoldIn(e)) continue;
      map![t.slug] = { ...e, boardScope: 'open' };
      moved += 1;
    }
    return moved;
  });
}

// ─── Dispatcher heartbeat (own file — see module doc) ───────────────────────

const EMPTY_HEARTBEAT: DispatcherHeartbeat = {
  lastTickStartedAt: null,
  lastTickCompletedAt: null,
  lastTickDurationMs: null,
};

function sanitizeTimestamp(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function sanitizeDurationMs(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * Read the dispatcher heartbeat. Missing file or unparseable JSON ⇒ all-null.
 * A structurally-present-but-wrong-typed field degrades to null for just that
 * field (mirrors the registry's per-entry sanitization) — NEVER throws.
 */
export function readDispatcherHeartbeat(home?: string): DispatcherHeartbeat {
  const filePath = dispatcherHeartbeatPath(home);
  if (!existsSync(filePath)) return { ...EMPTY_HEARTBEAT };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<DispatcherHeartbeat> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...EMPTY_HEARTBEAT };
    return {
      lastTickStartedAt: sanitizeTimestamp(parsed.lastTickStartedAt),
      lastTickCompletedAt: sanitizeTimestamp(parsed.lastTickCompletedAt),
      lastTickDurationMs: sanitizeDurationMs(parsed.lastTickDurationMs),
    };
  } catch {
    console.error('[dreamcontext] automations-tick.json is malformed — treating heartbeat as empty.');
    return { ...EMPTY_HEARTBEAT };
  }
}

/** Writes ONLY `automations-tick.json` — never touches `automations.json`.
 *  This is the whole point of the separate-file design (see module doc). */
function writeDispatcherHeartbeat(hb: DispatcherHeartbeat, home?: string): void {
  writeJsonAtomic(dispatcherHeartbeatPath(home), hb);
}

/** Called by `tick` at the start of every tick, due or not — so a hung
 *  dispatcher's raw `lastTickStartedAt` still shows in `install --check` even
 *  though there is no automatic staleness verdict (see the tick task). */
export function recordTickStarted(now: Date, home?: string): void {
  const hb = readDispatcherHeartbeat(home);
  writeDispatcherHeartbeat({ ...hb, lastTickStartedAt: now.toISOString() }, home);
}

/** Called by `tick` once every due automation across every project has run. */
export function recordTickCompleted(now: Date, durationMs: number, home?: string): void {
  const hb = readDispatcherHeartbeat(home);
  writeDispatcherHeartbeat({ ...hb, lastTickCompletedAt: now.toISOString(), lastTickDurationMs: durationMs }, home);
}

/**
 * Move a slug's approval records to a new slug (`renameAgentLocal`, B1-8). The hash covers no
 * slug, so an approved member stays approved under its new name; `which` picks the agent's
 * record, the automation's, or both. No-op when there is nothing under `from`.
 */
export function renameApprovals(projectRoot: string, from: string, to: string, which: 'agent' | 'automation' | 'both', home?: string): void {
  const registry = readAutomationsRegistry(home);
  const key = findProjectKey(registry, projectRoot);
  if (key === null) return;
  const project = registry.projects[key];
  let changed = false;
  if ((which === 'agent' || which === 'both') && project.agentApprovals?.[from]) {
    project.agentApprovals[to] = project.agentApprovals[from];
    delete project.agentApprovals[from];
    changed = true;
  }
  if ((which === 'automation' || which === 'both') && project.approvals[from]) {
    project.approvals[to] = project.approvals[from];
    delete project.approvals[from];
    changed = true;
  }
  if (changed) writeAutomationsRegistry(registry, home);
}
