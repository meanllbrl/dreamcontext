/**
 * Design mode's board edits (C8): init, theme and master upserts, token sets, instance placement,
 * the mark, and the sections a change reaches. Every function edits a board IN PLACE inside one
 * `mutateWhiteboard` callback (one lock per CLI call); none reads or writes a file.
 */

import {
  DESIGN_FOOT_H,
  DESIGN_HEAD_H,
  DESIGN_STATES,
  MASTER_NAME_RE,
  THEME_NAME_RE,
  TOKEN_NAME_RE,
  affectedBy,
  boardDesignOf,
  FIT_MAX,
  cleanUx,
  designBodyBox,
  designDocument,
  designFieldsProblem,
  designPageOf,
  designRoleOf,
  growsToContent,
  instanceBox,
  isDesignBoard,
  DESIGN_KIND,
  DESIGN_KIND_KEY,
  problemsOf,
  tokenValueProblem,
  type BoardDesign,
  type DesignChange,
  type DesignLevel,
  type DesignMaster,
  type DesignProblem,
  type DesignTheme,
  type DesignUse,
} from './design.js';
import {
  PRESET_ATOMS,
  PRESET_FRAMES,
  PRESET_SHARED_CSS,
  SECTION_TITLES,
  STANDARD_TOKENS,
  howItWorksNote,
  presetTheme,
  presetTokens,
  type PresetMaster,
} from './design-presets.js';
import { createHash } from 'node:crypto';
import { WhiteboardValidationError } from './errors.js';
import type { Whiteboard } from './format.js';
import { boxesOverlap } from './layout.js';
import { bumpVersion, elementBBox, liveElements, unionBBox, type BBox } from './ops.js';
import { boardSections, sectionOf, type BoardSection } from './sections.js';
import { nextIndices } from './store.js';
import { elementTag, makeWidgetElement, newElementId, randomInteger, widgetPayloadOf, type WhiteboardElement, type WidgetPayload } from './widgets.js';

// ─── the mark (C11) ─────────────────────────────────────────────────────────

export { DESIGN_KIND, DESIGN_KIND_KEY, isDesignBoard };

/** Set the mark; true when it was not there yet. */
export function markDesign(board: Whiteboard): boolean {
  if (isDesignBoard(board.frontmatter)) return false;
  board.frontmatter = { ...board.frontmatter, [DESIGN_KIND_KEY]: DESIGN_KIND };
  return true;
}

export const notDesignBoard = (slug: string): string =>
  `not a design board: run \`dreamcontext whiteboard design init ${slug}\` first`;

/** The preset tokens a board without any theme draws with. */
export const PRESET_FALLBACK = { scheme: 'light' as const, tokens: presetTokens('light') };

export function designOf(board: Whiteboard): BoardDesign {
  return boardDesignOf(board.elements);
}

export function designProblems(board: Whiteboard): DesignProblem[] {
  return problemsOf(designOf(board), PRESET_FALLBACK);
}

// ─── sections and placement ─────────────────────────────────────────────────

export const SECTION_ORDER = ['theme', 'frames', 'atoms', 'components', 'screens'] as const;
export type DesignSection = (typeof SECTION_ORDER)[number];

export function sectionForLevel(level: DesignLevel | undefined): DesignSection {
  return level === 'atom' ? 'atoms' : level === 'frame' ? 'frames' : level === 'screen' ? 'screens' : 'components';
}

const GAP = 40;
const SECTION_GAP = 200;
const TITLE_SIZE = 36;
/** How wide a section grows before a new row starts. */
const ROW_MAX = 4600;

/** A section title: an Excalidraw text element carrying the section's tag. */
export function makeTitleElement(text: string, tag: string, pos: { x: number; y: number }, index: string, now = Date.now()): WhiteboardElement {
  const width = Math.max(40, Math.round(text.length * TITLE_SIZE * 0.6));
  return {
    id: newElementId(),
    type: 'text',
    x: pos.x,
    y: pos.y,
    width,
    height: Math.round(TITLE_SIZE * 1.2),
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index,
    roundness: null,
    seed: randomInteger(),
    version: 1,
    versionNonce: randomInteger(),
    isDeleted: false,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
    text,
    fontSize: TITLE_SIZE,
    fontFamily: 6,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: text,
    autoResize: true,
    lineHeight: 1.2,
    customData: { dcTag: tag },
  };
}

function taggedLive(elements: readonly WhiteboardElement[], tag: string): WhiteboardElement[] {
  return liveElements(elements).filter((e) => elementTag(e) === tag);
}

/** The language of the board's existing section titles (`tr` or `en`), or null when it has none. */
export function boardLang(elements: readonly WhiteboardElement[]): 'en' | 'tr' | null {
  for (const e of liveElements(elements)) {
    const tag = elementTag(e);
    const text = (e as { text?: unknown }).text;
    if (e.type !== 'text' || !tag || typeof text !== 'string') continue;
    for (const lang of ['tr', 'en'] as const) {
      if ((SECTION_TITLES[lang] as Record<string, string>)[tag] === text) return lang;
    }
  }
  return null;
}

/** A section's title: `lang` when given, else the language the board's titles already use, else English. */
export function sectionTitle(elements: readonly WhiteboardElement[], tag: string, lang?: 'en' | 'tr'): string {
  const l = lang ?? boardLang(elements) ?? 'en';
  return (SECTION_TITLES[l] as Record<string, string>)[tag] ?? tag;
}

/** Make sure a section titled `title` exists for `tag`: a title under everything when it does not. */
export function ensureSection(board: Whiteboard, tag: string, title: string): boolean {
  if (taggedLive(board.elements, tag).length > 0) return false;
  const content = unionBBox(liveElements(board.elements).map(elementBBox));
  const pos = content ? { x: Math.round(content.x), y: Math.round(content.y + content.h + SECTION_GAP) } : { x: 0, y: 0 };
  const [index] = nextIndices(board.elements, 1);
  board.elements.push(makeTitleElement(title, tag, pos, index));
  return true;
}

/**
 * A top-left for a `w`×`h` block inside section `tag`: the first free slot, row by row, beside or
 * under what the section holds, at most {@link ROW_MAX} wide, overlapping nothing and keeping the
 * section's box clear of every other section. With no such slot the block goes under the section
 * and everything below the section moves down to make room: sections are bands that never
 * interleave. A section that does not exist yet opens under all content.
 */
export function placeInSection(board: Whiteboard, tag: string, size: { w: number; h: number }): { x: number; y: number } {
  const live = liveElements(board.elements);
  const all = live.map(elementBBox);
  const own = taggedLive(board.elements, tag).map(elementBBox);
  const sec = unionBBox(own);
  if (!sec) {
    const content = unionBBox(all);
    return content ? { x: Math.round(content.x), y: Math.round(content.y + content.h + SECTION_GAP) } : { x: 0, y: 0 };
  }
  const byTag = new Map<string, BBox[]>();
  for (const e of live) {
    const t = elementTag(e);
    if (t && t !== tag) byTag.set(t, [...(byTag.get(t) ?? []), elementBBox(e)]);
  }
  const others = [...byTag.values()].map((boxes) => unionBBox(boxes)!).filter(Boolean);
  const clear = (x: number, y: number) => {
    const padded = { x: x - GAP / 2, y: y - GAP / 2, w: size.w + GAP, h: size.h + GAP };
    if (all.some((b) => boxesOverlap(padded, b))) return false;
    // The section's box once this block is in it stays clear of every other section's box.
    const grown = unionBBox([sec, { x, y, w: size.w, h: size.h }])!;
    const pad = { x: grown.x - GAP / 2, y: grown.y - GAP / 2, w: grown.w + GAP, h: grown.h + GAP };
    return !others.some((b) => boxesOverlap(pad, b));
  };
  const left = sec.x;
  const xs = [left, ...own.map((b) => b.x + b.w + GAP)].filter((x) => x + size.w <= left + Math.max(ROW_MAX, size.w));
  const ys = [...new Set([sec.y + TITLE_SIZE * 1.2 + GAP, ...own.map((b) => b.y), ...own.map((b) => b.y + b.h + GAP)])].sort((a, b) => a - b);
  for (const y of ys) {
    if (y < sec.y + TITLE_SIZE) continue;
    for (const x of [...new Set(xs)].sort((a, b) => a - b)) if (clear(x, y)) return { x: Math.round(x), y: Math.round(y) };
  }
  // Under the section; whatever starts below the section's bottom moves down to make room.
  const at = { x: Math.round(left), y: Math.round(sec.y + sec.h + GAP) };
  const bottom = sec.y + sec.h;
  const ownIds = new Set(taggedLive(board.elements, tag).map((e) => e.id));
  const below = board.elements.filter((e) => e.isDeleted !== true && !ownIds.has(e.id) && elementBBox(e).y >= bottom);
  if (below.length) {
    const top = Math.min(...below.map((e) => elementBBox(e).y));
    const delta = Math.ceil(at.y + size.h + SECTION_GAP - top);
    if (delta > 0) {
      const move = new Set(below.map((e) => e.id));
      board.elements = board.elements.map((e) => (move.has(e.id) ? bumpVersion({ ...e, y: (typeof e.y === 'number' ? e.y : 0) + delta }) : e));
    }
  }
  return at;
}

function pushCard(board: Whiteboard, payload: Omit<WidgetPayload, 'v' | 'kind'>, box: { x: number; y: number; w: number; h: number }): WhiteboardElement {
  const [index] = nextIndices(board.elements, 1);
  const el = makeWidgetElement('html', payload, box, index);
  board.elements.push(el);
  return el;
}

function replaceAt(board: Whiteboard, id: string, edit: (el: WhiteboardElement, dc: WidgetPayload) => WhiteboardElement): WhiteboardElement {
  const i = board.elements.findIndex((e) => e.id === id && e.isDeleted !== true);
  if (i < 0) throw new WhiteboardValidationError(`no live element '${id}'`);
  const el = board.elements[i];
  const dc = widgetPayloadOf(el);
  if (!dc) throw new WhiteboardValidationError(`'${id}' is not a card`);
  const next = bumpVersion(edit(structuredClone(el), structuredClone(dc)));
  board.elements[i] = next;
  return next;
}

const withDc = (el: WhiteboardElement, dc: WidgetPayload): WhiteboardElement => ({ ...el, customData: { ...(el.customData as Record<string, unknown>), dc } });

function check(dc: Record<string, unknown>): void {
  const p = designFieldsProblem({ kind: 'html', ...dc });
  if (p) throw new WhiteboardValidationError(p);
}

// ─── themes ─────────────────────────────────────────────────────────────────

/** A theme file (C2): `{ scheme?, extends?, default?, tokens }`. */
export function parseThemeFile(text: string, name: string): DesignTheme {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (err) { throw new WhiteboardValidationError(`the theme file is not valid JSON: ${(err as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new WhiteboardValidationError('a theme file is a JSON object { "scheme", "extends", "default", "tokens" }');
  const o = raw as Record<string, unknown>;
  const unknown = Object.keys(o).filter((k) => !['scheme', 'extends', 'default', 'tokens', 'name'].includes(k));
  if (unknown.length) throw new WhiteboardValidationError(`the theme file has unknown keys: ${unknown.join(', ')}`);
  const theme: DesignTheme = { name, tokens: (o.tokens ?? {}) as Record<string, string> };
  if (o.scheme !== undefined) theme.scheme = o.scheme as 'light' | 'dark';
  if (o.extends !== undefined) theme.extends = o.extends as string;
  if (o.default !== undefined) theme.default = o.default as boolean;
  check({ theme });
  return theme;
}

/**
 * Fill every standard-vocabulary key a theme leaves out and does not inherit, from the preset of
 * its scheme; returns the keys filled.
 */
export function fillStandardKeys(theme: DesignTheme, inherited: ReadonlySet<string>): string[] {
  const preset = presetTokens(theme.scheme ?? 'light');
  const filled: string[] = [];
  for (const k of STANDARD_TOKENS) {
    if (theme.tokens[k] !== undefined || inherited.has(k)) continue;
    theme.tokens[k] = preset[k];
    filled.push(k);
  }
  return filled;
}

/** The token keys a theme would inherit through `extends` on this board. */
export function inheritedKeys(design: BoardDesign, theme: DesignTheme): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>([theme.name]);
  let cur = theme.extends;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const t = design.themes.get(cur);
    if (!t) break;
    for (const k of Object.keys(t.theme.tokens ?? {})) out.add(k);
    cur = t.theme.extends;
  }
  return out;
}

const THEME_BOX = { w: 600, h: 1000 };

/** Upsert a theme by name (D10): the winning card is replaced in place; a new one goes to the theme section. */
export function upsertTheme(board: Whiteboard, theme: DesignTheme, css: string | undefined, lang?: 'en' | 'tr'): { id: string; created: boolean } {
  if (!THEME_NAME_RE.test(theme.name)) throw new WhiteboardValidationError(`invalid theme name '${theme.name}'`);
  check({ theme, ...(css !== undefined ? { css } : {}) });
  const existing = designOf(board).themes.get(theme.name);
  if (existing) {
    replaceAt(board, existing.id, (el, dc) => withDc(el, { ...dc, theme, ...(css !== undefined ? { css } : {}) }));
    return { id: existing.id, created: false };
  }
  ensureSection(board, 'theme', sectionTitle(board.elements, 'theme', lang));
  const pos = placeInSection(board, 'theme', THEME_BOX);
  const el = pushCard(board, { html: '', theme, ...(css !== undefined ? { css } : {}), tag: 'theme', title: theme.name }, { ...pos, ...THEME_BOX });
  return { id: el.id, created: true };
}

/**
 * Set or remove tokens on one theme (the default when `name` is absent). `null` removes the key so
 * it inherits again; a removed key on a theme with no `extends` leaves it undefined (reported).
 */
export function setTokens(board: Whiteboard, name: string | undefined, pairs: readonly [string, string | null][]): { id: string; theme: string; missingBase: string[] } {
  const design = designOf(board);
  const target = name ?? design.defaultTheme;
  if (!target) throw new WhiteboardValidationError('this board has no theme yet: run `dreamcontext whiteboard design init <board>` or `design theme`');
  const entry = design.themes.get(target);
  if (!entry) throw new WhiteboardValidationError(`no theme named '${target}' on this board (themes: ${[...design.themes.keys()].join(', ') || 'none'})`);
  for (const [k, v] of pairs) {
    if (!TOKEN_NAME_RE.test(k)) throw new WhiteboardValidationError(`invalid token name '${k}' (a-z, 0-9, -, starting with a letter)`);
    if (v !== null) {
      const p = tokenValueProblem(v);
      if (p) throw new WhiteboardValidationError(`token ${k}: ${p}`);
    }
  }
  const missingBase: string[] = [];
  replaceAt(board, entry.id, (el, dc) => {
    const theme = { ...(dc.theme as DesignTheme), tokens: { ...(dc.theme as DesignTheme).tokens } };
    for (const [k, v] of pairs) {
      if (v === null) {
        delete theme.tokens[k];
        if (!theme.extends) missingBase.push(k);
      } else theme.tokens[k] = v;
    }
    check({ theme });
    return withDc(el, { ...dc, theme });
  });
  return { id: entry.id, theme: target, missingBase };
}

// ─── masters ────────────────────────────────────────────────────────────────

const hasFooter = (m: DesignMaster | undefined): boolean => !!m?.ux && (m.level === 'atom' || m.level === 'component' || !m.level);

/** Upsert a master by name (D10): same id, position and width; the height follows a UX footer added or dropped. */
export function upsertMaster(
  board: Whiteboard,
  master: DesignMaster,
  html: string,
  opts: { title?: string; tag?: string; lang?: 'en' | 'tr' } = {},
): { id: string; created: boolean; oldBox: BBox | null; box: BBox } {
  if (!MASTER_NAME_RE.test(master.name)) throw new WhiteboardValidationError(`invalid master name '${master.name}' (a-z, 0-9, -, at most 64)`);
  const clean: DesignMaster = { ...master, ...(master.ux !== undefined ? { ux: cleanUx(master.ux) } : {}) };
  if (clean.ux === '') delete clean.ux;
  check({ master: clean, html });
  const existing = designOf(board).masters.get(master.name);
  if (existing) {
    const oldEl = board.elements.find((e) => e.id === existing.id)!;
    const oldBox = elementBBox(oldEl);
    const delta = (hasFooter(clean) ? DESIGN_FOOT_H : 0) - (hasFooter(existing.master) ? DESIGN_FOOT_H : 0);
    const next = replaceAt(board, existing.id, (el, dc) => {
      const out: WidgetPayload = { ...dc, master: clean, html };
      if (opts.title !== undefined) out.title = opts.title;
      if (opts.tag !== undefined) out.tag = opts.tag;
      const h = typeof el.height === 'number' ? el.height : 0;
      return { ...withDc(el, out), height: Math.max(40, h + delta) };
    });
    return { id: existing.id, created: false, oldBox, box: elementBBox(next) };
  }
  const tag = opts.tag ?? sectionForLevel(clean.level);
  ensureSection(board, tag, sectionTitle(board.elements, tag, opts.lang));
  const size = instanceBox(clean);
  const pos = placeInSection(board, tag, size);
  const el = pushCard(board, { html, master: clean, tag, title: opts.title ?? master.name }, { ...pos, ...size });
  return { id: el.id, created: true, oldBox: null, box: elementBBox(el) };
}

// ─── instances ──────────────────────────────────────────────────────────────

export interface UseRequest {
  master: string;
  variant?: string;
  /** One instance row per theme; `[undefined]` = the default theme. */
  themes: (string | undefined)[];
  /** One column per entry: the states that instance is frozen in (`[]` = live). */
  states: string[][];
  props?: Record<string, string>;
  /** Element size override (the body; the header is added). */
  size?: { w: number; h: number };
  tag?: string;
  at?: { x: number; y: number };
  replace?: string;
  lang?: 'en' | 'tr';
}

/** Place instance(s) of a master: a grid of a row per theme and a column per state. */
export function placeUses(board: Whiteboard, req: UseRequest): { ids: string[]; replaced: boolean } {
  const design = designOf(board);
  const entry = design.masters.get(req.master);
  if (!entry) throw new WhiteboardValidationError(`no master named '${req.master}' on this board (design list shows the masters)`);
  const declared = new Set(['default', ...(entry.master.states ?? [])]);
  for (const col of req.states) {
    for (const s of col) {
      if (!(DESIGN_STATES as readonly string[]).includes(s)) throw new WhiteboardValidationError(`unknown state '${s}' (one of ${DESIGN_STATES.join(', ')})`);
      if (!declared.has(s)) throw new WhiteboardValidationError(`master '${req.master}' does not declare state '${s}' (it declares: ${[...declared].join(', ')})`);
    }
  }
  for (const t of req.themes) if (t !== undefined && !design.themes.has(t)) throw new WhiteboardValidationError(`no theme named '${t}' on this board (themes: ${[...design.themes.keys()].join(', ') || 'none'})`);
  if (req.variant !== undefined && !entry.master.variants?.[req.variant]) {
    throw new WhiteboardValidationError(`master '${req.master}' has no variant '${req.variant}' (variants: ${Object.keys(entry.master.variants ?? {}).join(', ') || 'none'})`);
  }
  const useOf = (theme: string | undefined, state: string[]): DesignUse => ({
    master: req.master,
    ...(req.variant ? { variant: req.variant } : {}),
    ...(theme ? { theme } : {}),
    ...(state.length ? { state } : {}),
    ...(req.props && Object.keys(req.props).length ? { props: req.props } : {}),
  });
  if (req.replace !== undefined) {
    if (req.themes.length > 1 || req.states.length > 1) throw new WhiteboardValidationError('--replace swaps ONE instance: give one theme and at most one state list');
    const el = board.elements.find((e) => e.id === req.replace && e.isDeleted !== true);
    if (!el) throw new WhiteboardValidationError(`no live element '${req.replace}' on this board`);
    if (designRoleOf(el) !== 'use') throw new WhiteboardValidationError(`'${req.replace}' is not an instance; --replace swaps instances only`);
    const use = useOf(req.themes[0], req.states[0] ?? []);
    check({ use });
    replaceAt(board, req.replace, (e, dc) => {
      const next: WidgetPayload = { ...dc, use };
      delete next.html;
      return withDc(e, next);
    });
    return { ids: [req.replace], replaced: true };
  }
  const box = req.size ? { w: req.size.w, h: req.size.h + DESIGN_HEAD_H } : instanceBox(entry.master);
  const cols = Math.max(1, req.states.length);
  const rows = Math.max(1, req.themes.length);
  const block = { w: cols * box.w + (cols - 1) * GAP, h: rows * box.h + (rows - 1) * GAP };
  const tag = req.tag ?? sectionForLevel(entry.master.level);
  ensureSection(board, tag, sectionTitle(board.elements, tag, req.lang));
  const origin = req.at ?? placeInSection(board, tag, block);
  const ids: string[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const use = useOf(req.themes[r], req.states[c] ?? []);
      check({ use });
      const el = pushCard(board, { use, tag }, { x: origin.x + c * (box.w + GAP), y: origin.y + r * (box.h + GAP), w: box.w, h: box.h });
      ids.push(el.id);
    }
  }
  return { ids, replaced: false };
}

// ─── init ───────────────────────────────────────────────────────────────────

export interface InitOptions {
  preset: 'starter' | 'none';
  lang: 'en' | 'tr';
  light?: DesignTheme;
  dark?: DesignTheme;
}

export interface InitResult {
  marked: boolean;
  created: string[];
  filled: Record<string, string[]>;
}

/**
 * `design init` (C8, C11): the mark, the five sections, the themes, the "how this board works"
 * note and (starter) every preset frame and atom. Idempotent: a re-run only fills what is missing,
 * never overwrites a master or a theme; nothing missing = the board's bytes do not change.
 */
export function initDesign(board: Whiteboard, opts: InitOptions): InitResult {
  const created: string[] = [];
  const filled: Record<string, string[]> = {};
  const marked = markDesign(board);
  // No titles up front: each section opens (under all content) when its first card is placed,
  // so a section's cards sit under its own title instead of colliding with the next one.

  let design = designOf(board);
  const themes: DesignTheme[] = [];
  if (opts.light || opts.dark) {
    if (opts.light) themes.push({ ...opts.light, scheme: opts.light.scheme ?? 'light', ...(opts.light.default === undefined ? { default: true } : {}) });
    if (opts.dark) {
      const base = opts.light?.name ?? design.defaultTheme ?? undefined;
      themes.push({ ...opts.dark, scheme: opts.dark.scheme ?? 'dark', ...(opts.dark.extends === undefined && base ? { extends: base } : {}) });
    }
  } else if (design.themes.size === 0) {
    themes.push(presetTheme('light'), presetTheme('dark'));
  }
  for (const t of themes) {
    if (design.themes.has(t.name)) continue;
    const theme = { ...t, tokens: { ...t.tokens } };
    const fromBoard = inheritedKeys(design, theme);
    // A dark file extending the light file given in the same call inherits what that file holds.
    const sibling = themes.find((o) => o.name === theme.extends);
    if (sibling) for (const k of [...Object.keys(sibling.tokens), ...STANDARD_TOKENS]) fromBoard.add(k);
    const f = fillStandardKeys(theme, fromBoard);
    if (f.length) filled[theme.name] = f;
    const isDefault = theme.default === true || (!design.defaultTheme && themes[0] === t);
    const { id } = upsertTheme(board, theme, isDefault && !design.css ? PRESET_SHARED_CSS : undefined, opts.lang);
    created.push(id);
    design = designOf(board);
  }

  const note = howItWorksNote(opts.lang);
  const hasNote = liveElements(board.elements).some((e) => {
    const dc = widgetPayloadOf(e);
    return dc?.kind === 'note' && dc.tag === 'theme' && dc.title === note.title;
  });
  if (!hasNote) {
    const size = { w: 560, h: 300 };
    const pos = placeInSection(board, 'theme', size);
    const [index] = nextIndices(board.elements, 1);
    const el = makeWidgetElement('note', { title: note.title, markdown: note.markdown, tag: 'theme' }, { ...pos, ...size }, index);
    board.elements.push(el);
    created.push(el.id);
  }

  if (opts.preset === 'starter') {
    const place = (list: readonly PresetMaster[]) => {
      for (const p of list) {
        if (designOf(board).masters.has(p.master.name)) continue;
        created.push(upsertMaster(board, p.master, p.html, { lang: opts.lang }).id);
      }
    };
    place(PRESET_FRAMES);
    place(PRESET_ATOMS);
  }
  return { marked, created, filled };
}

// ─── what a change reaches (C5 → sections) ─────────────────────────────────

/** The sections holding any card a change reaches (the `--shot` plan, D11). */
export function affectedSections(board: Whiteboard, change: DesignChange | { ids: string[] }): { ids: string[]; sections: BoardSection[] } {
  const design = designOf(board);
  const ids = 'ids' in change ? change.ids : affectedBy(design, change);
  const live = liveElements(board.elements);
  const sections = boardSections(live);
  const out: BoardSection[] = [];
  for (const id of ids) {
    const s = sectionOf(sections, id);
    if (s && !out.includes(s)) out.push(s);
  }
  return { ids, sections: out };
}

/** How many instances render a master (directly or through nesting), and in which sections. */
export function masterUsage(design: BoardDesign, board: Whiteboard): Map<string, { uses: number; sections: string[] }> {
  const live = liveElements(board.elements);
  const sections = boardSections(live);
  const out = new Map<string, { uses: number; sections: string[] }>();
  for (const name of design.masters.keys()) {
    const ids = affectedBy(design, { master: name }).filter((id) => design.uses.some((u) => u.id === id));
    const secs = [...new Set(ids.map((id) => sectionOf(sections, id)?.title ?? '?'))];
    out.set(name, { uses: ids.length, sections: secs });
  }
  return out;
}

// ─── tall screens (owner, 2026-12-06) ───────────────────────────────────────
//
// "bu mobil veya bilgisayar çerçeveleri eğer dikey kaydırma alanı varsa mutlaka uzun olmalı ki
// tekseferde görebiliyim": a screen or frame card whose content scrolls is ONE tall frame, its
// device width and as tall as its content; one that fits keeps its device height. The CLI
// measures the content in a browser (board-shots `measureDesignPages`) and stores it on the
// card as `dc.fit`, keyed by the page it measured, so a stale card is known without a browser.

/** A screen or frame card to measure: its document, device size, and the page key. */
export interface FitTarget {
  id: string;
  label: string;
  html: string;
  /** Device size (the master's `size`). */
  width: number;
  height: number;
  /** The layout height the card is drawn at now. */
  current: number;
  /** Names the page measured: a stored `fit.key` equal to it is current. */
  key: string;
  /** The key of the card's stored measurement, if any. */
  storedKey: string | null;
}

/** The key of a page measured at a device size (sha1 prefix of both). */
export function fitKey(html: string, size: readonly [number, number]): string {
  return createHash('sha1').update(`${size[0]}x${size[1]}\u0000${html}`).digest('hex').slice(0, 16);
}

/** Every live master or instance card of a screen/frame master with a size (`ids`: only these). */
export function fitTargets(board: Whiteboard, ids?: readonly string[] | null): FitTarget[] {
  const design = designOf(board);
  const only = ids ? new Set(ids) : null;
  const out: FitTarget[] = [];
  for (const el of liveElements(board.elements)) {
    if (only && !only.has(el.id)) continue;
    const role = designRoleOf(el);
    if (role !== 'master' && role !== 'use') continue;
    const dc = widgetPayloadOf(el) as unknown as Record<string, unknown>;
    const name = role === 'master' ? (dc.master as DesignMaster).name : (dc.use as DesignUse).master;
    const def = design.masters.get(name)?.master;
    if (!growsToContent(def)) continue;
    const page = designPageOf(design, el, PRESET_FALLBACK);
    if (!page || page.notice) continue;
    const html = designDocument(page);
    const f = dc.fit as { key?: unknown } | undefined;
    out.push({
      id: el.id, label: page.label, html, width: def.size[0], height: def.size[1],
      current: page.size?.[1] ?? def.size[1], key: fitKey(html, def.size),
      storedKey: f && typeof f.key === 'string' ? f.key : null,
    });
  }
  return out;
}

/** A fit applied to one card. */
export interface FitChange {
  id: string;
  label: string;
  /** Layout heights before and after (device height when it fits). */
  from: number;
  to: number;
  device: number;
  /** Elements moved down in the card's column to make room. */
  moved: string[];
}

const xOverlap = (a: BBox, b: BBox) => a.x < b.x + b.w && b.x < a.x + a.w;

/**
 * Set a card's height; when it GROWS, only its own column below it moves down (owner,
 * 2026-12-06: a full-width shift scatters side-by-side sections). The column: every element
 * starting at or below the card's old bottom whose horizontal span overlaps the card, closed
 * over what overlaps a moving element below that element's top (a wide card below pulls its
 * own column along). The column moves only when the grown card would come within {@link GAP}
 * of its nearest item, by exactly that much, so its spacing is kept; shrinking moves nothing.
 * Returns the ids moved.
 */
export function resizeInColumn(board: Whiteboard, id: string, height: number): string[] {
  const i = board.elements.findIndex((e) => e.id === id && e.isDeleted !== true);
  if (i < 0) throw new WhiteboardValidationError(`no live element '${id}'`);
  const el = board.elements[i];
  const old = elementBBox(el);
  const h = Math.max(1, Math.round(height));
  if (h === old.h) return [];
  board.elements[i] = bumpVersion({ ...el, height: h });
  if (h < old.h) return [];
  const oldBottom = old.y + old.h;
  const below = liveElements(board.elements).filter((e) => e.id !== id && elementBBox(e).y >= oldBottom - 1);
  const direct = below.filter((e) => xOverlap(elementBBox(e), old));
  if (!direct.length) return [];
  const delta = Math.ceil(old.y + h + GAP - Math.min(...direct.map((e) => elementBBox(e).y)));
  if (delta <= 0) return [];
  const moving = new Map(direct.map((e) => [e.id, elementBBox(e)]));
  for (let grew = true; grew;) {
    grew = false;
    for (const e of below) {
      if (moving.has(e.id)) continue;
      const b = elementBBox(e);
      if ([...moving.values()].some((m) => xOverlap(b, m) && b.y >= m.y)) { moving.set(e.id, b); grew = true; }
    }
  }
  board.elements = board.elements.map((e) => (moving.has(e.id) ? bumpVersion({ ...e, y: (typeof e.y === 'number' ? e.y : 0) + delta }) : e));
  return [...moving.keys()];
}

/**
 * Apply measured content heights (under the board lock): each card whose page still has the
 * measured key stores `fit` and is drawn at `max(device, measured)` tall, its element height
 * following at the card's own scale; a card whose page changed since it was measured is left
 * for the next measurement.
 */
export function applyFits(board: Whiteboard, measured: readonly { id: string; key: string; height: number }[]): FitChange[] {
  const now = new Map(fitTargets(board, measured.map((m) => m.id)).map((t) => [t.id, t]));
  const out: FitChange[] = [];
  for (const m of measured) {
    const t = now.get(m.id);
    if (!t || t.key !== m.key) continue;
    const to = Math.min(FIT_MAX, Math.max(t.height, Math.ceil(m.height)));
    const el = board.elements.find((e) => e.id === m.id && e.isDeleted !== true)!;
    const dc = widgetPayloadOf(el)!;
    const prevFit = (dc as { fit?: { h?: unknown; key?: unknown } }).fit;
    if (prevFit?.h === to && prevFit?.key === m.key) continue;
    replaceAt(board, m.id, (e, d) => withDc(e, { ...d, fit: { h: to, key: m.key } }));
    let moved: string[] = [];
    if (to !== t.current) {
      const cur = board.elements.find((e) => e.id === m.id)!;
      const body = designBodyBox({ width: Number(cur.width) || t.width, height: Number(cur.height) || 0 }, false);
      const scale = body.w / t.width;
      moved = resizeInColumn(board, m.id, DESIGN_HEAD_H + Math.round(to * scale));
    }
    out.push({ id: m.id, label: t.label, from: t.current, to, device: t.height, moved });
  }
  return out;
}
