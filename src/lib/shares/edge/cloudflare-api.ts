/**
 * The Cloudflare REST calls the edge copy needs (plan tahta-uyku-kopya D1, D9, D11): accounts,
 * the workers.dev subdomain, the Worker script with its static assets, and the KV namespace's
 * values. Data flows one way: the Mac writes, the Worker only reads.
 *
 * The token goes into the Authorization header and nowhere else: no error message, no log line
 * and no thrown value carries it or a response body (a body could echo a request). The API base is
 * Cloudflare's; tests and the verify script point it at a fake on loopback with
 * DREAMCONTEXT_CF_API_BASE, and only a loopback http base is ever taken from there.
 */
import { createHash } from 'node:crypto';
import type { EdgeError, KeyMeta } from './contract.js';

export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const CALL_TIMEOUT_MS = 20_000;
const BULK_DELETE_MAX = 10_000;

/** The API base: Cloudflare's, or a loopback fake from the env (tests, verify). */
export function cfApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.DREAMCONTEXT_CF_API_BASE;
  if (v && /^http:\/\/127\.0\.0\.1:\d{2,5}(\/[A-Za-z0-9/_-]*)?$/.test(v)) return v.replace(/\/$/, '');
  return CF_API_BASE;
}

export class CfError extends Error {
  constructor(readonly code: EdgeError | 'cf_error' | 'not_found', readonly status: number, readonly cfCodes: number[] = []) {
    super(`cloudflare: ${code} (HTTP ${status}${cfCodes.length ? `, codes ${cfCodes.join(',')}` : ''})`);
    this.name = 'CfError';
  }
}

export interface CfAccount { id: string; name: string }
export interface KvKey { name: string; expiration?: number; metadata?: KeyMeta }
export interface AssetFile { path: string; bytes: Uint8Array; type: string }
export interface ScriptUpload { moduleName: string; module: string; metadata: Record<string, unknown> }

type Fetch = typeof fetch;

/** Codes that mean the token lacks a permission or is not valid. */
const AUTH_CODES = new Set([9106, 9109, 10000, 10001, 6003, 6111]);
const NOT_FOUND_CODES = new Set([10007, 10013, 10009, 10090]);

export class CfApi {
  private readonly base: string;
  private readonly fetchImpl: Fetch;
  constructor(private readonly token: string, opts: { base?: string; fetchImpl?: Fetch } = {}) {
    this.base = opts.base ?? cfApiBase();
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: BodyInit | Record<string, unknown> | unknown[], opts: { bearer?: string; raw?: boolean } = {}): Promise<{ result: T; info?: Record<string, unknown> }> {
    const headers: Record<string, string> = { Authorization: `Bearer ${opts.bearer ?? this.token}` };
    let payload: BodyInit | undefined;
    if (body instanceof FormData || typeof body === 'string' || body instanceof Uint8Array) payload = body as BodyInit;
    else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, { method, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    } catch {
      throw new CfError('cloudflare_unreachable', 0);
    }
    const text = await res.text().catch(() => '');
    let json: { success?: boolean; result?: unknown; errors?: Array<{ code?: number }>; result_info?: Record<string, unknown> } | null = null;
    try { json = JSON.parse(text); } catch { json = null; }
    const codes = (json?.errors ?? []).map((e) => Number(e?.code)).filter((n) => Number.isFinite(n));
    if (res.ok && (json?.success !== false)) return { result: (json?.result ?? null) as T, info: json?.result_info };
    if (codes.includes(1027) || /error code: 1027/.test(text)) throw new CfError('edge_exhausted', res.status, codes);
    if (res.status === 401 || res.status === 403) throw new CfError('token_scope', res.status, codes);
    // A 5xx is Cloudflare's own trouble whatever code its body carries (an outage can answer with a
    // "not found" code): never read it as a wrong key or a missing namespace.
    if (res.status >= 500 || res.status === 0) throw new CfError('cloudflare_unreachable', res.status, codes);
    if (codes.some((c) => AUTH_CODES.has(c))) throw new CfError('token_scope', res.status, codes);
    if (res.status === 404 || codes.some((c) => NOT_FOUND_CODES.has(c))) throw new CfError('not_found', res.status, codes);
    throw new CfError('cf_error', res.status, codes);
  }

  // ─── accounts and the subdomain ───────────────────────────────────────────

  async accounts(): Promise<CfAccount[]> {
    const { result } = await this.call<Array<{ id?: unknown; name?: unknown }>>('GET', '/accounts?per_page=50');
    return (Array.isArray(result) ? result : [])
      .filter((a) => typeof a?.id === 'string' && typeof a?.name === 'string')
      .map((a) => ({ id: a.id as string, name: a.name as string }));
  }

  /** The account's workers.dev subdomain, or null when it has none yet. */
  async subdomain(account: string): Promise<string | null> {
    try {
      const { result } = await this.call<{ subdomain?: unknown }>('GET', `/accounts/${enc(account)}/workers/subdomain`);
      return typeof result?.subdomain === 'string' && result.subdomain ? result.subdomain : null;
    } catch (e) {
      if (e instanceof CfError && e.code === 'not_found') return null;
      throw e;
    }
  }

  async createSubdomain(account: string, subdomain: string): Promise<string> {
    const { result } = await this.call<{ subdomain?: unknown }>('PUT', `/accounts/${enc(account)}/workers/subdomain`, { subdomain });
    return typeof result?.subdomain === 'string' ? result.subdomain : subdomain;
  }

  // ─── the Worker ───────────────────────────────────────────────────────────

  /** The script's tags, or null when no script of that name exists. */
  async scriptTags(account: string, script: string): Promise<string[] | null> {
    try {
      const { result } = await this.call<{ tags?: unknown }>('GET', `/accounts/${enc(account)}/workers/scripts/${enc(script)}/settings`);
      return Array.isArray(result?.tags) ? result.tags.filter((t): t is string => typeof t === 'string') : [];
    } catch (e) {
      if (e instanceof CfError && e.code === 'not_found') return null;
      throw e;
    }
  }

  /** Uploads the static assets; returns the completion token the script upload names. */
  async uploadAssets(account: string, script: string, files: AssetFile[]): Promise<string> {
    const byHash = new Map<string, AssetFile>();
    const manifest: Record<string, { hash: string; size: number }> = {};
    for (const f of files) {
      const hash = assetHash(f);
      manifest[f.path] = { hash, size: f.bytes.byteLength };
      byHash.set(hash, f);
    }
    const { result } = await this.call<{ jwt?: unknown; buckets?: unknown }>('POST', `/accounts/${enc(account)}/workers/scripts/${enc(script)}/assets-upload-session`, { manifest });
    let jwt = typeof result?.jwt === 'string' ? result.jwt : '';
    if (!jwt) throw new CfError('cf_error', 200);
    const buckets = Array.isArray(result?.buckets) ? result.buckets as unknown[][] : [];
    let completion = jwt;
    for (const bucket of buckets) {
      const form = new FormData();
      for (const h of bucket) {
        const f = typeof h === 'string' ? byHash.get(h) : undefined;
        if (!f) continue;
        form.append(h as string, new Blob([Buffer.from(f.bytes).toString('base64')], { type: f.type }), h as string);
      }
      const up = await this.call<{ jwt?: unknown }>('POST', `/accounts/${enc(account)}/workers/assets/upload?base64=true`, form, { bearer: jwt });
      if (typeof up.result?.jwt === 'string' && up.result.jwt) completion = up.result.jwt;
    }
    jwt = completion;
    return jwt;
  }

  async putScript(account: string, script: string, upload: ScriptUpload): Promise<void> {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(upload.metadata)], { type: 'application/json' }));
    form.append(upload.moduleName, new Blob([upload.module], { type: 'application/javascript+module' }), upload.moduleName);
    await this.call('PUT', `/accounts/${enc(account)}/workers/scripts/${enc(script)}`, form);
  }

  async enableWorkersDev(account: string, script: string): Promise<void> {
    await this.call('POST', `/accounts/${enc(account)}/workers/scripts/${enc(script)}/subdomain`, { enabled: true, previews_enabled: false });
  }

  // ─── KV ───────────────────────────────────────────────────────────────────

  async namespaces(account: string): Promise<Array<{ id: string; title: string }>> {
    const { result } = await this.call<Array<{ id?: unknown; title?: unknown }>>('GET', `/accounts/${enc(account)}/storage/kv/namespaces?per_page=100`);
    return (Array.isArray(result) ? result : [])
      .filter((n) => typeof n?.id === 'string' && typeof n?.title === 'string')
      .map((n) => ({ id: n.id as string, title: n.title as string }));
  }

  async createNamespace(account: string, title: string): Promise<string> {
    const { result } = await this.call<{ id?: unknown }>('POST', `/accounts/${enc(account)}/storage/kv/namespaces`, { title });
    if (typeof result?.id !== 'string') throw new CfError('cf_error', 200);
    return result.id;
  }

  async kvPut(account: string, ns: string, key: string, value: string | Uint8Array, opts: { ttlS: number; metadata: KeyMeta }): Promise<void> {
    const form = new FormData();
    form.append('value', new Blob([typeof value === 'string' ? value : Buffer.from(value)]));
    form.append('metadata', JSON.stringify(opts.metadata));
    await this.call('PUT', `/accounts/${enc(account)}/storage/kv/namespaces/${enc(ns)}/values/${enc(key)}?expiration_ttl=${Math.max(60, Math.floor(opts.ttlS))}`, form);
  }

  async kvDelete(account: string, ns: string, key: string): Promise<void> {
    try {
      await this.call('DELETE', `/accounts/${enc(account)}/storage/kv/namespaces/${enc(ns)}/values/${enc(key)}`);
    } catch (e) {
      if (e instanceof CfError && e.code === 'not_found') return;
      throw e;
    }
  }

  /** One bulk delete per 10,000 keys (each key counts as one delete of the day's 1,000). */
  async kvBulkDelete(account: string, ns: string, keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += BULK_DELETE_MAX) {
      const part = keys.slice(i, i + BULK_DELETE_MAX);
      if (part.length) await this.call('POST', `/accounts/${enc(account)}/storage/kv/namespaces/${enc(ns)}/bulk/delete`, part);
    }
  }

  /** Every key under a prefix, with its metadata (each page is one list of the day's 1,000). */
  async kvList(account: string, ns: string, prefix: string): Promise<KvKey[]> {
    const out: KvKey[] = [];
    let cursor = '';
    for (let page = 0; page < 100; page++) {
      const q = `?limit=1000&prefix=${encodeURIComponent(prefix)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const { result, info } = await this.call<Array<{ name?: unknown; expiration?: unknown; metadata?: unknown }>>('GET', `/accounts/${enc(account)}/storage/kv/namespaces/${enc(ns)}/keys${q}`);
      for (const k of Array.isArray(result) ? result : []) {
        if (typeof k?.name !== 'string') continue;
        out.push({ name: k.name, ...(typeof k.expiration === 'number' ? { expiration: k.expiration } : {}), ...(isMeta(k.metadata) ? { metadata: k.metadata } : {}) });
      }
      cursor = typeof info?.cursor === 'string' ? info.cursor : '';
      if (!cursor) break;
    }
    return out;
  }
}

const enc = (s: string): string => encodeURIComponent(s);

function isMeta(v: unknown): v is KeyMeta {
  const m = v as Record<string, unknown> | null;
  return !!m && typeof m === 'object' && typeof m.inst === 'string' && typeof m.pid === 'number' && typeof m.boot === 'string';
}

/** An asset's id in the upload manifest: 32 hex of SHA-256 over its base64 text and extension. */
export function assetHash(f: AssetFile): string {
  const ext = f.path.includes('.') ? f.path.slice(f.path.lastIndexOf('.') + 1) : '';
  return createHash('sha256').update(Buffer.from(f.bytes).toString('base64') + ext).digest('hex').slice(0, 32);
}
