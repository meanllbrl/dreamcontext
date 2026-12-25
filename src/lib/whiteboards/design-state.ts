/**
 * The Design tab's one summary (C5): the system (themes, reusable masters by level and folder,
 * where each is used), every flow's screens grouped and ordered with their links and open comment
 * counts, the archive boards and the problems. `design status` prints it; `GET /api/design/state`
 * serves it. Cached by every role board's rev and its comments' rev: a board that cannot be read
 * is a problem row, never an error.
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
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
import { goValues, resolveLinks, type LinkScreen, type ResolvedLink } from './design-links.js';
import { areaLabel, areaRows } from './design-areas.js';
import { FILES_DIR, locateBoardFile } from './files.js';
import { designWithLibraries, libraryClosure, libraryUsers } from './design-libraries.js';
import { commentsRev, listComments } from './comments.js';
import { boardDesignRefs, listWhiteboards, readWhiteboard, resolveWhiteboardPath, topFolder, warmWhiteboards, whiteboardRev, type WhiteboardSummary } from './store.js';
import { runInSlices, runSteps, type Steps } from '../slices.js';

export const OTHER_GROUP = 'Other';

export interface StateMaster {
  name: string;
  level: ShownLevel;
  folder: string | null;
  /** Cards on flow boards that draw it (directly or nested). */
  uses: number;
  /** The flows drawing it, most cards first. */
  usedIn: { slug: string; name: string; cards: number }[];
  /** The master's card on the system board: part comments ride on it (C3 takvim); null when it is borrowed from another board. */
  cardId: string | null;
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
  /** The owner's plain title (C3 takvim), or absent: the tab names it from its slug. */
  title?: string;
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
  /** Changes whenever anything a screen of this flow is drawn from changes (the board, its libraries, its theme home): a cover's cache key. */
  coverKey: string;
}

/**
 * One design as the owner names it (2026-12-09: "one design, its sections inside"): a sidebar
 * folder of flow boards, each flow a section (a sub-folder, `PWA/Eski`, labels its sections). A
 * flow in no folder is a design of its own.
 */
export interface StateDesign {
  id: string;
  name: string;
  folder: string | null;
  sections: { flow: string; sub: string | null }[];
  screenCount: number;
  openComments: number;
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
  designs: StateDesign[];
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
    // studio-yapi: a picture screen's bytes live in files/; a file added or gone changes picture-missing.
    let f = '';
    try { f = String(statSync(join(resolveWhiteboardPath(root, b.slug).dir, FILES_DIR)).mtimeMs); } catch { f = '-'; }
    h.update(`${b.slug}:${b.role}:${r}:${c}:${f}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * The boards the tab's rev follows: every role board and the boards they draw from (a theme home
 * or a library has no role, yet a token edit there redraws the flows). A design board no role
 * board reaches (an agent's plan mockup) is not followed: editing it reloads nothing.
 */
function revRows(root: string, all: readonly WhiteboardSummary[]): WhiteboardSummary[] {
  const roles = all.filter((b) => !!b.role && b.role !== 'asset');
  const deps = new Map<string, string[]>();
  for (const r of boardDesignRefs(root, all)) {
    const out = Object.keys(r.refs).map((k) => k.split('/')[0]).filter(Boolean);
    if (r.themeFrom) out.push(r.themeFrom.slug);
    if (r.themeFromSlug) out.push(r.themeFromSlug);
    deps.set(r.slug, out);
  }
  const seen = new Set(roles.map((b) => b.slug));
  const queue = [...seen];
  while (queue.length) for (const d of deps.get(queue.pop()!) ?? []) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  return all.filter((b) => seen.has(b.slug));
}

/** The signal the tab polls: changes whenever a role board, its role or its comments change. */
export function designRev(root: string): string {
  return revOf(root, revRows(root, listWhiteboards(root)));
}

const cache = new Map<string, DesignState>();

function stepOf(design: BoardDesign, master: string, variant: string | null): { group: string; step: number | null; title: string | null } {
  const m = design.masters.get(master)?.master;
  const meta = m?.screens?.[variant ?? '*'];
  const group = meta?.group?.trim() || OTHER_GROUP;
  const title = typeof meta?.title === 'string' && meta.title.trim() ? meta.title.trim() : null;
  return { group, step: typeof meta?.step === 'number' ? meta.step : null, title };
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
        key, master: u.use.master, variant, step: place.step, ...(place.title ? { title: place.title } : {}), commentCount: 0, cardIds: [], cards: [],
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

/**
 * A flow's cover key: the revs of everything its screens are drawn from (the board, every library
 * it reaches, its theme home). A cover cached under this key is never fetched again until one of
 * them changes, whatever else changes in the project.
 */
/** The cover picture's width: a gallery tile is at most ~200 css px, 2x on a retina screen. */
export const COVER_WIDTH = 360;
/**
 * How a cover is drawn (the page wrapper, the size rule, the JPEG). Bump it whenever that changes
 * (designDocument, the 2.2x height cut, the shooter): it is part of every cover URL, and the
 * browser keeps a cover URL for good.
 */
export const COVER_VERSION = 'cover-1';

function coverKeyOf(root: string, slug: string, themeFrom: unknown): string {
  const h = createHash('sha1').update(`${COVER_VERSION}:${COVER_WIDTH}:${slug}:${whiteboardRev(root, slug)}\n`);
  const deps = new Set(libraryClosure(root, slug));
  if (typeof themeFrom === 'string' && themeFrom.trim()) deps.add(themeFrom.trim());
  for (const d of [...deps].sort()) {
    let r = 'x';
    try { r = whiteboardRev(root, d); } catch { /* a missing library draws as missing */ }
    h.update(`${d}:${r}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

/** The owner's designs: flows grouped by their top folder, each flow a section; a flow in no folder stands alone. */
export function designsOf(flows: readonly StateFlow[]): StateDesign[] {
  const byId = new Map<string, StateDesign>();
  for (const f of flows) {
    const folder = topFolder(f.group);
    const id = folder ? `folder:${folder}` : `flow:${f.slug}`;
    let d = byId.get(id);
    if (!d) { d = { id, name: folder ?? f.title, folder, sections: [], screenCount: 0, openComments: 0 }; byId.set(id, d); }
    const rest = (f.group ?? '').split('/').slice(1).map((p) => p.trim()).filter(Boolean).join('/');
    d.sections.push({ flow: f.slug, sub: rest || null });
    d.screenCount += f.screenCount;
    d.openComments += f.openComments;
  }
  const title = new Map(flows.map((f) => [f.slug, f.title]));
  for (const d of byId.values()) {
    d.sections.sort((a, b) => (a.sub === null ? 0 : 1) - (b.sub === null ? 0 : 1) || (a.sub ?? '').localeCompare(b.sub ?? '', 'tr') || (title.get(a.flow) ?? '').localeCompare(title.get(b.flow) ?? '', 'tr'));
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
}

/** Compute (or reuse) the Design tab's summary for a vault. */
export function designState(root: string): DesignState {
  return runSteps(designStateSteps(root));
}

const turns = new Map<string, Promise<unknown>>();

/**
 * {@link designState} for the server: changed boards are read and flows drawn in slices, other
 * requests let in between. One run at a time per vault: Studio asks for the Library and the state
 * together, and the second then finds the first one's work, checked again by its own rev.
 */
export function designStateInSlices(root: string): Promise<DesignState> {
  const run = (turns.get(root) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await runInSlices(warmWhiteboards(root));
    return runInSlices(designStateSteps(root));
  });
  turns.set(root, run);
  const done = () => { if (turns.get(root) === run) turns.delete(root); };
  run.then(done, done);
  return run;
}

// The rows and the rev are taken in one tick, before any yield: a board that changes later moves
// the rev, so a state built across the change is never kept as current.
function* designStateSteps(root: string): Steps<DesignState> {
  const all = listWhiteboards(root);
  const roleRows = all.filter((b) => !!b.role && b.role !== 'asset');
  const rev = revOf(root, revRows(root, all));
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
      // C3 takvim: a part comment rides on the master's own card; a master borrowed from another board has none here.
      const ownIds = new Set(board.elements.filter((el) => el.isDeleted !== true).map((el) => el.id));
      const masters: StateMaster[] = [...d.masters.values()]
        .filter((e) => isReusableLevel(e.master.level) || normalizeLevel(e.master.level) === 'frame')
        .map((e) => {
          const usedIn = users.masters[e.master.name] ?? [];
          return {
            name: e.master.name, level: normalizeLevel(e.master.level), folder: e.master.folder ?? null,
            cardId: ownIds.has(e.id) ? e.id : null,
            uses: usedIn.reduce((n, u) => n + u.cards, 0), usedIn,
            variants: Object.keys(e.master.variants ?? {}), states: e.master.states ?? [],
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      system = { slug: sys.slug, title: sys.name, themes: [...d.themes.keys()], defaultTheme: d.defaultTheme, masters };
      // D6 studio-yapi: a navigation part leads somewhere; counted on the expanded page, so a link
      // that comes in through a nested part or a variant's prop counts. Report only.
      for (const e of d.masters.values()) {
        if (e.master.nav !== true) continue;
        const variants: (string | undefined)[] = [undefined, ...Object.keys(e.master.variants ?? {})];
        const linked = variants.some((v) => {
          try { return goValues(expandUse(d, { master: e.master.name, ...(v ? { variant: v } : {}) }).body).length > 0; } catch { return false; }
        });
        if (!linked) problems.push({ code: 'nav-unlinked', text: `navigation part '${e.master.name}' leads nowhere: link its items (dreamcontext design link add ${sys.slug} ${e.master.name} <selector> <flow>/<screen>)`, board: sys.slug });
      }
    } catch (err) {
      problems.push({ code: 'unreadable', text: `the design system '${sys.name}' does not open: ${(err as Error).message}`, board: sys.slug });
    }
  }

  const flows: (StateFlow & { _groups: Map<string, (StateScreen & { body: string; group: string })[]> })[] = [];
  for (const b of roleRows.filter((r) => r.role === 'flow')) {
    yield;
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
      for (const [name, e] of d.masters) {
        const p = e.master.picture;
        if (!p) continue;
        for (const id of [p.light, ...(p.dark ? [p.dark] : [])]) {
          try { locateBoardFile(root, b.slug, id); } catch { problems.push({ code: 'picture-missing', text: `picture screen '${name}' on '${b.name}' draws picture ${id.slice(0, 12)}…, which is not in the board's files: write it again with design master ${b.slug} ${name} --picture <file>`, board: b.slug }); }
        }
        const out = areaRows(p).filter((r) => r.outside);
        if (out.length) problems.push({ code: 'area-outside', text: `picture screen '${name}' on '${b.name}' has ${out.length} link area${out.length === 1 ? '' : 's'} outside its ${p.px[0]}x${p.px[1]} picture (${out.map(areaLabel).join('; ')}): remove ${out.length === 1 ? 'it' : 'each, highest number first (the ones after a removed area move up)'} with design link rm ${b.slug} ${name} --area ${out[out.length - 1]!.n}, then add it again inside the picture (design link add ${b.slug} ${name} <target> --area x,y,w,h)`, board: b.slug });
      }
      if (d.themeSource && !d.themeSource.borrowed) problems.push({ code: 'theme-source', text: `flow '${b.name}' cannot draw in the system's theme (${d.themeSource.state})`, board: b.slug });
      const screenCount = [...groups.values()].reduce((n, l) => n + l.length, 0);
      flows.push({
        slug: b.slug, title: b.name, group: b.group ?? null, groups: [], screenCount,
        openComments: comments.filter((c) => !c.resolvedAt).length, themes: [...d.themes.keys()], _groups: groups,
        coverKey: coverKeyOf(root, b.slug, board.frontmatter['theme-from']),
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

  // D7 studio-yapi: once the project has a design (a folder of flows), a flow outside every design is a problem.
  if (flows.some((f) => topFolder(f.group))) {
    for (const f of flows) if (!topFolder(f.group)) problems.push({ code: 'flow-outside-design', text: `flow '${f.title}' sits outside every design: put it in one (dreamcontext design role ${f.slug} flow --design "<Design>")`, board: f.slug });
  }
  const archive = roleRows.filter((b) => b.role === 'archive').map((b) => ({ slug: b.slug, title: b.name }));
  if (!system && flows.length) problems.push({ code: 'no-system', text: 'flows exist but the project has no design system: run `dreamcontext design system init`' });
  const sortedFlows = flows.map(({ _groups, ...f }) => f).sort((a, b) => a.title.localeCompare(b.title));
  const state: DesignState = {
    rev, system,
    flows: sortedFlows,
    designs: designsOf(sortedFlows),
    archive, problems,
  };
  // Kept only when no board moved while it was built (a sliced build lets writes in).
  if (designRev(root) === rev) cache.set(root, state);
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
