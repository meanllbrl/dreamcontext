/**
 * The board explorer (owner, 2026-10-28: "a page explorer with grouped pages, like a wiki"):
 * the left sidebar of the Whiteboard page listing EVERY board — Pinned, Recent, the folders
 * (a board's own frontmatter `group`), No folder — with search, drag and a ⋯ menu that does
 * everything a drag does, so the keyboard reaches it all. "Recently deleted" sits at the foot.
 *
 * Whiteboard Tur 2 (owner 24 Kas, the Finder / VS Code / Notion pattern, rapor §R1): folders
 * nest as deep as the owner likes; a right-click on a board, a folder or the empty list opens
 * that thing's own menu; "Move to ›" shows the whole tree; a drag carries a ghost and a
 * "Move to Research" tip, a held folder opens, a folder dropped on a folder goes inside it;
 * a new folder opens in place, named "Untitled folder"; on a phone a long press opens the same
 * menu as a bottom sheet (no drag there). Empty folders live in `whiteboards/.groups.json`,
 * shared with the team (they used to stay in one Mac's prefs; those are moved over once).
 *
 * Rendered above the slug-keyed editor (WhiteboardsPage.tsx), so a board switch keeps its
 * search, its fields and its scroll. The pure half is explorerLogic.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { haptic } from '../../lib/haptics';
import { oweScroll, revealTop, settleScroll, type ScrollDebt } from './scrollToOpen';
import { BOARD_DRAG_TYPE } from '../../components/whiteboard/paletteLogic';
import { createPortal } from 'react-dom';
import { useIsMutating } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { useVault } from '../../context/VaultContext';
import { useDismissOnOutside } from '../../lib/useDismissOnOutside';
import {
  openStudio, showsDesignBadge, useCreateWhiteboard, useDeleteWhiteboard, useEditEmptyFolder, useRenameWhiteboard, useRenameWhiteboardGroup, useSetWhiteboardGroup,
  useSetWhiteboardGroupOrder, useWhiteboardEmptyFolders, useWhiteboardGroupOrder, useWhiteboardList, type GroupMoveNote, type WhiteboardSummary,
} from '../../hooks/useWhiteboards';
import { BoardGlyph, ChevronRightGlyph, ClockGlyph, DotsGlyph, FolderGlyph, PinGlyph, PlusGlyph, SearchGlyph, SidebarGlyph, TrashGlyph, GridGlyph } from './boardGlyphs';
import { ALL_BOARDS, isAllBoards } from './galleryLogic';
import { LoadingSkeleton } from '../../components/common/LoadingSkeleton';
import { TrashSection } from './BoardTrash';
import { DEFAULT_BOARD_SLUG, canDeleteBoard, fold, isDefaultBoard, newBoardName } from './boardSwitcherLogic';
import {
  buildExplorer, canMoveFolder, composeOrder, emptiedFolder, expandFolder, groupLength, movedFolderPath, pruneExplorerPrefs,
  renameGroupInPrefs, stepGroup, toggleCollapsed, togglePin, validFolderName, FOLDER_SEP,
  GROUP_MAX, type ExplorerGroup, type ExplorerPrefs,
} from './explorerLogic';
import { fillLibraryCounts, useDesignUsers } from '../../hooks/useBoardLibraries';
import './BoardExplorer.css';

type Change = (update: (p: ExplorerPrefs) => ExplorerPrefs) => void;
type Folder = ExplorerGroup<WhiteboardSummary>;
/** Where a menu opens: below its button, or above it when the room below is short; a right-click
 *  also places it at the pointer (`left`). On a phone every menu is a bottom sheet. */
type MenuAt = ({ top: number } | { bottom: number }) & { left?: number };
type MenuFor = { kind: 'board'; slug: string } | { kind: 'group'; key: string } | { kind: 'blank' };
type Menu = (MenuFor & MenuAt) | null;
/** An inline name field: a new board (in a folder, or none), a new folder (at the top, or in
 *  the folder `parent`; `then`: a board waiting to move into it), a board or folder rename. */
type Field =
  | { kind: 'new-board'; group: string | null }
  | { kind: 'new-group'; then?: string }
  | { kind: 'new-sub'; parent: string; then?: string }
  | { kind: 'rename-board'; slug: string }
  | { kind: 'rename-group'; key: string }
  | null;
type Note = { text: string; action?: { label: string; run: () => void } } | null;
/** What is being dragged: a board, or a folder (its key). */
type Drag = { kind: 'board'; slug: string } | { kind: 'folder'; key: string } | null;

const UNGROUPED = '__ungrouped__';
/** A collapsed folder held under a drag this long opens (Finder's spring-loaded folders). */
const HOVER_OPEN_MS = 600;
/** A touch held this long opens the row's sheet (iOS Notes, Notion mobile). */
const LONG_PRESS_MS = 500;
/** A touch that moves this far is a scroll, not a long press. */
const LONG_PRESS_SLOP_PX = 8;

export interface BoardExplorerProps {
  openSlug: string | null;
  onOpen: (slug: string) => void;
  prefs: ExplorerPrefs;
  change: Change;
  /** Hide it (desktop) or close the drawer (phone). */
  onHide: () => void;
  phone: boolean;
  /** The owner just asked for it: put focus in its search field. */
  focusOnMount?: boolean;
  /** `embedded`: drawn inside the local new shell's sidebar under the project's row (tek-kenar
   *  C4): no title, hide button or search field (the sidebar's "Search boards…" filters it), its
   *  New board / New folder portalled into `footSlot`, every other function kept. */
  variant?: 'embedded';
  /** The sidebar's board search (embedded). */
  query?: string;
  /** Where New board / New folder go (embedded): the sidebar's foot, above Settings. */
  footSlot?: HTMLElement | null;
  /** The project, for each board row's `data-row-key` (embedded; the sidebar's anchor layer). */
  vault?: string | null;
}

/** Focus went nowhere: to <body>, or with an element that has since left the page. */
const focusLost = () => {
  const a = document.activeElement;
  return !a || a === document.body || !a.isConnected;
};

/** The room a menu needs below its button before it opens upward instead. */
const MENU_ROOM = 320;
/** `.wbx-menu[data-at-point]`'s width, so a pointer menu is kept inside the window. */
const POINT_MENU_WIDTH = 240;

/** A right-click on a text field keeps the native menu (copy, paste, spelling). */
const isTextField = (el: EventTarget | null) => el instanceof HTMLElement && !!el.closest('input, textarea, [contenteditable="true"]');
/** Shift+F10 or the Menu key: the keyboard's right-click. */
const isMenuKey = (e: KeyboardEvent<HTMLElement>) => e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);

/** The nearest ancestor that scrolls: the sidebar's open project body (and never past it, so the
 *  sidebar column is never scrolled), or the explorer's own list. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  const body = el.closest<HTMLElement>('[data-open-body]');
  if (body) return body.scrollHeight > body.clientHeight ? body : null;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Every folder of a tree, each right after its parent. */
const flatten = (groups: readonly Folder[]): Folder[] => groups.flatMap((g) => [g, ...flatten(g.subs)]);

/** The drag's own picture: the dragged thing's name (and a folder's board count), never the row's screenshot. */
function setGhost(e: DragEvent, label: string, count: number | null): void {
  const ghost = document.createElement('div');
  ghost.className = 'wbx-ghost';
  const name = document.createElement('span');
  name.textContent = label;
  ghost.appendChild(name);
  if (count !== null) {
    const n = document.createElement('span');
    n.className = 'wbx-ghost-count';
    n.textContent = String(count);
    ghost.appendChild(n);
  }
  document.body.appendChild(ghost);
  try { e.dataTransfer.setDragImage(ghost, 14, 14); } catch { /* an old WebKit: the row's own picture */ }
  window.setTimeout(() => ghost.remove(), 0);
}

export function BoardExplorer({ openSlug, onOpen, prefs, change, onHide, phone, focusOnMount, variant, query: outerQuery, footSlot, vault }: BoardExplorerProps) {
  const { t } = useI18n();
  const list = useWhiteboardList();
  const { bus } = useVault();
  // Boards with a Studio role live in Studio (the Design tab): one row here leads there.
  const boards = useMemo(() => (list.data ?? []).filter((b) => !b.role), [list.data]);
  const studioCount = useMemo(() => (list.data ?? []).filter((b) => !!b.role).length, [list.data]);
  const embedded = variant === 'embedded';
  const [ownQuery, setQuery] = useState('');
  const query = embedded ? (outerQuery ?? '') : ownQuery;
  /** Menus are placed against the explorer, or against the window when it sits in the sidebar's
   *  scroll (a menu there is `position: fixed`, so the narrow column never clips it). */
  const hostRect = () => (embedded ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : rootRef.current?.getBoundingClientRect());
  const [menu, setMenu] = useState<Menu>(null);
  /** The menu's page: its own items, or "Move to ›", the folder tree. */
  const [menuPage, setMenuPage] = useState<'main' | 'move'>('main');
  const [field, setField] = useState<Field>(null);
  const [note, setNote] = useState<Note>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const [dropAt, setDropAt] = useState<string | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const hoverOpen = useRef<{ key: string; timer: number } | null>(null);
  /** The button that opened the menu: focus goes back to it (or to its row, if the row moved)
   *  when the menu closes, so a keyboard user never lands on <body>. */
  const trigger = useRef<{ el: HTMLElement | null; slug: string | null }>({ el: null, slug: null });
  const openMenu = (next: Menu) => { setConfirm(null); setMenuPage('main'); setMenu(next); };
  const closeMenu = useCallback((restoreFocus = true) => {
    setMenu(null);
    setConfirm(null);
    setMenuPage('main');
    if (!restoreFocus) return;
    const { el, slug } = trigger.current;
    // A move re-renders the row a moment later (the list patch waits on cancelQueries), so the
    // check runs again; it only ever moves focus that was LOST, never focus the owner put
    // somewhere else (the canvas keeps its shortcuts).
    const place = () => {
      if (!focusLost()) return;
      const back = el?.isConnected ? el
        : slug ? rootRef.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(slug)}"] .wbx-row-open`) : null;
      (back ?? rootRef.current?.querySelector<HTMLElement>('.wbx-search-input'))?.focus();
    };
    for (const ms of [0, 120, 400]) setTimeout(place, ms);
  }, []);
  // Esc puts focus back on the menu's trigger; a click elsewhere leaves it where it landed.
  useDismissOnOutside(menu !== null, (reason) => closeMenu(reason === 'escape'), [menuRef]);
  // Shown again by the owner: the search field takes focus, so a keyboard user carries on.
  // Not on a plain page load: the canvas keeps its keys there.
  useEffect(() => { if (focusOnMount) rootRef.current?.querySelector<HTMLElement>('.wbx-search-input')?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** After an inline field closes, focus its row (a rename) or the search field. */
  const refocus = (slug: string | null) => requestAnimationFrame(() => {
    if (!focusLost()) return;
    const row = slug ? rootRef.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(slug)}"] .wbx-row-open`) : null;
    (row ?? rootRef.current?.querySelector<HTMLElement>('.wbx-search-input'))?.focus();
  });
  const cancelField = () => {
    const f = field;
    setField(null);
    refocus(f?.kind === 'rename-board' ? f.slug : null);
  };

  const refused = (n: GroupMoveNote) => setNote({
    text: t(n.code === 'owner_grouped' ? 'whiteboard.explorer.refusedOwner' : n.code === 'stale_group' ? 'whiteboard.explorer.refusedStale' : 'whiteboard.explorer.refused')
      .replace(/\{(board|reason)\}/g, (_m, k: string) => (k === 'board' ? n.board : n.reason)),
  });
  const setGroup = useSetWhiteboardGroup(refused);
  const renameGroup = useRenameWhiteboardGroup(movedFolderPath);
  const create = useCreateWhiteboard();
  const renameBoard = useRenameWhiteboard();
  const del = useDeleteWhiteboard();
  const groupOrder = useWhiteboardGroupOrder();
  const setGroupOrder = useSetWhiteboardGroupOrder();
  const serverEmpty = useWhiteboardEmptyFolders();
  const editEmpty = useEditEmptyFolder();
  const groupMutations = useIsMutating({ mutationKey: ['whiteboard-group'] });

  // The explorer re-asks on open: a board the CLI or an agent made a second ago must be in it.
  useEffect(() => { void list.refetch(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Pins, recents and old empty folders are pruned only against a list that LOADED and is not an
  // optimistic patch: a loading or failed list would wipe the pins, a rolled-back drop the folder.
  useEffect(() => {
    if (!list.isSuccess || list.isFetching || groupMutations > 0) return;
    change((p) => pruneExplorerPrefs(p, boards));
  }, [list.isSuccess, list.isFetching, groupMutations, boards, change]);

  // Empty folders made before Tur 2 lived in this Mac's prefs: each moves to the shared file
  // once per visit, and leaves the prefs only when the file has it (a failed write keeps it here
  // for the next visit, never a retry loop). Only that exact folder leaves: one inside it waits
  // for its own write.
  const migrating = useRef(new Set<string>());
  useEffect(() => {
    if (!serverEmpty.isSuccess) return;
    for (const g of prefs.emptyGroups) {
      const k = fold(g);
      if (migrating.current.has(k)) continue;
      migrating.current.add(k);
      const forget = () => change((p) => ({ ...p, emptyGroups: p.emptyGroups.filter((x) => fold(x) !== k) }));
      if ((serverEmpty.data ?? []).some((x) => fold(x) === k)) { forget(); continue; }
      editEmpty.mutate({ add: g }, { onSuccess: forget });
    }
  }, [serverEmpty.isSuccess, serverEmpty.data, prefs.emptyGroups]); // eslint-disable-line react-hooks/exhaustive-deps

  const order = groupOrder.data;
  /** The prefs the tree is built from: the shared empty folders with any not yet moved over. */
  const treePrefs = useMemo<ExplorerPrefs>(() => {
    const shared = serverEmpty.data ?? [];
    if (shared.length === 0) return prefs;
    const have = new Set(prefs.emptyGroups.map(fold));
    return { ...prefs, emptyGroups: [...prefs.emptyGroups, ...shared.filter((g) => !have.has(fold(g)))] };
  }, [prefs, serverEmpty.data]);
  const view = useMemo(() => buildExplorer(boards, treePrefs, query, openSlug, order ?? []), [boards, treePrefs, query, openSlug, order]);
  /** Every folder, a sub-folder right after its folder: the lookup for menus and fields. The
   *  menu's "Move to" tree is the whole tree, never only the search hits. */
  const allFolders = useMemo(() => buildExplorer(boards, treePrefs, '', null, order ?? []).groups, [boards, treePrefs, order]);
  const flatFolders = useMemo(() => flatten(allFolders), [allFolders]);
  const findFolder = (key: string): Folder | undefined => flatFolders.find((g) => g.key === key) ?? flatten(view.groups).find((g) => g.key === key);
  const bySlug = useMemo(() => new Map(boards.map((b) => [b.slug, b])), [boards]);
  /** The longest path below a folder, its boards' and its empty folders': a move must keep every
   *  one within 240 (the server's rule). */
  const longestRest = (f: Folder): number => {
    const depth = f.name.split(FOLDER_SEP).length;
    let n = 0;
    for (const g of [...boards.map((b) => b.group), ...(serverEmpty.data ?? [])]) {
      if (!g) continue;
      const parts = g.split(FOLDER_SEP);
      if (parts.length <= depth || fold(parts.slice(0, depth).join(FOLDER_SEP)) !== f.key) continue;
      n = Math.max(n, groupLength(parts.slice(depth).join(FOLDER_SEP)));
    }
    return n;
  };

  // The open board's folder (and every folder above it) opens when that board is opened (once: a click may fold it again).
  const openGroup = openSlug ? bySlug.get(openSlug)?.group ?? null : null;
  useEffect(() => {
    if (openGroup) change((p) => expandFolder(p, openGroup));
  }, [openSlug, openGroup, change]);

  // The open board's row scrolls into view once when the open board CHANGES (scrollToOpen.ts),
  // its clock starting when the list has loaded: a folder opened or folded, a pin or the owner's
  // own scrolling re-render the list and owe nothing. Only the list's own scroller moves.
  const scrollDebt = useRef<ScrollDebt | null>(null);
  // Loaded once (data kept through a failed refetch): a recovery after an outage owes nothing.
  const listReady = list.data !== undefined;
  useEffect(() => { scrollDebt.current = listReady ? oweScroll(openSlug, Date.now()) : null; }, [openSlug, listReady]);
  useEffect(() => {
    const row = scrollRef.current?.querySelector<HTMLElement>('[data-current="true"]') ?? null;
    const step = settleScroll(scrollDebt.current, row !== null, Date.now());
    if (step === 'scroll' && row) {
      const box = scrollerOf(row);
      if (box) box.scrollTop = revealTop(box.scrollTop, box.getBoundingClientRect(), row.getBoundingClientRect());
    }
    if (step !== 'wait') scrollDebt.current = null;
  }, [openSlug, view, listReady]);

  const open = (slug: string) => {
    if (menu) closeMenu();
    onOpen(slug);
    if (phone) onHide();
  };

  /** Rename a board in place: the field is drawn on its folder (or No folder) row, so every
   *  folder above it is opened first, whichever copy of the row asked. */
  const startRename = (slug: string) => {
    const g = bySlug.get(slug)?.group;
    if (g) change((p) => expandFolder(p, g));
    setMenu(null);
    setConfirm(null);
    setField({ kind: 'rename-board', slug });
  };

  /** The last board out of a folder keeps the folder, as an empty one (shared). */
  const keepIfEmptied = (slug: string) => {
    const left = emptiedFolder(boards, slug);
    if (left) editEmpty.mutate({ add: left });
  };

  const moveTo = (slug: string, group: string | null) => {
    const board = bySlug.get(slug);
    if (!board || board.corrupt) return;
    if ((board.group ?? null) === group) return;
    setNote(null);
    keepIfEmptied(slug);
    if (group) change((p) => expandFolder(p, group));
    setGroup.mutate({ slug, group, expectGroup: board.group ?? null });
  };

  /** A new folder, opened in place (the right-clicked folder, or the top of the list), named
   *  "Untitled folder" with the name selected. */
  const startNewFolder = (parent: Folder | null, then?: string) => {
    setMenu(null);
    setConfirm(null);
    setMenuPage('main');
    if (parent) {
      change((p) => expandFolder(p, parent.name));
      setField({ kind: 'new-sub', parent: parent.key, then });
    } else {
      setField({ kind: 'new-group', then });
    }
  };
  const startNewBoard = (folder: Folder | null) => {
    setMenu(null);
    if (folder) change((p) => expandFolder(p, folder.name));
    setField({ kind: 'new-board', group: folder ? folder.name : null });
  };

  const commitField = (raw: string) => {
    const f = field;
    setField(null);
    if (!f) return;
    refocus(f.kind === 'rename-board' ? f.slug : null);
    if (f.kind === 'new-board') {
      const name = newBoardName(raw);
      if (!name) return;
      create.mutate({ name, description: '', ...(f.group ? { group: f.group } : {}) }, {
        onSuccess: (res) => { if (res?.slug) open(res.slug); },
        onError: (e: Error) => setNote({ text: e.message }),
      });
      return;
    }
    if (f.kind === 'rename-board') {
      const name = raw.trim();
      const was = bySlug.get(f.slug)?.name;
      if (!name || name === was) return;
      renameBoard.mutate({ slug: f.slug, name: name.slice(0, 200) }, { onError: (e: Error) => setNote({ text: e.message }) });
      return;
    }
    // Every field names ONE folder; its place in the tree comes from where the field is.
    const name = validFolderName(raw);
    if (raw.trim() && !name) { setNote({ text: t('whiteboard.explorer.badGroupName').replace('{max}', String(GROUP_MAX)) }); return; }
    if (!name) return;
    if (f.kind === 'new-group' || f.kind === 'new-sub') {
      const parent = f.kind === 'new-sub' ? findFolder(f.parent) : null;
      if (f.kind === 'new-sub' && !parent) return;
      const path = parent ? `${parent.name}${FOLDER_SEP}${name}` : name;
      if (groupLength(path) > 240) { setNote({ text: t('whiteboard.explorer.pathTooLong') }); return; }
      // "Move to › New folder…": the board goes in, so the folder is never empty.
      if (f.then) { moveTo(f.then, path); return; }
      editEmpty.mutate({ add: path }, { onError: (e: Error) => setNote({ text: e.message }) });
      return;
    }
    const group = findFolder(f.key);
    if (!group || group.label === name) return;
    const parent = group.parent ? findFolder(group.parent) : undefined;
    runGroupRename(group, parent ? `${parent.name}${FOLDER_SEP}${name}` : name);
  };

  /** Rename or move a folder, or delete it (`to: null`: its contents come out one level). The
   *  server moves its boards and its empty folders (`.groups.json`) alike. */
  const runGroupRename = (group: Folder, to: string | null) => {
    setNote(null);
    change((p) => renameGroupInPrefs(p, group.name, to));
    if (to) change((p) => expandFolder(p, to));
    const go = () => renameGroup.mutate({ from: group.name, to }, {
      onSuccess: (res) => {
        if (res.failed.length > 0) {
          setNote({ text: t('whiteboard.explorer.renamePartial').replace('{n}', String(res.failed.length)), action: { label: t('whiteboard.page.retry'), run: go } });
        }
      },
      onError: (e: Error) => setNote({ text: e.message, action: { label: t('whiteboard.page.retry'), run: go } }),
    });
    go();
  };

  /** Put a folder inside another (`into: null`: at the top level). A folder of the same name
   *  there asks first: merging them is the owner's call. */
  const moveFolder = (f: Folder, into: Folder | null) => {
    if (!canMoveFolder(f.name, into ? into.name : null, longestRest(f))) return;
    const to = into ? `${into.name}${FOLDER_SEP}${f.label}` : f.label;
    const siblings = into ? into.subs : allFolders;
    const clash = siblings.find((s) => s.key !== f.key && fold(s.label) === fold(f.label));
    if (clash) {
      setNote({
        text: t('whiteboard.explorer.mergeAsk').replace('{name}', f.label).replace('{into}', into ? into.label : t('whiteboard.explorer.topLevel')),
        action: { label: t('whiteboard.explorer.merge'), run: () => runGroupRename(f, to) },
      });
      return;
    }
    runGroupRename(f, to);
  };

  const deleteBoard = (slug: string) => {
    setMenu(null);
    setConfirm(null);
    keepIfEmptied(slug);
    del.mutate(slug, {
      onSuccess: () => { if (slug === openSlug) onOpen(DEFAULT_BOARD_SLUG); },
      onError: (e: Error) => setNote({ text: e.message }),
    });
  };

  /** Store a new folder order (every folder, top first). Never while searching: only some show. */
  const reorder = (next: string[] | null) => {
    if (!next || view.searching) return;
    setNote(null);
    setGroupOrder.mutate(next, { onError: (e: Error) => setNote({ text: e.message }) });
  };
  /** Rearrange a folder among its siblings and store the whole order. */
  const reorderAmong = (key: string, step: (siblings: Folder[]) => string[] | null) => {
    const parentKey = findFolder(key)?.parent ?? null;
    const siblings = parentKey === null ? view.groups : findFolder(parentKey)?.subs ?? [];
    reorder(composeOrder(view.groups, parentKey, step(siblings)));
  };

  // ── drag: a ghost, the target lit, a "Move to …" tip by the pointer, a held folder opens ──
  const clearHover = () => { if (hoverOpen.current) { window.clearTimeout(hoverOpen.current.timer); hoverOpen.current = null; } };
  const endDrag = () => { clearHover(); setDrag(null); setDropAt(null); };
  useEffect(() => () => clearHover(), []);
  const draggedFolder = drag?.kind === 'folder' ? findFolder(drag.key) : undefined;
  /** Can the thing being dragged land on `target` (a folder key, or UNGROUPED)? */
  const canLand = (target: string): boolean => {
    if (!drag) return false;
    if (drag.kind === 'board') return true;
    const f = draggedFolder;
    if (!f) return false;
    if (target === UNGROUPED) return f.parent !== null && canMoveFolder(f.name, null, longestRest(f));
    const into = findFolder(target);
    return !!into && canMoveFolder(f.name, into.name, longestRest(f));
  };
  /** The pointer at the last dragover: the tip is drawn after the event that names it, so it
   *  takes its place from here when it mounts, then follows every later event. */
  const tipAt = useRef({ x: 0, y: 0 });
  const moveTip = () => {
    const tip = tipRef.current;
    if (tip) tip.style.transform = `translate(${Math.round(tipAt.current.x + 14)}px, ${Math.round(tipAt.current.y + 18)}px)`;
  };
  const placeTip = (e: DragEvent) => {
    tipAt.current = { x: e.clientX, y: e.clientY };
    moveTip();
  };
  const onDragOver = (e: DragEvent, target: string) => {
    if (!drag) return;
    // The innermost folder under the pointer takes the drop, never its parent too.
    e.stopPropagation();
    placeTip(e);
    if (!canLand(target)) {
      if (dropAt !== null) setDropAt(null);
      clearHover();
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropAt !== target) setDropAt(target);
    const into = target === UNGROUPED ? undefined : findFolder(target);
    if (into?.collapsed && hoverOpen.current?.key !== target) {
      clearHover();
      hoverOpen.current = { key: target, timer: window.setTimeout(() => { change((p) => expandFolder(p, into.name)); hoverOpen.current = null; }, HOVER_OPEN_MS) };
    } else if (!into?.collapsed && hoverOpen.current && hoverOpen.current.key !== target) {
      clearHover();
    }
  };
  const onDrop = (e: DragEvent, target: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (drag && canLand(target)) {
      const into = target === UNGROUPED ? null : findFolder(target) ?? null;
      if (drag.kind === 'board') moveTo(drag.slug, into ? into.name : null);
      else if (draggedFolder) moveFolder(draggedFolder, into);
    }
    endDrag();
  };
  // WKWebView reports `relatedTarget = null` mid-drag: a leave with no target is not a leave.
  const onDragLeave = (e: DragEvent, target: string) => {
    const to = e.relatedTarget as Node | null;
    if (to && !e.currentTarget.contains(to) && dropAt === target) { setDropAt(null); clearHover(); }
  };
  const dropLabel = dropAt === null ? null : dropAt === UNGROUPED ? t('whiteboard.explorer.ungrouped') : findFolder(dropAt)?.label ?? null;
  const tipText = !drag || dropLabel === null ? null
    : drag.kind === 'folder'
      ? `${(dropAt === UNGROUPED ? t('whiteboard.explorer.dragFolderTop') : t('whiteboard.explorer.dragFolderInto').replace('{name}', dropLabel))}${dropAt !== UNGROUPED && findFolder(dropAt!)?.collapsed ? ` · ${t('whiteboard.explorer.opensWhenHeld')}` : ''}`
      : t('whiteboard.explorer.dragTo').replace('{name}', dropLabel);

  // ── menus ──
  const menuAt = (el: HTMLElement, slug: string | null): MenuAt => {
    trigger.current = { el, slug };
    const host = hostRect();
    const r = el.getBoundingClientRect();
    if (!host) return { top: r.bottom + 4 };
    if (embedded) {
      // In the sidebar: under (or over) its button, kept inside the window.
      const left = Math.max(4, Math.min(r.left, window.innerWidth - POINT_MENU_WIDTH - 8));
      return host.bottom - r.bottom < MENU_ROOM ? { bottom: host.bottom - r.top + 4, left } : { top: r.bottom + 4, left };
    }
    return host.bottom - r.bottom < MENU_ROOM ? { bottom: host.bottom - r.top + 4 } : { top: r.bottom - host.top + 4 };
  };

  /** A right-click's menu: at the pointer, kept inside the window; focus goes back to `el`. */
  const menuAtPoint = (e: { clientX: number; clientY: number }, el: HTMLElement | null, slug: string | null): MenuAt => {
    trigger.current = { el, slug };
    const host = hostRect();
    if (!host) return { top: e.clientY, left: e.clientX };
    const left = Math.max(4, Math.min(e.clientX - host.left, window.innerWidth - host.left - POINT_MENU_WIDTH - 8));
    return window.innerHeight - e.clientY < MENU_ROOM
      ? { bottom: Math.max(4, host.bottom - e.clientY), left }
      : { top: Math.max(4, e.clientY - host.top), left };
  };
  const onRowContextMenu = (e: ReactMouseEvent<HTMLElement>, next: MenuFor) => {
    if (isTextField(e.target)) return;
    e.preventDefault();
    const btn = e.currentTarget.querySelector<HTMLElement>('.wbx-row-open');
    openMenu({ ...next, ...menuAtPoint(e, btn, next.kind === 'board' ? next.slug : null) });
  };
  /** The empty list's right-click: New board, New folder (VS Code, Finder); never the project's menu. */
  const onBlankContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    if (isTextField(e.target)) return;
    e.stopPropagation();
    if (e.defaultPrevented) return;
    e.preventDefault();
    openMenu({ kind: 'blank', ...menuAtPoint(e, null, null) });
  };

  // ── phone: a long press opens the row's sheet (no drag there: a finger scrolls) ──
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const longPress = (next: MenuFor) => (phone ? {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse') return;
      const { clientX: x, clientY: y } = e;
      const el = e.currentTarget.querySelector<HTMLElement>('.wbx-row-open');
      press.current = {
        x, y, fired: false,
        timer: window.setTimeout(() => {
          if (!press.current) return;
          press.current.fired = true;
          haptic('medium');
          openMenu({ ...next, ...menuAtPoint({ clientX: x, clientY: y }, el, next.kind === 'board' ? next.slug : null) });
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP_PX) { window.clearTimeout(p.timer); press.current = null; }
    },
    onPointerUp: () => { const p = press.current; if (p && !p.fired) { window.clearTimeout(p.timer); press.current = null; } },
    onPointerCancel: () => { const p = press.current; if (p) { window.clearTimeout(p.timer); press.current = null; } },
    // The tap that ends a long press does not also open the row.
    onClickCapture: (e: ReactMouseEvent) => { if (press.current?.fired) { e.preventDefault(); e.stopPropagation(); press.current = null; } },
  } : {});

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); setQuery(''); }
    if (e.key === 'Enter' && view.searching && view.hits[0]) { e.preventDefault(); open(view.hits[0].slug); }
  };

  const row = (b: WhiteboardSummary, where: string) => {
    const current = b.slug === openSlug;
    if (field?.kind === 'rename-board' && field.slug === b.slug && where !== 'pinned' && where !== 'recent') {
      return <InlineField key={`${where}:${b.slug}`} initial={b.name} label={t('whiteboard.tabs.renameLabel')} onDone={commitField} onCancel={cancelField} />;
    }
    return (
      <div
        key={`${where}:${b.slug}`}
        className="wbx-row"
        data-slug={b.slug}
        data-row-key={embedded && vault ? `board:${vault}/${b.slug}` : undefined}
        data-current={current ? 'true' : undefined}
        data-dragging={drag?.kind === 'board' && drag.slug === b.slug ? '' : undefined}
        draggable={!b.corrupt && !phone}
        onDragStart={(e) => {
          // copyMove: a folder row takes it as a move, the open board as a Board link card (copy).
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', b.name);
          e.dataTransfer.setData(BOARD_DRAG_TYPE, b.slug);
          setGhost(e, b.name || b.slug, null);
          setMenu(null);
          setDrag({ kind: 'board', slug: b.slug });
        }}
        onDragEnd={endDrag}
        onContextMenu={(e) => onRowContextMenu(e, { kind: 'board', slug: b.slug })}
        {...longPress({ kind: 'board', slug: b.slug })}
      >
        <button
          type="button"
          className="wbx-row-open"
          aria-current={current ? 'page' : undefined}
          title={b.description || b.name}
          onClick={() => open(b.slug)}
          onKeyDown={(e) => {
            if (e.key === 'F2') { e.preventDefault(); startRename(b.slug); return; }
            if (isMenuKey(e)) { e.preventDefault(); openMenu({ kind: 'board', slug: b.slug, ...menuAt(e.currentTarget, b.slug) }); }
          }}
        >
          <BoardGlyph />
          <span className="wbx-name">{b.name || b.slug}</span>
          {(b.comments ?? 0) > 0 && (
            <span className="wbx-comments" data-testid="wbx-comments" title={t('whiteboard.comments.openCount').replace('{n}', String(b.comments))}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" /></svg>
              {b.comments}
            </span>
          )}
          {showsDesignBadge(b) && <span className="wbx-badge" data-testid="wbx-design" title={t('whiteboard.design.badgeTitle')}>{t('whiteboard.design.badge')}</span>}
          {isDefaultBoard(b.slug) && where !== 'recent' && <span className="wbx-badge">{t('whiteboard.switcher.default')}</span>}
          {b.corrupt && <span className="wbx-badge wbx-badge--bad">{t('whiteboard.page.corruptBadge')}</span>}
        </button>
        <button
          type="button"
          className="wbx-more"
          aria-label={t('whiteboard.explorer.moreFor').replace('{name}', b.name)}
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'board' && menu.slug === b.slug}
          onClick={(e) => openMenu({ kind: 'board', slug: b.slug, ...menuAt(e.currentTarget, b.slug) })}
        >
          <DotsGlyph />
        </button>
      </div>
    );
  };

  const folderField = (key: string, parent: Folder | null) => (
    <InlineField
      key={key}
      initial={t('whiteboard.explorer.untitledFolder')}
      label={parent ? t('whiteboard.explorer.subFolderName') : t('whiteboard.explorer.groupName')}
      maxLength={GROUP_MAX}
      onDone={commitField}
      onCancel={cancelField}
    />
  );

  const groupBlock = (g: Folder): ReactNode => {
    const renaming = field?.kind === 'rename-group' && field.key === g.key;
    const adding = field?.kind === 'new-board' && field.group !== null && fold(field.group) === g.key;
    const addingSub = field?.kind === 'new-sub' && field.parent === g.key;
    const lit = dropAt === g.key;
    return (
      <div
        key={`g:${g.key}`}
        className="wbx-group"
        data-depth={g.depth}
        data-drop={lit ? '' : undefined}
        data-dragging={drag?.kind === 'folder' && drag.key === g.key ? '' : undefined}
        onDragOver={(e) => onDragOver(e, g.key)}
        onDragLeave={(e) => onDragLeave(e, g.key)}
        onDrop={(e) => onDrop(e, g.key)}
      >
        {renaming ? (
          <InlineField initial={g.label} label={t('whiteboard.explorer.groupName')} maxLength={GROUP_MAX} onDone={commitField} onCancel={cancelField} />
        ) : (
          <div
            className="wbx-row wbx-row--group"
            data-sub={g.parent ? '' : undefined}
            draggable={!view.searching && !phone}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', g.name);
              setGhost(e, g.label, g.total);
              setMenu(null);
              setDrag({ kind: 'folder', key: g.key });
            }}
            onDragEnd={endDrag}
            onContextMenu={(e) => onRowContextMenu(e, { kind: 'group', key: g.key })}
            {...longPress({ kind: 'group', key: g.key })}
          >
            <button
              type="button"
              className="wbx-row-open"
              aria-expanded={!g.collapsed}
              onClick={() => change((p) => toggleCollapsed(p, g.name))}
              onKeyDown={(e) => {
                if (isMenuKey(e)) { e.preventDefault(); openMenu({ kind: 'group', key: g.key, ...menuAt(e.currentTarget, null) }); return; }
                if (e.key === 'F2') { e.preventDefault(); setField({ kind: 'rename-group', key: g.key }); return; }
                if ((e.key === 'n' || e.key === 'N') && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  if (e.shiftKey) startNewFolder(g); else startNewBoard(g);
                }
              }}
            >
              <span className="wbx-twisty" data-open={g.collapsed ? undefined : ''}><ChevronRightGlyph /></span>
              <FolderGlyph />
              <span className="wbx-name">{g.label}</span>
              <span className="wbx-count">{g.empty ? t('whiteboard.explorer.emptyCount') : g.total}</span>
            </button>
            <button
              type="button"
              className="wbx-more"
              aria-label={t('whiteboard.explorer.moreFor').replace('{name}', g.label)}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === 'group' && menu.key === g.key}
              onClick={(e) => openMenu({ kind: 'group', key: g.key, ...menuAt(e.currentTarget, null) })}
            >
              <DotsGlyph />
            </button>
          </div>
        )}
        {!g.collapsed && (
          <div className="wbx-kids">
            {addingSub && folderField(`new-sub:${g.key}`, g)}
            {g.subs.map(groupBlock)}
            {g.boards.map((b) => row(b, `g:${g.key}`))}
            {g.empty && g.subs.length === 0 && !adding && !addingSub && <p className="wbx-hint">{t('whiteboard.explorer.emptyHint')}</p>}
            {adding && <InlineField initial="" label={t('whiteboard.switcher.new')} placeholder={t('whiteboard.page.namePlaceholder')} onDone={commitField} onCancel={cancelField} />}
          </div>
        )}
      </div>
    );
  };

  const menuBoard = menu?.kind === 'board' ? bySlug.get(menu.slug) : undefined;
  const menuGroup = menu?.kind === 'group' ? findFolder(menu.key) : undefined;
  const menuSiblings = menuGroup ? (menuGroup.parent ? findFolder(menuGroup.parent)?.subs ?? [] : view.groups) : [];
  const sheet = phone;
  /** A phone sheet sits over the whole window, the tab bar too (iOS action sheet): on the body. */
  const onTop = (node: ReactNode) => (sheet ? createPortal(node, document.body) : node);

  /** "Move to ›": the whole tree, one step in per level, the current place marked. */
  const moveTree = (): ReactNode => {
    if (menuBoard) {
      const at = menuBoard.group ? fold(menuBoard.group) : null;
      return (
        <>
          {menuBoard.corrupt && <p className="wbx-menu-label">{t('whiteboard.explorer.corruptNoMove')}</p>}
          <MenuButton
            label={t('whiteboard.explorer.ungrouped')}
            tag={at === null ? t('whiteboard.explorer.here') : undefined}
            disabled={!!menuBoard.corrupt || at === null}
            onClick={() => { moveTo(menuBoard.slug, null); closeMenu(); }}
          />
          {flatFolders.map((g) => (
            <MenuButton
              key={g.key}
              label={g.label}
              icon={<FolderGlyph />}
              indent={g.depth}
              tag={at === g.key ? t('whiteboard.explorer.here') : undefined}
              disabled={!!menuBoard.corrupt || at === g.key}
              onClick={() => { moveTo(menuBoard.slug, g.name); closeMenu(); }}
            />
          ))}
          <div className="wbx-menu-sep" role="separator" />
          <MenuButton label={t('whiteboard.explorer.newFolderEllipsis')} icon={<PlusGlyph />} disabled={!!menuBoard.corrupt} onClick={() => startNewFolder(null, menuBoard.slug)} />
        </>
      );
    }
    if (menuGroup) {
      const rest = longestRest(menuGroup);
      return (
        <>
          <MenuButton
            label={t('whiteboard.explorer.topLevel')}
            tag={menuGroup.parent === null ? t('whiteboard.explorer.here') : undefined}
            disabled={!canMoveFolder(menuGroup.name, null, rest)}
            onClick={() => { closeMenu(); moveFolder(menuGroup, null); }}
          />
          {flatFolders.map((g) => {
            const here = menuGroup.parent === g.key;
            const inside = g.key === menuGroup.key || g.key.startsWith(`${menuGroup.key}${FOLDER_SEP}`);
            return (
              <MenuButton
                key={g.key}
                label={g.label}
                icon={<FolderGlyph />}
                indent={g.depth}
                tag={here ? t('whiteboard.explorer.here') : undefined}
                disabled={inside || !canMoveFolder(menuGroup.name, g.name, rest)}
                onClick={() => { closeMenu(); moveFolder(menuGroup, g); }}
              />
            );
          })}
        </>
      );
    }
    return null;
  };

  return (
    <aside className="wbx" ref={rootRef} aria-label={t('whiteboard.explorer.title')} data-phone={phone ? '' : undefined} data-embedded={embedded ? '' : undefined}>
      {!embedded && (<>
      <div className="wbx-head">
        <h2 className="wbx-title">{t('whiteboard.explorer.title')}</h2>
        <button type="button" className="wbx-icon" aria-label={t('whiteboard.explorer.newGroup')} title={t('whiteboard.explorer.newGroup')} onClick={() => startNewFolder(null)}>
          <FolderGlyph />
        </button>
        <button type="button" className="wbx-icon" aria-label={t('whiteboard.switcher.new')} title={t('whiteboard.switcher.new')} onClick={() => startNewBoard(null)}>
          <PlusGlyph />
        </button>
        <button type="button" className="wbx-icon" aria-label={t('whiteboard.explorer.hide')} title={t('whiteboard.explorer.hide')} onClick={onHide}>
          <SidebarGlyph />
        </button>
      </div>
      <label className="wbx-search">
        <SearchGlyph />
        <input
          className="wbx-search-input"
          value={query}
          placeholder={t('whiteboard.switcher.search')}
          aria-label={t('whiteboard.switcher.search')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      </>)}
      {note && (
        <div className="wbx-note" role="alert">
          <span>{note.text}</span>
          {note.action && <button type="button" className="wbx-link" onClick={() => { const a = note.action!; setNote(null); a.run(); }}>{note.action.label}</button>}
          <button type="button" className="wbx-link" aria-label={t('whiteboard.explorer.dismiss')} onClick={() => setNote(null)}>×</button>
        </div>
      )}

      <div className="wbx-scroll" ref={scrollRef} onDragEnd={endDrag} onContextMenu={onBlankContextMenu} data-testid="board-explorer-scroll">
        {list.isLoading && <LoadingSkeleton shape="list" label={t('common.loading')} />}
        {list.isError && <p className="wbx-hint wbx-hint--bad">{t('whiteboard.page.loadFailed')} {list.error?.message}</p>}

        {!view.searching && boards.length > 0 && (
          <div className="wbx-row wbx-row--all" data-current={isAllBoards(openSlug) ? 'true' : undefined} data-testid="wb-all-boards">
            <button type="button" className="wbx-row-open" aria-current={isAllBoards(openSlug) ? 'page' : undefined} onClick={() => open(ALL_BOARDS)}>
              <GridGlyph />
              <span className="wbx-name">{t('whiteboard.gallery.title')}</span>
              <span className="wbx-count">{boards.length}</span>
            </button>
          </div>
        )}
        {!view.searching && studioCount > 0 && (
          <div className="wbx-row" data-testid="wbx-studio">
            <button type="button" className="wbx-row-open" title={t('studio.designBoardsHint')} onClick={() => openStudio(bus)}>
              <BoardGlyph />
              <span className="wbx-name">{t('nav.design')}</span>
              <span className="wbx-count">{studioCount}</span>
            </button>
          </div>
        )}
        {view.pinned.length > 0 && (
          <Section label={t('whiteboard.explorer.pinned')} icon={<PinGlyph />}>{view.pinned.map((b) => row(b, 'pinned'))}</Section>
        )}
        {view.recent.length > 0 && (
          <Section label={t('whiteboard.explorer.recent')} icon={<ClockGlyph />}>{view.recent.map((b) => row(b, 'recent'))}</Section>
        )}
        {(view.groups.length > 0 || field?.kind === 'new-group' || !view.searching) && (
          <Section
            label={t('whiteboard.explorer.groups')}
            action={(
              <button type="button" className="wbx-icon wbx-icon--sm" aria-label={t('whiteboard.explorer.newGroup')} title={t('whiteboard.explorer.newGroup')} onClick={() => startNewFolder(null)}>
                <PlusGlyph />
              </button>
            )}
          >
            {field?.kind === 'new-group' && folderField('new-group', null)}
            {view.groups.map(groupBlock)}
            {view.groups.length === 0 && field?.kind !== 'new-group' && !view.searching && boards.length > 0 && (
              <p className="wbx-hint">{t('whiteboard.explorer.noGroups')}</p>
            )}
          </Section>
        )}
        <div
          className="wbx-ungrouped"
          data-drop={dropAt === UNGROUPED ? '' : undefined}
          onDragOver={(e) => onDragOver(e, UNGROUPED)}
          onDragLeave={(e) => onDragLeave(e, UNGROUPED)}
          onDrop={(e) => onDrop(e, UNGROUPED)}
        >
          {(view.ungrouped.length > 0 || (drag?.kind === 'board' && bySlug.get(drag.slug)?.group) || (drag?.kind === 'folder' && draggedFolder?.parent)) && (
            <Section label={t('whiteboard.explorer.ungrouped')}>{view.ungrouped.map((b) => row(b, 'ungrouped'))}</Section>
          )}
          {field?.kind === 'new-board' && field.group === null && (
            <InlineField initial="" label={t('whiteboard.switcher.new')} placeholder={t('whiteboard.page.namePlaceholder')} onDone={commitField} onCancel={cancelField} />
          )}
        </div>
        {view.searching && view.hits.length === 0 && <p className="wbx-hint">{t('whiteboard.switcher.noMatch')}</p>}
        {!view.searching && <TrashSection onRestored={open} />}
      </div>

      {tipText && createPortal(<div className="wbx-drag-tip" ref={(el) => { tipRef.current = el; moveTip(); }} role="status">{tipText}</div>, document.body)}

      {(() => {
        const foot = (
          <div className="wbx-foot" data-testid={embedded ? 'sidebar-boards-foot' : undefined}>
            <button type="button" className="wbx-foot-btn wbx-foot-btn--primary" onClick={() => startNewBoard(null)}>
              <PlusGlyph /> {t('whiteboard.switcher.new')}
            </button>
            <button type="button" className="wbx-foot-btn" onClick={() => startNewFolder(null)}>
              <FolderGlyph /> {t('whiteboard.explorer.newGroup')}
            </button>
          </div>
        );
        if (!embedded) return foot;
        return footSlot ? createPortal(foot, footSlot) : null;
      })()}

      {menu && sheet && createPortal(<button type="button" className="wbx-sheet-scrim" aria-label={t('whiteboard.explorer.dismiss')} onClick={() => closeMenu(false)} />, document.body)}
      {menu && onTop(
        <div
          className="wbx-menu"
          role="menu"
          ref={menuRef}
          data-sheet={sheet ? '' : undefined}
          data-at-point={!sheet && menu.left !== undefined ? '' : undefined}
          data-testid="board-explorer-menu"
          style={sheet ? undefined : { ...('top' in menu ? { top: menu.top } : { bottom: menu.bottom }), ...(menu.left !== undefined ? { left: menu.left } : {}) }}
        >
          {menuPage === 'move' && (menuBoard || menuGroup) ? (
            <>
              <MenuButton label={t('whiteboard.explorer.moveTo')} icon={<span className="wbx-back" aria-hidden><ChevronRightGlyph /></span>} autoFocus onClick={() => setMenuPage('main')} />
              <div className="wbx-menu-sep" role="separator" />
              {moveTree()}
            </>
          ) : (<>
          {menu.kind === 'blank' && (
            <>
              <MenuButton label={t('whiteboard.switcher.new')} icon={<PlusGlyph />} autoFocus onClick={() => startNewBoard(null)} />
              <MenuButton label={t('whiteboard.explorer.newGroup')} icon={<FolderGlyph />} onClick={() => startNewFolder(null)} />
            </>
          )}
          {menuBoard && (confirm === menuBoard.slug ? (
            <div className="wbx-confirm">
              <p>{t('whiteboard.switcher.deleteAsk').replace('{name}', menuBoard.name)}</p>
              {showsDesignBadge(menuBoard) && <LibraryDeleteLine slug={menuBoard.slug} />}
              <div className="wbx-confirm-actions">
                <button type="button" className="wbx-menu-item" autoFocus onClick={() => setConfirm(null)}>{t('whiteboard.widget.cancel')}</button>
                <button type="button" className="wbx-menu-item wbx-menu-item--danger" onClick={() => deleteBoard(menuBoard.slug)}>{t('whiteboard.page.delete')}</button>
              </div>
            </div>
          ) : (
            <>
              <MenuButton label={t('whiteboard.explorer.open')} icon={<BoardGlyph />} hint="↵" onClick={() => open(menuBoard.slug)} autoFocus />
              <MenuButton label={t('whiteboard.tabs.rename')} hint="F2" onClick={() => startRename(menuBoard.slug)} />
              <MenuButton
                label={prefs.pinned.includes(menuBoard.slug) ? t('whiteboard.explorer.unpin') : t('whiteboard.explorer.pinToTop')}
                icon={<PinGlyph />}
                onClick={() => { change((p) => togglePin(p, menuBoard.slug)); closeMenu(); }}
              />
              <MenuButton label={t('whiteboard.explorer.moveTo')} icon={<FolderGlyph />} more onClick={() => setMenuPage('move')} />
              {canDeleteBoard(menuBoard.slug) && (
                <>
                  <div className="wbx-menu-sep" role="separator" />
                  <MenuButton label={t('whiteboard.page.delete')} icon={<TrashGlyph />} danger onClick={() => setConfirm(menuBoard.slug)} />
                </>
              )}
            </>
          ))}
          {menuGroup && (confirm === `g:${menuGroup.key}` ? (
            <div className="wbx-confirm">
              <p>{(menuGroup.parent
                ? t(menuGroup.empty ? 'whiteboard.explorer.deleteEmptyAsk' : 'whiteboard.explorer.deleteSubFolderAsk').replace('{parent}', findFolder(menuGroup.parent)?.label ?? '')
                : t(menuGroup.subs.length > 0 ? 'whiteboard.explorer.deleteFolderAsk' : menuGroup.empty ? 'whiteboard.explorer.deleteEmptyAsk' : 'whiteboard.explorer.deleteFlatFolderAsk')
              ).replace('{name}', menuGroup.label)}</p>
              <div className="wbx-confirm-actions">
                <button type="button" className="wbx-menu-item" autoFocus onClick={() => setConfirm(null)}>{t('whiteboard.widget.cancel')}</button>
                <button type="button" className="wbx-menu-item wbx-menu-item--danger" onClick={() => { closeMenu(); runGroupRename(menuGroup, null); }}>
                  {t('whiteboard.explorer.deleteFolder')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <MenuButton label={t('whiteboard.explorer.newBoardHere')} icon={<PlusGlyph />} hint="N" autoFocus onClick={() => startNewBoard(menuGroup)} />
              <MenuButton label={t('whiteboard.explorer.newFolderHere')} icon={<FolderGlyph />} hint="⇧N" onClick={() => startNewFolder(menuGroup)} />
              <div className="wbx-menu-sep" role="separator" />
              <MenuButton label={t('whiteboard.explorer.renameGroup')} hint="F2" onClick={() => { setMenu(null); setField({ kind: 'rename-group', key: menuGroup.key }); }} />
              <MenuButton label={t('whiteboard.explorer.moveTo')} more onClick={() => setMenuPage('move')} />
              {!view.searching && menuSiblings.length > 1 && (
                <>
                  <MenuButton
                    label={t('whiteboard.explorer.moveGroupUp')}
                    disabled={menuSiblings[0]?.key === menuGroup.key}
                    onClick={() => { reorderAmong(menuGroup.key, (sibs) => stepGroup(sibs, menuGroup.key, -1)); closeMenu(); }}
                  />
                  <MenuButton
                    label={t('whiteboard.explorer.moveGroupDown')}
                    disabled={menuSiblings[menuSiblings.length - 1]?.key === menuGroup.key}
                    onClick={() => { reorderAmong(menuGroup.key, (sibs) => stepGroup(sibs, menuGroup.key, 1)); closeMenu(); }}
                  />
                </>
              )}
              <div className="wbx-menu-sep" role="separator" />
              <MenuButton label={t('whiteboard.explorer.deleteFolderEllipsis')} icon={<TrashGlyph />} danger onClick={() => setConfirm(`g:${menuGroup.key}`)} />
            </>
          ))}
          </>)}
        </div>,
      )}
    </aside>
  );
}

/** D9: deleting a board other boards use as a design library says who loses their copies. */
function LibraryDeleteLine({ slug }: { slug: string }) {
  const { t } = useI18n();
  const boards = useDesignUsers(slug).data?.boards ?? [];
  if (!boards.length) return null;
  const cards = boards.reduce((n, b) => n + b.cards, 0);
  return (
    <p className="wbx-confirm-warn" data-testid="wb-lib-delete-line">
      {fillLibraryCounts(t('whiteboard.design.lib.deleteLine'), t, boards.length, cards)
        .replace('{list}', boards.map((b) => b.name).join(', '))}
    </p>
  );
}

function Section({ label, icon, action, children }: { label: string; icon?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="wbx-sec">
      <div className="wbx-label">{icon}<span>{label}</span>{action}</div>
      {children}
    </section>
  );
}

function MenuButton({ label, onClick, disabled, danger, icon, autoFocus, hint, indent, tag, more }: {
  label: string; onClick: () => void; disabled?: boolean; danger?: boolean; icon?: ReactNode; autoFocus?: boolean;
  /** Its keyboard shortcut, drawn quiet at the right. */
  hint?: string;
  /** A folder in the "Move to" tree: one step in per level. */
  indent?: number;
  /** A quiet pill at the right ("here" on the folder a board is in). */
  tag?: string;
  /** It opens a page of its own (Move to ›). */
  more?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={danger ? 'wbx-menu-item wbx-menu-item--danger' : 'wbx-menu-item'}
      style={indent ? { paddingLeft: `calc(var(--space-2) + ${indent * 16}px)` } : undefined}
      aria-haspopup={more ? 'menu' : undefined}
      disabled={disabled}
      autoFocus={autoFocus}
      onClick={onClick}
    >
      {icon ?? <span className="wbx-menu-noicon" aria-hidden />}
      <span className="wbx-menu-text">{label}</span>
      {hint && <kbd className="wbx-menu-hint">{hint}</kbd>}
      {tag && <span className="wbx-menu-tag">{tag}</span>}
      {more && <span className="wbx-menu-more" aria-hidden><ChevronRightGlyph /></span>}
    </button>
  );
}

/** One name field: Enter or blur commits, Escape cancels (once: unmounting blurs it too). */
export function InlineField({ initial, label, placeholder, maxLength = 200, onDone, onCancel }: {
  initial: string; label: string; placeholder?: string; maxLength?: number;
  onDone: (value: string) => void; onCancel: () => void;
}) {
  const settled = useRef(false);
  return (
    <input
      className="wbx-field"
      defaultValue={initial}
      autoFocus
      maxLength={maxLength * 2}
      aria-label={label}
      placeholder={placeholder}
      onFocus={(e) => { settled.current = false; e.currentTarget.select(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        if (settled.current) return;
        settled.current = true;
        if (e.key === 'Enter') onDone(e.currentTarget.value);
        else onCancel();
      }}
      onBlur={(e) => {
        if (settled.current) return;
        settled.current = true;
        if (e.currentTarget.value.trim()) onDone(e.currentTarget.value);
        else onCancel();
      }}
    />
  );
}
