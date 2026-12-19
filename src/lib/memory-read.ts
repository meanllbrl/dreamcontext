/**
 * `dreamcontext memory read <file> [--sections "A|B"]` (plan baslik-okuma): a long brain file is loaded by the
 * headings the agent picked, never whole. With no `--sections` it prints the file's title, one-sentence summary
 * and every heading with its line range and size; with them, only those sections (each with its sub-headings),
 * several in one call. Works the same on memory V1 and V2: it reads files, not records.
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { buildSectionMap, foldHeading, renderHeadingList, sectionWithChildren, type SectionMap } from './section-map.js';

export interface ReadTarget { abs: string; shown: string }

/**
 * The file an agent named, inside a brain: `knowledge/x.md`, `_dream_context/knowledge/x.md`, or an absolute
 * path under some `_dream_context/` (a connected vault's hit). Markdown only; links refused (the file and every
 * folder above it inside the brain), and the real path must stay inside the brain it names.
 */
export function resolveBrainFile(contextRoot: string, arg: string): ReadTarget | { error: string } {
  const raw = arg.trim();
  if (!raw.endsWith('.md')) return { error: `Not a markdown brain file: ${raw}` };
  let abs: string;
  let brain: string;
  if (isAbsolute(raw)) {
    const at = raw.lastIndexOf(`${sep}_dream_context${sep}`);
    if (at < 0) return { error: `Not inside a brain (_dream_context/): ${raw}` };
    brain = raw.slice(0, at + `${sep}_dream_context`.length);
    abs = raw;
  } else {
    const rel = raw.replace(/^\.\//, '').replace(/^_dream_context\//, '');
    if (rel.split('/').includes('..')) return { error: `A path with .. is refused: ${raw}` };
    brain = contextRoot;
    abs = join(contextRoot, rel);
  }
  try {
    let realBrain: string;
    try { realBrain = realpathSync(brain); } catch { return { error: `No brain at ${brain}` }; }
    // Every step from the brain down to the file is checked for a link.
    const parts = relative(brain, abs).split(sep);
    let cur = brain;
    for (const p of parts) {
      cur = join(cur, p);
      if (lstatSync(cur).isSymbolicLink()) return { error: `A link is never read as memory: ${raw}` };
    }
    const real = realpathSync(abs);
    if (real !== realBrain && !real.startsWith(realBrain + sep)) return { error: `Outside the brain: ${raw}` };
    if (!lstatSync(abs).isFile()) return { error: `Not a file: ${raw}` };
  } catch {
    return { error: `No such file in the brain: ${raw}` };
  }
  const shown = isAbsolute(raw) ? raw : relative(contextRoot, abs).split(sep).join('/');
  return { abs, shown };
}

/** Title and the description's first sentence, from the frontmatter (or the first heading). */
export function titleAndSummary(text: string): { title: string; summary: string } {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  const field = (k: string): string => {
    const m = fm ? new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(fm[1]!) : null;
    if (!m) return '';
    const v = m[1]!.trim();
    // A YAML block scalar (`>-`, `|`): its indented lines below are the value.
    if (/^[>|][-+]?$/.test(v)) {
      const rest = fm![1]!.slice(m.index + m[0].length).split('\n').slice(1);
      const body: string[] = [];
      for (const l of rest) { if (/^\s+\S/.test(l)) body.push(l.trim()); else if (l.trim() === '') continue; else break; }
      return body.join(' ');
    }
    return v.replace(/^["']|["']$/g, '');
  };
  const h1 = /^#\s+(.+)$/m.exec(text);
  const title = field('name') || field('title') || (h1 ? h1[1]!.trim() : '');
  const desc = field('description');
  const first = /^(.*?[.!?])(\s|$)/.exec(desc);
  return { title, summary: first ? first[1]! : desc };
}

export interface PickResult {
  /** The text printed, sections in the asked order. */
  blocks: Array<{ heading: string; start: number; end: number; text: string }>;
  /** Asked names no heading matched. */
  missing: string[];
}

/**
 * The asked sections of a file. A name matches a heading folded-equal first, else one whose folded text
 * contains it; `L12-80` is a line range. Each match carries its sub-headings. A section already inside an
 * earlier pick is not printed twice.
 */
export function pickSections(text: string, map: SectionMap, asked: readonly string[]): PickResult {
  const lines = text.split('\n');
  const blocks: PickResult['blocks'] = [];
  const missing: string[] = [];
  const covered = (s: number, e: number): boolean => blocks.some((b) => b.start <= s && b.end >= e);
  for (const nameRaw of asked) {
    const name = nameRaw.trim();
    if (!name) continue;
    const range = /^L?(\d+)\s*-\s*L?(\d+)$/i.exec(name);
    let picks: Array<{ heading: string; start: number; end: number }> = [];
    if (range) {
      const s = Math.max(1, Number(range[1]));
      const e = Math.min(lines.length, Number(range[2]));
      if (s <= e) picks = [{ heading: `lines ${s}-${e}`, start: s, end: e }];
    } else {
      const want = foldHeading(name);
      let idx = map.sections.map((s, i) => (foldHeading(s.heading) === want ? i : -1)).filter((i) => i >= 0);
      // Part of a heading only from 3 letters on: a one-letter name would match nearly every heading.
      if (idx.length === 0 && want.length >= 3) idx = map.sections.map((s, i) => (foldHeading(s.heading).includes(want) ? i : -1)).filter((i) => i >= 0);
      // A level-1 heading is the file's title: its own lines only, never the whole file under it.
      picks = idx.map((i) => {
        const s = map.sections[i]!;
        return { heading: s.heading, ...(s.level === 1 ? { start: s.start, end: s.end } : sectionWithChildren(map, i)) };
      });
    }
    if (picks.length === 0) { missing.push(name); continue; }
    for (const p of picks) {
      if (covered(p.start, p.end)) continue;
      blocks.push({ ...p, text: lines.slice(p.start - 1, p.end).join('\n').replace(/\s+$/, '') });
    }
  }
  return { blocks, missing };
}

export interface MemoryReadOutput { code: number; text: string }

/** The command's whole answer as text (the CLI prints it). */
export function memoryRead(contextRoot: string, file: string, sections?: string): MemoryReadOutput {
  const target = resolveBrainFile(contextRoot, file);
  if ('error' in target) return { code: 1, text: target.error };
  const text = readFileSync(target.abs, 'utf-8');
  const map = buildSectionMap(text);
  const { title, summary } = titleAndSummary(text);
  const head = `${target.shown}  (${text.length.toLocaleString('en-US')} chars, ${map.lines} lines)${title ? `\n${title}${summary ? `: ${summary}` : ''}` : ''}`;
  const list = (): string[] => map.sections.length === 0
    ? ['  (no headings: the file is one block; read it whole or by Read offset/limit)']
    : renderHeadingList(map, { indent: "  ", room: 1_000_000, all: true });
  if (!sections || !sections.trim()) {
    return {
      code: 0,
      text: [head, '', ...list(), '', `Pick headings: dreamcontext memory read ${target.shown} --sections "<heading>|<heading>" (a name, part of one, or L12-80).`].join('\n'),
    };
  }
  const asked = sections.split('|');
  const { blocks, missing } = pickSections(text, map, asked);
  const out: string[] = [];
  for (const b of blocks) out.push(`── ${target.shown} § ${b.heading} (L${b.start}-${b.end}) ──`, b.text, '');
  if (missing.length > 0) {
    out.push(`No heading matched: ${missing.join(' | ')}. The file's headings:`, ...list());
  }
  return { code: blocks.length === 0 ? 1 : 0, text: out.join('\n').replace(/\n+$/, '') };
}
