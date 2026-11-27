import type { PanelBrowserState } from '../../../lib/chatProtocol';
import { dropBrowserLive } from '../chat/browserLiveStore';

/**
 * The Super panel browser's state as the main Super chat's socket reports it (super-sag-panel
 * C7, C10). Its frames live in `browserLiveStore` under the key `panel`; this holds the rest.
 * Both die together: on a `closed` state and when the Super chat's session is torn down
 * (`every-store-key-needs-a-death`).
 */

export const PANEL_LIVE_KEY = 'panel';

let current: PanelBrowserState | null = null;
/** Bumped by every state, so a view can tell the Super touched the browser since it last looked. */
let seq = 0;
const listeners = new Set<(s: PanelBrowserState | null, seq: number) => void>();

const emit = (): void => { listeners.forEach((fn) => fn(current, seq)); };

export function readPanelBrowser(): PanelBrowserState | null {
  return current;
}

export function setPanelBrowser(s: PanelBrowserState): void {
  current = s;
  seq += 1;
  if (s.state === 'closed' || s.state === 'failed' || s.state === 'idle') dropBrowserLive(PANEL_LIVE_KEY);
  emit();
}

/** The Super chat went away: no state is kept for a socket that is gone. */
export function clearPanelBrowser(): void {
  dropBrowserLive(PANEL_LIVE_KEY);
  if (current === null) return;
  current = null;
  seq += 1;
  emit();
}

export function subscribePanelBrowser(fn: (s: PanelBrowserState | null, seq: number) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Test seam. */
export function __resetPanelBrowserForTests(): void {
  current = null;
  seq = 0;
  listeners.clear();
}
