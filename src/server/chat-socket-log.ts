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

const facts = (w: Watch) => ({ session: w.session, phone: w.phone, ...(w.reattach ? { reattach: w.reattach } : {}) });

/** An upgrade arrived. Its line is written here when it ends with no WebSocket ever opened. */
export function watchChatSocket(socket: Duplex, o: { phone: boolean; session: string; reattach: string }): void {
  const w: Watch = { at: Date.now(), phone: o.phone, session: o.session.slice(0, 8), reattach: o.reattach.slice(0, 8), openedAt: null, refused: null, cut: null };
  bySocket.set(socket, w);
  socket.once('close', () => {
    if (w.openedAt !== null) return;
    // No status = the client left first (its connect timeout, a page gone).
    appendOpenLog('chat_socket', { ...facts(w), opened: false, status: w.refused, waitedMs: Date.now() - w.at });
  });
}

/** The upgrade is being refused with this HTTP status. A no-op for any socket not watched. */
export function noteSocketRefused(socket: Duplex, status: number): void {
  const w = bySocket.get(socket);
  if (w) w.refused = status;
}

/** The WebSocket opened on this upgrade. */
export function noteChatSocketOpen(socket: Duplex, ws: import('ws').WebSocket): void {
  const w = bySocket.get(socket);
  if (!w || w.openedAt !== null) return;
  const openedAt = Date.now();
  w.openedAt = openedAt;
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
