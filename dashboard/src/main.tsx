import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts ship IN the bundle (variable woff2 via @fontsource). They used to be a
// render-blocking <link> to fonts.googleapis.com: first paint waited on a network
// round-trip, and with no network the launcher sat blank for seconds.
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import { App } from './App';
// The phone's liquid glass (pwa-liquid-glass): every rule is scoped under body[data-phone-glass].
import './styles/phoneGlass.css';
import { installExternalLinkHandler } from './lib/externalLinks';
import { installAppLinkListener } from './lib/appLink';
import { sweepExpiredPins } from './lib/pinStore';
import { sweepExpired as sweepExpiredChecklists } from './lib/checklistStore';
import { checkEmbedFrame, isFramedByForeignParent } from './lib/frameGuard';
import { hydratePhoneKeep } from './lib/phoneKeep';
import { installHapticDelegate } from './lib/haptics';
import { installNoFocusZoom } from './lib/noFocusZoom';
import { markBoot } from './lib/bootMarks';

markBoot('dc:dispatch');
markBoot('dc:boot');

/** Marks the first commit (C6): its layout effect runs once the whole first tree is committed. */
function RenderMark(): null {
  useLayoutEffect(() => { markBoot('dc:render'); }, []);
  return null;
}

// A link is the one thing on the page that can destroy the app: the desktop shell has
// no back button, so following a URL in-place leaves nothing to return with. Install
// the interceptor before the first render so no surface can be clicked without it.
installExternalLinkHandler();
// The phone's haptics (lib/haptics.ts): one listener gives every shared control its tick.
installHapticDelegate();
// iOS only, only while Excalidraw's text box has focus: no focus zoom there either.
installNoFocusZoom();

// THE JANITOR. Both TTL sweeps run here, once per boot, because `localStorage` is one
// ~5MB quota shared by every project this origin has ever opened — and neither store has a
// natural moment of its own to run in (a chat pane only ever sees its OWN conversation; the
// checklist window only its own checklist). Left unwired, `dc.chatpins.v1.*` and
// `dc.checklist.*` grow monotonically, and the failure when the quota is reached is SILENT
// in the worst way: `setItem` throws, every writer's best-effort catch swallows it, and
// persistence just stops working everywhere at once.
//
// Boot is the right moment — it is the only point at which no surface owns the data, so a
// sweep can't race a live writer. Wrapped anyway: a janitor must never be the reason the app
// fails to start (both sweeps are internally hardened, this is the belt on top of that).
try {
  const now = Date.now();
  sweepExpiredPins(now);
  sweepExpiredChecklists(now);
  // Retired 0.41.14 with the What's New popup: its read marks have no reader left.
  localStorage.removeItem('dreamcontext.dashboard.announcementsSeen');
} catch (err) {
  console.error('[boot] storage sweep failed (continuing):', err);
}

// `dreamcontext://` links (a clicked banner). Only the launcher and project windows act on
// them — the installer checks the label — and it takes whatever the shell parked on a cold
// launch, which is why it runs at boot rather than inside any one surface's mount.
installAppLinkListener();

// Inside the desktop shell the window uses the macOS "overlay" title-bar style:
// the native title bar is transparent and the traffic-light buttons float over
// our own header. Flag the document so the header can reserve room for them.
// Windows/Linux keep the native title bar: no traffic lights, so `tauri-native-frame`
// lets a header drop the gap it reserves for them.
const isTauri = !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
if (isTauri && navigator.platform.toLowerCase().includes('mac')) {
  document.documentElement.classList.add('tauri-overlay');
} else if (isTauri) {
  document.documentElement.classList.add('tauri-native-frame');
}

// Framed by a page of another origin (an approved web card redirecting its frame here, a site
// clickjacking an "allow" button): draw nothing. The server's frame gate is the first wall;
// this is the one an old WebKit without Fetch Metadata still meets.
const draw = () => {
  markBoot('dc:draw');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
      <RenderMark />
    </StrictMode>,
  );
  // The phone's opening animation (index.html `#dc-splash`) ends once the first screen has been
  // painted: two frames after the render is queued, never a fixed wait. A no-op everywhere else.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    (window as unknown as { __dcSplashDone?: () => void }).__dcSplashDone?.();
  }));
};
// The phone reads back the chats it kept (lib/phoneKeep.ts) BESIDE the first render, never
// before it (telefon-kucuk-paket, root 2): the home draws from what is ready (its list is kept in
// localStorage), and the kept pictures and chat tails fill in as the read lands. A no-op on the
// desktop.
if (!isFramedByForeignParent(window)) {
  void hydratePhoneKeep().then(() => markBoot('dc:kept'), () => markBoot('dc:kept'));
  draw();
}
// The one framed page that draws: an app's own window, once the server vouches for its token.
else void checkEmbedFrame(window).then((ok) => { if (ok) draw(); });
