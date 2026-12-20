/**
 * A window whose page is older than the server it talks to reloads ITSELF (telefon-eski-sayfa).
 *
 * The phone app opens from the service worker's kept shell (instant open), and iOS keeps a Home
 * Screen app alive for days: after the Mac updates, the page on the phone stays the old build
 * until something reloads it, and nothing did, so the owner saw "Reload it with Cmd+R" on a phone.
 * The Mac window has the same gap after a server restart under it.
 *
 * The reload waits for a safe moment: never while words the owner wrote are unsent (a draft, a
 * queued or held message), a voice take is recording, pending or on its way (`unsentText.ts`), and,
 * never while a dialog is open or the focused field holds text, hidden page or not (a
 * half-filled form keeps its words only in its component).
 * A wait longer than {@link WAIT_BANNER_MS} also shows the banner, so a page held back by an
 * unsent draft never sits on the old build unannounced. It
 * drops the service worker's kept shell first, so the reload fetches the new build instead of
 * opening the old one again. One try per server version per tab: a reload that did not help (a
 * desktop app whose own files are older) shows the banner instead, never a loop.
 */
import { useEffect, useState } from 'react';
import { hasUnsentText } from './unsentText';

/** -1 / 0 / 1 for `a` vs `b` as dotted numeric versions (a pre-release tag is ignored), null when either is unparsable. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  const parse = (v: string | null | undefined) => (typeof v === 'string' && /^\d+(\.\d+)*/.test(v) ? v.match(/^\d+(\.\d+)*/)![0].split('.').map(Number) : null);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The tab's record of the server version a self-reload was already tried for. */
export const STALE_RELOAD_KEY = 'dc-stale-page-reload';
/** How often a reload held back for a safe moment looks again. */
export const SAFE_MOMENT_POLL_MS = 2_000;
/** A reload held back this long shows the banner beside the wait. */
export const WAIT_BANNER_MS = 15_000;

export type StaleStep =
  /** The page is not older than the server (or a version is unknown). */
  | 'none'
  /** Older, but unsent words or a voice take are in hand: look again in a moment. */
  | 'wait'
  /** Older and safe: reload now. */
  | 'reload'
  /** Older, and a reload for this server version already ran without helping: tell the owner. */
  | 'banner';

/** Pure: what a window with page version `page` does against server version `server`. */
export function staleReloadStep(s: {
  server: string | null | undefined;
  page: string;
  triedFor: string | null;
  unsent: boolean;
  /** A dialog is open, or the focused field holds text (a hidden page too). */
  busy: boolean;
}): StaleStep {
  if (compareVersions(s.server, s.page) !== 1) return 'none';
  if (s.triedFor === s.server) return 'banner';
  if (s.unsent || s.busy) return 'wait';
  return 'reload';
}

function readTried(): string | null {
  try { return sessionStorage.getItem(STALE_RELOAD_KEY); } catch { return null; }
}

/** A dialog is open, or the focused field holds text he is writing. Hidden or not: switching away from a half-filled dialog does not make its words safer. */
function busyNow(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return (el as HTMLInputElement).value.trim() !== '';
  return el.isContentEditable && (el.textContent ?? '').trim() !== '';
}

/** Asks the service worker to forget its kept shell (at most ~1 s), so the reload reaches the Mac. */
async function dropKeptShell(): Promise<void> {
  const ctl = typeof navigator !== 'undefined' ? navigator.serviceWorker?.controller : undefined;
  if (!ctl) return;
  await new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(resolve, 1000);
    ch.port1.onmessage = () => { clearTimeout(timer); resolve(); };
    try { ctl.postMessage({ type: 'dc-drop-shell' }, [ch.port2]); } catch { clearTimeout(timer); resolve(); }
  });
}

/**
 * Drives the self-reload for this window. Returns true when the banner should show: the page is
 * older and reloading it on its own already failed for this server version, or has waited long.
 */
export function useStalePageReload(server: string | null | undefined, page: string): boolean {
  const [step, setStep] = useState<StaleStep>('none');
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    let waitingSince = 0;
    const look = () => {
      timer = null;
      if (done) return;
      const next = staleReloadStep({ server, page, triedFor: readTried(), unsent: hasUnsentText(), busy: busyNow() });
      setStep(next);
      if (next === 'wait') {
        if (!waitingSince) waitingSince = Date.now();
        setWaitedLong(Date.now() - waitingSince >= WAIT_BANNER_MS);
        timer = setTimeout(look, SAFE_MOMENT_POLL_MS);
        return;
      }
      waitingSince = 0;
      setWaitedLong(false);
      if (next !== 'reload' || !server) return;
      done = true;
      // No record of the try (storage refused) means no self-reload: a loop is worse than the banner.
      try { sessionStorage.setItem(STALE_RELOAD_KEY, server); } catch { done = false; setStep('banner'); return; }
      void dropKeptShell().then(() => { try { location.reload(); } catch { /* not a browser */ } });
    };
    look();
    const onVisible = () => { if (!done && !timer) look(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      done = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [server, page]);
  return step === 'banner' || (step === 'wait' && waitedLong);
}
