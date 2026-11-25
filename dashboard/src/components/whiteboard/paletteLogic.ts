/**
 * The board's Add palette (whiteboard Tur 2 §R3), as data: the tiles in their groups, and what a
 * typed query finds. No React, no CSS: root vitest imports this file.
 */
import type { WidgetPayload } from '../../lib/whiteboardWidgets';
import { validateWebUrl } from './webUrl';
// One fold for every board search: accents off, Turkish ı to i ('yapila' finds 'Yapılacaklar').
import { fold } from '../../pages/whiteboards/boardSwitcherLogic';

export type TileId =
  | 'note' | 'todo' | 'image' | 'embed' | 'board' | 'page'
  | 'insight' | 'lab-card' | 'task'
  | 'html' | 'wiki' | 'agent'
  | 'comment';

export type TileGroup = 'basics' | 'project' | 'advanced' | 'review' | 'more';

export interface Tile {
  id: TileId;
  /** The letter that finds it first when typed alone in the search. */
  key?: string;
  /** English fallback; the i18n key is `whiteboard.palette.tile.<id>`. */
  label: string;
  /** A tile that is new in this release wears a "New" badge. */
  fresh?: boolean;
}

const T: Record<TileId, Tile> = {
  note: { id: 'note', key: 'n', label: 'Note' },
  todo: { id: 'todo', key: 't', label: 'To-do' },
  image: { id: 'image', key: 'i', label: 'Image' },
  embed: { id: 'embed', key: 'e', label: 'Embed' },
  board: { id: 'board', key: 'b', label: 'Board link', fresh: true },
  page: { id: 'page', key: 'p', label: 'Page' },
  insight: { id: 'insight', label: 'Insight' },
  'lab-card': { id: 'lab-card', label: 'Lab card' },
  task: { id: 'task', label: 'Task' },
  html: { id: 'html', label: 'HTML' },
  wiki: { id: 'wiki', label: 'Wiki' },
  agent: { id: 'agent', label: 'Agent' },
  comment: { id: 'comment', label: 'Comment' },
};

/** The desktop palette: Basics, From this project, Advanced (rapor d1). */
/** The drag type a board row from the left list carries (its slug): dropped on a board, a Board link card. */
export const BOARD_DRAG_TYPE = 'application/x-dreamcontext-board';

export const DESKTOP_GROUPS: readonly { group: TileGroup; label: string; tiles: readonly Tile[] }[] = [
  { group: 'basics', label: 'Basics', tiles: [T.note, T.todo, T.image, T.embed, T.board, T.page] },
  { group: 'project', label: 'From this project', tiles: [T.insight, T['lab-card'], T.task] },
  { group: 'advanced', label: 'Advanced', tiles: [T.html, T.wiki, T.agent] },
];

/** The phone sheet: Basics (eight), Review (the comment tool, which has no toolbar slot on a
 *  phone), More (rapor d6). */
export const PHONE_GROUPS: readonly { group: TileGroup; label: string; tiles: readonly Tile[] }[] = [
  { group: 'basics', label: 'Basics', tiles: [T.note, T.todo, T.image, T.embed, T.board, T.page, T.task, T.insight] },
  { group: 'review', label: 'Review', tiles: [T.comment] },
  { group: 'more', label: 'More', tiles: [T['lab-card'], T.html, T.wiki, T.agent] },
];

/** Every tile a query can name (the comment tool only where the palette shows it). */
export function tilesOf(phone: boolean): Tile[] {
  return (phone ? PHONE_GROUPS : DESKTOP_GROUPS).flatMap((g) => g.tiles);
}

export interface SearchSources {
  boards: readonly { slug: string; name: string; group?: string }[];
  pages: readonly { ref: string; title: string; where?: string }[];
  tasks: readonly { slug: string; title: string; status?: string }[];
  insights: readonly { slug: string; title: string; meta?: string }[];
}

export type Hit =
  | { kind: 'tile'; tile: Tile; label: string }
  | { kind: 'board'; slug: string; title: string; meta?: string }
  | { kind: 'page'; ref: string; title: string; meta?: string }
  | { kind: 'task'; slug: string; title: string; meta?: string }
  | { kind: 'insight'; slug: string; title: string; meta?: string }
  | { kind: 'note'; text: string }
  | { kind: 'link'; url: string; as: 'embed' | 'card' };

export type HitSection = 'add' | 'boards' | 'pages' | 'work' | 'create' | 'link';

export interface SearchResult {
  sections: { section: HitSection; hits: Hit[] }[];
  /** Every hit in display order: what ↑/↓ walk and Enter takes. */
  flat: Hit[];
}


/** A pasted or typed web address (http(s)://… or a bare host with a dot and no spaces). */
export function looksLikeUrl(q: string): string | null {
  const s = q.trim();
  if (!s || /\s/.test(s)) return null;
  if (/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(s) || /^https?:\/\/localhost(:\d+)?(\/|$)/i.test(s)) return s;
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s)) return `https://${s}`;
  return null;
}

/**
 * What a query finds: the tiles first (a single letter puts its tile on top), then boards,
 * pages, tasks and insights by title, then "Note starting with …". A web address gives its
 * Embed and Link card rows instead. No count cap: the list scrolls.
 */
export function searchPalette(
  query: string,
  src: SearchSources,
  opts: { phone: boolean; tileLabel: (t: Tile) => string },
): SearchResult {
  const q = query.trim();
  const sections: SearchResult['sections'] = [];
  if (!q) return { sections, flat: [] };
  const url = looksLikeUrl(q);
  if (url) {
    sections.push({ section: 'link', hits: [{ kind: 'link', url, as: 'embed' }, { kind: 'link', url, as: 'card' }] });
    return { sections, flat: sections.flatMap((s) => s.hits) };
  }
  const needle = fold(q);
  const has = (s: string | undefined) => !!s && fold(s).includes(needle);
  const unhyphen = (s: string) => fold(s).replace(/-/g, '');

  const tiles = tilesOf(opts.phone)
    .map((tile) => ({ tile, label: opts.tileLabel(tile) }))
    // Hyphens do not count for a tile name: 'todo' finds To-do.
    .filter(({ tile, label }) => (needle.length === 1 && tile.key === needle) || unhyphen(label).includes(unhyphen(q)) || unhyphen(tile.label).includes(unhyphen(q)))
    // The tile whose letter was typed alone comes first; then those whose name starts with it.
    .sort((a, b) => rank(b) - rank(a));
  function rank({ tile, label }: { tile: Tile; label: string }): number {
    if (needle.length === 1 && tile.key === needle) return 2;
    return fold(label).startsWith(needle) ? 1 : 0;
  }
  if (tiles.length) sections.push({ section: 'add', hits: tiles.map(({ tile, label }) => ({ kind: 'tile', tile, label })) });

  const boards = src.boards.filter((b) => has(b.name) || b.slug.includes(needle));
  if (boards.length) sections.push({ section: 'boards', hits: boards.map((b) => ({ kind: 'board', slug: b.slug, title: b.name || b.slug, meta: b.group })) });
  const pages = src.pages.filter((p) => has(p.title) || has(p.ref));
  if (pages.length) sections.push({ section: 'pages', hits: pages.map((p) => ({ kind: 'page', ref: p.ref, title: p.title, meta: p.where })) });
  const work: Hit[] = [
    ...src.tasks.filter((t) => has(t.title) || t.slug.includes(needle)).map((t): Hit => ({ kind: 'task', slug: t.slug, title: t.title, meta: t.status })),
    ...src.insights.filter((i) => has(i.title) || i.slug.includes(needle)).map((i): Hit => ({ kind: 'insight', slug: i.slug, title: i.title, meta: i.meta })),
  ];
  if (work.length) sections.push({ section: 'work', hits: work });
  sections.push({ section: 'create', hits: [{ kind: 'note', text: q }] });
  return { sections, flat: sections.flatMap((s) => s.hits) };
}

/** A key for a hit (React lists and the active row). */
export function hitKey(h: Hit): string {
  switch (h.kind) {
    case 'tile': return `tile:${h.tile.id}`;
    case 'board': return `board:${h.slug}`;
    case 'page': return `page:${h.ref}`;
    case 'task': return `task:${h.slug}`;
    case 'insight': return `insight:${h.slug}`;
    case 'note': return 'note';
    case 'link': return `link:${h.as}`;
  }
}

/** The next active row for ↑/↓, wrapping. -1 (none) steps onto the first or last. */
export function stepActive(active: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (active < 0) return dir === 1 ? 0 : count - 1;
  return (active + dir + count) % count;
}

/**
 * The card a web address becomes. Embed: a web card, when the address is one a card may show
 * (validateWebUrl); anything else falls back to a link card. Link card: a note naming the host
 * with the address as its one link (a click opens it in the browser).
 */
export function linkPayload(url: string, as: 'embed' | 'card', ownOrigin: string | null): WidgetPayload {
  if (as === 'embed') {
    const check = validateWebUrl(url, ownOrigin);
    if (check.ok) {
      return check.kind === 'file'
        ? { v: 1, kind: 'web', url: check.path, title: check.name }
        : { v: 1, kind: 'web', url: check.href, title: check.unicodeHost };
    }
  }
  let host = url;
  try { host = new URL(url).host || url; } catch { /* a bare text stays as typed */ }
  // encodeURIComponent leaves ( ) alone; a bare ) would end the markdown link early.
  const safe = url.replace(/\s/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return { v: 1, kind: 'note', title: host, markdown: `[${url.replace(/[[\]]/g, '')}](${safe})`, size: 's' };
}
