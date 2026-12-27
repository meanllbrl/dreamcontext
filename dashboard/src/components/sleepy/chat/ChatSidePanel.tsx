import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { boardCardFields } from '../../../lib/designShown';
import { useI18n } from '../../../context/I18nContext';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { tr } from '../../../lib/assignToAgent';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { revealCardFile } from '../../../lib/reveal';
import { fileRefOf } from '../super/panelActions';
import { openPresentWindow } from '../../../lib/desktop';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { PhonePresent } from '../../phone/PhonePresent';
import type { PanelBrowserState } from '../../../lib/chatProtocol';
import { DocumentReader } from '../../appLink/DocumentReader';
import type { ChatSession } from '../chatSession';
import { PagePanelView, type PanelBrowserTab, type PanelHead, type PanelTabsModel, type PanelTerminalTab } from '../super/PagePanelView';
import { PanelTerminalBody, usePanelTerminal } from '../super/PanelTerminal';
import { usePanelTerminalOk } from '../../../hooks/useAgentCapabilities';
import { PanelBrowser, tabName } from '../super/PanelBrowser';
import type { ImportTarget } from '../super/BrowserImportSheet';
import { CloseGlyph, PresentBar, PresentThumbs, type Slide } from '../super/PresentTabParts';
import { PAGE, panelBounds, type PagePanel } from '../super/superPage';
import { slideLabels, stepIndex, type PageTab } from '../super/presentTabs';
import { readPanelWant, writePanelWant, type PanelSlot } from '../super/panelWidthStore';
import { readBrowserLive, subscribeBrowserLive } from './browserLiveStore';
import { addAttachments, nextAttachmentId } from './composerScratch';
import { stageElementChip } from './elementChip';
import type { WebPick } from '../../../lib/webPick';
import {
  dropChatPanel, fetchChatPanel, postChatBrowser, presentationForRow, readChatPanel, readClosed, subscribeChatPanel,
  subscribeChatPanelResync, writeClosed, type ChatPanelPresentation, type ChatPanelStage, type RowFiles,
} from './chatPanelStore';
import '../super/TodayColumn.css';
import './ChatSidePanel.css';
import { pdfReaderTakes } from './pdfKeys';

/**
 * A normal chat's right panel (task normal-sohbet-super-in-sag-panelini-paylasir): what its agent
 * presented (`dreamcontext present`) and its live browser, beside the chat in the Super page's
 * own panel component (PagePanelView, plan D1).
 *
 * Desktop (D5): the chat keeps at least 440 px, the panel at least 300 and 55 % by default, its
 * width remembered on this Mac in its own slot; it slides in and out. A pane narrower than 760 px,
 * or the phone (D9), shows a presentation as a full page with one ✕ instead, and the browser stays
 * inside its step. A new presentation becomes the shown tab (D6) unless he used the Browser tab in
 * the last 10 s; then it arrives with a dot. Closing the last tab gives the chat its full width
 * back (D7). The panel always shows one of its tabs: never an empty body.
 */

const NARROW_PX = 760;
const BROWSER_BUSY_MS = 10_000;
const DEFAULT_SHARE = 0.55;
/** Two chats and one panel: the panel takes a little more than either chat. */
const SHARED_SHARE = 0.4;
/** The panel's slide (design §VII): in 220 ms, out 180 ms, the product's one curve. */
const SLIDE_IN_MS = 220;
const SLIDE_OUT_MS = 180;
const PHONE_NAV_H = PAGE.BAR;

/** What a transcript row, the browser step and the composer ask of the panel around them. */
export interface ChatPanelBus {
  /** The panel can host the live browser here (a desktop pane wide enough for it). */
  hostsBrowser: boolean;
  /** This chat's browser has a live page now. */
  browserLive: boolean;
  /** The row's presentation is the one on screen now (its tab shown, or its full page). */
  isShown: (id: string) => boolean;
  /** Show a row's presentation again (its Show): the stage's own, or the row's files rebuilt. */
  show: (row: RowFiles) => void;
  /** Bring the Browser tab forward (the globe, ⇧⌘B, the browser step's Show). */
  showBrowser: () => void;
  /** The panel can host a Terminal tab here (the desktop app, a pane wide enough). */
  hostsTerminal: boolean;
  /** Open this chat's Terminal tab, or switch to it when one is open (the button beside the globe). */
  showTerminal: () => void;
}

const ChatPanelContext = createContext<ChatPanelBus | null>(null);
export function useChatPanelBus(): ChatPanelBus | null {
  return useContext(ChatPanelContext);
}

const presentationKey = (id: string) => `c:${id}`;
const editableOf = (ae: Element | null) => {
  const el = ae as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The presentation's pictures as the bar, the strip and the viewers read them. */
function slidesOf(p: ChatPanelPresentation, vault: string | null, session: string): Slide[] {
  const labels = slideLabels(p.cards.map((c) => c.title));
  return p.cards.map((c, i) => ({
    id: c.path,
    label: labels[i],
    title: c.title,
    ...(c.kind === 'image' ? { thumb: agentFileUrl(vault, c.path, { raw: true, session, thumb: THUMB_SMALL }) } : { glyph: c.kind === 'pdf' ? 'PDF' : c.kind === 'video' ? '▶' : c.kind === 'board' ? '◇' : '▤' }),
  }));
}

function useStage(key: string): ChatPanelStage | null {
  const [s, setS] = useState<ChatPanelStage | null>(() => readChatPanel(key));
  useEffect(() => { setS(readChatPanel(key)); return subscribeChatPanel(key, setS); }, [key]);
  return s;
}

/** This chat session's live browser frame, if any (the Super page's member browser reads it too). */
export function useHasFrame(key: string): { has: boolean; url: string; title: string } {
  const read = () => {
    const f = readBrowserLive(key)?.frame;
    return { has: !!f, url: f?.url ?? '', title: f?.title ?? '' };
  };
  const [s, setS] = useState(read);
  useEffect(() => {
    setS(read());
    return subscribeBrowserLive(key, (x) => {
      const next = { has: !!x, url: x?.frame.url ?? '', title: x?.frame.title ?? '' };
      setS((cur) => (cur.has === next.has && cur.url === next.url && cur.title === next.title ? cur : next));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return s;
}

/** The body of one presentation tab: its bar and strip for 2+ files, the files themselves. */
function PresentationBody({ p, width, height, vault, session, slide, pair, onSlide, onPair, phone, onClose }: {
  p: ChatPanelPresentation;
  width: number;
  height: number;
  vault: string | null;
  session: string;
  slide: string;
  pair: boolean;
  onSlide: (id: string) => void;
  onPair: (pair: boolean) => void;
  phone?: boolean;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const slides = useMemo(() => slidesOf(p, vault, session), [p, vault, session]);
  const n = slides.length;
  const at = Math.max(0, slides.findIndex((s) => s.id === slide));
  const multi = n >= 2;
  const showsBar = multi || !!phone;
  const barH = showsBar ? PAGE.BAR : 0;
  const stripH = multi ? (phone ? PAGE.THUMBS_PHONE : PAGE.THUMBS) : 0;
  const navH = phone && multi ? PHONE_NAV_H : 0;
  const shown = pair && multi ? slides.slice(at, at + 2).map((s) => s.id) : [slides[at]?.id ?? slides[0].id];
  if (pair && multi && shown.length < 2) shown.unshift(slides[at - 1].id);
  const step = (d: -1 | 1) => onSlide(slides[stepIndex(at, d, n)].id);
  const bodyH = Math.max(0, height - barH - stripH - navH);
  return (
    <div className="chat-panel-present" data-testid="chat-panel-present" data-phone={phone ? 'true' : undefined}>
      {showsBar && (
        <PresentBar rect={{ x: 0, y: 0, width, height: barH }} at={at} count={n} pair={pair && multi} onStep={step} onPair={onPair}
          phone={phone} name={phone ? p.title : undefined} onClose={onClose} />
      )}
      <div className="chat-panel-slides" data-pair={shown.length > 1 ? 'true' : undefined} style={{ top: barH, height: bodyH }}>
        {shown.map((id) => {
          const c = p.cards.find((x) => x.path === id);
          return c ? (
            <section key={id} className="chat-panel-slide" aria-label={c.title} data-testid="chat-panel-slide" data-path={c.path}>
              <DocumentReader path={c.path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions shown={c} />
            </section>
          ) : null;
        })}
      </div>
      {navH > 0 && (
        <div className="chat-panel-phone-nav" style={{ top: barH + bodyH, height: navH }}>
          <button type="button" className="present-bar-step" data-testid="present-prev" aria-label={t('super.present.prev')} onClick={() => step(-1)}>‹</button>
          <span className="chat-panel-phone-label">{slides[at]?.label}</span>
          <button type="button" className="present-bar-step" data-testid="present-next" aria-label={t('super.present.next')} onClick={() => step(1)}>›</button>
        </div>
      )}
      {multi && (
        <PresentThumbs rect={{ x: 0, y: height - stripH, width, height: stripH }} slides={slides} shown={shown} onPick={onSlide} phone={phone} />
      )}
    </div>
  );
}

type Motion = 'in' | 'out' | null;

/** Room every chat keeps beside the shared panel (`--pane-read-min`'s measure, and a little air). */
const BESIDE_MIN = 300;

export function ChatSidePanel({ session, enabled: allowed, place = 'own', dock = null, onHasPanel, children }: {
  session: ChatSession; enabled: boolean;
  /** 'shared': the window's one panel, drawn in `dock` right of the chats. 'none': another chat's
   *  panel is up beside this one; what this chat presents waits here with its row's Show. */
  place?: 'own' | 'shared' | 'none';
  dock?: HTMLElement | null;
  onHasPanel?: (sid: string, has: boolean) => void;
  children: ReactNode;
}) {
  const enabled = allowed;
  const shared = place === 'shared' && !!dock;
  const { t } = useI18n();
  const api = useApi();
  const vault = useVaultId().vault ?? null;
  const key = session.claudeId;
  const frameKey = session.id;
  const stage = useStage(key);
  const frame = useHasFrame(frameKey);
  const isMobile = useIsMobile();
  // The glass phone and portrait tablet show a presentation in the full-screen viewer (D17).
  const glass = usePhoneGlass();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [closed, setClosed] = useState<Set<string>>(() => readClosed(key));
  // A row's files brought back in this window when the stage no longer holds them (D8).
  const [restored, setRestored] = useState<ChatPanelPresentation[]>([]);
  const [unseen, setUnseen] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserOn, setBrowserOn] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [slides, setSlides] = useState<Record<string, string>>({});
  const [pairs, setPairs] = useState<Record<string, boolean>>({});
  const [want, setWant] = useState<number | undefined>(() => readPanelWant().chat);
  // The phone and a narrow pane show one presentation as a full page: only one that just arrived, or one he asked for with Show (never an old one when the chat opens).
  const [sheetId, setSheetId] = useState<string | null>(null);
  // Why "Show in Finder" did not go: a line in the panel that clears itself.
  const [revealNote, setRevealNote] = useState<string | null>(null);
  useEffect(() => {
    if (!revealNote) return undefined;
    const timer = window.setTimeout(() => setRevealNote(null), 6000);
    return () => window.clearTimeout(timer);
  }, [revealNote]);
  const lastBrowserInput = useRef(0);
  const seen = useRef<Set<string> | null>(null);
  const seenBrowserAt = useRef<number | null>(null);
  const hadFrame = useRef(false);

  // The stage after a mount, and again after every reattach of the chat's socket: pushes sent
  // while it was down never arrived (C5).
  useEffect(() => {
    if (!enabled || !key) return undefined;
    void fetchChatPanel(api, key);
    return subscribeChatPanelResync(key, () => { void fetchChatPanel(api, key); });
  }, [api, key, enabled]);
  useEffect(() => {
    setClosed(readClosed(key)); setRestored([]); setUnseen(new Set());
    seen.current = null; seenBrowserAt.current = null;
    // The window's copy of an ended chat's stage goes with its pane; a remount reads it again.
    return () => dropChatPanel(key);
  }, [key]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize((s) => (s.width === Math.round(r.width) && s.height === Math.round(r.height) ? s : { width: Math.round(r.width), height: Math.round(r.height) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The shared panel is measured on the whole row, not on this chat's share of it.
  const [row, setRow] = useState({ width: 0, height: 0, chats: 2 });
  useEffect(() => {
    const el = shared ? dock?.parentElement : null;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const read = () => {
      const next = { width: Math.round(el.clientWidth), height: Math.round(el.clientHeight), chats: el.querySelectorAll(':scope > .agent-pane').length };
      setRow((s) => (s.width === next.width && s.height === next.height && s.chats === next.chats ? s : next));
    };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    const mo = new MutationObserver(read);
    mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [shared, dock]);
  const page = shared ? row : size;

  const sheet = isMobile || (place === 'own' && size.width > 0 && size.width < NARROW_PX);
  // A full page opens only when one is the layout now: a pick on the desktop never leaves one waiting for a narrower pane.
  const sheetNow = useRef(sheet);
  sheetNow.current = sheet;
  // The order he closed them in, for ⇧⌘T ("the last one closed").
  const closedOrder = useRef<string[]>([]);
  const all = useMemo(() => {
    const own = stage?.presentations ?? [];
    const ids = new Set(own.map((p) => p.id));
    return [...own, ...restored.filter((r) => !ids.has(r.id))];
  }, [stage, restored]);
  const tabsList = useMemo(() => all.filter((p) => !closed.has(p.id)), [all, closed]);
  // The Terminal tab shown counts as in use: a presentation arriving then waits with a dot.
  const termSelRef = useRef(false);
  const usingBrowser = () => termSelRef.current || (browserOn && Date.now() - lastBrowserInput.current < BROWSER_BUSY_MS);

  // D6: a presentation that arrives becomes the shown tab, unless he is using the browser: then
  // it arrives with a dot.
  useEffect(() => {
    if (!stage) return;
    const ids = stage.presentations.map((p) => p.id);
    if (seen.current === null) {
      seen.current = new Set(ids);
      const newest = tabsList[tabsList.length - 1];
      if (newest && !selected) setSelected(newest.id);
    } else {
      const fresh = stage.presentations.filter((p) => !seen.current!.has(p.id));
      for (const p of fresh) seen.current.add(p.id);
      const newest = fresh[fresh.length - 1];
      if (newest) {
        setClosed((c) => { if (!c.has(newest.id)) return c; const n = new Set(c); n.delete(newest.id); return n; });
        if (!usingBrowser()) { setSelected(newest.id); setBrowserOn(false); if (sheetNow.current) setSheetId(newest.id); }
        else setUnseen((u) => new Set(u).add(newest.id));
      }
    }
    // The agent asked for the Browser tab (a web ref): it opens and comes forward.
    if (seenBrowserAt.current === null) seenBrowserAt.current = stage.browserAt;
    else if (stage.browserAt > seenBrowserAt.current) {
      seenBrowserAt.current = stage.browserAt;
      setBrowserOpen(true);
      setBrowserOn(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // D4: the agent's browser going live opens the Browser tab and brings it forward (what it does
  // is the news); its browser closing takes it away.
  useEffect(() => {
    if (frame.has && !hadFrame.current) {
      setBrowserOpen(true);
      setBrowserOn(true);
    }
    if (!frame.has && hadFrame.current) { setBrowserOpen(false); setBrowserOn(false); }
    hadFrame.current = frame.has;
  }, [frame.has]);

  // Closed ids are pruned to the stage's; with no stage read yet there is nothing to prune by.
  useEffect(() => { if (stage) writeClosed(key, closed, stage); }, [key, closed, stage]);

  const sideOk = enabled && place !== 'none' && !sheet && page.width > 0;
  // The Terminal tab (owner 3 Dec): a shell in this panel, never a separate window.
  const termOk = usePanelTerminalOk() && enabled;
  const term = usePanelTerminal(vault ?? '', termOk);
  const termLeave = term.leave;
  termSelRef.current = term.selected;
  const hasPanel = enabled && !isMobile && (tabsList.length > 0 || browserOpen || term.open);
  useEffect(() => { onHasPanel?.(session.id, hasPanel); }, [onHasPanel, session.id, hasPanel]);
  useEffect(() => () => onHasPanel?.(session.id, false), [onHasPanel, session.id]);
  const showTermTab = sideOk && term.open;
  const showBrowserTab = sideOk && browserOpen;
  const active = tabsList.find((p) => p.id === selected) ?? tabsList[tabsList.length - 1] ?? null;
  // The panel always shows one of its tabs: the Terminal when picked, else with no presentation
  // left, the Browser tab, else the Terminal.
  const termShown = showTermTab && (term.selected || (!active && !showBrowserTab));
  const browserShown = !termShown && showBrowserTab && (browserOn || !active);
  const panelOpen = sideOk && (tabsList.length > 0 || showBrowserTab || showTermTab);
  const limits = panelBounds(page.width);
  const bounds = shared ? { min: limits.min, max: Math.max(limits.min, Math.min(limits.max, page.width - row.chats * BESIDE_MIN)) } : limits;
  const panelW = panelOpen ? Math.max(bounds.min, Math.min(want ?? Math.round(page.width * (shared ? SHARED_SHARE : DEFAULT_SHARE)), bounds.max)) : 0;
  // The row and the names above it make room for the shared panel through one variable.
  useLayoutEffect(() => {
    const surface = shared ? dock?.closest<HTMLElement>('.agent-surface') : null;
    if (!surface) return undefined;
    surface.style.setProperty('--shared-panel-w', `${panelW}px`);
    return () => { surface.style.removeProperty('--shared-panel-w'); };
  }, [shared, dock, panelW]);

  // The slide: the panel stays drawn through its exit, at the width it had. The motion is decided
  // in the render where the panel opens or closes, so the transition rule, the column's new right
  // and the panel's first draw reach the DOM in ONE commit, whatever opened it (a click, a push
  // from the stream, the browser closing by itself).
  const [motion, setMotion] = useState<Motion>(null);
  const [drawn, setDrawn] = useState(false);
  const [wasOpen, setWasOpen] = useState(panelOpen);
  if (wasOpen !== panelOpen) {
    setWasOpen(panelOpen);
    // The shared panel changes hands or goes: nothing slides through this chat.
    const still = reducedMotion() || place !== 'own';
    if (panelOpen) { setDrawn(true); setMotion(still ? null : 'in'); }
    else if (drawn) { if (still) setDrawn(false); setMotion(still ? null : 'out'); }
  }
  const lastW = useRef(0);
  if (panelOpen) lastW.current = panelW;
  useEffect(() => {
    if (!motion) return undefined;
    const id = setTimeout(() => {
      setMotion(null);
      if (motion === 'out') setDrawn(false);
    }, motion === 'in' ? SLIDE_IN_MS : SLIDE_OUT_MS);
    return () => clearTimeout(id);
  }, [motion]);
  const shownW = panelOpen ? panelW : lastW.current;

  const closeTab = useCallback((id: string) => {
    closedOrder.current = [...closedOrder.current.filter((x) => x !== id), id];
    setClosed((c) => new Set(c).add(id));
    setSelected((s) => (s === id ? null : s));
    setSheetId((s) => (s === id ? null : s));
  }, []);
  const pick = useCallback((id: string) => {
    setClosed((c) => { if (!c.has(id)) return c; const n = new Set(c); n.delete(id); return n; });
    setUnseen((u) => { if (!u.has(id)) return u; const n = new Set(u); n.delete(id); return n; });
    setSelected(id);
    setBrowserOn(false);
    termLeave();
    if (sheetNow.current) setSheetId(id);
  }, [termLeave]);
  const allRef = useRef(all);
  allRef.current = all;
  const show = useCallback((row: RowFiles) => {
    const found = presentationForRow(row, allRef.current);
    if (!found) return;
    if (found.restored) setRestored((r) => [...r.filter((x) => x.id !== found.p.id), found.p]);
    pick(found.p.id);
  }, [pick]);
  const importTarget = useMemo<ImportTarget>(() => ({ kind: 'chat', chat: key }), [key]);
  const call = useCallback(async (body: Record<string, unknown>) => {
    if (body.op === 'input' || body.op === 'navigate' || body.op === 'nav') lastBrowserInput.current = Date.now();
    return postChatBrowser(api, key, body);
  }, [api, key]);
  const showBrowser = useCallback(() => {
    termLeave();
    setBrowserOpen(true);
    setBrowserOn(true);
    setFocusKey((k) => k + 1);
  }, [termLeave]);
  const closeBrowser = useCallback(() => {
    setBrowserOpen(false);
    setBrowserOn(false);
    // Its Chrome closes too, after the agent's call when it is mid-call (D7).
    void call({ op: 'close' });
  }, [call]);

  const sheetP = enabled && sheet && sheetId ? tabsList.find((p) => p.id === sheetId) ?? null : null;

  // The full page is modal (D9): focus goes to its ✕, the chat behind it is inert, and closing it
  // gives focus back to the composer.
  const sheetOpen = !!sheetP;
  useEffect(() => {
    if (!sheetOpen) return undefined;
    const back = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => sheetRef.current?.querySelector<HTMLElement>('[data-testid="present-close"]')?.focus());
    return () => {
      if (back && back.isConnected && !back.closest('.chat-panel-sheet')) back.focus();
      else session.focus();
    };
  }, [sheetOpen, session]);

  // Close everything but the presentation `id` (⌥⌘W, the tab menu), or all of them.
  const closeMany = useCallback((keepId: string | null) => {
    const going = tabsList.filter((p) => p.id !== keepId).map((p) => p.id);
    closedOrder.current = [...closedOrder.current.filter((x) => !going.includes(x)), ...going];
    setClosed((c) => {
      const n = new Set(c);
      for (const id of going) n.add(id);
      return n;
    });
    setSelected(keepId);
  }, [tabsList]);
  const reopen = useCallback((): boolean => {
    const byOrder = [...closedOrder.current].reverse().find((id) => closed.has(id) && all.some((p) => p.id === id));
    const last = (byOrder ? all.find((p) => p.id === byOrder) : undefined) ?? [...all].reverse().find((p) => closed.has(p.id));
    if (!last) return false;
    pick(last.id);
    return true;
  }, [all, closed, pick]);

  // The panel's keys, the Super's own (SuperSurface): ⇧⌘B opens this chat's browser; with focus
  // in the panel, ⌘W closes its shown tab, ⌥⌘W all its presentations, ⇧⌘T reopens the last one
  // closed; ← → move through a presentation's pictures; Esc closes one layer. Caught before the
  // agent surface's own ⌘W (which would close the whole chat).
  const termClose = term.close;
  const keys = useRef({ sideOk, sheetP, browserShown, termShown, active, tabsList, slides, all, closed });
  keys.current = { sideOk, sheetP, browserShown, termShown, active, tabsList, slides, all, closed };
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const host = hostRef.current;
      if (!host) return;
      const k = keys.current;
      const ae = document.activeElement;
      const mine = host.contains(ae) || !!(shared && dock?.contains(ae)) || (ae === document.body && document.querySelectorAll('[data-chat-side-panel]').length === 1);
      if (!mine || pdfReaderTakes(e, ae)) return;
      const inPanel = !!(ae as HTMLElement | null)?.closest?.('.super-page-panel, .chat-panel-sheet');
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      const letter = e.altKey && (e.code === 'KeyW' || e.code === 'KeyT') ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
      if (e.metaKey && e.shiftKey && !e.altKey && e.code === 'KeyB' && k.sideOk) { stop(); showBrowser(); return; }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        // The full page is modal: Esc closes it wherever focus sits in this pane.
        if (k.sheetP) { stop(); closeTab(k.sheetP.id); return; }
        if (!inPanel) return;
        // Esc belongs to the shell while the Terminal tab is shown (vi, less, a prompt).
        if (k.termShown) return;
        stop();
        if (k.browserShown) { if (k.active) setBrowserOn(false); return; }
        if (k.active) closeTab(k.active.id);
        return;
      }
      const shownP = k.sheetP ?? (k.browserShown || k.termShown ? null : k.active);
      if (e.metaKey && !e.ctrlKey && (inPanel || k.sheetP)) {
        if (letter === 'w' && !e.shiftKey) {
          stop();
          if (e.altKey) { closeMany(null); return; }
          if (k.termShown && !k.sheetP) termClose();
          else if (k.browserShown) closeBrowser();
          else if (shownP) closeTab(shownP.id);
          return;
        }
        if (letter === 't' && e.shiftKey && !e.altKey && k.all.some((p) => k.closed.has(p.id))) { stop(); reopen(); return; }
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey && shownP && shownP.cards.length >= 2) {
        if (ae?.tagName === 'IFRAME' || (editableOf(ae) && ((ae as HTMLInputElement).value ?? (ae as HTMLElement).textContent ?? '').trim() !== '')) return;
        if (!inPanel && !k.sheetP && ae !== document.body) return;
        stop();
        const cards = shownP.cards;
        const at = Math.max(0, cards.findIndex((c) => c.path === (k.slides[shownP.id] ?? cards[0].path)));
        const next = cards[stepIndex(at, e.key === 'ArrowRight' ? 1 : -1, cards.length)].path;
        setSlides((s) => ({ ...s, [shownP.id]: next }));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, shared, dock, showBrowser, closeTab, closeBrowser, closeMany, reopen, termClose]);

  const shownId = sheetP?.id ?? (panelOpen && !browserShown && !termShown ? active?.id ?? null : null);
  const isShown = useCallback((id: string) => shownId === id, [shownId]);
  const showTerminal = term.pick;
  const bus = useMemo<ChatPanelBus>(() => ({ hostsBrowser: sideOk, browserLive: frame.has, isShown, show, showBrowser, hostsTerminal: sideOk && termOk, showTerminal }), [sideOk, frame.has, isShown, show, showBrowser, termOk, showTerminal]);

  const tabs: PageTab[] = tabsList.map((p) => ({ key: presentationKey(p.id), kind: 'present', cards: p.cards.map((c) => c.path), ...(unseen.has(p.id) ? { unseen: true } : {}) }));
  const activeKey = !browserShown && !termShown && active ? presentationKey(active.id) : null;
  const model: PanelTabsModel = {
    tabs,
    active: tabs.find((x) => x.key === activeKey) ?? null,
    pick: (k) => { if (k === 'today') return; pick(k.slice(2)); },
    close: (k, scope) => {
      const id = k ? k.slice(2) : active?.id ?? null;
      if (!id) return;
      if (scope === 'one') { closeTab(id); return; }
      closeMany(scope === 'all' ? null : id);
    },
    reopen,
    canReopen: all.some((p) => closed.has(p.id)),
  };
  const nameOf = (tab: PageTab) => tabsList.find((p) => presentationKey(p.id) === tab.key)?.title ?? '';
  const countOf = (tab: PageTab) => { const cards = tabsList.find((p) => presentationKey(p.id) === tab.key)?.cards ?? []; return cards.length === 1 ? cards[0].design?.screens.length ?? 0 : 0; };

  const rect = { x: page.width - shownW, y: 0, width: shownW, height: page.height };
  const panel: PagePanel = {
    rect,
    tabs: { x: rect.x, y: 0, width: shownW, height: PAGE.TABS },
    ids: tabs.map((x) => x.key),
    open: activeKey,
    switch: false,
  };
  const bodyH = Math.max(0, page.height - PAGE.TABS);

  const askAbout = (p: ChatPanelPresentation) => {
    const convId = session.scratchId || session.claudeId;
    if (!convId) return;
    const slide = slides[p.id] ?? p.cards[0].path;
    const c = p.cards.find((x) => x.path === slide) ?? p.cards[0];
    addAttachments(convId, [{ id: nextAttachmentId(), kind: 'file', name: c.title, path: c.path, inline: true, pending: true }]);
    requestAnimationFrame(() => session.focus());
  };
  // Inspect in this chat's Browser tab: the element's chip at this chat's caret (the web card's path).
  const pickFromBrowser = (pick: WebPick) => {
    const convId = session.scratchId || session.claudeId;
    if (!convId) return;
    stageElementChip(vault, convId, pick, 'browser', pick.href);
    requestAnimationFrame(() => session.focus());
  };
  const detach = (p: ChatPanelPresentation) => {
    if (!vault) return;
    const at = Math.max(0, p.cards.findIndex((c) => c.path === (slides[p.id] ?? '')));
    const labels = slideLabels(p.cards.map((c) => c.title));
    void openPresentWindow(vault, `chat:${key}:${p.id}`, {
      name: p.title,
      slides: p.cards.map((c, i) => ({ id: c.path, title: c.title, label: labels[i], path: c.path, ...boardCardFields(c) })),
      pair: !!pairs[p.id],
      at,
    }, () => undefined).then(() => closeTab(p.id)).catch((err) => console.warn('[chat-panel] could not open the presentation window:', err));
  };
  const head: PanelHead | null = active && !browserShown && !termShown ? {
    readOnly: false,
    ask: () => askAbout(active),
    menu: [
      { key: 'detach', label: t('super.tabs.detach'), go: () => detach(active) },
    ],
  } : null;

  // Show in Finder: the shown slide's file on the active tab; another tab only when it holds one card.
  const reveal = {
    fileOf: (k: string) => {
      const p = tabsList.find((x) => presentationKey(x.id) === k);
      if (!p) return null;
      // The picked slide, as the panel draws it (a stored one no longer there: the first). The
      // active tab keeps its slide while Browser or Terminal covers it.
      const path = p.id === active?.id ? (p.cards.find((c) => c.path === slides[p.id]) ?? p.cards[0]).path : p.cards.length === 1 ? p.cards[0].path : null;
      return path ? fileRefOf(path) : null;
    },
    go: (path: string) => {
      setRevealNote(null);
      void revealCardFile(api, path, session.claudeId).then((went) => { if (!went) setRevealNote(t('super.card.revealFailed')); });
    },
  };

  const browserState: PanelBrowserState | null = frame.has ? { state: 'live', url: frame.url, title: frame.title } : null;
  const browserTab: PanelBrowserTab | undefined = sideOk || drawn ? {
    open: showBrowserTab,
    selected: browserShown,
    unseen: false,
    name: frame.has ? tabName({ url: frame.url, title: frame.title }, tr(t, 'super.browser.newTab', 'New tab')) : tr(t, 'super.browser.newTab', 'New tab'),
    onPick: showBrowser,
    onClose: closeBrowser,
    onLeave: () => setBrowserOn(false),
    menu: [
      { key: 'reload', label: tr(t, 'super.browser.reload', 'Reload'), go: () => { void call({ op: 'nav', to: 'reload' }); } },
    ],
    body: <PanelBrowser call={call} superRunning focusKey={focusKey} chat={{ frameKey, state: browserState }} onPick={pickFromBrowser} importTarget={importTarget} />,
  } : undefined;

  const terminalTab: PanelTerminalTab | undefined = sideOk && termOk ? {
    open: showTermTab,
    selected: termShown,
    name: tr(t, 'super.terminal.open', 'Terminal'),
    onPick: term.pick,
    onClose: term.close,
    onLeave: term.leave,
    body: term.session ? <PanelTerminalBody session={term.session} /> : null,
  } : undefined;

  const pairOf = (p: ChatPanelPresentation) => pairs[p.id] ?? p.layout === 'compare';
  const cardBody = active && !browserShown && !termShown ? (
    <PresentationBody p={active} width={shownW} height={bodyH} vault={vault} session={key}
      slide={slides[active.id] ?? active.cards[0].path} pair={pairOf(active)}
      onSlide={(id) => setSlides((s) => ({ ...s, [active.id]: id }))}
      onPair={(on) => setPairs((s) => ({ ...s, [active.id]: on }))} />
  ) : null;

  const onWant = (_slot: PanelSlot, width: number | null, commit: boolean) => {
    setWant(width ?? undefined);
    if (commit) writePanelWant('chat', width);
  };

  const slide = (panelOpen || drawn) && shownW > 0 && place !== 'none' ? (
    <div className="chat-side-slide" data-testid="chat-side-slide">
      <PagePanelView panel={panel} jobs={[]} waiting={0} tabs={model} nameOf={nameOf} countOf={countOf} side="panel" onSide={() => undefined}
        today={null} todayLabel="" head={head} reveal={glass ? undefined : reveal} note={revealNote} pageWidth={page.width} onWant={onWant} detached={[]} onBringBack={() => undefined}
        browser={browserTab} terminal={terminalTab} noToday slot="chat" cardBody={cardBody} />
    </div>
  ) : null;

  return (
    <ChatPanelContext.Provider value={enabled ? bus : null}>
      <div ref={hostRef} className="chat-side-host" data-chat-side-panel={enabled ? 'true' : undefined} data-panel-open={panelOpen ? 'true' : undefined}
        data-motion={motion ?? undefined} style={{ ['--chat-panel-w' as string]: `${shownW}px` }}>
        <div className="chat-side-column" style={{ right: panelOpen && !shared ? panelW : 0 }} inert={sheetOpen || undefined}>
          {children}
        </div>
        {shared && dock ? slide && createPortal(slide, dock) : slide}
        {sheetP && glass && (
          <PhonePresent ref={sheetRef} p={sheetP} vault={vault} session={key}
            slide={slides[sheetP.id] ?? sheetP.cards[0].path} pair={pairOf(sheetP)}
            onSlide={(id) => setSlides((s) => ({ ...s, [sheetP.id]: id }))}
            onPair={(on) => setPairs((s) => ({ ...s, [sheetP.id]: on }))}
            onClose={() => closeTab(sheetP.id)} />
        )}
        {sheetP && !glass && (
          <div ref={sheetRef} className="chat-panel-sheet" data-testid="chat-panel-sheet" role="dialog" aria-modal="true" aria-label={sheetP.title}>
            {sheetP.cards.length < 2 && (
              <div className="chat-panel-sheet-head">
                <button type="button" className="present-bar-x" data-testid="present-close" aria-label={t('super.present.closeLabel')} title={t('super.present.closeLabel')} onClick={() => closeTab(sheetP.id)}>
                  <CloseGlyph size={20} />
                </button>
                <span className="present-bar-name" title={sheetP.title}>{sheetP.title}</span>
              </div>
            )}
            <div className="chat-panel-sheet-body">
              {sheetP.cards.length >= 2 ? (
                <PresentationBody p={sheetP} width={size.width} height={size.height} vault={vault} session={key} phone
                  slide={slides[sheetP.id] ?? sheetP.cards[0].path} pair={pairOf(sheetP)}
                  onSlide={(id) => setSlides((s) => ({ ...s, [sheetP.id]: id }))}
                  onPair={(on) => setPairs((s) => ({ ...s, [sheetP.id]: on }))}
                  onClose={() => closeTab(sheetP.id)} />
              ) : (
                <section className="chat-panel-slide" data-testid="chat-panel-slide" data-path={sheetP.cards[0].path}>
                  <DocumentReader path={sheetP.cards[0].path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions shown={sheetP.cards[0]} />
                </section>
              )}
            </div>
          </div>
        )}
      </div>
    </ChatPanelContext.Provider>
  );
}
