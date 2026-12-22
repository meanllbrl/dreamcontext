/**
 * The live record store and its one fold (plan hafiza-yeni-yon, contract C4).
 *
 * Every agent writes what it learns the moment it learns it (D6): one event per line in
 * `core/records.jsonl`, append-only, merged by git's built-in `union` driver (D12). The fold
 * ({@link foldRecords}) is the ONLY place that decides a record's status, and it gives the same
 * answer on every clone whatever order the lines arrived in: events are sorted by (`at`, `eid`)
 * before anything is read, and every rule below is a function of that sorted set.
 *
 * Damage: a last line with no newline is an append in flight (reads skip it, writes wait for it);
 * a corrupt interior line is skipped and reported on reads, and the write door moves it to
 * `core/records.jsonl.bad` under the store lock and goes on, so live writes never stop.
 *
 * Every read rejects a symlinked store (lstat + realpath containment), like every vault reader.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants as fsConstants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { foldAscii } from './fold-ascii.js';
import { withFileLockSync } from './file-lock.js';
import { realPath } from './real-path.js';
import { readMemoryTagsRaw } from './memory-tags.js';

export const RECORDS_REL = 'core/records.jsonl';
export const RECORDS_BAD_REL = 'core/records.jsonl.bad';
export const RECORDS_ATTRS_REL = 'core/.gitattributes';
/** The line `core/.gitattributes` must hold (D12): git's built-in union driver, no per-clone config. */
export const RECORDS_ATTRS_LINE = 'records.jsonl merge=union';

export type RecordKind = 'fact' | 'decision' | 'value' | 'check' | 'alert';
export const RECORD_KINDS: readonly RecordKind[] = ['fact', 'decision', 'value', 'check', 'alert'];
export type RecordEv = 'write' | 'confirm' | 'supersede' | 'resolve' | 'raise' | 'checked' | 'reviewed';
export const RECORD_EVS: readonly RecordEv[] = ['write', 'confirm', 'supersede', 'resolve', 'raise', 'checked', 'reviewed'];

/** Who an alert is for: one person (`person:<slug>`) or any agent. */
export interface AlertTarget { for: string }

export interface RecordEvent {
  /** Unique per event: the union key. */
  eid: string;
  /** The record the event is about (a record id, or a prose bullet id for `supersede`). */
  id: string;
  ev: RecordEv;
  /** ISO time. */
  at: string;
  /** `agent`, `sleep`, `person:<slug>`, `migration`. */
  by: string;
  session?: string;
  turn?: string;
  run?: string;
  /** Where the knowledge came from: `session:<sid>#<turn>`, `file:<rel>`, `commit:<sha>`, a packet item. */
  source?: string;
  /** `reviewed`: the brain commit the sleep reviewed. */
  commit?: string;
  // write fields
  kind?: RecordKind;
  text?: string;
  key?: string;
  paths?: string[];
  scope?: string;
  confidence?: number;
  supersedes?: string;
  because?: string;
  every?: string;
  alert?: AlertTarget;
  /** `supersede`: the record that replaces the target, when there is one. */
  successor?: string;
  /** A write or `supersede` whose target is a prose bullet: that bullet's text when it was replaced, so a later bullet that reuses its id is not hidden. */
  targetText?: string;
  /** `reviewed`: the events the sleep's packet showed that the commit does not hold. */
  reviewedEids?: string[];
  /** `reviewed`: the brain-diff lines against `commit` at the close: the sleep's own output, never counted again. */
  diffBase?: number;
}

export type RecordStatus = 'live' | 'superseded' | 'open' | 'resolved';

export interface LiveRecord {
  id: string;
  /** The superseded prose bullet's text, when `supersedes` names a bullet. */
  supersedesText?: string;
  kind: RecordKind;
  text: string;
  key: string;
  paths: string[];
  scope: string;
  confidence: number;
  /** The newest write or confirm time. */
  lastConfirmedAt: string;
  /** The first write's time. */
  createdAt: string;
  /** The newest write's time (the fold's settlement order). */
  writtenAt: string;
  by: string;
  source?: string;
  supersedes?: string;
  because?: string;
  every?: string;
  lastCheckedAt?: string;
  alert?: AlertTarget;
  status: RecordStatus;
  /** Who replaced it, when superseded. */
  supersededBy?: string;
  /** Why it was replaced (the successor's `because`, or the supersede event's). */
  supersededBecause?: string;
  /** An open alert's raise lease. */
  raised?: { session: string; at: string };
  /** `resolve`: the answering turn. */
  resolvedBy?: { session?: string; turn?: string; at: string; by: string };
  /** Distinct confirmations (one per id + source). */
  confirms: number;
}

/** A pair the fold settled by itself (same key, or two successors of one record): the next sleep reviews it. */
export interface FoldPair { kept: string; dropped: string; why: 'same-key' | 'fork'; keptAt: string; droppedAt: string }

export interface ReviewMark { commit: string; at: string; eid: string; by: string; run?: string; reviewedEids?: string[]; diffBase?: number }

export interface Fold {
  records: Map<string, LiveRecord>;
  /** Prose bullet ids (and other non-record ids) a surviving `supersede` targets → the successor. */
  supersededBullets: Map<string, { by?: string; because?: string; at: string; text?: string }>;
  pairs: FoldPair[];
  /** The latest `reviewed` event: the synced review mark (D8). */
  reviewed: ReviewMark | null;
  /** Every `reviewed` event, oldest first: what any Mac's sleep reviewed is the union of all of them (C4). */
  reviews: ReviewMark[];
  /** Every event, sorted (`at`, `eid`). */
  events: RecordEvent[];
}

// ─── Ids and keys ───────────────────────────────────────────────────────────

const STOP = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'it', 'its', 'this', 'that',
  'now', 'still', 'we', 'our', 'by', 'with', 'at', 'as', 'from', 'ile', 've', 'bir', 'bu', 'su', 'da', 'de', 'icin', 'olarak', 'artik',
]);

function words(s: string): string[] {
  return foldAscii(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w && !STOP.has(w));
}

/** Content words a key keeps for a kind that states a whole thing (fact, decision, check, alert). */
const KEY_WORDS = 16;

/**
 * The record's key, derived by code from its text (never typed by the agent, C4). Only a `value` has
 * one live value per subject: its key is the subject before its first `:`, ` = `, ` is ` or `→` (so
 * "Sleep trigger: 100" and "sleep trigger is 60" share a key). A fact, decision, check or alert keys
 * on its whole first line's content words, so two different statements about one subject ("The
 * dashboard is built with Vite", "The dashboard is served on port 4173") never share a key, while
 * the same statement written on two clones still does. Prefixed by the kind.
 */
export function recordKey(kind: RecordKind, text: string): string {
  const first = text.split('\n', 1)[0]!.replace(/\*\*/g, '');
  if (kind === 'value') {
    const m = /^(.{3,80}?)(?:\s*[:=→]\s+|\s+(?:is|are|=|olarak|artik)\s+)/i.exec(first);
    const w = words(m ? m[1]! : first).slice(0, 5);
    return `${kind}:${w.join('-') || 'untitled'}`;
  }
  const w = words(first).slice(0, KEY_WORDS);
  return `${kind}:${w.join('-') || 'untitled'}`;
}

/** A deterministic record id (sleep and migration writes, C4): two Macs writing the same thing make one record. */
export function deterministicId(kind: RecordKind, keyOrText: string): string {
  const h = createHash('sha1').update(`${kind}\n${keyOrText}`).digest('hex').slice(0, 10);
  return kind === 'check' ? `check:${h}` : `r-${h}`;
}

/** A fresh random id (a live write by an agent). */
export function randomRecordId(): string {
  return `r-${randomBytes(5).toString('hex')}`;
}

export function newEid(): string {
  return `e-${Date.now().toString(36)}-${randomBytes(5).toString('hex')}`;
}

/** Token-set similarity of two texts, 0..1 (the write door's near-twin test). */
export function textSimilarity(a: string, b: string): number {
  const A = new Set(words(a));
  const B = new Set(words(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}
export const NEAR_TWIN = 0.8;

/**
 * Stemmed Dice: content words cut to their first 5 letters, so a Turkish suffix or a rephrasing does not hide a twin
 * ("Cloudflare'de" ~ "Cloudflare üzerinde", "yayın bırakıldı" ~ "yayın durduruldu"). Both texts need at least 4
 * stems (short texts collide by chance). Used to LIST twins for the sleep, never to merge at the write door.
 */
export function stemSimilarity(a: string, b: string): number {
  const stems = (s: string) => new Set(words(s).filter((w) => w.length >= 3).map((w) => w.slice(0, 5)));
  const A = stems(a);
  const B = stems(b);
  if (A.size < 4 || B.size < 4) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return (2 * inter) / (A.size + B.size);
}

// ─── Reading ────────────────────────────────────────────────────────────────

export interface ReadResult {
  events: RecordEvent[];
  /** 1-based interior line numbers that did not parse. */
  bad: number[];
  /** True when the last line had no newline (an append in flight). */
  torn: boolean;
  /** Why nothing was read (a symlink, outside the vault), or undefined. */
  refused?: string;
}

function isRecordEvent(v: unknown): v is RecordEvent {
  const o = v as Partial<RecordEvent> | null;
  return !!o && typeof o === 'object'
    && typeof o.eid === 'string' && o.eid.length > 0
    && typeof o.id === 'string' && o.id.length > 0
    && typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at))
    && (RECORD_EVS as readonly string[]).includes(String(o.ev))
    && (o.ev !== 'write' || ((RECORD_KINDS as readonly string[]).includes(String(o.kind)) && typeof o.text === 'string'));
}

/** Parse the store's text (pure; the test seam of {@link readRecords}). */
export function parseRecords(text: string): Omit<ReadResult, 'refused'> {
  const events: RecordEvent[] = [];
  const bad: number[] = [];
  if (!text) return { events, bad, torn: false };
  const torn = !text.endsWith('\n');
  const lines = text.split('\n');
  // The segment after the last newline: '' when the file ends with one, the in-flight append when not.
  const last = lines.length - 1;
  for (let i = 0; i < last; i++) {
    const l = lines[i]!.trim();
    if (!l) continue;
    try {
      const v = JSON.parse(l) as unknown;
      if (isRecordEvent(v)) events.push(v);
      else bad.push(i + 1);
    } catch { bad.push(i + 1); }
  }
  return { events, bad, torn };
}

function storeFile(root: string): string { return join(root, RECORDS_REL); }

/** The store's absolute path when it is safe to read: a regular non-link file inside the vault; else why not. */
function safeStore(root: string): { file: string | null; refused?: string } {
  const file = storeFile(root);
  let st;
  try { st = lstatSync(file); } catch { return { file: null }; }
  if (st.isSymbolicLink()) return { file: null, refused: `${RECORDS_REL} is a symlink: not read` };
  if (!st.isFile()) return { file: null, refused: `${RECORDS_REL} is not a file` };
  try {
    const realRoot = realPath(root);
    const real = realPath(file);
    if (!real.startsWith(realRoot + sep)) return { file: null, refused: `${RECORDS_REL} leaves the vault: not read` };
  } catch { return { file: null, refused: `${RECORDS_REL} cannot be resolved` }; }
  return { file };
}

/** Every event of the store (never throws). A missing store is empty. */
export function readRecords(root: string): ReadResult {
  const { file, refused } = safeStore(root);
  if (!file) return { events: [], bad: [], torn: false, ...(refused ? { refused } : {}) };
  try {
    return parseRecords(readFileSync(file, 'utf-8'));
  } catch (e) {
    return { events: [], bad: [], torn: false, refused: `${RECORDS_REL} cannot be read (${(e as Error).message})` };
  }
}

/** One line a reader (hook, snapshot, server) prints when the store is damaged, or null. */
export function recordsDamageLine(r: ReadResult): string | null {
  if (r.refused) return `memory records: ${r.refused}`;
  if (r.bad.length > 0) return `memory records: ${r.bad.length} unreadable line${r.bad.length > 1 ? 's' : ''} in ${RECORDS_REL} skipped (lines ${r.bad.slice(0, 5).join(', ')}${r.bad.length > 5 ? ', …' : ''}); the next write moves them to ${RECORDS_BAD_REL}`;
  return null;
}

// ─── The fold ───────────────────────────────────────────────────────────────

function cmpEvent(a: RecordEvent, b: RecordEvent): number {
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (ta !== tb) return ta - tb;
  return a.eid < b.eid ? -1 : a.eid > b.eid ? 1 : 0;
}

/** Confidence after `n` distinct confirmations, from a written start `c0` (each confirm closes 40% of the gap). */
export function confirmedConfidence(c0: number, n: number): number {
  const base = Number.isFinite(c0) ? Math.min(1, Math.max(0, c0)) : 0.6;
  return Math.round((1 - (1 - base) * Math.pow(0.6, n)) * 1000) / 1000;
}

const DEFAULT_CONFIDENCE = 0.6;

/** Newer of two (at, id) pairs: the one the fold keeps live. */
function newer(a: { at: string; id: string }, b: { at: string; id: string }): boolean {
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (ta !== tb) return ta > tb;
  return a.id > b.id;
}

/**
 * The one fold (C4). Pure and order-independent: the same set of events gives the same answer on
 * every clone, whatever order the lines are in.
 */
export function foldRecords(input: readonly RecordEvent[]): Fold {
  // One event per eid (a union merge may repeat a line): the first in sorted order stands.
  const byEid = new Map<string, RecordEvent>();
  for (const e of [...input].sort(cmpEvent)) if (!byEid.has(e.eid)) byEid.set(e.eid, e);
  const events = [...byEid.values()];

  const records = new Map<string, LiveRecord>();
  const confirmSources = new Map<string, Set<string>>();
  const resolved = new Map<string, LiveRecord['resolvedBy']>();
  const supersedeEv = new Map<string, { by?: string; because?: string; at: string; text?: string }>();
  let reviewed: ReviewMark | null = null;
  const reviews: ReviewMark[] = [];

  // Writes first, then every other event in (`at`, `eid`) order: a confirm, raise or check whose
  // clock reads earlier than its record's write (a slow clock on another Mac) still lands on it.
  const ordered = [...events.filter((e) => e.ev === 'write'), ...events.filter((e) => e.ev !== 'write')];
  for (const e of ordered) {
    switch (e.ev) {
      case 'write': {
        const prev = records.get(e.id);
        const kind = e.kind!;
        const rec: LiveRecord = {
          id: e.id,
          kind,
          text: e.text!,
          key: typeof e.key === 'string' && e.key ? e.key : recordKey(kind, e.text!),
          paths: Array.isArray(e.paths) ? e.paths.filter((p): p is string => typeof p === 'string') : [],
          scope: typeof e.scope === 'string' && e.scope ? e.scope : 'project',
          confidence: typeof e.confidence === 'number' ? e.confidence : prev?.confidence ?? DEFAULT_CONFIDENCE,
          lastConfirmedAt: e.at,
          createdAt: prev?.createdAt ?? e.at,
          writtenAt: e.at,
          by: e.by,
          ...(e.source ? { source: e.source } : {}),
          ...(e.supersedes ? { supersedes: e.supersedes } : prev?.supersedes ? { supersedes: prev.supersedes } : {}),
          ...(e.supersedes && e.targetText ? { supersedesText: e.targetText } : !e.supersedes && prev?.supersedesText ? { supersedesText: prev.supersedesText } : {}),
          ...(e.because ? { because: e.because } : prev?.because ? { because: prev.because } : {}),
          ...(e.every ? { every: e.every } : prev?.every ? { every: prev.every } : {}),
          ...(prev?.lastCheckedAt ? { lastCheckedAt: prev.lastCheckedAt } : {}),
          ...(e.alert ? { alert: e.alert } : prev?.alert ? { alert: prev.alert } : {}),
          ...(prev?.raised ? { raised: prev.raised } : {}),
          status: kind === 'alert' ? 'open' : 'live',
          confirms: prev?.confirms ?? 0,
        };
        records.set(e.id, rec);
        break;
      }
      case 'confirm': {
        const r = records.get(e.id);
        if (!r) break;
        const src = e.source ?? e.run ?? e.session ?? e.eid;
        let seen = confirmSources.get(e.id);
        if (!seen) { seen = new Set(); confirmSources.set(e.id, seen); }
        if (seen.has(src)) break;
        seen.add(src);
        r.confirms += 1;
        if (Date.parse(e.at) > Date.parse(r.lastConfirmedAt)) r.lastConfirmedAt = e.at;
        break;
      }
      case 'supersede':
        supersedeEv.set(e.id, { ...(e.successor ? { by: e.successor } : {}), ...(e.because ? { because: e.because } : {}), at: e.at, ...(e.targetText ? { text: e.targetText } : {}) });
        break;
      case 'resolve':
        if (!resolved.has(e.id)) resolved.set(e.id, { ...(e.session ? { session: e.session } : {}), ...(e.turn ? { turn: e.turn } : {}), at: e.at, by: e.by });
        break;
      case 'raise': {
        const r = records.get(e.id);
        if (r && e.session) r.raised = { session: e.session, at: e.at };
        break;
      }
      case 'checked': {
        const r = records.get(e.id);
        if (r && (!r.lastCheckedAt || Date.parse(e.at) > Date.parse(r.lastCheckedAt))) r.lastCheckedAt = e.at;
        break;
      }
      case 'reviewed':
        if (e.commit) {
          reviewed = { commit: e.commit, at: e.at, eid: e.eid, by: e.by, ...(e.run ? { run: e.run } : {}), ...(Array.isArray(e.reviewedEids) ? { reviewedEids: e.reviewedEids.filter((x) => typeof x === 'string') } : {}), ...(typeof e.diffBase === 'number' && Number.isFinite(e.diffBase) && e.diffBase > 0 ? { diffBase: e.diffBase } : {}) };
          reviews.push(reviewed);
        }
        break;
    }
  }

  // Confidence from distinct confirmations; a resolved alert stays resolved (a later write never reopens it).
  for (const r of records.values()) {
    r.confidence = confirmedConfidence(r.confidence, r.confirms);
    const res = resolved.get(r.id);
    if (r.kind === 'alert' && res) { r.status = 'resolved'; r.resolvedBy = res; delete r.raised; }
  }

  const pairs: FoldPair[] = [];
  const supersededBullets = new Map<string, { by?: string; because?: string; at: string; text?: string }>();
  const markSuperseded = (target: string, by: string | undefined, because: string | undefined, at: string, text?: string): void => {
    const t = records.get(target);
    if (t) {
      if (t.status === 'superseded') return;
      t.status = 'superseded';
      if (by) t.supersededBy = by;
      if (because) t.supersededBecause = because;
      delete t.raised;
    } else if (!supersededBullets.has(target)) {
      supersededBullets.set(target, { ...(by ? { by } : {}), ...(because ? { because } : {}), at, ...(text ? { text } : {}) });
    }
  };

  // Two successors of one record (a fork): the newer stays, the other is superseded by the fold.
  const successors = new Map<string, LiveRecord[]>();
  for (const r of records.values()) {
    if (!r.supersedes || r.supersedes === r.id) continue;
    const list = successors.get(r.supersedes) ?? [];
    list.push(r);
    successors.set(r.supersedes, list);
  }
  for (const [, list] of [...successors.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => (newer({ at: a.writtenAt, id: a.id }, { at: b.writtenAt, id: b.id }) ? -1 : 1));
    const keep = sorted[0]!;
    for (const d of sorted.slice(1)) {
      pairs.push({ kept: keep.id, dropped: d.id, why: 'fork', keptAt: keep.writtenAt, droppedAt: d.writtenAt });
      markSuperseded(d.id, keep.id, 'two successors of one record: the newer stays', keep.writtenAt);
    }
  }

  // Explicit supersedes: each written successor replaces its target (bullets included).
  for (const r of [...records.values()].sort((a, b) => cmpEvent({ at: a.writtenAt, eid: a.id } as RecordEvent, { at: b.writtenAt, eid: b.id } as RecordEvent))) {
    if (r.supersedes && r.supersedes !== r.id) markSuperseded(r.supersedes, r.id, r.because, r.writtenAt, r.supersedesText);
  }
  for (const [target, s] of [...supersedeEv.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) markSuperseded(target, s.by, s.because, s.at, s.text);

  // Two live records with one key (written on two clones): the newer stays, the other is superseded by the fold.
  const byKey = new Map<string, LiveRecord[]>();
  for (const r of records.values()) {
    if (r.status !== 'live') continue;
    const k = `${r.scope}\u0000${r.key}`;
    const list = byKey.get(k) ?? [];
    list.push(r);
    byKey.set(k, list);
  }
  for (const [, list] of [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => (newer({ at: a.writtenAt, id: a.id }, { at: b.writtenAt, id: b.id }) ? -1 : 1));
    const keep = sorted[0]!;
    for (const d of sorted.slice(1)) {
      pairs.push({ kept: keep.id, dropped: d.id, why: 'same-key', keptAt: keep.writtenAt, droppedAt: d.writtenAt });
      markSuperseded(d.id, keep.id, 'the same key written twice: the newer stays', keep.writtenAt);
    }
  }

  return { records, supersededBullets, pairs, reviewed, reviews, events };
}

function bulletNorm(s: string): string {
  return words(s.replace(/\*\*/g, '')).join(' ');
}

/**
 * Is the prose bullet with this id, reading `currentText` now, the one a supersede replaced? A
 * supersede that recorded the bullet's text applies only while the bullet still says that; a
 * rewritten bullet that reuses the id (same heading, lead and place) is live again. A legacy
 * supersede with no text, or a caller with no text, matches by id.
 */
export function bulletSuperseded(fold: Fold | null | undefined, id: string, currentText?: string): boolean {
  const hit = fold?.supersededBullets.get(id);
  if (!hit) return false;
  if (!hit.text || currentText === undefined) return true;
  return bulletNorm(hit.text) === bulletNorm(currentText);
}

/** Records currently in force (live facts/decisions/values/checks, open alerts). */
export function liveRecords(fold: Fold): LiveRecord[] {
  return [...fold.records.values()].filter((r) => r.status === 'live' || r.status === 'open');
}

/**
 * The event paths a record carries over from what it replaced, when it names none of its own: the
 * paths of the record it supersedes (their own, or carried over in turn), or the sidecar tag of the
 * prose bullet it supersedes. One record may replace several things (a bullet the move to V2 folded
 * into it, an earlier value): their paths are joined. A value that took a bullet's or a record's place
 * never loses the topic that brought the old one up (`guide`), even after the bullet is deleted.
 * `bulletPaths` answers a bullet id's tag paths (the sidecar, read by the caller). Each id visited once.
 */
export function carriedPaths(fold: Fold, id: string, bulletPaths: (bulletId: string) => readonly string[] | undefined): string[] {
  const out = new Set<string>();
  const seen = new Set<string>([id]);
  const preds = (rid: string): string[] => {
    const list: string[] = [];
    const r = fold.records.get(rid);
    if (r?.supersedes) list.push(r.supersedes);
    for (const o of fold.records.values()) if (o.supersededBy === rid) list.push(o.id);
    for (const [b, hit] of fold.supersededBullets) if (hit.by === rid) list.push(b);
    return list;
  };
  const queue = preds(id);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const r = fold.records.get(cur);
    const own = r ? r.paths : (bulletPaths(cur) ?? []);
    if (own.length > 0) { for (const p of own) out.add(p); continue; }
    if (r) queue.push(...preds(cur));
  }
  return [...out];
}

/** The paths a new record superseding `target` takes when its writer names none (see {@link carriedPaths}). Never throws. */
function pathsFromTarget(root: string, fold: Fold, target: string): string[] {
  let tags: ReturnType<typeof readMemoryTagsRaw>['entries'] = {};
  try { tags = readMemoryTagsRaw(root).entries; } catch { tags = {}; }
  const bulletPaths = (b: string): string[] | undefined => {
    const t = tags[b];
    return t && !t.removed ? t.paths : undefined;
  };
  const r = fold.records.get(target);
  if (r) return r.paths.length > 0 ? [...r.paths] : carriedPaths(fold, target, bulletPaths);
  return [...(bulletPaths(target) ?? [])];
}

/** The chain of a record, newest first, following `supersedes` (each id visited once, D17). */
export function chainOf(fold: Fold, id: string): LiveRecord[] {
  const out: LiveRecord[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const r = fold.records.get(cur);
    if (!r) break;
    out.push(r);
    cur = r.supersedes;
  }
  return out;
}

/** The live head of the chain a record belongs to (following `supersededBy`), or the record itself. */
export function chainHead(fold: Fold, id: string): LiveRecord | null {
  const seen = new Set<string>();
  let cur: LiveRecord | undefined = fold.records.get(id);
  while (cur && cur.status === 'superseded' && cur.supersededBy && !seen.has(cur.id)) {
    seen.add(cur.id);
    const next = fold.records.get(cur.supersededBy);
    if (!next) break;
    cur = next;
  }
  return cur ?? null;
}

/** How long a raise lease lasts for a session this Mac cannot see end (another Mac's), D11. */
export const RAISE_LEASE_MS = 30 * 60 * 1000;

/**
 * Whether an alert's raise lease still holds: the raising session is live. `sessionEnded` answers
 * for a session this Mac can see (its transcript); otherwise the lease expires by time.
 */
export function leaseHeld(r: Pick<LiveRecord, 'raised'>, now: Date, sessionEnded?: (sid: string) => boolean | null): boolean {
  if (!r.raised) return false;
  const ended = sessionEnded?.(r.raised.session);
  if (ended === true) return false;
  if (ended === false) return true;
  return now.getTime() - Date.parse(r.raised.at) < RAISE_LEASE_MS;
}

// ─── Fold memo (hot path) ───────────────────────────────────────────────────

const foldMemo = new Map<string, { sig: string; fold: Fold; read: ReadResult }>();

function storeSig(root: string): string {
  try { const st = lstatSync(storeFile(root)); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return '-'; }
}

/** The fold of a vault's store, memoized by the file's mtime + size (never throws). */
export function loadFold(root: string): { fold: Fold; read: ReadResult } {
  const sig = storeSig(root);
  const hit = foldMemo.get(root);
  if (hit && hit.sig === sig) return { fold: hit.fold, read: hit.read };
  const read = readRecords(root);
  const fold = foldRecords(read.events);
  foldMemo.set(root, { sig, fold, read });
  return { fold, read };
}

/** Test seam. */
export function resetRecordsMemo(): void { foldMemo.clear(); }

// ─── Writing ────────────────────────────────────────────────────────────────

function lockFor(root: string, home: string): string {
  let real = root;
  try { real = realPath(root); } catch { /* not there yet */ }
  const tag = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return join(home, '.dreamcontext', 'locks', `records-${tag}.lock`);
}

/** `core/.gitattributes` holds the union line (D12); written on the store's first write, never through a link. */
export function ensureRecordsAttributes(root: string): void {
  const file = join(root, RECORDS_ATTRS_REL);
  let st;
  try { st = lstatSync(file); } catch { st = null; }
  if (st && (st.isSymbolicLink() || !st.isFile())) return;
  const cur = st ? readFileSync(file, 'utf-8') : '';
  if (cur.split(/\r?\n/).some((l) => l.trim() === RECORDS_ATTRS_LINE)) return;
  const next = `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${RECORDS_ATTRS_LINE}\n`;
  writeFileSync(file, next, 'utf-8');
}

export class RecordsStoreError extends Error {}

/** Append to a vault file without ever following a link at its last component (O_NOFOLLOW). */
function appendNoFollow(file: string, data: string, sync = false): void {
  const fd = openSync(file, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW, 0o644);
  try { writeFileSync(fd, data); if (sync) { try { fsyncSync(fd); } catch { /* best effort */ } } } finally { closeSync(fd); }
}

/** How long a writer waits for an in-flight last line to complete before moving it aside. */
const TORN_WAIT_MS = 300;

/**
 * Append events under the store lock. A torn last line is waited for, then moved to the `.bad`
 * file; corrupt interior lines are moved there too (the store is rewritten without them,
 * atomically). Throws {@link RecordsStoreError} on a symlinked or escaping store.
 */
export function appendRecordEvents(root: string, evs: readonly RecordEvent[], opts: { home?: string } = {}): void {
  if (evs.length === 0) return;
  const home = opts.home ?? homedir();
  const file = storeFile(root);
  const core = dirname(file);
  try { if (lstatSync(core).isSymbolicLink()) throw new RecordsStoreError('core/ is a symlink: refusing to write'); } catch (e) {
    if (e instanceof RecordsStoreError) throw e;
    mkdirSync(core, { recursive: true });
  }
  const lock = lockFor(root, home);
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  withFileLockSync(lock, () => {
    const safe = safeStore(root);
    if (safe.refused) throw new RecordsStoreError(safe.refused);
    let text = safe.file ? readFileSync(file, 'utf-8') : '';
    if (text && !text.endsWith('\n')) {
      // An append in flight: give it a moment, then treat what is left as damage.
      const deadline = Date.now() + TORN_WAIT_MS;
      while (Date.now() < deadline && text && !text.endsWith('\n')) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        text = readFileSync(file, 'utf-8');
      }
    }
    const parsed = parseRecords(text);
    if (parsed.bad.length > 0 || parsed.torn) {
      const lines = text.split('\n');
      const badSet = new Set(parsed.bad);
      const keep: string[] = [];
      const moved: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        const isLast = i === lines.length - 1;
        if (isLast) { if (l.trim()) moved.push(l); continue; }
        if (badSet.has(i + 1)) moved.push(l); else if (l.trim()) keep.push(l);
      }
      if (moved.length > 0) {
        try { appendNoFollow(join(root, RECORDS_BAD_REL), moved.map((l) => `${l}\n`).join('')); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ELOOP') throw new RecordsStoreError(`${RECORDS_BAD_REL} is a symlink: refusing to write`); throw e; }
      }
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, keep.map((l) => `${l}\n`).join(''), 'utf-8');
      renameSync(tmp, file);
    }
    const payload = evs.map((e) => `${JSON.stringify(e)}\n`).join('');
    try { appendNoFollow(file, payload, true); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ELOOP') throw new RecordsStoreError(`${RECORDS_REL} is a symlink: refusing to write`); throw e; }
    try { ensureRecordsAttributes(root); } catch { /* the merge still works by text */ }
  }, { waitMs: 5_000 });
  foldMemo.delete(root);
}

export function appendRecordEvent(root: string, ev: RecordEvent, opts: { home?: string } = {}): void {
  appendRecordEvents(root, [ev], opts);
}

// ─── The write door (D6, D18) ───────────────────────────────────────────────

export interface WriteInput {
  text: string;
  kind: RecordKind;
  by: string;
  paths?: string[];
  scope?: string;
  confidence?: number;
  supersedes?: string;
  /** The superseded prose bullet's text, when `supersedes` names a bullet (see {@link bulletSuperseded}). */
  targetText?: string;
  because?: string;
  every?: string;
  alert?: AlertTarget;
  session?: string;
  turn?: string;
  run?: string;
  /** Where it came from; a retry with the same source and target is a no-op. Derived from session + turn when absent. */
  source?: string;
  /** Deterministic id (sleep, migration); random for a live agent write. */
  id?: string;
  at?: string;
}

export interface WriteOutcome {
  action: 'write' | 'confirm' | 'supersede' | 'noop';
  id: string;
  /** The record it confirmed or superseded, when any. */
  target?: string;
  /** One line for the agent. */
  line: string;
}

function sourceOf(input: WriteInput): string | undefined {
  if (input.source) return input.source;
  if (input.session) return `session:${input.session}${input.turn ? `#${input.turn}` : ''}`;
  if (input.run) return `run:${input.run}`;
  return undefined;
}

/** The fold's view of the same thing, if any: a live record with the same key or a near-twin text (same scope). */
function findTwin(fold: Fold, kind: RecordKind, key: string, text: string, scope: string): { live?: LiveRecord; superseded?: LiveRecord; sameKey?: LiveRecord } {
  let live: LiveRecord | undefined;
  let superseded: LiveRecord | undefined;
  let sameKey: LiveRecord | undefined;
  for (const r of fold.records.values()) {
    if (r.scope !== scope || r.kind === 'alert' || kind === 'alert') continue;
    const twin = textSimilarity(r.text, text) >= NEAR_TWIN;
    if (r.status === 'live') {
      if (twin && !live) live = r;
      else if (r.key === key && !sameKey) sameKey = r;
    } else if (r.status === 'superseded' && twin && !superseded) superseded = r;
  }
  return { ...(live ? { live } : {}), ...(superseded ? { superseded } : {}), ...(sameKey ? { sameKey } : {}) };
}

/**
 * The one live write door (D6, D18): a near-twin of a live record confirms it; a near-twin of a
 * superseded record writes a new record superseding the current one (the value reverted); a live
 * record with the same key and a different text is superseded by the new one; an explicit
 * `supersedes` is honoured; the same source + target retried is a no-op.
 */
export function writeRecord(root: string, input: WriteInput, opts: { home?: string; now?: Date } = {}): WriteOutcome {
  const text = input.text.trim().replace(/\s+\n/g, '\n');
  if (!text) throw new RecordsStoreError('a record needs its text');
  if (!(RECORD_KINDS as readonly string[]).includes(input.kind)) throw new RecordsStoreError(`--kind must be one of ${RECORD_KINDS.join(', ')}`);
  const at = input.at ?? (opts.now ?? new Date()).toISOString();
  const scope = input.scope ?? 'project';
  const key = recordKey(input.kind, text);
  const source = sourceOf(input);
  const { fold } = loadFold(root);
  const base = {
    by: input.by, at,
    ...(input.session ? { session: input.session } : {}),
    ...(input.turn ? { turn: input.turn } : {}),
    ...(input.run ? { run: input.run } : {}),
    ...(source ? { source } : {}),
  };

  // The same source + target retried: a no-op.
  if (source) {
    const dup = fold.events.find((e) => (e.ev === 'write' || e.ev === 'confirm') && e.source === source
      && (e.id === input.id || (e.ev === 'write' && e.text !== undefined && textSimilarity(e.text, text) >= NEAR_TWIN)));
    if (dup) return { action: 'noop', id: dup.id, line: `unchanged: ${dup.id} already holds this (same source)` };
  }

  // A record that takes another's place (a record or a prose bullet) and names no paths keeps the
  // topic of what it replaced, so `guide` still brings the value up once the old one is gone.
  const carry = (target: string | undefined): WriteInput => ((input.paths && input.paths.length > 0) || !target
    ? input
    : { ...input, paths: pathsFromTarget(root, fold, target) });

  const explicit = input.supersedes?.trim();
  if (explicit) {
    const target = fold.records.get(explicit);
    const head = target ? chainHead(fold, explicit) : null;
    // Superseding a record already replaced: the new value replaces the current head instead.
    const replaces = head && head.id !== explicit && head.status === 'live' ? head.id : explicit;
    const id = input.id ?? randomRecordId();
    appendRecordEvent(root, { eid: newEid(), id, ev: 'write', kind: input.kind, text, key, ...base, ...fields(carry(replaces), scope), supersedes: replaces, ...(!target && input.targetText ? { targetText: input.targetText } : {}), ...(input.because ? { because: input.because } : {}) }, opts);
    return { action: 'supersede', id, target: replaces, line: `superseded ${replaces} with ${id}` };
  }

  const twin = findTwin(fold, input.kind, key, text, scope);
  if (twin.live && (!input.id || input.id === twin.live.id)) {
    appendRecordEvent(root, { eid: newEid(), id: twin.live.id, ev: 'confirm', ...base }, opts);
    return { action: 'confirm', id: twin.live.id, target: twin.live.id, line: `confirmed ${twin.live.id} (already known)` };
  }
  if (twin.superseded) {
    // The value came back: a new record superseding the current head of that chain.
    const head = chainHead(fold, twin.superseded.id);
    const replaces = head && head.status === 'live' ? head.id : undefined;
    const id = input.id ?? randomRecordId();
    appendRecordEvent(root, { eid: newEid(), id, ev: 'write', kind: input.kind, text, key, ...base, ...fields(carry(replaces), scope), ...(replaces ? { supersedes: replaces, because: input.because ?? `back to an earlier value (${twin.superseded.id})` } : {}) }, opts);
    return replaces
      ? { action: 'supersede', id, target: replaces, line: `superseded ${replaces} with ${id} (an earlier value is back)` }
      : { action: 'write', id, line: `wrote ${id}` };
  }
  if (twin.sameKey && (!input.id || input.id !== twin.sameKey.id)) {
    const id = input.id ?? randomRecordId();
    appendRecordEvent(root, { eid: newEid(), id, ev: 'write', kind: input.kind, text, key, ...base, ...fields(carry(twin.sameKey.id), scope), supersedes: twin.sameKey.id, because: input.because ?? 'a newer value' }, opts);
    return { action: 'supersede', id, target: twin.sameKey.id, line: `superseded ${twin.sameKey.id} with ${id} (same subject, new value)` };
  }
  const id = input.id ?? randomRecordId();
  const existing = fold.records.get(id);
  if (existing && existing.text === text && existing.status !== 'superseded') {
    // A deterministic id written again (another Mac, a rerun): confirm once per source.
    appendRecordEvent(root, { eid: newEid(), id, ev: 'confirm', ...base }, opts);
    return { action: 'confirm', id, target: id, line: `confirmed ${id}` };
  }
  appendRecordEvent(root, { eid: newEid(), id, ev: 'write', kind: input.kind, text, key, ...base, ...fields(input, scope) }, opts);
  return { action: 'write', id, line: `wrote ${id}` };
}

/**
 * Retire a record (plan hafiza-v2-arayuz D6): one `supersede` event with no successor and a reason,
 * the way sleep removes a checklist item. Nothing is erased: the record stays in the file and folds
 * as superseded ("retired: <why>"), so the next core no longer carries it. A fact, decision, value
 * or check that is live; an alert is answered in chat (`memory resolve`), never retired here.
 */
export function retireRecord(root: string, id: string, input: { by: string; because: string; at?: string }, opts: { home?: string; now?: Date } = {}): WriteOutcome {
  const because = input.because.replace(/\s+/g, ' ').trim();
  if (!because) throw new RecordsStoreError('retiring a record says why');
  const { fold } = loadFold(root);
  const r = fold.records.get(id);
  if (!r) throw new RecordsStoreError(`no record ${id} here`);
  if (r.kind === 'alert') throw new RecordsStoreError(`${id} is an alert: answer it in chat (\`dreamcontext memory resolve ${id}\`)`);
  if (r.status !== 'live') throw new RecordsStoreError(`${id} is already replaced`);
  const at = input.at ?? (opts.now ?? new Date()).toISOString();
  appendRecordEvent(root, { eid: newEid(), id, ev: 'supersede', by: input.by, at, because }, opts);
  return { action: 'supersede', id, target: id, line: `retired ${id}` };
}

function fields(input: WriteInput, scope: string): Partial<RecordEvent> {
  return {
    scope,
    ...(input.paths && input.paths.length > 0 ? { paths: input.paths } : {}),
    ...(typeof input.confidence === 'number' ? { confidence: input.confidence } : {}),
    ...(input.every ? { every: input.every } : {}),
    ...(input.alert ? { alert: input.alert } : {}),
  };
}

/** True when the store exists (cheap; the snapshot and the hook skip every record read otherwise). */
export function hasRecordsStore(root: string): boolean {
  return existsSync(storeFile(root));
}
