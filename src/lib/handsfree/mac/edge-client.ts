/**
 * The Mac's client of dc-edge (C1): health (the registration offer gate), register, lease,
 * Return's unlease, the published wake keys, release. Every call but health is signed with the
 * Mac identity (C1-SIG: fresh `ts`, single-use nonce). Nothing here logs a body, a key or a
 * tunnel secret (G7).
 */
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { isScratchHome } from '../../scratch-home.js';
import { dreamcontextVersion } from '../../manifest.js';
import {
  APP_KEY_RE, APP_KEYS_MAX, appHostLabel, EDGE_ERROR_CODES, EDGE_ORIGIN, HOST_POOLS, EDGE_ZONE, LEASE_ID_RE, LIMITS, SIG_HEADERS, SLUG_RE, macSigString, type EdgeErrorCode, type HostPool,
} from './edge-contract.js';
import type { MacIdentity } from './identity.js';

export class EdgeError extends Error {
  /** `pool`: which record pool an `edge_full` answer names (C1, D11); absent otherwise. */
  constructor(readonly code: EdgeErrorCode | 'edge_unreachable', readonly status: number, readonly retryAfter?: number, readonly pool?: HostPool) {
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
 * in a temp folder ({@link isScratchHome}), like the power seam; never on the owner's real machine state.
 */
export function edgeOrigin(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const v = env.DREAMCONTEXT_EDGE_URL;
  if (!v) return EDGE_ORIGIN;
  if (!isScratchHome(home)) return EDGE_ORIGIN;
  try {
    const u = new URL(v);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.origin;
  } catch { /* not a URL */ }
  return EDGE_ORIGIN;
}

/**
 * A lease grant. `hostname` is always the base `<slug>` hostname, even for a `base: false` lease
 * (C1); `hosts` is every hostname the edge made live for it, present when the edge sent it.
 */
export interface LeaseGrant extends Routing { leaseId: string; hostname: string; accountTag: string; tunnelId: string; tunnelSecret: string; hosts?: string[] }

/**
 * Zero-record routing on a grant or hosts answer (plan app-adres-sicaklik C3): `routed` = asked App
 * keys the edge routes with no record, `allowance` = live App addresses for this Mac. Each is
 * present only when the edge sent it well-formed: `routed` unique asked keys, `allowance` an
 * integer in 0..APP_KEYS_MAX. Anything else is dropped (the keeper then stays on records, cap 10).
 */
export interface Routing { routed?: string[]; allowance?: number }

export function parseRouting(raw: { routed?: unknown; allowance?: unknown } | null | undefined, asked: readonly string[]): Routing {
  const out: Routing = {};
  const r = raw?.routed;
  if (Array.isArray(r) && new Set(r).size === r.length && r.every((k) => typeof k === 'string' && asked.includes(k))) out.routed = [...r] as string[];
  const a = raw?.allowance;
  if (typeof a === 'number' && Number.isInteger(a) && a >= 0 && a <= APP_KEYS_MAX) out.allowance = a;
  return out;
}

/** What a lease asks the edge to make live (C1): the base `<slug>` record and the App hosts. */
export interface LeaseHostsWant { base: boolean; apps: readonly string[] }

/** `<slug>-<key>.dreamcontext.app`: an App's own origin (D1). */
export function appHostname(slug: string, key: string): string { return `${appHostLabel(slug, key)}.${EDGE_ZONE}`; }

/** The hostnames `want` stands for, in the edge's order (base first, then the App keys as given). */
export function hostsOf(slug: string, want: LeaseHostsWant): string[] {
  return [...(want.base ? [`${slug}.${EDGE_ZONE}`] : []), ...want.apps.map((k) => appHostname(slug, k))];
}

/** A `{base, apps}` body is well formed: unique App keys of {@link APP_KEY_RE}, at most the per-Mac cap. */
export function assertHostsWant(want: LeaseHostsWant): void {
  if (typeof want.base !== 'boolean' || !Array.isArray(want.apps)) throw new TypeError('lease hosts: {base, apps} expected');
  if (want.apps.length > APP_KEYS_MAX) throw new RangeError(`lease hosts: at most ${APP_KEYS_MAX} App keys`);
  if (new Set(want.apps).size !== want.apps.length || !want.apps.every((k) => typeof k === 'string' && APP_KEY_RE.test(k))) throw new TypeError('lease hosts: bad App key');
}

/** The edge's `hosts` answer, checked: every name this slug's, none repeated. Null when malformed. */
function parseHosts(v: unknown, slug: string): string[] | null {
  if (!Array.isArray(v) || v.length > LIMITS.appHostsPerSlug + 1) return null;
  const base = `${slug}.${EDGE_ZONE}`;
  const out: string[] = [];
  for (const h of v) {
    if (typeof h !== 'string') return null;
    const key = h.startsWith(`${slug}-`) && h.endsWith(`.${EDGE_ZONE}`) ? h.slice(slug.length + 1, -(EDGE_ZONE.length + 1)) : null;
    if (h !== base && !(key && APP_KEY_RE.test(key))) return null;
    out.push(h);
  }
  return new Set(out).size === out.length ? out : null;
}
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

  /** True only when the edge's health says it routes App hosts with no record (`routes: true`):
   *  the capability gate before asking for more than `appHostsPerSlug` keys. */
  async routesAppHosts(timeoutMs = 3000): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.origin}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return false;
      const b = await res.json() as { ok?: unknown; routes?: unknown };
      return b.ok === true && b.routes === true;
    } catch { return false; }
  }

  /** True only when the edge's health says it serves App hosts (`hosts: true`, the build with
   *  `PUT /v1/lease/hosts`); an older edge, a failure or a timeout is false. */
  async servesAppHosts(timeoutMs = 3000): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.origin}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return false;
      const b = await res.json() as { ok?: unknown; hosts?: unknown };
      return b.ok === true && b.hosts === true;
    } catch { return false; }
  }

  private async signed<T>(id: MacIdentity, method: 'POST' | 'PUT' | 'DELETE', path: string, slug: string, body: unknown, timeoutMs = this.timeoutMs): Promise<{ status: number; json: T | null }> {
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
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new EdgeError('edge_unreachable', 0);
    }
    let json: T | null = null;
    if (res.status !== 204) { try { json = await res.json() as T; } catch { json = null; } }
    if (res.status >= 400) {
      const err = (json as { error?: unknown; retryAfter?: unknown; pool?: unknown } | null) ?? {};
      const pool = (HOST_POOLS as readonly unknown[]).includes(err.pool) ? err.pool as HostPool : undefined;
      throw new EdgeError(isCode(err.error) ? err.error : 'bad_request', res.status, typeof err.retryAfter === 'number' ? err.retryAfter : undefined, pool);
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

  /**
   * A fresh lease (D2): the tunnel credentials, returned once. `want` (C1) names the records it
   * makes live; omitted = the edge's default (the base record only).
   */
  async lease(id: MacIdentity, slug: string, want?: LeaseHostsWant): Promise<LeaseGrant> {
    if (want) assertHostsWant(want);
    const { json } = await this.signed<Partial<LeaseGrant>>(id, 'POST', '/v1/lease', slug, want ? { base: want.base, apps: [...want.apps] } : {});
    const g = json ?? {};
    if (typeof g.leaseId !== 'string' || !LEASE_ID_RE.test(g.leaseId) || g.hostname !== undefined && typeof g.hostname !== 'string'
      || typeof g.tunnelId !== 'string' || !/^[0-9a-f-]{36}$/i.test(g.tunnelId) || typeof g.tunnelSecret !== 'string' || typeof g.accountTag !== 'string') {
      throw new EdgeError('bad_request', 502);
    }
    if (!g.hostname?.startsWith(`${slug}.`)) throw new EdgeError('bad_request', 502);
    const hosts = g.hosts === undefined ? undefined : parseHosts(g.hosts, slug);
    if (hosts === null) throw new EdgeError('bad_request', 502);
    return { leaseId: g.leaseId, hostname: g.hostname, accountTag: g.accountTag, tunnelId: g.tunnelId, tunnelSecret: g.tunnelSecret, ...(hosts ? { hosts } : {}), ...parseRouting(g as { routed?: unknown; allowance?: unknown }, want?.apps ?? []) };
  }

  /**
   * Reconcile a live lease's records to exactly `want` (C1 `PUT /v1/lease/hosts`, idempotent):
   * the hostnames now live. Refusals throw the {@link EdgeError} (`not_found`, `edge_full` with its
   * `pool`, `rate_limited`, `bad_request`).
   */
  async putHosts(id: MacIdentity, slug: string, leaseId: string, want: LeaseHostsWant, o: { timeoutMs?: number } = {}): Promise<{ hosts: string[] } & Routing> {
    assertHostsWant(want);
    if (!LEASE_ID_RE.test(leaseId)) throw new TypeError('lease hosts: bad lease id');
    const { json } = await this.signed<{ hosts?: unknown; routed?: unknown; allowance?: unknown }>(id, 'PUT', '/v1/lease/hosts', slug, { leaseId, base: want.base, apps: [...want.apps] }, o.timeoutMs);
    const hosts = parseHosts(json?.hosts, slug);
    if (!hosts) throw new EdgeError('bad_request', 502);
    return { hosts, ...parseRouting(json, want.apps) };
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
