import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import matter from 'gray-matter';
import {
  merge3Bodies,
  unionChangelog,
  splitSections,
  joinSections,
  type SectionBlock,
} from '../task-backend/merge.js';
import { unionTaskMap, type TaskMapEntry } from '../task-backend/sync-state.js';
import { TASKS_MAP_REL } from '../task-backend/paths.js';
import { PEOPLE_JSON_REL, PEOPLE_SCHEMA_VERSION } from '../people-store.js';
import { inspectJsonArray } from '../json-file.js';
import { addPath, indexPaths, readOursTheirsBase, takeSide, unmergedStages } from './git.js';
import { isPatternShim } from '../patterns.js';
import { loadStatuses } from '../overrides.js';
import { DEFAULT_STATUSES, pickMergedStatus, type StatusDef } from '../task-status.js';
import { foreignText, parseWhiteboard, serializeWhiteboard, type Whiteboard } from '../whiteboards/format.js';
import { mergeBoardElements, stripTombstones, unionLedgers } from '../whiteboards/merge.js';
import { mergeGroupOrderJson } from '../whiteboards/group-order.js';
import { mergeCommentsJson } from '../whiteboards/comments.js';
import { GUEST_TEXT_KEY, readGuestMarks } from '../whiteboards/recall-text.js';
import { parkConflictCopy } from '../agents/agent-sync.js';
import { WhiteboardCorruptError } from '../whiteboards/errors.js';
import {
  boardSpecToFile,
  parseBoardText,
  serializeBoardSpec,
  validateBoardSpec,
  type BoardSpec,
  type Card,
} from '../lab/boards.js';
import { compact, findOverlaps } from '../lab/grid.js';
import { withFileLockSync } from '../file-lock.js';
import {
  LEARNED_RULES_VIEW_REL,
  PROJECT_RULES_VIEW_REL,
  RULES_JSON_REL,
  memberStoreRef,
  mergeRulesStores,
  parseStore,
  personStoreRefUnchecked,
  projectStoreRef,
  writeStore,
} from '../rules-store.js';
import { MEMORY_TAGS_REL, mergeMemoryTags } from '../memory-tags.js';
import { RECORDS_REL, parseRecords, type RecordEvent } from '../records-store.js';

/**
 * Deterministic merge engine for the brain-repo sync engine — see
 * `skill-sync/references/merge-rules.md` for the full table this implements.
 * Reuses `task-backend/merge.ts` (`merge3Bodies`/`unionChangelog`/section
 * split-join) rather than re-implementing 3-way prose merge.
 */

export type MergeClass =
  | 'changelog-json'
  | 'releases-json'
  | 'config-json'
  | 'people-json'
  | 'tasks-map-json'
  | 'task-md'
  | 'knowledge-md'
  | 'feature-md'
  | 'taxonomy-json'
  /** `state/.task-objections.json`: union by objection id (mergeTaskObjectionsJson). */
  | 'task-objections-json'
  /** `whiteboards/<slug>/<slug>.excalidraw.md` — element-level merge (whiteboard D13). */
  | 'whiteboard-md'
  /** `whiteboards/.groups.json`: the explorer's group order, ours first (mergeGroupOrderJson). */
  | 'whiteboard-group-order'
  /** `whiteboards/<slug>/<slug>.comments.json`: record by record (mergeCommentsJson). */
  | 'whiteboard-comments'
  /** `lab/boards/*.md`: union of cards by id (mergeLabBoard). `lab/blocks/*.md` stays on the prose path. */
  | 'lab-board'
  /** `agents/*.md`, `automations/*.md` (AI Team v2 B1-8): never blended. Same id: the owner's copy
   *  (later `updated` between two machines of one login), the incoming copy anywhere else; two ids:
   *  the incoming file keeps the slug, ours is parked and comes back renamed (mergeAgentManifest). */
  | 'agent-manifest'
  /** `agents/.active/*.json`: later `since` wins, tie → lower machine id (mergeAgentActive). */
  | 'agent-active'
  /** A file under `automations/output/<slug>/` or `automations/threads/<slug>/`: an add/add parks
   *  ours beside the renamed agent; an edit of a shared file takes the prose path. */
  | 'agent-file'
  | 'other'
  /** `core/RULES.json` (learning loop C2): union of records by id, events by eid (mergeRulesJson). */
  | 'rules-json'
  | 'member-rules-json'
  /** `core/RULES.md` and the legacy `knowledge/patterns/learned-rules.md`: generated views, never merged: regenerated from the merged store. */
  | 'learned-rules-view'
  /** `people/<slug>/rules.json` (plan kural-yeri C3): one person's rules, merged by id and event like `core/RULES.json`, any slug, as data. */
  | 'person-rules-json'
  /** `people/<slug>/rules.md`: that person's generated view, regenerated from the merged store. */
  | 'person-rules-view'
  /** `core/memory-tags.json`: the tags sidecar, merged per id, newest `at` wins (tombstones included). */
  | 'memory-tags-json'
  /** `core/records.jsonl` (plan hafiza-yeni-yon D12): the live record events, a union by `eid` (mergeRecordsJsonl). */
  | 'records-jsonl'
  /**
   * An app's data file under the brain's `apps/` (app-veri-ortak K5): never text-merged. The
   * team's copy goes into the index AND the disk (one side, never a blend), so a push can never
   * carry mine over theirs; the exchange layer then puts mine back on disk, theirs in the
   * conflict store, the path `conflict`. A modify/delete keeps the side that was not deleted.
   */
  | 'app-data'
  /**
   * full-repo only: a file dreamcontext GENERATES outside `_dream_context/` (a pattern's
   * `.claude/commands/pattern-*.md` shim). Never a person's work, so never the owner's to settle: one side is taken (theirs, or the side that
   * was not deleted) and the merge commit regenerates it from the merged source
   * (`regenerateDerived`). Hand-written commands carry no marker and stay `code`.
   */
  | 'derived'
  /**
   * full-repo only: a real project/code file (anything NOT under `_dream_context/`).
   * NEVER semantically merged and NEVER deferred to the prose agent — a code
   * conflict is git's native 3-way markers for the human to resolve in their editor.
   */
  | 'code';

/** Classify a conflicted path (as reported by git — may carry an `_dream_context/` prefix in in-tree mode). */
export function classifyPath(relPath: string): MergeClass {
  const norm = relPath.replace(/\\/g, '/').replace(/^_dream_context\//, '');
  if (norm === 'core/CHANGELOG.json') return 'changelog-json';
  if (norm === 'core/RELEASES.json') return 'releases-json';
  if (norm === 'state/.config.json') return 'config-json';
  if (norm === PEOPLE_JSON_REL) return 'people-json';
  if (norm === 'core/taxonomy.json') return 'taxonomy-json';
  if (norm === TASKS_MAP_REL) return 'tasks-map-json';
  if (norm === RULES_JSON_REL) return 'rules-json';
  // A shared project member's rules (D1): merged as a rules store, by id and event.
  if (/^agents\/[a-z0-9][a-z0-9-]*\.rules\.json$/.test(norm)) return 'member-rules-json';
  if (norm === LEARNED_RULES_VIEW_REL || norm === PROJECT_RULES_VIEW_REL) return 'learned-rules-view';
  if (/^people\/[a-z0-9][a-z0-9-]{0,63}\/rules\.json$/.test(norm)) return 'person-rules-json';
  if (/^people\/[a-z0-9][a-z0-9-]{0,63}\/rules\.md$/.test(norm)) return 'person-rules-view';
  if (norm === MEMORY_TAGS_REL) return 'memory-tags-json';
  if (norm === RECORDS_REL) return 'records-jsonl';
  if (norm === 'state/.task-objections.json') return 'task-objections-json';
  if (/^state\/[^/]+\.md$/.test(norm)) return 'task-md';
  if (/^knowledge\/features\//.test(norm)) return 'feature-md';
  if (/^knowledge\//.test(norm)) return 'knowledge-md';
  if (/^whiteboards\/([^/]+)\/\1\.excalidraw\.md$/.test(norm)) return 'whiteboard-md';
  if (norm === 'whiteboards/.groups.json') return 'whiteboard-group-order';
  if (/^whiteboards\/([^/]+)\/\1\.comments\.json$/.test(norm)) return 'whiteboard-comments';
  if (/^lab\/boards\/[^/]+\.md$/.test(norm)) return 'lab-board';
  if (/^agents\/\.active\/[a-z0-9][a-z0-9-]*\.json$/.test(norm)) return 'agent-active';
  if (/^(?:agents|automations)\/[a-z0-9][a-z0-9-]*\.md$/.test(norm)) return 'agent-manifest';
  if (/^automations\/(?:output|threads)\/[a-z0-9][a-z0-9-]*\/[^/]+$/.test(norm)) return 'agent-file';
  return 'other';
}

function parseJsonArray(content: string): Record<string, unknown>[] {
  try {
    // Reads through a wrapper object too. A side whose CHANGELOG.json/
    // RELEASES.json was scaffolded as `{"entries": []}` would otherwise parse
    // to `[]` here and be UNIONED AWAY — a silent merge that drops that
    // machine's whole history rather than failing.
    const shape = inspectJsonArray(JSON.parse(content || '[]'));
    return shape.kind === 'invalid' ? [] : (shape.array as Record<string, unknown>[]);
  } catch {
    return [];
  }
}

function parseJsonObject(content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content || '{}');
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function unionStringArray(a: unknown, b: unknown): string[] {
  const arrA = Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  const arrB = Array.isArray(b) ? b.filter((x): x is string => typeof x === 'string') : [];
  return [...new Set([...arrA, ...arrB])];
}

// ─── state/.task-objections.json — union by id, field by field ───────────────

/**
 * Two machines objected, or one finished an objection the other started. Records are joined by
 * `id`; a record on both sides keeps the APPLIED side (the later `applied.at` when both are),
 * the union of their finished `steps`, and no `error` once applied. Two different applied
 * records for one task (two machines objected separately) are both kept: the task page reads
 * the newest (task-objection.ts `currentObjection`). Oldest first, like the file.
 */
export function mergeTaskObjectionsJson(_base: string, ours: string, theirs: string): { merged: string } {
  const byId = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const appliedAt = (r: Record<string, unknown>): string | null => {
    const a = r.applied as { at?: unknown } | null | undefined;
    return a && typeof a.at === 'string' ? a.at : null;
  };
  for (const rec of [...parseJsonArray(ours), ...parseJsonArray(theirs)]) {
    if (typeof rec.id !== 'string') continue;
    const prev = byId.get(rec.id);
    if (!prev) {
      byId.set(rec.id, rec);
      order.push(rec.id);
      continue;
    }
    const pa = appliedAt(prev);
    const ra = appliedAt(rec);
    const winner = pa && ra ? (ra > pa ? rec : prev) : pa ? prev : ra ? rec : prev;
    const merged: Record<string, unknown> = {
      ...winner,
      steps: unionStringArray(prev.steps, rec.steps),
    };
    // Superseded on either side stays superseded: a step error must not revive a replaced record.
    merged.error = merged.applied ? null
      : prev.error === 'superseded' || rec.error === 'superseded' ? 'superseded'
        : (prev.error ?? rec.error ?? null);
    byId.set(rec.id, merged);
  }
  const out = order.map((id) => byId.get(id)!);
  out.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  return { merged: JSON.stringify(out, null, 2) + '\n' };
}

// ─── core/CHANGELOG.json — set-union by fingerprint, LIFO ───────────────────

function changelogFingerprint(e: Record<string, unknown>): string {
  return JSON.stringify([e.date, e.type, e.scope, e.description]);
}

export function mergeChangelogJson(_base: string, ours: string, theirs: string): { merged: string } {
  const oursArr = parseJsonArray(ours);
  const theirsArr = parseJsonArray(theirs);
  const oursFp = new Set(oursArr.map(changelogFingerprint));
  const seenTheirs = new Set<string>();
  const theirsOnly = theirsArr.filter((e) => {
    const fp = changelogFingerprint(e);
    if (oursFp.has(fp) || seenTheirs.has(fp)) return false;
    seenTheirs.add(fp);
    return true;
  });
  const merged = [...theirsOnly, ...oursArr];
  merged.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  return { merged: `${JSON.stringify(merged, null, 2)}\n` };
}

// ─── core/RELEASES.json — union by version/id, field-merge on same key ─────

export function mergeReleasesJson(_base: string, ours: string, theirs: string): { merged: string } {
  const oursArr = parseJsonArray(ours);
  const theirsArr = parseJsonArray(theirs);
  const keyOf = (e: Record<string, unknown>) => String(e.version ?? e.id ?? JSON.stringify(e));

  const byKey = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  for (const e of oursArr) {
    const k = keyOf(e);
    byKey.set(k, e);
    order.push(k);
  }
  for (const e of theirsArr) {
    const k = keyOf(e);
    const existing = byKey.get(k);
    if (!existing) {
      byKey.set(k, e);
      order.push(k);
      continue;
    }
    const mergedEntry: Record<string, unknown> = { ...existing };
    for (const field of ['features', 'tasks', 'changelog']) {
      mergedEntry[field] = unionArrayValues(existing[field], e[field]);
    }
    for (const field of ['date', 'summary', 'status', 'breaking']) {
      const a = existing[field];
      mergedEntry[field] = a === undefined || a === '' || a === null ? e[field] : a;
    }
    byKey.set(k, mergedEntry);
  }
  const merged = order.map((k) => byKey.get(k)!);
  return { merged: `${JSON.stringify(merged, null, 2)}\n` };
}

function unionArrayValues(a: unknown, b: unknown): unknown[] {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  const seen = new Set(arrA.map((x) => JSON.stringify(x)));
  return [...arrA, ...arrB.filter((x) => !seen.has(JSON.stringify(x)))];
}


// ─── agents/.active/*.json — later `since` wins (B1-7) ───────────────────────

/** How far ahead of now a `since` may be and still count: a writer stamps at most now + 5 min. */
const ACTIVE_FUTURE_SLACK_MS = 5 * 60_000;

function parseActive(text: string, nowMs: number): { machine: string; since: number } | null {
  const o = parseJsonObject(text);
  const since = typeof o.since === 'string' ? Date.parse(o.since) : NaN;
  if (typeof o.machine !== 'string' || !o.machine || !Number.isFinite(since) || since > nowMs + ACTIVE_FUTURE_SLACK_MS) return null;
  return { machine: o.machine, since };
}

/** Same login, several machines: the later `since` wins, a tie goes to the lower machine id, and a
 *  side with no usable record loses. Never a handoff to the agent merge. */
export function mergeAgentActive(ours: string, theirs: string, now: Date = new Date()): { merged: string } {
  const o = parseActive(ours, now.getTime());
  const t = parseActive(theirs, now.getTime());
  if (!o) return { merged: theirs };
  if (!t) return { merged: ours };
  if (o.since !== t.since) return { merged: o.since > t.since ? ours : theirs };
  return { merged: o.machine <= t.machine ? ours : theirs };
}

// ─── agents/*.md, automations/*.md — never blended (B1-8) ────────────────────

function manifestFields(text: string): { id: string; owner: string | null; updated: number } | null {
  try {
    const data = (matter(text, {}).data ?? {}) as Record<string, unknown>;
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    const owner = typeof data.owner === 'string' && data.owner.trim() ? data.owner.trim() : null;
    // YAML reads an unquoted ISO stamp as a Date; a quoted one as text.
    const updated = data.updated instanceof Date ? data.updated.getTime() : typeof data.updated === 'string' ? Date.parse(data.updated) : NaN;
    return { id, owner, updated: Number.isFinite(updated) ? updated : 0 };
  } catch {
    return null;
  }
}

export type AgentManifestMerge =
  | { kind: 'take'; merged: string }
  /** Two creators, one slug: the incoming file keeps the path, ours must be parked. */
  | { kind: 'park-ours'; merged: string };

/**
 * One conflicted agent or automation manifest. Same `id`: on the owner's machine the local copy
 * wins, except that between two machines of the same login the later `updated` wins; on any other
 * machine the incoming copy wins (it is read-only there). Different ids (add/add): never merged.
 */
export function mergeAgentManifest(ours: string, theirs: string, login: string | undefined): AgentManifestMerge {
  const o = manifestFields(ours);
  const t = manifestFields(theirs);
  if (!o || !ours.trim()) return { kind: 'take', merged: theirs };
  if (!t || !theirs.trim()) return { kind: 'take', merged: ours };
  if (o.id && t.id && o.id !== t.id) return { kind: 'park-ours', merged: theirs };
  const same = (a: string | null, b: string | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const owner = o.owner ?? t.owner;
  if (!login || !same(owner, login)) return { kind: 'take', merged: theirs };
  if (same(t.owner, login) && t.updated > o.updated) return { kind: 'take', merged: theirs };
  return { kind: 'take', merged: ours };
}

// ─── state/.config.json — pack/platform union, peopleIdentity union ────────

export function mergeConfigJson(_base: string, ours: string, theirs: string): { merged: string } {
  const o = parseJsonObject(ours);
  const t = parseJsonObject(theirs);
  const merged: Record<string, unknown> = { ...t, ...o };
  // `people` was RETIRED in 0.23.0 (the roster lives in `people/people.json`,
  // which has its own union merge below). The spread above can resurrect the key
  // from a pre-0.23 teammate who has not migrated yet, so it is deleted
  // unconditionally — a ghost roster that nothing reads but `doctor` could
  // surface is worse than no key at all.
  delete merged.people;
  merged.packs = unionStringArray(o.packs, t.packs);
  merged.platforms = unionStringArray(o.platforms, t.platforms);
  const oIdentity = o.peopleIdentity && typeof o.peopleIdentity === 'object' ? (o.peopleIdentity as Record<string, unknown>) : {};
  const tIdentity = t.peopleIdentity && typeof t.peopleIdentity === 'object' ? (t.peopleIdentity as Record<string, unknown>) : {};
  merged.peopleIdentity = { ...tIdentity, ...oIdentity };
  // The agent-sync switch is ORed: one side turning it on turns it on, nothing writes it false.
  if (o.agentSync === true || t.agentSync === true) merged.agentSync = true;
  else delete merged.agentSync;
  return { merged: `${JSON.stringify(merged, null, 2)}\n` };
}

// ─── people/people.json — key-union roster, ours wins, emails unioned ──────

/**
 * The roster's own merge class (D16). Without it, moving the roster out of
 * `.config.json` would silently regress two machines adding different people
 * from a conflict-free union to a text conflict — the exact failure the config
 * union was written to prevent.
 *
 * Rules: `version` = max (a newer schema never downgrades), `people` = key
 * union, OURS wins on a collision (this machine's view of a person it also
 * knows), `emails` unioned per key (the one field two machines genuinely both
 * append to). Keys are emitted sorted so this agrees byte-for-byte with what
 * `writePeople` would have produced locally.
 *
 * NOTE: `people rm` has no tombstone — a teammate whose roster still lists the
 * removed person re-adds them on the next sync. Deliberate (D21): tombstones are
 * YAGNI for a file that changes a few times a year, and `people rm` says so.
 */
export function mergePeopleJson(ours: string, theirs: string): { merged: string } {
  const o = parseJsonObject(ours);
  const t = parseJsonObject(theirs);
  const versionOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const version = Math.max(versionOf(o.version), versionOf(t.version)) || PEOPLE_SCHEMA_VERSION;

  const oPeople = o.people && typeof o.people === 'object' && !Array.isArray(o.people)
    ? (o.people as Record<string, unknown>)
    : {};
  const tPeople = t.people && typeof t.people === 'object' && !Array.isArray(t.people)
    ? (t.people as Record<string, unknown>)
    : {};

  const people: Record<string, unknown> = {};
  for (const slug of [...new Set([...Object.keys(oPeople), ...Object.keys(tPeople)])].sort()) {
    const mine = oPeople[slug];
    const yours = tPeople[slug];
    const isObj = (v: unknown): v is Record<string, unknown> =>
      v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!isObj(mine)) {
      people[slug] = yours;
      continue;
    }
    if (!isObj(yours)) {
      people[slug] = mine;
      continue;
    }
    people[slug] = { ...yours, ...mine, emails: unionStringArray(mine.emails, yours.emails) };
  }
  return { merged: `${JSON.stringify({ version, people }, null, 2)}\n` };
}

// ─── core/taxonomy.json — union tag entries per facet ───────────────────────

export function mergeTaxonomyJson(_base: string, ours: string, theirs: string): { merged: string } {
  const o = parseJsonObject(ours);
  const t = parseJsonObject(theirs);
  const merged: Record<string, unknown> = { ...t, ...o };
  const oFacets = o.facets && typeof o.facets === 'object' ? (o.facets as Record<string, unknown>) : {};
  const tFacets = t.facets && typeof t.facets === 'object' ? (t.facets as Record<string, unknown>) : {};
  const facetKeys = new Set([...Object.keys(oFacets), ...Object.keys(tFacets)]);
  const mergedFacets: Record<string, string[]> = {};
  for (const key of facetKeys) {
    mergedFacets[key] = unionStringArray(oFacets[key], tFacets[key]);
  }
  merged.facets = mergedFacets;
  return { merged: `${JSON.stringify(merged, null, 2)}\n` };
}

// ─── state/.tasks-map.json — lossless union by remoteId, keyed on dcId (#204) ─

/**
 * The committed slug↔remoteId ledger deliberately syncs via git in full-repo
 * mode (brain-repo.ts) but had no merge class — a two-machine conflict on it
 * fell through to `mergeMarkdownDoc` (prose merge), which either mangled the
 * JSON or deferred it to the agent, leaving conflict markers in a file
 * `sync-state.ts` must be able to parse on every run. `unionTaskMap` (the
 * shared, tested primitive in `task-backend/sync-state.ts`) does the real
 * work; this just parses both sides and re-serializes.
 */
function parseTaskMapSide(content: string): TaskMapEntry[] {
  try {
    const parsed = JSON.parse(content || '[]');
    return Array.isArray(parsed) ? (parsed as TaskMapEntry[]) : [];
  } catch {
    return [];
  }
}

export function mergeTasksMapJson(_base: string, ours: string, theirs: string): { merged: string } {
  const merged = unionTaskMap([parseTaskMapSide(ours), parseTaskMapSide(theirs)]);
  return { merged: `${JSON.stringify(merged, null, 2)}\n` };
}

// ─── state/*.md (tasks) — furthest status wins + changelog union + body merge
//
// "Furthest" is `statusRank` over the project's status set (task-status.ts):
// pipeline order for live statuses, any terminal status beats a live one, done
// beats cancelled. A status this machine does NOT know is preserved and named
// in the merge (the unknown side comes from a machine carrying a newer
// `overrides/task.md`); two unknowns resolve by `updated_at`, then key — so the
// answer never depends on which machine runs the merge.

export interface MergeTaskMdOptions {
  /** The project's status set; defaults to the shipped four. */
  statuses?: readonly StatusDef[];
}

function extractChangelogEntries(body: string): string[] {
  const sections = splitSections(body);
  const cl = sections.find((s) => s.name.toLowerCase() === 'changelog');
  if (!cl) return [];
  const lines = cl.content.split('\n');
  const entries: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (/^###\s+/.test(line)) {
      if (current.some((l) => l.trim())) entries.push(current.join('\n').trim());
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.some((l) => l.trim())) entries.push(current.join('\n').trim());
  return entries.filter((e) => e.length > 0);
}

function renderChangelogEntries(entries: string[]): string {
  return entries.length > 0 ? `\n${entries.join('\n\n')}\n` : '\n';
}

type Parsed = matter.GrayMatterFile<string>;

export function mergeTaskMd(
  base: string,
  ours: string,
  theirs: string,
  opts: MergeTaskMdOptions = {},
): {
  merged: string;
  /**
   * Set ONLY on an add/add of two DISTINCT tasks (no common ancestor AND
   * differing `id:` dcId) — two people independently created a task under the
   * same name-derived slug. `merged` keeps the smaller-dcId side's raw text
   * verbatim at the original path; `sibling.content` is the other side's raw
   * text verbatim, for the caller to materialize at a re-slugged path. Smaller
   * dcId wins the bare slug so this agrees, by construction, with
   * `unionTaskMap`'s pass-2 collision walk (also dcId-ascending) — the map's
   * bare-slug winner and this file's keeper are always the same task, with no
   * cross-file lookup needed. `null` on every ordinary same-task merge.
   */
  sibling?: { content: string } | null;
  /** Both changed one section, or one field, each to something else: `merged` has one of the two. */
  clash?: boolean;
} {
  // With options, or gray-matter's cache answers the second read of a broken header with an empty one.
  const [baseParsed, oursParsed, theirsParsed] = [base, ours, theirs].map((text) => matter(text || '---\n---\n', {})) as [Parsed, Parsed, Parsed];

  const oursId = typeof oursParsed.data?.id === 'string' ? oursParsed.data.id : undefined;
  const theirsId = typeof theirsParsed.data?.id === 'string' ? theirsParsed.data.id : undefined;

  if (base.trim() === '' && oursId && theirsId && oursId !== theirsId) {
    const [keeper, sibling] = oursId < theirsId ? [ours, theirs] : [theirs, ours];
    return { merged: keeper, sibling: { content: sibling } };
  }

  const pick = pickMergedStatus(
    opts.statuses ?? DEFAULT_STATUSES,
    { status: oursParsed.data?.status, updated_at: oursParsed.data?.updated_at },
    { status: theirsParsed.data?.status, updated_at: theirsParsed.data?.updated_at },
  );

  const oursEntries = extractChangelogEntries(oursParsed.content);
  const theirsEntries = extractChangelogEntries(theirsParsed.content);
  const unioned = unionChangelog(oursEntries, theirsEntries);

  const bodyMerge = merge3Bodies(baseParsed.content, oursParsed.content, theirsParsed.content);
  const sections: SectionBlock[] = splitSections(bodyMerge.merged);
  const clIdx = sections.findIndex((s) => s.name.toLowerCase() === 'changelog');
  const clContent = renderChangelogEntries(unioned);
  if (clIdx >= 0) sections[clIdx] = { ...sections[clIdx], content: clContent };
  else sections.push({ name: 'Changelog', content: clContent });
  const mergedBody = joinSections(sections);

  const [b, o, t] = [baseParsed, oursParsed, theirsParsed].map((p) => p.data) as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  const mergedData: Record<string, unknown> = {};
  let clash = bodyMerge.conflictSections.some((name) => name.toLowerCase() !== 'changelog') || drops(baseParsed.content, oursParsed.content, theirsParsed.content, mergedBody);
  for (const key of new Set([...Object.keys(t), ...Object.keys(o)])) {
    const v = sameValue(o[key], b[key]) ? t[key] : o[key];
    if (v !== undefined) mergedData[key] = v;
    if (![t[key], b[key]].some((x) => sameValue(v, x)) && !sameValue(t[key], b[key]) && !/^(status|updated(_at)?)$/.test(key)) clash = true;
  }
  if (pick.status !== undefined) mergedData.status = pick.status;
  const merged = matter.stringify(mergedBody, mergedData);
  return { merged, sibling: null, clash };
}

// ─── whiteboards/<slug>/<slug>.excalidraw.md — element-level merge ───────────
//
// `whiteboards/.gitattributes` (`* merge=binary`) stops git from line-splicing two copies of
// an element, so every two-sided board edit lands here. Elements merge with the store's own
// rule (higher version, then lower nonce; tombstones travel as higher-version deletions), and
// an id only one side holds is decided by that side's purge ledger, else the ancestor (a purged
// tombstone stays gone); the ledgers union; frontmatter merges per key with 3-way semantics. An empty stage is an absent file, never a
// corrupt one. A side that does not parse is never written over: it goes to the agent.

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function mergeWhiteboardMd(base: string, ours: string, theirs: string): { merged: string | null; needsAgent: boolean } {
  // Delete versus modify: the side that still has the file wins, byte for byte.
  if (ours === '' && theirs !== '') return { merged: theirs, needsAgent: false };
  if (theirs === '' && ours !== '') return { merged: ours, needsAgent: false };

  const parseSide = (s: string): Whiteboard | null => (s.trim() === '' ? null : parseWhiteboard(s));
  let b: Whiteboard | null;
  let o: Whiteboard | null;
  let t: Whiteboard | null;
  try {
    o = parseSide(ours);
    t = parseSide(theirs);
  } catch (err) {
    if (err instanceof WhiteboardCorruptError) return { merged: null, needsAgent: true };
    throw err;
  }
  try {
    b = parseSide(base);
  } catch (err) {
    // A corrupt ancestor only costs the 3-way frontmatter rule its reference point.
    if (!(err instanceof WhiteboardCorruptError)) throw err;
    b = null;
  }
  if (!o || !t) return { merged: ours || theirs, needsAgent: false };

  const frontmatter: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(o.frontmatter), ...Object.keys(t.frontmatter)])) {
    const ov = o.frontmatter[key];
    const tv = t.frontmatter[key];
    const bv = b?.frontmatter[key];
    // Take the side that changed from base; ours when both did.
    const v = sameValue(ov, tv) ? ov : sameValue(ov, bv) ? tv : ov;
    if (v !== undefined) frontmatter[key] = v;
  }
  // Guest-text marks are add-only (wb-paylasim-yetki G10): the union of both sides, never the
  // 3-way rule, so a mark made on either copy survives. A mark coming back through a merge is
  // expected, not a bug.
  if (o.frontmatter[GUEST_TEXT_KEY] !== undefined || t.frontmatter[GUEST_TEXT_KEY] !== undefined) {
    frontmatter[GUEST_TEXT_KEY] = [...new Set([...readGuestMarks(o.frontmatter[GUEST_TEXT_KEY]), ...readGuestMarks(t.frontmatter[GUEST_TEXT_KEY])])].sort();
  }
  // An id one side purged stays gone (its ledger, else the ancestor); an empty ancestor
  // (add/add) had nothing; a corrupt one leaves it to the ledgers. The ledgers union, so
  // neither side's purge is undone.
  const ancestor = b ? b.elements : base.trim() === '' ? [] : null;
  const ledger = unionLedgers(o.purged ?? {}, t.purged ?? {});
  const merged: Whiteboard = {
    frontmatter,
    ...(Object.keys(ledger).length ? { purged: ledger } : {}),
    elements: stripTombstones(mergeBoardElements(ancestor, o.elements, t.elements, { ours: o.purged, theirs: t.purged })),
    appState: o.appState,
    files: { ...t.files, ...o.files },
    embeddedFiles: o.embeddedFiles ?? t.embeddedFiles,
  };
  try {
    return { merged: serializeWhiteboard(merged), needsAgent: false };
  } catch (err) {
    // G11: the merged bytes would read back as another board: the agent merges it by hand.
    if (err instanceof WhiteboardCorruptError) return { merged: null, needsAgent: true };
    throw err;
  }
}

// ─── lab/boards/*.md — cards unioned by id, strictly validated ──────────────

/**
 * Board files get a deterministic merge (Insights v2, D7). The first edit on
 * each machine materializes EVERY board, so two teammates whose first edits
 * happen before a sync produce an add/add conflict on every board file: this
 * class makes that routine instead of an agent hand-off.
 *
 * Rules (card ids are deterministic across machines: `c-<insight>`,
 * `h-<board>-<group>`, so the same card on both sides has the same id):
 *   - a missing (or unreadable) base is an EMPTY board;
 *   - cards union by id: ours first in ours' order, then theirs-only cards;
 *   - changed on one side only -> that side; changed on both -> ours;
 *   - deleted on one side, unchanged on the other -> deleted;
 *   - deleted on one side, CHANGED on the other -> kept, and reported;
 *   - board fields (title, order, titleKey, body): the side that changed, ours on a tie;
 *   - overlaps left by the union are resolved with `grid.ts` compaction;
 *   - the result must pass the STRICT board validation, else ours is kept and reported;
 *   - an unparseable side (conflict markers, bad YAML, a tagged fence) -> ours, reported.
 *
 * `lab/blocks/*.md` (library HTML) is NOT this class: its body is prose-like
 * markup and stays on the `mergeMarkdownDoc` path.
 */
export function mergeLabBoard(base: string, ours: string, theirs: string, slug: string): { merged: string; notes: string[] } {
  const notes: string[] = [];
  if (ours.trim() === '' || theirs.trim() === '') {
    // Modify/delete of the whole file: the kept side is the one with content.
    const kept = ours.trim() === '' ? theirs : ours;
    notes.push('the board was deleted on one side and changed on the other: kept.');
    return { merged: kept, notes };
  }
  const read = (text: string): BoardSpec | null => {
    const b = parseBoardText(slug, text);
    return b.error ? null : b;
  };
  const o = read(ours);
  const t = read(theirs);
  if (!o || !t) {
    notes.push(`${!o ? 'our' : 'their'} side is unreadable (merge conflict markers or bad YAML): kept ours; fix the file by hand.`);
    return { merged: ours, notes };
  }
  const b = base.trim() === '' ? null : read(base);
  if (base.trim() !== '' && !b) notes.push('the common base is unreadable: merged as if it were empty.');
  const baseCards = new Map((b?.cards ?? []).map((c) => [c.id, c]));
  const same = (x: Card | undefined, y: Card | undefined): boolean => JSON.stringify(x) === JSON.stringify(y);

  const oursById = new Map(o.cards.map((c) => [c.id, c]));
  const theirsById = new Map(t.cards.map((c) => [c.id, c]));
  const ids = [...o.cards.map((c) => c.id), ...t.cards.map((c) => c.id).filter((id) => !oursById.has(id))];
  const cards: Card[] = [];
  for (const id of ids) {
    const mine = oursById.get(id);
    const yours = theirsById.get(id);
    const was = baseCards.get(id);
    if (mine && yours) {
      if (same(mine, yours) || !same(yours, was)) {
        // Both changed -> ours. An add/add with no base (two machines materializing) keeps ours quietly.
        if (was && !same(mine, yours) && !same(mine, was)) notes.push(`card "${id}" changed on both sides: kept ours.`);
        cards.push(same(mine, was) ? yours : mine);
      } else {
        cards.push(mine); // only ours changed
      }
      continue;
    }
    const only = (mine ?? yours)!;
    if (!was) {
      cards.push(only); // added on one side
    } else if (same(only, was)) {
      // deleted on the other side, unchanged here: deleted
    } else {
      notes.push(`card "${id}" was deleted on ${mine ? 'their' : 'our'} side and changed on ${mine ? 'ours' : 'theirs'}: kept.`);
      cards.push(only);
    }
  }

  const field = <K extends 'title' | 'order' | 'titleKey' | 'body'>(k: K): BoardSpec[K] =>
    (b && o[k] === b[k] ? t[k] : o[k]);
  const merged: BoardSpec = {
    title: field('title'),
    order: field('order'),
    cards: findOverlaps(cards).length > 0 ? compact(cards) : cards,
    body: field('body'),
  };
  const titleKey = field('titleKey');
  if (titleKey) merged.titleKey = titleKey;

  const check = validateBoardSpec(boardSpecToFile(merged), slug, { body: merged.body });
  if (!check.ok) {
    notes.push(`the merged board failed validation (${check.errors.map((e) => e.message).join('; ')}): kept ours.`);
    return { merged: ours, notes };
  }
  return { merged: serializeBoardSpec(check.spec), notes };
}

// ─── knowledge/** (incl. knowledge/features/**) and anything unclassified ──

/**
 * `merge3Bodies` (merge.ts:68) is remote-always-wins and never fails: on an
 * overlap it records `conflictSections` and silently returns the remote body.
 * When BOTH sides genuinely diverged (`conflictSections.length > 0`) the CLI
 * MUST discard that remote-wins output (`merged: null`) — writing it would
 * silently clobber the local author's prose. The report snapshots (base/ours/
 * theirs) are the agent's authoritative inputs instead. A clean union
 * (`conflictSections.length === 0`) is safe to write directly.
 */
export function mergeMarkdownDoc(base: string, ours: string, theirs: string): { merged: string | null; needsAgent: boolean } {
  const result = merge3Bodies(base, ours, theirs);
  if (result.conflictSections.length > 0 || drops(base, ours, theirs, result.merged)) return { merged: null, needsAgent: true };
  return { merged: result.merged, needsAgent: false };
}

// ─── core/RULES.json and its generated view (learning loop C2) ──────────────

/**
 * The learned-rules store: the union of records by id and, inside a record, of events by `eid`.
 * Nothing is chosen, so nothing is lost (an undo on one side and a later saying on the other: the
 * rule stays undone and has the saying). Null when a non-empty side does not parse: an unreadable
 * store is never merged as empty.
 */
export function mergeRulesJson(_base: string, ours: string, theirs: string, working = ''): { merged: string | null } {
  const sides = [ours, theirs];
  // The working file may hold events written after the merge began; markers make it unparsable, then it adds nothing.
  if (working.trim()) { try { parseStore(working); sides.push(working); } catch { /* conflict markers */ } }
  const merged = mergeRulesStores(sides);
  return { merged: merged ? JSON.stringify(merged) : null };
}

/** The text between git's conflict markers is a side's line; the markers themselves are not. */
const CONFLICT_MARKER_RE = /^(?:<{7}|={7}|>{7}|\|{7})(?:\s|$)/;

/**
 * The live record store (plan hafiza-yeni-yon D12, C4): the union of every side's events by `eid`,
 * as `mergeRulesStores` unions rule events. Nothing is chosen, so nothing is lost: the fold decides
 * what is live from the set, whatever the line order. Each side is read whole (a side's last line
 * is complete in git, so no line counts as an append in flight); conflict markers and lines that are
 * not an event are left out and counted. Output: one event per line, sorted by (`at`, `eid`).
 */
export function mergeRecordsJsonl(_base: string, ours: string, theirs: string, working = ''): { merged: string; dropped: number } {
  const byEid = new Map<string, RecordEvent>();
  let dropped = 0;
  for (const side of [ours, theirs, working]) {
    if (!side) continue;
    const lines = side.split('\n').filter((l) => !CONFLICT_MARKER_RE.test(l));
    const body = lines.join('\n');
    const parsed = parseRecords(body.endsWith('\n') ? body : `${body}\n`);
    dropped += parsed.bad.length;
    for (const e of parsed.events) if (!byEid.has(e.eid)) byEid.set(e.eid, e);
  }
  const events = [...byEid.values()].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    if (ta !== tb) return ta - tb;
    return a.eid < b.eid ? -1 : a.eid > b.eid ? 1 : 0;
  });
  return { merged: events.map((e) => `${JSON.stringify(e)}\n`).join(''), dropped };
}

/** The `_dream_context/`-or-not prefix a rules path carries, so its sibling view resolves the same way. */
function rulesPrefix(relPath: string, rel: string): string {
  const norm = relPath.replace(/\\/g, '/');
  return norm.slice(0, norm.length - rel.length);
}

/**
 * Write the merged store under its lock and regenerate the view from it (the view is never
 * merged). Returns the paths written, relative to `cwd`.
 */
function writeMergedRules(cwd: string, prefix: string, mergedJson: string | null, opts: ResolveConflictsOptions): string[] {
  const contextRoot = join(cwd, prefix);
  const ref = projectStoreRef(contextRoot, opts.home);
  // The legacy view is removed by the regenerated write (plan kural-yeri decision 3): its removal is staged too.
  const hadLegacy = existsSync(join(contextRoot, LEARNED_RULES_VIEW_REL));
  return withFileLockSync(ref.lock, () => {
    let store: ReturnType<typeof parseStore>;
    if (mergedJson !== null) {
      store = parseStore(mergedJson);
    } else {
      // Only the view conflicted: regenerate it from the store as it stands.
      let text = '';
      try { text = readFileSync(ref.file, 'utf-8'); } catch { text = ''; }
      store = parseStore(text);
    }
    writeStore(ref, store, { fromMerge: true });
    return [`${prefix}${RULES_JSON_REL}`, `${prefix}${PROJECT_RULES_VIEW_REL}`, ...(hadLegacy ? [`${prefix}${LEARNED_RULES_VIEW_REL}`] : [])];
  });
}

/** The context root and slug of a `people/<slug>/rules.json|md` path (with or without the `_dream_context/` prefix). */
function personRulesPath(cwd: string, relPath: string): { contextRoot: string; slug: string; prefix: string } {
  const norm = relPath.replace(/\\/g, '/');
  const m = /(?:^|\/)people\/([a-z0-9][a-z0-9-]{0,63})\/rules\.(?:json|md)$/.exec(norm);
  if (!m) throw new Error(`${relPath} is not a person rules file`);
  const prefix = norm.slice(0, norm.length - `people/${m[1]}/rules.${norm.endsWith('.md') ? 'md' : 'json'}`.length);
  return { contextRoot: join(cwd, prefix), slug: m[1]!, prefix };
}

/**
 * One person's store, merged by union (any slug, as data: C5's exception; nothing is printed into a
 * context) and written under its own lock; its view is regenerated. `mergedJson` null: only the view
 * conflicted, regenerated from the store as it stands. Returns the paths written, relative to `cwd`.
 */
function writeMergedPersonRules(cwd: string, relPath: string, mergedJson: string | null, opts: ResolveConflictsOptions): string[] {
  const { contextRoot, slug, prefix } = personRulesPath(cwd, relPath);
  const ref = personStoreRefUnchecked(contextRoot, slug, opts.home);
  return withFileLockSync(ref.lock, () => {
    let text = mergedJson;
    if (text === null) { try { text = readFileSync(ref.file, 'utf-8'); } catch { text = ''; } }
    writeStore(ref, parseStore(text), { fromMerge: true });
    return [`${prefix}people/${slug}/rules.json`, `${prefix}people/${slug}/rules.md`];
  });
}

/** A shared project member's rules file, merged by union and written under its own lock (its view stays local). */
function writeMergedMemberRules(cwd: string, relPath: string, mergedJson: string, opts: ResolveConflictsOptions): string {
  const norm = relPath.replace(/\\/g, '/');
  const m = /(?:^|\/)agents\/([a-z0-9][a-z0-9-]*)\.rules\.json$/.exec(norm);
  if (!m) throw new Error(`${relPath} is not a member rules file`);
  const contextRoot = join(cwd, norm.slice(0, norm.length - `agents/${m[1]}.rules.json`.length));
  const ref = memberStoreRef({ slug: m[1]!, scope: 'project' }, contextRoot, opts.home);
  return withFileLockSync(ref.lock, () => {
    writeStore(ref, parseStore(mergedJson), { fromMerge: true });
    return relPath;
  });
}

/**
 * The classes whose merge needs nothing but the three texts. Null for any other class, and where
 * the class itself could not merge them. Used by the merge, and by sleep for a file that was held
 * only because somebody kept writing it.
 */
export function mergePure(cls: MergeClass, base: string, ours: string, theirs: string): string | null {
  // A side that is broken JSON would be read as an empty one, and all it says dropped.
  if (cls !== 'records-jsonl' && cls !== 'agent-active') try { for (const side of [ours, theirs]) if (side.trim()) JSON.parse(side); } catch { return null; }
  switch (cls) {
    case 'changelog-json': return mergeChangelogJson(base, ours, theirs).merged;
    case 'releases-json': return mergeReleasesJson(base, ours, theirs).merged;
    case 'config-json': return mergeConfigJson(base, ours, theirs).merged;
    case 'people-json': return mergePeopleJson(ours, theirs).merged;
    case 'taxonomy-json': return mergeTaxonomyJson(base, ours, theirs).merged;
    case 'tasks-map-json': return mergeTasksMapJson(base, ours, theirs).merged;
    case 'task-objections-json': return mergeTaskObjectionsJson(base, ours, theirs).merged;
    case 'whiteboard-group-order': return mergeGroupOrderJson(base, ours, theirs);
    case 'whiteboard-comments': return mergeCommentsJson(base, ours, theirs);
    case 'agent-active': return mergeAgentActive(ours, theirs).merged;
    case 'records-jsonl': return mergeRecordsJsonl(base, ours, theirs).merged;
    case 'memory-tags-json': return mergeMemoryTags([ours, theirs]);
    case 'rules-json':
    case 'member-rules-json':
    case 'person-rules-json': return mergeRulesJson(base, ours, theirs).merged;
    default: return null;
  }
}

// ─── Orchestration over a real merge conflict set ───────────────────────────

export interface MergeResult {
  /** Paths resolved deterministically by the CLI and staged. */
  resolved: string[];
  /** Paths whose conflict needs a semantic prose merge by an agent — left unstaged, conflict markers intact. */
  deferredToAgent: { path: string; class: MergeClass }[];
  /**
   * full-repo only: real code/non-brain files whose conflict must go to the
   * HUMAN (their editor), never to the prose agent or a semantic merge. Left
   * untouched in the tree with git's native conflict markers.
   */
  deferredToHuman: { path: string; class: MergeClass }[];
  /** Whole sides a rule chose against, somewhere: the caller keeps them. */
  leftOut: { path: string; side: 'mine' | 'team'; text: string }[];
}

/** Is a line missing in `merged` that one side wrote, or that both still have? */
const drops = (base: string, ours: string, theirs: string, merged: string): boolean => saysMore(ours, base, merged, theirs) || saysMore(theirs, base, merged, ours);

/** Did `side` change a line that `merged` does not have so (or keep one `other` has too)? A line counts with the entry or heading it stands in. */
export function saysMore(side: string, base: string, merged: string, other = ''): boolean {
  const lines = (text: string): string[] => {
    let at = '';
    return text.split('\n').filter((l) => !/^\s*"(version|versionNonce|updated|updated_at|setupVersion)":/.test(l)).map((l) => l.replace(/["']|,\s*$/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).map((l) => {
      if (/^(- )?(id:|#)|: \{$/.test(l)) at = l;
      return `${at}\n${l}`;
    });
  };
  const [before, now, also] = [base, merged, other].map((text) => new Set(lines(text)));
  return lines(side).some((l) => !now!.has(l) && (!before!.has(l) || also!.has(l)));
}

/**
 * A board as {@link saysMore} compares it: the board's own fields first, then each item under its id
 * with one line per field. As a file, the lines that close it stood under its last item, so two items
 * added to one board read as a text left out (2026-12-26). A lab card's row counts only for the
 * cards in `moved`: the merge itself moves a card down to make room. Null: it does not read whole as
 * a board (a card this version does not know is dropped by the reader), so its raw text is compared.
 */
function boardLines(cls: MergeClass, text: string, moved: ReadonlySet<string>): string | null {
  if (text.trim() === '') return '';
  const fields = (o: object): string[] => Object.entries(o).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`);
  const item = (id: string, o: object): string[] => [`id: ${id}`, ...fields(o)];
  if (cls === 'lab-board') {
    const b = parseBoardText('board', text);
    if (b.error || b.warnings?.length) return null;
    const { cards, body, title, order, titleKey } = b;
    return [...fields({ title, order, titleKey }), ...body.split('\n'), ...cards.flatMap((c) => item(c.id, moved.has(c.id) ? c : { ...c, at: { ...c.at, y: 0 } }))].join('\n');
  }
  try {
    const { elements, frontmatter, embeddedFiles, files, appState } = parseWhiteboard(text);
    return [...fields(frontmatter), ...fields(appState), ...fields(files), ...(embeddedFiles ?? '').split('\n'), ...elements.flatMap((e) => item(e.id, e))].join('\n');
  } catch { return null; }
}

/** The lab cards `side` itself put on another row. */
function movedCards(side: string, base: string): Set<string> {
  const was = new Map(parseBoardText('board', base).cards.map((c) => [c.id, c.at.y]));
  return new Set(parseBoardText('board', side).cards.filter((c) => was.has(c.id) && was.get(c.id) !== c.at.y).map((c) => c.id));
}

/** Free text in `side`'s whiteboard file that `merged` does not carry, whoever wrote it first: the merged file is written anew. */
function losesText(cls: MergeClass, side: string, merged: string): boolean {
  if (cls !== 'whiteboard-md' || side.trim() === '') return false;
  try {
    const now = new Set(merged.split('\n').map((l) => l.trim()));
    return foreignText(side).some((l) => !now.has(l));
  } catch { return true; }
}

/** Did the rule for `cls` leave out something `side` wrote? */
function leftSomething(cls: MergeClass, side: string, base: string, merged: string): boolean {
  if (cls === 'lab-board' || cls === 'whiteboard-md') {
    const moved = cls === 'lab-board' ? movedCards(side, base) : new Set<string>();
    const [s, m] = [boardLines(cls, side, moved), boardLines(cls, merged, moved)];
    if (s !== null && m !== null) return saysMore(s, boardLines(cls, base, moved) ?? '', m) || losesText(cls, side, merged);
  }
  return saysMore(side, base, merged);
}

export interface ResolveConflictsOptions {
  /**
   * The brain root (`…/_dream_context`) whose `overrides/task.md` declares the
   * project's status set — drives the task-status merge. Absent → shipped four.
   */
  contextRoot?: string;
  /**
   * full-repo mode: the WHOLE project is the synced unit, so a conflicted path
   * NOT under `_dream_context/` is real code — classify it as `code` and defer
   * it to the human instead of ever running the markdown/prose merge on it.
   */
  fullRepo?: boolean;
  /** This machine's identity (`agents/owner.ts` currentLogin), for the `agent-manifest` class. */
  login?: string;
  /** The home whose M0 store parks an add/add copy (tests). */
  home?: string;
  /** The incoming commit (MERGE_HEAD), recorded on a parked copy. */
  remoteSha?: string;
  /** How a same-named agent file of mine is set aside (default {@link parkConflictCopy} at once).
   *  The side merge collects them: a merge that never lands must set nothing aside. */
  park?: (relPath: string, content: string) => void;
  /**
   * The brain's app data folder as git prints it (`_dream_context/apps/`, a nested brain's prefix
   * included): a conflicted path under it (any letter case) takes the `app-data` lane, before
   * prose. Absent = no app-data lane (the brain is not in a repo).
   */
  appsPrefix?: string;
}

function isAppDataPath(relPath: string, opts: ResolveConflictsOptions): boolean {
  if (!opts.appsPrefix) return false;
  return relPath.replace(/\\/g, '/').toLowerCase().startsWith(opts.appsPrefix.toLowerCase());
}

/**
 * The `app-data` lane: theirs into index and disk (`checkout --theirs` + add); a modify/delete
 * keeps the side that was not deleted. Index and disk stay equal, so `git merge --abort` runs
 * clean. THROWS when git cannot.
 */
export function resolveAppDataConflict(cwd: string, relPath: string): 'theirs' | 'ours' {
  const stages = unmergedStages(cwd, relPath);
  const side = stages.includes(3) ? 'theirs' : 'ours';
  takeSide(cwd, relPath, side);
  return side;
}

/**
 * True for a conflicted full-repo path dreamcontext generates (class `derived`): a pattern shim
 * under `.claude/commands/`, every side that exists carrying the shim marker. Installed skill,
 * agent and settings copies are NOT derived: a person may have tuned them (a guarded skill, an
 * edited agent, settings.json), so they stay `code` for the owner.
 */
export function isDerivedPath(cwd: string, relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  if (!/^\.claude\/commands\/[^/]+\.md$/.test(norm)) return false;
  const { ours, theirs } = readOursTheirsBase(cwd, norm);
  const present = [ours, theirs].filter((t) => t !== '');
  return present.length > 0 && present.every((t) => isPatternShim(t));
}

/** Take one side of a derived file: theirs, or the side that was not deleted. THROWS. */
function resolveDerivedConflict(cwd: string, relPath: string): void {
  const stages = unmergedStages(cwd, relPath);
  takeSide(cwd, relPath, stages.includes(3) ? 'theirs' : 'ours');
}

/** True for a conflicted path that is a real project/code file in full-repo mode (not a brain file). */
function isCodePath(relPath: string, opts: ResolveConflictsOptions): boolean {
  if (!opts.fullRepo) return false;
  const norm = relPath.replace(/\\/g, '/');
  return !norm.startsWith('_dream_context/');
}

/**
 * Next free `<slug>-2.md`, `<slug>-3.md`, … path for an add/add task-md split
 * (`mergeTaskMd`'s `sibling`), in the SAME directory as the original conflicted
 * path (preserving whichever prefix mode — in-tree `_dream_context/` or not —
 * `relPath` already carries). `existsSync` sees a sibling this same
 * `resolveConflicts` pass already wrote, so the suffix a colliding family gets
 * depends only on how many earlier-processed families wrote to this directory
 * — deterministic as long as task-md conflicts are processed in a fixed order
 * (see `reorderTaskMdFirst` below), never on the caller's input order.
 */
function reslugSiblingPath(cwd: string, relPath: string): string {
  const dir = dirname(relPath);
  const base = basename(relPath, '.md');
  // In the side merge's folder most files are only in the index.
  const tracked = new Set(indexPaths(cwd, [`:(glob)${dir}/${base}-*.md`]));
  let n = 2;
  let candidate = `${dir}/${base}-${n}.md`;
  while (tracked.has(candidate) || existsSync(join(cwd, candidate))) {
    n += 1;
    candidate = `${dir}/${base}-${n}.md`;
  }
  return candidate;
}

/**
 * Reorder so every `task-md` conflict is processed in ascending path order,
 * regardless of the order the caller's `conflicts` array happened to list
 * them in. Needed because `reslugSiblingPath` decides a colliding family's `-N`
 * suffix by disk state accumulated DURING this pass (#204 determinism nit) —
 * without a fixed processing order, shuffling the input could hand two
 * different families different suffixes across otherwise-identical runs.
 * Every other class is insensitive to order, so only the task-md slots are
 * reassigned; non-task-md paths keep their original position untouched.
 */
function reorderTaskMdFirst(conflicts: string[], opts: ResolveConflictsOptions): string[] {
  const isTaskMdPath = (p: string) => !isCodePath(p, opts) && classifyPath(p) === 'task-md';
  const sortedTaskMd = conflicts.filter(isTaskMdPath).slice().sort((a, b) => a.localeCompare(b));
  let i = 0;
  return conflicts.map((p) => (isTaskMdPath(p) ? sortedTaskMd[i++] : p));
}

/**
 * Resolve every conflicted path from an in-progress `git merge`. Deterministic
 * classes are merged, written, and `git add`ed (resolved). `knowledge-md` /
 * `feature-md` / `other` classes that need an agent are left untouched in the
 * working tree (conflict markers intact, NOT staged) so the caller can either
 * leave the merge in progress (auto mode → `--continue` later) or `abortMerge`
 * back to a clean tree (pull-only mode). In full-repo mode, a conflicted CODE
 * file (anything outside `_dream_context/`) is classified `code` and deferred to
 * the HUMAN — never merged, never sent to the prose agent (mangling/silent loss
 * of source is unacceptable).
 */
export function resolveConflicts(cwd: string, conflicts: string[], opts: ResolveConflictsOptions = {}): MergeResult {
  const resolved: string[] = [];
  const deferredToAgent: { path: string; class: MergeClass }[] = [];
  const deferredToHuman: { path: string; class: MergeClass }[] = [];
  const leftOut: MergeResult['leftOut'] = [];
  let statuses: readonly StatusDef[] | undefined;
  const statusSet = (): readonly StatusDef[] => {
    if (!statuses) statuses = opts.contextRoot ? loadStatuses(opts.contextRoot) : DEFAULT_STATUSES;
    return statuses;
  };

  // The generated rules view goes last, after its store merged (it is regenerated from it).
  const ordered = reorderTaskMdFirst(conflicts, opts);
  const rulesWritten = new Set<string>();
  const isView = (p: string): boolean => !isCodePath(p, opts) && classifyPath(p) === 'learned-rules-view';
  for (const relPath of [...ordered.filter((p) => !isView(p)), ...ordered.filter(isView)]) {
    // App data first: never blended, never held (its pull record keeps both). A side git cannot
    // take is left unmerged; the merge then takes the team's.
    if (isAppDataPath(relPath, opts)) {
      try {
        resolveAppDataConflict(cwd, relPath);
        resolved.push(relPath);
      } catch {
        deferredToHuman.push({ path: relPath, class: 'app-data' });
      }
      continue;
    }
    // A file dreamcontext generates is nobody's work: one side now, regenerated from the merged
    // source before the merge commit. Only what is left after it is real code for the human.
    if (isCodePath(relPath, opts) && isDerivedPath(cwd, relPath)) {
      try {
        resolveDerivedConflict(cwd, relPath);
        resolved.push(relPath);
        continue;
      } catch {
        // git could not take a side: the human, like code.
      }
    }
    // A real code file in full-repo mode never touches the semantic merge — it
    // stays exactly as git left it (native conflict markers) for the human.
    if (isCodePath(relPath, opts)) {
      deferredToHuman.push({ path: relPath, class: 'code' });
      continue;
    }
    const cls = classifyPath(relPath);
    const { base, ours, theirs, notText } = readOursTheirsBase(cwd, relPath);
    // No text to join, or one side has no such file (it deleted it, or gave it another name): an empty text
    // would win over what the other wrote. It stays unmerged, whole, and is held for the next sleep. Not a
    // board or an agent: their own rule keeps the copy that is left.
    const whole = ['whiteboard-md', 'lab-board', 'agent-manifest'].includes(cls) || [2, 3].every((side) => unmergedStages(cwd, relPath).includes(side));
    if (notText || !whole) { deferredToHuman.push({ path: relPath, class: cls }); continue; }
    let mergedContent: string | null = null;
    let beside = ''; // what stands in a file of its own

    switch (cls) {
      case 'changelog-json':
      case 'releases-json':
      case 'config-json':
      case 'people-json':
      case 'taxonomy-json':
      case 'tasks-map-json':
      case 'task-objections-json':
      case 'whiteboard-group-order':
      case 'whiteboard-comments':
      case 'agent-active':
        mergedContent = mergePure(cls, base, ours, theirs);
        break;
      case 'task-md': {
        let taskResult: ReturnType<typeof mergeTaskMd>;
        try { taskResult = mergeTaskMd(base, ours, theirs, { statuses: statusSet() }); } catch { break; } // a header nobody can read
        if (taskResult.clash) break; // the next sleep joins the two
        mergedContent = taskResult.merged;
        if (taskResult.sibling) {
          const siblingPath = reslugSiblingPath(cwd, relPath);
          writeFileSync(join(cwd, siblingPath), taskResult.sibling.content, 'utf-8');
          addPath(cwd, siblingPath);
          resolved.push(siblingPath);
          beside = taskResult.sibling.content;
        }
        break;
      }
      case 'whiteboard-md': {
        const board = mergeWhiteboardMd(base, ours, theirs);
        if (board.needsAgent) {
          deferredToAgent.push({ path: relPath, class: cls });
          continue;
        }
        mergedContent = board.merged;
        break;
      }
      case 'lab-board': {
        mergedContent = mergeLabBoard(base, ours, theirs, basename(relPath, '.md')).merged;
        break;
      }
      case 'agent-manifest': {
        const pick = mergeAgentManifest(ours, theirs, opts.login);
        if (pick.kind === 'park-ours') {
          if (!opts.contextRoot) {
            deferredToAgent.push({ path: relPath, class: cls });
            continue;
          }
          try {
            if (opts.park) opts.park(relPath, ours); else parkConflictCopy(opts.contextRoot, relPath, ours, opts.remoteSha ?? '', opts.home);
          } catch {
            deferredToAgent.push({ path: relPath, class: cls });
            continue;
          }
          beside = ours;
        }
        mergedContent = pick.merged;
        break;
      }
      case 'agent-file': {
        // add/add (no base): the incoming file keeps the path, ours waits for its renamed agent.
        if (!base && ours && theirs && opts.contextRoot) {
          try {
            if (opts.park) opts.park(relPath, ours); else parkConflictCopy(opts.contextRoot, relPath, ours, opts.remoteSha ?? '', opts.home);
            mergedContent = theirs;
            beside = ours;
            break;
          } catch {
            deferredToAgent.push({ path: relPath, class: cls });
            continue;
          }
        }
        const doc = mergeMarkdownDoc(base, ours, theirs);
        if (doc.needsAgent) {
          deferredToAgent.push({ path: relPath, class: cls });
          continue;
        }
        mergedContent = doc.merged;
        break;
      }
      case 'person-rules-json':
      case 'person-rules-view': {
        const key = `person:${relPath.replace(/rules\.(json|md)$/, '')}`;
        if (cls === 'person-rules-view' && rulesWritten.has(key)) {
          addPath(cwd, relPath);
          resolved.push(relPath);
          continue;
        }
        let merged: string | null = null;
        if (cls === 'person-rules-json') {
          let working = '';
          try { working = readFileSync(join(cwd, relPath), 'utf-8'); } catch { working = ''; }
          merged = mergeRulesJson(base, ours, theirs, working).merged;
          if (merged === null) { deferredToHuman.push({ path: relPath, class: cls }); continue; }
        }
        try {
          for (const w of writeMergedPersonRules(cwd, relPath, merged, opts)) addPath(cwd, w);
          rulesWritten.add(key);
          resolved.push(relPath);
        } catch {
          deferredToHuman.push({ path: relPath, class: cls });
        }
        continue;
      }
      case 'memory-tags-json': {
        let working = '';
        try { working = readFileSync(join(cwd, relPath), 'utf-8'); } catch { working = ''; }
        const merged = mergeMemoryTags([ours, theirs, working]);
        if (merged === null) { deferredToHuman.push({ path: relPath, class: cls }); continue; }
        mergedContent = merged;
        break;
      }
      case 'records-jsonl': {
        let working = '';
        try { working = readFileSync(join(cwd, relPath), 'utf-8'); } catch { working = ''; }
        const r = mergeRecordsJsonl(base, ours, theirs, working);
        mergedContent = r.merged;
        break;
      }
      case 'rules-json':
      case 'learned-rules-view': {
        const normRel = relPath.replace(/\\/g, '/');
        const rel = cls === 'rules-json' ? RULES_JSON_REL : normRel.endsWith(PROJECT_RULES_VIEW_REL) ? PROJECT_RULES_VIEW_REL : LEARNED_RULES_VIEW_REL;
        const prefix = rulesPrefix(relPath, rel);
        if (cls === 'learned-rules-view' && rulesWritten.has(prefix)) {
          addPath(cwd, relPath);
          resolved.push(relPath);
          continue;
        }
        let working = '';
        if (cls === 'rules-json') { try { working = readFileSync(join(cwd, relPath), 'utf-8'); } catch { working = ''; } }
        const merged = cls === 'rules-json' ? mergeRulesJson(base, ours, theirs, working).merged : null;
        if (cls === 'rules-json' && merged === null) {
          deferredToHuman.push({ path: relPath, class: cls });
          continue;
        }
        try {
          // Both files are rewritten, so both are staged (the view may not have been in conflict).
          for (const w of writeMergedRules(cwd, prefix, merged, opts)) addPath(cwd, w);
          rulesWritten.add(prefix);
          resolved.push(relPath);
        } catch {
          deferredToHuman.push({ path: relPath, class: cls });
        }
        continue;
      }
      case 'member-rules-json': {
        let working = '';
        try { working = readFileSync(join(cwd, relPath), 'utf-8'); } catch { working = ''; }
        const merged = mergeRulesJson(base, ours, theirs, working).merged;
        if (merged === null) { deferredToHuman.push({ path: relPath, class: cls }); continue; }
        try {
          addPath(cwd, writeMergedMemberRules(cwd, relPath, merged, opts));
          resolved.push(relPath);
        } catch {
          deferredToHuman.push({ path: relPath, class: cls });
        }
        continue;
      }
      case 'knowledge-md':
      case 'feature-md':
      case 'other': {
        const doc = mergeMarkdownDoc(base, ours, theirs);
        if (doc.needsAgent) {
          deferredToAgent.push({ path: relPath, class: cls });
          continue;
        }
        mergedContent = doc.merged;
        break;
      }
    }

    if (mergedContent === null) deferredToHuman.push({ path: relPath, class: cls });
    else {
      if (cls !== 'agent-active' && cls !== 'task-md') for (const [side, text] of [['mine', ours], ['team', theirs]] as const) if (leftSomething(cls, text, base, beside ? `${mergedContent}\n${beside}` : mergedContent)) leftOut.push({ path: relPath, side, text });
      writeFileSync(join(cwd, relPath), mergedContent, 'utf-8');
      addPath(cwd, relPath);
      resolved.push(relPath);
    }
  }

  return { resolved, deferredToAgent, deferredToHuman, leftOut };
}
