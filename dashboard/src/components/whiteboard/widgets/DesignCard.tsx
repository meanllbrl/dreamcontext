import { useInAppChat } from '../../sleepy/chat/appChatContext';
import { ModelHtmlOff } from '../../sleepy/chat/ModelHtmlOff';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useVault } from '../../../context/VaultContext';
import { fillLibraryCounts, focusMasterOnOpen, libraryDesignKey, libraryTrashId, useDesignUsers, usersCount } from '../../../hooks/useBoardLibraries';
import { useRestoreWhiteboard, useWhiteboardTrash } from '../../../hooks/useWhiteboards';
import { SANDBOX_ALLOW } from '../../../lib/sandboxHtml';
import { HEIGHT_REQUEST_KEY } from '../../sleepy/chat/chatHtmlKit';
import { designLayout, type DesignIssue, type DesignPage } from '../../../lib/whiteboardDesign';
import { BOARD_HTML_SANDBOX, buildDesignSrcdoc, readBoardFrameMessage, readBoardWheelMessage, type BoardWheel } from '../htmlWidgetFrame';
import { designPage, fnv, nextBoardDesign } from '../boardDesign';
import { usePagePictures } from '../designPictures';
import { useBoardDesign, useDesignZoom } from '../BoardDesignContext';
import { holdStill, nextStillScale, pickShown, releaseStill, renderStill, stillScale, wantsLive, type CardShown, type DesignZoom, type StillHolder } from '../designStill';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { WidgetButton, WidgetFrame } from './WidgetFrame';
import type { WidgetProps } from './types';

/**
 * A design card (C6, C7): a theme's specimen, a master drawn in its default state, or an instance
 * resolved against the board's current design. The page reads the board design through context,
 * so a token edit on the theme card redraws every instance on that theme and nothing else (an
 * unaffected card's srcdoc is the same string, so React leaves its frame alone).
 *
 * The frame is laid out at the master's design size and drawn uniformly scaled into the card
 * body (`designLayout`), top-left aligned, so a comment pin maps back with `pinToFrame`. The
 * header is exactly DESIGN_HEAD_H (widgets.css), the UX note is plain text in a footer of
 * DESIGN_FOOT_H. Only a master offers "Edit code" (its `dc.html`; the meta stays as it is). A
 * design card never opens the empty-html editor.
 */
export function DesignCard({ elementId, payload, active, size }: WidgetProps) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const ctx = useBoardDesign();
  const dc = payload as unknown as Record<string, unknown>;
  // Outside a board that provides the design (a lone preview), the card resolves itself.
  const state = useMemo(
    () => ctx ?? nextBoardDesign(null, [{ id: elementId, customData: { dc } }]),
    [ctx, elementId, dc],
  );
  const raw = useMemo(() => designPage(state.design, elementId, dc), [state, elementId, dc]);
  const { vault: pictureVault } = useVault();
  // C2 studio-yapi: a picture screen's bytes come from its board's files, filled after expansion.
  const page = usePagePictures(raw, state.design.self ?? null, pictureVault);
  const [draft, setDraft] = useState<string | null>(null);
  if (!page) return null;

  const chip = page.role === 'theme'
    ? tx('whiteboard.design.theme', 'Theme')
    : page.role === 'master' ? tx('whiteboard.design.master', 'Master') : tx('whiteboard.design.instance', 'Instance');
  const editing = active && draft !== null && page.role === 'master';
  const save = () => {
    if (draft === null) return;
    const next = draft;
    host.commitWidget(elementId, (cur) => ({ ...cur, html: next }));
    setDraft(null);
  };
  const problems = page.problems.length > 0 ? (
    <span className="wb-design-problems" title={page.problems.map((p) => p.message).join('\n')}>
      {tx('whiteboard.design.problems', '{n} problems').replace('{n}', String(page.problems.length))}
    </span>
  ) : null;
  const masterName = page.role === 'master' ? (dc.master as { name?: string } | undefined)?.name ?? null : null;
  // A library instance: the header names its library and opens it at the master (L8).
  const lib = page.lib;
  const title = lib && page.label.startsWith(`${lib.slug}/`) ? page.label.slice(lib.slug.length + 1) : page.label;
  const issue = page.issue && page.issue.code !== 'unknown-master' ? page.issue : null;

  return (
    <WidgetFrame
      kind="html"
      variant="design"
      label={chip}
      title={title}
      titlePrefix={lib ? <LibraryLink slug={lib.slug} name={lib.name} master={lib.master} /> : null}
      active={active}
      size={size}
      meta={<>{masterName && <MasterUsersChip master={masterName} />}{problems}</>}
      actions={page.role === 'master' && !editing && (
        <WidgetButton onClick={() => setDraft(payload.html ?? '')}>{tx('whiteboard.html.editCode', 'Edit code')}</WidgetButton>
      )}
    >
      {editing ? (
        <div className="wb-editor wb-html-body">
          {masterName && <ReachLine master={masterName} />}
          <textarea
            className="wb-textarea"
            value={draft ?? ''}
            autoFocus
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="wb-editor-actions">
            <WidgetButton onClick={() => setDraft(null)}>{tx('whiteboard.widget.cancel', 'Cancel')}</WidgetButton>
            <WidgetButton onClick={save}>{tx('whiteboard.widget.save', 'Save')}</WidgetButton>
          </div>
        </div>
      ) : (
        <div className="wb-design-col">
          {issue ? (issue.code === 'library-loading' ? <div className="wb-design-fit wb-design-loading" aria-busy="true" /> : <LibraryIssueBox issue={issue} />) : <DesignFrame elementId={elementId} page={page} active={active} />}
          {page.ux && <div className="wb-design-ux">{page.ux}</div>}
        </div>
      )}
    </WidgetFrame>
  );
}

/** "UI Kit ›" in an instance header: opens the library board at that master. */
function LibraryLink({ slug, name, master }: { slug: string; name: string; master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const { vault } = useVault();
  // A theme source card names no master: it opens the board as it is.
  const open = host.openBoard ? () => { if (master) focusMasterOnOpen(vault, slug, master); host.openBoard?.(slug); } : undefined;
  if (!open) return <span className="wb-design-lib">{name} ›</span>;
  return (
    <button
      type="button"
      className="wb-design-lib"
      data-testid="wb-design-lib-link"
      title={master
        ? tx('whiteboard.design.lib.open', 'Open {lib} at {master}').replace('{lib}', name).replace('{master}', master)
        : tx('whiteboard.design.lib.openLib', 'Open {lib}').replace('{lib}', name)}
      onClick={(e) => { e.stopPropagation(); open(); }}
    >
      {name} ›
    </button>
  );
}

/** A library master's reach on its own board: "2 panoda · 9 kopya", the boards listed on click. */
function MasterUsersChip({ master }: { master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const users = useDesignUsers(host.boardSlug);
  const rows = users.data?.masters?.[master];
  const [open, setOpen] = useState<DOMRect | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && (e.target as Node | null) && document.querySelector('.wb-design-users-pop')?.contains(e.target as Node)) return;
      setOpen(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close, true); };
  }, [open]);
  const { boards, cards } = usersCount(rows);
  if (!boards) return null;
  const text = fillLibraryCounts(tx('whiteboard.design.lib.reach', 'on {boardsN} · {cardsN}'), (k) => tx(k, k), boards, cards);
  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className="wb-design-users"
        data-testid="wb-design-users-chip"
        aria-expanded={!!open}
        onClick={(e) => { e.stopPropagation(); setOpen((cur) => (cur ? null : chipRef.current?.getBoundingClientRect() ?? null)); }}
      >
        {text}
      </button>
      {open && createPortal(
        <div className="wb-design-users-pop" role="menu" data-testid="wb-design-users-pop" style={{ top: open.bottom + 6, left: Math.max(8, open.right - 300) }}>
          <div className="wb-design-users-pop__title">{tx('whiteboard.design.lib.usersOf', 'Boards using {master}').replace('{master}', master)}</div>
          {rows!.map((r) => (
            <button
              key={r.slug}
              type="button"
              role="menuitem"
              className="wb-design-users-pop__row"
              disabled={!host.openBoard}
              onClick={() => { setOpen(null); host.openBoard?.(r.slug); }}
            >
              <span className="wb-design-users-pop__name">{r.name}</span>
              <span className="wb-design-users-pop__n">{fillLibraryCounts('{cardsN}', (k) => tx(k, k), 0, r.cards)} ↗</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Above "Edit code" of a used library master: what saving changes, before Save. */
function ReachLine({ master }: { master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const rows = useDesignUsers(host.boardSlug).data?.masters?.[master];
  const { boards, cards } = usersCount(rows);
  if (!boards) return null;
  const list = rows!.map((r) => `${r.name} (${r.cards})`).join(', ');
  return (
    <div className="wb-design-reach" data-testid="wb-design-reach">
      {fillLibraryCounts(tx('whiteboard.design.lib.reachSave', 'Saving changes {cardsN} on {boardsN}: {list}.'), (k) => tx(k, k), boards, cards).replace('{list}', list)}
    </div>
  );
}

/** Why a library instance is not drawn, with its way back (L8): open the library, or restore it. */
function LibraryIssueBox({ issue }: { issue: DesignIssue }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const qc = useQueryClient();
  const { vault } = useVault();
  const restore = useRestoreWhiteboard();
  const trash = useWhiteboardTrash();
  const lib = issue.lib ?? '';
  const trashId = libraryTrashId(qc, vault, lib);
  const trashed = trashId ? trash.data?.find((e) => e.id === trashId) : undefined;
  const name = trashed?.name ?? lib;
  const open = host.openBoard ? () => host.openBoard?.(lib) : undefined;
  let text: string;
  let action: ReactNode = null;
  if (issue.code === 'library-trashed') {
    // A theme source card (no master) says what the board does meanwhile, never "this copy".
    text = issue.master
      ? tx('whiteboard.design.lib.trashed', 'The "{lib}" board is in the trash; this copy is waiting for it.')
      : tx('whiteboard.design.lib.themeTrashed', 'The "{lib}" board is in the trash; this board draws its own theme until it is back.');
    if (trashId) {
      action = (
        <button type="button" className="wb-design-issue__act" disabled={restore.isPending} onClick={(e) => {
          e.stopPropagation();
          restore.mutate(trashId, { onSuccess: () => { void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, lib), exact: true }); } });
        }}>
          {tx('whiteboard.design.lib.restore', 'Restore')}
        </button>
      );
    }
  } else if (issue.code === 'library-master-missing') {
    text = tx('whiteboard.design.lib.masterMissing', 'The "{lib}" board has no master named "{master}" (deleted or renamed).');
  } else if (issue.code === 'library-unreachable') {
    text = tx('whiteboard.design.lib.unreachable', 'The "{lib}" board could not be loaded.');
    action = (
      <button type="button" className="wb-design-issue__act" onClick={(e) => {
        e.stopPropagation();
        void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, lib), exact: true });
      }}>
        {tx('whiteboard.design.lib.retry', 'Try again')}
      </button>
    );
  } else if (issue.code === 'library-corrupt') {
    text = tx('whiteboard.design.lib.corrupt', 'The "{lib}" board does not open (its file does not parse).');
  } else {
    text = issue.master
      ? tx('whiteboard.design.lib.missing', 'There is no library board "{lib}".')
      : tx('whiteboard.design.lib.themeMissing', 'There is no board "{lib}" to take the theme from; this board draws its own theme.');
  }
  if (!action && open && issue.code !== 'library-missing') {
    action = (
      <button type="button" className="wb-design-issue__act" onClick={(e) => { e.stopPropagation(); open(); }}>
        {tx('whiteboard.design.lib.openLib', 'Open {lib}').replace('{lib}', name)}
      </button>
    );
  }
  const moved = restore.data && restore.data.slug !== lib ? restore.data.slug : null;
  return (
    <div className="wb-design-fit wb-design-issue-wrap">
      <div className="wb-design-issue" role="status" data-testid="wb-design-issue" data-code={issue.code}>
        {text.replace('{lib}', name).replace('{master}', issue.master)}{action && <> {action}</>}
        {moved && <div className="wb-design-issue__note">{tx('whiteboard.design.lib.restoredAs', 'Restored as "{slug}"; this copy still names "{lib}".').replace('{slug}', moved).replace('{lib}', lib)}</div>}
        {restore.isError && <div className="wb-design-issue__note">{tx('whiteboard.design.lib.restoreFailed', 'Could not restore it.')}</div>}
      </div>
    </div>
  );
}

/** An app chat draws no supplied HTML: the notice stands where the frame would have been. */
function DesignFrame(props: { elementId: string; page: DesignPage; active: boolean }) {
  return useInAppChat() ? <ModelHtmlOff compact /> : <DesignFrameBox {...props} />;
}

type Lay = { w: number; h: number; scale: number };
type CardView = { live: boolean; k: number };

/**
 * Live frame or still picture (designStill.ts), and the resolution the still needs: a card too
 * small on screen to read draws the still, so a zoomed-out pan moves bitmaps instead of
 * repainting a hundred documents. Without a board zoom (print, read view, preview) and while the
 * card is active, always the live frame. `boxW` null = the card is off screen (Excalidraw lays it
 * out at 0): it keeps what it has and never starts a frame or a picture nobody sees.
 * Going live and a new resolution (up OR down: drawn 1:1 with the screen, redrawn once the need
 * moves past STILL_SCALE_SLACK, so the screen bounds the pictures on it) wait until the view
 * rests; a card with no picture (`k` 0: new, or dropped by the budget, `forget`) takes today's need at once.
 */
function useCardView(zoom: DesignZoom | null, boxW: number | null, lay: Lay | null, active: boolean): CardView & { forget: () => void } {
  const pick = (cur: CardView): CardView => {
    if (!zoom || active) return { live: true, k: cur.k };
    if (boxW === null || !lay) return cur;
    const { zoom: z, settled } = zoom.get();
    const want = wantsLive(boxW, z, cur.live);
    const live = want && !cur.live && !settled ? cur.live : want;
    if (live) return { live, k: cur.k };
    const need = stillScale(z, lay.scale, window.devicePixelRatio || 1, lay.w, lay.h);
    return { live, k: settled || cur.k === 0 ? nextStillScale(cur.k, need) : cur.k };
  };
  const [view, setView] = useState<CardView>(() => pick({ live: false, k: 0 }));
  const viewRef = useRef(view);
  viewRef.current = view;
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const check = useCallback(() => {
    const cur = viewRef.current;
    const next = pickRef.current(cur);
    if (next.live !== cur.live || next.k !== cur.k) { viewRef.current = next; setView(next); }
  }, []);
  useEffect(() => {
    check();
    return zoom?.subscribe(check);
  }, [zoom, boxW, lay?.w, lay?.h, lay?.scale, active, check]);
  const forget = useCallback(() => {
    viewRef.current = { ...viewRef.current, k: 0 };
    setView(viewRef.current);
    check();
  }, [check]);
  return { ...view, forget };
}

/**
 * The card body: the live frame, the still picture, or both while one takes over from the other.
 * Which one shows is `pickShown`'s single rule (designStill.ts): the wanted side once it reports
 * ready, else what the card showed, so no direction of the swap ever blanks a card with content.
 */
function DesignFrameBox({ elementId, page, active }: { elementId: string; page: DesignPage; active: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const srcDoc = useMemo(() => buildDesignSrcdoc(page), [page]);
  const key = useMemo(() => `${fnv(srcDoc)}:${srcDoc.length}`, [srcDoc]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setBox((prev) => (prev && Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1 ? prev : { w: width, h: height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const zoom = useDesignZoom();
  // Off screen Excalidraw lays the card out at 0: no width to judge by, and on the board the
  // layout keeps the last real box (a card without a design size would otherwise shrink to 1 px).
  const onScreen = !!box && box.w > 0 && box.h > 0;
  const lastBox = useRef(box);
  if (onScreen) lastBox.current = box;
  const shownBox = onScreen || !zoom ? box : lastBox.current;
  const lay = shownBox ? designLayout(page.size, shownBox) : null;
  // A still the engine could not draw falls back to the live frame for that page, never a blank card.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const { live, k, forget } = useCardView(zoom, onScreen && box ? box.w : null, lay, active || failedKey === key);
  // The picture's identity: the page and the layout it was drawn for (a resize draws a new one).
  const stillId = lay ? `${key}|${lay.w}x${lay.h}` : null;
  const [heldId, setHeldId] = useState<string | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const prevShown = useRef<CardShown>('none');
  const { shown, mountFrame } = pickShown({
    wantFrame: live,
    frameReady: readyKey === key,
    stillReady: heldId !== null && heldId === stillId,
    stillHeld: heldId !== null,
    prev: prevShown.current,
  });
  prevShown.current = shown;
  // A frame taken out of the page starts over: it is not ready until it reports again.
  if (!mountFrame && readyKey !== null) setReadyKey(null);
  return (
    <div ref={boxRef} className="wb-design-fit">
      {lay && mountFrame && (
        // Keyed by the document: a changed page is a new frame with a fresh load count.
        <DesignIframe key={key} elementId={elementId} title={page.label} srcDoc={srcDoc} scheme={page.scheme} lay={lay} onReady={() => setReadyKey(key)} />
      )}
      {lay && zoom && (
        // After the frame: a still shown while the frame loads covers it.
        <DesignStill
          stillId={stillId ?? ''}
          srcDoc={srcDoc}
          scheme={page.scheme}
          lay={lay}
          k={k}
          want={!live && onScreen && k > 0}
          onScreen={onScreen}
          hidden={shown !== 'still'}
          drawn={heldId === stillId}
          onDrawn={setHeldId}
          onDropped={() => { setHeldId(null); forget(); }}
          onFail={() => setFailedKey(key)}
        />
      )}
    </div>
  );
}

/**
 * The card's still picture, at the frame's place and size. It is kept while the card is live
 * (hidden), so the way back is instant; a new picture (a changed page, a resize, a new resolution)
 * is drawn aside and replaces the old one only once drawn. The board's pixel budget may drop it
 * while the card is off screen; it is drawn again, at today's need, when the card comes back.
 */
function DesignStill({ stillId, srcDoc, scheme, lay, k, want, onScreen, hidden, drawn, onDrawn, onDropped, onFail }: {
  stillId: string;
  srcDoc: string;
  scheme: 'light' | 'dark';
  lay: Lay;
  k: number;
  want: boolean;
  onScreen: boolean;
  hidden: boolean;
  drawn: boolean;
  onDrawn: (id: string) => void;
  onDropped: () => void;
  onFail: () => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const held = useRef<{ canvas: HTMLCanvasElement; id: string; k: number } | null>(null);
  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;
  const cb = useRef({ onDrawn, onDropped, onFail });
  cb.current = { onDrawn, onDropped, onFail };
  const holder = useMemo<StillHolder>(() => ({
    px: () => (held.current ? held.current.canvas.width * held.current.canvas.height : 0),
    onScreen: () => onScreenRef.current,
    drop: () => {
      const h = held.current;
      if (!h) return;
      h.canvas.remove();
      held.current = null;
      cb.current.onDropped();
    },
  }), []);
  useEffect(() => () => releaseStill(holder), [holder]);
  useEffect(() => {
    if (!want) return;
    const cur = held.current;
    if (cur && cur.id === stillId && cur.k === k) { holdStill(holder); return; }
    let gone = false;
    void renderStill(srcDoc, lay.w, lay.h, k, () => gone).then((canvas) => {
      if (gone) return;
      const box = boxRef.current;
      if (!canvas || !box) { if (!canvas) cb.current.onFail(); return; }
      held.current?.canvas.remove();
      box.appendChild(canvas);
      held.current = { canvas, id: stillId, k };
      holdStill(holder);
      cb.current.onDrawn(stillId);
    });
    return () => { gone = true; };
  }, [want, stillId, srcDoc, k, lay.w, lay.h, holder]);
  return (
    <div
      ref={boxRef}
      className="wb-design-frame wb-design-still"
      data-dc-still={hidden ? undefined : drawn ? 'drawn' : ''}
      aria-hidden
      style={{ width: lay.w * lay.scale, height: lay.h * lay.scale, colorScheme: scheme, display: hidden ? 'none' : undefined }}
    />
  );
}

function DesignIframe({ elementId, title, srcDoc, scheme, lay, onReady }: {
  elementId: string;
  title: string;
  srcDoc: string;
  scheme: 'light' | 'dark';
  lay: { w: number; h: number; scale: number };
  /** The frame shows its document (first height report; a torn frame shows its notice). */
  onReady?: () => void;
}) {
  const tx = useWbText();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  const overRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [torn, setTorn] = useState(false);
  const { wheelBoard } = useWhiteboardHost();
  const wheelBoardRef = useRef(wheelBoard);
  wheelBoardRef.current = wheelBoard;

  // Before the frame's parser can post: the first height report marks the card drawn (print waits on it).
  useLayoutEffect(() => {
    function onMessage(event: MessageEvent) {
      const win = frameRef.current?.contentWindow ?? null;
      const wheel = readBoardWheelMessage(event, win, overRef.current);
      if (wheel && frameRef.current) { wheelBoardRef.current?.(wheel, anchorOf(frameRef.current, wheel)); return; }
      if (readBoardFrameMessage(event, win) !== null) setReady(true);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const onLoad = useCallback(() => {
    loads.current += 1;
    if (loads.current >= 2) { setTorn(true); return; }
    frameRef.current?.contentWindow?.postMessage({ [HEIGHT_REQUEST_KEY]: true }, '*');
  }, []);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => { if (ready || torn) onReadyRef.current?.(); }, [ready, torn]);

  if (torn) {
    return (
      <div className="wb-widget-notice wb-widget-notice--error" role="alert">
        {tx('whiteboard.html.navigated', 'This block tried to open a web page')}
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      className="wb-html-frame wb-design-frame"
      name={elementId}
      title={title}
      sandbox={BOARD_HTML_SANDBOX}
      allow={SANDBOX_ALLOW}
      srcDoc={srcDoc}
      onLoad={onLoad}
      onPointerEnter={() => { overRef.current = true; }}
      onPointerLeave={() => { overRef.current = false; }}
      data-dc-design=""
      data-dc-ready={ready ? '' : undefined}
      data-scale={lay.scale.toFixed(3)}
      style={{
        width: lay.w,
        height: lay.h,
        transform: `scale(${lay.scale})`,
        colorScheme: scheme,
      }}
    />
  );
}

function anchorOf(frame: HTMLIFrameElement, wheel: BoardWheel): { clientX: number; clientY: number } {
  const r = frame.getBoundingClientRect();
  if (!wheel.at || !(frame.clientWidth > 0) || !(frame.clientHeight > 0)) {
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }
  const x = Math.min(frame.clientWidth, Math.max(0, wheel.at.x));
  const y = Math.min(frame.clientHeight, Math.max(0, wheel.at.y));
  return { clientX: r.left + (x * r.width) / frame.clientWidth, clientY: r.top + (y * r.height) / frame.clientHeight };
}
