import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { tr } from '../../../lib/assignToAgent';
import { agentFileUrl } from '../../../api/client';
import { openPresentWindow } from '../../../lib/desktop';
import { useIsMobile } from '../../../hooks/useIsMobile';
import type { PanelBrowserState } from '../../../lib/chatProtocol';
import { DocumentReader } from '../../appLink/DocumentReader';
import type { ChatSession } from '../chatSession';
import { PagePanelView, type PanelBrowserTab, type PanelHead, type PanelTabsModel } from '../super/PagePanelView';
import { PanelBrowser, tabName } from '../super/PanelBrowser';
import { CloseGlyph, PresentBar, PresentThumbs, type Slide } from '../super/PresentTabParts';
import { PAGE, panelBounds, type PagePanel } from '../super/superPage';
import type { PageTab } from '../super/presentTabs';
import { readPanelWant, writePanelWant, type PanelSlot } from '../super/panelWidthStore';
import { readBrowserLive, subscribeBrowserLive } from './browserLiveStore';
import { addAttachments, nextAttachmentId } from './composerScratch';
import {
  fetchChatPanel, postChatBrowser, readChatPanel, readClosed, subscribeChatPanel, writeClosed,
  type ChatPanelPresentation, type ChatPanelStage,
} from './chatPanelStore';
import '../super/TodayColumn.css';
import './ChatSidePanel.css';

/**
 * A normal chat's right panel (task normal-sohbet-super-in-sag-panelini-paylasir): what its agent
 * presented (`dreamcontext present`) and its live browser, beside the chat in the Super page's
 * own panel component (PagePanelView, plan D1).
 *
 * Desktop (D5): the chat keeps at least 440 px, the panel at least 300 and 55 % by default, its
 * width remembered on this Mac in its own slot. A pane narrower than 760 px, or the phone (D9),
 * shows a presentation as a full page with one ✕ instead, and the browser stays inside its step.
 * A new presentation becomes the shown tab (D6) unless he used the Browser tab in the last 10 s.
 * Closing the last tab gives the chat its full width back (D7).
 */

const NARROW_PX = 760;
const BROWSER_BUSY_MS = 10_000;
const DEFAULT_SHARE = 0.55;

/** What a transcript row and the browser step ask of the panel around them. */
export interface ChatPanelBus {
  /** The panel can host the live browser here (a desktop pane wide enough for it). */
  hostsBrowser: boolean;
  /** Show a presentation again (its row's Show). */
  show: (id: string) => void;
  /** Bring the Browser tab forward (the browser step's Show). */
  showBrowser: () => void;
}

const ChatPanelContext = createContext<ChatPanelBus | null>(null);
export function useChatPanelBus(): ChatPanelBus | null {
  return useContext(ChatPanelContext);
}

const presentationKey = (id: string) => `c:${id}`;

/** The presentation's pictures as the bar, the strip and the viewers read them. */
function slidesOf(p: ChatPanelPresentation, vault: string | null, session: string): Slide[] {
  return p.cards.map((c) => ({
    id: c.path,
    label: c.title,
    title: c.title,
    ...(c.kind === 'image' ? { thumb: agentFileUrl(vault, c.path, { raw: true, session }) } : { glyph: c.kind === 'pdf' ? 'PDF' : c.kind === 'video' ? '▶' : c.kind === 'board' ? '◇' : '▤' }),
  }));
}

function useStage(key: string): ChatPanelStage | null {
  const [s, setS] = useState<ChatPanelStage | null>(() => readChatPanel(key));
  useEffect(() => { setS(readChatPanel(key)); return subscribeChatPanel(key, setS); }, [key]);
  return s;
}

function useHasFrame(key: string): { has: boolean; url: string; title: string } {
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
  const slides = useMemo(() => slidesOf(p, vault, session), [p, vault, session]);
  const n = slides.length;
  const at = Math.max(0, slides.findIndex((s) => s.id === slide));
  const multi = n >= 2;
  const showsBar = multi || !!phone;
  const barH = showsBar ? PAGE.BAR : 0;
  const stripH = multi ? (phone ? PAGE.THUMBS_PHONE : PAGE.THUMBS) : 0;
  const navH = phone && multi ? 56 : 0;
  const shown = pair && multi ? slides.slice(at, at + 2).map((s) => s.id) : [slides[at]?.id ?? slides[0].id];
  if (pair && multi && shown.length < 2) shown.unshift(slides[at - 1].id);
  const step = (d: -1 | 1) => onSlide(slides[(at + d + n) % n].id);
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
              <DocumentReader path={c.path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions />
            </section>
          ) : null;
        })}
      </div>
      {navH > 0 && (
        <div className="chat-panel-phone-nav" style={{ top: barH + bodyH, height: navH }}>
          <button type="button" className="present-bar-step" data-testid="present-prev" aria-label="‹" onClick={() => step(-1)}>‹</button>
          <span className="chat-panel-phone-label">{slides[at]?.label}</span>
          <button type="button" className="present-bar-step" data-testid="present-next" aria-label="›" onClick={() => step(1)}>›</button>
        </div>
      )}
      {multi && (
        <PresentThumbs rect={{ x: 0, y: height - stripH, width, height: stripH }} slides={slides} shown={shown} onPick={onSlide} phone={phone} />
      )}
    </div>
  );
}

export function ChatSidePanel({ session, enabled, children }: { session: ChatSession; enabled: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const api = useApi();
  const vault = useVaultId().vault ?? null;
  const key = session.claudeId;
  const frameKey = session.id;
  const stage = useStage(key);
  const frame = useHasFrame(frameKey);
  const isMobile = useIsMobile();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [closed, setClosed] = useState<Set<string>>(() => readClosed(key));
  const [selected, setSelected] = useState<string | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserOn, setBrowserOn] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [slides, setSlides] = useState<Record<string, string>>({});
  const [pairs, setPairs] = useState<Record<string, boolean>>({});
  const [want, setWant] = useState<number | undefined>(() => readPanelWant().chat);
  // The phone and a narrow pane show one presentation as a full page: only one that just arrived, or one he asked for with Show (never an old one when the chat opens).
  const [sheetId, setSheetId] = useState<string | null>(null);
  const lastBrowserInput = useRef(0);
  const seen = useRef<Set<string> | null>(null);
  const seenBrowserAt = useRef<number | null>(null);
  const hadFrame = useRef(frame.has);

  // The stage after a mount or a reconnect; pushes keep it current after that (C5).
  useEffect(() => { if (enabled && key) void fetchChatPanel(api, key); }, [api, key, enabled]);
  useEffect(() => { setClosed(readClosed(key)); seen.current = null; seenBrowserAt.current = null; }, [key]);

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

  const sheet = isMobile || (size.width > 0 && size.width < NARROW_PX);
  const tabsList = useMemo(() => (stage?.presentations ?? []).filter((p) => !closed.has(p.id)), [stage, closed]);
  const usingBrowser = () => browserOn && Date.now() - lastBrowserInput.current < BROWSER_BUSY_MS;

  // D6: a presentation that arrives becomes the shown tab, unless he is using the browser.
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
        if (!usingBrowser()) { setSelected(newest.id); setBrowserOn(false); setSheetId(newest.id); }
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

  // D4: the agent's first browser call opens the Browser tab and brings it forward (what it does is
  // the news); its browser closing takes it away.
  useEffect(() => {
    if (frame.has && !hadFrame.current) {
      setBrowserOpen(true);
      setBrowserOn(true);
    }
    if (!frame.has && hadFrame.current) { setBrowserOpen(false); setBrowserOn(false); }
    hadFrame.current = frame.has;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame.has]);

  useEffect(() => { writeClosed(key, closed, stage); }, [key, closed, stage]);

  const active = tabsList.find((p) => p.id === selected) ?? tabsList[tabsList.length - 1] ?? null;
  const sideOk = enabled && !sheet && size.width > 0;
  const showBrowserTab = sideOk && browserOpen;
  const panelOpen = sideOk && (tabsList.length > 0 || showBrowserTab);
  const bounds = panelBounds(size.width);
  const panelW = panelOpen ? Math.max(bounds.min, Math.min(want ?? Math.round(size.width * DEFAULT_SHARE), bounds.max)) : 0;

  const closeTab = useCallback((id: string) => {
    setClosed((c) => new Set(c).add(id));
    setSelected((s) => (s === id ? null : s));
    setSheetId((s) => (s === id ? null : s));
  }, []);
  const show = useCallback((id: string) => {
    setClosed((c) => { if (!c.has(id)) return c; const n = new Set(c); n.delete(id); return n; });
    setSelected(id);
    setBrowserOn(false);
    setSheetId(id);
  }, []);
  const call = useCallback(async (body: Record<string, unknown>) => {
    if (body.op === 'input' || body.op === 'navigate' || body.op === 'nav') lastBrowserInput.current = Date.now();
    return postChatBrowser(api, key, body);
  }, [api, key]);
  const showBrowser = useCallback(() => {
    setBrowserOpen(true);
    setBrowserOn(true);
    setFocusKey((k) => k + 1);
  }, []);
  const closeBrowser = useCallback(() => {
    setBrowserOpen(false);
    setBrowserOn(false);
    // Its Chrome closes too, after the agent's call when it is mid-call (D7).
    void call({ op: 'close' });
  }, [call]);

  const sheetP = enabled && sheet && sheetId ? tabsList.find((p) => p.id === sheetId) ?? null : null;

  // ⇧⌘B opens this chat's browser; Esc closes one layer (the sheet, or the panel's shown tab).
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const host = hostRef.current;
      if (!host) return;
      const mine = host.contains(document.activeElement) || (document.activeElement === document.body && document.querySelectorAll('[data-chat-side-panel]').length === 1);
      if (!mine) return;
      if (e.key.toLowerCase() === 'b' && e.metaKey && e.shiftKey && sideOk) { e.preventDefault(); showBrowser(); return; }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        const inPanel = (document.activeElement as HTMLElement | null)?.closest?.('.super-page-panel, .chat-panel-sheet');
        if (!inPanel) return;
        e.preventDefault();
        if (sheetP) { closeTab(sheetP.id); return; }
        if (browserOn) { setBrowserOn(false); return; }
        if (active) closeTab(active.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, sideOk, sheet, active, sheetP, browserOn, showBrowser, closeTab]);

  const bus = useMemo<ChatPanelBus>(() => ({ hostsBrowser: sideOk, show, showBrowser }), [sideOk, show, showBrowser]);

  const tabs: PageTab[] = tabsList.map((p) => ({ key: presentationKey(p.id), kind: 'present', cards: p.cards.map((c) => c.path) }));
  const activeKey = !browserOn && active ? presentationKey(active.id) : null;
  const model: PanelTabsModel = {
    tabs,
    active: tabs.find((x) => x.key === activeKey) ?? null,
    pick: (k) => { if (k === 'today') return; setBrowserOn(false); setSelected(k.slice(2)); },
    close: (k, scope) => {
      if (!k) return;
      const id = k.slice(2);
      if (scope === 'one') { closeTab(id); return; }
      setClosed((c) => {
        const n = new Set(c);
        for (const p of tabsList) if (scope === 'all' || p.id !== id) n.add(p.id);
        return n;
      });
      if (scope === 'all') setSelected(null); else setSelected(id);
    },
    reopen: () => {
      const last = [...(stage?.presentations ?? [])].reverse().find((p) => closed.has(p.id));
      if (!last) return false;
      show(last.id);
      return true;
    },
    canReopen: (stage?.presentations ?? []).some((p) => closed.has(p.id)),
  };
  const nameOf = (tab: PageTab) => tabsList.find((p) => presentationKey(p.id) === tab.key)?.title ?? '';

  const rect = { x: size.width - panelW, y: 0, width: panelW, height: size.height };
  const panel: PagePanel = {
    rect,
    tabs: { x: rect.x, y: 0, width: panelW, height: PAGE.TABS },
    ids: tabs.map((x) => x.key),
    open: activeKey,
    switch: false,
  };
  const bodyH = Math.max(0, size.height - PAGE.TABS);

  const askAbout = (p: ChatPanelPresentation) => {
    const convId = session.scratchId || session.claudeId;
    if (!convId) return;
    const slide = slides[p.id] ?? p.cards[0].path;
    const c = p.cards.find((x) => x.path === slide) ?? p.cards[0];
    addAttachments(convId, [{ id: nextAttachmentId(), kind: 'file', name: c.title, path: c.path, inline: true, pending: true }]);
    requestAnimationFrame(() => session.focus());
  };
  const detach = (p: ChatPanelPresentation) => {
    if (!vault) return;
    const at = Math.max(0, p.cards.findIndex((c) => c.path === (slides[p.id] ?? '')));
    void openPresentWindow(vault, `chat:${key}:${p.id}`, {
      name: p.title,
      slides: p.cards.map((c) => ({ id: c.path, title: c.title, label: c.title, path: c.path })),
      pair: !!pairs[p.id],
      at,
    }, () => undefined).then(() => closeTab(p.id)).catch((err) => console.warn('[chat-panel] could not open the presentation window:', err));
  };
  const head: PanelHead | null = active && !browserOn ? {
    readOnly: false,
    ask: () => askAbout(active),
    menu: [
      { key: 'detach', label: t('super.tabs.detach'), go: () => detach(active) },
    ],
  } : null;

  const browserState: PanelBrowserState | null = frame.has ? { state: 'live', url: frame.url, title: frame.title } : null;
  const browserTab: PanelBrowserTab | undefined = sideOk ? {
    open: showBrowserTab,
    selected: browserOn && showBrowserTab,
    unseen: false,
    name: frame.has ? tabName({ url: frame.url, title: frame.title }, tr(t, 'super.browser.newTab', 'New tab')) : tr(t, 'super.browser.newTab', 'New tab'),
    onPick: showBrowser,
    onClose: closeBrowser,
    onLeave: () => setBrowserOn(false),
    menu: [
      { key: 'reload', label: tr(t, 'super.browser.reload', 'Reload'), go: () => { void call({ op: 'nav', to: 'reload' }); } },
    ],
    body: <PanelBrowser call={call} superRunning focusKey={focusKey} chat={{ frameKey, state: browserState }} />,
  } : undefined;

  const cardBody = active && !browserOn ? (
    <PresentationBody p={active} width={panelW} height={bodyH} vault={vault} session={key}
      slide={slides[active.id] ?? active.cards[0].path} pair={!!pairs[active.id] || (active.layout === 'compare' && pairs[active.id] === undefined)}
      onSlide={(id) => setSlides((s) => ({ ...s, [active.id]: id }))}
      onPair={(on) => setPairs((s) => ({ ...s, [active.id]: on }))} />
  ) : null;

  const onWant = (_slot: PanelSlot, width: number | null, commit: boolean) => {
    setWant(width ?? undefined);
    if (commit) writePanelWant('chat', width);
  };

  // The phone and a narrow pane (D5, D9): the shown presentation as a full page with one ✕.
  // (sheetP is computed above, before the keys.)

  return (
    <ChatPanelContext.Provider value={enabled ? bus : null}>
      <div ref={hostRef} className="chat-side-host" data-chat-side-panel={enabled ? 'true' : undefined} data-panel-open={panelOpen ? 'true' : undefined}>
        <div className="chat-side-column" style={{ right: panelOpen ? panelW : 0 }}>
          {children}
        </div>
        {panelOpen && (
          <PagePanelView panel={panel} jobs={[]} waiting={0} tabs={model} nameOf={nameOf} side="panel" onSide={() => undefined}
            today={null} todayLabel="" head={head} pageWidth={size.width} onWant={onWant} detached={[]} onBringBack={() => undefined}
            browser={browserTab} noToday slot="chat" cardBody={cardBody} />
        )}
        {sheetP && (
          <div className="chat-panel-sheet" data-testid="chat-panel-sheet" role="dialog" aria-label={sheetP.title}>
            {sheetP.cards.length < 2 && (
              <div className="chat-panel-sheet-head">
                <button type="button" className="present-bar-x" data-testid="present-close" aria-label={t('super.present.closeLabel')} title={t('super.present.closeLabel')} onClick={() => closeTab(sheetP.id)}>
                  <CloseGlyph size={18} />
                </button>
                <span className="present-bar-name" title={sheetP.title}>{sheetP.title}</span>
              </div>
            )}
            <div className="chat-panel-sheet-body">
              {sheetP.cards.length >= 2 ? (
                <PresentationBody p={sheetP} width={size.width} height={size.height} vault={vault} session={key} phone
                  slide={slides[sheetP.id] ?? sheetP.cards[0].path} pair={!!pairs[sheetP.id]}
                  onSlide={(id) => setSlides((s) => ({ ...s, [sheetP.id]: id }))}
                  onPair={(on) => setPairs((s) => ({ ...s, [sheetP.id]: on }))}
                  onClose={() => closeTab(sheetP.id)} />
              ) : (
                <section className="chat-panel-slide" data-testid="chat-panel-slide" data-path={sheetP.cards[0].path}>
                  <DocumentReader path={sheetP.cards[0].path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions />
                </section>
              )}
            </div>
          </div>
        )}
      </div>
    </ChatPanelContext.Provider>
  );
}
