import { Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Header } from './Header';
import { fadeIn } from '../../lib/softMotion';
import { Sidebar, type Page } from './Sidebar';
import { CommandPalette } from '../search/CommandPalette';
import { useVault, useApi, emitInstance, useInstanceEvent } from '../../context/VaultContext';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchTaskBoard } from '../../hooks/useTasks';
import { LANDING_CAP_MS, startsUnderFirstChat, useCoveredPageHold } from './useCoveredPageHold';
import { PageCoveredContext, isCovered } from '../../lib/pageCovered';
import { readScopedRaw, writeScopedRaw } from '../../lib/scopedStorage';
import { useRailGlide } from './useRailGlide';
import { publishPage } from '../../lib/pageContext';
import { planProjectSwitch, publishShownSurface, readShownSurface, takeProjectSwitch } from '../../lib/projectSwitchPage';
import { AGENT_SURFACE_EXPANDED_EVENT } from '../../lib/agentSettings';
import { runChatLadder } from '../../lib/chatLadder';
import { DRAWER_PAGE_EVENT } from '../../lib/drawerIntents';
import { readOpenItem, useOpenItem } from '../../lib/openItem';
import { regionSettled, type PrepareReport, type PrepareTarget } from '../../lib/revealGate';
import { CHAT_MOVE_MAX_MS } from './navRecorder';
import { useChrome } from './WindowChrome';
import { readDeviceShell, useIsNewShell } from '../../lib/uxMode';
import { DEVICE_HIDDEN_PAGES } from './newshell/railModel';
import { isDesktop } from '../../lib/desktop';
import { MENU_CHECK_UPDATES_EVENT, requestUpdateCheck } from '../../lib/updateCheckRequest';
import { NewShellControls } from './newshell/NewShellControls';
import type { SettingsWindowFocus } from '../settings/window/SettingsWindow';
import { lazyWithReload } from '../../lib/lazyWithReload';
import { VALID_PAGES, isShellPage } from '../../lib/shellPage';
import './Shell.css';

/** The Settings window loads the first time it opens: it is a third of a megabyte of script the
 *  phone never shows (super/telefon-hiz). */
const SettingsWindow = lazyWithReload('SettingsWindow', () => import('../settings/window/SettingsWindow').then((m) => ({ default: m.SettingsWindow })));

const ACTIVE_PAGE_STORAGE_KEY = 'dreamcontext.dashboard.activePage';
/** Pages only the new shell offers: classic never lands on one, even from a stored value. */
/** How many times the background render of a picked page may be restarted before it is forced. */
const LANDING_ATTEMPTS = 3;
const NEW_SHELL_ONLY_PAGES: readonly Page[] = ['relations'];

// The page names live apart (lib/shellPage.ts) so a first screen checks one without this file.
export { isShellPage };

/** A chat closing this soon after a navigation is that navigation's doing (it collapses the
 *  chat), never a separate act of the owner's. */
const NAV_COLLAPSE_MS = 1_000;

/**
 * Which page a project was last on — per-project navigation, so it goes through the
 * scoped-storage RAW layer (not JSON): the stored value has always been the bare page name,
 * and staying on that format is what lets an existing pre-scoping value migrate correctly
 * (a JSON layer would try to `JSON.parse('tasks')` and fail on anything but the literal word
 * "tasks", silently losing everyone else's remembered page).
 */
function readStoredPage(vault: string | null, instanceId: string, newShell = false): Page {
  const valid = (p: string) => (VALID_PAGES as readonly string[]).includes(p) && (newShell || !NEW_SHELL_ONLY_PAGES.includes(p as Page))
    // A device shell has no Settings or Project Relations: a stored or linked one lands on Tasks.
    && !(newShell && readDeviceShell() && DEVICE_HIDDEN_PAGES.has(p as Page));
  if (typeof window === 'undefined') return 'tasks';
  // A `/lab/<slug>` deep link (multi-page insights — funnel overview/detail) must land on
  // the Lab page regardless of the remembered page. There is exactly one URL for the whole
  // window, so only the FIRST instance may claim it — a chip opened afterward reads this
  // same pathname and must not also jump itself to Lab.
  if (instanceId === 'inst-1') {
    try {
      if (window.location.pathname.startsWith('/lab/')) return 'lab';
    } catch {
      // fall through
    }
  }
  // An explicit `?page=<page>` deep-link wins over the remembered page, so a URL
  // can land directly on a section (used by the launcher and for sharing links).
  try {
    const requested = new URLSearchParams(window.location.search).get('page');
    if (requested && valid(requested)) {
      return requested as Page;
    }
  } catch {
    // URL unparseable — fall through to the stored page.
  }
  const stored = readScopedRaw(vault, ACTIVE_PAGE_STORAGE_KEY);
  if (stored && valid(stored)) {
    return stored as Page;
  }
  return 'tasks';
}

/**
 * The new shell has no Settings page: Settings is a window over the page behind. A stored or
 * `?page=settings` value lands on Tasks with the window open.
 */
function initialPage(vault: string | null, instanceId: string, newShell: boolean): { page: Page; settings: boolean } {
  const page = readStoredPage(vault, instanceId, newShell);
  if (newShell && page === 'settings') return { page: 'tasks', settings: true };
  return { page, settings: false };
}

/** `'landing'`: a window move landed it (the project rail, ← →, a switch's carry, ⌘K across
 *  projects); the window's recorder tells it from the owner's own navigation by this. */
export type NavOrigin = 'chat' | 'rail' | 'other' | 'landing';

export interface ShellNavigation {
  page: Page;
  focusId: string | null;
  /** Incremented each time navigate is called so consumers can react to repeated focus events. */
  nonce: number;
  /** Where the last navigation came from: a chat link (`'chat'`, so the new shell's PageBar
   *  offers "← Chat"), the rail, or anything else. */
  origin: NavOrigin;
  navigate: (page: Page, focusId: string | null, origin?: NavOrigin) => void;
  clearFocus: () => void;
  /** The page is under the window's first Chat and not built yet (useCoveredPageHold.ts): the
   *  router draws nothing for it. Absent once it may be built. */
  pageHeld?: boolean;
}

interface ShellProps {
  children: (nav: ShellNavigation) => ReactNode;
  /**
   * Rail width, hoisted to the window chrome: with N projects mounted at once, each running
   * its own collapse state would diverge the moment one of them toggled — two rails of
   * different widths in one window reads as broken. The KEY behind this stays window-global
   * on purpose (see `WindowChrome`); only the state's single owner moved.
   */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** Tek-kenar C2: this project is being prepared out of sight for a move to `preparing`. Its
   *  landing runs as an active one's would; it reports to the window's gate, never the recorder. */
  preparing?: PrepareTarget | null;
  onPrepared?: (report: PrepareReport) => void;
  /** The place this project shows (page, chat open, item), in BOTH shells: the Team window's
   *  navigation closer (plan ai-team-alt-ekranlar, Decision 2a) reads it. */
  onPlace?: (place: { page: string; chatOpen: boolean; item: string | null }) => void;
}

export function Shell({ children, sidebarCollapsed, onToggleSidebar, preparing = null, onPrepared, onPlace }: ShellProps) {
  const { vault, instanceId, isActive, bus } = useVault();
  const newShell = useIsNewShell();
  const [initial] = useState(() => initialPage(vault, instanceId, newShell));
  const [activePage, setActivePage] = useState<Page>(initial.page);
  // The new shell's Settings window: open over the page, which stays exactly as it was.
  const [settingsWindow, setSettingsWindow] = useState<SettingsWindowFocus | null>(
    () => (initial.settings ? { focusId: null, nonce: 0 } : null),
  );
  const closeSettingsWindow = useCallback(() => setSettingsWindow(null), []);
  // A remembered 'settings' (the classic page someone left on before switching layouts) opens
  // the window once; it is then remembered as the page behind, or it would reopen every launch.
  useEffect(() => {
    if (newShell && initial.settings && readScopedRaw(vault, ACTIVE_PAGE_STORAGE_KEY) === 'settings') {
      writeScopedRaw(vault, ACTIVE_PAGE_STORAGE_KEY, initial.page);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, for the stored value read at mount
  const [origin, setOrigin] = useState<NavOrigin>('other');
  const activePageRef = useRef(activePage);
  activePageRef.current = activePage;
  /** Delta 1's one writer: `places.leave` for the page on screen, while this project is active. */
  const leaveShownRef = useRef<() => void>(() => {});
  // Navigation B: ← → are the WINDOW's (WindowChrome's place history). This Shell reports what it
  // shows, and whether the owner caused the change, to the window's recorder.
  const chrome = useChrome();
  // Who caused the next report: the owner (a non-`landing` navigate, his own Chat open or close)
  // or a landing. Taken by the report, then false (an item publish is nobody's act).
  const ownerRef = useRef<{ byOwner: boolean; navAt: number }>({ byOwner: false, navAt: 0 });
  const [focusId, setFocusId] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // A phone is always a device shell (lib/uxMode.ts), so it is never here in the classic shell:
  // a classic-frozen tablet that rotates narrow keeps its Header and the desktop layout. The
  // phone layer's `body[data-phone]` is the window's (WindowChrome).

  // ⌘K / Ctrl-K toggles the global command palette from anywhere (including over the
  // expanded agent overlay — the agent host only grabs ⌘D/⌘T/⌘W, never ⌘K). Gated on
  // `isActive` first: a hidden instance is `inert`, so it can't normally receive focus-bound
  // input, but a window-level keydown listener isn't focus-scoped — without this check a ⌘K
  // meant for the foreground project would also pop the palette of every backgrounded one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isActive) return;
      // The Settings window has its own search: ⌘K does not open the palette under it.
      if (document.body.dataset.settingsWindow) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive]);

  // Publish the sidebar collapse state on the nearest `.project-instance` ancestor so
  // surfaces mounted OUTSIDE the Shell tree but INSIDE that instance (the expanded Agent
  // overlay, a sibling of Shell under `ProjectInstance`) can bound themselves to the content
  // area — its left edge follows this attribute (AgentTerminal.css). Scoped to the instance
  // (not `<html>`) because one window now holds several projects, each with its own
  // content-area rect. A LAYOUT effect: nothing animates the overlay's edge any more, so it
  // has to land in the same frame as the rail it sits against, not one paint later.
  // Not in the new shell: there is no collapsible sidebar, and the overlay is bounded to the
  // instance box instead (AgentTerminal.css, D4).
  useLayoutEffect(() => {
    if (newShell) return;
    const instanceEl = shellRef.current?.closest('.project-instance');
    if (instanceEl instanceof HTMLElement) {
      instanceEl.dataset.sidebar = sidebarCollapsed ? 'collapsed' : 'expanded';
    }
  }, [sidebarCollapsed, newShell]);

  // The open page, on the same element, for surfaces outside this tree that step aside on a
  // page: the corner agent dock and Chat button do not sit over a whiteboard's cards
  // (owner, 2026-10-05; AgentTerminal.css).
  // (Both follow the page that is ON SCREEN: see `shownNav` below.)

  // The rail's motion — see useRailGlide.ts. Declared after the attribute above, so the
  // slab measures the rail with the overlay's edge already moved.
  const glideRef = useRef<HTMLDivElement | null>(null);
  useRailGlide(shellRef, glideRef, sidebarCollapsed);

  const navigate = useCallback((page: Page, id: string | null, from: NavOrigin = 'other') => {
    // A device shell never shows Settings or Project Relations, whoever asks (a chat's link, the
    // setup notice): it drives another machine's project set.
    if (newShell && readDeviceShell() && DEVICE_HIDDEN_PAGES.has(page)) return;
    // New shell: Settings opens as a window. The page behind, its history and its stored
    // value stay, and no `dreamcontext-navigate` goes out (that would collapse an expanded chat).
    if (newShell && page === 'settings') {
      setSettingsWindow((prev) => ({ focusId: id, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    // Delta 1: the window leaves the page on screen; its open item is remembered now, and only
    // for a page this project showed while active (never from a landing out of sight).
    leaveShownRef.current();
    setActivePage(page);
    activePageRef.current = page;
    setOrigin(from);
    ownerRef.current = { byOwner: from !== 'landing', navAt: Date.now() };
    setFocusId(id);
    setNonce((n) => n + 1);
    // Tell this instance's Agent overlay (mounted outside this tree, but inside the same
    // `ProjectInstance`) that the user navigated, so it auto-collapses from fullscreen and
    // reveals the page they picked. On the instance bus, not `window` — on `window` every
    // mounted project would hear another project's navigation and react to it.
    emitInstance(bus, 'dreamcontext-navigate', { page });
    writeScopedRaw(vault, ACTIVE_PAGE_STORAGE_KEY, page);
  }, [bus, vault, newShell]);

  // ⌘U opens Stats from anywhere, as in T3 Code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isActive || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'u') return;
      if (document.body.dataset.settingsWindow) return;
      e.preventDefault();
      navigate('stats', null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, navigate]);

  // Switching project keeps the page (owner 2026-11-03, lib/projectSwitchPage.ts): the project
  // on screen publishes its page and whether Chat is open; the one coming on screen follows once.
  const [chatOpen, setChatOpen] = useState(false);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const preparingRef = useRef(preparing !== null);
  preparingRef.current = preparing !== null;
  // The carried or landed Chat's ladder (lib/chatLadder.ts: a freshly mounted surface is not
  // listening yet) stops the moment it opens, and on any navigation: it never reopens a chat the
  // owner closed or left.
  const ladderRef = useRef<(() => void) | null>(null);
  const stopChatRetries = useCallback(() => { ladderRef.current?.(); ladderRef.current = null; }, []);
  const startChatLadder = useCallback(() => {
    stopChatRetries();
    // Classic keeps its old 2.5 s carry; the new shell asks until the chat move's bound.
    ladderRef.current = runChatLadder(bus, newShell ? CHAT_MOVE_MAX_MS : 2_500, {
      isOpen: () => chatOpenRef.current,
      stillActive: () => isActiveRef.current || preparingRef.current,
    });
    if (chatOpenRef.current) stopChatRetries();
  }, [bus, newShell, stopChatRetries]);
  useInstanceEvent<boolean>(AGENT_SURFACE_EXPANDED_EVENT, (open) => {
    const isOpen = open === true;
    // An open the ladder asked for is a landing's; a close right after a navigation is that
    // navigation's; any other open or close is the owner's (the rail's Chat row, Esc).
    const byOwner = isOpen ? ladderRef.current === null : Date.now() - ownerRef.current.navAt > NAV_COLLAPSE_MS;
    ownerRef.current = { ...ownerRef.current, byOwner };
    setChatOpen(isOpen);
    if (isOpen) stopChatRetries();
  });
  useInstanceEvent('dreamcontext-navigate', stopChatRetries);
  // The app menu's "Check for Updates…" (desktop/src-tauri/src/app_menu.rs): the project on
  // screen in this window opens Settings › General, where the Software update card runs the check.
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  useEffect(() => {
    if (!isDesktop()) return;
    let off: (() => void) | null = null;
    let gone = false;
    void (async () => {
      try {
        const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
        const fn = await getCurrentWebviewWindow().listen(MENU_CHECK_UPDATES_EVENT, () => {
          if (!activeRef.current) return;
          requestUpdateCheck();
          navigate('settings', 'general');
        });
        if (gone) fn(); else off = fn;
      } catch {
        // No shell to listen to (a browser tab): the menu item does not exist there either.
      }
    })();
    return () => { gone = true; off?.(); };
  }, [navigate]);
  // A window move landing on this project's Chat (C5): the chat expands as it stands.
  useInstanceEvent<{ page?: unknown }>(DRAWER_PAGE_EVENT, (detail) => {
    if (detail?.page === 'chat') startChatLadder();
  });
  const wasActiveRef = useRef(false);
  useEffect(() => {
    const arrived = isActive && !wasActiveRef.current;
    wasActiveRef.current = isActive;
    // Only the owner's own switch carries the page: a link, a start or a drawer row lands itself.
    if (!arrived || !vault || !takeProjectSwitch(vault)) return undefined;
    const plan = planProjectSwitch(readShownSurface(), { page: activePage, chat: chatOpen },
      (p) => !(newShell && readDeviceShell() && DEVICE_HIDDEN_PAGES.has(p)));
    if (plan.navigate) navigate(plan.navigate, null, 'landing');
    // Closing the chat with a navigate signal no page reads as its own (Lab clears its open funnel
    // on `page: 'lab'`); the agent surface collapses on any.
    if (plan.chat === false && !plan.navigate) {
      ownerRef.current = { byOwner: false, navAt: Date.now() };
      emitInstance(bus, 'dreamcontext-navigate', { page: null });
    }
    if (plan.chat !== true) return undefined;
    // A project mounted by this switch has no chat surface listening yet: ask until it opens.
    startChatLadder();
    return stopChatRetries;
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps -- once per arrival on screen
  useEffect(() => {
    if (isActive) publishShownSurface({ page: activePage, chat: chatOpen });
  }, [isActive, activePage, chatOpen]);

  // What this project shows, to the window's recorder (C3): on becoming active and on every
  // change, only while active. The open item travels only when it belongs to the shown page.
  const openItem = useOpenItem(bus);
  const itemOnPage = openItem && openItem.page === activePage ? openItem : null;

  // Delta 1: what the window remembers of (this project, the page on screen) is written as it
  // LEAVES it: in navigate(), when this project stops being active, on pagehide and on unmount.
  const places = chrome.places;
  leaveShownRef.current = () => {
    if (!newShell || !vault || !places || !isActiveRef.current) return;
    const page = activePageRef.current;
    const item = readOpenItem(bus);
    places.leave(vault, page, item && item.page === page ? { id: item.id, label: item.label } : null);
  };
  const wasShownRef = useRef(false);
  useEffect(() => {
    if (isActive) { wasShownRef.current = true; return undefined; }
    if (!wasShownRef.current) return undefined;
    wasShownRef.current = false;
    // Just stopped being active: the page is still mounted, its item still published.
    if (!newShell || !vault || !places) return undefined;
    const page = activePageRef.current;
    const item = readOpenItem(bus);
    places.leave(vault, page, item && item.page === page ? { id: item.id, label: item.label } : null);
    return undefined;
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps -- on the active edge only
  useEffect(() => {
    const onHide = () => leaveShownRef.current();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      // closeTab of the active project unmounts it with no deactivation effect.
      leaveShownRef.current();
    };
  }, []);
  // The open item on the instance root (`data-item`), for the probe and the shell's tests.
  useLayoutEffect(() => {
    const instanceEl = shellRef.current?.closest('.project-instance');
    if (!(instanceEl instanceof HTMLElement)) return;
    if (itemOnPage) instanceEl.dataset.item = itemOnPage.id;
    else delete instanceEl.dataset.item;
  }, [itemOnPage?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- by value

  // C2: while prepared out of sight, report what this project shows to the window's gate once a
  // frame. The bound runs on the window's real timers, so a stopped frame clock (an occluded
  // WebKit window) never holds a prepare past it.
  const preparedRef = useRef({ page: activePage, chatOpen: false, item: null as string | null });
  preparedRef.current = { page: activePage, chatOpen, item: itemOnPage?.id ?? null };
  const onPreparedRef = useRef(onPrepared);
  onPreparedRef.current = onPrepared;
  const preparingKey = preparing ? JSON.stringify(preparing) : null;
  useEffect(() => {
    if (!preparing) return undefined;
    let raf = 0;
    const tick = () => {
      const root = shellRef.current?.closest('.project-instance');
      const settled = root ? regionSettled(root, preparing) : false;
      onPreparedRef.current?.({ ...preparedRef.current, settled });
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [preparingKey]); // eslint-disable-line react-hooks/exhaustive-deps -- by value
  const onPlaceRef = useRef(onPlace);
  onPlaceRef.current = onPlace;
  // Its own effect: the `reportShown` one below returns early in the classic shell.
  useEffect(() => {
    if (!isActive) return;
    onPlaceRef.current?.({ page: activePage, chatOpen, item: itemOnPage?.id ?? null });
  }, [isActive, activePage, chatOpen, itemOnPage?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- the item by value
  const reportedRef = useRef(false);
  const reportShown = chrome.reportShown;
  useEffect(() => {
    if (!newShell || !vault) return;
    if (!isActive) { reportedRef.current = false; return; }
    const becoming = !reportedRef.current;
    reportedRef.current = true;
    const byOwner = !becoming && ownerRef.current.byOwner;
    ownerRef.current = { ...ownerRef.current, byOwner: false };
    reportShown(vault, { page: activePage, chatOpen, item: itemOnPage ? { id: itemOnPage.id, label: itemOnPage.label } : null, byOwner });
  }, [newShell, vault, isActive, activePage, chatOpen, itemOnPage?.id, itemOnPage?.label, reportShown]); // eslint-disable-line react-hooks/exhaustive-deps -- the item by value

  const handleSidebarNavigate = useCallback(
    (page: Page, id?: string) => {
      navigate(page, id ?? null);
    },
    [navigate],
  );

  const clearFocus = useCallback(() => setFocusId(null), []);

  // Stable so <CommandModal>'s topmost-Esc effect doesn't re-register (and re-assert
  // the palette as top of the overlay stack) on every Shell re-render — which would
  // otherwise let Esc close the palette out from under a ⌘P switcher opened on top.
  const closePalette = useCallback(() => setPaletteOpen(false), []);

  // One object per navigation, not per render: the page (a memoized router) re-renders when
  // the owner navigates, never because the rail folded or the palette opened. A fold while
  // the Super Agent takes the screen re-rendered the whole page behind it, and its layout
  // reads forced a full layout in the hand-over's first frame.
  const nav = useMemo<ShellNavigation>(
    () => ({ page: activePage, focusId, nonce, origin, navigate, clearFocus }),
    [activePage, focusId, nonce, origin, navigate, clearFocus],
  );

  // ── What is ON SCREEN lags what was picked by exactly one render ────────────────────────
  //
  // A page is a big tree (the task board mounts thousands of elements). Rendered at the press it
  // held the main thread for one long task, during which nothing answered, least of all while a
  // chat was streaming (302 ms to the first frame, measured 2026-11-22). So the page the children
  // draw is the DEFERRED navigation: React builds the picked page in the background, in slices,
  // while the screen stays whole and live, then swaps in one commit. What must answer at the
  // press (the stored page, the window's report, the chat closing, the lit tab) still reads
  // `activePage`; this window's own bookkeeping is untouched.
  //
  // Not while this project is prepared out of sight (the window's reveal gate reads what the
  // project shows): then the page is drawn at once, as before.
  //
  // A background render is thrown away and started again by every urgent update in the window (a
  // streaming chat makes them many times a second), so left alone a page could wait for seconds
  // behind a busy agent. The landing is therefore FORCED, in one ordinary render like before this
  // existed, once the background render was restarted `LANDING_ATTEMPTS` times or took
  // `LANDING_CAP_MS`.
  const deferredNav = useDeferredValue(nav);
  const deferring = isActive && preparing === null;
  const [forcedNonce, setForcedNonce] = useState(-1);
  // What landed last. After a forced landing the deferred value is still one navigation behind
  // until its own render commits: the screen never steps back to it.
  const landedNavRef = useRef(nav);
  const shownNav = !deferring || forcedNonce === nonce ? nav
    : deferredNav.nonce < landedNavRef.current.nonce ? landedNavRef.current : deferredNav;
  const navPending = shownNav.nonce !== nonce;
  // The page under the window's first Chat is not built while that Chat covers it; its data
  // loads once the Chat is up and the page is idle. Let go by a navigation, only the page asked
  // for is ever built, in the background landing above (useCoveredPageHold.ts).
  const queryClient = useQueryClient();
  const api = useApi();
  const [startsCovered] = useState(() => startsUnderFirstChat(newShell, isActive, preparing !== null));
  // The page under the expanded Chat stays mounted but stops its own polls (C6).
  const pageCovered = isCovered({ surface: 'page', chatOpen });
  const pageHeld = useCoveredPageHold({ startsCovered, chatOpen, nonce, shownNonce: shownNav.nonce },
    () => { if (activePageRef.current === 'tasks') prefetchTaskBoard(queryClient, api); });
  const drawnNav = useMemo(() => (pageHeld ? { ...shownNav, pageHeld: true } : shownNav), [pageHeld, shownNav]);
  const landedNonceRef = useRef(shownNav.nonce);
  // Counted in render on purpose: a render React throws away runs no effect, and those thrown
  // away are exactly what is being counted. Only a ref is written, and only to be compared.
  const attemptsRef = useRef({ nonce: -1, count: 0 });
  if (deferring && deferredNav.nonce === nonce && landedNonceRef.current !== nonce && forcedNonce !== nonce) {
    if (attemptsRef.current.nonce !== nonce) attemptsRef.current = { nonce, count: 0 };
    attemptsRef.current.count += 1;
    if (attemptsRef.current.count === LANDING_ATTEMPTS + 1) queueMicrotask(() => setForcedNonce(nonce));
  }
  useEffect(() => {
    if (!navPending) return undefined;
    const timer = window.setTimeout(() => setForcedNonce(nonce), LANDING_CAP_MS);
    return () => window.clearTimeout(timer);
  }, [navPending, nonce]);
  const mainRef = useRef<HTMLElement>(null);
  const landedPageRef = useRef(shownNav.page);
  useLayoutEffect(() => {
    if (shownNav.nonce === landedNonceRef.current) return;
    landedNonceRef.current = shownNav.nonce;
    landedNavRef.current = shownNav;
    // The page arrives with a short fade of what the frame holds (opacity only: the frame itself,
    // and anything a page positions against it, stays where it is). A move inside the same page
    // (a focused item) is not an arrival.
    if (shownNav.page === landedPageRef.current) return;
    landedPageRef.current = shownNav.page;
    for (const el of mainRef.current?.children ?? []) fadeIn(el);
  }, [shownNav]);
  // The page on screen, on the instance element, for surfaces outside this tree that step aside
  // on a page: the corner agent dock and Chat button do not sit over a whiteboard's cards
  // (owner, 2026-10-05; AgentTerminal.css).
  const shownPage = shownNav.page;
  useLayoutEffect(() => {
    const instanceEl = shellRef.current?.closest('.project-instance');
    if (instanceEl instanceof HTMLElement) instanceEl.dataset.page = shownPage;
  }, [shownPage]);
  // The same page for the Super dock's page chip (lib/pageContext.ts), on this instance's bus.
  useEffect(() => {
    publishPage(bus, shownPage);
    return () => publishPage(bus, null);
  }, [bus, shownPage]);

  if (newShell) {
    return (
      <div className="shell" ref={shellRef}>
        <NewShellControls
          activePage={activePage}
          navPending={navPending}
          onNavigate={(page) => navigate(page, null, 'rail')}
          onOpenSearch={() => setPaletteOpen(true)}
        />
        <div className="shell-body">
          <main className="shell-main" data-region="page" ref={mainRef}>
            <PageCoveredContext.Provider value={pageCovered}>{children(drawnNav)}</PageCoveredContext.Provider>
          </main>
        </div>
        <CommandPalette
          open={paletteOpen}
          onClose={closePalette}
          onNavigate={navigate}
        />
        {isActive && settingsWindow && (
          <Suspense fallback={null}><SettingsWindow open focus={settingsWindow} onClose={closeSettingsWindow} /></Suspense>
        )}
      </div>
    );
  }

  return (
    <div className="shell" ref={shellRef}>
      <Header
        onNavigate={handleSidebarNavigate}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onOpenSearch={() => setPaletteOpen(true)}
      />
      <div className="shell-body">
        <Sidebar activePage={activePage} onNavigate={handleSidebarNavigate} collapsed={sidebarCollapsed} />
        <div className="sidebar-glide" ref={glideRef} aria-hidden="true"><div className="sidebar-glide-slab" /></div>
        <main className="shell-main" ref={mainRef}>
          <PageCoveredContext.Provider value={pageCovered}>{children(drawnNav)}</PageCoveredContext.Provider>
        </main>
      </div>
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        onNavigate={navigate}
      />
    </div>
  );
}
