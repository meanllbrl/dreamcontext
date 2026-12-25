/**
 * One line per chat socket when it ends (`chat_socket` in `~/.dreamcontext/logs/window-open.log`,
 * with the machine's load and free memory): the close code, how long the open waited for the
 * server and how long the socket then lived, or the status it was refused with. Before this, a
 * phone that sat on "Reconnecting…" left no trace of its socket (owner 2026-12-24).
 */
import type { Duplex } from 'node:stream';
import { appendOpenLog } from '../lib/window-open-log.js';

interface Watch { at: number; phone: boolean; session: string; reattach: string; openedAt: number | null; refused: number | null; cut: string | null }

const bySocket = new WeakMap<Duplex, Watch>();
const byWs = new WeakMap<object, Watch>();
const wsOf = new WeakMap<Duplex, import('ws').WebSocket>();

/** The phone's chats that did not open, in a row; one that opens starts it over. */
let phoneMisses: { n: number; status: number | null; waitedMs: number; at: number } | null = null;
/** One or two are a phone going in and out of a lift; this many in a row is a chat that does not open. */
const PHONE_MISSES_SAID = 3;
const PHONE_MISSES_KEPT_MS = 60 * 60_000;

/** For the one line the Mac offers to copy: the phone's chat keeps not opening, and how. */
export function phoneChatNote(now = Date.now()): string | null {
  const m = phoneMisses;
  if (!m || m.n < PHONE_MISSES_SAID || now - m.at > PHONE_MISSES_KEPT_MS) return null;
  return `phone chat did not open ${m.n} times in a row (last: ${m.status ? `refused ${m.status}` : 'gave up waiting'} after ${m.waitedMs} ms)`;
}

const facts = (w: Watch) => ({ session: w.session, phone: w.phone, ...(w.reattach ? { reattach: w.reattach } : {}) });

/** An upgrade arrived. Its line is written here when it ends with no WebSocket ever opened. */
export function watchChatSocket(socket: Duplex, o: { phone: boolean; session: string; reattach: string }): void {
  const w: Watch = { at: Date.now(), phone: o.phone, session: o.session.slice(0, 8), reattach: o.reattach.slice(0, 8), openedAt: null, refused: null, cut: null };
  bySocket.set(socket, w);
  socket.once('close', () => {
    if (w.openedAt !== null) return;
    if (w.phone) phoneMisses = { n: (phoneMisses?.n ?? 0) + 1, status: w.refused, waitedMs: Date.now() - w.at, at: Date.now() };
    // No status = the client left first (its connect timeout, a page gone).
    appendOpenLog('chat_socket', { ...facts(w), opened: false, status: w.refused, waitedMs: Date.now() - w.at });
  });
}

/** The upgrade is being refused with this HTTP status. A no-op for any socket not watched. */
export function noteSocketRefused(socket: Duplex, status: number): void {
  const w = bySocket.get(socket);
  if (w) w.refused = status;
}

/** The WebSocket this upgrade became, or null while it is still a bare HTTP socket. */
export function chatSocketOf(socket: Duplex): import('ws').WebSocket | null {
  return wsOf.get(socket) ?? null;
}

/** The WebSocket opened on this upgrade. */
export function noteChatSocketOpen(socket: Duplex, ws: import('ws').WebSocket): void {
  wsOf.set(socket, ws);
  const w = bySocket.get(socket);
  if (!w || w.openedAt !== null) return;
  const openedAt = Date.now();
  w.openedAt = openedAt;
  if (w.phone) phoneMisses = null;
  byWs.set(ws, w);
  ws.once('close', (code: number, reason: Buffer) => {
    const why = w.cut ?? String(reason ?? '').slice(0, 60);
    appendOpenLog('chat_socket', { ...facts(w), opened: true, code, ...(why ? { why } : {}), waitedMs: openedAt - w.at, openMs: Date.now() - openedAt });
  });
}

/** The server itself cuts this socket now, and why (a cut one closes 1006 with no reason). */
export function noteChatSocketCut(ws: object, why: string): void {
  const w = byWs.get(ws);
  if (w) w.cut ??= why;
}
