/**
 * The one memory index (memory v5, plan decision 4, contract C1).
 *
 * Every memory of the gated layers as one {@link MemoryRecord}: each bullet of `core/0.soul.md`,
 * `core/2.memory.md` and the gate's own `people/<slug>.md` (no other person's file is read), each
 * rule of the gated stores (Lane B's `readRuleRecords`), and each knowledge, feature, pattern,
 * archive and extended-core file. Generated views (`core/RULES.md`, `people/<slug>/rules.md`,
 * `knowledge/patterns/learned-rules.md`, any file with `generated: true`) are not records: the rule
 * they show is already one.
 *
 * Storage does not move: a bullet's tags live in the sidecar (`core/memory-tags.json`, read through
 * `readMemoryTags`), a file's in its own frontmatter (`paths`, `severity`, `links`), a rule's on its
 * events. Derived per machine, never committed. Never throws: a broken source is one note.
 * Every vault file is opened only when it is a regular file (lstat) whose real path stays inside
 * the vault (realpath containment).
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import matter from 'gray-matter';
import fg from './glob.js';
import { realPath } from './real-path.js';
import { frontmatterList } from './frontmatter.js';
import { MEMORY_ROOTS, loadWhenFor, normalizePath, pathCovers, splitPaths } from './memory-paths.js';
import {
  awaitsTagging, bulletId, bulletTitle, fileSummary, isMemorySeverity, readLinks, recordOrder, slugKey, splitBullets,
  type MemoryLink, type MemoryRecord, type MemoryScope, type MemorySeverity, type MemoryType,
} from './memory-record.js';
import { readRuleRecords } from './memory-rules-channel.js';
import { ratingRecords } from './memory-rating-channel.js';
import { projectScorecardPath } from './agents/scorecard-peek.js';
import { readMemoryTags, MEMORY_TAGS_REL, type MemoryTag } from './memory-tags.js';
import { bulletSuperseded, carriedPaths, loadFold, RECORDS_REL, recordsDamageLine, type Fold, type LiveRecord } from './records-store.js';
import { hasPeopleLayout, isSafePersonSlug, listPeople } from './people-store.js';
import { personGate, projectOwnerSlug } from './person-gate.js';
import { mayActOnAlert } from './memory-place.js';
import { isMemoryV2 } from './memory-version.js';
import * as v1 from './memory-v1/memory-index.js';

export interface MemoryIndexOpts { gate: string | null; home?: string; now?: Date }

export const SOUL_REL = 'core/0.soul.md';
export const MEMORY_REL = 'core/2.memory.md';
/** Generated views: never records (their rules are records already). */
export const GENERATED_VIEW_RELS: readonly string[] = ['core/RULES.md', 'knowledge/patterns/learned-rules.md'];
const PERSON_VIEW_RE = /^people\/[^/]+\/rules\.md$/;
/** A file larger than this is not indexed (one note): memory is prose, not data. */
const MAX_FILE_BYTES = 1024 * 1024;
/** How much of a file's head the cheap tagged check reads for its frontmatter. */
const HEAD_BYTES = 8 * 1024;

export function isGeneratedViewRel(rel: string): boolean {
  return GENERATED_VIEW_RELS.includes(rel) || PERSON_VIEW_RE.test(rel);
}

/** The gate's person file, relative to the context root, or null. */
export function personFileRel(gate: string | null): string | null {
  return gate && isSafePersonSlug(gate) ? `people/${gate}.md` : null;
}

// ─── Safe reads ─────────────────────────────────────────────────────────────

function realRootOf(contextRoot: string): string | null {
  try { return realPath(contextRoot); } catch { return null; }
}

/** The file's text when it is a regular, non-link file inside the vault; else null (and why). */
function readVaultFile(contextRoot: string, rel: string, realRoot: string | null, max = MAX_FILE_BYTES): { text: string | null; why?: string } {
  if (!realRoot) return { text: null, why: 'the vault cannot be resolved' };
  const abs = join(contextRoot, rel);
  let st;
  try { st = lstatSync(abs); } catch { return { text: null }; }
  if (st.isSymbolicLink()) return { text: null, why: `${rel} is a symlink: not indexed` };
  if (!st.isFile()) return { text: null, why: `${rel} is not a file` };
  if (st.size > max) return { text: null, why: `${rel} is larger than ${max} bytes: not indexed` };
  try {
    const real = realPath(abs);
    if (!real.startsWith(realRoot + sep)) return { text: null, why: `${rel} leaves the vault: not indexed` };
    return { text: readFileSync(real, 'utf-8') };
  } catch (e) {
    return { text: null, why: `${rel} cannot be read (${(e as Error).message})` };
  }
}

/** Every file record's source, relative to the context root, sorted. */
function fileRels(contextRoot: string): string[] {
  try {
    const rels = fg.sync(['core/*.md', 'knowledge/**/*.md'], {
      cwd: contextRoot, onlyFiles: true, followSymbolicLinks: false, dot: false,
      ignore: ['**/*.excalidraw.md', 'apps/**'],
    });
    return rels
      .map((r) => r.replace(/\\/g, '/'))
      .filter((r) => r !== SOUL_REL && r !== MEMORY_REL && !isGeneratedViewRel(r))
      .sort();
  } catch { return []; }
}

// ─── Derivations ────────────────────────────────────────────────────────────

/** A soul section whose heading names rules (decision 1's "soul's rule bullets"). */
const RULE_HEADING_RE = /\b(rules?|principles?|constraints?|must|never|always|kural\w*|ilke\w*|yasak\w*|asla|her zaman)\b/i;

function soulBulletType(heading: string, text: string): MemoryType {
  if (RULE_HEADING_RE.test(heading)) return 'rule';
  if (/^(?:\*\*)?(never|always|asla|her zaman|do not|don't)\b/i.test(text.trim())) return 'rule';
  return 'identity';
}

/** Severity a prose bullet starts at when none is written: his stars say how much it matters. */
function starSeverity(text: string): MemorySeverity {
  if (text.includes('★★★')) return 'critical';
  if (text.includes('★★')) return 'high';
  return 'normal';
}

function fileType(rel: string, data: Record<string, unknown>): { type: MemoryType; archived: boolean } {
  if (rel.startsWith('knowledge/archive/')) return { type: 'reference', archived: true };
  if (rel.startsWith('knowledge/patterns/')) return { type: 'pattern', archived: false };
  const tags = Array.isArray(data.tags) ? data.tags.map((t) => String(t).toLowerCase()) : [];
  if (tags.some((t) => t === 'decisions' || t === 'decision' || t.endsWith(':decisions') || t.endsWith(':decision'))) {
    return { type: 'decision', archived: false };
  }
  return { type: 'reference', archived: false };
}

interface Tagging {
  paths: string[];
  unknownPaths: string[];
  severity?: MemorySeverity;
  always?: boolean;
  links: MemoryLink[];
}

/** A written tag set, checked: unknown paths kept apart, malformed values dropped with a note. */
function checkTagging(id: string, raw: { paths?: unknown; severity?: unknown; always?: unknown; links?: unknown }, notes: string[]): Tagging {
  const list = Array.isArray(raw.paths)
    ? raw.paths.filter((x): x is string => typeof x === 'string')
    : typeof raw.paths === 'string' ? raw.paths.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (raw.paths !== undefined && raw.paths !== null && !Array.isArray(raw.paths) && typeof raw.paths !== 'string') {
    notes.push(`${id}: paths is not a list: ignored`);
  }
  const { known, unknown } = splitPaths(list);
  if (unknown.length > 0) notes.push(`${id}: unknown path${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (kept, not loaded by event)`);
  let severity: MemorySeverity | undefined;
  if (raw.severity !== undefined && raw.severity !== null) {
    if (isMemorySeverity(raw.severity)) severity = raw.severity;
    else notes.push(`${id}: severity "${String(raw.severity)}" is not one of critical, high, normal, low: derived instead`);
  }
  let always: boolean | undefined;
  if (raw.always !== undefined && raw.always !== null) {
    if (typeof raw.always === 'boolean') always = raw.always;
    else notes.push(`${id}: always is not true or false: ignored`);
  }
  const { links, bad } = readLinks(raw.links);
  if (bad > 0) notes.push(`${id}: ${bad} malformed link${bad > 1 ? 's' : ''} ignored`);
  return { paths: known, unknownPaths: unknown, ...(severity ? { severity } : {}), ...(always !== undefined ? { always } : {}), links };
}

function makeRecord(r: Omit<MemoryRecord, 'key' | 'loadWhen' | 'eventLoaded'> & { key?: string; loadWhen?: string }): MemoryRecord {
  return {
    ...r,
    key: r.key && r.key.trim() ? r.key.trim() : slugKey(r.title),
    loadWhen: r.loadWhen && r.loadWhen.trim() ? r.loadWhen.trim() : r.paths.length > 0 ? loadWhenFor(r.paths) : 'as today (not tagged with an event path)',
    eventLoaded: r.paths.length > 0,
  };
}

// ─── Sources ────────────────────────────────────────────────────────────────

function readTags(contextRoot: string, gate: string | null, notes: string[]): Map<string, MemoryTag> {
  try {
    return readMemoryTags(contextRoot, gate);
  } catch (e) {
    notes.push(`${MEMORY_TAGS_REL} cannot be read (${(e as Error).message}): bullets are indexed untagged`);
    return new Map();
  }
}

function bulletRecords(
  contextRoot: string, rel: string, scope: MemoryScope, kind: 'soul' | 'memory' | 'person',
  tags: ReturnType<typeof readTags>, realRoot: string | null, notes: string[], fold: Fold | null = null,
): MemoryRecord[] {
  const { text, why } = readVaultFile(contextRoot, rel, realRoot);
  if (why) notes.push(why);
  if (text === null) return [];
  const out: MemoryRecord[] = [];
  for (const b of splitBullets(text)) {
    const id = bulletId(rel, b.heading, b.lead, b.ordinal);
    const tag = tags.get(id);
    if (tag && tag.file !== rel) notes.push(`${id}: its tag names ${tag.file}, the bullet is in ${rel}`);
    const t = tag ? checkTagging(id, tag, notes) : { paths: [], unknownPaths: [], links: [] } as Tagging;
    const type: MemoryType = kind === 'memory' ? 'decision' : kind === 'person' ? 'identity' : soulBulletType(b.heading, b.text);
    // A bullet a live record replaced (C4, D7): its status comes from the store's fold, never the sidecar.
    const sup = bulletSuperseded(fold, id, b.text) ? fold!.supersededBullets.get(id) : undefined;
    out.push(makeRecord({
      id,
      title: bulletTitle(b.text),
      paths: t.paths,
      unknownPaths: t.unknownPaths,
      type,
      scope,
      learnedBy: 'sleep',
      severity: t.severity ?? starSeverity(b.text),
      always: t.always ?? false,
      links: t.links,
      source: { file: rel, ...(b.heading ? { anchor: b.heading } : {}) },
      status: sup ? 'superseded' : 'active',
      text: b.text,
      ...(sup?.by ? { supersededBy: sup.by } : {}),
    }));
  }
  return out;
}

/** The record kinds as the index's types (C4): fact/value → reference, decision → decision, check/alert → check. */
function liveType(r: LiveRecord): MemoryType {
  if (r.kind === 'decision') return 'decision';
  if (r.kind === 'check' || r.kind === 'alert') return 'check';
  return 'reference';
}

/** The fold's records as index records, gated: a person's record only for that person (C4 readers). */
/** Who a person alert reaches on this brain (D11): the roster and its owner, read the way `mayActOnAlert` reads them. */
export interface AlertWho { roster: boolean; ownerSlug: string | null }

export function alertWhoOf(contextRoot: string): AlertWho {
  let roster = true;
  try { roster = hasPeopleLayout(contextRoot) && listPeople(contextRoot).length > 0; } catch { roster = true; }
  let ownerSlug: string | null = null;
  try { ownerSlug = projectOwnerSlug(contextRoot); } catch { ownerSlug = null; }
  return { roster, ownerSlug };
}

export function liveIndexRecords(
  fold: Fold, gate: string | null, who: AlertWho = { roster: true, ownerSlug: null }, tags: ReadonlyMap<string, MemoryTag> | null = null,
): MemoryRecord[] {
  const out: MemoryRecord[] = [];
  // A record written before it carried its predecessor's paths (or one the move to V2 folded a tagged
  // bullet into) takes them from the chain: the bullet's sidecar tag or the replaced record's paths.
  const bulletPaths = (b: string): readonly string[] | undefined => tags?.get(b)?.paths;
  for (const r of fold.records.values()) {
    let scope: MemoryScope = 'project';
    if (r.scope.startsWith('person:')) {
      const slug = r.scope.slice('person:'.length);
      if (!gate || slug !== gate) continue;
      scope = `person:${slug}`;
    } else if (r.scope !== 'project') continue;
    // An alert for one person reaches only that person's index.
    // The same rule as `memory raise|resolve` and the core: `person:owner` is the roster's owner, a rosterless brain's every session.
    if (r.kind === 'alert' && r.alert?.for.startsWith('person:')
      && !mayActOnAlert(r.alert.for, { interactive: true, why: 'the index' }, { roster: who.roster, gate, ownerSlug: who.ownerSlug, closedHint: null }).ok) continue;
    const { known, unknown } = splitPaths(r.paths.length > 0 || r.status !== 'live' ? r.paths : carriedPaths(fold, r.id, bulletPaths));
    out.push(makeRecord({
      id: r.id,
      title: bulletTitle(r.text),
      key: r.key,
      paths: known,
      unknownPaths: unknown,
      type: liveType(r),
      scope,
      learnedBy: r.by,
      severity: 'normal',
      always: false,
      links: r.supersedes ? [{ kind: 'supersedes', id: r.supersedes }] : [],
      source: { file: RECORDS_REL, anchor: r.id, at: r.writtenAt },
      status: r.status === 'superseded' ? 'superseded' : r.status === 'resolved' ? 'archived' : 'active',
      text: r.text,
      confidence: r.confidence,
      lastConfirmedAt: r.lastConfirmedAt,
      ...(r.supersededBy ? { supersededBy: r.supersededBy } : {}),
    }));
  }
  return out;
}

function fileRecord(contextRoot: string, rel: string, realRoot: string | null, notes: string[]): MemoryRecord | null {
  const { text, why } = readVaultFile(contextRoot, rel, realRoot);
  if (why) notes.push(why);
  if (text === null) return null;
  let data: Record<string, unknown> = {};
  let body = text;
  try {
    const parsed = matter(text);
    data = parsed.data as Record<string, unknown>;
    body = parsed.content;
  } catch (e) {
    notes.push(`${rel}: frontmatter does not parse (${(e as Error).message}): indexed untagged`);
  }
  if (data.generated === true) return null;
  const id = `file:${rel}`;
  const t = checkTagging(id, { paths: data.paths, severity: data.severity, always: data.always, links: data.links }, notes);
  const { type, archived } = fileType(rel, data);
  const slug = basename(rel, '.md');
  const title = String(data.name ?? data.title ?? data.claim ?? slug).trim() || slug;
  const summary = fileSummary(data.description, body);
  return makeRecord({
    id,
    title,
    ...(typeof data.key === 'string' ? { key: data.key } : {}),
    ...(typeof data.loadWhen === 'string' ? { loadWhen: data.loadWhen } : {}),
    paths: t.paths,
    unknownPaths: t.unknownPaths,
    type,
    scope: 'project',
    learnedBy: typeof data.learnedBy === 'string' && data.learnedBy.trim() ? data.learnedBy.trim() : 'sleep',
    severity: t.severity ?? (archived ? 'low' : 'normal'),
    // `always` is for his own always/never rules and identity (decision 9): a file never rides always.
    always: false,
    links: t.links,
    source: { file: rel },
    status: archived ? 'archived' : 'active',
    text: body.trim(),
    ...(summary ? { summary } : {}),
  });
}

/** Every record of the gated layers (C1, decision 4). Never throws: a broken source becomes one record-less note in `notes`. */
export function buildMemoryIndex(contextRoot: string, opts: MemoryIndexOpts): { records: MemoryRecord[]; notes: string[] } {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's index, which never loads the records fold.
  if (!isMemoryV2(contextRoot)) return v1.buildMemoryIndex(contextRoot, opts);
  const notes: string[] = [];
  const records: MemoryRecord[] = [];
  const realRoot = realRootOf(contextRoot);
  if (!realRoot) return { records, notes: ['the vault cannot be resolved: nothing indexed'] };
  const gate = opts.gate && isSafePersonSlug(opts.gate) ? opts.gate : null;
  const tags = readTags(contextRoot, gate, notes);
  let fold: Fold | null = null;
  try {
    const loaded = loadFold(contextRoot);
    fold = loaded.fold;
    const damage = recordsDamageLine(loaded.read);
    if (damage) notes.push(damage);
  } catch (e) {
    notes.push(`${RECORDS_REL} could not be folded (${(e as Error).message}): live records are not indexed`);
  }
  try {
    records.push(...bulletRecords(contextRoot, SOUL_REL, 'project', 'soul', tags, realRoot, notes, fold));
    records.push(...bulletRecords(contextRoot, MEMORY_REL, 'project', 'memory', tags, realRoot, notes, fold));
    const person = personFileRel(gate);
    if (person) records.push(...bulletRecords(contextRoot, person, `person:${gate}`, 'person', tags, realRoot, notes, fold));
  } catch (e) {
    notes.push(`prose bullets could not be indexed (${(e as Error).message})`);
  }
  const rulePaths = new Map<string, readonly string[]>();
  try {
    for (const r of readRuleRecords(contextRoot, gate, opts.home)) {
      rulePaths.set(r.id, r.paths);
      records.push(r.loadWhen ? r : { ...r, loadWhen: r.paths.length > 0 ? loadWhenFor(r.paths) : 'as today (not tagged with an event path)' });
    }
  } catch (e) {
    notes.push(`the rule stores could not be read (${(e as Error).message}): rules are not indexed`);
  }
  // His ratings (plan puan-hafiza D5): one `example` per rating of this Mac's scorecard, on the
  // paths of the rule it is linked to and nowhere else.
  try {
    records.push(...ratingRecords(contextRoot, { gate, ...(opts.home ? { home: opts.home } : {}), rulePaths }));
  } catch (e) {
    notes.push(`the scorecard could not be read (${(e as Error).message}): ratings are not indexed`);
  }
  if (fold) records.push(...liveIndexRecords(fold, gate, alertWhoOf(contextRoot), tags));
  for (const rel of fileRels(contextRoot)) {
    try {
      const r = fileRecord(contextRoot, rel, realRoot, notes);
      if (r) records.push(r);
    } catch (e) {
      notes.push(`${rel} could not be indexed (${(e as Error).message})`);
    }
  }
  // One record per id: a later duplicate (a bad store, a twin bullet id) is named, never shown twice.
  const seen = new Set<string>();
  const unique: MemoryRecord[] = [];
  for (const r of records) {
    if (seen.has(r.id)) { notes.push(`${r.id}: listed twice, the second copy is skipped`); continue; }
    seen.add(r.id);
    unique.push(r);
  }
  return { records: unique, notes };
}

/** The soul's bullet records alone (the corpus indexes the soul per bullet once a record is tagged). Never throws. */
export function soulBulletRecords(contextRoot: string, gate: string | null): MemoryRecord[] {
  if (!isMemoryV2(contextRoot)) return v1.soulBulletRecords(contextRoot, gate);
  try {
    const notes: string[] = [];
    const realRoot = realRootOf(contextRoot);
    if (!realRoot) return [];
    const g = gate && isSafePersonSlug(gate) ? gate : null;
    let fold: Fold | null = null;
    try { fold = loadFold(contextRoot).fold; } catch { fold = null; }
    return bulletRecords(contextRoot, SOUL_REL, 'project', 'soul', readTags(contextRoot, g, notes), realRoot, notes, fold);
  } catch { return []; }
}

/** The texts of the `2.memory.md` bullets whose ids are in `ids` (the ones a live record replaced). Never throws. */
export function soulOrMemoryBulletTexts(contextRoot: string, _gate: string | null, ids: ReadonlySet<string>, fold?: Fold | null): string[] {
  try {
    const realRoot = realRootOf(contextRoot);
    if (!realRoot || ids.size === 0) return [];
    const { text } = readVaultFile(contextRoot, MEMORY_REL, realRoot);
    if (text === null) return [];
    return splitBullets(text)
      .filter((b) => { const id = bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal); return ids.has(id) && (!fold || bulletSuperseded(fold, id, b.text)); })
      .map((b) => b.text);
  } catch { return []; }
}

const GATE_TTL_MS = 5_000;
const gateMemo = new Map<string, { at: number; gate: string | null }>();

/**
 * {@link personGate} for the corpus builder, held for a few seconds: a warm server builds the corpus
 * on every request, and the gate (roster, pin, git email, me.json) does not change between two.
 */
export function corpusGate(contextRoot: string): string | null {
  const now = Date.now();
  const hit = gateMemo.get(contextRoot);
  if (hit && now - hit.at < GATE_TTL_MS) return hit.gate;
  let gate: string | null = null;
  try { gate = personGate(contextRoot); } catch { gate = null; }
  gateMemo.set(contextRoot, { at: now, gate });
  return gate;
}

// ─── The cheap tagged check ─────────────────────────────────────────────────

/** True when the sidecar or a gated rule store holds a known path (no markdown file is read). */
export function storeHasTaggedRecord(contextRoot: string, opts: MemoryIndexOpts): boolean {
  const gate = opts.gate && isSafePersonSlug(opts.gate) ? opts.gate : null;
  try {
    for (const tag of readMemoryTags(contextRoot, gate).values()) {
      if (!tag.removed && splitPaths(tag.paths ?? []).known.length > 0) return true;
    }
  } catch { /* an unreadable sidecar tags nothing */ }
  try {
    if (readRuleRecords(contextRoot, gate, opts.home).some((r) => r.paths.length > 0)) return true;
  } catch { /* an unreadable store tags nothing */ }
  return false;
}

/** The frontmatter block at the head of a file (first {@link HEAD_BYTES}), or ''. */
function headFrontmatter(abs: string): string {
  let fd: number | null = null;
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) return '';
    fd = openSync(abs, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    const head = buf.subarray(0, n).toString('utf-8');
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    return m ? m[1]! : '';
  } catch { return ''; } finally { if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } } }
}

/** True when a core or knowledge file's frontmatter carries a known `paths`. Reads heads only. */
export function frontmatterHasTaggedRecord(contextRoot: string): boolean {
  const realRoot = realRootOf(contextRoot);
  if (!realRoot) return false;
  for (const rel of fileRels(contextRoot)) {
    const fm = headFrontmatter(join(contextRoot, rel));
    if (!fm || !/^paths\s*:/m.test(fm)) continue;
    try {
      const real = realPath(join(contextRoot, rel));
      if (!real.startsWith(realRoot + sep)) continue;
      const data = matter(`---\n${fm}\n---\n`).data as Record<string, unknown>;
      if (data.generated === true) continue;
      if (splitPaths(frontmatterList(data, 'paths')).known.length > 0) return true;
    } catch { /* malformed frontmatter tags nothing */ }
  }
  return false;
}

/** True when the vault holds >=1 record with a known path (rule store events, sidecar entry, or frontmatter `paths`). Cheap. */
export function hasTaggedRecord(contextRoot: string, opts: MemoryIndexOpts): boolean {
  return storeHasTaggedRecord(contextRoot, opts) || frontmatterHasTaggedRecord(contextRoot);
}

// ─── The per-path answer (cached) ───────────────────────────────────────────

/** Where this machine keeps a vault's index cache and key: under the home, never in the vault. */
function cacheDirFor(contextRoot: string, home: string): string {
  let real = contextRoot;
  try { real = realPath(contextRoot); } catch { /* not there */ }
  const tag = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return join(home, '.dreamcontext', 'recall-cache', 'memory-index', tag);
}

/** The cache dir when no part of it is a link (created when `create`); else null. */
function safeCacheDir(contextRoot: string, home: string, create: boolean): string | null {
  const dir = cacheDirFor(contextRoot, home);
  const chain = [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'recall-cache'), join(home, '.dreamcontext', 'recall-cache', 'memory-index'), dir];
  for (const p of chain) {
    try { if (lstatSync(p).isSymbolicLink()) return null; } catch { if (!create) return null; }
  }
  if (create) {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return null; }
    try { if (lstatSync(dir).isSymbolicLink()) return null; } catch { return null; }
  }
  return dir;
}

function readKey(contextRoot: string, home: string): string {
  const dir = safeCacheDir(contextRoot, home, false);
  if (!dir) return '0';
  const file = join(dir, 'key');
  try {
    if (lstatSync(file).isSymbolicLink()) return '0';
    return readFileSync(file, 'utf-8').trim() || '0';
  } catch { return '0'; }
}

/** Bumps the cache key so detectors/guide never read a stale per-path answer (call after any learn / memory tag write). */
export function bumpMemoryIndexKey(contextRoot: string, home: string = homedir()): void {
  memo.delete(contextRoot);
  try {
    const dir = safeCacheDir(contextRoot, home, true);
    if (!dir) return;
    const file = join(dir, 'key');
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* a missed bump is caught by the source signature */ }
}

/** mtime + size of every source the index reads: a change to any of them rebuilds the answer. */
function sourceSignature(contextRoot: string, gate: string | null, home: string): string {
  const files = [
    SOUL_REL, MEMORY_REL, MEMORY_TAGS_REL, 'core/RULES.json', RECORDS_REL,
    ...(gate ? [`people/${gate}.md`, `people/${gate}/rules.json`] : []),
    ...fileRels(contextRoot),
  ].map((rel) => join(contextRoot, rel));
  files.push(join(home, '.dreamcontext', 'me', 'rules.json'), join(home, '.dreamcontext', 'me', 'me.json'));
  // His ratings (plan puan-hafiza D8): one more stat, the project's scorecard (V2 reads it).
  if (isMemoryV2(contextRoot)) files.push(projectScorecardPath(dirname(contextRoot), home));
  const parts = files.map((f) => {
    try { const st = statSync(f); return `${f}:${st.mtimeMs}:${st.size}`; } catch { return `${f}:-`; }
  });
  return createHash('sha1').update(parts.join('\n')).digest('hex');
}

interface CachedIndex { v: number; key: string; sig: string; gate: string | null; records: MemoryRecord[] }
// 3 and 4 (plan guide-daraltma D13): file records carry `summary`; a cache an older build wrote is never served.
const CACHE_VERSION = 3;
const V1_CACHE_VERSION = 4;
/** The cache is keyed by engine too: V1 and V2 never share a version, so a move to V2 never reads a V1 answer. */
function cacheVersionFor(contextRoot: string): number { return isMemoryV2(contextRoot) ? CACHE_VERSION : V1_CACHE_VERSION; }
const memo = new Map<string, CachedIndex>();

function cachedRecords(contextRoot: string, opts: MemoryIndexOpts): MemoryRecord[] {
  const home = opts.home ?? homedir();
  const gate = opts.gate && isSafePersonSlug(opts.gate) ? opts.gate : null;
  const key = readKey(contextRoot, home);
  const sig = sourceSignature(contextRoot, gate, home);
  const version = cacheVersionFor(contextRoot);
  const hit = memo.get(contextRoot);
  if (hit && hit.v === version && hit.key === key && hit.sig === sig && hit.gate === gate) return hit.records;
  const dir = safeCacheDir(contextRoot, home, false);
  const file = dir ? join(dir, `index-${createHash('sha256').update(gate ?? '').digest('hex').slice(0, 12)}.json`) : null;
  if (file && existsSync(file)) {
    try {
      if (!lstatSync(file).isSymbolicLink()) {
        const raw = JSON.parse(readFileSync(file, 'utf-8')) as CachedIndex;
        if (raw.v === version && raw.key === key && raw.sig === sig && raw.gate === gate && Array.isArray(raw.records)) {
          memo.set(contextRoot, raw);
          return raw.records;
        }
      }
    } catch { /* rebuilt below */ }
  }
  const { records } = buildMemoryIndex(contextRoot, { ...opts, gate });
  const entry: CachedIndex = { v: version, key, sig, gate, records };
  memo.set(contextRoot, entry);
  try {
    const d = safeCacheDir(contextRoot, home, true);
    if (d) {
      const f = join(d, `index-${createHash('sha256').update(gate ?? '').digest('hex').slice(0, 12)}.json`);
      const tmp = `${f}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
      renameSync(tmp, f);
    }
  } catch { /* the answer is still right */ }
  return records;
}

/** True when any of the record's paths and any of the asked paths cover one another (whole segments). */
export function recordOnPaths(r: Pick<MemoryRecord, 'paths'>, paths: readonly string[]): boolean {
  return r.paths.some((p) => paths.some((q) => pathCovers(q, p) || pathCovers(p, q)));
}

/** Active, gate-passing records on any of the paths (whole-segment prefix), ordered per decision 10
 *  (always first, then severity, then type rule<decision<pattern<reference<identity, then id). Cached with the corpus cache key. */
export function recordsForPaths(contextRoot: string, paths: readonly string[], opts: MemoryIndexOpts): MemoryRecord[] {
  const asked = paths.map(normalizePath).filter((p): p is string => p !== null);
  if (asked.length === 0) return [];
  let records: MemoryRecord[];
  try { records = cachedRecords(contextRoot, opts); } catch { return []; }
  return records
    .filter((r) => r.status === 'active' && r.eventLoaded && recordOnPaths(r, asked))
    .sort(recordOrder);
}

/** Counts per root + untagged, for the snapshot `Events:` line. */
export function eventCounts(records: readonly MemoryRecord[]): { perRoot: Record<string, number>; untagged: number } {
  const perRoot: Record<string, number> = {};
  for (const root of MEMORY_ROOTS) perRoot[root] = 0;
  let untagged = 0;
  for (const r of records) {
    if (r.status !== 'active') continue;
    if (r.paths.length === 0) { if (awaitsTagging(r)) untagged += 1; continue; }
    const roots = new Set(r.paths.map((p) => p.split('/')[0]!));
    for (const root of roots) perRoot[root] = (perRoot[root] ?? 0) + 1;
  }
  return { perRoot, untagged };
}

/** Test seam: forget the in-process answers. */
export function resetMemoryIndexMemo(): void {
  memo.clear();
  gateMemo.clear();
}
