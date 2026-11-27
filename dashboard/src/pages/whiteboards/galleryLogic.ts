/**
 * "All boards" (whiteboard Jakob Tur 1, frame sonra-3-tum-boardlar): every board of the project
 * as a picture grid, like Figma's file browser. Recent first (with a New board tile), then one
 * section per top folder in the owner's folder order (its sub-folders' boards in it, their path
 * under the name), then the boards in no folder.
 */
import { buildExplorer, emptyExplorerPrefs, FOLDER_SEP, type ExplorerGroup } from './explorerLogic';
import type { SwitcherBoard } from './boardSwitcherLogic';

/** The page's "board": never a slug (slugs are `[a-z0-9-]`), so it can never name a real board. */
export const ALL_BOARDS = '*all';
export const isAllBoards = (slug: string | null | undefined): boolean => slug === ALL_BOARDS;

export type GallerySort = 'opened' | 'edited' | 'name';
export const GALLERY_SORTS: readonly GallerySort[] = ['opened', 'edited', 'name'];

export interface GalleryCard<T> {
  board: T;
  /** Where it sits below its section ("Experiments" for Product/Experiments in Product); in
   *  Recent, its whole folder path. Null: right in the section, or in no folder. */
  where: string | null;
}

export interface GallerySection<T> {
  /** Folded top-folder key; `''` for the boards in no folder. */
  key: string;
  label: string;
  cards: GalleryCard<T>[];
}

export interface GalleryView<T> {
  recent: GalleryCard<T>[];
  sections: GallerySection<T>[];
  total: number;
}

const stamp = (b: SwitcherBoard): number => {
  const t = b.updatedAt ? Date.parse(b.updatedAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const byName = (a: SwitcherBoard, b: SwitcherBoard) =>
  a.name.localeCompare(b.name, 'tr', { sensitivity: 'base' }) || (a.slug < b.slug ? -1 : 1);

/** Order boards: last opened (the explorer's recent list, then last edited), last edited, or name. */
export function sortBoards<T extends SwitcherBoard>(boards: readonly T[], sort: GallerySort, recent: readonly string[]): T[] {
  const out = [...boards];
  if (sort === 'name') return out.sort(byName);
  const edited = (a: T, b: T) => stamp(b) - stamp(a) || byName(a, b);
  if (sort === 'edited') return out.sort(edited);
  const at = new Map(recent.map((s, i) => [s, i]));
  return out.sort((a, b) => {
    const ra = at.get(a.slug);
    const rb = at.get(b.slug);
    if (ra !== undefined || rb !== undefined) return (ra ?? Infinity) - (rb ?? Infinity);
    return edited(a, b);
  });
}

/** Every board in a folder and its sub-folders, each with its path below `top`. */
function collect<T>(g: ExplorerGroup<T>, top: ExplorerGroup<T>, out: GalleryCard<T>[]): void {
  const rest = g === top ? null : g.name.split(FOLDER_SEP).slice(top.name.split(FOLDER_SEP).length).join(' / ');
  for (const b of g.boards) out.push({ board: b, where: rest });
  for (const s of g.subs) collect(s, top, out);
}

export function buildGallery<T extends SwitcherBoard>(
  boards: readonly T[],
  opts: { recent: readonly string[]; sort: GallerySort; groupOrder: readonly string[]; noFolder: string },
): GalleryView<T> {
  // A corrupt board keeps its card: it opens to the repair card, like its explorer row.
  const live = boards;
  const tree = buildExplorer(live, emptyExplorerPrefs(), '', null, opts.groupOrder);
  const sections: GallerySection<T>[] = [];
  for (const top of tree.groups) {
    const cards: GalleryCard<T>[] = [];
    collect(top, top, cards);
    if (cards.length === 0) continue;
    const order = sortBoards(cards.map((c) => c.board), opts.sort, opts.recent);
    const where = new Map(cards.map((c) => [c.board.slug, c.where]));
    sections.push({ key: top.key, label: top.label, cards: order.map((b) => ({ board: b, where: where.get(b.slug) ?? null })) });
  }
  if (tree.ungrouped.length > 0) {
    sections.push({ key: '', label: opts.noFolder, cards: sortBoards(tree.ungrouped, opts.sort, opts.recent).map((b) => ({ board: b, where: null })) });
  }
  const bySlug = new Map(live.map((b) => [b.slug, b]));
  const recent = opts.recent
    .map((s) => bySlug.get(s))
    .filter((b): b is T => !!b)
    .map((b) => ({ board: b, where: b.group ? b.group.split(FOLDER_SEP).join(' / ') : null }));
  return { recent, sections, total: live.length };
}

/** "2 min ago", "yesterday", "3 days ago" in the page's language; the date after a month. */
export function agoText(at: string | undefined, locale: string, now: number = Date.now()): string {
  const then = at ? Date.parse(at) : NaN;
  if (Number.isNaN(then)) return '';
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const secs = Math.round((then - now) / 1000);
  const abs = Math.abs(secs);
  if (abs < 60) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(secs / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(secs / 3600), 'hour');
  if (abs < 7 * 86_400) return rtf.format(Math.round(secs / 86_400), 'day');
  if (abs < 30 * 86_400) return rtf.format(Math.round(secs / (7 * 86_400)), 'week');
  return new Date(then).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}
