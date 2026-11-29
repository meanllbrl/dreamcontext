/**
 * The Mac's client of dc-edge (C1): health (the registration offer gate), register, lease,
 * Return's unlease, the published wake keys, release. Every call but health is signed with the
 * Mac identity (C1-SIG: fresh `ts`, single-use nonce). Nothing here logs a body, a key or a
 * tunnel secret (G7).
 */
import { createHash, randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { realPath } from '../../real-path.js';
import { dreamcontextVersion } from '../../manifest.js';
import { EDGE_ERROR_CODES, EDGE_ORIGIN, LEASE_ID_RE, SIG_HEADERS, SLUG_RE, macSigString, type EdgeErrorCode } from './edge-contract.js';
import type { MacIdentity } from './identity.js';

export class EdgeError extends Error {
  constructor(readonly code: EdgeErrorCode | 'edge_unreachable', readonly status: number, readonly retryAfter?: number) {
    super(`edge: ${code}`);
    this.name = 'EdgeError';
  }
}

export interface EdgeClientOptions {
  /** The edge origin (tests; the verify seam). Defaults to {@link edgeOrigin}. */
  origin?: string;
  fetchImpl?: typeof fetch;
  /** Epoch seconds (tests). */
  nowS?: () => number;
  version?: string;
  timeoutMs?: number;
}

/**
 * VERIFY SEAM: `DREAMCONTEXT_EDGE_URL=http://127.0.0.1:<port>` points the Mac at a local edge
 * (`wrangler dev` with the fake Cloudflare API). Honoured only when HOME is a scratch folder
 * inside the OS temp dir, like the power seam; never on the owner's real machine state.
 */
export function edgeOrigin(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const v = env.DREAMCONTEXT_EDGE_URL;
  if (!v) return EDGE_ORIGIN;
  let scratch = false;
  try { scratch = resolve(realPath(home)).startsWith(resolve(realPath(tmpdir())) + '/'); } catch { scratch = false; }
  if (!scratch) return EDGE_ORIGIN;
  try {
    const u = new URL(v);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.origin;
  } catch { /* not a URL */ }
  return EDGE_ORIGIN;
}

export interface LeaseGrant { leaseId: string; hostname: string; accountTag: string; tunnelId: string; tunnelSecret: string }
export interface WakeKeyPublic { kid: string; jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string } }

const isCode = (v: unknown): v is EdgeErrorCode => typeof v === 'string' && (EDGE_ERROR_CODES as readonly string[]).includes(v);

export class EdgeClient {
  private readonly origin: string;
  private readonly fetchImpl: typeof fetch;
  private readonly nowS: () => number;
  private readonly version: string;
  private readonly timeoutMs: number;

  constructor(o: EdgeClientOptions = {}) {
    this.origin = (o.origin ?? edgeOrigin()).replace(/\/+$/, '');
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.nowS = o.nowS ?? (() => Math.floor(Date.now() / 1000));
    this.version = o.version ?? dreamcontextVersion();
    this.timeoutMs = o.timeoutMs ?? 15_000;
  }

  /** The standby socket's URL (`wss://` for the real edge). */
  boxUrl(slug: string): string {
    return `${this.origin.replace(/^http/, 'ws')}/v1/box?slug=${encodeURIComponent(slug)}`;
  }

  /** The offer gate (D13): true only when the edge answers its health within `timeoutMs`. */
  async health(timeoutMs = 3000): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.origin}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return false;
      const b = await res.json() as { ok?: unknown; v?: unknown };
      return b.ok === true && b.v === 1;
    } catch { return false; }
  }

  private async signed<T>(id: MacIdentity, method: 'POST' | 'DELETE', path: string, slug: string, body: unknown): Promise<{ status: number; json: T | null }> {
    const raw = JSON.stringify(body ?? {});
    const ts = this.nowS();
    const nonce = randomBytes(18).toString('base64url');
    const bodySha = createHash('sha256').update(raw).digest('hex');
    const sig = id.sign(macSigString(method, path, slug, ts, nonce, bodySha));
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.origin}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          [SIG_HEADERS.slug]: slug, [SIG_HEADERS.ts]: String(ts), [SIG_HEADERS.nonce]: nonce, [SIG_HEADERS.sig]: sig,
          [SIG_HEADERS.version]: this.version,
        },
        body: raw,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new EdgeError('edge_unreachable', 0);
    }
    let json: T | null = null;
    if (res.status !== 204) { try { json = await res.json() as T; } catch { json = null; } }
    if (res.status >= 400) {
      const err = (json as { error?: unknown; retryAfter?: unknown } | null) ?? {};
      throw new EdgeError(isCode(err.error) ? err.error : 'bad_request', res.status, typeof err.retryAfter === 'number' ? err.retryAfter : undefined);
    }
    return { status: res.status, json };
  }

  /** Register this Mac's key (D3, D13). A repeat returns the existing address. */
  async register(id: MacIdentity): Promise<{ slug: string; hostname: string }> {
    const { json } = await this.signed<{ slug?: unknown; hostname?: unknown }>(id, 'POST', '/v1/register', '-', { pub: id.pub, client: { version: this.version } });
    const slug = typeof json?.slug === 'string' ? json.slug : '';
    const hostname = typeof json?.hostname === 'string' ? json.hostname : '';
    if (!SLUG_RE.test(slug) || !hostname.startsWith(`${slug}.`)) throw new EdgeError('bad_request', 502);
    return { slug, hostname };
  }

  /** A fresh lease (D2): the tunnel credentials, returned once. */
  async lease(id: MacIdentity, slug: string): Promise<LeaseGrant> {
    const { json } = await this.signed<Partial<LeaseGrant>>(id, 'POST', '/v1/lease', slug, {});
    const g = json ?? {};
    if (typeof g.leaseId !== 'string' || !LEASE_ID_RE.test(g.leaseId) || g.hostname !== undefined && typeof g.hostname !== 'string'
      || typeof g.tunnelId !== 'string' || !/^[0-9a-f-]{36}$/i.test(g.tunnelId) || typeof g.tunnelSecret !== 'string' || typeof g.accountTag !== 'string') {
      throw new EdgeError('bad_request', 502);
    }
    if (!g.hostname?.startsWith(`${slug}.`)) throw new EdgeError('bad_request', 502);
    return { leaseId: g.leaseId, hostname: g.hostname, accountTag: g.accountTag, tunnelId: g.tunnelId, tunnelSecret: g.tunnelSecret };
  }

  async unlease(id: MacIdentity, slug: string, leaseId: string): Promise<void> {
    await this.signed(id, 'DELETE', '/v1/lease', slug, { leaseId });
  }

  /** The kept devices' wake keys (D7): the whole list, `v` growing with every change. */
  async publishDevices(id: MacIdentity, slug: string, v: number, keys: WakeKeyPublic[]): Promise<void> {
    await this.signed(id, 'POST', '/v1/devices', slug, { v, keys });
  }

  async release(id: MacIdentity, slug: string): Promise<void> {
    await this.signed(id, 'POST', '/v1/release', slug, {});
  }
}
