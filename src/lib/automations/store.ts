import { isCodexAccountId } from '../t3-bridge/accounts.js';
import { isOpenRouterId, toolForModelId } from '../model-id.js';
import { openRouterModel } from '../openrouter/catalog.js';
import { isInstanceAccountId } from '../instance-accounts.js';
import { defaultToolId, getAdapter } from '../agent-runtime/index.js';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { withFileLockSync } from '../file-lock.js';
import matter from 'gray-matter';
import { defaultGitTrackedCheck, type GitTrackedCheck } from '../git-tracked.js';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import fg from '../glob.js';
import { generateId } from '../id.js';
import { ensureGitignoreEntries } from '../gitignore.js';
import { formatSchedule, parseScheduleDetailed, parseSlot, serializeSchedule, serializeSlot } from './schedule.js';
import { isValidWhiteboardSlug } from '../whiteboards/validate.js';
import {
  agentKeyOf,
  classifyAutomationSlot,
  isSafeAutomationSlug,
  parseManifestFrontmatter,
  readManifestCached,
  slotFromFrontmatter,
} from '../agents/slot.js';
import { assertOwned, currentLogin, parseOwner } from '../agents/owner.js';
import { agentSyncSwitchOn, effectivePattern, recordCreatedLocally } from '../agents/agent-sync.js';
import { composeRun, legacyPair, withConditionValidity } from '../agents/compose.js';
import { nextFreeFace } from '../agents/faces.js';
import { globalAgentExists, globalAgentHome, globalAgentsDir, globalProjectDir, isGlobalAgentHere, memberSidePath } from '../agents/scope.js';
import { safeWriteTarget } from '../vault-read.js';
import {
  agentCallTarget,
  agentPath,
  getAgent,
  listAgentTargets,
  placeholderAgent,
  recordAgentLesson,
  adoptIfSyncing,
  updateAgent,
} from '../agents/store.js';
import { approveAutomation, approvePair, checkApproval, ConditionNeedsWitness, type ApprovalConsent, type ConditionWitness } from './registry.js';
import { CONDITION_ERROR_PREFIX, CONDITION_HEADING, conditionInvalidReason, normalizeCondition } from './condition.js';
import { readFileCachedSync } from '../live-data/file-cache.js';
import {
  AutomationError,
  AUTOMATIONS_GITIGNORE_ENTRIES,
  AUTOMATIONS_GITIGNORE_ENTRIES_ROOT,
  AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES,
  AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES_ROOT,
  AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES,
  AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES_ROOT,
  AUTOMATION_MODES,
  AUTOMATION_PHOTOS_DIR,
  DEFAULT_CATCHUP_HOURS,
  DEFAULT_TIMEOUT_MINUTES,
  EFFORT_LEVELS,
  FLOW_EDGE_LABEL_MAX_CHARS,
  FLOW_GRAPH_VERSION,
  FLOW_HEADING,
  FLOW_LABEL_MAX_CHARS,
  FLOW_MAX_EDGES,
  FLOW_MAX_NODES,
  FLOW_NODE_ID_RE,
  HISTORY_LIMIT,
  MAX_CATCHUP_HOURS,
  MAX_TIMEOUT_MINUTES,
  negationIsEffective,
  PATTERN_HEADING,
  SOUL_HEADING,
  PATTERN_LESSONS_HEADING,
  PATTERN_PLAYBOOK_MAX_CHARS,
  REVIEW_MODES,
  AUTOMATION_REPLIES,
  storedReply,
  postOf,
  type AutomationReply,
  type AutomationTarget,
  sharedSlugNegations,
  type AutomationCache,
  type AutomationJob,
  type AutomationManifest,
  type AutomationMode,
  type RunKind,
  type AutomationPattern,
  type EffortLevel,
  type FlowGraph,
  type FlowGraphEdge,
  type FlowGraphNode,
  type PatternLesson,
  type ReviewMode,
  type RunEvent,
  type RunSidecar,
  type Schedule,
  type ScheduleSlot,
  type Weekday, type RunTool } from './types.js';
import { realPath } from '../real-path.js';

/**
 * Automations store — mirrors `src/lib/lab/store.ts`. Manifests are FLAT at
 * `automations/<slug>.md` (unlike Lab's nested `insights/`), cache at
 * `automations/cache/<slug>.json`, output at `automations/output/<slug>/`.
 * Reads are LENIENT (a malformed sub-block degrades rather than throwing);
 * writes are STRICT (throw `AutomationError`). Cache and sidecar writes are
 * atomic (temp file + `renameSync`).
 */

// ─── Paths ────────────────────────────────────────────────────────────────────

export function automationsDir(contextRoot: string): string {
  return join(contextRoot, 'automations');
}
export function automationCacheDir(contextRoot: string): string {
  return join(automationsDir(contextRoot), 'cache');
}
export function outputRootDir(contextRoot: string): string {
  return join(automationsDir(contextRoot), 'output');
}
export function automationPath(contextRoot: string, slug: string): string {
  return join(automationsDir(contextRoot), `${slug}.md`);
}
/** A global agent's (D1) live in its own project folder on this machine (`agents/scope.ts`). */
export function automationCachePath(contextRoot: string, slug: string): string {
  return memberSidePath(contextRoot, slug, join('cache', `${slug}.json`));
}
/** Per-slug EXCLUSIVE run lock (owned/acquired by `file-lock.ts`, not this module): what keeps a
 *  scheduled fire or a task step from overlapping itself. A person's ask does not take it: each ask
 *  and each conversation holds its own slot (`slotLockPath`). Per project for a global agent too:
 *  a run in one project never waits for one in another. */
export function lockPathFor(contextRoot: string, slug: string): string {
  return memberSidePath(contextRoot, slug, join('cache', `.${slug}.lock`));
}
/** Machine-local in-flight-child record — never brain-synced. With a `slot`: that turn's own. */
export function sidecarPathFor(contextRoot: string, slug: string, slot?: string): string {
  return memberSidePath(contextRoot, slug, join('cache', slot ? `.${slug}.slot-${slot}.run.json` : `.${slug}.run.json`));
}
/** The slot of one parallel turn: a fresh run (`run:<fireAt>`) or a conversation (`session:<id>`). */
export function runSlotKey(conversation: string): string {
  return createHash('sha1').update(conversation).digest('hex').slice(0, 16);
}
/** One parallel turn's lock. Named under `cache/`, so the `*.lock` ignore rule covers it. */
export function slotLockPath(contextRoot: string, slug: string, slot: string): string {
  return memberSidePath(contextRoot, slug, join('cache', `.${slug}.slot-${slot}.lock`));
}
/** The short mutex around one read-modify-write of this member's shared files. */
export function memberMutexPath(contextRoot: string, slug: string, name: 'record' | 'lesson'): string {
  return memberSidePath(contextRoot, slug, join('cache', `.${slug}.${name}.lock`));
}

/** `isSafeAutomationSlug` lives in `../agents/slot.ts` (the approval registry
 *  needs it and must not import this module); re-exported here so every
 *  existing importer keeps working. */
export { isSafeAutomationSlug };

// ─── Manifest file writes: never through a symlink, never half-written ──────
//
// A manifest is synced markdown a teammate can replace with anything, a symlink
// included. Writing through `writeFileSync(path)` would follow such a link and
// rewrite whatever it points at, so every manifest write here checks the path
// with `lstat` first and lands through a temp file + rename (an existing file)
// or an exclusive create (a new one). The same helpers serve agent files.

/** Throws unless `path` is a regular file (not a symlink, not a directory). */
export function assertRegularFile(path: string): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new AutomationError(`Refusing to touch ${basename(path)}: it is not a regular file (a symlink or a folder).`);
  }
}

/** True when anything at all sits at `path`, a dangling symlink included
 *  (`existsSync` follows links and calls a dangling one absent). */
export function pathOccupied(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    // ENOENT (or an unreadable parent): nothing we could write over.
    return false;
  }
}

/** Replace an EXISTING manifest file's text: lstat-checked, then temp + rename,
 *  so a reader never sees half a file and a symlink is never followed. */
export function rewriteManifestText(path: string, text: string): void {
  assertRegularFile(path);
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, text, 'utf-8');
  renameSync(tmp, path);
}

/** Create a NEW manifest file exclusively: fails if anything (a dangling
 *  symlink included) already sits at the path. */
export function createManifestText(path: string, text: string): void {
  writeFileSync(path, text, { encoding: 'utf-8', flag: 'wx' });
}

/** Merge `fields` into a manifest's frontmatter, leaving the body untouched.
 *  Byte-for-byte the same output `updateFrontmatterFields` produced, through
 *  the guarded write above. */
export function patchManifestFrontmatter(path: string, fields: Record<string, unknown>): void {
  assertRegularFile(path);
  const { data, content } = parseManifestFrontmatter(readFileSync(path, 'utf-8'));
  rewriteManifestText(path, matter.stringify(content, { ...data, ...fields }));
}

// ─── Internal lenient-parse helpers ─────────────────────────────────────────

export function strOrNull(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' || s === 'null' ? null : s;
}

/** Lenient: anything not exactly one of `EFFORT_LEVELS` — missing, `null`,
 *  wrong type, or an unrecognized string — reads as `null`. The fail-safe
 *  direction is "omit `--effort` and let `claude` pick its own default",
 *  never "guess a level"; strict rejection of a bad value lives only in
 *  `validateAutomationForWrite`, the write-time path. */
/**
 * `tool` / `account` from a file (plan gemini-esitlik D2, criterion 3): any registered tool other
 * than Claude's own launch site, by its id or a stored id, kept in its STORED form (the adapter's
 * first stored id, else its id: Gemini stays `antigravity`, so its approval hash is unchanged).
 * Anything else, Claude included, reads as Claude (no field).
 */
export function toolFieldsOf(data: Record<string, unknown>): { tool?: RunTool; account?: string } {
  // An OpenRouter model runs on Codex whatever `tool` says, with no account (plan openrouter-modeller
  // D1, D2): the id's shape decides the tool, so a job or member saved with one can never start on Claude.
  const orTool = toolForModelId(data.model);
  if (orTool) { const a = getAdapter(orTool); return a ? { tool: (a.storedIds[0] ?? a.id) as RunTool } : {}; }
  const adapter = typeof data.tool === 'string' && data.tool ? getAdapter(data.tool) : null;
  if (!adapter || adapter.surfaceArgv) return {};
  const tool: RunTool = adapter.storedIds[0] ?? adapter.id;
  const account = typeof data.account === 'string' && runAccountIdOk(tool, data.account) ? data.account : '';
  return { tool, ...(account ? { account } : {}) };
}

/** An account id `tool` could hold (its first account is never pinned by id). */
export function runAccountIdOk(tool: RunTool, id: string): boolean {
  return getAdapter(tool)?.id === getAdapter('codex')?.id ? isCodexAccountId(id) : isInstanceAccountId(id);
}

/** The tool and account a save asks for. Absent stays; `''` or null is Claude / no pin. */
export function readToolChoice(body: Record<string, unknown>): { tool: string | null | undefined; account: string | null | undefined } {
  const t = body.tool;
  // Any registered tool (plan gemini-esitlik D2): the default one (Claude) saves as null, every other
  // one by its stored id (`gemini` as `antigravity`).
  const adapter = typeof t === 'string' && t ? getAdapter(t) : null;
  if (t !== undefined && t !== null && t !== '' && !adapter) throw new AutomationError('Invalid tool: Claude, Codex or Antigravity.');
  const stored = adapter && adapter.id !== defaultToolId() ? adapter.storedIds[0] ?? adapter.id : null;
  const a = body.account;
  // No tool (or Claude): a pinned account is read as a Codex account id, as before.
  const accountTool = stored ?? 'codex';
  if (a !== undefined && a !== null && a !== '' && !(typeof a === 'string' && runAccountIdOk(accountTool, a))) throw new AutomationError('Invalid account.');
  return {
    tool: t === undefined ? undefined : stored,
    account: a === undefined ? undefined : (a as string) || null,
  };
}

export function parseEffort(v: unknown): EffortLevel | null {
  return typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v) ? (v as EffortLevel) : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(n), min), max);
}

/** Missing/non-finite/non-positive ⇒ `def`; otherwise clamped to [min, max]. */
export function numberOrDefault(v: unknown, def: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return def;
  return clamp(n, min, max);
}

/** `true` for a plain, positive, integer PID/PGID strictly greater than 1 —
 *  1 negated is -1 (`process.kill(-1, …)` broadcasts to every process the
 *  caller may signal), and a missing/`null`/non-integer/non-finite value must
 *  never reach a negative-PID kill call. See `readRunSidecar`. */
function isSafeSignalTarget(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 1;
}

/** Looser check for a field that must be a real, finite number but carries no
 *  kill-target semantics (`childPid` — recorded for diagnostics only; the
 *  group is always signalled via `childPgid`). */
function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Extract a `## <heading>` section's body text. Missing heading ⇒ `''`. */
export function extractSection(body: string, heading: string): string {
  const lines = body.split('\n');
  const target = `## ${heading}`.trim();
  const startIdx = lines.findIndex((l) => l.trim() === target);
  if (startIdx === -1) return '';
  const rest = lines.slice(startIdx + 1);
  const endIdx = rest.findIndex((l) => /^##\s/.test(l));
  const section = endIdx === -1 ? rest : rest.slice(0, endIdx);
  return section.join('\n').trim();
}

// ─── The `## Flow` graph ────────────────────────────────────────────────────
//
// The graph is stored as fenced JSON under `## Flow` in the manifest, so one
// file holds what the job DOES and what it is WIRED as, side by side, and both
// travel together through sharing and through the approval hash.
//
// Reads here are LENIENT in the same specific way every other sub-block is: a
// malformed graph reads as ABSENT (`null`), never as a partial graph. That
// matters more than usual because `flow` is approval-hashed — a half-parsed
// graph would hash differently from both "no graph" and "the graph the author
// wrote", so an automation could block itself on a typo. Absent is a state the
// system already handles everywhere (`deriveFlowFromManifest` covers the
// display side); half-present is not.

/** Strip a ``` / ```json fence, if the section is wrapped in one.
 *
 *  `extractSection` is line-based and stops at the next `## ` heading, so a
 *  fenced block arrives intact but WITH its fence lines — and `JSON.parse`
 *  cannot read those. Tolerates an unclosed fence (a hand-edited manifest) by
 *  simply dropping the opening line. */
function stripCodeFence(section: string): string {
  const lines = section.trim().split('\n');
  if (lines.length === 0 || !lines[0].trim().startsWith('```')) return section.trim();
  const closing = lines.findIndex((l, i) => i > 0 && l.trim().startsWith('```'));
  return (closing === -1 ? lines.slice(1) : lines.slice(1, closing)).join('\n').trim();
}

function truncateFlowLabel(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** One node, or null when it is unusable. `id` and `kind` are the only required
 *  fields: everything else a renderer can do without. */
function parseFlowNode(raw: unknown): FlowGraphNode | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (typeof rec.id !== 'string' || !FLOW_NODE_ID_RE.test(rec.id)) return null;
  if (typeof rec.kind !== 'string' || !rec.kind.trim()) return null;
  const node: FlowGraphNode = { id: rec.id, kind: rec.kind.trim() };
  const label = truncateFlowLabel(rec.label, FLOW_LABEL_MAX_CHARS);
  if (label !== undefined) node.label = label;
  const config = asRecord(rec.config);
  // An empty `config` is dropped rather than kept as `{}` — `canonicalFlowJson`
  // omits it either way, and carrying it would make two graphs that hash the
  // same look different to a reader diffing the manifest.
  if (config && Object.keys(config).length > 0) node.config = config;
  return node;
}

/**
 * Parse the `## Flow` section into a graph, or null.
 *
 * Null — meaning "this manifest has no flow" — for every one of: no section, a
 * fence with nothing in it, unparseable JSON, a `version` this build does not
 * know, a non-array or empty `nodes`, or more nodes than {@link FLOW_MAX_NODES}.
 * A wrong `version` is deliberately absent rather than an error: a graph written
 * by a NEWER dreamcontext must leave the automation running on this one, not
 * dead on arrival.
 *
 * Within a well-formed graph, individual items degrade instead of failing the
 * block: an unusable node is dropped, a duplicate id keeps the FIRST occurrence
 * (the later one is the accident), and an edge naming a node that does not exist
 * is dropped — a dangling wire would otherwise draw from nowhere.
 */
export function parseFlowSection(content: string): FlowGraph | null {
  const section = stripCodeFence(extractSection(content, FLOW_HEADING));
  if (!section) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(section);
  } catch {
    return null;
  }
  const rec = asRecord(parsed);
  if (!rec) return null;
  if (rec.version !== FLOW_GRAPH_VERSION) return null;
  if (!Array.isArray(rec.nodes)) return null;
  if (rec.nodes.length === 0 || rec.nodes.length > FLOW_MAX_NODES) return null;

  const nodes: FlowGraphNode[] = [];
  const seen = new Set<string>();
  for (const raw of rec.nodes) {
    const node = parseFlowNode(raw);
    if (!node || seen.has(node.id)) continue;
    seen.add(node.id);
    nodes.push(node);
  }
  if (nodes.length === 0) return null;

  const edges: FlowGraphEdge[] = [];
  if (Array.isArray(rec.edges)) {
    for (const raw of rec.edges.slice(0, FLOW_MAX_EDGES)) {
      const e = asRecord(raw);
      if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
      if (!seen.has(e.from) || !seen.has(e.to)) continue;
      const edge: FlowGraphEdge = { from: e.from, to: e.to };
      const label = truncateFlowLabel(e.label, FLOW_EDGE_LABEL_MAX_CHARS);
      if (label !== undefined) edge.label = label;
      edges.push(edge);
    }
  }

  return { version: FLOW_GRAPH_VERSION, nodes, edges };
}

/** Render a graph as the fenced JSON body of a `## Flow` section. Pretty-printed
 *  on purpose: the manifest is a file a human reads and hand-edits, and a
 *  one-line graph is not reviewable — which matters when reviewing it is exactly
 *  what the approval hash asks of them. */
export function renderFlowSection(graph: FlowGraph): string {
  return ['```json', JSON.stringify(graph, null, 2), '```'].join('\n');
}

/** Write (or replace) an automation's `## Flow` section, preserving every byte
 *  outside it — see {@link upsertSection}. Never touches frontmatter, so it
 *  cannot disturb a field the approval hash covers other than `flow` itself. */
export function writeFlowSection(contextRoot: string, slug: string, graph: FlowGraph): AutomationManifest {
  const manifest = automationFileTarget(contextRoot, slug);
  if (!manifest) throw new AutomationError(`No such automation: ${slug}`);
  rewriteManifestText(
    manifest.path,
    upsertSection(readFileSync(manifest.path, 'utf-8'), FLOW_HEADING, renderFlowSection(graph)),
  );
  return readAutomationFile(manifest.path);
}

/**
 * The graph an automation that has no `## Flow` block implies.
 *
 * Every automation already IS a flow — it fires on a schedule, runs one agent,
 * maybe stops to ask, and writes a document. A manifest written before this
 * section existed simply never said so. Deriving it means the diagram is
 * populated for every automation on day one instead of only for ones authored
 * after the upgrade, and an empty canvas never has to be explained.
 *
 * PURE and total — no I/O, no throw, same graph for the same manifest. Note the
 * derived graph is for DISPLAY and is never written to disk or hashed: the
 * manifest's `flow` stays `null`, which is exactly what keeps its approval
 * byte-identical across the upgrade.
 */
export function deriveFlowFromManifest(m: AutomationManifest): FlowGraph {
  const nodes: FlowGraphNode[] = [
    {
      id: 'trigger',
      kind: 'trigger',
      label: truncateFlowLabel(cadenceLabel(m), FLOW_LABEL_MAX_CHARS),
      config: { source: 'schedule' },
    },
    {
      id: 'run',
      kind: 'agent',
      label: m.title,
      ...(m.model || m.effort ? { config: { ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}) } } : {}),
    },
  ];
  const edges: FlowGraphEdge[] = [{ from: 'trigger', to: 'run' }];

  // A `review` mode IS a hitl node — the manifest already said "stop and ask",
  // just in frontmatter rather than in the graph. Drawing it keeps the picture
  // honest about where the run can pause.
  if (m.review !== 'off') {
    nodes.push({
      id: 'ask',
      kind: 'hitl',
      label: m.review === 'output' ? 'Approve the document?' : 'The run may stop to ask',
      config: { channel: 'chat', mode: m.review },
    });
    edges.push({ from: 'run', to: 'ask' });
  }

  nodes.push({
    id: 'report',
    kind: 'report',
    label: m.outputDir ?? `automations/output/${m.slug}/`,
    config: { target: 'output' },
  });
  edges.push({ from: m.review === 'off' ? 'run' : 'ask', to: 'report' });

  return { version: FLOW_GRAPH_VERSION, nodes, edges };
}

/**
 * The graph a surface DRAWS: the manifest's own `## Flow` (or the derived one),
 * with every schedule-sourced trigger node relabelled from the live schedule.
 *
 * A written `## Flow` froze the schedule label it was created with, and the
 * block is approval-hashed while the schedule deliberately is not — so an edit
 * to the slots can never rewrite it without costing a re-approval. The label is
 * therefore asked of the schedule at read time, for display only; the graph on
 * disk and its hash are untouched.
 */
export function flowForDisplay(m: AutomationManifest): FlowGraph {
  const graph = m.flow ?? deriveFlowFromManifest(m);
  const label = truncateFlowLabel(cadenceLabel(m), FLOW_LABEL_MAX_CHARS);
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.kind === 'trigger' && n.config?.source === 'schedule' ? { ...n, label } : n),
  };
}

// ─── Output-directory containment ───────────────────────────────────────────

/**
 * Containment check mirroring `src/server/routes/graph.ts:45-47`, WITHOUT
 * that route's `|| abs === absRoot` allowance: an automation must write into
 * a STRICT SUBDIRECTORY of the brain, never the brain root itself (where it
 * would collide with `core/`, `state/`, `lab/`). Pure path arithmetic — no
 * I/O — so it never depends on `contextRoot` existing on disk.
 *
 * `raw === null` ⇒ the default `automations/output/<slug>/`. A non-null
 * `raw` that resolves outside `contextRoot` throws `AutomationError`; this is
 * the STRICT write-time enforcement path (called from `createAutomation`).
 */
export function resolveOutputDir(contextRoot: string, raw: string | null, slug: string): string {
  if (raw === null) return join(outputRootDir(contextRoot), slug);
  const absRoot = resolve(contextRoot);
  const abs = resolve(absRoot, normalize(raw));
  if (!abs.startsWith(absRoot + sep)) {
    throw new AutomationError(`output.dir escapes the brain: "${raw}"`);
  }
  return abs;
}

/** Fixed, non-interpolated degrade reason — see `outputDirFor`. Exported as a
 *  plain module constant only for this file's own reuse; not part of the
 *  public store contract. */
const OUTPUT_DIR_DEGRADE_REASON =
  'output.dir rejected at run time (escapes the brain) — wrote to the default location';

/**
 * Run-time resolution with defence in depth. `outputDir` is an
 * approval-hashed field, so an approved value is trusted forever — a
 * manifest that was hand-tampered after approval (or somehow got approved
 * with an escaping value) must still degrade to the default rather than
 * writing outside the brain. The reason string is a FIXED constant — it must
 * NEVER interpolate the raw or resolved path, because it lands in
 * `RunEvent.error`, a brain-synced record; leaking local directory structure
 * is the defect this prevents.
 */
export function outputDirFor(
  contextRoot: string,
  m: AutomationManifest,
): { dir: string; degradeReason: string | null } {
  // A global agent's outputs stay on this machine, in its folder for this project (D1).
  if (isGlobalAgentHere(contextRoot, m.slug)) return { dir: join(globalProjectDir(m.slug, dirname(contextRoot)), 'output', m.slug), degradeReason: null };
  try {
    return { dir: resolveOutputDir(contextRoot, m.outputDir, m.slug), degradeReason: null };
  } catch {
    return { dir: join(outputRootDir(contextRoot), m.slug), degradeReason: OUTPUT_DIR_DEGRADE_REASON };
  }
}

// ─── Agent photo: paths, containment, resolution ────────────────────────────

/** `<contextRoot>/automations/photos` — created lazily on the first upload. */
export function automationPhotosDir(contextRoot: string): string {
  return join(contextRoot, AUTOMATION_PHOTOS_DIR);
}

/**
 * The contextRoot-relative photo path for a slug, given an extension.
 *
 * Both halves are constructed here and NEITHER comes from a client: `slug` is
 * checked by `isSafeAutomationSlug` (it is a path segment), and `ext` is
 * derived from the uploaded bytes' magic number by the caller, never from a
 * filename. A photo is therefore always exactly one file per agent, which is
 * also why an edit overwrites rather than accumulating orphans.
 */
export function photoRelPathFor(slug: string, ext: string): string {
  if (!isSafeAutomationSlug(slug)) throw new AutomationError(`Invalid automation slug "${slug}".`);
  if (!/^\.[a-z0-9]{1,5}$/.test(ext)) throw new AutomationError(`Invalid photo extension "${ext}".`);
  // POSIX separator deliberately: this string is written INTO a synced
  // manifest, so it must read the same on every platform.
  return `${AUTOMATION_PHOTOS_DIR}/${slug}${ext}`;
}

/**
 * Turn a manifest's stored `photo` string into an absolute path that is safe
 * to read, or `null`.
 *
 * TOTAL — never throws. A manifest is synced markdown a teammate or a hand
 * edit can put any string into, so this is the single gate every consumer goes
 * through, and it refuses in three independent ways:
 *
 *  - anything that resolves outside `<contextRoot>/automations/photos/` (an
 *    absolute path, a `../` climb, a symlink-shaped string) — the containment
 *    rule `resolveOutputDir` uses, tightened from "inside the brain" to
 *    "inside the photos directory", because a photo is served over HTTP and
 *    the brain holds secrets, transcripts and `.env` files;
 *  - anything that is not a regular file that exists right now;
 *  - `null`/empty, the ordinary "no photo" case.
 *
 * Every refusal degrades to initials at the call site. That is the whole
 * point: a broken or hostile photo string must cost you a picture, never the
 * agent and never an error page.
 */
export function resolveAutomationPhoto(contextRoot: string, raw: string | null): string | null {
  if (raw === null || raw.trim() === '') return null;
  try {
    const dir = resolve(automationPhotosDir(contextRoot));
    // Resolved against contextRoot, because that is what the stored string is
    // relative TO — then checked against the photos directory. Resolving it
    // against the photos dir instead would quietly accept
    // `automations/photos/automations/photos/x.png` and reject every honest
    // value, which is the bug the containment test caught.
    const abs = resolve(resolve(contextRoot), normalize(raw.trim()));
    // `startsWith(dir + sep)` — a STRICT descendant, so the directory itself
    // can never be handed to a reader.
    if (!abs.startsWith(dir + sep)) return null;
    if (!existsSync(abs)) return null;
    // The lexical check above is not enough on its own: `resolve` does not
    // follow symlinks, so a link sitting inside the photos directory and
    // pointing at `~/.ssh/id_rsa` would pass it and then be READ and served
    // over HTTP by the photo route. Nothing stages such a link today — the
    // directory is git-ignored and its only writer writes a regular file at a
    // name it constructs itself — so this is defence in depth against a
    // future writer, not a live hole. BOTH sides are realpath'd: on macOS the
    // brain often lives under `/var/…`, itself a symlink to `/private/var/…`,
    // so realpath'ing only the file would compare two different spellings of
    // the same directory and refuse every honest photo.
    const realDir = realPath(dir);
    const real = realPath(abs);
    if (!real.startsWith(realDir + sep)) return null;
    // A regular file, never a directory or a device — `readFileSync` on a
    // fifo would hang the request thread.
    if (!statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * The root a member's `photo` string is relative to: the project's brain, or, for the global agent
 * of that name here, its home on this machine (`~/.dreamcontext/agents/<slug>/`). A global agent
 * is listed in every project, so its photo cannot live in any one of them: it lives beside it, and
 * the same `automations/photos/<slug><ext>` string resolves under that home in every project.
 */
export function memberPhotoRoot(contextRoot: string, agentSlug: string, home?: string): string {
  return isGlobalAgentHere(contextRoot, agentSlug, home) ? globalAgentHome(agentSlug, home) : contextRoot;
}

/**
 * {@link resolveAutomationPhoto} for member `agentSlug` (a routine passes the agent it runs as),
 * wherever its photo lives. TOTAL: never throws. A global agent's photo is read only when no part
 * of its path below the global agents folder is a link (lstat on every segment), on top of the
 * realpath containment `resolveAutomationPhoto` already applies.
 */
export function resolveMemberPhoto(contextRoot: string, agentSlug: string, raw: string | null, home?: string): string | null {
  try {
    return isGlobalAgentHere(contextRoot, agentSlug, home)
      ? resolveGlobalAgentPhoto(agentSlug, raw, home)
      : resolveAutomationPhoto(contextRoot, raw);
  } catch {
    return null;
  }
}

/** A global agent's photo from its home, with no project needed (its Telegram bot). TOTAL. */
export function resolveGlobalAgentPhoto(slug: string, raw: string | null, home?: string): string | null {
  try {
    if (raw === null) return null;
    const root = globalAgentHome(slug, home);
    const real = resolveAutomationPhoto(root, raw);
    if (!real) return null;
    return safeWriteTarget(globalAgentsDir(home), resolve(root, normalize(raw.trim()))) ? real : null;
  } catch {
    return null;
  }
}

/**
 * PURE containment check on a contextRoot-relative photo string — no I/O, so
 * `validateAutomationForWrite` can call it while keeping its "takes no
 * contextRoot" contract (the same split `resolveOutputDir` forced on
 * `outputDir`).
 *
 * The rule is stricter than "inside the brain": the string must normalize to
 * `automations/photos/<something>` with no climb out of it and no leading
 * separator. Anything else is refused at write, rather than written and then
 * silently dropped by `resolveAutomationPhoto` on every read.
 */
export function isContainedPhotoRel(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  // A leading `/` or a drive letter is absolute — `normalize` would keep it.
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return false;
  const norm = normalize(trimmed).split(sep).join('/');
  if (norm.startsWith('..')) return false;
  const prefix = `${AUTOMATION_PHOTOS_DIR}/`;
  if (!norm.startsWith(prefix)) return false;
  const rest = norm.slice(prefix.length);
  return rest.length > 0 && !rest.includes('/') && rest !== '.' && rest !== '..';
}

/** Lenient read of the `mode` frontmatter key — see {@link AutomationMode} for
 *  why an unrecognized value reads `'sched'` rather than `'call'`. */
export function parseAutomationMode(v: unknown): AutomationMode {
  return (AUTOMATION_MODES as readonly unknown[]).includes(v) ? (v as AutomationMode) : 'sched';
}

/**
 * The cadence sentence a human reads on a card or in a profile — the one
 * place that knows an on-call agent has no schedule to print. Kept here rather
 * than in each surface so the CLI, the dashboard and the profile popover never
 * disagree about what an agent's cadence is called.
 */
export function cadenceLabel(m: Pick<AutomationManifest, 'mode' | 'schedule' | 'scheduleError'>): string {
  if (m.mode === 'call') return 'When you call it';
  // A broken schedule says WHICH slot is broken, not just "no schedule" — the
  // owner of a three-slot agent needs to know it is slot 2's `monthdays: [0]`.
  if (m.schedule === null && m.scheduleError) return `invalid schedule (${m.scheduleError})`;
  return formatSchedule(m.schedule);
}

// ─── Manifest read ───────────────────────────────────────────────────────────

/**
 * What an `automations/<slug>.md` file holds, before any composition:
 *  - `legacy` — an unsplit manifest (no `agent:` key). It is its own agent, and
 *               reads exactly as every manifest always has.
 *  - `bound`  — a split automation (`agent: <slug>`): only the job, which
 *               {@link readAutomationFile} joins to its agent.
 *
 * THROWS for a symlink, a non-file, unparseable YAML, or an `agent:` key that is
 * present but not a safe slug — every caller that lists or looks up manifests
 * already skips a manifest that throws, so a symlinked or broken file is skipped
 * uniformly, legacy or new.
 */
export type ManifestParts =
  | { kind: 'legacy'; legacy: AutomationManifest }
  | { kind: 'bound'; job: AutomationJob };

export function readManifestParts(filePath: string): ManifestParts {
  assertRegularFile(filePath);
  // Parsed again only when the file changed; `data` is this call's own copy (C8).
  const { data, content } = readManifestCached(filePath);
  const key = agentKeyOf(data);
  if (key.kind === 'invalid') {
    throw new AutomationError(`${basename(filePath)} names an agent that is not a valid agent slug.`);
  }
  const legacy = legacyManifestFrom(filePath, data, content);
  if (key.kind === 'none') return { kind: 'legacy', legacy };
  return {
    kind: 'bound',
    job: {
      slug: legacy.slug,
      id: legacy.id,
      title: legacy.title,
      agent: key.slug,
      mode: legacy.mode,
      enabled: legacy.enabled,
      schedule: legacy.schedule,
      scheduleError: legacy.scheduleError ?? null,
      timeoutMinutes: legacy.timeoutMinutes,
      catchupHours: legacy.catchupHours,
      outputDir: legacy.outputDir,
      shared: legacy.shared,
      notify: legacy.notify,
      review: legacy.review,
      outputInstructions: legacy.outputInstructions,
      job: extractSection(content, JOB_HEADING),
      flow: legacy.flow,
      ...(legacy.app ? { app: legacy.app } : {}),
      ...(legacy.appTools?.length ? { appTools: legacy.appTools } : {}),
      ...conditionFieldsOf(content, data),
      ...(legacy.post?.length ? { post: legacy.post } : {}),
      // The routine's own model and effort (a cheap model for one small job); absent = the member's.
      ...(legacy.model ? { model: legacy.model } : {}),
      ...(legacy.effort ? { effort: legacy.effort } : {}),
      owner: parseOwner(data.owner),
      updated: typeof data.updated === 'string' && data.updated.trim() ? data.updated.trim() : null,
      path: legacy.path,
      body: legacy.body,
    },
  };
}

/**
 * The `## Condition` section as manifest fields (kosullu-otomasyon C1): the first fenced block's
 * script, its wake switch (`condition_wake: false`), and why it cannot run when it cannot. A
 * file without the heading reads field for field as before, so its hash is unchanged.
 */
export function conditionFieldsOf(content: string, data: Record<string, unknown>): Pick<AutomationManifest, 'condition' | 'conditionWake' | 'conditionError'> {
  const marker = `## ${CONDITION_HEADING}`;
  if (!content.split('\n').some((l) => l.trim() === marker)) return {};
  const lines = extractSection(content, CONDITION_HEADING).split('\n');
  const open = lines.findIndex((l) => l.trim().startsWith('```'));
  const close = open === -1 ? -1 : lines.findIndex((l, i) => i > open && l.trim().startsWith('```'));
  const wake = data.condition_wake === false ? { conditionWake: false as const } : {};
  if (open === -1 || close === -1) {
    return { conditionError: `the ## ${CONDITION_HEADING} section needs one fenced sh block (\`\`\`sh ... \`\`\`)` };
  }
  const script = normalizeCondition(lines.slice(open + 1, close).join('\n'));
  const reason = conditionInvalidReason(script);
  return { ...(script ? { condition: script } : {}), ...(script ? wake : {}), ...(reason ? { conditionError: reason } : {}) };
}

/** The `## Condition` body a write puts in a file: one fenced `sh` block. */
export function conditionSectionBody(script: string): string {
  return ['```sh', normalizeCondition(script), '```'].join('\n');
}

/** The `## Job` heading of a split automation. */
export const JOB_HEADING = 'Job';

/**
 * Read one automation file as its RUN TARGET.
 *
 * A legacy file reads exactly as before the agent split. A split (bound) file
 * is joined to its agent (`agents/<slug>.md`, or the legacy file that still
 * holds it): identity from the agent, everything else from the job. A `## Prompt`
 * or `## Pattern` left inside a bound file (an older CLI writing back) is
 * IGNORED — the agent file wins.
 *
 * An agent that is missing on this machine (a shared automation whose private
 * agent never arrived) composes from an empty placeholder identity: the hash
 * then matches nothing, so the target is blocked rather than hidden, and a
 * caller can name the reason with `getAgent(contextRoot, m.agent) === null`.
 */
export function readAutomationFile(filePath: string): AutomationManifest {
  const parts = readManifestParts(filePath);
  if (parts.kind === 'legacy') return parts.legacy;
  const contextRoot = dirname(dirname(filePath));
  return composeRun(getAgent(contextRoot, parts.job.agent) ?? placeholderAgent(parts.job.agent), parts.job);
}

function legacyManifestFrom(filePath: string, data: Record<string, unknown>, content: string): AutomationManifest {
  return withConditionValidity(legacyManifestFields(filePath, data, content));
}

function legacyManifestFields(filePath: string, data: Record<string, unknown>, content: string): AutomationManifest {
  const slug = basename(filePath, '.md');
  const title = typeof data.title === 'string' && data.title.trim() ? data.title : slug;
  const output = asRecord(data.output);
  const parsedSchedule = parseScheduleDetailed(data.schedule);
  return {
    slug,
    id: typeof data.id === 'string' && data.id.trim() ? data.id : '',
    title,
    // Lenient toward 'sched' — every manifest written before this field
    // existed is scheduled, and reading a missing value as 'call' would
    // silently stop all of them. See AutomationMode's doc comment.
    mode: parseAutomationMode(data.mode),
    // Stored VERBATIM, deliberately: this is the read path and reads stay
    // lenient. Nothing trusts the string — `resolveAutomationPhoto` is the
    // gate every consumer goes through, and it refuses an escaping or missing
    // path by degrading to initials.
    photo: strOrNull(data.photo),
    enabled: data.enabled !== false,
    schedule: parsedSchedule.schedule,
    scheduleError: parsedSchedule.error,
    model: strOrNull(data.model),
    effort: parseEffort(data.effort),
    ...toolFieldsOf(data),
    timeoutMinutes: numberOrDefault(data.timeout_minutes, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES),
    catchupHours: numberOrDefault(data.catchup_hours, DEFAULT_CATCHUP_HOURS, 1, MAX_CATCHUP_HOURS),
    outputDir: strOrNull(output?.dir),
    // Strict equality, deliberately asymmetric: only the literal boolean `true`
    // reads as shared. Missing, `"yes"`, `1`, `null`, or any other malformed
    // value reads as private — a security-relevant flag must fail toward the
    // safe state, so a manifest written before this field existed (or written
    // by hand with a typo) can never accidentally become shared.
    shared: data.shared === true,
    // Mirror image of `shared`'s strictness, pointed the other way: only the
    // literal `false` silences notifications. Missing (every manifest written
    // before this field existed), `"no"`, `0`, or any malformed value reads as
    // notify. A run nobody hears about is the failure mode worth avoiding here.
    notify: data.notify !== false,
    // Strict-true, like `shared` and unlike `notify` — and for a reason closer
    // to `shared`'s than to a display preference: this flag admits a
    // self-rewritten file into the run's input. See the field's doc comment on
    // AutomationManifest for why a missing value must read false rather than
    // inheriting the new default.
    learning: data.learning === true,
    // Lenient toward `off` — anything not in REVIEW_MODES (missing, a typo, a
    // boolean) is the pre-feature behavior. Note this fails the OPPOSITE way
    // from `shared`: see the field's doc comment on AutomationManifest for why
    // a scheduler must prefer "completes unreviewed" over "silently stops and
    // waits for a card nobody knows exists".
    review: (REVIEW_MODES as readonly unknown[]).includes(data.review)
      ? (data.review as ReviewMode)
      : 'off',
    prompt: extractSection(content, 'Prompt'),
    outputInstructions: extractSection(content, 'Output instructions'),
    pattern: extractSection(content, PATTERN_HEADING),
    // A legacy manifest is its own agent, so its `## Soul` is the agent's soul
    // (`legacyPair` carries it, the split moves it). '' when absent: hashed only
    // when non-empty, so every soul-less file keeps its approval.
    soul: extractSection(content, SOUL_HEADING),
    // `null` when the manifest has no `## Flow` — and `parseFlowSection` returns
    // exactly that, never `undefined`. The distinction is the byte-identity
    // guarantee: `canonicalApprovalPayload` omits the field via `flow !== null`,
    // which is TRUE for `undefined`, so an undefined leaking through here would
    // change the hash of every manifest written before this section existed and
    // block all of them at once. See AutomationManifest.flow's doc comment.
    flow: parseFlowSection(content),
    // Lenient, and `null` never `undefined` for the same byte-identity reason
    // as `flow`. Any non-empty string is KEPT even if it is not a valid board
    // slug: dropping a bad value would silently unscope the agent, keeping it
    // means the spawn path refuses it (no such board) and fails closed.
    whiteboard: typeof data.whiteboard === 'string' && data.whiteboard.trim() ? data.whiteboard.trim() : null,
    // `scope: board` beside a home board (a legacy file is its own agent); absent otherwise, so
    // every other file reads field for field as before and keeps its hash.
    ...(typeof data.scope === 'string' && data.scope.trim().toLowerCase() === 'board' && typeof data.whiteboard === 'string' && data.whiteboard.trim() ? { boardOnly: true } : {}),
    // Only when set, so a file that is no app's reads field for field as before and keeps its hash.
    ...(typeof data.app === 'string' && data.app.trim() ? { app: data.app.trim() } : {}),
    // Only when set and non-empty, for the same hash reason. Kept as written (a bad entry simply
    // names no tool the gate will match): dropping one would change what the owner approved.
    ...(appToolsOf(data.app_tools).length ? { appTools: appToolsOf(data.app_tools) } : {}),
    // Only when set, for the same hash reason (super-rutin plan). Anything else reads as absent.
    ...(data.target === 'super' ? { target: 'super' as const } : {}),
    ...((AUTOMATION_REPLIES as readonly unknown[]).includes(data.reply) ? { reply: data.reply as AutomationReply } : {}),
    // Only when set and non-empty, for the same hash reason (slack-izin-profili C5).
    ...(postOf(data.post).length ? { post: postOf(data.post) } : {}),
    // Only when the file has a `## Condition`, for the same hash reason (kosullu-otomasyon C1).
    ...conditionFieldsOf(content, data),
    // Every file read here is an AUTOMATION run target, exactly as before the
    // agent split; a legacy manifest is its own agent and has no `## Job`. Only
    // the store composes an agent's call target (with real bindings and a
    // classified `legacyKey`). `legacyKey` is set from this file's own slot —
    // the same predicate the registry classifies with — although the registry
    // reads it only on an agent's call target.
    runKind: 'automation',
    agent: slug,
    agentTitle: title,
    job: '',
    bindings: [],
    legacyKey: slotFromFrontmatter(data) === 'legacy-call',
    // Unhashed, and only when stamped, so an unstamped file reads field for field as before.
    ...(parseOwner(data.owner) ? { owner: parseOwner(data.owner) as string } : {}),
    path: filePath,
    body: content.trim(),
  };
}

// ─── Pattern: parse, render, record ─────────────────────────────────────────
//
// The pattern is what makes a scheduled job get BETTER instead of repeating
// the same mistake every day. It lives in the automation's own manifest rather
// than a sidecar file for three reasons: the manifest is already covered by
// the private-by-default `.gitignore` block and its share negations (a sidecar
// would need a fourth base wildcard, and appending a wildcard below existing
// negation lines silently disables them — see AUTOMATIONS_GITIGNORE_ENTRIES);
// sharing then stays coherent by construction (a shared automation's pattern
// travels with it, a private one's never leaves); and the human reading the
// manifest sees the job's instructions and what it has learned side by side.
//
// It is NOT part of the approval hash. That is deliberate and is the single
// most important thing to understand here: the pattern changes on its own
// every run, so hashing it would block the automation daily and train the
// operator to approve without reading. The switch that ADMITS the pattern
// (`learning`) is hashed instead, and the runner injects the text framed as
// untrusted notes that can never override the approved prompt.

/** One `- **[YYYY-MM-DD]** text` ledger line. */
const LESSON_LINE = /^-\s+\*\*\[(\d{4}-\d{2}-\d{2})\]\*\*\s+(.*)$/;

function truncateChars(s: string, max: number): string {
  const t = s.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** Collapse to a single line: the ledger's grammar is one lesson per line, so
 *  an embedded newline would silently split one lesson into an unparseable
 *  fragment on the next read. */
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Parse a `## Pattern` section body into playbook + lessons. PURE, never
 * throws: the section is markdown a human may also have edited by hand, so
 * anything unparseable degrades to playbook prose rather than being dropped.
 */
export function parsePattern(section: string): AutomationPattern {
  const lines = section.split('\n');
  const headingIdx = lines.findIndex((l) => l.trim() === PATTERN_LESSONS_HEADING);
  const playbookLines = headingIdx === -1 ? lines : lines.slice(0, headingIdx);
  const lessonLines = headingIdx === -1 ? [] : lines.slice(headingIdx + 1);
  const lessons: PatternLesson[] = [];
  for (const raw of lessonLines) {
    const m = LESSON_LINE.exec(raw.trim());
    if (m) lessons.push({ date: m[1], text: m[2].trim() });
  }
  return { playbook: playbookLines.join('\n').trim(), lessons };
}

/** Render a pattern back to its `## Pattern` section body (heading excluded). Every lesson is
 *  kept whole (D6): only the playbook prose has a ceiling; the prompt's VIEW is bounded instead. */
export function renderPattern(p: AutomationPattern): string {
  const playbook = truncateChars(p.playbook, PATTERN_PLAYBOOK_MAX_CHARS);
  const lessons = p.lessons.map((l) => `- **[${l.date}]** ${oneLine(l.text)}`);
  const parts: string[] = [];
  if (playbook) parts.push(playbook);
  if (lessons.length > 0) parts.push(PATTERN_LESSONS_HEADING, ...lessons);
  return parts.join('\n\n');
}

// ─── Lessons (D6: never a cap, never a merge) ───────────────────────────────────

/**
 * Add a lesson newest-first, always as its own line (owner 2026-11-21, "Birleştirmeyi çıkar"): an
 * old lesson never swallows a new one, since a lesson that takes a word back would otherwise lose
 * to the one it reverses. Nothing is dropped and there is no count cap. Pure.
 */
export function addLesson(lessons: readonly PatternLesson[], lesson: PatternLesson): PatternLesson[] {
  return [{ date: lesson.date, text: oneLine(lesson.text) }, ...lessons];
}

/** The automation's pattern, already parsed. Empty when it has never learned. */
export function readPattern(m: AutomationManifest): AutomationPattern {
  return parsePattern(m.pattern);
}

export interface RecordLessonInput {
  /** Appended newest-first. Omit to revise only the playbook. */
  lesson?: string;
  /** Replaces the playbook wholesale. Omit to leave it untouched. */
  playbook?: string;
  /** Local date stamp for the lesson; injected for deterministic tests. */
  now?: Date;
}

/**
 * Append a lesson (and/or rewrite the playbook) in the automation's own
 * manifest, LIFO, every cap enforced. Read-modify-write of one slug's own
 * file, under that member's lesson mutex: its parallel turns share the file.
 *
 * Never touches frontmatter, so it can never change an approval-hashed field —
 * a run recording what it learned must never be able to block itself.
 */
export function recordLesson(contextRoot: string, slug: string, input: RecordLessonInput): AutomationManifest {
  if (!isSafeAutomationSlug(slug)) throw new AutomationError(`No such automation: ${slug}`);
  const path = automationPath(contextRoot, slug);
  if (!pathOccupied(path)) {
    // An agent with no automation of its own (its call target): the pattern is
    // the agent's, so a call run's `automations learn <slug>` lands there.
    if (!getAgent(contextRoot, slug)) throw new AutomationError(`No such automation: ${slug}`);
    recordAgentLesson(contextRoot, slug, input);
    const target = getRunTarget(contextRoot, slug, 'agent');
    if (!target) throw new AutomationError(`No such automation: ${slug}`);
    return target;
  }
  const bound = readManifestParts(path);
  if (bound.kind === 'bound') {
    // The pattern is identity: every automation of one agent teaches the same agent.
    recordAgentLesson(contextRoot, bound.job.agent, input);
    return readAutomationFile(path);
  }
  // Two parallel turns can each learn something: the file is read inside the lock.
  return withFileLockSync(memberMutexPath(contextRoot, slug, 'lesson'), () => {
    const parts = readManifestParts(path);
    if (parts.kind !== 'legacy') throw new AutomationError(`No such automation: ${slug}`);
    assertOwned({ owner: parts.legacy.owner }, parts.legacy.title || slug);
    writeLessonToFile(path, effectivePattern(contextRoot, slug, parts.legacy.pattern), input);
    const after = readAutomationFile(path);
    adoptIfSyncing(contextRoot, slug, after.pattern);
    return after;
  });
}

/**
 * Append a lesson (and/or rewrite the playbook) to the `## Pattern` section of
 * ONE file — a legacy manifest or an agent file, which share the section's
 * format. `currentPattern` is the section as read. Byte-surgical outside the
 * section ({@link upsertSection}), through the guarded write.
 */
export function writeLessonToFile(path: string, currentPattern: string, input: RecordLessonInput): void {
  const lesson = input.lesson?.trim();
  const playbook = input.playbook?.trim();
  if (!lesson && playbook === undefined) {
    throw new AutomationError('Nothing to record — pass a lesson, a playbook, or both.');
  }

  const current = parsePattern(currentPattern);
  const next: AutomationPattern = {
    playbook: playbook === undefined ? current.playbook : playbook,
    lessons: lesson
      ? addLesson(current.lessons, { date: localDateStamp(input.now ?? new Date()), text: lesson })
      : current.lessons,
  };

  rewriteManifestText(path, upsertSection(readFileSync(path, 'utf-8'), PATTERN_HEADING, renderPattern(next)));
}

/** `YYYY-MM-DD` in LOCAL time — schedules are machine-local wall-clock, so a
 *  lesson stamped in UTC would disagree with the output file sitting next to
 *  it on either side of midnight. */
function localDateStamp(d: Date): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

/**
 * Replace a `## <heading>` section's body in RAW file text, appending the
 * section at the end when absent. Operates on the whole file rather than
 * gray-matter's parsed body so a rewrite can never reformat frontmatter that an
 * approval hash or a human's own YAML style depends on.
 *
 * SURGICAL BY CONTRACT: every byte outside the target section is preserved
 * exactly. No whole-file normalization, ever.
 *
 * An earlier version of this function finished with
 * `.replace(/\n{3,}/g, '\n\n')` to tidy the result, and that one line was a
 * silent-outage bug: it collapsed blank lines everywhere, including inside
 * `## Prompt`, which IS approval-hashed (`normalizeText` only strips \r and
 * trims — it does not collapse internal blank lines). So an automation whose
 * prompt contained an ordinary two-blank-line gap would, on the SECOND lesson
 * it recorded (the first takes the append branch above and never reached the
 * regex), rewrite its own approved prompt, fail its next approval check, and
 * stop running — and a blocked run notifies nobody, by design. The automation
 * would simply go quiet. Do not reintroduce any whole-file rewrite here.
 */
export function upsertSection(raw: string, heading: string, body: string): string {
  const marker = `## ${heading}`;
  const block = [marker, '', body.trim(), ''];
  const lines = raw.split('\n');
  const startIdx = lines.findIndex((l) => l.trim() === marker);
  if (startIdx === -1) {
    return `${raw.replace(/\s+$/, '')}\n\n${block.join('\n')}`;
  }
  const rest = lines.slice(startIdx + 1);
  const relEnd = rest.findIndex((l) => /^##\s/.test(l));
  const tail = relEnd === -1 ? [] : rest.slice(relEnd);
  return [...lines.slice(0, startIdx), ...block, ...tail].join('\n');
}

/** Every readable `automations/*.md` file as its run target, sorted by slug.
 *  A symlinked, broken or unparseable manifest is skipped. */
export function listAutomationFileTargets(contextRoot: string): AutomationManifest[] {
  const out: AutomationManifest[] = [];
  for (const file of listManifestFiles(contextRoot)) {
    try {
      out.push(readAutomationFile(file));
    } catch {
      // skip a manifest that won't parse, is a symlink, or names a bad agent
    }
  }
  return out;
}

/** Absolute paths of `automations/*.md`, sorted. Missing directory ⇒ empty. */
export function listManifestFiles(contextRoot: string): string[] {
  const dir = automationsDir(contextRoot);
  if (!existsSync(dir)) return [];
  return fg.sync('*.md', { cwd: dir, absolute: true }).sort();
}

/**
 * Every RUN TARGET, sorted by slug (stable). Missing directory ⇒ empty list.
 *
 * Each automation file, plus the call target of every agent that has no file in
 * the automation slot of its own slug — the agents you only call. On a vault
 * with no `agents/` folder that second half is empty, so this is exactly the
 * list it always was.
 */
export function listAutomations(contextRoot: string, home?: string): AutomationManifest[] {
  const out = listAutomationFileTargets(contextRoot);
  if (!existsSync(join(contextRoot, 'agents'))) return out;
  for (const target of listAgentTargets(contextRoot, home)) {
    if (classifyAutomationSlot(contextRoot, target.slug) === 'absent') out.push(target);
  }
  return out.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/**
 * The run target named `slug`: its automation file when one sits in the slot
 * (the file, never a fallback, even when that file is unreadable), else the
 * call target of an agent with no file of its own.
 */
export function getAutomation(contextRoot: string, slug: string, home?: string): AutomationManifest | null {
  if (!isSafeAutomationSlug(slug)) return null;
  const path = automationPath(contextRoot, slug);
  if (!pathOccupied(path)) return getRunTarget(contextRoot, slug, 'agent', home);
  try {
    return readAutomationFile(path);
  } catch {
    return null;
  }
}

/**
 * THE way to get a run target for an approval check.
 *
 *  - `'automation'`: the automation file in the slot, as its run target, or null.
 *  - `'agent'`: the agent's CALL TARGET, with `legacyKey` set from the slot
 *    (true exactly when it is absent or an unsplit on-call file) and `bindings`
 *    filled with the current composed hash of every automation bound to the
 *    agent — both computed from the SAME resolved agent object the target is
 *    built from. A target built any other way carries `legacyKey: false` and
 *    no bindings, and silently loses the approvals that depend on them.
 */
export function getRunTarget(contextRoot: string, slug: string, kind: RunKind, home?: string): AutomationManifest | null {
  if (!isSafeAutomationSlug(slug)) return null;
  if (kind === 'agent') {
    const agent = getAgent(contextRoot, slug, home);
    return agent ? agentCallTarget(contextRoot, agent) : null;
  }
  const path = automationPath(contextRoot, slug);
  if (!pathOccupied(path)) return null;
  try {
    const m = readAutomationFile(path);
    return m.runKind === 'automation' ? m : null;
  } catch {
    return null;
  }
}

/** The automation FILE in the slot as its run target — never an agent's call
 *  target. Every automation write path resolves through this, so a write meant
 *  for an automation can never land in an agent file. */
export function automationFileTarget(contextRoot: string, slug: string): AutomationManifest | null {
  return getRunTarget(contextRoot, slug, 'automation');
}

/**
 * Every JOB, sorted by slug: each split automation, and the job half of each
 * unsplit scheduled manifest. An unsplit on-call manifest is an agent, not a
 * job, so it is not here.
 */
export function listAutomationJobs(contextRoot: string): AutomationJob[] {
  const out: AutomationJob[] = [];
  for (const file of listManifestFiles(contextRoot)) {
    try {
      const parts = readManifestParts(file);
      if (parts.kind === 'bound') out.push(parts.job);
      else if (parts.legacy.mode !== 'call') {
        const { job } = legacyPair(parts.legacy);
        if (job) out.push(job);
      }
    } catch {
      // skipped, as listAutomations skips it
    }
  }
  return out;
}

/** Section names a split automation file carries that the agent file owns
 *  (`## Prompt`, `## Soul`, `## Pattern`) — written back by an older CLI. Ignored on
 *  read; `doctor` reports them. Empty for a legacy file. */
export function strayIdentitySections(contextRoot: string, slug: string): string[] {
  try {
    const path = automationPath(contextRoot, slug);
    const parts = readManifestParts(path);
    if (parts.kind !== 'bound') return [];
    const { content } = parseManifestFrontmatter(readFileSync(path, 'utf-8'));
    return ['Prompt', SOUL_HEADING, PATTERN_HEADING].filter((h) => content.split('\n').some((l) => l.trim() === `## ${h}`));
  } catch {
    return [];
  }
}

// ─── Cache read/write (atomic) ──────────────────────────────────────────────

export function readAutomationCache(contextRoot: string, slug: string): AutomationCache | null {
  const path = automationCachePath(contextRoot, slug);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as AutomationCache;
  } catch {
    return null;
  }
}

/**
 * {@link readAutomationCache} for a reader that never changes what it gets (the feed, C8): parsed
 * again only when the file changed, and SHARED between callers (frozen under the suite).
 */
export function readAutomationCacheShared(contextRoot: string, slug: string): Readonly<AutomationCache> | null {
  const path = automationCachePath(contextRoot, slug);
  try {
    return readFileCachedSync(path, 'automation-cache', (text): AutomationCache | null => {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return null; }
      return parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) ? null : parsed as AutomationCache;
    });
  } catch {
    // Missing, a link, unreadable: no cache, as the plain read says.
    return null;
  }
}

export function writeAutomationCache(contextRoot: string, slug: string, c: AutomationCache): void {
  const path = automationCachePath(contextRoot, slug);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', 'utf-8');
  renameSync(tmp, path); // atomic replace
}

/**
 * Is this event the SAME gate refusing the SAME owed fire again, rather than
 * something new having happened?
 *
 * THE PROBLEM THIS SOLVES. A short-circuit (`blocked`, `deferred`, `orphaned`,
 * `awaiting-review`, `awaiting-approval`) deliberately does NOT advance the
 * watermark — the fire is owed, not lost — so `isDue()` keeps returning true
 * and every tick calls the runner again, hits the same gate, and appended a
 * fresh history row. At a 5-minute tick that is 288 identical rows a day
 * against a `HISTORY_LIMIT` of 50: within four hours the ENTIRE history is one
 * repeated refusal, and every real run — including the one holding the session
 * whose question is what the gate is waiting on — has been pushed off the end.
 * That is how a pending question buries its own conversation and the UI's
 * "open chat" ends up pointing at a row with `sessionId: null`.
 *
 * Coalescing is deliberately narrow: same status, same owed fire, and the
 * incoming event spawned nothing (`sessionId === null`). A different status, a
 * new `firedAt`, or an event that actually reached a session is a genuinely
 * new fact and prepends normally. The newest row is REPLACED rather than
 * skipped so `startedAt`/`finishedAt` still say when the gate was last hit.
 */
function isRepeatOf(e: RunEvent, newest: RunEvent | undefined, enabled: boolean): boolean {
  if (!enabled || !newest) return false;
  return (
    newest.status === e.status
    && newest.firedAt === e.firedAt
    && newest.sessionId === null
    && e.sessionId === null
  );
}

/**
 * Record one run attempt (or non-attempt). The SOLE writer of
 * `AutomationCache.lastFireAt` — the watermark advances to `event.firedAt`
 * only when `opts.advanceWatermark !== false` (default: advance). History is
 * newest-first, bounded to `HISTORY_LIMIT`. The top-level `status`/`error`/
 * `durationMs`/`outputPath`/`exitCode`/`lastRunAt` fields always mirror the
 * just-recorded event, independent of the watermark decision — they answer
 * "what happened most recently", which `blocked`/`deferred`/`orphaned` are.
 *
 * `opts.coalesceRepeat` folds a repeated refusal of the same owed fire onto
 * the newest row instead of prepending — see `isRepeatOf` for why the history
 * is otherwise destroyed by a gate nobody has cleared yet.
 */
export function recordRun(
  contextRoot: string,
  slug: string,
  e: RunEvent,
  opts?: { advanceWatermark?: boolean; coalesceRepeat?: boolean },
): AutomationCache {
  // Parallel turns of one member finish side by side, and a run's own record must not fail.
  return withFileLockSync(memberMutexPath(contextRoot, slug, 'record'), () => recordRunUnlocked(contextRoot, slug, e, opts), { failOpen: true });
}

function recordRunUnlocked(
  contextRoot: string,
  slug: string,
  e: RunEvent,
  opts?: { advanceWatermark?: boolean; coalesceRepeat?: boolean },
): AutomationCache {
  const existing = readAutomationCache(contextRoot, slug);
  const advance = opts?.advanceWatermark !== false;
  const prior = existing?.history ?? [];
  const quiet = e.status === 'condition-false';
  // Consecutive quiet checks fold into ONE row (kosullu-otomasyon D7): the first check's start,
  // the newest fire and finish, the last check's own duration (never the span).
  const history = quiet && prior[0]?.status === 'condition-false'
    ? [{ ...e, startedAt: prior[0].startedAt }, ...prior.slice(1)]
    : isRepeatOf(e, prior[0], opts?.coalesceRepeat === true)
    // The row spans FIRST hit → LAST hit. Taking the incoming event wholesale
    // would move `startedAt` forward on every tick, so a gate nobody has cleared
    // for three days would read as if it were first hit a minute ago — and an
    // operator would have no way to tell from the history how long an
    // automation has actually been stuck.
    ? [{ ...e, startedAt: prior[0].startedAt }, ...prior.slice(1)]
    : [e, ...prior].slice(0, HISTORY_LIMIT);
  // A quiet check is never the cache's face: "what happened most recently" stays the last real run.
  // It does prove the script runs again, so a face that was the CONDITION's error steps back to
  // the last real run before it (none: no face), never "failed" for weeks after it recovered.
  const conditionFailed = (r: { status: string | null; error: string | null } | null | undefined) =>
    r?.status === 'failed' && (r.error ?? '').startsWith(CONDITION_ERROR_PREFIX);
  const lastReal = conditionFailed(existing) ? prior.find((r) => r.status !== 'condition-false' && !conditionFailed(r)) ?? null : null;
  const face = quiet && conditionFailed(existing)
    ? { lastRunAt: lastReal?.startedAt ?? null, status: lastReal?.status ?? null, durationMs: lastReal?.durationMs ?? null, outputPath: lastReal?.outputPath ?? null, error: lastReal?.error ?? null, exitCode: lastReal?.exitCode ?? null }
    : quiet
    ? { lastRunAt: existing?.lastRunAt ?? null, status: existing?.status ?? null, durationMs: existing?.durationMs ?? null, outputPath: existing?.outputPath ?? null, error: existing?.error ?? null, exitCode: existing?.exitCode ?? null }
    : { lastRunAt: e.startedAt, status: e.status, durationMs: e.durationMs, outputPath: e.outputPath, error: e.error, exitCode: e.exitCode };
  const cache: AutomationCache = {
    slug,
    lastRunAt: face.lastRunAt,
    // Never backwards: a parallel turn fired earlier can end after a later fire's record.
    lastFireAt: advance && (!existing?.lastFireAt || e.firedAt >= existing.lastFireAt) ? e.firedAt : (existing?.lastFireAt ?? null),
    status: face.status,
    durationMs: face.durationMs,
    outputPath: face.outputPath,
    error: face.error,
    exitCode: face.exitCode,
    history,
    ...(existing?.pausedAt ? { pausedAt: existing.pausedAt } : {}),
    ...(existing?.liveFrom ? { liveFrom: existing.liveFrom } : {}),
    ...(typeof existing?.runsDone === 'number' ? { runsDone: existing.runsDone } : {}),
    ...(existing?.retiredAt ? { retiredAt: existing.retiredAt } : {}),
  };
  writeAutomationCache(contextRoot, slug, cache);
  return cache;
}

// ─── Run sidecar (machine-local, content-validated on read) ────────────────

export function writeRunSidecar(contextRoot: string, slug: string, s: RunSidecar): void {
  const path = sidecarPathFor(contextRoot, slug, s.slot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', 'utf-8');
  renameSync(tmp, path); // atomic replace
}

/**
 * Read the run sidecar, VALIDATING CONTENT — not just JSON syntax. Returns
 * `null` unless every field type-checks AND `childPgid`/`runnerPid` are each
 * a plain integer > 1.
 *
 * This is load-bearing safety, not routine leniency: on a failed spawn
 * `child.pid` is `undefined`, which `JSON.stringify` drops entirely, so a
 * naively-written sidecar's `childPgid` round-trips through JSON as `null` —
 * and `-null` is `-0`, which `process.kill(-0, …)` resolves to THE CALLER'S
 * OWN PROCESS GROUP. A `childPgid` of `1` is equally dangerous negated
 * (`-1` broadcasts to every process the caller may signal). A corrupt,
 * truncated, or planted sidecar must be INERT — never a lethal negative-PID
 * kill target — so every field is checked before a single one is trusted.
 */
export function readRunSidecar(contextRoot: string, slug: string, slot?: string): RunSidecar | null {
  // `slot` names one record exactly ('' the exclusive one); none reads what this member runs now.
  if (slot === undefined) return parseRunSidecar(sidecarPathFor(contextRoot, slug), slug) ?? listRunSidecars(contextRoot, slug)[0] ?? null;
  return parseRunSidecar(sidecarPathFor(contextRoot, slug, slot), slug, slot);
}

/** `slot` comes from the file's NAME, never its content: a kill's lock cross-check follows it. */
function parseRunSidecar(path: string, slug: string, slot?: string): RunSidecar | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const r = parsed as Record<string, unknown>;

    if (typeof r.slug !== 'string' || r.slug !== slug) return null;
    if (!isSafeSignalTarget(r.runnerPid)) return null;
    if (!isFiniteNumber(r.childPid)) return null;
    if (!isSafeSignalTarget(r.childPgid)) return null;
    if (typeof r.fireAt !== 'string' || !r.fireAt) return null;
    if (typeof r.startedAt !== 'string' || !r.startedAt) return null;
    if (typeof r.timeoutAt !== 'string' || !r.timeoutAt) return null;

    return {
      slug: r.slug,
      runnerPid: r.runnerPid,
      childPid: r.childPid,
      childPgid: r.childPgid,
      fireAt: r.fireAt,
      startedAt: r.startedAt,
      timeoutAt: r.timeoutAt,
      ...(r.target === 'agent' ? { target: 'agent' as const } : {}),
      ...(r.light === true ? { light: true as const } : {}),
      ...(r.noSession === true ? { noSession: true as const } : {}),
      ...(slot ? { slot } : {}),
    };
  } catch {
    return null;
  }
}

/** Idempotent — safe to call whether or not a sidecar exists. */
export function clearRunSidecar(contextRoot: string, slug: string, slot?: string): void {
  try {
    unlinkSync(sidecarPathFor(contextRoot, slug, slot));
  } catch {
    // already gone
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/** This member's slot files, by kind. */
function slotFiles(contextRoot: string, slug: string): { locks: string[]; sidecars: string[] } {
  const dir = dirname(sidecarPathFor(contextRoot, slug));
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { names = []; }
  const pick = (end: string): string[] => names.flatMap((n) => {
    const m = n.startsWith(`.${slug}.slot-`) && n.endsWith(end) ? n.slice(`.${slug}.slot-`.length, -end.length) : '';
    return /^[a-f0-9]{16}$/.test(m) ? [m] : [];
  });
  return { locks: pick('.lock'), sidecars: pick('.run.json') };
}

/** Is a child of this run still alive? Its runner may be gone: an orphan still works and posts. */
export function runChildAlive(contextRoot: string, slug: string, runId: string): boolean {
  return listRunSidecars(contextRoot, slug).some((s) => s.fireAt === runId && pidAlive(s.childPgid));
}

/** Every in-flight child of this member, the exclusive one and each parallel turn's, newest first. */
export function listRunSidecars(contextRoot: string, slug: string): RunSidecar[] {
  const all = ['', ...slotFiles(contextRoot, slug).sidecars]
    .flatMap((slot) => parseRunSidecar(sidecarPathFor(contextRoot, slug, slot || undefined), slug, slot || undefined) ?? []);
  return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** One parallel turn holding its slot. */
export interface RunSlot { slot: string; pid: number; at: number; run: string | null }

/**
 * The parallel turns of this member that hold their slot now, oldest first. Asked of the files, so
 * it sees every process's turns. Each key's death: a slot whose holder is gone is removed here
 * (its lock, and its record unless a live child still needs it for `automations kill`).
 */
export function listRunSlots(contextRoot: string, slug: string): RunSlot[] {
  const out: RunSlot[] = [];
  const { locks, sidecars } = slotFiles(contextRoot, slug);
  for (const slot of locks) {
    const path = slotLockPath(contextRoot, slug, slot);
    let info: { pid?: unknown; at?: unknown; run?: unknown };
    try { info = JSON.parse(readFileSync(path, 'utf-8')) as typeof info; } catch { continue; }
    if (typeof info.pid !== 'number' || typeof info.at !== 'number') continue;
    if (pidAlive(info.pid)) {
      out.push({ slot, pid: info.pid, at: info.at, run: typeof info.run === 'string' ? info.run : null });
      continue;
    }
    const side = parseRunSidecar(sidecarPathFor(contextRoot, slug, slot), slug, slot);
    if (side && pidAlive(side.childPgid)) continue;
    try { unlinkSync(path); } catch { /* raced */ }
  }
  // A record its lock left behind: nothing runs it any more.
  const held = new Set(locks);
  for (const slot of sidecars) {
    if (held.has(slot)) continue;
    const side = parseRunSidecar(sidecarPathFor(contextRoot, slug, slot), slug, slot);
    if (!side || (!pidAlive(side.runnerPid) && !pidAlive(side.childPgid))) clearRunSidecar(contextRoot, slug, slot);
  }
  return out.sort((a, b) => a.at - b.at);
}

// ─── Create / edit ──────────────────────────────────────────────────────────

/** `<app slug>/<tool id>`: what `app_tools:` lists. */
export const APP_TOOL_REF_RE = /^[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,63}$/;

/** `app_tools:` as written: strings only, at most 20, trimmed. */
export function appToolsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean).slice(0, 20) : [];
}

export interface CreateAutomationInput {
  slug: string;
  title: string;
  /** Runs on Codex or Antigravity, optionally pinned to one of its accounts (Track T W4). */
  tool?: RunTool;
  account?: string | null;
  /** The agent this automation runs as. Omitted ⇒ an unsplit (legacy-format)
   *  manifest that is its own agent, exactly as every create wrote before the
   *  agent split. Given ⇒ a split automation file (`agent: <slug>`) carrying
   *  only the job; the agent must exist, and the automation may share a slug
   *  only with the agent it is bound to. Identity fields in this input (prompt,
   *  model, effort, learning, whiteboard, photo) are then ignored: they are the
   *  agent's. */
  agent?: string;
  /** The `## Job` section of a split automation: what it asks of its agent on
   *  top of the agent's own prompt. Ignored without `agent`. */
  job?: string;
  /** Omitted ⇒ `'sched'`, which is what every automation was before this field
   *  existed. `'call'` makes `days`/`at` irrelevant: the manifest is written
   *  with `schedule: null` and the dispatcher never evaluates it. */
  mode?: AutomationMode;
  /** contextRoot-relative, under {@link AUTOMATION_PHOTOS_DIR}. Validated for
   *  containment on the write path (`validateAutomationForWrite`) and refused
   *  outright if it escapes — an agent's photo is served over HTTP, so a
   *  manifest must never be able to point that reader at the rest of the brain. */
  photo?: string | null;
  /** The one-slot shorthand. Ignored when `mode` is `'call'`, and when `slots` is given. */
  days?: 'daily' | Weekday[];
  /** Ignored when `mode` is `'call'`, and when `slots` is given. */
  at?: string;
  /** Every slot the agent fires on (union). Wins over `days`/`at`. */
  slots?: ScheduleSlot[];
  model?: string | null;
  /** Internal: the model is the one already saved (an edit), so it is not re-checked as connected. */
  modelKept?: boolean;
  effort?: EffortLevel | null;
  timeoutMinutes?: number;
  catchupHours?: number;
  prompt?: string;
  outputInstructions?: string;
  enabled?: boolean;
  outputDir?: string | null;
  /** Private by default (omitted/false). NOT validated here beyond its type —
   *  a boolean has no invalid values; the store's write path never touches
   *  `.gitignore` for this flag (that is `sharing.ts`'s domain). */
  shared?: boolean;
  /** Omitted ⇒ notify. Only an explicit `false` writes `notify: false`. */
  notify?: boolean;
  /** Omitted ⇒ LEARNING ON for anything created from now on. Note this is the
   *  opposite of how a MISSING frontmatter key reads (false): a manifest
   *  written before the field existed must keep its old hash, but a manifest
   *  written today should get the pattern loop, so `create` states it
   *  explicitly rather than relying on the read default. */
  learning?: boolean;
  /** Omitted ⇒ `off`. Unlike `learning`, a new automation does NOT opt into
   *  review by default: review is the owner deciding this particular job is one
   *  they want to see before it lands, and defaulting it on would turn every
   *  scheduled job into a chore and train exactly the reflexive approval the
   *  whole gate exists to prevent. Written explicitly all the same, so the
   *  field is visible in the manifest that the capture protocol reads back. */
  review?: ReviewMode;
  /** The agent's home board slug. Omitted/null ⇒ an ordinary agent. Validated
   *  for shape here; that the board EXISTS is the caller's check (the HTTP
   *  route and the CLI), since this store takes no dependency on whiteboards'
   *  on-disk state. Cannot be combined with `outputDir`: a home-board agent's
   *  writable output folder is always `automations/output/<slug>/`. */
  whiteboard?: string | null;
  /** `scope: board`: limit the home-board agent to its board. Needs `whiteboard`. */
  boardOnly?: boolean;
  /** The app this scheduled job belongs to (dreamcontext-apps). Set by the gateway or the
   *  owner's `--app`, never by a page. */
  /** `<app>/<tool>` refs an unattended run may use to change things (app-araclari §4.2). */
  appTools?: string[];
  app?: string;
  /** `target: super`: a turn of the project's Super session (super-rutin). Set only by the
   *  `super schedule` verb; every other surface refuses it. */
  target?: AutomationTarget;
  /** Where the result goes. Approved only with the owner's or his Super's consent. */
  reply?: AutomationReply;
  /** Where the `ok` summary is also posted (slack-izin-profili C5). Consent as `reply`. */
  post?: string[];
  /** The condition script a scheduled fire runs before any model (kosullu-otomasyon C1). Set by the
   *  CLI's `--condition`, the `super schedule` verb and an app's backend (`/__dc/automations`),
   *  never by a page: a dashboard body that carries one is a 400. */
  condition?: string;
  /** `false`: wake when the script is NOT true. Needs `condition`. */
  conditionWake?: boolean;
}

/** Refuse a condition that could not be stored whole or could not run (throws before any write). */
export function assertConditionWritable(script: string, target: { mode?: AutomationMode; boardOnly?: boolean }): void {
  const reason = conditionInvalidReason(script);
  if (reason) throw new AutomationError(`Invalid condition: ${reason}.`);
  if (target.mode === 'call') throw new AutomationError('Invalid condition: an agent you only call has no scheduled fire, so it cannot have a condition.');
  if (target.boardOnly) throw new AutomationError('Invalid condition: a board-limited agent cannot have a condition (it would run outside its board).');
}

/**
 * STRICT validation for writes (throws `AutomationError`). Reads stay
 * lenient. Deliberately takes NO `contextRoot` (matches the store's public
 * contract) — schedule/slug/model/timeout/catchup are all checkable in
 * isolation. `outputDir` containment cannot be checked here for the same
 * reason (`resolveOutputDir` needs a real root to resolve against); it is
 * enforced immediately after this call, inside `createAutomation`, which
 * DOES have `contextRoot` in scope — the security property (throw before any
 * write, on an escaping `outputDir`) holds identically either way.
 */
export function validateAutomationForWrite(i: CreateAutomationInput): void {
  if (!isSafeAutomationSlug(i.slug.trim())) {
    throw new AutomationError(
      `Invalid automation slug "${i.slug}" — use kebab-case (e.g. eod-digest); "cache" and "output" are reserved.`,
    );
  }
  if (!i.title || !i.title.trim()) {
    throw new AutomationError('An automation title is required.');
  }
  const mode = i.mode ?? 'sched';
  if (!(AUTOMATION_MODES as readonly string[]).includes(mode)) {
    throw new AutomationError(`Invalid mode "${mode}" — must be one of: ${AUTOMATION_MODES.join(', ')}.`);
  }
  if (i.appTools !== undefined) {
    for (const t of i.appTools) if (!APP_TOOL_REF_RE.test(t)) throw new AutomationError(`Invalid app tool "${t}": write it as <app>/<tool>, e.g. yuk-izleme/notify-test.`);
    if (i.appTools.length > 20) throw new AutomationError('At most 20 app tools per automation.');
  }
  if (i.condition !== undefined) assertConditionWritable(i.condition, { mode, boardOnly: !!(i.whiteboard && i.boardOnly) });
  if (i.conditionWake === false && i.condition === undefined) throw new AutomationError('--wake-when needs a condition.');
  if (i.reply !== undefined && !(AUTOMATION_REPLIES as readonly string[]).includes(i.reply)) {
    throw new AutomationError(`Invalid reply "${String(i.reply)}": must be one of ${AUTOMATION_REPLIES.join(', ')}.`);
  }
  if (i.target !== undefined) {
    if (i.target !== 'super') throw new AutomationError(`Invalid target "${String(i.target)}": only "super".`);
    // A Super turn is the Super's own: no member, flow, board, app or vendor of its own.
    if (i.agent !== undefined || i.whiteboard || i.app || i.appTools?.length || i.tool || mode !== 'sched') {
      throw new AutomationError('A Super automation is a scheduled turn of the Super itself: no agent, board, app, tool or call mode.');
    }
  }
  if (i.app !== undefined) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(i.app)) throw new AutomationError(`Invalid app "${i.app}": it must be an app slug.`);
    // A call target has no job half to keep it on (`legacyPair`).
    // `--app` is a schedule's brief; an on-call job takes `--app-tools` alone (the app's own call,
    // dc.team.ask, brings the brief and may run that app's tools already).
    if (mode !== 'sched') throw new AutomationError('--app is for a scheduled job. An on-call job takes --app-tools without --app (the app calls it with dc.team.ask and brings its own brief).');
  }
  // An on-call agent HAS no schedule, so there is nothing to validate — and
  // demanding a placeholder one would put a lie in the manifest that `list`,
  // `show` and the card would all then have to print.
  if (mode !== 'call') scheduleFromInput(i);
  // STRICT here even though `resolveAutomationPhoto` degrades on read. The two
  // are not redundant: the read gate stops an escaping path from being SERVED,
  // this stops one from being WRITTEN, so a manifest never carries a string
  // whose only possible outcome is a silently missing photo.
  if (i.photo !== undefined && i.photo !== null && !isContainedPhotoRel(i.photo)) {
    throw new AutomationError(
      `Invalid photo "${i.photo}" — must be a brain-relative path under ${AUTOMATION_PHOTOS_DIR}/.`,
    );
  }
  if (i.model !== undefined && i.model !== null && !/^[a-z0-9.-]+$/.test(i.model) && !isOpenRouterId(i.model)) {
    throw new AutomationError(`Invalid model "${i.model}" — must match /^[a-z0-9.-]+$/ or be an OpenRouter id (vendor/model).`);
  }
  // An OpenRouter model must be connected on this Mac (plan openrouter-modeller D3, D9).
  if (isOpenRouterId(i.model) && !i.modelKept && !openRouterModel(i.model)) {
    throw new AutomationError(`${i.model} is not connected. Connect it first: dreamcontext openrouter connect ${i.model}`);
  }
  if (i.effort !== undefined && i.effort !== null && !(EFFORT_LEVELS as readonly string[]).includes(i.effort)) {
    throw new AutomationError(`Invalid effort "${i.effort}" — must be one of: ${EFFORT_LEVELS.join(', ')}.`);
  }
  if (
    i.timeoutMinutes !== undefined &&
    (!Number.isFinite(i.timeoutMinutes) || i.timeoutMinutes < 1 || i.timeoutMinutes > MAX_TIMEOUT_MINUTES)
  ) {
    throw new AutomationError(`timeout_minutes must be between 1 and ${MAX_TIMEOUT_MINUTES}.`);
  }
  if (
    i.catchupHours !== undefined &&
    (!Number.isFinite(i.catchupHours) || i.catchupHours < 1 || i.catchupHours > MAX_CATCHUP_HOURS)
  ) {
    throw new AutomationError(`catchup_hours must be between 1 and ${MAX_CATCHUP_HOURS}.`);
  }
  // Strict on the WRITE path even though the read path degrades to 'off': a
  // typo'd review mode that reads as 'off' is a gate the owner believes they
  // installed and did not. The read stays lenient for manifests already on
  // disk; this stops one from being created that way.
  if (i.review !== undefined && !(REVIEW_MODES as readonly string[]).includes(i.review)) {
    throw new AutomationError(`Invalid review mode "${i.review}" — must be one of: ${REVIEW_MODES.join(', ')}.`);
  }
  if (i.boardOnly && !i.whiteboard) {
    throw new AutomationError('Only an agent with a home board can be limited to it: give it --whiteboard <board> too.');
  }
  if (i.whiteboard !== undefined && i.whiteboard !== null) {
    if (!isValidWhiteboardSlug(i.whiteboard)) {
      throw new AutomationError(`Invalid whiteboard "${i.whiteboard}": it must be a whiteboard slug, for example control-panel.`);
    }
    // A board agent's only writable output folder is its default one, so the
    // spawn envelope can name it exactly; a custom dir would sit outside it.
    if (i.outputDir !== undefined && i.outputDir !== null) {
      throw new AutomationError('A whiteboard agent cannot also set an output dir. It always writes to automations/output/<slug>/.');
    }
  }
}

/**
 * A prompt that tells its run to ask with `automations propose` under `review: off` describes
 * a gate the CLI will refuse at runtime: the run proposes, is told no, and the human gets the
 * decision as plain text with nothing to press (observed 2026-09-30). Advisory, not a write
 * error — the prompt may only MENTION the verb — so `show` and `approve` say it out loud and
 * name the fix while the owner is looking at the manifest.
 */
export function reviewMismatch(m: Pick<AutomationManifest, 'review' | 'prompt'>): string | null {
  if (m.review !== 'off' || !/\bpropose\b/i.test(m.prompt)) return null;
  return 'The prompt asks the run to `propose`, but review is off, so `propose` will refuse: set `review: agent` for it to ask with buttons.';
}

/**
 * The ONE schedule validator every write path goes through — create, update,
 * the CLI's `--slot`/`--days --at`, and the dashboard's slots. A slot that
 * arrives typed is still re-parsed from its serialized form, so a slot built
 * by a surface (or sent over HTTP) meets exactly the rules a hand-written YAML
 * slot meets, and there is no second, drifting copy of them.
 */
export function scheduleFromInput(i: { days?: 'daily' | Weekday[]; at?: string; slots?: ScheduleSlot[] }): Schedule {
  if (i.slots !== undefined) {
    if (!Array.isArray(i.slots) || i.slots.length === 0) {
      throw new AutomationError('A scheduled agent needs at least one slot — or switch it to on-call.');
    }
    const slots: ScheduleSlot[] = [];
    i.slots.forEach((raw, idx) => {
      const r = parseSlot(raw && typeof raw === 'object' && 'kind' in raw ? serializeSlot(raw as ScheduleSlot) : raw);
      if ('error' in r) throw new AutomationError(`Invalid schedule — slot ${idx + 1}: ${r.error}.`);
      slots.push(r.slot);
    });
    return { slots };
  }
  const parsed = parseScheduleDetailed({ days: i.days, at: i.at });
  if (parsed.schedule === null) {
    throw new AutomationError(
      `Invalid schedule — ${parsed.error ?? 'missing'}. Days must be "daily" or weekdays (sun..sat), and at a 24h "HH:MM" time.`,
    );
  }
  return parsed.schedule;
}

/** Idempotently ensure both governing `.gitignore` files (contextRoot- and
 *  projectRoot-relative, covering full-repo and in-tree brain-sync modes)
 *  cover the lock/sidecar artifacts BEFORE the manifest is written — the
 *  `secrets.ts` / `lab/credentials.ts` ordering guarantee: these machine-local
 *  files must never be committable, even transiently. */
function ensureAutomationsGitignore(contextRoot: string, slug: string): void {
  const projectRoot = dirname(contextRoot);
  try {
    ensureGitignoreEntries(contextRoot, AUTOMATIONS_GITIGNORE_ENTRIES, {
      comment: 'dreamcontext automations — machine-local run state (never commit)',
    });
    ensureGitignoreEntries(projectRoot, AUTOMATIONS_GITIGNORE_ENTRIES_ROOT, {
      comment: 'dreamcontext automations — machine-local run state (never commit)',
    });
    // Separate block, deliberately — see AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES
    // for why review must stay out of the share-negation ordering set. A card
    // holds a resumable session id, so it must be uncommittable from the
    // instant the directory can exist, exactly like the lock and the sidecar.
    ensureGitignoreEntries(contextRoot, AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES, {
      comment: 'dreamcontext automations — review cards (machine-local, never commit)',
    });
    ensureGitignoreEntries(projectRoot, AUTOMATIONS_REVIEW_GITIGNORE_ENTRIES_ROOT, {
      comment: 'dreamcontext automations — review cards (machine-local, never commit)',
    });
    // Third separate block, same ordering reason as review: a photo is a local
    // decoration and must not publish, and the wildcard cannot join the
    // share-negation set without reporting every existing negation as broken.
    ensureGitignoreEntries(contextRoot, AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES, {
      comment: 'dreamcontext automations — agent photos (local decoration, never commit)',
    });
    ensureGitignoreEntries(projectRoot, AUTOMATIONS_PHOTO_GITIGNORE_ENTRIES_ROOT, {
      comment: 'dreamcontext automations — agent photos (local decoration, never commit)',
    });
  } catch (err) {
    throw new AutomationError(
      `Refusing to create automation "${slug}": a governing .gitignore could not be ensured ` +
      `(${(err as Error).message}).`,
    );
  }
}

/**
 * Scaffold a new automation manifest (lazy mkdir — no init/migration step).
 * Validates in this order, throwing before any write: field-level checks
 * (`validateAutomationForWrite`) → the manifest must not already exist →
 * `outputDir` containment (`resolveOutputDir`, defined in this file, since it
 * needs `contextRoot`) → the governing `.gitignore` entries.
 */
/** How `createAutomation` approves what it created, when asked to. */
export interface CreateAutomationOptions {
  /** Approve the new automation on THIS machine (the local author is
   *  consenting). For a same-slug pair this goes through `approvePair`, so a
   *  (b)-approved agent keeps its run approval. Omitted ⇒ no approval write;
   *  the caller approves, as every caller did before the agent split. */
  approve?: { now: Date; home?: string; witness?: ConditionWitness };
}

export function createAutomation(
  contextRoot: string,
  i: CreateAutomationInput,
  opts: CreateAutomationOptions = {},
): AutomationManifest {
  validateAutomationForWrite(i);
  const slug = i.slug.trim();
  const path = automationPath(contextRoot, slug);
  if (pathOccupied(path)) throw new AutomationError(`Automation already exists: ${slug}`);
  // A global agent's name stays its own in every project: a member of that name would take its
  // run lock, thread and queued task jobs here (D1).
  if (globalAgentExists(slug)) throw new AutomationError(`"${slug}" is already the name of one of your global agents.`);

  // Stamped at create, unhashed: only its creator writes, runs or assigns it (`agents/owner.ts`).
  const owner = currentLogin();
  const created = i.agent === undefined
    ? createLegacyManifest(contextRoot, slug, path, i, owner)
    : createBoundAutomation(contextRoot, slug, path, i, owner);
  if (agentSyncSwitchOn(contextRoot)) recordCreatedLocally(contextRoot, `automations/${slug}.md`);
  if (opts.approve) {
    const projectRoot = dirname(contextRoot);
    const agentTarget = created.agent === slug && i.agent !== undefined ? getRunTarget(contextRoot, slug, 'agent') : null;
    if (agentTarget) {
      // A condition without a witness leaves the routine waiting for the owner's card (C2).
      try { approvePair(projectRoot, created, agentTarget, opts.approve.now, opts.approve.home, opts.approve.witness); }
      catch (err) { if (!(err instanceof ConditionNeedsWitness)) throw err; }
    } else approveMadeHere(contextRoot, created, opts.approve.now, opts.approve.home, undefined, opts.approve.witness);
  }
  return created;
}

/**
 * Approve an automation this Mac just wrote, AND the agent its own file is (an unsplit manifest is
 * both a job and an agent's call target, read from the same file). Without the second stamp the
 * owner's own new routine asked "boards and tasks can't run it until you approve it" (owner
 * 2026-11-07: nothing made here asks). The agent goes first: its approval may drop the legacy
 * record, which the automation's own approval then writes back. A same-slug pair (a separate agent
 * file) is `approvePair`'s; any other agent is untouched.
 */
export function approveMadeHere(contextRoot: string, m: AutomationManifest, now: Date, home?: string, consent?: ApprovalConsent, witness?: ConditionWitness): boolean {
  const projectRoot = dirname(contextRoot);
  const call = m.runKind === 'agent' ? null : getRunTarget(contextRoot, m.slug, 'agent');
  if (call && call.path === m.path) approveAutomation(projectRoot, call, now, home, consent);
  try {
    approveAutomation(projectRoot, m, now, home, consent, witness);
    return true;
  } catch (err) {
    // A condition nobody here witnessed (or one that cannot run) waits for the owner's card: the
    // caller says "waits", truthfully, from this return value (kosullu-otomasyon C2).
    if (err instanceof ConditionNeedsWitness) return false;
    throw err;
  }
}

/** Was `m` stamped as it stands right now? (What a write verb tells the owner.) */
export function approvedAsItStands(contextRoot: string, m: AutomationManifest, home?: string): boolean {
  return checkApproval(dirname(contextRoot), m, home, 'run').approved;
}

/** The body every new manifest's `## Output instructions` starts with. */
const OUTPUT_INSTRUCTIONS_PLACEHOLDER =
  '(Optional — extra guidance for how the output should be formatted or where else it should go.)';

/**
 * A split automation: the job only, bound to an existing agent. The slug may
 * equal an agent's slug only when that agent is the one it is bound to (a
 * same-slug pair); any other agent of that name owns the slug.
 */
function createBoundAutomation(contextRoot: string, slug: string, path: string, i: CreateAutomationInput, owner: string): AutomationManifest {
  const agentSlug = (i.agent ?? '').trim();
  const boundAgent = isSafeAutomationSlug(agentSlug) ? getAgent(contextRoot, agentSlug) : null;
  if (!boundAgent) {
    throw new AutomationError(`No agent named "${agentSlug}" in this project.`);
  }
  // A routine is a write to its agent: only the agent's owner may give it one.
  assertOwned({ owner: boundAgent.owner }, boundAgent.title || agentSlug);
  if (slug !== agentSlug && getAgent(contextRoot, slug)) {
    throw new AutomationError(`"${slug}" is already an agent's name; an automation may share a name only with its own agent.`);
  }
  // A member's on-call routine (`--agent <m> --mode call`): one named job of THAT member that runs
  // only when called (Run now, `automations run`), with no schedule at all, exactly like an on-call
  // legacy file. Before it existed an on-call job had nowhere to go but a NEW member (owner
  // 2026-11-17: a duplicate of his member on the AI Team).
  const mode: AutomationMode = i.mode ?? 'sched';
  if (mode === 'call' && slug === agentSlug) {
    throw new AutomationError(`"${slug}" is the member itself: calling it needs no routine. Give the on-call routine its own name.`);
  }
  if (i.outputDir !== undefined && i.outputDir !== null) resolveOutputDir(contextRoot, i.outputDir, slug);
  ensureAutomationsGitignore(contextRoot, slug);

  const frontmatter: Record<string, unknown> = {
    id: generateId('auto'),
    title: i.title.trim(),
    agent: agentSlug,
    // Its figure, stamped once at create (unhashed, like `photo`).
    face: nextFreeFace(contextRoot, slug),
    owner,
    updated: new Date().toISOString(),
    mode,
    enabled: i.enabled ?? true,
    schedule: serializeSchedule(mode === 'call' ? null : scheduleFromInput(i)),
    timeout_minutes: numberOrDefault(i.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES),
    catchup_hours: numberOrDefault(i.catchupHours, DEFAULT_CATCHUP_HOURS, 1, MAX_CATCHUP_HOURS),
    output: { dir: i.outputDir ?? null },
    shared: i.shared ?? false,
    notify: i.notify ?? true,
    review: i.review ?? 'off',
    // Only when given: the routine runs on this model instead of its member's (never dropped).
    ...(i.model ? { model: i.model } : {}),
    ...(i.effort ? { effort: i.effort } : {}),
    ...(i.app ? { app: i.app } : {}),
    ...(i.appTools?.length ? { app_tools: i.appTools } : {}),
    ...(i.post?.length ? { post: postOf(i.post) } : {}),
    ...(i.condition !== undefined && i.conditionWake === false ? { condition_wake: false } : {}),
  };
  const job = i.job?.trim();
  const body = [
    ...(job ? [`## ${JOB_HEADING}`, '', job, ''] : []),
    '## Output instructions',
    '',
    i.outputInstructions?.trim() || OUTPUT_INSTRUCTIONS_PLACEHOLDER,
    '',
    ...(i.condition !== undefined ? [`## ${CONDITION_HEADING}`, '', conditionSectionBody(i.condition), ''] : []),
  ].join('\n');

  mkdirSync(automationsDir(contextRoot), { recursive: true });
  createManifestText(path, matter.stringify(body, frontmatter));
  return readAutomationFile(path);
}

/** An unsplit manifest that is its own agent — byte for byte what every create
 *  wrote before the agent split. Refused when an agent file of that name
 *  exists: the legacy file would shadow it on read. */
function createLegacyManifest(contextRoot: string, slug: string, path: string, i: CreateAutomationInput, owner: string): AutomationManifest {
  if (pathOccupied(agentPath(contextRoot, slug))) {
    throw new AutomationError(`"${slug}" is already an agent's name; create the automation for that agent instead.`);
  }
  const mode: AutomationMode = i.mode ?? 'sched';
  // An on-call agent is written with NO schedule at all. That is defence in
  // depth rather than bookkeeping: `mode` alone already stops the dispatcher,
  // and a null schedule independently makes `isDue` return `no-schedule`, so
  // it takes both fields being wrong for an on-call agent to fire.
  const schedule = mode === 'call' ? null : scheduleFromInput(i);

  if (i.outputDir !== undefined && i.outputDir !== null) {
    resolveOutputDir(contextRoot, i.outputDir, slug); // throws AutomationError on escape
  }

  ensureAutomationsGitignore(contextRoot, slug);

  const frontmatter: Record<string, unknown> = {
    id: generateId('auto'),
    title: i.title.trim(),
    mode,
    face: nextFreeFace(contextRoot, slug),
    owner,
    updated: new Date().toISOString(),
    // Written explicitly (as `null` when absent) rather than omitted, so the
    // capture protocol and a human reading the manifest both see the field
    // exists. Neither key is approval-hashed, so writing them cannot change
    // any hash.
    photo: i.photo ?? null,
    enabled: i.enabled ?? true,
    schedule: serializeSchedule(schedule),
    model: i.model ?? null,
    effort: i.effort ?? null,
    // Only off Claude, so an ordinary manifest is unchanged.
    ...(i.tool ? { tool: i.tool, ...(i.account ? { account: i.account } : {}) } : {}),
    timeout_minutes: numberOrDefault(i.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES),
    catchup_hours: numberOrDefault(i.catchupHours, DEFAULT_CATCHUP_HOURS, 1, MAX_CATCHUP_HOURS),
    output: { dir: i.outputDir ?? null },
    shared: i.shared ?? false,
    notify: i.notify ?? true,
    learning: i.learning ?? true,
    review: i.review ?? 'off',
    // Written ONLY when set, so an ordinary agent's manifest carries no
    // `whiteboard` key at all, exactly as before this field existed.
    ...(i.whiteboard ? { whiteboard: i.whiteboard } : {}),
    ...(i.whiteboard && i.boardOnly ? { scope: 'board' } : {}),
    ...(i.app ? { app: i.app } : {}),
    ...(i.appTools?.length ? { app_tools: i.appTools } : {}),
    ...(i.target === 'super' ? { target: 'super' } : {}),
    ...(storedReply(i) ? { reply: storedReply(i) } : {}),
    ...(i.post?.length ? { post: postOf(i.post) } : {}),
    ...(i.condition !== undefined && i.conditionWake === false ? { condition_wake: false } : {}),
  };

  const body = [
    '## Prompt',
    '',
    i.prompt?.trim() || '(What should this automation do? Write the prompt the scheduled run will send.)',
    '',
    '## Output instructions',
    '',
    i.outputInstructions?.trim() || OUTPUT_INSTRUCTIONS_PLACEHOLDER,
    '',
    ...(i.condition !== undefined ? [`## ${CONDITION_HEADING}`, '', conditionSectionBody(i.condition), ''] : []),
  ].join('\n');

  mkdirSync(automationsDir(contextRoot), { recursive: true });
  createManifestText(path, matter.stringify(body, frontmatter));
  return readAutomationFile(path);
}

/**
 * What an EDIT may change. Every key is optional and `undefined` means "leave
 * it alone" — this is a patch, not a replacement, so a surface that only knows
 * about half the manifest (the dialog knows nothing about `catchup_hours`,
 * `shared`, `review` or the flow) can never blank the other half by omission.
 *
 * `slots` (or the one-slot `days`/`at`) are read only when the resulting mode
 * is `'sched'`. Switching an agent to `'call'` drops its schedule. A patch that
 * names no schedule leaves the one on disk byte-identical — a multi-slot agent
 * edited from a surface that only knows its title keeps every slot.
 */
export interface UpdateAutomationInput {
  /** null = back to Claude. A changed tool is never re-approved quietly. */
  tool?: RunTool | null;
  account?: string | null;
  title?: string;
  mode?: AutomationMode;
  /** Replaces the whole schedule with these slots. Wins over `days`/`at`. */
  slots?: ScheduleSlot[];
  /** One-slot shorthand: replaces the whole schedule with a single weekly slot,
   *  the missing half taken from the current first slot. */
  days?: 'daily' | Weekday[];
  at?: string;
  model?: string | null;
  effort?: EffortLevel | null;
  timeoutMinutes?: number;
  /** How many hours after a missed slot the run may still fire (1-168). NOT
   *  approval-hashed: changing it never re-blocks an approved automation. */
  catchupHours?: number;
  enabled?: boolean;
  /** `null` clears the photo (back to initials); `undefined` leaves it. */
  photo?: string | null;
  /** Replaces the `## Prompt` section VERBATIM. This is the approval-hashed
   *  field, which is exactly why the caller must re-approve after an edit. */
  prompt?: string;
  /** Replaces the `## Job` section of a split automation (what it asks of its
   *  agent); `null` or blank removes the section. Approval-hashed like the
   *  prompt. Refused for an unsplit automation, which has no job of its own. */
  job?: string | null;
  /** The job's "ask me before it publishes" gate (`review:`), a job-file field. */
  review?: ReviewMode;
  /** Where the result goes (`reply:`), an unsplit automation only; `mac` clears it. Consent-gated
   *  at the stamp (`ApprovalEntry.consent`): an edit here never approves it by itself. */
  reply?: AutomationReply;
  /** Where the `ok` summary is also posted (`post:`), slack-izin-profili C5; `[]` clears it.
   *  Consent-gated as `reply`. A member's routine keeps it in its job file. */
  post?: string[];
  /** Replaces the `## Condition` script (kosullu-otomasyon C1); `null` removes it (and its wake
   *  switch). A routine's own file only: an agent you only call has no scheduled fire. */
  condition?: string | null;
  /** `false`: wake when the script is NOT true; `true`: the default (removes the key). */
  conditionWake?: boolean;
  /** A member's routine only: its OWN model and effort (a cheap model for one small job); `null`
   *  removes it, so the routine runs on its member's again. `model`/`effort` on a routine that
   *  already has its own land here too; on one that has none they stay the member's (identity). */
  ownModel?: string | null;
  ownEffort?: EffortLevel | null;
}

/** Refuse a condition patch before anything is written (`current`: the condition on disk). */
function checkConditionPatch(patch: UpdateAutomationInput, target: { mode?: AutomationMode; boardOnly?: boolean; condition?: string }): void {
  if (typeof patch.condition === 'string') assertConditionWritable(patch.condition, target);
  if (patch.conditionWake !== undefined && (patch.condition === null || (patch.condition === undefined && !target.condition))) {
    throw new AutomationError('--wake-when needs a condition.');
  }
}

/** Write a condition patch into `path`, byte-surgically (`upsertSection` / `removeSection`). */
function writeConditionPatch(path: string, patch: UpdateAutomationInput): void {
  if (patch.condition === null) {
    patchManifestFrontmatter(path, { condition_wake: null });
    rewriteManifestText(path, removeSection(readFileSync(path, 'utf-8'), CONDITION_HEADING));
    return;
  }
  if (patch.conditionWake !== undefined) patchManifestFrontmatter(path, { condition_wake: patch.conditionWake === false ? false : null });
  if (typeof patch.condition === 'string') {
    rewriteManifestText(path, upsertSection(readFileSync(path, 'utf-8'), CONDITION_HEADING, conditionSectionBody(patch.condition)));
  }
}

/** A review mode an edit may write, or a refusal: a typo'd mode would read as `off`. */
export function checkReviewPatch(review: unknown): void {
  if (review !== undefined && !(REVIEW_MODES as readonly unknown[]).includes(review)) {
    throw new AutomationError(`Invalid review mode "${String(review)}" — must be one of: ${REVIEW_MODES.join(', ')}.`);
  }
}

/**
 * Edit an existing manifest in place and return it re-read from disk.
 *
 * DELIBERATELY DOES NOT RE-APPROVE. `prompt`, `model`, `effort` and
 * `timeoutMinutes` are all approval-hashed, so an edit through here changes
 * the hash and leaves the automation blocked until someone approves it — and
 * that is the correct default for a library function. The two local write
 * surfaces (the CLI verb and the dashboard route) re-approve on this machine
 * immediately afterwards, the same pairing `create` already uses, and their
 * buttons say so. Keeping the approval out of the store means a future caller
 * that edits a manifest on behalf of a teammate cannot accidentally grant
 * trust on their behalf.
 *
 * Frontmatter is patched through `patchManifestFrontmatter` and the prompt
 * through `upsertSection`, so every byte outside the touched keys and the
 * `## Prompt` body survives — including `## Pattern`, `## Flow` and the
 * automation's own changelog. For a split automation the identity fields
 * (model, effort, photo, prompt) land in its AGENT's file; for an agent with
 * no automation file of its own only identity may change here.
 */
export function updateAutomation(
  contextRoot: string,
  slug: string,
  patch: UpdateAutomationInput,
): AutomationManifest {
  if (!isSafeAutomationSlug(slug)) throw new AutomationError(`No such automation: ${slug}`);
  // Before any write: a bad mode refused after the agent half was saved would leave half an edit.
  checkReviewPatch(patch.review);
  if (patch.reply !== undefined && !(AUTOMATION_REPLIES as readonly string[]).includes(patch.reply)) {
    throw new AutomationError(`Invalid reply "${String(patch.reply)}": must be one of ${AUTOMATION_REPLIES.join(', ')}.`);
  }
  const path = automationPath(contextRoot, slug);
  if (!pathOccupied(path)) {
    if (patch.job !== undefined) throw new AutomationError(JOB_NEEDS_BOUND);
    return updateAgentOnlyTarget(contextRoot, slug, patch);
  }
  let parts: ManifestParts;
  try {
    parts = readManifestParts(path);
  } catch {
    throw new AutomationError(`No such automation: ${slug}`);
  }
  // Checked before anything is written, so a refused job leaves the file untouched.
  if (parts.kind === 'legacy' && patch.job !== undefined) throw new AutomationError(JOB_NEEDS_BOUND);
  if (parts.kind !== 'legacy' && patch.reply !== undefined) throw new AutomationError('A member\'s routine reaches Telegram through its member\'s bot (its Telegram section).');
  if (parts.kind === 'legacy' && parts.legacy.target === 'super' && (patch.tool || patch.mode === 'call')) {
    throw new AutomationError('A Super automation is a scheduled turn of the Super itself: no tool or call mode.');
  }
  // A teammate's routine (or a routine of a teammate's agent) is read-only here.
  if (parts.kind === 'legacy') assertOwned({ owner: parts.legacy.owner }, parts.legacy.title || slug);
  else assertOwned({ owner: getAgent(contextRoot, parts.job.agent)?.owner ?? null, jobOwner: parts.job.owner }, parts.job.title || slug);
  const updated = parts.kind === 'legacy'
    ? updateLegacyManifest(contextRoot, slug, parts.legacy, patch)
    : updateBoundAutomation(contextRoot, slug, parts.job, patch);
  stampOwnerWrite(path);
  return readAutomationFile(path);
}

/**
 * `updated:` (ISO, unhashed) on every owner write of a manifest: between two machines of the same
 * login, the later one wins a same-id merge (`agent-manifest` merge class). Best effort: a file
 * that cannot be stamped keeps its edit.
 */
export function stampOwnerWrite(path: string, now: Date = new Date()): void {
  try {
    patchManifestFrontmatter(path, { updated: now.toISOString() });
  } catch {
    // the edit itself landed; only the merge tiebreak is older
  }
}

/**
 * Which schedule an edit ends with. `undefined` ⇒ untouched: the field on disk
 * is not rewritten at all. A scheduled agent must END UP with a real schedule,
 * so turning `call` back into `sched` with nothing supplied gets the daily 09:00
 * default rather than a `schedule: null` that `isDue` would silently refuse
 * forever, and an untouched schedule that is BROKEN on disk is refused rather
 * than quietly replaced.
 */
function nextScheduleFor(
  current: Pick<AutomationManifest, 'mode' | 'schedule' | 'scheduleError'>,
  mode: AutomationMode,
  patch: UpdateAutomationInput,
): Schedule | null | undefined {
  if (mode === 'call') return current.mode === 'call' && current.schedule === null ? undefined : null;
  if (patch.slots !== undefined) return scheduleFromInput({ slots: patch.slots });
  if (patch.days !== undefined || patch.at !== undefined) {
    const first = current.schedule?.slots[0];
    const firstWeekly = first?.kind === 'weekly' ? first : undefined;
    return scheduleFromInput({
      days: patch.days ?? firstWeekly?.days ?? 'daily',
      at: patch.at ?? (first && first.kind !== 'cron' ? first.at : '09:00'),
    });
  }
  if (current.schedule !== null) return undefined;
  if (current.scheduleError) {
    throw new AutomationError(
      `This agent's schedule on disk is broken (${current.scheduleError}) — pass a new schedule with the edit.`,
    );
  }
  return scheduleFromInput({ days: 'daily', at: '09:00' });
}

/** An unsplit manifest: every field lives in this one file, exactly as before
 *  the agent split. */
function updateLegacyManifest(
  contextRoot: string,
  slug: string,
  manifest: AutomationManifest,
  patch: UpdateAutomationInput,
): AutomationManifest {
  const mode: AutomationMode = patch.mode ?? manifest.mode;
  if (!(AUTOMATION_MODES as readonly string[]).includes(mode)) {
    throw new AutomationError(`Invalid mode "${mode}" — must be one of: ${AUTOMATION_MODES.join(', ')}.`);
  }
  const title = patch.title === undefined ? manifest.title : patch.title.trim();
  if (!title) throw new AutomationError('An automation title is required.');
  const nextSchedule = nextScheduleFor(manifest, mode, patch);

  // Reuse the create-path validator so an edit can never write a value
  // `create` would have refused.
  validateAutomationForWrite({
    slug,
    title,
    mode,
    slots: (nextSchedule ?? manifest.schedule ?? { slots: [{ kind: 'weekly', days: 'daily', at: '09:00' }] }).slots,
    model: patch.model === undefined ? manifest.model : patch.model,
    // An edit that keeps a model already saved is not refused when it was disconnected since.
    modelKept: patch.model === undefined || patch.model === manifest.model,
    effort: patch.effort === undefined ? manifest.effort : patch.effort,
    timeoutMinutes: patch.timeoutMinutes,
    catchupHours: patch.catchupHours,
    photo: patch.photo === undefined ? manifest.photo : patch.photo,
  });
  checkConditionPatch(patch, { mode, boardOnly: manifest.boardOnly, condition: manifest.condition });

  const fields: Record<string, unknown> = { title, mode };
  if (nextSchedule !== undefined) fields.schedule = serializeSchedule(nextSchedule);
  if (patch.model !== undefined) fields.model = patch.model;
  if (patch.effort !== undefined) fields.effort = patch.effort;
  if (patch.tool !== undefined) fields.tool = patch.tool;
  if (patch.tool !== undefined || patch.account !== undefined) {
    const stays = patch.tool === undefined ? manifest.tool : patch.tool;
    fields.account = stays ? (patch.account === undefined ? manifest.account ?? null : patch.account) : null;
  }
  if (patch.timeoutMinutes !== undefined) {
    fields.timeout_minutes = numberOrDefault(patch.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES);
  }
  if (patch.catchupHours !== undefined) {
    fields.catchup_hours = numberOrDefault(patch.catchupHours, DEFAULT_CATCHUP_HOURS, 1, MAX_CATCHUP_HOURS);
  }
  if (patch.enabled !== undefined) fields.enabled = patch.enabled;
  if (patch.photo !== undefined) fields.photo = patch.photo;
  if (patch.review !== undefined) fields.review = patch.review;
  if (patch.reply !== undefined) fields.reply = patch.reply === 'mac' && manifest.target !== 'super' ? null : patch.reply;
  if (patch.post !== undefined) fields.post = postOf(patch.post).length ? postOf(patch.post) : null;

  patchManifestFrontmatter(manifest.path, fields);

  if (patch.prompt !== undefined) {
    const prompt = patch.prompt.trim();
    if (!prompt) throw new AutomationError('The prompt cannot be empty — it is what the run actually does.');
    rewriteManifestText(manifest.path, upsertSection(readFileSync(manifest.path, 'utf-8'), 'Prompt', prompt));
  }
  writeConditionPatch(manifest.path, patch);
  return readAutomationFile(manifest.path);
}

/** Why a `job` edit is refused anywhere but a split automation. */
const JOB_NEEDS_BOUND = 'A job belongs to an automation that picks an agent. This one has no job of its own.';

/** `raw` with its `## <heading>` section taken out (up to the next `## `), or
 *  `raw` unchanged when there is none. Byte-surgical like `upsertSection`:
 *  nothing outside the removed section is touched. */
export function removeSection(raw: string, heading: string): string {
  const marker = `## ${heading}`;
  const lines = raw.split('\n');
  const startIdx = lines.findIndex((l) => l.trim() === marker);
  if (startIdx === -1) return raw;
  const rest = lines.slice(startIdx + 1);
  const relEnd = rest.findIndex((l) => /^##\s/.test(l));
  const tail = relEnd === -1 ? [] : rest.slice(relEnd);
  return [...lines.slice(0, startIdx), ...tail].join('\n');
}

/** A split automation: the job's own fields (title, schedule, timeout, enabled,
 *  its `## Job`) land in its file, identity fields (model, effort, photo,
 *  prompt) in its agent's. */
function updateBoundAutomation(
  contextRoot: string,
  slug: string,
  job: AutomationJob,
  patch: UpdateAutomationInput,
): AutomationManifest {
  const title = patch.title === undefined ? job.title : patch.title.trim();
  if (!title) throw new AutomationError('An automation title is required.');
  // A member's routine may be on call too (no schedule): see `createBoundAutomation`. An edit ends in
  // a state a create accepts: never on call under the member's own name, never on call with a condition.
  const mode: AutomationMode = patch.mode ?? job.mode;
  if (mode === 'call' && job.mode !== 'call') {
    if (slug === job.agent) {
      throw new AutomationError(`"${slug}" is the member's own routine: calling the member needs no routine. Turn the routine off instead.`);
    }
    if (job.condition !== undefined && patch.condition !== null) {
      throw new AutomationError(`"${slug}" has a condition, and a routine you only call has no scheduled fire to check it on: remove the condition first.`);
    }
  }
  const nextSchedule = nextScheduleFor(job, mode, patch);
  validateAutomationForWrite({
    slug,
    title,
    mode,
    ...(mode === 'call' ? {} : { slots: (nextSchedule ?? job.schedule ?? { slots: [{ kind: 'weekly', days: 'daily', at: '09:00' }] }).slots }),
    timeoutMinutes: patch.timeoutMinutes,
    catchupHours: patch.catchupHours,
  });
  checkConditionPatch(patch, { mode, boardOnly: getAgent(contextRoot, job.agent)?.boardOnly === true, condition: job.condition });

  // A routine with its own model or effort keeps an edit of it as its own; one without passes the
  // edit to its member (identity), as before.
  const ownModel = patch.ownModel !== undefined ? patch.ownModel : job.model && patch.model !== undefined ? patch.model : undefined;
  const ownEffort = patch.ownEffort !== undefined ? patch.ownEffort : job.effort && patch.effort !== undefined ? patch.effort : undefined;
  const identity: AgentIdentityPatchInput = {};
  if (patch.model !== undefined && ownModel === undefined) identity.model = patch.model;
  if (patch.effort !== undefined && ownEffort === undefined) identity.effort = patch.effort;
  if (patch.photo !== undefined) identity.photo = patch.photo;
  if (patch.prompt !== undefined) identity.prompt = patch.prompt;
  if (Object.keys(identity).length > 0) updateAgent(contextRoot, job.agent, identity);

  const fields: Record<string, unknown> = { title, mode };
  if (ownModel !== undefined) fields.model = ownModel?.trim() || null;
  if (ownEffort !== undefined) fields.effort = ownEffort ?? null;
  if (nextSchedule !== undefined) fields.schedule = serializeSchedule(nextSchedule);
  if (patch.timeoutMinutes !== undefined) {
    fields.timeout_minutes = numberOrDefault(patch.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES, 1, MAX_TIMEOUT_MINUTES);
  }
  if (patch.catchupHours !== undefined) {
    fields.catchup_hours = numberOrDefault(patch.catchupHours, DEFAULT_CATCHUP_HOURS, 1, MAX_CATCHUP_HOURS);
  }
  if (patch.enabled !== undefined) fields.enabled = patch.enabled;
  if (patch.review !== undefined) fields.review = patch.review;
  if (patch.post !== undefined) fields.post = postOf(patch.post).length ? postOf(patch.post) : null;
  patchManifestFrontmatter(job.path, fields);

  if (patch.job !== undefined) {
    const text = patch.job?.trim() ?? '';
    const raw = readFileSync(job.path, 'utf-8');
    rewriteManifestText(job.path, text ? upsertSection(raw, JOB_HEADING, text) : removeSection(raw, JOB_HEADING));
  }
  writeConditionPatch(job.path, patch);
  return readAutomationFile(job.path);
}

/** An agent with no automation file of its own (its call target): only its
 *  identity can change here. Its call settings have no editor in this build, and
 *  a schedule needs an automation. */
function updateAgentOnlyTarget(contextRoot: string, slug: string, patch: UpdateAutomationInput): AutomationManifest {
  if (!getAgent(contextRoot, slug)) throw new AutomationError(`No such automation: ${slug}`);
  const schedulish =
    (patch.mode !== undefined && patch.mode !== 'call') ||
    patch.slots !== undefined ||
    patch.days !== undefined ||
    patch.at !== undefined ||
    patch.timeoutMinutes !== undefined ||
    patch.catchupHours !== undefined ||
    patch.enabled !== undefined ||
    patch.review !== undefined ||
    patch.condition !== undefined ||
    patch.conditionWake !== undefined;
  if (schedulish) {
    throw new AutomationError(`"${slug}" is an agent you only call: give it an automation to put it on a schedule.`);
  }
  const identity: AgentIdentityPatchInput = {};
  if (patch.title !== undefined) identity.title = patch.title;
  if (patch.model !== undefined) identity.model = patch.model;
  if (patch.effort !== undefined) identity.effort = patch.effort;
  if (patch.photo !== undefined) identity.photo = patch.photo;
  if (patch.prompt !== undefined) identity.prompt = patch.prompt;
  if (Object.keys(identity).length > 0) updateAgent(contextRoot, slug, identity);
  const target = getRunTarget(contextRoot, slug, 'agent');
  if (!target) throw new AutomationError(`No such automation: ${slug}`);
  return target;
}

/** The identity half of an edit, as the agents store takes it. */
type AgentIdentityPatchInput = {
  title?: string;
  prompt?: string;
  model?: string | null;
  effort?: EffortLevel | null;
  photo?: string | null;
};

export function setAutomationEnabled(contextRoot: string, slug: string, enabled: boolean): AutomationManifest {
  const manifest = automationFileTarget(contextRoot, slug);
  if (!manifest) throw new AutomationError(`No such automation: ${slug}`);
  patchManifestFrontmatter(manifest.path, { enabled });
  return readAutomationFile(manifest.path);
}

/**
 * Flip the `shared` frontmatter flag. Frontmatter ONLY — deliberately never
 * touches `.gitignore`. Publishing a slug means both the flag AND its
 * negation lines must be in place (see `sharedSlugNegations`); coordinating
 * both is `sharing.ts`'s `shareAutomation`/`unshareAutomation`. Called directly
 * only when a caller genuinely wants the flag alone, e.g. a drift repair that
 * found the flag already correct.
 */
export function setAutomationShared(contextRoot: string, slug: string, shared: boolean): AutomationManifest {
  const manifest = automationFileTarget(contextRoot, slug);
  if (!manifest) throw new AutomationError(`No such automation: ${slug}`);
  assertOwned(manifest, manifest.title || slug);
  patchManifestFrontmatter(manifest.path, { shared });
  return readAutomationFile(manifest.path);
}

/**
 * Delete the automation FILE and its machine-local cache/lock/sidecar. Never
 * touches the approval registry (`~/.dreamcontext/automations.json`) — that
 * is `registry.ts`'s file, a separate concern the CLI's `remove` verb
 * coordinates across both stores. A split automation's photo is its agent's,
 * so only an unsplit manifest takes its photo with it.
 */
export function removeAutomation(contextRoot: string, slug: string, opts?: { purgeOutput?: boolean }): void {
  const manifest = automationFileTarget(contextRoot, slug);
  if (!manifest) throw new AutomationError(`No such automation: ${slug}`);
  assertOwned(manifest, manifest.title || slug);
  const isLegacy = readManifestParts(manifest.path).kind === 'legacy';

  if (opts?.purgeOutput) {
    const { dir } = outputDirFor(contextRoot, manifest);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // nothing to purge
    }
  }

  // Resolved through the same gate every reader uses, so a manifest carrying
  // an escaping `photo` string deletes NOTHING rather than reaching outside
  // the photos directory on its way out.
  const photo = isLegacy ? resolveAutomationPhoto(contextRoot, manifest.photo) : null;

  assertRegularFile(manifest.path);
  unlinkSync(manifest.path);
  for (const p of [
    automationCachePath(contextRoot, slug),
    lockPathFor(contextRoot, slug),
    sidecarPathFor(contextRoot, slug),
    ...slotFiles(contextRoot, slug).locks.map((slot) => slotLockPath(contextRoot, slug, slot)),
    ...slotFiles(contextRoot, slug).sidecars.map((slot) => sidecarPathFor(contextRoot, slug, slot)),
    ...(photo ? [photo] : []),
  ]) {
    try {
      unlinkSync(p);
    } catch {
      // never existed
    }
  }
}

// ─── Sharing state (defence in depth — see types.ts's sharing predicates) ───

/**
 * What actually happens to ONE automation's manifest on the next commit.
 * `private`/`shared` are the settled states; the other three are drift a
 * caller (`list`/`show`/`install --check`) must surface loudly:
 *   - `drifted-flag-only`  — flag true, negation absent/ineffective. FAILS
 *     SAFE: content stays local; the user is merely wrong about publishing.
 *   - `drifted-ignore-only` — flag false, but an effective negation is
 *     present. Does NOT fail safe: content actually leaves while the user
 *     believes it is private.
 *   - `tracked-despite-private` — the manifest is already in git's index
 *     despite `shared: false`. `.gitignore` can never untrack a path git
 *     already has (git add -f, a merge/cherry-pick from a branch where it
 *     was tracked, or a hand-written manifest on a brain where
 *     `createAutomation` never ran) — this is the loudest, most urgent state
 *     and is checked FIRST for a private-flagged manifest, ahead of the
 *     ignore-effectiveness check, since an ineffective or absent negation is
 *     moot once the file is already committed.
 */
export type ShareState =
  | 'private'
  | 'shared'
  | 'drifted-flag-only'
  | 'drifted-ignore-only'
  | 'tracked-despite-private';

/**
 * Re-exported from `lib/git-tracked.ts`, which is now the single implementation — the
 * secret writer (`lib/env-secrets.ts`) has to ask git the same question before it writes
 * into a `.env`, and two copies of a "may I touch this file" check is exactly the pair
 * that drifts. Kept as a re-export so every existing importer (and its tests) is unmoved.
 */
export { defaultGitTrackedCheck, type GitTrackedCheck };

/**
 * The five-state detector `list`/`show`/`install --check` need to answer "is
 * this automation actually private/shared". Uses ONLY the pure, order-aware
 * predicates from types.ts (`sharedSlugNegations`, `negationIsEffective`)
 * plus an injectable `GitTrackedCheck` — TWO deliberate prohibitions:
 *
 *  - Does NOT import `sharing.ts`. That module lands in this SAME wave; a
 *    same-wave cross-import would be an unpinned contract between two
 *    parallel implementers, which is exactly what hoisting the ordering
 *    predicates into types.ts (wave 1) was meant to avoid.
 *  - Does NOT use `gitignoreCovers` from `../gitignore.js`. It is a naive
 *    set-membership scan with no ordering logic — using it here would
 *    reproduce the silent failure `negationIsEffective` exists to catch: a
 *    negation placed ABOVE its wildcard is dropped by git with no error, so
 *    "the line is present in the text" is not the same question as "does
 *    this actually publish".
 *
 * Scope note: the git-tracked check covers the MANIFEST path only, not its
 * cache record or output directory. Every residual path that produces
 * `tracked-despite-private` (`git add -f`, a merge/cherry-pick, a hand-
 * written manifest that never went through `createAutomation`) is about the
 * manifest specifically, and `sharing.ts` is the module responsible for
 * keeping the manifest/cache/output negations in lockstep once a slug is
 * actually shared — this detector answers "is it private/shared", not "audit
 * every synced path", which would be a materially larger surface than any
 * caller of this function has asked for.
 */
export function shareStateFor(
  contextRoot: string,
  m: AutomationManifest,
  opts?: { gitTracked?: GitTrackedCheck },
): ShareState {
  const gitTracked = opts?.gitTracked ?? defaultGitTrackedCheck;
  const gitignorePath = join(contextRoot, '.gitignore');
  const gitignoreText = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf-8') : '';

  const negations = sharedSlugNegations(m.slug);
  const allNegationsEffective = negations.every((n) =>
    negationIsEffective(gitignoreText, n, AUTOMATIONS_GITIGNORE_ENTRIES),
  );

  if (!m.shared) {
    const relManifestPath = `automations/${m.slug}.md`;
    const isTracked = gitTracked(contextRoot, [relManifestPath]).includes(relManifestPath);
    if (isTracked) return 'tracked-despite-private';
    return allNegationsEffective ? 'drifted-ignore-only' : 'private';
  }
  return allNegationsEffective ? 'shared' : 'drifted-flag-only';
}
