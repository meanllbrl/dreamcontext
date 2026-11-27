import type { PanelBrowserState } from '../../../lib/chatProtocol';
import { dropBrowserLive } from '../chat/browserLiveStore';

/**
 * The Super panel browser's state as the main Super chat's socket reports it (super-sag-panel
 * C7, C10), one per project: a window holds several live projects in one JS realm (hidden ones
 * stay mounted), and each has its own panel Chrome. Its frames live in `browserLiveStore` under
 * `panelLiveKey(vault)`; this holds the rest. Both die together: on a `closed` state and when
 * that project's Super chat session is torn down (`every-store-key-needs-a-death`).
 */

export function panelLiveKey(vault: string): string {
  return `panel\u0000${vault}`;
}

const states = new Map<string, PanelBrowserState>();
/** Bumped by every state, so a view can tell the Super touched the browser since it last looked. */
const seqs = new Map<string, number>();
const listeners = new Map<string, Set<(s: PanelBrowserState | null, seq: number) => void>>();

const emit = (vault: string): void => {
  const s = states.get(vault) ?? null;
  const n = seqs.get(vault) ?? 0;
  listeners.get(vault)?.forEach((fn) => fn(s, n));
};

export function readPanelBrowser(vault: string): PanelBrowserState | null {
  return states.get(vault) ?? null;
}

export function setPanelBrowser(vault: string, s: PanelBrowserState): void {
  states.set(vault, s);
  seqs.set(vault, (seqs.get(vault) ?? 0) + 1);
  if (s.state === 'closed' || s.state === 'failed' || s.state === 'idle') dropBrowserLive(panelLiveKey(vault));
  emit(vault);
}

/** That project's Super chat went away: no state is kept for a socket that is gone. */
export function clearPanelBrowser(vault: string): void {
  dropBrowserLive(panelLiveKey(vault));
  if (!states.has(vault)) return;
  states.delete(vault);
  seqs.set(vault, (seqs.get(vault) ?? 0) + 1);
  emit(vault);
}

export function subscribePanelBrowser(vault: string, fn: (s: PanelBrowserState | null, seq: number) => void): () => void {
  let set = listeners.get(vault);
  if (!set) { set = new Set(); listeners.set(vault, set); }
  set.add(fn);
  return () => {
    const cur = listeners.get(vault);
    cur?.delete(fn);
    if (cur && cur.size === 0) listeners.delete(vault);
  };
}

/** Test seam. */
export function __resetPanelBrowserForTests(): void {
  states.clear();
  seqs.clear();
  listeners.clear();
}
