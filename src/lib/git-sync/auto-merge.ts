import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
import { runJudge, type JudgeCall } from '../recall-judge.js';
import type { MergeClass } from './semantic-merge.js';
import { extendLease, runGitBuffer } from './sync-run.js';

/**
 * The merge of a note two people changed in the same section (owner, 2026-11-25: "uyku dream sync
 * conflictte vazgeçmiş ve kopmuş insanlar var"). The rules rightly refuse to pick a side, and a
 * merge that waits for a person stops the brain for good, so every sync merges it on the spot.
 *
 * First by a model (one tool-less `claude -p` call that writes the file carrying both sides), and
 * when that is not possible (no Claude on this machine, signed out, a timeout, an answer that
 * fails the checks) by git's line union, which keeps every line either side wrote. Neither path
 * drops what someone wrote; the next sleep tidies a doubled line. A note neither can write is held.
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

const MARKER_RE = /^(<{7,}|>{7,})(\s|$)/m;

/**
 * Only markdown prose is merged without a person: a knowledge or feature doc, a core file, a
 * person's constitution (`other`). JSON, scripts, pictures, whiteboards and agent manifests have
 * their own rules or none a line merge respects: they are held for the next sleep.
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
    return mergeFile(dir, ['--union', ours, base, theirs]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `git merge-file -p`: its text, or null when git failed. Its exit code is the number of
 *  conflicts (at most 127), not a failure: the text is there all the same. */
export function mergeFile(cwd: string, args: string[]): string | null {
  const out = runGitBuffer(cwd, ['merge-file', '-p', ...args], { okUpTo: 127 }).toString('utf-8');
  return out === '' ? null : out;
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

/**
 * Why `text` is not a good join of the two sides, or null when it is: a marker left, a side dropped,
 * a heading both sides keep gone, far shorter than the longer side. The one check of the model's
 * merge and of what sleep settles (`held-settle.ts`).
 */
export function proseProblem(sides: Pick<ProseSides, 'base' | 'ours' | 'theirs'>, text: string): string | null {
  return noteProblem(sides.base, [sides.ours, sides.theirs], text);
}

/** The same for any number of versions somebody joined into `text`. */
export function noteProblem(base: string, originals: readonly string[], text: string): string | null {
  if (hasConflictMarkers(text)) return 'a conflict marker is still in it';
  if (text.trim() === '') return 'it is empty';
  // Asked for only where every original has it: one with a broken frontmatter could never be joined.
  if (!validMarkdown(text) && originals.every(validMarkdown)) return 'its frontmatter does not parse';
  // One side word for word while another changed: the other side was dropped.
  const same = (a: string, c: string): boolean => a.trim() === c.trim();
  const asItIs = originals.find((o) => same(text, o));
  if (asItIs !== undefined && originals.some((o) => !same(o, asItIs) && !same(o, base))) {
    return 'it is one side word for word, and what the other side changed is gone';
  }
  // Far shorter than the longer side: something was dropped (or summarised away). Of several, one may
  // have cut on purpose what the others grew from: then the shortest says how short it may be.
  const lengths = originals.map((o) => o.length);
  if (text.length < (originals.length > 2 ? Math.min(...lengths) : Math.max(...lengths)) * 0.8) return 'it is far shorter than the longer side: something was dropped';
  // Every heading all of them keep stays.
  const headings = (t: string): string[] => t.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.trim());
  const others = originals.slice(1).map((o) => new Set(headings(o)));
  const lines = new Set(text.split('\n').map((l) => l.trim()));
  for (const h of headings(originals[0]!)) if (others.every((o) => o.has(h)) && !lines.has(h)) return `the heading "${h}", which both sides keep, is gone`;
  // Frontmatter that all of them open with stays first.
  if (originals.every((o) => o.startsWith('---\n')) && !text.startsWith('---\n')) return 'the frontmatter is gone';
  return null;
}

/** The merged file in a model answer, when it passes the checks (null otherwise). */
export function readModelMerge(sides: ProseSides, answer: string): string | null {
  const m = answer.match(/<merged>\n?([\s\S]*?)\n?<\/merged>/);
  if (!m || proseProblem(sides, m[1]) !== null) return null;
  return sides.ours.endsWith('\n') && !m[1].endsWith('\n') ? `${m[1]}\n` : m[1];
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
    extendLease(`merging ${sides.path}`, until - now());
    try {
      const r = await run(modelMergePrompt(sides), until);
      if (r.outcome === 'answered') {
        const merged = readModelMerge(sides, r.text);
        if (merged !== null) return { content: merged, way: 'model' };
      }
    } catch { /* the union below */ }
  }
  const union = unionMerge(sides);
  return union === null || union.trim() === '' || hasConflictMarkers(union) || (!validMarkdown(union) && validMarkdown(sides.ours) && validMarkdown(sides.theirs)) ? null : { content: union, way: 'union' };
}
