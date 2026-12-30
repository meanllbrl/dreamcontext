import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BoardComments } from './BoardComments';
import type { CommentsAskHost } from './useBoardChatRunner';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  CaptureUpdateAction, Excalidraw, convertToExcalidrawElements, getCommonBounds, getSceneVersion, newElementWith,
  reconcileElements, restoreElements,
} from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile';
import type {
  ExcalidrawElement, ExcalidrawEmbeddableElement, NonDeleted, OrderedExcalidrawElement,
} from '@excalidraw/excalidraw/element/types';
import { emitInstance, useVault } from '../../context/VaultContext';
import { requestOpenAgents } from '../../lib/openAgents';
import { openExternalUrl } from '../../lib/desktop';
import { DEFAULT_WIDGET_BOXES, DEFAULT_WIDGET_SIZES, WIDGET_SIZES, isCardColor, nearestWidgetSize, type CardColor, type WidgetPayload, type WidgetSize } from '../../lib/whiteboardWidgets';
import { handleLinkOpen, installHyperlinkGuard } from './linkRouting';
import { usePagePopup } from './PagePopup';
import { reconcileRemoteScene, sceneSignature } from './sceneSync';
import { isPictureOf, openViewCentre, type BoardPictures } from './boardPictures';
import { openingView, readViewport, type BoardOpenAt } from './boardPlace';
import { installPictureLod } from './pictureLod';
import { useBoardPictureLoader } from './useBoardPictureLoader';
import { usePicturesLeaveWhole } from './usePicturesLeaveWhole';
import { WidgetPalette } from './WidgetPalette';
import { LinkPaste, type PasteAs, type PasteState } from './LinkPaste';
import { BOARD_DRAG_TYPE, linkPayload, looksLikeUrl } from './paletteLogic';
import {
  WIDGET_STROKE, hasWidgetStroke, isValidRefFor, isWidgetLink, newElementId, newTodoItemId, readWidgetPayload, selectionIsOnlyWidgets,
  widgetLink,
} from './widgetModel';
import { freeSpot, placeNewWidget, widgetSizeOf } from './widgetSize';
import { WidgetSizePicker } from './WidgetSizePicker';
import {
  linkOpenerId, samePicker, setWidgetColor, setWidgetSize, sizePickerFor, subscribeWidgetActivation,
  subscribeWidgetSnapping, type SizePickerState,
} from './canvasGestures';
import { boardAfterWheel } from './htmlWidgetFrame';
import { useCanvasPalette } from './useCanvasPalette';
import { useCanvasWrapEffects } from './useCanvasWrapEffects';
import { WhiteboardHostContext, useDataTheme, useWbText, type WhiteboardHost } from './whiteboardHost';
import { WIDGET_REGISTRY } from './widgets/registry';
import { WidgetFrame, WidgetNotice } from './widgets/WidgetFrame';
import { sameWidgetSlot, widgetSlotProps, type WidgetSlotProps } from './widgetSlot';
import { installImageThemeShim } from '../../lib/excalidrawImageTheme';
import { selectionRef, selectionUnitIds, type DropElement, type SelectionRef } from './agentDrop';
import { sendIds } from './boardComposerLogic';
import { RegionOutline, useRegionCapture } from './RegionOutline';
import { quickEditScope, type QuickScope, type Region, type ScopeElement } from './quickEditLogic';
import { findAgent, useAgents } from '../../hooks/useAgents';
import { AgentAvatar } from '../agents/AgentAvatar';
import { BoardDesignContext, DesignZoomContext } from './BoardDesignContext';
import { createDesignZoom } from './designStill';
import { boardLibraryRefs, nextBoardDesign } from './boardDesign';
import { useBoardLibraries } from '../../hooks/useBoardLibraries';
import { withThemeFrom, type DesignElementLike } from '../../lib/whiteboardDesign';
import './WhiteboardCanvas.css';

// A picture keeps its own pixels in dark mode, WebKit included — see excalidrawImageTheme.ts.
installImageThemeShim();
// After the shim, so it wraps it: a preview gets the same dark-mode treatment as the picture.
installPictureLod();

/** The scene the page hands in once, at mount. The page remounts (via `key`) for another board. */
export interface WhiteboardScene {
  elements: readonly unknown[];
  appState?: Record<string, unknown>;
}

/**
 * What the page gets to drive the canvas with (D5). Everything it needs to reconcile lives
 * here, so the page never imports the heavy Excalidraw bundle itself.
 */
export interface WhiteboardCanvasApi {
  excalidraw: ExcalidrawImperativeAPI;
  /** Fold a polled (or PUT-merged) remote element list into the live scene:
   *  `restoreElements(remote, null)` + `reconcileElements`, applied with `CaptureUpdateAction.NEVER`.
   *  Does NOT fire `onSceneChange`: nothing the user did changed. */
  applyRemoteElements: (remote: readonly unknown[], gone?: ReadonlySet<string>) => void;
  /** Take pictures the board refused for good off the scene, and say why. */
  dropPictures: (fileIds: readonly string[], reason: string) => void;
  /** Every element, tombstones included: the list a save sends. */
  getElements: () => readonly OrderedExcalidrawElement[];
  /** {@link sceneSignature} of that list: equal means a save would write nothing new. */
  getSceneVersion: () => number;
  /** What a send is about (the one place it is built): the chipped elements plus the owner's
   *  picks still selected (uncapped), as the quick edit's scope (C3: grown by bound text and group members,
   *  with this page's identities) and as the Super's selection (its wire tail capped by
   *  `selectionRef` itself). Null parts with nothing to send about. */
  sendTargets: (chipped: readonly string[], picked: readonly string[]) => { scope: QuickScope | null; sel: SelectionRef | null };
  /** Every element id the scene holds now, tombstones included. */
  sceneIds: () => Set<string>;
  /** Every selected unit now, topmost first, uncapped (the composer chips all of them). */
  selectedUnits: () => string[];
  /** Select exactly these ids (an added drawing becomes the selection, Decision 8). */
  selectIds: (ids: readonly string[]) => void;
  /** Put an empty note in the middle of the view (the empty board's "Add a note"). */
  addNote: () => void;
}

/**
 * One library this board names, as the header shows it. `theme`: the board its themes come from
 * (frontmatter); `issue`: why those themes are not drawn (atomik zincir: a break anywhere down the
 * theme chain), so the header never claims a source the cards are not drawn in.
 */
export interface LibraryPill {
  slug: string;
  name: string;
  theme?: boolean;
  issue?: { state: string; message: string; via?: string };
}

export interface WhiteboardCanvasProps {
  /** The board this canvas shows: agent cards send it, and a drop's references name it. */
  boardSlug: string;
  /** How the page opens this board (boardPlace.ts): the pictures it will show come down first. */
  openAt?: BoardOpenAt;
  initialScene: WhiteboardScene;
  onApi?: (api: WhiteboardCanvasApi | null) => void;
  /** The board's pictures: the canvas fetches the ones it lacks (boardPictures.ts). */
  pictures?: BoardPictures;
  /** Called when the scene's content changed (not on a mere selection or scroll), with every
   *  element including tombstones. The page debounces its save. */
  onSceneChange?: (elements: readonly OrderedExcalidrawElement[]) => void;
  /** A clicked `dreamcontext://<kind>/<id>` element link. Default: a task or knowledge page opens
   *  in the board page's page popup when there is one, else on its own page in the app. */
  onInternalLink?: (kind: string, id: string) => void;
  /** The page's own controls in the canvas's top-right row, before "+ Add" (the save state and
   *  the agents toggle, 2026-11-11). Read through a context, so a change never re-renders the
   *  whole Excalidraw. */
  topRight?: ReactNode;
  /** The live selection, as the board's writing field sends it (null: nothing selected). Called
   *  only when the selected ids or the scene changed. */
  onSelection?: (sel: SelectionRef | null) => void;
  /** An area (scene coordinates) to outline while the Super works on it: an overlay, never a
   *  scene element, so it is not saved and leaves no history entry. */
  workBox?: [number, number, number, number] | null;
  /** AI Team members working on a message sent from this board: a face mark at each spot (plan
   *  tahta-uye-sohbet Decision 10); a click shows that member in the dock window. */
  memberMarks?: ReadonlyArray<{ slug: string; name: string; box: [number, number, number, number] }>;
  /** The owner's board: the Comments panel can send its waiting comments to an agent (tahta-yorum-ajana). */
  commentsAsk?: CommentsAskHost;
  /** The board card's comments column (direction A): undefined floats the panel over the board. */
  commentsDock?: HTMLElement | null;
  onCommentsPanel?: (open: boolean) => void;
  /** The Super window holds the right edge: the comments column steps away. */
  commentsSuspended?: boolean;
  onMemberMark?: (slug: string) => void;
  /** The empty region the owner dragged out (Decision 12), drawn dashed over the canvas. */
  region?: Region | null;
  /** A new region, or null when a click, Escape or a shape selection clears it. */
  onRegion?: (region: Region | null) => void;
  /** The area a quick edit is drawing in (the region or the selection's box): it glows. */
  quickBox?: Region | null;
  /** The board holds nothing (every element deleted, or none yet): the page invites a start. */
  onEmpty?: (empty: boolean) => void;
  /** A board link card was opened: show that board (the page's own board switch). */
  onOpenBoard?: (slug: string) => void;
  /** The board chats' layer (task tahtada-ajanla-calisma): drawn over the canvas with the live
   *  viewport, so a card stays pinned to its spot through pan and zoom. */
  overlay?: (view: { scrollX: number; scrollY: number; zoom: number }, size: { width: number; height: number }) => ReactNode;
  /** The design libraries this board uses, each time they change (the page header names them). */
  onLibraries?: (libs: ReadonlyArray<LibraryPill>) => void;
  /** The board its design themes come from (frontmatter `theme-from`, atomik zincir); never a card on the canvas. */
  themeFrom?: string | null;
  /** Keep the viewport live for `overlay` (the board has cards or waiting pills). */
  trackView?: boolean;
}


/** The page's top-right controls, handed into Excalidraw's own top-right row. */
const TopRightContext = createContext<ReactNode>(null);
function TopRightExtra() {
  return <>{useContext(TopRightContext)}</>;
}


const UI_OPTIONS = {
  tools: { image: true },
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
} as const;


/**
 * The editable whiteboard (D9). A separate component from the read-only viewer
 * (`core/ExcalidrawCanvas.tsx`), whose view-mode guards stay untouched.
 *
 * Widgets are `embeddable` elements with a `dreamcontext://` link (D3): `validateEmbeddable`
 * accepts only that scheme, so Excalidraw's own iframe embed never runs, and `renderEmbeddable`
 * always returns our component (a null would let Excalidraw fall back to its own iframe).
 *
 * Lazy-loaded through `LazyWhiteboardCanvas`, which points Excalidraw at the self-hosted fonts
 * before this module (and the Excalidraw bundle) is imported.
 */
export default function WhiteboardCanvas({ boardSlug, openAt = 'fit', initialScene, onApi, pictures, onSceneChange, onInternalLink, topRight, onSelection, workBox, memberMarks, commentsAsk, commentsDock, onCommentsPanel, commentsSuspended, onMemberMark, region, onRegion, quickBox, onEmpty, onOpenBoard, overlay, trackView, onLibraries, themeFrom = null }: WhiteboardCanvasProps) {
  const tx = useWbText();
  const theme = useDataTheme();
  const phone = useIsMobile();
  const { bus, vault } = useVault();
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const addWidgetRef = useRef<((payload: WidgetPayload, at: { x: number; y: number }) => void) | null>(null);
  // The loaded scene's version: the first settle of an untouched board reports nothing. One that
  // Excalidraw's restore changed (a repaired or re-indexed element bumps its version) does.
  const lastVersion = useRef<number>(-1);
  // The board's design (C6): recomputed only when the scene changed, the state object kept when
  // the design signature did not move (so design cards re-render only on a design edit).
  // Atomik zincir: the frontmatter theme source joins the design as a read-only source, never the scene.
  const themeFromRef = useRef(themeFrom);
  themeFromRef.current = themeFrom;
  const [boardDesign, setBoardDesign] = useState(() => nextBoardDesign(null, withThemeFrom(initialScene.elements as unknown as readonly DesignElementLike[], themeFrom), null, boardSlug));
  // The zoom a far design card reads to draw its still picture (designStill.ts), outside state.
  const [designZoom] = useState(createDesignZoom);
  useEffect(() => () => designZoom.dispose(), [designZoom]);
  const designVersion = useRef<number>(-1);
  const boardDesignRef = useRef(boardDesign);
  boardDesignRef.current = boardDesign;
  // The design libraries the scene names (L8): read on every scene change, so a new instance of a
  // library master starts its library's fetch; a fetched or changed library redraws the design.
  const [libRefs, setLibRefs] = useState(() => boardLibraryRefs(withThemeFrom(initialScene.elements as unknown as readonly DesignElementLike[], themeFrom), boardSlug));
  const libs = useBoardLibraries(libRefs, boardSlug);
  const libsRef = useRef(libs);
  libsRef.current = libs;
  const designElements = useRef<readonly DesignElementLike[]>(initialScene.elements as unknown as readonly DesignElementLike[]);
  useEffect(() => {
    const els = withThemeFrom(designElements.current, themeFrom);
    const refs = boardLibraryRefs(els, boardSlug);
    setLibRefs((prev) => (prev === refs ? prev : refs));
    setBoardDesign((prev) => nextBoardDesign(prev, els, libs, boardSlug));
  }, [libs, boardSlug, themeFrom]);
  const onLibrariesRef = useRef(onLibraries);
  onLibrariesRef.current = onLibraries;
  useEffect(() => {
    // The libraries THIS board names (a chain's deeper ones are theirs), its theme source marked
    // with why its themes are not drawn, when they are not.
    const direct = new Set(libRefs ? libRefs.split(',') : []);
    const ts = boardDesign.design.themeSource;
    const broken = ts && ts.slug === themeFrom && !['ok', 'loading', 'unloaded'].includes(ts.state);
    const issue = broken ? { state: ts.state, message: boardDesign.design.problems.find((p) => p.code.startsWith('theme-source-'))?.message ?? ts.state, ...(ts.via ? { via: ts.via } : {}) } : null;
    onLibrariesRef.current?.([...(libs?.map.values() ?? [])].filter((l) => direct.has(l.slug)).map((l) => ({
      slug: l.slug, name: l.name ?? l.slug, ...(l.slug === themeFrom ? { theme: true, ...(issue ? { issue } : {}) } : {}),
    })));
  }, [libs, libRefs, themeFrom, boardDesign]);
  const [sizePicker, setSizePicker] = useState<SizePickerState | null>(null);
  /** The selection is only widgets: Excalidraw's properties panel and link popup are hidden. */
  const [widgetsOnly, setWidgetsOnly] = useState(false);
  const strokeFixPending = useRef(false);

  const onSceneChangeRef = useRef(onSceneChange);
  onSceneChangeRef.current = onSceneChange;
  const onSelectionRef = useRef(onSelection);
  onSelectionRef.current = onSelection;
  const selectionKey = useRef('');
  // The viewport, kept only while an area is outlined (a pan or zoom then moves the outline).
  // The Super's work box, the empty region and the quick edit's box all follow the viewport.
  const onEmptyRef = useRef(onEmpty);
  onEmptyRef.current = onEmpty;
  const emptyRef = useRef<boolean | null>(null);
  const outlined = !!(workBox || region || quickBox || trackView || memberMarks?.length);
  const workBoxRef = useRef(outlined);
  workBoxRef.current = outlined;
  const regionRef = useRef(region ?? null);
  regionRef.current = region ?? null;
  const onRegionRef = useRef(onRegion);
  onRegionRef.current = onRegion;
  const [view, setView] = useState<{ scrollX: number; scrollY: number; zoom: number } | null>(null);
  useEffect(() => {
    if (!outlined) { setView(null); return; }
    const s = apiRef.current?.getAppState();
    if (s) setView({ scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value });
  }, [outlined, workBox, region, quickBox, trackView, memberMarks]);
  const [readyApi, setReadyApi] = useState<ExcalidrawImperativeAPI | null>(null);
  useRegionCapture(apiRef, readyApi, onRegion, !!region);
  const onInternalLinkRef = useRef(onInternalLink);
  onInternalLinkRef.current = onInternalLink;
  const onOpenBoardRef = useRef(onOpenBoard);
  onOpenBoardRef.current = onOpenBoard;
  // The board page's page popup (PagePopup.tsx), when this canvas sits under one.
  const pagePopup = usePagePopup();
  const pagePopupRef = useRef(pagePopup);
  pagePopupRef.current = pagePopup;
  const txRef = useRef(tx);
  txRef.current = tx;
  const picturesRef = useRef(pictures);
  picturesRef.current = pictures;
  const loadPictures = useBoardPictureLoader(apiRef, picturesRef);
  // A picture drawn from its small copy leaves the board whole (export, copy): usePicturesLeaveWhole.ts.
  const leaveWhole = usePicturesLeaveWhole(apiRef, picturesRef, wrapRef);

  // The panel keeps the card that opened it in view (PagePopup.tsx): it reads and pans this
  // board's viewport, never its zoom.
  useEffect(() => {
    if (!pagePopup) return;
    return pagePopup.attachBoard({
      viewport: () => {
        const s = apiRef.current?.getAppState();
        return s ? { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value } : null;
      },
      setScroll: ({ scrollX, scrollY }) => apiRef.current?.updateScene({ appState: { scrollX, scrollY } }),
      canvasSize: () => {
        const r = wrapRef.current?.getBoundingClientRect();
        return r && r.width > 0 && r.height > 0 ? { width: r.width, height: r.height } : null;
      },
      elementBox: (id) => {
        const el = apiRef.current?.getSceneElements().find((e) => e.id === id);
        if (!el) return null;
        const [x1, y1, x2, y2] = getCommonBounds([el]);
        return { x1, y1, x2, y2 };
      },
    });
  }, [pagePopup]);

  const toast = useCallback((message: string) => {
    apiRef.current?.setToast({ message, closable: true, duration: 4000 });
  }, []);

  // Read once: the page remounts for another board. Its pictures' bytes come separately.
  const [initial] = useState(() => {
    return {
      data: {
        elements: initialScene.elements as readonly ExcalidrawElement[],
        appState: {
          viewBackgroundColor: typeof initialScene.appState?.viewBackgroundColor === 'string'
            ? initialScene.appState.viewBackgroundColor
            : 'transparent',
        },
        scrollToContent: true,
      },
    };
  });
  if (lastVersion.current === -1) lastVersion.current = getSceneVersion(initial.data.elements);

  // ── the widget host: how a widget writes its own payload ──────────────────────────────────
  const host = useMemo<WhiteboardHost>(() => ({
    toast,
    wheelBoard: (wheel, anchor) => {
      const api = apiRef.current;
      if (!api) return;
      const st = api.getAppState();
      const next = boardAfterWheel(
        { scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value, offsetLeft: st.offsetLeft, offsetTop: st.offsetTop },
        wheel,
        anchor,
      );
      api.updateScene({ appState: { scrollX: next.scrollX, scrollY: next.scrollY, zoom: { value: next.zoom as never } } });
    },
    commitWidget: (elementId, update) => {
      const api = apiRef.current;
      if (!api) return;
      const all = api.getSceneElementsIncludingDeleted();
      const cur = all.find((el) => el.id === elementId);
      const payload = readWidgetPayload(cur);
      if (!cur || cur.isDeleted || !payload) return;
      const dc = update(payload);
      // A new ref (Pick another) moves the element's own link with it, as the CLI does.
      const link = dc.ref && dc.ref !== payload.ref ? widgetLink(dc.kind, dc.ref) : cur.link;
      const next = newElementWith(cur, {
        customData: { ...(cur.customData ?? {}), dc },
        link,
      });
      // ONE call: the new element AND it staying the active embeddable. Excalidraw compares
      // `activeEmbeddable.element` by reference, so without this the second tick needs a
      // second activating click.
      api.updateScene({
        elements: all.map((el) => (el.id === elementId ? next : el)),
        appState: { activeEmbeddable: { element: next, state: 'active' } },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    },
    boardSlug,
    openBoard: (slug) => onOpenBoardRef.current?.(slug),
  }), [toast, boardSlug]);

  // ── the page's handle ─────────────────────────────────────────────────────────────────────
  const onApiRef = useRef(onApi);
  onApiRef.current = onApi;
  const unsubscribers = useRef<(() => void)[]>([]);
  const handleApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
    setReadyApi(api);
    { const st = api.getAppState(); designZoom.set({ zoom: st.zoom.value, scrollX: st.scrollX, scrollY: st.scrollY }); }
    unsubscribers.current.forEach((off) => off());
    unsubscribers.current = [
      ...subscribeWidgetSnapping(api),
      ...subscribeWidgetActivation(api),
    ];
    onApiRef.current?.({
      excalidraw: api,
      applyRemoteElements: (remote, gone) => {
        const reconciled = reconcileRemoteScene(
          {
            restoreElements: (els, local) => restoreElements(els as readonly ExcalidrawElement[], local),
            reconcileElements: (local, rem, appState: AppState) =>
              reconcileElements(local, rem as readonly RemoteExcalidrawElement[], appState),
          },
          api.getSceneElementsIncludingDeleted(),
          remote,
          api.getAppState(),
          gone,
        );
        lastVersion.current = getSceneVersion(reconciled);
        api.updateScene({ elements: reconciled, captureUpdate: CaptureUpdateAction.NEVER });
        loadPictures(reconciled);
      },
      dropPictures: (fileIds, reason) => {
        const ids = new Set(fileIds);
        // Never saved (its bytes never landed), so it leaves outright, not as a tombstone.
        api.updateScene({
          elements: api.getSceneElementsIncludingDeleted().filter((el) => !isPictureOf(el, ids)),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        const said = txRef.current('whiteboard.pictures.refused', 'This picture could not be kept on the board');
        toast(reason ? `${said}: ${reason}` : said);
      },
      getElements: () => api.getSceneElementsIncludingDeleted(),
      getSceneVersion: () => sceneSignature(api.getSceneElementsIncludingDeleted()),
      sendTargets: (chipped, picked) => {
        const ids = sendIds(chipped, picked);
        const els = api.getSceneElementsIncludingDeleted();
        return {
          scope: quickEditScope(els as unknown as readonly ScopeElement[], ids),
          sel: ids.length ? selectionRef(els as unknown as readonly DropElement[], ids) : null,
        };
      },
      selectedUnits: () => {
        const live = api.getAppState().selectedElementIds;
        return selectionUnitIds(api.getSceneElementsIncludingDeleted() as unknown as readonly DropElement[], Object.keys(live).filter((id) => live[id]));
      },
      sceneIds: () => new Set(api.getSceneElementsIncludingDeleted().map((e) => e.id)),
      selectIds: (ids) => {
        const live = new Set(api.getSceneElements().map((e) => e.id));
        const selectedElementIds = Object.fromEntries(ids.filter((id) => live.has(id)).map((id) => [id, true as const]));
        api.updateScene({ appState: { selectedElementIds } as Pick<AppState, 'selectedElementIds'>, captureUpdate: CaptureUpdateAction.NEVER });
      },
      addNote: () => {
        const st = api.getAppState();
        const at = { x: -st.scrollX + st.width / 2 / st.zoom.value, y: -st.scrollY + st.height / 2 / st.zoom.value };
        addWidgetRef.current?.({ v: 1, kind: 'note', title: txRef.current('whiteboard.kind.note', 'Note'), markdown: '' }, at);
      },
    });
    // The dev server only: the browser checks (scripts/verify) select elements through it.
    if (import.meta.env.DEV) (window as unknown as { __dcBoardApi?: ExcalidrawImperativeAPI }).__dcBoardApi = api;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The board's pictures, once its Excalidraw is on the page: the exit guard goes on first, so a
  // small copy is asked for only when nothing can take it off the board (usePicturesLeaveWhole.ts).
  // Ordered from where the board will open (the saved view, else the fitted content), not from
  // the canvas's view: it is still Excalidraw's default until its scene is set up.
  useEffect(() => {
    if (!readyApi) return undefined;
    const off = leaveWhole.guard();
    const saved = openingView(initial.data.elements, vault ? readViewport(vault, boardSlug) : null, window.innerWidth, window.innerHeight, openAt);
    loadPictures(initial.data.elements, openViewCentre(initial.data.elements, saved, window.innerWidth, window.innerHeight));
    return off;
  }, [readyApi]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    unsubscribers.current.forEach((off) => off());
    unsubscribers.current = [];
    onApiRef.current?.(null);
  }, []);

  // ── saves: content changes only ───────────────────────────────────────────────────────────
  const handleChange = useCallback((elements: readonly OrderedExcalidrawElement[], appState: AppState) => {
    leaveWhole.onAppState(elements, appState);
    designZoom.set({ zoom: appState.zoom.value, scrollX: appState.scrollX, scrollY: appState.scrollY });
    // Before every early return: `applyRemoteElements` pre-sets `lastVersion`, and a CLI edit
    // arriving that way must still redraw the design cards.
    const dv = getSceneVersion(elements);
    if (dv !== designVersion.current) {
      designVersion.current = dv;
      designElements.current = elements as unknown as readonly DesignElementLike[];
      const els = withThemeFrom(designElements.current, themeFromRef.current);
      const refs = boardLibraryRefs(els, boardSlug);
      setLibRefs((prev) => (prev === refs ? prev : refs));
      setBoardDesign((prev) => nextBoardDesign(prev, els, libsRef.current, boardSlug));
    }
    // Before the version check: selection, scroll and zoom move the control without a content change.
    const nextPicker = sizePickerFor(elements, appState);
    setSizePicker((prev) => (samePicker(prev, nextPicker) ? prev : nextPicker));
    // With the select tool only: another tool's properties are for what it is about to draw.
    setWidgetsOnly(appState.activeTool.type === 'selection' && selectionIsOnlyWidgets(elements, appState.selectedElementIds));
    // The writing field's selection chip: only when the selected ids or the scene changed.
    if (onSelectionRef.current) {
      const ids = Object.keys(appState.selectedElementIds).filter((id) => appState.selectedElementIds[id]);
      const key = ids.length ? `${ids.sort().join(',')}|${getSceneVersion(elements)}` : '';
      if (key !== selectionKey.current) {
        selectionKey.current = key;
        onSelectionRef.current(ids.length ? selectionRef(elements as unknown as readonly DropElement[], ids) : null);
      }
      // Selecting shapes ends the empty region (Decision 12).
      if (ids.length && regionRef.current) onRegionRef.current?.(null);
    }
    const empty = !elements.some((el) => !el.isDeleted);
    if (empty !== emptyRef.current) { emptyRef.current = empty; onEmptyRef.current?.(empty); }
    if (workBoxRef.current) {
      const next = { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom.value };
      setView((prev) => (prev && prev.scrollX === next.scrollX && prev.scrollY === next.scrollY && prev.zoom === next.zoom ? prev : next));
    }

    // A widget with a visible stroke (Phase-1, CLI-made, or given a colour) draws a second frame
    // around its card; normalise it once. Also before the version check: a poll's remote copy
    // arrives through `applyRemoteElements`, which has already recorded its version.
    if (elements.some(hasWidgetStroke)) {
      if (!strokeFixPending.current) {
        strokeFixPending.current = true;
        // Never inside Excalidraw's own onChange: the follow-up update reports the clean scene,
        // and that one saves.
        queueMicrotask(() => {
          strokeFixPending.current = false;
          const api = apiRef.current;
          if (!api) return;
          api.updateScene({
            elements: api.getSceneElementsIncludingDeleted().map((el) => (
              hasWidgetStroke(el) ? newElementWith(el, { strokeColor: WIDGET_STROKE }) : el
            )),
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        });
      }
      return;
    }

    const version = getSceneVersion(elements);
    if (version === lastVersion.current) return;
    lastVersion.current = version;
    // An undo can bring back a picture whose bytes this canvas never held.
    loadPictures(elements);
    // Not for an untouched open (`lastVersion` starts at the loaded scene's version), and the
    // save loop drops a change whose signature is the loaded one's, so opening or switching to
    // a board never writes it back. One that the restore repaired still saves.
    onSceneChangeRef.current?.(elements);
  }, [vault, boardSlug, loadPictures, leaveWhole.onAppState]);

  // ── adding a widget ───────────────────────────────────────────────────────────────────────
  const addWidget = useCallback((payload: WidgetPayload, at: { x: number; y: number }) => {
    const api = apiRef.current;
    if (!api) return;
    const id = newElementId();
    // A kind with its own default box (the tall agent card) comes in at that box, free-form.
    const own = payload.size ? undefined : DEFAULT_WIDGET_BOXES[payload.kind];
    const size = payload.size ?? (own ? nearestWidgetSize(own[0], own[1]) : DEFAULT_WIDGET_SIZES[payload.kind]);
    const live = api.getSceneElements().filter((e) => !e.isDeleted);
    const st = api.getAppState();
    // The visible board in scene units, clear of the top strip (72 px) and the writing box (150 px).
    const z = st.zoom.value;
    const view = { x: -st.scrollX + 16 / z, y: -st.scrollY + 72 / z, width: (st.width - 32) / z, height: (st.height - 72 - 150) / z };
    const box = freeSpot(placeNewWidget(at, own ? { width: own[0], height: own[1] } : size), live, view);
    // `convertToExcalidrawElements` passes an embeddable skeleton through untouched (it needs a
    // complete element), so `restoreElements` is what fills the schema defaults here.
    const [el] = restoreElements([{
      type: 'embeddable',
      id,
      ...box,
      strokeColor: WIDGET_STROKE,
      backgroundColor: 'transparent',
      strokeWidth: 1,
      roughness: 0,
      roundness: null,
      seed: Math.floor(Math.random() * 2 ** 31),
      versionNonce: Math.floor(Math.random() * 2 ** 31),
      link: widgetLink(payload.kind, payload.ref ?? id),
      customData: { dc: { ...payload, size } },
    } as unknown as ExcalidrawElement], null);
    if (!el) return;
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), el],
      appState: { selectedElementIds: { [el.id]: true } } as Pick<AppState, 'selectedElementIds'>,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    setPalette(null);
  }, []);

  // ── the size control (A17) and a card's colour: canvasGestures.ts ──────────────────────────
  const setSize = useCallback((elementId: string, size: WidgetSize) => {
    if (apiRef.current) setWidgetSize(apiRef.current, elementId, size, boardDesignRef.current.design);
  }, []);
  const setColor = useCallback((elementId: string, color: CardColor | null) => {
    if (apiRef.current) setWidgetColor(apiRef.current, elementId, color);
  }, []);

  // ── the selected card's small bar (whiteboard Tur 2 §R3): lock, comment, copy, delete ──────
  const [commentAsk, setCommentAsk] = useState<{ n: number; elementId?: string } | null>(null);
  const lockWidget = useCallback((elementId: string) => {
    const api = apiRef.current;
    if (!api) return;
    api.updateScene({
      elements: api.getSceneElementsIncludingDeleted().map((el) => (el.id === elementId ? newElementWith(el, { locked: true }) : el)),
      appState: { selectedElementIds: {} } as Pick<AppState, 'selectedElementIds'>,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    toast(txRef.current('whiteboard.card.locked', 'Locked. Right-click the card to unlock it.'));
  }, [toast]);
  const deleteWidget = useCallback((elementId: string) => {
    const api = apiRef.current;
    if (!api) return;
    api.updateScene({
      elements: api.getSceneElementsIncludingDeleted().map((el) => (el.id === elementId ? newElementWith(el, { isDeleted: true }) : el)),
      appState: { selectedElementIds: {} } as Pick<AppState, 'selectedElementIds'>,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, []);
  const copyWidget = useCallback((elementId: string) => {
    const api = apiRef.current;
    const cur = api?.getSceneElements().find((el) => el.id === elementId);
    const payload = readWidgetPayload(cur);
    if (!api || !cur || !payload) return;
    const id = newElementId();
    // A checklist's copy gets its own item ids (a tick on one never ticks the other).
    const dc = payload.items ? { ...payload, items: payload.items.map((it) => ({ ...it, id: newTodoItemId() })) } : { ...payload };
    const [el] = restoreElements([{
      ...cur,
      id,
      x: cur.x + 24,
      y: cur.y + 24,
      locked: false,
      groupIds: [],
      boundElements: null,
      seed: Math.floor(Math.random() * 2 ** 31),
      versionNonce: Math.floor(Math.random() * 2 ** 31),
      version: 1,
      index: null,
      link: widgetLink(payload.kind, payload.ref ?? id),
      customData: { ...(cur.customData ?? {}), dc },
    } as unknown as ExcalidrawElement], null);
    if (!el) return;
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), el],
      appState: { selectedElementIds: { [el.id]: true } } as Pick<AppState, 'selectedElementIds'>,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, []);

  // ── right-click: empty canvas → our palette, an element → Excalidraw's menu (D8) ──────────
  const { palette, setPalette, openCanvasMenu, openPaletteFromButton, pointer, sceneAt } = useCanvasPalette(wrapRef, apiRef);

  // ── a web address pasted on the board: Embed | Link card | Text (rapor d3) ─────────────────
  const [paste, setPaste] = useState<PasteState | null>(null);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const wrap = wrapRef.current;
      const api = apiRef.current;
      if (!wrap || !api || wrap.getBoundingClientRect().width === 0) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (el && el !== document.body && !wrap.contains(el)) return;
      if (api.getAppState().editingTextElement) return;
      const data = e.clipboardData;
      if (!data || data.files.length) return;
      const url = looksLikeUrl(data.getData('text/plain'));
      if (!url) return;
      // Before Excalidraw's own paste (a document listener), which would write the address as text.
      e.preventDefault();
      e.stopImmediatePropagation();
      const rect = wrap.getBoundingClientRect();
      const at = pointer() ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const scene = sceneAt(at.x, at.y);
      if (!scene) return;
      setPalette(null);
      setPaste({ url, left: at.x - rect.left, top: at.y - rect.top, scene });
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, [pointer, sceneAt, setPalette]);
  const choosePaste = useCallback((as: PasteAs) => {
    const p = paste;
    const api = apiRef.current;
    setPaste(null);
    if (!p || !api) return;
    if (as !== 'text') { addWidgetRef.current?.(linkPayload(p.url, as, window.location.origin), p.scene); return; }
    // Text: the address as a text element that is also its own link.
    const els = convertToExcalidrawElements([{ type: 'text', x: p.scene.x, y: p.scene.y, text: p.url, link: p.url } as never]);
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...els],
      appState: { selectedElementIds: Object.fromEntries(els.map((e) => [e.id, true])) } as Pick<AppState, 'selectedElementIds'>,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, [paste]);
  const cancelPaste = useCallback(() => setPaste(null), []);

  // ── a board dragged in from the left list: a Board link card where it lands (rapor §R3) ───
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const ours = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(BOARD_DRAG_TYPE);
    const onOver = (e: DragEvent) => {
      if (!ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!ours(e)) return;
      // Before Excalidraw's own drop, which would write the board's name as text.
      e.preventDefault();
      e.stopPropagation();
      const slug = e.dataTransfer?.getData(BOARD_DRAG_TYPE) ?? '';
      if (!slug || slug === boardSlug || !isValidRefFor('board', slug)) return;
      const scene = sceneAt(e.clientX, e.clientY);
      if (scene) addWidgetRef.current?.({ v: 1, kind: 'board', ref: slug }, scene);
    };
    wrap.addEventListener('dragover', onOver, true);
    wrap.addEventListener('drop', onDrop, true);
    return () => {
      wrap.removeEventListener('dragover', onOver, true);
      wrap.removeEventListener('drop', onDrop, true);
    };
  }, [boardSlug, sceneAt]);
  addWidgetRef.current = addWidget;
  // "+ Add" stands at the end of Excalidraw's own toolbar (its island has no slot for one): a
  // node of ours appended to the toolbar's content row, found again whenever Excalidraw redraws it.
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  // The Comment tool (W3) stands just before "+ Add", in a node of its own.
  const [commentSlot, setCommentSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const slot = document.createElement('span');
    slot.className = 'wb-toolbar-add';
    const cslot = document.createElement('span');
    cslot.className = 'wb-toolbar-comment';
    const place = () => {
      const row = wrap.querySelector('.App-toolbar-content') ?? wrap.querySelector('.App-toolbar .Stack_horizontal');
      if (row && slot.parentElement !== row) { row.appendChild(cslot); row.appendChild(slot); setToolbarSlot(slot); setCommentSlot(cslot); }
      // Excalidraw's undo/redo and zoom groups read as one capsule (bottom left).
      const foot = wrap.querySelector('.layer-ui__wrapper__footer-left');
      if (foot && !foot.hasAttribute('data-testid')) foot.setAttribute('data-testid', 'wb-zoom-capsule');
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(wrap, { childList: true, subtree: true });
    return () => { mo.disconnect(); slot.remove(); cslot.remove(); };
  }, []);

  useCanvasWrapEffects(wrapRef, apiRef);

  // ── element links (D3): preventDefault first, then route ──────────────────────────────────
  const onLinkOpen = useCallback((element: { id?: string; link?: string | null }, event: { preventDefault(): void }) => {
    handleLinkOpen(element, event, {
      ownOrigin: window.location.origin,
      openExternal: (url) => { void openExternalUrl(url); },
      openInternal: (kind, id) => {
        if (kind === 'board') { onOpenBoardRef.current?.(id); return; }
        if (onInternalLinkRef.current) { onInternalLinkRef.current(kind, id); return; }
        if (kind === 'task' || kind === 'knowledge') {
          // Read over the board in the popup; the board itself stays put.
          if (pagePopupRef.current?.openPage({ kind, ref: id }, element.id ?? linkOpenerId(apiRef.current, element.link))) return;
          emitInstance(bus, 'dreamcontext-agent-open-page', { page: kind === 'task' ? 'tasks' : 'knowledge', id });
        }
      },
      toast,
      droppedMessage: txRef.current('whiteboard.link.dropped', 'This link cannot be opened from a whiteboard.'),
    });
  }, [bus, toast]);

  // The popup anchor's click, taken on `window` before the app-global external-link handler
  // on `document` can open it (see installHyperlinkGuard). Routed through the same onLinkOpen.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    return installHyperlinkGuard(window, wrap, (href, event) => onLinkOpen({ link: href }, event));
  }, [onLinkOpen]);

  // ── widgets ───────────────────────────────────────────────────────────────────────────────
  // Excalidraw calls this on every render of its App (each pan / zoom frame); the memoised slot
  // is what keeps a frame from re-rendering every widget on the board (widgetSlot.ts).
  const renderEmbeddable = useCallback((element: NonDeleted<ExcalidrawEmbeddableElement>, appState: AppState) => {
    const active = appState.activeEmbeddable?.element === element && appState.activeEmbeddable.state === 'active';
    return <WidgetSlot {...widgetSlotProps(element, active)} />;
  }, []);

  const renderTopRightUI = useCallback(() => <TopRightExtra />, []);

  return (
    <WhiteboardHostContext.Provider value={host}>
      <TopRightContext.Provider value={topRight ?? null}>
      <div ref={wrapRef} className={widgetsOnly ? 'wb-canvas-wrap wb-canvas-wrap--widgets-selected' : 'wb-canvas-wrap'}>
        <BoardDesignContext.Provider value={boardDesign}>
        <DesignZoomContext.Provider value={designZoom}>
        <Excalidraw
          excalidrawAPI={handleApi}
          initialData={initial.data as never}
          theme={theme}
          onChange={handleChange}
          onLinkOpen={onLinkOpen}
          validateEmbeddable={isWidgetLink}
          renderEmbeddable={renderEmbeddable}
          renderTopRightUI={renderTopRightUI}
          UIOptions={UI_OPTIONS}
        />
        </DesignZoomContext.Provider>
        </BoardDesignContext.Provider>
        {workBox && view && <WorkOutline box={workBox} view={view} label={tx('whiteboard.chat.superDot', 'Super is working here')} />}
        {view && memberMarks?.map((m) => (
          <MemberMarkPill key={m.slug} mark={m} view={view} label={tx('board.members.working', '{name} is working').replace('{name}', m.name)} onOpen={onMemberMark} />
        ))}
        {toolbarSlot && createPortal(
          <button type="button" className="wb-add-btn" data-testid="wb-add" onClick={openPaletteFromButton}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M8 3v10M3 8h10" /></svg>
            {txRef.current('whiteboard.add', 'Add')}
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
          </button>,
          toolbarSlot,
        )}
        <BoardComments slug={boardSlug} api={readyApi} wrapRef={wrapRef} toolSlot={commentSlot} phone={phone} ask={commentAsk} agent={commentsAsk} dock={commentsDock} onPanel={onCommentsPanel} suspended={commentsSuspended} />
        {view && (quickBox || region) && (
          <RegionOutline
            box={(quickBox ?? region) as Region}
            view={view}
            running={!!quickBox}
            label={quickBox ? tx('whiteboard.quick.drawingTag', 'Drawing') : tx('whiteboard.quick.regionTag', 'Your area')}
          />
        )}
        {overlay && view && overlay(view, { width: wrapRef.current?.clientWidth ?? 0, height: wrapRef.current?.clientHeight ?? 0 })}
        {sizePicker && (
          <WidgetSizePicker
            key={sizePicker.id}
            left={sizePicker.left}
            top={sizePicker.top}
            size={sizePicker.size}
            custom={sizePicker.custom}
            color={sizePicker.color}
            onPick={(size) => setSize(sizePicker.id, size)}
            onColor={(color) => setColor(sizePicker.id, color)}
            onLock={() => lockWidget(sizePicker.id)}
            onComment={() => setCommentAsk((a) => ({ n: (a?.n ?? 0) + 1, elementId: sizePicker.id }))}
            onCopy={() => copyWidget(sizePicker.id)}
            onDelete={() => deleteWidget(sizePicker.id)}
          />
        )}
        {palette && (
          <WidgetPalette
            left={palette.left}
            top={palette.top}
            onClose={() => setPalette(null)}
            onPick={(payload) => addWidget(payload, palette.scene)}
            onCanvasMenu={palette.origin ? openCanvasMenu : undefined}
            // A new agent is an identity, made on its own page (the Agents page's create flow),
            // with this board preset as its home, so it lands as this board's agent in one step.
            onNewAgent={() => { setPalette(null); requestOpenAgents({ create: true, whiteboard: boardSlug }); }}
            onLibrary={() => apiRef.current?.toggleSidebar({ name: 'default', tab: 'library', force: true })}
            phone={phone}
            boardSlug={boardSlug}
            // Excalidraw's own picture tool (its button opens the file picker).
            onImage={() => wrapRef.current?.querySelector<HTMLElement>('[data-testid="toolbar-image"]')?.click()}
            onComment={() => setCommentAsk((a) => ({ n: (a?.n ?? 0) + 1 }))}
          />
        )}
        {paste && (
          <LinkPaste
            state={paste}
            box={{ width: WIDGET_SIZES.l[0] * (apiRef.current?.getAppState().zoom.value ?? 1), height: WIDGET_SIZES.l[1] * (apiRef.current?.getAppState().zoom.value ?? 1) }}
            onChoose={choosePaste}
            onCancel={cancelPaste}
          />
        )}
      </div>
      </TopRightContext.Provider>
    </WhiteboardHostContext.Provider>
  );
}

/** The Super's work on the board: its area outlined (no label) and a purple dot on its spot
 *  (the area's top-right corner) until the Super's work ends (task tahtada-ajanla-calisma). */
function WorkOutline({ box, view, label }: { box: [number, number, number, number]; view: { scrollX: number; scrollY: number; zoom: number }; label: string }) {
  const pad = 8;
  const [x, y, w, h] = box;
  const style = {
    left: (x + view.scrollX) * view.zoom - pad,
    top: (y + view.scrollY) * view.zoom - pad,
    width: w * view.zoom + 2 * pad,
    height: h * view.zoom + 2 * pad,
  };
  const hasBox = w > 0 || h > 0;
  return (
    <>
      {hasBox && <div className="wb-work-outline" style={style} data-testid="board-work-outline" aria-hidden />}
      <span
        className="wbc-super-dot"
        data-testid="board-super-dot"
        role="img"
        aria-label={label}
        title={label}
        style={{ left: (x + w + view.scrollX) * view.zoom, top: (y + view.scrollY) * view.zoom }}
      />
    </>
  );
}

/** An AI Team member's face at the spot (its box's top-right corner) while it works on the
 *  message sent from here (plan tahta-uye-sohbet Decision 10); a click shows its chat again. */
function MemberMarkPill({ mark, view, label, onOpen }: {
  mark: { slug: string; name: string; box: [number, number, number, number] };
  view: { scrollX: number; scrollY: number; zoom: number };
  label: string;
  onOpen?: (slug: string) => void;
}) {
  const agent = findAgent(useAgents().data, mark.slug);
  const [x, y, w] = mark.box;
  return (
    <button
      type="button"
      className="wbc-member-mark"
      data-testid="board-member-mark"
      data-member={mark.slug}
      title={label}
      aria-label={label}
      style={{ left: (x + w + view.scrollX) * view.zoom, top: (y + view.scrollY) * view.zoom }}
      onClick={() => onOpen?.(mark.slug)}
    >
      <AgentAvatar of="agent" slug={mark.slug} title={mark.name} hasPhoto={!!agent?.hasPhoto} size={18} face={agent?.face} />
      <span className="wbc-member-mark-text">{label}</span>
      <span className="wbc-member-mark-dot" aria-hidden="true" />
    </button>
  );
}

/** One embeddable's widget. Re-renders only when its element or its active state changed. */
export const WidgetSlot = memo(function WidgetSlot({ element, active }: WidgetSlotProps<NonDeleted<ExcalidrawEmbeddableElement>>) {
  const tx = useWbText();
  const payload = readWidgetPayload(element);
  // Never null: a null hands the element to Excalidraw's own iframe.
  if (!payload) {
    return (
      <WidgetFrame kind="unknown" title={tx('whiteboard.widget.unknown', 'Unknown widget')} active={active}>
        <WidgetNotice tone="missing">{tx('whiteboard.widget.unknownBody', 'This widget has no readable content.')}</WidgetNotice>
      </WidgetFrame>
    );
  }
  const Widget = WIDGET_REGISTRY[payload.kind];
  const size = widgetSizeOf(payload.size, element.width, element.height);
  // Keyed by what makes a widget a different thing, so e.g. a web widget whose URL changed
  // under it does not keep the previous URL's "loaded" state.
  const widget = <Widget key={`${payload.kind}:${payload.ref ?? ''}:${payload.url ?? ''}`} elementId={element.id} payload={payload} active={active} size={size} height={element.height} />;
  // The wrapper takes no box (`display: contents`); it carries the card's colour, which the
  // card's own CSS mixes into its surface (widgets.css). Always there, so a colour change
  // never remounts the widget (an agent card would lose its session).
  return <div className="wb-widget-tint" data-card-color={isCardColor(payload.color) ? payload.color : undefined}>{widget}</div>;
}, sameWidgetSlot);
