import { isMacPhoneSurface } from '../../../lib/phoneSurface';

/** One in-app notice: the push payload the server would have sent (`PushPayload` +
 *  `at`, `src/lib/handsfree/mac/phone-front.ts` InAppEvent). */
export interface InAppEvent {
  kind: 'question' | 'permission' | 'turn' | 'mac' | 'thread' | 'notice';
  vault: string;
  conversationId: string | null;
  title: string;
  body: string;
  url: string;
  /** Who speaks, when an agent does (`agent-identity.ts`): the project's main agent (titled with
   *  the project's name, its logo) or an AI Team member. Absent = an ordinary chat. */
  who?: 'super' | 'member';
  /** The speaking member and its photo's stamp (`src/lib/super/notice-face.ts`). */
  member?: { slug: string; photo?: number };
  /** The server's id: acked on the next ask once drawn (never lost, never drawn twice). */
  id: number;
  at: number;
}

/**
 * The phone app's in-app notices (owner 2026-12-11: "Ben uygulama içindeyken bildirim dışardan
 * gelmemeli, in-app şeklinde gelmeli").
 *
 * The SERVER decides (`src/lib/handsfree/mac/phone-front.ts`): while this app asks its change
 * numbers (`GET /api/changes`, only while it can be seen) it counts as in front, and a notice that
 * would have been an iOS notification rides back on that answer as `inapp` instead. This module
 * only carries them to the banner, and tells the server the moment the app is hidden, so a notice
 * that comes after goes to iOS at once (and one not yet taken goes there too).
 */

type Listener = (events: readonly InAppEvent[]) => void;
const listeners = new Set<Listener>();

const KINDS = new Set(['question', 'permission', 'turn', 'mac', 'thread', 'notice']);

function memberOf(raw: unknown): Pick<InAppEvent, 'member'> {
  const m = raw as { slug?: unknown; photo?: unknown } | null | undefined;
  if (!m || typeof m !== 'object' || typeof m.slug !== 'string' || !m.slug) return {};
  return { member: { slug: m.slug.slice(0, 120), ...(typeof m.photo === 'number' ? { photo: m.photo } : {}) } };
}

/** Only well-formed events pass (the answer comes over the wire). */
export function parseInApp(raw: unknown): InAppEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => {
    const x = e as Partial<InAppEvent> | null;
    if (!x || typeof x !== 'object' || !KINDS.has(String(x.kind)) || typeof x.title !== 'string' || typeof x.body !== 'string'
      || typeof x.url !== 'string' || typeof x.vault !== 'string' || typeof x.id !== 'number' || !Number.isSafeInteger(x.id)) return [];
    return [{
      kind: x.kind as InAppEvent['kind'],
      vault: x.vault,
      conversationId: typeof x.conversationId === 'string' ? x.conversationId : null,
      title: x.title.slice(0, 120),
      body: x.body.slice(0, 200),
      url: x.url,
      ...(x.who === 'super' || x.who === 'member' ? { who: x.who } : {}),
      ...memberOf(x.member),
      id: x.id,
      at: typeof x.at === 'number' ? x.at : Date.now(),
    }];
  });
}

/** The highest event id this page has drawn (acked on the next ask). */
let drawnUpTo: number | null = null;

/**
 * The query the change hub adds to its ask: `inapp=1` only while a banner is mounted to draw what
 * comes back (another layout leaves its notices to iOS), and `ack` = the highest id drawn.
 */
export function inAppQuery(now: number = Date.now()): string {
  if (!listeners.size) return '';
  lastBeatAt = now;
  return `inapp=1${drawnUpTo === null ? '' : `&ack=${drawnUpTo}`}${reading ? `&thread=${encodeURIComponent(reading)}` : ''}`;
}

/** The Threads post on this phone's screen: each beat names it, so its answers do not ring here. */
let reading: string | null = null;
let beatNow: (() => void) | null = null;

/** Threads opened or left a post: the Mac hears it at once, not at the next beat. */
export function setReadingThread(ref: string | null): void {
  if (ref === reading) return;
  reading = ref;
  beatNow?.();
}

/** When an ask last carried this page's beat (`inapp=1`), from the change hub or the front beat. */
let lastBeatAt = 0;
/** The front beat looks this often whether the hub's asks still carry the beat. */
export const FRONT_BEAT_TICK_MS = 5_000;
/** No beat for this long while the app is on screen: the front beat asks itself (the server's
 *  lease is 20 s, `PHONE_FRONT_TTL_MS`; the hub asks every 5 s while it runs). */
export const FRONT_BEAT_STALE_MS = 7_000;

export interface FrontBeatEnv {
  /** Is the page on screen right now (read live, never a cached flag)? */
  visible: () => boolean;
  now: () => number;
  /** One change ask with this query; its answer carries the waiting notices. */
  ask: (query: string) => Promise<unknown>;
  every: (fn: () => void, ms: number) => void;
  /** The page came back on screen (visibilitychange to visible, pageshow). */
  onShown: (fn: () => void) => void;
}

/**
 * The app-in-front beat, owned HERE and not only by the change hub (owner 2026-12-12: a Super's
 * question at 16:22 reached neither the app nor iOS while the app was open; the server's request
 * log shows the phone's change asks stopped at 16:22:04 and came back only with a fresh load at
 * 16:26:58, so the server judged the app away the whole time). The hub asks only while it has a
 * page to refresh and its own visibility flag says so, so any state that quiets it quietly took
 * the in-app channel with it. This beat asks `/api/changes?inapp=1` itself whenever no ask has
 * carried the beat for {@link FRONT_BEAT_STALE_MS} while the page is really on screen, and at
 * once when the page comes back (a notice that waited is drawn on return, and the server knows
 * at once that the app is in front again).
 */
export function startFrontBeat(env: FrontBeatEnv): { beat: (force: boolean) => void } {
  let inflight = false;
  const beat = (force: boolean) => {
    if (inflight || !listeners.size || !env.visible()) return;
    if (!force && env.now() - lastBeatAt < FRONT_BEAT_STALE_MS) return;
    inflight = true;
    void env.ask(inAppQuery(env.now())).then(takeInAppFrom, () => { /* the next tick asks again */ }).finally(() => { inflight = false; });
  };
  env.every(() => beat(false), FRONT_BEAT_TICK_MS);
  env.onShown(() => beat(true));
  return { beat };
}

let frontInstalled = false;

/** The page's one front beat (WindowChrome, phone surface only). */
export function installFrontBeat(ask: (query: string) => Promise<unknown>): void {
  if (frontInstalled || typeof document === 'undefined' || !isMacPhoneSurface()) return;
  frontInstalled = true;
  const { beat } = startFrontBeat({
    visible: () => document.visibilityState === 'visible',
    now: () => Date.now(),
    ask,
    every: (fn, ms) => { window.setInterval(fn, ms); },
    onShown: (fn) => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fn(); });
      window.addEventListener('pageshow', fn);
    },
  });
  beatNow = () => beat(true);
}

/** Tests only. */
export function _resetInAppForTests(): void {
  listeners.clear();
  drawnUpTo = null;
  lastBeatAt = 0;
  reading = null;
  beatNow = null;
}

/** A change answer arrived: hand its NEW in-app notices (if any) to the banner. The server hands
 *  out every unacked one on each ask until acked, so ids already drawn are dropped here. */
export function takeInAppFrom(answer: unknown): void {
  if (!listeners.size) return;
  const fresh = parseInApp((answer as { inapp?: unknown } | null)?.inapp).filter((e) => drawnUpTo === null || e.id > drawnUpTo);
  if (!fresh.length) return;
  drawnUpTo = Math.max(drawnUpTo ?? 0, ...fresh.map((e) => e.id));
  for (const l of listeners) l(fresh);
}

export function onInApp(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** The `open` app link inside a notice's landing URL (`/?vault=…&open=dreamcontext://…`), or null. */
export function noticeLink(url: string): string | null {
  try { return new URL(url, 'http://x').searchParams.get('open'); } catch { return null; }
}

/** The address part a notice lands on (`#threads/post/<ref>`), or ''. */
export function noticeHash(url: string): string {
  try { return new URL(url, 'http://x').hash; } catch { return ''; }
}

/** What a tap lands: a notice's kind, its landing URL and its project. */
export type NoticeTap = Pick<InAppEvent, 'kind' | 'url' | 'vault'>;

/** A notification tap the service worker hands to this open app (`dc-land`), or null when the
 *  message is not one. Its project is the URL's `vault`. */
export function parseLandMessage(data: unknown): NoticeTap | null {
  const d = data as { type?: unknown; url?: unknown; kind?: unknown } | null;
  if (!d || typeof d !== 'object' || d.type !== 'dc-land' || typeof d.url !== 'string') return null;
  let vault = '';
  try { vault = new URL(d.url, 'http://x').searchParams.get('vault') ?? ''; } catch { return null; }
  const kind = KINDS.has(String(d.kind)) ? (d.kind as InAppEvent['kind']) : 'turn';
  return { kind, url: d.url, vault };
}

let landInstalled = false;

/**
 * A tapped iOS notification lands in THIS open app, in place, exactly as a tapped in-app banner
 * (owner 2026-12-11: the old reload landed it as a duplicate session). The service worker posts
 * `dc-land` with a port; the app answers `landed` so the worker does not reload it.
 */
export function installTapLanding(land: (tap: NoticeTap) => void): void {
  if (landInstalled || typeof navigator === 'undefined' || !navigator.serviceWorker || !isMacPhoneSurface()) return;
  landInstalled = true;
  navigator.serviceWorker.addEventListener('message', (e) => {
    const tap = parseLandMessage(e.data);
    if (!tap) return;
    try { e.ports?.[0]?.postMessage({ landed: true }); } catch { /* the worker reloads instead */ }
    land(tap);
  });
}

let awayInstalled = false;

/** Say "away" the moment the app is hidden (home swipe, app switcher, lock). `keepalive` lets
 *  the request leave while the page is being frozen; the server's 20 s lease is the backstop. */
export function installAwayBeacon(): void {
  if (awayInstalled || typeof document === 'undefined' || !isMacPhoneSurface()) return;
  awayInstalled = true;
  const away = () => {
    try {
      void fetch('/api/handsfree/phone/away', { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => { /* the lease expires */ });
    } catch { /* the lease expires */ }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') away(); });
  window.addEventListener('pagehide', away);
}
