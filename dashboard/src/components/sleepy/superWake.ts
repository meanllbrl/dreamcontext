import { useSyncExternalStore } from 'react';
import { RequestError } from '../../api/client';

/**
 * The phone asks the Mac to start a handed-over project's Super Agent that runs no process
 * (`POST /agent/super-wake`, the Mac's own headless start, as a Telegram message does). The phone
 * then sits in the Super's mirror with its Starting line; the mirror joins once it is up.
 *
 *   `live`      it runs now: reconnect the mirror at once.
 *   `starting`  still coming up: the mirror keeps trying on its own.
 *   `off`       not handed over (only the Mac turns it on).
 *   `failed`    it did not start, or the Mac did not answer: the owner can tap again.
 */
export type SuperWakeResult = 'live' | 'starting' | 'off' | 'failed';

/** `superId`: an AI Team member's Super (`m:<slug>`); absent = the project's own. */
export async function wakeSuperOnMac(api: { post: <T>(path: string, body: unknown) => Promise<T> }, superId?: string): Promise<SuperWakeResult> {
  try {
    const r = await api.post<{ state?: string }>(superId ? `/agent/super-wake?superId=${encodeURIComponent(superId)}` : '/agent/super-wake', {});
    return r?.state === 'live' ? 'live' : 'starting';
  } catch (e) {
    if (e instanceof RequestError && e.code === 'off') return 'off';
    return 'failed';
  }
}

/**
 * A member's mirror that was open and lost its socket (its idle process ended under the open chat):
 * the phone starts it ONCE, as a tap would, and after that offers Start, as main's mirror does.
 * Before, it asked for the ended process for ever and said the chat was opening (owner 2026-12-24).
 * `wait` = not yet, or a start is already being said. Pure.
 */
export function lostMirrorStep(o: { status: string | undefined; downMs: number; graceMs: number; saying: boolean; woke: boolean }): 'wait' | 'wake' | 'offer' {
  if (o.status !== 'connecting' || o.downMs < o.graceMs || o.saying) return 'wait';
  return o.woke ? 'offer' : 'wake';
}

/** What the Super mirror's pane says about its start, by conversation id: the wake in flight, the
 *  Super not running with nothing starting it (`closed`, with the tap that starts it), or the reason
 *  it could not start (with the tap that tries again). None: the pane's ordinary reconnect chip.
 *  Cleared once the mirror opens. */
export interface MirrorWake { state: 'starting' | 'closed' | 'off' | 'failed'; retry?: () => void }

const wakes = new Map<string, MirrorWake>();
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function setMirrorWake(conversationId: string, w: MirrorWake | null): void {
  if (!conversationId) return;
  if (w) wakes.set(conversationId, w);
  else if (!wakes.delete(conversationId)) return;
  emit();
}

export function mirrorWakeOf(conversationId: string): MirrorWake | null {
  return wakes.get(conversationId) ?? null;
}

export function useMirrorWake(conversationId: string | null | undefined): MirrorWake | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => (conversationId ? wakes.get(conversationId) ?? null : null),
  );
}
