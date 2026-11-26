import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
import { runJudge, type JudgeCall } from '../recall-judge.js';
import type { MergeClass } from './semantic-merge.js';

/**
 * The merge a waiting team merge gets when nobody can run /dream-sync (owner, 2026-11-25: "uyku
 * dream sync conflictte vazgeçmiş ve kopmuş insanlar var"). Two teammates' sleeps rewrite the same
 * section of a core or knowledge file; the CLI rightly refuses to pick a side, and until now the
 * merge then waited for a person to run /dream-sync. In the post-sleep child, the daily background
 * sync and the session-start pull nobody was there, so the brain stopped syncing for good.
 *
 * Here the file is merged on the spot: first by a model (one tool-less `claude -p` call that writes
 * the file carrying both sides), and when that is not possible (no Claude on this machine, signed
 * out, a timeout, an answer that fails the checks) by git's line union, which keeps every line
 * either side wrote. Neither path drops what someone wrote; the next sleep tidies a doubled line.
 */

export interface ProseSides {
  /** Repo-relative path, for the prompt only. */
  path: string;
  base: string;
  ours: string;
  theirs: string;
}

export interface ProseMerge {
  content: string;
  way: 'model' | 'union';
}

/** One model merge may take this long; the sync never waits longer on one file. */
export const MODEL_MERGE_TIMEOUT_MS = 180_000;
/** The model the merge runs on (sub-agents run on Opus, soul rule). */
export const MODEL_MERGE_MODEL = 'opus';
/** Less time than this left: the model is not started, the union merges. */
export const MODEL_MERGE_MIN_MS = 30_000;
/** A side above this is not sent to the model (the union still merges it). */
export const MODEL_MERGE_MAX_CHARS = 60_000;

const MARKER_RE = /^(<{7}|>{7})(\s|$)/m;

/**
 * Only markdown prose is merged without a person: a knowledge or feature doc, a core file, a
 * person's constitution (`other`). JSON, scripts, pictures, whiteboards and agent manifests have
 * their own rules or none a line merge respects: they wait for /dream-sync as before.
 */
export function autoMergeable(relPath: string, cls: MergeClass): boolean {
  return /\.md$/i.test(relPath) && (cls === 'knowledge-md' || cls === 'feature-md' || cls === 'other');
}

/** Whether a text still carries a git conflict marker (an opening or a closing one; a lone
 *  `=======` is a markdown heading underline). */
export function hasConflictMarkers(text: string): boolean {
  return MARKER_RE.test(text);
}

/**
 * A conflicted file somebody kept writing into (a sleep, an insert, half a hand resolution): its
 * text as it is, both sides of every marked hunk kept (ours first), the marker lines and the
 * diff3 base section removed. Nothing in the file is dropped, nothing is rebuilt from git's stages.
 */
export function keepBothMarkedSides(text: string): string {
  const out: string[] = [];
  let state: 'out' | 'ours' | 'base' | 'theirs' = 'out';
  for (const line of text.split(/(?<=\n)/)) {
    const bare = line.replace(/\r?\n$/, '');
    if (/^<{7}(\s|$)/.test(bare)) { state = 'ours'; continue; }
    if (state !== 'out' && /^\|{7}(\s|$)/.test(bare)) { state = 'base'; continue; }
    if (state !== 'out' && bare === '=======') { state = 'theirs'; continue; }
    if (state !== 'out' && /^>{7}(\s|$)/.test(bare)) { state = 'out'; continue; }
    if (state === 'base') continue;
    out.push(line);
  }
  // Both sides of a frontmatter hunk would repeat its keys (both sleeps bump `updated:`): one each.
  const kept = out.join('');
  const { fm, body } = splitFrontmatter(kept);
  return fm === null ? kept : `---\n${dedupeFrontmatter(fm)}---\n${body}`;
}

/** A key's value without its quotes, for comparing two stamps. */
function stampOf(block: string): string {
  return block.replace(/^[^:]*:\s*/, '').trim().replace(/^['"]|['"]$/g, '');
}

/** One block per key, in first-seen order: an `updated*` key keeps the later stamp, any other the
 *  first (ours). */
export function dedupeFrontmatter(fm: string): string {
  const keys: string[] = [];
  const map = new Map<string, string>();
  let cur: string | null = null;
  let lead = '';
  const blocks: { key: string; text: string }[] = [];
  for (const line of fm.split(/(?<=\n)/)) {
    const k = line.match(/^([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*:/);
    if (k) { cur = k[1]; blocks.push({ key: cur, text: line }); continue; }
    if (cur === null) { lead += line; continue; }
    blocks[blocks.length - 1].text += line;
  }
  for (const b of blocks) {
    const had = map.get(b.key);
    if (had === undefined) { keys.push(b.key); map.set(b.key, b.text); continue; }
    if (/^updated/i.test(b.key) && stampOf(b.text) > stampOf(had)) map.set(b.key, b.text);
  }
  return lead + keys.map((k) => { const v = map.get(k)!; return v.endsWith('\n') ? v : `${v}\n`; }).join('');
}

/** A leading `---` frontmatter block (its lines, trailing newline kept) and the rest. */
export function splitFrontmatter(text: string): { fm: string | null; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?\r?\n)?---(\r?\n|$)/);
  if (!m) return { fm: null, body: text };
  return { fm: m[1] ?? '', body: text.slice(m[0].length) };
}

/** Top-level `key:` blocks of a frontmatter (a key's continuation lines ride with it). */
function fmBlocks(fm: string): { keys: string[]; map: Map<string, string> } {
  const keys: string[] = [];
  const map = new Map<string, string>();
  let cur: string | null = null;
  let lead = '';
  for (const line of fm.split(/(?<=\n)/)) {
    const k = line.match(/^([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*:/);
    if (k) { cur = k[1]; keys.push(cur); map.set(cur, line); continue; }
    if (cur === null) { lead += line; continue; }
    map.set(cur, (map.get(cur) ?? '') + line);
  }
  if (lead) { keys.unshift(''); map.set('', lead); }
  return { keys, map };
}

/**
 * The frontmatter, key by key: a key one side changed takes that side; both changed it: an
 * `updated*` stamp takes the later value, anything else keeps ours. A line union here would keep
 * two `updated:` lines, which no YAML reader accepts (every sleep bumps it on both sides).
 */
export function mergeFrontmatter(base: string, ours: string, theirs: string): string {
  const b = fmBlocks(base).map;
  const o = fmBlocks(ours);
  const t = fmBlocks(theirs);
  const order = [...o.keys, ...t.keys.filter((k) => !o.map.has(k))];
  let out = '';
  for (const key of order) {
    const bv = b.get(key);
    const ov = o.map.get(key);
    const tv = t.map.get(key);
    let v: string | undefined;
    if (ov === tv) v = ov;
    else if (ov === bv) v = tv;
    else if (tv === bv) v = ov;
    else if (ov === undefined || tv === undefined) v = ov ?? tv;
    else v = /^updated/i.test(key) ? (stampOf(ov) > stampOf(tv) ? ov : tv) : ov;
    if (v !== undefined) out += v.endsWith('\n') ? v : `${v}\n`;
  }
  return out;
}

/** A merged markdown file a reader can take: no markers, and frontmatter that parses. */
export function validMarkdown(text: string): boolean {
  if (text.trim() === '' || hasConflictMarkers(text)) return false;
  if (!/^---\r?\n/.test(text)) return true;
  try {
    matter(text, {} as never);
    return true;
  } catch {
    return false;
  }
}

/**
 * git's own line union of a three-way merge (`git merge-file --union`): where both sides changed
 * the same lines, both versions are kept, ours first, without markers. A line one side deleted and
 * the other left alone goes, as in any merge. Null only when git itself fails.
 */
export function unionMerge(sides: Pick<ProseSides, 'base' | 'ours' | 'theirs'>): string | null {
  const o = splitFrontmatter(sides.ours);
  const t = splitFrontmatter(sides.theirs);
  if (o.fm !== null && t.fm !== null) {
    const b = splitFrontmatter(sides.base);
    const body = unionLines({ base: b.body, ours: o.body, theirs: t.body });
    if (body === null) return null;
    return `---\n${mergeFrontmatter(b.fm ?? '', o.fm, t.fm)}---\n${body}`;
  }
  return unionLines(sides);
}

function unionLines(sides: Pick<ProseSides, 'base' | 'ours' | 'theirs'>): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'dc-union-'));
  try {
    const f = (name: string, text: string): string => { const p = join(dir, name); writeFileSync(p, text, 'utf-8'); return p; };
    const ours = f('ours', sides.ours);
    const base = f('base', sides.base);
    const theirs = f('theirs', sides.theirs);
    try {
      return execFileSync('git', ['merge-file', '-p', '--union', ours, base, theirs], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      // merge-file exits with the conflict count; --union leaves none, but read stdout either way.
      const out = (err as { stdout?: string | Buffer }).stdout;
      return out !== undefined && out !== null && String(out) !== '' ? String(out) : null;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const MODEL_MERGE_PROMPT = `Two people edited the same markdown file of a project's memory (an AI agent's notes: rules, decisions,
known issues, knowledge). Below are the common ancestor (BASE), this machine's version (OURS) and the
teammate's version (THEIRS). Write the ONE file that keeps what both of them meant:
- every fact, rule, bullet and section either side added or changed stays; nothing either side wrote is dropped,
- where both changed the same text, write one version that carries both points (no duplicate bullets),
- a line one side deleted and the other left unchanged stays deleted,
- keep the frontmatter, the headings and their order; do not add commentary, do not summarise.
Answer with the whole merged file between <merged> and </merged> and nothing else.`;

export function modelMergePrompt(sides: ProseSides): string {
  return `${MODEL_MERGE_PROMPT}\n\nFILE: ${sides.path}\n\n<base>\n${sides.base}\n</base>\n\n<ours>\n${sides.ours}\n</ours>\n\n<theirs>\n${sides.theirs}\n</theirs>\n`;
}

/** The merged file in a model answer, when it passes the checks (null otherwise). */
export function readModelMerge(sides: ProseSides, answer: string): string | null {
  const m = answer.match(/<merged>\n?([\s\S]*?)\n?<\/merged>/);
  if (!m) return null;
  let text = m[1];
  if (!validMarkdown(text)) return null;
  // One side word for word while the other changed: the other side was dropped.
  const same = (a: string, c: string): boolean => a.trim() === c.trim();
  if ((same(text, sides.ours) && !same(sides.theirs, sides.base)) || (same(text, sides.theirs) && !same(sides.ours, sides.base))) {
    if (!same(sides.ours, sides.theirs)) return null;
  }
  // Far shorter than the longer side: something was dropped (or summarised away).
  const longer = Math.max(sides.ours.length, sides.theirs.length);
  if (text.length < longer * 0.8) return null;
  // Every heading both sides keep stays.
  const headings = (s: string): string[] => s.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.trim());
  const theirsHeads = new Set(headings(sides.theirs));
  const lines = new Set(text.split('\n').map((l) => l.trim()));
  for (const h of headings(sides.ours)) if (theirsHeads.has(h) && !lines.has(h)) return null;
  // Frontmatter that both sides open with stays first.
  if (sides.ours.startsWith('---\n') && sides.theirs.startsWith('---\n') && !text.startsWith('---\n')) return null;
  if (sides.ours.endsWith('\n') && !text.endsWith('\n')) text += '\n';
  return text;
}

export interface MergeProseOpts {
  /** Try the model first (default: unless DREAMCONTEXT_BRAIN_MERGE_MODEL is `off`). */
  model?: boolean;
  /** The whole auto-merge's deadline (epoch ms): the model is not started past it. */
  deadlineAt?: number;
  /** The one model call (tests inject it). */
  run?: (prompt: string, deadlineAt: number) => Promise<JudgeCall>;
  now?: () => number;
}

/**
 * Merge one prose file both sides changed: the model's file when it answers well, else the line
 * union. Null only when neither could produce a file.
 */
export async function mergeProse(sides: ProseSides, o: MergeProseOpts = {}): Promise<ProseMerge | null> {
  const now = o.now ?? Date.now;
  const useModel = o.model ?? process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL !== 'off';
  const fits = Math.max(sides.base.length, sides.ours.length, sides.theirs.length) <= MODEL_MERGE_MAX_CHARS;
  const until = Math.min(now() + MODEL_MERGE_TIMEOUT_MS, o.deadlineAt ?? Infinity);
  if (useModel && fits && until - now() >= MODEL_MERGE_MIN_MS) {
    const run = o.run ?? ((prompt: string, deadlineAt: number) => runJudge(prompt, deadlineAt, { model: MODEL_MERGE_MODEL }));
    try {
      const r = await run(modelMergePrompt(sides), until);
      if (r.outcome === 'answered') {
        const merged = readModelMerge(sides, r.text);
        if (merged !== null) return { content: merged, way: 'model' };
      }
    } catch { /* the union below */ }
  }
  const union = unionMerge(sides);
  return union === null || !validMarkdown(union) ? null : { content: union, way: 'union' };
}
