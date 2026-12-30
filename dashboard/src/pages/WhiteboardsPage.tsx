import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BoardGallery } from './whiteboards/BoardGallery';
import { isAllBoards } from './whiteboards/galleryLogic';
import { createPortal } from 'react-dom';
import { TOGGLE_PAGE_DRAWER_EVENT, readDeviceShell, useIsNewShell } from '../lib/uxMode';
import { useChromeSlots } from '../components/layout/chromeSlots';
import { useChrome } from '../components/layout/WindowChrome';
import { useI18n } from '../context/I18nContext';
import { useApi, useInstanceEvent, useVault } from '../context/VaultContext';
import { useFocusTarget, type FocusTarget } from '../hooks/useFocusTarget';
import { usePublishOpenItem } from '../lib/openItem';
import { openStudio, useDefaultWhiteboard, useWhiteboardList } from '../hooks/useWhiteboards';
import { WhiteboardEditor } from '../components/whiteboard/WhiteboardEditor';
import { LoadingSkeleton } from '../components/common/LoadingSkeleton';
import { dropBoardAgentScratch } from '../components/whiteboard/boardAgentScratch';
import { readLastBoard, writeLastBoard } from '../components/whiteboard/boardPlace';
import { dropWhiteboardPref, hydrateWhiteboardPrefs, isWhiteboardPrefsHydrated } from '../components/whiteboard/whiteboardPrefs';
import { BoardExplorer } from './whiteboards/BoardExplorer';
import { SidebarGlyph } from './whiteboards/boardGlyphs';
import { useExplorerPrefs } from './whiteboards/useExplorerPrefs';
import { touchRecent } from './whiteboards/explorerLogic';
import { useIsMobile } from '../hooks/useIsMobile';
import { loadBoardHash } from './whiteboards/boardHash';
import { publishPageDetail } from '../lib/pageContext';
import { hydrateBoardChats, isBoardChatsRead, setBoardChatWords } from '../components/whiteboard/boardChatsStore';
import './WhiteboardsPage.css';

interface WhiteboardsPageProps {
  /** Shell navigation focus: the `id` is a board slug, opened full-bleed. */
  focus?: FocusTarget;
}

/**
 * Control Panel (A15): one board open full-bleed under the shell bar, the boards in the explorer
 * on the left (the tabs row is gone, 2026-11-11). A board is an Excalidraw scene the user and the agent draw on together; the CLI writes the
 * same file, and the editor's save + poll loop keeps the two in step (D5, D11).
 *
 * The page id stays `whiteboards` (persisted nav state, the chat's appNav deep links). With
 * no slug it opens the default board, which the server ensures exists; there is no list page.
 */
export function WhiteboardsPage({ focus }: WhiteboardsPageProps = {}) {
  const { t } = useI18n();
  const { vault } = useVault();
  const api = useApi();
  // The page's memory (explorer, last board, viewports, panel) is read back from the server
  // before anything reads it synchronously: after a desktop relaunch localStorage is empty.
  const prefsKey = vault ?? '';
  const [readFor, setReadFor] = useState<string | null>(() => (isWhiteboardPrefsHydrated(prefsKey) && isBoardChatsRead(prefsKey) ? prefsKey : null));
  const prefsReady = readFor === prefsKey;
  setBoardChatWords(prefsKey, t);
  useEffect(() => {
    if (prefsReady) return;
    let live = true;
    // The board chats (task tahtada-ajanla-calisma, C5) are read in the same gate: one GET; a
    // failed read resolves too, and the page says "Chats could not be read".
    void Promise.all([
      hydrateWhiteboardPrefs(prefsKey, {
        load: () => api.get<{ settings: unknown }>('/whiteboard-prefs').then((r) => r.settings),
        save: (values) => api.put('/whiteboard-prefs', { settings: values }),
      }),
      hydrateBoardChats(prefsKey, api),
    ]).then(() => { if (live) setReadFor(prefsKey); });
    return () => { live = false; };
  }, [api, prefsKey, prefsReady]);
  if (!prefsReady) return <div className="wbp-editor"><LoadingSkeleton shape="canvas" label={t('common.loading')} /></div>;
  return <WhiteboardsPageBody key={prefsKey} focus={focus} />;
}

function WhiteboardsPageBody({ focus }: WhiteboardsPageProps) {
  const { t } = useI18n();
  const { instanceId, vault, bus, isActive } = useVault();
  // The local new shell (tek-kenar C4): the explorer lives in the window's sidebar, under this
  // project's row; the page draws no left panel. Device shells and the classic shell keep it here.
  const inSidebar = useIsNewShell() && !readDeviceShell();
  const slots = useChromeSlots();
  const chrome = useChrome();
  // The board open before a reload: the URL hash (see boardHash). There is one URL per window,
  // so only the window's first project reads it back, like Shell's `/lab/` deep link.
  const [openSlug, setOpenSlug] = useState<string | null>(
    () => focus?.id ?? (instanceId === 'inst-1' ? loadBoardHash() : null),
  );
  useFocusTarget(focus, setOpenSlug);
  // Agent cards keep their composer buckets across remounts and board switches; they die with
  // the page (boardAgentScratch.ts).
  useEffect(() => (vault ? () => dropBoardAgentScratch({ vault }) : undefined), [vault]);
  // The retired tab strip's memory (open tabs, coloured groups) and the retired agent panel's
  // open state leave the prefs file once.
  useEffect(() => {
    if (!vault) return;
    dropWhiteboardPref(vault, 'tabs', `dreamcontext:whiteboard-tabs:${vault}`);
    dropWhiteboardPref(vault, 'agentPanel', `dc.wbAgentPanel.${vault}`);
  }, [vault]);
  // With no deep link, the board the owner was on when they last left the page (boardPlace.ts),
  // once the list says it still exists; else the default board.
  const [remembered] = useState(() => (vault ? readLastBoard(vault) : null));
  const boards = useWhiteboardList();
  // This project's board list, for its flat list in the sidebar the moment it stops being active.
  const seedBoards = chrome.seedBoards;
  useEffect(() => {
    if (inSidebar && vault && boards.data) seedBoards(vault, boards.data);
  }, [inSidebar, vault, boards.data, seedBoards]);
  // A board that was deleted while open (or opened after it was): the page moved on to the most
  // recent other board; this says so on the board it moved to, until the owner moves again.
  const [goneNote, setGoneNote] = useState<{ board: string; text: string } | null>(null);
  useEffect(() => { setGoneNote((prev) => (prev && prev.board === openSlug ? prev : null)); }, [openSlug]);
  const onGone = useCallback((next: string, text: string) => { setGoneNote({ board: next, text }); }, []);
  const fallback = useDefaultWhiteboard(openSlug === null);

  useEffect(() => {
    if (openSlug !== null) return;
    if (remembered) {
      if (!boards.data && !boards.isError) return;
      if (boards.data?.some((b) => b.slug === remembered && !b.role)) { setOpenSlug(remembered); return; }
    }
    if (fallback.data) setOpenSlug(fallback.data);
  }, [openSlug, remembered, boards.data, boards.isError, fallback.data]);

  // A board with a Studio role (an old link, a deep link) opens in Studio, not here.
  useEffect(() => {
    const b = openSlug ? boards.data?.find((x) => x.slug === openSlug) : undefined;
    if (!b?.role) return;
    openStudio(bus, b.role === 'flow' ? `flow:${b.slug}` : b.role === 'system' ? 'theme' : b.role === 'asset' ? `asset:${b.slug}` : `archive:${b.slug}`);
    setOpenSlug(null);
  }, [openSlug, boards.data, bus]);

  useEffect(() => {
    if (openSlug && vault && !isAllBoards(openSlug) && !boards.data?.find((x) => x.slug === openSlug)?.role) writeLastBoard(vault, openSlug);
  }, [openSlug, vault, boards.data]);
  // The open board, for the window's places (navigation B, C4): `navigate('whiteboards', slug)`
  // opens it again (the focus target above).
  const boardSlug = isAllBoards(openSlug) ? null : openSlug;
  usePublishOpenItem(bus, 'whiteboards', boardSlug, boards.data?.find((b) => b.slug === boardSlug)?.name ?? null);
  // The open board, for the Super dock's page chip (lib/pageContext.ts).
  useEffect(() => {
    if (!boardSlug) return undefined;
    publishPageDetail(bus, 'whiteboards', { page: 'whiteboards', board: boardSlug });
    return () => publishPageDetail(bus, 'whiteboards', null);
  }, [bus, boardSlug]);

  // The board explorer (left sidebar) lives HERE, above the slug-keyed editor, so a board
  // switch keeps its search, its fields and its scroll, and it is there in every state.
  const phone = useIsMobile();
  const [prefs, changePrefs] = useExplorerPrefs();
  // The phone never reads or writes the saved `open`: its drawer starts closed, in memory only.
  const [drawer, setDrawer] = useState(false);
  const [wide] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1100);
  const explorerOpen = !inSidebar && (phone ? drawer : (prefs.open ?? wide));
  // Who asked for the last show/hide: focus follows the owner's own click (to the explorer's
  // search when shown, back to the show toggle when hidden), never a page load.
  const [shownByOwner, setShownByOwner] = useState(false);
  const setExplorerOpen = useCallback((next: boolean) => {
    if (phone) setDrawer(next);
    else changePrefs((p) => ({ ...p, open: next }));
    setShownByOwner(next);
    if (!next) requestAnimationFrame(() => document.querySelector<HTMLElement>('.wbp-explorer-toggle')?.focus());
  }, [phone, changePrefs]);
  useEffect(() => {
    if (openSlug && !isAllBoards(openSlug)) changePrefs((p) => touchRecent(p, openSlug));
  }, [openSlug, changePrefs]);
  // The new shell's drawer button and ⌘B on this page: its own explorer, not the chat drawer.
  useInstanceEvent(TOGGLE_PAGE_DRAWER_EVENT, () => setExplorerOpen(!explorerOpen));

  // The sidebar's explorer: under this project's row while it is on screen, and while a move to it
  // lands out of sight (C2), in that row too, so the row opens on its real folders (owner, 3 Ara).
  // At activation the row's slot is the same element, registered as active a commit later: the
  // explorer stays in it (no remount) while `slots.boards` catches up.
  const sidebarSlot = isActive
    ? (slots.boards ?? (chrome.preparingVault && chrome.preparingVault !== vault ? null : slots.boardsLanding ?? null))
    : (chrome.preparingVault === vault ? slots.boardsLanding : null);
  // In the window's sidebar the list is the sidebar's: the page draws no show toggle of its own.
  const toggle = explorerOpen || inSidebar ? null : (
    <button
      type="button"
      className="wbp-explorer-toggle"
      aria-label={t('whiteboard.explorer.show')}
      title={t('whiteboard.explorer.show')}
      onClick={() => setExplorerOpen(true)}
    >
      <SidebarGlyph />
    </button>
  );

  return (
    <div className="wbp-shell" data-phone={phone ? '' : undefined}>
      {inSidebar && sidebarSlot && createPortal(
        <BoardExplorer
          variant="embedded"
          vault={vault}
          query={chrome.sidebarQuery}
          footSlot={isActive ? (slots.boardsFoot ?? null) : null}
          openSlug={openSlug}
          onOpen={setOpenSlug}
          prefs={prefs}
          change={changePrefs}
          onHide={() => {}}
          phone={false}
        />,
        sidebarSlot,
      )}
      {explorerOpen && (
        <>
          {phone && <button type="button" className="wbp-shell-scrim" aria-label={t('whiteboard.explorer.hide')} onClick={() => setExplorerOpen(false)} />}
          <BoardExplorer
            openSlug={openSlug}
            onOpen={setOpenSlug}
            prefs={prefs}
            change={changePrefs}
            onHide={() => setExplorerOpen(false)}
            phone={phone}
            // Not on a phone: focusing a field there pops the keyboard over the drawer.
            focusOnMount={shownByOwner && !phone}
          />
        </>
      )}
      <div className="wbp-shell-main">
        {renderMain(toggle)}
      </div>
    </div>
  );

  function renderMain(explorerToggle: ReactNode) {
  if (isAllBoards(openSlug)) {
    return <div className="wbp-editor"><BoardGallery recent={prefs.recent} onOpen={setOpenSlug} explorerToggle={explorerToggle} /></div>;
  }
  if (openSlug) {
    // Keyed on the slug: switching boards unmounts this editor first, so its save loop's
    // dispose flushes the unsaved scene while the canvas handle is still there.
    return (
      <WhiteboardEditor key={openSlug}
        slug={openSlug}
        onOpen={setOpenSlug}
        goneNote={goneNote?.board === openSlug ? goneNote.text : null}
        onGone={onGone}
        recent={prefs.recent}
        explorerToggle={explorerToggle}
        openAt="start"
      />
    );
  }
  if (fallback.isError) {
    return (
      <div className="wbp-editor">
        {explorerToggle && <div className="wbp-state-top">{explorerToggle}</div>}
        <div className="wbp-card-state" role="alert">
          <h2 className="wbp-state-title">{t('whiteboard.page.defaultFailed')}</h2>
          <p className="wbp-state-reason">{fallback.error?.message}</p>
          <button type="button" className="wbp-btn" onClick={() => void fallback.refetch()}>
            {t('whiteboard.page.retry')}
          </button>
        </div>
      </div>
    );
  }
  return <div className="wbp-editor">{explorerToggle && <div className="wbp-state-top">{explorerToggle}</div>}<LoadingSkeleton shape="canvas" label={t('common.loading')} /></div>;
  }
}

