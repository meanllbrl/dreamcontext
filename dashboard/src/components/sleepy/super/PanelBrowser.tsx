import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { tr } from '../../../lib/assignToAgent';
import type { BrowserFrame, PanelBrowserState } from '../../../lib/chatProtocol';
import { readBrowserLive, subscribeBrowserLive } from '../chat/browserLiveStore';
import { panelLiveKey, readPanelBrowser, subscribePanelBrowser } from './panelBrowserStore';
import { useVault, useVaultId } from '../../../context/VaultContext';
import { useWindowActivity } from '../../../lib/windowActivity';
import type { PanelBrowserAnswer } from './superApi';
import { createFramePainter, type FramePainter } from './framePainter';
import { readWebPick, type WebPick } from '../../../lib/webPick';
import { copyPreservingUnicode } from '../../../lib/clipboard';
import { BrowserImportSheet, browserImportAvailable, type ImportTarget } from './BrowserImportSheet';
import './PanelBrowser.css';

/**
 * The Super panel's Browser tab body (super-sag-panel UX 6-9): an address row, the live picture
 * of the panel's Chrome, and his pointer, wheel and keys forwarded to the page. The picture and
 * its state come over the main Super chat's socket (panelBrowserStore, browserLiveStore key
 * `panel`); everything he does goes to `POST /api/super/browser` (`call`).
 */

export type PanelInputEvent =
  | { t: 'mouse'; kind: 'down' | 'up' | 'move'; x: number; y: number; button: 'left' | 'right' | 'middle' | 'none'; clicks: number; mods: number }
  | { t: 'wheel'; x: number; y: number; dx: number; dy: number; mods: number }
  | { t: 'key'; kind: 'down' | 'up'; key: string; code: string; mods: number }
  | { t: 'text'; text: string };

/** CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8. */
export function modsOf(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

/**
 * A point on the drawn picture as page CSS pixels (C4 metadata): the picture is drawn at its own
 * aspect ratio, so the fraction across it is the fraction across the page's device rect; the
 * offset of a top bar and the pinch scale come off after.
 */
export function mapPoint(px: number, py: number, rect: { left: number; top: number; width: number; height: number }, frame: Pick<BrowserFrame, 'width' | 'height' | 'metadata'>): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const dw = frame.metadata?.deviceWidth || frame.width;
  const dh = frame.metadata?.deviceHeight || frame.height;
  const scale = frame.metadata?.pageScaleFactor || 1;
  const top = frame.metadata?.offsetTop ?? 0;
  const fx = (px - rect.left) / rect.width;
  const fy = (py - rect.top) / rect.height;
  if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return null;
  return { x: Math.round((fx * dw) / scale), y: Math.round((fy * dh - top) / scale) };
}

const BUTTONS: Record<number, 'left' | 'middle' | 'right'> = { 0: 'left', 1: 'middle', 2: 'right' };

/** Keys the window keeps for itself while the page has focus (its own shortcuts). */
function windowKey(e: { metaKey: boolean; key: string; shiftKey: boolean }): boolean {
  if (!e.metaKey) return false;
  // ⌘V reaches the page as a paste, ⌘C/⌘X as a clipboard copy; ⌘A/Z go to the page as keys.
  return !['a', 'c', 'x', 'z', 'v'].includes(e.key.toLowerCase());
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/**
 * ⌘C / ⌘X (Ctrl off a Mac) as a clipboard copy or cut, or null. The page's Chrome is headless and
 * its clipboard is its own, so these never go to it as keys: the selection comes back here and
 * goes to his clipboard (browser-clipboard.ts on the server).
 */
export function clipboardKey(e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; key: string; code: string }, mac = IS_MAC): 'copy' | 'cut' | null {
  const primary = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!primary || e.altKey || e.shiftKey) return null;
  // The letter typed, or on a non-Latin layout (Russian ⌘С) the physical key.
  const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code === 'KeyC' ? 'c' : e.code === 'KeyX' ? 'x' : '';
  return k === 'c' ? 'copy' : k === 'x' ? 'cut' : null;
}

function usePanelState(vault: string): PanelBrowserState | null {
  const [s, setS] = useState<PanelBrowserState | null>(() => readPanelBrowser(vault));
  useEffect(() => { setS(readPanelBrowser(vault)); return subscribePanelBrowser(vault, (next) => setS(next)); }, [vault]);
  return s;
}

/** What the panel shows around the picture. A frame that changes none of it re-renders nothing. */
interface FrameMeta { url: string; title: string }
function metaOf(f: BrowserFrame | null): FrameMeta | null {
  return f ? { url: f.url, title: f.title } : null;
}

/**
 * The live picture, painted outside React (framePainter.ts): each frame updates a ref and the
 * painter; React state moves only when the page's address or title does, or the picture comes
 * or goes. `pictureRef` is a callback ref for the canvas, which gets the last picture on mount.
 */
function usePanelFrame(key: string): { frameRef: { current: BrowserFrame | null }; meta: FrameMeta | null; pictureRef: (el: HTMLCanvasElement | null) => void; picture: { current: HTMLCanvasElement | null } } {
  const frameRef = useRef<BrowserFrame | null>(readBrowserLive(key)?.frame ?? null);
  const picture = useRef<HTMLCanvasElement | null>(null);
  const [meta, setMeta] = useState<FrameMeta | null>(() => metaOf(frameRef.current));
  const painter = useRef<FramePainter | null>(null);
  useEffect(() => {
    const p = createFramePainter();
    painter.current = p;
    const take = (f: BrowserFrame | null): void => {
      frameRef.current = f;
      const next = metaOf(f);
      setMeta((prev) => (prev && next && prev.url === next.url && prev.title === next.title) || (!prev && !next) ? prev : next);
      if (f) p.paint(f.data);
    };
    p.attach(picture.current);
    take(readBrowserLive(key)?.frame ?? null);
    const off = subscribeBrowserLive(key, (s) => take(s?.frame ?? null));
    return () => { off(); p.dispose(); if (painter.current === p) painter.current = null; };
  }, [key]);
  const pictureRef = useCallback((el: HTMLCanvasElement | null) => { picture.current = el; painter.current?.attach(el); }, []);
  return { frameRef, meta, pictureRef, picture };
}

/** The owner's fluid mode, kept on this Mac (his switch only; default off). */
const FLUID_KEY = 'dc.panelBrowser.fluid';
export function readFluidPref(): boolean {
  try { return localStorage.getItem(FLUID_KEY) === '1'; } catch { return false; }
}
function writeFluidPref(on: boolean): void {
  try { if (on) localStorage.setItem(FLUID_KEY, '1'); else localStorage.removeItem(FLUID_KEY); } catch { /* private mode */ }
}

/** A tab's name: its title, else its host, else "New tab". */
export function tabName(t: { url: string; title: string }, blank: string): string {
  if (t.title && t.title !== t.url) return t.title;
  if (!t.url || t.url === 'about:blank') return blank;
  try { return new URL(t.url).host || t.url; } catch { return t.url; }
}

const ACTING_MS = 4000;
/** The browser tools the acting line names in his language; any other shows as the tool calls it. */
const ACTING_VERBS = new Set(['navigate', 'click', 'type', 'snapshot', 'take screenshot', 'press key', 'fill form', 'hover']);

export function PanelBrowser({ call, superRunning, remote, focusKey, chat, onPick, importTarget, offStage }: {
  /** Its stage is kept warm behind the one shown (super/warmStages.ts): no frames meanwhile. */
  offStage?: boolean;
  /** The owner route; absent on a surface that may not drive it (the phone, a browser dashboard). */
  call?: (body: Record<string, unknown>) => Promise<PanelBrowserAnswer | null>;
  /** The main Super's chat holds a socket here: without it no picture can arrive (UX 6). */
  superRunning: boolean;
  /** The phone's remote view: the browser is the Mac's (D12). */
  remote?: boolean;
  /** Bumped when the globe or ⇧⌘B opens the tab: the address takes focus. */
  focusKey?: number;
  /**
   * A normal chat's own browser (task normal-sohbet-super-in-sag-panelini-paylasir, plan D4): its
   * frames come under the chat session's key and its state from those frames, not the Super
   * panel's store; the lines name Claude, not the Super Agent.
   */
  chat?: { frameKey: string; state: PanelBrowserState | null };
  /**
   * Inspect (owner 2026-11-28, the web card had it): with it, the toolbar shows "Pick element";
   * hover outlines an element on the live page, a click hands its pick here (the host stages the
   * chip in its composer, `stageElementChip`), Esc leaves. Absent: no Inspect.
   */
  onPick?: (pick: WebPick) => void;
  /**
   * Where "Girişleri al" puts the owner's Chrome logins (plan chrome-cookie-aktar D1, D7): the
   * Super panel's Chrome, or this chat's own browser. Absent: no button (the phone, a browser
   * dashboard, the Global team home, the Assistant).
   */
  importTarget?: ImportTarget;
}) {
  const { t } = useI18n();
  const vaultKey = useVaultId().vault ?? '';
  // Seen = this project is the one on screen and the window is not hidden: only then do frames
  // flow (an unseen browser makes none, fluid or not).
  const { isActive } = useVault();
  const activity = useWindowActivity();
  const seen = isActive && activity.visible && !offStage;
  const [fluid, setFluid] = useState(readFluidPref);
  const panelState = usePanelState(vaultKey);
  const state = chat ? chat.state : panelState;
  const { frameRef, meta: frame, pictureRef: setPicture, picture: pictureEl } = usePanelFrame(chat ? chat.frameKey : panelLiveKey(vaultKey));
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const importBtn = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const addressRef = useRef<HTMLInputElement | null>(null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const queue = useRef<PanelInputEvent[]>([]);
  const raf = useRef<number | null>(null);
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  const lastUrl = useRef<string>('');
  const [inspect, setInspect] = useState(false);
  const hoverAt = useRef<{ x: number; y: number } | null>(null);
  const hoverBusy = useRef(false);

  const live = state?.state === 'live';
  // "Girişleri al": only in the Mac app's own project windows; a chat's waits for its browser,
  // the Super's opens its own (D1, D13).
  const canImport = !!importTarget && !remote && browserImportAvailable(vaultKey);
  const importReady = canImport && (importTarget?.kind === 'super' || live);
  const canInspect = !!onPick && !!call && !remote;
  const inspecting = inspect && live && canInspect;
  const url = state?.url ?? frame?.url ?? '';
  if (url && url !== 'about:blank') lastUrl.current = url;

  // The address row follows the page unless he is typing in it.
  useEffect(() => { if (!editing) setAddress(url === 'about:blank' ? '' : url); }, [url, editing]);
  useEffect(() => { addressRef.current?.focus(); }, [focusKey]);

  // Frames only while this tab is shown and seen (C11: selecting it watches).
  useEffect(() => {
    if (!call || remote) return;
    void call({ op: 'watch', on: seen });
    return () => { void call({ op: 'watch', on: false }); };
  }, [call, remote, seen]);
  // The server learns his fluid choice when the tab opens; it never turns it on by itself.
  useEffect(() => {
    if (!call || remote) return;
    void call({ op: 'fluid', on: readFluidPref() });
  }, [call, remote]);
  const toggleFluid = () => {
    const next = !fluid;
    setFluid(next);
    writeFluidPref(next);
    if (call) void call({ op: 'fluid', on: next });
  };
  const tabs = live ? state?.tabs ?? [] : [];
  const shownTab = state?.tab ?? null;
  const tabOp = (body: Record<string, unknown>) => { if (call) void call({ op: 'tab', ...body }); };
  const newTab = () => { tabOp({ do: 'new' }); setAddress(''); setEditing(true); addressRef.current?.focus(); };

  // D10: the page's CSS viewport follows the tab body.
  useEffect(() => {
    const el = viewRef.current;
    if (!el || !call || remote || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const send = () => {
      const r = el.getBoundingClientRect();
      const width = Math.round(r.width);
      const height = Math.round(r.height);
      // scale: the page is drawn and captured at the screen's pixel ratio, so a Retina pane is sharp.
      if (width >= 200 && height >= 200) void call({ op: 'viewport', width: Math.min(width, 4096), height: Math.min(height, 4096), scale: window.devicePixelRatio || 1 });
    };
    const later = () => { if (timer) clearTimeout(timer); timer = setTimeout(send, 200); };
    const ro = new ResizeObserver(later);
    ro.observe(el);
    // The window moved to a screen with another pixel ratio: the same size, a new ratio.
    const ratio = typeof window.matchMedia === 'function' ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null;
    ratio?.addEventListener?.('change', later);
    send();
    return () => { ro.disconnect(); ratio?.removeEventListener?.('change', later); if (timer) clearTimeout(timer); };
  }, [call, remote, live]);

  // The Super-acting line lasts 4 s after its last call.
  const acting = state?.superActing && now - state.superActing.at < ACTING_MS ? state.superActing : null;
  useEffect(() => {
    if (!state?.superActing) return;
    setNow(Date.now());
    const id = setTimeout(() => setNow(Date.now()), ACTING_MS + 50);
    return () => clearTimeout(id);
  }, [state?.superActing]);

  // Inspect off (his toggle, Esc, the page gone): the outline leaves the page too.
  useEffect(() => {
    if (!inspecting || !call) return undefined;
    const onEsc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setInspect(false); } };
    window.addEventListener('keydown', onEsc, true);
    return () => { window.removeEventListener('keydown', onEsc, true); hoverAt.current = null; void call({ op: 'inspect', do: 'off' }); };
  }, [inspecting, call]);
  /** One hover request in flight; the newest point waits and goes next (moves collapse). */
  const sendHover = useCallback(() => {
    if (hoverBusy.current || !call) return;
    const p = hoverAt.current;
    if (!p) return;
    hoverAt.current = null;
    hoverBusy.current = true;
    void call({ op: 'inspect', do: 'hover', x: p.x, y: p.y }).catch(() => null).finally(() => { hoverBusy.current = false; sendHover(); });
  }, [call]);
  const pickAt = async (p: { x: number; y: number }) => {
    if (!call || !onPick) return;
    const r = await call({ op: 'inspect', do: 'pick', x: p.x, y: p.y }).catch(() => null);
    const pick = r && r.ok ? readWebPick(r.pick) : null;
    if (pick) onPick(pick);
  };

  const flush = useCallback(() => {
    raf.current = null;
    const batch = queue.current.splice(0, 64);
    // One batch at a time: the next leaves only once the last was answered, so order holds.
    if (batch.length && call) sending.current = sending.current.then(() => call({ op: 'input', events: batch })).catch(() => null);
    if (queue.current.length) raf.current = requestAnimationFrame(flush);
  }, [call]);
  const push = useCallback((e: PanelInputEvent) => {
    const q = queue.current;
    // Moves in one frame collapse to the last one.
    if (e.t === 'mouse' && e.kind === 'move' && q.length && q[q.length - 1].t === 'mouse' && (q[q.length - 1] as { kind: string }).kind === 'move') q[q.length - 1] = e;
    else q.push(e);
    if (raf.current === null) raf.current = requestAnimationFrame(flush);
  }, [flush]);
  useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);

  const point = (e: { clientX: number; clientY: number }) => {
    const img = pictureEl.current;
    const f = frameRef.current;
    if (!img || !f) return null;
    return mapPoint(e.clientX, e.clientY, img.getBoundingClientRect(), f);
  };
  const onPointer = (kind: 'down' | 'up' | 'move') => (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!live) return;
    const p = point(e);
    if (!p) return;
    if (inspecting) {
      // Inspect: the page never gets his pointer; a move outlines, a press picks.
      e.preventDefault();
      if (kind === 'move') { hoverAt.current = p; sendHover(); } else if (kind === 'down' && e.button === 0) void pickAt(p);
      return;
    }
    if (kind === 'down') { viewRef.current?.focus(); e.currentTarget.setPointerCapture?.(e.pointerId); }
    if (kind !== 'move') e.preventDefault();
    const button = kind === 'move' ? (e.buttons & 1 ? 'left' : 'none') : BUTTONS[e.button] ?? 'left';
    push({ t: 'mouse', kind, x: p.x, y: p.y, button, clicks: kind === 'move' ? 0 : Math.min(3, Math.max(1, e.detail || 1)), mods: modsOf(e) });
  };
  // Wheel needs a non-passive listener to keep the panel from scrolling instead.
  useEffect(() => {
    const img = pictureEl.current;
    if (!img) return;
    const onWheel = (e: WheelEvent) => {
      const f = frameRef.current;
      if (!live || !f) return;
      const p = mapPoint(e.clientX, e.clientY, img.getBoundingClientRect(), f);
      if (!p) return;
      e.preventDefault();
      push({ t: 'wheel', x: p.x, y: p.y, dx: Math.max(-10000, Math.min(10000, e.deltaX)), dy: Math.max(-10000, Math.min(10000, e.deltaY)), mods: modsOf(e) });
    };
    img.addEventListener('wheel', onWheel, { passive: false });
    return () => img.removeEventListener('wheel', onWheel);
  });
  /**
   * ⌘C/⌘X: after the keys already queued (a ⇧→ selection) reach the page, its selection goes to
   * his clipboard; a cut deletes it on the page only once that write succeeded, and only while it
   * is still the text copied, so a failed write never loses it.
   */
  const clip = (op: 'copy' | 'cut') => {
    if (!call) return;
    if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
    while (queue.current.length) {
      flush();
      if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
    }
    sending.current = sending.current.then(async () => {
      const r = await call({ op: 'copy' });
      if (!r?.ok || typeof r.text !== 'string' || !r.text) return;
      const view = viewRef.current;
      const hadFocus = !!view && document.activeElement === view;
      const wrote = await copyPreservingUnicode(r.text);
      // The web fallback copies through a hidden textarea, which takes focus: his next keys stay on the page.
      if (hadFocus && document.activeElement !== view) view?.focus({ preventScroll: true });
      if (wrote && op === 'cut' && r.editable === true && typeof r.mark === 'string') await call({ op: 'cut', mark: r.mark });
    }).catch(() => null);
  };
  const onKey = (kind: 'down' | 'up') => (e: KeyboardEvent<HTMLDivElement>) => {
    if (!live || inspecting || windowKey(e) || e.key.length > 32 || e.code.length > 32) return;
    const clipOp = clipboardKey(e);
    if (clipOp) {
      e.preventDefault();
      e.stopPropagation();
      if (kind === 'down' && !e.repeat) clip(clipOp);
      return;
    }
    if (e.metaKey && e.key.toLowerCase() === 'v') return; // the paste event carries it
    e.preventDefault();
    e.stopPropagation();
    push({ t: 'key', kind, key: e.key, code: e.code, mods: modsOf(e) });
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (!live) return;
    const text = e.clipboardData.getData('text/plain').slice(0, 4096);
    if (!text) return;
    e.preventDefault();
    push({ t: 'text', text });
  };

  const go = async (raw: string) => {
    if (!call || !raw.trim()) return;
    setRefused(null);
    setEditing(false);
    const r = await call({ op: 'navigate', url: raw.trim() });
    if (r && !r.ok && r.error === 'invalid_url') setRefused(tr(t, 'super.browser.refused', 'This address cannot be opened here.'));
    // A chat's browser starts with the agent's first browser call; until then he is told so.
    else if (chat && r && !r.ok && r.error === 'no_browser') setRefused(tr(t, 'chat.panel.noBrowser', 'This chat\'s browser is not running yet: ask Claude to open the page.'));
  };
  const nav = (to: 'back' | 'forward' | 'reload') => { if (call && live) void call({ op: 'nav', to }); };

  if (remote) {
    return <div className="panel-browser panel-browser--note" data-testid="panel-browser" data-state="remote"><p>{t('super.remote.browserMacOnly')}</p></div>;
  }
  if (!superRunning || !call) {
    return (
      <div className="panel-browser panel-browser--note" data-testid="panel-browser" data-state="no-super">
        <p>{chat ? tr(t, 'chat.panel.browserIdle', 'Claude opens its browser here when it needs one. Ask it to open a page.') : tr(t, 'super.browser.startSuper', 'Start the Super Agent to use the browser.')}</p>
      </div>
    );
  }
  const s = state?.state ?? 'idle';
  const showPicture = live && !!frame;
  return (
    <div className="panel-browser" data-testid="panel-browser" data-state={s} data-fluid={fluid ? 'on' : 'off'} data-inspect={inspecting || undefined}>
      {tabs.length > 0 && (
        <div className="panel-browser-tabs" role="tablist" aria-label={tr(t, 'super.browser.tabs', 'Tabs')} data-testid="panel-browser-tabs">
          {tabs.map((tab) => {
            const name = tabName(tab, tr(t, 'super.browser.newTab', 'New tab'));
            const on = tab.id === shownTab;
            return (
              <div key={tab.id} className={`panel-browser-tab${on ? ' is-on' : ''}`} data-testid="panel-browser-tab" data-on={on ? 'true' : 'false'}>
                <button type="button" role="tab" aria-selected={on} className="panel-browser-tab-pick" title={tab.url || name}
                  onClick={() => { if (!on) tabOp({ do: 'select', id: tab.id }); }}
                  onAuxClick={(e) => { if (e.button === 1) tabOp({ do: 'close', id: tab.id }); }}>
                  <span className="panel-browser-tab-name">{name}</span>
                </button>
                <button type="button" className="panel-browser-tab-close" data-testid="panel-browser-tab-close"
                  aria-label={`${tr(t, 'super.browser.closeTab', 'Close tab')}: ${name}`} title={tr(t, 'super.browser.closeTab', 'Close tab')}
                  onClick={() => tabOp({ do: 'close', id: tab.id })}>×</button>
              </div>
            );
          })}
          <button type="button" className="panel-browser-tab-add" data-testid="panel-browser-tab-add"
            aria-label={tr(t, 'super.browser.addTab', 'New tab')} title={tr(t, 'super.browser.addTab', 'New tab')} onClick={newTab}>+</button>
        </div>
      )}
      <form className="panel-browser-bar" onSubmit={(e) => { e.preventDefault(); void go(address); }}>
        <button type="button" className="panel-browser-btn" aria-label={tr(t, 'super.browser.back', 'Back')} title={tr(t, 'super.browser.back', 'Back')} disabled={!live} onClick={() => nav('back')}>‹</button>
        <button type="button" className="panel-browser-btn" aria-label={tr(t, 'super.browser.forward', 'Forward')} title={tr(t, 'super.browser.forward', 'Forward')} disabled={!live} onClick={() => nav('forward')}>›</button>
        <button type="button" className="panel-browser-btn" aria-label={tr(t, 'super.browser.reload', 'Reload')} title={tr(t, 'super.browser.reload', 'Reload')} disabled={!live} onClick={() => nav('reload')}>↻</button>
        <input ref={addressRef} className="panel-browser-address" data-testid="panel-browser-address" type="text" inputMode="url" spellCheck={false} autoComplete="off"
          placeholder={tr(t, 'super.browser.placeholder', 'Type an address, like localhost:5173')}
          aria-label={tr(t, 'super.browser.address', 'Address')}
          value={address} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
          onChange={(e) => { setAddress(e.target.value); setRefused(null); }}
          onKeyDown={(e) => { if (e.key === 'Escape') { setAddress(url); (e.target as HTMLInputElement).blur(); } }} />
        {canInspect && (
          <button type="button" className="panel-browser-inspect" aria-pressed={inspecting} disabled={!live} data-testid="panel-browser-inspect"
            title={inspecting ? t('super.zoom.clickHint') : t('super.zoom.pickHint')}
            onClick={() => setInspect((v) => !v)}>
            {t('super.zoom.pick')}
          </button>
        )}
        {canImport && (
          <button type="button" ref={importBtn} className="panel-browser-import" data-testid="panel-browser-import"
            disabled={!importReady}
            title={importReady ? tr(t, 'browserImport.buttonHint', 'Bring your logins from your own Chrome') : tr(t, 'browserImport.buttonOff', 'Usable once Claude opens its browser in this chat.')}
            onClick={() => setImportOpen(true)}>
            <span aria-hidden>🔑</span> {tr(t, 'browserImport.button', 'Import logins')}
          </button>
        )}
        <button type="button" role="switch" aria-checked={fluid} className={`panel-browser-fluid${fluid ? ' is-on' : ''}`} data-testid="panel-browser-fluid"
          title={tr(t, 'super.browser.fluidHint', 'Smooth video: more frames while you watch, uses more of the Mac. Off when the browser is out of sight.')}
          onClick={toggleFluid}>
          <span className="panel-browser-fluid-label">{tr(t, 'super.browser.fluid', 'Smooth')}</span>
          <span className="panel-browser-fluid-track" aria-hidden><span className="panel-browser-fluid-knob" /></span>
        </button>
      </form>
      {refused && <div className="panel-browser-refused" role="status" data-testid="panel-browser-refused">{refused}</div>}
      <div ref={viewRef} className="panel-browser-view" data-testid="panel-browser-view" tabIndex={0}
        onKeyDown={onKey('down')} onKeyUp={onKey('up')} onPaste={onPaste}>
        {showPicture && (
          <canvas ref={setPicture} className="panel-browser-picture" role="img" aria-label={frame.title || frame.url}
            onPointerDown={onPointer('down')} onPointerUp={onPointer('up')} onPointerMove={onPointer('move')}
            onContextMenu={(e) => e.preventDefault()} />
        )}
        {!showPicture && (
          <div className="panel-browser-empty" data-testid="panel-browser-empty">
            {s === 'starting' || (live && !frame)
              ? <p>{tr(t, 'super.browser.opening', 'Opening the browser…')}</p>
              : s === 'failed'
                ? (
                  <>
                    <p>{state?.reason === 'no_chrome' ? tr(t, 'super.browser.noChrome', 'Google Chrome is needed for this browser. Install it, then reopen.') : tr(t, 'super.browser.failed', 'The browser did not open.')}</p>
                    <button type="button" className="panel-browser-reopen" data-testid="panel-browser-reopen" onClick={() => { void (lastUrl.current ? go(lastUrl.current) : call({ op: 'open' })); }}>
                      {tr(t, 'super.browser.reopen', 'Reopen')}
                    </button>
                  </>
                )
                : (
                  <>
                    <p>{chat ? tr(t, 'chat.panel.browserIdle', 'Claude opens its browser here when it needs one. Ask it to open a page.') : tr(t, 'super.browser.signIn', 'Sites you sign into here, the Super Agent can use too.')}</p>
                    {chat && canImport && !importReady && <p className="panel-browser-import-off" data-testid="panel-browser-import-off">{tr(t, 'browserImport.buttonOffLine', 'Import logins: usable once Claude opens its browser in this chat.')}</p>}
                    {!chat && canImport && (
                      <button type="button" className="panel-browser-import-link" data-testid="panel-browser-import-link" onClick={() => setImportOpen(true)}>
                        {tr(t, 'browserImport.title', 'Logins from your Chrome')}
                      </button>
                    )}
                  </>
                )}
          </div>
        )}
      </div>
      {importOpen && importTarget && (
        <BrowserImportSheet vault={vaultKey} target={importTarget} shownUrl={live ? url : null} onClose={() => { setImportOpen(false); importBtn.current?.focus(); }} />
      )}
      {acting && (
        <div className="panel-browser-acting" role="status" data-testid="panel-browser-acting">
          {tr(t, chat ? 'chat.panel.acting' : 'super.browser.acting', chat ? 'Claude: {verb}' : 'The Super Agent: {verb}').replace('{verb}', ACTING_VERBS.has(acting.verb) ? tr(t, `super.browser.verb.${acting.verb.replace(/ /g, '_')}`, acting.verb) : acting.verb)}
        </div>
      )}
    </div>
  );
}
