/**
 * Screen review and Present share the same device, pins and coordinate transforms.
 * Review keeps one unsent comment per flow and a single flow-wide list. Present follows links
 * and shows only the current screen's threads.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useBoardComments, type BoardComment } from '../../hooks/useBoardComments';
import { FullscreenOverlay } from '../../components/layout/FullscreenOverlay';
import { FlowOverview } from './studio/FlowOverview';
import { DesignFrame, type DesignFrameHandle } from './DesignFrame';
import { EditBarHandle, ViewerChromeButtons, useViewerChrome } from './studio/Gallery';
import { CommentOverlay, isRegion, type Pt } from './studio/CommentOverlay';
import { useSpotComments, type OverlayPop } from './studio/SpotComments';
import type { Box } from './studio/assetComments';
import { CommentGlyph, CommentsPanel, useSendComments } from './studio/CommentsPanel';
import { useCardPage } from './useDesign';
import { requestElementFocus } from '../../lib/boardElementFocus';
import {
  DEVICE_SIZES, OVERVIEW, designOfFlow, cardFor, commentSize, drawWidth, layoutAt, fmt, followGo, frameChrome, frameOf, pinToPoint, playOrder, pointToPin,
  reviewTargets, screenOf, screenTitle, type StateScreen, type StateCard, sizeOfWidth, type DesignStateDto, type DesignView, type DeviceSize, type ProtoMessage,
} from './designModel';

/** An element's size, kept current; a callback ref, so a remounted element (a portal) is followed. */
export function useBox<T extends HTMLElement>(): [(el: T | null) => void, { w: number; h: number }] {
  const [el, setEl] = useState<T | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!el) return undefined;
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, [el]);
  return [setEl, box];
}

function RestartGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3" /></svg>;
}
function MoonGlyph() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z" /></svg>;
}

/** Keys belong to a text field (one function, so the chrome's key listener is bound once). */
const typingIn = (el: EventTarget | null): boolean => { const n = el as HTMLElement | null; return !!n && (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.isContentEditable); };

export interface StageProps {
  state: DesignStateDto;
  flow: string;
  screenKey: string;
  mode: 'page' | 'proto';
  commenting: boolean;
  setCommenting: (on: boolean) => void;
  theme: 'light' | 'dark';
  setTheme: (t: 'light' | 'dark') => void;
  go: (v: DesignView) => void;
  /** The head bar's right side (the page's element): the stage draws its controls there. */
  barSlot: HTMLElement | null;
  /** A phone or a narrow pane: the prototype goes full screen, the comments become a sheet. */
  narrow: boolean;
}

/**
 * Where a new comment goes: a spot on one screen's card (design px at the drawn width, scroll
 * included), with the place it is stored at; `region` a drag's box, `part` the outline of the part
 * the click was on (`n` matches the frame's answer to the click). `whole`: the screen being looked at.
 */
type Place = { whole: true } | {
  whole?: false; n: number; card: string; size: DeviceSize; x: number; y: number; pin: { ox: number; oy: number };
  region?: Box; /** The region as it is stored, in the card's own width. */ kept?: { w: number; h: number }; part?: Box;
};

export function ScreenStage({ state, flow, screenKey, mode, commenting, setCommenting, theme, setTheme, go, barSlot, narrow }: StageProps) {
  const { isActive, vault } = useVault();
  const { t } = useI18n();
  const found = screenOf(state, flow, screenKey);
  const screen = found?.screen ?? null;

  const order = useMemo(() => playOrder(found?.flow), [found?.flow]);
  const targets = useMemo(() => reviewTargets(order), [order]);
  const review = mode === 'page';
  const at = order.findIndex(s => s.key === screenKey);
  const [picked, setPicked] = useState<DeviceSize | null>(null);
  const own = sizeOfWidth(screen?.size?.[0]);
  const drawnAt = DEVICE_SIZES.filter(s => screen && layoutAt(screen, s));
  const size = picked && drawnAt.includes(picked) ? picked : own;
  const card = screen && cardFor(layoutAt(screen, size) ?? screen, theme);
  const comments = useBoardComments(flow);
  const target = (c: BoardComment) => c.elementId ? targets.get(c.elementId) : undefined;
  const mine = comments.comments.filter(c => {
    const to = target(c);
    return to && (review || to.screen.key === screenKey);
  });
  const open = mine.filter(c => !c.resolvedAt);
  const resolved = mine.filter(c => c.resolvedAt);
  const countBy = (s: DeviceSize) => open.filter(c => target(c)?.screen.key === screenKey && commentSize(c, target(c)!.size) === s).length;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [jump, setJump] = useState<BoardComment | null>(null);
  // The review starts folded, independently of image/video viewer preferences.
  // Only explicit actions open it. An unsent comment or a pending post never forces it open.
  const [panelOpen, setPanelOpen] = useState(false);
  const toggleComment = () => {
    setCommenting(!commenting);
    // On a phone the list would cover the screen he is about to click.
    if (review) setPanelOpen(!commenting && !narrow);
  };
  const togglePanel = () => {
    if (panelOpen) setCommenting(false);
    setPanelOpen(!panelOpen);
  };
  const [stageRef, box] = useBox<HTMLDivElement>();
  const [toolsRef, tools] = useBox<HTMLDivElement>();
  const [zoom, setZoom] = useState(100);
  const chrome = useViewerChrome(isActive, typingIn);
  const full = (narrow && !review) || chrome.full;
  const sheetPeek = narrow && (review || commenting) ? 60 : 0;
  const history = useRef<{ flow: string; key: string }[]>([]);
  const rail = useRef<HTMLDivElement>(null);
  const spot = useSpotComments<Place>({
    surface: `flow:${flow}`, slug: flow, open, resolved, act: comments.act, active: commenting,
    inline: (p) => !!p.whole,
    focusKey: (p) => (p.whole ? 'whole' : String(p.n)),
    post: async (p, what) => {
      if (p.whole && !card) throw new Error(t('studio.notReady'));
      const at = p.whole ? { elementId: card!.id, size } : { elementId: p.card, size: p.size, ox: Math.max(0, p.pin.ox), oy: Math.max(0, p.pin.oy), ...p.kept };
      return comments.add({ ...what, ...at });
    },
    onPosted: (c) => { setFocusId(c.id); if (review && !narrow) setPanelOpen(true); },
  });
  const select = (key: string) => {
    if (key !== screenKey) go({ kind: review ? 'screen' : 'proto', flow, key });
  };
  const focus = (c: BoardComment) => {
    const to = target(c);
    if (!to) return;
    setFocusId(c.id);
    setJump({ ...c });
    setPicked(commentSize(c, to.size));
    setTheme(to.theme);
    select(to.screen.key);
    if (narrow) setPanelOpen(false);
  };
  const step = (d: number) => { setJump(null); const next = order[at + d]; if (next) select(next.key); };
  const restart = () => { history.current = []; if (order[0]) go({ kind: 'proto', flow, key: order[0].key }); };
  // Centre an explicit selection. After a manual pan, keep the scroll position and
  // select the closest screen once the gesture ends.
  const panned = useRef<string | null>(null);
  useLayoutEffect(() => {
    const strip = rail.current;
    if (!strip) return;
    const child = strip.children[at] as HTMLElement | undefined;
    if (child && panned.current !== screenKey) strip.scrollLeft = child.offsetLeft + (child.offsetWidth - strip.clientWidth) / 2;
    panned.current = null;
  }, [at, screenKey, box.w, box.h, tools.h, zoom, full, picked, flow, jump]);
  const panTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(panTimer.current), [flow, screenKey, picked, box.w, box.h, tools.h, zoom]);
  const onPan = () => {
    window.clearTimeout(panTimer.current);
    panTimer.current = window.setTimeout(() => {
      const strip = rail.current;
      if (!strip) return;
      const centre = strip.scrollLeft + strip.clientWidth / 2;
      const active = strip.children[at] as HTMLElement | undefined;
      if (active && active.offsetLeft >= strip.scrollLeft - 1 && active.offsetLeft + active.offsetWidth <= strip.scrollLeft + strip.clientWidth + 1) return;
      let distance = Infinity, best = at;
      Array.from(strip.children).forEach((node, i) => {
        const el = node as HTMLElement;
        const d = Math.abs(el.offsetLeft + el.offsetWidth / 2 - centre);
        if (d < distance) { best = i; distance = d; }
      });
      if (strip.scrollLeft <= 1) best = 0;
      else if (strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1) best = order.length - 1;
      if (best !== at && order[best]) { panned.current = order[best].key; select(order[best].key); }
    }, 140);
  };
  const label = review ? found?.flow.title ?? flow : screen ? screenTitle(screen) : screenKey;
  const send = useSendComments(flow, label, '', undefined, 'design', `screen:${flow}/${screenKey}`, null,
    review ? c => target(c)?.screen.key : undefined);

  const navigate = (m: ProtoMessage) => {
    if (m.type === 'dc-proto-key') { onKey(m.key); return true; }
    if (m.type === 'dc-proto-go' && mode === 'proto') {
      const tgt = followGo(state, flow, m.go);
      if (tgt === 'back') { const prev = history.current.pop(); if (prev) go({ kind: 'proto', ...prev }); return true; }
      if (tgt) { history.current.push({ flow, key: screenKey }); go({ kind: 'proto', flow: tgt.flow, key: tgt.key }); }
      else return false;
    }
    return true;
  };

  function onKey(k: 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'c' | 'r') {
    if (k === 'ArrowLeft') step(-1);
    else if (k === 'ArrowRight') step(1);
    else if (k === 'c') toggleComment();
    else if (k === 'r' && mode === 'proto') restart();
    else if (k === 'Escape') {
      // An empty composer or thread closes first. A written one never blocks leaving: Esc steps on (it is kept).
      if (spot.dismiss()) return;
      if (review && panelOpen) togglePanel();
      else if (commenting) setCommenting(false);
      else if (mode === 'proto') go({ kind: 'screen', flow, key: screenKey });
      else {
        const design = designOfFlow(state, flow);
        go(design && design.sections.length > 1 ? { kind: 'design', id: design.id } : OVERVIEW);
      }
    }
  }
  useEffect(() => {
    if (!isActive) return;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key === 'C' ? 'c' : e.key === 'R' ? 'r' : e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape' || k === 'c' || k === 'r') { e.preventDefault(); onKey(k); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  // The bar: the screen page's actions, or the prototype's (size, Comment, theme). Full screen draws it on the stage.
  const sizeSeg = (<>
    <div className="dsn-seg" role="tablist" aria-label={t('studio.size')}>
      {DEVICE_SIZES.map((s) => (
        <button key={s} type="button" role="tab" aria-selected={size === s} className="dsn-seg-btn" disabled={!drawnAt.includes(s)} title={drawnAt.includes(s) ? undefined : fmt(t('studio.sizeMissing'), { size: t(`studio.size.${s}`).toLocaleLowerCase() })} onClick={() => setPicked(s === own ? null : s)} data-testid={`dsn-size-${s}`}>
          {t(`studio.size.${s}`)}{countBy(s) > 0 ? <span className="dsn-seg-n"> · {countBy(s)}</span> : null}
        </button>
      ))}
    </div>
    {drawnAt.length < DEVICE_SIZES.length && <span className="dsn-meta" data-testid="dsn-size-only">{fmt(t('studio.sizeOnly'), { size: drawnAt.map((s) => t(`studio.size.${s}`).toLocaleLowerCase()).join(' · ') })}</span>}
  </>);
  const commentBtn = (
    <button type="button" className="dsn-btn" data-on={commenting ? '' : undefined} aria-pressed={commenting} onClick={toggleComment} title={t('studio.commentKey')} data-testid="dsn-comment">
      <CommentGlyph /> <span className="dsn-btn-label">{t('studio.comment')}</span> {mode === 'page' && open.length > 0 ? <span className="dsn-btn-n">{open.length}</span> : !narrow && <kbd>C</kbd>}
    </button>
  );
  const moon = (
    <button type="button" className="dsn-icon-btn dsn-theme" aria-pressed={theme === 'dark'} title={theme === 'dark' ? t('studio.showLight') : t('studio.showDark')} aria-label={t('studio.themeToggle')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} data-testid="dsn-theme-toggle">
      <MoonGlyph />
    </button>
  );
  const bar = mode === 'proto' ? <>{sizeSeg}{commentBtn}<span className="dsn-bar-end">{moon}</span>{!narrow && <ViewerChromeButtons c={chrome} narrow t={t} />}</> : (<>
    {commentBtn}
    <button type="button" className="dsn-btn" onClick={() => { if (card) requestElementFocus(vault, flow, [card.id]); go({ kind: 'canvas', flow }); }} data-testid="dsn-open-canvas">{t('studio.openCanvas')}</button>
    <button type="button" className="dsn-btn dsn-btn--primary" onClick={() => go({ kind: 'proto', flow, key: screenKey })} data-testid="dsn-present">▷ {t('studio.present')}</button>
    <ViewerChromeButtons c={{ ...chrome, side: panelOpen, toggleSide: togglePanel }} narrow={narrow} t={t} />
  </>);

  if (!found || !screen) return <div className="dsn-empty-note">{t('studio.screenGone')}</div>;
  const showPanel = review ? narrow || panelOpen : commenting;

  const whole = !!spot.place?.whole;
  const wholeScreen = card && (whole
    ? <div className="dsn-review-draft"><b>{screenTitle(screen)}</b>{spot.composer}</div>
    : <div className="dsn-review-draft"><button type="button" className="dsn-btn dsn-btn--block" onClick={() => spot.pick({ whole: true })} data-testid="dsn-comment-whole">{t('studio.wholeScreen')}</button></div>);
  const device = (item: StateScreen, index: number) => {
    const selected = item.key === screenKey;
    const layout = (picked && layoutAt(item, picked)) || item;
    const current = cardFor(layout, theme);
    const applied = picked && layout !== item ? picked : sizeOfWidth(item.size?.[0]);
    return <ScreenDevice key={item.key} flow={flow} rev={state.rev} screen={item} card={current} size={applied} zoom={zoom} toolsHeight={tools.h}
      index={index} review={review} selected={selected} box={box} narrow={narrow} sheetPeek={sheetPeek}
      commenting={commenting} focusId={focusId} jump={selected && jump?.elementId === current?.id ? jump : null} open={spot.pins} navigate={navigate} onSelect={() => { spot.dismiss(); select(item.key); }}
      place={current && spot.place && !spot.place.whole && spot.place.card === current.id ? spot.place : null} pop={spot.pop} posting={spot.posting}
      onMark={id => { select(item.key); setFocusId(id); spot.openThread(id); }}
      onPress={spot.dismiss}
      onPlace={p => { select(item.key); spot.pick(p); }}
      onPart={(n, part) => spot.refine(p => (!p.whole && p.n === n ? { ...p, part } : p))} />;
  };
  const stage = (
    <div className="dsn-stage" data-commenting={commenting ? '' : undefined} data-mode={mode} data-narrow={narrow ? '' : undefined} data-full={full ? '' : undefined} data-testid={full ? 'dsn-proto-full' : undefined}>
      {!full && barSlot && createPortal(bar, barSlot)}
      <div className="dsn-stage-main" ref={stageRef} style={sheetPeek ? { paddingBottom: sheetPeek + 8 } : undefined}>
        {review && <div className="dsn-stage-top" ref={toolsRef}>
          <FlowOverview state={state} flow={flow} go={go} />
          <div className="dsn-review-sizes">{sizeSeg}{moon}</div>
        </div>}
        {!review && <p className="dsn-hint">{commenting ? t('studio.hintComment') : t('studio.hintTap')}</p>}
        {review ? <div className="dsn-review" ref={rail} onScroll={onPan} data-testid="dsn-review">{order.map(device)}</div> : device(screen, at)}
        {(review || narrow || chrome.bar) && (
          <div className="dsn-steps">
            <div className="dsn-step-pill">
              <button type="button" onClick={() => step(-1)} disabled={at <= 0} aria-label={t('studio.prev')}>‹</button>
              <span><b>{at + 1}</b> / {order.length}</span>
              <span className="dsn-step-name">{screenTitle(screen)}</span>
              <button type="button" onClick={() => step(1)} disabled={at >= order.length - 1} aria-label={t('studio.next')}>›</button>
            </div>
            {review && <select className="dsn-picker dsn-review-zoom" aria-label={t('std.zoom')} data-testid="dsn-review-zoom"
              value={zoom} onChange={e => setZoom(Number(e.target.value))}>
              {[100, 75, 50, 35].map(n => <option key={n} value={n}>{n}%</option>)}
            </select>}
            {!review && !commenting && <button type="button" className="dsn-icon-btn" onClick={restart} title={t('studio.restart')} aria-label={t('studio.restartLabel')}><RestartGlyph /></button>}
          </div>
        )}
        {mode === 'proto' && !narrow && !full && <EditBarHandle c={chrome} t={t} />}
      </div>
      {showPanel && (
        <CommentsPanel board={flow} open={open} resolved={resolved} focusId={focusId} send={send} flowReview={review} narrow={narrow} sheetOpen={panelOpen} setSheetOpen={setPanelOpen}
          onResolve={(id) => void comments.act(id, 'resolve')}
          composer={!narrow || panelOpen ? wholeScreen : null}
          onFocus={focus}
          meta={c => {
            const to = target(c)!;
            return <>{fmt(t('studio.onScreen'), { screen: screenTitle(to.screen) })} <span className="dsn-chip">{t(`studio.size.${commentSize(c, to.size)}`)}</span></>;
          }} />
      )}
    </div>
  );
  // Full screen: the app's overlay, inside this project's instance (a hidden project hides it too).
  // Its Esc and close step back as Esc does here: the draft, then comment mode, then the screen page.
  return full
    ? <FullscreenOverlay label={screenTitle(screen)} actions={<div className="dsn-full-actions">{bar}</div>} onClose={() => (chrome.full ? chrome.setFull(false) : onKey('Escape'))}>{stage}</FullscreenOverlay>
    : stage;
}

interface DeviceProps {
  flow: string; rev: string; screen: StateScreen; card: StateCard | null; size: DeviceSize;
  index: number; zoom: number; toolsHeight: number; selected: boolean; review: boolean; commenting: boolean; narrow: boolean;
  box: { w: number; h: number }; sheetPeek: number; focusId: string | null;
  open: readonly BoardComment[]; jump: BoardComment | null;
  /** The comment being written, when it is on this card; what hangs on a pin or on it. */
  place: Exclude<Place, { whole: true }> | null; pop: OverlayPop | null; posting: boolean;
  onSelect: () => void; onMark: (id: string) => void; navigate: (message: ProtoMessage) => boolean;
  onPlace: (place: Place) => void;
  /** A press on the prototype itself. */
  onPress: () => void;
  /** The frame said which part the click was on. */
  onPart: (n: number, part: Box) => void;
}

/** Only visible neighbours need a live document. The fixed-size shells keep the
 * scroll track stable even on a flow with hundreds of screens. */
function ScreenDevice({ flow, rev, screen, card, size, index, zoom, toolsHeight, selected, review, commenting, narrow, box, sheetPeek, focusId, jump, open, place, pop, posting, onSelect, onMark, navigate, onPlace, onPart, onPress }: DeviceProps) {
  const { t } = useI18n();
  const clicks = useRef(0);
  const slot = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { root: el.parentElement, rootMargin: '0px 100px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [review]);
  const mounted = !review || selected || near;
  const page = useCardPage(flow, mounted ? card?.id ?? null : null, rev);
  const frame = useRef<DesignFrameHandle | null>(null);
  const [scrollY, setScrollY] = useState(0);
  useEffect(() => { setScrollY(0); }, [card?.id, mounted]);
  const postMode = () => frame.current?.post({ type: 'dc-proto-mode', mode: commenting ? 'comment' : 'nav' });
  useEffect(() => { postMode(); }, [commenting]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawW = drawWidth(screen, size);
  const designH = layoutAt(screen, size)?.size?.[1] ?? 844;
  const frameKind = frameOf(drawW);
  const { bezel, head } = frameChrome(frameKind);
  const fitW = Math.max(120, box.w - (narrow ? 16 : 48) - bezel * 2);
  const fitH = Math.max(160, box.h - (review ? toolsHeight + 128 : (narrow ? 84 : 96)) - sheetPeek - bezel * 2 - head);
  const drawnSize = sizeOfWidth(drawW);
  const viewH = drawnSize === 'phone' ? Math.min(designH, 844) : drawnSize === 'tablet' ? 1112 : 900;
  const scale = Math.min(1, fitW / drawW, fitH / viewH) * (review ? zoom / 100 : 1);
  const shownPage = useMemo(() => (page.data && !page.isPlaceholderData ? { ...page.data, size: [drawW, viewH] as [number, number] } : undefined), [page.data, page.isPlaceholderData, drawW, viewH]);

  const put = (x: number, y: number, region?: Box) => {
    if (!card || !shownPage || posting) return;
    const pin = pointToPin({ x, y }, drawW, card, page.data?.size ?? null, shownPage.hasUx);
    const kept = region && { w: Math.max(1, Math.round(region.w * designW / drawW)), h: Math.max(1, Math.round(region.h)) };
    // Unique across the flow's screens, so a late answer never outlines another click's part.
    const n = Date.now() * 100 + (++clicks.current % 100);
    onPlace({ n, card: card.id, size, x, y, pin, region, kept });
    if (!region) frame.current?.post({ type: 'dc-proto-part', n, x, y });
  };
  const designW = page.data?.size?.[0] ?? card?.w ?? drawW;
  const onPick = (from: Pt, to: Pt) => {
    if (!commenting) { onSelect(); return; }
    if (scale <= 0) return;
    const region = isRegion(from, to);
    const x = Math.min(from.x, region ? to.x : from.x) / scale;
    const y = Math.min(from.y, region ? to.y : from.y) / scale + scrollY;
    put(x, y, region ? { x, y, w: Math.abs(to.x - from.x) / scale, h: Math.abs(to.y - from.y) / scale } : undefined);
  };
  const scrollBy = (dy: number) => { if (scale > 0) frame.current?.post({ type: 'dc-proto-scrollby', dy: dy / scale }); };

  const pinOf = (c: BoardComment) => {
    if (c.elementId !== card?.id || commentSize(c, size) !== size || c.ox === undefined || c.oy === undefined) return null;
    if (!card || !page.data) return null;
    // Board-level notes on this screen use the card's header corner, outside the document.
    if (c.ox === card.w && c.oy === 0) return null;
    return pinToPoint({ ox: c.ox, oy: c.oy }, drawW, card, page.data.size, page.data.hasUx);
  };

  const reveal = () => {
    if (!jump || !shownPage) return;
    const p = pinOf(jump);
    if (p && (p.y < scrollY || p.y > scrollY + viewH)) {
      frame.current?.post({ type: 'dc-proto-scrollto', y: Math.max(0, p.y - viewH / 2) });
    }
  };
  // Scroll on an explicit jump or a newly loaded document, never while manually scrolling.
  useEffect(() => { reveal(); }, [jump]); // eslint-disable-line react-hooks/exhaustive-deps

  // DesignFrame keeps the newest handler in a ref: a plain function is enough.
  const onMessage = (m: ProtoMessage) => {
    if (m.type === 'dc-proto-ready') { postMode(); reveal(); return; }
    if (m.type === 'dc-proto-key') { navigate(m); return; }
    if (m.type === 'dc-proto-point') {
      if (commenting) put(m.x, m.y);
      return;
    }
    if (m.type === 'dc-proto-part') { onPart(m.n, { x: m.x, y: m.y, w: m.w, h: m.h }); return; }
    if (m.type === 'dc-proto-scroll') { setScrollY(m.y); return; }
    // A press inside the prototype never reaches this window: it closes an empty thread here.
    onPress();
    if (m.type === 'dc-proto-miss') { if (!review) frame.current?.post({ type: 'dc-proto-flash' }); return; }

    if (!navigate(m)) frame.current?.post({ type: 'dc-proto-flash' });
  };
  const drawn = (b: Box | undefined) => (b ? { x: b.x * scale, y: (b.y - scrollY) * scale, w: b.w * scale, h: b.h * scale } : null);
  const marks = !mounted ? [] : open.flatMap((c, i) => {
    const p = pinOf(c);
    if (!p) return [];
    const k = designW > 0 ? drawW / designW : 1;
    const region = typeof c.w === 'number' && typeof c.h === 'number' ? { w: c.w * k * scale, h: c.h * scale } : {};
    return [{ id: c.id, n: i + 1, x: p.x * scale, y: (p.y - scrollY) * scale, ...region, focus: focusId === c.id, pic: !!c.pictures, label: fmt(t('studio.commentN'), { n: i + 1 }) }];
  });
  const popHere = pop && (pop.markId ? marks.some((m) => m.id === pop.markId) : !!place) ? pop : null;
  const device = (
    <div className={`dsn-device dsn-device--${frameKind}`} style={{ padding: bezel }} data-testid={selected ? "dsn-device" : undefined} data-frame={frameKind}>
      {frameKind === 'window' && <div className="dsn-window-bar" style={{ width: Math.round(drawW * scale) }}><i /><i /><i /></div>}
      <div className="dsn-device-screen" style={{ width: Math.round(drawW * scale), height: Math.round(viewH * scale) }}>
        {mounted && <DesignFrame ref={frame} page={shownPage} width={drawW} fitW={drawW * scale} fitH={viewH * scale} bridge interactive={!review} title={screenTitle(screen)} onMessage={onMessage} />}
        <CommentOverlay commenting={review || commenting} busy={posting} onPick={onPick} onScrollBy={scrollBy} testId={selected ? "dsn-overlay" : "dsn-peer-overlay"}
          onMark={onMark}
          draftAt={commenting && place ? { x: place.x * scale, y: (place.y - scrollY) * scale } : null}
          draftBox={commenting ? drawn(place?.region) : null} part={commenting ? drawn(place?.part) : null} pop={popHere} marks={marks} />
      </div>
    </div>
  );
  if (!review) return device;
  return <div className="dsn-review-screen" ref={slot} data-selected={selected ? '' : undefined} data-screen={screen.key}>
    <button className="dsn-review-name" type="button" onClick={onSelect} aria-pressed={selected}>{index + 1} · {screenTitle(screen)}</button>
    {device}
  </div>;
}
