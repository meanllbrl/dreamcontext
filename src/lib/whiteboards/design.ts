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

export const DESIGN_LEVELS = ['atom', 'component', 'molecule', 'organism', 'screen', 'frame'] as const;
export type DesignLevel = (typeof DESIGN_LEVELS)[number];

/**
 * The levels shown and written from now on (Design tab): a stored `component` READS as `molecule`
 * ({@link normalizeLevel}); the file is never rewritten for it.
 */
export const SHOWN_LEVELS = ['atom', 'molecule', 'organism', 'screen', 'frame'] as const;
export type ShownLevel = (typeof SHOWN_LEVELS)[number];

/** A master's level as the Design tab and the agent gate read it: absent or `component` is `molecule`. */
export function normalizeLevel(level: DesignLevel | string | undefined | null): ShownLevel {
  if (level === 'atom' || level === 'molecule' || level === 'organism' || level === 'screen' || level === 'frame') return level;
  return 'molecule';
}

/** A level a screen reuses (atom, molecule, organism): it lives on the project's design system only. */
export function isReusableLevel(level: DesignLevel | string | undefined | null): boolean {
  const n = normalizeLevel(level);
  return n === 'atom' || n === 'molecule' || n === 'organism';
}

/** Does a master of this level carry its UX note as a footer (the reusable levels do)? */
export function hasUxFooter(level: DesignLevel | string | undefined | null): boolean {
  return isReusableLevel(level);
}

/** A folder segment (`Actions`, `Takvim`): letters, digits, space . _ -, 1-40; at most two segments. */
export const FOLDER_SEGMENT_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;
export const MAX_FOLDER_DEPTH = 2;
export const MAX_GROUP_NAME = 60;
export const MAX_STEP = 999;
/** A screen's plain title (C3 takvim): one line of text. */
export const MAX_SCREEN_TITLE = 120;

/** A screen's place in its flow: the group it sits in, its order there and its plain title (C3 takvim). */
export interface ScreenMeta { group?: string; step?: number; title?: string }

/** A screen title as written: control characters and line breaks become spaces, runs of space one, trimmed. */
export function cleanScreenTitle(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** One screen's identity: a screen master and, for a variant screen, its variant (`ekran-p-finans:odemeler`). */
export function screenKey(master: string, variant?: string | null): string {
  return master + (variant ? `:${variant}` : '');
}

/** Why a folder path is refused, or null (`Actions`, `Takvim/Sheets`). */
export function folderProblem(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'folder is text like "Actions" or "Takvim/Sheets"';
  const parts = raw.split('/');
  if (parts.length > MAX_FOLDER_DEPTH) return `a folder is at most ${MAX_FOLDER_DEPTH} levels ("Takvim/Sheets")`;
  for (const part of parts) if (!FOLDER_SEGMENT_RE.test(part) || part.trim() !== part || part === '.' || part === '..') return `invalid folder segment '${part.slice(0, 50)}' (letters, digits, space . _ -, 1-40, no leading or trailing space)`;
  return null;
}

/** The states a master may declare (D20). `default` is always declared. */
export const DESIGN_STATES = ['default', 'hover', 'pressed', 'focus', 'disabled', 'loading', 'selected', 'error'] as const;
export type DesignState = (typeof DESIGN_STATES)[number];

export interface DesignTheme {
  name: string;
  scheme?: 'light' | 'dark';
  extends?: string;
  default?: boolean;
  tokens: Record<string, string>;
  /**
   * A theme SOURCE card (T1): the board's themes and shared CSS come from this design board (its
   * slug), as a library's masters do. The card holds no tokens of its own; its name is a label.
   */
  from?: string;
}

export interface DesignMaster {
  name: string;
  level?: DesignLevel;
  props?: Record<string, string>;
  variants?: Record<string, Record<string, string>>;
  size?: [number, number];
  states?: string[];
  ux?: string;
  /** Where it sits in the Design tab's tree under its level (`Actions`, `Takvim/Sheets`). */
  folder?: string;
  /**
   * A screen master's screens: key `*` (the master without a variant) or one of its variant names,
   * value its group and step in the flow. A variant of a screen master is its own screen.
   */
  screens?: Record<string, ScreenMeta>;
  /**
   * Blocker 11: this master is another DEVICE's layout of one screen, never a screen of its own:
   * `of` the screen master it belongs to, `size` the device. The flow shows one frame; its device
   * pills switch between the layouts.
   */
  device?: MasterDevice;
  /**
   * D2 studio-yapi: a screen whose body is a picture (a capture of the real app). Its HTML is
   * generated from this (never written by hand), so the page holds exactly the areas' links.
   */
  picture?: MasterPicture;
  /** D6 studio-yapi: a navigation part (tab bar, side menu, in-page tabs, back header): it must lead somewhere. */
  nav?: boolean;
}

/** The device layouts a screen can have besides its own (its own is the master's `size`). */
export type DeviceLayout = 'tablet' | 'desktop';
export const DEVICE_LAYOUTS: readonly DeviceLayout[] = ['tablet', 'desktop'];
export interface MasterDevice { of: string; size: DeviceLayout }

/** The design width of each device a screen is drawn for (one table for the CLI and the app). */
export const DEVICE_WIDTH = { phone: 390, tablet: 834, desktop: 1440 } as const;
export type DeviceName = keyof typeof DEVICE_WIDTH;

/** A link area of a picture screen: a box in the picture's own pixels and where it leads. */
export interface PictureArea { x: number; y: number; w: number; h: number; go: string }

/**
 * A picture screen's pictures (files on its flow board, by id): `light` always, `dark` when the
 * screen has a dark shot of the same pixel size; `px` the pixel size, `density` the pixels per
 * design px it was read at (1, 2 or 3), `areas` its links.
 */
export interface MasterPicture { light: string; dark?: string; density: 1 | 2 | 3; px: [number, number]; areas?: PictureArea[] }

export const PICTURE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
export const MAX_PICTURE_AREAS = 64;
/** How far (share of the device width) a picture's width over its density may miss the device. */
export const DENSITY_SLACK = 0.05;

/**
 * D3: the density a picture of `pxW` pixels is read at for a device: 1, 2 or 3 when its width over
 * that density is within 5% of the device's width; else 1 (the picture keeps its own width).
 */
export function pictureDensity(pxW: number, device: DeviceName): { density: 1 | 2 | 3; matched: boolean } {
  const dev = DEVICE_WIDTH[device];
  for (const d of [1, 2, 3] as const) if (Math.abs(pxW / d - dev) <= dev * DENSITY_SLACK) return { density: d, matched: true };
  return { density: 1, matched: false };
}

/**
 * A picture's design size: matched to the device, the device's width and the height scaled with
 * it (1179 px @3 on a phone: [390, 845]); otherwise its own pixel size over its density.
 */
export function pictureBox(px: readonly [number, number], device: DeviceName): { size: [number, number]; density: 1 | 2 | 3; matched: boolean } {
  const { density, matched } = pictureDensity(px[0], device);
  if (matched) {
    const w = DEVICE_WIDTH[device];
    return { size: [w, Math.round((px[1] * w) / (px[0] / density) / density)], density, matched };
  }
  return { size: [Math.round(px[0] / density), Math.round(px[1] / density)], density, matched };
}

/** Areas that fall outside the picture's pixel box (kept, reported `area-outside`). */
export function areasOutside(p: MasterPicture): PictureArea[] {
  return (p.areas ?? []).filter((a) => a.x + a.w > p.px[0] || a.y + a.h > p.px[1]);
}

const pct = (n: number, of: number): string => `${Math.round((n / Math.max(1, of)) * 100000) / 1000}%`;

/**
 * C1: a picture screen's HTML, generated from its picture meta: one box of the design size, the
 * picture (no `src`: each renderer fills it with the page's scheme's bytes, {@link inlinePictures})
 * and one `<a data-go>` per area, placed in percent of the picture so any size draws them right.
 */
export function pictureHtml(p: MasterPicture, size: readonly [number, number], title: string): string {
  const dark = p.dark ? ` data-dc-picture-dark="${escapeHtml(p.dark)}"` : '';
  const img = `<img data-dc-picture="${escapeHtml(p.light)}"${dark} alt="${escapeHtml(title)}" draggable="false" style="display:block;width:100%;height:100%;object-fit:fill">`;
  const areas = (p.areas ?? []).map((a) => `<a class="dc-picture-area" data-go="${escapeHtml(a.go)}" aria-label="${escapeHtml(a.go)}" style="position:absolute;display:block;left:${pct(a.x, p.px[0])};top:${pct(a.y, p.px[1])};width:${pct(a.w, p.px[0])};height:${pct(a.h, p.px[1])};cursor:pointer"></a>`).join('');
  return `<div class="dc-picture" style="position:relative;width:${size[0]}px;height:${size[1]}px;overflow:hidden">${img}${areas}</div>`;
}

const PICTURE_IMG_RE = /<img data-dc-picture="([A-Za-z0-9_-]{8,128})"(?: data-dc-picture-dark="([A-Za-z0-9_-]{8,128})")?/g;

/** The picture ids an expanded page draws (light and dark). */
export function pictureIds(body: string): string[] {
  const out = new Set<string>();
  PICTURE_IMG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PICTURE_IMG_RE.exec(body))) { out.add(m[1]); if (m[2]) out.add(m[2]); }
  return [...out];
}

/**
 * C2: fill every picture of an expanded page with its bytes (`data:` URL), the dark one when the
 * page is dark and the screen has one. A picture whose bytes are missing (or still loading) draws
 * an empty labelled frame. Run AFTER expansion, never inside it (the expansion cap stays on HTML).
 */
export function inlinePictures(body: string, scheme: 'light' | 'dark', dataUrlOf: (id: string) => string | null, missing = 'picture missing'): string {
  PICTURE_IMG_RE.lastIndex = 0;
  return body.replace(/<img data-dc-picture="([A-Za-z0-9_-]{8,128})"(?: data-dc-picture-dark="([A-Za-z0-9_-]{8,128})")?([^>]*)>/g, (_m, light: string, dark: string | undefined, rest: string) => {
    const id = scheme === 'dark' && dark ? dark : light;
    const url = dataUrlOf(id) ?? (id !== light ? dataUrlOf(light) : null);
    if (!url || !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url)) {
      return `<div class="dc-picture-missing" data-dc-picture="${escapeHtml(light)}" style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;border:2px dashed #b9b9c6;color:#6b6b78;background:#f4f4f7;font:600 13px/1.3 system-ui,sans-serif">${escapeHtml(missing)}</div>`;
    }
    return `<img src="${url}" data-dc-picture="${escapeHtml(light)}"${rest}>`;
  });
}

export interface DesignUse {
  master: string;
  /** The library board the master lives on (its slug, D1); absent = this board. */
  lib?: string;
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
/** A board slug (the store's rule, pinned equal by a test): a library is named by it. */
export const LIB_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Board slugs that are routes, never boards (kept equal to store.ts's RESERVED_SLUGS by a test). */
export const RESERVED_LIB_SLUGS: readonly string[] = ['default', 'pages', 'trash'];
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
/**
 * Expansion bounds (C4.5). A master cycle is caught by name long before these; they only stop a
 * runaway page. Nesting runs through a library chain (atoms in molecules in organisms in a
 * screen), so the depth bound leaves room for every level of it.
 */
export const MAX_DEPTH = 32;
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

/**
 * Why a master's `screens` map is refused, or null: keys `*` or a variant-shaped name, values
 * `{ group?: text <= 60, step?: integer 0-999 }`. A key naming a variant the master does not
 * declare is NOT refused here (a rename may race it): it is a reported problem.
 */
export function screensProblem(raw: unknown): string | null {
  if (!isObj(raw)) return 'master screens is an object: { "*": { "group": "…", "step": 1 } }';
  const keys = Object.keys(raw);
  if (keys.length > MAX_VARIANTS + 1) return `master screens has at most ${MAX_VARIANTS + 1} entries`;
  for (const k of keys) {
    if (k !== '*' && !MASTER_NAME_RE.test(k)) return `master screens: invalid key '${k.slice(0, 50)}' (* or a variant name)`;
    const v = raw[k];
    if (!isObj(v)) return `master screens.${k} is { group?, step?, title? }`;
    const extra = Object.keys(v).filter((x) => x !== 'group' && x !== 'step' && x !== 'title');
    if (extra.length) return `master screens.${k}: unknown keys ${extra.join(', ')}`;
    if (v.group !== undefined && (typeof v.group !== 'string' || !v.group.trim() || v.group.length > MAX_GROUP_NAME || /[\u0000-\u001f]/.test(v.group))) return `master screens.${k}.group is text of 1-${MAX_GROUP_NAME} characters`;
    if (v.step !== undefined && (typeof v.step !== 'number' || !Number.isInteger(v.step) || v.step < 0 || v.step > MAX_STEP)) return `master screens.${k}.step is a whole number 0-${MAX_STEP}`;
    if (v.title !== undefined && (typeof v.title !== 'string' || !v.title.trim() || v.title.length > MAX_SCREEN_TITLE || /[\u0000-\u001f\u007f]/.test(v.title))) return `master screens.${k}.title is one line of 1-${MAX_SCREEN_TITLE} characters`;
    if (v.title !== undefined && (typeof v.title !== 'string' || !v.title.trim() || v.title.length > MAX_SCREEN_TITLE || /[\u0000-\u001f\u007f]/.test(v.title))) return `master screens.${k}.title is one line of 1-${MAX_SCREEN_TITLE} characters`;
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
/** Why a master's `picture` meta is refused, or null (C1 studio-yapi). */
export function pictureProblem(raw: unknown): string | null {
  const shape = 'master picture is { light: <file id>, dark?: <file id>, density: 1|2|3, px: [w, h], areas?: [{ x, y, w, h, go }] }';
  if (!isObj(raw)) return shape;
  if (typeof raw.light !== 'string' || !PICTURE_ID_RE.test(raw.light)) return shape;
  if (raw.dark !== undefined && (typeof raw.dark !== 'string' || !PICTURE_ID_RE.test(raw.dark))) return shape;
  if (raw.density !== 1 && raw.density !== 2 && raw.density !== 3) return shape;
  const px = raw.px;
  if (!Array.isArray(px) || px.length !== 2 || px.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 20000)) return shape;
  if (raw.areas !== undefined) {
    if (!Array.isArray(raw.areas) || raw.areas.length > MAX_PICTURE_AREAS) return `master picture areas is a list of at most ${MAX_PICTURE_AREAS}`;
    for (const a of raw.areas) {
      if (!isObj(a) || ['x', 'y', 'w', 'h'].some((k) => typeof a[k] !== 'number' || !Number.isFinite(a[k] as number) || (a[k] as number) < 0 || (a[k] as number) > 20000)) return shape;
      if ((a.w as number) <= 0 || (a.h as number) <= 0) return 'a picture area has a width and a height';
      if (typeof a.go !== 'string' || !a.go.trim() || a.go.length > MAX_PROP_VALUE) return 'a picture area names where it leads (go)';
    }
  }
  return null;
}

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
    if (t.from !== undefined) {
      if (typeof t.from !== 'string' || !LIB_SLUG_RE.test(t.from) || RESERVED_LIB_SLUGS.includes(t.from)) return 'theme from names a board (its slug)';
      if (Object.keys(t.tokens).length > 0) return 'a theme source card holds no tokens: change them on the board it names';
    }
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
    if (m.folder !== undefined) {
      const fp = folderProblem(m.folder);
      if (fp) return `master ${fp}`;
    }
    if (m.screens !== undefined) {
      const sp2 = screensProblem(m.screens);
      if (sp2) return sp2;
    }
    if (m.device !== undefined) {
      const d = m.device;
      if (!isObj(d) || typeof d.of !== 'string' || !MASTER_NAME_RE.test(d.of) || !(DEVICE_LAYOUTS as readonly string[]).includes(d.size as string)) return 'master device is { of: <screen master>, size: tablet | desktop }';
      if (d.of === m.name) return 'master device names another screen, not itself';
    }
    if (m.nav !== undefined && typeof m.nav !== 'boolean') return 'master nav is true or false';
    if (m.picture !== undefined) {
      const p = pictureProblem(m.picture);
      if (p) return p;
    }
  }
  if (dc.use !== undefined) {
    const u = dc.use;
    if (!isObj(u)) return 'use must be an object';
    if (typeof u.master !== 'string' || !MASTER_NAME_RE.test(u.master)) return `use names a master (got '${String(u.master).slice(0, 70)}')`;
    if (u.lib !== undefined && (typeof u.lib !== 'string' || !LIB_SLUG_RE.test(u.lib) || RESERVED_LIB_SLUGS.includes(u.lib))) return `use lib names a board (got '${String(u.lib).slice(0, 70)}')`;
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

/**
 * A design board's place in the project (C1, Design tab): `system` (the ONE board holding the
 * theme and every reusable part), `flow` (one flow's screens, drawing in the system's theme) or
 * `archive` (frontmatter `archive-of`). Frontmatter `design-role: system | flow`.
 * Not to be confused with {@link DesignRole}, a CARD's role.
 */
export type BoardDesignRole = 'system' | 'flow' | 'archive' | 'asset';
export const DESIGN_ROLE_KEY = 'design-role';
export const ARCHIVE_OF_KEY = 'archive-of';

/** The board's design role from its frontmatter, or null (an ordinary board, or a design board without one). */
export function boardDesignRole(frontmatter: Record<string, unknown> | null | undefined): BoardDesignRole | null {
  if (!frontmatter) return null;
  const r = frontmatter[DESIGN_ROLE_KEY];
  if (r === 'system' || r === 'flow') return r;
  // A Studio asset (an image or a video, C1 studio): never part of the Design tree.
  if (r === 'asset') return r;
  const a = frontmatter[ARCHIVE_OF_KEY];
  if (typeof a === 'string' && a.length > 0) return 'archive';
  return null;
}

/**
 * A board's theme source (T1, atomik zincir) is a property of the BOARD, never a card on it:
 * frontmatter `theme-from: <slug>`. The board draws no theme section of its own; the app names
 * the source in the board's header. An older board's source CARD is still read (see below).
 */
export const THEME_FROM_KEY = 'theme-from';
/** The id the frontmatter source stands under in the design (never an element on the canvas). */
export const BOARD_SOURCE_ID = 'dc-theme-from';

/** The frontmatter's theme source slug, or null (absent, or not a board slug). */
export function themeFromOf(frontmatter: Record<string, unknown> | null | undefined): string | null {
  const v = frontmatter?.[THEME_FROM_KEY];
  return typeof v === 'string' && LIB_SLUG_RE.test(v) && !RESERVED_LIB_SLUGS.includes(v) ? v : null;
}

/**
 * The `theme-from` of a board FILE's text (a read view holds the file, not its parsed
 * frontmatter): the store writes the key JSON-quoted (`"theme-from": "tokens"`), a hand edit may
 * not, and CRLF is allowed. Checked by the same rule as {@link themeFromOf}.
 */
export function themeFromOfText(text: string): string | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!block) return null;
  const m = /^[ \t]*["']?theme-from["']?[ \t]*:[ \t]*["']?([^"'\r\n]*?)["']?[ \t]*\r?$/m.exec(block);
  return m ? themeFromOf({ [THEME_FROM_KEY]: m[1] }) : null;
}

/**
 * The elements the design reads: the board's own, with the frontmatter source first as a
 * virtual source card (lowest index, so it wins over an older source card on the canvas). The
 * result is READ-ONLY: it is never written back to a board.
 */
export function withThemeFrom<T extends DesignElementLike>(elements: readonly T[], themeFrom: string | null | undefined): readonly (T | DesignElementLike)[] {
  if (!themeFrom) return elements;
  const virtual: DesignElementLike = { id: BOARD_SOURCE_ID, index: '', customData: { dc: { kind: 'html', theme: { name: 'source', tokens: {}, from: themeFrom } } } };
  return [virtual, ...elements];
}

/** A board's design elements (its own + its frontmatter source): `{ elements, frontmatter }` of a board. */
export function designElementsOf(board: { elements: readonly DesignElementLike[]; frontmatter?: Record<string, unknown> | null }): readonly DesignElementLike[] {
  return withThemeFrom(board.elements, themeFromOf(board.frontmatter));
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
  /** The library boards this board's design reaches, by slug (L3); empty when none is loaded. */
  libraries: Map<string, LibraryState>;
  /** This board's own slug when known: `<self>/x` is a local name (D5). */
  self: string | null;
  /** The board's theme source card (T1), or null when its themes are its own. */
  themeSource: ThemeSource | null;
  /** The board's OWN theme cards, default and shared CSS, whether or not a source replaces them. */
  local: { themes: Map<string, ThemeEntry>; defaultTheme: string | null; css: string };
}

/**
 * Where a board's themes come from (T1). `ok`: `themes`, `defaultTheme` and `css` are the source
 * board's (`borrowed`), followed down a chain of sources to the board that holds them (`path`).
 * Any other state draws with the board's own themes and names why: `unloaded` (read without
 * libraries: nothing to say), `loading`, a library state, `self`, `chain` (a board further down the
 * chain cannot be drawn), `cycle` (the chain comes back to a board on it) or `empty` (the board at
 * the end of the chain has no theme).
 */
export interface ThemeSource {
  id: string;
  slug: string;
  name: string;
  state: 'ok' | 'unloaded' | 'loading' | 'missing' | 'trashed' | 'corrupt' | 'unreachable' | 'self' | 'chain' | 'cycle' | 'empty';
  borrowed: boolean;
  /** `chain`/`cycle`: the board the source itself takes its theme from. */
  via?: string;
  /** The boards the themes come through, the source first and the board holding them last. */
  path: string[];
}

/** A library board as the using board sees it (L3). */
export type LibraryState =
  | { slug: string; name: string; state: 'ok'; design: BoardDesign; cycle?: string[] }
  | { slug: string; name?: string; state: 'missing' | 'trashed' | 'corrupt' | 'unreachable' | 'loading' };

/** A master reference as written: `name` or `<library-slug>/name` (L2). */
export interface MasterRef { lib?: string; master: string }

/**
 * L2: `nav-bar` or `ui-kit/nav-bar`, or null. The slug by the board slug rule, the name by the
 * master rule: a ref can never name a path (no `..`, no second `/`, no leading `/`).
 */
export function parseRef(text: unknown): MasterRef | null {
  if (typeof text !== 'string') return null;
  const parts = text.split('/');
  if (parts.length === 1) return MASTER_NAME_RE.test(parts[0]) ? { master: parts[0] } : null;
  if (parts.length !== 2 || !LIB_SLUG_RE.test(parts[0]) || RESERVED_LIB_SLUGS.includes(parts[0]) || !MASTER_NAME_RE.test(parts[1])) return null;
  return { lib: parts[0], master: parts[1] };
}

/** A ref as text again: `ui-kit/nav-bar` or `nav-bar`. */
export function refText(ref: MasterRef): string {
  return ref.lib ? `${ref.lib}/${ref.master}` : ref.master;
}

/** A library's display name (its board name when loaded, else its slug). */
export function libraryName(design: BoardDesign, slug: string): string {
  return design.libraries.get(slug)?.name ?? slug;
}

/**
 * The library slugs a board's elements reference (L3): every instance's `use.lib` and every
 * `<dc-use master="x/y">` in a master's html, minus the board's own slug.
 */
export function libraryRefs(elements: readonly DesignElementLike[], self: string | null = null): Set<string> {
  const out = new Set<string>();
  for (const el of elements) {
    if (el.isDeleted === true) continue;
    const role = designRoleOf(el);
    if (!role) continue;
    const dc = payloadOf(el)!;
    if (role === 'theme') {
      // T1: a theme source card reaches its board as a library does.
      const from = (dc.theme as Record<string, unknown>).from;
      if (typeof from === 'string' && LIB_SLUG_RE.test(from) && !RESERVED_LIB_SLUGS.includes(from) && from !== self) out.add(from);
    } else if (role === 'use') {
      const lib = (dc.use as Record<string, unknown>).lib;
      if (typeof lib === 'string' && LIB_SLUG_RE.test(lib) && !RESERVED_LIB_SLUGS.includes(lib) && lib !== self) out.add(lib);
    } else if (typeof dc.html === 'string') {
      for (const raw of directUses(dc.html)) {
        const r = parseRef(raw);
        if (r?.lib && r.lib !== self) out.add(r.lib);
      }
    }
  }
  return out;
}

/**
 * The library slugs a board reaches AS A LIBRARY (atomik zincir): what its theme and master cards
 * name (a theme source, a `<dc-use master="lib/x">` inside a master). Its instances are its own
 * page's business; a board using it never draws them.
 */
export function definitionRefs(elements: readonly DesignElementLike[], self: string | null = null): Set<string> {
  return libraryRefs(elements.filter((el) => { const r = designRoleOf(el); return r === 'theme' || r === 'master'; }), self);
}

/** One library board as read, before it is linked: its design elements, or why it cannot be drawn. */
export type RawLibrary =
  | { slug: string; name: string; state: 'ok'; elements: readonly DesignElementLike[] }
  | { slug: string; name?: string; state: 'missing' | 'trashed' | 'corrupt' | 'unreachable' | 'loading' };

/**
 * Atomik zincir: every library a board reaches, at any depth (Tokens -> Atoms -> Molecules ->
 * Organisms -> a screen), FLAT by slug, each one's design built with its own libraries linked.
 * `top`: the slugs the board itself names; `raw`: what was read (a slug not in it is `loading`).
 * A board met again on the way down is not followed (a cycle: the expansion's name check and the
 * theme chain report it); the depth is never capped, only cycles stop it. Pure.
 */
export function linkLibraries(raw: ReadonlyMap<string, RawLibrary>, top: Iterable<string>, self: string | null): Map<string, LibraryState> {
  const done = new Map<string, LibraryState>();
  const build = (slug: string, path: ReadonlySet<string>): { state: LibraryState; cut: boolean } => {
    const hit = done.get(slug);
    if (hit) return { state: hit, cut: false };
    const r = raw.get(slug);
    if (!r) return { state: { slug, state: 'loading' }, cut: false };
    if (r.state !== 'ok') return { state: r.name !== undefined ? { slug, name: r.name, state: r.state } : { slug, state: r.state }, cut: false };
    const inner = new Set([...path, slug]);
    const sub = new Map<string, LibraryState>();
    const back: string[] = [];
    let cut = false;
    for (const ref of definitionRefs(r.elements, slug)) {
      if (inner.has(ref)) { back.push(ref); cut = true; continue; }
      const b = build(ref, inner);
      cut ||= b.cut;
      sub.set(ref, b.state);
    }
    const state: LibraryState = { slug, name: r.name, state: 'ok', design: boardDesignOf(r.elements, sub, slug), ...(back.length ? { cycle: back } : {}) };
    // Each board is built ONCE, a cycle or not: a design cut by a cycle is reused as it is (the
    // cycle is a reported problem either way), so a ring of boards never rebuilds per path.
    done.set(slug, state);
    return { state, cut };
  };
  const out = new Map<string, LibraryState>();
  const root = new Set(self ? [self] : []);
  const visit = (states: Iterable<LibraryState>) => {
    for (const s of states) {
      if (s.slug === self || out.has(s.slug)) continue;
      out.set(s.slug, s);
      if (s.state === 'ok') visit(s.design.libraries.values());
    }
  };
  visit([...new Set(top)].filter((s) => s !== self).map((s) => build(s, root).state));
  return out;
}

/** The slugs `linkLibraries` will want read next: every one reached from what `raw` holds, not read yet. */
export function unreadLibraries(raw: ReadonlyMap<string, RawLibrary>, top: Iterable<string>, self: string | null): string[] {
  const want = new Set<string>();
  const todo = [...top];
  while (todo.length) {
    const s = todo.pop()!;
    if (s === self || want.has(s)) continue;
    want.add(s);
    const r = raw.get(s);
    if (r?.state === 'ok') todo.push(...definitionRefs(r.elements, s));
  }
  return [...want].filter((s) => !raw.has(s)).sort();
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
  // A picture screen is exactly its picture's size: nothing to measure.
  return !!master?.size && !master.picture && (master.level === 'screen' || master.level === 'frame');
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

/**
 * Every design card on the board, resolved by the D9 precedence (lowest scene index wins). With
 * `libs`, the library boards it reaches (L3); `self` is the board's own slug.
 */
export function boardDesignOf(elements: readonly DesignElementLike[], libs?: ReadonlyMap<string, LibraryState> | null, self: string | null = null): BoardDesign {
  const themes = new Map<string, ThemeEntry>();
  const masters = new Map<string, MasterEntry>();
  const uses: UseEntry[] = [];
  const roles = new Map<string, DesignRole>();
  const problems: DesignProblem[] = [];
  const twins = new Map<string, string[]>();
  const twin = (key: string, id: string) => twins.set(key, [...(twins.get(key) ?? []), id]);
  let firstTheme: string | null = null;
  let flagged: string | null = null;
  let source: { id: string; slug: string; name: string } | null = null;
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
      if (typeof theme.from === 'string') {
        // T1: the first source card decides; a second is a twin, ignored.
        twin('source:', el.id);
        if (!source) source = { id: el.id, slug: theme.from, name: theme.name };
        continue;
      }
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
      const what = kind === 'source' ? `${ids.length} theme source cards` : `${ids.length} ${kind}s named '${name}'`;
      problems.push({ code: 'twin', message: `${what}: the first (${ids[0]}) is used, the others are ignored`, ids });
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
  const local = { themes, defaultTheme, css };
  const libraries = new Map(libs ?? []);
  const themeSource = source ? themeSourceOf(source, libs ? libraries : null, self, themes.size > 0, problems) : null;
  if (themeSource?.borrowed) {
    const L = libraries.get(themeSource.slug) as Extract<LibraryState, { state: 'ok' }>;
    return { themes: L.design.themes, masters, uses, defaultTheme: L.design.defaultTheme, css: L.design.css, roles, problems, libraries, self, themeSource, local };
  }
  return { themes, masters, uses, defaultTheme, css, roles, problems, libraries, self, themeSource, local };
}

/**
 * T1/T3: a theme source's state against the loaded libraries. A source that takes its own themes
 * from another board is FOLLOWED (atomik zincir: tokens -> atoms -> molecules -> screens): the
 * source's design was built with its own libraries, so a borrowed source already holds the themes
 * at the end of the chain. A chain that comes back to a board on it is a cycle, refused with a
 * problem. Every state but `ok` leaves the board on its own themes, with a problem saying why;
 * nothing is ever locked.
 */
function themeSourceOf(
  src: { id: string; slug: string; name: string }, libs: ReadonlyMap<string, LibraryState> | null, self: string | null, hasLocal: boolean, problems: DesignProblem[],
): ThemeSource {
  const base = { id: src.id, slug: src.slug, name: src.slug, borrowed: false, path: [src.slug] };
  const fallsBack = hasLocal ? 'this board\'s own themes are used meanwhile' : 'preset tokens are used meanwhile';
  const say = (code: string, message: string) => problems.push({ code, message: `${message}; ${fallsBack}`, ids: [src.id] });
  if (src.slug === self) {
    say('theme-source-self', `the theme source names this board itself (${src.slug})`);
    return { ...base, state: 'self' };
  }
  if (!libs) return { ...base, state: 'unloaded' };
  const L = libs.get(src.slug);
  if (!L || L.state === 'loading') return { ...base, state: L ? 'loading' : 'unloaded' };
  const name = L.name ?? src.slug;
  if (L.state !== 'ok') {
    const why = L.state === 'missing' ? 'does not exist' : L.state === 'trashed' ? 'is in the trash; restore it' : L.state === 'corrupt' ? 'does not parse' : 'could not be loaded';
    say(`theme-source-${L.state}`, `theme source board '${name}' (${src.slug}) ${why}`);
    return { ...base, name, state: L.state };
  }
  const theirs = L.design.themeSource;
  if (theirs) {
    const path = [src.slug, ...theirs.path];
    if (theirs.borrowed && !(self !== null && path.includes(self))) return { ...base, name, state: 'ok', borrowed: true, path, ...(hasLocal ? shadowed(problems, src, name) : {}) };
    if (theirs.state === 'loading') return { ...base, name, state: 'loading', path };
    const cycle = (self !== null && path.includes(self)) || theirs.state === 'cycle' || theirs.state === 'self';
    say(cycle ? 'theme-source-cycle' : 'theme-source-chain', cycle
      ? `theme source board '${name}' (${src.slug}) leads back round a cycle (${[self ?? 'this board', ...path].join(' -> ')}): keep the themes on one board and point the others at it`
      : `theme source board '${name}' (${src.slug}) takes its themes from '${theirs.slug}', which cannot be drawn (${theirs.state})`);
    return { ...base, name, state: cycle ? 'cycle' : 'chain', via: theirs.slug, path };
  }
  if (L.design.themes.size === 0) {
    say('theme-source-empty', `theme source board '${name}' (${src.slug}) has no theme yet`);
    return { ...base, name, state: 'empty' };
  }
  return { ...base, name, state: 'ok', borrowed: true, ...(hasLocal ? shadowed(problems, src, name) : {}) };
}

/** A board with its own theme cards AND a working source: they are kept, not used (a problem says so). */
function shadowed(problems: DesignProblem[], src: { id: string; slug: string }, name: string): Record<string, never> {
  problems.push({ code: 'theme-shadowed', message: `this board's own theme cards are not used: its themes come from '${name}' (${src.slug}); remove them when you no longer need them`, ids: [src.id] });
  return {};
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

/** The keys a master's meta block may hold, in the order they are printed. */
export const MASTER_META_KEYS = ['level', 'folder', 'props', 'variants', 'size', 'states', 'ux', 'screens', 'device', 'picture', 'nav'] as const;

/** Split a master source file into its meta block (optional, first) and its HTML. */
export function parseMasterSource(src: string): ParsedMasterSource {
  const m = META_RE.exec(src);
  if (!m) return { meta: {}, html: src };
  let meta: unknown;
  try { meta = JSON.parse(m[1]); } catch (err) { throw new Error(`the data-dc-master block is not valid JSON: ${(err as Error).message}`); }
  if (!isObj(meta)) throw new Error('the data-dc-master block is a JSON object');
  const out: Omit<DesignMaster, 'name'> = {};
  for (const k of MASTER_META_KEYS) {
    if (meta[k] !== undefined) (out as Record<string, unknown>)[k] = meta[k];
  }
  const unknown = Object.keys(meta).filter((k) => !(MASTER_META_KEYS as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`the data-dc-master block has unknown keys: ${unknown.join(', ')}`);
  return { meta: out, html: src.slice(m[0].length) };
}

/** The master as a source file again (`show --raw`): meta block first, then the HTML. */
export function printMasterSource(master: DesignMaster, html: string): string {
  const meta: Record<string, unknown> = {};
  for (const k of MASTER_META_KEYS) if (master[k] !== undefined) meta[k] = master[k];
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
  /** Each master's `<style>` blocks, once per page, in first-use order (key: `scope/name` or `name`). */
  styles: Map<string, string>;
  used: Set<string>;
  /** Each reached library's shared CSS, once per page, in first-use order (D4). */
  libCss: Map<string, string>;
  /** Why the instance's own master could not be drawn (a library state or a missing name). */
  top?: DesignIssue;
}

/** Why an instance's own master is not drawn: what the app's box names, with its way back. */
export interface DesignIssue {
  code: 'unknown-master' | 'library-missing' | 'library-trashed' | 'library-corrupt' | 'library-master-missing' | 'library-unreachable' | 'library-loading';
  master: string;
  lib?: string;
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

/** A ref as this board names it: a self-qualified one is local (D5), a library one keeps its slug. */
function homeKey(design: BoardDesign, ref: MasterRef): string {
  return ref.lib && ref.lib !== design.self ? `${ref.lib}/${ref.master}` : ref.master;
}

/** The key an instance renders from (`ui-kit/nav-bar` or `nav-bar`). */
export function useKey(design: BoardDesign, use: DesignUse): string {
  return homeKey(design, { lib: use.lib, master: use.master });
}

/** A master by its home key (`nav-bar` here, `ui-kit/nav-bar` from a loaded library). */
export function masterEntryOf(design: BoardDesign, key: string): MasterEntry | undefined {
  const r = parseRef(key);
  if (!r) return undefined;
  if (!r.lib || r.lib === design.self) return design.masters.get(r.master);
  const lib = design.libraries.get(r.lib);
  return lib?.state === 'ok' ? lib.design.masters.get(r.master) : undefined;
}

type Resolved = { entry: MasterEntry; scope: string | null; key: string } | { box: string };

/**
 * L4: where a name resolves. Home scope: a bare name is this board's, `lib/x` the library's.
 * Inside a library: a bare name is that library's, `x/y` names library x (atomik zincir).
 */
function resolveMaster(ctx: ExpandCtx, scope: string | null, ref: MasterRef, top: boolean): Resolved {
  const self = ctx.design.self;
  let lib = ref.lib;
  if (lib !== undefined && ((scope === null && lib === self) || (scope !== null && lib === scope))) lib = undefined;
  const issue = (code: DesignIssue['code'], p: DesignProblem | null, box: string): Resolved => {
    if (p) pushProblem(ctx, p);
    if (top) ctx.top = { code, master: ref.master, ...(lib ?? scope ? { lib: (lib ?? scope)! } : {}) };
    return { box };
  };
  // Atomik zincir: a library master may use another library's (molecules use atoms). Every
  // library the board reaches, at any depth, is in its flat `libraries`; a name that comes back to
  // this board draws this board's master, and a master cycle is stopped by name below.
  const target = scope !== null && lib !== undefined && lib === self ? null : lib ?? scope;
  if (target === null) {
    const entry = ctx.design.masters.get(ref.master);
    if (!entry) return issue('unknown-master', { code: 'unknown-master', message: `no master named '${ref.master}' on this board` }, missingBox(`unknown master: ${ref.master}`));
    return { entry, scope: null, key: ref.master };
  }
  const key = `${target}/${ref.master}`;
  const L = ctx.design.libraries.get(target);
  if (!L || L.state === 'missing') {
    return issue('library-missing', { code: 'library-missing', message: `library board '${target}' does not exist (${key} cannot be drawn)` }, missingBox(`library board '${target}' not found: ${key}`));
  }
  if (L.state === 'trashed') {
    return issue('library-trashed', { code: 'library-trashed', message: `library board '${L.name ?? target}' (${target}) is in the trash; restore it to draw ${key}` }, missingBox(`library board '${L.name ?? target}' is in the trash: ${key}`));
  }
  if (L.state === 'corrupt') {
    return issue('library-corrupt', { code: 'library-corrupt', message: `library board '${L.name ?? target}' (${target}) does not parse; ${key} cannot be drawn` }, missingBox(`library board '${L.name ?? target}' does not open: ${key}`));
  }
  // The app could not fetch it (network, 5xx): a box with a retry; the board's poll retries it too.
  if (L.state === 'unreachable') {
    return issue('library-unreachable', { code: 'library-unreachable', message: `library board '${L.name ?? target}' (${target}) could not be loaded; ${key} cannot be drawn` }, missingBox(`library board '${L.name ?? target}' could not be loaded: ${key}`));
  }
  if (L.state !== 'ok') return issue('library-loading', null, '');
  const entry = L.design.masters.get(ref.master);
  if (!entry) {
    return issue('library-master-missing', { code: 'library-master-missing', message: `no master named '${ref.master}' on library '${L.name}' (${target})` }, missingBox(`no master '${ref.master}' on library ${L.name}`));
  }
  return { entry, scope: target, key };
}

function expandMaster(
  ref: MasterRef, scope: string | null, variant: string | undefined, own: Record<string, string>, state: string[], extra: { style?: string; cls?: string; go?: string },
  slot: string, path: string, stack: string[], ctx: ExpandCtx,
): string {
  if (stack.length >= MAX_DEPTH) throw new ExpansionBound('depth');
  if (++ctx.count > MAX_EXPANSIONS) throw new ExpansionBound('expansions');
  const res = resolveMaster(ctx, scope, ref, stack.length === 0);
  // A box keeps the instance's own style: a hidden use (style="display:none") of a missing master stays hidden.
  const boxed = (box: string) => (extra.style && box ? box.replace('<div class="dc-use-missing"', `<div class="dc-use-missing" style="${escapeHtml(extra.style)}"`) : box);
  if ('box' in res) return boxed(res.box);
  const { entry, key } = res;
  if (stack.includes(key)) {
    pushProblem(ctx, { code: 'cycle', message: `master '${key}' uses itself (${[...stack, key].join(' > ')})`, ids: res.scope === null ? [entry.id] : [] });
    return boxed(missingBox(`cycle: ${[...stack, key].join(' > ')}`));
  }
  const master = entry.master;
  ctx.used.add(key);
  if (res.scope !== null && !ctx.libCss.has(res.scope)) {
    const L = ctx.design.libraries.get(res.scope);
    ctx.libCss.set(res.scope, L?.state === 'ok' ? L.design.css : '');
  }
  const props = propsFor(master, variant, own, ctx);
  // eslint-disable-next-line no-control-regex
  let tpl = entry.html.replace(META_RE, '').replace(/\u0001/g, '');
  if (!ctx.styles.has(key)) {
    const css: string[] = [];
    tpl.replace(STYLE_RE, (m) => { css.push(m.replace(/^<style\b[^>]*>/i, '').replace(/<\/style>$/i, '')); return ''; });
    ctx.styles.set(key, css.join('\n'));
  }
  tpl = tpl.replace(STYLE_RE, '');
  tpl = tpl.replace(PROP_RE, (_m, k: string) => {
    const v = props[k];
    if (v === undefined) {
      pushProblem(ctx, { code: 'missing-prop', message: `master '${key}' reads {{${k}}} but has no value for it`, ids: res.scope === null ? [entry.id] : [] });
      return '';
    }
    return escapeHtml(v);
  });
  tpl = tpl.replace(SLOT_RE, SLOT_MARK);
  const body = expandHtml(tpl, path, [...stack, key], ctx, res.scope);
  let filled = false;
  const withSlot = body.split(SLOT_MARK).reduce((acc, part, i) => {
    if (i === 0) return part;
    const s = filled ? '' : slot;
    filled = true;
    return acc + s + part;
  }, '');
  // D16: `data-dc-use` keeps the `name/variant` grammar; a library master says where it lives in `data-dc-lib`.
  const label = `${entry.master.name}${variant ? `/${variant}` : ''}`;
  const attrs = [`data-dc-use="${escapeHtml(label)}"`];
  if (res.scope !== null) attrs.push(`data-dc-lib="${escapeHtml(res.scope)}"`);
  attrs.push(`data-dc-path="${escapeHtml(path)}"`);
  if (state.length) attrs.push(`data-dc-state="${escapeHtml(state.join(' '))}"`);
  if (extra.cls) attrs.push(`class="${escapeHtml(extra.cls)}"`);
  if (extra.style) attrs.push(`style="${escapeHtml(extra.style)}"`);
  if (extra.go !== undefined) attrs.push(`data-go="${escapeHtml(extra.go.slice(0, MAX_PROP_VALUE))}"`);
  const out = `<div ${attrs.join(' ')}>${withSlot}</div>`;
  ctx.size += out.length;
  if (ctx.size > MAX_OUTPUT * 4) throw new ExpansionBound('size');
  return out;
}

/** Expand every `<dc-use>` in `html` (written in `scope`: null = this board): children first, then the child master. */
function expandHtml(html: string, path: string, stack: string[], ctx: ExpandCtx, scope: string | null): string {
  const tags = topUses(html);
  if (tags.length === 0) return html;
  let out = '';
  let at = 0;
  const seen = new Map<string, number>();
  for (const t of tags) {
    out += html.slice(at, t.start);
    at = t.end;
    // C4: a prototype link written on the <dc-use> itself is never a prop: it rides to the wrapper.
    const { master, variant, state, style, class: cls, 'data-go': go, ...rest } = t.attrs;
    const ref = parseRef(master);
    if (!ref) {
      pushProblem(ctx, { code: 'bad-use', message: `a <dc-use> in '${stack[stack.length - 1] ?? 'the instance'}' names no valid master` });
      out += missingBox('dc-use without a master');
      continue;
    }
    const own: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest)) if (PROP_KEY_RE.test(k)) own[k] = v.slice(0, MAX_PROP_VALUE);
    // D16: path segments stay `name#n` (numbered per name, so `button` and `ui-kit/button` never share a segment).
    const name = ref.master;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    const children = t.children ? expandHtml(t.children, path, stack, ctx, scope) : '';
    const childPath = `${path}>${name}#${n}`;
    out += expandMaster(ref, scope, variant || undefined, own, cleanStates(state, ctx, `<dc-use master="${refText(ref)}">`), { style, cls, go }, children, childPath, stack, ctx);
  }
  return out + html.slice(at);
}

export interface Expansion {
  /** Each used master's CSS (the text inside its `<style>` blocks), once, in first-use order. */
  styles: string;
  /** Each reached library's shared CSS, in first-use order (D4: before the board's own). */
  libraryCss: string[];
  /** The expanded body (the top-level wrapper and everything under it). */
  body: string;
  problems: DesignProblem[];
  /** Set when a bound stopped the expansion: nothing partial is shown. */
  aborted?: 'depth' | 'expansions' | 'size';
  /** The masters this expansion reached, by home key (`nav-bar`, `ui-kit/nav-bar`). */
  used: string[];
  /** Why the instance's own master is not drawn (absent when it is). */
  issue?: DesignIssue;
}

/** The class names a master's CSS styles (comments, quoted strings and url(...) left out). */
export function cssClasses(css: string): Set<string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|'[^']*'/g, '').replace(/url\([^)]*\)/gi, '');
  const out = new Set<string>();
  for (const m of text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(m[1]);
  return out;
}

/**
 * The classes a selector is anchored on: those of the first compound naming a class in each
 * comma part. `.ld__row > [data-dc-use] .tb` restyles a used child's `.tb` only inside the master's
 * own `.ld__row`, so it anchors on `ld__row`, never on `tb`.
 */
function anchorClasses(selector: string): string[] {
  const text = selector.replace(/"[^"]*"|'[^']*'/g, '').replace(/\[[^\]]*\]/g, '[]');
  const out: string[] = [];
  for (const part of text.split(',')) {
    const at = part.search(/\.-?[_a-zA-Z]/);
    if (at < 0) continue;
    const start = Math.max(...[' ', '>', '~', '+'].map((c) => part.lastIndexOf(c, at))) + 1;
    const rest = part.slice(at).search(/[\s>~+]/);
    out.push(...cssClasses(part.slice(start, rest < 0 ? undefined : at + rest)));
  }
  return out;
}

/**
 * Each class a master's CSS is anchored on, with every rule anchored on it (whitespace folded,
 * sorted): two masters giving a class the same rules give it the same look in either order.
 */
export function cssClassRules(css: string): Map<string, string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const fold = (s: string) => s.replace(/\s+/g, ' ').replace(/\s*([{}:;,>~+])\s*/g, '$1').trim();
  const rules = new Map<string, Set<string>>();
  for (const m of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const rule = `${fold(m[1])}{${fold(m[2]).replace(/;$/, '')}}`;
    for (const c of anchorClasses(m[1])) {
      if (!rules.has(c)) rules.set(c, new Set());
      rules.get(c)!.add(rule);
    }
  }
  return new Map([...rules].map(([c, set]) => [c, [...set].sort().join('\n')]));
}

/**
 * One page holds every master's CSS unscoped, so a local master and a library master (or masters
 * of two libraries) styling the same class DIFFERENTLY decide each other's look by order. Each such
 * pair on this page is a problem, whatever the skill says (a library is adopted by relinking, never
 * beside a local namesake). The same rules on both sides (a board whose masters each carry one
 * shared sheet) look the same in either order: no problem.
 */
function sharedClassProblems(ctx: ExpandCtx): void {
  const home = (key: string) => (key.includes('/') ? key.slice(0, key.indexOf('/')) : '');
  const entries = [...ctx.styles].filter(([, css]) => css).map(([key, css]) => ({ key, scope: home(key), rules: cssClassRules(css) }));
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.scope === b.scope) continue;
      const both = [...a.rules.keys()].filter((c) => b.rules.has(c) && b.rules.get(c) !== a.rules.get(c));
      if (!both.length) continue;
      const [first, second] = a.key < b.key ? [a.key, b.key] : [b.key, a.key];
      const local = [a, b].find((e) => e.scope === '');
      const id = local ? ctx.design.masters.get(local.key)?.id : undefined;
      pushProblem(ctx, {
        code: 'shared-class',
        message: `masters '${first}' and '${second}' both style ${both.slice(0, 3).map((c) => `.${c}`).join(', ')}${both.length > 3 ? ` (+${both.length - 3})` : ''} on one page: whichever comes first sets the look of both; rename the local classes, or draw the library master instead of the local one`,
        ...(id ? { ids: [id] } : {}),
      });
    }
  }
}

/** C4: an instance (or a master shown with its defaults) expanded. Pure and deterministic. */
export function expandUse(design: BoardDesign, use: DesignUse): Expansion {
  const ctx: ExpandCtx = { design, count: 0, size: 0, problems: [], styles: new Map(), used: new Set(), libCss: new Map() };
  const ref: MasterRef = { master: use.master, ...(use.lib ? { lib: use.lib } : {}) };
  try {
    const state = cleanStates(use.state ?? [], ctx, 'instance');
    const body = expandMaster(ref, null, use.variant, use.props ?? {}, state, {}, '', use.master, [], ctx);
    const styles = [...ctx.styles.values()].filter(Boolean).join('\n');
    const libraryCss = [...ctx.libCss.values()].filter(Boolean);
    sharedClassProblems(ctx);
    if (body.length + styles.length + libraryCss.join('').length > MAX_OUTPUT) throw new ExpansionBound('size');
    return { styles, libraryCss, body, problems: ctx.problems, used: [...ctx.used], ...(ctx.top ? { issue: ctx.top } : {}) };
  } catch (err) {
    if (err instanceof ExpansionBound) {
      const what = { depth: `masters nest deeper than ${MAX_DEPTH}`, expansions: `more than ${MAX_EXPANSIONS} expansions`, size: 'the page would be over 1 MiB' }[err.bound];
      return { styles: '', libraryCss: [], body: '', problems: [...ctx.problems, { code: 'bound', message: `${refText(ref)}: ${what}; nothing is shown` }], aborted: err.bound, used: [...ctx.used] };
    }
    throw err;
  }
}

// ─── the page (C7's content; the shell is the app's) ────────────────────────

/** The design shell's reset: body paints the theme, the reduced-motion rule (D20), the missing box. */
export function designResetCss(level: DesignLevel | 'theme', sized = false, content = false): string {
  // A master with a declared size draws at that size and fills it, whatever its level.
  const fill = sized || level === 'screen' || level === 'frame' || level === 'theme';
  // C5 takvim: a page whose frame is measured to its content (a part's specimen in Studio) sizes
  // the body to that content; a filled or centred body grows with the frame it is measured in.
  if (content && !fill) {
    return [
      '*,*::before,*::after{box-sizing:border-box}',
      'html,body{margin:0;padding:0}',
      'body{background:var(--bg,#fff);color:var(--text,#111);font:var(--text-body,14px/1.5 Inter,system-ui,sans-serif);-webkit-font-smoothing:antialiased;padding:12px}',
      'body>[data-dc-use]{width:fit-content;max-width:100%;margin:0 auto}',
      '.dc-use-missing{display:block;border:2px dashed #d33;color:#b00;background:#fff4f4;padding:6px 8px;font:600 12px/1.3 system-ui,sans-serif;border-radius:6px}',
      '@media (prefers-reduced-motion: reduce){*,*::before,*::after{transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important}}',
    ].join('\n');
  }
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
  /** An instance of a library master: the library it comes from (the header names and opens it). */
  lib?: { slug: string; name: string; master: string };
  /** Why the instance's own master is not drawn (the app draws its box with a way back). */
  issue?: DesignIssue;
}

/** The page of one design card, from the board's current design. Null for a plain card. */
export function designPageOf(design: BoardDesign, el: DesignElementLike, fallback?: { scheme: 'light' | 'dark'; tokens: Record<string, string> }): DesignPage | null {
  const role = designRoleOf(el);
  if (!role) return null;
  const dc = payloadOf(el)!;
  if (role === 'theme') {
    const t = dc.theme as unknown as DesignTheme;
    if (typeof t.from === 'string') return sourcePage(design, el.id, t, fallback);
    // T3: an own theme card on a board whose themes come from elsewhere draws its OWN tokens, marked unused.
    const src = design.themeSource?.borrowed ? design.themeSource : null;
    const r = resolveTheme(src ? { ...design, ...design.local } : design, t.name, fallback);
    if (src) {
      return {
        role, css: [themeCss(r.tokens), designResetCss('theme'), THEME_SPECIMEN_CSS], body: `<div class="sp"><h4>${escapeHtml(`Not used: this board's themes come from ${src.name}`)}</h4></div>${themeSpecimen(t.name, r.tokens, t)}`,
        scheme: r.scheme, level: 'theme', problems: r.problems, label: t.name, themeName: t.name,
      };
    }
    return {
      role, css: [themeCss(r.tokens), designResetCss('theme'), THEME_SPECIMEN_CSS], body: themeSpecimen(t.name, r.tokens, t),
      scheme: r.scheme, level: 'theme', problems: r.problems, label: t.name, themeName: t.name,
    };
  }
  const isMaster = role === 'master';
  const master = isMaster ? (dc.master as unknown as DesignMaster) : null;
  const use: DesignUse = isMaster ? { master: master!.name } : (dc.use as unknown as DesignUse);
  // A master card shows the winning definition of its name (a twin shows the winner too).
  const key = useKey(design, use);
  const def = masterEntryOf(design, key)?.master ?? master;
  // D3: a library master draws in THIS board's theme; its own board's tokens are never imported.
  const r = resolveTheme(design, use.theme, fallback);
  const x = expandUse(design, use);
  const level: DesignLevel = def?.level ?? 'component';
  // D4: each reached library's shared CSS before this board's, so the board's own rules win. A
  // theme source's CSS is the board's shared CSS (T1), so it is not added twice.
  const css = [themeCss(r.tokens), designResetCss(level, !!def?.size), ...x.libraryCss.filter((c) => c !== design.css), design.css, x.styles].filter(Boolean);
  const libSlug = !isMaster && use.lib && use.lib !== design.self ? use.lib : null;
  const label = isMaster
    ? `${use.master} (${level})`
    : [key, use.variant, use.state?.length ? use.state.join('+') : null, r.name].filter(Boolean).join(' · ');
  const ux = hasUxFooter(level) && def?.ux ? cleanUx(def.ux) : undefined;
  return {
    role, css, body: x.body, scheme: r.scheme, level, size: layoutSizeOf(def, fitOf(dc)), ...(ux ? { ux } : {}),
    ...(x.aborted ? { notice: x.problems[x.problems.length - 1]?.message ?? 'too big to draw' } : {}),
    problems: [...r.problems, ...x.problems], label, themeName: r.name,
    ...(libSlug ? { lib: { slug: libSlug, name: libraryName(design, libSlug), master: use.master } } : {}),
    ...(x.issue && !isMaster ? { issue: x.issue } : {}),
  };
}

/**
 * T3: the theme source card's page: the source board's themes as this board draws them (each
 * resolved theme's specimen, the default first), or why they are not drawn. The header names and
 * opens the source (`lib`, no master); a source that cannot be loaded draws the library box.
 */
function sourcePage(design: BoardDesign, id: string, t: DesignTheme, fallback?: { scheme: 'light' | 'dark'; tokens: Record<string, string> }): DesignPage {
  const slug = t.from as string;
  const src = design.themeSource?.id === id ? design.themeSource : null;
  const name = src?.name ?? libraryName(design, slug);
  const head = `<h4>${escapeHtml(`Theme from ${name}`)}</h4>`;
  const base = { role: 'theme' as const, level: 'theme' as const, label: t.name, lib: { slug, name, master: '' } };
  const problems = design.problems.filter((p) => p.ids?.includes(id));
  if (!src?.borrowed) {
    const state = src?.state;
    const issueCode = state === 'missing' || state === 'trashed' || state === 'corrupt' || state === 'unreachable' ? `library-${state}` as const : state === 'loading' ? 'library-loading' as const : null;
    const why = !src ? 'A second theme source card: the first one on the board is used.'
      : state === 'unloaded' ? `Themes come from ${slug}.`
      : (problems.find((p) => p.code.startsWith('theme-source-')) ?? problems[0])?.message ?? `Themes come from ${slug}.`;
    return {
      ...base, css: [themeCss(fallback?.tokens ?? {}), designResetCss('theme'), THEME_SPECIMEN_CSS], body: `<div class="sp">${head}<div class="dc-use-missing">${escapeHtml(why)}</div></div>`,
      scheme: fallback?.scheme ?? 'light', problems, themeName: null, ...(issueCode ? { issue: { code: issueCode, master: '', lib: slug } } : {}),
    };
  }
  const order = [design.defaultTheme, ...[...design.themes.keys()].filter((n) => n !== design.defaultTheme)].filter((n): n is string => !!n);
  const first = resolveTheme(design, order[0], fallback);
  const parts = order.map((n) => {
    const r = resolveTheme(design, n, fallback);
    // Each theme paints its own block: its tokens as custom properties on the block itself.
    const vars = Object.keys(r.tokens).sort().filter((k) => TOKEN_NAME_RE.test(k) && !tokenValueProblem(r.tokens[k])).map((k) => `--${k}:${r.tokens[k]}`).join(';');
    return `<div style="${escapeHtml(vars)};background:var(--bg,transparent);color:var(--text,inherit)">${themeSpecimen(n, r.tokens, design.themes.get(n)!.theme)}</div>`;
  });
  // Every theme side by side, each one a theme card wide, and the page sized to the tallest:
  // the card scales the whole page down to fit, so no theme is ever cut off below the card.
  const n = Math.max(1, parts.length);
  const tall = Math.max(0, ...order.map((name) => specimenHeight(resolveTheme(design, name, fallback).tokens)));
  const h = Math.max(SPECIMEN_W * (5 / 3), Math.ceil(SOURCE_HEAD_H + tall));
  return {
    ...base, css: [themeCss(first.tokens), designResetCss('theme'), THEME_SPECIMEN_CSS, SOURCE_CSS],
    body: `<div class="sp">${head}</div><div class="ts" style="grid-template-columns:repeat(${n},minmax(0,1fr))">${parts.join('')}</div>`,
    size: [SPECIMEN_W * n, h], scheme: first.scheme, problems, themeName: first.name,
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

/**
 * C8: a point in the frame's layout px (what the prototype reports: the document coordinate at the
 * design width, scroll included) mapped to a pin offset on the card (board px from its top-left).
 * The exact inverse of {@link pinToFrame}: `pinToFrame(frameToPin(p)) ≈ p`.
 */
export function frameToPin(point: { x: number; y: number }, el: { width: number; height: number }, size: [number, number] | undefined, hasUx: boolean): { ox: number; oy: number } {
  const lay = designLayout(size, designBodyBox(el, hasUx));
  return { ox: point.x * lay.scale, oy: point.y * lay.scale + DESIGN_HEAD_H };
}

/** A new instance card's element size for a master: design size + header (+ footer), else by level. */
export function instanceBox(master: DesignMaster | undefined): { w: number; h: number } {
  const foot = master?.ux && hasUxFooter(master.level) ? DESIGN_FOOT_H : 0;
  if (master?.size) return { w: master.size[0], h: master.size[1] + DESIGN_HEAD_H + foot };
  if (master?.level === 'atom') return { w: 376, h: 180 + foot };
  return { w: 376, h: 376 + foot };
}

// ─── use graph and problems (C5) ────────────────────────────────────────────

/**
 * Every `<dc-use>` start tag of `html` (nested ones included) with its `master` value read exactly
 * as the renderer reads it ({@link topUses}: `tagEnd`, a trailing `/` dropped, {@link parseAttrs}'s
 * value rule with entities decoded, the first `master` wins), and where that attribute sits. The one
 * scan behind {@link directUses} and {@link rewriteUses}, so no reader sees another ref than the page.
 */
function useHeads(html: string): UseHead[] {
  const out: UseHead[] = [];
  const open = new RegExp(OPEN_RE.source, 'gi');
  let i = 0;
  while (i < html.length) {
    open.lastIndex = i;
    const m = open.exec(html);
    if (!m) break;
    const te = tagEnd(html, m.index);
    if (te < 0) break;
    const from = m.index + 7;
    const head = html.slice(from, te).replace(/\/\s*$/, '');
    const attr = new RegExp(ATTR_RE.source, 'g');
    let a: RegExpExecArray | null;
    let found: UseHead | null = null;
    let variant: { value: string; at: [number, number] } | null = null;
    let sawMaster = false;
    while ((a = attr.exec(head))) {
      // The renderer's rule (parseAttrs): the first attribute of a name wins.
      if (a[1] === 'variant' && !variant) variant = { value: decodeEntities(a[2] ?? a[3] ?? a[4] ?? ''), at: [from + a.index, from + a.index + a[0].length] };
      if (a[1] !== 'master' || sawMaster) continue;
      sawMaster = true;
      if (a[2] !== undefined || a[3] !== undefined || a[4] !== undefined) {
        found = { master: decodeEntities(a[2] ?? a[3] ?? a[4] ?? ''), at: [from + a.index, from + a.index + a[0].length] };
      }
    }
    if (found) out.push(variant ? { ...found, variant: variant.value || undefined, variantAt: variant.at } : found);
    i = te + 1;
  }
  return out;
}

/** The masters a master's HTML names directly (`<dc-use master="x">`), as the renderer reads them. */
export function directUses(html: string): string[] {
  return [...new Set(useHeads(html).map((u) => u.master))];
}

/**
 * D15: every `<dc-use master="x">` for which `to(x)` gives a new name gets it (double-quoted); the
 * rest of the html is untouched. The same tag scan as {@link directUses}, so both see the same refs.
 */
export function rewriteUses(html: string, to: (name: string) => string | null): string {
  let out = '';
  let last = 0;
  for (const u of useHeads(html)) {
    const next = to(u.master);
    if (next === null) continue;
    out += `${html.slice(last, u.at[0])}master="${escapeHtml(next)}"`;
    last = u.at[1];
  }
  return out + html.slice(last);
}

/**
 * Design merge: every `<dc-use>` for which `to(master, variant)` returns a target gets that master
 * and, when `variant` is given, that variant (a string sets it, null drops the attribute; absent
 * leaves it as written). The same tag scan as {@link directUses}, so it rewrites exactly the refs the
 * page draws.
 */
export function rewriteUseRefs(
  html: string,
  to: (master: string, variant: string | undefined) => { master: string; variant?: string | null } | null,
): string {
  const edits: { at: [number, number]; text: string }[] = [];
  for (const u of useHeads(html)) {
    const next = to(u.master, u.variant);
    if (next === null) continue;
    let masterText = `master="${escapeHtml(next.master)}"`;
    if (next.variant !== undefined) {
      if (u.variantAt) edits.push({ at: u.variantAt, text: next.variant === null ? '' : `variant="${escapeHtml(next.variant)}"` });
      else if (next.variant !== null) masterText += ` variant="${escapeHtml(next.variant)}"`;
    }
    edits.push({ at: u.at, text: masterText });
  }
  edits.sort((x, y) => x.at[0] - y.at[0]);
  let out = '';
  let last = 0;
  for (const e of edits) {
    out += html.slice(last, e.at[0]) + e.text;
    last = e.at[1];
  }
  return out + html.slice(last);
}

/** One `<dc-use>` start tag's master ref and variant, as the renderer reads them. */
interface UseHead { master: string; at: [number, number]; variant?: string; variantAt?: [number, number] }

/** Every `<dc-use>` of `html` with its master and variant as the renderer reads them (design merge's scan). */
export function useRefsOf(html: string): { master: string; variant?: string }[] {
  return useHeads(html).map((u) => (u.variant !== undefined ? { master: u.master, variant: u.variant } : { master: u.master }));
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/**
 * D15: two masters define the same thing when their html, level, props, variants, size, states and
 * ux match. The ux note is compared as a write keeps it ({@link cleanUx}): a copy of a master whose
 * note ends in a space is the same master (relink's copy, then its re-check, never disagree).
 */
export function sameMasterDefinition(a: MasterEntry, b: MasterEntry): boolean {
  const def = (e: MasterEntry) => canonical({
    html: e.html, level: e.master.level ?? 'component', props: e.master.props ?? {}, variants: e.master.variants ?? {},
    size: e.master.size ?? null, states: e.master.states ?? [], ux: cleanUx(e.master.ux ?? ''),
  });
  return def(a) === def(b);
}

/**
 * Every master reaching any of `seeds` (them included), through any depth of nesting on this
 * board AND through its loaded libraries (atomik zincir: an atom reaches the molecule nesting it,
 * the organism nesting that, and the screen's instance of the organism). Keys are home keys.
 */
export function mastersReaching(design: BoardDesign, seeds: Iterable<string>): Set<string> {
  const users = new Map<string, Set<string>>();
  const edge = (c: string, u: string) => { let s = users.get(c); if (!s) users.set(c, (s = new Set())); s.add(u); };
  for (const [n, e] of design.masters) {
    for (const raw of directUses(e.html)) {
      const r = parseRef(raw);
      if (r) edge(homeKey(design, r), n);
    }
  }
  for (const [slug, L] of design.libraries) {
    if (L.state !== 'ok') continue;
    for (const [n, e] of L.design.masters) {
      for (const raw of directUses(e.html)) {
        const r = parseRef(raw);
        if (!r) continue;
        // Inside library `slug`: a bare name is its own; `x/y` names library x (or this board).
        const lib = r.lib === undefined || r.lib === slug ? slug : r.lib;
        edge(lib === design.self ? r.master : `${lib}/${r.master}`, `${slug}/${n}`);
      }
    }
  }
  const out = new Set(seeds);
  const todo = [...out];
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
  // T1: borrowed theme cards live on the source board; here the source card stands for them.
  const borrowed = design.themeSource?.borrowed ? design.themeSource.id : null;
  const themeCard = (t: ThemeEntry) => borrowed ?? t.id;
  if ('master' in change) {
    const reach = mastersReaching(design, [change.master]);
    for (const [n, e] of design.masters) if (reach.has(n)) ids.add(e.id);
    for (const u of design.uses) if (reach.has(useKey(design, u.use))) ids.add(u.id);
  } else if ('theme' in change) {
    const reach = themesReaching(design, change.theme);
    for (const [n, t] of design.themes) if (reach.has(n)) ids.add(themeCard(t));
    for (const u of design.uses) { const t = instanceTheme(u); if (t && reach.has(t)) ids.add(u.id); }
    // Master cards draw in the default theme.
    if (design.defaultTheme && reach.has(design.defaultTheme)) for (const e of design.masters.values()) ids.add(e.id);
  } else {
    for (const e of design.masters.values()) ids.add(e.id);
    for (const u of design.uses) ids.add(u.id);
    if (design.defaultTheme) ids.add(themeCard(design.themes.get(design.defaultTheme)!));
  }
  return [...ids];
}

/**
 * The cards on THIS (using) board a change on library `lib` reaches (D8): a master change reaches
 * every card drawing that master or a library master nesting it; a change of the library's
 * shared CSS reaches every card drawing any of its masters. A theme change reaches nothing here
 * (D3: a library's tokens are never imported) unless `lib` is this board's theme source (T1):
 * then a theme or shared-CSS change reaches every card drawn in it, as a local change would.
 */
export function affectedByLibrary(design: BoardDesign, lib: string, change: DesignChange): string[] {
  // Atomik zincir: a board anywhere down this board's theme chain is its theme source too.
  const sourced = design.themeSource?.borrowed === true && design.themeSource.path.includes(lib);
  if (sourced && !('master' in change)) return affectedBy(design, change);
  if ('theme' in change) return [];
  const L = design.libraries.get(lib);
  const libDesign = L?.state === 'ok' ? L.design : null;
  let names: Set<string>;
  if ('master' in change) names = libDesign ? new Set([...mastersReaching(libDesign, [change.master])].filter((n) => !n.includes('/'))) : new Set([change.master]);
  else names = new Set(libDesign ? libDesign.masters.keys() : []);
  const seeds = [...names].map((n) => `${lib}/${n}`);
  if (seeds.length === 0) return [];
  const reach = mastersReaching(design, seeds);
  const ids = new Set<string>();
  for (const [n, e] of design.masters) if (reach.has(n)) ids.add(e.id);
  for (const u of design.uses) if (reach.has(useKey(design, u.use))) ids.add(u.id);
  return [...ids];
}

/** How many of this board's instances render each library master (directly or nested), by `lib/master`. */
export function libraryUsage(design: BoardDesign): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const per = new Map<string, Set<string>>();
  const memo = new Map<string, Set<string>>();
  // The library refs a home master reaches, through home nesting (a library's own refs count for its own users).
  const refsOf = (name: string, seen: Set<string>): Set<string> => {
    const hit = memo.get(name);
    if (hit) return hit;
    const acc = new Set<string>();
    const e = design.masters.get(name);
    if (e && !seen.has(name)) {
      seen.add(name);
      for (const raw of directUses(e.html)) {
        const r = parseRef(raw);
        if (!r) continue;
        const k = homeKey(design, r);
        if (k.includes('/')) acc.add(k);
        else for (const x of refsOf(k, seen)) acc.add(x);
      }
      seen.delete(name);
    }
    memo.set(name, acc);
    return acc;
  };
  for (const u of design.uses) {
    const k = useKey(design, u.use);
    const refs = k.includes('/') ? [k] : [...refsOf(k, new Set())];
    for (const r of refs) per.set(r, new Set([...(per.get(r) ?? []), u.id]));
  }
  for (const [k, ids] of per) out.set(k, [...ids]);
  return out;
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
  // Atomik zincir: a library chain that comes back to a board on it (never followed twice).
  for (const L of design.libraries.values()) {
    if (L.state !== 'ok' || !L.cycle?.length) continue;
    for (const back of L.cycle) {
      add({ code: 'library-cycle', message: `library '${L.name}' (${L.slug}) uses '${back}', which already uses it: a cycle. A library chain goes one way (tokens -> atoms -> molecules -> organisms -> screens); move the shared part down the chain` });
    }
  }
  // T1: borrowed themes and shared CSS are linted on their own board, not on every user.
  const borrowed = design.themeSource?.borrowed === true;
  if (!borrowed) for (const [name, t] of design.themes) for (const p of resolveTheme(design, name, fallback).problems) add({ ...p, ids: [t.id] });
  const sharedCss = design.css;
  if (!borrowed) {
    for (const c of colorLiterals(sharedCss)) add({ code: 'literal-color', message: `shared css has a literal colour (${c}); use a token` });
    for (const c of motionLiterals(sharedCss)) add({ code: 'literal-motion', message: `shared css has a literal duration or easing (${c}); use a motion token` });
  }
  for (const [name, e] of design.masters) {
    const css = cssOf(e.html);
    for (const c of colorLiterals(css)) add({ code: 'literal-color', message: `master '${name}' has a literal colour (${c}); use a token`, ids: [e.id] });
    for (const c of motionLiterals(css)) add({ code: 'literal-motion', message: `master '${name}' has a literal duration or easing (${c}); use dur-*/ease-* tokens`, ids: [e.id] });
    for (const c of endlessAnimations(css)) add({ code: 'endless-animation', message: `master '${name}' has an infinite animation outside a loading rule (${c})`, ids: [e.id] });
    for (const s of missingStateSelectors(e.master, e.html)) add({ code: 'state-selector', message: `master '${name}' declares state '${s}' but has no [data-dc-state~=${s}] > selector`, ids: [e.id] });
    if (e.master.ux && (e.master.level === 'screen' || e.master.level === 'frame')) add({ code: 'ux-level', message: `master '${name}' is a ${e.master.level}: a UX note goes on atoms and components and is ignored here`, ids: [e.id] });
    // Decision 8: a `screens` key names the master itself (`*`) or one of its variants.
    for (const k of Object.keys(e.master.screens ?? {})) {
      if (k !== '*' && !(e.master.variants && Object.prototype.hasOwnProperty.call(e.master.variants, k))) add({ code: 'screen-variant-unknown', message: `master '${name}' places screen '${k}' in its flow, but it has no variant '${k}'`, ids: [e.id] });
    }
  }
  // Expansion problems and undefined tokens, per instance on its resolved theme. A library
  // master is read against THIS board's themes (D3), and so is the library's shared CSS (D4).
  const checked = new Set<string>();
  const checkReads = (masterKeys: string[], theme: string | null | undefined, id: string) => {
    const r = resolveTheme(design, theme ?? undefined, fallback);
    const key = `${masterKeys.join(',')}|${r.name}`;
    if (checked.has(key)) return;
    checked.add(key);
    const texts: { who: string; text: string }[] = [{ who: 'shared css', text: sharedCss }];
    const libs = new Set<string>();
    for (const k of masterKeys) {
      const ref = parseRef(k);
      const lib = ref?.lib && ref.lib !== design.self ? ref.lib : null;
      if (lib) libs.add(lib);
      texts.push({ who: lib ? `master '${ref!.master}' (${libraryName(design, lib)})` : `master '${k}'`, text: masterEntryOf(design, k)?.html ?? '' });
    }
    for (const lib of libs) {
      const L = design.libraries.get(lib);
      if (L?.state === 'ok' && L.design.css) texts.push({ who: `shared css of library ${L.name}`, text: L.design.css });
    }
    for (const { who, text } of texts) {
      for (const k of tokenReads(text)) {
        if (r.tokens[k] !== undefined) continue;
        add({ code: 'undefined-token', message: `${who} reads --${k}, theme ${r.name ?? '(preset)'} does not define it`, ids: [id] });
      }
    }
  };
  for (const u of design.uses) {
    const x = expandUse(design, u.use);
    for (const p of x.problems) add({ ...p, ids: [...(p.ids ?? []), u.id] });
    checkReads(x.used, u.use.theme, u.id);
    const m = masterEntryOf(design, useKey(design, u.use))?.master;
    if (m?.size && u.width > 0) {
      const ux = m.ux && hasUxFooter(m.level) ? DESIGN_FOOT_H : 0;
      const wantRatio = m.size[0] / (layoutSizeOf(m, u.fitH)![1]);
      const haveRatio = u.width / Math.max(1, u.height - DESIGN_HEAD_H - ux);
      if (Math.abs(wantRatio - haveRatio) / wantRatio > 0.05) add({ code: 'size-mismatch', message: `instance ${u.id} of '${useKey(design, u.use)}' is not at the master's shape ${m.size[0]}x${m.size[1]}; place it again (design use --replace ${u.id})`, ids: [u.id] });
    }
  }
  for (const [name, e] of design.masters) {
    const x = expandUse(design, { master: name });
    for (const p of x.problems) add({ ...p, ids: [...(p.ids ?? []), e.id] });
    if (!design.uses.some((u) => useKey(design, u.use) === name)) checkReads(x.used, null, e.id);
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

/** One theme's column on the theme source card: a theme card's width. */
const SPECIMEN_W = 600;
/** The source card's own heading row above the themes (`.sp` padding + its `h4`). */
const SOURCE_HEAD_H = 48;
/** The source card: the heading on top, the themes side by side filling the rest, each one painted to the bottom. */
const SOURCE_CSS = 'body{display:flex;flex-direction:column}.ts{flex:1;display:grid;align-items:stretch}';

/**
 * How tall one theme's specimen draws in a `SPECIMEN_W` column, from the layout THEME_SPECIMEN_CSS
 * fixes: rounded UP everywhere (a little blank space below beats a cut-off palette).
 */
export function specimenHeight(tokens: Record<string, string>): number {
  const inner = SPECIMEN_W - 32;
  const keys = Object.keys(tokens);
  const colors = keys.filter((k) => looksColor(tokens[k]));
  const texts = keys.filter((k) => /^text-(h\d|body|small|label|display|title|caption)/.test(k));
  const radii = keys.filter((k) => /^radius-/.test(k));
  const shadows = keys.filter((k) => /^shadow-/.test(k));
  const rest = keys.length - colors.length - texts.length - radii.length - shadows.length;
  const sections: number[] = [16];
  if (colors.length) {
    const cols = Math.max(1, Math.floor((inner + 8) / 100));
    // A swatch's label (name, then value) wraps anywhere (`break-all`) in about 88px of text:
    // a row is as tall as its most wrapped label, at 12.5px a line, under the 34px chip.
    const wrap = (s: string) => Math.max(1, Math.ceil((s.length * 6.2) / 84));
    let rowsH = 0;
    for (let i = 0; i < colors.length; i += cols) {
      const lines = Math.max(...colors.slice(i, i + cols).map((k) => wrap(k) + wrap(tokens[k])));
      rowsH += 34 + 10 + Math.ceil(lines * 12.5) + (i ? 8 : 0);
    }
    sections.push(rowsH);
  }
  if (texts.length) {
    sections.push(texts.reduce((sum, k) => {
      const m = /(\d+(?:\.\d+)?)(px|rem|em)(?:\s*\/\s*(\d+(?:\.\d+)?)(px|rem|em)?)?/.exec(tokens[k]);
      const toPx = (v: string, unit: string) => Number(v) * (unit === 'px' ? 1 : 16);
      const px = m ? toPx(m[1], m[2]) : 32;
      const line = m?.[3] ? (m[4] ? toPx(m[3], m[4]) : Number(m[3]) * px) : px * 1.3;
      return sum + Math.max(16, Math.ceil(line)) + 6;
    }, 0));
  }
  if (radii.length || shadows.length) {
    const rows = Math.ceil((radii.length + shadows.length) / Math.max(1, Math.floor((inner + 10) / 66)));
    sections.push(rows * 50);
  }
  if (rest > 0) {
    const restKeys = keys.filter((k) => !colors.includes(k) && !texts.includes(k) && !radii.includes(k) && !shadows.includes(k));
    // A long value wraps: about 6.7px a character in the value column.
    sections.push(restKeys.reduce((sum, k) => sum + 18 * Math.max(1, Math.ceil((tokens[k].length * 6.7) / (inner - 160))), 0));
  }
  return 32 + sections.reduce((a, b) => a + b, 0) + 14 * (sections.length - 1);
}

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
