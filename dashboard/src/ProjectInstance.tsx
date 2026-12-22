import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { VaultProvider, emitInstance, useInstanceEvent, useVault } from './context/VaultContext';
import { ProjectProvider } from './context/ProjectContext';
import { I18nProvider } from './context/I18nContext';
import { createInstanceQueryClient, registerInstanceClient, setInstanceActive } from './lib/instanceQueryClient';
import { useChangeFeed } from './hooks/useChangeFeed';
import type { ShellNavigation } from './components/layout/Shell';
import { isShellPage } from './lib/shellPage';
import { PROJECT_ROLLUP_EVENT } from './lib/projectRollup';
import { Part } from './lib/parts';
import { wasOpenedForLink } from './lib/windowLaunch';
import type { ProjectRollup } from './components/sleepy/agentStatus';
import { OPEN_STATS_EVENT } from './lib/openStats';
import type { AutomationsFocus } from './pages/AiTeamPage';
import type { BrainNavigatePage } from './pages/BrainPage';
import { lazyWithReload } from './lib/lazyWithReload';
import { dropBoardAgentScratch } from './components/whiteboard/boardAgentScratch';
import type { Page } from './components/layout/Sidebar';
import { parseAppLink } from './lib/appLink';
import { APP_SHARE_FOCUS_PREFIX } from './lib/openItem';
import {
  MANAGE_MEMBERS_EVENT, OPEN_AGENTS_EVENT, readManageMembersDetail, readOpenAgentsDetail, routeOpenAgents,
  type AgentsFocus, type ManageMembersDetail, type OpenAgentsDetail,
} from './lib/openAgents';
import { intentCloses, placeKey, type ShownPlace } from './components/aiteam/teamWindowModel';
import { useAgents } from './hooks/useAgents';
import { isMacPhoneSurface } from './lib/phoneSurface';
import { OPEN_SESSION_EVENT, type OpenSessionDetail } from './lib/openSession';
import {
  START_CHAT_INTENT_EVENT, START_CHAT_REFUSED_EVENT, type StartChatIntentDetail,
} from './lib/startChatIntent';
import type { StartIntent } from './lib/desktop';
import { useI18n } from './context/I18nContext';
import { PageBar, PageOriginContext, type PageOrigin } from './components/layout/PageBar';
import { PAGE_LABEL_KEY } from './lib/pageLabels';
import { DrawerFactsBridge } from './components/layout/newshell/DrawerFactsBridge';
import type { DrawerFacts } from './components/layout/newshell/drawerModel';
import { DRAWER_INTENT_EVENT, DRAWER_PAGE_EVENT, landsOnChat, memberIntent, type DrawerIntent, type PendingDrawerIntent } from './lib/drawerIntents';
import { TOGGLE_PAGE_DRAWER_EVENT, drawerTogglePanel, readDeviceShell, useIsNewShell } from './lib/uxMode';
import { AGENT_SURFACE_EXPANDED_EVENT, openAgentSurface } from './lib/agentSettings';
import type { PrepareReport, PrepareTarget } from './lib/revealGate';
import './ProjectInstance.css';

/*
 * Every page is its own chunk, fetched the first time it opens (super/telefon-hiz). They used to
 * ride in the one entry script, so the phone, which shows none of them, downloaded and parsed
 * 7.8 MB before its first screen. `lazyWithReload` heals a chunk a rebuild renamed.
 */
const TasksPage = lazyWithReload('TasksPage', () => import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })));
const RoadmapPage = lazyWithReload('RoadmapPage', () => import('./pages/RoadmapPage').then((m) => ({ default: m.RoadmapPage })));
const HypothesesPage = lazyWithReload('HypothesesPage', () => import('./pages/HypothesesPage').then((m) => ({ default: m.HypothesesPage })));
const LabPage = lazyWithReload('LabPage', () => import('./pages/LabPage').then((m) => ({ default: m.LabPage })));
const StatsPage = lazyWithReload('StatsPage', () => import('./pages/StatsPage').then((m) => ({ default: m.StatsPage })));
const AiTeamPage = lazyWithReload('AiTeamPage', () => import('./pages/AiTeamPage').then((m) => ({ default: m.AiTeamPage })));
const SleepPage = lazyWithReload('SleepPage', () => import('./pages/SleepPage').then((m) => ({ default: m.SleepPage })));
const CorePage = lazyWithReload('CorePage', () => import('./pages/CorePage').then((m) => ({ default: m.CorePage })));
const KnowledgePage = lazyWithReload('KnowledgePage', () => import('./pages/KnowledgePage').then((m) => ({ default: m.KnowledgePage })));
const BrainPage = lazyWithReload('BrainPage', () => import('./pages/BrainPage').then((m) => ({ default: m.BrainPage })));
const CouncilPage = lazyWithReload('CouncilPage', () => import('./pages/CouncilPage').then((m) => ({ default: m.CouncilPage })));
const SettingsPage = lazyWithReload('SettingsPage', () => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const DesignPage = lazyWithReload('DesignPage', () => import('./pages/DesignPage').then((m) => ({ default: m.DesignPage })));
const WhiteboardsPage = lazyWithReload('WhiteboardsPage', () => import('./pages/WhiteboardsPage').then((m) => ({ default: m.WhiteboardsPage })));
const AppsPage = lazyWithReload('AppsPage', () => import('./pages/AppsPage').then((m) => ({ default: m.AppsPage })));
const RelationsPage = lazyWithReload('RelationsPage', () => import('./pages/RelationsPage').then((m) => ({ default: m.RelationsPage })));

/**
 * ONE live project, mounted inside a window that may be holding several.
 *
 * This is the unit that used to be an entire OS window. Everything a project owns now hangs
 * off this subtree instead of off module scope: its API client's vault, its query cache, its
 * event bus, its agent surface and its PTYs. Two of these can be mounted side by side and
 * share nothing.
 *
 * The load-bearing rule is that a background instance is HIDDEN, never unmounted. Unmounting
 * would dispose its agent surface, which kills the WebSocket, which kills the PTY, which ends
 * a conversation the user only meant to look away from. So `isActive` reaches exactly three
 * things — `hidden`, `inert`, and page-data polling — and never a session, a socket or a
 * session factory.
 */

/**
 * The listener half of the agent surface's "open this in the app" bridge.
 *
 * `AgentSurface` is mounted OUTSIDE `Shell` (so its PTY/scrollback survives navigation), which
 * leaves it with no handle on Shell's navigation state — it fires a
 * `dreamcontext-agent-open-page` event on this instance's bus instead. Until this existed
 * nothing listened, so the chat's "Open in app ↗" collapsed the overlay onto whatever page
 * happened to be underneath. This closes that loop, and is what makes the transcript's
 * `task`/`knowledge`/`core` action buttons actually land on the item.
 *
 * THE BUS, NOT `window`. The payload's `id` is a task/knowledge slug that exists in exactly
 * one vault. Heard by every mounted instance, project A's "Open in app ↗" would also navigate
 * project B's Shell to a slug B has never had — the visible result being B silently jumping
 * to its Tasks page with nothing focused. Scoped to the bus, only the project the chat
 * belongs to moves.
 *
 * Rendered inside Shell's children — so it has `nav`, and it is under this instance's
 * `VaultProvider`, which is where `useInstanceEvent` reads the bus from. Renders nothing.
 */
function AgentPageNavBridge({ nav }: { nav: ShellNavigation }) {
  useInstanceEvent<{ page?: unknown; id?: unknown } | undefined>(
    'dreamcontext-agent-open-page',
    (detail) => {
      const page = detail?.page;
      if (page !== 'tasks' && page !== 'knowledge' && page !== 'core' && page !== 'whiteboards' && page !== 'design' && page !== 'settings' && page !== 'apps' && page !== 'lab') return;
      // A device shell has no Settings (Shell.navigate refuses it too): the agent cannot open them.
      if (page === 'settings' && readDeviceShell()) return;
      nav.navigate(page, typeof detail?.id === 'string' && detail.id ? detail.id : null, 'chat');
    },
  );
  return null;
}

/**
 * The forwarding half of the chip strip's signal.
 *
 * `AgentSurface` is the only surface that can see a project's sessions, but it has no idea it
 * is one of several projects in a window — so it publishes a rollup on this instance's bus and
 * says nothing about who it is. This bridge is where the rollup gets its NAME: it is mounted
 * once per instance, closes over that instance's vault, and hands both to the chrome's sink.
 *
 * Rendered inside `VaultProvider`, because that is where `useInstanceEvent` reads the bus
 * from — a hook called in `ProjectInstance`'s own body would subscribe to the off-instance
 * fallback bus and never hear a thing. Renders nothing.
 */
/**
 * The new shell's drawer button and ⌘B: ONE route, ONE handler (D12). The window bumps
 * `nonce` on the active instance; this decides from the instance's own page:
 *  - on a page with its own side panel: toggle that panel (`pageHasPanel`, `TOGGLE_PAGE_DRAWER_EVENT`);
 *  - anywhere else, Chat included: toggle the chat drawer, docked on Chat and floating over any
 *    other page. The button never leaves the page.
 * Rendered inside Shell's children for the page. Renders nothing.
 */
function PageDrawerToggleBridge({ page, nonce, onDrawerToggle, onPageChange }: {
  page: Page; nonce: number; onDrawerToggle?: () => void; onPageChange?: () => void;
}) {
  const { bus, isActive } = useVault();
  const [chatOpen, setChatOpen] = useState(false);
  useInstanceEvent<boolean>(AGENT_SURFACE_EXPANDED_EVENT, (open) => setChatOpen(open === true));
  const seen = useRef(nonce);
  useEffect(() => {
    if (nonce === seen.current) return;
    seen.current = nonce;
    // Every instance hears the window's nonce; only the one on screen acts on it.
    if (!isActive) return;
    if (drawerTogglePanel({ chatOpen, page, local: !readDeviceShell() }) === 'page') emitInstance(bus, TOGGLE_PAGE_DRAWER_EVENT, null);
    else onDrawerToggle?.();
  }, [nonce, isActive, chatOpen, page, bus, onDrawerToggle]);
  // A drawer floating over a page goes with that page.
  const seenPage = useRef(page);
  useEffect(() => {
    if (page === seenPage.current) return;
    seenPage.current = page;
    if (isActive) onPageChange?.();
  }, [page, isActive, onPageChange]);
  return null;
}

/**
 * A window move's page landing (the drawer's Project Relations row, the project rail, ← →, ⌘K
 * across projects) as a navigation of THIS project's Shell, with its item, marked `'landing'` so
 * the window's recorder tells it from the owner's own navigation. Navigating collapses the chat,
 * as any rail page does. `'chat'` is the Shell's own (it expands the chat as it stands). A page
 * this shell cannot show (a device shell's hidden pages) is refused as `navigate` refuses it.
 * Renders nothing.
 */
function DrawerPageBridge({ nav }: { nav: ShellNavigation }) {
  useInstanceEvent<{ page?: unknown; id?: unknown }>(DRAWER_PAGE_EVENT, (detail) => {
    const page = detail?.page;
    if (!isShellPage(page)) return;
    nav.navigate(page, typeof detail?.id === 'string' && detail.id ? detail.id : null, 'landing');
  });
  return null;
}

function RollupBridge({
  vault, onRollup,
}: { vault: string; onRollup?: (vault: string, rollup: ProjectRollup) => void }) {
  useInstanceEvent<ProjectRollup>(PROJECT_ROLLUP_EVENT, (rollup) => onRollup?.(vault, rollup));
  return null;
}

/**
 * The listener half of `requestOpenAgents` (`lib/openAgents.ts`). The request rings on the
 * WINDOW (its callers hold no bus), so every mounted project hears it; only the ACTIVE one acts.
 * That is exact: a hidden instance is `inert`, so the click came from the visible project.
 *
 * Rendered inside Shell's children for `nav`. Renders nothing.
 */
function OpenStatsBridge({ nav }: { nav: ShellNavigation }) {
  const { isActive } = useVault();
  useEffect(() => {
    if (!isActive) return undefined;
    const listener = () => nav.navigate('stats', null);
    window.addEventListener(OPEN_STATS_EVENT, listener);
    return () => window.removeEventListener(OPEN_STATS_EVENT, listener);
  }, [isActive, nav]);
  return null;
}

/**
 * Where `requestOpenAgents` lands now (plan-r10 1c, 1d): `{slug}` and `{slug, task}` open that
 * member's stage, its one conversation, through the drawer's member intent rung on this
 * instance's bus (`AgentSurface` takes it, the task strip with it); `{create}`, `{whiteboard}` and
 * a bare request open "Üyeleri yönet". `requestManageMembers` opens the modal. Renders nothing.
 */
export function OpenAgentsBridge({ onManage, onTeamListOpen }: {
  onManage: (detail: ManageMembersDetail) => void;
  /** The Team list's own press (plan ekip-penceresi-v2, C2): the place change it causes keeps the list. */
  onTeamListOpen?: () => void;
}) {
  const { isActive, bus } = useVault();
  const agentsQ = useAgents({ enabled: isActive });
  const agentsRef = useRef(agentsQ.data);
  agentsRef.current = agentsQ.data;
  useEffect(() => {
    if (!isActive) return undefined;
    const onOpen = (event: Event) => {
      const route = routeOpenAgents(readOpenAgentsDetail((event as CustomEvent<unknown>).detail));
      if (route.to === 'manage') { onManage(route.detail); return; }
      const title = agentsRef.current?.find((a) => a.slug === route.slug)?.title ?? route.slug;
      const intent = memberIntent(route.slug, title, route.task, route.from);
      if (!intent) return;
      if (intent.from === 'team-list') onTeamListOpen?.();
      openAgentSurface(bus);
      emitInstance<DrawerIntent>(bus, DRAWER_INTENT_EVENT, intent);
    };
    const onManageEvent = (event: Event) => onManage(readManageMembersDetail((event as CustomEvent<unknown>).detail));
    window.addEventListener(OPEN_AGENTS_EVENT, onOpen);
    window.addEventListener(MANAGE_MEMBERS_EVENT, onManageEvent);
    return () => {
      window.removeEventListener(OPEN_AGENTS_EVENT, onOpen);
      window.removeEventListener(MANAGE_MEMBERS_EVENT, onManageEvent);
    };
  }, [isActive, bus, onManage, onTeamListOpen]);
  return null;
}

/**
 * A plain `nav.navigate('agents', slug)` (the command palette opening an `agent` recall hit) as
 * the Agents page's OWN focus. The page reads only `AgentsFocus`, so without this a navigation
 * carrying an id would land on the roster and drop the slug. Once per `nav.nonce`, slug-checked
 * like every other request. Renders nothing.
 */
function NavFocusAgentsBridge({
  nav, onAgentsFocus,
}: {
  nav: ShellNavigation;
  onAgentsFocus: (focus: OpenAgentsDetail) => void;
}) {
  const landed = useRef(-1);
  const { page, focusId, nonce } = nav;
  useEffect(() => {
    if (page !== 'agents' || !focusId || nonce === landed.current) return;
    landed.current = nonce;
    const focus = readOpenAgentsDetail({ slug: focusId });
    if (focus.slug) onAgentsFocus(focus);
  }, [page, focusId, nonce, onAgentsFocus]);
  return null;
}

/**
 * Where an app link landed: `window` (its window came forward), `card` (it belongs on the Apps
 * page) or `share` (the app window's own Paylaş button: its live-link form opens here).
 */
async function followAppLink(vault: string, slug: string, nonce: string | null): Promise<'window' | 'card' | 'share'> {
  try {
    const r = await fetch(`/api/apps/${encodeURIComponent(slug)}/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dreamcontext-vault': vault },
      body: JSON.stringify({ link: true, ...(nonce ? { nonce } : {}) }),
    });
    if (!r.ok) return 'card';
    const landed = (await r.json() as { landed?: string }).landed;
    return landed === 'card' || landed === 'share' ? landed : 'window';
  } catch {
    return 'card';
  }
}

/** A `dreamcontext://` link waiting to land in this project; `nonce` tells two clicks apart. */
export interface PendingAppLink {
  raw: string;
  nonce: number;
}

/** A start intent waiting to reach this project's agent surface; `nonce` tells two apart. */
export interface PendingStartIntent {
  intent: StartIntent;
  nonce: number;
}

/** How long a start intent keeps asking for the surface: 40 × 250 ms, the plan's 10 s bound. */
const START_INTENT_RETRY_MS = 250;
const START_INTENT_ATTEMPTS = 40;

/**
 * The landing half of the onboarding hand-off ("Start with Claude"). The chrome hands this
 * project a start intent that already passed `acceptStartIntent`; this bridge asks the
 * always-mounted `AgentSurface` to start the chat, ACKed like the session link below, because a
 * window built for this very intent mounts its surface a beat after this effect runs.
 *
 * Never a silent no-op: if no surface takes it within the bound, or the surface takes it and
 * then reports it could not start Claude here (`START_CHAT_REFUSED_EVENT`), a visible notice
 * says so and points at the machine setup.
 */
function StartIntentBridge({
  start, onConsumed,
}: {
  start: PendingStartIntent | null;
  onConsumed: (nonce: number) => void;
}) {
  const { bus } = useVault();
  const { t } = useI18n();
  const landed = useRef(0);
  const retry = useRef<number | null>(null);
  const [refused, setRefused] = useState(false);
  useEffect(() => () => { if (retry.current !== null) window.clearTimeout(retry.current); }, []);
  useInstanceEvent(START_CHAT_REFUSED_EVENT, () => setRefused(true));

  useEffect(() => {
    if (!start || start.nonce === landed.current) return;
    landed.current = start.nonce;
    onConsumed(start.nonce);
    setRefused(false);
    if (retry.current !== null) window.clearTimeout(retry.current);
    let attempts = 0;
    const ask = () => {
      retry.current = null;
      const detail: StartChatIntentDetail = { intent: start.intent, accepted: false };
      emitInstance(bus, START_CHAT_INTENT_EVENT, detail);
      attempts += 1;
      if (detail.accepted) return;
      if (attempts >= START_INTENT_ATTEMPTS) {
        setRefused(true);
        return;
      }
      retry.current = window.setTimeout(ask, START_INTENT_RETRY_MS);
    };
    ask();
  }, [start, bus, onConsumed]);

  if (!refused) return null;
  return (
    <div className="start-intent-notice" role="status" data-no-drag>
      <span className="start-intent-notice-text">{t('onboarding.startIntent.refused')}</span>
      {/* The setup lives in Settings, which a device shell does not have. */}
      {!readDeviceShell() && <button
        type="button"
        className="start-intent-notice-action"
        onClick={() => {
          setRefused(false);
          emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'settings', id: 'system' });
        }}
      >
        {t('onboarding.startIntent.openSetup')}
      </button>}
      <button
        type="button"
        className="start-intent-notice-close"
        aria-label={t('common.close')}
        onClick={() => setRefused(false)}
      >
        ×
      </button>
    </div>
  );
}

/** How long a session link keeps asking for a surface to take it (a fresh window's surface
 *  subscribes a moment after this bridge fires). */
const OPEN_SESSION_RETRY_MS = 250;
const OPEN_SESSION_ATTEMPTS = 40;

/**
 * The landing half of a `dreamcontext://` link (`lib/appLink.ts` routes it to this window,
 * `WindowChrome` brings this project's chip forward and hands it down). Re-parsed here and
 * checked against THIS instance's vault — a link for another project is not ours to land.
 *
 *  - `page`       → that page, and the item when the link names one (`agents/<slug>` opens
 *                   that agent's profile, through the Agents page's own focus);
 *  - `automation` → the Agents page, with that agent's newest thread open;
 *  - `session`    → the chat tab, through the agent surface (brought forward, or resumed);
 *  - `project`    → nothing more: the chip coming forward was the whole landing.
 *
 * Rendered inside Shell's children, like `AgentPageNavBridge`, for `nav` and the bus.
 */
function AppLinkBridge({
  nav, link, onConsumed, onAutomationFocus, onAgentsFocus,
}: {
  nav: ShellNavigation;
  link: PendingAppLink | null;
  onConsumed: (nonce: number) => void;
  onAutomationFocus: (slug: string) => void;
  onAgentsFocus: (focus: OpenAgentsDetail) => void;
}) {
  const { vault, bus } = useVault();
  const landed = useRef(0);
  const retry = useRef<number | null>(null);
  useEffect(() => () => { if (retry.current !== null) window.clearTimeout(retry.current); }, []);

  useEffect(() => {
    if (!link || link.nonce === landed.current) return;
    landed.current = link.nonce;
    onConsumed(link.nonce);
    const parsed = parseAppLink(link.raw);
    if (!parsed || parsed.kind === 'inbox' || parsed.kind === 'view' || parsed.vault !== vault) return;
    if (parsed.kind === 'page' && parsed.page === 'agents') {
      nav.navigate('agents', null);
      onAgentsFocus(parsed.id ? { slug: parsed.id } : {});
    } else if (parsed.kind === 'page') {
      nav.navigate(parsed.page, parsed.id);
    } else if (parsed.kind === 'automation') {
      nav.navigate('automations', null);
      onAutomationFocus(parsed.slug);
    } else if (parsed.kind === 'app') {
      // A running app comes forward. A stopped one opens only on a live nonce; otherwise the
      // link lands on the Apps card and the owner presses Launch.
      void followAppLink(vault, parsed.slug, parsed.nonce).then((landed) => {
        if (landed === 'card') nav.navigate('apps', null);
        else if (landed === 'share') nav.navigate('apps', `${APP_SHARE_FOCUS_PREFIX}${parsed.slug}`);
      });
    } else if (parsed.kind === 'session') {
      // ACKed like every bus bridge into the surface: on a window built for this link the surface
      // subscribes a beat after this effect runs, so ask again until someone says it took it.
      if (retry.current !== null) window.clearTimeout(retry.current);
      let attempts = 0;
      const ask = () => {
        retry.current = null;
        const detail: OpenSessionDetail = { claudeId: parsed.claudeId };
        emitInstance(bus, OPEN_SESSION_EVENT, detail);
        attempts += 1;
        if (detail.accepted) return;
        if (attempts >= OPEN_SESSION_ATTEMPTS) {
          console.warn('[app-link] no agent surface took the session link', parsed.claudeId);
          return;
        }
        retry.current = window.setTimeout(ask, OPEN_SESSION_RETRY_MS);
      };
      ask();
    }
  }, [link, vault, bus, nav, onConsumed, onAutomationFocus, onAgentsFocus]);
  return null;
}

/** Memoized: its props change on a navigation or a focus request, not when the shell around it
 *  re-renders (a rail fold, the palette), so the open page is left alone then. */
/** Pages with a title and no toolbar of their own: the new shell gives them a title-only bar
 *  (W2-B). Pages with a toolbar row put the title in that row themselves. */
const TITLE_BAR_PAGES: ReadonlySet<Page> = new Set<Page>(['core', 'sleep']);

/** The new shell's page header around the router (W2-B): "← Chat" for a page a chat opened,
 *  and the title-only bar. Classic renders the page alone, exactly as before. */
function NewShellPage({ nav, children }: { nav: ShellNavigation; children: ReactNode }) {
  const { t } = useI18n();
  const { bus } = useVault();
  const origin = useMemo<PageOrigin>(
    () => ({ fromChat: nav.origin === 'chat', backToChat: () => openAgentSurface(bus) }),
    [nav.origin, bus],
  );
  return (
    <PageOriginContext.Provider value={origin}>
      {TITLE_BAR_PAGES.has(nav.page) && <PageBar flush title={t(PAGE_LABEL_KEY[nav.page])} />}
      {children}
    </PageOriginContext.Provider>
  );
}

const PageRouter = memo(function PageRouter({
  nav, automationFocus, onAutomationFocusDone, agentsFocus, onAgentsFocusDone,
}: {
  nav: ShellNavigation;
  automationFocus: AutomationsFocus | null;
  onAutomationFocusDone: () => void;
  agentsFocus: AgentsFocus | null;
  onAgentsFocusDone: () => void;
}) {
  const handleBrainNavigate = (target: BrainNavigatePage, nodeId: string) => {
    const pageMap: Record<BrainNavigatePage, Page> = {
      tasks: 'tasks',
      knowledge: 'knowledge',
      core: 'core',
    };
    nav.navigate(pageMap[target], nodeId);
  };

  // A navigation focus target (set by the ⌘K palette and the Brain map). The
  // `nonce` bumps on every navigate() so destination pages re-open the item even
  // when it's the same page or the same id. Without this, pages render their
  // default state and the navigated-to doc never opens.
  const focus = { id: nav.focusId, nonce: nav.nonce };

  // Each page is its own chunk (see the lazy imports at the top): the frame waits for it, blank,
  // but marked loading, so the reveal gate (revealGate.ts) keeps the window shut until it draws.
  return <Suspense fallback={<div data-loading="" aria-busy="true" />}>{pageElement()}</Suspense>;

  function pageElement(): ReactNode {
    switch (nav.page) {
      case 'brain':
        return <BrainPage onNavigate={handleBrainNavigate} />;
      case 'tasks':
        return <TasksPage focus={focus} />;
      case 'roadmap':
        return <RoadmapPage onNavigate={(page, id) => nav.navigate(page, id ?? null)} focus={focus} />;
      case 'hypotheses':
        return <HypothesesPage focus={focus} />;
      case 'lab':
        return <LabPage focus={focus} />;
      case 'stats':
        return <StatsPage onNavigate={(page) => nav.navigate(page, null)} />;
      case 'automations':
      case 'agents':
        // Deep-link aliases only (plan-r10 1d): no rail row lands here. `page/agents/<slug>`, an
        // automation link or a palette hit opens "Üyeleri yönet" on that member; an app's embedded
        // team screen still reads its member's conversation.
        return (
          <AiTeamPage
            automationFocus={automationFocus}
            onAutomationFocusDone={onAutomationFocusDone}
            agentsFocus={agentsFocus}
            onAgentsFocusDone={onAgentsFocusDone}
          />
        );
      case 'sleep':
        return <SleepPage />;
      case 'core':
        return <CorePage focus={focus} onNavigate={(page, id) => nav.navigate(page, id ?? null)} />;
      case 'knowledge':
        return <KnowledgePage focus={focus} onNavigate={(page, id) => nav.navigate(page, id ?? null)} />;
      case 'council':
        return <CouncilPage />;
      case 'settings':
        return <SettingsPage focus={focus} />;
      case 'whiteboards':
        return <WhiteboardsPage focus={focus} />;
      case 'design':
        return <DesignPage focus={focus} />;
      case 'apps':
        return <AppsPage focus={focus} />;
      case 'relations':
        // New shell only: `Shell` never lands a classic window here.
        return <RelationsPage />;
    }
    return null;
  }
});

export interface ProjectInstanceProps {
  /** Which project this subtree IS. Every request, storage key and session it owns is bound
   *  to this name — it is read once at mount and never changes for the life of the mount. */
  vault: string;
  /** Stable for this mount, never reused; namespaces anything two instances would collide on. */
  instanceId: string;
  /** Whether this is the chip the user is looking at. Gates visibility and polling ONLY. */
  isActive: boolean;
  /**
   * Rail width, hoisted to the window: N instances each running their own `useSidebarCollapse`
   * would diverge the moment one toggled, and two rails of different widths inside one window
   * reads as broken. Forwarded straight to `Shell`, which no longer owns the state.
   */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /**
   * Publishes this project's chip state (worst-of status, live conversations, how many are
   * blocked on the user) up to the window chrome, which is what draws its chip. Optional
   * because an instance is perfectly valid without a strip above it — it simply goes unheard.
   */
  onRollup?: (vault: string, rollup: ProjectRollup) => void;
  /** A clicked `dreamcontext://` link to land in this project, or null. */
  pendingLink?: PendingAppLink | null;
  /** Reports a pending link landed, so the chrome stops holding it. */
  onLinkConsumed?: (vault: string, nonce: number) => void;
  /** An onboarding start intent ("Start with Claude") to hand this project's agent, or null. */
  pendingStart?: PendingStartIntent | null;
  /** Reports a pending start intent was taken, so the chrome stops holding it. */
  onStartConsumed?: (vault: string, nonce: number) => void;
  /** New shell: bumped by the title bar's drawer button and ⌘B; the ACTIVE instance's
   *  `PageDrawerToggleBridge` decides what it means on its page. */
  drawerToggleNonce?: number;
  /** The page changed: a chat drawer floating over the old one closes. */
  onDrawerDismiss?: () => void;
  /** New shell: the window's chat drawer is on screen (W2 polls the drawer's facts faster). */
  drawerVisible?: boolean;
  /** New shell: the drawer button meant the chat drawer itself. */
  onDrawerToggle?: () => void;
  /** New shell: this project's drawer facts, for the window's drawer (D5). */
  onDrawerFacts?: (vault: string, facts: DrawerFacts) => void;
  /** New shell: a drawer intent queued for this project (D5). */
  pendingDrawerIntent?: PendingDrawerIntent | null;
  onDrawerIntentConsumed?: (vault: string, nonce: number) => void;
  /** New shell: "Üyeleri yönet" was asked for this project from the drawer while it was not on
   *  screen (a nonce); the modal opens once this instance is active. */
  pendingManage?: (ManageMembersDetail & { nonce: number }) | null;
  onManageConsumed?: (vault: string, nonce: number) => void;
  /** Tek-kenar C2: prepared out of sight for a move to this target (laid out at full size under
   *  the project on screen, `inert`, not `hidden`); null otherwise. Never `isActive`. */
  preparing?: PrepareTarget | null;
  /** While preparing: what it shows, once a frame, for the window's gate. */
  onPrepared?: (vault: string, report: PrepareReport) => void;
  /** A Team request for the Global team (plan ekip-penceresi-v2, C6): its own window opens. */
  onGlobalTeam?: () => void;
}

export function ProjectInstance({
  vault, instanceId, isActive, sidebarCollapsed, onToggleSidebar, onRollup, pendingLink = null, onLinkConsumed,
  pendingStart = null, onStartConsumed, drawerToggleNonce = 0, onDrawerToggle, onDrawerDismiss,
  drawerVisible = false, onDrawerFacts, pendingDrawerIntent = null, onDrawerIntentConsumed,
  pendingManage = null, onManageConsumed, preparing = null, onPrepared, onGlobalTeam,
}: ProjectInstanceProps) {
  const globalTeamRef = useRef(onGlobalTeam);
  globalTeamRef.current = onGlobalTeam;
  const handlePrepared = useCallback((r: PrepareReport) => onPrepared?.(vault, r), [onPrepared, vault]);
  const newShell = useIsNewShell();
  /*
   * Both of these are per-instance identities that must survive every re-render: a new
   * QueryClient would drop the project's whole cache mid-session, and a new EventTarget would
   * silently orphan every listener already subscribed to the old one. Lazily initialised
   * through a ref rather than `useRef(create())`, which would construct (and throw away) a
   * fresh client on every single render.
   */
  const clientRef = useRef<QueryClient | null>(null);
  if (clientRef.current === null) clientRef.current = createInstanceQueryClient();
  const queryClient = clientRef.current;

  const busRef = useRef<EventTarget | null>(null);
  if (busRef.current === null) busRef.current = new EventTarget();
  const bus = busRef.current;

  // Which agent's thread a landed link asked the Agents page to open. Held here, above the page
  // router, because the page mounts only once the navigation it triggers has happened.
  const [automationFocus, setAutomationFocus] = useState<AutomationsFocus | null>(null);
  const focusSeq = useRef(0);
  const focusAutomation = useCallback((slug: string) => {
    focusSeq.current += 1;
    setAutomationFocus({ slug, nonce: focusSeq.current });
  }, []);
  const clearAutomationFocus = useCallback(() => setAutomationFocus(null), []);
  // What the Agents page was asked to open (a profile or the create flow), held here for the
  // same reason: the page mounts only after the navigation the request triggers.
  const [agentsFocus, setAgentsFocus] = useState<AgentsFocus | null>(null);
  const focusAgents = useCallback((focus: OpenAgentsDetail) => {
    focusSeq.current += 1;
    setAgentsFocus({ ...focus, nonce: focusSeq.current });
  }, []);
  const clearAgentsFocus = useCallback(() => setAgentsFocus(null), []);
  // "Üyeleri yönet" (plan-r10 1d): a modal over whatever is on screen, desktop only.
  const [manage, setManage] = useState<(ManageMembersDetail & { nonce: number }) | null>(null);
  const openManage = useCallback((detail: ManageMembersDetail) => {
    if (isMacPhoneSurface()) return;
    // The Global team is its own window now (C6), never a page of a project's list.
    if (detail.section === 'global' && globalTeamRef.current) { setManage(null); globalTeamRef.current(); return; }
    focusSeq.current += 1;
    setManage({ ...detail, nonce: focusSeq.current });
  }, []);
  const closeManage = useCallback(() => setManage(null), []);
  // The Team window's navigation closer (plan ai-team-alt-ekranlar, C10, input 1): a change of
  // the place Shell shows closes it, against the place it was opened on. An open that itself
  // navigates (a deep link) moves the baseline once, to where it lands.
  const placeRef = useRef<string | null>(null);
  const baselineRef = useRef<{ key: string | null; nonce: number; moved: boolean; at: number } | null>(null);
  const manageNonce = manage?.nonce ?? null;
  useEffect(() => {
    baselineRef.current = manageNonce === null ? null : { key: placeRef.current, nonce: manageNonce, moved: false, at: Date.now() };
  }, [manageNonce]);
  const onPlace = useCallback((place: ShownPlace) => {
    const key = placeKey(place);
    placeRef.current = key;
    const base = baselineRef.current;
    if (!base || base.key === key) return;
    if (!base.moved && Date.now() - base.at < OPEN_NAVIGATES_MS) { baselineRef.current = { ...base, key, moved: true }; return; }
    setManage(null);
  }, []);
  // The list's own member press opens the chat beside it (plan ekip-penceresi-v2, C2): the place
  // change that causes (a page under the window, the chat expanding) moves the baseline once
  // instead of closing the list.
  const onTeamListOpen = useCallback(() => {
    const base = baselineRef.current;
    if (base) baselineRef.current = { ...base, moved: false, at: Date.now() };
  }, []);
  // Input 3: the project going inactive by any path closes it (the draft store keeps the text).
  useEffect(() => { if (!isActive) setManage(null); }, [isActive]);
  // The window's queued "Üyeleri yönet" for this project: taken once, when this project is on screen.
  useEffect(() => {
    if (pendingManage === null || !isActive) return;
    onManageConsumed?.(vault, pendingManage.nonce);
    const { nonce: _nonce, ...detail } = pendingManage;
    openManage(detail);
  }, [pendingManage, isActive, vault, onManageConsumed, openManage]);
  const consumeLink = useCallback((nonce: number) => onLinkConsumed?.(vault, nonce), [onLinkConsumed, vault]);
  const consumeStart = useCallback((nonce: number) => onStartConsumed?.(vault, nonce), [onStartConsumed, vault]);

  // A board's home agent conversations outlive the Whiteboard page, never their project:
  // closing or evicting this instance ends them (and their `claude`).
  useEffect(() => () => dropBoardAgentScratch({ vault }), [vault]);

  // The window's registry reaches this client on refocus; the cleanup frees it with the tab.
  useEffect(() => registerInstanceClient(queryClient), [queryClient]);
  // Page data refreshes when this project's kinds move on the server (C4).
  useChangeFeed(queryClient, vault);
  // Page-data polling follows visibility. Nothing else does — see this file's header.
  // A preparing instance loads as the active one does (C2): what it lands on must be there.
  const loading = isActive || preparing !== null;
  useEffect(() => {
    setInstanceActive(queryClient, loading);
  }, [queryClient, loading]);

  return (
    /*
     * `hidden` + `inert` is the whole hiding mechanism, and both halves are needed: `hidden`
     * (backed by the `!important` rule in ProjectInstance.css) takes the subtree out of layout
     * so nothing measures or paints it, and `inert` takes it out of the focus and interaction
     * order so a keystroke meant for the visible project can never land in a hidden one.
     */
    <div
      className="project-instance"
      data-instance={instanceId}
      data-instance-vault={vault}
      data-shell={newShell ? 'new' : undefined}
      data-active={isActive ? 'true' : undefined}
      data-preparing={preparing && !isActive ? 'true' : undefined}
      hidden={!isActive && !preparing}
      inert={!isActive}
    >
      <QueryClientProvider client={queryClient}>
        <VaultProvider vault={vault} instanceId={instanceId} isActive={isActive} bus={bus}>
          <ProjectProvider>
            <I18nProvider>
              {/* The page shell is a part (lib/parts.ts): on the phone it loads behind the home
                  after the first paint; the desk holds it before its first render. */}
              <Part of="shell" defer render={(m) => (
              <m.Shell sidebarCollapsed={sidebarCollapsed} onToggleSidebar={onToggleSidebar}
                preparing={isActive ? null : preparing} onPrepared={handlePrepared} onPlace={onPlace}>
                {(nav) => (
                  <>
                    {/* Under the window's first Chat the page is not built until it can be seen
                        (Shell, useCoveredPageHold.ts); the bridges below stay. */}
                    {nav.pageHeld ? null : newShell ? (
                      <NewShellPage nav={nav}>
                        <PageRouter
                          nav={nav}
                          automationFocus={automationFocus}
                          onAutomationFocusDone={clearAutomationFocus}
                          agentsFocus={agentsFocus}
                          onAgentsFocusDone={clearAgentsFocus}
                        />
                      </NewShellPage>
                    ) : (
                      <PageRouter
                        nav={nav}
                        automationFocus={automationFocus}
                        onAutomationFocusDone={clearAutomationFocus}
                        agentsFocus={agentsFocus}
                        onAgentsFocusDone={clearAgentsFocus}
                      />
                    )}
                    <AgentPageNavBridge nav={nav} />
                    <OpenAgentsBridge onManage={openManage} onTeamListOpen={onTeamListOpen} />
                    <OpenStatsBridge nav={nav} />
                    <NavFocusAgentsBridge nav={nav} onAgentsFocus={focusAgents} />
                    <AppLinkBridge
                      nav={nav}
                      link={pendingLink}
                      onConsumed={consumeLink}
                      onAutomationFocus={focusAutomation}
                      onAgentsFocus={focusAgents}
                    />
                    <StartIntentBridge start={pendingStart} onConsumed={consumeStart} />
                    {/* An app install he started keeps its next step when he leaves Apps (K8). */}
                    <m.InstallFollower />
                    {newShell && <PageDrawerToggleBridge page={nav.page} nonce={drawerToggleNonce} onDrawerToggle={onDrawerToggle} onPageChange={onDrawerDismiss} />}
                    {newShell && <DrawerPageBridge nav={nav} />}
                  </>
                )}
              </m.Shell>
              )} />
              {/* BEFORE `AgentSurface`, and that is not cosmetic. Sibling effects are flushed
                  in tree order, so this subscribes to the bus before the surface's first
                  publish fires — mounted after it, the opening rollup would be emitted into
                  an empty bus and dropped. The chrome would then hold `rollup: null` for a
                  project that had already said what it was doing: its badge would sit blank
                  until the next status flip, and the ceiling would refuse to evict it. */}
              <RollupBridge vault={vault} onRollup={onRollup} />
              {/* The new shell's drawer facts: before `AgentSurface` for the same reason. */}
              {newShell && <DrawerFactsBridge vault={vault} drawerVisible={drawerVisible} onFacts={onDrawerFacts} />}
              {/* Mounted OUTSIDE Shell, exactly as it was at the app root: the agent floater
                  keeps its PTY/scrollback alive across navigation and collapse/expand, which
                  only holds while it is not remounted by the page switch. */}
              {/* The member edit gate (plan ekip-penceresi-v2, Decision 4): ABOVE both the chat
                  surface (the member panel's Profile) and the Team window, so a form edits the
                  same way from every door and a member switch asks before it replaces one. */}
              {/* The chat surface is a part (lib/parts.ts): on the phone it loads behind the home
                  after the first paint, at once when the open is for a chat (a link) or an intent
                  waits for it. The intent bridge lives inside it, after the surface: an early tap
                  stays pending (pendingDrawerIntent) until the surface that listens is there. */}
              <Part of="chat" defer={!(pendingDrawerIntent || wasOpenedForLink())} render={(m) => (
              <m.MemberEditProvider>
                <m.AgentSurface stageBesideDrawer={drawerVisible}
                  arrival={newShell && pendingDrawerIntent && landsOnChat(pendingDrawerIntent.intent) ? pendingDrawerIntent : null} />
                {/* AFTER the surface: an intent rung before it subscribed would be lost. */}
                {newShell && <m.DrawerIntentBridge pending={pendingDrawerIntent} onConsumed={onDrawerIntentConsumed} />}
                {manage && isActive && <m.ManageMembersModal focus={manage} onClose={closeManage} />}
                {manage && isActive && <ManageCloser onClose={closeManage} />}
              </m.MemberEditProvider>
              )} />
            </I18nProvider>
          </ProjectProvider>
        </VaultProvider>
      </QueryClientProvider>
    </div>
  );
}

/** An open request that navigates lands within this long of the open: its first place change
 *  moves the baseline instead of closing the window it just opened. */
const OPEN_NAVIGATES_MS = 600;

/**
 * The Team window's navigation closer, input 2 (C10): on this instance's bus, a landing drawer
 * intent (DrawerIntentBridge and OpenAgentsBridge's direct emit), any page intent and any History
 * pick close the window, even onto what is already under it. Rendered inside `VaultProvider`,
 * where the bus is; only while the window is open.
 */
function ManageCloser({ onClose }: { onClose: () => void }) {
  useInstanceEvent<DrawerIntent>(DRAWER_INTENT_EVENT, (intent) => { if (intentCloses(intent)) onClose(); });
  useInstanceEvent(DRAWER_PAGE_EVENT, () => onClose());
  useInstanceEvent(OPEN_SESSION_EVENT, () => onClose());
  return null;
}
