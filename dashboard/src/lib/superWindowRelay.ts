import { SUPER_PAGE_SEND_EVENT, publishSuperPresence, readSuperPresence, subscribeSuperPresence, sendFromPage, type SuperPageSendDetail, type SuperPresence } from './superPageBridge';

/**
 * A whiteboard taken to its own window (owner 29 Nov: "aynı whiteboard ekranındaki gibi aç da
 * kullanabilelim") is the real board: its composer's "Ask Super" must reach the project's Super,
 * which lives in the MAIN window. The two windows share no bus (each webview has its own), and
 * the own window runs under the narrow `viewer-*` capability, so no Tauri event either. They are
 * one origin, so a `BroadcastChannel` carries the two things the board's field needs:
 *
 * - the Super's presence, main → window (so the field offers "Ask Super" and draws its marks);
 * - the owner's words, window → main, handed to that window's Super exactly as its own page would
 *   (`sendFromPage`).
 *
 * A send is ADDRESSED to one host (the first main window that reported the Super on for this
 * project), so two main windows holding the same project never both write it.
 */

const CHANNEL = 'dreamcontext-super-relay';

type RelayMsg =
  | { t: 'hello'; vault: string }
  | { t: 'presence'; vault: string; host: string; presence: Omit<SuperPresence, 'busySince'> | null }
  | { t: 'send'; vault: string; host: string; text: string };

function channel(): BroadcastChannel | null {
  try { return typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null; } catch { return null; }
}

function strip(p: SuperPresence | null): Omit<SuperPresence, 'busySince'> | null {
  if (!p) return null;
  const { busySince: _busySince, ...rest } = p;
  // The own window has no dock: the field never moves clear of one.
  return { ...rest, dockOpen: false };
}

/** Main window, per project instance: publish this project's Super presence, take sends addressed here. */
export function hostSuperRelay(bus: EventTarget, vault: string): () => void {
  const ch = channel();
  if (!ch) return () => undefined;
  const host = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let last = '';
  const post = (force: boolean) => {
    const presence = strip(readSuperPresence(bus));
    const key = JSON.stringify(presence);
    if (!force && key === last) return;
    last = key;
    ch.postMessage({ t: 'presence', vault, host, presence } satisfies RelayMsg);
  };
  const stop = subscribeSuperPresence(bus, () => post(false));
  ch.onmessage = (e: MessageEvent<RelayMsg>) => {
    const m = e.data;
    if (!m || m.vault !== vault) return;
    if (m.t === 'hello') post(true);
    else if (m.t === 'send' && m.host === host && typeof m.text === 'string') sendFromPage(bus, m.text);
  };
  post(true);
  return () => {
    stop();
    try { ch.postMessage({ t: 'presence', vault, host, presence: null } satisfies RelayMsg); } catch { /* closing */ }
    ch.close();
  };
}

/** The board's own window: mirror the host's presence onto this window's bus and forward its sends. */
export function joinSuperRelay(bus: EventTarget, vault: string): () => void {
  const ch = channel();
  if (!ch) return () => undefined;
  let host: string | null = null;
  ch.onmessage = (e: MessageEvent<RelayMsg>) => {
    const m = e.data;
    if (!m || m.vault !== vault || m.t !== 'presence') return;
    if (m.presence?.on) {
      if (host === null) host = m.host;
      if (host === m.host) publishSuperPresence(bus, m.presence);
    } else if (host === m.host) {
      // The adopted host went off: the Super shows off here, and another main window holding
      // this project with its Super on answers the hello (an off one answers off, ignored).
      host = null;
      publishSuperPresence(bus, null);
      ch.postMessage({ t: 'hello', vault } satisfies RelayMsg);
    }
  };
  const onSend = (ev: Event) => {
    const detail = (ev as CustomEvent<SuperPageSendDetail>).detail;
    if (!detail || detail.accepted || detail.reason) return;
    const p = readSuperPresence(bus);
    if (!host || !p?.on) { detail.reason = 'off'; return; }
    if (!p.connected) { detail.reason = 'connecting'; return; }
    ch.postMessage({ t: 'send', vault, host, text: detail.text } satisfies RelayMsg);
    detail.accepted = true;
  };
  bus.addEventListener(SUPER_PAGE_SEND_EVENT, onSend);
  ch.postMessage({ t: 'hello', vault } satisfies RelayMsg);
  return () => {
    bus.removeEventListener(SUPER_PAGE_SEND_EVENT, onSend);
    ch.close();
    publishSuperPresence(bus, null);
  };
}
