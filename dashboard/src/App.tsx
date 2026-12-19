import { embedGrant } from './lib/frameGuard';
import { lazyWithReload } from './lib/lazyWithReload';
import { ShellModeProvider } from './lib/uxMode';
import { markOpenedForLink, markPageRequested } from './lib/windowLaunch';
import { isShellPage } from './lib/shellPage';
import { LauncherRoot } from './components/layout/LauncherRoot';
import { Part } from './lib/parts';
import { Component, Suspense, lazy, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createInstanceQueryClient, registerInstanceClient } from './lib/instanceQueryClient';
import { useChangeFeed } from './hooks/useChangeFeed';
import { initWindowActivity } from './lib/windowActivity';
import { initAgentSettingsFromServer, readAgentSettings } from './lib/agentSettings';
import { initLightMode } from './lib/lightMode';
import { initMotionClock } from './lib/motionClock';
import { ThemeProvider } from './context/ThemeContext';
import { I18nProvider } from './context/I18nContext';
import { WindowChrome } from './components/layout/WindowChrome';
import { ASSISTANT_VAULT } from './components/assistant/assistantVault';
import { VaultProvider } from './context/VaultContext';
import { isStartIntent, type StartIntent } from './lib/desktop';
import { isMacPhoneSurface } from './lib/phoneSurface';

/*
 * Boot, before the first QueryClient polls: the window's focus/visibility (every poll and every
 * endless animation follows it), the clock that steps every endless animation at 12 fps instead
 * of on every display frame, the saved settings (Light mode and the terminal renderer need the
 * real values, not the launch origin's empty localStorage), then Light mode itself.
 */
initWindowActivity();
initMotionClock();
if (new URLSearchParams(window.location.search).has('checklist')) {
  // The pinned checklist window makes zero API calls (plan §1.9): it follows the setting this
  // origin already holds and knows nothing about the machine (Auto stays off there).
  void initLightMode({ ready: Promise.resolve(readAgentSettings()), fetchMachine: () => Promise.reject(new Error('no API')) });
} else {
  void initAgentSettingsFromServer();
  void initLightMode();
}

/**
 * The window-level query cache: the launcher's project list, the server version handshake,
 * the upgrade banner. All of it is per-SERVER or per-machine, never per-vault, so it is the
 * one cache a window can share. Each open project gets its OWN client inside its
 * `ProjectInstance` — see `lib/instanceQueryClient.ts` for why that separation matters.
 *
 * One client for both branches below because they are mutually exclusive: a window is either
 * the launcher or a vault window, never both.
 */
const windowQueryClient = createInstanceQueryClient();
// The window client is always active: it holds the launcher list and the version handshake.
registerInstanceClient(windowQueryClient);

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <h1>Something went wrong.</h1>
          <p>{this.state.error.message}</p>
          <button onClick={() => window.location.reload()}>Reload</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Read the `?vault=` URL param ONCE at module load. Absent → launcher mode (render
 * LauncherPage); present → the window's FIRST CHIP.
 *
 * It no longer pins anything globally. A window used to be one project, so the vault could be
 * a module-level fact that every request read back out of the API client; now a window holds
 * several live projects at once and that global would be shared state between unrelated ones.
 * The vault travels down the tree per instance instead (`VaultProvider` → `useApi()`), and
 * this param only decides which project the window opens WITH.
 */
const params = new URLSearchParams(window.location.search);
const initialVault = params.get('vault');
const checklistId = params.get('checklist');
const assistantMode = params.get('assistant') === '1';
/** `?viewer=<project-relative path>&vault=<v>`: the small document window (`openViewerWindow`). */
const viewerPath = params.get('viewer');
/** `?present=<json>&vault=<v>`: a presentation tab in its own window (`openPresentWindow`). */
const presentPayload = params.get('present');
const PresentWindow = lazy(() => import('./components/appLink/PresentWindow'));
/** `?boardprint=<slug>`: a whiteboard drawn for `dreamcontext whiteboard export` (headless). */
const boardPrintSlug = params.get('boardprint');
const BoardPrint = lazy(() => import('./components/whiteboard/BoardPrint'));
/** `?embed=`: an App's window showing one dreamcontext screen. Its own chunk: it pulls the Tasks,
 *  Roadmap and AI Team pages, which no other window needs at boot (super/telefon-hiz). */
const EmbedRoot = lazyWithReload('EmbedRoot', () => import('./components/embed/EmbedRoot').then((m) => ({ default: m.EmbedRoot })));
/** `?inbox=1`: the Notifications window (`openInboxWindow`). */
const inboxMode = params.get('inbox') === '1';
/** `?haptik=1`: the phone's haptic test on a page of its own (no Mac link needed). */
const haptikMode = params.has('haptik');
const HaptikPage = lazy(() => import('./components/phone/HaptikPage'));
/**
 * `&open=<dreamcontext:// link>`: the link this project window was built to land. Read once and
 * then taken OFF the URL, so a reload of the window does not land the same link again.
 */
const initialLink = params.get('open');
/** `?page=<page>`: the page this window was asked to show wins over the first Chat (windowLaunch.ts). */
if (isShellPage(params.get('page'))) markPageRequested();
if (initialLink !== null) {
  markOpenedForLink();
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('open');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch (err) {
    console.warn('[app-link] could not clear the landed link from the URL:', err);
  }
}
/**
 * `&start=initializer`: the onboarding hand-off asked this NEW window to start a chat (only
 * `openVaultWindow` writes it). Read once, taken off the URL like `open` so a reload starts
 * nothing, and narrowed to the closed set: any other value is dropped.
 * On the phone (Mac mode) the intent is ignored: a link someone else sent must never start work on
 * the Mac (D9b). `open=` stays: it only navigates.
 */
const startParam = params.get('start');
const initialStart: StartIntent | null = isStartIntent(startParam) && !isMacPhoneSurface() ? startParam : null;
if (params.has('start')) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('start');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch (err) {
    console.warn('[start-intent] could not clear the start intent from the URL:', err);
  }
}
/** The viewer's own bus: a lone window with no chips and no siblings. */
const viewerBus = new EventTarget();
/** The notch's one project instance has no chip strip and no siblings — its bus is its own. */
const assistantBus = new EventTarget();

export function App() {
  // The window client follows the machine's kinds (C4): the launcher list, the Space chips.
  useChangeFeed(windowQueryClient, 'global');
  // An app's window, embedding one dreamcontext screen (`?embed=`, plan r19 W4).
  const embed = embedGrant();
  if (embed) return <ErrorBoundary><Suspense fallback={null}><EmbedRoot grant={embed} /></Suspense></ErrorBoundary>;

  // The pinned checklist window (`?checklist=<id>`) — a separate, narrow-capability OS
  // window (plan §1.9). `ThemeProvider` is mandatory here, not decorative: it is what writes
  // `data-theme` onto <html>, which the whole dark palette (and `MarkdownPreview`, which
  // renders item text) is keyed off. This window makes zero API calls and never pins an
  // active vault — `vault` is read straight off the URL and passed through as a plain prop.
  if (haptikMode) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <I18nProvider>
            <Suspense fallback={null}><HaptikPage /></Suspense>
          </I18nProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  if (checklistId) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <Part of="windows" render={(m) => <m.ChecklistWindow id={checklistId} vault={params.get('vault')} />} />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  /*
   * The dreamcontext Assistant's notch (`?assistant=1`, window label `assistant`) — a panel at
   * the top of the screen, opened by the Rust shell (desktop/src-tauri/src/assistant.rs).
   *
   * ONE `VaultProvider`, pinned to the HIDDEN vault `__assistant__`: the reused ChatPane makes
   * the same per-vault REST calls as in any project (history, attachments, file previews,
   * voice), and the server resolves `__assistant__` for loopback desktop callers only. It is
   * never a chip, never in the Launcher, never in `vaults.json`.
   */
  if (assistantMode) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <QueryClientProvider client={windowQueryClient}>
            <I18nProvider>
              <VaultProvider vault={ASSISTANT_VAULT} instanceId="assistant" isActive bus={assistantBus}>
                <Part of="windows" render={(m) => <m.Notch />} />
              </VaultProvider>
            </I18nProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  /*
   * The document viewer (`?viewer=`, window label `viewer-<hash>`): one file, formatted. Under a
   * `VaultProvider` for its vault because the file routes it reads are vault-scoped. Runs under
   * the narrow `viewer-*` capability, so nothing in it may emit events or build windows.
   */
  // A presentation tab in its own window: the viewer's narrow capability, its own bus.
  if (presentPayload !== null) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <QueryClientProvider client={windowQueryClient}>
            <I18nProvider>
              <VaultProvider vault={params.get('vault') ?? ''} instanceId="viewer" isActive bus={viewerBus}>
                <Suspense fallback={null}><PresentWindow payload={presentPayload} /></Suspense>
              </VaultProvider>
            </I18nProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  if (viewerPath !== null) {
    const vault = params.get('vault') ?? '';
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <QueryClientProvider client={windowQueryClient}>
            <I18nProvider>
              <VaultProvider vault={vault} instanceId="viewer" isActive bus={viewerBus}>
                <Part of="windows" render={(m) => <m.ViewerWindow path={viewerPath} />} />
              </VaultProvider>
            </I18nProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  // `whiteboard export`: one board, drawn the way the app draws it, for a headless browser to
  // photograph section by section (components/whiteboard/BoardPrint.tsx). Light, always.
  if (boardPrintSlug) {
    return (
      <ErrorBoundary>
        <ThemeProvider forced="light">
          <QueryClientProvider client={windowQueryClient}>
            <I18nProvider>
              <VaultProvider vault={params.get('vault')} instanceId="boardprint" isActive bus={viewerBus}>
                <Suspense fallback={null}><BoardPrint slug={boardPrintSlug} /></Suspense>
              </VaultProvider>
            </I18nProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  // The Notifications window (`?inbox=1`): recent banners, each one routed like its banner.
  if (inboxMode) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <QueryClientProvider client={windowQueryClient}>
            <I18nProvider>
              <Part of="windows" render={(m) => <m.InboxWindow />} />
            </I18nProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  // No vault pinned → this is the Launcher window (list of all projects).
  if (!initialVault) {
    return (
      <ErrorBoundary>
        <QueryClientProvider client={windowQueryClient}>
          <ThemeProvider>
            <I18nProvider>
              <ShellModeProvider>
                <LauncherRoot />
              </ShellModeProvider>
            </I18nProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    );
  }

  /*
   * A vault window. Everything that used to be rendered here directly — Shell, the page
   * router, the agent surface — now belongs to a ProjectInstance, and this window may hold
   * more than one of them. `WindowChrome` owns the chip strip and mounts them.
   *
   * Theme and locale sit ABOVE the chrome because they are properties of the window, not of
   * any project in it: `ThemeProvider` writes `data-theme` onto <html> (one document, one
   * palette), and the chrome's own `UpgradeRelaunchBanner` reads translations, so it needs a
   * locale in scope before any instance exists.
   */
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <QueryClientProvider client={windowQueryClient}>
          <I18nProvider>
            <ShellModeProvider>
              <WindowChrome initialVault={initialVault} initialLink={initialLink} initialStart={initialStart} />
            </ShellModeProvider>
          </I18nProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
