import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { requestElementFocus } from '../../lib/boardElementFocus';
import type { BoardFocus } from '../../lib/designShown';
import { BoardFocusRing, focusBox } from './BoardFocusRing';
import { useI18n } from '../../context/I18nContext';
import { useApi, useVault, useVaultId } from '../../context/VaultContext';
import { hydrateBoardChats, isBoardChatsRead, setBoardChatWords } from './boardChatsStore';
import { hydrateWhiteboardPrefs, isWhiteboardPrefsHydrated } from './whiteboardPrefs';
import { showsDesignBadge, useRenameWhiteboard, useRestoreWhiteboard, useWhiteboardEditor, useWhiteboardList } from '../../hooks/useWhiteboards';
import type { SaveState } from '../../hooks/whiteboardSaveLoop';
import type { ExportNote } from '../../lib/exportDownload';
import { LazyWhiteboardCanvas } from './LazyWhiteboardCanvas';
import { libraryDesignKey, libraryTrashId, useDesignUsers } from '../../hooks/useBoardLibraries';
import { useQueryClient } from '@tanstack/react-query';
import { LoadingSkeleton } from '../common/LoadingSkeleton';
import { PagePopupProvider } from './PagePopup';
import { DEFAULT_BOARD_SLUG, goneBoardTarget } from '../../pages/whiteboards/boardSwitcherLogic';
import { clearBoardHash, forgetLoadBoardHash, formatBoardHash } from '../../pages/whiteboards/boardHash';
import { BoardSuperField, type FieldSeed, type FieldWork } from './BoardSuperField';
import { useBoardChatRunner } from './useBoardChatRunner';
import { BoardChatsLayer } from './BoardChats';
import { showMemberFromPage, useSuperPresence } from '../../lib/superPageBridge';
import type { Region } from './quickEditLogic';
import type { BoardOpenAt } from './boardPlace';
import { useCanvasBox } from '../../pages/whiteboards/useCanvasBox';
import { useTopRowFit } from '../../pages/whiteboards/useTopRowFit';
import { BoardSyncButton } from '../../pages/whiteboards/BoardSyncButton';
import { boardSizeNotice } from '../../pages/whiteboards/boardSize';
import type { SelectionRef } from './agentDrop';
import type { LibraryPill, WhiteboardCanvasApi } from './LazyWhiteboardCanvas';
import { LiveShareButton } from '../shares/ShareSheet';
import { GuestChangesButton } from './GuestChangesButton';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import '../../pages/WhiteboardsPage.css';

/**
 * One board's editor (C14, task super-sag-panel): the Whiteboard page's full-bleed editor, shared
 * with the Super panel. The page mounts it as before; the Super panel mounts it `compact` (no
 * `#board=` hash, no title float, its explorer toggle absent) so a board presented there is the
 * real board: drawn on, commented and saved to the same file.
 *
 * AgentSurface stays mounted while other pages show, so the panel and the page can hold the same
 * board in one window. Both edit (task tahta-sag-panel, owner 28 Nov: a board shown in the panel
 * must be editable there): each has its own save loop on the same file, the server merges every
 * save element by element, and a write in one makes the other poll at once (boardWriteSignal.ts),
 * so neither overwrites the other and the second view follows live. The panel has no board
 * composer of its own: the chat's composer sits beside it, and a selection on the board drops
 * its chip there (`chatConv`).
 */

export function WhiteboardEditor(props: EditorProps) {
  const { t } = useI18n();
  // Keyed by project too: a window holds several live projects and every one has its own boards.
  const { vault } = useVaultId();
  // The page reads the board chats and the page prefs in its own gate; the panel mounts this
  // editor without that page, so it reads them here (a quick edit needs the store's api).
  const api = useApi();
  const key = vault ?? '';
  const [readFor, setReadFor] = useState<string | null>(() => (isWhiteboardPrefsHydrated(key) && isBoardChatsRead(key) ? key : null));
  setBoardChatWords(key, t);
  useEffect(() => {
    if (readFor === key) return;
    let live = true;
    void Promise.all([
      hydrateWhiteboardPrefs(key, {
        load: () => api.get<{ settings: unknown }>('/whiteboard-prefs').then((r) => r.settings),
        save: (values) => api.put('/whiteboard-prefs', { settings: values }),
      }),
      hydrateBoardChats(key, api),
    ]).then(() => { if (live) setReadFor(key); });
    return () => { live = false; };
  }, [api, key, readFor]);
  if (readFor !== key) return <div className="wbp-editor" />;
  return <BoardEditor {...props} />;
}

interface EditorProps {
  slug: string;
  /** The board runs in its own window (PresentWindow): its AI Team line names the main window. */
  ownWindow?: boolean;
  /** Open another board (a board link on the canvas, the page's move after a deletion). */
  onOpen?: (slug: string) => void;
  goneNote?: string | null;
  /** The page: the board went from disk; it moves to `next` and says `text` there. */
  onGone?: (next: string, text: string) => void;
  /** The Super panel: the board went from disk; its tab closes with `text`. */
  onRemoved?: (text: string) => void;
  /** The explorer's recent boards, newest first: where a board deleted elsewhere moves the page. */
  recent?: readonly string[];
  /** The "show the board list" button, when the explorer is hidden. */
  explorerToggle?: ReactNode;
  /** The Super panel's form: no URL hash, no title float (its tab names the board). */
  compact?: boolean;
  /** The compact editor's chat: its composer's scratch id, where a selection on the board drops
   *  its chip (null: no chat to drop it in). The page leaves it out and keeps its own composer. */
  chatConv?: string | null;
  /** The board is drawn and placed (the panel fits it to its tab then). */
  onPlaced?: (api: WhiteboardCanvasApi | null) => void;
  /** Studio's flow canvas: a board too wide to read whole opens at its width, top first. */
  openAt?: BoardOpenAt;
  /** Opens framed on this place with a ring round it (`super open whiteboard … --at`, or what an
   *  agent wrote last). His first press on the board takes the ring away. */
  focus?: BoardFocus;
}
/** Below this canvas width the tools go to a second row under the name and Share (Tur 1:
 *  nothing in the top strip overlaps). */
const TWO_ROW_CANVAS_PX = 1100;
/** The comments column (direction A): its width, and the board below which it floats instead. */
const COMMENTS_COLUMN_PX = 344;
const COMMENTS_MIN_BOARD_PX = 400;

// ── one board, full-bleed ────────────────────────────────────────────────────────────────────

const NO_RECENT: readonly string[] = [];

function BoardEditor({ slug, onOpen, goneNote = null, onGone, onRemoved, recent = NO_RECENT, explorerToggle, compact = false, onPlaced, chatConv = null, ownWindow = false, openAt = 'fit', focus }: EditorProps) {
  const { t, locale } = useI18n();
  const { load, saveState, bytes, gone, onApi, onSceneChange: onSceneSave, exportFile, pictures, flush, flushAndWait, refresh, retry, placed, themeFrom } = useWhiteboardEditor(slug, !compact, openAt);
  const sizeNotice = boardSizeNotice(bytes);
  const { bus, vault } = useVault();
  // By content: a stage record read again names the same place.
  const focusKey = focus ? JSON.stringify(focus) : '';
  const [ring, setRing] = useState<BoardFocus | null>(null);
  useLayoutEffect(() => {
    const at = focusKey ? JSON.parse(focusKey) as BoardFocus : null;
    setRing(at);
    if (at) requestElementFocus(vault, slug, at.ids);
  }, [vault, slug, focusKey]);
  // The board writing field (2026-11-11), on every ready board.
  const [selection, setSelection] = useState<SelectionRef | null>(null);
  // Bumped on every content change: the writing field drops the chips of shapes that were deleted.
  const [sceneTick, setSceneTick] = useState(0);
  const onSceneChange = useCallback((els: Parameters<typeof onSceneSave>[0]) => { onSceneSave(els); setSceneTick((n) => n + 1); }, [onSceneSave]);
  const [work, setWork] = useState<FieldWork | null>(null);
  // The empty region the owner dragged out, and the box a quick edit is drawing in (task
  // tahta-hizli-duzenle): page state, so the canvas draws them and the field sends them.
  const [region, setRegion] = useState<Region | null>(null);
  const [quickBox, setQuickBox] = useState<Region | null>(null);
  useEffect(() => { setRegion(null); setQuickBox(null); }, [slug]);
  // An empty board invites a start; its two composer buttons seed the box.
  const [empty, setEmpty] = useState(false);
  const [seed, setSeed] = useState<FieldSeed | null>(null);
  // The canvas, measured once: the writing field's place and whether the page's controls fit
  // in Excalidraw's top row both read it.
  const [canvasEl, setCanvasEl] = useState<HTMLDivElement | null>(null);
  const canvasBox = useCanvasBox(canvasEl);
  // The comments column (direction A): a slot beside the canvas that pushes it while open; the
  // board keeps at least 400 px (a narrow window still gets a fixed place, so nothing overlaps),
  // else the panel floats over it as before.
  const [commentsDockEl, setCommentsDockEl] = useState<HTMLDivElement | null>(null);
  const [commentsDocked, setCommentsDocked] = useState(false);
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const bodyBox = useCanvasBox(bodyEl);
  const commentsRoom = !compact && !!bodyBox && bodyBox.width >= COMMENTS_MIN_BOARD_PX + COMMENTS_COLUMN_PX;
  useRightColumn(commentsRoom && commentsDocked ? commentsDockEl : null);
  useToolbarFit(canvasEl, canvasBox?.width ?? 0, commentsRoom && commentsDocked);
  // The save state and the Sync button ride Excalidraw's top-right row while it fits the
  // canvas, else their own corner group under it (useTopRowFit decides, and re-measures on every
  // width change of the row or its controls).
  const [toggleEl, setToggleEl] = useState<HTMLElement | null>(null);
  const controlsAside = useTopRowFit(toggleEl, canvasBox, locale);
  const canvasRef = useRef<WhiteboardCanvasApi | null>(null);
  // Only the area a request was sent with: one the owner drew since stays (review r1).
  const clearRegion = useCallback((only: Region) => setRegion((cur) => (cur && cur.every((v, i) => v === only[i]) ? null : cur)), []);
  // A request that gave nothing back (refused, failed, stopped) returns its area, unless he drew another.
  const giveBackRegion = useCallback((area: Region) => setRegion((cur) => cur ?? area), []);
  // The board's one-message slot, queue and chat cards (C7): lives as long as this editor.
  const runner = useBoardChatRunner(slug, { vault: vault ?? '', bus, flush, saveKind: saveState.kind, clearRegion, giveBackRegion, setQuickBox, setWork, t });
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
  useBoardHash(compact ? null : slug);
  // The panel fits the board to its tab once it is placed.
  const placedRef = useRef(onPlaced);
  placedRef.current = onPlaced;
  useEffect(() => { if (placed) placedRef.current?.(canvasRef.current); }, [placed]);

  const doExport = async () => setExportNote(await exportFile());
  // The list first: a rename patches it, never the loaded board.
  const listed = boards.data?.find((b) => b.slug === slug)?.name;
  const group = boards.data?.find((b) => b.slug === slug)?.group ?? null;
  const design = showsDesignBadge(boards.data?.find((b) => b.slug === slug));
  const name = listed || (load.kind === 'ready' ? load.name : slug);
  // Design libraries (L8): the ones this board uses, and the boards using this one.
  const [libsUsed, setLibsUsed] = useState<ReadonlyArray<LibraryPill>>([]);
  useEffect(() => { setLibsUsed([]); }, [slug]);
  const onLibraries = useCallback((libs: ReadonlyArray<LibraryPill>) => {
    setLibsUsed((prev) => (prev.length === libs.length && prev.every((p, i) => p.slug === libs[i].slug && p.name === libs[i].name && !!p.theme === !!libs[i].theme && p.issue?.message === libs[i].issue?.message) ? prev : libs));
  }, []);
  const usedBy = useDesignUsers(design ? slug : null).data?.boards.length ?? 0;

  // The open board went from disk (the CLI, an agent, another window; useWhiteboardEditor): the
  // page moves to the most recent other board that still exists, else the default, and says so
  // there. Never off the default board, which the server makes again on the next ask.
  // The Super panel (compact) closes the board's tab instead, with the same note.
  const goneRef = useRef({ onGone, onOpen, onRemoved, recent, name, boards: boards.data });
  goneRef.current = { onGone, onOpen, onRemoved, recent, name, boards: boards.data };
  useEffect(() => {
    if (!gone || slug === DEFAULT_BOARD_SLUG) return;
    const cur = goneRef.current;
    // A function replacement: a `$` in the name is text, never a pattern.
    const text = t('whiteboard.page.goneNote').replace('{board}', () => cur.name);
    if (compact) { cur.onRemoved?.(text); return; }
    const existing = cur.boards ? new Set(cur.boards.map((b) => b.slug)) : null;
    const next = goneBoardTarget(slug, cur.recent, existing);
    cur.onGone?.(next, text);
    cur.onOpen?.(next);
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
              <button type="button" className="wbp-btn" onClick={retry}>{t('whiteboard.page.retry')}</button>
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
      {sizeNotice && (
        <div className={`wbp-banner wbp-banner--${sizeNotice.tone}`} role="status" data-testid="wb-size-notice">
          {t(sizeNotice.key).replace('{mb}', () => String(sizeNotice.vars.mb))}
        </div>
      )}
      {exportNote && <div className="wbp-banner wbp-banner--quiet" role="status">{exportNote.text}</div>}
      {goneNote && <div className="wbp-banner wbp-banner--quiet" role="status">{goneNote}</div>}
      <div className="wbp-body" ref={setBodyEl}>
        {/* Pages open in a panel on the board's right; the board stays in view on its left. */}
        <PagePopupProvider>
          <div className="wbp-canvas" ref={setCanvasEl} onPointerDownCapture={ring ? () => setRing(null) : undefined} data-loading={placed ? undefined : ''} data-two-rows={canvasBox && canvasBox.width < TWO_ROW_CANVAS_PX ? '' : undefined}>
            <Suspense fallback={<LoadingSkeleton shape="canvas" label={t('common.loading')} />}>
              <LazyWhiteboardCanvas boardSlug={slug} openAt={openAt} initialScene={load.scene} onApi={onCanvasApi} pictures={pictures} onSceneChange={onSceneChange} topRight={controlsAside ? null : controls} onSelection={setSelection} workBox={work?.box ?? null} memberMarks={runner.memberMarks} commentsAsk={runner.commentsAsk} commentsDock={commentsRoom ? commentsDockEl : undefined} onCommentsPanel={setCommentsDocked} commentsSuspended={!!presence?.dockOpen} onMemberMark={(slug) => showMemberFromPage(bus, slug)} region={region} onRegion={setRegion} quickBox={quickBox} onEmpty={setEmpty} onOpenBoard={onOpen} onLibraries={onLibraries} themeFrom={themeFrom}
                trackView={!!ring || runner.cards.length > 0 || runner.held.length > 0 || runner.readFailed}
                overlay={(view, size) => {
                  const at = ring && focusBox(canvasRef.current?.excalidraw.getSceneElements() ?? [], ring);
                  return <>
                    {at && <BoardFocusRing box={at} view={view} changed={!!ring.changed} />}
                    <BoardChatsLayer runner={runner} vault={vault ?? ''} bus={bus} view={view} size={size} t={t} superOn={!!presence?.on} />
                  </>;
                }}
              />
            </Suspense>
            {controlsAside && <div className="wbp-float-right" data-testid="wbp-controls-aside">{controls}</div>}
            {!compact && (
              <div className="wbp-float-left">
                {explorerToggle}
                <BoardTitle slug={slug} name={name} group={group} design={design} />
                <LibraryPills used={libsUsed} usedBy={usedBy} onOpen={onOpen} />
              </div>
            )}
            {empty && placed && !compact && (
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
            {/* Mounted whatever Super's state: Hızlı düzenle needs no Super (Decision 2). In the
                chat's panel it draws no box: it only drops the selection's chips in that chat. */}
            {(
              <BoardSuperField
                key={slug}
                bus={bus}
                board={slug}
                selection={selection}
                sceneTick={sceneTick}
                canvas={canvasBox}
                region={region}
                canvasApi={getCanvasApi}
                seed={seed}
                runner={runner}
                chatConv={compact ? chatConv : undefined}
                ownWindow={ownWindow}
                besideColumn={commentsRoom && commentsDocked && !presence?.dockOpen}
              />
            )}
          </div>
          {commentsRoom && <div className={`wbp-comments-col${commentsDocked ? ' wbp-comments-col--on' : ''}`} ref={setCommentsDockEl} data-testid="wbp-comments-col" />}
        </PagePopupProvider>
      </div>
    </div>
  );
}

/**
 * The comments column narrows the board: Excalidraw's toolbar (a fixed ~650 px) would run past
 * the board's edges and under the column. While the column is open it is scaled down to fit the
 * board (`--wbp-tool-zoom`), tools and their menus intact; closed, it is its own size again.
 */
function useToolbarFit(canvas: HTMLElement | null, width: number, on: boolean) {
  useLayoutEffect(() => {
    if (!canvas) return undefined;
    const fit = () => {
      const bar = canvas.querySelector<HTMLElement>('.App-toolbar');
      if (!on || !bar || width <= 0) { canvas.style.removeProperty('--wbp-tool-zoom'); return; }
      const zoom = parseFloat(getComputedStyle(bar).zoom || '1') || 1;
      const natural = bar.getBoundingClientRect().width / zoom;
      const scale = natural > 0 ? Math.min(1, (width - 24) / natural) : 1;
      if (scale < 1) canvas.style.setProperty('--wbp-tool-zoom', scale.toFixed(3));
      else canvas.style.removeProperty('--wbp-tool-zoom');
    };
    fit();
    // The toolbar mounts with the lazy canvas: read again once it is there.
    const id = window.setTimeout(fit, 600);
    return () => { window.clearTimeout(id); canvas.style.removeProperty('--wbp-tool-zoom'); };
  }, [canvas, width, on]);
}

/**
 * While the comments column is open, the page says how much of the window's right side it takes
 * (`--dc-right-column`, px from the viewport's right edge to the column's left): the floating
 * Super pill keeps 16 px left of it, as it keeps above `--dc-bottom-strip`.
 */
function useRightColumn(el: HTMLElement | null) {
  useEffect(() => {
    const root = document.documentElement;
    if (!el) { root.style.removeProperty('--dc-right-column'); return undefined; }
    const read = () => {
      const r = el.getBoundingClientRect();
      const taken = r.width > 0 ? Math.max(0, Math.round(window.innerWidth - r.left)) : 0;
      if (taken > 0) root.style.setProperty('--dc-right-column', `${taken}px`);
      else root.style.removeProperty('--dc-right-column');
    };
    read();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(el);
    window.addEventListener('resize', read);
    return () => { ro?.disconnect(); window.removeEventListener('resize', read); root.style.removeProperty('--dc-right-column'); };
  }, [el]);
}

/**
 * Beside the title (L8): "Tema: PWA 00 - Tokens ↗" for the board its themes come from (atomik
 * zincir: the board draws no theme section of its own), "Kütüphane: UI Kit ↗" for each library
 * this board uses (a click opens it), and "Kütüphane · 2 pano kullanıyor" on a board other boards
 * use as a library.
 */
function LibraryPills({ used, usedBy, onOpen }: { used: ReadonlyArray<LibraryPill>; usedBy: number; onOpen?: (slug: string) => void }) {
  const { t } = useI18n();
  if (!used.length && !usedBy) return null;
  return (
    <span className="wbp-lib-pills" data-testid="wb-lib-pills">
      {usedBy > 0 && (
        <span className="wbp-lib-pill" data-testid="wb-lib-usedby">{t(usedBy === 1 ? 'whiteboard.design.lib.usedBy.one' : 'whiteboard.design.lib.usedBy').replace('{n}', String(usedBy))}</span>
      )}
      {[...used].sort((a, b) => +!!b.theme - +!!a.theme).map((l) => (l.issue ? <ThemeIssuePill key={l.slug} pill={l} onOpen={onOpen} /> : (
        <button key={l.slug} type="button" className="wbp-lib-pill wbp-lib-pill--link" data-testid={l.theme ? 'wb-theme-pill' : 'wb-lib-pill'} disabled={!onOpen} onClick={() => onOpen?.(l.slug)}>
          {t(l.theme ? 'whiteboard.design.theme.pill' : 'whiteboard.design.lib.pill').replace('{lib}', l.name)} ↗
        </button>
      )))}
    </span>
  );
}

/**
 * The theme source pill when its themes are NOT drawn (atomik zincir: the board has no source card
 * to show it): why, in words, and the way back the old card offered: Restore for a trashed source,
 * Try again for one that could not load, Open (the board where the chain breaks) for the rest.
 */
function ThemeIssuePill({ pill, onOpen }: { pill: LibraryPill; onOpen?: (slug: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { vault } = useVault();
  const restore = useRestoreWhiteboard();
  const issue = pill.issue!;
  const lib = pill.name;
  const key = issue.state === 'trashed' ? 'whiteboard.design.lib.themeTrashed' : issue.state === 'missing' ? 'whiteboard.design.lib.themeMissing'
    : issue.state === 'unreachable' ? 'whiteboard.design.lib.unreachable' : issue.state === 'corrupt' ? 'whiteboard.design.lib.corrupt'
    : issue.state === 'cycle' ? 'whiteboard.design.theme.cycle' : issue.state === 'empty' ? 'whiteboard.design.theme.empty' : 'whiteboard.design.theme.chain';
  const text = t(key).replace('{lib}', lib).replace('{via}', issue.via ?? '');
  const trashId = issue.state === 'trashed' ? libraryTrashId(qc, vault, pill.slug) : undefined;
  const refetch = () => void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, pill.slug), exact: true });
  let action: ReactNode = null;
  if (trashId) {
    action = <button type="button" className="wbp-lib-pill__act" disabled={restore.isPending} onClick={() => restore.mutate(trashId, { onSuccess: refetch })}>{t('whiteboard.design.lib.restore')}</button>;
  } else if (issue.state === 'unreachable') {
    action = <button type="button" className="wbp-lib-pill__act" onClick={refetch}>{t('whiteboard.design.lib.retry')}</button>;
  } else if (onOpen && issue.state !== 'missing') {
    const target = (issue.state === 'chain' || issue.state === 'cycle') && issue.via ? issue.via : pill.slug;
    action = <button type="button" className="wbp-lib-pill__act" onClick={() => onOpen(target)}>{t('whiteboard.design.theme.open')} ↗</button>;
  }
  return (
    <span className="wbp-lib-pill wbp-lib-pill--warn" role="status" data-testid="wb-theme-pill-issue" data-state={issue.state} title={text}>
      <span className="wbp-lib-pill__text">⚠ {text}</span>
      {action}
    </span>
  );
}

/** The board's name in the top strip: its folder path, then the name; a click renames it. */
function BoardTitle({ slug, name, group, design }: { slug: string; name: string; group: string | null; design?: boolean }) {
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
      {design && <span className="wbp-title-badge" data-testid="wb-design-badge" title={t('whiteboard.design.badgeTitle')}>{t('whiteboard.design.badge')}</span>}
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
      {rename.isError && <span className="wbp-title-error" role="alert" data-testid="wb-top-name-error">{t('whiteboard.top.renameError')}</span>}
    </button>
  );
}

/**
 * Keep the board in the URL hash, so a reload lands back on it. Only the project in front
 * writes it (one URL per window); leaving the page takes it off.
 */
function useBoardHash(slug: string | null): void {
  const { isActive } = useVault();
  useEffect(() => {
    if (!isActive || slug === null) return;
    forgetLoadBoardHash();
    writeHash(formatBoardHash(slug, window.location.hash));
  }, [isActive, slug]);
  // The compact editor (slug null) never wrote the hash, so it never clears it.
  const activeRef = useRef(isActive && slug !== null);
  activeRef.current = isActive && slug !== null;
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
