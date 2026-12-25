/**
 * One chat, open on several screens at once (owner 2026-12-20: "whether a chat is open on the
 * Mac, on the phone, or both, I can send from either").
 *
 * A live chat has ONE holder socket: the CLI's prompts, the window's verbs and the per-socket
 * state (its device, its visibility) belong to it. Every OTHER screen that opens the chat while
 * that holder is alive joins as a PEER instead of being turned away: it reads the turn live
 * (every stdout line and the owner's words typed elsewhere) and can write at any moment. A
 * peer's first real action (a message, an answer, a stop) makes it the holder, and the screen
 * it replaces stays on as a peer, so nobody is ever shut out. A holder that goes away hands the
 * chat to its newest peer instead of leaving it detached.
 *
 * This set only keeps the sockets: who is promoted, and when, is the chat's call.
 */

import { lateRound } from './late-round.js';

/** The socket surface a peer needs (the `ws` package's WebSocket satisfies it). */
export interface PeerSocket {
  readonly readyState: number;
  readonly OPEN: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  terminate?(): void;
  on(event: 'message', fn: (raw: Buffer | string) => void): unknown;
  on(event: 'close' | 'error' | 'pong', fn: () => void): unknown;
  off(event: 'message', fn: (raw: Buffer | string) => void): unknown;
  off(event: 'close' | 'error' | 'pong', fn: () => void): unknown;
}

/** At most this many peers beside the holder (a phone, a second window, an iPad…). */
export const MAX_PEERS = 4;
/** How often a peer is pinged; one missed pong and it is terminated. */
export const PEER_PING_MS = 25_000;

/** The frames that are a screen DRIVING the chat: the first one from a peer makes it the
 *  holder. Everything else a client sends on its own (visibility, focus, surface declarations,
 *  card results) never moves the chat, or two open screens would take it back and forth. */
const DRIVING = new Set(['user', 'answer', 'interrupt', 'stopTask', 'rewind', 'setModel', 'setEffort', 'setPermissionMode', 'setContextHandoff']);

/** The frame's `type` when it is one a screen sends to drive the chat, else null. */
export function drivingFrameType(raw: Buffer | string): string | null {
  const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
  if (str.length > 1_000_000) return null;
  try {
    const o = JSON.parse(str) as { type?: unknown };
    return typeof o?.type === 'string' && DRIVING.has(o.type) ? o.type : null;
  } catch { return null; }
}

/** Sockets already given their one no-op 'error' listener. */
const quieted = new WeakSet<object>();

/** A late error on a socket nobody listens to any more must not be an unhandled 'error': one
 *  no-op listener per socket, however often it moves between holder and peer. */
export function quietErrors(ws: { on(event: 'error', fn: () => void): unknown }): void {
  if (quieted.has(ws)) return;
  quieted.add(ws);
  ws.on('error', () => { /* released */ });
}

interface Peer<S extends PeerSocket> {
  ws: S;
  waiting: boolean;
  onMessage: (raw: Buffer | string) => void;
  onGone: () => void;
  onPong: () => void;
}

export class ChatPeers<S extends PeerSocket = PeerSocket> {
  private readonly peers = new Map<S, Peer<S>>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: {
    /** A frame from a peer (its socket, the raw frame). */
    onFrame: (ws: S, raw: Buffer | string) => void;
    pingMs?: number;
  }) {}

  get size(): number { return this.peers.size; }

  has(ws: S): boolean { return this.peers.has(ws); }

  /** Join `ws` as a peer. False when it is not open or the set is full. */
  add(ws: S): boolean {
    if (this.peers.has(ws)) return true;
    if (ws.readyState !== ws.OPEN || this.peers.size >= MAX_PEERS) return false;
    const p: Peer<S> = {
      ws,
      waiting: false,
      onMessage: (raw) => { if (this.peers.has(ws)) this.opts.onFrame(ws, raw); },
      onGone: () => { this.release(ws); },
      onPong: () => { p.waiting = false; },
    };
    this.peers.set(ws, p);
    ws.on('message', p.onMessage);
    ws.on('close', p.onGone);
    ws.on('error', p.onGone);
    ws.on('pong', p.onPong);
    this.arm();
    return true;
  }

  /** Take `ws` out of the set WITHOUT closing it (it is being promoted, or it left). */
  release(ws: S): boolean {
    const p = this.peers.get(ws);
    if (!p) return false;
    this.peers.delete(ws);
    ws.off('message', p.onMessage);
    ws.off('close', p.onGone);
    ws.off('error', p.onGone);
    ws.off('pong', p.onPong);
    quietErrors(ws);
    this.idle();
    return true;
  }

  /** The newest open peer (the screen most recently opened) that `which` accepts, or null. */
  newest(which?: (ws: S) => boolean): S | null {
    let last: S | null = null;
    for (const ws of this.peers.keys()) if (ws.readyState === ws.OPEN && (!which || which(ws))) last = ws;
    return last;
  }

  /** One frame to every peer but `except`. */
  send(data: string, except?: S | null): void {
    for (const ws of this.peers.keys()) {
      if (ws === except || ws.readyState !== ws.OPEN) continue;
      try { ws.send(data); } catch { /* closing */ }
    }
  }

  /** Close every peer matching `which` (all when omitted); each reconnects and is decided
   *  again. Returns how many. */
  close(code: number, reason: string, which?: (ws: S) => boolean): number {
    let n = 0;
    for (const ws of [...this.peers.keys()]) {
      if (which && !which(ws)) continue;
      this.release(ws);
      n++;
      try { ws.close(code, reason); } catch { /* gone */ }
      const t = setTimeout(() => { try { ws.terminate?.(); } catch { /* gone */ } }, 1000);
      t.unref?.();
    }
    return n;
  }

  private arm(): void {
    if (this.pingTimer) return;
    const every = this.opts.pingMs ?? PEER_PING_MS;
    const isLate = lateRound(() => every);
    this.pingTimer = setInterval(() => {
      const late = isLate();
      for (const p of [...this.peers.values()]) {
        if (p.waiting && late) continue;
        if (p.waiting) { this.release(p.ws); try { p.ws.terminate?.(); } catch { /* gone */ } continue; }
        p.waiting = true;
        try { p.ws.ping?.(); } catch { /* closing */ }
      }
    }, every);
    this.pingTimer.unref?.();
  }

  private idle(): void {
    if (this.peers.size || !this.pingTimer) return;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }
}
