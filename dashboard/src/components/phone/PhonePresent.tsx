import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CardScreen, DesignCardProps } from '../../pages/design/DesignCard';
import { DesignMarkTag } from '../../pages/design/ScreenStage';
import { useI18n } from '../../context/I18nContext';
import { agentFileUrl, THUMB_SMALL } from '../../api/client';
import { DocumentReader } from '../appLink/DocumentReader';
import type { ChatPanelCard, ChatPanelPresentation } from '../sleepy/chat/chatPanelStore';
import { SHEET_EASE, SHEET_OUT_MS, sheetRelease } from '../sleepy/super/PhoneSheet';
import { GlassButton } from './glass/GlassButton';
import { createSlideZoom, type SlideZoom } from './slideZoom';
import { readZoomMessage, scrollMessage } from '../layout/frameZoomBridge';
import './phoneChat.css';

/**
 * The phone's full-screen viewer (plan pwa-liquid-glass D17, pwa-04 `present`): what an agent
 * presented, on a phone that has no right panel. A glass top bar (close, "n of m", share) over the
 * files, in the presentation's own layout: spotlight (one file, swipe sideways), compare (A over
 * B) or filmstrip (one file and its strip). Each file is the Mac's own reader (`DocumentReader`:
 * picture, PDF, sandboxed HTML, live board), so nothing renders twice. A picture and an HTML report
 * zoom with two fingers in the viewer itself (a PDF keeps its plugin's own zoom) (one shared piece, slideZoom.ts); the page never
 * zooms (lib/noPagePinch.ts). A report's frame sends the pinch that starts inside it (its zoom bridge).
 *
 * The gestures feel like iOS Photos (owner 2026-12-11, "kaydırma hissiyatı berbat"): the page
 * follows the finger sideways with its neighbour sliding in beside it, turns on a quarter-width
 * pull or a flick and springs back otherwise, gives a little and stops past the first and the
 * last; pulled down it follows the finger, the background fades, and it goes on the sheet's own
 * release rule (`sheetRelease`). Native listeners, transforms only: no React render per frame.
 *
 * Share sends the file's BYTES (`navigator.share({files})`) or is not drawn: never a URL, since
 * every URL here is on the Mac's address, which means nothing outside this phone.
 */

export type PresentLayout = 'spotlight' | 'compare' | 'filmstrip';
const LAYOUTS: PresentLayout[] = ['spotlight', 'compare', 'filmstrip'];

/** The layout a presentation opens in: its own; a single file is always a spotlight. */
export function presentLayoutOf(p: Pick<ChatPanelPresentation, 'layout' | 'cards'>, pair?: boolean): PresentLayout {
  if (p.cards.length < 2) return 'spotlight';
  if (pair) return 'compare';
  return p.layout ?? 'spotlight';
}

/** The files on screen: one, or two for compare (the shown one and the next; the last pairs back). */
export function shownCards(cards: ChatPanelCard[], at: number, layout: PresentLayout): ChatPanelCard[] {
  if (cards.length === 0) return [];
  const i = Math.min(Math.max(0, at), cards.length - 1);
  if (layout !== 'compare' || cards.length < 2) return [cards[i]];
  return i === cards.length - 1 ? [cards[i - 1], cards[i]] : [cards[i], cards[i + 1]];
}

/** The gap between two pages while they slide (iOS Photos keeps one). */
const PAGE_GAP_PX = 16;
/** A sideways flick this fast (px/ms) turns the page from any distance past the slop. */
const PAGE_FLICK_PX_PER_MS = 0.35;
/** A finger must travel this far before the viewer decides what the touch is (a tap stays a tap). */
const PAGE_SLOP_PX = 8;
/**
 * Where a released sideways drag goes (pure, tested): the next or previous page, or back to rest.
 * `dx` is how far the page follows the finger (left < 0), `vx` its speed at release (px/ms). Past a
 * quarter of the width (at most 90 px) or on a flick it turns; never past the first or the last.
 */
export function pagerRelease(dx: number, vx: number, width: number, hasPrev: boolean, hasNext: boolean): 'next' | 'prev' | 'back' {
  const far = Math.abs(dx) >= Math.min(90, Math.max(1, width) * 0.25);
  const flick = Math.abs(vx) >= PAGE_FLICK_PX_PER_MS && Math.abs(dx) > PAGE_SLOP_PX && Math.sign(vx) === Math.sign(dx);
  if (dx < 0 && hasNext && (far || flick)) return 'next';
  if (dx > 0 && hasPrev && (far || flick)) return 'prev';
  return 'back';
}

/** A pull past the first or the last page gives a little and stops (the iOS rubber band). */
export function pagerOffset(dx: number, hasPrev: boolean, hasNext: boolean): number {
  if ((dx > 0 && hasPrev) || (dx < 0 && hasNext)) return dx;
  return Math.sign(dx) * Math.min(64, Math.sqrt(Math.abs(dx)) * 4);
}

/** The pages drawn around the shown one: its neighbours slide in with the finger. No wrap-around. */
export function pagesAround(cards: ChatPanelCard[], at: number): Array<{ card: ChatPanelCard; place: -1 | 0 | 1 }> {
  if (cards.length === 0) return [];
  const i = Math.min(Math.max(0, at), cards.length - 1);
  const out: Array<{ card: ChatPanelCard; place: -1 | 0 | 1 }> = [];
  if (i > 0) out.push({ card: cards[i - 1], place: -1 });
  out.push({ card: cards[i], place: 0 });
  if (i < cards.length - 1) out.push({ card: cards[i + 1], place: 1 });
  return out;
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

interface ShareNav { share?: unknown; canShare?: unknown }
/** The phone can share files (Web Share Level 2). Without it the share button is not drawn. */
export function canShareFiles(nav: ShareNav | undefined): boolean {
  return !!nav && typeof nav.share === 'function' && typeof nav.canShare === 'function';
}

/** The one thing ever handed to `navigator.share`: the file itself, no url, no text. */
export function sharePayload(file: File): { files: File[] } {
  return { files: [file] };
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

async function shareCard(vault: string | null, session: string, card: ChatPanelCard): Promise<void> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (!canShareFiles(nav as ShareNav | undefined)) return;
  const res = await fetch(agentFileUrl(vault, card.path, { raw: true, session }), { credentials: 'same-origin' });
  if (!res.ok) return;
  const blob = await res.blob();
  const file = new File([blob], baseName(card.path), { type: blob.type || 'application/octet-stream' });
  const payload = sharePayload(file);
  if (!(nav as unknown as { canShare: (d: unknown) => boolean }).canShare(payload)) return;
  try { await (nav as unknown as { share: (d: unknown) => Promise<void> }).share(payload); } catch { /* he dismissed the sheet */ }
}

function thumbOf(vault: string | null, session: string, c: ChatPanelCard): ReactNode {
  // A 56 px slot asks for the small copy: the original of a real screenshot is megabytes over the phone's tunnel.
  if (c.kind === 'image') return <img src={agentFileUrl(vault, c.path, { raw: true, session, thumb: THUMB_SMALL })} alt="" decoding="async" />;
  return <span className="pg-present-glyph">{c.kind === 'pdf' ? 'PDF' : c.kind === 'video' ? '▶' : c.kind === 'board' ? '◇' : '▤'}</span>;
}

// zoomBridge: a report posts the pinch that starts inside its frame, so the viewer can zoom it.
const defaultSlide = (c: ChatPanelCard, phone?: DesignCardProps['phone']) => (
  <DocumentReader path={c.path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions zoomBridge={c.kind === 'html'} shown={c} phone={phone} />
);

/** The kinds the viewer zooms itself (owner 2026-12-16: a fix never takes a capability away). A PDF
 *  is not one: the engine's PDF plugin draws it and keeps its own scroll and zoom inside its frame,
 *  which no script reaches, so the viewer leaves the PDF's touches to it. */
export const ZOOMED_KINDS: ReadonlySet<string> = new Set(['image', 'html']);

export interface PhonePresentProps {
  p: ChatPanelPresentation;
  vault: string | null;
  session: string;
  slide: string;
  pair: boolean;
  onSlide: (path: string) => void;
  onPair: (pair: boolean) => void;
  onClose: () => void;
  /** Tests draw a stand-in for the reader (it needs the window's API and query client). */
  renderSlide?: (c: ChatPanelCard, phone?: DesignCardProps['phone']) => ReactNode;
  /** Tests say whether the phone can share files; the window's navigator otherwise. */
  shareable?: boolean;
}

export const PhonePresent = forwardRef<HTMLDivElement, PhonePresentProps>(function PhonePresent(
  { p, vault, session, slide, pair, onSlide, onPair, onClose, renderSlide = defaultSlide, shareable }, ref,
) {
  const { t } = useI18n();
  const n = p.cards.length;
  const at = Math.max(0, p.cards.findIndex((c) => c.path === slide));
  const [layout, setLayout] = useState<PresentLayout>(() => presentLayoutOf(p, pair));
  const paged = layout !== 'compare';
  const shown = useMemo(() => shownCards(p.cards, at, layout), [p.cards, at, layout]);
  const pages = useMemo(() => (paged ? pagesAround(p.cards, at) : []), [paged, p.cards, at]);
  // A picture, a PDF and a report zoom in the viewer (iOS Photos style); the page never does.
  const shownKind = p.cards[at]?.kind;
  const zoomable = paged && !!shownKind && ZOOMED_KINDS.has(shownKind);
  const shownPath = p.cards[at]?.path;
  // A design names its own screen here ("1 of 3 · Changed") and puts its Comment button in the bar.
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [screen, setScreen] = useState<{ path: string; s: CardScreen } | null>(null);
  const design = layout === 'compare' ? undefined : p.cards[at]?.design;
  const now = design && screen?.path === shownPath ? screen.s : null;
  const designPhone = useMemo(() => (design && shownPath ? { bar, onScreen: (s: CardScreen) => setScreen({ path: shownPath, s }) } : undefined), [!!design, shownPath, bar]); // eslint-disable-line react-hooks/exhaustive-deps
  const canShare = shareable ?? canShareFiles(typeof navigator !== 'undefined' ? (navigator as ShareNav) : undefined);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback((el: HTMLDivElement | null) => {
    rootRef.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  }, [ref]);

  const step = (d: -1 | 1) => { if (n >= 2) onSlide(p.cards[(at + d + n) % n].path); };
  const pick = (l: PresentLayout) => { setLayout(l); onPair(l === 'compare'); };
  // One picture on screen out of several: the bar names THAT picture ("App alanı: sonra · 2 of 4"),
  // never the first one's name over another; two side by side keep the presentation's name.
  const name = n >= 2 && shown.length === 1 ? (shown[0].title || p.title) : p.title;
  const count = t('phone.present.count').replace('{n}', String(at + 1)).replace('{m}', String(n));

  // The gesture reads the newest values without re-binding its listeners on every page.
  const live = useRef({ at, n, paged, cards: p.cards, onSlide, onClose, step, zoomable, shownKind });
  live.current = { at, n, paged, cards: p.cards, onSlide, onClose, step, zoomable, shownKind };
  /** The shown slide's own zoom (slideZoom.ts: transforms only, never through React). */
  const zoom = useRef<SlideZoom | null>(null);

  // A turned page is now the shown one: the track goes back to rest in the same frame its pages
  // move up one place, so the page under the finger never jumps.
  useLayoutEffect(() => {
    const tr = trackRef.current;
    if (!tr) return;
    tr.style.transition = 'none';
    tr.style.transform = '';
    // A new page opens fitted: the last one's zoom never carries over.
    zoom.current?.reset();
    tr.querySelectorAll<HTMLElement>(':scope > section').forEach((s) => { s.style.transition = ''; s.style.transform = ''; });
    // A page that left the screen stays drawn as a neighbour: what it was playing stops with it.
    tr.querySelectorAll<HTMLMediaElement>(':scope > [data-place] :is(video, audio)').forEach((m) => { if (!m.paused) m.pause(); });
    // The shown file's path too: a new presentation replacing the open one keeps `at` at 0.
  }, [at, layout, shownPath]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    let sx = 0; let sy = 0; let lx = 0; let ly = 0; let lt = 0; let vx = 0; let vy = 0;
    /** null: not decided yet; 'x' pages, 'y' pulls the viewer down. */
    let mode: 'x' | 'y' | null = null;
    let tracking = false;
    /** A page turn or a close is on its way: touches wait for it. */
    let busy = false;
    let timer: number | null = null;
    let scroller: HTMLElement | null = null;
    let target: EventTarget | null = null;
    const shownSlide = () => trackRef.current?.querySelector<HTMLElement>(':scope > section:not([data-place])') ?? null;
    const shownFrame = () => shownSlide()?.querySelector<HTMLIFrameElement>('iframe') ?? null;
    const z = createSlideZoom({
      stage, target: shownSlide, ease: SHEET_EASE,
      // A zoomed report at its edge: the document scrolls on (in its own px).
      onRest: (dx, dy) => {
        const s = z.view.s || 1;
        const f = shownFrame();
        if (!f || live.current.shownKind !== 'html') return;
        f.contentWindow?.postMessage(scrollMessage(-dx / s, -dy / s, f.clientWidth / 2, f.clientHeight / 2), '*');
      },
    });
    zoom.current = z;
    const pt = (t: Touch) => ({ x: t.clientX, y: t.clientY });

    // A pinch that starts inside a report's frame comes as its bridge's messages (only that frame's).
    let frameStart = { x: 0, y: 0 };
    const onFrame = (e: MessageEvent) => {
      if (!live.current.zoomable || live.current.shownKind !== 'html' || busy) return;
      const f = shownFrame();
      if (!f || e.source !== f.contentWindow) return;
      const m = readZoomMessage(e.data);
      if (!m || (m.kind !== 'gesture' && m.kind !== 'touchpinch')) return;
      // The frame's px are the slide's, shrunk by the zoom painted on it: back to screen px.
      const r = f.getBoundingClientRect();
      const k = f.offsetWidth > 0 ? r.width / f.offsetWidth : 1;
      const at = { x: r.left + m.x * k, y: r.top + m.y * k };
      if (m.phase === 'start') { tracking = false; frameStart = at; z.ratioStart(at); }
      // Both scales are the fingers' own. A touch pinch's change carries the midpoint's screen offset
      // from its start (frameZoomBridge.ts), never frame px the zoom would shrink.
      else if (m.phase === 'change') z.ratioMove(m.scale, m.kind === 'touchpinch' ? { x: frameStart.x + m.x, y: frameStart.y + m.y } : at);
      else z.end();
    };
    window.addEventListener('message', onFrame);

    const scrollerOf = (el: EventTarget | null): HTMLElement | null => {
      let node = el instanceof HTMLElement ? el : null;
      while (node && node !== stage) {
        if (node.scrollHeight > node.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
        node = node.parentElement;
      }
      return null;
    };
    /** Whether something under the finger still scrolls sideways in the swipe's direction (a PDF
     *  zoomed in its own reader): then the swipe is that scroll, and turns the page only at its edge. */
    const scrollsSideways = (el: EventTarget | null, dx: number): boolean => {
      let node = el instanceof HTMLElement ? el : null;
      while (node && node !== stage) {
        if (node.scrollWidth > node.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(node).overflowX)) {
          if (dx < 0 ? node.scrollLeft < node.scrollWidth - node.clientWidth - 1 : node.scrollLeft > 0) return true;
        }
        node = node.parentElement;
      }
      return false;
    };
    const move = (x: number, y: number, ms: number) => {
      const tr = trackRef.current;
      if (!tr) return;
      tr.style.transition = ms > 0 ? `transform ${ms}ms ${SHEET_EASE}` : 'none';
      const h = stage.clientHeight || 1;
      const shrink = y > 0 ? 1 - Math.min(0.12, (y / h) * 0.25) : 1;
      tr.style.transform = x === 0 && y === 0 ? '' : `translate3d(${x}px, ${y}px, 0) scale(${shrink})`;
    };
    const fade = (y: number, ms: number) => {
      const root = rootRef.current;
      if (!root) return;
      const h = stage.clientHeight || 1;
      root.style.setProperty('--present-fade-ms', `${ms}ms`);
      root.style.setProperty('--present-fade', String(Math.max(0, Math.min(1, 1 - Math.max(0, y) / (h * 0.6)))));
    };
    const later = (ms: number, then: () => void) => {
      busy = true;
      timer = window.setTimeout(() => { timer = null; busy = false; then(); }, ms);
    };

    const onStart = (e: TouchEvent) => {
      // A second finger on a page already moving (a pinch begun mid-drag): the page springs back first.
      if (tracking && mode !== null) { move(0, 0, 300); fade(0, 300); }
      tracking = false;
      if (busy) return;
      if (e.touches.length === 2 && live.current.zoomable) {
        z.pinchStart(pt(e.touches[0]), pt(e.touches[1]));
        return;
      }
      if (e.touches.length !== 1) return;
      // A voice message's wave in a shown document: that finger drags the audio, not the pages.
      if ((e.target as Element | null)?.closest?.('[role="slider"]')) return;
      // Zoomed in: the finger pans the slide, never the pages.
      if (z.zoomed() && live.current.zoomable) {
        z.panStart(pt(e.touches[0]));
        return;
      }
      const tch = e.touches[0];
      sx = lx = tch.clientX;
      sy = ly = tch.clientY;
      lt = e.timeStamp || performance.now();
      vx = vy = 0;
      mode = null;
      tracking = true;
      scroller = scrollerOf(e.target);
      target = e.target;
    };
    const onMove = (e: TouchEvent) => {
      if (z.active()) {
        if (e.cancelable) e.preventDefault();
        if (e.touches.length === 2) z.pinchMove(pt(e.touches[0]), pt(e.touches[1]));
        else if (e.touches.length === 1) z.panMove(pt(e.touches[0]));
        return;
      }
      if (!tracking) return;
      const tch = e.touches[0];
      if (!tch || e.touches.length !== 1) { tracking = false; move(0, 0, 300); fade(0, 300); return; }
      const dx = tch.clientX - sx;
      const dy = tch.clientY - sy;
      if (mode === null) {
        if (Math.abs(dx) < PAGE_SLOP_PX && Math.abs(dy) < PAGE_SLOP_PX) return;
        const sideways = Math.abs(dx) > Math.abs(dy);
        // A design screen scrolls inside its frame, which no scroller here shows, and a long press on it draws a region.
        const on = target instanceof Element ? target : null;
        if (on?.closest('[data-own-drag]') || (!sideways && on?.closest('[data-scrolled]'))) { tracking = false; return; }
        if (sideways && live.current.n >= 2 && !scrollsSideways(target, dx)) mode = 'x';
        else if (!sideways && dy > 0 && (!scroller || scroller.scrollTop <= 0)) mode = 'y';
        else { tracking = false; return; }
      }
      if (e.cancelable) e.preventDefault();
      const now = e.timeStamp || performance.now();
      const dt = Math.max(1, now - lt);
      vx = 0.7 * ((tch.clientX - lx) / dt) + 0.3 * vx;
      vy = 0.7 * ((tch.clientY - ly) / dt) + 0.3 * vy;
      lx = tch.clientX; ly = tch.clientY; lt = now;
      const { at: i, n: m, paged: pg } = live.current;
      if (mode === 'x') {
        const x = dx - Math.sign(dx) * PAGE_SLOP_PX;
        move(pg ? pagerOffset(x, i > 0, i < m - 1) : pagerOffset(x, false, false), 0, 0);
      } else {
        const y = dy - PAGE_SLOP_PX;
        move(0, y >= 0 ? y : -Math.min(24, Math.sqrt(-y) * 2), 0);
        fade(y, 0);
      }
    };
    const onEnd = (e: TouchEvent) => {
      if (z.active()) {
        // One finger lifted from a pinch: the other pans on from here.
        if (e.touches.length === 1 && z.zoomed()) { z.panStart(pt(e.touches[0])); return; }
        if (e.touches.length === 0) z.end();
        return;
      }
      if (!tracking) return;
      tracking = false;
      const { at: i, n: m, paged: pg, cards, onSlide: go, onClose: close, step: turn } = live.current;
      const calm = reducedMotion();
      if (mode === 'x') {
        const dx = lx - sx - Math.sign(lx - sx) * PAGE_SLOP_PX;
        const w = stage.clientWidth || 1;
        if (!pg) {
          // Compare: the pair gives a little under the finger and steps on release.
          move(0, 0, 300);
          const what = pagerRelease(dx, vx, w, true, true);
          if (what !== 'back') turn(what === 'next' ? 1 : -1);
          return;
        }
        const what = pagerRelease(dx, vx, w, i > 0, i < m - 1);
        if (what === 'back') { move(0, 0, 300); return; }
        const to = what === 'next' ? -(w + PAGE_GAP_PX) : w + PAGE_GAP_PX;
        const target = cards[what === 'next' ? i + 1 : i - 1];
        if (calm) { go(target.path); return; }
        // A flick keeps its speed: the faster the finger, the shorter the slide.
        const rest = Math.abs(to - dx);
        const ms = Math.round(Math.max(180, Math.min(340, Math.abs(vx) > 0.05 ? rest / (Math.abs(vx) * 1.6) : 340)));
        move(to, 0, ms);
        later(ms, () => go(target.path));
        return;
      }
      if (mode === 'y') {
        const dy = ly - sy - PAGE_SLOP_PX;
        const h = stage.clientHeight || 1;
        if (sheetRelease(dy, vy, h) === 'close') {
          if (calm) { close(); return; }
          const rest = Math.max(0, h - Math.max(0, dy));
          const ms = Math.round(Math.max(140, Math.min(SHEET_OUT_MS, vy > 0 ? rest / (vy * 1.4) : SHEET_OUT_MS)));
          move(0, h, ms);
          fade(h, ms);
          later(ms, close);
        } else {
          move(0, 0, 300);
          fade(0, 300);
        }
      }
    };
    stage.addEventListener('touchstart', onStart, { passive: true });
    stage.addEventListener('touchmove', onMove, { passive: false });
    stage.addEventListener('touchend', onEnd, { passive: true });
    stage.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('message', onFrame);
      zoom.current = null;
      stage.removeEventListener('touchstart', onStart);
      stage.removeEventListener('touchmove', onMove);
      stage.removeEventListener('touchend', onEnd);
      stage.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  return (
    <div ref={setRoot} className="chat-panel-sheet pg-present" data-testid="phone-present" data-layout={layout}
      role="dialog" aria-modal="true" aria-label={p.title}>
      <div className="pg-present-bar">
        <GlassButton icon="close" label={t('phone.present.close')} onClick={onClose} testId="present-close" />
        <span className="pg-present-title">
          <span className="pg-present-name" title={now?.title ?? name} data-testid="phone-present-name">{now?.title ?? name}</span>
          {now && (
            <span className="pg-present-count pg-present-screen" data-testid="phone-present-screen">
              {t('phone.present.count').replace('{n}', String(now.at + 1)).replace('{m}', String(now.n))}
              {now.mark && <DesignMarkTag mark={now.mark} />}
            </span>
          )}
          {!now && n >= 2 && <span className="pg-present-count" data-testid="phone-present-count">{count}</span>}
        </span>
        {design
          ? <span ref={setBar} className="pg-present-comment" />
          : canShare
          ? <GlassButton icon="share" label={t('phone.present.share')} testId="phone-present-share"
              onClick={() => { const c = p.cards[at]; if (c) void shareCard(vault, session, c); }} />
          : <span className="pg-present-bar-gap" aria-hidden="true" />}
      </div>
      <div ref={stageRef} className="pg-present-stage" data-count={shown.length}
        data-pinch-owner={zoomable ? 'true' : undefined} data-kind={shownKind}>
        <div ref={trackRef} className="pg-present-track" data-paged={paged ? 'true' : undefined}>
          {paged
            ? pages.map(({ card: c, place }) => (place === 0
              ? (
                <section key={c.path} className="pg-present-slide chat-panel-slide" data-testid="chat-panel-slide" data-path={c.path} aria-label={c.title}>
                  {renderSlide(c, c.path === shownPath ? designPhone : undefined)}
                </section>
              ) : (
                // A neighbour waits beside the page, drawn (so it is there when the finger brings it), never focusable.
                <section key={c.path} className="pg-present-slide chat-panel-slide" data-place={place} data-testid="phone-present-neighbour"
                  data-path={c.path} aria-hidden="true" inert>
                  {renderSlide(c)}
                </section>
              )))
            : shown.map((c) => (
              <section key={c.path} className="pg-present-slide chat-panel-slide" data-testid="chat-panel-slide" data-path={c.path} aria-label={c.title}>
                {renderSlide(c)}
              </section>
            ))}
        </div>
      </div>
      {n >= 2 && layout === 'filmstrip' && (
        <div className="pg-present-strip" data-testid="phone-present-strip">
          {p.cards.map((c, i) => (
            <button key={c.path} type="button" className="pg-present-thumb" aria-label={c.title}
              aria-current={i === at ? 'true' : undefined} onClick={() => onSlide(c.path)}>
              {thumbOf(vault, session, c)}
            </button>
          ))}
        </div>
      )}
      {n >= 2 && (
        <div className="pg-present-modes" role="group" aria-label={p.title}>
          {LAYOUTS.map((l) => (
            <button key={l} type="button" className="pg-present-mode" aria-pressed={l === layout}
              data-testid={`phone-present-${l}`} onClick={() => pick(l)}>
              {t(`phone.present.${l}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
