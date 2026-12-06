/**
 * Design mode (whiteboard tasarım modu): themes, masters and instances on an ordinary board.
 *
 * A design card is an `html` widget whose payload carries one design field:
 *  - `theme`: a token set (`primary`, `bg`, `dur-fast`, ...); a dark theme `extends` the light one
 *    and overrides only what differs. The default theme card's `css` is the board's shared CSS.
 *  - `master`: agent-written HTML (in `html`) that reads tokens only (`var(--primary)`), with
 *    props (`{{name}}`), variants (named prop presets), states and a UX note.
 *  - `use`: an instance: a master name, a variant, props, a theme, forced states. No HTML of its own.
 * Every instance is resolved at render time from the board's current definitions, so a token or
 * master edit changes every card that reaches it.
 *
 * PURE and import-free: this exact file is MIRRORED byte for byte as
 * `dashboard/src/lib/whiteboardDesign.ts` (separate build roots); `whiteboard-design.test.ts`
 * fails the moment the two differ. No Node, no DOM, no React.
 */

// ─── contract ──────────────────────────────────────────────────────────────

export const DESIGN_LEVELS = ['atom', 'component', 'screen', 'frame'] as const;
export type DesignLevel = (typeof DESIGN_LEVELS)[number];

/** The states a master may declare (D20). `default` is always declared. */
export const DESIGN_STATES = ['default', 'hover', 'pressed', 'focus', 'disabled', 'loading', 'selected', 'error'] as const;
export type DesignState = (typeof DESIGN_STATES)[number];

export interface DesignTheme {
  name: string;
  scheme?: 'light' | 'dark';
  extends?: string;
  default?: boolean;
  tokens: Record<string, string>;
}

export interface DesignMaster {
  name: string;
  level?: DesignLevel;
  props?: Record<string, string>;
  variants?: Record<string, Record<string, string>>;
  size?: [number, number];
  states?: string[];
  ux?: string;
}

export interface DesignUse {
  master: string;
  variant?: string;
  theme?: string;
  state?: string[];
  props?: Record<string, string>;
}

/** The design fields a widget payload may carry (on `kind: 'html'` only). */
export interface DesignFields {
  theme?: DesignTheme;
  css?: string;
  master?: DesignMaster;
  use?: DesignUse;
  html?: string;
  /** A screen or frame card's measured content height (see {@link DesignFit}). */
  fit?: DesignFit;
}

/**
 * A screen or frame card whose content is taller than its device height is drawn as ONE tall
 * frame (owner, 2026-12-06): `h` is the layout height its content needs, measured in a browser
 * by the CLI (never below the master's device height), `key` names the page it was measured on,
 * so a stale measurement is known without a browser.
 */
export interface DesignFit {
  h: number;
  key: string;
}

/** A design card's fixed header height, and the UX note footer's, in board px. */
export const DESIGN_HEAD_H = 28;
export const DESIGN_FOOT_H = 36;

export const THEME_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/;
export const TOKEN_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/;
export const MASTER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const PROP_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const MAX_TOKENS = 300;
export const MAX_TOKEN_VALUE = 200;
export const MAX_CSS = 256 * 1024;
export const MAX_PROP_VALUE = 2000;
export const MAX_PROPS = 64;
export const MAX_VARIANTS = 32;
export const MAX_UX = 600;
export const SIZE_MIN = 40;
export const SIZE_MAX = 4000;
/** The tallest a measured screen grows. */
export const FIT_MAX = 20000;
/** Expansion bounds (C4.5). */
export const MAX_DEPTH = 8;
export const MAX_EXPANSIONS = 5000;
export const MAX_OUTPUT = 1024 * 1024;

const TOKEN_CHARS_RE = /^[A-Za-z0-9 #%.,()+\-/_*]+$/;

/**
 * Why a token value is refused, or null when it is fine. One allowed-character class (letters,
 * digits, space, `# % . , ( ) + - / _` and `*` not next to `/`), 1-200 chars, no `url(` and no
 * `var(` in any case, parentheses balanced (an open `(` would carry the rest of the theme's
 * `:root` block into this one value): a value can never end, comment out or escape its
 * declaration, and never reaches the network.
 */
export function tokenValueProblem(v: unknown): string | null {
  if (typeof v !== 'string') return 'a token value is a string';
  if (v.length < 1 || v.length > MAX_TOKEN_VALUE) return `a token value is 1-${MAX_TOKEN_VALUE} characters`;
  if (!TOKEN_CHARS_RE.test(v)) return 'a token value holds only letters, digits, spaces and # % . , ( ) + - / _ * (no quotes, backslash, ; or braces)';
  if (v.includes('/*') || v.includes('*/')) return 'a token value cannot hold a CSS comment (/* or */)';
  let depth = 0;
  for (const ch of v) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) break;
  }
  if (depth !== 0) return 'a token value needs balanced parentheses: every ( closed by a )';
  const lower = v.toLowerCase();
  if (lower.includes('url(')) return 'a token value cannot hold url(';
  if (lower.includes('var(')) return 'a token value cannot reference another token (var(); themes inherit with extends';
  return null;
}

/** Plain text for a UX note: control characters and ANSI escapes stripped, trimmed, capped. */
export function cleanUx(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').replace(/\s*\n\s*/g, ' ').trim().slice(0, MAX_UX);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function propsProblem(raw: unknown, what: string): string | null {
  if (raw === undefined) return null;
  if (!isObj(raw)) return `${what} is an object of text values`;
  const keys = Object.keys(raw);
  if (keys.length > MAX_PROPS) return `${what} has more than ${MAX_PROPS} props`;
  for (const k of keys) {
    if (!PROP_KEY_RE.test(k)) return `${what}: invalid prop name '${k.slice(0, 50)}'`;
    const v = raw[k];
    if (typeof v !== 'string') return `${what}: prop '${k}' must be text`;
    if (v.length > MAX_PROP_VALUE) return `${what}: prop '${k}' is longer than ${MAX_PROP_VALUE} characters`;
  }
  return null;
}

function statesProblem(raw: unknown, what: string): string | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw)) return `${what} is a list of states`;
  const seen = new Set<string>();
  for (const s of raw) {
    if (typeof s !== 'string' || !(DESIGN_STATES as readonly string[]).includes(s)) return `${what}: unknown state '${String(s).slice(0, 30)}' (one of ${DESIGN_STATES.join(', ')})`;
    if (seen.has(s)) return `${what}: state '${s}' twice`;
    seen.add(s);
  }
  return null;
}

/**
 * C1: why a payload's design fields are refused, or null. Shapes and limits only, never role
 * combinations (D9: a twin or a mixed card saves; the precedence rules decide how it renders).
 * Every payload valid before design mode stays valid.
 */
export function designFieldsProblem(dc: Record<string, unknown>): string | null {
  const has = dc.theme !== undefined || dc.css !== undefined || dc.master !== undefined || dc.use !== undefined || dc.fit !== undefined;
  if (!has) return null;
  if (dc.kind !== 'html') return 'theme, css, master and use go on html cards only';
  if (dc.fit !== undefined) {
    const f = dc.fit;
    if (!isObj(f) || typeof f.h !== 'number' || !Number.isInteger(f.h) || f.h < SIZE_MIN || f.h > FIT_MAX || typeof f.key !== 'string' || f.key.length > 64) {
      return `fit is { h: ${SIZE_MIN}-${FIT_MAX}, key: text }`;
    }
  }
  if (dc.theme !== undefined) {
    const t = dc.theme;
    if (!isObj(t)) return 'theme must be an object';
    if (typeof t.name !== 'string' || !THEME_NAME_RE.test(t.name)) return `invalid theme name '${String(t.name).slice(0, 50)}' (a-z, 0-9, -, starting with a letter, at most 48)`;
    if (t.scheme !== undefined && t.scheme !== 'light' && t.scheme !== 'dark') return 'theme scheme is light or dark';
    if (t.extends !== undefined && (typeof t.extends !== 'string' || !THEME_NAME_RE.test(t.extends))) return 'theme extends names a theme';
    if (t.default !== undefined && typeof t.default !== 'boolean') return 'theme default is true or false';
    if (!isObj(t.tokens)) return 'theme tokens must be an object';
    const keys = Object.keys(t.tokens);
    if (keys.length > MAX_TOKENS) return `a theme holds at most ${MAX_TOKENS} tokens`;
    for (const k of keys) {
      if (!TOKEN_NAME_RE.test(k)) return `invalid token name '${k.slice(0, 50)}' (a-z, 0-9, -, starting with a letter)`;
      const p = tokenValueProblem(t.tokens[k]);
      if (p) return `token ${k}: ${p}`;
    }
  }
  if (dc.css !== undefined) {
    if (typeof dc.css !== 'string') return 'css must be text';
    if (dc.css.length > MAX_CSS) return `css is longer than ${MAX_CSS} characters`;
  }
  if (dc.master !== undefined) {
    const m = dc.master;
    if (!isObj(m)) return 'master must be an object';
    if (typeof m.name !== 'string' || !MASTER_NAME_RE.test(m.name)) return `invalid master name '${String(m.name).slice(0, 70)}' (a-z, 0-9, -, at most 64)`;
    if (m.level !== undefined && !(DESIGN_LEVELS as readonly string[]).includes(m.level as string)) return `master level is one of ${DESIGN_LEVELS.join(', ')}`;
    const pp = propsProblem(m.props, 'master props');
    if (pp) return pp;
    if (m.variants !== undefined) {
      if (!isObj(m.variants)) return 'master variants is an object of prop presets';
      const names = Object.keys(m.variants);
      if (names.length > MAX_VARIANTS) return `a master has at most ${MAX_VARIANTS} variants`;
      for (const n of names) {
        if (!MASTER_NAME_RE.test(n)) return `invalid variant name '${n.slice(0, 50)}'`;
        const vp = propsProblem(m.variants[n], `variant ${n}`);
        if (vp) return vp;
      }
    }
    if (m.size !== undefined) {
      const s = m.size;
      if (!Array.isArray(s) || s.length !== 2 || s.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < SIZE_MIN || n > SIZE_MAX)) {
        return `master size is [w, h], each ${SIZE_MIN}-${SIZE_MAX}`;
      }
    }
    const sp = statesProblem(m.states, 'master states');
    if (sp) return sp;
    if (m.ux !== undefined && (typeof m.ux !== 'string' || m.ux.length > MAX_UX)) return `master ux is text of at most ${MAX_UX} characters`;
  }
  if (dc.use !== undefined) {
    const u = dc.use;
    if (!isObj(u)) return 'use must be an object';
    if (typeof u.master !== 'string' || !MASTER_NAME_RE.test(u.master)) return `use names a master (got '${String(u.master).slice(0, 70)}')`;
    if (u.variant !== undefined && (typeof u.variant !== 'string' || !MASTER_NAME_RE.test(u.variant))) return 'use variant names a variant';
    if (u.theme !== undefined && (typeof u.theme !== 'string' || !THEME_NAME_RE.test(u.theme))) return 'use theme names a theme';
    const sp = statesProblem(u.state, 'use state');
    if (sp) return sp;
    const pp = propsProblem(u.props, 'use props');
    if (pp) return pp;
  }
  return null;
}

/** The design mark (C11): frontmatter `kind: design`. */
export const DESIGN_KIND_KEY = 'kind';
export const DESIGN_KIND = 'design';

/** Only the exact string `design` marks a design board; anything else (or nothing) is plain. */
export function isDesignBoard(frontmatter: Record<string, unknown> | null | undefined): boolean {
  return !!frontmatter && frontmatter[DESIGN_KIND_KEY] === DESIGN_KIND;
}

/** The one line an agent opened on a design board gets (C11), never on a plain board. */
export const DESIGN_POINTER = 'Design board: load skill-design/design-board.md and run `dreamcontext whiteboard kit --topic design-mode`; change design cards only through `dreamcontext whiteboard design` (theme, token, master, use).';

// ─── the board's design ────────────────────────────────────────────────────

export type DesignRole = 'theme' | 'master' | 'use';

/** The minimal element shape this module reads. */
export interface DesignElementLike {
  id: string;
  index?: string | null;
  isDeleted?: boolean;
  width?: unknown;
  height?: unknown;
  customData?: unknown;
}

export interface DesignProblem {
  code: string;
  message: string;
  ids?: string[];
}

export interface ThemeEntry { id: string; theme: DesignTheme; css?: string }
export interface MasterEntry { id: string; master: DesignMaster; html: string }
export interface UseEntry { id: string; use: DesignUse; staleHtml: boolean; width: number; height: number; fitH?: number }

export interface BoardDesign {
  /** Winning theme per name (lowest scene index, D9). */
  themes: Map<string, ThemeEntry>;
  masters: Map<string, MasterEntry>;
  uses: UseEntry[];
  /** The theme an instance without its own resolves to; null when the board has none. */
  defaultTheme: string | null;
  /** The default theme card's css (the board's shared CSS). */
  css: string;
  /** Element id -> its role, for every live design card (twins included). */
  roles: Map<string, DesignRole>;
  /** Board-level problems found while reading (twins, css on a non-default theme...). */
  problems: DesignProblem[];
}

function payloadOf(el: DesignElementLike): Record<string, unknown> | null {
  const cd = el.customData;
  if (!isObj(cd)) return null;
  const dc = cd.dc;
  return isObj(dc) ? dc : null;
}

/** A card's measured content height (`dc.fit.h`), or undefined. */
export function fitOf(dc: Record<string, unknown> | null | undefined): number | undefined {
  const f = dc?.fit;
  return isObj(f) && typeof f.h === 'number' && Number.isFinite(f.h) && f.h > 0 ? f.h : undefined;
}

/** A master whose cards grow to their content: a screen or frame with a device size. */
export function growsToContent(master: DesignMaster | undefined | null): master is DesignMaster & { size: [number, number] } {
  return !!master?.size && (master.level === 'screen' || master.level === 'frame');
}

/** The size a card's frame is laid out at: the device size, as tall as its measured content on a screen or frame. */
export function layoutSizeOf(master: DesignMaster | undefined | null, fitH: number | undefined): [number, number] | undefined {
  if (!master?.size) return undefined;
  const [w, h] = master.size;
  return growsToContent(master) && fitH && fitH > h ? [w, Math.min(FIT_MAX, Math.round(fitH))] : [w, h];
}

/** A card's design role by the precedence theme > master > use (D9), or null for a plain card. */
export function designRoleOf(el: { customData?: unknown }): DesignRole | null {
  const dc = payloadOf(el as DesignElementLike);
  if (!dc || dc.kind !== 'html') return null;
  if (isObj(dc.theme) && typeof dc.theme.name === 'string') return 'theme';
  if (isObj(dc.master) && typeof dc.master.name === 'string') return 'master';
  if (isObj(dc.use) && typeof dc.use.master === 'string') return 'use';
  return null;
}

/** Scene order: by fractional index (string order), then by position in the list. */
function sceneOrder<T extends DesignElementLike>(elements: readonly T[]): T[] {
  return elements
    .map((el, i) => ({ el, i }))
    .sort((a, b) => {
      const ai = typeof a.el.index === 'string' ? a.el.index : null;
      const bi = typeof b.el.index === 'string' ? b.el.index : null;
      if (ai !== null && bi !== null && ai !== bi) return ai < bi ? -1 : 1;
      return a.i - b.i;
    })
    .map((x) => x.el);
}

/** Every design card on the board, resolved by the D9 precedence (lowest scene index wins). */
export function boardDesignOf(elements: readonly DesignElementLike[]): BoardDesign {
  const themes = new Map<string, ThemeEntry>();
  const masters = new Map<string, MasterEntry>();
  const uses: UseEntry[] = [];
  const roles = new Map<string, DesignRole>();
  const problems: DesignProblem[] = [];
  const twins = new Map<string, string[]>();
  const twin = (key: string, id: string) => twins.set(key, [...(twins.get(key) ?? []), id]);
  let firstTheme: string | null = null;
  let flagged: string | null = null;
  for (const el of sceneOrder(elements)) {
    if (el.isDeleted === true) continue;
    const role = designRoleOf(el);
    if (!role) continue;
    const dc = payloadOf(el)!;
    roles.set(el.id, role);
    const extra = [role !== 'theme' && isObj(dc.theme), role !== 'master' && isObj(dc.master), role !== 'use' && isObj(dc.use)].some(Boolean);
    if (extra) problems.push({ code: 'mixed-role', message: `card ${el.id} carries more than one design field; it is used as a ${role}`, ids: [el.id] });
    if (role === 'theme') {
      const theme = dc.theme as unknown as DesignTheme;
      twin(`theme:${theme.name}`, el.id);
      if (themes.has(theme.name)) continue;
      themes.set(theme.name, { id: el.id, theme, ...(typeof dc.css === 'string' ? { css: dc.css } : {}) });
      if (firstTheme === null) firstTheme = theme.name;
      if (theme.default === true && flagged === null) flagged = theme.name;
    } else if (role === 'master') {
      const master = dc.master as unknown as DesignMaster;
      twin(`master:${master.name}`, el.id);
      if (masters.has(master.name)) continue;
      masters.set(master.name, { id: el.id, master, html: typeof dc.html === 'string' ? dc.html : '' });
    } else {
      const use = dc.use as unknown as DesignUse;
      const width = typeof el.width === 'number' ? el.width : 0;
      const height = typeof el.height === 'number' ? el.height : 0;
      const fitH = fitOf(dc);
      uses.push({ id: el.id, use, staleHtml: typeof dc.html === 'string' && dc.html.trim() !== '', width, height, ...(fitH ? { fitH } : {}) });
    }
  }
  for (const [key, ids] of twins) {
    if (ids.length > 1) {
      const [kind, name] = key.split(':');
      problems.push({ code: 'twin', message: `${ids.length} ${kind}s named '${name}': the first (${ids[0]}) is used, the others are ignored`, ids });
    }
  }
  const defaultTheme = flagged ?? firstTheme;
  for (const [name, t] of themes) {
    if (t.css !== undefined && name !== defaultTheme) problems.push({ code: 'css-not-default', message: `theme '${name}' carries css but is not the default theme; only the default theme's css is used`, ids: [t.id] });
  }
  for (const u of uses) {
    if (u.staleHtml) problems.push({ code: 'stale-html', message: `instance ${u.id} also carries its own html; it renders from master '${u.use.master}' and ignores it`, ids: [u.id] });
  }
  const css = defaultTheme ? themes.get(defaultTheme)?.css ?? '' : '';
  return { themes, masters, uses, defaultTheme, css, roles, problems };
}

// ─── themes (C3) ───────────────────────────────────────────────────────────

export interface ResolvedTheme {
  name: string | null;
  scheme: 'light' | 'dark';
  tokens: Record<string, string>;
  problems: DesignProblem[];
}

/**
 * A theme's tokens: its `extends` chain followed (at most 4 deep; a cycle stops and is a
 * problem), the child overriding the parent. Unknown name: the default theme with a problem; no
 * theme at all: the preset tokens the caller passes as `fallback`.
 */
export function resolveTheme(design: BoardDesign, name: string | undefined | null, fallback: { scheme: 'light' | 'dark'; tokens: Record<string, string> } = { scheme: 'light', tokens: {} }): ResolvedTheme {
  const problems: DesignProblem[] = [];
  let start = name ?? design.defaultTheme;
  if (start && !design.themes.has(start)) {
    problems.push({ code: 'unknown-theme', message: `no theme named '${start}' on this board; the default theme is used` });
    start = design.defaultTheme;
  }
  if (!start) {
    problems.push({ code: 'no-theme', message: 'this board has no theme yet; preset tokens are used (dreamcontext whiteboard design init)' });
    return { name: null, scheme: fallback.scheme, tokens: { ...fallback.tokens }, problems };
  }
  const chain: DesignTheme[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = start;
  while (cur) {
    if (seen.has(cur)) { problems.push({ code: 'theme-cycle', message: `theme '${start}' extends itself through '${cur}'` }); break; }
    const t = design.themes.get(cur);
    if (!t) { problems.push({ code: 'unknown-base', message: `theme '${chain[chain.length - 1]?.name ?? start}' extends '${cur}', which is not on this board` }); break; }
    seen.add(cur);
    chain.push(t.theme);
    if (chain.length > 4) { problems.push({ code: 'theme-deep', message: `theme '${start}' extends more than 4 levels; the rest is ignored` }); break; }
    cur = t.theme.extends;
  }
  const tokens: Record<string, string> = {};
  for (const t of [...chain].reverse()) for (const [k, v] of Object.entries(t.tokens ?? {})) if (typeof v === 'string' && !tokenValueProblem(v)) tokens[k] = v;
  const scheme = chain.find((t) => t.scheme)?.scheme ?? 'light';
  return { name: start, scheme, tokens, problems };
}

/** `:root{` + one `--k: v;` per line + `}`. Values are re-checked: a bad one is left out. */
export function themeCss(tokens: Record<string, string>): string {
  const lines = Object.keys(tokens).sort().filter((k) => TOKEN_NAME_RE.test(k) && !tokenValueProblem(tokens[k])).map((k) => `--${k}: ${tokens[k]};`);
  return `:root{\n${lines.join('\n')}\n}`;
}

// ─── master source (C2) ────────────────────────────────────────────────────

const META_RE = /^\s*<script\s+type=["']application\/json["']\s+data-dc-master\s*>([\s\S]*?)<\/script>\s*/i;

export interface ParsedMasterSource {
  meta: Omit<DesignMaster, 'name'>;
  html: string;
}

/** Split a master source file into its meta block (optional, first) and its HTML. */
export function parseMasterSource(src: string): ParsedMasterSource {
  const m = META_RE.exec(src);
  if (!m) return { meta: {}, html: src };
  let meta: unknown;
  try { meta = JSON.parse(m[1]); } catch (err) { throw new Error(`the data-dc-master block is not valid JSON: ${(err as Error).message}`); }
  if (!isObj(meta)) throw new Error('the data-dc-master block is a JSON object');
  const out: Omit<DesignMaster, 'name'> = {};
  for (const k of ['level', 'props', 'variants', 'size', 'states', 'ux'] as const) {
    if (meta[k] !== undefined) (out as Record<string, unknown>)[k] = meta[k];
  }
  const unknown = Object.keys(meta).filter((k) => !['level', 'props', 'variants', 'size', 'states', 'ux'].includes(k));
  if (unknown.length) throw new Error(`the data-dc-master block has unknown keys: ${unknown.join(', ')}`);
  return { meta: out, html: src.slice(m[0].length) };
}

/** The master as a source file again (`show --raw`): meta block first, then the HTML. */
export function printMasterSource(master: DesignMaster, html: string): string {
  const meta: Record<string, unknown> = {};
  for (const k of ['level', 'props', 'variants', 'size', 'states', 'ux'] as const) if (master[k] !== undefined) meta[k] = master[k];
  if (Object.keys(meta).length === 0) return html;
  return `<script type="application/json" data-dc-master>${JSON.stringify(meta, null, 2).replace(/</g, '\\u003c')}</script>\n${html}`;
}

// ─── expansion (C4) ────────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const ATTR_RE = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(src))) {
    const name = m[1];
    const raw = m[2] ?? m[3] ?? m[4] ?? '';
    if (!(name in out)) out[name] = decodeEntities(raw);
  }
  return out;
}

/** End of a start tag beginning at `from` (index of '<'), skipping `>` inside quotes; -1 when unclosed. */
function tagEnd(s: string, from: number): number {
  let q: string | null = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '>') return i;
  }
  return -1;
}

const OPEN_RE = /<dc-use(?=[\s>/])/gi;
const CLOSE = '</dc-use>';

interface UseTag { start: number; end: number; attrs: Record<string, string>; children: string }

/** The top-level `<dc-use>` tags of `s`, nesting-aware. An unclosed one runs to the end. */
function topUses(s: string): UseTag[] {
  const out: UseTag[] = [];
  // ASCII-only folding keeps every index of `lower` equal to `s` (İ.toLowerCase() is 2 chars).
  const lower = s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  let i = 0;
  while (i < s.length) {
    OPEN_RE.lastIndex = i;
    const m = OPEN_RE.exec(s);
    if (!m) break;
    const start = m.index;
    const te = tagEnd(s, start);
    if (te < 0) break;
    const head = s.slice(start + 7, te);
    const selfClose = /\/\s*$/.test(head);
    const attrs = parseAttrs(head.replace(/\/\s*$/, ''));
    if (selfClose) { out.push({ start, end: te + 1, attrs, children: '' }); i = te + 1; continue; }
    // Find the matching close, counting nested opens.
    let depth = 1;
    let j = te + 1;
    let childEnd = s.length;
    let end = s.length;
    while (j < s.length) {
      OPEN_RE.lastIndex = j;
      const nextOpen = OPEN_RE.exec(s);
      const nextClose = lower.indexOf(CLOSE, j);
      if (nextClose < 0) break;
      if (nextOpen && nextOpen.index < nextClose) {
        const e = tagEnd(s, nextOpen.index);
        if (e < 0) break;
        if (!/\/\s*$/.test(s.slice(nextOpen.index + 7, e))) depth++;
        j = e + 1;
        continue;
      }
      depth--;
      if (depth === 0) { childEnd = nextClose; end = nextClose + CLOSE.length; break; }
      j = nextClose + CLOSE.length;
    }
    out.push({ start, end, attrs, children: s.slice(te + 1, childEnd) });
    i = end;
  }
  return out;
}

const SLOT_RE = /<dc-slot\s*\/?>(\s*<\/dc-slot>)?/gi;
const SLOT_MARK = '\u0001dc-slot\u0001';
const STYLE_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const PROP_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]{0,39})\s*\}\}/g;

class ExpansionBound extends Error {
  constructor(readonly bound: 'depth' | 'expansions' | 'size') { super(bound); }
}

interface ExpandCtx {
  design: BoardDesign;
  count: number;
  size: number;
  problems: DesignProblem[];
  /** Each master's `<style>` blocks, once per page, in first-use order. */
  styles: Map<string, string>;
  used: Set<string>;
}

function pushProblem(ctx: ExpandCtx, p: DesignProblem): void {
  if (ctx.problems.length < 200 && !ctx.problems.some((q) => q.code === p.code && q.message === p.message)) ctx.problems.push(p);
}

function missingBox(text: string): string {
  return `<div class="dc-use-missing">${escapeHtml(text)}</div>`;
}

function cleanStates(raw: unknown, ctx: ExpandCtx, where: string): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  const out: string[] = [];
  for (const s of list) {
    if (typeof s !== 'string' || !s) continue;
    if ((DESIGN_STATES as readonly string[]).includes(s)) { if (!out.includes(s)) out.push(s); } else pushProblem(ctx, { code: 'unknown-state', message: `${where}: unknown state '${s.slice(0, 30)}' dropped` });
  }
  return out;
}

/** Props for one expansion: master defaults <- variant <- the instance's own. */
function propsFor(master: DesignMaster, variant: string | undefined, own: Record<string, string>, ctx: ExpandCtx): Record<string, string> {
  const out: Record<string, string> = { ...(master.props ?? {}) };
  if (variant) {
    const v = master.variants?.[variant];
    if (v) Object.assign(out, v);
    else pushProblem(ctx, { code: 'unknown-variant', message: `master '${master.name}' has no variant '${variant}'; its defaults are used` });
  }
  return Object.assign(out, own);
}

function expandMaster(
  name: string, variant: string | undefined, own: Record<string, string>, state: string[], extra: { style?: string; cls?: string },
  slot: string, path: string, stack: string[], ctx: ExpandCtx,
): string {
  if (stack.length >= MAX_DEPTH) throw new ExpansionBound('depth');
  if (++ctx.count > MAX_EXPANSIONS) throw new ExpansionBound('expansions');
  const entry = ctx.design.masters.get(name);
  if (!entry) {
    pushProblem(ctx, { code: 'unknown-master', message: `no master named '${name}' on this board` });
    return missingBox(`unknown master: ${name}`);
  }
  if (stack.includes(name)) {
    pushProblem(ctx, { code: 'cycle', message: `master '${name}' uses itself (${[...stack, name].join(' > ')})`, ids: [entry.id] });
    return missingBox(`cycle: ${[...stack, name].join(' > ')}`);
  }
  const master = entry.master;
  ctx.used.add(name);
  const props = propsFor(master, variant, own, ctx);
  // eslint-disable-next-line no-control-regex
  let tpl = entry.html.replace(META_RE, '').replace(/\u0001/g, '');
  if (!ctx.styles.has(name)) {
    const css: string[] = [];
    tpl.replace(STYLE_RE, (m) => { css.push(m.replace(/^<style\b[^>]*>/i, '').replace(/<\/style>$/i, '')); return ''; });
    ctx.styles.set(name, css.join('\n'));
  }
  tpl = tpl.replace(STYLE_RE, '');
  tpl = tpl.replace(PROP_RE, (_m, key: string) => {
    const v = props[key];
    if (v === undefined) {
      pushProblem(ctx, { code: 'missing-prop', message: `master '${name}' reads {{${key}}} but has no value for it`, ids: [entry.id] });
      return '';
    }
    return escapeHtml(v);
  });
  tpl = tpl.replace(SLOT_RE, SLOT_MARK);
  const body = expandHtml(tpl, path, [...stack, name], ctx);
  let filled = false;
  const withSlot = body.split(SLOT_MARK).reduce((acc, part, i) => {
    if (i === 0) return part;
    const s = filled ? '' : slot;
    filled = true;
    return acc + s + part;
  }, '');
  const label = `${name}${variant ? `/${variant}` : ''}`;
  const attrs = [`data-dc-use="${escapeHtml(label)}"`, `data-dc-path="${escapeHtml(path)}"`];
  if (state.length) attrs.push(`data-dc-state="${escapeHtml(state.join(' '))}"`);
  if (extra.cls) attrs.push(`class="${escapeHtml(extra.cls)}"`);
  if (extra.style) attrs.push(`style="${escapeHtml(extra.style)}"`);
  const out = `<div ${attrs.join(' ')}>${withSlot}</div>`;
  ctx.size += out.length;
  if (ctx.size > MAX_OUTPUT * 4) throw new ExpansionBound('size');
  return out;
}

/** Expand every `<dc-use>` in `html` (the caller's scope): children first, then the child master. */
function expandHtml(html: string, path: string, stack: string[], ctx: ExpandCtx): string {
  const tags = topUses(html);
  if (tags.length === 0) return html;
  let out = '';
  let at = 0;
  const seen = new Map<string, number>();
  for (const t of tags) {
    out += html.slice(at, t.start);
    at = t.end;
    const { master, variant, state, style, class: cls, ...rest } = t.attrs;
    if (!master || !MASTER_NAME_RE.test(master)) {
      pushProblem(ctx, { code: 'bad-use', message: `a <dc-use> in '${stack[stack.length - 1] ?? 'the instance'}' names no valid master` });
      out += missingBox('dc-use without a master');
      continue;
    }
    const own: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest)) if (PROP_KEY_RE.test(k)) own[k] = v.slice(0, MAX_PROP_VALUE);
    const n = (seen.get(master) ?? 0) + 1;
    seen.set(master, n);
    const children = t.children ? expandHtml(t.children, path, stack, ctx) : '';
    const childPath = `${path}>${master}#${n}`;
    out += expandMaster(master, variant || undefined, own, cleanStates(state, ctx, `<dc-use master="${master}">`), { style, cls }, children, childPath, stack, ctx);
  }
  return out + html.slice(at);
}

export interface Expansion {
  /** Each used master's CSS (the text inside its `<style>` blocks), once, in first-use order. */
  styles: string;
  /** The expanded body (the top-level wrapper and everything under it). */
  body: string;
  problems: DesignProblem[];
  /** Set when a bound stopped the expansion: nothing partial is shown. */
  aborted?: 'depth' | 'expansions' | 'size';
  /** The masters this expansion reached. */
  used: string[];
}

/** C4: an instance (or a master shown with its defaults) expanded. Pure and deterministic. */
export function expandUse(design: BoardDesign, use: DesignUse): Expansion {
  const ctx: ExpandCtx = { design, count: 0, size: 0, problems: [], styles: new Map(), used: new Set() };
  try {
    const state = cleanStates(use.state ?? [], ctx, 'instance');
    const body = expandMaster(use.master, use.variant, use.props ?? {}, state, {}, '', use.master, [], ctx);
    const styles = [...ctx.styles.values()].filter(Boolean).join('\n');
    if (body.length + styles.length > MAX_OUTPUT) throw new ExpansionBound('size');
    return { styles, body, problems: ctx.problems, used: [...ctx.used] };
  } catch (err) {
    if (err instanceof ExpansionBound) {
      const what = { depth: `masters nest deeper than ${MAX_DEPTH}`, expansions: `more than ${MAX_EXPANSIONS} expansions`, size: 'the page would be over 1 MiB' }[err.bound];
      return { styles: '', body: '', problems: [...ctx.problems, { code: 'bound', message: `${use.master}: ${what}; nothing is shown` }], aborted: err.bound, used: [...ctx.used] };
    }
    throw err;
  }
}

// ─── the page (C7's content; the shell is the app's) ────────────────────────

/** The design shell's reset: body paints the theme, the reduced-motion rule (D20), the missing box. */
export function designResetCss(level: DesignLevel | 'theme', sized = false): string {
  // A master with a declared size draws at that size and fills it, whatever its level.
  const fill = sized || level === 'screen' || level === 'frame' || level === 'theme';
  return [
    '*,*::before,*::after{box-sizing:border-box}',
    'html,body{margin:0;padding:0;height:100%}',
    'body{background:var(--bg,#fff);color:var(--text,#111);font:var(--text-body,14px/1.5 Inter,system-ui,sans-serif);-webkit-font-smoothing:antialiased}',
    fill
      // A definite height down the wrapper chain (screen > frame > slot) so a master's
      // `height:100%` and flex/grid `1fr` rows fill the frame instead of sizing to content.
      ? 'body>[data-dc-use],[data-dc-use]>[data-dc-use]:only-child{height:100%}'
      : 'body{display:flex;align-items:center;justify-content:center;padding:12px}body>[data-dc-use]{width:fit-content;max-width:100%}',
    '.dc-use-missing{display:block;border:2px dashed #d33;color:#b00;background:#fff4f4;padding:6px 8px;font:600 12px/1.3 system-ui,sans-serif;border-radius:6px}',
    '@media (prefers-reduced-motion: reduce){*,*::before,*::after{transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important}}',
  ].join('\n');
}

export interface DesignPage {
  role: DesignRole;
  /** What to draw: the theme's `:root` block, the reset, the shared CSS, the masters' styles. */
  css: string[];
  body: string;
  scheme: 'light' | 'dark';
  level: DesignLevel | 'theme';
  /** The design size the frame is laid out at (absent: the card body's size). */
  size?: [number, number];
  ux?: string;
  /** Shown on the card instead of the page (a bound stopped the expansion). */
  notice?: string;
  problems: DesignProblem[];
  /** Header label: `master · variant · theme`, `master (level)`, `theme`. */
  label: string;
  themeName: string | null;
}

/** The page of one design card, from the board's current design. Null for a plain card. */
export function designPageOf(design: BoardDesign, el: DesignElementLike, fallback?: { scheme: 'light' | 'dark'; tokens: Record<string, string> }): DesignPage | null {
  const role = designRoleOf(el);
  if (!role) return null;
  const dc = payloadOf(el)!;
  if (role === 'theme') {
    const t = dc.theme as unknown as DesignTheme;
    const r = resolveTheme(design, t.name, fallback);
    return {
      role, css: [themeCss(r.tokens), designResetCss('theme'), THEME_SPECIMEN_CSS], body: themeSpecimen(t.name, r.tokens, t),
      scheme: r.scheme, level: 'theme', problems: r.problems, label: t.name, themeName: t.name,
    };
  }
  const isMaster = role === 'master';
  const master = isMaster ? (dc.master as unknown as DesignMaster) : null;
  const use: DesignUse = isMaster ? { master: master!.name } : (dc.use as unknown as DesignUse);
  // A master card shows the winning definition of its name (a twin shows the winner too).
  const def = design.masters.get(use.master)?.master ?? master;
  const r = resolveTheme(design, use.theme, fallback);
  const x = expandUse(design, use);
  const level: DesignLevel = def?.level ?? 'component';
  const css = [themeCss(r.tokens), designResetCss(level, !!def?.size), design.css, x.styles].filter(Boolean);
  const label = isMaster
    ? `${use.master} (${level})`
    : [use.master, use.variant, use.state?.length ? use.state.join('+') : null, r.name].filter(Boolean).join(' · ');
  const ux = (level === 'atom' || level === 'component') && def?.ux ? cleanUx(def.ux) : undefined;
  return {
    role, css, body: x.body, scheme: r.scheme, level, size: layoutSizeOf(def, fitOf(dc)), ...(ux ? { ux } : {}),
    ...(x.aborted ? { notice: x.problems[x.problems.length - 1]?.message ?? 'too big to draw' } : {}),
    problems: [...r.problems, ...x.problems], label, themeName: r.name,
  };
}

/** CSS text made safe to sit inside a `<style>` element: it can never close it. */
export function styleText(css: string): string {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * A design page as a whole HTML document (the app wraps the same parts in its sandbox shell; `pick`
 * draws this alone). Each CSS part sits in its own `<style>`, so one part can never break another.
 */
export function designDocument(p: DesignPage, extraHead = ''): string {
  const styles = p.css.map((c) => `<style>${styleText(c)}</style>`).join('\n');
  const body = p.notice ? `<div class="dc-use-missing">${escapeHtml(p.notice)}</div>` : p.body;
  return `<!doctype html><html style="color-scheme:${p.scheme}"><head><meta charset="utf-8"><meta name="color-scheme" content="${p.scheme}">${extraHead}${styles}</head><body>${body}</body></html>`;
}

/** The whole document text a design page draws (for keys and signatures). */
export function designPageKey(p: DesignPage): string {
  return `${p.scheme}\u0000${p.level}\u0000${p.css.join('\u0000')}\u0000${p.body}\u0000${p.notice ?? ''}`;
}

// ─── scale and pins (C7, C10) ───────────────────────────────────────────────

/**
 * How a design card lays out and draws: the frame is laid out at the design size and drawn
 * uniformly scaled. With a master size: `s = min(bodyW / w, bodyH / h)` (letterboxed); without
 * one (an atom at its natural size): the body's own size at scale 1.
 */
export function designLayout(size: [number, number] | undefined, body: { w: number; h: number }): { w: number; h: number; scale: number } {
  if (!size) return { w: Math.max(1, body.w), h: Math.max(1, body.h), scale: 1 };
  const [w, h] = size;
  const scale = Math.max(0.01, Math.min(body.w / w, body.h / h));
  return { w, h, scale };
}

/** The card body's box in board px: the element minus the header (and the UX footer when shown). */
export function designBodyBox(el: { width: number; height: number }, hasUx: boolean): { w: number; h: number } {
  return { w: Math.max(1, el.width), h: Math.max(1, el.height - DESIGN_HEAD_H - (hasUx ? DESIGN_FOOT_H : 0)) };
}

/**
 * A pin's offset on a design card (board px from the element's top-left) mapped into the
 * frame's layout px, or null when it falls on the header, the footer or outside the frame.
 */
export function pinToFrame(pin: { ox: number; oy: number }, el: { width: number; height: number }, size: [number, number] | undefined, hasUx: boolean): { x: number; y: number } | null {
  const body = designBodyBox(el, hasUx);
  const lay = designLayout(size, body);
  const fx = pin.ox / lay.scale;
  const fy = (pin.oy - DESIGN_HEAD_H) / lay.scale;
  if (fx < 0 || fy < 0 || fx > lay.w || fy > lay.h) return null;
  return { x: fx, y: fy };
}

/** A new instance card's element size for a master: design size + header (+ footer), else by level. */
export function instanceBox(master: DesignMaster | undefined): { w: number; h: number } {
  const foot = master?.ux && (master.level === 'atom' || master.level === 'component' || !master.level) ? DESIGN_FOOT_H : 0;
  if (master?.size) return { w: master.size[0], h: master.size[1] + DESIGN_HEAD_H + foot };
  if (master?.level === 'atom') return { w: 376, h: 180 + foot };
  return { w: 376, h: 376 + foot };
}

// ─── use graph and problems (C5) ────────────────────────────────────────────

/** The masters a master's HTML names directly (`<dc-use master="x">`). */
export function directUses(html: string): string[] {
  const out = new Set<string>();
  const re = /<dc-use\b[^>]*?\bmaster\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.add(m[1] ?? m[2] ?? m[3]);
  return [...out];
}

/** Every master reaching `name` (it included), through any depth of nesting. */
function mastersReaching(design: BoardDesign, name: string): Set<string> {
  const users = new Map<string, Set<string>>();
  for (const [n, e] of design.masters) for (const c of directUses(e.html)) users.set(c, new Set([...(users.get(c) ?? []), n]));
  const out = new Set([name]);
  const todo = [name];
  while (todo.length) {
    const c = todo.pop()!;
    for (const u of users.get(c) ?? []) if (!out.has(u)) { out.add(u); todo.push(u); }
  }
  return out;
}

/** Every theme that is `name` or extends it, at any depth. */
function themesReaching(design: BoardDesign, name: string): Set<string> {
  const out = new Set([name]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [n, t] of design.themes) if (!out.has(n) && t.theme.extends && out.has(t.theme.extends)) { out.add(n); grew = true; }
  }
  return out;
}

export type DesignChange = { master: string } | { theme: string } | { css: true };

/** C5: the element ids a change reaches (definitions and every instance that renders it). */
export function affectedBy(design: BoardDesign, change: DesignChange): string[] {
  const ids = new Set<string>();
  const instanceTheme = (u: UseEntry) => (u.use.theme && design.themes.has(u.use.theme) ? u.use.theme : design.defaultTheme);
  if ('master' in change) {
    const reach = mastersReaching(design, change.master);
    for (const [n, e] of design.masters) if (reach.has(n)) ids.add(e.id);
    for (const u of design.uses) if (reach.has(u.use.master)) ids.add(u.id);
  } else if ('theme' in change) {
    const reach = themesReaching(design, change.theme);
    for (const [n, t] of design.themes) if (reach.has(n)) ids.add(t.id);
    for (const u of design.uses) { const t = instanceTheme(u); if (t && reach.has(t)) ids.add(u.id); }
    // Master cards draw in the default theme.
    if (design.defaultTheme && reach.has(design.defaultTheme)) for (const e of design.masters.values()) ids.add(e.id);
  } else {
    for (const e of design.masters.values()) ids.add(e.id);
    for (const u of design.uses) ids.add(u.id);
    if (design.defaultTheme) ids.add(design.themes.get(design.defaultTheme)!.id);
  }
  return [...ids];
}

const COLOR_PROPS = /(?:^|[\s;{])(color|background|background-color|border|border-color|border-top|border-right|border-bottom|border-left|border-top-color|border-bottom-color|border-left-color|border-right-color|outline|outline-color|fill|stroke|box-shadow|text-shadow|caret-color|text-decoration-color|accent-color)\s*:\s*([^;}"]*)/gi;
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(|\b(?:white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|navy|teal|maroon|olive|lime|aqua|fuchsia)\b/i;
const DURATION_PROPS = /(?:^|[\s;{])(transition|transition-duration|transition-timing-function|animation|animation-duration|animation-timing-function)\s*:\s*([^;}"]*)/gi;

function stripVars(v: string): string {
  // `var(--x, fallback)` reads a token; its own text is not a literal.
  let out = v;
  for (let i = 0; i < 4; i++) out = out.replace(/var\(\s*--[a-z0-9-]+\s*(?:,[^()]*)?\)/gi, '');
  return out;
}

/** Literal colours in colour properties (D6), outside `var(...)`. */
export function colorLiterals(css: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  COLOR_PROPS.lastIndex = 0;
  while ((m = COLOR_PROPS.exec(css))) {
    const v = stripVars(m[2]);
    const hit = COLOR_LITERAL.exec(v);
    if (hit) out.push(`${m[1]}: ${m[2].trim().slice(0, 60)}`);
  }
  return out;
}

/** Literal durations/easings in transitions and animations (D20); `0`, `0s`, `none` allowed. */
export function motionLiterals(css: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  DURATION_PROPS.lastIndex = 0;
  while ((m = DURATION_PROPS.exec(css))) {
    const v = stripVars(m[2]);
    const dur = /(?:^|[\s,(])(?!0m?s\b)(\d*\.?\d+m?s)\b/i.exec(v);
    const ease = /\b(ease|ease-in|ease-out|ease-in-out|linear|cubic-bezier\(|steps\()/i.exec(v);
    if (dur || ease) out.push(`${m[1]}: ${m[2].trim().slice(0, 60)}`);
  }
  return out;
}

/** `infinite` animations outside a `loading` state rule (D20). */
export function endlessAnimations(css: string): string[] {
  const out: string[] = [];
  const rule = /([^{}]*)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(css))) {
    if (/\binfinite\b/i.test(m[2]) && !/loading/i.test(m[1]) && !/@keyframes/i.test(m[1])) out.push(m[1].trim().slice(0, 60));
  }
  return out;
}

/** The `var(--k)` names a text reads without a fallback, minus the custom properties it declares itself. */
export function tokenReads(text: string): string[] {
  const declared = new Set<string>();
  const decl = /(?:^|[\s;{"'])--([a-z0-9-]+)\s*:/gi;
  let m: RegExpExecArray | null;
  while ((m = decl.exec(text))) declared.add(m[1].toLowerCase());
  const out = new Set<string>();
  const read = /var\(\s*--([a-z0-9-]+)\s*(,)?/gi;
  while ((m = read.exec(text))) if (!m[2] && !declared.has(m[1].toLowerCase())) out.add(m[1].toLowerCase());
  return [...out];
}

function cssOf(html: string): string {
  const parts: string[] = [];
  html.replace(STYLE_RE, (s) => { parts.push(s.replace(/^<style\b[^>]*>|<\/style>$/gi, '')); return ''; });
  html.replace(/\sstyle\s*=\s*"([^"]*)"/gi, (_m, s: string) => { parts.push(`x{${s}}`); return ''; });
  return parts.join('\n');
}

/** A declared state with no forced selector in the master (`[data-dc-state~=s] >`). */
function missingStateSelectors(master: DesignMaster, html: string): string[] {
  const out: string[] = [];
  for (const s of master.states ?? []) {
    if (s === 'default') continue;
    const re = new RegExp(`\\[data-dc-state~=["']?${s}["']?\\]\\s*>`, 'i');
    if (!re.test(html)) out.push(s);
  }
  return out;
}

/** C5: every problem on the board's design (read problems, expansion problems, lint). */
export function problemsOf(design: BoardDesign, fallback?: { scheme: 'light' | 'dark'; tokens: Record<string, string> }): DesignProblem[] {
  const out: DesignProblem[] = [...design.problems];
  const add = (p: DesignProblem) => { if (!out.some((q) => q.code === p.code && q.message === p.message)) out.push(p); };
  for (const [name, t] of design.themes) for (const p of resolveTheme(design, name, fallback).problems) add({ ...p, ids: [t.id] });
  const sharedCss = design.css;
  for (const c of colorLiterals(sharedCss)) add({ code: 'literal-color', message: `shared css has a literal colour (${c}); use a token` });
  for (const c of motionLiterals(sharedCss)) add({ code: 'literal-motion', message: `shared css has a literal duration or easing (${c}); use a motion token` });
  for (const [name, e] of design.masters) {
    const css = cssOf(e.html);
    for (const c of colorLiterals(css)) add({ code: 'literal-color', message: `master '${name}' has a literal colour (${c}); use a token`, ids: [e.id] });
    for (const c of motionLiterals(css)) add({ code: 'literal-motion', message: `master '${name}' has a literal duration or easing (${c}); use dur-*/ease-* tokens`, ids: [e.id] });
    for (const c of endlessAnimations(css)) add({ code: 'endless-animation', message: `master '${name}' has an infinite animation outside a loading rule (${c})`, ids: [e.id] });
    for (const s of missingStateSelectors(e.master, e.html)) add({ code: 'state-selector', message: `master '${name}' declares state '${s}' but has no [data-dc-state~=${s}] > selector`, ids: [e.id] });
    if (e.master.ux && (e.master.level === 'screen' || e.master.level === 'frame')) add({ code: 'ux-level', message: `master '${name}' is a ${e.master.level}: a UX note goes on atoms and components and is ignored here`, ids: [e.id] });
  }
  // Expansion problems and undefined tokens, per instance on its resolved theme.
  const checked = new Set<string>();
  const checkReads = (masterNames: string[], theme: string | null | undefined, id: string) => {
    const r = resolveTheme(design, theme ?? undefined, fallback);
    const key = `${masterNames.join(',')}|${r.name}`;
    if (checked.has(key)) return;
    checked.add(key);
    const texts = [sharedCss, ...masterNames.map((n) => design.masters.get(n)?.html ?? '')];
    for (const text of texts) {
      for (const k of tokenReads(text)) {
        if (r.tokens[k] !== undefined) continue;
        const who = text === sharedCss ? 'shared css' : `master '${masterNames.find((n) => design.masters.get(n)?.html === text) ?? '?'}'`;
        add({ code: 'undefined-token', message: `${who} reads --${k}, theme ${r.name ?? '(preset)'} does not define it`, ids: [id] });
      }
    }
  };
  for (const u of design.uses) {
    const x = expandUse(design, u.use);
    for (const p of x.problems) add({ ...p, ids: [...(p.ids ?? []), u.id] });
    checkReads(x.used, u.use.theme, u.id);
    const m = design.masters.get(u.use.master)?.master;
    if (m?.size && u.width > 0) {
      const ux = m.ux && (m.level === 'atom' || m.level === 'component') ? DESIGN_FOOT_H : 0;
      const wantRatio = m.size[0] / (layoutSizeOf(m, u.fitH)![1]);
      const haveRatio = u.width / Math.max(1, u.height - DESIGN_HEAD_H - ux);
      if (Math.abs(wantRatio - haveRatio) / wantRatio > 0.05) add({ code: 'size-mismatch', message: `instance ${u.id} of '${u.use.master}' is not at the master's shape ${m.size[0]}x${m.size[1]}; place it again (design use --replace ${u.id})`, ids: [u.id] });
    }
  }
  for (const [name, e] of design.masters) {
    const x = expandUse(design, { master: name });
    for (const p of x.problems) add({ ...p, ids: [...(p.ids ?? []), e.id] });
    if (!design.uses.some((u) => u.use.master === name)) checkReads(x.used, null, e.id);
  }
  return out;
}

// ─── the theme card's specimen ─────────────────────────────────────────────

const THEME_SPECIMEN_CSS = [
  '.sp{padding:16px;display:flex;flex-direction:column;gap:14px;font-family:var(--font-body,Inter,system-ui,sans-serif)}',
  '.sp h4{margin:0;font:600 11px/1.2 Inter,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;opacity:.6}',
  '.sw{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px}',
  '.sw div{border-radius:8px;border:1px solid rgba(127,127,127,.25);overflow:hidden;font:500 10px/1.25 Inter,system-ui,sans-serif}',
  '.sw i{display:block;height:34px}',
  '.sw span{display:block;padding:4px 6px;word-break:break-all}',
  '.ty{display:flex;flex-direction:column;gap:6px}',
  '.ty div{display:flex;align-items:baseline;gap:10px}.ty code{font:500 10px/1 ui-monospace,monospace;opacity:.6;min-width:70px}',
  '.rs{display:flex;flex-wrap:wrap;gap:10px;align-items:center}',
  '.rs div{width:56px;height:40px;background:var(--surface-2,var(--surface,#eee));border:1px solid var(--line,#ddd);display:flex;align-items:center;justify-content:center;font:500 10px/1 Inter,system-ui,sans-serif}',
  '.kv{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;font:500 11px/1.4 ui-monospace,monospace}.kv b{font-weight:600;opacity:.7}',
].join('\n');

const looksColor = (v: string) => /^#[0-9a-f]{3,8}$/i.test(v) || /^(rgb|rgba|hsl|hsla|oklch|color-mix)\(/i.test(v);

function themeSpecimen(name: string, tokens: Record<string, string>, own: DesignTheme): string {
  const keys = Object.keys(tokens).sort();
  const colors = keys.filter((k) => looksColor(tokens[k]));
  const texts = keys.filter((k) => /^text-(h\d|body|small|label|display|title|caption)/.test(k));
  const radii = keys.filter((k) => /^radius-/.test(k));
  const shadows = keys.filter((k) => /^shadow-/.test(k));
  const rest = keys.filter((k) => !colors.includes(k) && !texts.includes(k) && !radii.includes(k) && !shadows.includes(k));
  const mark = (k: string) => (own.tokens?.[k] !== undefined ? '' : ' style="opacity:.55"');
  const parts: string[] = ['<div class="sp">'];
  parts.push(`<h4>${escapeHtml(name)}${own.extends ? ` · extends ${escapeHtml(own.extends)}` : ''} · ${own.scheme ?? 'light'}</h4>`);
  if (colors.length) parts.push(`<div class="sw">${colors.map((k) => `<div${mark(k)}><i style="background:var(--${k})"></i><span>${escapeHtml(k)}<br>${escapeHtml(tokens[k])}</span></div>`).join('')}</div>`);
  if (texts.length) parts.push(`<div class="ty">${texts.map((k) => `<div${mark(k)}><code>${escapeHtml(k)}</code><span style="font:var(--${k})">Aa Bb 123</span></div>`).join('')}</div>`);
  if (radii.length || shadows.length) {
    parts.push(`<div class="rs">${radii.map((k) => `<div style="border-radius:var(--${k})">${escapeHtml(k.replace('radius-', 'r-'))}</div>`).join('')}${shadows.map((k) => `<div style="box-shadow:var(--${k});border-radius:var(--radius-m,8px)">${escapeHtml(k)}</div>`).join('')}</div>`);
  }
  if (rest.length) parts.push(`<div class="kv">${rest.map((k) => `<b${mark(k)}>${escapeHtml(k)}</b><span>${escapeHtml(tokens[k])}</span>`).join('')}</div>`);
  parts.push('</div>');
  return parts.join('');
}
