import { isRunKey } from '../agents/run-key.js';
import { promises as fsp } from 'node:fs';
import { isConditionData } from '../automations/condition.js';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import {
  AGENDA_REF, isMemberCardRef, MAIN_MEMBER_CARD_REF, MAX_PAD, PAD_AUTO_WHY, PAD_ID_RE, PAD_SECTIONS, PAD_STAGES, cleanPadText, MAX_OWNER_MARKS_BYTES, OWNER_MARK_KEY_RE, OWNER_MARK_KINDS, type OwnerMark, CHILD_ROWS, CONTAINER_ID_RE, CONTAINER_KINDS, CONTAINER_PLACES, CONTAINER_SHAPES, MAX_BRIEF, MAX_WAIT_KEY, MAX_CONTAINERS, MAX_DISMISSED, MAX_ENDED_CHILDREN,
  MAX_OWNER_BATCHES, MAX_MAIN_BATCHES, MAX_COUNT_BATCHES, MAX_OWNER_TEXT, MAX_REQUEST_TEXT, MAX_THREAD_JOB_TEXT, MAX_REQUEST_RESULT, THREAD_HANDOFF_RE, MEMBER_SUPER_PREFIX, TEAM_JOB_CONCLUSIONS, TEAM_SAID_NOTES, type TeamJobConclusion, type TeamSaidNote, parseWorkOrigin, MAX_POOL, MAX_POOL_BYTES, MAX_POOL_PROMPT, MAX_QUEUE, MAX_REF, MAX_TEAM_JOBS, MAX_TITLE,
  CONTAINER_SIZES, STOP_WHYS, type SuperStopped, MAX_START_ERROR, MSG_REF_RE, POOL_ID_RE, QUEUE_ID_RE, QUEUE_KINDS, QUEUE_STATES, STUCK_REASONS, TASK_SLUG_RE, TEAM_JOB_ID_RE, VIEW_MODES, askLine, cleanAskOptions, cleanAskSpec, defaultShape, isMediaKind, MAX_HELD,
  MAX_OWED_CLOSED, MAX_OWED_MSG_GIST, MAX_OWED_OPEN, MAX_OWED_SAID, MAX_OWED_SAID_HEAD, MAX_SENT, MEMBER_ITEM_OF, OWED_ID_RE, MAX_ROOM_SETTLED, ROOM_REF_KEEP_MS, SENT_RE, type SuperOwed, type SuperRoomRef,
  MAX_REFUSAL_INPUT, MAX_REFUSAL_REASON, REFUSAL_SOURCES, REFUSAL_WORD_RE, ROUTINE_FACT_RE, MAX_PROGRESS_JOBS, type ProgressJob, GRANT_SIZES, type GrantOffer, type GrantSize, type RefusalFact,
  OWNER_DELIVERY_STATES, cleanOwnerCardHandle, cleanOwnerResultFact,
  ASK_SHOW_VIAS, ASPECT_MAX, ASPECT_MIN, MAX_ASK_PICTURES, MAX_FORMER_CHILDREN, MAX_ASK_READS, SESSION_ID_RE, SUPER_BRANCH_RE, SUPER_SLUG_RE, SUPER_NOTES, validBase, SUPER_STATE_VERSION, emptySuperState, normalizeGroups, resolvePresent, settlePresentQueue, trimTeamJobs, viewWithout,
  type AskShow, type ReturnsAsked, type SuperId, type SuperChild, type SuperContainer, type SuperPadItem, type SuperDismissed, type SuperNote, type SuperPoolItem, type SuperQueueItem, type SuperState, type SuperTeamJob, type SuperView, type SuperHeldEvent,
  JOB_RISKS, type JobContext, type JobRisk, LATER_KEY_RE, LATER_MAX_MS, LATER_MAX_ENTRIES, type SuperLaterEntry,
} from './types.js';
import { JOB_EFFORTS, parseJob, promptHash } from './jobs.js';
import { isWhereTarget, parseWhere } from './where.js';
import { cleanMigrationIds } from './migration-ids.js';
// The one canonical post-ref shape (Threads C2), from the store-free leaf: importing it through
// threads/ref.ts would load the posts, agent and task stores with this file (see ref-shape.ts).
import { splitRef } from '../threads/ref-shape.js';
import { sanitizeModel } from '../claude-args.js';
import { isOpenRouterId } from '../model-id.js';
import { capAskShows } from './ask-show.js';
import { OWNER_WAIT_KINDS, type OwnerWaitKind } from './owner-wait.js';
import { parseMcpNames } from './lean-mcp.js';
import { MAX_OUTWARD, cardCovers, sanitizeOutward } from './outward.js';
import type { AskStep } from './step-card.js';
import { isSafeAutomationSlug } from '../agents/slot.js';
import { renameWithRetry } from '../fs-retry.js';
import { readFileCached } from '../live-data/file-cache.js';
import { asOwnerLanguage } from './owner-language.js';
import { bindingVerdict, currentBinding, noteOwnWrite } from './record-binding.js';
import { archiveDoneLines } from './pad-archive.js';
import { cleanPadRefs } from './pad.js';
import { JOB_KEY_RE } from './start-claim.js';
import { OWNER_TEXT_MAX_CHARS } from '../automations/types.js';
import { boardCardFields } from '../whiteboards/design-shown.js';

/**
 * The Super Agent's state file — `state/.super-agent.json`, one per vault (plan-r7 D2).
 *
 * The server is the ONLY writer. Reads are async; writes are atomic (a temp file in the same
 * directory, then a rename) and serialized per vault by an in-process lock, so the pump, the
 * agent's verbs and the owner's routes never interleave a read-modify-write. The file is
 * LOCAL-ONLY (both lists in `git-sync/brain-repo.ts`): it holds this machine's live session ids.
 *
 * It is also hand-editable by anyone with a shell, so every read goes through
 * {@link sanitizeSuperState}: a symlinked file (or state directory) is refused outright, and a
 * field that would widen what the super agent's token can reach — a worktree outside
 * `~/.claude-worktrees/`, a branch outside `super/*`, a child that is the super session itself
 * or another mode's chat — is dropped before anything acts on it.
 *
 * The children set the window-token checks (D4b) and the notch filtering (D16) read is kept IN
 * MEMORY beside the file ({@link superIndex}), refreshed on every read and write here, and
 * primed at server boot before the first registry event.
 */

export const SUPER_STATE_REL = join('state', '.super-agent.json');
/** The read cap; a write that would exceed it is refused before the rename (plan r4 D9), so no
 *  write can ever leave a record the next read refuses. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class SuperStoreRefused extends Error {
  constructor(public readonly reason: 'symlink' | 'outside' | 'too_large' | 'borrowed_home', message: string) {
    super(message);
    this.name = 'SuperStoreRefused';
  }
}

export interface SanitizeOpts {
  /** The home whose `.claude-worktrees/` a child's worktree must live under. Tests inject one. */
  home?: string;
  /** A session the registry knows as a `super`/`assistant` chat or an Assistant delegation:
   *  never a child (D2, D17). Absent = no registry view (boot before any chat registers). */
  isExcludedChat?: (sessionId: string) => boolean;
  /** Real paths of the worktrees `git worktree list --porcelain` reports for the vault's linked
   *  repos. When given, a child's worktree outside it is dropped (D2). Absent = not checked
   *  here; the caller checks before running git in it. */
  listedWorktrees?: ReadonlySet<string>;
  /** The clock a dismissal expires against. Tests inject one. */
  now?: number;
}

/** Ids the session-id pattern allows but no record may key by: they name Object.prototype's
 *  own slots (`state.children` and `state.notes` are plain objects). */
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
export function isReservedId(id: string): boolean {
  return RESERVED_IDS.has(id);
}
const okSessionId = (id: string): boolean => SESSION_ID_RE.test(id) && !RESERVED_IDS.has(id);

export function superStatePath(contextRoot: string): string {
  return join(contextRoot, SUPER_STATE_REL);
}

// ─── Which super (plan-r10 1: one Super per AI Team member beside the project's own) ─────────

/** Where every member Super's files live: `state/.super/members/` (local-only, brain-repo.ts). */
export const MEMBER_SUPER_DIR = join('state', '.super', 'members');

/**
 * A super id from the wire: absent or '' = `main`; `m:<slug>` with the agent slug charset
 * (`isSafeAutomationSlug`, at most 100 characters: `..`, `/` and anything else refused) = that
 * member; anything else = null (the caller answers 400). Whether the member EXISTS is the caller's
 * check (no manifest: 404).
 */
export function parseSuperId(raw: unknown): SuperId | null {
  if (raw === undefined || raw === null || raw === '' || raw === 'main') return 'main';
  if (typeof raw !== 'string' || !raw.startsWith(MEMBER_SUPER_PREFIX)) return null;
  const slug = raw.slice(MEMBER_SUPER_PREFIX.length);
  return okMember(slug) ? `m:${slug}` : null;
}

/** The member slug of a member super id; null for `main`. */
export function memberOfSuperId(id: SuperId): string | null {
  return id === 'main' ? null : id.slice(MEMBER_SUPER_PREFIX.length);
}

/** A member's super id (the slug unchecked: the caller passes a known member). */
export function superIdOfMember(slug: string): SuperId {
  return `m:${slug}`;
}

/** The record of `id`: main's is today's `state/.super-agent.json`, unchanged on disk. */
export function superRecordPath(contextRoot: string, id: SuperId = 'main'): string {
  const member = memberOfSuperId(id);
  return member === null ? superStatePath(contextRoot) : join(contextRoot, MEMBER_SUPER_DIR, `${member}.json`);
}

/** `id`'s read marks: main's `state/.super/read-marks.json`, a member's beside its record. */
export function superReadMarksPath(contextRoot: string, id: SuperId = 'main'): string {
  const member = memberOfSuperId(id);
  return member === null ? join(contextRoot, 'state', '.super', 'read-marks.json') : join(contextRoot, MEMBER_SUPER_DIR, `${member}.read-marks.json`);
}

/** Where `id`'s finished agenda lines are kept, one file per day (pad-archive.ts): main's
 *  `state/.super/agenda-days/`, a member's beside its record (`members/<slug>.agenda-days/`), so
 *  no member slug, `main` included, shares main's folder. Machine-local like the record. */
export function superAgendaDaysDir(contextRoot: string, id: SuperId = 'main'): string {
  const member = memberOfSuperId(id);
  return member === null ? join(contextRoot, 'state', '.super', 'agenda-days') : join(contextRoot, MEMBER_SUPER_DIR, `${member}.agenda-days`);
}

/** `id`'s handoff file: main's `state/.super/handoff.md`, a member's beside its record. */
export function superHandoffPath(contextRoot: string, id: SuperId = 'main'): string {
  const member = memberOfSuperId(id);
  return member === null ? join(contextRoot, 'state', '.super', 'handoff.md') : join(contextRoot, MEMBER_SUPER_DIR, `${member}.handoff.md`);
}

/**
 * The key every in-memory map of one super is kept under (locks, index, the inbox's maps): main's
 * is the resolved context root itself (so every map keyed by root before Wave 2 still names main),
 * a member's the root, a NUL (never in a path) and its id. Decoded by {@link parseSuperKey}.
 */
export function superKey(contextRoot: string, id: SuperId = 'main'): string {
  const root = resolve(contextRoot);
  return id === 'main' ? root : `${root}\u0000${id}`;
}

/**
 * A root or a super key, with the super it names: a key's own id wins over `id` (the inbox passes
 * a super's key everywhere a root went before Wave 2, so one call shape serves every super).
 */
export function splitSuperRoot(rootOrKey: string, id: SuperId = 'main'): { root: string; superId: SuperId } {
  return rootOrKey.includes('\u0000') ? parseSuperKey(rootOrKey) : { root: rootOrKey, superId: id };
}

/** A super key back to its root and id; a plain root is main's. */
export function parseSuperKey(key: string): { root: string; superId: SuperId } {
  const at = key.indexOf('\u0000');
  if (at < 0) return { root: key, superId: 'main' };
  const id = parseSuperId(key.slice(at + 1));
  return { root: key.slice(0, at), superId: id ?? 'main' };
}

/** The directory every child worktree lives under. */
export function superWorktreeRoot(home: string = homedir()): string {
  return join(home, '.claude-worktrees');
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const cap = (v: unknown, n: number): string | undefined => (typeof v === 'string' ? v.slice(0, n) : undefined);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const nonNegative = (v: unknown): number | undefined => { const n = finite(v); return n !== undefined && n >= 0 ? n : undefined; };
// eslint-disable-next-line no-control-regex
const stripControls = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ');

/** A child worktree path that may stand in the record: absolute, normalized, strictly under
 *  `~/.claude-worktrees/`, and (when the listing is known) one git really lists. */
export function acceptableWorktree(path: unknown, opts: SanitizeOpts = {}): path is string {
  if (typeof path !== 'string' || !path || path.length > 1024 || !isAbsolute(path)) return false;
  if (path.includes('\u0000') || normalize(path) !== path) return false;
  const root = superWorktreeRoot(opts.home);
  const abs = resolve(path);
  if (!abs.startsWith(root + sep) || abs.slice(root.length + 1).includes(sep)) return false;
  if (opts.listedWorktrees && !opts.listedWorktrees.has(abs)) return false;
  return true;
}

const unit = (v: unknown): number | undefined => {
  const n = finite(v);
  return n === undefined ? undefined : Math.min(1, Math.max(0, n));
};

/**
 * The cards (plan-r8 F1). A shape or place that is not in its list falls back to the kind's
 * default shape and `float`, so a record written before the floating-card surface (sizes,
 * regions, a focus flag) reads back as floating cards. A drop position needs two finite
 * numbers, clamped into [0, 1]; anything else is no position (placed automatically).
 */
function sanitizeContainers(raw: unknown, children: Readonly<Record<string, SuperChild>>, teamIds: ReadonlySet<string>): SuperContainer[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperContainer[] = [];
  const ids = new Set<string>();
  for (const c of raw) {
    if (out.length >= MAX_CONTAINERS) break;
    if (!isRecord(c)) continue;
    if (typeof c.id !== 'string' || !CONTAINER_ID_RE.test(c.id) || ids.has(c.id)) continue;
    if (!oneOf(CONTAINER_KINDS, c.kind)) continue;
    if (typeof c.ref !== 'string' || !c.ref || c.ref.length > MAX_REF || /[\u0000-\u001f\u007f]/.test(c.ref)) continue;
    // A live browser card shows a recorded child's frames: any other ref names nothing.
    if (c.kind === 'browser' && !(okSessionId(c.ref) && Object.prototype.hasOwnProperty.call(children, c.ref))) continue;
    // A team card shows one of the super's AI Team jobs, by its id.
    if (c.kind === 'team' && !(TEAM_JOB_ID_RE.test(c.ref) && teamIds.has(c.ref))) continue;
    // The agenda is one card with one ref.
    if (c.kind === 'agenda' && c.ref !== AGENDA_REF) continue;
    // A member card is one of three sub-types (plan r4 K1); only a member's record keeps one (ownedBy).
    if (c.kind === 'member' && !isMemberCardRef(c.ref)) continue;
    const title = cap(c.title, MAX_TITLE);
    const pos = isRecord(c.pos) ? { x: unit(c.pos.x), y: unit(c.pos.y) } : null;
    ids.add(c.id);
    out.push({
      id: c.id, kind: c.kind, ref: c.ref,
      shape: oneOf(CONTAINER_SHAPES, c.shape) ? c.shape : defaultShape(c.kind),
      // A size preset only when it is one (small is the absence of one). The owner's mark stands
      // with or without a size: he may have chosen small.
      ...(oneOf(CONTAINER_SIZES, c.size) && c.size !== 'small' ? { size: c.size } : {}),
      ...(c.sizeBy === 'owner' ? { sizeBy: 'owner' as const } : {}),
      ...(c.keptBy === 'owner' ? { keptBy: 'owner' as const } : {}),
      place: oneOf(CONTAINER_PLACES, c.place) ? c.place : 'float',
      ...(pos && pos.x !== undefined && pos.y !== undefined ? { pos: { x: pos.x, y: pos.y } } : {}),
      ...(title ? { title: stripControls(title) } : {}),
      ...(c.by === 'auto' ? { by: 'auto' as const } : {}),
      ...(c.by === 'auto' && typeof c.of === 'string' && Object.prototype.hasOwnProperty.call(children, c.of) ? { of: c.of } : {}),
      ...(c.kind === 'agenda' && c.min === true ? { min: true as const } : {}),
      ...(c.kind === 'chat' && typeof c.heldAt === 'number' && Number.isFinite(c.heldAt) && c.heldAt > 0 ? { heldAt: Math.min(c.heldAt, Date.now()) } : {}),
      // Media shown for a child's job: only a media card, only a child the record holds.
      ...(isMediaKind(c.kind) && typeof c.forChild === 'string' && Object.prototype.hasOwnProperty.call(children, c.forChild) && (finite(c.forAt) ?? -1) >= 0
        ? { forChild: c.forChild, forAt: finite(c.forAt) as number } : {}),
      // A picture's shape (server-read): finite and in range, else dropped (drawn as today).
      ...(c.kind === 'image' && typeof c.aspect === 'number' && Number.isFinite(c.aspect) && c.aspect >= ASPECT_MIN && c.aspect <= ASPECT_MAX
        ? { aspect: Math.round(c.aspect * 1000) / 1000 } : {}),
      // A design's screens or a board's place: dropped when malformed, the card stays.
      ...(c.kind === 'whiteboard' ? boardCardFields(c) : {}),
    });
  }
  return out;
}

/** The owner's "no" to automatic cards (G5): at most MAX_DISMISSED, an expired one dropped. */
function sanitizeDismissed(raw: unknown, now: number): SuperDismissed[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperDismissed[] = [];
  for (const d of raw) {
    if (!isRecord(d) || !oneOf(CONTAINER_KINDS, d.kind)) continue;
    if (typeof d.ref !== 'string' || !d.ref || d.ref.length > MAX_REF || /[\u0000-\u001f\u007f]/.test(d.ref)) continue;
    const until = finite(d.until);
    if (until === undefined || until <= now) continue;
    out.push({ kind: d.kind, ref: d.ref, until });
  }
  return out.slice(-MAX_DISMISSED);
}

/**
 * The stage's arrangement (plan-r8 F1): it may only name cards the record holds. A half page
 * naming a closed card, or a presentation left with none, is the floating stage again.
 */
export function sanitizeView(raw: unknown, containers: readonly SuperContainer[]): SuperView {
  if (!isRecord(raw) || !oneOf(VIEW_MODES, raw.mode)) return { mode: 'float' };
  const ids = new Set(containers.map((c) => c.id));
  if (raw.mode === 'half') {
    if (typeof raw.card !== 'string' || !ids.has(raw.card)) return { mode: 'float' };
    if (raw.auto === true) return { mode: 'half', card: raw.card, auto: true };
    if (raw.by !== 'owner') return { mode: 'half', card: raw.card };
    return { mode: 'half', card: raw.card, by: 'owner', ...(typeof raw.ownerAt === 'number' && Number.isFinite(raw.ownerAt) ? { ownerAt: raw.ownerAt } : {}) };
  }
  // A presentation always carries its resolved layout, and so every path that removes a card
  // (close, end, Others, a hand-over) re-resolves it here (plan-r2 D4, R2-E1/E2).
  if (raw.mode === 'present') return resolvePresent(raw, containers) ?? { mode: 'float' };
  return { mode: 'float' };
}

/** Picture questions' cards (ask-show.ts): known item ids, cards the record holds, a few. */
function sanitizeAskShows(raw: unknown, containers: readonly SuperContainer[]): AskShow[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set(containers.map((c) => c.id));
  const cardsOf = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((id): id is string => typeof id === 'string' && ids.has(id)))].slice(0, MAX_ASK_PICTURES) : []);
  const out: AskShow[] = [];
  for (const e of raw) {
    if (!isRecord(e) || typeof e.item !== 'string' || !QUEUE_ID_RE.test(e.item) || !oneOf(ASK_SHOW_VIAS, e.via)) continue;
    if (out.some((x) => x.item === e.item)) continue;
    out.push({
      item: e.item, cards: cardsOf(e.cards), opened: cardsOf(e.opened), via: e.via,
      ...(e.presented === true ? { presented: true as const } : {}),
      ...(e.skipped === 'owner_layout' ? { skipped: 'owner_layout' as const } : {}),
    });
  }
  return capAskShows(out);
}

function sanitizeChildren(raw: unknown, session: string | null, opts: SanitizeOpts, trimmed?: string[]): Record<string, SuperChild> {
  const out: Record<string, SuperChild> = {};
  if (!isRecord(raw)) return out;
  for (const [key, c] of Object.entries(raw)) {
    if (!okSessionId(key) || !isRecord(c) || c.sessionId !== key) continue;
    // The super never adopts itself, and no other mode's chat becomes a child (D2, D17).
    if (key === session || opts.isExcludedChat?.(key)) continue;
    const startedAt = finite(c.startedAt);
    if (startedAt === undefined) continue;
    const child: SuperChild = {
      sessionId: key,
      brief: stripControls(cap(c.brief, MAX_BRIEF) ?? ''),
      adopted: c.adopted === true,
      startedAt,
    };
    const endedAt = finite(c.endedAt);
    if (endedAt !== undefined) child.endedAt = endedAt;
    if (typeof c.succeededBy === 'string' && okSessionId(c.succeededBy) && c.succeededBy !== key) child.succeededBy = c.succeededBy;
    if (c.mode === 'basic' || c.mode === 'plan' || c.mode === 'develop') child.mode = c.mode;
    if (typeof c.model === 'string' && (/^[A-Za-z0-9._[\]-]{1,60}$/.test(c.model) || isOpenRouterId(c.model))) child.model = c.model;
    if (typeof c.effort === 'string' && /^(low|medium|high|xhigh|max)$/.test(c.effort)) child.effort = c.effort;
    if (c.lowered === true) child.lowered = true;
    // The tool it runs on: kept, or every write turned a Codex or Antigravity child into Claude
    // (`super state`, its card and `super resume` all read it from here).
    if (c.tool === 'codex' || c.tool === 'antigravity') child.tool = c.tool;
    if (c.mcp !== undefined) { const m = parseMcpNames(c.mcp); if (!('error' in m) && m.names.length) child.mcp = m.names; }
    // The child's identity (K9): each field kept by its own check or dropped alone. The branch
    // stands without a worktree (a dal-yalnız child is merged and resumed through it); a worktree
    // only beside a valid branch, so a hostile or unlisted path drops only the path.
    if (typeof c.branch === 'string' && SUPER_BRANCH_RE.test(c.branch)) {
      child.branch = c.branch;
      if (acceptableWorktree(c.worktree, opts)) child.worktree = c.worktree;
    }
    if (typeof c.repo === 'string' && REPO_NAME_RE.test(c.repo)) child.repo = c.repo;
    if (typeof c.lastBranch === 'string' && SUPER_BRANCH_RE.test(c.lastBranch)) child.lastBranch = c.lastBranch;
    if (validBase(c.movedTo)) child.movedTo = c.movedTo;
    // The job list's row (plan r4): every field to its own list or pattern, or dropped.
    if (oneOf(CHILD_ROWS, c.row)) child.row = c.row;
    const rowAt = finite(c.rowAt);
    if (rowAt !== undefined) child.rowAt = rowAt;
    if (c.settling === true) child.settling = true;
    // Only a child that may still run is resuming (an ended one never comes back by itself).
    const resuming = finite(c.resuming);
    if (resuming !== undefined && resuming >= 0 && endedAt === undefined) child.resuming = resuming;
    const nudged = finite(c.reviewNudgedAt);
    if (nudged !== undefined && nudged >= 0) child.reviewNudgedAt = nudged;
    if (nudged !== undefined && c.reviewNudgeFailed === true) child.reviewNudgeFailed = true;
    const turnRead = finite(c.turnReadAt);
    if (turnRead !== undefined && turnRead >= 0) child.turnReadAt = turnRead;
    const waitEnd = finite(c.waitTurnEnd);
    if (waitEnd !== undefined && waitEnd >= 0) child.waitTurnEnd = waitEnd;
    const waitSince = finite(c.waitSince);
    if (waitSince !== undefined && waitSince >= 0) child.waitSince = waitSince;
    const toldEnd = finite(c.toldEnd);
    if (toldEnd !== undefined && toldEnd >= 0 && child.row === 'working') child.toldEnd = toldEnd;
    if (typeof c.task === 'string' && TASK_SLUG_RE.test(c.task)) child.task = c.task;
    if (child.row === 'stuck' && oneOf(STUCK_REASONS, c.stuckReason)) child.stuckReason = c.stuckReason;
    if (child.row === 'stuck' && typeof c.startError === 'string') child.startError = c.startError.slice(0, MAX_START_ERROR);
    if (c.awaited === true) child.awaited = true;
    if (c.sleep === true) child.sleep = true;
    if (typeof c.jobKey === 'string' && JOB_KEY_RE.test(c.jobKey)) child.jobKey = c.jobKey;
    if (c.firstRead === true) child.firstRead = true;
    if (typeof c.firstReadAnnounced === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(c.firstReadAnnounced)) child.firstReadAnnounced = c.firstReadAnnounced;
    if (typeof c.origin === 'string' && MSG_REF_RE.test(c.origin)) child.origin = c.origin;
    const wo = parseWorkOrigin(c.workOrigin);
    if (wo) child.workOrigin = wo;
    // Main's promise of this child's result to a member (uye-bekleme-haber): whole or dropped.
    const rt = c.reportTo;
    if (isRecord(rt) && typeof rt.member === 'string' && okMember(rt.member)
      && typeof rt.request === 'string' && QUEUE_ID_RE.test(rt.request) && typeof rt.team === 'string' && TEAM_JOB_ID_RE.test(rt.team)
      && finite(rt.at) !== undefined && (rt.at as number) >= 0) {
      child.reportTo = { member: rt.member, request: rt.request, team: rt.team, at: rt.at as number };
    }
    const outward = sanitizeOutward(c.outward);
    if (outward) child.outward = outward;
    if (c.others === true) child.others = true;
    const cctx = sanitizeJobContext(c.context);
    if (cctx) child.context = cctx;
    if (Array.isArray(c.delegatedBy)) {
      const keys = [...new Set(c.delegatedBy.filter((k: unknown): k is string => typeof k === 'string' && k !== '' && k.length <= 200))].slice(0, 8);
      if (keys.length) child.delegatedBy = keys;
    }
    // The agenda's two stamps (epoch ms): a non-finite or negative value is dropped.
    const sentAt = finite(c.sentAt);
    if (sentAt !== undefined && sentAt >= 0) child.sentAt = sentAt;
    const succeededAt = finite(c.succeededAt);
    if (child.succeededBy && succeededAt !== undefined && succeededAt >= 0) child.succeededAt = succeededAt;
    for (const k of ['finishedAt', 'seenAt', 'seenMarkedAt'] as const) {
      const v = finite(c[k]);
      // A "seen" from the future would hide every later finish: never past now (as the route clamps).
      if (v !== undefined && v >= 0) child[k] = k === 'finishedAt' ? v : Math.min(v, Date.now());
    }
    if (child.seenAt === undefined) delete child.seenMarkedAt;
    // The progress clock's stamps (super-sessiz-kalmaz C2), field by field: malformed is dropped.
    for (const k of ['workingSince', 'toldAt', 'progressAt'] as const) {
      const v = finite(c[k]);
      if (v !== undefined && v >= 0) child[k] = v;
    }
    // Where the owner wants its result, and the step debt it carries out (K1, K2).
    if (isWhereTarget(c.target)) child.target = c.target;
    if (typeof c.step === 'string' && OWED_ID_RE.test(c.step)) child.step = c.step;
    if (isRecord(c.outcome) && typeof c.outcome.item === 'string' && c.outcome.item && finite(c.outcome.doneAt) !== undefined && (isWhereTarget(c.outcome.at) || c.outcome.at === 'unknown')) {
      const told = finite(c.outcome.told);
      child.outcome = { item: c.outcome.item.slice(0, 200), doneAt: finite(c.outcome.doneAt)!, at: c.outcome.at, ...(c.outcome.unchecked === true ? { unchecked: true as const } : {}), ...(told !== undefined && told >= 0 ? { told } : {}) };
    }
    const sent = cleanSent(c.sent);
    if (sent.length) child.sent = sent;
    // A migration child (`delegate --migration`) keeps its marker: one such child per project.
    const migration = cleanMigrationIds(c.migration);
    if (migration.length) child.migration = migration;
    out[key] = child;
  }
  // Ended children are history: only the newest MAX_ENDED_CHILDREN stay in the record. One that
  // still holds its identity always stays (`super merge` and `super resume` reach it by child;
  // the janitor releases it once its branch is home, D17). No count cap on those: each is work
  // that has not come home.
  const ended = Object.values(out).filter((c) => c.endedAt !== undefined && !holdsIdentity(c)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  for (const c of ended.slice(MAX_ENDED_CHILDREN)) { trimmed?.push(c.sessionId); delete out[c.sessionId]; }
  return out;
}

/** The linked repo name shape (jobs.ts). */
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * K9: does this child stay in the record? The ONE predicate every keep/drop decision asks (the
 * sanitize trim, the Super hand-over's kept set): a child holding a worktree or a branch still
 * carries work the Super may merge or resume.
 */
export function holdsIdentity(c: Pick<SuperChild, 'worktree' | 'branch'>): boolean {
  return !!c.worktree || !!c.branch;
}

/**
 * A child the Super started whose job is not over: never ended, never reported done. Its process
 * may be down (a relaunch cut it, `resuming` brings it back), yet it is still the Super's child and
 * `super resume` reaches it; a hand-over never prunes it into `formerChildren` (field 2026-12-08:
 * a worktree-less plan child cut at a relaunch was pruned by the hand-over a second later).
 */
export function unfinishedOwnChild(c: Pick<SuperChild, 'adopted' | 'endedAt' | 'row' | 'resuming'>): boolean {
  // A record with no row at all (an old one) proves no job in flight; one being resumed does.
  return !c.adopted && c.endedAt === undefined && c.row !== 'done' && (c.row !== undefined || c.resuming !== undefined);
}

/**
 * K9: hand `from`'s work identity to `to` (a successor). Only when `to` has no branch of its own:
 * a successor with its own worktree keeps it. The branch, its repo, the branch the worktree was
 * last on, where it moved, and the worktree when there is one, travel together; a worktree-less
 * identity travels too.
 */
export function carryIdentity(from: SuperChild, to: SuperChild): void {
  if (to.branch || !from.branch) return;
  to.branch = from.branch;
  if (from.repo) to.repo = from.repo;
  if (from.lastBranch) to.lastBranch = from.lastBranch;
  if (from.movedTo) to.movedTo = from.movedTo;
  if (from.worktree && !to.worktree) to.worktree = from.worktree;
}

/** D16: the cut-return asks, one per topic; a bad entry drops alone. */
function sanitizeReturnsAsked(raw: unknown): Record<string, ReturnsAsked> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, ReturnsAsked> = {};
  for (const [topic, e] of Object.entries(raw)) {
    if (!SUPER_SLUG_RE.test(topic) || !isRecord(e)) continue;
    if (typeof e.key !== 'string' || !/^[0-9a-f]{64}$/.test(e.key)) continue;
    const at = finite(e.at);
    if (at === undefined || at < 0) continue;
    if (typeof e.askId !== 'string' || !QUEUE_ID_RE.test(e.askId)) continue;
    const entry: ReturnsAsked = { key: e.key, at, askId: e.askId };
    if (typeof e.answer === 'string') entry.answer = stripControls(e.answer.slice(0, 300));
    out[topic] = entry;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A member's "stopped on its job" item (K6, `st-<request>`) that no longer stands, closed on every
 * read (uye-yanlis-acik, 2026-11-26): its request closed or is gone, or the member was given a
 * NEWER job after it and handed that one back before the item rose. Such an item was raised from
 * a turn about the newer job (the stall check once read the oldest open request, whatever the
 * turn worked on), and its line is that answer's last sentence, never a stop. An item raised for
 * the job its own turn worked on (`ofTurn`) is a real stop: only its request's close settles it.
 * Mutates `queue`.
 */
export function settleHandedBackStalls(queue: SuperQueueItem[]): void {
  for (const q of queue) {
    if (q.kind !== 'owner' || q.wait?.kind !== 'stalled' || q.state === 'done') continue;
    const reqId = q.wait.id.slice(3);
    const req = queue.find((r) => r.kind === 'request' && r.id === reqId);
    const answeredLater = !!req && !q.ofTurn && queue.some((r) => r.kind === 'request' && r.state === 'done' && r.id !== reqId
      && r.createdAt > req.createdAt && r.createdAt <= q.createdAt);
    if (!req || req.state === 'done' || answeredLater) q.state = 'done';
  }
}

function sanitizeQueue(raw: unknown, session: string | null): SuperQueueItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperQueueItem[] = [];
  const ids = new Set<string>();
  for (const q of raw) {
    if (!isRecord(q)) continue;
    if (typeof q.id !== 'string' || !QUEUE_ID_RE.test(q.id) || ids.has(q.id)) continue;
    if (typeof q.sessionId !== 'string' || !okSessionId(q.sessionId)) continue;
    if (!oneOf(QUEUE_KINDS, q.kind) || !oneOf(QUEUE_STATES, q.state)) continue;
    const createdAt = finite(q.createdAt);
    if (createdAt === undefined) continue;
    // The super agent's own question (`super ask`) is always about the super session itself, and
    // answers no child request (plan r4 D7).
    const isAsk = q.kind === 'ask';
    if (isAsk && q.sessionId !== session) continue;
    const requestId = !isAsk && typeof q.requestId === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(q.requestId) ? q.requestId : undefined;
    // A permission is rendered only from the child's own tool name and input (D7): the super
    // agent's words never caption one (not even a Bypass child's it hands to the owner), so none
    // survive on a permission item.
    // An approval item exists only for its member; one naming none (or a hostile one) is dropped.
    // An automation item may name a member instead of an automation: the owner's decision on a
    // member's approval (Super's approval card), never both.
    // A `member` mirror (inbox.ts `syncMemberMirrors`) names its member, the member item it mirrors
    // (`answers`) and that item's kind (`of`); one missing any of them is dropped.
    const isMirror = q.kind === 'member';
    // A `routine` item (K7) names its routine and the fact on disk it stands for; its member only
    // when the routine has one. One missing either is dropped: nothing could close it.
    const isRoutine = q.kind === 'routine';
    const routine = isRoutine && typeof q.routine === 'string' && okMember(q.routine) ? q.routine : undefined;
    const fact = isRoutine && typeof q.fact === 'string' && ROUTINE_FACT_RE.test(q.fact) ? q.fact : undefined;
    if (isRoutine && (!routine || !fact)) continue;
    // A `member-note` (`super team tell`) names the member that wrote it and carries its text.
    const isNote = q.kind === 'member-note';
    // A `project-result` (`super project`'s job, back in the Global team chat) names its project
    // and request and carries its text; one missing any is dropped (nothing to say).
    const isProjectResult = q.kind === 'project-result';
    const project = isProjectResult && isRecord(q.project) && typeof q.project.name === 'string' && q.project.name.length > 0 && q.project.name.length <= MAX_TITLE
      && typeof q.project.request === 'string' && QUEUE_ID_RE.test(q.project.request)
      ? { name: stripControls(q.project.name), request: q.project.request, done: q.project.done === true }
      : undefined;
    if (isProjectResult && (!project || typeof q.text !== 'string' || !q.text.trim())) continue;
    const member = (q.kind === 'approval' || q.kind === 'automation' || isMirror || isRoutine || isNote) && typeof q.member === 'string' && okMember(q.member) ? q.member : undefined;
    if ((q.kind === 'approval' || isNote) && !member) continue;
    const mirrorOf = isMirror && oneOf(MEMBER_ITEM_OF, q.of) ? q.of : undefined;
    if (isMirror && (!member || !mirrorOf || typeof q.answers !== 'string' || !QUEUE_ID_RE.test(q.answers))) continue;
    // An automation item exists only for its automation (or member) and a decision the owner made.
    const automation = q.kind === 'automation' && !member && typeof q.automation === 'string' && okMember(q.automation) ? q.automation : undefined;
    const decision = q.kind === 'automation' && (q.decision === 'approved' || q.decision === 'rejected') ? q.decision : undefined;
    if (q.kind === 'automation' && ((!automation && !member) || !decision)) continue;
    // A migration event names the due task ids it was queued for; one naming none is dropped.
    const migration = q.kind === 'migration' ? cleanMigrationIds(q.migration) : [];
    if (q.kind === 'migration' && (!migration.length || q.sessionId !== session)) continue;
    // A scheduled job names its Super automation and the fire it answers for (super-rutin C3).
    const scheduled = q.kind === 'schedule' && typeof q.automation === 'string' && okMember(q.automation)
      && typeof q.fire === 'string' && Number.isFinite(Date.parse(q.fire))
      ? { automation: q.automation, fire: new Date(Date.parse(q.fire)).toISOString(), ...(isConditionData(q.conditionData) && q.conditionData ? { conditionData: q.conditionData } : {}), ...(Array.isArray(q.tidy) && q.tidy.length && q.tidy.every((l: unknown) => typeof l === 'string') ? { tidy: [...q.tidy] as string[] } : {}) }
      : undefined;
    if (q.kind === 'schedule' && !scheduled) continue;
    // An owner item exists only for its wait (which card of the child he must act on).
    // Its mirror keeps the wait too (refusal fact included): without it the bar cannot tell a
    // refused command, which it answers in place, from a sign-in card, which only opens the
    // member. An older mirror without one stays (it is drawn as Open).
    // A `parked` event (sahip-karti-yerinde K2) names the card its child still waits on.
    const wait = q.kind === 'owner' || q.kind === 'parked' || (isMirror && mirrorOf === 'owner') ? cleanOwnerWait(q.wait) : undefined;
    if (q.kind === 'owner' && !wait) continue;
    // A card wait's handle, its Remind mark and where its result is (K1, K6, K7): on the owner
    // item and its member mirror only, re-validated (the spec is parsed again with the chat's rules).
    const cardItem = q.kind === 'owner' || (isMirror && mirrorOf === 'owner');
    const card = cardItem ? cleanOwnerCardHandle(q.card) : undefined;
    const remindAt = cardItem && card ? finite(q.remindAt) : undefined;
    const delivery = cardItem && card && oneOf(OWNER_DELIVERY_STATES, q.delivery) ? q.delivery : undefined;
    // An `owner-result` event exists only for its fact (one per owner action).
    const ownerResult = q.kind === 'owner-result' ? cleanOwnerResultFact(q.ownerResult) : undefined;
    if (q.kind === 'owner-result' && !ownerResult) continue;
    // A permission's call, on the item and on its mirror (a surface shows it before any Allow).
    const call = q.kind === 'permission' || (isMirror && mirrorOf === 'permission') ? cleanItemCall(q.call) : undefined;
    const allowable = q.kind === 'permission' || (q.kind === 'owner' && wait?.kind === 'refusal')
      || (isMirror && (mirrorOf === 'permission' || (mirrorOf === 'owner' && wait?.kind === 'refusal')));
    const rawText = q.kind === 'permission' ? undefined : cap(q.ownerText, MAX_OWNER_TEXT);
    const ownerText = rawText && isAsk ? askLine(rawText) : rawText;
    // An ask's options are re-validated whole: one refused option drops them all (the bar then
    // offers Reply only), never a cut one.
    const options = isAsk ? cleanAskOptions(q.options) ?? [] : [];
    // Its AskUserQuestion-shaped spec, re-validated whole: a refused one is dropped (the card
    // then draws the question from its text and options). Kept only while the question is open:
    // nothing draws a closed one, and its previews (up to 32 KB) would ride every write and push.
    const askSpec = (isAsk || isMirror) && q.ask !== undefined && q.state !== 'done' ? cleanAskSpec(q.ask) : null;
    const batch = typeof q.batch === 'string' && QUEUE_ID_RE.test(q.batch) ? q.batch : undefined;
    // A team job's ending names its job; only an ending kind does.
    const team = (q.kind === 'done' || q.kind === 'stuck' || q.kind === 'question') && typeof q.team === 'string' && TEAM_JOB_ID_RE.test(q.team) ? q.team : undefined;
    // A request carries its job; a reply its answer and the ask it answers. Neither without its text.
    const isRequest = q.kind === 'request';
    const isReply = q.kind === 'reply';
    // A Threads hand-off (C5) names its post, hand-off and intent; one missing any is dropped
    // (nothing could answer or close it). Its text (the quoted post) may be empty.
    const isThreadJob = q.kind === 'thread-job';
    const thread = isThreadJob && isRecord(q.thread) && typeof q.thread.ref === 'string' && splitRef(q.thread.ref) !== null
      && typeof q.thread.handoff === 'string' && THREAD_HANDOFF_RE.test(q.thread.handoff)
      && (q.thread.intent === 'job' || q.thread.intent === 'fyi')
      ? { ref: q.thread.ref, handoff: q.thread.handoff, intent: q.thread.intent as 'job' | 'fyi' }
      : undefined;
    if (isThreadJob && !thread) continue;
    // A team event about a member Super's job (its result, a note, its question to main) carries text too.
    const teamText = !!team && (q.kind === 'done' || q.kind === 'question');
    // A `start-failed` event (plan delegate-hiz) names the Super's own session and says what happened.
    const isStartFailed = q.kind === 'start-failed';
    // A finished hand-off keeps no quote and only the start of his words: the whole thread would be
    // stored again with every message under it, past the record's size limit.
    const finished = isThreadJob && q.state === 'done';
    const text = finished ? undefined : isRequest || isReply || teamText || isNote || isThreadJob || isProjectResult || isStartFailed ? cap(q.text, isThreadJob ? MAX_THREAD_JOB_TEXT : MAX_REQUEST_TEXT) : undefined;
    if ((isRequest || isReply || isNote || isStartFailed) && !text) continue;
    if (isStartFailed && q.sessionId !== session) continue;
    const answers = (isReply || isMirror || (q.kind === 'question' && !!team)) && typeof q.answers === 'string' && QUEUE_ID_RE.test(q.answers) ? q.answers : undefined;
    const result = isRequest ? cap(q.result, MAX_REQUEST_RESULT) : undefined;
    const acceptedAt = isRequest || isThreadJob ? finite(q.acceptedAt) : undefined;
    const doneAt = (isRequest || isThreadJob) && q.state === 'done' ? finite(q.doneAt) : undefined;
    const workOrigin = parseWorkOrigin(q.workOrigin);
    const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, 9) : 0);
    // A result debt's stamp (owed.ts), and an `owed` item's debts; an `owed` item names at least one.
    const owedAt = finite(q.owedAt);
    const owedIds = q.kind === 'owed' && Array.isArray(q.owed)
      ? [...new Set(q.owed.filter((x): x is string => typeof x === 'string' && OWED_ID_RE.test(x)))].slice(0, MAX_OWED_OPEN)
      : [];
    if (q.kind === 'owed' && !owedIds.length) continue;
    // A `progress` item's jobs (super-sessiz-kalmaz C3): each a child or a team job with a
    // well-formed ref; an item left with none is dropped (nothing to say), never thrown.
    const progress = q.kind === 'progress' ? cleanProgressJobs(q.progress) : undefined;
    if (q.kind === 'progress' && (!progress || q.sessionId !== session)) continue;
    // An ask's report cards, while it is open (nothing points at them after his answer).
    const read = isAsk && q.state !== 'done' && Array.isArray(q.read)
      ? [...new Set(q.read.filter((r): r is string => typeof r === 'string' && CONTAINER_ID_RE.test(r)))].slice(0, MAX_ASK_READS)
      : [];
    // A refused command is never the owner's to answer (owner 2026-11-28, guvenlik-karti-yok): the
    // agent was told to rewrite it. One an older build left open (its owner item or its member
    // mirror) closes on every read, so no row, bar, notch or Telegram card is drawn from it.
    const staleRefusal = wait?.kind === 'refusal' && (q.kind === 'owner' || isMirror);
    ids.add(q.id);
    out.push({
      id: q.id, sessionId: q.sessionId, kind: q.kind, state: staleRefusal ? 'done' : q.state, createdAt,
      ...(member ? { member } : {}),
      ...(automation && decision ? { automation, decision } : {}),
      ...(scheduled ?? {}),
      ...(q.kind === 'automation' && member && decision ? { decision } : {}),
      ...(wait ? { wait } : {}),
      ...(requestId ? { requestId } : {}),
      ...(ownerText ? { ownerText } : {}),
      ...(q.kind === 'ended' && typeof q.brief === 'string' ? { brief: stripControls(cap(q.brief, MAX_BRIEF) ?? '') } : {}),
      // How many delivered turns ended with the item unsettled (wave 2, M1), and how many process
      // exits ended a turn that carried it (plan r4 D10).
      ...(count(q.attempts) ? { attempts: count(q.attempts) } : {}),
      ...(count(q.exits) ? { exits: count(q.exits) } : {}),
      ...(batch ? { batch } : {}),
      ...(team ? { team } : {}),
      ...(team && isRecord(q.posts) ? { posts: {
        ...(typeof q.posts.after === 'string' && ENTRY_ID_RE.test(q.posts.after) ? { after: q.posts.after } : {}),
        ...(typeof q.posts.upto === 'string' && ENTRY_ID_RE.test(q.posts.upto) ? { upto: q.posts.upto } : {}),
      } } : {}),
      ...(team && q.partial === true ? { partial: true as const } : {}),
      ...(team && q.kind === 'done' && q.partial !== true && isRunKey(q.rateRun) && q.rateRun.length <= 200 ? { rateRun: q.rateRun } : {}),
      ...(q.kind === 'done' && !team && q.reviewStale === true ? { reviewStale: true as const } : {}),
      ...(q.kind === 'done' && !team && q.reviewStale === true && q.reviewNudgeFailed === true ? { reviewNudgeFailed: true as const } : {}),
      ...(q.kind === 'question' && !team && q.direct === true ? { direct: true as const } : {}),
      ...(q.kind === 'question' && !team && q.superAsked === true ? { superAsked: true as const } : {}),
      ...(q.kind === 'question' && !team && q.superAsked === true && Number.isSafeInteger(q.superAskedAt) && (q.superAskedAt as number) > 0 ? { superAskedAt: q.superAskedAt as number } : {}),
      ...((isAsk || isMirror) && q.ownerTalk === true ? { ownerTalk: true as const } : {}),
      ...(q.kind === 'gone' && q.afterDone === true ? { afterDone: true as const } : {}),
      ...(q.kind === 'permission' && q.toSuper === true ? { toSuper: true as const } : {}),
      ...(options.length ? { options } : {}),
      ...(askSpec && askSpec.ok ? { ask: askSpec.spec } : {}),
      ...(isAsk ? cleanAskStep(q.step) : {}),
      ...(isRequest && sanitizeOutward(q.outward) ? { outward: sanitizeOutward(q.outward)! } : {}),
      ...(q.others === true ? { others: true as const } : {}),
      ...(isRequest && finite(q.outwardUsed) !== undefined ? { outwardUsed: q.outwardUsed as number } : {}),
      ...(read.length ? { read } : {}),
      ...(text ? { text } : {}),
      ...(isNote && q.ownerAsked === true ? { ownerAsked: true as const } : {}),
      ...(isNote && typeof q.forRequest === 'string' && QUEUE_ID_RE.test(q.forRequest) ? { forRequest: q.forRequest } : {}),
      ...(isNote && typeof q.origin === 'string' && MSG_REF_RE.test(q.origin) ? { origin: q.origin } : {}),
      ...(isRequest && typeof q.model === 'string' && sanitizeModel(q.model) ? { model: q.model } : {}),
      ...(isRequest && typeof q.effort === 'string' && (JOB_EFFORTS as readonly string[]).includes(q.effort) ? { effort: q.effort } : {}),
      ...(isRequest && q.light === true ? { light: true as const } : {}),
      ...(isRequest && q.global === true ? { global: true as const } : {}),
      ...(project ? { project } : {}),
      ...(isRequest || isThreadJob ? cleanRelayedOwner(finished ? shortOwner(q.owner) : q.owner) : {}),
      ...(thread ? { thread } : {}),
      ...(isRequest && typeof q.post === 'string' && splitRef(q.post) !== null ? { post: q.post } : {}),
      ...(result ? { result } : {}),
      ...(acceptedAt !== undefined && acceptedAt >= 0 ? { acceptedAt } : {}),
      ...(doneAt !== undefined && doneAt >= 0 ? { doneAt } : {}),
      ...((q.kind === 'recap' || q.kind === 'handover' || q.kind === 'fresh') && finite(q.awaySince) !== undefined && (q.awaySince as number) >= 0 ? { awaySince: q.awaySince as number } : {}),
      ...(q.kind === 'owner' && q.ofTurn === true && isRecord(q.wait) && q.wait.kind === 'stalled' ? { ofTurn: true as const } : {}),
      ...(answers ? { answers } : {}),
      ...(isReply && q.cancels === true ? { cancels: true as const } : {}),
      ...(isReply && (q.promise === 'after' || q.promise === 'result' || q.promise === 'partial') ? { promise: q.promise } : {}),
      ...(isRequest && q.state !== 'done' && finite(q.awaitsMain) !== undefined && (q.awaitsMain as number) >= 0 ? { awaitsMain: q.awaitsMain as number } : {}),
      ...(workOrigin ? { workOrigin } : {}),
      ...(q.wakeTold === true && (isRequest || isReply || isThreadJob || !!team) ? { wakeTold: true as const } : {}),
      ...(owedAt !== undefined && owedAt >= 0 ? { owedAt } : {}),
      ...(q.kind === 'gone' && q.cut === true ? { cut: true as const } : {}),
      ...(q.kind === 'gone' || q.kind === 'parked' ? cleanStopped(q.stopped) : {}),
      ...(owedIds.length ? { owed: owedIds } : {}),
      ...(mirrorOf ? { of: mirrorOf } : {}),
      // An own item (K1) is a question, a permission or an owner wait of the record's own session.
      ...(q.own === true && q.sessionId === session && (q.kind === 'question' || q.kind === 'permission' || q.kind === 'owner') ? { own: true as const } : {}),
      ...(routine && fact ? { routine, fact } : {}),
      ...(isRoutine && q.shown === true ? { shown: true as const } : {}),
      // A grant offer, and the mark that one was already given, ride only what can be allowed: a
      // permission, a refusal, or their mirror (a mirror of an owner item only when its wait says
      // refusal: a sign-in card is never allowed).
      ...(allowable && cleanGrantOffer(q.offer) ? { offer: cleanGrantOffer(q.offer)! } : {}),
      ...(allowable && oneOf(GRANT_SIZES, q.allowed) ? { allowed: q.allowed } : {}),
      ...(call ? { call } : {}),
      ...(card ? { card } : {}),
      ...(remindAt !== undefined && remindAt >= 0 ? { remindAt } : {}),
      ...(delivery ? { delivery } : {}),
      ...(ownerResult ? { ownerResult } : {}),
      ...(progress ? { progress: { jobs: progress } } : {}),
      ...(migration.length ? { migration } : {}),
    });
  }
  // Over the cap: the oldest finished items go first, then the oldest of the rest. An OPEN request
  // is never pruned (only `team done` closes it); open requests are capped per member at the verb.
  // A routine item is never pruned either: a closed one IS the owner's "Not needed" (evicted, its
  // fact would be born again and ring him), and its life is already bounded by its fact on disk
  // (syncRoutineDraft drops it when the fact goes). An OPEN thread-job (Threads C5) is never pruned
  // either: only its `threads reply` closes it, and the owner's hand-off would vanish unanswered.
  const evictable = (q: SuperQueueItem): boolean => q.kind !== 'routine';
  const openWork = (q: SuperQueueItem): boolean => (q.kind === 'request' || q.kind === 'thread-job') && q.state !== 'done';
  while (out.length > MAX_QUEUE) {
    const done = out.findIndex((q) => q.state === 'done' && evictable(q));
    const other = out.findIndex((q) => !openWork(q) && evictable(q));
    const at = done >= 0 ? done : other;
    if (at < 0) break;
    out.splice(at, 1);
  }
  return out;
}

/** An owner item's wait, re-validated: a known kind and a card id of the chat's own shape. */
function cleanOwnerWait(raw: unknown): { kind: OwnerWaitKind; id: string; key?: string; refusal?: RefusalFact } | undefined {
  if (!isRecord(raw) || !oneOf(OWNER_WAIT_KINDS, raw.kind)) return undefined;
  if (typeof raw.id !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(raw.id)) return undefined;
  const key = typeof raw.key === 'string' && raw.key.length <= MAX_WAIT_KEY && !/[\r\n]/.test(raw.key) ? raw.key : undefined;
  // A refusal is nothing without the call it refused (the card shows it, a grant is built from
  // it): one whose fact does not read is dropped with its item.
  const refusal = raw.kind === 'refusal' ? cleanRefusal(raw.refusal) : undefined;
  if (raw.kind === 'refusal' && !refusal) return undefined;
  return { kind: raw.kind, id: raw.id, ...(key ? { key } : {}), ...(refusal ? { refusal } : {}) };
}

/** A grant offer, re-validated: known sizes only (deduped, at most three), one-line texts capped.
 *  Control and bidi characters stay as text: every surface escapes what it draws. No size left:
 *  no offer (the surface then offers what is always true), except a `rewrite` offer: a built-in
 *  safety check no Allow can lift keeps its empty sizes, so no surface falls back to Allow once. */
export function cleanGrantOffer(raw: unknown): GrantOffer | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.sizes)) return undefined;
  const sizes = [...new Set(raw.sizes.filter((x): x is GrantSize => oneOf(GRANT_SIZES, x)))].slice(0, 3);
  const rewrite = raw.rewrite === true;
  if (rewrite) {
    const why = typeof raw.onceOnlyReason === 'string' ? raw.onceOnlyReason.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_REFUSAL_REASON) : '';
    return { sizes: [], rewrite: true, ...(why ? { onceOnlyReason: why } : {}) };
  }
  if (!sizes.length) return undefined;
  const line = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const t = v.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_REFUSAL_REASON);
    return t || undefined;
  };
  const onceOnlyReason = line(raw.onceOnlyReason);
  const notChecked = line(raw.notChecked);
  const rule = typeof raw.rule === 'string' && raw.rule ? raw.rule.slice(0, MAX_REFUSAL_INPUT) : undefined;
  return { sizes, ...(onceOnlyReason ? { onceOnlyReason } : {}), ...(notChecked ? { notChecked } : {}), ...(rule ? { rule } : {}) };
}

/** A permission item's call, re-validated like a refused one: a tool name of the record's shape
 *  and a string input. Over the cap it is cut and never `whole`, and `whole` is only what the
 *  server said it was: a surface offers an Allow only for a call it can show whole. */
export function cleanItemCall(raw: unknown): { tool: string; input: string; whole: boolean } | undefined {
  if (!isRecord(raw) || typeof raw.tool !== 'string' || !REFUSAL_WORD_RE.test(raw.tool)) return undefined;
  if (typeof raw.input !== 'string') return undefined;
  const cut = raw.input.length > MAX_REFUSAL_INPUT;
  return { tool: raw.tool, input: cut ? raw.input.slice(0, MAX_REFUSAL_INPUT) : raw.input, whole: !cut && raw.whole === true };
}

/** A refused call, re-validated. An input over the cap is cut and is then never `whole`: a
 *  surface offers a grant only for an input it can show whole. An unknown source reads as
 *  `unknown` (still a refusal, never allowed by reading it). */
export function cleanRefusal(raw: unknown): RefusalFact | undefined {
  if (!isRecord(raw) || typeof raw.tool !== 'string' || !REFUSAL_WORD_RE.test(raw.tool)) return undefined;
  if (typeof raw.input !== 'string') return undefined;
  const cut = raw.input.length > MAX_REFUSAL_INPUT;
  const source = oneOf(REFUSAL_SOURCES, raw.source) ? raw.source : 'unknown';
  const category = typeof raw.category === 'string' && REFUSAL_WORD_RE.test(raw.category) ? raw.category : undefined;
  const reason = typeof raw.reason === 'string' && raw.reason.trim() ? stripControls(raw.reason.slice(0, MAX_REFUSAL_REASON)).trim() : undefined;
  const scriptSha = typeof raw.scriptSha === 'string' && /^[0-9a-f]{64}$/.test(raw.scriptSha) ? raw.scriptSha : undefined;
  const it = isRecord(raw.interpreter) ? raw.interpreter : undefined;
  const interpreter = it && typeof it.name === 'string' && REFUSAL_WORD_RE.test(it.name) && !it.name.includes('/')
    && typeof it.path === 'string' && it.path.startsWith('/') && it.path.length <= 4096 && !/[\u0000-\u001f]/.test(it.path)
    ? { name: it.name, path: it.path } : undefined;
  const cwd = typeof raw.cwd === 'string' && raw.cwd.startsWith('/') && raw.cwd.length <= 4096 && !/[\u0000-\u001f]/.test(raw.cwd) ? raw.cwd : undefined;
  return {
    tool: raw.tool,
    input: cut ? raw.input.slice(0, MAX_REFUSAL_INPUT) : raw.input,
    whole: !cut && raw.whole === true,
    source,
    ...(category ? { category } : {}),
    ...(reason ? { reason } : {}),
    ...(scriptSha ? { scriptSha } : {}),
    ...(interpreter ? { interpreter } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

/** An AI Team member's agent slug, as the automation store accepts it (a path segment there). */
export function okMember(slug: string): boolean {
  return slug.length <= 100 && isSafeAutomationSlug(slug);
}

/** A thread run id is its fire time, an ISO string; an entry id is time-prefixed and sortable. */
const RUN_ID_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{1,20}Z$/;
const ENTRY_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;

/** A job's told notes from disk: known ones only, each once. */
function saidNotesOf(raw: unknown[]): { saidNotes?: TeamSaidNote[] } {
  const said = TEAM_SAID_NOTES.filter((n) => raw.includes(n));
  return said.length ? { saidNotes: [...said] } : {};
}

/** A `progress` item's job list, cleaned job by job; undefined when none survives. */
function cleanProgressJobs(raw: unknown): ProgressJob[] | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.jobs)) return undefined;
  const out: ProgressJob[] = [];
  const seen = new Set<string>();
  for (const j of raw.jobs) {
    if (!isRecord(j) || typeof j.ref !== 'string' || !MSG_REF_RE.test(j.ref)) continue;
    const child = typeof j.child === 'string' && okSessionId(j.child) ? j.child : undefined;
    const team = typeof j.team === 'string' && TEAM_JOB_ID_RE.test(j.team) ? j.team : undefined;
    if (!child === !team) continue;
    const key = child ?? `team:${team}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...(child ? { child } : { team }), ref: j.ref });
    if (out.length >= MAX_PROGRESS_JOBS) break;
  }
  return out.length ? out : undefined;
}

function sanitizeTeam(raw: unknown): SuperTeamJob[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperTeamJob[] = [];
  const ids = new Set<string>();
  for (const j of raw) {
    if (!isRecord(j) || typeof j.id !== 'string' || !TEAM_JOB_ID_RE.test(j.id) || ids.has(j.id)) continue;
    if (typeof j.member !== 'string' || !okMember(j.member)) continue;
    if (typeof j.runId !== 'string' || !RUN_ID_RE.test(j.runId)) continue;
    const startedAt = finite(j.startedAt);
    if (startedAt === undefined) continue;
    ids.add(j.id);
    out.push({
      id: j.id, member: j.member, runId: j.runId,
      ...(typeof j.entryId === 'string' && ENTRY_ID_RE.test(j.entryId) ? { entryId: j.entryId } : {}),
      jobKind: j.jobKind === 'reply' ? 'reply' : 'run',
      ...(typeof j.jobId === 'string' && ENTRY_ID_RE.test(j.jobId) ? { jobId: j.jobId } : {}),
      queued: j.queued === true,
      brief: stripControls(cap(j.brief, MAX_BRIEF) ?? ''),
      startedAt,
      ...(j.outcome === 'done' || j.outcome === 'failed' ? { outcome: j.outcome } : {}),
      ...(finite(j.deliveredAt) !== undefined ? { deliveredAt: finite(j.deliveredAt) } : {}),
      ...(finite(j.endedAt) !== undefined ? { endedAt: finite(j.endedAt) } : {}),
      ...(j.awaited === true ? { awaited: true as const } : {}),
      ...(j.others === true ? { others: true as const } : {}),
      ...(typeof j.origin === 'string' && MSG_REF_RE.test(j.origin) ? { origin: j.origin } : {}),
      ...(typeof j.model === 'string' && sanitizeModel(j.model) ? { model: j.model } : {}),
      ...(typeof j.effort === 'string' && (JOB_EFFORTS as readonly string[]).includes(j.effort) ? { effort: j.effort } : {}),
      ...(j.light === true ? { light: true as const } : {}),
      ...(j.told === 'done' || j.told === 'stuck' || j.told === 'question' ? { told: j.told } : {}),
      ...(j.told === 'question' && typeof j.toldQuestion === 'string' && ENTRY_ID_RE.test(j.toldQuestion) ? { toldQuestion: j.toldQuestion } : {}),
      ...(j.open === true ? { open: true as const } : {}),
      ...(typeof j.concluded === 'string' && (TEAM_JOB_CONCLUSIONS as readonly string[]).includes(j.concluded) ? { concluded: j.concluded as TeamJobConclusion } : {}),
      ...(Array.isArray(j.saidNotes) ? saidNotesOf(j.saidNotes) : {}),
      ...(typeof j.toldPost === 'string' && ENTRY_ID_RE.test(j.toldPost) ? { toldPost: j.toldPost } : {}),
      ...(finite(j.toldEndAt) !== undefined ? { toldEndAt: finite(j.toldEndAt) } : {}),
      ...(j.rateAsked === true ? { rateAsked: true as const } : {}),
      ...(typeof j.followUpOf === 'string' && TEAM_JOB_ID_RE.test(j.followUpOf) ? { followUpOf: j.followUpOf } : {}),
      ...(j.by === 'super' && typeof j.followUpOf === 'string' ? { by: 'super' as const } : {}),
      ...(typeof j.request === 'string' && QUEUE_ID_RE.test(j.request) ? { request: j.request } : {}),
      // The progress clock's stamps (super-sessiz-kalmaz C2): malformed or negative is dropped.
      ...(nonNegative(j.liveSince) !== undefined ? { liveSince: nonNegative(j.liveSince) } : {}),
      ...(nonNegative(j.toldAt) !== undefined ? { toldAt: nonNegative(j.toldAt) } : {}),
      ...(nonNegative(j.progressAt) !== undefined ? { progressAt: nonNegative(j.progressAt) } : {}),
      ...(isWhereTarget(j.target) ? { target: j.target } : {}),
      ...(typeof j.task === 'string' && TASK_SLUG_RE.test(j.task) ? { task: j.task } : {}),
      ...(typeof j.post === 'string' && splitRef(j.post) !== null ? { post: j.post } : {}),
    });
  }
  // Over the cap the oldest follow-ups go first; a member's current root never does (plan-r10 1b).
  return trimTeamJobs(out.sort((a, b) => b.startedAt - a.startedAt), MAX_TEAM_JOBS);
}

/** The one card of a member on the stage (plan-r10 1b): `containerIdFor('team', 'member:' + slug)`,
 *  computed here the same way (this module imports nothing of the inbox). */
export function memberTeamCardId(member: string): string {
  return `team-${createHash('sha1').update(`member:${member}`).digest('hex').slice(0, 12)}`;
}

/**
 * ONE team card per member (plan-r10 1b; the owner's nine Gantt cards, i74xj5). Every read runs
 * it and it is idempotent, so the first boot after the upgrade collapses the record and every later
 * read finds nothing to do: the team cards of one member become one, the NEWEST card survives with
 * its place, drop and size, re-keyed to the member's card id and pointed at the member's current
 * root; the others retire (machine-made cards, never an owner's placement of anything else). Groups
 * and the view follow the new id; a retired card leaves them. Works on the raw record, before
 * the containers are sanitized.
 */
export function collapseTeamCards(raw: Record<string, unknown>, team: readonly SuperTeamJob[]): Record<string, unknown> {
  const list = raw.containers;
  if (!Array.isArray(list)) return raw;
  const byId = new Map(team.map((j) => [j.id, j] as const));
  const current = new Map<string, SuperTeamJob>();
  for (const j of team) if (!j.followUpOf && !current.has(j.member)) current.set(j.member, j);
  // The member a team card belongs to, and when its job started.
  const cards: { i: number; member: string; at: number }[] = [];
  list.forEach((c: unknown, i: number) => {
    if (!isRecord(c) || c.kind !== 'team' || typeof c.ref !== 'string') return;
    const job = byId.get(c.ref);
    if (job) cards.push({ i, member: job.member, at: job.startedAt });
  });
  if (cards.length === 0) return raw;
  const rename = new Map<string, string>();
  const retire = new Set<string>();
  const next: unknown[] = [...list];
  let changed = false;
  const members = new Set(cards.map((c) => c.member));
  for (const member of members) {
    const mine = cards.filter((c) => c.member === member).sort((a, b) => b.at - a.at);
    const keep = mine[0];
    const want = memberTeamCardId(member);
    const root = current.get(member);
    const kept = next[keep.i] as Record<string, unknown>;
    const already = mine.length === 1 && kept.id === want && (!root || kept.ref === root.id);
    if (already) continue;
    changed = true;
    if (typeof kept.id === 'string' && kept.id !== want) rename.set(kept.id, want);
    next[keep.i] = { ...kept, id: want, ...(root ? { ref: root.id } : {}) };
    for (const c of mine.slice(1)) {
      const id = (next[c.i] as Record<string, unknown>).id;
      if (typeof id === 'string') retire.add(id);
      next[c.i] = null;
    }
  }
  if (!changed) return raw;
  const map = (id: unknown): string | null => (typeof id !== 'string' ? null : retire.has(id) ? null : rename.get(id) ?? id);
  const groups = Array.isArray(raw.groups)
    ? raw.groups.map((g: unknown) => (isRecord(g) && Array.isArray(g.cards) ? { ...g, cards: g.cards.map(map).filter((x): x is string => x !== null) } : g))
    : raw.groups;
  let view = raw.view;
  if (isRecord(view)) {
    const v: Record<string, unknown> = { ...view };
    if (v.card !== undefined) { const m = map(v.card); if (m) v.card = m; else delete v.card; }
    if (Array.isArray(v.cards)) v.cards = v.cards.map(map).filter((x): x is string => x !== null);
    view = v;
  }
  return { ...raw, containers: next.filter((c) => c !== null), groups, view };
}

/**
 * The pool (plan r4 D9): every row read back through the verbs' own job parser, a prompt of at
 * most MAX_POOL_PROMPT bytes, at most MAX_POOL rows and MAX_POOL_BYTES serialized (the oldest
 * rows win: a row past either cap is dropped). A worktree a `--from` may have opened travels
 * with its branch, under the same rule as a child's.
 */
/** The agenda notepad: known sections, one id each, a non-empty line, a finite time. A line
 *  without `bornAt` gets `at` stamped once, so an old line's day never jumps on its first change.
 *  `max`: the record's MAX_PAD; a day file (pad-archive.ts) reads with its own bound. */
export function sanitizePad(raw: unknown, max: number = MAX_PAD): SuperPadItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperPadItem[] = [];
  const ids = new Set<string>();
  for (const p of raw) {
    if (out.length >= max) break;
    if (!isRecord(p) || typeof p.id !== 'string' || !PAD_ID_RE.test(p.id) || ids.has(p.id)) continue;
    if (!oneOf(PAD_SECTIONS, p.section)) continue;
    const text = cleanPadText(p.text);
    const at = finite(p.at);
    if (!text || at === undefined || at < 0) continue;
    ids.add(p.id);
    const toldAt = finite(p.toldAt);
    const by = p.by === 'auto' || p.by === 'owner' ? p.by : undefined;
    const born = finite(p.bornAt);
    const refs = cleanPadRefs(p.refs);
    const reached = p.section === 'done' ? cleanPadText(p.reached) : '';
    const left = p.section === 'now' ? cleanPadText(p.left) : '';
    const askedAt = finite(p.askedAt);
    out.push({
      id: p.id, section: p.section, text, at,
      bornAt: born !== undefined && born >= 0 && born <= at ? born : at,
      ...(p.section === 'now' && oneOf(PAD_STAGES, p.stage) ? { stage: p.stage } : {}),
      ...(p.author === 'owner' ? { author: 'owner' as const } : {}),
      ...(typeof p.for === 'string' && SESSION_ID_RE.test(p.for) ? { for: p.for, ...(p.then === 'waiting' ? { then: 'waiting' as const } : {}) } : {}),
      ...(by ? { by } : {}),
      ...(by === 'auto' && oneOf(PAD_AUTO_WHY, p.why) ? { why: p.why } : {}),
      ...(reached ? { reached } : {}),
      ...(left ? { left } : {}),
      ...(toldAt !== undefined && toldAt >= 0 ? { toldAt } : {}),
      ...(askedAt !== undefined && askedAt >= 0 ? { askedAt } : {}),
      ...(refs ? { refs } : {}),
    });
  }
  return out;
}

/** The owner's hand marks (owner-marks.ts): a known key and kind, a cleaned line, a finite time;
 *  one per key. Bounded by stored bytes: past MAX_OWNER_MARKS_BYTES the oldest go. */
export function sanitizeOwnerMarks(raw: unknown): OwnerMark[] {
  if (!Array.isArray(raw)) return [];
  const out: OwnerMark[] = [];
  const keys = new Set<string>();
  const word = (v: unknown) => (typeof v === 'string' ? cleanPadText(v).slice(0, 40) : '');
  for (const m of raw) {
    if (!isRecord(m) || typeof m.key !== 'string' || !OWNER_MARK_KEY_RE.test(m.key) || keys.has(m.key)) continue;
    if (!oneOf(OWNER_MARK_KINDS, m.kind)) continue;
    const at = finite(m.at);
    if (at === undefined || at < 0) continue;
    const seq = finite(m.seq);
    const from = word(m.from);
    const to = word(m.to);
    keys.add(m.key);
    out.push({
      key: m.key, kind: m.kind, text: cleanPadText(m.text), at,
      ...(from ? { from } : {}), ...(to ? { to } : {}),
      ...(seq !== undefined && seq > 0 && seq < 1e9 ? { seq: Math.floor(seq) } : {}),
    });
  }
  let bytes = Buffer.byteLength(JSON.stringify(out), 'utf-8');
  while (out.length && bytes > MAX_OWNER_MARKS_BYTES) {
    let oldest = 0;
    for (let i = 1; i < out.length; i++) if (out[i].at < out[oldest].at) oldest = i;
    out.splice(oldest, 1);
    bytes = Buffer.byteLength(JSON.stringify(out), 'utf-8');
  }
  return out;
}

/** Pin ids only, newest kept. */
function sanitizeFormerChildren(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && SESSION_ID_RE.test(id)))].slice(-MAX_FORMER_CHILDREN);
}

function sanitizePool(raw: unknown, opts: SanitizeOpts): SuperPoolItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperPoolItem[] = [];
  const ids = new Set<string>();
  let bytes = 2;
  for (const p of raw) {
    if (out.length >= MAX_POOL) break;
    if (!isRecord(p) || typeof p.id !== 'string' || !POOL_ID_RE.test(p.id) || ids.has(p.id)) continue;
    const createdAt = finite(p.createdAt);
    if (createdAt === undefined) continue;
    if (typeof p.prompt !== 'string' || Buffer.byteLength(p.prompt, 'utf-8') > MAX_POOL_PROMPT) continue;
    const parsed = parseJob({ ...p, brief: p.title });
    if ('error' in parsed) continue;
    const j = parsed.job;
    const note = stripControls(cap(p.note, MAX_BRIEF) ?? '').trim();
    const row: SuperPoolItem = {
      id: p.id, title: j.title, prompt: j.prompt, hash: promptHash(j.prompt), createdAt,
      ...(note ? { note } : {}),
      ...(j.task ? { task: j.task } : {}),
      ...(j.target ? { target: j.target } : {}),
      ...(j.step ? { step: j.step } : {}),
      ...(j.mode !== 'basic' ? { mode: j.mode } : {}),
      ...(j.model ? { model: j.model } : {}),
      ...(j.effort ? { effort: j.effort } : {}),
      ...(j.worktree ? { worktree: j.worktree } : {}),
      ...(j.slug ? { slug: j.slug } : {}),
      ...(j.base ? { base: j.base } : {}),
      ...(j.mcp ? { mcp: j.mcp } : {}),
      ...(j.tool ? { tool: j.tool } : {}),
      ...(j.laneIntent ? { laneIntent: j.laneIntent } : {}),
      ...(j.sleep ? { sleep: true as const } : {}),
      ...(p.held === true ? { held: true } : {}),
      ...(p.woken === true ? { woken: true } : {}),
      ...(finite(p.wakeAfter) !== undefined ? { wakeAfter: finite(p.wakeAfter) } : {}),
      ...(p.maybeStarted === true ? { maybeStarted: true } : {}),
    };
    const outward = sanitizeOutward(p.outward);
    if (outward) row.outward = outward;
    if (p.others === true) row.others = true;
    const pctx = sanitizeJobContext(p.context);
    if (pctx) row.context = pctx;
    const workOrigin = parseWorkOrigin(p.workOrigin);
    if (workOrigin) row.workOrigin = workOrigin;
    // A migration job kept at the cap keeps its marker (the server wrote it; no verb sets it).
    const migration = cleanMigrationIds(p.migration);
    if (migration.length) row.migration = migration;
    if (row.maybeStarted && acceptableWorktree(p.startedIn, opts) && typeof p.startedBranch === 'string' && SUPER_BRANCH_RE.test(p.startedBranch)) {
      row.startedIn = p.startedIn;
      row.startedBranch = p.startedBranch;
    }
    const size = Buffer.byteLength(JSON.stringify(row), 'utf-8') + 1;
    if (bytes + size > MAX_POOL_BYTES) break;
    bytes += size;
    ids.add(p.id);
    out.push(row);
  }
  return out;
}

/** Batch ids of the turns that render in full: unique, newest MAX_OWNER_BATCHES kept. */
function sanitizeOwnerBatches(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const b of raw) if (typeof b === 'string' && QUEUE_ID_RE.test(b) && !out.includes(b)) out.push(b);
  return out.slice(-MAX_OWNER_BATCHES);
}

/** A member Super's main-origin batch ids: unique, newest MAX_MAIN_BATCHES kept. */
function sanitizeMainBatches(raw: unknown, max: number = MAX_MAIN_BATCHES): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const b of raw) if (typeof b === 'string' && QUEUE_ID_RE.test(b) && !out.includes(b)) out.push(b);
  return out.slice(-max);
}

/** A child's or a debt's outward actions: labels of the fixed shape, unique, at most MAX_SENT. */
function cleanSent(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) if (typeof x === 'string' && SENT_RE.test(x) && !out.includes(x)) out.push(x);
  return out.slice(-MAX_SENT);
}

/** A channel request's id (telegram/config.ts ROOM_REQUEST_ID_RE). */
const ROOM_REQUEST_RE = /^[a-z0-9]{10}$/;
/** A channel's name as a server line prints it between quotes. */
function cleanRoomTitle(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f"<>[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64) : '';
}
/** The channel requests written into this Super, the ones past their keep left out. */
function sanitizeRoomRefs(raw: unknown, now = Date.now()): SuperRoomRef[] {
  if (!Array.isArray(raw)) return [];
  const out: SuperRoomRef[] = [];
  for (const r of raw) {
    if (!isRecord(r) || typeof r.ref !== 'string' || !MSG_REF_RE.test(r.ref) || typeof r.request !== 'string' || !ROOM_REQUEST_RE.test(r.request)) continue;
    const at = finite(r.at);
    if (at === undefined || now - at > ROOM_REF_KEEP_MS || out.some((x) => x.ref === r.ref)) continue;
    const settled = (Array.isArray(r.settled) ? r.settled : []).filter((x): x is string => typeof x === 'string' && (SESSION_ID_RE.test(x) || TEAM_JOB_ID_RE.test(x))).slice(-MAX_ROOM_SETTLED);
    out.push({ ref: r.ref, request: r.request, room: cleanRoomTitle(r.room), at, ...(settled.length ? { settled } : {}) });
  }
  return out;
}

/** The owed ledger (owed.ts): every well-formed open debt (up to MAX_OWED_OPEN, newest), the
 *  newest MAX_OWED_CLOSED closed ones; ids unique; refs, gists and stamps to their shapes. */
function sanitizeOwed(raw: unknown): SuperOwed[] {
  if (!Array.isArray(raw)) return [];
  const all: SuperOwed[] = [];
  const ids = new Set<string>();
  for (const d of raw) {
    if (!isRecord(d) || typeof d.id !== 'string' || !OWED_ID_RE.test(d.id) || ids.has(d.id)) continue;
    if (d.kind !== 'msg' && d.kind !== 'result' && d.kind !== 'step' && d.kind !== 'room') continue;
    // A channel debt with no request names nothing `room say` could close.
    if (d.kind === 'room' && !(typeof d.request === 'string' && ROOM_REQUEST_RE.test(d.request))) continue;
    if (typeof d.ref !== 'string' || !MSG_REF_RE.test(d.ref)) continue;
    const seq = finite(d.seq);
    const at = finite(d.at);
    if (seq === undefined || seq < 1 || !Number.isInteger(seq) || at === undefined) continue;
    const gist = typeof d.gist === 'string' ? d.gist.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, MAX_OWED_MSG_GIST) : '';
    const nudges = typeof d.nudges === 'number' && Number.isInteger(d.nudges) && d.nudges > 0 ? Math.min(d.nudges, 9) : 0;
    const out: SuperOwed = { id: d.id, kind: d.kind, ref: d.ref, seq, at, gist, nudges };
    if (Array.isArray(d.parts)) {
      const parts = d.parts.filter((p): p is string => typeof p === 'string' && MSG_REF_RE.test(p)).slice(0, 100);
      if (parts.length) out.parts = parts;
    }
    if (d.others === true) out.others = true;
    if (typeof d.item === 'string' && QUEUE_ID_RE.test(d.item)) out.item = d.item;
    if (typeof d.child === 'string' && okSessionId(d.child)) out.child = d.child;
    if (typeof d.team === 'string' && TEAM_JOB_ID_RE.test(d.team)) out.team = d.team;
    const sent = cleanSent(d.sent);
    if (sent.length) out.sent = sent;
    if (Array.isArray(d.said)) {
      const said = d.said.flatMap((x) => {
        if (!isRecord(x) || typeof x.head !== 'string') return [];
        const sat = finite(x.at);
        const head = x.head.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_OWED_SAID_HEAD);
        return sat === undefined || !head ? [] : [{ at: sat, head }];
      }).slice(-MAX_OWED_SAID);
      if (said.length) out.said = said;
    }
    if (d.kind === 'msg' && Array.isArray(d.pictures)) {
      const pics = [...new Set(d.pictures.filter((x: unknown): x is string => typeof x === 'string' && x.startsWith('/') && x.length <= 1024 && !/[\u0000-\u001f]/.test(x) && x.includes('/tmp/agent-drops/')))].slice(0, 8);
      if (pics.length) out.pictures = pics;
    }
    if (d.kind === 'msg' && Array.isArray(d.asks)) {
      const asks = [...new Set(d.asks.filter((x: unknown): x is string => typeof x === 'string' && QUEUE_ID_RE.test(x)))].slice(0, 20);
      if (asks.length) out.asks = asks;
    }
    const marked = finite(d.marked);
    if (d.kind === 'msg' && marked !== undefined && marked > 0) out.marked = marked;
    if (d.kind === 'room') {
      out.request = d.request as string;
      out.room = cleanRoomTitle(d.room);
      if (typeof d.result === 'string' && MSG_REF_RE.test(d.result)) out.result = d.result;
      if (d.asked === true) out.asked = true;
    }
    // A step debt's place (K2): malformed fields drop one by one, never the debt.
    if (d.kind === 'step') {
      if (isWhereTarget(d.target)) out.target = d.target;
      if (isWhereTarget(d.where) || d.where === 'unknown') out.where = d.where;
      if (typeof d.unchecked === 'string') { const u = parseWhere(`Unchecked: ${d.unchecked}`).unchecked; if (u) out.unchecked = u; }
      if (typeof d.card === 'string' && QUEUE_ID_RE.test(d.card)) out.card = d.card;
    }
    if (isRecord(d.closed)) {
      const cat = finite(d.closed.at);
      const by = d.closed.by;
      if (cat !== undefined && (by === 'mark' || by === 'owner' || by === 'takeback' || by === 'done' || by === 'gone')) out.closed = { at: cat, by };
    }
    // A debt an "Unclear? Ask again" / "Already answered" tap opened before 2026-11-15: its gist is
    // a bare "…", nothing the Super can answer under its ref. Healed on read: closed by his hand.
    if (!out.closed && out.kind === 'msg' && out.gist.trim() === '…') out.closed = { at: out.at, by: 'owner' };
    const parkedAt = finite(d.parkedAt);
    if (!out.closed && (d.parked === 'stop' || d.parked === 'limit') && parkedAt !== undefined) { out.parked = d.parked; out.parkedAt = parkedAt; }
    ids.add(d.id);
    all.push(out);
  }
  const open = all.filter((d) => !d.closed).sort((a, b) => a.seq - b.seq).slice(-MAX_OWED_OPEN);
  const closed = all.filter((d) => d.closed).sort((a, b) => (b.closed?.at ?? 0) - (a.closed?.at ?? 0)).slice(0, MAX_OWED_CLOSED);
  const keep = new Set([...open, ...closed].map((d) => d.id));
  return all.filter((d) => keep.has(d.id));
}

/** The held ledger: well-formed entries of items still on the queue, unique, newest MAX_HELD. */
function sanitizeHeld(raw: unknown, queue: readonly SuperQueueItem[]): SuperHeldEvent[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set(queue.map((q) => q.id));
  const out: SuperHeldEvent[] = [];
  for (const h of raw) {
    if (!isRecord(h) || typeof h.item !== 'string' || !ids.has(h.item) || out.some((x) => x.item === h.item)) continue;
    if (typeof h.child !== 'string' || !okSessionId(h.child)) continue;
    if (h.kind !== 'question' && h.kind !== 'done' && h.kind !== 'stuck' && h.kind !== 'gone' && h.kind !== 'owner') continue;
    const at = finite(h.at);
    if (at === undefined) continue;
    out.push({ item: h.item, child: h.child, kind: h.kind, at, ...(h.noticed === true ? { noticed: true as const } : {}) });
  }
  return out.slice(-MAX_HELD);
}

/** A record read from disk (or built by a caller), with everything hostile dropped. */
export function sanitizeSuperState(input: unknown, opts: SanitizeOpts = {}): SuperState {
  const base = emptySuperState();
  if (!isRecord(input) || input.v !== SUPER_STATE_VERSION) return base;
  const session = typeof input.session === 'string' && okSessionId(input.session) ? input.session : null;
  // A child trimmed from the history is still the Super's: its id stays in `formerChildren`.
  const trimmedChildren: string[] = [];
  const children = sanitizeChildren(input.children, session, opts, trimmedChildren);
  // Groups settle against the cards (a closed card leaves its group, a group of one dissolves
  // into its card), so they come back with the cards they may have changed.
  // A team card shows a recorded job: one whose job fell off the record goes with it.
  const team = sanitizeTeam(input.team);
  // One card per member, the owner's old pile of cards collapsed once (idempotent, every read).
  const raw: Record<string, unknown> = collapseTeamCards(input, team);
  const { containers, groups } = normalizeGroups(sanitizeContainers(raw.containers, children, new Set(team.map((j) => j.id))), raw.groups);
  const notes: Record<string, SuperNote> = {};
  if (isRecord(raw.notes)) {
    for (const [k, n] of Object.entries(raw.notes)) {
      if (okSessionId(k) && k !== session && oneOf(SUPER_NOTES, n)) notes[k] = n;
    }
  }
  const away = isRecord(raw.away) ? raw.away : {};
  const queue = sanitizeQueue(raw.queue, session);
  settleHandedBackStalls(queue);
  const held = sanitizeHeld(raw.held, queue);
  const pad = sanitizePad(raw.pad);
  const released = sanitizeFormerChildren(Array.isArray(raw.released) ? raw.released : []);
  const formerChildren = sanitizeFormerChildren([...(Array.isArray(raw.formerChildren) ? raw.formerChildren : []), ...trimmedChildren]);
  const rawChildren = isRecord(raw.children) ? raw.children : {};
  const trimmedAdopted = trimmedChildren.filter((id) => { const c = rawChildren[id]; return isRecord(c) && c.adopted === true; });
  const formerAdopted = sanitizeFormerChildren([...(Array.isArray(raw.formerAdopted) ? raw.formerAdopted : []), ...trimmedAdopted]);
  const askShows = sanitizeAskShows(raw.askShows, containers);
  const rawSeq = finite(raw.padSeq);
  const padSeq = rawSeq !== undefined && rawSeq > 0 && rawSeq < 1e6 ? Math.floor(rawSeq) : 0;
  const since = finite(away.since);
  const events = finite(away.events);
  const mainBatches = sanitizeMainBatches(raw.mainBatches);
  const countBatches = sanitizeMainBatches(raw.countBatches, MAX_COUNT_BATCHES);
  const member = typeof raw.member === 'string' && okMember(raw.member) ? raw.member : undefined;
  const owed = sanitizeOwed(raw.owed);
  const rawOwedSeq = finite(raw.owedSeq);
  // Never below a debt it holds: a later debt can never take an id in use.
  const owedSeq = Math.max(rawOwedSeq !== undefined && rawOwedSeq > 0 && rawOwedSeq < 1e9 ? Math.floor(rawOwedSeq) : 0, ...owed.map((d) => d.seq));
  const owedSince = finite(raw.owedSince);
  const roomRefs = sanitizeRoomRefs(raw.roomRefs);
  const ownerLanguage = asOwnerLanguage(raw.ownerLanguage);
  // The presentation queue settles against the cards, and may open its next item (types.ts).
  // An item whose picture question is over (done, or gone from the queue) or that waited unseen too
  // long leaves here, on every read (owner 2026-11-18: "1 presentation waiting" stayed stuck).
  const pq = settlePresentQueue(raw.presentQueue, sanitizeView(raw.view, containers), containers, {
    now: opts.now ?? Date.now(),
    askClosed: (ask) => { const it = queue.find((x) => x.id === ask); return !it || it.state === 'done'; },
  });
  const ownerMarks = sanitizeOwnerMarks(raw.ownerMarks);
  const returnsAsked = sanitizeReturnsAsked(raw.returnsAsked);
  const rawMarkSeq = finite(raw.ownerMarkSeq);
  const ownerMarkSeq = Math.max(rawMarkSeq !== undefined && rawMarkSeq > 0 && rawMarkSeq < 1e9 ? Math.floor(rawMarkSeq) : 0, ...ownerMarks.map((m) => m.seq ?? 0));
  // Later lives only in the main record (task bekleyen-sonra D8): a member record's is dropped.
  // An entry lives only while its row is open (end review r1): a done or gone queue item, a done or
  // removed pad line, a settled owner-wait takes its entry with it, on every read and write.
  const later = member ? [] : sanitizeLater(raw.later, opts.now ?? Date.now(), (key) => {
    const id = key.slice(2);
    if (key.startsWith('q:')) return queue.some((q) => q.id === id && q.state !== 'done');
    // Only a Waiting line can be put off: moved to Now, done or removed, its entry goes (one place,
    // so the Mac, phone and Telegram counts read the same list).
    if (key.startsWith('n:')) return pad.some((p) => p.id === id && p.section === 'waiting');
    return owed.some((o) => o.id === id);
  });
  return {
    v: SUPER_STATE_VERSION,
    session,
    enabled: raw.enabled === true && session !== null,
    containers,
    groups,
    view: pq.view,
    children,
    queue,
    notes,
    away: { since: since ?? null, events: events !== undefined && events > 0 ? Math.floor(events) : 0 },
    dismissed: sanitizeDismissed(raw.dismissed, opts.now ?? Date.now()),
    pool: sanitizePool(raw.pool, opts),
    ...(formerChildren.length ? { formerChildren } : {}),
    ...(released.length ? { released } : {}),
    ...(formerAdopted.length ? { formerAdopted } : {}),
    ownerBatches: sanitizeOwnerBatches(raw.ownerBatches),
    team,
    ...(held.length ? { held } : {}),
    ...(pad.length ? { pad } : {}),
    ...(padSeq ? { padSeq } : {}),
    ...(askShows.length ? { askShows } : {}),
    ...(pq.queue ? { presentQueue: pq.queue } : {}),
    ...(member ? { member } : {}),
    ...(mainBatches.length ? { mainBatches } : {}),
    ...(countBatches.length ? { countBatches } : {}),
    ...(owed.length ? { owed } : {}),
    ...(owedSeq ? { owedSeq } : {}),
    ...(owedSince !== undefined && owedSince > 0 ? { owedSince } : {}),
    ...(roomRefs.length ? { roomRefs } : {}),
    ...(returnsAsked ? { returnsAsked } : {}),
    ...(ownerLanguage ? { ownerLanguage } : {}),
    ...(raw.movedPastDone === true ? { movedPastDone: true as const } : {}),
    ...(ownerMarks.length ? { ownerMarks } : {}),
    ...(ownerMarkSeq ? { ownerMarkSeq } : {}),
    ...(later.length ? { later } : {}),
  };
}

/**
 * The record's Later list (task bekleyen-sonra C2): a key the Mac rows use, `at < until <= at +
 * LATER_MAX_MS`, the last write per key wins, at most LATER_MAX_ENTRIES (the earliest `until`
 * dropped first), and nothing more than a day past its `until`.
 */
export function sanitizeLater(raw: unknown, now: number, open: (key: string) => boolean = () => true): SuperLaterEntry[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, SuperLaterEntry>();
  for (const e of raw) {
    if (!isRecord(e)) continue;
    const key = typeof e.key === 'string' && LATER_KEY_RE.test(e.key) ? e.key : null;
    const until = finite(e.until);
    const at = finite(e.at);
    if (!key || until === undefined || at === undefined || !open(key)) continue;
    if (!(at < until && until <= at + LATER_MAX_MS)) continue;
    if (until < now - 24 * 60 * 60 * 1000) continue;
    byKey.delete(key);
    byKey.set(key, { key, until, at });
  }
  let out = [...byKey.values()];
  if (out.length > LATER_MAX_ENTRIES) {
    const drop = new Set([...out].sort((a, b) => a.until - b.until).slice(0, out.length - LATER_MAX_ENTRIES));
    out = out.filter((e) => !drop.has(e));
  }
  return out;
}

// ─── Containment ────────────────────────────────────────────────────────────────

/**
 * Refuse a symlinked record file, a `state/` directory that resolves outside the vault, and, for a
 * member Super, a `state/.super/` or `state/.super/members/` that is a link or resolves anywhere
 * but where it stands (lstat + realpath-contain). `create`: a write may make the members folder
 * (0700) first; a read never does.
 */
async function assertContained(contextRoot: string, id: SuperId = 'main', create = false): Promise<string> {
  const path = superRecordPath(contextRoot, id);
  const stateDir = join(contextRoot, 'state');
  let realRoot: string;
  let realDir: string;
  try {
    realRoot = await fsp.realpath(contextRoot);
  } catch {
    throw new SuperStoreRefused('outside', 'the vault has no state directory');
  }
  // A brain cloned from GitHub may have no `state/` at all (git keeps no empty folder): a read
  // finds no record, a write makes the folder. Only a truly absent path qualifies (lstat ENOENT);
  // a dangling or outside link is still refused below.
  const stateLstat = await fsp.lstat(stateDir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (stateLstat === null) {
    if (!create) return path;
    await fsp.mkdir(stateDir).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
  }
  try {
    realDir = await fsp.realpath(stateDir);
  } catch {
    throw new SuperStoreRefused('outside', 'state/ resolves outside the vault');
  }
  if (realDir !== join(realRoot, 'state')) throw new SuperStoreRefused('outside', 'state/ resolves outside the vault');
  if (id !== 'main') {
    for (const rel of [join('state', '.super'), MEMBER_SUPER_DIR]) {
      const dir = join(contextRoot, rel);
      let st: Awaited<ReturnType<typeof fsp.lstat>>;
      try { st = await fsp.lstat(dir); } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        if (!create) return path;
        await fsp.mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
        st = await fsp.lstat(dir);
      }
      if (st.isSymbolicLink() || !st.isDirectory()) throw new SuperStoreRefused('symlink', `${rel} is not a plain folder; refusing it`);
      const real = await fsp.realpath(dir);
      if (real !== join(realRoot, rel)) throw new SuperStoreRefused('outside', `${rel} resolves outside the vault`);
    }
  }
  const name = id === 'main' ? '.super-agent.json' : `members/${memberOfSuperId(id)}.json`;
  try {
    const st = await fsp.lstat(path);
    if (st.isSymbolicLink()) throw new SuperStoreRefused('symlink', `${name} is a symlink; refusing it`);
    if (!st.isFile()) throw new SuperStoreRefused('symlink', `${name} is not a file; refusing it`);
    if (st.size > MAX_FILE_BYTES) throw new SuperStoreRefused('too_large', `${name} is too large`);
  } catch (err) {
    if (err instanceof SuperStoreRefused) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return path;
}

/** A record as it belongs to `id`: a member's always names its own member (whatever the file
 *  says), main's never names one. */
function ownedBy(state: SuperState, id: SuperId): SuperState {
  const member = memberOfSuperId(id);
  if (member === null) {
    if (state.member !== undefined) delete state.member;
    // Main's stage never shows a member's cards (plan r4 K4), save the Super's own Scorecard
    // (plan super-yildiz D8: its head chip opens it).
    const foreignCard = (c: SuperContainer) => c.kind === 'member' && c.ref !== MAIN_MEMBER_CARD_REF;
    if (state.containers.some(foreignCard)) {
      const gone = new Set(state.containers.filter(foreignCard).map((c) => c.id));
      state.containers = state.containers.filter((c) => !gone.has(c.id));
      state.groups = state.groups.map((g) => ({ ...g, cards: g.cards.filter((k) => !gone.has(k)) })).filter((g) => g.cards.length > 0);
    }
    return state;
  }
  state.member = member;
  return state;
}

/** The record on disk, sanitized, with no effect on the index. A record stamped for another Mac
 *  or another folder, or an unstamped one git tracks (`record-binding.ts`), reads as empty. */
async function loadSuperState(contextRoot: string, opts: SanitizeOpts, id: SuperId = 'main'): Promise<SuperState> {
  return (await loadSuperRecord(contextRoot, opts, id)).state;
}

/** A record file as parsed once per change: its JSON and whose it is. The verdict is fixed for one
 *  file stamp: `ownWrites` changes only with a write of ours (which changes the file, noted
 *  before its rename), and this process's binding never changes. Deep-frozen: shared. */
interface ParsedRecord { parsed: unknown; verdict: 'mine' | 'legacy' | 'foreign' | 'borrowed' | null }

async function loadSuperRecord(contextRoot: string, opts: SanitizeOpts, id: SuperId): Promise<{ state: SuperState; foreign: boolean; borrowed?: boolean }> {
  const path = await assertContained(contextRoot, id);
  let rec: ParsedRecord;
  try {
    // Read and parsed again only when the file changed (plan canli-veri-katmani C5); the
    // containment checks above ran first, on this call.
    rec = await readFileCached(path, `super-record\0${contextRoot}`, (text): ParsedRecord => {
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      return { parsed, verdict: parsed !== null ? bindingVerdict(parsed, text, contextRoot, path) : null };
    }, { freeze: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: ownedBy(emptySuperState(), id), foreign: false };
    throw err;
  }
  if (rec.verdict === 'foreign') return { state: ownedBy(emptySuperState(), id), foreign: true };
  // The owner's live record seen from a borrowed HOME (record-binding.ts `homeIsBorrowed`): empty
  // here, and never set aside or replaced (its write is refused in withSuperState).
  if (rec.verdict === 'borrowed') return { state: ownedBy(emptySuperState(), id), foreign: false, borrowed: true };
  // Sanitized on every read (it depends on the clock and the caller's options), into objects of
  // its own: nothing of the shared parse may reach a caller that mutates the state.
  return { state: ownedBy(detachShared(sanitizeSuperState(rec.parsed, opts)), id), foreign: false };
}

/** Replace every frozen (shared, cached) object reachable from `v` with a private copy. The
 *  sanitizer builds new objects almost everywhere; this makes "the state shares nothing with the
 *  cached parse" hold by construction, whichever field passes a raw object through. */
function detachShared<T>(v: T): T {
  if (!v || typeof v !== 'object') return v;
  if (Object.isFrozen(v)) return structuredClone(v) as T;
  for (const k of Object.keys(v as object)) {
    const child = (v as Record<string, unknown>)[k];
    if (child && typeof child === 'object') (v as Record<string, unknown>)[k] = detachShared(child);
  }
  return v;
}

/** Keep a foreign record beside the new one (`<file>.foreign-<time>`, ignored like the record)
 *  instead of overwriting it: it may be the owner's own, from a folder he moved. */
async function setAsideForeign(contextRoot: string, id: SuperId): Promise<void> {
  const path = superRecordPath(contextRoot, id);
  await fsp.rename(path, `${path}.foreign-${Date.now()}`).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
}

const isSuperId = (v: unknown): v is SuperId => v === 'main' || (typeof v === 'string' && v.startsWith(MEMBER_SUPER_PREFIX));

/**
 * The vault's record (main's, or `id`'s), sanitized. Absent → an empty state. A symlinked file →
 * SuperStoreRefused. `readSuperState(root, opts)` stays main's (every caller before Wave 2).
 *
 * A read takes no lock, so it can START before a write and FINISH after it holding the old
 * record. It refreshes the in-memory index only when nothing changed that super's entry while
 * it ran ({@link generation}): otherwise a slow `super state` racing the owner's Take back
 * would put `enabled: true` back in memory (children hidden from the notch again), or put a
 * cleared note back (a second message would carry it).
 */
export async function readSuperState(rootOrKey: string, idOrOpts?: SuperId | SanitizeOpts, maybeOpts: SanitizeOpts = {}): Promise<SuperState> {
  const { root: contextRoot, superId: id } = splitSuperRoot(rootOrKey, isSuperId(idOrOpts) ? idOrOpts : 'main');
  const opts: SanitizeOpts = isSuperId(idOrOpts) ? maybeOpts : (idOrOpts ?? {});
  const key = superKey(contextRoot, id);
  const startedAt = generation.get(key) ?? 0;
  const state = await loadSuperState(contextRoot, opts, id);
  if ((generation.get(key) ?? 0) === startedAt) indexState(key, state);
  return state;
}

/** What this process last wrote to each record, with the file's identity right after (taken from
 *  the temp file's own handle before its rename: a rename keeps the inode, size and mtime). */
const lastWrites = new Map<string, { text: string; ino: bigint; size: bigint; mtimeNs: bigint }>();

async function writeSuperState(contextRoot: string, state: SuperState, id: SuperId = 'main'): Promise<void> {
  const path = await assertContained(contextRoot, id, true);
  // Stamped with this Mac and this folder on every write; never in the state callers see.
  const text = `${JSON.stringify({ ...state, bound: currentBinding(contextRoot) }, null, 2)}\n`;
  // Measured in UTF-8 bytes, as the read's `st.size` is: never write what the read refuses.
  if (Buffer.byteLength(text, 'utf-8') > MAX_FILE_BYTES) throw new SuperStoreRefused('too_large', 'this change would make the Super record too large; nothing was written');
  // No write that changes nothing (plan canli-veri-katmani Decision 6): the same bytes this
  // process wrote last, and the file still the one it wrote (inode, size, mtime). Then the file
  // already holds exactly `text`. Another writer's rename changes the inode; ctime is not trusted.
  const prev = lastWrites.get(path);
  if (prev && prev.text === text) {
    const st = await fsp.lstat(path, { bigint: true }).catch(() => null);
    if (st && st.isFile() && st.ino === prev.ino && st.size === prev.size && st.mtimeNs === prev.mtimeNs) return;
  }
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let stamp: { ino: bigint; size: bigint; mtimeNs: bigint };
  const fh = await fsp.open(tmp, 'wx', 0o600);
  try {
    await fh.writeFile(text, 'utf-8');
    const st = await fh.stat({ bigint: true });
    stamp = { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs };
  } catch (err) {
    await fh.close().catch(() => {});
    await fsp.rm(tmp, { force: true }).catch(() => { /* already gone */ });
    throw err;
  }
  await fh.close();
  // Before the rename: a read that lands between the rename and this note would otherwise judge
  // our own new file (and the file cache would keep that verdict for its stamp).
  noteOwnWrite(path, text);
  try {
    await renameWithRetry(tmp, path);
  } catch (err) {
    lastWrites.delete(path);
    await fsp.rm(tmp, { force: true }).catch(() => { /* already gone */ });
    throw err;
  }
  lastWrites.set(path, { text, ...stamp });
}

const locks = new Map<string, Promise<unknown>>();

/** Run `fn` under one super's lock (main's is keyed by the vault root, as before). */
function withVaultLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(() => undefined, () => undefined);
  locks.set(key, settled);
  void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
  return run;
}

// ─── A phone never holds a Super child (hands-free sekmeler plan r8) ─────────

/** Thrown inside a write's callback by a caller that names a chat a phone holds (`adopt`,
 *  `resume`): nothing is written; the route answers `409 phone_held`. */
export class PhoneHeldError extends Error {
  constructor(readonly sessionId: string) { super('a remote screen holds this chat'); this.name = 'PhoneHeldError'; }
}

/** Is a chat held (or being opened) by a phone socket right now? agent-chat.ts registers it at
 *  load (a lib module never imports a route). Absent = nothing is phone-held. */
let phoneHoldsProbe: ((sessionId: string) => boolean) | null = null;
export function setPhoneHoldsProbe(fn: ((sessionId: string) => boolean) | null): void { phoneHoldsProbe = fn; }

/** The probe's answer; one that throws counts as held (fail closed). */
export function phoneHeld(sessionId: string): boolean {
  if (!phoneHoldsProbe) return false;
  try { return phoneHoldsProbe(sessionId); } catch { return true; }
}

/** The children a record ARMS: not ended, of an enabled record (the socket gate's reading). */
function armedChildren(s: SuperState): Set<string> {
  return s.enabled ? new Set(Object.keys(s.children).filter((k) => s.children[k].endedAt === undefined)) : new Set();
}

interface WriteBefore { armed: Set<string>; containers: Set<string>; notes: Record<string, SuperNote>; open: Set<string> }

function beforeWrite(s: SuperState): WriteBefore {
  return {
    armed: armedChildren(s),
    containers: new Set(s.containers.map((c) => c.id)),
    notes: { ...s.notes },
    open: new Set(s.queue.filter((q) => q.state !== 'done').map((q) => q.id)),
  };
}

/**
 * The record-side invariant: no child is ARMED by this write while a phone holds it. Every child
 * armed in `next` and not in `before` (an `endedAt` cleared, or `enabled` false→true over kept
 * children) that the probe calls phone-held is set back to ended, and what this write added for
 * it goes: its new cards, its new note, every open queue item about it. A card or note the
 * record already had stays. Mutates `next`; returns the demoted ids.
 */
function demotePhoneHeld(before: WriteBefore, next: SuperState): string[] {
  const demoted = [...armedChildren(next)].filter((id) => !before.armed.has(id) && phoneHeld(id));
  if (!demoted.length) return demoted;
  const now = Date.now();
  const gone = new Set<string>();
  for (const id of demoted) {
    next.children[id].endedAt = now;
    for (const c of next.containers) {
      if (before.containers.has(c.id)) continue;
      if ((c.kind === 'chat' && c.ref === id) || c.forChild === id) gone.add(c.id);
    }
    if (Object.prototype.hasOwnProperty.call(before.notes, id)) next.notes[id] = before.notes[id];
    else delete next.notes[id];
  }
  const ids = new Set(demoted);
  for (const q of next.queue) if (ids.has(q.sessionId) && q.state !== 'done') q.state = 'done';
  if (next.held) next.held = next.held.filter((h) => !ids.has(h.child));
  if (gone.size) {
    next.containers = next.containers.filter((c) => !gone.has(c.id));
    next.groups = next.groups.map((g) => ({ ...g, cards: g.cards.filter((c) => !gone.has(c)) }));
    next.view = viewWithout(next.view, gone);
  }
  return demoted;
}

/** Per super (its key), what the write in flight is about to make true: the socket gate reads it
 *  beside the index, so a phone open racing a hand-over write is judged by the record being written. */
const pendingArm = new Map<string, { enabled: boolean; children: Set<string> }>();

export interface UpdateOpts extends SanitizeOpts {
  /** Told which children the phone-held invariant ended in this write (none: not called). */
  onDemoted?: (ids: string[]) => void;
  /** Told which agenda lines added in THIS write were taken out again because the day archive
   *  failed and the pad, with its unarchived Done lines put back, would pass MAX_PAD. */
  onPadRefused?: (ids: string[]) => void;
}

/** One log line per path and error while the archive keeps failing (it is retried every write). */
const archiveLogged = new Set<string>();

/**
 * The archive hook (C4): every Done line of the loaded pad that the new one no longer holds,
 * whatever removed it (roll-off, `note drop`, `note clear`, a full pad's eviction), is appended
 * to its day file before the record is written. A failure is reported, never thrown, and never
 * cuts a line: the lines go back into the record; if that passes MAX_PAD, only lines new in this
 * write leave (newest first), with their `pad:<id>` marks, and the caller is told. Mutates `next`.
 */
async function archiveGoneDone(contextRoot: string, id: SuperId, beforePad: readonly SuperPadItem[], next: SuperState): Promise<string[]> {
  const kept = new Set((next.pad ?? []).map((p) => p.id));
  const gone = beforePad.filter((p) => p.section === 'done' && !kept.has(p.id));
  if (!gone.length) return [];
  try {
    await archiveDoneLines(contextRoot, id, gone);
    return [];
  } catch (err) {
    const where = superAgendaDaysDir(contextRoot, id);
    const msg = (err as Error).message;
    const logKey = `${where}\u0000${msg}`;
    if (!archiveLogged.has(logKey)) {
      archiveLogged.add(logKey);
      console.warn(`[super] ${where}: finished agenda lines were not archived, kept on the record: ${msg}`);
    }
    const order = new Map(beforePad.map((p, i) => [p.id, i]));
    let pad = [...gone, ...(next.pad ?? [])].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    const refused: string[] = [];
    if (pad.length > MAX_PAD) {
      const fresh = pad.filter((p) => !order.has(p.id)).sort((a, b) => b.at - a.at);
      for (const p of fresh) {
        if (pad.length <= MAX_PAD) break;
        refused.push(p.id);
        pad = pad.filter((x) => x.id !== p.id);
      }
    }
    next.pad = pad;
    if (refused.length && next.ownerMarks) {
      const marks = new Set(refused.map((r) => `pad:${r}`));
      next.ownerMarks = next.ownerMarks.filter((m) => !marks.has(m.key));
      if (!next.ownerMarks.length) delete next.ownerMarks;
    }
    return refused;
  }
}

/**
 * Read, change, sanitize and write ONE super's record as one step, under its lock. `fn` mutates the
 * draft (or returns a replacement); what it produces is sanitized again before it is written, so no
 * caller can persist a field a read would drop. Returns what was written.
 *
 * Every write keeps the phone-held invariant ({@link demotePhoneHeld}), whoever the caller is. A
 * member's record keeps naming its member; main's never names one.
 */
export function withSuperState(
  rootOrKey: string,
  idIn: SuperId,
  fn: (draft: SuperState) => SuperState | void,
  opts: UpdateOpts = {},
): Promise<SuperState> {
  const { root: contextRoot, superId: id } = splitSuperRoot(rootOrKey, idIn);
  const key = superKey(contextRoot, id);
  return withVaultLock(key, async () => {
    const { state: draft, foreign, borrowed } = await loadSuperRecord(contextRoot, opts, id);
    if (borrowed) throw new SuperStoreRefused('borrowed_home', 'this process runs under a HOME that is not its user\'s own; the Super record of this vault belongs to the app under the real HOME and is not changed from here');
    if (foreign) await setAsideForeign(contextRoot, id);
    const before = beforeWrite(draft);
    // `fn` mutates the draft in place: the archive hook diffs against this copy.
    const beforePad = (draft.pad ?? []).map((p) => ({ ...p }));
    const out = fn(draft) ?? draft;
    const demoted = demotePhoneHeld(before, out);
    const next = ownedBy(sanitizeSuperState(out, opts), id);
    const padRefused = await archiveGoneDone(contextRoot, id, beforePad, next);
    const mine = { enabled: next.enabled, children: new Set([...armedChildren(next)].map((cid) => cid.toLowerCase())) };
    pendingArm.set(key, mine);
    try {
      await writeSuperState(contextRoot, next, id);
      noteSuperState(contextRoot, next, id);
    } finally {
      if (pendingArm.get(key) === mine) pendingArm.delete(key);
    }
    if (demoted.length) opts.onDemoted?.(demoted);
    if (padRefused.length) opts.onPadRefused?.(padRefused);
    return next;
  });
}

/** Main's record, as every caller before Wave 2 writes it ({@link withSuperState} with `main`). */
export function updateSuperState(
  contextRoot: string,
  fn: (draft: SuperState) => SuperState | void,
  opts: UpdateOpts = {},
): Promise<SuperState> {
  return withSuperState(contextRoot, 'main', fn, opts);
}

// ─── The in-memory index (D4b, D16, D17) ─────────────────────────────────────

interface IndexEntry {
  /** The resolved context root and the super this entry is. */
  root: string;
  superId: SuperId;
  session: string | null;
  enabled: boolean;
  children: Set<string>;
  /** A request from main Super is open on this record (the restart fallback of a turn's origin). */
  mainOpen: boolean;
  /** When the last open request closed (memory only): a turn that closed it with `super team done`
   *  still ends as main's work after a restart. */
  mainClosedAt?: number;
  /** The live children `super delegate` started (never the owner's adopted chats). */
  delegated: Set<string>;
  /** Every child `super delegate` started (live or ended), with the MCP servers it runs with. */
  leanMcp: Map<string, string[]>;
  /** Children `super end` closed: a NEW process of one is the owner reopening it. */
  ended: Set<string>;
  /** The worktree `super delegate --worktree` made for a child (live or ended), by its pin. */
  worktrees: Map<string, string>;
  /** Children marked as the project's first read (live or ended): their spawn is the server's. */
  firstReads: Set<string>;
  /** First-read children that run right now (not ended, row working/asking/waiting; C16). */
  firstReadsRunning: Set<string>;
  /** Children started with `delegate --job sleep` (live or ended). */
  sleeps: Set<string>;
  notes: Map<string, SuperNote>;
}

/** Keyed by {@link superKey}: main's entry under the resolved root, each member's beside it. */
const index = new Map<string, IndexEntry>();
/** Bumped by every change to a super's entry (a write, a note cleared in memory). A read that
 *  saw a different value when it started is older than the index and is not indexed. */
const generation = new Map<string, number>();

/** One super's {@link generation} now: a reader that keeps what it read compares it before and
 *  after, so a slow read never replaces a newer record it kept (inbox.ts `readHead`). */
export function superGeneration(rootOrKey: string): number {
  const { root, superId } = splitSuperRoot(rootOrKey);
  return generation.get(superKey(root, superId)) ?? 0;
}

/** Notes delivered and cleared in memory whose persist has not finished: key → session →
 *  the note that was delivered. Until that persist lands, disk still holds the note, so NO
 *  index of the vault — a read, another locked write that loaded it, the boot prime — may put
 *  it back (it would ride a second message, D17). Filtering every path is consistent with disk:
 *  the persist deletes exactly that value, whoever wrote it. */
const clearing = new Map<string, Map<string, SuperNote>>();

function indexState(key: string, state: SuperState): void {
  const pending = clearing.get(key);
  const notes = new Map(Object.entries(state.notes));
  if (pending) for (const [sid, note] of pending) if (notes.get(sid) === note) notes.delete(sid);
  const { root, superId } = parseSuperKey(key);
  const was = index.get(key);
  const mainOpen = state.queue.some((q) => q.kind === 'request' && q.state !== 'done');
  const mainClosedAt = was?.mainOpen && !mainOpen ? Date.now() : was?.mainClosedAt;
  index.set(key, {
    root,
    superId,
    session: state.session,
    enabled: state.enabled,
    mainOpen,
    ...(mainClosedAt !== undefined ? { mainClosedAt } : {}),
    // An ended child is history, not a child: no events, the notch shows it if reopened.
    children: new Set(Object.keys(state.children).filter((k) => state.children[k].endedAt === undefined)),
    delegated: new Set(Object.keys(state.children).filter((k) => state.children[k].endedAt === undefined && !state.children[k].adopted)),
    leanMcp: new Map(Object.keys(state.children).filter((k) => !state.children[k].adopted).map((k) => [k, state.children[k].mcp ?? []])),
    ended: new Set(Object.keys(state.children).filter((k) => state.children[k].endedAt !== undefined)),
    worktrees: new Map(Object.keys(state.children).flatMap((k) => { const w = state.children[k].worktree; return w ? [[k, w] as [string, string]] : []; })),
    firstReads: new Set(Object.keys(state.children).filter((k) => state.children[k].firstRead === true)),
    sleeps: new Set(Object.keys(state.children).filter((k) => state.children[k].sleep === true)),
    firstReadsRunning: new Set(Object.keys(state.children).filter((k) => {
      const c = state.children[k];
      return c.firstRead === true && c.endedAt === undefined && (c.row === 'working' || c.row === 'asking' || c.row === 'waiting');
    })),
    notes,
  });
}

function bump(key: string): void {
  generation.set(key, (generation.get(key) ?? 0) + 1);
}

/** Make one super's in-memory entry this record — authoritative: the record was just WRITTEN,
 *  so any read still in flight is now older than it. Only for a record already on disk. */
export function noteSuperState(rootOrKey: string, state: SuperState, idIn: SuperId = 'main'): void {
  const { root: contextRoot, superId: id } = splitSuperRoot(rootOrKey, idIn);
  const key = superKey(contextRoot, id);
  bump(key);
  indexState(key, state);
}

/** The member records of a vault on disk (their slugs), sorted; none when the folder is missing,
 *  a link or unreadable (a refused folder is never read). */
export async function listMemberSupers(contextRoot: string): Promise<string[]> {
  const dir = join(contextRoot, MEMBER_SUPER_DIR);
  try {
    for (const rel of [join('state', '.super'), MEMBER_SUPER_DIR]) {
      const st = await fsp.lstat(join(contextRoot, rel));
      if (st.isSymbolicLink() || !st.isDirectory()) return [];
    }
    const names = await fsp.readdir(dir);
    return names.filter((n) => n.endsWith('.json') && !n.endsWith('.read-marks.json'))
      .map((n) => n.slice(0, -'.json'.length)).filter(okMember).sort();
  } catch { return []; }
}

/** At server boot, before the first registry event: load every vault's records, main's and each
 *  member's (`state/.super/members/*.json`), so a member session resolves after a restart. A
 *  refused or unreadable one is indexed as empty (the mode is simply off there). */
export async function primeSuperIndex(contextRoots: readonly string[], opts: SanitizeOpts = {}): Promise<void> {
  const prime = async (root: string, id: SuperId) => {
    const key = superKey(root, id);
    const startedAt = generation.get(key) ?? 0;
    let state: SuperState;
    try { state = await loadSuperState(root, opts, id); } catch { state = ownedBy(emptySuperState(), id); }
    if ((generation.get(key) ?? 0) === startedAt) indexState(key, state);
  };
  await Promise.all(contextRoots.map(async (root) => {
    const members = await listMemberSupers(root);
    await Promise.all([prime(root, 'main'), ...members.map((m) => prime(root, superIdOfMember(m)))]);
  }));
}

/** One super's entry as the index holds it. */
export interface SuperIndexEntry { session: string | null; enabled: boolean; children: ReadonlySet<string> }
const EMPTY_ENTRY = (): SuperIndexEntry => ({ session: null, enabled: false, children: new Set() });

/**
 * Every super of the vault the index knows: main's entry ALWAYS (empty when none), and each
 * member's that has a record. Ordered main first.
 */
export function superIndex(rootOrKey: string): Map<SuperId, SuperIndexEntry> {
  const root = resolve(splitSuperRoot(rootOrKey).root);
  const out = new Map<SuperId, SuperIndexEntry>();
  const main = index.get(root);
  out.set('main', main ? { session: main.session, enabled: main.enabled, children: main.children } : EMPTY_ENTRY());
  for (const e of index.values()) {
    if (e.root !== root || e.superId === 'main') continue;
    out.set(e.superId, { session: e.session, enabled: e.enabled, children: e.children });
  }
  return out;
}

/** One super's entry (main's by default); an empty one when the index has none. */
export function superEntry(rootOrKey: string, idIn: SuperId = 'main'): SuperIndexEntry {
  const { root, superId } = splitSuperRoot(rootOrKey, idIn);
  return superIndex(root).get(superId) ?? EMPTY_ENTRY();
}

/** The key of a super ref (null stays null): what every per-super map of the inbox is keyed by. */
export function keyOfRef(ref: SuperRef | null): string | null {
  return ref ? superKey(ref.root, ref.superId) : null;
}

/** Forget one super's in-memory entry (a member record retired or turned off): its keys die with it. */
export function dropSuperIndex(contextRoot: string, id: SuperId): void {
  if (id === 'main') return;
  const key = superKey(contextRoot, id);
  index.delete(key);
  generation.delete(key);
  clearing.delete(key);
  pendingArm.delete(key);
}

/** Every super ref the index knows of one vault, main first. */
export function supersOf(contextRoot: string): SuperRef[] {
  const root = resolve(splitSuperRoot(contextRoot).root);
  return [...superIndex(root).keys()].map((superId) => ({ root, superId }));
}

/** A super of some vault: its root (resolved) and its id. */
export interface SuperRef { root: string; superId: SuperId }

/** The root of a ref when it is main's, else null (the callers that stay main-only until A2). */
export function mainRootOf(ref: SuperRef | null): string | null {
  return ref && ref.superId === 'main' ? ref.root : null;
}

/** THE resolver of a super's OWN session (handed over or parked): which vault and which super. */
export function superOfSession(sessionId: string): SuperRef | null {
  if (!sessionId) return null;
  for (const e of index.values()) if (e.session === sessionId) return { root: e.root, superId: e.superId };
  return null;
}

/** A super whose record holds an open request from main Super (memory only; false when unknown). */
export function superHasOpenMainRequest(rootOrKey: string, idIn: SuperId = 'main', now = Date.now()): boolean {
  const { root, superId } = splitSuperRoot(rootOrKey, idIn);
  const e = index.get(superKey(resolve(root), superId));
  if (!e) return false;
  // Closed within the last turn's reach (`super team done` mid-turn): still main's work.
  return e.mainOpen || (e.mainClosedAt !== undefined && now - e.mainClosedAt < MAIN_CLOSED_GRACE_MS);
}
/** How long after main's last request closed an unknown turn still reads as main's work. */
export const MAIN_CLOSED_GRACE_MS = 10 * 60_000;

/** THE resolver of a recorded LIVE child (handed over or not): the super that owns it. */
export function superOfChild(sessionId: string): SuperRef | null {
  if (!sessionId) return null;
  for (const e of index.values()) if (e.children.has(sessionId)) return { root: e.root, superId: e.superId };
  return null;
}

/** Does the Super whose session is `sessionId` have a first read running right now (C16)? From
 *  the index only: what its record said at its last read or write. */
export function superFirstReadRunning(sessionId: string): boolean {
  if (!sessionId) return false;
  for (const e of index.values()) if (e.session === sessionId && e.firstReadsRunning.size > 0) return true;
  return false;
}

/** Is `sessionId` a child some super record marks as a sleep job? Live or ended; no disk access. */
export function isSleepChild(sessionId: string): boolean {
  if (!sessionId) return false;
  for (const e of index.values()) if (e.sleeps.has(sessionId)) return true;
  return false;
}

/** Is `sessionId` a child some super record marks as the first read (C15a)? Live or ended. */
export function isFirstReadChild(sessionId: string): boolean {
  if (!sessionId) return false;
  for (const e of index.values()) if (e.firstReads.has(sessionId)) return true;
  return false;
}

/**
 * The worktree the server made for a delegated child (`super delegate --worktree`), or null. The
 * child is told to `cd` there, a move no frame reports, so this is where it works: read by the
 * grant writer (inbox.ts `grantCtx`), which still accepts it only inside the project's roots.
 */
export function childWorktree(sessionId: string): string | null {
  if (!sessionId) return null;
  for (const e of index.values()) {
    const w = e.worktrees.get(sessionId);
    if (w) return w;
  }
  return null;
}

/** The super whose record names `sessionId` an ENDED child, or null. */
export function superOfEnded(sessionId: string): SuperRef | null {
  if (!sessionId) return null;
  for (const e of index.values()) if (e.ended.has(sessionId)) return { root: e.root, superId: e.superId };
  return null;
}

/** The super whose record names child `ref` (live or ended), by its whole id or, from `min`
 *  characters, by the start of exactly one super's children. */
export function superHoldingChild(ref: string, min: number): SuperRef | null {
  const whole = superOfChild(ref) ?? superOfEnded(ref);
  if (whole || ref.length < min) return whole;
  const hits = [...index.values()].filter((e) => [...e.children, ...e.ended].some((id) => id.startsWith(ref)));
  return hits.length === 1 ? { root: hits[0].root, superId: hits[0].superId } : null;
}

/** Is `sessionId` some super's recorded session (main's or a member's, handed over or parked)? */
export function isSuperSessionId(sessionId: string): boolean {
  return superOfSession(sessionId) !== null;
}

/** A recorded child of a super that is on RIGHT NOW (D16: the owner is not pinged). */
export function isSuperChild(sessionId: string): boolean {
  for (const e of index.values()) if (e.enabled && e.children.has(sessionId)) return true;
  return false;
}

/**
 * THE gate for "a child while handed over" (any super of any vault, ids compared case-blind): the
 * index (not ended children of an enabled record) OR the write in flight's pending entry. A
 * take-back flips the index only after its commit, so a stale "on" fails closed.
 */
export function isHandedOverChild(sessionId: string): boolean {
  return handedOverChildRoot(sessionId) !== null;
}

/** The super (resolved root and id) whose handed-over record names `sessionId` a child — the
 *  index or the write in flight — or null. Case-blind. */
export function handedOverChildRoot(sessionId: string): SuperRef | null {
  const id = sessionId.toLowerCase();
  if (!id) return null;
  for (const e of index.values()) {
    if (!e.enabled) continue;
    for (const c of e.children) if (c.toLowerCase() === id) return { root: e.root, superId: e.superId };
  }
  for (const [key, p] of pendingArm) if (p.enabled && p.children.has(id)) return parseSuperKey(key);
  return null;
}

/**
 * The MCP servers a child `super delegate` started runs with (orchestration plan r5 D14), from
 * its record: [] = none. Null = not such a child (the owner's adopted chats, a super, any other
 * chat). Handed over or not, live or ended: a delegated child is lean for its whole life,
 * whichever window or reload spawns it (the server decides, never the URL alone). Any super's.
 */
export function delegatedChildMcp(sessionId: string): string[] | null {
  if (!sessionId) return null;
  for (const e of index.values()) { const m = e.leanMcp.get(sessionId); if (m) return [...m]; }
  return null;
}

/** A child `super delegate` started, of a super that is on right now (never an adopted chat of
 *  the owner's): what the done-child park backstop may park (orchestration plan r5 D13). */
export function isDelegatedSuperChild(sessionId: string): boolean {
  for (const e of index.values()) if (e.enabled && e.delegated.has(sessionId)) return true;
  return false;
}

/** The note `sessionId`'s next owner message carries, read from memory (never from disk on the
 *  per-message path, D17). */
export function peekSuperNote(sessionId: string): SuperNote | null {
  for (const e of index.values()) {
    const n = e.notes.get(sessionId);
    if (n) return n;
  }
  return null;
}

/**
 * A note was delivered: forget it in memory at once (so a second message cannot carry it),
 * then persist. Only the note that was DELIVERED is cleared — a different one written
 * meanwhile (Take back while the hand-over note was riding) stays. Main's record (only a
 * hand-over writes notes).
 *
 * Nothing that could still hold the delivered note may index it: a read already in flight sees
 * the generation move, and every index taken before the persist lands (a read, another locked
 * write, the boot prime) is filtered through the `clearing` set.
 */
export async function clearSuperNote(contextRoot: string, sessionId: string, delivered: SuperNote, opts: SanitizeOpts = {}): Promise<void> {
  const key = superKey(contextRoot);
  const notes = index.get(key)?.notes;
  if (notes?.get(sessionId) === delivered) notes.delete(sessionId);
  let pending = clearing.get(key);
  if (!pending) { pending = new Map(); clearing.set(key, pending); }
  pending.set(sessionId, delivered);
  bump(key);
  try {
    await updateSuperState(contextRoot, (s) => { if (s.notes[sessionId] === delivered) delete s.notes[sessionId]; }, opts);
  } finally {
    if (pending.get(sessionId) === delivered) pending.delete(sessionId);
    if (pending.size === 0 && clearing.get(key) === pending) clearing.delete(key);
  }
}

/** Tests only. */
export function resetSuperIndex(): void {
  index.clear();
  generation.clear();
  clearing.clear();
  locks.clear();
  pendingArm.clear();
  lastWrites.clear();
}

/** A request's relayed owner message (C5), re-validated whole, or nothing. */
/** A finished hand-off's words: enough for the lines that still name the job. */
const shortOwner = (raw: unknown): unknown => (isRecord(raw) && typeof raw.own === 'string' ? { ...raw, own: raw.own.slice(0, 600) } : raw);

function cleanRelayedOwner(raw: unknown): { owner?: NonNullable<SuperQueueItem['owner']> } {
  if (!raw || typeof raw !== 'object') return {};
  const o = raw as Record<string, unknown>;
  const s = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
  const ref = s(o.ref, 6);
  const turn = s(o.turn, 128);
  // His whole message (a long voice note too): over a smaller cap the job would arrive without his words.
  const own = s(o.own, OWNER_TEXT_MAX_CHARS);
  const at = s(o.at, 40);
  const via = o.via === 'composer' || o.via === 'phone' || o.via === 'telegram' || o.via === 'slack' ? o.via : null;
  if (!ref || !/^[0-9a-z]{6}$/.test(ref) || !turn || !own || !at || Number.isNaN(Date.parse(at)) || !via) return {};
  return { owner: { ref, turn, via, own, at, vault: s(o.vault, 4096) ?? '', session: s(o.session, 256) ?? '' } };
}

/** C11: a job's context as the record may keep it; anything off-shape is dropped, never widened. */
export function sanitizeJobContext(raw: unknown): JobContext | undefined {
  if (!isRecord(raw)) return undefined;
  const clean = (t: unknown, max: number): string => typeof t === 'string' ? t.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
  const out: JobContext = { pictures: [] };
  if (isRecord(raw.origin) && typeof raw.origin.ref === 'string' && MSG_REF_RE.test(raw.origin.ref)) {
    const at = finite(raw.origin.at);
    if (at !== undefined) out.origin = { ref: raw.origin.ref, at, words: clean(raw.origin.words, 300) };
  }
  if (Array.isArray(raw.pictures)) {
    out.pictures = [...new Set(raw.pictures.filter((x: unknown): x is string => typeof x === 'string' && x.startsWith('/') && x.length <= 1024 && !/[\u0000-\u001f]/.test(x) && x.includes('/tmp/agent-drops/')))].slice(0, 8);
  }
  const pol = raw.policy;
  if (isRecord(pol) && typeof pol.model === 'string' && typeof pol.effort === 'string'
    && (pol.allowedBy === 'flags' || pol.allowedBy === 'risk' || pol.allowedBy === 'full' || pol.allowedBy === 'words')) {
    const grants = Array.isArray(pol.grants) ? pol.grants.flatMap((g) => {
      if (!isRecord(g) || typeof g.ref !== 'string' || !MSG_REF_RE.test(g.ref)) return [];
      const at = finite(g.at);
      const words = clean(g.words, 300);
      return at === undefined || !words ? [] : [{ ref: g.ref, words, at }];
    }).slice(-4) : [];
    out.policy = {
      model: clean(pol.model, 80), effort: clean(pol.effort, 16), allowedBy: pol.allowedBy, grants,
      ...((JOB_RISKS as readonly unknown[]).includes(pol.risk) ? { risk: pol.risk as JobRisk } : {}),
    };
  }
  return out.origin || out.pictures.length || out.policy ? out : undefined;
}

/** Why the app closed a child (`SuperQueueItem.stopped`), re-checked: an unknown reason drops it. */
function cleanStopped(raw: unknown): { stopped?: SuperStopped } {
  if (!isRecord(raw) || !oneOf(STOP_WHYS, raw.why)) return {};
  if (!isRecord(raw.step)) return { stopped: { why: raw.why } };
  const id = typeof raw.step.id === 'string' && /^h[0-9a-z]{6,24}$/.test(raw.step.id) ? raw.step.id : undefined;
  const what = stripControls(cap(raw.step.what, 160) ?? '').trim();
  return { stopped: { why: raw.why, step: { ...(id ? { id } : {}), ...(what ? { what } : {}) } } };
}

/** A step card's record (K4, step-card.ts), re-checked whole: a command no card may show, or an
 *  answer of the wrong shape, drops the step (the card then grants nothing), never widens it. */
function cleanAskStep(raw: unknown): { step?: AskStep } {
  if (!isRecord(raw) || typeof raw.command !== 'string' || typeof raw.label !== 'string') return {};
  const command = raw.command;
  if (!command || command.length > MAX_OUTWARD || /[\u0000-\u001f\u007f]/.test(command) || !cardCovers(command).ok) return {};
  const label = askLine(raw.label);
  if (!label || label !== raw.label || [...label].length > 60) return {};
  const step: AskStep = { command, label };
  const ok = raw.ok;
  if (isRecord(ok) && finite(ok.at) !== undefined && (ok.by === 'tap' || ok.by === 'words')) {
    step.ok = { at: ok.at as number, by: ok.by, ...(typeof ok.ref === 'string' && MSG_REF_RE.test(ok.ref) ? { ref: ok.ref } : {}) };
  }
  if (raw.no === true && !step.ok) step.no = true;
  if (finite(raw.used) !== undefined) step.used = raw.used as number;
  return { step };
}
