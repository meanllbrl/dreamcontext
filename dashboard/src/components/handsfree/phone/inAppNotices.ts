import { isMacPhoneSurface } from '../../../lib/phoneSurface';

/** One in-app notice: the push payload the server would have sent (`PushPayload` +
 *  `at`, `src/lib/handsfree/mac/phone-front.ts` InAppEvent). */
export interface InAppEvent {
  kind: 'question' | 'permission' | 'turn' | 'mac' | 'thread';
  vault: string;
  conversationId: string | null;
  title: string;
  body: string;
  url: string;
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

const KINDS = new Set(['question', 'permission', 'turn', 'mac', 'thread']);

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
export function inAppQuery(): string {
  if (!listeners.size) return '';
  return drawnUpTo === null ? 'inapp=1' : `inapp=1&ack=${drawnUpTo}`;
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
