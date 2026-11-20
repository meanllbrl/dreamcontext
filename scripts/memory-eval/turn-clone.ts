// C1 Turn-time clone: the brain as it was when the owner sent one turn.
//
//   turnClone(case) -> { dir, label per file, gapHours, missing }
//
// No source holds every file exactly as the turn saw it (both brain repos gitignore the task cards),
// so each file is taken from the earliest snapshot made AFTER the turn and, when it was touched after
// the turn, rolled back or taken from the brain repo's last commit before the turn:
//
//   exact           the snapshot's copy; its mtime is before the turn (or it sits in a bulk-touch minute
//                   and its own dates are before the turn's local day)
//   edited-after    a task card rolled back by its own dated entries (born after: absent); any other
//                   untracked file touched after the turn is kept as the snapshot has it
//   commit-version  a tracked file from the last brain commit before the turn
//   missing         a must task card absent from both sources (never counted as a recall miss)
//
// Sleep is left out of the measurement (owner, 15 Nov): every clone holds a neutral sleep state.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import {
  BRAIN_REPOS, T0, cloneRootDir, localDay, mkdir0700, requireFreeDisk, rmrf, s0Dir, s1Dir, write0600,
  type VaultName,
} from './lib.js';

export type FileLabel = 'exact' | 'edited-after' | 'commit-version';
export type MustLabel = FileLabel | 'missing';

export interface CloneCase { id: string; vault: string; at: string; mustKeys?: readonly string[] }

export interface SnapshotSource {
  /** Project dir holding `_dream_context/`, `births.json` (rel -> ISO). */
  dir: string;
  /** When the snapshot was taken. */
  at: string;
}

export interface CloneSources {
  snapshots: readonly SnapshotSource[];
  /** The brain repo (its paths are `_dream_context/<rel>`); null = no git source. */
  repo: string | null;
}

export interface CloneResult {
  dir: string;
  root: string;
  snapshot: string;
  gapHours: number;
  labels: Map<string, FileLabel>;
  removed: string[];
  counts: Record<FileLabel | 'removed', number>;
  must: Record<string, { rel: string | null; label: MustLabel }>;
  label: MustLabel | null;
  commit: string | null;
}

/** 50 or more cards touched in one minute: a bulk touch (a migration, a sync), not an edit. */
export const BULK_TOUCH_MIN = 50;

/** Machine-local state no clone carries. */
const LOCAL_ONLY = [/^\.recall-cache\//, /^\.brain-local\.json$/, /^state\/\.secrets\.json$/, /^state\/\.agent-sessions/, /^\.agent-sessions/, /^state\/\.brain-local\.json$/];

/** Binary media never enters a clone (S1 is text-only; S0 copies are filtered the same way). */
export const BINARY_EXT = /\.(png|jpe?g|gif|webp|heic|ico|mp4|mov|mp3|wav|m4a|pdf|zip|onnx|bin|woff2?|ttf)$/i;

// ─── task card parsing ──────────────────────────────────────────────────────

export const isCardRel = (rel: string): boolean => /^state\/(archive\/)?[^/]+\.md$/.test(rel);

interface Entry { date: string; kind: string; start: number; end: number }

/** The `## Changelog` section's `### YYYY-MM-DD - <kind>` entries, with their line spans. */
export function changelogEntries(lines: readonly string[]): { entries: Entry[]; sectionEnd: number } {
  const startIdx = lines.findIndex((l) => /^## Changelog\s*$/.test(l));
  if (startIdx < 0) return { entries: [], sectionEnd: -1 };
  let end = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) if (/^## /.test(lines[i]!)) { end = i; break; }
  const entries: Entry[] = [];
  for (let i = startIdx + 1; i < end; i++) {
    const m = /^### (\d{4}-\d{2}-\d{2})\b\s*-?\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    if (entries.length) entries[entries.length - 1]!.end = i;
    entries.push({ date: m[1]!, kind: m[2]!.trim(), start: i, end });
  }
  return { entries, sectionEnd: end };
}

function fmField(text: string, key: string): string | null {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!fm) return null;
  const m = new RegExp(`^${key}:\\s*['"]?([^'"\\n]*)['"]?\\s*$`, 'm').exec(fm[1]!);
  return m ? m[1]!.trim() : null;
}

function setFmField(text: string, key: string, value: string): string {
  return text.replace(/^---\n([\s\S]*?)\n---/, (all, body: string) => {
    const re = new RegExp(`^${key}:.*$`, 'm');
    return re.test(body) ? `---\n${body.replace(re, `${key}: '${value}'`)}\n---` : all;
  });
}

/** The card's own dates: `updated_at` and its newest dated changelog entry. */
export function cardOwnDates(text: string): string[] {
  const out: string[] = [];
  const u = fmField(text, 'updated_at');
  if (u) out.push(u.slice(0, 10));
  const { entries } = changelogEntries(text.split('\n'));
  if (entries.length) out.push(entries.map((e) => e.date).sort().at(-1)!);
  return out;
}

export interface Rollback { text: string | null; status: string | null; updatedAt: string | null }

/**
 * A card as it was before the turn's local day (conservative: same-day entries written before the
 * turn go too). Born after the turn = absent. Status = the newest `Status →` entry left, else its
 * first `Status →` entry, else unchanged.
 */
export function rollbackCard(text: string, turnAt: string, bornAt: string | null): Rollback {
  const day = localDay(turnAt);
  if (bornAt !== null && Date.parse(bornAt) >= Date.parse(turnAt)) return { text: null, status: null, updatedAt: null };
  const created = fmField(text, 'created_at');
  if (bornAt === null && created && created.slice(0, 10) > day) return { text: null, status: null, updatedAt: null };
  const lines = text.split('\n');
  const { entries } = changelogEntries(lines);
  const drop = entries.filter((e) => e.date >= day);
  const keep = entries.filter((e) => e.date < day);
  const dropLines = new Set<number>();
  for (const e of drop) for (let i = e.start; i < e.end; i++) dropLines.add(i);
  let out = lines.filter((_, i) => !dropLines.has(i)).join('\n');
  const statusOf = (e: Entry): string | null => /^Status\s*→\s*(\S+)/.exec(e.kind)?.[1] ?? null;
  const kept = keep.map(statusOf).filter((s): s is string => s !== null);
  const all = entries.map(statusOf).filter((s): s is string => s !== null);
  // LIFO: the first kept status entry is the newest before the day; the last of all is the first ever.
  const status = kept[0] ?? all.at(-1) ?? null;
  if (status) out = setFmField(out, 'status', status);
  const updatedAt = keep.map((e) => e.date).sort().at(-1) ?? (created ? created.slice(0, 10) : null);
  if (updatedAt) out = setFmField(out, 'updated_at', updatedAt);
  return { text: out, status, updatedAt };
}

// ─── git ────────────────────────────────────────────────────────────────────

export interface CommitInfo { sha: string; at: string }

export function commitBefore(repo: string, at: string): CommitInfo | null {
  const r = spawnSync('git', ['-C', repo, 'log', '-1', `--before=${at}`, '--format=%H %cI', 'HEAD'], { encoding: 'utf-8' });
  const line = (r.stdout || '').trim();
  if (!line) return null;
  const [sha, iso] = line.split(' ');
  return { sha: sha!, at: new Date(iso!).toISOString() };
}

const treeCache = new Map<string, Map<string, string>>();
/** `_dream_context/<rel>` -> blob sha, for one commit. */
export function trackedAt(repo: string, sha: string): Map<string, string> {
  const key = `${repo}@${sha}`;
  const hit = treeCache.get(key);
  if (hit) return hit;
  const out = execFileSync('git', ['-C', repo, 'ls-tree', '-r', '-z', sha, '--', '_dream_context'], { maxBuffer: 1 << 28 }).toString('utf-8');
  const m = new Map<string, string>();
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    const [, type, blob] = rec.slice(0, tab).split(' ');
    if (type !== 'blob') continue;
    m.set(rec.slice(tab + 1).replace(/^_dream_context\//, ''), blob!);
  }
  treeCache.set(key, m);
  return m;
}

const blobCache = new Map<string, Buffer>();
export function blob(repo: string, sha: string): Buffer {
  const hit = blobCache.get(sha);
  if (hit) return hit;
  const b = execFileSync('git', ['-C', repo, 'cat-file', 'blob', sha], { maxBuffer: 1 << 28 });
  if (blobCache.size > 4000) blobCache.clear();
  blobCache.set(sha, b);
  return b;
}

// ─── walking ────────────────────────────────────────────────────────────────

export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const abs = join(dir, n);
      let st;
      try { st = lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) out.push(relative(root, abs).split(sep).join('/'));
    }
  };
  walk(root);
  return out;
}

/** Minutes (epoch-minute numbers) in which 50 or more cards were touched. */
export function bulkMinutes(root: string, rels: readonly string[]): Set<number> {
  const per = new Map<number, number>();
  for (const rel of rels) {
    if (!isCardRel(rel)) continue;
    try {
      const m = Math.floor(lstatSync(join(root, rel)).mtimeMs / 60_000);
      per.set(m, (per.get(m) ?? 0) + 1);
    } catch { /* raced */ }
  }
  return new Set([...per].filter(([, n]) => n >= BULK_TOUCH_MIN).map(([m]) => m));
}

// ─── doc keys ───────────────────────────────────────────────────────────────

/** A gold doc key (`task/<slug>`, `feature/<slug>`, `knowledge/<slug>` …) -> its file in the vault, or null. */
export function relOfKey(key: string, rels: ReadonlySet<string>): string | null {
  const k = key.replace(/^[^:]+::/, '');
  const slash = k.indexOf('/');
  const type = k.slice(0, slash); const slug = k.slice(slash + 1);
  const first = (...c: string[]): string | null => c.find((p) => rels.has(p)) ?? null;
  switch (type) {
    case 'task': return first(`state/${slug}.md`, `state/archive/${slug}.md`, `state/${slug}`);
    case 'feature': return first(`knowledge/features/${slug}.md`);
    case 'core': return first(`core/${slug}.md`, `core/${slug}`);
    case 'changelog': return first('core/CHANGELOG.json');
    case 'insight': return first(`lab/insights/${slug}.md`);
    case 'thesis': return first(`theses/${slug}.md`);
    case 'objective': return first(`core/objectives/${slug}.md`);
    case 'whiteboard': return [...rels].find((r) => r.startsWith(`whiteboards/${slug}/`)) ?? null;
    case 'knowledge': {
      const direct = first(`knowledge/${slug}.md`);
      if (direct) return direct;
      const base = slug.split('/').pop()!;
      return [...rels].find((r) => r.startsWith('knowledge/') && !r.startsWith('knowledge/features/') && r.endsWith(`/${base}.md`)) ?? null;
    }
    default: return null;
  }
}

// ─── the clone ──────────────────────────────────────────────────────────────

export function defaultSources(vault: string): CloneSources {
  const s1At = (() => { try { return readFileSync(join(s1Dir(vault), '..', 'T1.txt'), 'utf-8').trim(); } catch { return null; } })();
  const snaps: SnapshotSource[] = [{ dir: s0Dir(vault), at: T0 }];
  if (s1At) snaps.push({ dir: s1Dir(vault), at: s1At });
  return { snapshots: snaps, repo: (BRAIN_REPOS as Record<string, string>)[vault as VaultName] ?? null };
}

/** The earliest snapshot taken after the turn. */
export function snapshotFor(at: string, snaps: readonly SnapshotSource[]): SnapshotSource | null {
  return [...snaps].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).find((s) => Date.parse(s.at) > Date.parse(at)) ?? null;
}

export function neutralSleepState(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  out.debt = 0;
  out.sessions_since_last_sleep = 0;
  out.sessions = [];
  out.bookmarks = [];
  delete out.sleep_started_at;
  out.recall_mode = 'hybrid';
  return out;
}

function cpClone(src: string, dst: string): void {
  mkdir0700(dirname(dst));
  // APFS copy-on-write, times kept (recency reads mtime for some files).
  const r = spawnSync('cp', ['-c', '-R', '-p', src, dst], { encoding: 'utf-8' });
  if (r.status !== 0) {
    const r2 = spawnSync('cp', ['-R', '-p', src, dst], { encoding: 'utf-8' });
    if (r2.status !== 0) throw new Error(`cp failed: ${r.stderr || r2.stderr}`);
  }
}

export interface CloneOptions {
  sources?: CloneSources;
  /** Parent of the case folders (default `eval-frozen/dc-202611-t/`). */
  outRoot?: string;
  freeDisk?: (dir: string) => number;
  /** Write nothing outside memory; just compute labels (the label-share print). */
  dryRun?: boolean;
}

export function turnClone(c: CloneCase, o: CloneOptions = {}): CloneResult {
  const sources = o.sources ?? defaultSources(c.vault);
  const snap = snapshotFor(c.at, sources.snapshots);
  if (!snap) throw new Error(`${c.id}: no snapshot was taken after ${c.at}`);
  const srcRoot = join(snap.dir, '_dream_context');
  const outRoot = o.outRoot ?? cloneRootDir();
  const dir = join(outRoot, c.id);
  const root = join(dir, '_dream_context');
  let births: Record<string, string> = {};
  try { births = JSON.parse(readFileSync(join(snap.dir, 'births.json'), 'utf-8')); } catch { /* none */ }

  if (!o.dryRun) {
    requireFreeDisk(dirname(outRoot), undefined, o.freeDisk);
    rmrf(dir);
    mkdir0700(dir);
    cpClone(srcRoot, root);
  }
  const base = o.dryRun ? srcRoot : root;
  const atMs = Date.parse(c.at);
  const day = localDay(c.at);
  const rels = walkFiles(base);
  const bulk = bulkMinutes(base, rels);
  const commit = sources.repo ? commitBefore(sources.repo, c.at) : null;
  const tracked = commit && sources.repo ? trackedAt(sources.repo, commit.sha) : new Map<string, string>();
  const snapCommit = sources.repo ? commitBefore(sources.repo, snap.at) : null;
  const trackedSnap = snapCommit && sources.repo ? trackedAt(sources.repo, snapCommit.sha) : new Map<string, string>();

  const labels = new Map<string, FileLabel>();
  const removed: string[] = [];
  const remove = (rel: string): void => { removed.push(rel); if (!o.dryRun) rmSync(join(base, rel), { force: true }); };
  const writeRel = (rel: string, data: string | Buffer, mtime: number): void => {
    if (o.dryRun) return;
    const abs = join(base, rel);
    mkdir0700(dirname(abs));
    writeFileSync(abs, data);
    const t = new Date(Math.min(mtime, atMs - 60_000));
    utimesSync(abs, t, t);
  };

  for (const rel of rels) {
    if (LOCAL_ONLY.some((re) => re.test(rel)) || BINARY_EXT.test(rel)) { remove(rel); continue; }
    if (rel === 'state/.sleep.json') {
      if (!o.dryRun) {
        let raw: Record<string, unknown> = {};
        try { raw = JSON.parse(readFileSync(join(base, rel), 'utf-8')); } catch { /* none */ }
        writeFileSync(join(base, rel), JSON.stringify(neutralSleepState(raw), null, 2));
      }
      labels.set(rel, 'exact');
      continue;
    }
    const st = lstatSync(join(base, rel));
    if (st.mtimeMs < atMs) { labels.set(rel, 'exact'); continue; }
    const text = isCardRel(rel) ? readFileSync(join(base, rel), 'utf-8') : null;
    if (text !== null && bulk.has(Math.floor(st.mtimeMs / 60_000)) && cardOwnDates(text).every((d) => d < day)) {
      labels.set(rel, 'exact');
      continue;
    }
    const blobSha = tracked.get(rel);
    if (blobSha && sources.repo) {
      writeRel(rel, blob(sources.repo, blobSha), Date.parse(commit!.at));
      labels.set(rel, 'commit-version');
      continue;
    }
    if (trackedSnap.has(rel)) { remove(rel); continue; } // tracked later, not yet at the turn: born after
    const born = births[rel] ?? null;
    if (text !== null) {
      const rb = rollbackCard(text, c.at, born);
      if (rb.text === null) { remove(rel); continue; }
      const upd = rb.updatedAt ? Date.parse(`${rb.updatedAt}T12:00:00+03:00`) : atMs - 60_000;
      writeRel(rel, rb.text, upd);
      labels.set(rel, 'edited-after');
      continue;
    }
    if (born !== null && Date.parse(born) >= atMs) { remove(rel); continue; }
    labels.set(rel, 'edited-after');
  }
  // Tracked at the turn but absent from the snapshot (deleted later): from the commit.
  for (const [rel, blobSha] of tracked) {
    if (labels.has(rel) || removed.includes(rel) || BINARY_EXT.test(rel) || LOCAL_ONLY.some((re) => re.test(rel))) continue;
    if (!sources.repo) continue;
    writeRel(rel, blob(sources.repo, blobSha), Date.parse(commit!.at));
    labels.set(rel, 'commit-version');
  }

  if (!o.dryRun) {
    write0600(join(dir, 'FINGERPRINT.json'), JSON.stringify({ snapshotId: `turn/${c.id}`, case: c.id, vault: c.vault, at: c.at, snapshot: snap.dir, snapshotAt: snap.at, commit: commit?.sha ?? null }, null, 2));
    write0600(join(dir, 'now.txt'), c.at);
  }

  const present = new Set(labels.keys());
  const must: CloneResult['must'] = {};
  for (const k of c.mustKeys ?? []) {
    const rel = relOfKey(k, present);
    must[k] = { rel, label: rel ? labels.get(rel)! : 'missing' };
  }
  const order: MustLabel[] = ['missing', 'edited-after', 'commit-version', 'exact'];
  const mustLabels = Object.values(must).map((m) => m.label);
  const label = mustLabels.length ? order.find((l) => mustLabels.includes(l))! : null;
  const counts = { exact: 0, 'edited-after': 0, 'commit-version': 0, removed: removed.length };
  for (const l of labels.values()) counts[l]++;
  return {
    dir, root, snapshot: snap.dir, gapHours: (Date.parse(snap.at) - atMs) / 3_600_000,
    labels, removed, counts, must, label, commit: commit?.sha ?? null,
  };
}

/** Leftovers of a crashed run: every case folder and CoW copy under the clone root. */
export function sweepClones(outRoot = cloneRootDir()): number {
  if (!existsSync(outRoot)) return 0;
  let n = 0;
  for (const name of readdirSync(outRoot)) { rmrf(join(outRoot, name)); n++; }
  return n;
}

/** A per-run CoW copy of a case clone (each replay and each agent run gets its own). */
export function cowCopy(caseDir: string, tag: string, freeDisk?: (d: string) => number): string {
  requireFreeDisk(dirname(caseDir), undefined, freeDisk);
  const dst = `${caseDir}.${tag}`;
  rmrf(dst);
  const r = spawnSync('cp', ['-c', '-R', '-p', caseDir, dst], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`cp -c failed: ${r.stderr}`);
  return dst;
}

