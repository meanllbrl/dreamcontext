import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  authorSlot, centreOn, COMMENT_TOOL, commentPress, commentTime, elementLabel, isCommentTool, leftCommentTool, pinNumbers, pinScenePos, placeAt, placeOnElement, sceneToScreen, screenToScene, toolBefore,
  type BoardComment, type CommentAction, type CommentAuthor, type CommentPlace, type PlaceElement, type ToolState, type View,
} from './commentsLogic';
import './BoardComments.css';

/**
 * Board comments (whiteboard Tur 2, rapor §R2), the FigJam / Figma flow: a Comment tool (C) in
 * the toolbar with the open count; a click on the board leaves a numbered pin and a box (Enter
 * posts, Esc cancels); a click on a shape pins the comment to it, so it follows the shape. A pin
 * opens its thread (replies, Resolve / Reopen, delete). The Comments panel lists Open | Resolved,
 * newest first; a row flies the board to its pin; "Show comments on the board" hides the pins.
 * On a phone: a badge under Share opens the list as a sheet, a pin's thread is a sheet too.
 *
 * Pins are an overlay (never scene elements): they are not saved into the board and leave no
 * undo entry. PRESENTATIONAL (W3 R-c): the comments, their writes, the words and the toast come
 * in as props, so the owner's board (BoardComments.tsx) and a live link's guest page
 * (share/ShareViewer.tsx, wb-paylasim-yetki W2) run the same layer. No dashboard context here.
 */
/** The little of Excalidraw's API the layer reads. */
export interface CommentsCanvasApi {
  getAppState: () => { scrollX: number; scrollY: number; zoom: { value: number }; activeTool?: ToolState };
  getSceneElements: () => readonly unknown[];
  onScrollChange: (cb: () => void) => () => void;
  onChange: (cb: (els: readonly { isDeleted?: boolean }[], appState?: { activeTool?: ToolState }) => void) => () => void;
  updateScene: (scene: { appState: { scrollX: number; scrollY: number } }) => void;
  /** The Comment tool is one of Excalidraw's tools: on, it takes Excalidraw's active tool. */
  setActiveTool?: (tool: { type: 'custom'; customType: string } | { type: string }) => void;
}

export interface CommentsLayerProps {
  /** The board shown: a new one starts with nothing open. */
  slug: string;
  comments: readonly BoardComment[];
  add: (input: CommentPlace & { text: string }) => Promise<unknown>;
  act: (id: string, action: CommentAction, text?: string) => Promise<void>;
  api: CommentsCanvasApi | null;
  wrapRef: RefObject<HTMLDivElement | null>;
  /** Where the Comment tool goes in Excalidraw's toolbar (before "+ Add"). */
  toolSlot: HTMLElement | null;
  phone: boolean;
  /** Turn the tool on from outside (the phone's Add › Comment, a card bar's comment button):
   *  each new `n` is one ask; with `elementId` the write box opens pinned to that element. */
  ask?: { n: number; elementId?: string } | null;
  /** Open the panel from outside (a count button in a page's top bar): each new number is one ask. */
  panelAsk?: number;
  /** The phone's own badge that opens the list (off where the page has its own count button). */
  badge?: boolean;
  /** Whether a thread offers "Delete thread" (a guest never deletes, G9). */
  canDelete?: boolean;
  /** The longest comment or reply the box takes (the owner's 4000; a guest's server cap is 2000). */
  maxText?: number;
  tx: (key: string, fallback: string) => string;
  locale: string;
  toast: (message: string) => void;
  wheelBoard?: (wheel: { dx: number; dy: number; pinch: boolean; shift: boolean }, anchor: { clientX: number; clientY: number }) => void;
  /** A Hand tool before the Comment tool (a page with no drawing tools: the guest's Comment level, frame g-comment). */
  handTool?: boolean;
  /** Desktop: the panel is a fixed column portalled here (null: not mounted yet), every thread shown open (the guest page, frame g-comment). */
  dock?: HTMLElement | null;
  /** Told when the panel opens or closes (the page makes room for a docked column). */
  onPanel?: (open: boolean) => void;
  /** Close the panel from outside: each new number is one ask. */
  panelCloseAsk?: number;
  /** A phone's thread sheet dims the board behind it (off: the board stays in view, frame g-comment 390). */
  threadScrim?: boolean;
  /** A phone opens the first open thread in its sheet once the comments arrive (frame g-comment 390). */
  startThread?: boolean;
  /** The owner's board only (tahta-yorum-ajana G2): the "Send N to <agent>" bar over the open list,
   *  and an agent's answer marked on its row and pin. A live link's guest page never passes it. */
  agentAsk?: ReactNode;
  /** The owner's board on a desktop (direction A, tahta-yorum-sutun): the column reads as a list
   *  with each comment's last reply threaded under it, an eye in its head for the pins and one
   *  status slot (`agentAsk`). Docked it pushes the board; with no dock it floats as before. */
  owner?: boolean;
  /** Something else holds the right edge (the Super window): the panel steps away and comes back. */
  suspended?: boolean;
}

/** An open thread whose last word is an agent's: that reply (its row says so, its pin is green). */
function agentAnswer(c: BoardComment): BoardComment['replies'][number] | null {
  if (c.resolvedAt || c.replies.length === 0) return null;
  const last = c.replies[c.replies.length - 1];
  return last.by === 'agent' ? last : null;
}

const SHOWN_KEY = 'dc-wb-comments-shown';
/** The panel's width with its 12 px margin (BoardComments.css `.wbc-panel`). */
const PANEL_W = 342;
const readShown = () => { try { return localStorage.getItem(SHOWN_KEY) !== '0'; } catch { return true; } };

type Draft = CommentPlace & { text: string };

export function CommentsLayer({
  slug, comments, add, act, api, wrapRef, toolSlot, phone, ask, panelAsk = 0, badge = true, canDelete = true, maxText = 4000, tx, locale, toast, wheelBoard,
  handTool = false, dock, onPanel, panelCloseAsk = 0, threadScrim = true, startThread = false, agentAsk, owner = false, suspended = false,
}: CommentsLayerProps) {
  const marksAnswers = agentAsk !== undefined;
  const column = owner && !phone;
  const host = { toast, wheelBoard };
  const [mode, setMode] = useState(false);
  const [panel, setPanel] = useState(false);
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const [shown, setShown] = useState(readShown);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [elements, setElements] = useState<readonly PlaceElement[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // A new board starts with nothing open.
  useEffect(() => { setMode(false); setPanel(false); setDraft(null); setOpenId(null); }, [slug]);

  // The viewport and the elements the pins ride on, followed live, but only while something of
  // this layer is on screen: a pin, the write box, a thread or the panel. With nothing drawn, a
  // scroll or a change would cost a second React commit per wheel event and a key built over
  // every element, on the board's hottest path (measured 25 Nov: 361 commits per 180 wheel
  // events, 181 without). Turned on, it reads the view and the elements at once.
  const following = (shown && comments.length > 0) || mode || panel || draft !== null || openId !== null;
  const elKey = useRef('');
  useEffect(() => {
    if (!api || !following) return undefined;
    const readView = () => {
      const s = api.getAppState();
      setView((prev) => (prev && prev.scrollX === s.scrollX && prev.scrollY === s.scrollY && prev.zoom === s.zoom.value ? prev : { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value }));
    };
    const readElements = (els: readonly unknown[]) => {
      const live = els as readonly PlaceElement[];
      // Re-render only when a box moved or the set changed.
      const key = live.map((e) => `${e.id}:${e.x}:${e.y}:${e.width}:${e.height}:${e.isDeleted ? 1 : 0}`).join('|');
      if (key !== elKey.current) { elKey.current = key; setElements(live); }
    };
    readView();
    // Turned on again: what changed while nobody followed (a renamed shape's label) is read now.
    elKey.current = '';
    readElements(api.getSceneElements());
    const offScroll = api.onScrollChange(() => readView());
    const offChange = api.onChange((els) => { readView(); readElements(els.filter((e) => !e.isDeleted)); });
    return () => { offScroll(); offChange(); };
  }, [api, following]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const measure = () => setSize({ w: wrap.clientWidth, h: wrap.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [wrapRef]);

  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const numbers = useMemo(() => pinNumbers(comments), [comments]);
  const open = comments.filter((c) => !c.resolvedAt);
  const resolved = comments.filter((c) => c.resolvedAt);
  const current = openId ? comments.find((c) => c.id === openId) ?? null : null;
  // A thread deleted elsewhere closes.
  useEffect(() => { if (openId && !current) setOpenId(null); }, [openId, current]);

  const screenOf = useCallback((c: CommentPlace) => (view ? sceneToScreen(pinScenePos(c, byId), view) : null), [view, byId]);

  const stop = useCallback(() => { setMode(false); setDraft(null); }, []);

  // The Comment tool is Excalidraw's active tool while it is on (owner, 3 Dec): one tool lit at a
  // time, Excalidraw's own hint gives way, and any other tool (its button or its shortcut) closes
  // it. Closed from here (Esc, C, its button), the tool that was on before comes back.
  useEffect(() => {
    if (!mode || !api?.setActiveTool) return undefined;
    const setTool = api.setActiveTool;
    const before = toolBefore(api.getAppState().activeTool);
    let seen = isCommentTool(api.getAppState().activeTool);
    if (!seen) setTool({ type: 'custom', customType: COMMENT_TOOL });
    let left = false;
    const off = api.onChange((_els, state) => {
      const t = state?.activeTool;
      if (isCommentTool(t)) { seen = true; return; }
      if (leftCommentTool(seen, t)) { left = true; stop(); }
    });
    return () => {
      off();
      if (left) return;
      try { if (isCommentTool(api.getAppState().activeTool)) setTool(before); } catch { /* the canvas is gone */ }
    };
  }, [mode, api, stop]);
  // An ask from outside: the tool on, and with an element, its write box already pinned there.
  const askN = ask?.n ?? 0;
  useEffect(() => {
    if (!askN || !ask) return;
    setOpenId(null);
    setMode(true);
    const place = ask.elementId && api ? placeOnElement(api.getSceneElements() as unknown as readonly PlaceElement[], ask.elementId) : null;
    setDraft(place ? { ...place, text: '' } : null);
  }, [askN]); // eslint-disable-line react-hooks/exhaustive-deps
  // On a phone the list sheet takes the place of an open thread's sheet.
  useEffect(() => { if (panelAsk) { setPanel(true); if (phone) setOpenId(null); } }, [panelAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (panelCloseAsk) setPanel(false); }, [panelCloseAsk]);
  const docked = dock !== undefined && !phone;
  const panelShown = panel && !suspended && (!docked || !!dock);
  const onPanelRef = useRef(onPanel);
  onPanelRef.current = onPanel;
  useEffect(() => { onPanelRef.current?.(panel && !suspended && docked); }, [panel, suspended, docked]);
  // A phone opens the first open thread once per board, as soon as there is one.
  const started = useRef('');
  useEffect(() => {
    if (!startThread || !phone || started.current === slug) return;
    const first = comments.find((c) => !c.resolvedAt);
    if (!first) return;
    started.current = slug;
    setOpenId(first.id);
  }, [startThread, phone, slug, comments]);
  // The tool and its panel move together (commentPress).
  const press = useCallback((via: 'button' | 'key') => {
    const next = commentPress({ mode, panel }, via, phone);
    if (next.mode) setOpenId(null); else setDraft(null);
    setMode(next.mode);
    // A phone's list is its own button's: the tool leaves it alone.
    if (!phone) setPanel(next.panel);
  }, [mode, panel, phone]);

  // C toggles the tool; Esc steps back: the box, the thread, then the tool and the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // A modal over the board (the guest's name prompt) owns its own keys.
      if (t?.closest?.('[aria-modal="true"]')) return;
      const typing = !!t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
      if (e.key === 'Escape') {
        if (draft) { setDraft(null); e.stopPropagation(); return; }
        if (openId) { setOpenId(null); e.stopPropagation(); return; }
        // Suspended (the Super window holds the right edge): Esc leaves the hidden column for its return.
        if (mode || (panel && !suspended)) { setMode(false); if (!suspended) setPanel(false); e.stopPropagation(); }
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'c' && !e.shiftKey) {
        if (!wrapRef.current?.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        press('key');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [draft, openId, mode, panel, suspended, press, wrapRef]);

  // ── leaving a comment ──
  const onBoardClick = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!view || !api) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const p = screenToScene(e.clientX - rect.left, e.clientY - rect.top, view);
    setOpenId(null);
    setDraft({ ...placeAt(api.getSceneElements() as unknown as readonly PlaceElement[], p), text: '' });
  };
  const post = async () => {
    if (!draft || !draft.text.trim() || busy) return;
    setBusy(true);
    try {
      const { text, ...place } = draft;
      await add({ text: text.trim(), ...place });
      setDraft(null);
    } catch (err) {
      host.toast((err as Error).message || tx('whiteboard.comments.failed', 'The comment could not be saved.'));
    } finally {
      setBusy(false);
    }
  };
  const run = async (id: string, action: CommentAction, text?: string) => {
    try {
      await act(id, action, text);
      if (action === 'delete') setOpenId(null);
    } catch (err) {
      host.toast((err as Error).message || tx('whiteboard.comments.failed', 'The comment could not be saved.'));
      // A reply that failed keeps its words in the box (the thread clears it only on success).
      if (action === 'reply') throw err;
    }
  };

  // ── flying to a pin ──
  const flyTo = (c: BoardComment) => {
    if (!api) return;
    const s = api.getAppState();
    const p = pinScenePos(c, byId);
    const w = wrapRef.current?.clientWidth ?? 0;
    const h = wrapRef.current?.clientHeight ?? 0;
    // Centred in the board left of the panel.
    api.updateScene({ appState: centreOn(p, Math.max(200, w - (panel && !phone && !docked ? PANEL_W : 0)), h, s.zoom.value) });
    setOpenId(c.id);
    if (phone) setPanel(false);
  };

  const setShownSaved = (v: boolean) => {
    setShown(v);
    try { localStorage.setItem(SHOWN_KEY, v ? '1' : '0'); } catch { /* private mode */ }
  };

  const words = { now: tx('whiteboard.comments.now', 'now'), yesterday: tx('whiteboard.comments.yesterday', 'Yesterday') };
  const when = (at: string) => commentTime(at, new Date(), locale, words);

  // The tool buttons are a portal: a key pressed while one holds the focus never reaches
  // Excalidraw's own key handler (it listens on its container, through React's tree), so a tool
  // shortcut did nothing. Clicked, they hand the focus back to the board, as Excalidraw's own do.
  const focusBoard = () => {
    const board = wrapRef.current?.querySelector<HTMLElement>('.excalidraw-container');
    try { board?.focus({ preventScroll: true }); } catch { /* not focusable */ }
  };

  // ── the toolbar's Comment tool (after a Hand tool where the page has no drawing tools) ──
  const tool = toolSlot && createPortal(
    <>
    {handTool && (
      <>
        <button
          type="button"
          className="wbc-tool"
          data-testid="wb-hand-tool"
          data-active={!mode ? '' : undefined}
          aria-pressed={!mode}
          title={tx('whiteboard.comments.hand', 'Move the board')}
          aria-label={tx('whiteboard.comments.hand', 'Move the board')}
          onClick={() => { stop(); focusBoard(); }}
        >
          <HandIcon />
        </button>
        <span className="wbc-tool-sep" aria-hidden />
      </>
    )}
    <button
      type="button"
      className="wbc-tool"
      data-testid="wb-comment-tool"
      data-active={mode ? '' : undefined}
      aria-pressed={mode}
      title={`${tx('whiteboard.comments.tool', 'Comment')} — C`}
      aria-label={tx('whiteboard.comments.tool', 'Comment')}
      onClick={() => { press('button'); focusBoard(); }}
    >
      <BubbleIcon />
      {badge && open.length > 0 && <span className="wbc-tool-count" data-testid="wb-comment-count">{open.length}</span>}
    </button>
    </>,
    toolSlot,
  );

  // The guest's docked column has no "Show comments on the board" switch: its pins always show.
  // The owner's column has the eye in its head instead.
  const pins = (shown || (docked && !owner)) && view && comments.map((c) => {
    const at = screenOf(c);
    if (!at || at.left < -40 || at.top < -40 || at.left > size.w + 40 || at.top > size.h + 40) return null;
    const n = numbers.get(c.id) ?? 0;
    return (
      <button
        key={c.id}
        type="button"
        className="wbc-pin"
        data-testid="wb-comment-pin"
        data-resolved={c.resolvedAt ? '' : undefined}
        data-answered={marksAnswers && agentAnswer(c) ? '' : undefined}
        data-active={openId === c.id ? '' : undefined}
        style={{ left: at.left, top: at.top }}
        aria-label={`${tx('whiteboard.comments.pin', 'Comment')} ${n}${marksAnswers && agentAnswer(c) ? `, ${tx('board.comments.answeredPin', 'answered')}` : ''}`}
        onClick={(e) => { e.stopPropagation(); setDraft(null); setOpenId((id) => (id === c.id ? null : c.id)); }}
      >
        {c.resolvedAt ? <CheckIcon /> : n}
      </button>
    );
  });

  const draftAt = draft && screenOf(draft);
  const threadAt = current && screenOf(current);

  return (
    <>
      {tool}
      {mode && (
        <div
          className="wbc-capture"
          data-testid="wb-comment-capture"
          // No focus move to the page: the new box's field keeps it.
          onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); onBoardClick(e); } }}
          onMouseDown={(e) => e.preventDefault()}
          onWheel={(e) => host.wheelBoard?.({ dx: e.deltaX, dy: e.deltaY, pinch: e.ctrlKey, shift: e.shiftKey }, { clientX: e.clientX, clientY: e.clientY })}
        />
      )}
      {mode && !draft && !phone && <div className="wbc-hint" role="status">{tx('whiteboard.comments.hint', 'Click anywhere on the board to leave a comment · Esc to stop')}</div>}
      {mode && !draft && phone && <div className="wbc-hint wbc-hint--phone" role="status">{tx('whiteboard.comments.hintPhone', 'Tap the board to leave a comment')}</div>}
      <div className="wbc-layer">{pins}</div>
      {draft && draftAt && (
        <>
          <span className="wbc-pin wbc-pin--draft" style={{ left: draftAt.left, top: draftAt.top }} aria-hidden><Avatar name={tx('whiteboard.comments.you', 'You')} /></span>
          <Floating at={draftAt} size={size} width={340} phone={phone} reserve={panel && !docked ? PANEL_W : 0} onClose={() => setDraft(null)}>
            <div className="wbc-draft" data-testid="wb-comment-draft">
              <textarea
                className="wbc-input"
                autoFocus
                ref={focusSoon}
                rows={2}
                maxLength={maxText}
                value={draft.text}
                placeholder={tx('whiteboard.comments.placeholder', 'Add a comment')}
                onChange={(e) => setDraft((d) => (d ? { ...d, text: e.target.value } : d))}
                onKeyDown={(e) => enterPosts(e, post)}
              />
              <div className="wbc-draft-foot">
                <span className="wbc-muted">{tx('whiteboard.comments.enter', 'Enter to post')}</span>
                <button type="button" className="wbc-btn" onClick={() => setDraft(null)}>{tx('whiteboard.comments.cancel', 'Cancel')}</button>
                <button type="button" className="wbc-btn wbc-btn--primary" data-testid="wb-comment-post" disabled={!draft.text.trim() || busy} onClick={() => void post()}>{tx('whiteboard.comments.post', 'Comment')}</button>
              </div>
            </div>
          </Floating>
        </>
      )}
      {current && threadAt && (
        <Floating at={threadAt} size={size} width={340} phone={phone} scrim={threadScrim} reserve={panel && !docked ? PANEL_W : 0} closeLabel={tx('whiteboard.comments.close', 'Close')} onClose={() => setOpenId(null)}>
          <Thread
            c={current}
            label={elementLabel(elements, current.elementId) ?? tx('whiteboard.comments.title', 'Comment')}
            when={when}
            tx={tx}
            phone={phone}
            canDelete={canDelete}
            maxText={maxText}
            onAction={(action, text) => run(current.id, action, text)}
            onClose={() => setOpenId(null)}
          />
        </Floating>
      )}
      {phone && badge && (
        <button type="button" className="wbc-badge" data-testid="wb-comment-badge" onClick={() => setPanel(true)} aria-label={tx('whiteboard.comments.panel', 'Comments')}>
          <BubbleIcon />
          {open.length > 0 && <span>{open.length}</span>}
        </button>
      )}
      {panelShown && column && (() => {
        const body = (
          <OwnerColumn
            tab={tab}
            setTab={setTab}
            open={open}
            resolved={resolved}
            numbers={numbers}
            openId={openId}
            shown={shown}
            setShown={setShownSaved}
            status={agentAsk}
            when={when}
            tx={tx}
            onRow={flyTo}
            onAction={(c, action) => void run(c.id, action)}
            onClose={() => setPanel(false)}
          />
        );
        return docked && dock
          ? createPortal(<aside className="wbc-dock wbc-dock--owner" data-testid="wb-comments-panel" onPointerDown={(e) => e.stopPropagation()}>{body}</aside>, dock)
          : <aside className="wbc-panel wbc-panel--owner" data-testid="wb-comments-panel" onPointerDown={(e) => e.stopPropagation()}>{body}</aside>;
      })()}
      {panelShown && docked && dock && !column && createPortal(
        <aside className="wbc-dock" data-testid="wb-comments-panel" onPointerDown={(e) => e.stopPropagation()}>
          <div className="wbc-dock-head">
            <h2 className="wbc-panel-title">{tx('whiteboard.comments.panel', 'Comments')}</h2>
            <div className="wbc-dock-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'open'} data-testid="wb-comments-tab-open" onClick={() => setTab('open')}>{tx('whiteboard.comments.open', 'Open')}</button>
              <button type="button" role="tab" aria-selected={tab === 'resolved'} data-testid="wb-comments-tab-resolved" onClick={() => setTab('resolved')}>{tx('whiteboard.comments.resolved', 'Resolved')}</button>
            </div>
          </div>
          <div className="wbc-dock-list">
            {(tab === 'open' ? open : resolved).map((c) => (
              <div key={c.id} className="wbc-dock-thread" data-testid="wb-comment-row" data-active={openId === c.id ? '' : undefined}>
                <button type="button" className="wbc-dock-label" onClick={() => flyTo(c)}>
                  {numbers.get(c.id)} · {elementLabel(elements, c.elementId) ?? tx('whiteboard.comments.title', 'Comment')}
                </button>
                <Messages c={c} when={when} tx={tx} />
              </div>
            ))}
            {tab === 'open' && open.length === 0 && <p className="wbc-empty">{tx('whiteboard.comments.noneOpen', 'No open comments. Press C and click the board to leave one.')}</p>}
            <p className="wbc-dock-note">{tab === 'open' ? tx('whiteboard.comments.dockNote', 'You can resolve or answer comments. The drawing does not change.') : tx('whiteboard.comments.resolvedNote', 'Resolved comments stay here. Reopen brings the pin back.')}</p>
          </div>
        </aside>,
        dock,
      )}
      {panelShown && !docked && !column && (
        <Panel phone={phone} onClose={() => setPanel(false)}>
          <div className="wbc-panel-head">
            <h2 className="wbc-panel-title">{tx('whiteboard.comments.panel', 'Comments')}</h2>
            <button type="button" className="wbc-icon-btn" aria-label={tx('whiteboard.comments.close', 'Close')} onClick={() => setPanel(false)}><CloseIcon /></button>
          </div>
          <div className="wbc-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'open'} data-testid="wb-comments-tab-open" onClick={() => setTab('open')}>{tx('whiteboard.comments.open', 'Open')} · {open.length}</button>
            <button type="button" role="tab" aria-selected={tab === 'resolved'} data-testid="wb-comments-tab-resolved" onClick={() => setTab('resolved')}>{tx('whiteboard.comments.resolved', 'Resolved')} · {resolved.length}</button>
          </div>
          {tab === 'open' && agentAsk}
          <div className="wbc-list">
            {[...(tab === 'open' ? open : resolved)].reverse().map((c) => { const answer = marksAnswers ? agentAnswer(c) : null; return (
              <button key={c.id} type="button" className="wbc-row" data-testid="wb-comment-row" data-active={openId === c.id ? '' : undefined} onClick={() => flyTo(c)}>
                <span className="wbc-row-side">
                  <Avatar name={c.author} />
                  <span className="wbc-row-pin" data-resolved={c.resolvedAt ? '' : undefined} data-answered={answer ? '' : undefined}>{c.resolvedAt ? <CheckIcon /> : numbers.get(c.id)}</span>
                </span>
                <span className="wbc-row-main">
                  <span className="wbc-who">
                    <Who m={c} tx={tx} /> <span className="wbc-muted">{when(c.at)}</span>
                    {answer && <span className="wbc-tag--answered" data-testid="wb-comment-answered"><CheckIcon />{tx('board.comments.replied', '{name} replied').replace('{name}', answer.author)}</span>}
                  </span>
                  <span className="wbc-row-text">{c.text}</span>
                  {(() => {
                    const label = elementLabel(elements, c.elementId);
                    const bits = [
                      label && `${tx('whiteboard.comments.on', 'on')} ${label}`,
                      c.replies.length > 0 && `${c.replies.length} ${c.replies.length === 1 ? tx('whiteboard.comments.reply1', 'reply') : tx('whiteboard.comments.replies', 'replies')}`,
                    ].filter(Boolean);
                    return bits.length > 0 && <span className="wbc-muted wbc-row-meta">{bits.join(' · ')}</span>;
                  })()}
                  {answer && (
                    <span className="wbc-row-reply" data-testid="wb-comment-reply-preview">
                      <Avatar name={answer.author} />
                      <span className="wbc-row-reply-main">
                        <span className="wbc-who"><b>{answer.author}</b> <span className="wbc-muted">{when(answer.at)}</span></span>
                        <span className="wbc-row-reply-text">{answer.text}</span>
                      </span>
                    </span>
                  )}
                </span>
              </button>
            ); })}
            {tab === 'open' && open.length === 0 && <p className="wbc-empty">{tx('whiteboard.comments.noneOpen', 'No open comments. Press C and click the board to leave one.')}</p>}
            {tab === 'resolved' && <p className="wbc-empty">{tx('whiteboard.comments.resolvedNote', 'Resolved comments stay here. Reopen brings the pin back.')}</p>}
          </div>
          <div className="wbc-panel-foot">
            {phone && (
              <button type="button" className="wbc-btn wbc-btn--primary" data-testid="wb-comment-new" onClick={() => { setPanel(false); setMode(true); }}>
                {tx('whiteboard.comments.new', 'New comment')}
              </button>
            )}
            <label className="wbc-switch">
              <span>{tx('whiteboard.comments.show', 'Show comments on the board')}</span>
              <input type="checkbox" role="switch" data-testid="wb-comments-show" checked={shown} onChange={(e) => setShownSaved(e.target.checked)} />
            </label>
          </div>
        </Panel>
      )}
      {mode && phone && !draft && (
        <button type="button" className="wbc-btn wbc-stop" onClick={stop}>{tx('whiteboard.comments.done', 'Done')}</button>
      )}
    </>
  );
}

/** Focus a new field after the click that made it has settled (a click's focus move comes last). */
function focusSoon(el: HTMLTextAreaElement | null) {
  if (el) requestAnimationFrame(() => { if (el.isConnected && document.activeElement !== el) el.focus(); });
}

function enterPosts(e: ReactKeyboardEvent<HTMLTextAreaElement>, post: () => void) {
  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); post(); }
}

/** A box by a pin on the desktop (right of it, kept inside the canvas), a bottom sheet on a phone. */
function Floating({ at, size, width, phone, reserve = 0, scrim = true, closeLabel = 'Close', onClose, children }: { at: { left: number; top: number }; size: { w: number; h: number }; width: number; phone: boolean; /** Width taken on the right (the open panel): the box stays clear of it. */ reserve?: number; /** A phone's sheet dims the board (off: the board stays in view and the grip closes the sheet). */ scrim?: boolean; closeLabel?: string; onClose: () => void; children: React.ReactNode }) {
  if (phone && !scrim) {
    return createPortal(
      <div className="wbc-sheet wbc-sheet--open" role="dialog" data-testid="wb-comment-sheet">
        <button type="button" className="wbc-grip" aria-label={closeLabel} onClick={onClose}><span /></button>
        {children}
      </div>,
      document.body,
    );
  }
  if (phone) {
    return createPortal(
      <>
        <button type="button" className="wbc-scrim" aria-label="Close" onClick={onClose} />
        <div className="wbc-sheet" role="dialog">{children}</div>
      </>,
      document.body,
    );
  }
  // Right of the pin (26 px wide), clear of it; flipped to its left when the right has no room.
  const room = size.w - reserve - 8;
  const left = at.left + 36 + width <= room ? at.left + 36 : Math.max(8, Math.min(at.left - width - 10, room - width));
  // Above the pin when it sits in the lower half, else beside it going down.
  const below = at.top < size.h * 0.55;
  const style: CSSProperties = below
    ? { left, top: Math.max(8, at.top - 36), width }
    : { left, bottom: Math.max(8, size.h - at.top - 8), width };
  return <div className="wbc-pop" style={style} role="dialog" onPointerDown={(e) => e.stopPropagation()}>{children}</div>;
}

function Panel({ phone, onClose, children }: { phone: boolean; onClose: () => void; children: React.ReactNode }) {
  if (phone) {
    return createPortal(
      <>
        <button type="button" className="wbc-scrim" aria-label="Close" onClick={onClose} />
        <aside className="wbc-sheet wbc-sheet--list" data-testid="wb-comments-panel">{children}</aside>
      </>,
      document.body,
    );
  }
  return <aside className="wbc-panel" data-testid="wb-comments-panel" onPointerDown={(e) => e.stopPropagation()}>{children}</aside>;
}

/**
 * The owner's comments column (direction A, plan tahta-yorum-paneli): a quiet head (title, the
 * pins' eye, close), Open | Resolved as underlined tabs with their counts, one status slot, then
 * every comment newest first with its last reply threaded under it. A row flies the board to its
 * pin and opens its thread; Resolve, Reply and Reopen sit under the reply.
 */
function OwnerColumn({ tab, setTab, open, resolved, numbers, openId, shown, setShown, status, when, tx, onRow, onAction, onClose }: {
  tab: 'open' | 'resolved';
  setTab: (t: 'open' | 'resolved') => void;
  open: readonly BoardComment[];
  resolved: readonly BoardComment[];
  numbers: ReadonlyMap<string, number>;
  openId: string | null;
  shown: boolean;
  setShown: (v: boolean) => void;
  status: ReactNode;
  when: (at: string) => string;
  tx: (k: string, f: string) => string;
  onRow: (c: BoardComment) => void;
  onAction: (c: BoardComment, action: CommentAction) => void;
  onClose: () => void;
}) {
  const list = [...(tab === 'open' ? open : resolved)].reverse();
  const pinsLabel = tx('whiteboard.comments.showPins', 'Show pins on the board');
  return (
    <>
      <div className="wbc-col-head">
        <h2 className="wbc-panel-title">{tx('whiteboard.comments.panel', 'Comments')}</h2>
        <button type="button" className="wbc-icon-btn wbc-eye" data-testid="wb-comments-show" data-on={shown ? '' : undefined} aria-pressed={shown} title={pinsLabel} aria-label={pinsLabel} onClick={() => setShown(!shown)}>
          {shown ? <EyeIcon /> : <EyeOffIcon />}
        </button>
        <button type="button" className="wbc-icon-btn" data-testid="wb-comments-close" aria-label={tx('whiteboard.comments.close', 'Close')} onClick={onClose}><CloseIcon /></button>
      </div>
      <div className="wbc-col-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'open'} data-testid="wb-comments-tab-open" onClick={() => setTab('open')}>{tx('whiteboard.comments.open', 'Open')} <span className="wbc-col-n">{open.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === 'resolved'} data-testid="wb-comments-tab-resolved" onClick={() => setTab('resolved')}>{tx('whiteboard.comments.resolved', 'Resolved')} <span className="wbc-col-n">{resolved.length}</span></button>
      </div>
      {tab === 'open' && status}
      <div className="wbc-col-list">
        {list.map((c) => {
          const done = !!c.resolvedAt;
          const last = c.replies.length ? c.replies[c.replies.length - 1] : null;
          const answered = !done && last?.by === 'agent';
          return (
            <div key={c.id} className="wbc-orow" data-testid="wb-comment-row" data-active={openId === c.id ? '' : undefined}>
              <button type="button" className="wbc-orow-main" onClick={() => onRow(c)}>
                <span className="wbc-row-pin" data-resolved={done ? '' : undefined} data-answered={answered ? '' : undefined}>{done ? <CheckIcon /> : numbers.get(c.id)}</span>
                <span className="wbc-orow-body">
                  <span className="wbc-who"><Who m={c} tx={tx} /> <span className="wbc-muted">{when(c.at)}</span></span>
                  <span className="wbc-orow-text">{c.text}</span>
                </span>
              </button>
              {last && (
                <div className="wbc-branch" data-testid="wb-comment-reply-preview">
                  <button type="button" className="wbc-branch-main" onClick={() => onRow(c)}>
                    <span className="wbc-who">
                      {last.by === 'agent' ? <span className="wbc-gem" aria-hidden>✦</span> : <SmallAvatar name={last.author} />}
                      <Who m={last} tx={tx} /> <span className="wbc-muted">{when(last.at)}</span>
                    </span>
                    <span className="wbc-orow-text">{last.text}</span>
                  </button>
                  <Acts c={c} done={done} tx={tx} onRow={onRow} onAction={onAction} />
                </div>
              )}
              {!last && done && <div className="wbc-branch wbc-branch--bare"><Acts c={c} done tx={tx} onRow={onRow} onAction={onAction} /></div>}
            </div>
          );
        })}
        {tab === 'open' && open.length === 0 && <p className="wbc-empty">{tx('whiteboard.comments.noneOpen', 'No open comments. Press C and click the board to leave one.')}</p>}
        {tab === 'resolved' && resolved.length === 0 && <p className="wbc-empty">{tx('whiteboard.comments.resolvedNote', 'Resolved comments stay here. Reopen brings the pin back.')}</p>}
      </div>
    </>
  );
}

function Acts({ c, done, tx, onRow, onAction }: { c: BoardComment; done: boolean; tx: (k: string, f: string) => string; onRow: (c: BoardComment) => void; onAction: (c: BoardComment, action: CommentAction) => void }) {
  if (done) {
    return (
      <div className="wbc-branch-acts">
        <button type="button" className="wbc-chip-btn" data-testid="wb-comment-row-reopen" onClick={() => onAction(c, 'reopen')}>{tx('whiteboard.comments.reopen', 'Reopen')}</button>
      </div>
    );
  }
  return (
    <div className="wbc-branch-acts">
      <button type="button" className="wbc-chip-btn" data-testid="wb-comment-row-resolve" onClick={() => onAction(c, 'resolve')}><CheckIcon />{tx('whiteboard.comments.resolve', 'Resolve')}</button>
      <button type="button" className="wbc-chip-btn" data-testid="wb-comment-row-reply" onClick={() => onRow(c)}><ReplyIcon />{tx('whiteboard.comments.replyAction', 'Reply')}</button>
    </div>
  );
}

function SmallAvatar({ name }: { name: string }) {
  const letter = [...name.trim()][0]?.toLocaleUpperCase() ?? '?';
  return <span className="wbc-avatar wbc-avatar--s" style={{ ['--wbc-av' as string]: `var(--ref-slot-${authorSlot(name)})` }} aria-hidden>{letter}</span>;
}

function Thread({ c, label, when, tx, phone, canDelete, maxText, onAction, onClose }: {
  c: BoardComment;
  label: string;
  when: (at: string) => string;
  tx: (k: string, f: string) => string;
  phone: boolean;
  canDelete: boolean;
  maxText: number;
  onAction: (action: CommentAction, text?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reply, setReply] = useState('');
  const [menu, setMenu] = useState(false);
  const [sending, setSending] = useState(false);
  const send = async () => {
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    try { await onAction('reply', text); setReply(''); } catch { /* said by a toast; the words stay */ } finally { setSending(false); }
  };
  return (
    <div className="wbc-thread" data-testid="wb-comment-thread">
      <div className="wbc-thread-head">
        <span className="wbc-thread-title">{label}</span>
        {c.resolvedAt
          ? <button type="button" className="wbc-btn" data-testid="wb-comment-reopen" onClick={() => void onAction('reopen')}>{tx('whiteboard.comments.reopen', 'Reopen')}</button>
          : <button type="button" className="wbc-icon-btn wbc-resolve" data-testid="wb-comment-resolve" title={tx('whiteboard.comments.resolve', 'Resolve')} aria-label={tx('whiteboard.comments.resolve', 'Resolve')} onClick={() => void onAction('resolve')}><CheckIcon /></button>}
        {canDelete && <span className="wbc-menu-wrap">
          <button type="button" className="wbc-icon-btn" data-testid="wb-comment-more" aria-label={tx('whiteboard.comments.more', 'More')} aria-expanded={menu} onClick={() => setMenu((m) => !m)}><MoreIcon /></button>
          {menu && (
            <span className="wbc-menu" role="menu">
              <button type="button" role="menuitem" className="wbc-menu-danger" data-testid="wb-comment-delete" onClick={() => { setMenu(false); void onAction('delete'); }}>{tx('whiteboard.comments.delete', 'Delete thread')}</button>
            </span>
          )}
        </span>}
        {!phone && <button type="button" className="wbc-icon-btn" aria-label={tx('whiteboard.comments.close', 'Close')} onClick={onClose}><CloseIcon /></button>}
      </div>
      <Messages c={c} when={when} tx={tx} />
      <div className="wbc-reply">
        <textarea
          className="wbc-input"
          rows={1}
          maxLength={maxText}
          value={reply}
          data-testid="wb-comment-reply"
          placeholder={tx('whiteboard.comments.reply', 'Reply…')}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => enterPosts(e, () => void send())}
        />
        <button type="button" className="wbc-send" aria-label={tx('whiteboard.comments.send', 'Send')} disabled={!reply.trim() || sending} onClick={() => void send()}><ArrowUpIcon /></button>
      </div>
    </div>
  );
}

/** A thread's comment and every reply under it, open. */
function Messages({ c, when, tx }: { c: BoardComment; when: (at: string) => string; tx: (k: string, f: string) => string }) {
  return (
    <div className="wbc-msgs">
      {[{ id: c.id, author: c.author, by: c.by, at: c.at, text: c.text }, ...c.replies].map((m) => (
        <div key={m.id} className="wbc-msg">
          <Avatar name={m.author} />
          <div>
            <div className="wbc-who"><Who m={m} tx={tx} /> <span className="wbc-muted">{when(m.at)}</span></div>
            <div className="wbc-text">{m.text}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** An author's name; a live-link guest's always with the guest chip (a label, never an identity: wb-paylasim-yetki D2). */
function Who({ m, tx }: { m: CommentAuthor; tx: (k: string, f: string) => string }) {
  return (
    <>
      <b>{m.author}</b>
      {m.by === 'guest' && <> <span className="wbc-guest" data-testid="wb-comment-guest">{tx('whiteboard.comments.guest', 'guest')}</span></>}
    </>
  );
}

function Avatar({ name }: { name: string }) {
  const letter = [...name.trim()][0]?.toLocaleUpperCase() ?? '?';
  return <span className="wbc-avatar" style={{ ['--wbc-av' as string]: `var(--ref-slot-${authorSlot(name)})` }} aria-hidden>{letter}</span>;
}

const svg = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
function BubbleIcon() { return <svg {...svg}><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" /></svg>; }
function CheckIcon() { return <svg {...svg} width={14} height={14}><path d="m3.5 8.5 3 3 6-7" /></svg>; }
function CloseIcon() { return <svg {...svg} width={14} height={14}><path d="m4 4 8 8M12 4l-8 8" /></svg>; }
function MoreIcon() { return <svg {...svg} width={14} height={14}><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.4} /></svg>; }
function HandIcon() { return <svg {...svg}><path d="M5.5 8.5V4.25a1 1 0 0 1 2 0V8M7.5 7.5V3a1 1 0 0 1 2 0v4.5M9.5 7.5V3.75a1 1 0 0 1 2 0V8.5M11.5 8V6a1 1 0 0 1 2 0v3.5A4.5 4.5 0 0 1 9 14H8a4.2 4.2 0 0 1-3.2-1.5L2.6 9.8a1 1 0 0 1 1.5-1.3l1.4 1.5" /></svg>; }
function EyeIcon() { return <svg {...svg} width={18} height={18}><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" /></svg>; }
function EyeOffIcon() { return <svg {...svg} width={18} height={18}><path d="M6.5 3.7A6.6 6.6 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a11 11 0 0 1-1.6 2.1M4.2 4.9C2.5 6.1 1.5 8 1.5 8S4 12.5 8 12.5c1.2 0 2.3-.4 3.2-1M2 2l12 12" /></svg>; }
function ReplyIcon() { return <svg {...svg} width={13} height={13}><path d="M6.5 4 3 7.5 6.5 11M3 7.5h6.5a3.5 3.5 0 0 1 3.5 3.5v1" /></svg>; }
function ArrowUpIcon() { return <svg {...svg} width={14} height={14}><path d="M8 13V3M4 7l4-4 4 4" /></svg>; }
