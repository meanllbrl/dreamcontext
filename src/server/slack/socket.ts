/**
 * Slack Socket Mode (slack-izin-profili C3, build notes): no public URL. `apps.connections.open`
 * with the app token gives a `wss://` URL; every envelope is acked by its id BEFORE any work; a
 * `hello` means connected (the hub then catches up, D5); `refresh_requested`, `warning` and a close
 * reconnect with backoff; `link_disabled` stops ("Slack'te Socket Mode kapatılmış"); a token Slack
 * refuses stops too. Node's own `WebSocket` (Node 22): no runtime dependency.
 */
import type { SlackWeb } from '../../lib/slack/web.js';
import type { SlackEventPayload } from '../../lib/slack/events.js';

export interface WsLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown }) => void): void;
}
export type WsFactory = (url: string) => WsLike;

export type SocketState = 'idle' | 'connecting' | 'open' | 'down' | 'disabled' | 'bad_token' | 'stopped';

export interface SocketDeps {
  web: SlackWeb;
  appToken: () => string | null;
  onEvent: (payload: SlackEventPayload) => void;
  /** `hello`: the socket is up (again). */
  onConnected: () => void;
  onState?: (s: SocketState) => void;
  ws?: WsFactory;
  /** Wait before the n-th reconnect (ms). */
  backoff?: (n: number) => number;
}

const defaultBackoff = (n: number): number => Math.min(60_000, 1000 * 2 ** Math.min(n, 6));

function defaultWs(url: string): WsLike {
  const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => WsLike }).WebSocket;
  if (!Ctor) throw new Error('no WebSocket in this Node');
  return new Ctor(url);
}

export class SlackSocket {
  private ws: WsLike | null = null;
  private tries = 0;
  private timer: NodeJS.Timeout | null = null;
  private _state: SocketState = 'idle';
  /** Each connection's generation: events of an old socket after a reconnect are ignored. */
  private gen = 0;

  constructor(private readonly d: SocketDeps) {}

  get state(): SocketState { return this._state; }

  private set(s: SocketState): void {
    if (this._state === s) return;
    this._state = s;
    this.d.onState?.(s);
  }

  start(): void {
    if (this._state === 'connecting' || this._state === 'open') return;
    this.tries = 0;
    this._state = 'idle';
    void this.connect();
  }

  stop(): void {
    this.set('stopped');
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.gen++;
    try { this.ws?.close(); } catch { /* gone */ }
    this.ws = null;
  }

  /** New tokens (or after a stop): drop the connection and connect afresh. */
  restart(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.gen++;
    try { this.ws?.close(); } catch { /* gone */ }
    this.ws = null;
    this.tries = 0;
    this.set('idle');
    void this.connect();
  }

  private later(): void {
    if (this._state === 'stopped' || this._state === 'disabled' || this._state === 'bad_token') return;
    this.set('down');
    if (this.timer) clearTimeout(this.timer);
    const wait = (this.d.backoff ?? defaultBackoff)(this.tries++);
    this.timer = setTimeout(() => { this.timer = null; void this.connect(); }, wait);
    this.timer.unref?.();
  }

  private async connect(): Promise<void> {
    if (this._state === 'stopped') return;
    const token = this.d.appToken();
    if (!token) { this.set('bad_token'); return; }
    this.set('connecting');
    const before = this.gen;
    const r = await this.d.web.connectionsOpen(token);
    // A stop or a restart while Slack answered: this attempt is void.
    if (before !== this.gen || (this._state as SocketState) === 'stopped') return;
    if (!r.ok) {
      if (['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'not_allowed_token_type'].includes(r.error)) { this.set('bad_token'); return; }
      this.later();
      return;
    }
    const gen = ++this.gen;
    let ws: WsLike;
    try { ws = (this.d.ws ?? defaultWs)(r.url); } catch { this.later(); return; }
    const old = this.ws;
    this.ws = ws;
    try { old?.close(); } catch { /* gone */ }
    ws.addEventListener('message', (ev) => { if (gen === this.gen) this.onFrame(ws, ev.data); });
    ws.addEventListener('close', () => { if (gen === this.gen) { this.ws = null; this.later(); } });
    ws.addEventListener('error', () => { /* a close follows */ });
  }

  private onFrame(ws: WsLike, data: unknown): void {
    let env: Record<string, unknown>;
    try { env = JSON.parse(typeof data === 'string' ? data : String(data)) as Record<string, unknown>; } catch { return; }
    // Ack first (Slack resends an envelope it never heard back about).
    if (typeof env.envelope_id === 'string') {
      try { ws.send(JSON.stringify({ envelope_id: env.envelope_id })); } catch { /* the close reconnects */ }
    }
    switch (env.type) {
      case 'hello':
        this.tries = 0;
        this.set('open');
        try { this.d.onConnected(); } catch { /* the hub logs its own */ }
        return;
      case 'disconnect': {
        const reason = String(env.reason ?? '');
        if (reason === 'link_disabled') { this.set('disabled'); this.gen++; try { ws.close(); } catch { /* gone */ } this.ws = null; return; }
        // refresh_requested, warning, anything else: a fresh connection.
        this.gen++;
        try { ws.close(); } catch { /* gone */ }
        this.ws = null;
        this.tries = 0;
        void this.connect();
        return;
      }
      case 'events_api':
        if (env.payload && typeof env.payload === 'object') {
          try { this.d.onEvent(env.payload as SlackEventPayload); } catch { /* one event never stops the socket */ }
        }
        return;
      default:
    }
  }
}
