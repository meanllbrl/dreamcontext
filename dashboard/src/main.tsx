/**
 * The dispatcher (telefon-kucuk-paket C1, D1): one index.html, two entries. It holds the base CSS
 * (so Vite writes ONE render-blocking stylesheet link on every surface, and the first painted frame
 * is themed) and nothing of the app: it imports the phone entry on Mac mode's phone surface and the
 * desk entry everywhere else.
 */
// Fonts ship IN the bundle (variable woff2 via @fontsource). They used to be a
// render-blocking <link> to fonts.googleapis.com: first paint waited on a network
// round-trip, and with no network the launcher sat blank for seconds.
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles/global.css';
import './styles/tags.css';
// The phone's liquid glass (pwa-liquid-glass): every rule is scoped under body[data-phone-glass].
import './styles/phoneGlass.css';
import { markBoot } from './lib/bootMarks';
import { isMacPhoneSurface } from './lib/phoneSurface';

markBoot('dc:dispatch');

/** How many boots in a row failed to load their entry (this tab, this session). */
const FAILS_KEY = 'dc-entry-fails';

function fails(): number {
  try { return Number(window.sessionStorage.getItem(FAILS_KEY) ?? '0') || 0; } catch { return 0; }
}
function setFails(n: number): void {
  try {
    if (n > 0) window.sessionStorage.setItem(FAILS_KEY, String(n));
    else window.sessionStorage.removeItem(FAILS_KEY);
  } catch { /* private mode: the next boot counts from zero */ }
}

/** Asks the service worker to forget its kept shell (at most ~1 s), so the next navigation goes to
 *  the network as on a fresh install. */
async function dropKeptShell(): Promise<void> {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  const ctl = sw?.controller;
  if (!ctl) return;
  await new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(resolve, 1000);
    ch.port1.onmessage = () => { clearTimeout(timer); resolve(); };
    try { ctl.postMessage({ type: 'dc-drop-shell' }, [ch.port2]); } catch { clearTimeout(timer); resolve(); }
  });
}

/** The window's error screen (the same markup as App's ErrorBoundary), drawn without the app. */
function showBroken(err: unknown): void {
  (window as unknown as { __dcSplashDone?: () => void }).__dcSplashDone?.();
  const root = document.getElementById('root');
  if (!root) return;
  const box = document.createElement('div');
  box.className = 'error-boundary';
  const h = document.createElement('h1');
  h.textContent = 'Something went wrong.';
  const p = document.createElement('p');
  p.textContent = err instanceof Error ? err.message : String(err);
  const b = document.createElement('button');
  b.textContent = 'Reload';
  b.onclick = () => { setFails(0); window.location.reload(); };
  box.append(h, p, b);
  root.replaceChildren(box);
}

/**
 * A failed entry (its file gone after a rebuild, or a part the first render awaits): reload once;
 * then drop the kept shell and reload again (the network brings the current build, or the offline
 * page); then the error screen. The splash never stays forever.
 */
async function failed(err: unknown): Promise<void> {
  console.error('[boot] the app did not load:', err);
  const n = fails() + 1;
  setFails(n);
  if (n === 1) { window.location.reload(); return; }
  if (n === 2) { await dropKeptShell(); window.location.reload(); return; }
  setFails(0);
  showBroken(err);
}

const entry = isMacPhoneSurface() ? import('./entries/phone') : import('./entries/desk');
void entry.then((m) => m.start()).then(() => setFails(0), failed);
