/**
 * MacBox: one Durable Object per slug, holding that Mac's standby WebSocket (hibernated while
 * idle, so it costs nothing) and relaying a verified wake to it. The socket counts only after a
 * signed hello answers this object's challenge (T17); the newest verified socket replaces the
 * old one. The edge never trusts the Mac's ack beyond relaying it, and the Mac never trusts the
 * edge's frame (G3).
 */
import { DurableObject } from 'cloudflare:workers';
import { LIMITS, SIG_SKEW_S, boxHelloString } from './contract.js';
import { randomId, verifyEd25519 } from './crypto.js';
import { nowS } from './db.js';
import type { Env } from './env.js';

interface Attachment { slug: string; n: string; verified: boolean; at: number }

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** An unverified socket is closed once a newer connect finds it older than this. */
const HELLO_DEADLINE_S = 30;

export class MacBox extends DurableObject<Env> {
  private pending = new Map<string, (result: string | null) => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private sockets(): Array<{ ws: WebSocket; att: Attachment }> {
    return this.ctx.getWebSockets().map((ws) => ({ ws, att: (ws.deserializeAttachment() ?? {}) as Attachment }));
  }

  private verified(): WebSocket | null {
    const v = this.sockets().filter((s) => s.att.verified).sort((a, b) => b.att.at - a.att.at);
    return v[0]?.ws ?? null;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/connect') {
      if (req.headers.get('Upgrade') !== 'websocket') return json(426, { error: 'bad_request' });
      const slug = url.searchParams.get('slug') ?? '';
      const now = nowS();
      for (const s of this.sockets()) if (!s.att.verified && now - s.att.at > HELLO_DEADLINE_S) { try { s.ws.close(4408, 'hello timeout'); } catch { /* gone */ } }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server);
      const n = randomId(24);
      server.serializeAttachment({ slug, n, verified: false, at: now } satisfies Attachment);
      server.send(JSON.stringify({ type: 'challenge', n }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/wake' && req.method === 'POST') {
      const frame = await req.json<{ slug: string; kid: string; ts: number; nonce: string; sig: string }>();
      const ws = this.verified();
      if (!ws) return json(409, { error: 'mac_offline' });
      const result = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => { this.pending.delete(frame.nonce); resolve(null); }, LIMITS.ackWaitMs);
        this.pending.set(frame.nonce, (r) => { clearTimeout(timer); this.pending.delete(frame.nonce); resolve(r); });
        try { ws.send(JSON.stringify({ type: 'wake', slug: frame.slug, kid: frame.kid, ts: frame.ts, nonce: frame.nonce, sig: frame.sig })); }
        catch { clearTimeout(timer); this.pending.delete(frame.nonce); resolve(null); }
      });
      return result === null ? json(504, { error: 'no_ack' }) : json(200, { result });
    }
    if (url.pathname === '/close' && req.method === 'POST') {
      for (const s of this.sockets()) { try { s.ws.close(4401, 'released'); } catch { /* gone */ } }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/state') return json(200, { connected: this.verified() !== null });
    return json(404, { error: 'not_found' });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > 4096) { try { ws.close(4400, 'bad frame'); } catch { /* gone */ } return; }
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(message) as Record<string, unknown>; } catch { try { ws.close(4400, 'bad frame'); } catch { /* gone */ } return; }
    const att = (ws.deserializeAttachment() ?? {}) as Attachment;
    if (!att.verified) {
      const ok = frame.type === 'hello' && frame.slug === att.slug && Number.isInteger(frame.ts) && typeof frame.sig === 'string'
        && Math.abs(nowS() - (frame.ts as number)) <= SIG_SKEW_S
        && await this.helloVerifies(att, frame.ts as number, frame.sig as string);
      if (!ok) { try { ws.close(4401, 'bad hello'); } catch { /* gone */ } return; }
      const now = nowS();
      ws.serializeAttachment({ ...att, verified: true, at: now } satisfies Attachment);
      for (const s of this.sockets()) if (s.ws !== ws && s.att.verified) { try { s.ws.close(4409, 'replaced'); } catch { /* gone */ } }
      ws.send(JSON.stringify({ type: 'ready' }));
      return;
    }
    if (frame.type === 'ack' && typeof frame.nonce === 'string' && typeof frame.result === 'string' && frame.result.length <= 64) {
      this.pending.get(frame.nonce)?.(frame.result);
    }
  }

  private async helloVerifies(att: Attachment, ts: number, sig: string): Promise<boolean> {
    const row = await this.env.DB.prepare("SELECT pub FROM macs WHERE slug = ?1 AND status = 'active'").bind(att.slug).first<{ pub: string }>();
    return !!row && verifyEd25519(row.pub, boxHelloString(att.slug, att.n, ts), sig);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 ? 1000 : code, 'closed'); } catch { /* already closed */ }
  }
}
