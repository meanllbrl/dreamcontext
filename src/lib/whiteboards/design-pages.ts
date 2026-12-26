/**
 * The Design (Studio) tab's drawn pages: one screen card as its page, a system master's specimen
 * (every variant in every state, one page per theme) and the system's themes as rows of tokens.
 * Everything is drawn by the board renderer (`designPageOf`, `expandUse`), never a second one.
 */
import {
  designPageOf, designResetCss, escapeHtml, expandUse, masterEntryOf, normalizeLevel, resolveTheme,
  themeCss, useKey, type BoardDesign, type DesignElementLike, type DesignMaster, type DesignTheme,
} from './design.js';
import { designWithLibraries } from './design-libraries.js';
import { systemBoard } from './design-roles.js';
import { inlineBoardPictures } from './design-pictures.js';
import { screenVersion } from './design-versions.js';
import { readWhiteboard } from './store.js';

export interface PagePayload {
  css: string[];
  body: string;
  scheme: 'light' | 'dark';
  notice?: string;
  /** The design size the page is laid out at (null: its own size). */
  size: [number, number] | null;
  level: string;
  themeName: string | null;
  /** The card draws a UX footer (pins map through it, C8). */
  hasUx: boolean;
}

function boardDesign(root: string, slug: string): { design: BoardDesign; elements: readonly DesignElementLike[]; own: Set<string> } {
  const { board } = readWhiteboard(root, slug);
  const own = new Set(board.elements.filter((el) => el.isDeleted !== true).map((el) => el.id));
  return { design: designWithLibraries(root, board, slug), elements: board.elements as unknown as DesignElementLike[], own };
}

/** The design with one of the board's own masters as `v` kept it; everything else (tokens, shared parts) is today's. */
export function designWithMaster(design: BoardDesign, name: string, v: { master: DesignMaster; html: string }): BoardDesign {
  const cur = design.masters.get(name);
  if (!cur) return design;
  return { ...design, masters: new Map(design.masters).set(name, { ...cur, master: v.master, html: v.html }) };
}

/**
 * One design card of a board as its page, or null when the board has no such card. `version`:
 * drawn from that kept version of its screen, with today's design system.
 */
export function designCardPage(root: string, slug: string, cardId: string, version?: number): PagePayload | null {
  const read = boardDesign(root, slug);
  let design = read.design;
  const el = read.elements.find((e) => e.id === cardId && (e as { isDeleted?: boolean }).isDeleted !== true);
  if (!el) return null;
  if (version !== undefined) {
    const use = design.uses.find((u) => u.id === cardId)?.use;
    if (!use || use.lib) return null;
    design = designWithMaster(design, use.master, screenVersion(root, slug, use.master, version));
  }
  const p = designPageOf(design, el);
  if (!p) return null;
  // C2 studio-yapi: a picture screen's bytes, filled after expansion (the flow board holds them).
  return { css: p.css, body: inlineBoardPictures(root, slug, p.body, p.scheme), scheme: p.scheme, ...(p.notice ? { notice: p.notice } : {}), size: p.size ?? null, level: p.level, themeName: p.themeName, hasUx: !!p.ux };
}

const SPECIMEN_CSS = `
.dc-spec{display:grid;gap:14px 18px;align-items:center;padding:16px;font:500 11px/1.3 system-ui,-apple-system,sans-serif}
.dc-spec-h{color:var(--text-muted,var(--muted,#8a8a96));text-align:center}
.dc-spec-r{color:var(--text-muted,var(--muted,#8a8a96));white-space:nowrap}
.dc-spec-c{display:flex;justify-content:center;min-width:0}`;

export interface Specimen {
  master: string;
  level: string;
  variants: string[];
  states: string[];
  props: Record<string, string>;
  ux: string | null;
  /** The master's card on the system board (part comments ride on it, C3 takvim); null when borrowed. */
  cardId: string | null;
  /** The theme tokens its own CSS and markup read (`var(--x)`), sorted. */
  tokens: string[];
  page: PagePayload;
}

/**
 * A system master drawn in every variant (rows) and state (columns) in one theme: one page, so the
 * component page shows a whole theme as one frame. Null when the system lacks the master.
 */
export function designSpecimen(root: string, master: string, theme?: string | null): Specimen | null {
  const sys = systemBoard(root);
  if (!sys) return null;
  const { design, own } = boardDesign(root, sys);
  const entry = masterEntryOf(design, useKey(design, { master }));
  if (!entry) return null;
  const m = entry.master;
  const variants = ['', ...Object.keys(m.variants ?? {})];
  const states = ['default', ...(m.states ?? []).filter((s) => s !== 'default')];
  const r = resolveTheme(design, theme ?? undefined);
  const styles = new Set<string>();
  const libCss = new Set<string>();
  const cells: string[] = [`<div></div>`, ...states.map((s) => `<div class="dc-spec-h">${escapeHtml(s)}</div>`)];
  for (const v of variants) {
    cells.push(`<div class="dc-spec-r">${escapeHtml(v || 'default')}</div>`);
    for (const s of states) {
      const x = expandUse(design, { master, ...(v ? { variant: v } : {}), ...(s !== 'default' ? { state: [s] } : {}), ...(r.name ? { theme: r.name } : {}) });
      if (x.styles) styles.add(x.styles);
      for (const c of x.libraryCss) libCss.add(c);
      cells.push(`<div class="dc-spec-c">${x.aborted ? '' : x.body}</div>`);
    }
  }
  const level = normalizeLevel(m.level);
  // C5 takvim: the specimen is a grid whose frame is measured to its content, so its body is
  // sized to it whatever the master's level (a sized part keeps its own size inside its cell).
  const css = [themeCss(r.tokens), designResetCss('component', false, true), ...[...libCss].filter((c) => c !== design.css), design.css ?? '', [...styles].join('\n'), SPECIMEN_CSS].filter(Boolean);
  const body = `<div class="dc-spec" style="grid-template-columns:auto repeat(${states.length},minmax(0,1fr))">${cells.join('')}</div>`;
  return {
    master, level, variants: variants.map((v) => v || 'default'), states, props: { ...(m.props ?? {}) }, ux: m.ux ?? null,
    cardId: own.has(entry.id) ? entry.id : null,
    tokens: [...new Set([...`${[...styles].join('\n')}\n${cells.join('')}`.matchAll(/var\(--([a-z][a-z0-9-]{0,47})/g)].map((x) => x[1]))].sort(),
    page: { css, body, scheme: r.scheme, size: null, level, themeName: r.name, hasUx: false },
  };
}

export interface ThemeRow { key: string; group: string; values: Record<string, { value: string; inherited: boolean }> }
export interface ThemesView {
  themes: { name: string; scheme: 'light' | 'dark'; extends: string | null }[];
  rows: ThemeRow[];
  /** Each theme's card on the system board (theme comments ride on it, C3 takvim); a borrowed theme has none. */
  cards: Record<string, string>;
  defaultTheme: string | null;
}

/** Where a token sits on the theme page: its name's first part (`text-muted` → text). */
export function tokenGroup(key: string): string {
  const head = key.split('-')[0];
  if (/^(bg|surface|panel|card)$/.test(head)) return 'Surfaces';
  if (/^(text|fg|muted|ink)$/.test(head)) return 'Text';
  if (/^(radius|r)$/.test(head)) return 'Radius';
  if (/^(space|gap|pad|s)$/.test(head)) return 'Spacing';
  if (/^(font|fs|lh|weight)$/.test(head)) return 'Type';
  if (/^(dur|ease|motion)$/.test(head)) return 'Motion';
  if (/^(shadow|elev)$/.test(head)) return 'Shadow';
  return 'Colour';
}

/** The system's themes side by side: every token with its value per theme, inherited ones marked. */
export function designThemes(root: string): ThemesView | null {
  const sys = systemBoard(root);
  if (!sys) return null;
  const { design, own: ownIds } = boardDesign(root, sys);
  const names = [design.defaultTheme, ...[...design.themes.keys()].filter((n) => n !== design.defaultTheme)].filter((n): n is string => !!n);
  const themes = names.map((n) => {
    const t = design.themes.get(n)!.theme as DesignTheme;
    return { name: n, scheme: resolveTheme(design, n).scheme, extends: t.extends ?? null };
  });
  const keys = new Set<string>();
  const resolved = new Map(names.map((n) => [n, resolveTheme(design, n).tokens]));
  for (const tk of resolved.values()) for (const k of Object.keys(tk)) keys.add(k);
  const rows: ThemeRow[] = [...keys].sort().map((key) => {
    const values: ThemeRow['values'] = {};
    for (const n of names) {
      const own = (design.themes.get(n)!.theme as DesignTheme).tokens ?? {};
      const v = resolved.get(n)![key];
      if (v !== undefined) values[n] = { value: v, inherited: !Object.prototype.hasOwnProperty.call(own, key) };
    }
    return { key, group: tokenGroup(key), values };
  });
  const cards: Record<string, string> = {};
  for (const n of names) { const id = design.themes.get(n)!.id; if (ownIds.has(id)) cards[n] = id; }
  return { themes, rows, cards, defaultTheme: design.defaultTheme ?? null };
}
