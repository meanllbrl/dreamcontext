import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { readZoomMessage, scrollMessage } from '../../layout/frameZoomBridge';
import { gestureScale, usePanZoom, type Size } from '../../layout/usePanZoom';
import { useWebFrameControl, type WebFrameControl } from '../../../lib/webFrameControl';
import type { WebDevice } from '../../../lib/webDevice';
import { DeviceSwitch } from '../../layout/DeviceSwitch';

const MIN_SCALE = 1;
const MAX_SCALE = 5;
/** One press of ＋ / −. */
const STEP = 1.25;
const FIT = { scale: 1, x: 0, y: 0 };

/**
 * A card's view, zoomable IN PLACE (owner 2026-10-22: "in a presentation, with the pointer over
 * the photo, I should be able to zoom; right now I can't"). Side by side, presented, or on a
 * narrow sheet: a pinch (the trackpad's WebKit gesture, two pointers) or ctrl/cmd + wheel zooms
 * around the pointer, a drag pans once zoomed, a double click fits again. At the fitted scale a
 * plain wheel and every click stay the content's own (a page scrolls, a link opens).
 *
 * A project web page (the card's DocumentReader with its zoom bridge) posts its wheel, pinch and
 * double click from inside its frame; only messages from a frame INSIDE this pane are read. A
 * page from a server (`live`: a dev server, a site) cannot carry the bridge, so it gets the bar
 * (−, %, ＋, Fit) and "Pan & zoom", a shield over the page that takes the pinch and the drag while
 * it is on (the page takes no clicks meanwhile).
 *
 * The stage is a pinch OWNER (`data-pinch-owner`): a whiteboard mounted elsewhere on the stage
 * lets the gesture through to it instead of zooming its own board.
 *
 * A live page with a `control` (owner 2026-10-22) also gets Reload and, once the page is served by
 * its session proxy, Clear cache (asked first in the bar itself: a browser confirm() does nothing
 * in the desktop app). On such a page the button is "Pick element" and PICKS instead of
 * shielding: hover outlines an element, a click adds it to the Super Agent's message, Esc leaves;
 * the page's bridge posts its pinch, so zooming still works. Picking needs that bridge INSIDE the
 * page, and only a page the app serves itself (a dev server through its session proxy) has one: a
 * site on the web is another origin, which the browser keeps out of the app's reach (owner
 * 2026-10-27, "Inspect does not work, is it because it isn't localhost?" — yes). There the button
 * is the shield, named for what it does, and turning it on says why picking is not offered.
 *
 * A live page's bar is a STRIP under the page, never over it (owner 2026-10-31: on a phone width
 * it covered the page's bottom menu and nothing there could be tapped): the stage, and with it
 * the page and its device fit, is shorter by the strip. The transient bar of a zoomed picture or
 * project page floats, as it covers nothing that cannot be panned away.
 *
 * `onDevice` (a live page's card): phone / tablet / desktop widths in the bar (lib/webDevice.ts).
 * `interactive` false (the card floating, or parked off the stage to keep its page alive): no
 * bar, no gestures, the view fitted.
 */
export function ZoomPane({ children, live = false, interactive = true, control, device = null, onDevice }: {
  children: ReactNode; live?: boolean; interactive?: boolean; control?: WebFrameControl;
  device?: WebDevice | null; onDevice?: (d: WebDevice | null) => void;
}) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stage, setStage] = useState<Size | null>(null);
  const [inspect, setInspect] = useState(false);
  const [askClear, setAskClear] = useState(false);
  // Focus follows the Clear question (its buttons replace the one that asked): Cancel when it
  // opens, back to "Clear cache" when it is cancelled, to Reload once cleared.
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);
  const reloadBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const focusAfterAsk = useRef<'clear' | 'reload' | null>(null);
  useEffect(() => {
    if (askClear) { cancelBtnRef.current?.focus(); return; }
    const to = focusAfterAsk.current;
    focusAfterAsk.current = null;
    if (to === 'clear') clearBtnRef.current?.focus();
    else if (to === 'reload') reloadBtnRef.current?.focus();
  }, [askClear]);
  useWebFrameControl(control);
  // Inspect picks in a page that carries the bridge; anywhere else it is the zoom shield.
  const picker = !!control && control.bridged;

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The content is the pane itself, scaled: at the fitted scale it is exactly the card's view.
  const content = useMemo(() => stage, [stage]);
  // Zoomed, the wheel pans the view; the pan its edges refuse scrolls the project page under the
  // pointer (owner 2026-11-26: "zoomed in, it no longer scrolls"): the page, not just the part of
  // it the frame showed at fit, stays reachable, as in a browser's pinch zoom. Only a frame with
  // the bridge acts on it; a live page from a server has none, so zoomed it still only pans.
  const onPanRest = useCallback((rest: { dx: number; dy: number }, at: { x: number; y: number }) => {
    if (live) return;
    const frame = frameAt(stageRef.current, at.x, at.y);
    if (!frame?.contentWindow) return;
    const r = frame.getBoundingClientRect();
    const k = frame.offsetWidth > 0 ? r.width / frame.offsetWidth : 1;
    if (!(k > 0)) return;
    // The view moved by +d to show what is above; the page scrolls the other way, in its own px.
    frame.contentWindow.postMessage(scrollMessage(-rest.dx / k, -rest.dy / k, (at.x - r.left) / k, (at.y - r.top) / k), '*');
  }, [live]);
  const pz = usePanZoom({ stageRef, content, stage, minScale: MIN_SCALE, maxScale: MAX_SCALE, wheel: 'pinch', fit: FIT, onPanRest });
  const { view, setView, zoomAround, applyWheel } = pz;
  const zoomed = view.scale > MIN_SCALE + 1e-3;
  const fit = useCallback(() => setView(FIT), [setView]);

  // Off the owner's hands (floating, parked): fitted, Inspect and the Clear question gone.
  useEffect(() => {
    if (interactive) return;
    fit();
    setInspect(false);
    setAskClear(false);
  }, [interactive, fit]);
  // The page follows Inspect (and is told again after it reloads or navigates: a new document).
  useEffect(() => {
    if (!control) return undefined;
    control.setInspect(inspect && picker);
    return control.subscribe({
      change: () => { if (inspect && control.bridged) control.setInspect(true); },
      inspectOff: () => setInspect(false),
    });
  }, [control, inspect, picker]);
  useEffect(() => () => control?.setInspect(false), [control]);
  // Esc in the window (focus outside the page) leaves Inspect and the Clear question too.
  useEffect(() => {
    if (!inspect && !askClear) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (askClear) focusAfterAsk.current = 'clear';
      setInspect(false);
      setAskClear(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspect, askClear]);

  // A project page's bridge: its pinch and ctrl/cmd + wheel zoom, its double click fits. Its
  // plain wheel scrolls the page itself (never read here). Only frames inside this pane count.
  const gestureStart = useRef(1);
  const viewRef = useRef(view);
  viewRef.current = view;
  const zoomKey = useCallback((key: 'in' | 'out' | 'fit') => {
    if (key === 'fit') fit();
    else zoomAround((s) => (key === 'in' ? s * STEP : s / STEP));
  }, [fit, zoomAround]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!interactive) return;
      const root = stageRef.current;
      if (!root || !event.source) return;
      const frame = [...root.querySelectorAll('iframe')].find((f) => f.contentWindow === event.source);
      if (!frame) return;
      const m = readZoomMessage(event.data);
      if (!m || m.kind === 'escape') return;
      if (m.kind === 'key') { zoomKey(m.key); return; }
      // The frame's own coordinates, on the screen (its box is already scaled).
      const r = frame.getBoundingClientRect();
      const k = frame.offsetWidth > 0 ? r.width / frame.offsetWidth : 1;
      const cx = r.left + m.x * k;
      const cy = r.top + m.y * k;
      if (m.kind === 'dblclick') { if (viewRef.current.scale > MIN_SCALE + 1e-3) fit(); return; }
      // A frame-px touch pinch is the phone viewer's (PhonePresent corrects it); here only WebKit's gesture.
      if (m.kind === 'touchpinch') return;
      if (m.kind === 'wheel') { if (m.ctrl) applyWheel({ deltaX: m.dx, deltaY: m.dy, ctrlKey: true, metaKey: false, clientX: cx, clientY: cy }); return; }
      if (m.phase === 'start') gestureStart.current = viewRef.current.scale;
      else if (m.phase === 'change') {
        const target = gestureScale(gestureStart.current, m.scale);
        if (target !== null) zoomAround(() => target, cx, cy);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [applyWheel, fit, zoomAround, zoomKey, interactive]);

  // cmd/ctrl + `+` `-` `0` with the pointer over this card (focus still in the window; inside
  // the page its bridge posts them): zoom in, out, and back to fit, as a browser's own keys do.
  useEffect(() => {
    if (!interactive) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return;
      const key = e.key === '=' || e.key === '+' ? 'in' : e.key === '-' || e.key === '_' ? 'out' : e.key === '0' ? 'fit' : null;
      if (!key || !stageRef.current?.matches(':hover')) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      zoomKey(key);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [interactive, zoomKey]);

  const percent = Math.round(view.scale * 100);
  const canClear = !!control?.canClear;
  return (
    <div
      className="super-zoom"
      data-testid="super-zoom"
      data-strip={interactive && live ? 'true' : undefined}
      data-scale={view.scale.toFixed(3)}
      data-zoomed={zoomed || undefined}
      data-inspect={inspect || undefined}
      data-picker={inspect && picker ? 'true' : undefined}
      data-grabbing={pz.grabbing || undefined}
      onDoubleClick={(e) => { if (interactive && zoomed && !(e.target as HTMLElement).closest('.super-zoom-bar')) fit(); }}
    >
      <div
        ref={stageRef}
        className="super-zoom-stage"
        data-testid="super-zoom-stage"
        data-pinch-owner={interactive ? 'true' : undefined}
        {...(interactive && zoomed && !inspect ? pz.handlers : {})}
      >
        <div
          className="super-zoom-content"
          data-testid="super-zoom-content"
          style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})` }}
        >
          {children}
        </div>
        {interactive && inspect && !picker && <div className="super-zoom-shield" data-testid="super-zoom-shield" {...pz.handlers} />}
        {interactive && live && inspect && !picker && !control?.proxied && !askClear && (
          <p className="super-zoom-note" role="status" data-testid="super-zoom-nopick">{t('super.zoom.noPick')}</p>
        )}
      </div>
      {interactive && (zoomed || live) && (
        <div className="super-zoom-bar" role="toolbar" aria-label={t('super.zoom.label')} onPointerDown={(e) => e.stopPropagation()}>
          {askClear ? (
            <>
              <span className="super-zoom-ask" role="alert" data-testid="super-zoom-clear-ask">{t('super.zoom.clearAsk')}</span>
              <button type="button" className="super-zoom-btn super-zoom-btn--text super-zoom-btn--danger" data-testid="super-zoom-clear-yes"
                onClick={() => { focusAfterAsk.current = 'reload'; setAskClear(false); setInspect(false); control?.clear(); }}>{t('super.zoom.clearYes')}</button>
              <button ref={cancelBtnRef} type="button" className="super-zoom-btn super-zoom-btn--text" data-testid="super-zoom-clear-no"
                onClick={() => { focusAfterAsk.current = 'clear'; setAskClear(false); }}>{t('super.zoom.cancel')}</button>
            </>
          ) : (
            <>
              <button type="button" className="super-zoom-btn super-zoom-ctl" onClick={() => zoomAround((s) => s / STEP)} disabled={!zoomed}
                aria-label={t('super.zoom.out')} title={t('super.zoom.out')} data-testid="super-zoom-out">−</button>
              <span className="super-zoom-level super-zoom-ctl" data-testid="super-zoom-level">{percent}%</span>
              <button type="button" className="super-zoom-btn super-zoom-ctl" onClick={() => zoomAround((s) => s * STEP)} disabled={view.scale >= MAX_SCALE - 1e-6}
                aria-label={t('super.zoom.in')} title={t('super.zoom.in')} data-testid="super-zoom-in">＋</button>
              <button type="button" className="super-zoom-btn super-zoom-btn--text super-zoom-fit" onClick={fit} disabled={!zoomed}
                title={t('super.zoom.hint')} data-testid="super-zoom-fit">{t('super.zoom.fit')}</button>
              {live && control && (
                <button ref={reloadBtnRef} type="button" className="super-zoom-btn" onClick={() => control.reload()} disabled={!control.attached}
                  aria-label={t('super.zoom.reload')} title={t('super.zoom.reload')} data-testid="super-zoom-reload">↻</button>
              )}
              {live && control && canClear && (
                <button ref={clearBtnRef} type="button" className="super-zoom-btn super-zoom-btn--text" onClick={() => setAskClear(true)}
                  title={t('super.zoom.clearHint')} data-testid="super-zoom-clear">{t('super.zoom.clear')}</button>
              )}
              {live && onDevice && <DeviceSwitch device={device} onChange={onDevice} btnClass="super-zoom-btn" />}
              {live && (
                <button type="button" className="super-zoom-btn super-zoom-btn--text" aria-pressed={inspect} onClick={() => setInspect((v) => !v)}
                  data-mode={picker ? 'pick' : 'pan'}
                  title={inspect ? t('super.zoom.clickHint') : picker ? t('super.zoom.pickHint') : t('super.zoom.inspectHint')} data-testid="super-zoom-inspect">
                  {picker ? t('super.zoom.pick') : t('super.zoom.pan')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The frame (a project page's) under a screen point inside the stage: the one whose box holds
 *  it, else the only one there is. */
function frameAt(root: HTMLElement | null, x: number, y: number): HTMLIFrameElement | null {
  if (!root) return null;
  const frames = [...root.querySelectorAll('iframe')];
  const hit = frames.find((f) => {
    const r = f.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  return hit ?? (frames.length === 1 ? frames[0] : null);
}
