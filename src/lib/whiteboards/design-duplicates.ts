/**
 * Duplicate masters on a design board (master-tekrar). One real part is one master: a theme, a
 * screen width, a try-out round or a page is a prop, a variant or an instance's theme, never a
 * second master. This file finds the masters that break that rule, by name (`nav-arti-390`,
 * `bar-dark`, `menu-v2`) and by HTML (two masters whose markup is almost the same), and checks a
 * new master's name and HTML against the board and the libraries it uses before it is written.
 * Every function but {@link boardDuplicates} is pure: it reads a design the caller loaded.
 */

import { boardDesignOf, directUses, parseRef, type BoardDesign, type DesignLevel, type MasterEntry } from './design.js';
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

/**
 * The key two names must share to be one part by name: the stem and the bare step numbers of the
 * tail. `ekran-yol-1` and `ekran-yol-2` are two steps of a flow (different keys), while `ekran-yol-1`
 * and `ekran-yol-1-390` are one step at two widths (one key). A copy numbered `-2` is still caught
 * by its HTML.
 */
export function nameKey(name: string): string {
  const { stem, tail } = nameStem(name);
  const steps = tail.filter((t) => /^\d{1,2}$/.test(t));
  return steps.length ? `${stem}#${steps.join('.')}` : stem;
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

/**
 * The markup a master draws: without its meta block and its `<style>` sheets. One stylesheet is
 * often pasted into every master of a board, and it alone made a badge and a background strip
 * "98% the same".
 */
function bodyOf(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
}

function shapeOf(html: string): Shape {
  const t = tokensOf(bodyOf(html));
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

/** Below this width and height a master is a part, not a whole phone or desktop screen. */
const SCREEN_MIN_W = 360;
const SCREEN_MIN_H = 600;

/**
 * A screen (or frame) is compared by its name only, never by markup: screens share their shell
 * (bars, grid, background), so two different pages read as "the same HTML" and chain whole boards
 * into one group. A screen is a `screen`/`frame` level master, or one drawn at a screen's size.
 */
export function isScreenMaster(m: { level?: DesignLevel; size?: readonly number[] }): boolean {
  if (m.level === 'screen' || m.level === 'frame') return true;
  const [w, h] = Array.isArray(m.size) ? m.size : [];
  return typeof w === 'number' && typeof h === 'number' && w >= SCREEN_MIN_W && h >= SCREEN_MIN_H;
}

// ─── placeholders ───────────────────────────────────────────────────────────

/** Name parts that mark a stand-in (`logo-placeholder`, `kart-yer-tutucu`, `nav-tmp`). */
const PLACEHOLDER_NAME = /(^|-)(placeholder|tmp|yer-tutucu|dummy)(-|$)/;
/** A class, id or tag word that names the brand slot. */
const LOGO_SLOT = /logo|brand|maskot|mascot|wordmark/i;
/** A master name that names a real logo part. */
const LOGO_NAME = /(^|-)(logo|maskot|mascot|brand|wordmark)(-|$)/;

/**
 * What kind of stand-in a master is, or null when it is real. `logo`: its brand slot shows a single
 * letter (`<span class="nav__logo">T</span>`) or the word "logo" instead of a picture or a nested
 * logo master. `other`: its name or only text says placeholder.
 */
export function placeholderKind(name: string, html: string): 'logo' | 'other' | null {
  if (PLACEHOLDER_NAME.test(name)) return 'other';
  // A master that nests a real logo part shows the logo, whatever else it writes.
  if (directUses(html).some((raw) => LOGO_NAME.test(parseRef(raw)?.master ?? ''))) return null;
  // A single letter (or the word "logo") as a whole element, sitting in or under a brand/logo slot.
  for (const m of html.matchAll(/<([a-z][\w-]*)([^>]*)>\s*(\p{L}|logo|LOGO|Logo)\s*<\/\1>/gu)) {
    const before = html.slice(Math.max(0, (m.index ?? 0) - 80), m.index ?? 0);
    if (LOGO_SLOT.test(m[2]) || /<[^>]*(logo|brand|maskot|mascot|wordmark)[^>]*>\s*$/i.test(before)) return 'logo';
  }
  if (/>\s*(placeholder|yer tutucu)\s*</i.test(html)) return 'other';
  return null;
}

/** A real logo part on the board or a library it uses (a logo name, a picture, no stand-in), or null. */
export function realLogoOf(design: BoardDesign): string | null {
  const found = pool(design)
    .filter((p) => LOGO_NAME.test(p.entry.master.name) && /<img|<svg/i.test(p.entry.html) && !placeholderKind(p.entry.master.name, p.entry.html))
    .sort((a, b) => +!!a.lib - +!!b.lib || a.ref.length - b.ref.length || a.ref.localeCompare(b.ref));
  return found[0]?.ref ?? null;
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
 * it uses. Empty when it is a part of its own. A screen (`meta`: its level and size) is matched by
 * name only, and is never an HTML match for a part.
 */
export function similarMasters(design: BoardDesign, name: string, html: string, meta: { level?: DesignLevel; size?: readonly number[] } = {}): SimilarMaster[] {
  const key = nameKey(name);
  const byHtml = !isScreenMaster(meta);
  const shape = byHtml ? shapeOf(html) : null;
  const out: SimilarMaster[] = [];
  for (const p of pool(design)) {
    const other = p.entry.master.name;
    if (!p.lib && other === name) continue;
    if (nameKey(other) === key) { out.push({ ref: p.ref, reason: 'name' }); continue; }
    if (!shape || isScreenMaster(p.entry.master)) continue;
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
  /** Every master of the group shows a stand-in (a letter) where the logo goes. */
  placeholder?: boolean;
  /** For a stand-in group: the real logo master to nest instead (`design use` ref), when one exists. */
  realPart?: string;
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
  // Name stems seed the groups whole. HTML then joins two groups only when EVERY pair across them is
  // alike (complete linkage): with a single shared pair, a chain a~b~c~... grew one group over a
  // whole board. Screens never join by HTML.
  const root = new Map(names.map((n) => [n, n]));
  const members = new Map(names.map((n) => [n, [n]]));
  const join = (a: string, b: string) => {
    const x = root.get(a)!; const y = root.get(b)!;
    if (x === y) return;
    const moved = members.get(y)!;
    for (const n of moved) root.set(n, x);
    members.get(x)!.push(...moved);
    members.delete(y);
  };
  const byName = new Set<string>();
  const stems = new Map<string, string[]>();
  for (const n of names) { if (PRESET_NAMES.has(n)) continue; const s = nameKey(n); stems.set(s, [...(stems.get(s) ?? []), n]); }
  for (const list of stems.values()) {
    if (list.length < 2) continue;
    for (const n of list) { byName.add(n); join(list[0], n); }
  }
  const comparable = new Set(names.filter((n) => !PRESET_NAMES.has(n) && !isScreenMaster(design.masters.get(n)!.master)));
  const shapes = new Map([...comparable].map((n) => [n, shapeOf(design.masters.get(n)!.html)]));
  const like = new Map<string, number>();
  const pair = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);
  const htmlEdges: { a: string; b: string; l: number }[] = [];
  const cmp = [...comparable];
  for (let i = 0; i < cmp.length; i++) {
    for (let j = i + 1; j < cmp.length; j++) {
      const l = alike(shapes.get(cmp[i])!, shapes.get(cmp[j])!);
      if (l >= HTML_ALIKE) { htmlEdges.push({ a: cmp[i], b: cmp[j], l }); like.set(pair(cmp[i], cmp[j]), l); }
    }
  }
  // Closest pairs first, so a master joins the group it is most like.
  htmlEdges.sort((x, y) => y.l - x.l || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
  for (const e of htmlEdges) {
    const A = members.get(root.get(e.a)!)!; const B = members.get(root.get(e.b)!)!;
    if (A === B) continue;
    if (A.every((a) => B.every((b) => (like.get(pair(a, b)) ?? 0) >= HTML_ALIKE))) join(e.a, e.b);
  }
  const placeholder = new Map(names.map((n) => [n, placeholderKind(n, design.masters.get(n)!.html)]));
  const realLogo = realLogoOf(design);
  const groups: DuplicateGroup[] = [];
  for (const list of members.values()) {
    if (list.length < 2) continue;
    // Keep: a real part over a stand-in (a letter where the logo goes), then no theme in its name,
    // then the plainest name (fewest theme/width/round tails, then fewest parts: `bar` over
    // `bar-kurum`, the general part over one of its cases), the most drawn, the shortest.
    const tails = (n: string) => nameStem(n).tail.length;
    const parts = (n: string) => n.split('-').length;
    const stand = (n: string) => +!!placeholder.get(n);
    const keep = [...list].sort((a, b) => stand(a) - stand(b) || (+!!themeInName(a) - +!!themeInName(b)) || tails(a) - tails(b) || parts(a) - parts(b) || reach(b) - reach(a) || a.length - b.length || a.localeCompare(b))[0];
    const allLogoStandIns = list.every((n) => placeholder.get(n) === 'logo');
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
      ...(allLogoStandIns ? { placeholder: true, ...(realLogo ? { realPart: realLogo } : {}) } : {}),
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
    const stand = g.placeholder ? `; placeholder logo (a letter)${g.realPart ? `; real part: ${g.realPart}` : ''}` : '';
    out.push(`${g.masters.length} masters, one part? ${g.masters.join(', ')} (${why}${stand})`);
    const swap = g.realPart ? `, then nest the real logo <dc-use master="${g.realPart}"> where the letter is` : '';
    out.push(`    preview folding them into ${g.keep}${swap}: ${g.merge}`);
  }
  if (r.themeNamed.length) out.push(`theme in the name (a theme is never a master; use --theme): ${r.themeNamed.map((t) => t.master).join(', ')}`);
  if (r.unused.length) out.push(`unused (no instance, nested nowhere, no library user): ${r.unused.join(', ')}`);
  return out;
}
