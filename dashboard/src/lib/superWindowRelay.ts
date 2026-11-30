import { SUPER_PAGE_SEND_EVENT, publishSuperPresence, readSuperPresence, subscribeSuperPresence, sendFromPage, type SuperPageSendDetail, type SuperPageSendResult, type SuperPresence, type SuperPresenceInput } from './superPageBridge';

/**
 * A whiteboard taken to its own window (owner 29 Nov: "aynı whiteboard ekranındaki gibi aç da
 * kullanabilelim") is the real board: its composer's "Ask Super" must reach the project's Super,
 * which lives in the MAIN window. The two windows share no bus (each webview has its own), and
 * the own window runs under the narrow `viewer-*` capability, so no Tauri event either. They are
 * one origin, so a `BroadcastChannel` carries the two things the board's field needs:
 *
 * - the Super's presence, main → window (so the field offers "Ask Super" and draws its marks),
 *   repeated as a heartbeat: a main window that reloads or closes without a word goes quiet, and
 *   the window drops it and takes the next main window whose Super is on;
 * - the owner's words, window → main, handed to that window's Super exactly as its own page would
 *   (`sendFromPage`), and ANSWERED: the window says sent only when the host's Super took them, so
 *   refused or unanswered words go back into the field (`detail.pending`, sendFromPageAwait).
 *
 * A send is ADDRESSED to one host (the main window adopted for this project), so two main windows
 * holding the same project never both write it.
 */

const CHANNEL = 'dreamcontext-super-relay';
/** The host repeats its presence this often. */
export const RELAY_BEAT_MS = 2000;

type Presence = SuperPresenceInput;
type RelayMsg =
  | { t: 'hello'; vault: string }
  | { t: 'presence'; vault: string; host: string; presence: Presence | null }
  | { t: 'send'; vault: string; host: string; id: string; text: string; show?: false }
  | { t: 'ack'; vault: string; host: string; id: string; result: SuperPageSendResult };

function channel(): BroadcastChannel | null {
  try { return typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null; } catch { return null; }
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function strip(p: SuperPresence | null): Presence | null {
  if (!p) return null;
  // The stamps are this window's: the receiving window stamps its own (later, so more careful).
  const { busySince: _busySince, connectedSince: _connectedSince, members: _members, dockMember: _dockMember, ...rest } = p;
  // The own window has no dock: the field never moves clear of one. It cannot reach a member's
  // chat either (that opens in the main window's dock): no member is ever offered as ready there.
  return { ...rest, dockOpen: false, membersOn: false };
}

/** Main window, per project instance: publish this project's Super presence, answer sends addressed here. */
export function hostSuperRelay(bus: EventTarget, vault: string, opts: { beatMs?: number } = {}): () => void {
  const ch = channel();
  if (!ch) return () => undefined;
  const host = newId();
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
    else if (m.t === 'send' && m.host === host && typeof m.text === 'string') {
      const result = sendFromPage(bus, m.text, m.show === false ? { show: false } : undefined);
      ch.postMessage({ t: 'ack', vault, host, id: m.id, result } satisfies RelayMsg);
    }
  };
  const beat = setInterval(() => post(true), opts.beatMs ?? RELAY_BEAT_MS);
  // A reload or a closed window runs no React cleanup: say off on the way out.
  const bye = () => { try { ch.postMessage({ t: 'presence', vault, host, presence: null } satisfies RelayMsg); } catch { /* closing */ } };
  const onHide = () => bye();
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onHide);
  post(true);
  return () => {
    stop();
    clearInterval(beat);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', onHide);
    bye();
    ch.close();
  };
}

/** The board's own window: mirror the adopted host's presence onto this window's bus and forward its sends. */
export function joinSuperRelay(bus: EventTarget, vault: string, opts: { staleMs?: number; ackMs?: number } = {}): () => void {
  const ch = channel();
  if (!ch) return () => undefined;
  const staleMs = opts.staleMs ?? RELAY_BEAT_MS * 2.5;
  const ackMs = opts.ackMs ?? 5000;
  let host: string | null = null;
  let seen = 0;
  const waiting = new Map<string, (r: SuperPageSendResult) => void>();
  const drop = () => {
    host = null;
    publishSuperPresence(bus, null);
    // Another main window holding this project with its Super on answers (an off one is ignored).
    ch.postMessage({ t: 'hello', vault } satisfies RelayMsg);
  };
  ch.onmessage = (e: MessageEvent<RelayMsg>) => {
    const m = e.data;
    if (!m || m.vault !== vault) return;
    if (m.t === 'ack') { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
    if (m.t !== 'presence') return;
    if (m.presence?.on) {
      if (host === null) host = m.host;
      if (host !== m.host) return;
      seen = Date.now();
      // Whatever the host sent, this window answers no member send.
      const { members: _m, dockMember: _d, ...mirrored } = m.presence;
      publishSuperPresence(bus, { ...mirrored, membersOn: false });
    } else if (host === m.host) drop();
  };
  // A host gone quiet (reloaded or closed without a word) is let go; the next one on is taken.
  const watch = setInterval(() => { if (host !== null && Date.now() - seen > staleMs) drop(); }, Math.max(50, Math.round(staleMs / 4)));
  const onSend = (ev: Event) => {
    const detail = (ev as CustomEvent<SuperPageSendDetail>).detail;
    if (!detail || detail.accepted || detail.reason || detail.pending) return;
    const p = readSuperPresence(bus);
    if (!host || !p?.on) { detail.reason = 'off'; return; }
    if (!p.connected) { detail.reason = 'connecting'; return; }
    const id = newId();
    const to = host;
    // Answered by the host's own Super; no answer in time reads as closed and the words come back.
    detail.pending = new Promise<SuperPageSendResult>((resolve) => {
      const timer = setTimeout(() => { waiting.delete(id); resolve({ accepted: false, reason: 'closed' }); }, ackMs);
      waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    });
    ch.postMessage({ t: 'send', vault, host: to, id, text: detail.text, ...(detail.show === false ? { show: false as const } : {}) } satisfies RelayMsg);
  };
  bus.addEventListener(SUPER_PAGE_SEND_EVENT, onSend);
  ch.postMessage({ t: 'hello', vault } satisfies RelayMsg);
  return () => {
    bus.removeEventListener(SUPER_PAGE_SEND_EVENT, onSend);
    clearInterval(watch);
    for (const resolve of waiting.values()) resolve({ accepted: false, reason: 'closed' });
    waiting.clear();
    ch.close();
    publishSuperPresence(bus, null);
  };
}
