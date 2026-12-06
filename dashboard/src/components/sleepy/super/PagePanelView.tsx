import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { tr } from '../../../lib/assignToAgent';
import { PAGE, panelBounds, type PagePanel } from './superPage';
import { JobRing, type TodayJob } from './TodayJobs';
import type { PageTabs } from './usePageTabs';
import type { PageTab } from './presentTabs';
import { CloseGlyph, DetachGlyph, DetachedLine, StackGlyph, TabMenu, type TabMenuItem } from './PresentTabParts';
import { dragWidth, stepWidth, type PanelSlot } from './panelWidthStore';
import { revealKey } from './panelActions';

/** What the tab row reads of a tab model: the Super's PageTabs fits, and so does a normal chat's. */
export type PanelTabsModel = Pick<PageTabs, 'tabs' | 'active' | 'pick' | 'close' | 'reopen' | 'canReopen'>;

/** The shown card's actions at the right of the tab row (C13): its only header. */
export interface PanelHead {
  /** A job's chat is read-only here: a small tag says so. */
  readOnly: boolean;
  ask: () => void;
  full?: () => void;
  menu: TabMenuItem[];
}

const AskGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
  </svg>
);
export const TerminalGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2" y="3" width="12" height="10" rx="2" />
    <path d="m5 6.5 2 1.5-2 1.5M8.5 10h2.5" />
  </svg>
);
export const GlobeGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75M8 2.25C6.4 3.85 5.6 5.75 5.6 8s.8 4.15 2.4 5.75" />
  </svg>
);

/** The Browser tab (UX 6): the panel's own Chrome, opened by the globe or ⇧⌘B. */
export interface PanelBrowserTab {
  /** The tab is in the row. */
  open: boolean;
  /** The tab is the one shown. */
  selected: boolean;
  /** The Super used it while the tab was not shown (C11). */
  unseen: boolean;
  /** The page's title, else "New tab". */
  name: string;
  /** The globe, or a click on the tab. */
  onPick: () => void;
  onClose: () => void;
  /** Today or a card tab was picked: the Browser tab stops being shown. */
  onLeave: () => void;
  /** Its ⋯ (D8): Open in Chrome, Copy link, Reload. */
  menu: TabMenuItem[];
  body: ReactNode;
}

/** The Terminal tab (owner 3 Dec): a shell in the panel, opened by the button beside the globe. */
export interface PanelTerminalTab {
  open: boolean;
  selected: boolean;
  name: string;
  /** The button, or a click on the tab: opens the shell the first time, shows it after. */
  onPick: () => void;
  onClose: () => void;
  /** Another tab was picked: the terminal stops being shown (its shell keeps running). */
  onLeave: () => void;
  body: ReactNode;
}

const BROWSER_MENU = '\u0000browser';

/** Today's own glyph while nothing runs (a day page). */
const TodayGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v2.5M10.5 2v2.5" />
  </svg>
);
/** A tab whose card kind is not known here (a normal chat's presentation). */
const PageGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 2.5h5.5L12.5 5.5v8H4z" /><path d="M9.5 2.5v3h3" />
  </svg>
);
const LockGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

/** The least of a cut name a tab keeps (px, about 12 characters), and the widest a tab grows. */
const NAME_FLOOR = 88;
const TAB_MAX = 280;

/**
 * The tab row's measured widths, as a browser's tabs have them (owner 6 Dec: names cut to two
 * letters): every tab is as wide as its name while there is room, the widest give way first, none
 * goes under a readable name (NAME_FLOOR), and past that the row scrolls. The floor is the NAME's:
 * the glyph, count and × are added on top of it. A name is faded at its end only when it is cut;
 * an overflowing row draws its end's buttons closer. React never owns these styles or attributes.
 */
/** Tabs wait past the row's right edge: the soft fade at the end's left (and its arrow) shows. */
function markMore(row: HTMLElement) {
  if (row.scrollLeft + row.clientWidth < row.scrollWidth - 1) row.setAttribute('data-more', 'true');
  else row.removeAttribute('data-more');
}

function fitTabs(row: HTMLElement) {
  row.removeAttribute('data-tight');
  const wraps = [...row.querySelectorAll<HTMLElement>('.super-page-tabwrap:not([data-today])')];
  for (const w of wraps) Object.assign(w.style, { flex: 'none', minWidth: '0', maxWidth: 'none' });
  const sizes = wraps.map((w) => ({ tab: w.offsetWidth, name: w.querySelector<HTMLElement>('.super-page-tab-name')?.scrollWidth ?? 0 }));
  wraps.forEach((w, i) => {
    const { tab, name } = sizes[i];
    const max = Math.min(tab + 1, TAB_MAX);
    // Not laid out (a hidden panel): the stylesheet's own widths stand until the row is measured.
    Object.assign(w.style, { flex: '', minWidth: tab ? `${Math.min(max, tab - Math.max(0, name - NAME_FLOOR))}px` : '', maxWidth: tab ? `${max}px` : '' });
  });
  if (row.scrollWidth > row.clientWidth + 1) row.setAttribute('data-tight', 'true');
  markMore(row);
  for (const el of row.querySelectorAll<HTMLElement>('.super-page-tab-name')) {
    if (el.scrollWidth > el.clientWidth + 1) el.setAttribute('data-cut', 'true');
    else el.removeAttribute('data-cut');
  }
}

const FullGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </svg>
);

/**
 * The page's right side (Yön 2): Today's column, or a tab panel when something is open beside the
 * chat ("Today · <name>", Claude Artifacts). The Today tab keeps the live ring and the pink dot.
 * The card itself is drawn by the stage loop at the panel's body rect; this draws the tab row,
 * Today, and the line between chat and panel that he drags (C15). The tab row is the ONE header
 * (task super-sag-panel): Today's actions while Today is selected, the shown card's otherwise.
 * In the one-column form (the phone) a "Chat · Today" switch picks the side.
 *
 * ONE panel for two surfaces (task normal-sohbet-super-in-sag-panelini-paylasir, plan D1): a
 * normal chat draws the same component with `noToday` (no Today tab: the agenda stays the
 * Super's), its own width `slot`, and the shown presentation as `cardBody` (it has no stage loop
 * drawing cards at the body rect).
 */
export function PagePanelView({ panel, jobs, waiting, tabs, nameOf, glyphOf, side, onSide, today, todayLabel, todayActions, terminal, head, reveal, note, pageWidth, onWant, onDetach, detached, onBringBack, browser, noToday, slot: slotOverride, cardBody }: {
  /** The Browser tab; absent where the panel has no browser (the phone, a browser dashboard). */
  browser?: PanelBrowserTab;
  /** A normal chat's panel: no Today tab, and the row's end shows the shown tab's actions. */
  noToday?: boolean;
  /** The width slot the divider stores to; absent = Today's or a card's (the Super page). */
  slot?: PanelSlot;
  /** The shown card tab's body, drawn by the panel itself (a normal chat). */
  cardBody?: ReactNode;
  onDetach?: (tab: PageTab) => void;
  detached: readonly { key: string; name: string }[];
  onBringBack: (key: string) => void;
  panel: PagePanel;
  jobs: readonly TodayJob[];
  waiting: number;
  /** The tab row's model: the Super's usePageTabs, or a normal chat's own (only what the row reads). */
  tabs: PanelTabsModel;
  nameOf: (tab: PageTab) => string;
  /** The tab's kind glyph (its first card's), drawn at its left; absent = a page glyph. */
  glyphOf?: (tab: PageTab) => string | undefined;
  side: 'chat' | 'panel';
  onSide: (side: 'chat' | 'panel') => void;
  today: ReactNode;
  /** "Today", or the day shown while he looks at another one (D1). */
  todayLabel: string;
  /** The Terminal tab and the button beside the globe. Absent: no button. */
  terminal?: PanelTerminalTab;
  /** Search, another day and + (TodayTabActions), drawn while Today is selected. */
  todayActions?: ReactNode;
  /** The shown card's actions, or null (Today, or nothing on record). */
  head?: PanelHead | null;
  /** The file a tab shows (its shown card), and the way to show it in the file manager. */
  reveal?: { fileOf: (key: string) => string | null; go: (path: string) => void };
  /** A short note in the panel (a board edited here went from disk). */
  note?: string | null;
  /** The page's width (the plan's): the divider's bounds come from it. */
  pageWidth: number;
  /** A width dragged or stepped (`commit` = store it), or null = back to the default. */
  onWant?: (slot: PanelSlot, width: number | null, commit: boolean) => void;
}) {
  const { t } = useI18n();
  const r = panel.rect;
  const live = jobs.length > 0;
  const [menu, setMenu] = useState<{ key: string; at: { x: number; y: number }; card?: boolean; row?: boolean } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const termOn = !!terminal?.open && !!terminal.selected;
  const browserOn = !!browser?.selected && !termOn;
  // While the Browser or Terminal tab is shown no card tab is (its card waits behind its tab).
  const activeKey = browserOn || termOn ? null : tabs.active?.key ?? null;
  const pick = (key: string) => { browser?.onLeave(); terminal?.onLeave(); tabs.pick(key); };
  // The two panel-own tabs take turns: showing one steps the other back.
  const pickBrowser = () => { terminal?.onLeave(); browser?.onPick(); };
  const pickTerminal = () => { browser?.onLeave(); terminal?.onPick(); };
  // The selected tab stays in view: the row scrolls sideways when tabs outgrow it, and a scroll
  // left over from a tab since closed (or a narrower window) must never cut the one shown.
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const selKey = termOn ? "t:panel" : browserOn ? "b:panel" : activeKey ?? "today";
  useEffect(() => {
    const row = tabsRef.current;
    const el = row?.querySelector<HTMLElement>("[role=tab][aria-selected=true]");
    if (!row || !el) return;
    // Only the row scrolls: scrollIntoView would also scroll every clipped ancestor sideways (a
    // chat's side host mid-slide, its panel still off to the right) and leave the page shifted.
    // Measured in the row's own frame, so it holds whatever the row's positioning.
    const cs = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    const tab = el.getBoundingClientRect();
    const end = row.querySelector<HTMLElement>(".super-page-tabs-end")?.offsetWidth ?? 0;
    const left = tab.left - box.left + row.scrollLeft - (parseFloat(cs.paddingLeft) || 0);
    const right = tab.right - box.left + row.scrollLeft + end;
    if (left < row.scrollLeft) row.scrollLeft = Math.max(0, left);
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }, [selKey, r.width]);
  // Tab widths and name fades are measured (fitTabs).
  const fitKey = tabs.tabs.map((x) => `${x.key}\u0001${nameOf(x)}`).join('\u0002') + `|${tabs.tabs.map((x) => x.cards.length).join()}|${selKey}|${browser?.open ? browser.name : ''}|${terminal?.open ? terminal.name : ''}|${todayLabel}`;
  useLayoutEffect(() => {
    const row = tabsRef.current;
    if (!row) return;
    fitTabs(row);
    // A web font arriving late changes how wide the names are.
    let mounted = true;
    void document.fonts?.ready.then(() => { if (mounted) fitTabs(row); });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fitTabs(row));
    ro?.observe(row);
    // A mouse's vertical wheel moves the row sideways (a trackpad's own sideways scroll stands).
    // Non-passive: it is cancelled only while the row has somewhere to go that way.
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.ctrlKey) return;
      const to = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, row.scrollLeft + e.deltaY));
      if (to === row.scrollLeft) return;
      e.preventDefault();
      row.scrollLeft = to;
    };
    const onScroll = () => markMore(row);
    row.addEventListener('wheel', onWheel, { passive: false });
    row.addEventListener('scroll', onScroll, { passive: true });
    return () => { mounted = false; ro?.disconnect(); row.removeEventListener('wheel', onWheel); row.removeEventListener('scroll', onScroll); };
  }, [fitKey, r.width]);
  const tabItems = (key: string): TabMenuItem[] => [
    { key: 'close', label: t('super.tabs.close'), keys: '⌘W', go: () => tabs.close(key, 'one') },
    { key: 'others', label: t('super.tabs.closeOthers'), disabled: tabs.tabs.length < 2, go: () => tabs.close(key, 'others') },
    { key: 'all', label: t('super.tabs.closeAll'), keys: '⌥⌘W', go: () => tabs.close(key, 'all') },
    { key: 'reopen', label: t('super.tabs.reopen'), keys: '⇧⌘T', sep: true, disabled: !tabs.canReopen, go: () => { tabs.reopen(); } },
    ...(() => {
      const tab = tabs.tabs.find((x) => x.key === key);
      return onDetach && tab?.kind === 'present' ? [{ key: 'detach', label: t('super.tabs.detach'), sep: true, go: () => onDetach(tab) }] : [];
    })(),
  ];
  // Show in Finder (a tab that shows a project file), then the card's own items (To Others, Open
  // in its page, End session, Open stage), then the tab's. The ⋯ and the right click both.
  // `row`: the row's own ⋯ (Today or Terminal shown) is about no shown file.
  const menuItems = (key: string, card?: boolean, row?: boolean): TabMenuItem[] => {
    const path = row ? null : reveal?.fileOf(key) ?? null;
    const show: TabMenuItem[] = reveal && path ? [{ key: 'reveal', label: t(revealKey()), go: () => reveal.go(path) }] : [];
    const own = [...show, ...(card && head ? head.menu : [])];
    const rest = tabItems(key);
    return own.length ? [...own, { ...rest[0], sep: true }, ...rest.slice(1)] : rest;
  };

  // The divider (C15, D17): the panel's left border, dragged live, stored on release only.
  const slot: PanelSlot = slotOverride ?? (panel.open === null ? 'today' : 'card');
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<{ right: number } | null>(null);
  const bounds = panelBounds(pageWidth);
  const showDivider = !panel.switch && r.width > 0 && !!onWant;
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !onWant) return;
    e.preventDefault();
    const host = (e.currentTarget.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    dragRef.current = { right: host ? host.left + pageWidth : r.x + r.width };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(r.width);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !onWant) return;
    const w = dragWidth(pageWidth, dragRef.current.right, e.clientX);
    setDrag(w);
    onWant(slot, w, false);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !onWant) return;
    const w = dragWidth(pageWidth, dragRef.current.right, e.clientX);
    dragRef.current = null;
    setDrag(null);
    onWant(slot, w, true);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onWant) return;
    const w = stepWidth(pageWidth, r.width, e.key);
    if (w === null) return;
    e.preventDefault();
    onWant(slot, w, true);
  };

  // The phone's presentation is a full page with its own ✕ (PresentBar): no panel chrome over it.
  if (panel.full) return null;
  const todaySelected = !noToday && !browserOn && !termOn && activeKey === null;
  // Option A (owner 3 Dec): a job's chat says it is read-only in a thin line above the body, not
  // in its tab. On the Super page the stage draws the card below it (planPage's band rect).
  // One rule per surface: the Super page follows planPage's band (it moved the card for it), a
  // normal chat, whose body flows under the row, follows the card's read-only flag.
  const showBand = !todaySelected && !browserOn && !termOn && !!activeKey && (cardBody !== undefined ? !!head?.readOnly : !!panel.band);
  return (
    <>
      {panel.switch && (
        <div className="super-page-switch" role="group" data-testid="super-page-switch" style={{ left: 12, right: 12, top: 8, height: PAGE.SWITCH - 16 }}>
          <button type="button" aria-pressed={side === 'chat'} onClick={() => onSide('chat')}>{t('super.today.chat')}</button>
          <button type="button" aria-pressed={side === 'panel'} data-testid="super-page-switch-today" onClick={() => onSide('panel')}>
            {live && <JobRing />}
            {todayLabel}
            {(waiting > 0 || tabs.tabs.some((x) => x.queued || x.unseen)) && <span className="super-page-tab-dot" aria-hidden />}
          </button>
        </div>
      )}
      {r.width > 0 && (
        <aside className="super-page-panel" data-testid="super-page-panel" data-page-side="panel" data-phone={panel.switch ? 'true' : undefined} data-dragging={drag !== null ? 'true' : undefined}
          style={{ left: r.x, top: r.y, width: r.width, height: panel.open === null || browserOn || termOn || (cardBody !== undefined && activeKey) ? r.height : (panel.tabs?.height ?? 0) + (showBand ? (panel.band?.height ?? 0) : 0) }}>
          {panel.tabs && (
            <div ref={tabsRef} className="super-page-tabs" role="tablist" data-testid="super-page-tabs">
              {!noToday && (
              <span className="super-page-tabwrap" role="presentation" data-today="true" data-active={todaySelected ? 'true' : undefined}>
                <button type="button" role="tab" className="super-page-tab" aria-selected={todaySelected} title={todayLabel} data-testid="super-page-tab-today" data-day={todayLabel !== t('super.today.title') ? 'other' : undefined} onClick={() => pick('today')}>
                  <span className="super-page-tab-ico">
                    {live ? <JobRing /> : <TodayGlyph />}
                    {waiting > 0 && <span className="super-page-tab-dot" aria-hidden />}
                  </span>
                  <span className="super-page-tab-name">{todayLabel}</span>
                </button>
              </span>
              )}
              {tabs.tabs.map((tab) => {
                const name = nameOf(tab);
                return (
                  <span key={tab.key} className="super-page-tabwrap" role="presentation" data-active={activeKey === tab.key ? 'true' : undefined}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ key: tab.key, at: { x: e.clientX, y: e.clientY } }); }}
                    onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); tabs.close(tab.key, 'one'); } }}>
                    <button type="button" role="tab" className="super-page-tab" aria-selected={activeKey === tab.key} title={name} data-testid="super-page-tab" aria-description={activeKey === tab.key && head?.readOnly ? t('super.focus.readOnly') : undefined}
                      data-card={tab.cards[0]} data-kind={tab.kind} data-queued={tab.queued ? 'true' : undefined} onClick={() => pick(tab.key)}>
                      <span className="super-page-tab-ico super-page-tab-glyph">
                        {tab.kind === 'present' && tab.cards.length >= 2 ? <StackGlyph /> : glyphOf ? <span className="super-page-tab-kind" aria-hidden>{glyphOf(tab)}</span> : <PageGlyph />}
                        {(tab.queued || tab.unseen) && <span className={`super-page-tab-dot${tab.queued ? "" : " super-page-tab-dot--new"}`} data-testid="super-page-tab-dot" aria-hidden />}
                      </span>
                      <span className="super-page-tab-name">{name}</span>
                      {tab.kind === 'present' && tab.cards.length >= 2 && <span className="super-page-tab-count" data-testid="super-page-tab-count">{tab.cards.length}</span>}
                    </button>
                    <button type="button" className="super-page-tab-x" aria-label={`${t('super.tabs.close')}: ${name}`} title={t('super.tabs.close')} data-testid="super-page-tab-close" onClick={() => tabs.close(tab.key, 'one')}>
                      <CloseGlyph size={14} />
                    </button>
                  </span>
                );
              })}
              {browser?.open && (
                <span className="super-page-tabwrap" role="presentation" data-active={browserOn ? 'true' : undefined}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); browser.onClose(); } }}>
                  <button type="button" role="tab" className="super-page-tab" aria-selected={browserOn} title={browser.name} data-testid="super-page-tab-browser" data-kind="browser" onClick={pickBrowser}>
                    <span className="super-page-tab-ico super-page-tab-glyph">
                      <GlobeGlyph />
                      {browser.unseen && !browserOn && <span className="super-page-tab-dot super-page-tab-dot--new" data-testid="super-page-tab-dot" aria-hidden />}
                    </span>
                    <span className="super-page-tab-name">{browser.name}</span>
                  </button>
                  <button type="button" className="super-page-tab-x" aria-label={`${t('super.tabs.close')}: ${browser.name}`} title={t('super.tabs.close')} data-testid="super-page-tab-browser-close" onClick={browser.onClose}>
                    <CloseGlyph size={14} />
                  </button>
                </span>
              )}
              {terminal?.open && (
                <span className="super-page-tabwrap" role="presentation" data-active={termOn ? 'true' : undefined}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); terminal.onClose(); } }}>
                  <button type="button" role="tab" className="super-page-tab" aria-selected={termOn} title={terminal.name} data-testid="super-page-tab-terminal" data-kind="terminal" onClick={pickTerminal}>
                    <span className="super-page-tab-ico super-page-tab-glyph"><TerminalGlyph /></span>
                    <span className="super-page-tab-name">{terminal.name}</span>
                  </button>
                  <button type="button" className="super-page-tab-x" aria-label={`${t('super.tabs.close')}: ${terminal.name}`} title={t('super.tabs.close')} data-testid="super-page-tab-terminal-close" onClick={terminal.onClose}>
                    <CloseGlyph size={14} />
                  </button>
                </span>
              )}
              <span className="super-page-tabs-end">
                {todaySelected && todayActions}
                {!todaySelected && head && (
                  <span className="super-panel-acts" role="group" aria-label={t('super.tabs.menu')}>
                    <button type="button" className="super-page-tabs-btn" data-testid="super-panel-tab-ask" aria-label={t('super.card.askAbout')} title={t('super.card.askAbout')} onClick={head.ask}>
                      <AskGlyph />
                    </button>
                    {head.full && (
                      <button type="button" className="super-page-tabs-btn" data-testid="super-panel-tab-full" aria-label={t('super.card.fullscreen')} title={t('super.card.fullscreen')} onClick={head.full}>
                        <FullGlyph />
                      </button>
                    )}
                  </span>
                )}
                {onDetach && !browserOn && !termOn && tabs.active?.kind === 'present' && (
                  <button type="button" className="super-page-tabs-btn" data-testid="super-page-tab-detach" aria-label={t('super.tabs.detach')} title={t('super.tabs.detach')}
                    onClick={() => { if (tabs.active) onDetach(tabs.active); }}>
                    <DetachGlyph />
                  </button>
                )}
                {browserOn && browser ? (
                  <button type="button" className="super-page-tabs-btn" data-testid="super-panel-tab-more" aria-label={t('super.tabs.menu')} title={t('super.tabs.menu')} aria-haspopup="menu"
                    onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ key: BROWSER_MENU, at: { x: b.right - 220, y: b.bottom + 4 } }); }}>
                    ⋯
                  </button>
                ) : !todaySelected && activeKey ? (
                  <button type="button" className="super-page-tabs-btn" data-testid="super-panel-tab-more" aria-label={t('super.tabs.menu')} title={t('super.tabs.menu')} aria-haspopup="menu"
                    onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ key: activeKey, at: { x: b.right - 220, y: b.bottom + 4 }, card: true }); }}>
                    ⋯
                  </button>
                ) : tabs.tabs.length > 0 ? (
                  <button type="button" className="super-page-tabs-btn" data-testid="super-page-tabs-more" aria-label={t('super.tabs.menu')} title={t('super.tabs.menu')}
                    onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ key: tabs.tabs[tabs.tabs.length - 1].key, at: { x: b.right - 220, y: b.bottom + 4 }, row: true }); }}>
                    ⋯
                  </button>
                ) : null}
                {(browser || terminal) && <span className="super-page-tabs-sep" aria-hidden />}
                {terminal && (
                  <button type="button" className="super-page-tabs-btn" data-testid="super-page-tabs-terminal" data-on={termOn ? 'true' : undefined}
                    aria-label={tr(t, 'super.terminal.open', 'Terminal')} title={tr(t, 'super.terminal.open', 'Terminal')} onClick={pickTerminal}>
                    <TerminalGlyph />
                  </button>
                )}
                {browser && (
                  <>
                    <button type="button" className="super-page-tabs-btn" data-testid="super-page-tabs-browser" data-on={browserOn ? 'true' : undefined}
                      aria-label={tr(t, 'super.browser.open', 'Browser')} title={`${tr(t, 'super.browser.open', 'Browser')} (⇧⌘B)`} onClick={pickBrowser}>
                      <GlobeGlyph />
                    </button>
                  </>
                )}
              </span>
            </div>
          )}
          {showBand && (
            <div className="super-page-band" role="note" data-testid="super-panel-tab-readonly">
              <LockGlyph />
              <span>{t('super.focus.readOnly')}</span>
            </div>
          )}
          {browserOn && browser && <div className="super-page-body" data-testid="super-page-browser-body">{browser.body}</div>}
          {termOn && terminal && <div className="super-page-body super-page-body--terminal">{terminal.body}</div>}
          {!browserOn && activeKey && cardBody !== undefined && <div className="super-page-body" data-testid="chat-panel-card-body">{cardBody}</div>}
          {panel.open === null && !browserOn && !termOn && (
            <div className="super-page-body">
              {detached.map((d) => <DetachedLine key={d.key} name={d.name} onBack={() => onBringBack(d.key)} />)}
              {today}
            </div>
          )}
          {note && <div className="super-page-note" role="status" data-testid="super-panel-note">{note}</div>}
        </aside>
      )}
      {showDivider && (
        <div className="super-panel-divider" role="separator" aria-orientation="vertical" tabIndex={0}
          aria-label={tr(t, 'super.panel.resize', 'Panel width')}
          aria-valuenow={r.width} aria-valuemin={bounds.min} aria-valuemax={bounds.max}
          data-testid="super-panel-divider" data-dragging={drag !== null ? 'true' : undefined}
          title={tr(t, 'super.panel.resizeHint', 'Drag to resize. Double-click for the default.')}
          style={{ left: r.x - 4, top: r.y, height: r.height }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
          onPointerCancel={() => { dragRef.current = null; setDrag(null); }}
          onDoubleClick={() => onWant?.(slot, null, true)}
          onKeyDown={onKey}>
          {drag !== null && <span className="super-panel-divider-label" data-testid="super-panel-divider-label">{drag} px</span>}
        </div>
      )}
      {drag !== null && <div className="super-panel-shield" aria-hidden />}
      {menu && <TabMenu at={menu.at} items={menu.key === BROWSER_MENU && browser
        ? [...browser.menu, { key: 'close', label: t('super.tabs.close'), keys: '⌘W', sep: true, go: browser.onClose }]
        : menuItems(menu.key, menu.card, menu.row)} onClose={closeMenu} testId={menu.card || menu.key === BROWSER_MENU ? 'super-panel-tab-menu' : undefined} />}
    </>
  );
}
