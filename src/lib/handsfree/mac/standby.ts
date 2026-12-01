/**
 * The Mac's standby socket (D7): while the app runs and at least one kept device has a wake key,
 * ONE outbound WebSocket to this Mac's `MacBox` on the edge, whether hands-free is off or on, so
 * a phone that reaches the off page always gets a true answer.
 *
 *   server → {type:'challenge', n}       Mac → {type:'hello', slug, ts, sig}  (Ed25519, C1)
 *   server → {type:'ready'}               (the Mac then republishes its wake keys)
 *   server → {type:'wake', …}             Mac → {type:'ack', nonce, result}
 *
 * The frame is handed to `onWake`, which runs the Mac's own checks (wake.ts) and decides the
 * result; this module only carries frames. Reconnects with a capped backoff; never logs a frame.
 */
import WebSocket from 'ws';
import { boxHelloString } from './edge-contract.js';
import type { MacIdentity } from './identity.js';

export interface StandbyOptions {
  url: string;
  slug: string;
  identity: MacIdentity;
  /** The wake frame (unchecked): resolves to the ack's `result`. */
  onWake: (frame: unknown) => Promise<string>;
  /** The hello was accepted: publish the current wake keys. */
  onReady?: () => void;
  nowS?: () => number;
  /** Tests: the socket factory. */
  connect?: (url: string) => WebSocket;
  minBackoffMs?: number;
  maxBackoffMs?: number;
}

export class StandbySocket {
  private ws: WebSocket | null = null;
  private stopped = true;
  private backoff: number;
  private timer: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private readyFlag = false;

  constructor(private readonly o: StandbyOptions) {
    this.backoff = o.minBackoffMs ?? 1000;
  }

  get ready(): boolean { return this.readyFlag; }
  get running(): boolean { return !this.stopped; }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.readyFlag = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.timer = null;
    this.ping = null;
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(1000, 'standby off'); } catch { /* gone */ }
  }

  private open(): void {
    if (this.stopped) return;
    let ws: WebSocket;
    try { ws = (this.o.connect ?? ((u) => new WebSocket(u, { handshakeTimeout: 10_000, maxPayload: 8192 })))(this.o.url); }
    catch { this.later(); return; }
    this.ws = ws;
    ws.on('message', (data) => { void this.onMessage(ws, data.toString()); });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.readyFlag = false;
      if (this.ping) { clearInterval(this.ping); this.ping = null; }
      this.later();
    });
    ws.on('error', () => { /* the close follows */ });
  }

  private later(): void {
    if (this.stopped) return;
    const ms = this.backoff;
    this.backoff = Math.min(this.o.maxBackoffMs ?? 60_000, this.backoff * 2);
    this.timer = setTimeout(() => { this.timer = null; this.open(); }, ms);
    this.timer.unref?.();
  }

  private send(ws: WebSocket, frame: unknown): void {
    try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame)); } catch { /* the close follows */ }
  }

  private async onMessage(ws: WebSocket, text: string): Promise<void> {
    if (text.length > 8192) return;
    let f: Record<string, unknown>;
    try { f = JSON.parse(text) as Record<string, unknown>; } catch { return; }
    if (f.type === 'challenge' && typeof f.n === 'string' && f.n.length <= 128) {
      const ts = (this.o.nowS ?? (() => Math.floor(Date.now() / 1000)))();
      this.send(ws, { type: 'hello', slug: this.o.slug, ts, sig: this.o.identity.sign(boxHelloString(this.o.slug, f.n, ts)) });
      return;
    }
    if (f.type === 'ready') {
      this.readyFlag = true;
      this.backoff = this.o.minBackoffMs ?? 1000;
      if (this.ping) clearInterval(this.ping);
      // The MacBox answers 'ping' without waking (auto-response), so the socket stays cheap.
      this.ping = setInterval(() => { try { ws.send('ping'); } catch { /* the close follows */ } }, 50_000);
      this.ping.unref?.();
      try { this.o.onReady?.(); } catch { /* its own */ }
      return;
    }
    if (f.type === 'wake' && this.readyFlag && typeof f.nonce === 'string' && f.nonce.length <= 64) {
      let result: string;
      try { result = await this.o.onWake(f); } catch { result = 'refused:wake_bad_frame'; }
      this.send(ws, { type: 'ack', nonce: f.nonce, result: result.slice(0, 64) });
    }
  }
}
