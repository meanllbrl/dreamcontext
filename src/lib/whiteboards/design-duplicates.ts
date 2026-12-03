/**
 * Duplicate masters on a design board (master-tekrar). One real part is one master: a theme, a
 * screen width, a try-out round or a page is a prop, a variant or an instance's theme, never a
 * second master. This file finds the masters that break that rule, by name (`nav-arti-390`,
 * `bar-dark`, `menu-v2`) and by HTML (two masters whose markup is almost the same), and checks a
 * new master's name and HTML against the board and the libraries it uses before it is written.
 * Every function but {@link boardDuplicates} is pure: it reads a design the caller loaded.
 */

import { boardDesignOf, directUses, parseRef, type BoardDesign, type MasterEntry } from './design.js';
import { masterUsage } from './design-ops.js';
import { PRESET_ATOMS, PRESET_FRAMES } from './design-presets.js';
import { designWithLibraries, libraryUsers, type LibraryUsers } from './design-libraries.js';
import type { Whiteboard } from './format.js';

// ─── archive boards ─────────────────────────────────────────────────────────

/** Frontmatter key of an archive board: the slug of the board whose merged masters it keeps. */
export const ARCHIVE_KEY = 'archive-of';

/**
 * An archive board keeps old rounds, unpicked options and merged masters: repeats are expected
 * there, so the duplicate checks, the repeat guard and the merge plan skip it. Known ONLY by its
 * frontmatter mark (set by `design archive <board> --of <home>` or by `design merge`): a board merely
 * named "... archive" is an ordinary board.
 */
export function isArchiveBoard(frontmatter: Record<string, unknown> | null | undefined): boolean {
  const mark = frontmatter?.[ARCHIVE_KEY];
  return typeof mark === 'string' && mark.length > 0;
}

// ─── names ──────────────────────────────────────────────────────────────────

/** A trailing name part that names a theme, and the scheme it means. */
const THEME_WORDS: Readonly<Record<string, 'dark' | 'light'>> = { dark: 'dark', light: 'light', koyu: 'dark', night: 'dark' };
/** Trailing name parts that name a device or screen width rather than a part. */
const DEVICE_WORDS = new Set(['mobile', 'desktop', 'tablet', 'phone', 'telefon', 'masaustu']);
/** Trailing name parts that name a try-out round or a copy. */
const ROUND_WORDS = new Set(['old', 'new', 'copy', 'kopya', 'eski', 'yeni', 'draft', 'taslak', 'final']);

/** What a trailing name part says, or null when it names the part itself. */
export function suffixKind(token: string): 'theme' | 'width' | 'round' | 'device' | null {
  if (THEME_WORDS[token]) return 'theme';
  if (/^\d{3,4}$/.test(token)) return 'width';
  if (/^\d{1,2}$/.test(token) || /^v\d{1,3}$/.test(token) || ROUND_WORDS.has(token)) return 'round';
  // A 4-hex tail with a digit (`-9c43`, `-e891`): a copy made to dodge a name clash.
  if (/^[0-9a-f]{4}$/.test(token) && /\d/.test(token) && /[a-f]/.test(token)) return 'round';
  if (DEVICE_WORDS.has(token)) return 'device';
  return null;
}

/**
 * A master name without its trailing theme, width, device and round parts: `nav-arti-1440` ->
 * `nav-arti`, `nav-tilki-koyu-390-3ec6` -> `nav-tilki`. The first part always stays.
 */
export function nameStem(name: string): { stem: string; tail: string[] } {
  const parts = name.split('-');
  const tail: string[] = [];
  while (parts.length > 1 && suffixKind(parts[parts.length - 1]) !== null) tail.unshift(parts.pop()!);
  return { stem: parts.join('-'), tail };
}

/** The scheme a master's name claims (`-dark`, `-koyu`, `-light`), or null. */
export function themeInName(name: string): 'dark' | 'light' | null {
  for (const t of nameStem(name).tail) if (THEME_WORDS[t]) return THEME_WORDS[t];
  return null;
}

/** The theme word a name part is (`koyu` -> dark), or null. */
export function themeWord(token: string): 'dark' | 'light' | null {
  return THEME_WORDS[token] ?? null;
}

// ─── HTML likeness ──────────────────────────────────────────────────────────

/** Two masters whose markup is at least this alike are "almost the same". */
export const HTML_ALIKE = 0.8;
/** Below this many words a master is too small to compare by markup (two buttons look alike). */
const MIN_TOKENS = 24;
const SHINGLE = 3;

/** The markup's words in order, case and spacing folded (Turkish letters kept). */
function tokensOf(html: string): string[] {
  return html.toLowerCase().match(/[\p{L}\p{N}_#.%-]+/gu) ?? [];
}

interface Shape { tokens: number; shingles: Set<string> }

function shapeOf(html: string): Shape {
  const t = tokensOf(html);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE <= t.length; i++) shingles.add(t.slice(i, i + SHINGLE).join(' '));
  return { tokens: t.length, shingles };
}

/** Jaccard of the two markups' word triples (0..1); 0 for a master too small to compare. */
function alike(a: Shape, b: Shape): number {
  if (a.tokens < MIN_TOKENS || b.tokens < MIN_TOKENS) return 0;
  const [small, big] = a.shingles.size <= b.shingles.size ? [a.shingles, b.shingles] : [b.shingles, a.shingles];
  // |A∩B| / |A∪B| can never pass |small| / |big|: skip the count when the sizes already rule it out.
  if (big.size === 0 || small.size / big.size < HTML_ALIKE) return 0;
  let both = 0;
  for (const s of small) if (big.has(s)) both++;
  return both / (small.size + big.size - both);
}

/** How alike two masters' markups are (0..1), 0 when either is too small to tell. */
export function htmlLikeness(a: string, b: string): number {
  return alike(shapeOf(a), shapeOf(b));
}

// ─── a new master against what exists ──────────────────────────────────────

export interface SimilarMaster {
  /** As a `design use` names it: `nav-bar` on this board, `ui-kit/nav-bar` on a library. */
  ref: string;
  reason: 'name' | 'html';
  /** For `html`: how alike, 0..1. */
  likeness?: number;
}

/** Every master of the board and of each library it reaches (loaded), with the ref that names it. */
function pool(design: BoardDesign): { ref: string; lib?: string; entry: MasterEntry }[] {
  const out: { ref: string; lib?: string; entry: MasterEntry }[] = [];
  for (const [name, entry] of design.masters) out.push({ ref: name, entry });
  for (const [slug, L] of design.libraries) {
    if (L.state !== 'ok' || slug === design.self) continue;
    for (const [name, entry] of L.design.masters) out.push({ ref: `${slug}/${name}`, lib: slug, entry });
  }
  return out;
}

/**
 * The masters a NEW master `name` with `html` would repeat: the same name stem (a theme, width,
 * device or round suffix on either side) or almost the same markup, on the board or on a library
 * it uses. Empty when it is a part of its own.
 */
export function similarMasters(design: BoardDesign, name: string, html: string): SimilarMaster[] {
  const stem = nameStem(name).stem;
  const shape = shapeOf(html);
  const out: SimilarMaster[] = [];
  for (const p of pool(design)) {
    const other = p.entry.master.name;
    if (!p.lib && other === name) continue;
    if (nameStem(other).stem === stem) { out.push({ ref: p.ref, reason: 'name' }); continue; }
    const l = alike(shape, shapeOf(p.entry.html));
    if (l >= HTML_ALIKE) out.push({ ref: p.ref, reason: 'html', likeness: l });
  }
  return out.sort((a, b) => (a.reason === b.reason ? (b.likeness ?? 0) - (a.likeness ?? 0) : a.reason === 'name' ? -1 : 1));
}

/** The refusal `design master` prints for a new master that repeats one (empty string = none). */
export function repeatMessage(slug: string, name: string, similar: readonly SimilarMaster[], theme: 'dark' | 'light' | null): string {
  if (!similar.length && !theme) return '';
  const lines: string[] = [];
  if (similar.length) {
    const what = similar.slice(0, 6).map((s) => (s.reason === 'html' ? `${s.ref} (${Math.round((s.likeness ?? 0) * 100)}% the same HTML)` : `${s.ref} (same name stem)`));
    lines.push(`'${name}' looks like a master that exists: ${what.join(', ')}${similar.length > 6 ? `, and ${similar.length - 6} more` : ''}.`);
  }
  if (theme) lines.push(`'${name}' names a ${theme} theme: a theme is never a separate master. Place the one master with \`design use ${slug} <master> --theme ${theme}\`.`);
  const first = similar[0]?.ref;
  if (first) {
    const lib = parseRef(first)?.lib;
    const at = lib ?? slug;
    const m = parseRef(first)?.master ?? first;
    lines.push(
      `One real part is one master: make the difference a prop or a variant of '${first}', not a new master.`,
      `  dreamcontext whiteboard design show ${at} ${m} --raw > ${m}.html   # add a variant in the meta block's "variants"`,
      `  dreamcontext whiteboard design master ${at} ${m} --file ${m}.html --shot`,
      `  dreamcontext whiteboard design use ${slug} ${first} --variant <v> [--theme dark] [--size w,h]   # a width is the instance's --size`,
    );
  }
  lines.push(`Nothing was written. If '${name}' really is a different part, run the same command with --new.`);
  return lines.join('\n');
}

// ─── possible duplicates on a board ─────────────────────────────────────────

export interface DuplicateGroup {
  /** The masters of the group, the one to keep first. */
  masters: string[];
  /** Why they are one group: a shared name stem, almost the same HTML, or both. */
  reasons: ('name' | 'html')[];
  /** The shared stem, when the names gave it. */
  stem?: string;
  /** The highest markup likeness between two members, when the HTML gave it. */
  likeness?: number;
  keep: string;
  /** The command that previews folding the rest into `keep`. */
  merge: string;
}

export interface DuplicateReport {
  groups: DuplicateGroup[];
  /** Masters whose name carries a theme (`-dark`, `-light`, `-koyu`). */
  themeNamed: { master: string; theme: 'dark' | 'light' }[];
  /** Masters nothing draws: no instance here, no other master nests them, no board uses them as a library. */
  unused: string[];
}

const PRESET_NAMES = new Set([...PRESET_ATOMS, ...PRESET_FRAMES].map((p) => p.master.name));

/**
 * The board's possible duplicates (its OWN masters; a library's are reported on the library).
 * `uses`: per master, the instances here that draw it (nesting included); `libraryCards`: per
 * master, the cards on other boards that draw it as a library.
 */
export function duplicateReport(
  slug: string, design: BoardDesign, uses: ReadonlyMap<string, number>, libraryCards: Readonly<Record<string, number>> = {},
): DuplicateReport {
  const names = [...design.masters.keys()];
  const reach = (n: string) => (uses.get(n) ?? 0) + (libraryCards[n] ?? 0);
  // Union-find over the two kinds of likeness.
  const parent = new Map(names.map((n) => [n, n]));
  const find = (n: string): string => { let r = n; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(n, r); return r; };
  const join = (a: string, b: string) => { const x = find(a); const y = find(b); if (x !== y) parent.set(y, x); };
  const byName = new Set<string>();
  const htmlEdges: { a: string; b: string; l: number }[] = [];
  const stems = new Map<string, string[]>();
  for (const n of names) { const s = nameStem(n).stem; stems.set(s, [...(stems.get(s) ?? []), n]); }
  for (const list of stems.values()) {
    if (list.length < 2) continue;
    for (const n of list) { byName.add(n); join(list[0], n); }
  }
  const shapes = new Map(names.map((n) => [n, shapeOf(design.masters.get(n)!.html)]));
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const l = alike(shapes.get(names[i])!, shapes.get(names[j])!);
      if (l >= HTML_ALIKE) { htmlEdges.push({ a: names[i], b: names[j], l }); join(names[i], names[j]); }
    }
  }
  const members = new Map<string, string[]>();
  for (const n of names) { const r = find(n); members.set(r, [...(members.get(r) ?? []), n]); }
  const groups: DuplicateGroup[] = [];
  for (const list of members.values()) {
    if (list.length < 2) continue;
    // Keep: no theme in its name, then the plainest name (fewest theme/width/round tails, then fewest
    // parts: `bar` over `bar-kurum`, the general part over one of its cases), the most drawn, the shortest.
    const tails = (n: string) => nameStem(n).tail.length;
    const parts = (n: string) => n.split('-').length;
    const keep = [...list].sort((a, b) => (+!!themeInName(a) - +!!themeInName(b)) || tails(a) - tails(b) || parts(a) - parts(b) || reach(b) - reach(a) || a.length - b.length || a.localeCompare(b))[0];
    const inGroup = new Set(list);
    const edges = htmlEdges.filter((e) => inGroup.has(e.a) && inGroup.has(e.b));
    const named = list.filter((n) => byName.has(n));
    const reasons: ('name' | 'html')[] = [...(named.length ? ['name' as const] : []), ...(edges.length ? ['html' as const] : [])];
    const stem = named.length ? nameStem(named[0]).stem : undefined;
    const ordered = [keep, ...list.filter((n) => n !== keep).sort()];
    groups.push({
      masters: ordered, reasons, keep,
      ...(stem && named.length === list.length ? { stem } : {}),
      ...(edges.length ? { likeness: Math.max(...edges.map((e) => e.l)) } : {}),
      merge: `dreamcontext whiteboard design merge ${slug} ${keep} ${ordered.slice(1).join(' ')}`,
    });
  }
  groups.sort((a, b) => b.masters.length - a.masters.length || a.keep.localeCompare(b.keep));
  const themeNamed = names.flatMap((n) => { const t = themeInName(n); return t ? [{ master: n, theme: t }] : []; });
  // Nested in a master that is itself drawn counts through `uses`; nested in any other master
  // still marks it as part of something, so only a master no other master names is unused.
  const nested = new Set<string>();
  for (const [n, e] of design.masters) {
    for (const raw of directUses(e.html)) {
      const r = parseRef(raw);
      if (r && (!r.lib || r.lib === design.self) && r.master !== n) nested.add(r.master);
    }
  }
  const unused = names.filter((n) => !PRESET_NAMES.has(n) && reach(n) === 0 && !nested.has(n));
  return { groups, themeNamed, unused };
}

/** True when the report has anything to show. */
export function hasDuplicates(r: DuplicateReport): boolean {
  return r.groups.length > 0 || r.themeNamed.length > 0 || r.unused.length > 0;
}

/**
 * A board's report as `design list` and doctor read it: its instances (nesting included) and the
 * cards of every board that uses it as a library count as uses. `design`/`users` when the caller
 * already loaded them.
 */
export function boardDuplicates(root: string, slug: string, board: Whiteboard, design?: BoardDesign, users?: LibraryUsers): DuplicateReport {
  if (isArchiveBoard(board.frontmatter)) return { groups: [], themeNamed: [], unused: [] };
  const d = design ?? designWithLibraries(root, board, slug);
  const usage = masterUsage(d, board);
  const uses = new Map([...usage].map(([n, u]) => [n, u.uses]));
  const lib = users ?? libraryUsers(root, slug, boardDesignOf(board.elements, null, slug));
  const cards = Object.fromEntries(Object.entries(lib.masters).map(([n, rows]) => [n, rows.reduce((s, r) => s + r.cards, 0)]));
  return duplicateReport(slug, d, uses, cards);
}

/** The report as text lines for `design list` and doctor (no colour; a merge line is indented). */
export function duplicateLines(r: DuplicateReport): string[] {
  const out: string[] = [];
  for (const g of r.groups) {
    const why = [g.reasons.includes('name') ? (g.stem ? `name stem '${g.stem}'` : 'shared name stems') : null, g.likeness !== undefined ? `HTML ${Math.round(g.likeness * 100)}% the same` : null].filter(Boolean).join(', ');
    out.push(`${g.masters.length} masters, one part? ${g.masters.join(', ')} (${why})`);
    out.push(`    preview folding them into ${g.keep}: ${g.merge}`);
  }
  if (r.themeNamed.length) out.push(`theme in the name (a theme is never a master; use --theme): ${r.themeNamed.map((t) => t.master).join(', ')}`);
  if (r.unused.length) out.push(`unused (no instance, nested nowhere, no library user): ${r.unused.join(', ')}`);
  return out;
}
