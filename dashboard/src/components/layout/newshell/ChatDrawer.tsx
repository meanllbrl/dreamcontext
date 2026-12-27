import { useSuperUnreadCount, useSuperUnreadTotal } from '../../sleepy/super/superUnreadStore';
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { VaultLogo } from '../VaultLogo';
import { ProjectLogoPanel } from './ProjectLogoPanel';
import { StatusMark, UnreadBadge, askRow, markWords, type MarkState } from './StatusMark';
import { AgentAvatar } from '../../agents/AgentAvatar';
import type { EkipMember } from '../../aiteam/teamModel';
import { TeamList, TeamRowButton } from './TeamList';
import { TeamSection } from './TeamSection';
import { GlobalTeamRow } from './GlobalTeamRow';
import { ThreadsRow } from './ThreadsRow';
import type { ManageMembersDetail } from '../../../lib/openAgents';
import { DRAWER_WIDTH_MAX, DRAWER_WIDTH_MIN } from '../../../lib/launcherPrefs';
import type { DrawerIntent } from '../../../lib/drawerIntents';
import { armPointerDrag } from '../../sleepy/tabDrag';
import { anchorScroll, filterProjectRows, hiddenGroupMark, nearestRow, ownMembersOf, projectRowKey, splitHiddenRows, windowDropBefore, windowDropIsNoop, type DrawerChild, type DrawerProjectRow, type SidebarMode } from './drawerModel';
import { BrandMark } from '../../brand/BrandMark';
import type { BoardsEntry } from './boardsFanout';
import { SidebarBoards } from './SidebarBoards';
import { LoadingSkeleton } from '../../common/LoadingSkeleton';
import { KNOWLEDGE_SEARCH_KEY_EVENT, type KnowledgeSearchKey } from '../../../pages/knowledge/knowledgeModel';
import './ChatDrawer.css';
import { HiddenGroupToggle } from './HiddenGroupToggle';

/** Pixels a press must travel before it is a drag, not a click (`tabDrag.ts`'s threshold). */
const DRAG_START_PX = 4;

export interface ChatDrawerProps {
  rows: DrawerProjectRow[];
  width: number;
  /** Floats over the page with a scrim (≤900) or slides from the top (≤600). */
  floating: boolean;
  /** A phone's first screen (≤600 on a phone): the floating drawer takes the full height above
   *  the bottom bar, whether it opened at launch, by the toggle or by back. */
  home?: boolean;
  /** The pointer entered or left the drawer (a hover peek stays open while it is over it). */
  onHover?: (over: boolean) => void;
  onClose(): void;
  onResize(width: number): void;
  onToggleExpanded(name: string): void;
  /** The desktop sidebar's one-open-project rule (wb-sol-panel, option A): a FOLDED project's
   *  header on Chat and Whiteboards goes there and opens only it. Absent (device shells): every
   *  header only folds and unfolds, as before. */
  onEnterProject?(name: string): void;
  onIntent(vault: string, intent: DrawerIntent): void;
  onHistory(): void;
  onRelations(): void;
  onMove(name: string, delta: -1 | 1): void;
  onDrop(name: string, beforeIndex: number): void;
  /** A chat row of `vault` dragged before the row `before` (null = the end). */
  onMoveWindow(vault: string, windowId: string, before: string | null): void;
  onOpenInWindow(name: string): void;
  onCloseProject(name: string): void;
  /** "Remove from app…": asks first, then drops the project from the list (its folder stays). */
  onRemoveProject?(name: string): void;
  /** Projects the owner hid: folded into the "Hidden" group at the bottom (owner 2026-11-14). */
  hidden?: readonly string[];
  /** The eye on a row's hover, or the menu's "Hide project". Absent: hiding is not offered. */
  onHideProject?(name: string): void;
  /** "Show again" on a hidden project: back into the list where it was. */
  onShowProject?(name: string): void;
  /** Sliding away after it stopped being docked (WindowChrome): out of the row, not clickable. */
  leaving?: boolean;
  /** "+" beside Projects: the app's Add Project flow. */
  onNewProject(): void;
  /** Bumped by ⌘N: open the New chat window picker at its row. */
  newWindowNonce: number;
  /** A device shell (`readDeviceShell`): chats only. No New project, Project Relations, Open in
   *  new window, Close project or drag. New window is offered in every project it lists. */
  device?: boolean;
  /** Under the rows, outside the scroll: Mac mode's tunnel puts the notification opt-in and the
   *  connection-log button here (the Sohbetler list's foot before the phone joined the shell). */
  foot?: ReactNode;
  /** A member's on/off switch in an Ekip list: `POST /api/agents/:slug/enabled` in `vault`. */
  onSwitchMember?(vault: string, slug: string, enabled: boolean): Promise<unknown>;
  /** "Üyeleri yönet" from a list (desktop only): the modal in `vault` (null: the project in view);
   *  `create` opens it on New member, `global` with "All projects" picked. */
  onManage?(vault: string | null, opts?: ManageMembersDetail): void;
  /** The Global team window is in front (plan ekip-penceresi-v2, C6): its row reads as current. */
  globalOn?: boolean;
  /** "Threads" (plan threads, Decision 1): the row under Global team opens the Threads window.
   *  Absent: no row. */
  onThreads?(): void;
  /** The Threads window is in front: its row reads as current. */
  threadsOn?: boolean;
  /** The local new shell's ONE sidebar (tek-kenar C3): docked on every page, its body following
   *  the page on screen. Absent: today's chat drawer (device shells). */
  sidebar?: SidebarProps;
}

export interface SidebarProps {
  mode: SidebarMode;
  /** Every project folded (`collapseAll`), so each row carries its end mark: projects and boards modes. */
  navRows: DrawerProjectRow[];
  /** Boards mode: the projects whose boards are shown (the shared expanded set). */
  boardsOpen: readonly string[];
  boards: ReadonlyMap<string, BoardsEntry>;
  /** The project a move is landing out of sight (C2): its row is lit and busy. */
  preparingVault: string | null;
  /** "Search boards…" (boards mode): filters every listed project's boards, the explorer's too. */
  boardQuery: string;
  onBoardQuery(q: string): void;
  /** A project row: the same page in that project (C5). */
  onSwitch(name: string): void;
  /** Another project's board row: that board there (C2 prepare). */
  onOpenBoard(vault: string, slug: string): void;
  onSettings(): void;
  /** The active project's explorer and its New board / New folder portal into these (C4). */
  setBoardsSlot(el: HTMLElement | null): void;
  setBoardsFootSlot(el: HTMLElement | null): void;
  /** The landing project's explorer portals here while its move is out of sight (C2). */
  setBoardsLandingSlot?(el: HTMLElement | null): void;
}

interface Menu { kind: 'project' | 'new' | 'window' | 'new-chat'; name?: string; windowId?: string; chat?: string; x: number; y: number }

/** Which Ekip list is open (the phone's sheet): a project's. */
type TeamOpen = { kind: 'project'; vault: string; x: number; y: number };

/** The stored name of a project's first window (agent-sessions.ts `DEFAULT_WINDOW`): drawn in the
 *  owner's language. */
const STORED_DEFAULT_NAME = 'Chat';

export function ChatDrawer(p: ChatDrawerProps) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [guide, setGuide] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ name: string; over: number } | null>(null);
  /** A chat row being dragged, and where it would land. */
  const [winDrag, setWinDrag] = useState<{ vault: string; id: string; before: string | null } | null>(null);
  /** A window row being renamed in place (the desktop WebView has no `prompt`). */
  const [renaming, setRenaming] = useState<{ vault: string; id: string; value: string } | null>(null);
  /** The project whose logo panel is open. */
  const [editing, setEditing] = useState<string | null>(null);
  /** The open Ekip list (r8-06, r8-12). */
  const [teamOpen, setTeamOpen] = useState<TeamOpen | null>(null);
  /** A phone: the lists are bottom sheets, and nothing is edited there. */
  const phone = !!p.device || !!p.home;
  const renameDone = useRef(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const newRowRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const justDragged = useRef(false);
  /** Where focus was when a menu opened: it goes back there when the menu closes. */
  const opener = useRef<HTMLElement | null>(null);
  const openMenu = (m: Menu) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenu(m);
  };
  const closeMenu = () => {
    setMenu(null);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) requestAnimationFrame(() => back.focus());
  };
  // A menu takes focus on its first item, so the keyboard can use it (⌘N is often pressed from
  // the composer); ↑ ↓ Home End move between items.
  const menuOpen = !!menu;
  const menuKind = menu?.kind;
  useEffect(() => {
    if (menuOpen) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [menuOpen, menuKind]); // the kind too: the project menu swaps to the member list in place
  const onMenuKey = (e: ReactKeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (at - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    items[next].focus();
  };
  // A menu opens at the click point, then is pulled back inside the window (a right-click near
  // the edge of a 390px window would otherwise hang off it).
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    const x = Math.max(pad, Math.min(menu.x, window.innerWidth - r.width - pad));
    const y = Math.max(pad, Math.min(menu.y, window.innerHeight - r.height - pad));
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y });
  }, [menu]);

  // ⌘N: the picker opens under the Projects heading (the New chat window row is gone on desktop).
  const seenNonce = useRef(p.newWindowNonce);
  useEffect(() => {
    if (p.newWindowNonce === seenNonce.current) return;
    seenNonce.current = p.newWindowNonce;
    const r = newRowRef.current?.getBoundingClientRect();
    openMenu({ kind: 'new', x: r ? r.left + 12 : 80, y: r ? r.bottom + 4 : 80 });
  }, [p.newWindowNonce]);

  // A menu closes on Esc or a press outside it, and owns that Esc (the chat must not see it).
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu();
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.ns-drawer-menu')) { opener.current = null; setMenu(null); }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true); };
  }, [menu]);

  /* ── Resize: a guide line follows the pointer; the width is committed on release (D4). ── */
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    const clamp = (x: number) => Math.round(Math.min(DRAWER_WIDTH_MAX, Math.max(DRAWER_WIDTH_MIN, x - left)));
    setGuide(p.width);
    const move = (ev: PointerEvent) => setGuide(clamp(ev.clientX));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuide(null);
      p.onResize(clamp(ev.clientX));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ── Reorder: pointer events, never HTML5 drag-and-drop (WKWebView). ── */
  const startDrag = (e: ReactPointerEvent<HTMLElement>, name: string) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('.ns-dr-act'))) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let dragging = false;
    let over = -1;
    const rowsEls = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-drawer-project]:not([data-hidden-project])') ?? []);
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START_PX) return;
      dragging = true;
      const els = rowsEls();
      over = els.findIndex((el) => ev.clientY < el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
      if (over < 0) over = els.length;
      setDrag({ name, over });
    };
    const end = (drop: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      setDrag(null);
      if (!dragging) return;
      // `over` counts the LIST's rows (a hidden project is no target): hand over its place in
      // the full order, which is what the window's order holds.
      if (drop) {
        const before = listRef.current[over]?.name;
        const at = before === undefined ? p.rows.length : p.rows.findIndex((r) => r.name === before);
        p.onDrop(name, at < 0 ? p.rows.length : at);
      }
      // The click that ends a drag is not a toggle; nothing outside this row is ever held back.
      justDragged.current = true;
      setTimeout(() => { justDragged.current = false; }, 0);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  /* ── A chat row among its project's chat rows: the surface's own gesture (`tabDrag.ts`). Its
     click is swallowed after a drop, so a drag never opens the row. Super Agent and team rows
     have no handler and are no target; a project in another OS window saves its own order. ── */
  const startWindowDrag = (e: ReactPointerEvent<HTMLElement>, row: DrawerProjectRow, id: string) => {
    if (e.button !== 0 || e.ctrlKey || row.otherWindow) return;
    const ids = windowIds(row);
    if (ids.length < 2) return;
    const el = e.currentTarget;
    // Two chats side by side are one window: their rows move, and are measured, as one block.
    const measure = () => {
      const out: { id: string; top: number; height: number }[] = [];
      for (const r of Array.from(el.closest('.ns-dr-children')?.querySelectorAll<HTMLElement>('[data-window-id]') ?? [])) {
        const { top, bottom, height } = r.getBoundingClientRect();
        const last = out[out.length - 1];
        if (last && last.id === r.dataset.windowId) last.height = bottom - last.top;
        else out.push({ id: r.dataset.windowId ?? '', top, height });
      }
      return out;
    };
    let before: string | null = id;
    armPointerDrag({ pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY }, el, {
      win: window,
      onBegin: () => setWinDrag({ vault: row.name, id, before: id }),
      onFrame: (_x, y) => {
        const over = windowDropBefore(measure(), y);
        if (over === before) return;
        before = over;
        setWinDrag({ vault: row.name, id, before: over });
      },
      onEnd: (drop, _x, y) => {
        setWinDrag(null);
        // A row that left the drawer while held (⌘B, its last tab closed) has nothing to measure.
        if (!drop || !el.isConnected) return;
        const at = windowDropBefore(measure(), y);
        if (!windowDropIsNoop(ids, id, at)) p.onMoveWindow(row.name, id, at);
      },
    });
  };

  const onRowKey = (e: ReactKeyboardEvent, name: string) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    p.onMove(name, e.key === 'ArrowUp' ? -1 : 1);
  };

  /** The Projects header's search (owner 2026-11-03): null = closed; while it holds a query the
   *  list is filtered and project drag is off (a drop index would point into the full list). */
  const [search, setSearch] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = !!search?.trim();
  // ONE row reads as the place on screen: while a window of its own (Global team, Threads) is in
  // front that is its own row, never the active project (whose `active` still drives the drawer's
  // behaviour) nor any row under it.
  const ownWindowOn = p.globalOn === true || p.threadsOn === true;
  const litOf = (row: DrawerProjectRow): boolean => row.active && !ownWindowOn;
  const unlit = (c: DrawerChild): DrawerChild => (ownWindowOn && 'selected' in c && c.selected ? { ...c, selected: false, ...(c.kind === 'team' ? { openSlug: undefined } : {}) } as DrawerChild : c);
  // A search reaches every project, hidden ones too, in one flat list.
  // The projects and boards modes list the same projects, every one folded with its mark.
  const listRows = p.sidebar && p.sidebar.mode !== 'chat' ? p.sidebar.navRows : p.rows;
  const split = splitHiddenRows(listRows, p.hidden ?? []);
  const shownRows = searching ? filterProjectRows(listRows, search!) : split.shown;
  const hiddenRows = searching ? [] : split.hidden;
  const listRef = useRef<DrawerProjectRow[]>(shownRows);
  listRef.current = shownRows;
  const hiddenSet = new Set(p.hidden ?? []);
  /** The Hidden group: closed by default; it opens by itself when the project on screen is in it. */
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const hiddenActive = hiddenRows.some((r) => r.active);
  useEffect(() => { if (hiddenActive) setHiddenOpen(true); }, [hiddenActive]);
  useEffect(() => { if (search !== null) searchRef.current?.focus(); }, [search !== null]);

  /** One project row with its children; `inGroup` = drawn inside the Hidden group (no drag). */
  const projectRow = (row: DrawerProjectRow, i: number, inGroup: boolean) => (
          <div key={row.name} className="ns-dr-project" data-drawer-project={row.name}
            data-menu-open={menu?.kind === 'new-chat' && menu.name === row.name ? 'true' : undefined}
            data-hidden-project={inGroup ? row.name : undefined}
            data-open={accordion && row.expanded ? 'true' : undefined}
            data-drop-before={!inGroup && drag && drag.over === i && drag.name !== row.name ? 'true' : undefined}
            data-dragging={drag?.name === row.name ? 'true' : undefined}>
            {/* Sibling buttons, never one inside the other: the row's own toggle (name, notes, mark),
                "+" and "⋯". The rest of the row (the gaps) toggles on a pointer click. */}
            <ProjectRowShell row={row} className={`ns-dr-row ns-dr-proj${litOf(row) ? ' is-cur' : ''}`}
              onPointerDown={p.device ? undefined : (e) => { if (!searching && !inGroup) startDrag(e, row.name); }}
              onClick={(e) => {
                if (justDragged.current || (e.target instanceof Element && e.target.closest('button'))) return;
                if (accordion) headerPress(row, e.currentTarget); else p.onToggleExpanded(row.name);
              }}
              onContextMenu={(e) => { e.preventDefault(); openMenu({ kind: 'project', name: row.name, x: e.clientX, y: e.clientY }); }}>
              {(words) => (<>
              <button type="button" className="ns-dr-toggle" aria-expanded={row.expanded} data-testid="drawer-project-row"
                aria-label={words ? `${[row.name, row.otherWindow ? t('shell.drawer.otherWindow') : '', row.asleep ? t('shell.drawer.asleep') : ''].filter(Boolean).join(', ')} (${words})` : undefined}
                title={words ? `${row.name} (${words})` : undefined}
                onClick={(e) => { if (justDragged.current) return; if (accordion) headerPress(row, e.currentTarget); else p.onToggleExpanded(row.name); }}
                onKeyDown={(e) => headerKey(e, row, row.expanded)}>
                {(accordion || (!!sb && !p.device && mode === 'chat')) && <Chevron open={row.expanded} />}
                <span className="ns-dr-pic">
                  {row.logo
                    ? <VaultLogo key={row.logoStamp} name={row.name} hasLogo={row.logo} stamp={row.logoStamp} size={18} />
                    : <span className="ns-dr-initial" aria-hidden="true">{row.name.slice(0, 1).toUpperCase()}</span>}
                </span>
                <span className="ns-dr-t">{row.name}</span>
                {row.otherWindow && <span className="ns-dr-note">{t('shell.drawer.otherWindow')}</span>}
                {row.asleep && <span className="ns-dr-note">{t('shell.drawer.asleep')}</span>}
                {/* Folded, the ONE mark of everything it hides (option A); open, the rows carry theirs. */}
                <ProjectMark row={row} />
              </button>
              {/* Over the row's end on hover or keyboard focus (always on a finger): "+" opens a new Claude
                  window at once (a member's window: the chevron on New chat, or the Team rows), "⋯" the project's menu. */}
              <span className="ns-dr-acts">
                <button type="button" className="ns-dr-act ns-dr-add" aria-label={`${t('shell.drawer.newWindow')}: ${row.name}`} title={t('shell.drawer.newWindow')}
                  data-testid="drawer-project-add"
                  onClick={(e) => { e.stopPropagation(); pick(row.name, { kind: 'new-window' }); }}>
                  <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg>
                </button>
                <button type="button" className="ns-dr-act ns-dr-more" aria-label={`${t('shell.drawer.projectMore')}: ${row.name}`} title={t('shell.drawer.projectMore')}
                  data-testid="drawer-project-more" aria-haspopup="menu"
                  onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openMenu({ kind: 'project', name: row.name, x: r.left, y: r.bottom + 4 }); }}>
                  <svg className="ns-dr-ico ns-dr-ico--fill" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>
                </button>
              </span>
              </>)}
            </ProjectRowShell>
            {/* Open but not on screen = the project a move is landing in (the accordion opens it at
                once). A press on its rows is a move into it, never input that cancels the move:
                cancelled, the project folds under the pointer and the click lands back in A. */}
            {row.expanded && <div className="ns-dr-children" data-testid="drawer-project-body" data-move={row.active ? undefined : 'true'}>{row.children.map((c) => child(row, c))}</div>}
          </div>
  );

  /* ── The single sidebar (tek-kenar C3) ── */
  const sb = p.sidebar;
  const mode: SidebarMode = sb?.mode ?? 'chat';
  const navMode = !!sb && mode !== 'chat';
  /** Whiteboards on the desktop sidebar: one project open (wb-sol-panel; Chat keeps its own, owner 2026-11-24). A folded
   *  header enters its project; the open project's header only folds and unfolds. */
  const accordion = !!sb && !p.device && !!p.onEnterProject && mode === 'boards';
  // The content lists (Whiteboards, Knowledge) carry no project marks: a red count there has no
  // answer on that page (the banner and the Chat list still show it), uye-yanlis-acik 2026-11-26.
  const quietMarks = mode === 'boards' || mode === 'knowledge';
  /** A header press under the accordion: the project on screen folds or unfolds, any other is entered. */
  const headerPress = (row: DrawerProjectRow, el: Element) => {
    if (row.active) {
      // A move to another project still landing: the press ends it (switchTo's own rule) and the
      // open set falls back to this project; otherwise it only folds or unfolds.
      if (sb?.preparingVault && sb.preparingVault !== row.name) sb.onSwitch(row.name);
      else p.onToggleExpanded(row.name);
      return;
    }
    // WebKit never focuses a clicked button: the pressed header keeps focus.
    const own = el.closest('.ns-dr-proj')?.querySelector<HTMLElement>('.ns-dr-toggle');
    if (own && document.activeElement !== own) own.focus({ preventScroll: true });
    p.onEnterProject?.(row.name);
    if (p.floating) p.onClose();
  };
  /** ← folds and → unfolds the open project's header (its `aria-expanded`); ⌥↑/⌥↓ still move it. */
  const headerKey = (e: ReactKeyboardEvent, row: DrawerProjectRow, open: boolean) => {
    // Not while a project search holds the keys, nor while another project's move is landing.
    const landing = !!sb?.preparingVault && sb.preparingVault !== row.name;
    if (accordion && row.active && !searching && !landing && !e.altKey && ((e.key === 'ArrowLeft' && open) || (e.key === 'ArrowRight' && !open))) {
      e.preventDefault();
      p.onToggleExpanded(row.name);
      return;
    }
    if (!searching) onRowKey(e, row.name);
  };
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const spacerTopRef = useRef<HTMLDivElement | null>(null);
  const spacerBottomRef = useRef<HTMLDivElement | null>(null);
  /** Anchor layer: the clicked row's key and on-screen y, kept until the move lands. */
  const anchor = useRef<{ key: string; y: number; target: string; until: number } | null>(null);
  const activeName = (sb?.navRows ?? p.rows).find((r) => r.active)?.name ?? null;
  const setSpacers = (top: number, bottom: number) => {
    if (spacerTopRef.current) spacerTopRef.current.style.height = `${top}px`;
    if (spacerBottomRef.current) spacerBottomRef.current.style.height = `${bottom}px`;
  };
  const remember = (el: Element | null, target: string) => {
    const row = el?.closest<HTMLElement>('[data-row-key]');
    if (!row) return;
    // The clicked row holds focus from the click on: WebKit never focuses a clicked button, so
    // focus would fall to body when A (where it was) goes inert at activation.
    const own = row.matches('button') ? row : row.querySelector<HTMLElement>('.ns-dr-toggle');
    if (own && document.activeElement !== own) own.focus({ preventScroll: true });
    anchor.current = { key: row.dataset.rowKey ?? '', y: row.getBoundingClientRect().top, target, until: Date.now() + 2500 };
  };
  /** Puts the anchored row back under the pointer and focuses it. True once done. */
  const correct = (): boolean => {
    const a = anchor.current;
    const sc = scrollRef.current;
    if (!a || !sc || activeName !== a.target) return false;
    const found = Array.from(sc.querySelectorAll<HTMLElement>(`[data-row-key="${CSS.escape(a.key)}"]`)).map((el) => ({ el, top: 0 }));
    setSpacers(0, 0);
    for (const f of found) f.top = f.el.getBoundingClientRect().top;
    const best = nearestRow(found, a.y);
    if (!best) {
      // Filtered away: focus the active project's row.
      sc.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(projectRowKey(a.target))}"] .ns-dr-toggle`)?.focus({ preventScroll: true });
      return false;
    }
    const r = anchorScroll({ scrollTop: sc.scrollTop, rowTop: best.top, wantTop: a.y, max: sc.scrollHeight - sc.clientHeight });
    setSpacers(r.spacerTop, r.spacerBottom);
    sc.scrollTop = r.scrollTop;
    const focusEl = best.el.matches('button') ? best.el : best.el.querySelector<HTMLElement>('.ns-dr-toggle, .wbx-row-open, button');
    focusEl?.focus({ preventScroll: true });
    return true;
  };
  // The swap happens in the activation commit: correct in its layout effect, and again (before
  // paint, a MutationObserver's microtask) when the active explorer's rows arrive a commit later.
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a || activeName !== a.target) return undefined;
    correct();
    const sc = scrollRef.current;
    if (!sc || typeof MutationObserver === 'undefined') { anchor.current = null; return undefined; }
    const mo = new MutationObserver(() => { if (anchor.current) correct(); });
    mo.observe(sc, { childList: true, subtree: true });
    const stop = () => { mo.disconnect(); anchor.current = null; };
    const timer = window.setTimeout(stop, 600);
    sc.addEventListener('wheel', stop, { once: true, passive: true });
    sc.addEventListener('pointerdown', stop, { once: true });
    return () => { window.clearTimeout(timer); mo.disconnect(); sc.removeEventListener('wheel', stop); sc.removeEventListener('pointerdown', stop); };
  }, [activeName]); // eslint-disable-line react-hooks/exhaustive-deps -- once per activation
  // While the move is out of sight the owner may scroll the column: the row's y follows it. The
  // spacer goes on his next wheel, and when the mode changes.
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return undefined;
    const onScroll = () => {
      const a = anchor.current;
      if (!a || activeName === a.target) return;
      if (Date.now() > a.until) { anchor.current = null; return; }
      const row = sc.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(a.key)}"]`);
      if (row) a.y = row.getBoundingClientRect().top;
    };
    const onWheel = () => { if (!anchor.current) setSpacers(0, 0); };
    sc.addEventListener('scroll', onScroll, { passive: true });
    sc.addEventListener('wheel', onWheel, { passive: true });
    return () => { sc.removeEventListener('scroll', onScroll); sc.removeEventListener('wheel', onWheel); };
  }, [activeName]);
  useEffect(() => { if (!anchor.current) setSpacers(0, 0); }, [mode]);

  /* ── The open project's height (wb-sol-panel D4): its body scrolls inside itself, capped so
     every other header stays in the column; with so many projects that they fill half of it, the
     body keeps half and the column scrolls, the open header sticking to its top. Measured: the
     column less everything but the body, on every render and every resize of the column. ── */
  const fitOpen = () => {
    const sc = scrollRef.current;
    if (!sc) return;
    const body = sc.querySelector<HTMLElement>('.ns-dr-project[data-open] > :not(.ns-dr-proj)');
    sc.querySelectorAll<HTMLElement>('[data-open-body]').forEach((el) => {
      if (el !== body) { el.style.maxHeight = ''; delete el.dataset.openBody; }
    });
    if (!accordion || !body) return;
    body.dataset.openBody = 'true';
    // The rows' own extent (scrollHeight never reads below the column, which would freeze the cap).
    const first = sc.firstElementChild?.getBoundingClientRect();
    const last = sc.lastElementChild?.getBoundingClientRect();
    const cs = getComputedStyle(sc);
    const rows = first && last ? last.bottom - first.top : 0;
    const rest = rows + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) - body.offsetHeight;
    const cap = Math.max(Math.round(sc.clientHeight / 2), sc.clientHeight - rest);
    body.style.maxHeight = `${cap}px`;
  };
  useLayoutEffect(fitOpen);
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc || !accordion || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => fitOpen());
    ro.observe(sc);
    return () => ro.disconnect();
  }, [accordion]); // eslint-disable-line react-hooks/exhaustive-deps -- fitOpen reads refs only

  /** A project row in the projects and boards modes: one click lands on the same page there. */
  const navRow = (row: DrawerProjectRow, i: number, inGroup: boolean) => {
    if (!sb) return null;
    const busy = sb.preparingVault === row.name;
    // Under the accordion the open set alone decides (the project on screen can be folded); a
    // folded header's press opens its row at once, while the move lands out of sight.
    const boardsOpen = mode === 'boards' && (accordion ? sb.boardsOpen.includes(row.name) : (row.active || sb.boardsOpen.includes(row.name)));
    const entry = sb.boards.get(row.name);
    /** Under the accordion, the project a move is landing: its row shows its own explorer. */
    const landing = accordion && !row.active && busy && !!sb.setBoardsLandingSlot;
    const count = mode === 'boards' && !boardsOpen && entry?.state === 'ok' ? entry.boards.length : null;
    // The project on screen: a press ends a pending prepare (switchTo's own rule), nothing else.
    const go = (el: Element) => { if (accordion) { headerPress(row, el); return; } if (row.active) { sb.onSwitch(row.name); return; } remember(el, row.name); sb.onSwitch(row.name); if (p.floating) p.onClose(); };
    return (
      <div key={row.name} className="ns-dr-project" data-drawer-project={row.name}
        data-hidden-project={inGroup ? row.name : undefined}
        data-open={accordion && boardsOpen ? 'true' : undefined}
        data-drop-before={!inGroup && drag && drag.over === i && drag.name !== row.name ? 'true' : undefined}
        data-dragging={drag?.name === row.name ? 'true' : undefined}>
        {/* A drag-reorder started on a project row is a move too (`data-move`): it never cancels a
            prepare. A right-click (menu) is input and does. */}
        <ProjectRowShell row={row} quiet={quietMarks} className={`ns-dr-row ns-dr-proj${litOf(row) || busy ? ' is-cur' : ''}`}
          data-row-key={projectRowKey(row.name)} data-move="true" aria-busy={busy ? true : undefined}
          onPointerDown={(e) => { if (!searching && !inGroup) startDrag(e, row.name); }}
          onClick={(e) => {
            if (justDragged.current || (e.target instanceof Element && e.target.closest('button'))) return;
            go(e.currentTarget);
          }}
          onContextMenu={(e) => { e.preventDefault(); openMenu({ kind: 'project', name: row.name, x: e.clientX, y: e.clientY }); }}>
          {(words) => (<>
            {mode === 'boards' && !accordion && !row.active && (
              <button type="button" className="ns-dr-act ns-sb-chev" aria-expanded={boardsOpen} data-testid="sidebar-boards-chevron"
                aria-label={row.name} onClick={(e) => { e.stopPropagation(); p.onToggleExpanded(row.name); }}>
                <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d={boardsOpen ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'} /></svg>
              </button>
            )}
            <button type="button" className="ns-dr-toggle" data-testid="sidebar-project-row" data-move="true"
              aria-current={litOf(row) ? 'true' : undefined}
              aria-label={`${[row.name, row.otherWindow ? t('shell.drawer.otherWindow') : '', row.asleep ? t('shell.drawer.asleep') : ''].filter(Boolean).join(', ')}${words ? ` (${words})` : ''}`}
              title={words ? `${row.name} (${words})` : row.name}
              aria-expanded={accordion ? boardsOpen : undefined}
              onClick={(e) => { if (!justDragged.current) go(e.currentTarget); }}
              onKeyDown={(e) => headerKey(e, row, boardsOpen)}>
              {accordion && <Chevron open={boardsOpen} />}
              <span className="ns-dr-pic">
                {row.logo
                  ? <VaultLogo key={row.logoStamp} name={row.name} hasLogo={row.logo} stamp={row.logoStamp} size={18} />
                  : <span className="ns-dr-initial" aria-hidden="true">{row.name.slice(0, 1).toUpperCase()}</span>}
              </span>
              <span className="ns-dr-t">{row.name}</span>
              {count !== null && <span className="ns-sb-count" data-testid="sidebar-board-count">{count}</span>}
              {row.otherWindow && <span className="ns-dr-note">{t('shell.drawer.otherWindow')}</span>}
              {row.asleep && <span className="ns-dr-note">{t('shell.drawer.asleep')}</span>}
              <ProjectMark row={row} quiet={quietMarks} />
            </button>
            <span className="ns-dr-acts">
              <button type="button" className="ns-dr-act ns-dr-more" aria-label={`${t('shell.drawer.projectMore')}: ${row.name}`} title={t('shell.drawer.projectMore')}
                data-testid="drawer-project-more" aria-haspopup="menu"
                onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openMenu({ kind: 'project', name: row.name, x: r.left, y: r.bottom + 4 }); }}>
                <svg className="ns-dr-ico ns-dr-ico--fill" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="12.5" cy="8" r="1.2" /></svg>
              </button>
            </span>
          </>)}
        </ProjectRowShell>
        {mode === 'knowledge' && row.active && <div className="ns-sb-explorer" ref={sb.setBoardsSlot} data-testid="sidebar-explorer" />}
        {/* The open project's body is its real explorer, never a flat list that turns into
            folders a moment later (owner, 3 Ara): the active project's, or, under the accordion,
            the landing project's (inert until its move lands). An empty slot shows the list's
            skeleton, which stays invisible for its first moment, so a warm project shows nothing. */}
        {boardsOpen && (row.active || landing
          ? (<>
              <div className="ns-sb-explorer" ref={row.active ? sb.setBoardsSlot : sb.setBoardsLandingSlot}
                inert={!row.active} data-landing={row.active ? undefined : 'true'} data-testid={row.active ? 'sidebar-explorer' : 'sidebar-explorer-landing'} />
              <div className="ns-sb-explorer-wait"><LoadingSkeleton shape="list" label={t('common.loading')} /></div>
            </>)
          : <SidebarBoards vault={row.name} entry={entry} query={sb.boardQuery}
              onOpen={(slug, el) => { remember(el, row.name); sb.onOpenBoard(row.name, slug); if (p.floating) p.onClose(); }} />)}
      </div>
    );
  };

  const pick = (vault: string, intent: DrawerIntent) => {
    p.onIntent(vault, intent);
    if (p.floating) p.onClose();
  };

  /** A project's Ekip row (r8-05). On the desktop it opens the Team window (plan
   *  ai-team-alt-ekranlar, Decision 1); with no member yet it reads "Ekip · Ekip kur" and the
   *  window opens on its empty state. A phone keeps its bottom sheet. */
  const teamRow = (c: Extract<DrawerChild, { kind: 'team' }>) => (phone && c.members.length === 0 ? null : !phone ? (
    <TeamSection key="team" members={c.members} vault={c.vault} label={t('drawer.team.row')}
      openSlug={c.openSlug ?? null} className="ns-dr-child" testid="drawer-team-row"
      onOpenTeam={() => p.onManage?.(c.vault)} />
  ) : (
    <TeamRowButton key="team" members={c.members} count={c.count} asking={c.asking} label={t('drawer.team.row')}
      selected={c.selected} className="ns-dr-child" testid={p.device ? 'phone-team-row' : 'drawer-team-row'} vault={c.vault}
      expanded={teamOpen?.vault === c.vault}
      onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTeamOpen({ kind: 'project', vault: c.vault, x: r.right + 8, y: r.top }); }} />
  ));

  /** A project's members for the New window menu: its Ekip list (its own, then the members of
   *  all projects), folded or open (a folded row keeps them beside its mark). */
  const newChatMembers = (row: DrawerProjectRow): EkipMember[] => ownMembersOf(row).filter((m) => m.enabled);

  const teamOf = (vault: string): EkipMember[] => {
    const row = p.rows.find((r) => r.name === vault);
    return row ? ownMembersOf(row) : [];
  };

  /** The member's stage, its one conversation, in the project it is opened for. */
  const openMember = (vault: string, m: Pick<EkipMember, 'slug' | 'title'>) => {
    setTeamOpen(null);
    pick(vault, { kind: 'member', slug: m.slug, title: m.title });
  };

  const child = (row: DrawerProjectRow, c0: DrawerChild) => {
    // With the Global team or the Threads window in front, no project chat reads as the one on screen.
    const c = unlit(c0);
    if (c.kind === 'super') {
      return (
        <SuperRow key="super" vault={row.name} selected={c.selected} on={c.on} working={c.working} asking={c.asking} waiting={c.waiting} label={t('shell.drawer.superAgent')}
          onPick={() => pick(row.name, { kind: 'super' })} />
      );
    }
    if (c.kind === 'team') return teamRow(c);
    if (c.kind === 'chat') {
      const title = c.title || t('shell.drawer.untitled');
      return (
        <div key={`c-${c.id}`} className={`ns-dr-chat${c.windowId ? ' is-nested' : ''}${c.closable ? ' is-closable' : ''}`}>
          <button type="button" className={`ns-dr-row ns-dr-child ns-dr-chatrow${c.selected ? ' is-sel' : ''}`}
            data-testid="drawer-chat-row" data-chat-id={c.id} data-state={c.state} data-flagged={c.flagged ? 'true' : undefined}
            disabled={c.offline} data-offline={c.offline ? 'true' : undefined}
            onClick={() => pick(row.name, { kind: 'open-chat', row: c.row })}>
            <span className="ns-dr-cdot" data-state={c.state} aria-hidden="true" />
            <span className="ns-dr-t">{title}</span>
            <span className="ns-dr-cstate">
              {t(c.state === 'asking' ? 'handsfree.mac.state.asking' : c.state === 'working' ? 'handsfree.mac.state.working' : 'handsfree.mac.state.idle')}
              {c.flagged && c.state !== 'asking' ? `, ${t('super.unread.count').replace('{n}', '1')}` : ''}
            </span>
            {c.flagged && c.state !== 'asking' && <UnreadBadge />}
          </button>
          {c.closable && (
            // Closing ends the chat's process: the surface asks first for one mid-turn or asking.
            <button type="button" className="ns-dr-cclose" data-testid="drawer-chat-close"
              aria-label={t('shell.drawer.closeChat').replace('{title}', () => title)}
              onClick={() => p.onIntent(row.name, { kind: 'close-chat', id: c.id })}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
            </button>
          )}
        </div>
      );
    }
    if (c.kind === 'new-chat') {
      // No row of its own (owner 2026-11-15): it left a gap when hidden and pushed Team down when shown.
      // The header's "+" and the chevron beside it do the job.
      return null;
    }
    const label = c.name === STORED_DEFAULT_NAME ? t('shell.windows.defaultName') : c.name;
    const rowKey = c.chat ?? c.id;
    if (renaming && renaming.vault === row.name && renaming.id === rowKey) {
      // Enter or a click away keeps the name; Esc, or a blank name, leaves it as it was.
      const finish = (keep: boolean) => {
        if (renameDone.current) return;
        renameDone.current = true;
        const value = renaming.value.trim();
        setRenaming(null);
        if (keep && value && value !== c.name) p.onIntent(row.name, c.chat ? { kind: 'rename-chat', chat: c.chat, name: value } : { kind: 'rename-window', windowId: c.id, name: value });
      };
      return (
        <div key={`w-${rowKey}`} className="ns-dr-row ns-dr-child ns-dr-win is-renaming">
          <input className="ns-dr-rename" autoFocus value={renaming.value} maxLength={60}
            aria-label={t('shell.windows.rename')} data-testid="drawer-window-rename"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); finish(true); }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
            }}
            onBlur={() => finish(true)} />
        </div>
      );
    }
    const openWindowMenu = (x: number, y: number) => openMenu({ kind: 'window', name: row.name, windowId: c.id, chat: c.chat, x, y });
    const close = () => p.onIntent(row.name, c.chat ? { kind: 'end-chat', chat: c.chat, windowId: c.id } : { kind: 'close-window', windowId: c.id });
    const dragHere = winDrag?.vault === row.name ? winDrag : null;
    const order = windowIds(row);
    const landing = dragHere && !windowDropIsNoop(order, dragHere.id, dragHere.before);
    const mark: MarkState = { asking: c.asking, working: c.working > 0, unread: c.flagged };
    const words = markWords(t, mark);
    return (
      <div key={`w-${rowKey}`} className="ns-dr-chat ns-dr-tab">
      <button type="button" className={`ns-dr-row ns-dr-child ns-dr-win${c.selected ? ' is-sel' : ''}`}
        data-testid="drawer-window-row" data-window-id={c.id} data-chat={c.chat} data-beside={c.beside} aria-haspopup="menu" {...askRow(mark.asking)}
        title={words ? `${label} (${words})` : label} aria-label={words ? `${label} (${words})` : undefined}
        data-dragging={dragHere?.id === c.id ? 'true' : undefined}
        data-drop-before={landing && dragHere.before === c.id ? 'true' : undefined}
        data-drop-after={landing && dragHere.before === null && order[order.length - 1] === c.id ? 'true' : undefined}
        onPointerDown={(e) => startWindowDrag(e, row, c.id)}
        onClick={() => pick(row.name, { kind: 'open-window', windowId: c.id, ...(c.chat ? { chat: c.chat } : {}) })}
        onContextMenu={(e) => { e.preventDefault(); openWindowMenu(e.clientX, e.clientY); }}
        onKeyDown={(e) => {
          // The keyboard's way to the same menu, and F2 to rename (the desktop convention).
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            openWindowMenu(r.left + 24, r.bottom);
          } else if (e.key === 'F2') {
            e.preventDefault();
            renameDone.current = false;
            setRenaming({ vault: row.name, id: rowKey, value: c.name === STORED_DEFAULT_NAME ? label : c.name });
          }
        }}>
        {c.shell && <span className="ns-dr-shell" aria-label={t('shell.drawer.terminal')}>&gt;_</span>}
        <span className="ns-dr-t">{label}</span>
        <StatusMark {...mark} />
      </button>
      {/* A tab's own ✕ (hover or focus); it takes the end mark's place. A turn still running asks first. */}
      <button type="button" className="ns-dr-cclose" data-testid="drawer-window-close" tabIndex={-1}
        aria-label={t('shell.drawer.closeChat').replace('{title}', () => label)} title={t('shell.windows.close')} onClick={close}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
      </button>
      </div>
    );
  };

  return (
    <aside className="ns-drawer" data-floating={p.floating ? 'true' : undefined} data-home={p.floating && p.home ? 'true' : undefined} data-leaving={p.leaving ? 'true' : undefined}
      inert={p.leaving || undefined} style={{ width: p.floating ? undefined : p.width }}
      ref={rootRef} aria-label={sb ? t('shell.sidebar.label') : t('shell.drawer.projects')} data-testid="chat-drawer"
      data-sidebar={sb ? 'true' : undefined} data-mode={sb ? mode : undefined}
      onMouseEnter={() => p.onHover?.(true)} onMouseLeave={() => p.onHover?.(false)}>
      {sb && (
        <div className="ns-sb-head" data-testid="sidebar-brand">
          <BrandMark size={18} />
          <span className="ns-sb-word">dream<span>context</span></span>
        </div>
      )}
      {sb && mode === 'boards' && (
        <label className="ns-sb-search">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.2" /><path d="M10.2 10.2l3.3 3.3" /></svg>
          <input type="search" value={sb.boardQuery} placeholder={t('whiteboard.switcher.search')} aria-label={t('whiteboard.switcher.search')}
            data-testid="sidebar-board-search" onChange={(e) => sb.onBoardQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && sb.boardQuery) { e.preventDefault(); e.stopPropagation(); sb.onBoardQuery(''); } }} />
        </label>
      )}
      {sb && mode === 'knowledge' && (
        <label className="ns-sb-search">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.2" /><path d="M10.2 10.2l3.3 3.3" /></svg>
          <input type="search" value={sb.boardQuery} placeholder={t('knowledge.searchPages')} aria-label={t('knowledge.searchPages')}
            data-testid="sidebar-knowledge-search" onChange={(e) => sb.onBoardQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && sb.boardQuery) { e.preventDefault(); e.stopPropagation(); sb.onBoardQuery(''); return; }
              // The hit list lives in the page's explorer: ↑ ↓ Enter travel there.
              if (sb.boardQuery && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent<KnowledgeSearchKey>(KNOWLEDGE_SEARCH_KEY_EVENT, { detail: { key: e.key, shift: e.shiftKey } }));
              }
            }} />
          {!sb.boardQuery && <kbd className="ns-sb-kbd" aria-hidden="true">⌘K</kbd>}
        </label>
      )}
      <div className="ns-dr-scroll" ref={scrollRef} data-scroll-frame="true" data-accordion={accordion ? 'true' : undefined}>
        <div className="ns-sb-spacer" ref={spacerTopRef} aria-hidden="true" />
        {!navMode && (<>
        {p.device && (
        <button type="button" className="ns-dr-row ns-dr-entry" data-testid="drawer-new-window"
          onClick={(e) => openMenu({ kind: 'new', x: e.clientX, y: e.clientY })}>
          <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13h3l7-7-3-3-7 7v3zM9 4l3 3" /></svg>
          <span className="ns-dr-t">{t('shell.drawer.newWindow')}</span>
        </button>
        )}
        {!p.device && (
        <button type="button" className="ns-dr-row ns-dr-entry" data-testid="drawer-new-project-row" onClick={p.onNewProject}>
          <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11zM8 7.8v3M6.5 9.3h3" /></svg>
          <span className="ns-dr-t">{t('shell.drawer.newProject')}</span>
        </button>
        )}
        <button type="button" className="ns-dr-row ns-dr-entry" data-testid="drawer-history" onClick={p.onHistory}>
          <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5M8 5v3l2 1.5" /></svg>
          <span className="ns-dr-t">{t('shell.drawer.history')}</span>
        </button>
        {!p.device && (
        <button type="button" className="ns-dr-row ns-dr-entry" data-testid="drawer-relations" onClick={p.onRelations}>
          <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="4" r="1.8" /><circle cx="12" cy="4" r="1.8" /><circle cx="8" cy="12" r="1.8" /><path d="M5.6 4h4.8M5 5.4l2.2 5M11 5.4l-2.2 5" /></svg>
          <span className="ns-dr-t">{t('shell.drawer.relations')}</span>
        </button>
        )}
        {!p.device && p.onManage && (
          <GlobalTeamRow count={ownMembersOf(p.rows.find((r) => r.active) ?? { children: [] }).filter((m) => m.global).length}
            current={p.globalOn === true} onOpen={() => p.onManage?.(null, { section: 'global' })} />
        )}
        {p.onThreads && (
          <ThreadsRow current={p.threadsOn === true} onOpen={() => { p.onThreads?.(); if (p.floating) p.onClose(); }} />
        )}
        </>)}

        <div ref={newRowRef} className="ns-dr-sec" data-searching={search !== null ? 'true' : undefined}>
          {search === null ? <span>{t('shell.drawer.projects')}</span> : (
            <input ref={searchRef} type="search" className="ns-dr-search" data-testid="drawer-project-search" value={search}
              placeholder={t('shell.drawer.searchProjects')} aria-label={t('shell.drawer.searchProjects')}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSearch(null); } }}
              onBlur={() => { if (!search) setSearch(null); }} />
          )}
          <span className="ns-dr-sec-acts">
            <button type="button" className="ns-dr-sec-add" aria-label={t('shell.drawer.searchProjects')} title={t('shell.drawer.searchProjects')}
              aria-pressed={search !== null} data-testid="drawer-project-search-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setSearch((v) => (v === null ? '' : null))}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.2" /><path d="M10.2 10.2l3.3 3.3" /></svg>
            </button>
            {!p.device && (
            <button type="button" className="ns-dr-sec-add" aria-label={t('shell.drawer.newProject')} title={t('shell.drawer.newProject')}
              data-testid="drawer-new-project" onClick={p.onNewProject}>+</button>
            )}
          </span>
        </div>
        {searching && shownRows.length === 0 && <div className="ns-dr-empty" data-testid="drawer-project-nomatch">{t('shell.drawer.noProjectMatch')}</div>}
        {shownRows.map((row, i) => (navMode ? navRow(row, i, false) : projectRow(row, i, false)))}
        {drag && drag.over >= shownRows.length && <div className="ns-dr-drop-end" aria-hidden="true" />}
        {hiddenRows.length > 0 && (
          <div className="ns-dr-hidden" data-open={hiddenOpen ? 'true' : undefined} data-testid="drawer-hidden-group">
            <HiddenGroupRow rows={hiddenRows} open={hiddenOpen} label={t('shell.drawer.hiddenGroup')} onToggle={() => setHiddenOpen((o) => !o)} quiet={quietMarks} />
            {hiddenOpen && hiddenRows.map((row, i) => (navMode ? navRow(row, i, true) : projectRow(row, i, true)))}
          </div>
        )}
        <div className="ns-sb-spacer" ref={spacerBottomRef} aria-hidden="true" />
      </div>
      {p.foot && <div className="ns-dr-foot" data-testid="drawer-foot">{p.foot}</div>}
      {sb && (
        <div className="ns-sb-foot">
          {(mode === 'boards' || mode === 'knowledge') && <div className="ns-sb-boards-foot" ref={sb.setBoardsFootSlot} />}
          <button type="button" className="ns-dr-row ns-dr-entry" data-testid="sidebar-settings" onClick={() => { sb.onSettings(); if (p.floating) p.onClose(); }}>
            <svg className="ns-dr-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h7M12.5 4.5h1M2.5 11.5h1M6.5 11.5h7" /><circle cx="11" cy="4.5" r="1.5" /><circle cx="5" cy="11.5" r="1.5" /></svg>
            <span className="ns-dr-t">{t('nav.settings')}</span>
          </button>
        </div>
      )}
      {teamOpen && (
        <TeamList title={t('drawer.team.listTitle').replace('{project}', () => teamOpen.vault)} members={teamOf(teamOpen.vault)}
          sheet={phone} testid="team-list" vault={teamOpen.vault} anchor={{ x: teamOpen.x, y: teamOpen.y }}
          onOpen={(m) => openMember(teamOpen.vault, m)}
          onSwitch={(m, enabled) => p.onSwitchMember?.(teamOpen.vault, m.slug, enabled) ?? Promise.resolve()}
          {...(!phone && p.onManage ? { onManage: () => p.onManage?.(teamOpen.vault) } : {})}
          onClose={() => setTeamOpen(null)} />
      )}

      {!p.floating && <div className="ns-dr-handle" data-sidebar-frame="true" onPointerDown={startResize} aria-hidden="true" />}
      {guide !== null && <div className="ns-dr-guide" style={{ left: guide }} aria-hidden="true" />}

      {menu && (
        <div ref={menuRef} className="ns-menu ns-drawer-menu" role="menu" onKeyDown={onMenuKey} style={{ left: menu.x, top: menu.y }}
          data-testid={menu.kind === 'new' ? 'drawer-new-menu' : menu.kind === 'window' ? 'drawer-window-menu' : menu.kind === 'new-chat' ? 'new-chat-menu-list' : 'drawer-project-menu'}>
          {menu.kind === 'new-chat' && menu.name ? (
            <>
              <div className="ns-drawer-menu-head">{t('shell.drawer.newChat')}</div>
              <button type="button" role="menuitem" className="ns-drawer-menu-item ns-newchat-item" data-testid="new-chat-claude"
                onClick={() => { closeMenu(); pick(menu.name!, { kind: 'new-window' }); }}>
                <span className="ns-newchat-name">{t('drawer.newChat.claude')}</span>
              </button>
              {(() => {
                const row = p.rows.find((r) => r.name === menu.name);
                return row ? newChatMembers(row).map((m) => (
                  <button key={m.slug} type="button" role="menuitem" className="ns-drawer-menu-item ns-newchat-item" data-testid="new-chat-member" data-slug={m.slug}
                    onClick={() => { closeMenu(); openMember(menu.name!, m); }}>
                    <AgentAvatar of="agent" slug={m.slug} title={m.title} hasPhoto={m.hasPhoto} size={20} />
                    <span className="ns-newchat-name">{m.title}</span>
                  </button>
                )) : null;
              })()}
            </>
          ) : menu.kind === 'new' ? (
            <>
              <div className="ns-drawer-menu-head">{t('shell.drawer.pickProject')}</div>
              {p.rows.map((row) => (
                <button key={row.name} type="button" role="menuitem" className="ns-drawer-menu-item"
                  onClick={() => { closeMenu(); pick(row.name, { kind: 'new-window' }); }}>
                  {row.name}
                </button>
              ))}
            </>
          ) : menu.kind === 'window' && menu.name && menu.windowId ? (
            <>
              <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-window-rename-item"
                onClick={() => {
                  const win = p.rows.find((r) => r.name === menu.name)?.children.find((c) => c.kind === 'window' && c.id === menu.windowId && c.chat === menu.chat);
                  const name = win && win.kind === 'window' ? win.name : '';
                  // Focus goes to the rename field, not back to the row.
                  opener.current = null;
                  setMenu(null);
                  renameDone.current = false;
                  setRenaming({ vault: menu.name!, id: menu.chat ?? menu.windowId!, value: name === STORED_DEFAULT_NAME ? t('shell.windows.defaultName') : name });
                }}>
                {t('shell.windows.rename')}<kbd>F2</kbd>
              </button>
              {/* The quiet door to side by side (owner 2026-12-26), offered only when a chat of the
                  same project is on screen to stand beside. */}
              {(() => {
                const kids = p.rows.find((r) => r.name === menu.name)?.children ?? [];
                const shown = kids.some((c) => c.kind === 'window' && c.selected);
                const here = kids.some((c) => c.kind === 'window' && c.selected && c.id === menu.windowId);
                return menu.chat && shown && !here ? (
                  <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-window-beside-item"
                    onClick={() => { closeMenu(); pick(menu.name!, { kind: 'open-beside', chat: menu.chat! }); }}>
                    {t('shell.windows.openBeside')}
                  </button>
                ) : null;
              })()}
              <button type="button" role="menuitem" className="ns-drawer-menu-item is-danger" data-testid="drawer-window-close-item"
                onClick={() => { closeMenu(); p.onIntent(menu.name!, menu.chat ? { kind: 'end-chat', chat: menu.chat, windowId: menu.windowId! } : { kind: 'close-window', windowId: menu.windowId! }); }}>
                {t('shell.windows.close')}<kbd>⌘W</kbd>
              </button>
            </>
          ) : menu.name && (
            <>
              <button type="button" role="menuitem" className="ns-drawer-menu-item" onClick={() => { closeMenu(); p.onMove(menu.name!, -1); }}>
                {t('shell.drawer.moveUp')}<kbd>⌥↑</kbd>
              </button>
              <button type="button" role="menuitem" className="ns-drawer-menu-item" onClick={() => { closeMenu(); p.onMove(menu.name!, 1); }}>
                {t('shell.drawer.moveDown')}<kbd>⌥↓</kbd>
              </button>
              {p.rows.find((r) => r.name === menu.name)?.terminal && (
                <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-project-terminal"
                  onClick={() => { closeMenu(); pick(menu.name!, { kind: 'new-terminal' }); }}>
                  {t('shell.drawer.newTerminal')}<kbd>⌃`</kbd>
                </button>
              )}
              {/* The member picker (it was the chevron beside "+", owner 2026-11-16): one item, same list. */}
              {(() => {
                const r = p.rows.find((x) => x.name === menu.name);
                return r && newChatMembers(r).length > 0 ? (
                  <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-project-newchat-item" aria-haspopup="menu"
                    onClick={() => { setMenu({ kind: 'new-chat', name: menu.name, x: menu.x, y: menu.y }); }}>
                    {t('drawer.newChat.menu')}
                  </button>
                ) : null;
              })()}
              {!p.device && (
              <>
              <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-project-edit"
                onClick={() => {
                  // The panel takes focus and hands it back to the row itself.
                  setEditing(menu.name!);
                  setMenu(null);
                }}>
                {t('shell.drawer.editProject')}
              </button>
              <button type="button" role="menuitem" className="ns-drawer-menu-item" onClick={() => { closeMenu(); p.onOpenInWindow(menu.name!); }}>
                {t('shell.drawer.openInWindow')}
              </button>
              <button type="button" role="menuitem" className="ns-drawer-menu-item"
                disabled={!p.rows.find((r) => r.name === menu.name)?.held}
                onClick={() => { closeMenu(); p.onCloseProject(menu.name!); }}>
                {t('shell.drawer.closeProject')}
              </button>
              {(hiddenSet.has(menu.name) ? p.onShowProject : p.onHideProject) && (
              <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid={hiddenSet.has(menu.name) ? 'drawer-project-show-item' : 'drawer-project-hide-item'}
                onClick={() => { closeMenu(); if (hiddenSet.has(menu.name!)) p.onShowProject?.(menu.name!); else p.onHideProject?.(menu.name!); }}>
                {t(hiddenSet.has(menu.name) ? 'shell.drawer.showProject' : 'shell.drawer.hideProject')}
              </button>
              )}
              {p.onRemoveProject && (
              <>
              <hr className="ns-drawer-menu-sep" aria-hidden="true" />
              <button type="button" role="menuitem" className="ns-drawer-menu-item" data-testid="drawer-project-remove"
                onClick={() => { closeMenu(); p.onRemoveProject!(menu.name!); }}>
                {t('shell.drawer.removeProject')}
              </button>
              </>
              )}
              </>
              )}
            </>
          )}
        </div>
      )}
      {editing && !p.device && (() => {
        const row = p.rows.find((r) => r.name === editing);
        return row ? <ProjectLogoPanel name={row.name} logo={row.logo} stamp={row.logoStamp} onClose={() => setEditing(null)} /> : null;
      })()}
    </aside>
  );
}

function windowIds(row: DrawerProjectRow): string[] {
  return [...new Set(row.children.flatMap((c) => (c.kind === 'window' ? [c.id] : [])))];
}

/** A folded project's mark: what its rows would say, plus its Super Agent's unread replies.
 *  `quiet` (the Whiteboards and Knowledge lists: content only) says nothing at all. */
function useProjectMark(row: DrawerProjectRow, quiet = false): MarkState {
  const superUnread = useSuperUnreadCount(row.name);
  if (quiet || row.expanded) return { asking: 0, working: false, unread: 0 };
  const m = row.mark ?? { asking: 0, working: false, unread: 0 };
  return { ...m, unread: m.unread + superUnread };
}

/** The project row's frame: the asking look and the mark's words come from the same mark. */
function ProjectRowShell({ row, className, children, quiet, ...rest }: {
  row: DrawerProjectRow; className: string; children: (words: string) => ReactNode; quiet?: boolean;
} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>) {
  const { t } = useI18n();
  const mark = useProjectMark(row, quiet);
  return <div className={className} {...askRow(mark.asking)} {...rest}>{children(markWords(t, mark))}</div>;
}

/** The Hidden group's row: a chevron, the eye, "Hidden" and how many. Closed, it carries ONE mark
 *  summed from every hidden project (a question in red, work as the spinner, unread replies), so
 *  hiding a project never hides what waits on the owner. */
function HiddenGroupRow({ rows, open, label, onToggle, quiet }: { rows: readonly DrawerProjectRow[]; open: boolean; label: string; onToggle: () => void; quiet?: boolean }) {
  const { t } = useI18n();
  const superUnread = useSuperUnreadTotal(rows.map((r) => r.name));
  const mark: MarkState = (open || quiet ? undefined : hiddenGroupMark(rows, superUnread)) ?? { asking: 0, working: false, unread: 0 };
  const words = markWords(t, mark);
  return (
    <HiddenGroupToggle open={open} label={label} count={rows.length} onToggle={onToggle} data-testid="drawer-hidden-row" {...askRow(mark.asking)}
      aria-label={`${label} (${rows.length}${words ? `, ${words}` : ''})`}
      end={quiet ? undefined : <span className="ns-dr-end" data-testid="drawer-hidden-mark"><StatusMark {...mark} /></span>} />
  );
}

/** The header's fold mark (wb-sol-panel D3): always drawn, turned down when open; never a target
 *  of its own, the whole header is. */
function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="ns-dr-ico ns-dr-chev" data-open={open ? 'true' : undefined} data-testid="drawer-project-chevron" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

function ProjectMark({ row, quiet }: { row: DrawerProjectRow; quiet?: boolean }) {
  const mark = useProjectMark(row, quiet);
  if (quiet) return null;
  return <span className="ns-dr-end" data-testid="drawer-project-mark"><StatusMark {...mark} /></span>;
}

/** The Super Agent row (option A): normal weight, ONE end mark (its question in red, its children
 *  at work as the spinner, else its unread replies, else the presentations waiting on its stage);
 *  a question turns the row red with no hop; turned off, the name is muted and the row says "kapalı". */
function SuperRow({ vault, selected, on, working, asking, waiting, label, onPick }: {
  vault: string; selected: boolean; on: boolean; working: number; asking: boolean; waiting: number; label: string; onPick: () => void;
}) {
  const { t } = useI18n();
  const unread = useSuperUnreadCount(vault);
  const mark: MarkState = { asking: asking ? 1 : 0, working: working > 0, unread: unread > 0 ? unread : waiting };
  const words = [
    asking ? t('shell.drawer.superAsking') : '',
    working > 0 ? t('shell.drawer.superWorking').replace('{n}', String(working)) : '',
    unread > 0 ? t('super.unread.count').replace('{n}', String(unread)) : '',
    waiting > 0 ? t('super.pq.sideCount').replace('{n}', String(waiting)) : '',
    on ? '' : t('shell.drawer.superOff'),
  ].filter(Boolean).join(', ');
  return (
    <button type="button" className={`ns-dr-row ns-dr-child ns-dr-super${selected ? ' is-sel' : ''}`} data-asking={asking ? 'true' : undefined}
      data-off={on ? undefined : 'true'} {...askRow(mark.asking)}
      data-testid="drawer-super-row" aria-label={words ? `${label} (${words})` : undefined} title={words ? `${label} (${words})` : undefined} onClick={onPick}>
      <span className="ns-dr-t">{label}</span>
      <StatusMark {...mark} />
      {!on && <span className="ns-dr-note" data-testid="super-off-note">{t('shell.drawer.superOff')}</span>}
    </button>
  );
}
