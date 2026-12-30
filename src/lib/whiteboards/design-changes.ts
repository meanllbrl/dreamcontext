/**
 * What an agent's design card shows (plan tasarimi-dogru-ac C2): the screens of a flow that are
 * new or changed since the owner last looked, each with the kept version he saw before. "Changed"
 * compares what is DRAWN, both sides with today's design system, never an element's `updated`
 * stamp: moving a card or editing a token marks nothing.
 *
 * What he has seen is one record per flow, `whiteboards/.locks/design-seen/<flow>.json`:
 * machine-local (`.locks` is out of git), written by the server when a screen has been in front of
 * him, on the Mac or on the phone. A missing or broken record reads as "no record".
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandUse, masterEntryOf, useKey, type BoardDesign, type DesignUse } from './design.js';
import { designWithLibraries } from './design-libraries.js';
import { lookOf, readMarkup } from './design-look.js';
import { designWithMaster } from './design-pages.js';
import { MAX_DESIGN_SCREENS, readDesignShown, type DesignShown, type DesignSize } from './design-shown.js';
import { designStateInSlices, type StateFlow, type StateScreen } from './design-state.js';
import { screenHistory, type ScreenVersion } from './design-versions.js';
import { readWhiteboard, whiteboardsDir } from './store.js';

export type ChangeSource = 'named' | 'unseen' | 'last' | 'recent';
export interface DesignChanges { screens: DesignShown[]; source: ChangeSource }

/** With no record yet, "recent" is this long before the flow's newest kept version or new screen. */
export const RECENT_MS = 12 * 60 * 60 * 1000;

interface SeenRecord {
  /** Per screen and layout size: the highest kept version when he looked (0 = none). */
  seen?: Record<string, Partial<Record<DesignSize, number>>>;
  /** The set he was shown last. */
  last?: { at: string; screens: DesignShown[] };
}

// ─── the record ──────────────────────────────────────────────────────────────

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const SIZES: readonly DesignSize[] = ['phone', 'tablet', 'desktop'];
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function recordDirs(root: string): [string, string] {
  const locks = join(whiteboardsDir(root), '.locks');
  return [locks, join(locks, 'design-seen')];
}

function readRecord(root: string, flow: string): SeenRecord {
  if (!SLUG_RE.test(flow)) return {};
  try {
    const file = join(recordDirs(root)[1], `${flow}.json`);
    if (!lstatSync(file).isFile()) return {};
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    if (!isRecord(raw)) return {};
    const out: SeenRecord = {};
    if (isRecord(raw.seen)) {
      const seen = new Map<string, Partial<Record<DesignSize, number>>>();
      for (const [key, sizes] of Object.entries(raw.seen)) {
        if (!isRecord(sizes)) continue;
        const row: Partial<Record<DesignSize, number>> = {};
        for (const s of SIZES) if (typeof sizes[s] === 'number' && Number.isFinite(sizes[s])) row[s] = sizes[s] as number;
        seen.set(key, row);
      }
      out.seen = Object.fromEntries(seen);
    }
    const last = readDesignShown(raw.last);
    if (last) out.last = { at: String((raw.last as { at?: unknown }).at ?? ''), screens: last.screens };
    return out;
  } catch {
    return {};
  }
}

/** Written whole (tmp + rename), never through a link; a failure only forgets what he saw. */
function writeRecord(root: string, flow: string, rec: SeenRecord): void {
  if (!SLUG_RE.test(flow)) return;
  try {
    const dirs = recordDirs(root);
    for (const dir of dirs) {
      try { lstatSync(dir); } catch { mkdirSync(dir); }
      if (!lstatSync(dir).isDirectory()) return;
    }
    const file = join(dirs[1], `${flow}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec));
    renameSync(tmp, file);
  } catch { /* the next open compares from an older look */ }
}

// ─── the flow's screens and what each was drawn from ─────────────────────────

interface Layout { size: DesignSize; use: DesignUse; versions: ScreenVersion[]; created: number }
interface Row { key: string; layouts: Layout[] }

function sizeOfWidth(w: number | null | undefined): DesignSize {
  if (!w || w <= 600) return 'phone';
  return w <= 1024 ? 'tablet' : 'desktop';
}

/** A flow's screens in play order. */
export const flowScreensOf = (f: StateFlow): StateScreen[] => f.groups.flatMap((g) => g.screens);

/**
 * The screen a name means: its own key, or a device layout's key (a desktop master folded into its
 * screen), which is that screen at that size. Null: the flow has no such screen.
 */
export function resolveScreen(f: StateFlow, name: string): { key: string; size?: DesignSize } | null {
  const screens = flowScreensOf(f);
  if (screens.some((s) => s.key === name)) return { key: name };
  for (const s of screens) {
    for (const size of ['tablet', 'desktop'] as const) if (s.devices?.[size]?.key === name) return { key: s.key, size };
  }
  return null;
}

function rowsOf(root: string, f: StateFlow, design: BoardDesign): Row[] {
  const uses = new Map(design.uses.map((u) => [u.id, u.use]));
  const histories = new Map<string, { versions: ScreenVersion[]; created: number }>();
  const history = (master: string) => {
    let h = histories.get(master);
    if (!h) {
      try {
        const x = screenHistory(root, f.slug, master);
        h = { versions: x.versions, created: (x.created && Date.parse(x.created)) || 0 };
      } catch { h = { versions: [], created: 0 }; /* an unreadable file marks nothing */ }
      histories.set(master, h);
    }
    return h;
  };
  return flowScreensOf(f).map((s) => {
    const layouts: Layout[] = [];
    const add = (size: DesignSize, master: string, cardIds: readonly string[]) => {
      const use = uses.get(cardIds[0]);
      if (use) layouts.push({ size, use, ...history(master) });
    };
    // The screen's own size first: of two changed layouts, the own one is shown.
    add(sizeOfWidth(s.size?.[0]), s.master, s.cardIds);
    for (const size of ['tablet', 'desktop'] as const) { const d = s.devices?.[size]; if (d) add(size, d.master, d.cardIds); }
    return { key: s.key, layouts };
  });
}

const highest = (l: Layout): number => l.versions.reduce((m, v) => Math.max(m, v.n), 0);

/** Whether a screen is drawn the same by two designs: what this variant shows, never the master's
 *  source (one master holds a flow's other variants too, hidden by CSS). */
function sameLook(a: BoardDesign, b: BoardDesign, use: DesignUse): boolean {
  const [x, y] = [a, b].map((d) => {
    const page = expandUse(d, use);
    return { size: JSON.stringify(masterEntryOf(d, useKey(d, use))?.master.size ?? null), css: [d.css, ...page.libraryCss, page.styles].join('\n'), body: page.body };
  });
  if (x.size !== y.size) return false;
  if (x.css === y.css && x.body === y.body) return true;
  return lookOf(readMarkup(x.body), x.css).page() === lookOf(readMarkup(y.body), y.css).page();
}

/** One layout against one of its kept versions. */
function against(design: BoardDesign, l: Layout, v: ScreenVersion): 'new' | 'changed' | null {
  const variant = l.use.variant;
  const has = (m: { variants?: Record<string, unknown> }) => !variant || Object.prototype.hasOwnProperty.call(m.variants ?? {}, variant);
  const now = masterEntryOf(design, useKey(design, l.use))?.master;
  if (now && has(now) && !has(v.master)) return 'new';
  return sameLook(design, designWithMaster(design, l.use.master, v), l.use) ? null : 'changed';
}

type Marked = Omit<DesignShown, 'key'>;
const PLAIN: Marked = { mark: null, from: null };
const shown = (key: string, m: Marked, size?: DesignSize): DesignShown => {
  const at = size ?? m.size;
  return { key, mark: m.mark, from: m.from, ...(at ? { size: at } : {}) };
};

function firstMark(row: Row, size: DesignSize | undefined, mark: (l: Layout) => Marked | null): Marked | null {
  for (const l of row.layouts) {
    if (size && l.size !== size) continue;
    const m = mark(l);
    // The size rides along only when it is not the one the viewer opens at by itself.
    if (m) return { ...m, ...(l !== row.layouts[0] ? { size: l.size } : {}) };
  }
  return null;
}

const fromVersion = (design: BoardDesign, l: Layout, v: ScreenVersion | undefined): Marked | null => {
  const m = v ? against(design, l, v) : null;
  return m ? { mark: m, from: m === 'changed' ? v!.n : null } : null;
};

/** A layout drawn for a screen he already knows: that screen changed, there is no earlier look to show. */
const NEW_LAYOUT: Marked = { mark: 'changed', from: null };

/** With a record: what changed since he looked. A screen in it is never New again. */
function sinceSeen(design: BoardDesign, seen: NonNullable<SeenRecord['seen']>, row: Row, size?: DesignSize): Marked | null {
  const had = Object.prototype.hasOwnProperty.call(seen, row.key) ? seen[row.key] : null;
  if (!had) return { mark: 'new', from: null };
  return firstMark(row, size, (l) => {
    const n = had[l.size];
    const m = n === undefined ? NEW_LAYOUT : fromVersion(design, l, l.versions.find((x) => x.n > n));
    return m?.mark === 'new' ? NEW_LAYOUT : m;
  });
}

/** With none: the 12 hours before the flow's newest write. Null: it has no history at all. */
function windowOf(rows: readonly Row[]): number | null {
  let newest = 0;
  for (const r of rows) for (const l of r.layouts) for (const at of [l.created, ...l.versions.map((v) => Date.parse(v.at) || 0)]) newest = Math.max(newest, at);
  return newest ? newest - RECENT_MS : null;
}

function layoutSinceWindow(design: BoardDesign, start: number, l: Layout): Marked | null {
  return l.created >= start ? { mark: 'new', from: null } : fromVersion(design, l, l.versions.find((x) => (Date.parse(x.at) || 0) >= start));
}

/** New is the whole screen: a new layout of a screen that was there is a change of it. */
function sinceWindow(design: BoardDesign, start: number, row: Row, size?: DesignSize): Marked | null {
  const whole = !!row.layouts[0] && layoutSinceWindow(design, start, row.layouts[0])?.mark === 'new';
  return firstMark(row, size, (l) => {
    const m = layoutSinceWindow(design, start, l);
    return m?.mark === 'new' && !whole ? NEW_LAYOUT : m;
  });
}

type Stamped = readonly { id: string; updated?: unknown }[];
interface FlowRead { flow: StateFlow; rows: Row[]; design: BoardDesign; elements: Stamped }

/** A flow with no history at all: the screens whose master was written last, unmarked. */
function lastStamped({ rows, design, elements }: FlowRead): Row[] {
  const at = new Map(elements.map((e) => [e.id, typeof e.updated === 'number' ? e.updated : 0]));
  const stamp = (r: Row) => Math.max(0, ...r.layouts.map((l) => at.get(design.masters.get(l.use.master)?.id ?? '') ?? 0));
  const newest = Math.max(0, ...rows.map(stamp));
  return rows.filter((r) => stamp(r) >= newest - RECENT_MS);
}

/** The flow's summary, or null when `slug` is not a flow of this project. */
export async function flowOfBoard(root: string, slug: string): Promise<StateFlow | null> {
  return (await designStateInSlices(root)).flows.find((f) => f.slug === slug) ?? null;
}

async function readFlow(root: string, slug: string): Promise<FlowRead | null> {
  const flow = await flowOfBoard(root, slug);
  if (!flow) return null;
  const { board } = readWhiteboard(root, slug);
  const design = designWithLibraries(root, board, slug);
  return { flow, rows: rowsOf(root, flow, design), design, elements: board.elements as unknown as Stamped };
}

function recent(read: FlowRead): DesignShown[] {
  const { rows, design } = read;
  const start = windowOf(rows);
  if (start === null) return lastStamped(read).map((r) => shown(r.key, PLAIN));
  const marked = rows.flatMap((r) => { const m = sinceWindow(design, start, r); return m ? [shown(r.key, m)] : []; });
  // Written over and back again: nothing looks different, so the whole flow, unmarked.
  return marked.length ? marked : rows.map((r) => shown(r.key, PLAIN));
}

/**
 * The screens to show of a flow: the named ones (`keys`, unknown ones skipped), else what he has
 * not seen, else the set he was shown last, else what changed last. Null: not a flow, or one with
 * no screen. Reads only; the open that shows them calls {@link rememberShown}.
 */
export async function designChanges(root: string, slug: string, keys?: readonly string[]): Promise<DesignChanges | null> {
  const read = await readFlow(root, slug);
  if (!read || !read.rows.length) return null;
  const { flow, rows, design } = read;
  const rec = readRecord(root, slug);
  const start = windowOf(rows);
  const mark = (row: Row, size?: DesignSize): Marked | null =>
    (rec.seen ? sinceSeen(design, rec.seen, row, size) : start !== null ? sinceWindow(design, start, row, size) : null);
  const byKey = new Map(rows.map((r) => [r.key, r]));

  if (keys?.length) {
    const out = new Map<string, DesignShown>();
    for (const name of keys) {
      const hit = resolveScreen(flow, name);
      const row = hit && byKey.get(hit.key);
      if (!hit || !row || out.has(hit.key)) continue;
      // Shown again after he looked: the mark it was shown with stays.
      const own = row.layouts[0]?.size;
      const before = rec.last?.screens.find((s) => s.key === hit.key && s.mark && (!hit.size || (s.size ?? own) === hit.size));
      out.set(hit.key, shown(hit.key, mark(row, hit.size) ?? before ?? PLAIN, hit.size));
    }
    if (out.size) return { screens: [...out.values()].slice(0, MAX_DESIGN_SCREENS), source: 'named' };
  }
  if (rec.seen) {
    const unseen = rows.flatMap((r) => { const m = mark(r); return m ? [shown(r.key, m)] : []; });
    if (unseen.length) return { screens: unseen.slice(0, MAX_DESIGN_SCREENS), source: 'unseen' };
    const last = (rec.last?.screens ?? []).filter((s) => byKey.has(s.key));
    if (last.length) return { screens: last, source: 'last' };
  }
  return { screens: recent(read).slice(0, MAX_DESIGN_SCREENS), source: 'recent' };
}

/** An agent put this set in front of him: what "shown last" means from now on. */
export function rememberShown(root: string, slug: string, screens: readonly DesignShown[]): void {
  if (screens.length) writeRecord(root, slug, { ...readRecord(root, slug), last: { at: new Date().toISOString(), screens: [...screens] } });
}

/**
 * He looked at a screen (about a second, in the panel, in Studio or on the phone). The first look
 * at a flow stores every screen as it is now, so an old screen is never called New later; only
 * what the set in front of him marks, and he has not reached yet, stays unseen.
 */
export async function markSeen(root: string, slug: string, key: string, size?: DesignSize): Promise<boolean> {
  const read = await readFlow(root, slug);
  const row = read?.rows.find((r) => r.key === key);
  if (!read || !row) return false;
  const now = (r: Row) => Object.fromEntries(r.layouts.map((l) => [l.size, highest(l)])) as Partial<Record<DesignSize, number>>;
  // Read and written in one tick: two looks at once never lose one another.
  const rec = readRecord(root, slug);
  if (!rec.seen) {
    const pending = new Map((rec.last?.screens ?? recent(read)).filter((s) => s.mark).map((s) => [s.key, s]));
    const start = windowOf(read.rows);
    const seen: NonNullable<SeenRecord['seen']> = {};
    for (const r of read.rows) {
      const p = pending.get(r.key);
      if (p?.mark === 'new' && r.key !== key) continue;
      seen[r.key] = now(r);
      if (p?.mark !== 'changed') continue;
      // Per layout: the one the card opens at, and any other that changed with it.
      for (const l of r.layouts) {
        const m = l.size === (p.size ?? r.layouts[0].size) ? p : start !== null ? layoutSinceWindow(read.design, start, l) : null;
        if (!m?.mark) continue;
        if (m.from !== null) seen[r.key][l.size] = m.from - 1;
        else delete seen[r.key][l.size];
      }
    }
    rec.seen = seen;
  }
  const have = Object.prototype.hasOwnProperty.call(rec.seen, key) ? rec.seen[key] : null;
  const at = row.layouts.find((l) => l.size === size) ?? row.layouts[0];
  // A look at a new screen has seen it whole; at a known one, the layout in front of him.
  rec.seen[key] = have ? { ...have, ...(at ? { [at.size]: highest(at) } : {}) } : now(row);
  writeRecord(root, slug, rec);
  return true;
}
