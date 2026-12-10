/**
 * The Knowledge notebook's pure half (knowledge-jakob W2): the folder tree (moved here from
 * KnowledgePage.tsx unchanged), the diagram rule, the "Move to" targets, Recent and the compact
 * relative time. No React, no DOM.
 */
import { isExcalidrawSlug } from '../../lib/excalidraw';

export type KnowledgeListEntry = {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  pinned: boolean;
  /** Frontmatter `type` — 'feature' marks a PRD (knowledge/features/**). */
  type?: string;
  /** Frontmatter `status` — feature PRDs carry planning/active/…/shipped. */
  status?: string;
  content?: string;
  mtime?: number;
};

// "data-structures" -> "Data Structures", "diagrams" -> "Diagrams".
export function prettyFolder(folder: string): string {
  return folder
    .split(/[-_]/)
    .map(w => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * The display leaf name for a card inside a folder group. An Excalidraw board shows its last path
 * segment (`diagrams/my-board/my-board.excalidraw` → `my-board.excalidraw`); any other page whose
 * name is still the raw slug path drops the `<folder>/` prefix.
 */
export function leafName(entry: KnowledgeListEntry, folder: string | null): string {
  if (!folder) return entry.name;
  if (isExcalidrawSlug(entry.slug)) {
    const lastSlash = entry.slug.lastIndexOf('/');
    return lastSlash >= 0 ? entry.slug.slice(lastSlash + 1) : entry.slug;
  }
  if (entry.name.startsWith(`${folder}/`)) return entry.name.slice(folder.length + 1);
  return entry.name;
}

export interface KnowledgeTreeNode {
  name: string;   // last path segment, e.g. "competitors"
  path: string;   // full folder path, e.g. "diagrams/competitors"
  label: string;  // prettyFolder(name)
  folders: KnowledgeTreeNode[];
  cards: KnowledgeListEntry[];
}

/** Total cards in this subtree (including descendants) — shown as the folder count. */
export function countTreeCards(node: KnowledgeTreeNode): number {
  return node.cards.length + node.folders.reduce((sum, f) => sum + countTreeCards(f), 0);
}

/**
 * A nested folder tree from a flat entry list; root files come back apart. A lone board's
 * self-named wrapper folder (`<title>/<title>.excalidraw`) collapses; a wrapper that also holds
 * other pages (anywhere under it) stays, so a board and its teardown group together (Bug A).
 */
export function buildKnowledgeTree<T extends KnowledgeListEntry>(
  entries: T[],
): { roots: T[]; folders: KnowledgeTreeNode[] } {
  const roots: T[] = [];
  const top: KnowledgeTreeNode = { name: '', path: '', label: '', folders: [], cards: [] };
  const folderOccupants = new Map<string, number>();
  for (const e of entries) {
    const segs = e.slug.split('/');
    for (let i = 1; i < segs.length; i++) {
      const ancestor = segs.slice(0, i).join('/');
      folderOccupants.set(ancestor, (folderOccupants.get(ancestor) ?? 0) + 1);
    }
  }
  const childFolder = (parent: KnowledgeTreeNode, seg: string): KnowledgeTreeNode => {
    let child = parent.folders.find(f => f.name === seg);
    if (!child) {
      const path = parent.path ? `${parent.path}/${seg}` : seg;
      child = { name: seg, path, label: prettyFolder(seg), folders: [], cards: [] };
      parent.folders.push(child);
    }
    return child;
  };
  for (const e of entries) {
    const segments = e.slug.split('/');
    const leaf = segments[segments.length - 1];
    let chain = segments.slice(0, -1);
    if (isExcalidrawSlug(e.slug) && chain.length > 0) {
      const base = leaf.replace(/\.excalidraw$/, '');
      const wrapper = chain.join('/');
      if (chain[chain.length - 1] === base && (folderOccupants.get(wrapper) ?? 0) <= 1) {
        chain = chain.slice(0, -1);
      }
    }
    if (chain.length === 0) { roots.push(e); continue; }
    let node = top;
    for (const seg of chain) node = childFolder(node, seg);
    node.cards.push(e);
  }
  const sortNode = (n: KnowledgeTreeNode) => {
    n.folders.sort((a, b) => a.label.localeCompare(b.label));
    n.cards.sort((a, b) => leafName(a, n.path).localeCompare(leafName(b, n.path)));
    n.folders.forEach(sortNode);
  };
  sortNode(top);
  return { roots, folders: top.folders };
}

/** Folder paths to expand so a card at `slug` is visible: `arch/deep/bar` → ['arch','arch/deep']. */
export function ancestorFolders(slug: string): string[] {
  const segs = slug.split('/');
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join('/'));
  return out;
}

const SQL_FENCE = /```sql\s*\n/i;

/** A diagram page (a board, or a data-structures page with a ```sql fence): read-only in the app,
 *  never moved or trashed from it (the server's `isDiagramPage` is the gate; this one only hides
 *  the menu rows). */
export function isDiagramEntry(e: { slug: string; content?: string; diagram?: boolean }): boolean {
  if (isExcalidrawSlug(e.slug)) return true;
  // The list carries the server's own verdict instead of the body (C3).
  if (typeof e.diagram === 'boolean') return e.diagram;
  return e.slug.startsWith('data-structures/') && SQL_FENCE.test(e.content ?? '');
}

/** The folder a page sits in (`''` = the root). */
export function folderOf(slug: string): string {
  const i = slug.lastIndexOf('/');
  return i < 0 ? '' : slug.slice(0, i);
}

/**
 * "Move to ›" targets (C6 folder rule, as the client sees it): Pages (the root, `''`) and every
 * folder a page already lives in, with its ancestors, except `features/` and below, a board's
 * wrapper folder and anything with a dot segment. The folder the page is in is marked, not hidden.
 */
export function moveTargets(entries: readonly { slug: string }[]): string[] {
  const wrappers = new Set<string>();
  const all = new Set<string>();
  for (const e of entries) {
    const segs = e.slug.split('/');
    if (isExcalidrawSlug(e.slug) && segs.length > 1) {
      const base = segs[segs.length - 1].replace(/\.excalidraw$/, '');
      if (segs[segs.length - 2] === base) wrappers.add(segs.slice(0, -1).join('/'));
    }
    for (let i = 1; i < segs.length; i++) all.add(segs.slice(0, i).join('/'));
  }
  const ok = [...all].filter((f) => {
    const segs = f.split('/');
    if (segs[0] === 'features') return false;
    if (segs.some((s) => s.startsWith('.'))) return false;
    if (wrappers.has(f) || [...wrappers].some((w) => f.startsWith(`${w}/`))) return false;
    return true;
  });
  ok.sort((a, b) => a.localeCompare(b));
  return ['', ...ok];
}

/** Recent: pages edited in the last 7 days, newest first. */
export const RECENT_DAYS = 7;
export function recentPages<T extends { mtime?: number }>(entries: readonly T[], now = Date.now()): T[] {
  const since = now - RECENT_DAYS * 86_400_000;
  return entries.filter((e) => (e.mtime ?? 0) >= since).sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
}

/** The phone list's quiet time: "now", "2 min", "3 h", "3 d", "1 w", then the date. */
export function shortAgo(ms: number, now = Date.now(), locale = 'en'): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return locale.startsWith('tr') ? 'şimdi' : 'now';
  if (s < 3600) return `${Math.round(s / 60)} ${locale.startsWith('tr') ? 'dk' : 'min'}`;
  if (s < 86400) return `${Math.round(s / 3600)} ${locale.startsWith('tr') ? 'sa' : 'h'}`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} ${locale.startsWith('tr') ? 'g' : 'd'}`;
  if (s < 35 * 86400) return `${Math.round(s / (7 * 86400))} ${locale.startsWith('tr') ? 'hf' : 'w'}`;
  return new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

/** "Edited · You / Claude" (C11): the rev this app last saved, kept per device. */
export const savedRevKey = (vault: string, slug: string) => `dc.knowledge.saved.${vault}.${slug}`;
export function editedBy(currentRev: string | undefined, savedRev: string | null): 'you' | 'claude' {
  return currentRev && savedRev && currentRev === savedRev ? 'you' : 'claude';
}

/** The last page read in this project, so one click on the tab opens it (criterion 1). */
export const lastPageKey = (vault: string) => `dc.knowledge.last.${vault}`;

/** Every tag of the project with how many pages carry it, most used first. */
export function tagCounts(entries: readonly { tags: string[] }[]): Array<{ tag: string; count: number }> {
  const m = new Map<string, number>();
  for (const e of entries) for (const t of e.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The sidebar's "Search pages…" box sends its arrow keys and Enter to the explorer (the box lives
 *  in the window's sidebar, the list in the explorer). */
export const KNOWLEDGE_SEARCH_KEY_EVENT = 'dc-knowledge-search-key';
export type KnowledgeSearchKey = { key: 'ArrowUp' | 'ArrowDown' | 'Enter'; shift: boolean };

/** The page's ⋯ button opens the same menu the explorer's rows open (one menu, one Undo). */
export const KNOWLEDGE_MENU_EVENT = 'dc-knowledge-menu';
export type KnowledgeMenuRequest = { slug: string; x: number; y: number };
