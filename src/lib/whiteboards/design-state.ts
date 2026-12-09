/**
 * The Design tab's one summary (C5): the system (themes, reusable masters by level and folder,
 * where each is used), every flow's screens grouped and ordered with their links and open comment
 * counts, the archive boards and the problems. `design status` prints it; `GET /api/design/state`
 * serves it. Cached by every role board's rev and its comments' rev: a board that cannot be read
 * is a problem row, never an error.
 */
import { createHash } from 'node:crypto';
import {
  expandUse,
  isReusableLevel,
  masterEntryOf,
  normalizeLevel,
  screenKey,
  useKey,
  type BoardDesign,
  type DeviceLayout,
  type ShownLevel,
} from './design.js';
import { resolveLinks, type LinkScreen, type ResolvedLink } from './design-links.js';
import { designWithLibraries, libraryUsers } from './design-libraries.js';
import { commentsRev, listComments } from './comments.js';
import { listWhiteboards, readWhiteboard, whiteboardRev, type WhiteboardSummary } from './store.js';

export const OTHER_GROUP = 'Other';

export interface StateMaster {
  name: string;
  level: ShownLevel;
  folder: string | null;
  /** Cards on flow boards that draw it (directly or nested). */
  uses: number;
  /** The flows drawing it, most cards first. */
  usedIn: { slug: string; name: string; cards: number }[];
  variants: string[];
  states: string[];
}

/** A use card of a screen: its id, theme and element box (board px; pins map through it, C8). */
export interface StateCard { id: string; theme: string | null; w: number; h: number }

export interface StateScreen {
  /** master, or master:variant */
  key: string;
  master: string;
  variant: string | null;
  step: number | null;
  /** Open comments on any of its cards. */
  commentCount: number;
  /** Every use card of this identity on the flow board (board order). */
  cardIds: string[];
  cards: StateCard[];
  /** The master's design size, or null (the prototype frames by its width). */
  size: [number, number] | null;
  links: ResolvedLink[];
  /**
   * Blocker 11: the screen's other device layouts (a master with `device: { of: <this>, size }`),
   * shown in this one frame by its device pills; absent = only its own layout.
   */
  devices?: Partial<Record<DeviceLayout, StateDevice>>;
}

/** One device layout of a screen: its master, its size, its cards on the flow board. */
export interface StateDevice { master: string; key: string; size: [number, number] | null; cardIds: string[]; cards: StateCard[]; commentCount: number }

export interface StateGroup { name: string; screens: StateScreen[] }

export interface StateFlow {
  slug: string;
  title: string;
  group: string | null;
  groups: StateGroup[];
  screenCount: number;
  openComments: number;
  /** The board's theme names (borrowed from the system when it takes its theme from there). */
  themes: string[];
}

export interface StateProblem { code: string; text: string; board?: string }

export interface DesignState {
  rev: string;
  system: {
    slug: string;
    title: string;
    themes: string[];
    defaultTheme: string | null;
    masters: StateMaster[];
  } | null;
  flows: StateFlow[];
  archive: { slug: string; title: string }[];
  problems: StateProblem[];
}

function revOf(root: string, boards: readonly WhiteboardSummary[]): string {
  const h = createHash('sha1');
  for (const b of boards) {
    let r = '';
    try { r = whiteboardRev(root, b.slug); } catch { r = 'x'; }
    let c = '';
    try { c = commentsRev(root, b.slug); } catch { c = 'x'; }
    h.update(`${b.slug}:${b.role}:${r}:${c}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

/** The signal the tab polls: changes whenever a role board, its role or its comments change. */
export function designRev(root: string): string {
  return revOf(root, listWhiteboards(root).filter((b) => !!b.role && b.role !== 'asset'));
}

const cache = new Map<string, DesignState>();

function stepOf(design: BoardDesign, master: string, variant: string | null): { group: string; step: number | null } {
  const m = design.masters.get(master)?.master;
  const meta = m?.screens?.[variant ?? '*'];
  const group = meta?.group?.trim() || OTHER_GROUP;
  return { group, step: typeof meta?.step === 'number' ? meta.step : null };
}

/** One flow's screens (an identity per master + variant), each with the html its links are read from. */
function flowScreens(design: BoardDesign, comments: ReturnType<typeof listComments>): { groups: Map<string, (StateScreen & { body: string; group: string })[]>; masters: string[] } {
  const byKey = new Map<string, StateScreen & { body: string; group: string }>();
  const open = comments.filter((c) => !c.resolvedAt);
  const reusable: string[] = [];
  for (const [name, e] of design.masters) if (isReusableLevel(e.master.level)) reusable.push(name);
  for (const u of design.uses) {
    const mk = useKey(design, u.use);
    const entry = masterEntryOf(design, mk);
    if (!entry || normalizeLevel(entry.master.level) !== 'screen') continue;
    const variant = u.use.variant ?? null;
    const key = screenKey(u.use.master, variant);
    let row = byKey.get(key);
    if (!row) {
      const place = stepOf(design, u.use.master, variant);
      let body = '';
      try { body = expandUse(design, u.use).body; } catch { body = ''; }
      row = {
        key, master: u.use.master, variant, step: place.step, commentCount: 0, cardIds: [], cards: [],
        size: entry.master.size ?? null, links: [], body, group: place.group,
      };
      byKey.set(key, row);
    }
    row.cardIds.push(u.id);
    row.cards.push({ id: u.id, theme: u.use.theme ?? null, w: u.width, h: u.height });
  }
  for (const row of byKey.values()) {
    const ids = new Set(row.cardIds);
    row.commentCount = open.filter((c) => c.elementId && ids.has(c.elementId)).length;
  }
  // Blocker 11: a device layout joins its screen's frame instead of standing as a screen of its
  // own; one whose screen is not on the flow (no such master or variant used) stays a screen.
  for (const row of [...byKey.values()]) {
    const dev = design.masters.get(row.master)?.master.device;
    if (!dev) continue;
    const base = byKey.get(screenKey(dev.of, row.variant)) ?? (row.variant ? null : byKey.get(dev.of) ?? null);
    if (!base || base === row || design.masters.get(base.master)?.master.device) continue;
    base.devices = { ...(base.devices ?? {}), [dev.size]: { master: row.master, key: row.key, size: row.size, cardIds: row.cardIds, cards: row.cards, commentCount: row.commentCount } };
    base.commentCount += row.commentCount;
    byKey.delete(row.key);
  }
  const groups = new Map<string, (StateScreen & { body: string; group: string })[]>();
  for (const row of byKey.values()) {
    const list = groups.get(row.group) ?? [];
    list.push(row);
    groups.set(row.group, list);
  }
  for (const list of groups.values()) list.sort((a, b) => (a.step ?? 1e9) - (b.step ?? 1e9) || a.key.localeCompare(b.key));
  return { groups, masters: reusable };
}

/** Compute (or reuse) the Design tab's summary for a vault. */
export function designState(root: string): DesignState {
  const all = listWhiteboards(root);
  const roleRows = all.filter((b) => !!b.role && b.role !== 'asset');
  const rev = revOf(root, roleRows);
  const hit = cache.get(root);
  if (hit && hit.rev === rev) return hit;

  const problems: StateProblem[] = [];
  const systems = roleRows.filter((b) => b.role === 'system');
  if (systems.length > 1) problems.push({ code: 'two-systems', text: `${systems.length} boards are marked as the design system (${systems.map((s) => s.slug).join(', ')}); ${systems[0].slug} is used. Make the others flows or move their parts into it` });

  let system: DesignState['system'] = null;
  const sys = systems[0];
  if (sys && sys.corrupt) problems.push({ code: 'unreadable', text: `the design system '${sys.name}' does not open: ${sys.corrupt}`, board: sys.slug });
  else if (sys) {
    try {
      const { board } = readWhiteboard(root, sys.slug);
      const d = designWithLibraries(root, board, sys.slug);
      const users = libraryUsers(root, sys.slug, d);
      const masters: StateMaster[] = [...d.masters.values()]
        .filter((e) => isReusableLevel(e.master.level) || normalizeLevel(e.master.level) === 'frame')
        .map((e) => {
          const usedIn = users.masters[e.master.name] ?? [];
          return {
            name: e.master.name, level: normalizeLevel(e.master.level), folder: e.master.folder ?? null,
            uses: usedIn.reduce((n, u) => n + u.cards, 0), usedIn,
            variants: Object.keys(e.master.variants ?? {}), states: e.master.states ?? [],
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      system = { slug: sys.slug, title: sys.name, themes: [...d.themes.keys()], defaultTheme: d.defaultTheme, masters };
    } catch (err) {
      problems.push({ code: 'unreadable', text: `the design system '${sys.name}' does not open: ${(err as Error).message}`, board: sys.slug });
    }
  }

  const flows: (StateFlow & { _groups: Map<string, (StateScreen & { body: string; group: string })[]> })[] = [];
  for (const b of roleRows.filter((r) => r.role === 'flow')) {
    if (b.corrupt) { problems.push({ code: 'unreadable', text: `flow '${b.name}' does not open: ${b.corrupt}`, board: b.slug }); continue; }
    try {
      const { board } = readWhiteboard(root, b.slug);
      const d = designWithLibraries(root, board, b.slug);
      const comments = listComments(root, b.slug);
      const { groups, masters } = flowScreens(d, comments);
      for (const m of masters) problems.push({ code: 'reusable-on-flow', text: `'${m}' on flow '${b.name}' is a reusable part: it belongs in the design system`, board: b.slug });
      for (const [name, e] of d.masters) {
        for (const k of Object.keys(e.master.screens ?? {})) {
          if (k !== '*' && !(e.master.variants && Object.prototype.hasOwnProperty.call(e.master.variants, k))) problems.push({ code: 'screen-variant-unknown', text: `screen master '${name}' on '${b.name}' places '${k}', which is not one of its variants`, board: b.slug });
        }
      }
      if (d.themeSource && !d.themeSource.borrowed) problems.push({ code: 'theme-source', text: `flow '${b.name}' cannot draw in the system's theme (${d.themeSource.state})`, board: b.slug });
      const screenCount = [...groups.values()].reduce((n, l) => n + l.length, 0);
      flows.push({
        slug: b.slug, title: b.name, group: b.group ?? null, groups: [], screenCount,
        openComments: comments.filter((c) => !c.resolvedAt).length, themes: [...d.themes.keys()], _groups: groups,
      });
    } catch (err) {
      problems.push({ code: 'unreadable', text: `flow '${b.name}' does not open: ${(err as Error).message}`, board: b.slug });
    }
  }

  // Links, once every flow's screens are known (a link may lead to another flow).
  const byFlow: Record<string, LinkScreen[]> = {};
  for (const f of flows) byFlow[f.slug] = [...f._groups.values()].flat().map((s) => ({ key: s.key, master: s.master, variant: s.variant, step: s.step }));
  for (const f of flows) {
    const ordered = [...f._groups.entries()].sort(([a, la], [b, lb]) => {
      if (a === OTHER_GROUP && b !== OTHER_GROUP) return 1;
      if (b === OTHER_GROUP && a !== OTHER_GROUP) return -1;
      const sa = Math.min(...la.map((s) => s.step ?? 1e9));
      const sb = Math.min(...lb.map((s) => s.step ?? 1e9));
      return sa - sb || a.localeCompare(b);
    });
    f.groups = ordered.map(([name, list]) => ({
      name,
      screens: list.map(({ body, group: _g, ...s }) => {
        const links = resolveLinks(body, { flow: f.slug, screens: byFlow[f.slug], flows: byFlow });
        for (const l of links) if (l.broken) problems.push({ code: 'broken-link', text: `screen '${s.key}' on '${f.title}' links to '${l.go}', which does not exist`, board: f.slug });
        return { ...s, links };
      }),
    }));
  }

  const archive = roleRows.filter((b) => b.role === 'archive').map((b) => ({ slug: b.slug, title: b.name }));
  if (!system && flows.length) problems.push({ code: 'no-system', text: 'flows exist but the project has no design system: run `dreamcontext design system init`' });
  const state: DesignState = {
    rev, system,
    flows: flows.map(({ _groups, ...f }) => f).sort((a, b) => a.title.localeCompare(b.title)),
    archive, problems,
  };
  cache.set(root, state);
  return state;
}

/** Tree counts as `design status` and the tab show them. */
export function stateCounts(s: DesignState): { atoms: number; molecules: number; organisms: number; frames: number; flows: number; screens: number; archive: number } {
  const m = s.system?.masters ?? [];
  return {
    atoms: m.filter((x) => x.level === 'atom').length,
    molecules: m.filter((x) => x.level === 'molecule').length,
    organisms: m.filter((x) => x.level === 'organism').length,
    frames: m.filter((x) => x.level === 'frame').length,
    flows: s.flows.length,
    screens: s.flows.reduce((n, f) => n + f.screenCount, 0),
    archive: s.archive.length,
  };
}
