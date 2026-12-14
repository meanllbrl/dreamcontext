/**
 * The Slack host's one door (slack-uye-botlari C3 I0-I3): a separate `http.Server` on 127.0.0.1
 * that the tunnel's exact rule for the Slack host reaches, and nothing else. It shares no handler,
 * cookie, CORS or key check with the dashboard server.
 *
 * I0 admission table: before any body is read, a request matches exactly one row or gets 404:
 * - `POST /slack/events/<appId>`: a known app in `created|url-set|installed`, with both signature
 *   headers (else 401). Then the body (1 MB cap), its signature and timestamp (I1). A signed
 *   `url_verification` is answered (and moves `created` to `url-set`); any other payload for a
 *   `created` or `url-set` app is 200 with no work; an `installed` app's event is acked, then
 *   handed to the hub (I2).
 * - `GET /slack/oauth/<appId>`: a known app in `url-set|installed`; no body read; the state is
 *   checked first (I3). The page says only "Done" or the refusal, and logs nothing.
 * - `GET /slack/probe`: 200, empty, the lease's live nonce in the response header.
 *
 * Limits on every row: headers 10 s, request 15 s, 32 connections, a token bucket per
 * `CF-Connecting-IP` and a global one (429). An unverified request costs its IP a penalty and never
 * drains the global bucket a signed request needs. `CF-Connecting-IP` is trusted only for
 * bucketing: a local forger still meets the signature. An appId is not a secret: an unknown one is
 * 404, a known one without signature 401.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { SLACK_APP_ID_RE } from '../../lib/slack/contract.js';
import { findSlackApp, markUrlSet } from '../../lib/slack/apps.js';
import { verifySlackSignature } from '../../lib/slack/signing.js';
import type { SlackEventPayload } from '../../lib/slack/events.js';
import { MAC_PROBE_HEADER } from '../../lib/handsfree/mac/contract.js';

export const SLACK_BODY_MAX = 1024 * 1024;
export const SLACK_PROBE_PATH = '/slack/probe';

/** What the ingress needs of the hub (the server's `SlackHubs`; tests pass a fake). */
export interface IngressHub {
  onEvent(appId: string, payload: SlackEventPayload): void;
  oauthReturn(appId: string, state: string | null, code: string | null): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface IngressOptions {
  hub: () => IngressHub | null;
  home?: string;
  now?: () => number;
  /** Per-IP bucket: capacity and refill per second. */
  ipBucket?: { capacity: number; perSecond: number };
  /** Global bucket for signed requests. */
  globalBucket?: { capacity: number; perSecond: number };
  /** Server timeouts (tests shorten them). */
  headersTimeoutMs?: number;
  requestTimeoutMs?: number;
}

class Bucket {
  private tokens: number;
  private at: number;
  constructor(private readonly capacity: number, private readonly perSecond: number, now: number) { this.tokens = capacity; this.at = now; }
  take(n: number, now: number): boolean {
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
};

function page(res: ServerResponse, status: number, title: string, line: string): void {
  res.writeHead(status, PAGE_HEADERS);
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px -apple-system,system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#1f1d2b"><h1 style="font-size:1.25rem">${title}</h1><p>${line}</p></body>`);
}

const REFUSALS: Record<string, string> = {
  other_user: 'Only the Slack user who connected this Mac can add its agents.',
  other_workspace: 'This Mac is connected to another Slack workspace.',
};

export class SlackIngress {
  private server: Server | null = null;
  private nonce: string | null = null;
  private readonly now: () => number;
  private readonly home: string;
  private ips = new Map<string, Bucket>();
  private global: Bucket;
  port: number | null = null;

  constructor(private readonly o: IngressOptions) {
    this.now = o.now ?? (() => Date.now());
    this.home = o.home ?? homedir();
    const g = o.globalBucket ?? { capacity: 300, perSecond: 50 };
    this.global = new Bucket(g.capacity, g.perSecond, this.now());
  }

  /** The lease keeper's probe nonce (null = answer none). */
  setProbeNonce(nonce: string | null): void { this.nonce = nonce; }

  private ipOf(req: IncomingMessage): string {
    const cf = req.headers['cf-connecting-ip'];
    return typeof cf === 'string' && cf.length < 64 ? cf : (req.socket.remoteAddress ?? 'local');
  }

  private ipTake(ip: string, n: number): boolean {
    let b = this.ips.get(ip);
    if (!b) {
      const c = this.o.ipBucket ?? { capacity: 60, perSecond: 2 };
      b = new Bucket(c.capacity, c.perSecond, this.now());
      this.ips.set(ip, b);
      if (this.ips.size > 5000) { const first = this.ips.keys().next().value; if (first !== undefined) this.ips.delete(first); }
    }
    return b.take(n, this.now());
  }

  async start(): Promise<number> {
    if (this.server && this.port) return this.port;
    const server = createServer((req, res) => { void this.handle(req, res).catch(() => { if (!res.headersSent) { res.writeHead(500); } res.end(); }); });
    server.headersTimeout = this.o.headersTimeoutMs ?? 10_000;
    server.requestTimeout = this.o.requestTimeoutMs ?? 15_000;
    server.maxConnections = 32;
    server.keepAliveTimeout = 5_000;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    this.server = server;
    const addr = server.address();
    this.port = addr && typeof addr === 'object' ? addr.port : null;
    return this.port as number;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.port = null;
    if (s) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections?.(); });
  }

  private refuse(res: ServerResponse, status: number): void {
    res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', Connection: 'close' });
    res.end();
  }

  /** The body, at most SLACK_BODY_MAX bytes; null when it was longer (the request is cut). */
  private readBody(req: IncomingMessage): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const parts: Buffer[] = [];
      let size = 0;
      let done = false;
      const declared = Number(req.headers['content-length'] ?? '0');
      if (declared > SLACK_BODY_MAX) { done = true; resolve(null); req.destroy(); return; }
      req.on('data', (c: Buffer) => {
        if (done) return;
        size += c.length;
        if (size > SLACK_BODY_MAX) { done = true; resolve(null); req.destroy(); return; }
        parts.push(c);
      });
      req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(parts)); } });
      req.on('error', () => { if (!done) { done = true; resolve(null); } });
      req.on('aborted', () => { if (!done) { done = true; resolve(null); } });
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = this.ipOf(req);
    if (!this.ipTake(ip, 1)) { this.refuse(res, 429); req.resume(); return; }
    const url = new URL(req.url ?? '/', 'http://slack.local');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    // Row: the lease probe.
    if (method === 'GET' && path === SLACK_PROBE_PATH) {
      const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
      if (this.nonce) headers[MAC_PROBE_HEADER] = this.nonce;
      res.writeHead(200, headers);
      res.end();
      req.resume();
      return;
    }

    // Row: an app's events.
    let m = /^\/slack\/events\/([A-Z0-9]{3,21})$/.exec(path);
    if (method === 'POST' && m && SLACK_APP_ID_RE.test(m[1])) {
      const appId = m[1];
      const found = findSlackApp(appId, this.home);
      if (!found) { this.refuse(res, 404); return; }
      const ts = req.headers['x-slack-request-timestamp'];
      const sig = req.headers['x-slack-signature'];
      if (typeof ts !== 'string' || typeof sig !== 'string') { this.ipTake(ip, 5); this.refuse(res, 401); return; }
      const body = await this.readBody(req);
      if (!body) { this.ipTake(ip, 5); if (!res.headersSent) this.refuse(res, 413); return; }
      // Read the app again: its secret as it is now.
      const app = findSlackApp(appId, this.home)?.app;
      if (!app) { this.refuse(res, 404); return; }
      const check = verifySlackSignature(app.signingSecret, ts, sig, body, this.now());
      if (!check.ok) { console.error(`[slack] events for ${appId} refused: signature (${check.why})`); this.ipTake(ip, 5); this.refuse(res, 401); return; }
      if (!this.global.take(1, this.now())) { this.refuse(res, 429); return; }
      let payload: SlackEventPayload & { challenge?: unknown };
      try { payload = JSON.parse(body.toString('utf8')); } catch { this.refuse(res, 400); return; }
      if (payload && payload.type === 'url_verification' && typeof payload.challenge === 'string' && payload.challenge.length <= 200) {
        console.error(`[slack] url_verification for ${appId} (${app.state})`);
        if (app.state === 'created') { try { markUrlSet(found.scope, found.target, this.home); } catch (e) { console.error(`[slack] url_verification for ${appId} not marked: ${(e as Error).message}`); } }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ challenge: payload.challenge }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end();
      if (app.state !== 'installed' || payload?.type !== 'event_callback') return;
      const hub = this.o.hub();
      if (hub) setImmediate(() => { try { hub.onEvent(appId, payload); } catch { /* one event's failure is its own */ } });
      return;
    }

    // Row: the Allow coming back.
    m = /^\/slack\/oauth\/([A-Z0-9]{3,21})$/.exec(path);
    if (method === 'GET' && m && SLACK_APP_ID_RE.test(m[1])) {
      req.resume();
      const appId = m[1];
      const found = findSlackApp(appId, this.home);
      if (!found || (found.app.state !== 'url-set' && found.app.state !== 'installed')) { this.refuse(res, 404); return; }
      const hub = this.o.hub();
      if (!hub) { page(res, 503, 'Not now', 'dreamcontext is starting. Press "Add to Slack" again in a minute.'); return; }
      if (url.searchParams.get('error')) { page(res, 200, 'Not added', 'Slack was not allowed. You can press "Add to Slack" again in dreamcontext.'); return; }
      const r = await hub.oauthReturn(appId, url.searchParams.get('state'), url.searchParams.get('code'));
      if (r.ok) { page(res, 200, 'Done', 'The agent is in Slack. You can close this tab.'); return; }
      if (r.error === 'bad_state' || r.error === 'bad_code') { page(res, 400, 'This link has expired', 'Press "Add to Slack" again in dreamcontext.'); return; }
      page(res, 403, 'Not added', REFUSALS[r.error] ?? 'Slack did not finish adding the agent. Press "Add to Slack" again in dreamcontext.');
      return;
    }

    this.ipTake(ip, 2);
    this.refuse(res, 404);
  }
}

let ingress: SlackIngress | null = null;
export function slackIngress(): SlackIngress | null { return ingress; }
export function setSlackIngress(i: SlackIngress | null): void { ingress = i; }
