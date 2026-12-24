import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import type { PhoneLayout } from '../../hooks/usePhoneLayout';
import type { DrawerIntent } from '../../lib/drawerIntents';
import type { LiveChatsWire } from '../handsfree/macContract';
import type { DeviceChats } from '../layout/newshell/drawerModel';
import { fanOutHistory, historyPath, HISTORY_DEBOUNCE_MS, HISTORY_PER_VAULT } from '../layout/newshell/historyFanout';
import { queryTokens } from '../sleepy/phoneList';
import { activityRows, phoneRowTitle, projectWaiting, rowsOf, searchRows, type PhoneMemberInput, type PhoneRow } from '../sleepy/phoneHome';
import { GlassButton } from './glass/GlassButton';
import { PgIcon } from './glass/icons';
import { PhoneAppHeader } from './glass/PhoneAppHeader';
import { PhoneNotice } from './glass/PhoneNotice';
import { PhoneReorderSheet } from './glass/PhoneReorderSheet';
import { PhoneStrip } from './glass/PhoneStrip';
import { PhoneTabBar, type PhoneTab } from './glass/PhoneTabBar';
import { PhoneApps } from './PhoneApps';
import { PhoneWidgets } from './PhoneWidgets';
import { PhoneWidgetGallery } from './PhoneWidgetGallery';
import { chatLinkStep, parseDeepLink, type ChatDeepLink, type WidgetsDeepLink } from '../../lib/phoneDeepLink';

/** How long a chat link waits for the Chats rows on a cold open before it gives up (stays on Chats). */
const CHAT_LINK_WAIT_MS = 8_000;
// The phone's shared glass rules (menus, info lists, their motion): components on the first
// screen and in every part use them, so they land with the first screen, where PhoneSuperDoors
// used to bring them in before the split.
import './phoneChat.css';
import { requestPhoneAgenda } from './phoneAgendaRequest';
import { PhoneChatList, rowAvatar, type EarlierHit, type EarlierState } from './PhoneChatList';
import type { PhoneOpeningFace } from './glass/PhoneChatOpening';
import { PhoneMacDisc, useMacDisc } from './PhoneMacDisc';
import { threadsRowState } from '../layout/newshell/ThreadsRow';
import { useThreadsUnread } from '../../hooks/useThreads';
import { threadsCountLabel, type ThreadsTarget } from '../threads/threadsModel';
import { PHONE_PREPARE_COLD_MS } from '../../lib/revealGate';
import './phoneHome.css';
import { useChatOrder } from './useChatOrder';

/** The strip's `All` key (a project is never named this: project names are folder names). */
export const STRIP_ALL = '*all';
const STRIP_KEY = 'dc-phone-strip';
const TAB_KEY = 'dc-phone-tab';
const PEN_KEY = 'dc-phone-pen';
/** A sideways move this far, and 1.5x the vertical, changes the strip (D7). */
export const SWIPE_STRIP_PX = 24;

const readSession = (key: string): string | null => {
  try { return sessionStorage.getItem(key); } catch { return null; }
};
const writeSession = (key: string, value: string): void => {
  try { sessionStorage.setItem(key, value); } catch { /* private mode: kept for this visit only */ }
};

/** The project the pen starts a chat in (D9), pure: the project on screen; on All, the project of
 *  the chat most recently opened on this phone, else the first chosen project. */
export function penProject(selected: string, lastOpened: string | null, projects: readonly string[]): string | null {
  if (selected !== STRIP_ALL && projects.includes(selected)) return selected;
  if (lastOpened && projects.includes(lastOpened)) return lastOpened;
  return projects[0] ?? null;
}

/** The strip item a sideways swipe lands on (D7), pure: `1` the next (a swipe left), `-1` the
 *  previous; null at either end. */
export function stripStep(keys: readonly string[], selected: string, dir: 1 | -1): string | null {
  const at = keys.indexOf(selected);
  if (at < 0) return keys[0] ?? null;
  return keys[at + dir] ?? null;
}

/** The intent a row opens with (D2, C2): a member row its stage, every other row `open-chat`. */
export function rowIntent(r: PhoneRow): DrawerIntent {
  return r.kind === 'member' ? { kind: 'member', slug: r.slug, title: r.name } : { kind: 'open-chat', row: r };
}

/**
 * The phone's home (C3, pwa-02/03/06): the glass header (the Mac disc, search, the pen), the
 * notice, the project strip, the chat list or the Apps tab, and the floating tab bar. It opens
 * chats only through `onIntent` with the existing intents; it holds the tab, the strip, the search
 * and the pen's last project.
 */
export function PhoneHome({ chats, live, refreshState, projects, layout, readVault, memberNames, shellNotice, onIntent, onReorder, onThreads, onThreadsAt, onDeepLink, threads: threadsTab, shown: onScreen = true, now: nowProp }: {
  refreshState?: 'offline' | 'updating';
  chats: DeviceChats;
  live: LiveChatsWire | undefined;
  projects: readonly string[];
  layout: PhoneLayout;
  /** The project `GET /api/apps` is read through. */
  readVault: string;
  /** Members' names by `vault/slug` (the mounted projects' rosters). */
  memberNames?: Readonly<Record<string, string>>;
  /** The window's own notice (a cap, an eviction, an open error). */
  shellNotice?: string | null;
  /** `face`: a tapped row's header, drawn at once while its chat lands (PhoneChatOpening). */
  onIntent: (vault: string, intent: DrawerIntent, face?: PhoneOpeningFace) => void;
  /** The chip strip's new project order (a drag or the Reorder sheet), saved on the Mac. */
  onReorder?: (order: string[]) => void;
  /** Threads (plan threads, W2): the phone's way into the Threads window. Absent: no entry. */
  onThreads?: () => void;
  /** A Threads widget's tap (threads-widget T5): open that post, or Threads with Unreads on. */
  onThreadsAt?: (target: ThreadsTarget) => void;
  /** A Home Screen insight link arrived: the shell brings this home forward (over an open chat). */
  onDeepLink?: () => void;
  /** Threads as a page of the home (phone only, owner 12 Dec: the bar stays in Threads, Slack's
   *  way). `page`: the Threads window, null until its first open; `ask`: bumped by the shell
   *  whenever something opens Threads (a notice, a widget), which brings this tab; `inside`: a
   *  thread or the box is open, the bar steps away; `onOn`: Threads is (or stops being) the tab.
   *  Absent: the Threads tab is the door `onThreads` (an upright tablet). */
  threads?: { page: React.ReactNode; ask: number; inside: boolean; onOn: (on: boolean) => void };
  /** On screen. The home stays mounted under an open chat (its pages, scroll and pictures kept,
   *  as Telegram keeps its list) and only slides away; false = it is behind the chat. */
  shown?: boolean;
  now?: number;
}) {
  const { t } = useI18n();
  const disc = useMacDisc();
  const [tab, setTabState] = useState<PhoneTab>(() => {
    const kept = readSession(TAB_KEY);
    return kept === 'apps' || kept === 'widgets' ? kept : 'chats';
  });
  const [adding, setAdding] = useState(false);
  // A tab's page is built the first time it is opened and then stays mounted (owner 2026-12-11,
  // the sliding tab switch): a switch only slides, never rebuilds or reloads, and each page keeps
  // its scroll. Apps and Widgets are not built before their first visit, so a cold open stays as light as before.
  const [appsBuilt, setAppsBuilt] = useState(tab === 'apps');
  const [widgetsBuilt, setWidgetsBuilt] = useState(tab === 'widgets');
  // Threads is never the tab kept for a reload: its window mounts at its first open, so a cold
  // start lands where it always did (Chats, Widgets or Apps).
  const setTab = (next: PhoneTab) => { setTabState(next); if (next !== 'threads') writeSession(TAB_KEY, next); if (next === 'apps') setAppsBuilt(true); if (next === 'widgets') setWidgetsBuilt(true); };
  // Something opened Threads (a notice, a widget, the tab itself through the shell): its tab.
  const threadsAsk = threadsTab?.ask ?? 0;
  useEffect(() => { if (threadsAsk > 0) setTabState('threads'); }, [threadsAsk]);
  const threadsOnRef = useRef(threadsTab?.onOn);
  threadsOnRef.current = threadsTab?.onOn;
  const threadsOn = !!threadsTab && tab === 'threads';
  useEffect(() => { threadsOnRef.current?.(threadsOn); }, [threadsOn]);
  // The phone layout turning into an upright tablet's (Split View): no Threads page any more, so
  // the home leaves that tab for Chats instead of showing an empty page.
  const hasThreadsPage = !!threadsTab;
  useEffect(() => { if (!hasThreadsPage && tab === 'threads') setTabState('chats'); }, [hasThreadsPage, tab]);
  // The Threads tab's tap. A phone: the tab, its page as it was left (channel, scroll); the window
  // is asked to open only on the first visit, or on a tap of the tab already on screen (iOS's own
  // "back to the top": All, nothing open). A tablet: the door to the Threads window, as before.
  const openThreadsTab = () => {
    if (!threadsTab) { onThreads?.(); return; }
    if (!threadsTab.page || tab === 'threads') onThreads?.();
    setTab('threads');
  };
  // A Home Screen insight link (insight-widget D13): read at load and on every hash change, it
  // opens the Widgets tab, and the hash leaves the address so a reload or a share never repeats it.
  const [deepLink, setDeepLink] = useState<WidgetsDeepLink | null>(null);
  // An agent's chat (threads-sohbet-listesi C5): the agents widget's face, a Threads conversation's
  // chat button. It opens on the Chats tab the way a row tap does, once that row is known.
  const [chatLink, setChatLink] = useState<ChatDeepLink | null>(null);
  const deepRef = useRef(onDeepLink);
  deepRef.current = onDeepLink;
  useEffect(() => {
    const read = () => {
      const link = parseDeepLink(window.location.hash);
      if (!link) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      setAdding(false);
      if (link.kind === 'chat' || link.kind === 'chats') {
        setTabState('chats');
        writeSession(TAB_KEY, 'chats');
        setChatLink(link.kind === 'chat' ? link : null);
        deepRef.current?.();
        return;
      }
      setTabState('widgets');
      writeSession(TAB_KEY, 'widgets');
      setWidgetsBuilt(true);
      setDeepLink(link);
      deepRef.current?.();
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const [stored, setStored] = useState<string>(() => readSession(STRIP_KEY) ?? STRIP_ALL);
  const selected = stored === STRIP_ALL || projects.includes(stored) ? stored : STRIP_ALL;
  const select = (key: string) => { setStored(key); writeSession(STRIP_KEY, key); };
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const searching = focused || query.trim().length > 0;
  const now = nowProp ?? Date.now();

  const members = useMemo(() => (chats.members ?? []).map(({ vault, members: list }) => ({
    vault,
    members: list.map((m): PhoneMemberInput => ({ ...m, title: memberNames?.[`${vault}/${m.slug}`] })),
  })), [chats.members, memberNames]);
  const all = useMemo(() => activityRows(chats.rows, live, members), [chats.rows, live, members]);
  const waiting = useMemo(() => projectWaiting(all), [all]);
  const totalWaiting = useMemo(() => Object.values(waiting).reduce((a, b) => a + b, 0), [waiting]);
  const shown = useMemo(() => {
    const scoped = searching && query.trim() ? all : rowsOf(all, selected === STRIP_ALL ? null : selected);
    return searchRows(scoped, query);
  }, [all, selected, query, searching]);

  // "Earlier chats" (D11): the past chats of every chosen project, debounced, a stale answer dropped.
  const [earlier, setEarlier] = useState<EarlierState | null>(null);
  const seq = useRef(0);
  const projectsKey = projects.join('\n');
  useEffect(() => {
    const q = query.trim();
    const id = ++seq.current;
    if (tab !== 'chats' || !queryTokens(q).length) { setEarlier(null); return undefined; }
    setEarlier((prev) => ({ loading: true, hits: prev?.hits ?? [], failed: [] }));
    const timer = window.setTimeout(() => {
      const vaults = projectsKey ? projectsKey.split('\n') : [];
      void fanOutHistory<{ id: string; updatedAt: number; title: string; preview: string; match?: string }>(
        vaults,
        (v) => new ApiClient(v).get(historyPath(q, false, HISTORY_PER_VAULT)),
        () => seq.current === id,
      ).then((r) => {
        if (seq.current !== id) return;
        const hits: EarlierHit[] = r.sessions
          .map((s) => ({ id: s.id, vault: s.vault, title: s.title, preview: s.match ?? s.preview, updatedAt: s.updatedAt }));
        setEarlier({ loading: false, hits, failed: r.failed });
      });
    }, HISTORY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, tab, projectsKey]);
  // Hidden chats are filtered at render: the hidden set is rebuilt on every live poll, and keying the
  // search on it re-ran the whole past-chat search every 3 s (r1 D).
  // A stopped chat's row that the search itself shows is not said twice.
  const earlierShown = useMemo(() => {
    const rows = new Set(shown.flatMap((r) => (r.kind === 'open' && r.row.kind === 'mac' ? [r.row.id] : [])));
    return earlier ? { ...earlier, hits: earlier.hits.filter((h) => !chats.hiddenIds.has(h.id) && !rows.has(h.id)) } : null;
  }, [earlier, chats.hiddenIds, shown]);

  const [lastOpened, setLastOpened] = useState<string | null>(() => readSession(PEN_KEY));
  const noteOpened = (vault: string) => { setLastOpened(vault); writeSession(PEN_KEY, vault); };
  // The row just tapped stays marked until the chat is on screen: a project that is not mounted
  // yet is prepared out of sight first, and the home waits with it (never an empty page between).
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    if (!onScreen) { setOpening(null); return undefined; }
    if (!opening) return undefined;
    const timer = window.setTimeout(() => setOpening(null), PHONE_PREPARE_COLD_MS + 500);
    return () => window.clearTimeout(timer);
  }, [opening, onScreen]);
  const open = (r: PhoneRow) => {
    setOpening(r.key);
    noteOpened(r.vault);
    const title = phoneRowTitle(r, t('phone.row.untitled'));
    onIntent(r.vault, rowIntent(r), { title, sub: r.vault, avatar: rowAvatar(r, title, chats.logos, 32) });
  };
  // A chat link opens its row exactly as a tap does; a cold open waits for the rows (at most
  // CHAT_LINK_WAIT_MS), and a link to an agent this phone does not list leaves him on Chats.
  const openRef = useRef(open);
  openRef.current = open;
  const rowsLoaded = chats.liveAnswered && all.length > 0;
  useEffect(() => {
    if (!chatLink) return;
    const step = chatLinkStep(chatLink, all, rowsLoaded);
    if (step.open) openRef.current(step.open);
    if (step.done) setChatLink(null);
  }, [chatLink, all, rowsLoaded]);
  useEffect(() => {
    if (!chatLink) return undefined;
    const timer = window.setTimeout(() => setChatLink(null), CHAT_LINK_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [chatLink]);
  const close = (r: PhoneRow) => { if (r.kind === 'open' && r.row.kind === 'tab') onIntent(r.vault, { kind: 'close-chat', id: r.row.id }); };
  const openSession = (vault: string, id: string) => { noteOpened(vault); onIntent(vault, { kind: 'open-session', sessionId: id }); };
  const pen = penProject(selected, lastOpened, projects);
  const newChat = () => { if (pen) { noteOpened(pen); onIntent(pen, { kind: 'new-tab' }); } };

  const keys = useMemo(() => [STRIP_ALL, ...projects], [projects]);
  // The pages (owner 2026-12-06, his Telegram reference): one page per strip item side by side, a
  // native scroll-snap row the finger drags, the chip following the page under it. Kept mounted:
  // a page is never rebuilt on a switch (the old keyed pane flashed and reloaded every picture).
  // Search turns the Chats page into its result list only while Chats is the tab: a search typed
  // on Apps never rebuilds the Chats pages out of sight (their scroll is kept for the way back).
  const chatsSearching = searching && tab === 'chats';
  const paging = !chatsSearching;
  const order = useChatOrder(shown, onScreen && tab === 'chats' && paging ? selected : null);
  const pressedRow = useRef<Element | null>(null);
  const rowOf = (target: EventTarget) => target instanceof Element ? target.closest('.pg-chat-row-wrap') : null;
  const pages = useMemo(
    () => (paging ? keys.map((k) => ({ key: k, rows: k === selected ? order.rows : rowsOf(all, k === STRIP_ALL ? null : k) })) : []),
    [paging, keys, all, selected, order.rows],
  );
  const pagerRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const pageAt = (el: HTMLElement) => (el.clientWidth > 0 ? Math.round(el.scrollLeft / el.clientWidth) : 0);
  // The page under the finger is the strip's selection, live (Telegram's indicator follows).
  const onPagerScroll = () => {
    const el = pagerRef.current;
    if (!el) return;
    const k = keysRef.current[pageAt(el)];
    if (k && k !== selectedRef.current) select(k);
  };
  // A chip tap (or a stored pick) brings its page: smoothly while on screen, at once on entry or
  // while Chats is out of sight behind Apps (nothing to watch, and no in-between page to pass).
  const placed = useRef(false);
  const chatsOn = tab === 'chats';
  useLayoutEffect(() => {
    const el = pagerRef.current;
    if (!el || !paging) { placed.current = false; return; }
    const want = Math.max(0, keys.indexOf(selected));
    if (pageAt(el) === want && placed.current) return;
    const left = want * el.clientWidth;
    if (placed.current && chatsOn && typeof el.scrollTo === 'function') el.scrollTo({ left, behavior: 'smooth' });
    else el.scrollLeft = left;
    placed.current = true;
  }, [selected, keys, paging, chatsOn]);
  // A turn of the phone changes the page width: the page on screen stays.
  useEffect(() => {
    if (!paging) return undefined;
    const keep = () => {
      const el = pagerRef.current;
      if (el) el.scrollLeft = Math.max(0, keysRef.current.indexOf(selectedRef.current)) * el.clientWidth;
    };
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, [paging]);
  const [sorting, setSorting] = useState(false);
  const canReorder = !!onReorder && projects.length > 1;
  const strip = (
    <PhoneStrip
      label={t('phone.strip.label')}
      selected={selected}
      onSelect={select}
      items={keys.map((k) => (k === STRIP_ALL ? { key: k, label: t('phone.strip.all') } : { key: k, label: k, count: waiting[k] ?? 0, movable: canReorder }))}
      {...(canReorder ? { onReorder, onOpenReorder: () => setSorting(true), reorderLabel: t('phone.strip.reorder') } : {})}
    />
  );

  // The Apps tab and the search list have no pages: a sideways swipe there still steps the strip
  // (D7). Only those two lists carry these handlers; the pager pages by its own scroll.
  const swipe = useRef<{ x: number; y: number; done: boolean } | null>(null);
  const onDown = (e: React.PointerEvent) => { swipe.current = { x: e.clientX, y: e.clientY, done: false }; };
  const onMove = (e: React.PointerEvent) => {
    const s = swipe.current;
    if (!s || s.done || tab === 'widgets') return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > SWIPE_STRIP_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      s.done = true;
      const next = stripStep(keys, selected, dx < 0 ? 1 : -1);
      if (next) select(next);
    }
  };
  const onUp = () => { swipe.current = null; };

  // The window's error comes first: a disc notice never hides it (r1 E).
  const notice = shellNotice
    ? <PhoneNotice tone="error" icon="close" title={shellNotice} />
    : disc.notice
      ? <PhoneNotice tone="info" icon="laptop" title={disc.notice.text} {...(disc.notice.action ? { action: disc.notice.action.label, onAction: disc.notice.action.run } : {})} />
      : disc.state === 'asleep'
        ? <PhoneNotice tone="asleep" title={t('phone.notice.asleepTitle')} body={t('phone.notice.asleepBody')} action={t('phone.notice.wake')} onAction={disc.wakeTap} />
        : disc.state === 'waking'
          ? <PhoneNotice tone="waking" title={t('phone.mac.waking')} />
          : null;

  const showLatest = () => {
    order.accept();
    const page = pagerRef.current?.querySelector<HTMLElement>('.pg-page:not([aria-hidden])');
    if (page) page.scrollTop = 0;
  };
  const searchField = (
    <div className="pg-search-bar">
    <label className="pg-search">
      <PgIcon name="search" size={18} />
      <input
        type="search"
        value={query}
        placeholder={tab === 'apps' ? t('phone.search.apps') : t('phone.search.chats')}
        aria-label={tab === 'apps' ? t('phone.search.apps') : t('phone.search.chats')}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        enterKeyHint="search"
        data-testid="pg-search"
      />
      {query ? (
        <button type="button" className="pg-search-x" aria-label={t('phone.search.clear')} onMouseDown={(e) => e.preventDefault()} onClick={() => setQuery('')}>
          <PgIcon name="close" size={16} />
        </button>
      ) : null}
    </label>
    {order.changed ? (
      <button type="button" data-testid="pg-latest" onClick={showLatest}>{t('phone.search.latest')}</button>
    ) : tab === 'chats' && !searching && all.length > 0 && refreshState ? (
      <span role="status">{refreshState === 'offline' ? t('phone.search.offline') : t('phone.search.updating')}</span>
    ) : null}
    </div>
  );

  const tabLabels = { chats: t('phone.tabs.chats'), widgets: t('phone.tabs.widgets'), apps: t('phone.tabs.apps'), bar: t('phone.tabs.bar') };
  const widgets = tab === 'widgets';
  // A widget's tap (widget-ekleme-2 C7): dreamcontext's own opens that project's Super with its
  // Agenda up (at Now for `now`); a Super not handed over shows that project's chats instead.
  const openAgenda = (vault: string, focus: 'waiting' | 'now') => {
    noteOpened(vault);
    requestPhoneAgenda(vault, focus);
    onIntent(vault, { kind: 'super' });
  };
  const openChats = (vault: string) => {
    setTab('chats');
    if (projects.includes(vault)) select(vault);
  };
  const penSlot = widgets
    ? <GlassButton icon="plus" label={t('phone.widgets.add')} variant="glass-accent" onClick={() => setAdding(true)} testId="pg-wd-add" />
    : tab === 'chats' && pen ? <GlassButton icon="compose" label={t('phone.pen')} variant="glass-accent" onClick={newChat} testId="pg-pen" /> : <span className="pg-pen-gap" aria-hidden="true" />;

  return (
    <div className="pg-home" data-layout={layout} data-tab={tab} data-testid="pg-home" data-opening={opening ?? undefined}
      onPointerDownCapture={e => { pressedRow.current = rowOf(e.target); }}
      onPointerCancelCapture={() => { pressedRow.current = null; }}
      onClickCapture={e => {
        // A removed row can retarget a touch click to its neighbour. Keyboard activation has no pointer.
        const down = pressedRow.current;
        pressedRow.current = null;
        if (e.detail && down && down !== rowOf(e.target)) { e.preventDefault(); e.stopPropagation(); }
      }}>
      <PhoneAppHeader
        mac={<PhoneMacDisc disc={disc} />}
        search={widgets ? <h1 className="pg-wd-h1">{t('phone.widgets.title')}</h1> : searchField}
        pen={penSlot}
        notice={notice}
        strip={widgets ? undefined : strip}
        searching={searching && tab === 'chats'}
      />
      <div className="pg-tab-deck" data-testid="pg-tab-deck" data-tab={tab}>
      <PhoneTabPage tab="chats" at={tab}>
      {paging ? (
        <div className="pg-pager" ref={pagerRef} onScroll={onPagerScroll} data-testid="pg-pager">
          {pages.map((pg) => (
            <div key={pg.key} className="pg-home-scroll pg-page" data-page={pg.key} aria-hidden={pg.key !== selected || undefined}>
              <div className="pg-home-pane">
                <PhoneChatList
                  rows={pg.rows}
                  live={live}
                  logos={chats.logos}
                  showProject={pg.key === STRIP_ALL}
                  loading={!chats.liveAnswered}
                  query=""
                  earlier={null}
                  now={now}
                  opening={opening}
                  onOpen={open}
                  onClose={close}
                  onOpenSession={openSession}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="pg-home-scroll" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <div className="pg-home-pane" key="chats:search">
            <PhoneChatList
              rows={shown}
              live={live}
              logos={chats.logos}
              showProject
              loading={!chats.liveAnswered}
              query={query}
              earlier={earlierShown}
              now={now}
              opening={opening}
              onOpen={open}
              onClose={close}
              onOpenSession={openSession}
            />
          </div>
        </div>
      )}
      </PhoneTabPage>
      <PhoneTabPage tab="widgets" at={tab}>
        {widgetsBuilt ? (
          <div className="pg-home-scroll">
            <div className="pg-home-pane" key="widgets">
              <PhoneWidgets
                asleep={disc.state === 'asleep'}
                onWake={disc.wakeTap}
                onOpenAgenda={openAgenda}
                onOpenChats={openChats}
                onOpenThreads={onThreadsAt}
                deepLink={deepLink}
                onDeepLinkDone={() => setDeepLink(null)}
                logos={chats.logos}
                now={now}
              />
            </div>
          </div>
        ) : null}
      </PhoneTabPage>
      <PhoneTabPage tab="apps" at={tab}>
        {appsBuilt ? (
          <div className="pg-home-scroll" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            <div className="pg-home-pane" key={`apps:${selected}`}>
              <PhoneApps
                readVault={readVault}
                projects={projects}
                vault={selected === STRIP_ALL ? null : selected}
                query={query}
                asleep={disc.state === 'asleep'}
                onAsleep={disc.wakeTap}
              />
            </div>
          </div>
        ) : null}
      </PhoneTabPage>
      </div>
      {/* Threads, the last page (owner 12 Dec): its own glass header and box, so it covers the home's
          header too; it slides in from the right like any tab, the bar staying put. */}
      {threadsTab ? (
        <PhoneTabPage tab="threads" at={tab} cover>
          {threadsTab.page}
        </PhoneTabPage>
      ) : null}
      {adding && widgets ?<PhoneWidgetGallery onClose={() => setAdding(false)} logos={chats.logos} /> : null}
      {sorting && onReorder ? (
        <PhoneReorderSheet
          projects={projects}
          onReorder={onReorder}
          onClose={() => setSorting(false)}
          labels={{ title: t('phone.strip.reorder'), hint: t('phone.strip.reorderHint'), up: t('phone.strip.moveUp'), down: t('phone.strip.moveDown'), done: t('phone.strip.done'), close: t('phone.row.close') }}
        />
      ) : null}
      {onThreads
        ? <PhoneTabBarWithThreads tab={tab} onTab={setTab} waiting={totalWaiting} labels={tabLabels} onThreads={openThreadsTab} away={threadsOn && threadsTab?.inside === true} />
        : <PhoneTabBar tab={tab} onTab={setTab} waiting={totalWaiting} labels={tabLabels} />}
    </div>
  );
}

/** The order of the home's tab pages: a switch slides toward the higher index from the right. */
const TAB_ORDER: readonly PhoneTab[] = ['chats', 'widgets', 'apps', 'threads'];

/** How far a tab page sits from the screen, in page widths, pure: 0 on screen, -1 one page to
 *  the left (the tab before the selected one), 1 to the right. */
export function tabPageOffset(page: PhoneTab, at: PhoneTab): number {
  return TAB_ORDER.indexOf(page) - TAB_ORDER.indexOf(at);
}

/**
 * One page of the home's tab deck (owner 2026-12-11, the sliding tab switch): every page is laid
 * side by side and moved with a transform only, so a tap on another tab slides the new page in
 * from its side while the old one leaves the other way. Off screen it is hidden, inert and out of
 * the accessibility tree, but stays mounted with its scroll.
 */
function PhoneTabPage({ tab, at, cover = false, children }: { tab: PhoneTab; at: PhoneTab; cover?: boolean; children: React.ReactNode }) {
  const off = tabPageOffset(tab, at);
  return (
    <section
      className={cover ? 'pg-tab-page pg-tab-page--cover' : 'pg-tab-page'}
      data-page={tab}
      data-on={off === 0 || undefined}
      aria-hidden={off !== 0 || undefined}
      inert={off !== 0}
      style={{ '--pg-tab-off': off } as React.CSSProperties}
    >
      {children}
    </section>
  );
}

/** The tab bar with the Threads door (owner 8 Dec: Threads lives in the bar, not above the chat
 *  list): the bell, "Threads" and the unread count of the projects on this phone (the server
 *  answers the phone view). Its own component so the unread read runs only where Threads exists. */
function PhoneTabBarWithThreads({ onThreads, ...bar }: Omit<React.ComponentProps<typeof PhoneTabBar>, 'threads'> & { onThreads: () => void }) {
  const { t } = useI18n();
  const state = threadsRowState(useThreadsUnread());
  return (
    <PhoneTabBar {...bar} threads={{ label: t('threads.row'), count: state.count, aria: threadsCountLabel(t('threads.row'), state, t), onOpen: onThreads }} />
  );
}
