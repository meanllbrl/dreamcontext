import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installExternalLinkHandler } from './lib/externalLinks';
import { sweepExpiredPins } from './lib/pinStore';
import { sweepExpired as sweepExpiredChecklists } from './lib/checklistStore';
import { checkEmbedFrame, isFramedByForeignParent } from './lib/frameGuard';
import { hydratePhoneKeep } from './lib/phoneKeep';
import { installHapticDelegate } from './lib/haptics';
import { installNoFocusZoom } from './lib/noFocusZoom';
import { installNoPagePinch } from './lib/noPagePinch';
import { markBoot } from './lib/bootMarks';

/**
 * The boot both entries share (telefon-kucuk-paket C1): what main.tsx did before it became the
 * dispatcher. `entries/desk.tsx` and `entries/phone.tsx` call {@link boot} once; the desk adds its
 * own lines (the app-link listener, the title-bar classes) before it.
 */

/** Marks the first commit (C6): its layout effect runs once the whole first tree is committed. */
function RenderMark(): null {
  useLayoutEffect(() => { markBoot('dc:render'); }, []);
  return null;
}

function draw(): void {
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
}

/**
 * Installs the page-wide listeners, sweeps storage, then draws. `before` (the phone entry on a
 * non-phone layout, or an open for a chat) is awaited before the first render; its rejection
 * rejects this promise, and the dispatcher takes its failure path (main.tsx).
 */
export async function boot(before?: () => Promise<unknown>): Promise<void> {
  // A link is the one thing on the page that can destroy the app: the desktop shell has
  // no back button, so following a URL in-place leaves nothing to return with. Install
  // the interceptor before the first render so no surface can be clicked without it.
  installExternalLinkHandler();
  // The phone's haptics (lib/haptics.ts): one listener gives every shared control its tick.
  installHapticDelegate();
  // iOS only, only while Excalidraw's text box has focus: no focus zoom there either.
  installNoFocusZoom();
  // A touch phone: two fingers never zoom the page, only a surface that zooms on its own.
  installNoPagePinch();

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

  // Framed by a page of another origin (an approved web card redirecting its frame here, a site
  // clickjacking an "allow" button): draw nothing. The server's frame gate is the first wall;
  // this is the one an old WebKit without Fetch Metadata still meets.
  if (!isFramedByForeignParent(window)) {
    // The phone reads back the chats it kept (lib/phoneKeep.ts) BESIDE the first render, never
    // before it (telefon-kucuk-paket, root 2): the home draws from what is ready (its list is kept
    // in localStorage), and the kept pictures and chat tails fill in as the read lands. A no-op on
    // the desktop.
    void hydratePhoneKeep().then(() => markBoot('dc:kept'), () => markBoot('dc:kept'));
    if (before) await before();
    draw();
    return;
  }
  // The one framed page that draws: an app's own window, once the server vouches for its token.
  if (before) await before();
  void checkEmbedFrame(window).then((ok) => { if (ok) draw(); });
}
