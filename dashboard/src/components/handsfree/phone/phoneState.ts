import { useEffect, useState } from 'react';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { hasUnsentText } from '../../../lib/unsentText';
import { MAC_THERMAL_STATES, PHONE_WAKE_ON_LOAD_KEY, type MacThermal } from '../macContract';

/**
 * The phone's view of Mac mode: `GET /api/handsfree/phone` (the laptop's battery, whether it
 * may sleep again, and whether it is slowing heavy work to cool down), polled only on the phone surface. Mounting the chip also registers the
 * hands-free service worker there (offline page, notifications).
 *
 * Beside the Mac's state the store keeps whether the LAST poll reached the Mac at all: the
 * header's badge pulses only while it did (a pulse on a dropped link would be a lie), and says
 * it is reaching the Mac again until the next answer.
 */

export interface PhoneState {
  /** Hands-free is on (power, Telegram, notifications); the phone link is up either way (D11).
   *  An older server (no field) reads as on. */
  handsfree: boolean;
  battery: { percent: number | null; charging: boolean };
  sleepAllowed: boolean;
  thermal: MacThermal;
  /** This run's Bag mode; an older server (no field) reads as off. */
  bagMode: boolean;
  /** When this run started (ISO), the key the Bag note is dismissed by; null when unknown. */
  startedAt: string | null;
  /** The run is on an address that never changes (D6): the install offer and the wake key. */
  fixedHost: boolean;
  /** The Mac holds this device's wake key; null from an older server (unknown). */
  wake: boolean | null;
}

/** A `GET /api/handsfree/phone` body → the chip's state; null when it is not a Mac payload.
 *  Every field is type-checked: an older server (no `thermal`) reads as not slowing anything. */
export function parsePhonePayload(body: unknown): PhoneState | null {
  const b = body as { mode?: string; battery?: { percent?: unknown; charging?: unknown }; sleepAllowed?: unknown; handsfree?: unknown; thermal?: { state?: unknown; slowed?: unknown }; bagMode?: unknown; startedAt?: unknown; fixedHost?: unknown; wake?: unknown } | null;
  if (b?.mode !== 'mac') return null;
  const percent = typeof b.battery?.percent === 'number' ? b.battery.percent : null;
  const ts = b.thermal?.state;
  const slowed = b.thermal?.slowed;
  return {
    handsfree: b.handsfree !== false,
    battery: { percent, charging: b.battery?.charging !== false },
    sleepAllowed: b.sleepAllowed === true,
    thermal: {
      state: typeof ts === 'string' && (MAC_THERMAL_STATES as readonly string[]).includes(ts) ? ts as MacThermal['state'] : null,
      slowed: typeof slowed === 'number' && Number.isInteger(slowed) && slowed > 0 ? slowed : 0,
    },
    bagMode: b.bagMode === true,
    startedAt: typeof b.startedAt === 'string' && b.startedAt.length <= 64 ? b.startedAt : null,
    fixedHost: b.fixedHost === true,
    wake: typeof b.wake === 'boolean' ? b.wake : null,
  };
}

const ROUTE = '/api/handsfree/phone';
const POLL_MS = 30_000;

/** What the phone knows: the Mac's last state, and whether the last poll reached it. */
export interface PhoneLink {
  state: PhoneState | null;
  reachable: boolean;
}

/**
 * Pure: the link after one poll. A Mac answer (200 with the surface header) is reachable with
 * its state; a dropped request or the tunnel's own error page (no answer from the Mac) is NOT
 * reachable and keeps the last state; a 401 (signed out: the page is on its way to /login) and
 * any other answer of the Mac's keep the link as it was.
 */
export function nextLink(prev: PhoneLink, poll: { status: number | null; fromMac: boolean; state: PhoneState | null }): PhoneLink {
  if (poll.status === 200 && poll.fromMac) return poll.state ? { state: poll.state, reachable: true } : { ...prev, reachable: true };
  if (poll.status === null || !poll.fromMac) return { ...prev, reachable: false };
  return prev;
}

let link: PhoneLink = { state: null, reachable: false };
const listeners = new Set<(l: PhoneLink) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
/** The last poll got an answer, and not from the Mac (the tunnel's own error page): the Mac is
 *  gone. A request that never got an answer is the phone's own network, not the Mac. */
let lastAnsweredNotMac = false;
let swRegistered = false;

function emit(next: PhoneLink): void {
  if (next.state === link.state && next.reachable === link.reachable) return;
  link = next;
  for (const l of listeners) l(next);
}

/** Register the hands-free service worker once (the phone surface only); retries with backoff
 *  because a tunnel can drop a request. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (swRegistered || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  swRegistered = true;
  for (let i = 0; i < 4; i++) {
    try {
      return await navigator.serviceWorker.register('/handsfree-sw.js', { scope: '/' });
    } catch {
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  swRegistered = false;
  return null;
}

/**
 * The page's own open (`/?vault=`) is asked to be kept, once per boot (telefon-kucuk-paket D5):
 * the first open after sign-in came from the network, so the service worker keeps it here and the
 * next open is the kept shell. The page's entry rides along: a shell of this build and landing that
 * is already kept is skipped without asking the Mac.
 */
export function keepShellMessage(href: string, doc: Pick<Document, 'querySelector'>): { type: 'dc-keep'; url: string; entry?: string } | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  if (u.pathname !== '/' || !u.searchParams.get('vault')) return null;
  const src = doc.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null;
  return { type: 'dc-keep', url: u.href, ...(src ? { entry: src } : {}) };
}
let keepAsked = false;
async function askToKeepShell(): Promise<void> {
  if (keepAsked || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  keepAsked = true;
  const msg = keepShellMessage(window.location.href, document);
  if (!msg) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    reg.active?.postMessage(msg);
  } catch { /* the next boot asks again */ }
}

/** One poll at a time; a caller that arrives while one runs waits for that one's answer. */
function poll(): Promise<void> {
  if (!inFlight) inFlight = pollOnce().finally(() => { inFlight = null; });
  return inFlight;
}

/** A poll that has not answered in this long is given up (a frozen app's request can hang). */
export const POLL_TIMEOUT_MS = 8_000;
/** Requests that got NO answer in a row before the Mac is shown as not answering. One is the
 *  phone's own network waking a moment after the app (every return from the background on
 *  LTE): it flipped the disc to "asleep" for a whole 30 s poll while the Mac was fine. */
export const DROPS_BEFORE_UNREACHABLE = 2;
/** After a dropped request the next poll comes this soon, not a full {@link POLL_MS} later. */
export const DROP_RETRY_MS = 3_000;

/** Pure: does this many dropped requests in a row mean the Mac is not answering? */
export function dropsMeanUnreachable(streak: number): boolean {
  return streak >= DROPS_BEFORE_UNREACHABLE;
}

/** Pure: how long until the next poll, given the dropped requests in a row. */
export function nextPollDelay(streak: number): number {
  return streak > 0 && streak <= DROPS_BEFORE_UNREACHABLE + 1 ? DROP_RETRY_MS : POLL_MS;
}

/** Requests in a row that got no answer at all (reset by any answer). */
let dropStreak = 0;

async function pollOnce(): Promise<void> {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const giveUp = ctl ? setTimeout(() => ctl.abort(), POLL_TIMEOUT_MS) : null;
  try {
    const res = await fetch(ROUTE, { cache: 'no-store', credentials: 'same-origin', ...(ctl ? { signal: ctl.signal } : {}) });
    const fromMac = res.headers.get('X-Dreamcontext-Surface') === 'mac';
    dropStreak = 0;
    lastAnsweredNotMac = !fromMac;
    const state = res.status === 200 && fromMac ? parsePhonePayload(await res.json()) : null;
    // A 401 (signed out) keeps the last known state; the tunnel's own error page does not reach the Mac.
    emit(nextLink(link, { status: res.status, fromMac, state }));
  } catch {
    /* no answer at all: the phone's network (often waking) or the tunnel; asked again soon */
    lastAnsweredNotMac = false;
    dropStreak += 1;
    if (dropsMeanUnreachable(dropStreak)) emit(nextLink(link, { status: null, fromMac: false, state: null }));
  } finally {
    if (giveUp) clearTimeout(giveUp);
  }
}

function schedule(): void {
  if (timer || listeners.size === 0) return;
  timer = setTimeout(async () => {
    timer = null;
    await poll();
    schedule();
  }, nextPollDelay(dropStreak));
}

/**
 * Pure: after the app came back to the screen, is its Mac gone from an address that never changes
 * (two polls apart, each ANSWERED by the tunnel instead of the Mac)? Then the app is a dead page:
 * it hands over to the off page, which wakes the Mac as opening the app does (D7). A request that
 * got no answer at all is the phone's own network waking slowly, never the Mac; a changing address
 * has no wake; and words the owner wrote but has not sent keep the page (a reload loses them).
 */
export function resumeFoundMacGone(l: PhoneLink, answeredNotMac: boolean, unsent: boolean): boolean {
  return !l.reachable && answeredNotMac && !unsent && l.state?.fixedHost === true;
}

function macGoneNow(): boolean {
  return resumeFoundMacGone(link, lastAnsweredNotMac, hasUnsentText());
}

/** The second look before the hand-over: a phone's network often wakes a moment after the app. */
export const RESUME_RECHECK_MS = 2_000;

export function handOffToOffPage(): void {
  try { sessionStorage.setItem(PHONE_WAKE_ON_LOAD_KEY, String(Date.now())); } catch { /* private mode: the off page still offers Uyandır */ }
  try { location.reload(); } catch { /* not a browser */ }
}

function onVisible(): void {
  if (document.visibilityState !== 'visible') return;
  void poll().then(async () => {
    if (macGoneNow()) {
      await new Promise((r) => setTimeout(r, RESUME_RECHECK_MS));
      await poll();
      if (macGoneNow()) { handOffToOffPage(); return; }
    }
    if (timer) clearTimeout(timer);
    timer = null;
    schedule();
  });
}

function start(): void {
  // The app is up: a hand-over flag whose reload reached the Mac instead of the off page is spent
  // here, so a later reload into the off page (hands-free ended) never wakes the Mac by it.
  try { sessionStorage.removeItem(PHONE_WAKE_ON_LOAD_KEY); } catch { /* private mode */ }
  void registerServiceWorker();
  void askToKeepShell();
  document.addEventListener('visibilitychange', onVisible);
  // The network coming back, or a page restored from the back-forward cache, is a return too.
  window.addEventListener('online', onVisible);
  window.addEventListener('pageshow', onVisible);
  void poll().then(schedule);
}

function stop(): void {
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('online', onVisible);
  window.removeEventListener('pageshow', onVisible);
  if (timer) clearTimeout(timer);
  timer = null;
}

/** The phone's link to the Mac; never polled, and never reachable, off the phone surface. */
export function usePhoneLink(): PhoneLink {
  const [l, setL] = useState<PhoneLink>(link);
  useEffect(() => {
    if (!isMacPhoneSurface()) return undefined;
    listeners.add(setL);
    if (listeners.size === 1) start();
    else setL(link);
    return () => {
      listeners.delete(setL);
      if (listeners.size === 0) stop();
    };
  }, []);
  return l;
}

/** The phone's chip state; always null off the phone surface (nothing is polled there). */
export function usePhoneState(): PhoneState | null {
  return usePhoneLink().state;
}
