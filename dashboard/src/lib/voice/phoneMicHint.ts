/**
 * The phone's microphone permission, read without asking, and the one hint that explains why
 * iOS keeps asking.
 *
 * ── WHAT WAS MEASURED (2026-12-13, iPhone 17 Simulator, iOS 26.5) ─────────────────────────
 * The page never asks on open: the only `getUserMedia` is the take's own (`micInput.ts`). iOS
 * keeps a web app's grant for the life of ONE page: a second take on the same page opens with no
 * sheet, but every reload or relaunch asks again, and iOS ends a Home Screen app's process after
 * 28 to 64 s in the background (`phoneLaunch.ts`), so almost every return is a new page and a new
 * sheet. The page cannot change that. The owner can, once: iPhone Settings › Apps › Safari ›
 * Microphone › Allow. With it, the https Home Screen app records with no sheet, also after a full
 * kill and relaunch. `navigator.permissions` reads `granted` under Allow and `prompt` under Ask,
 * so the hint shows only when the setting would help, and only once per install.
 */

export type PhoneMicPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

/** localStorage: set once the hint has been shown on this install. */
export const PHONE_MIC_HINT_KEY = 'dc-phone-mic-hint';

/** Pure: show the hint for this take? Only when iOS will ask again and the setting would stop it. */
export function shouldShowMicHint(p: { permission: PhoneMicPermission; standalone: boolean; seen: boolean }): boolean {
  return p.permission === 'prompt' && p.standalone && !p.seen;
}

type PermissionsLike = { query: (d: { name: string }) => Promise<{ state: string }> };

/** The microphone permission as the page sees it. Never asks: an engine with no answer is `unknown`. */
export async function readPhoneMicPermission(perms: PermissionsLike | undefined = (globalThis as { navigator?: { permissions?: PermissionsLike } }).navigator?.permissions): Promise<PhoneMicPermission> {
  if (!perms?.query) return 'unknown';
  try {
    const { state } = await perms.query({ name: 'microphone' });
    return state === 'granted' || state === 'prompt' || state === 'denied' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Opened from the Home Screen (the only place the Safari setting decides the sheet). */
export function isStandaloneApp(): boolean {
  try {
    const nav = globalThis.navigator as Navigator & { standalone?: boolean } | undefined;
    if (nav?.standalone === true) return true;
    return typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
  } catch {
    return false;
  }
}

export function micHintSeen(): boolean {
  try { return localStorage.getItem(PHONE_MIC_HINT_KEY) === '1'; } catch { return false; }
}

export function markMicHintSeen(): void {
  try { localStorage.setItem(PHONE_MIC_HINT_KEY, '1'); } catch { /* shown for this page only */ }
}
