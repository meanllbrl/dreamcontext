import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { useVault } from '../../../context/VaultContext';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { SearchIcon } from '../../sleepy/TypeIcons';
import { useChromeSlots } from '../chromeSlots';
import { useChrome } from '../WindowChrome';
import { phoneAllows } from '../../../lib/phoneSurface';
import { SleepDebtTracker } from '../SleepDebtTracker';
import type { Page } from '../Sidebar';
import { openAgentSurface } from '../../../lib/agentSettings';
import { useNavBadges } from '../useNavBadges';
import { Rail } from './Rail';
import { PageTabs } from './PageTabs';
import { readDeviceShell } from '../../../lib/uxMode';
import { SetupStatusChip } from './SetupStatusChip';

interface NewShellControlsProps {
  activePage: Page;
  /** The picked page is not on screen yet (see `Rail`). */
  navPending?: boolean;
  onNavigate: (page: Page) => void;
  onOpenSearch: () => void;
}

/**
 * One project's part of the new shell's window chrome, portalled into the window's slots the
 * way `Header` does it for the classic bar: the rail, the search button and ← →, the sleep
 * tracker and update badge. They stay mounted HERE, inside this instance's providers, because
 * every one of them is per project. Only the ACTIVE instance renders them (a portal escapes the
 * hidden instance's `inert` shroud), and it keeps them while the Threads window is in front of it:
 * the bar stays as it was, nothing in it is lit, and a press brings the project back first.
 */
export function NewShellControls({ activePage, navPending = false, onNavigate, onOpenSearch }: NewShellControlsProps) {
  const { vault, isActive, bus } = useVault();
  const slots = useChromeSlots();
  const { t } = useI18n();
  // ← → are the window's (navigation B): one list of places across every project.
  const { history, activeVault, threadsShown, leaveThreads, goToPlace } = useChrome();
  const under = !isActive && threadsShown && !!vault && vault === activeVault;
  const backTitle = history.backLabel ? t('shell.nav.backTo').replace('{place}', () => history.backLabel as string) : t('shell.back');
  const forwardTitle = history.forwardLabel ? t('shell.nav.forwardTo').replace('{place}', () => history.forwardLabel as string) : t('shell.forward');
  // Above the `isActive` return, so it lives as long as the project: the chat surface publishes
  // its rollup and expanded state on CHANGE only, and a rail that remounted on every switch back
  // would start from zero and miss them (no badge, the wrong row lit).
  const badges = useNavBadges();
  // A phone's title bar holds neither search nor the sleep tracker's face: both are the Mac's.
  const phone = useIsMobile();
  if (!isActive && !under) return null;
  // Under Threads a page press is a window move (as a drawer row's is): it leaves Threads, lands on
  // that page and is remembered by ← →.
  const openPage = (page: Page) => { if (under && vault) goToPlace({ vault, kind: 'page', page, id: null, label: null }); else onNavigate(page); };
  const openChat = () => { if (under && vault) goToPlace({ vault, kind: 'chat' }); else openAgentSurface(bus); };
  const comeBack = under ? leaveThreads : undefined;
  // The local new shell (tek-kenar C7): pages are tabs in the title bar and search sits on the
  // right; a device shell keeps the rail and dev's left search.
  const local = !readDeviceShell();
  const search = !phone && (
    <button type="button" className="ns-tb-btn" data-no-drag onClick={() => { comeBack?.(); onOpenSearch(); }} title={t('shell.search')} aria-label={t('shell.search')} data-testid="ns-search">
      <SearchIcon size={15} />
    </button>
  );
  return (
    <>
      {!local && slots.rail && createPortal(<Rail activePage={activePage} onNavigate={openPage} onChat={openChat} badges={badges} navPending={navPending} unlit={under} />, slots.rail)}
      {local && slots.tabs && createPortal(<PageTabs activePage={activePage} onNavigate={openPage} onChat={openChat} badges={badges} unlit={under} />, slots.tabs)}
      {slots.left && createPortal(
        <>
          {!local && search}
          <span className="ns-tb-nav">
            <button type="button" className="ns-tb-btn" data-no-drag disabled={!history.canBack} onClick={history.back} title={backTitle} aria-label={backTitle} data-testid="ns-back" data-move>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M8.5 3 4.5 7l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <button type="button" className="ns-tb-btn" data-no-drag disabled={!history.canForward} onClick={history.forward} title={forwardTitle} aria-label={forwardTitle} data-testid="ns-forward" data-move>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M5.5 3 9.5 7l-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </span>
        </>,
        slots.left,
      )}
      {slots.right && createPortal(
        <>
          {local && search}
          {/* Only what the phone may read: on the tunnel a control whose route is refused is not
              drawn at all (no local refusal, `window.__dcPhoneRefused` stays 0). */}
          {/* Draws nothing unless something big stops the app (lib/setupStatus.ts). */}
          {!phone && phoneAllows('GET', '/api/onboarding/readiness') && <SetupStatusChip onLeave={comeBack} />}
          {!phone && phoneAllows('GET', '/api/sleep') && <SleepDebtTracker onOpen={() => openPage('sleep')} onRun={comeBack} />}
        </>,
        slots.right,
      )}
    </>
  );
}
