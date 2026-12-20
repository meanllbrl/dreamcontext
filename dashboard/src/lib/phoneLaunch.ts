/**
 * How the phone app came to be loaded, decided once by the inline script at the top of
 * `dashboard/index.html` (it must run before any module, to put the opening animation up in the
 * first frame) and read here by the connection log's `boot` event.
 *
 * Why (owner 2026-12-13, 01:15: "uygulamayı tekrar açıyorum ... tekrar giriş animasyonu geliyor
 * bildirim izni tekrar istiyor ... 5 dakika sonra tekrar"): the Mac's request log showed the
 * Home Screen app starting again from its launch address after only 28 to 64 seconds away
 * (2026-12-12 22:04, 22:07, 22:09, 22:12 UTC). iOS ends a backgrounded web app's process when it
 * wants the memory, and then starts it fresh, so every such return was drawn as a first open:
 * the animation played again and the page asked for the microphone again (iOS keeps that grant
 * only for the life of the page). The app cannot stop iOS from ending its process; it can tell
 * a return from an open. The page stamps "last on screen" in localStorage (which iOS keeps
 * across the relaunch) whenever it is shown, hidden or left, and a fresh load within
 * {@link PHONE_RESUME_MS} of that stamp is a `relaunch`: no animation, the kept screen as it was.
 *
 * The rule itself lives in the inline script (a page with no modules yet); `launchKind` below is
 * the same rule for the tests, which also run the inline script and compare the two.
 */

/** localStorage key of the last moment the phone app was on screen (epoch ms). */
export const PHONE_SEEN_KEY = 'dc-phone-seen';
/** A fresh load this soon after the app was last on screen is a return, not an open. */
export const PHONE_RESUME_MS = 30 * 60_000;

/**
 * - `open`: the Home Screen app started after a long time away (or for the first time): the
 *   animation plays.
 * - `relaunch`: iOS ended the process while the app was away and started it again: no animation.
 * - `reload`: the page reloaded itself (the off page coming back, a stale build) or followed a
 *   link inside the app.
 * - `back`: a back/forward return (from an App the phone opened).
 */
export type PhoneLaunchKind = 'open' | 'relaunch' | 'reload' | 'back';

export interface PhoneLaunch {
  kind: PhoneLaunchKind;
  /** Seconds since the app was last on screen, capped at 9999; null when never stamped. */
  awaySec: number | null;
}

/** Pure: the launch kind from the navigation entry, the referrer and the last-seen stamp. */
export function launchKind(p: { navType: string | null; referrer: string; lastSeen: number | null; now: number }): PhoneLaunch {
  const awaySec = p.lastSeen !== null && p.lastSeen > 0 && p.lastSeen <= p.now
    ? Math.min(9999, Math.round((p.now - p.lastSeen) / 1000))
    : null;
  if (p.navType === 'back_forward') return { kind: 'back', awaySec };
  if (p.navType === 'reload' || (p.navType !== null && p.navType !== 'navigate') || p.referrer) return { kind: 'reload', awaySec };
  const recent = p.lastSeen !== null && p.lastSeen > 0 && p.lastSeen <= p.now && p.now - p.lastSeen < PHONE_RESUME_MS;
  return { kind: recent ? 'relaunch' : 'open', awaySec };
}

/** What the inline script decided for this page (phone surface only; null elsewhere). */
export function currentPhoneLaunch(): PhoneLaunch | null {
  try {
    const v = (globalThis as { __dcLaunch?: unknown }).__dcLaunch as Partial<PhoneLaunch> | undefined;
    if (!v || typeof v !== 'object') return null;
    const kinds: readonly string[] = ['open', 'relaunch', 'reload', 'back'];
    if (typeof v.kind !== 'string' || !kinds.includes(v.kind)) return null;
    const awaySec = typeof v.awaySec === 'number' && Number.isFinite(v.awaySec) ? Math.max(0, Math.min(9999, Math.round(v.awaySec))) : null;
    return { kind: v.kind as PhoneLaunchKind, awaySec };
  } catch { return null; }
}
