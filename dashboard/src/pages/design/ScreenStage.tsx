/**
 * Screen review and Present share the same device, pins and coordinate transforms.
 * Review keeps one unsent comment per flow and a single flow-wide list. Present follows links
 * and shows only the current screen's threads.
 *
 * With `only` (DesignCard.tsx) it is the card an agent showed: exactly those screens, what is new or
 * changed marked, and a changed one with its earlier look beside it or behind a switch.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { useCardPage, useSeen } from './useDesign';
import { changedParts } from './changedParts';
import type { DesignShown } from '../../lib/designShown';
import { GlassButton } from '../../components/phone/glass/GlassButton';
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
  /** A design card: these screens only. Absent: the whole flow (Studio). */
  only?: readonly DesignShown[];
  /** The card's way to the same screen in Studio (absent where there is none: its own window). */
  onStudio?: () => void;
  /** The phone's full-screen viewer names the screen itself: dots and a Comment button, no more. */
  phone?: boolean;
}

/** Below this scale an earlier look beside a screen is too small to compare: a switch instead. */
const BESIDE_MIN_SCALE = 0.45;
const BESIDE_GAP = 24;
/** What stands around a card's screen: paddings, the steps and the captions or the switch; then its name row. */
const CARD_ROWS = 128;
const CARD_NAME_ROW = 32;

/**
 * Where a new comment goes: a spot on one screen's card (design px at the drawn width, scroll
 * included), with the place it is stored at; `region` a drag's box, `part` the outline of the part
 * the click was on (`n` matches the frame's answer to the click). `whole`: the screen being looked at.
 */
type Place = { whole: true } | {
  whole?: false; n: number; card: string; size: DeviceSize; x: number; y: number; pin: { ox: number; oy: number };
  region?: Box; /** The region as it is stored, in the card's own width. */ kept?: { w: number; h: number }; part?: Box;
};

export function ScreenStage({ state, flow, screenKey, mode, commenting, setCommenting, theme, setTheme, go, barSlot, narrow, only, onStudio, phone = false }: StageProps) {
  const { isActive, vault } = useVault();
  const { t } = useI18n();
  const found = screenOf(state, flow, screenKey);
  const screen = found?.screen ?? null;

  const order = useMemo(() => {
    const all = playOrder(found?.flow);
    return only ? only.flatMap((o) => all.find((s) => s.key === o.key) ?? []) : all;
  }, [found?.flow, only]);
  const shownOf = (key: string) => only?.find((o) => o.key === key);
  const targets = useMemo(() => reviewTargets(order), [order]);
  const review = mode === 'page';
  const at = order.findIndex(s => s.key === screenKey);
  // On a card a size is chosen for one screen: the next opens at the layout that changed in it.
  const [picked, setPicked] = useState<{ key: string; size: DeviceSize } | null>(null);
  const pickedFor = (key: string) => (picked && (!only || picked.key === key) ? picked.size : null);
  const set = only ? JSON.stringify(only) : '';
  useEffect(() => { if (set) setPicked(null); }, [set]);
  const own = sizeOfWidth(screen?.size?.[0]);
  const drawnAt = DEVICE_SIZES.filter(s => screen && layoutAt(screen, s));
  // A card opens at the layout that changed, Studio at the screen's own.
  const base = (screen && shownOf(screen.key)?.size) || own;
  const chosen = pickedFor(screenKey);
  const size = chosen && drawnAt.includes(chosen) ? chosen : drawnAt.includes(base) ? base : own;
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
  const root = useRef<HTMLDivElement>(null);
  /** The pointer is over the card: its keys are its own only then, or while it holds the focus. */
  const over = useRef(false);
  const [toolsRef, tools] = useBox<HTMLDivElement>();
  const [zoom, setZoom] = useState(100);
  const chrome = useViewerChrome(isActive && !only, typingIn);
  useSeen(flow, screen ? screenKey : null, size, only ? JSON.stringify(shownOf(screenKey) ?? null) : '', isActive && box.w > 0 && box.h > 0);
  const full = (narrow && !review) || chrome.full;
  const sheetPeek = narrow && ((review && !phone) || commenting) ? 60 : 0;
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
    setPicked({ key: to.screen.key, size: commentSize(c, to.size) });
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

  /** False: the key had nothing to do here (Esc on a card with nothing open belongs to its host). */
  function onKey(k: 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'c' | 'r'): boolean {
    if (k === 'ArrowLeft') step(-1);
    else if (k === 'ArrowRight') step(1);
    else if (k === 'c') toggleComment();
    else if (k === 'r' && mode === 'proto') restart();
    else if (k === 'Escape') {
      // An empty composer or thread closes first. A written one never blocks leaving: Esc steps on (it is kept).
      if (spot.dismiss()) return true;
      if (review && panelOpen) togglePanel();
      else if (commenting) setCommenting(false);
      else if (only) return false;
      else if (mode === 'proto') go({ kind: 'screen', flow, key: screenKey });
      else {
        const design = designOfFlow(state, flow);
        go(design && design.sections.length > 1 ? { kind: 'design', id: design.id } : OVERVIEW);
      }
    }
    return true;
  }
  useEffect(() => {
    if (!isActive) return;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (only && !over.current && !root.current?.contains(document.activeElement)) return;
      const k = e.key === 'C' ? 'c' : e.key === 'R' ? 'r' : e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape' || k === 'c' || k === 'r') {
        if (!only) { e.preventDefault(); onKey(k); return; }
        // Before the host's own arrows and Esc (a presentation's, the full screen's).
        if (onKey(k)) { e.preventDefault(); e.stopImmediatePropagation(); }
      }
    };
    window.addEventListener('keydown', on, !!only);
    return () => window.removeEventListener('keydown', on, !!only);
  });

  // The bar: the screen page's actions, or the prototype's (size, Comment, theme). Full screen draws it on the stage.
  const sizeSeg = (<>
    <div className="dsn-seg" role="tablist" aria-label={t('studio.size')}>
      {DEVICE_SIZES.map((s) => (
        <button key={s} type="button" role="tab" aria-selected={size === s} className="dsn-seg-btn" disabled={!drawnAt.includes(s)} title={drawnAt.includes(s) ? undefined : fmt(t('studio.sizeMissing'), { size: t(`studio.size.${s}`).toLocaleLowerCase() })} onClick={() => setPicked(s === base ? null : { key: screenKey, size: s })} data-testid={`dsn-size-${s}`}>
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
  const openCanvas = <button type="button" className="dsn-btn" onClick={() => { if (card) requestElementFocus(vault, flow, [card.id]); go({ kind: 'canvas', flow }); }} data-testid="dsn-open-canvas">{t('studio.openCanvas')}</button>;
  // The phone's bar has its own round buttons.
  const phoneComment = (
    <GlassButton label={t('studio.comment')} pressed={commenting} onClick={toggleComment} testId="dsn-comment" className="dsn-phone-comment">
      <CommentGlyph />{open.length > 0 && <span className="dsn-btn-n">{open.length}</span>}
    </GlassButton>
  );
  const cardBar = phone ? phoneComment : (<>
    {commentBtn}{moon}
    {!narrow && <ViewerChromeButtons c={{ ...chrome, side: panelOpen, toggleSide: togglePanel }} narrow={false} t={t} noFull />}
    <span className="dsn-bar-end">
      {openCanvas}
      {onStudio && <button type="button" className="dsn-btn" onClick={onStudio} data-testid="dsn-open-studio">{t('studio.openStudio')}</button>}
    </span>
  </>);
  const bar = only ? cardBar : mode === 'proto' ? <>{sizeSeg}{commentBtn}<span className="dsn-bar-end">{moon}</span>{!narrow && <ViewerChromeButtons c={chrome} narrow t={t} />}</> : (<>
    {commentBtn}
    {openCanvas}
    <button type="button" className="dsn-btn dsn-btn--primary" onClick={() => go({ kind: 'proto', flow, key: screenKey })} data-testid="dsn-present">▷ {t('studio.present')}</button>
    <ViewerChromeButtons c={{ ...chrome, side: panelOpen, toggleSide: togglePanel }} narrow={narrow} t={t} />
  </>);

  if (!found || !screen) return <div className="dsn-empty-note">{t('studio.screenGone')}</div>;
  const showPanel = phone ? commenting || panelOpen : review ? narrow || panelOpen : commenting;

  const whole = !!spot.place?.whole;
  const wholeScreen = card && (whole
    ? <div className="dsn-review-draft"><b>{screenTitle(screen)}</b>{spot.composer}</div>
    : <div className="dsn-review-draft"><button type="button" className="dsn-btn dsn-btn--block" onClick={() => spot.pick({ whole: true })} data-testid="dsn-comment-whole">{t('studio.wholeScreen')}</button></div>);
  const device = (item: StateScreen, index: number) => {
    const selected = item.key === screenKey;
    const shown = shownOf(item.key);
    const want = pickedFor(item.key) ?? shown?.size;
    const layout = (want && layoutAt(item, want)) || item;
    const current = cardFor(layout, theme);
    const applied = want && layout !== item ? want : sizeOfWidth(item.size?.[0]);
    return <ScreenDevice key={item.key} flow={flow} rev={state.rev} screen={item} card={current} size={applied} zoom={zoom} toolsHeight={tools.h}
      index={index} review={review} selected={selected} box={box} shown={shown} carded={!!only} phone={phone} narrow={narrow} sheetPeek={sheetPeek}
      commenting={commenting} focusId={focusId} jump={selected && jump?.elementId === current?.id ? jump : null} open={spot.pins} navigate={navigate} onSelect={() => { spot.dismiss(); select(item.key); }}
      place={current && spot.place && !spot.place.whole && spot.place.card === current.id ? spot.place : null} pop={spot.pop} posting={spot.posting}
      onMark={id => { select(item.key); setFocusId(id); spot.openThread(id); }}
      onPress={spot.dismiss}
      onPlace={p => { select(item.key); spot.pick(p); }}
      onPart={(n, part) => spot.refine(p => (!p.whole && p.n === n ? { ...p, part } : p))} />;
  };
  const stage = (
    <div className="dsn-stage" data-commenting={commenting ? '' : undefined} data-mode={mode} data-narrow={narrow ? '' : undefined} data-full={full ? '' : undefined} data-only={only ? '' : undefined} data-phone={phone ? '' : undefined} data-testid={full ? 'dsn-proto-full' : undefined}
      ref={root} onPointerEnter={() => { over.current = true; }} onPointerLeave={() => { over.current = false; }}>
      {!full && barSlot && createPortal(bar, barSlot)}
      <div className="dsn-stage-main" ref={stageRef} style={sheetPeek ? { paddingBottom: sheetPeek + 8 } : undefined}>
        {review && !only && <div className="dsn-stage-top" ref={toolsRef}>
          <FlowOverview state={state} flow={flow} go={go} />
          <div className="dsn-review-sizes">{sizeSeg}{moon}</div>
        </div>}
        {/* The phone's bar holds only Comment: light and dark sit here, as in Studio. */}
        {only && (phone || drawnAt.length > 1) && <div className="dsn-stage-top" ref={toolsRef}><div className="dsn-review-sizes">{drawnAt.length > 1 && sizeSeg}{phone && moon}</div></div>}
        {!review && <p className="dsn-hint">{commenting ? t('studio.hintComment') : t('studio.hintTap')}</p>}
        {review ? <div className="dsn-review" ref={rail} onScroll={onPan} data-testid="dsn-review">{order.map(device)}</div> : device(screen, at)}
        {phone && order.length > 1 && (
          <div className="dsn-dots" role="group" aria-label={`${at + 1} / ${order.length}`} data-testid="dsn-dots">
            {order.map((s, i) => <button key={s.key} type="button" aria-label={`${i + 1} · ${screenTitle(s)}`} aria-current={i === at ? 'true' : undefined} onClick={() => select(s.key)} />)}
          </div>
        )}
        {!phone && (review || narrow || chrome.bar) && (
          <div className="dsn-steps">
            <div className="dsn-step-pill">
              <button type="button" onClick={() => step(-1)} disabled={at <= 0} aria-label={t('studio.prev')}>‹</button>
              <span><b>{at + 1}</b> / {order.length}</span>
              <span className="dsn-step-name">{screenTitle(screen)}</span>
              <button type="button" onClick={() => step(1)} disabled={at >= order.length - 1} aria-label={t('studio.next')}>›</button>
            </div>
            {review && !only && <select className="dsn-picker dsn-review-zoom" aria-label={t('std.zoom')} data-testid="dsn-review-zoom"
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
  /** On a design card: what is new in this screen. */
  shown?: DesignShown; carded: boolean; phone: boolean;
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

/** The one word that says what is new in a screen, on every surface that names one. */
export function DesignMarkTag({ mark }: { mark: 'new' | 'changed' }) {
  const { t } = useI18n();
  return <span className="dsn-mark" data-mark={mark} data-testid="dsn-mark">{t(mark === 'new' ? 'studio.markNew' : 'studio.markChanged')}</span>;
}

/** Only visible neighbours need a live document. The fixed-size shells keep the
 * scroll track stable even on a flow with hundreds of screens. */
function ScreenDevice({ flow, rev, screen, card, size, index, zoom, toolsHeight, selected, review, commenting, narrow, box, sheetPeek, focusId, shown, carded, phone, jump, open, place, pop, posting, onSelect, onMark, navigate, onPlace, onPart, onPress }: DeviceProps) {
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
  // The earlier look belongs to the layout that changed; at another size there is none to compare.
  const from = shown?.mark === 'changed' && shown.from !== null && size === (shown.size ?? sizeOfWidth(screen.size?.[0])) ? shown.from : null;
  const before = useCardPage(flow, mounted && from !== null ? card?.id ?? null : null, rev, from ?? undefined);
  const earlier = from !== null && before.data && !before.isPlaceholderData ? before.data : undefined;
  const beforeFrame = useRef<DesignFrameHandle | null>(null);
  const [showBefore, setShowBefore] = useState(false);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const frame = useRef<DesignFrameHandle | null>(null);
  const [scrollY, setScrollY] = useState(0);
  /** How far the earlier look is scrolled: it can go further than today's. */
  const [beforeY, setBeforeY] = useState(0);
  useEffect(() => { setScrollY(0); setBeforeY(0); setBoxes([]); revealed.current = false; }, [card?.id, mounted, from, rev]);
  // Not on a redraw: a write elsewhere never takes him off the look he is comparing.
  useEffect(() => { setShowBefore(false); }, [card?.id, from]);
  const postMode = () => frame.current?.post({ type: 'dc-proto-mode', mode: commenting ? 'comment' : 'nav' });
  useEffect(() => { postMode(); }, [commenting]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawW = drawWidth(screen, size);
  const designH = layoutAt(screen, size)?.size?.[1] ?? 844;
  const frameKind = frameOf(drawW);
  const { bezel, head } = frameChrome(frameKind);
  const fitW = Math.max(120, box.w - (narrow ? 16 : 48) - bezel * 2);
  const fitH = Math.max(160, box.h - (carded ? toolsHeight + CARD_ROWS + (phone ? 0 : CARD_NAME_ROW) : review ? toolsHeight + 128 : (narrow ? 84 : 96)) - sheetPeek - bezel * 2 - head);
  const drawnSize = sizeOfWidth(drawW);
  const viewH = drawnSize === 'phone' ? Math.min(designH, 844) : drawnSize === 'tablet' ? 1112 : 900;
  const besideScale = Math.min(1, (box.w - 48 - BESIDE_GAP - bezel * 4) / 2 / drawW, fitH / viewH);
  const beside = from !== null && !narrow && besideScale >= BESIDE_MIN_SCALE;
  const scale = beside ? besideScale : Math.min(1, fitW / drawW, fitH / viewH) * (review ? zoom / 100 : 1);
  const shownPage = useMemo(() => (page.data && !page.isPlaceholderData ? { ...page.data, size: [drawW, viewH] as [number, number] } : undefined), [page.data, page.isPlaceholderData, drawW, viewH]);

  const earlierPage = useMemo(() => (earlier ? { ...earlier, size: [drawW, viewH] as [number, number] } : undefined), [earlier, drawW, viewH]);
  const paths = useMemo(() => (earlier && shownPage ? changedParts(earlier, shownPage) : []), [earlier, shownPage]);
  /** The first changed place is brought into view once per drawing, never while he scrolls. */
  const revealed = useRef(false);
  const askBoxes = () => { if (paths.length) frame.current?.post({ type: 'dc-proto-boxes', paths }); else setBoxes([]); };
  useEffect(() => { askBoxes(); }, [paths, scale]); // eslint-disable-line react-hooks/exhaustive-deps
  // Both looks scroll together: the one under the hand leads, so the longer of the two is seen to its end.
  const lead = useRef<'before' | 'after'>('after');
  useEffect(() => { if (lead.current === 'after') beforeFrame.current?.post({ type: 'dc-proto-scrollto', y: scrollY }); }, [scrollY, showBefore]);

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
  const scrollLook = (which: 'before' | 'after', dy: number) => {
    if (scale <= 0) return;
    lead.current = which;
    (which === 'before' ? beforeFrame : frame).current?.post({ type: 'dc-proto-scrollby', dy: dy / scale });
  };
  const scrollBy = (dy: number) => scrollLook('after', dy);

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
    if (m.type === 'dc-proto-ready') { postMode(); reveal(); askBoxes(); return; }
    if (m.type === 'dc-proto-boxes') {
      setBoxes(m.boxes);
      const top = Math.min(...m.boxes.map((b) => b.y));
      if (!revealed.current && !jump && m.boxes.length && top > viewH * 0.75) frame.current?.post({ type: 'dc-proto-scrollto', y: Math.max(0, top - viewH / 3) });
      revealed.current = true;
      return;
    }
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
  const shell = (screenBody: ReactNode, attrs: Record<string, string | undefined>) => (
    <div className={`dsn-device dsn-device--${frameKind}`} style={{ padding: bezel }} data-frame={frameKind} {...attrs}>
      {frameKind === 'window' && <div className="dsn-window-bar" style={{ width: Math.round(drawW * scale) }}><i /><i /><i /></div>}
      <div className="dsn-device-screen" style={{ width: Math.round(drawW * scale), height: Math.round(viewH * scale) }}>{screenBody}</div>
    </div>
  );
  const earlierFrame = (
    <>
      <DesignFrame ref={beforeFrame} page={earlierPage} width={drawW} fitW={drawW * scale} fitH={viewH * scale} bridge title={`${screenTitle(screen)} · ${t('studio.before')}`}
        onMessage={(m) => {
          if (m.type === 'dc-proto-ready') { setBeforeY(0); beforeFrame.current?.post({ type: 'dc-proto-scrollto', y: scrollY }); return; }
          if (m.type !== 'dc-proto-scroll') return;
          setBeforeY(m.y);
          if (lead.current === 'before') frame.current?.post({ type: 'dc-proto-scrollto', y: m.y });
        }} />
      {/* A comment is written on today's look: a press here in comment mode goes to it. */}
      <CommentOverlay commenting onPick={() => { onSelect(); if (commenting) setShowBefore(false); }} scroll={{ at: beforeY, by: (dy) => scrollLook('before', dy) }} testId="dsn-earlier-overlay" marks={[]} onMark={() => undefined} />
    </>
  );
  const device = shell(<>
        {mounted && <DesignFrame ref={frame} page={shownPage} width={drawW} fitW={drawW * scale} fitH={viewH * scale} bridge interactive={!review} title={screenTitle(screen)} onMessage={onMessage} />}
        <CommentOverlay commenting={review || commenting} busy={posting} onPick={onPick} scroll={{ at: scrollY, by: scrollBy }} testId={selected ? "dsn-overlay" : "dsn-peer-overlay"}
          onMark={onMark}
          draftAt={commenting && place ? { x: place.x * scale, y: (place.y - scrollY) * scale } : null}
          draftBox={commenting ? drawn(place?.region) : null} part={commenting ? drawn(place?.part) : null} pop={popHere} marks={marks} />
        {boxes.map((b, i) => { const r = drawn(b)!; return <div key={i} className="dsn-changed-part" style={{ left: r.x - 4, top: r.y - 4, width: r.w + 8, height: r.h + 8 }} data-testid="dsn-changed-part" aria-hidden />; })}
        {showBefore && !beside && earlierPage && <div className="dsn-earlier" data-testid="dsn-earlier">{earlierFrame}</div>}
  </>, { 'data-testid': selected ? 'dsn-device' : undefined });
  if (!review) return device;
  return <div className="dsn-review-screen" ref={slot} data-selected={selected ? '' : undefined} data-screen={screen.key}>
    {!phone && <div className="dsn-review-head">
      <button className="dsn-review-name" type="button" onClick={onSelect} aria-pressed={selected}>{index + 1} · {screenTitle(screen)}</button>
      {shown?.mark && <DesignMarkTag mark={shown.mark} />}
    </div>}
    {beside ? (
      <div className="dsn-beside" data-testid="dsn-beside">
        <figure><figcaption>{t('studio.before')}</figcaption>
          {shell(earlierFrame, { 'data-earlier': '' })}
        </figure>
        <figure data-after><figcaption>{t('studio.after')}</figcaption>{device}</figure>
      </div>
    ) : device}
    {from !== null && !beside && (
      <div className="dsn-seg dsn-before-after" role="tablist" aria-label={t('studio.beforeAfter')}>
        <button type="button" role="tab" className="dsn-seg-btn" aria-selected={showBefore} disabled={!earlierPage} onClick={() => { onSelect(); setShowBefore(true); }} data-testid="dsn-show-before">{t('studio.before')}</button>
        <button type="button" role="tab" className="dsn-seg-btn" aria-selected={!showBefore} onClick={() => { onSelect(); setShowBefore(false); }} data-testid="dsn-show-after">{t('studio.after')}</button>
      </div>
    )}
  </div>;
}
