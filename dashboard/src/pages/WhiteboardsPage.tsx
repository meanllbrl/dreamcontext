import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
import { useDefaultWhiteboard, useRenameWhiteboard, useWhiteboardEditor, useWhiteboardList } from '../hooks/useWhiteboards';
import type { SaveState } from '../hooks/whiteboardSaveLoop';
import type { ExportNote } from '../lib/exportDownload';
import { LazyWhiteboardCanvas } from '../components/whiteboard/LazyWhiteboardCanvas';
import { LoadingSkeleton } from '../components/common/LoadingSkeleton';
import { PagePopupProvider } from '../components/whiteboard/PagePopup';
import { dropBoardAgentScratch } from '../components/whiteboard/boardAgentScratch';
import { readLastBoard, writeLastBoard } from '../components/whiteboard/boardPlace';
import { dropWhiteboardPref, hydrateWhiteboardPrefs, isWhiteboardPrefsHydrated } from '../components/whiteboard/whiteboardPrefs';
import { BoardExplorer } from './whiteboards/BoardExplorer';
import { SidebarGlyph } from './whiteboards/boardGlyphs';
import { useExplorerPrefs } from './whiteboards/useExplorerPrefs';
import { touchRecent } from './whiteboards/explorerLogic';
import { DEFAULT_BOARD_SLUG, goneBoardTarget } from './whiteboards/boardSwitcherLogic';
import { useIsMobile } from '../hooks/useIsMobile';
import { clearBoardHash, forgetLoadBoardHash, formatBoardHash, loadBoardHash } from './whiteboards/boardHash';
import { publishPageDetail } from '../lib/pageContext';
import { BoardSuperField, type FieldSeed, type FieldWork } from '../components/whiteboard/BoardSuperField';
import { useBoardChatRunner } from '../components/whiteboard/useBoardChatRunner';
import { BoardChatsLayer } from '../components/whiteboard/BoardChats';
import { hydrateBoardChats, isBoardChatsRead, setBoardChatWords } from '../components/whiteboard/boardChatsStore';
import { useSuperPresence } from '../lib/superPageBridge';
import type { ChipMark } from '../components/whiteboard/WhiteboardCanvas';
import type { Region } from '../components/whiteboard/quickEditLogic';
import { useCanvasBox } from './whiteboards/useCanvasBox';
import { useTopRowFit } from './whiteboards/useTopRowFit';
import { BoardSyncButton } from './whiteboards/BoardSyncButton';
import type { SelectionRef } from '../components/whiteboard/agentDrop';
import type { WhiteboardCanvasApi } from '../components/whiteboard/LazyWhiteboardCanvas';
import { LiveShareButton } from '../components/shares/ShareSheet';
import { GuestChangesButton } from '../components/whiteboard/GuestChangesButton';
import { isMacPhoneSurface } from '../lib/phoneSurface';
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
      if (boards.data?.some((b) => b.slug === remembered)) { setOpenSlug(remembered); return; }
    }
    if (fallback.data) setOpenSlug(fallback.data);
  }, [openSlug, remembered, boards.data, boards.isError, fallback.data]);

  useEffect(() => {
    if (openSlug && vault && !isAllBoards(openSlug)) writeLastBoard(vault, openSlug);
  }, [openSlug, vault]);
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
      {inSidebar && isActive && slots.boards && createPortal(
        <BoardExplorer
          variant="embedded"
          vault={vault}
          query={chrome.sidebarQuery}
          footSlot={slots.boardsFoot ?? null}
          openSlug={openSlug}
          onOpen={setOpenSlug}
          prefs={prefs}
          change={changePrefs}
          onHide={() => {}}
          phone={false}
        />,
        slots.boards,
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

/** Below this canvas width the tools go to a second row under the name and Share (Tur 1:
 *  nothing in the top strip overlaps). */
const TWO_ROW_CANVAS_PX = 1100;

// ── one board, full-bleed ────────────────────────────────────────────────────────────────────

function WhiteboardEditor({ slug, onOpen, goneNote, onGone, recent, explorerToggle }: {
  slug: string;
  onOpen: (slug: string) => void;
  goneNote: string | null;
  onGone: (next: string, text: string) => void;
  /** The explorer's recent boards, newest first: where a board deleted elsewhere moves the page. */
  recent: readonly string[];
  /** The "show the board list" button, when the explorer is hidden. */
  explorerToggle?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { load, saveState, gone, onApi, onSceneChange, exportFile, pictures, flush, flushAndWait, refresh, placed } = useWhiteboardEditor(slug);
  const { bus, vault } = useVault();
  // The board writing field (2026-11-11), on every ready board.
  const [selection, setSelection] = useState<SelectionRef | null>(null);
  const [work, setWork] = useState<FieldWork | null>(null);
  // The empty region the owner dragged out, and the box a quick edit is drawing in (task
  // tahta-hizli-duzenle): page state, so the canvas draws them and the field sends them.
  const [region, setRegion] = useState<Region | null>(null);
  const [quickBox, setQuickBox] = useState<Region | null>(null);
  useEffect(() => { setRegion(null); setQuickBox(null); }, [slug]);
  // The composer's element chips, framed on the canvas in their colours (Tur 3).
  const [chipMarks, setChipMarks] = useState<ChipMark[]>([]);
  // An empty board invites a start; its two composer buttons seed the box.
  const [empty, setEmpty] = useState(false);
  const [seed, setSeed] = useState<FieldSeed | null>(null);
  // The canvas, measured once: the writing field's place and whether the page's controls fit
  // in Excalidraw's top row both read it.
  const [canvasEl, setCanvasEl] = useState<HTMLDivElement | null>(null);
  const canvasBox = useCanvasBox(canvasEl);
  // The save state and the Sync button ride Excalidraw's top-right row while it fits the
  // canvas, else their own corner group under it (useTopRowFit decides, and re-measures on every
  // width change of the row or its controls).
  const [toggleEl, setToggleEl] = useState<HTMLElement | null>(null);
  const controlsAside = useTopRowFit(toggleEl, canvasBox, locale);
  const canvasRef = useRef<WhiteboardCanvasApi | null>(null);
  const clearRegion = useCallback(() => setRegion(null), []);
  // The board's one-message slot, queue and chat cards (C7): lives as long as this editor.
  const runner = useBoardChatRunner(slug, { vault: vault ?? '', bus, flush, saveKind: saveState.kind, clearRegion, setQuickBox, setWork, t });
  const attachRunner = runner.attach;
  const onCanvasApi = useCallback((api: WhiteboardCanvasApi | null) => {
    canvasRef.current = api;
    onApi(api);
    attachRunner(api);
  }, [onApi, attachRunner]);
  const getCanvasApi = useCallback(() => canvasRef.current, []);
  const presence = useSuperPresence(bus);
  const [exportNote, setExportNote] = useState<ExportNote | null>(null);
  const boards = useWhiteboardList();
  useBoardHash(slug);

  const doExport = async () => setExportNote(await exportFile());
  // The list first: a rename patches it, never the loaded board.
  const listed = boards.data?.find((b) => b.slug === slug)?.name;
  const group = boards.data?.find((b) => b.slug === slug)?.group ?? null;
  const name = listed || (load.kind === 'ready' ? load.name : slug);

  // The open board went from disk (the CLI, an agent, another window; useWhiteboardEditor): the
  // page moves to the most recent other board that still exists, else the default, and says so
  // there. Never off the default board, which the server makes again on the next ask.
  const goneRef = useRef({ onGone, onOpen, recent, name, boards: boards.data });
  goneRef.current = { onGone, onOpen, recent, name, boards: boards.data };
  useEffect(() => {
    if (!gone || slug === DEFAULT_BOARD_SLUG) return;
    const cur = goneRef.current;
    const existing = cur.boards ? new Set(cur.boards.map((b) => b.slug)) : null;
    const next = goneBoardTarget(slug, cur.recent, existing);
    // A function replacement: a `$` in the name is text, never a pattern.
    cur.onGone(next, t('whiteboard.page.goneNote').replace('{board}', () => cur.name));
    cur.onOpen(next);
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps

  const heading = <h1 className="wbp-sr-only">{name}</h1>;

  if (load.kind === 'loading') {
    return <div className="wbp-editor">{heading}{explorerToggle && <div className="wbp-state-top">{explorerToggle}</div>}<LoadingSkeleton shape="canvas" label={t('common.loading')} /></div>;
  }

  if (load.kind === 'corrupt' || load.kind === 'missing' || load.kind === 'error') {
    return (
      <div className="wbp-editor">
        {heading}
        {explorerToggle && <div className="wbp-state-top">{explorerToggle}</div>}
        {goneNote && <div className="wbp-banner wbp-banner--quiet" role="status">{goneNote}</div>}
        <div className="wbp-card-state" role="alert">
          {load.kind === 'corrupt' && (
            <>
              <h2 className="wbp-state-title">{t('whiteboard.page.corruptTitle')}</h2>
              <p className="wbp-state-body">{t('whiteboard.page.corruptBody')}</p>
              <code className="wbp-state-file">{load.file}</code>
              <p className="wbp-state-reason">{load.reason}</p>
            </>
          )}
          {load.kind === 'missing' && <h2 className="wbp-state-title">{t('whiteboard.page.missing')}</h2>}
          {load.kind === 'error' && (
            <>
              <h2 className="wbp-state-title">{t('whiteboard.page.loadFailed')}</h2>
              <p className="wbp-state-reason">{load.message}</p>
            </>
          )}
        </div>
      </div>
    );
  }

  const canExport = saveState.kind === 'failed' || saveState.kind === 'deleted';
  // The page's controls in the canvas's own top-right row, before "+ Add": the save state, quiet
  // until it fails, and the Sync button (the brain sync, boards merged element by element).
  // Tur 1: Sync as its glyph, then Share filled; the save state only when it is not "Saved".
  const controls = (
    <span className="wbp-top-right" data-testid="wb-top-right">
      {saveState.kind !== 'saved' && <SaveStatus state={saveState} />}
      <BoardSyncButton ref={setToggleEl} flushAndWait={flushAndWait} refresh={refresh} iconOnly />
      {/* Live link (tunel-paylasim): the board, live and read-only, for whoever gets the link. */}
      {/* Guest changes of a closed live link, undone in one go (wb-paylasim-yetki D5). */}
      {vault && !isMacPhoneSurface() && <GuestChangesButton vault={vault} slug={slug} />}
      {vault && !isMacPhoneSurface() && <LiveShareButton kind="board" vault={vault} slug={slug} name={name} label={t('whiteboard.top.share')} className="wbp-share-btn" />}
    </span>
  );

  return (
    <div className="wbp-editor">
      {heading}
      {canExport && (
        <div className="wbp-banner wbp-banner--action" role="alert">
          <span>{saveState.kind === 'deleted'
            ? t('whiteboard.page.deleted')
            : t('whiteboard.page.notSavedReason').replace('{reason}', () => saveState.reason)}</span>
          <button type="button" className="wbp-btn" onClick={() => void doExport()}>
            {saveState.kind === 'deleted' ? t('whiteboard.page.exportFile') : t('whiteboard.page.export')}
          </button>
        </div>
      )}
      {exportNote && <div className="wbp-banner wbp-banner--quiet" role="status">{exportNote.text}</div>}
      {goneNote && <div className="wbp-banner wbp-banner--quiet" role="status">{goneNote}</div>}
      <div className="wbp-body">
        {/* Pages open in a panel on the board's right; the board stays in view on its left. */}
        <PagePopupProvider>
          <div className="wbp-canvas" ref={setCanvasEl} data-loading={placed ? undefined : ''} data-two-rows={canvasBox && canvasBox.width < TWO_ROW_CANVAS_PX ? '' : undefined}>
            <Suspense fallback={<LoadingSkeleton shape="canvas" label={t('common.loading')} />}>
              <LazyWhiteboardCanvas boardSlug={slug} initialScene={load.scene} onApi={onCanvasApi} pictures={pictures} onSceneChange={onSceneChange} topRight={controlsAside ? null : controls} onSelection={setSelection} workBox={work?.box ?? null} region={region} onRegion={setRegion} quickBox={quickBox} chipMarks={chipMarks} onEmpty={setEmpty} onOpenBoard={onOpen}
                trackView={runner.cards.length > 0 || runner.held.length > 0 || runner.readFailed}
                overlay={(view, size) => <BoardChatsLayer runner={runner} vault={vault ?? ''} bus={bus} view={view} size={size} t={t} superOn={!!presence?.on} />}
              />
            </Suspense>
            {controlsAside && <div className="wbp-float-right" data-testid="wbp-controls-aside">{controls}</div>}
            <div className="wbp-float-left">
              {explorerToggle}
              <BoardTitle slug={slug} name={name} group={group} />
            </div>
            {empty && placed && (
              <div className="wbp-empty" data-testid="wb-empty-invite">
                <p className="wbp-empty-title">{t('whiteboard.top.emptyTitle')}</p>
                <p className="wbp-empty-body">{t('whiteboard.top.emptyBody')}</p>
                <div className="wbp-empty-actions">
                  <button type="button" className="wbp-btn" onClick={() => canvasRef.current?.addNote()}>{t('whiteboard.top.emptyNote')}</button>
                  <button type="button" className="wbp-btn" onClick={() => setSeed((s) => ({ n: (s?.n ?? 0) + 1, mode: 'quick', text: t('whiteboard.top.flowPrompt') }))}>{t('whiteboard.top.emptyFlow')}</button>
                  <button type="button" className="wbp-btn" onClick={() => setSeed((s) => ({ n: (s?.n ?? 0) + 1, mode: 'super', text: '' }))}>{t('whiteboard.top.emptySuper')}</button>
                </div>
              </div>
            )}
            {/* Mounted whatever Super's state: Hızlı düzenle needs no Super (Decision 2). */}
            {(
              <BoardSuperField
                key={slug}
                bus={bus}
                board={slug}
                selection={selection}
                canvas={canvasBox}
                region={region}
                canvasApi={getCanvasApi}
                onChipMarks={setChipMarks}
                seed={seed}
                runner={runner}
              />
            )}
          </div>
        </PagePopupProvider>
      </div>
    </div>
  );
}

/** The board's name in the top strip: its folder path, then the name; a click renames it. */
function BoardTitle({ slug, name, group }: { slug: string; name: string; group: string | null }) {
  const { t } = useI18n();
  const rename = useRenameWhiteboard();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (next && next !== name) rename.mutate({ slug, name: next });
  };
  if (editing) {
    return (
      <input
        className="wbp-title-input"
        data-testid="wb-top-name-input"
        aria-label={t('whiteboard.top.rename')}
        value={value}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          else if (e.key === 'Escape') { e.preventDefault(); setValue(name); setEditing(false); }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className="wbp-title"
      data-testid="wb-top-name"
      title={t('whiteboard.top.rename')}
      onClick={() => { setValue(name); rename.reset(); setEditing(true); }}
    >
      {group && <span className="wbp-title-path">{group.split('/').join(' / ')} /&nbsp;</span>}
      <span className="wbp-title-name">{name}</span>
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
      {rename.isError && <span className="wbp-title-error" role="alert" data-testid="wb-top-name-error">{t('whiteboard.top.renameError')}</span>}
    </button>
  );
}

/**
 * Keep the board in the URL hash, so a reload lands back on it. Only the project in front
 * writes it (one URL per window); leaving the page takes it off.
 */
function useBoardHash(slug: string): void {
  const { isActive } = useVault();
  useEffect(() => {
    if (!isActive) return;
    forgetLoadBoardHash();
    writeHash(formatBoardHash(slug, window.location.hash));
  }, [isActive, slug]);
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  useLayoutEffect(() => () => {
    if (activeRef.current) writeHash(clearBoardHash(window.location.hash));
  }, []);
}

/** Replace the hash in place: a board switch is not a step the browser's Back should walk. */
function writeHash(hash: string): void {
  if (window.location.hash === hash || (!hash && !window.location.hash)) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + hash);
}

function SaveStatus({ state }: { state: SaveState }) {
  const { t } = useI18n();
  switch (state.kind) {
    case 'saved':
      return <span className="wbp-status" role="status">{t('whiteboard.page.saved')}</span>;
    case 'saving':
      return <span className="wbp-status" role="status">{t('whiteboard.page.saving')}</span>;
    case 'retrying':
      return <span className="wbp-status wbp-status--bad" role="status" title={state.reason}>{t('whiteboard.page.notSaved')}</span>;
    case 'failed':
      // Short here; the reason and Export are in the banner over the board.
      return <span className="wbp-status wbp-status--bad" role="alert" title={state.reason}>{t('whiteboard.page.notSaved')}</span>;
    case 'deleted':
      return <span className="wbp-status wbp-status--bad" role="alert">{t('whiteboard.page.notSaved')}</span>;
  }
}
