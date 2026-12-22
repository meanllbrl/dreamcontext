/**
 * A long brain file as its heading map (plan baslik-okuma, owner rule 7wdrmcbi2l).
 *
 * Memory files are never split or forced shorter. When memory points an agent at a long file, the agent gets
 * the file's headings with their line ranges and sizes, picks the ones it needs, and only those load
 * (`dreamcontext memory read <file> --sections "A|B"`, or its own Read with offset/limit from the range).
 * Measured 2026-12-17: 73 of 234 knowledge files were over 20k chars (the largest PRD ~290k), and the
 * recall hook told the agent to read a 25k file whole.
 *
 * Line numbers are 1-based and count from the file's first line (frontmatter included), so a range is a
 * Read offset as is. Fence-aware: a `#` line inside a code fence is code. Cached per file under the memory
 * index's cache folder, keyed by mtime + size.
 */
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A file at or above this many characters is "long": memory names its headings instead of telling it read whole. */
export const LONG_FILE_CHARS = 10_000;

export interface Section {
  /** 1 for `#`, 2 for `##`, 3 for `###`. */
  level: number;
  heading: string;
  /** First and last line, 1-based, inclusive. */
  start: number;
  end: number;
  chars: number;
}

export interface SectionMap {
  chars: number;
  lines: number;
  /** Lines before the first heading (frontmatter, intro): 1..introEnd. 0 when the file opens on a heading. */
  introEnd: number;
  sections: Section[];
}

const HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

/** The heading map of a markdown text (levels 1-3). Each section runs to the next heading of ANY level 1-3. */
export function buildSectionMap(text: string): SectionMap {
  const lines = text.split('\n');
  const lineChars = lines.map((l) => l.length + 1);
  const heads: Array<{ level: number; heading: string; line: number }> = [];
  let inFence = false;
  let inFront = lines[0]?.trim() === '---';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inFront) { if (i > 0 && line.trim() === '---') inFront = false; continue; }
    if (FENCE_RE.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = HEADING_RE.exec(line);
    if (m) heads.push({ level: m[1]!.length, heading: m[2]!.trim(), line: i + 1 });
  }
  const sum = (from: number, to: number): number => {
    let n = 0;
    for (let i = from - 1; i < to; i++) n += lineChars[i] ?? 0;
    return n;
  };
  const sections: Section[] = heads.map((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1]!.line - 1 : lines.length;
    return { level: h.level, heading: h.heading, start: h.line, end, chars: sum(h.line, end) };
  });
  return { chars: text.length, lines: lines.length, introEnd: heads.length > 0 ? heads[0]!.line - 1 : lines.length, sections };
}

/** A section with every sub-heading under it: its own start to the line before the next heading of its level or higher. */
export function sectionWithChildren(map: SectionMap, idx: number): { start: number; end: number } {
  const s = map.sections[idx]!;
  let end = map.lines;
  for (let j = idx + 1; j < map.sections.length; j++) {
    if (map.sections[j]!.level <= s.level) { end = map.sections[j]!.start - 1; break; }
  }
  return { start: s.start, end };
}

// ─── Cache ──────────────────────────────────────────────────────────────────

interface CacheEntry { v: number; mtimeMs: number; size: number; map: SectionMap }
const CACHE_V = 1;
const memo = new Map<string, CacheEntry>();

function cacheDir(home: string, create: boolean): string | null {
  const chain = [join(home, '.dreamcontext'), join(home, '.dreamcontext', 'recall-cache'), join(home, '.dreamcontext', 'recall-cache', 'section-maps')];
  for (const p of chain) {
    try { if (lstatSync(p).isSymbolicLink()) return null; } catch {
      if (!create) return null;
      try { mkdirSync(p, { recursive: true, mode: 0o700 }); } catch { return null; }
    }
  }
  return chain[2]!;
}

/**
 * The heading map of a file on disk, or null (missing, a link, not a regular file). Symlinks are refused
 * (vault rule: every path reading vault content rejects symlinks). Cached by mtime + size.
 */
export function sectionMapFor(absPath: string, opts: { home?: string } = {}): SectionMap | null {
  let st;
  try {
    const l = lstatSync(absPath);
    if (l.isSymbolicLink() || !l.isFile()) return null;
    st = statSync(absPath);
  } catch { return null; }
  const key = (() => { try { return realpathSync(absPath); } catch { return absPath; } })();
  const hit = memo.get(key);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.map;
  const home = opts.home ?? homedir();
  const dir = cacheDir(home, false);
  const file = dir ? join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 20)}.json`) : null;
  if (file) {
    try {
      if (!lstatSync(file).isSymbolicLink()) {
        const raw = JSON.parse(readFileSync(file, 'utf-8')) as CacheEntry;
        if (raw.v === CACHE_V && raw.mtimeMs === st.mtimeMs && raw.size === st.size && raw.map && Array.isArray(raw.map.sections)) {
          memo.set(key, raw);
          return raw.map;
        }
      }
    } catch { /* built below */ }
  }
  let text: string;
  try { text = readFileSync(absPath, 'utf-8'); } catch { return null; }
  const entry: CacheEntry = { v: CACHE_V, mtimeMs: st.mtimeMs, size: st.size, map: buildSectionMap(text) };
  memo.set(key, entry);
  // Only a long file is worth a cache file: a short one is never mapped for the agent.
  if (text.length >= LONG_FILE_CHARS) {
    try {
      const d = cacheDir(home, true);
      if (d) {
        const f = join(d, `${createHash('sha256').update(key).digest('hex').slice(0, 20)}.json`);
        const tmp = `${f}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
        renameSync(tmp, f);
      }
    } catch { /* the answer is still right */ }
  }
  return entry.map;
}

/** Test seam. */
export function resetSectionMapMemo(): void { memo.clear(); }

// ─── Rendering ─────────────────────────────────────────────────────────────

function size(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}

function flat(text: string, max: number): string {
  const f = text.replace(/\s+/g, ' ').trim();
  return f.length > max ? `${f.slice(0, max - 1)}…` : f;
}

/** Fold for heading matching: lower case, Turkish dotted/dotless i and diacritics folded. */
export function foldHeading(s: string): string {
  return s.replace(/^\s*#+\s*/, '').toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/\s+/g, ' ').trim();
}

/** The read command an agent runs for chosen headings. `file` is as the agent would type it. */
export function readCommandFor(file: string): string {
  return `dreamcontext memory read ${file} --sections "<heading>|<heading>"`;
}

export interface HeadingListOpts {
  /** Line prefix (indent). */
  indent?: string;
  /** Character room for the heading lines; the rest is counted in one line. */
  room?: number;
  /** A heading to mark as where the match was (recall's matched passage). */
  matched?: string;
  /** The path the agent types into `memory read` (default: none, then the hint line is left out). */
  file?: string;
  /** Every heading level 1-3, however many (the full list `memory read` prints). */
  all?: boolean;
  /** The prompt hook's form (plan baslik-okuma, review r1): shorter lines and hint, for a small room. */
  compact?: boolean;
}

/**
 * The heading list of a long file, one line per heading: `§ L12-80 (3k) Heading`. Level 1-2 always; level 3
 * too when the whole list stays short (at most 30 entries). Cut at `room` chars, the rest counted with the
 * command that lists them all. Ends with the one line telling the agent how to load only what it picked.
 */
export function renderHeadingList(map: SectionMap, opts: HeadingListOpts = {}): string[] {
  const indent = opts.indent ?? '    ';
  const room = opts.room ?? 1_500;
  const withL3 = opts.all === true || map.sections.length <= 30;
  const want = opts.matched ? foldHeading(opts.matched) : '';
  // The matched heading is always listed, whatever its level and however small the room.
  const shown = map.sections.filter((s) => s.level <= 2 || withL3 || (want && foldHeading(s.heading) === want));
  const lineOf = (s: Section): string => {
    const pad = s.level >= 3 ? '  ' : s.level === 2 ? ' ' : '';
    const mark = want && foldHeading(s.heading) === want ? '  ← matched' : '';
    return `${indent}§ L${s.start}-${s.end} (${size(s.chars)}) ${pad}${flat(s.heading, opts.compact ? 60 : 90)}${mark}`;
  };
  const keep = new Set<Section>();
  let used = 0;
  const matched = want ? shown.find((s) => foldHeading(s.heading) === want) : undefined;
  if (matched) { keep.add(matched); used += lineOf(matched).length + 1; }
  for (const s of shown) {
    if (keep.has(s)) continue;
    const len = lineOf(s).length + 1;
    if (used + len > room && keep.size > 0) continue;
    used += len;
    keep.add(s);
  }
  const out = shown.filter((s) => keep.has(s)).map(lineOf);
  const cut = shown.length - keep.size;
  if (cut > 0) out.push(`${indent}… ${cut} more heading${cut === 1 ? '' : 's'}${opts.file && !opts.compact ? ` (\`dreamcontext memory read ${opts.file}\` lists them all)` : ''}`);
  if (opts.file) {
    out.push(opts.compact
      ? `${indent}→ ${size(map.chars)} chars: \`dreamcontext memory read ${opts.file}\` lists every heading, \`--sections "A|B"\` loads only those; never read it whole.`
      : `${indent}→ Long file (${size(map.chars)} chars): load only the headings you need: \`${readCommandFor(opts.file)}\`, or Read with offset/limit from a line range above. Never read it whole.`);
  }
  return out;
}

/** True when this text or size counts as a long file. */
export function isLongFile(chars: number): boolean { return chars >= LONG_FILE_CHARS; }

/**
 * The note an allowed whole-file Read of a long brain file carries (plan baslik-okuma, step 4): never a block,
 * the read goes on; the agent gets the file's heading list and is told to pick headings next time. Null for a
 * Read with offset/limit, a file outside a `_dream_context/`, a non-markdown or short file, or a link.
 */
export function longReadNote(toolName: string, toolInput: Record<string, unknown>, opts: { home?: string } = {}): string | null {
  if (toolName !== 'Read') return null;
  const file = typeof toolInput.file_path === 'string' ? toolInput.file_path : '';
  if (!/[\\/]_dream_context[\\/]/.test(file)) return null;
  if (toolInput.offset !== undefined || toolInput.limit !== undefined) return null;
  // The ship logs (step 5): the latest entries by command, older ones by query; never the whole file.
  if (/[\\/]_dream_context[\\/]core[\\/]CHANGELOG\.json$/.test(file)) {
    return 'core/CHANGELOG.json is never read whole: `dreamcontext changelog list` prints the latest 10; `--grep <text>` or `--page <n>` reaches older ones.';
  }
  if (/[\\/]_dream_context[\\/]core[\\/]RELEASES\.json$/.test(file)) {
    return 'core/RELEASES.json is never read whole: `dreamcontext core releases list` prints the latest 5; `--grep <text>` or `core releases show <version>` reaches older ones.';
  }
  if (!file.endsWith('.md')) return null;
  const map = sectionMapFor(file, opts);
  if (!map || !isLongFile(map.chars) || map.sections.length < 2) return null;
  const rel = file.slice(file.search(/[\\/]_dream_context[\\/]/) + 1).replace(/\\/g, '/');
  return [
    `Long brain file read whole (${size(map.chars)} chars). Next time load only the headings you need: \`${readCommandFor(rel)}\` or Read with offset/limit from a line range. Its headings:`,
    ...renderHeadingList(map, { indent: '  ', room: 2_500 }),
  ].join('\n');
}
