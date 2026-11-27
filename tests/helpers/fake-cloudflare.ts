/**
 * Cloudflare in miniature for the edge copy's tests (plan tahta-uyku-kopya W1): the REST routes
 * deploy.ts and publish.ts call, as a `fetch`, over in-memory state; and the Worker's KV and
 * ASSETS bindings over the SAME state, so a test can deploy, publish and then ask the Worker.
 */
import type { KeyMeta } from '../../src/lib/shares/edge/contract.js';

export interface FakeKvEntry { value: Uint8Array; metadata?: KeyMeta; expiration?: number }
export interface FakeScript { tags: string[]; metadata: Record<string, unknown>; module: string; secrets: Record<string, string> }

export interface FakeCloudflareOpts {
  token?: string;
  accounts?: Array<{ id: string; name: string }>;
  subdomain?: string | null;
  /** Route groups the token lacks: each answers 403 with code 10000. */
  missing?: Array<'accounts' | 'workers' | 'kv' | 'subdomain'>;
  scripts?: Record<string, Partial<FakeScript>>;
  namespaces?: Array<{ id: string; title: string }>;
  /** Every call answers this (an outage, or 1027). */
  down?: 'network' | 503 | 1027;
}

export function fakeCloudflare(opts: FakeCloudflareOpts = {}) {
  const token = opts.token ?? 'cf_test_token_0123456789abcdefABCDEF';
  const state = {
    accounts: opts.accounts ?? [{ id: 'acc1', name: 'Mehmet test' }],
    subdomain: opts.subdomain === undefined ? 'mehmet' : opts.subdomain,
    scripts: new Map<string, FakeScript>(Object.entries(opts.scripts ?? {}).map(([k, v]) => [k, { tags: [], metadata: {}, module: '', secrets: {}, ...v }])),
    namespaces: [...(opts.namespaces ?? [])],
    kv: new Map<string, Map<string, FakeKvEntry>>(),
    assets: new Map<string, { bytes: Uint8Array; type: string }>(),
    manifest: new Map<string, string>(),
    workersDev: new Set<string>(),
    calls: [] as Array<{ method: string; path: string; auth: string | null }>,
    missing: new Set(opts.missing ?? []),
    down: opts.down as FakeCloudflareOpts['down'],
    writes: 0,
    deletes: 0,
  };
  const ns = (id: string): Map<string, FakeKvEntry> => {
    let m = state.kv.get(id);
    if (!m) { m = new Map(); state.kv.set(id, m); }
    return m;
  };
  const ok = (result: unknown, info?: unknown): Response => new Response(JSON.stringify({ success: true, errors: [], result, ...(info ? { result_info: info } : {}) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const err = (status: number, code: number): Response => new Response(JSON.stringify({ success: false, errors: [{ code, message: 'fake error' }], result: null }), { status, headers: { 'Content-Type': 'application/json' } });
  const uploadJwt = 'upload-session-jwt';
  const doneJwt = 'assets-complete-jwt';

  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const auth = new Headers(init.headers).get('authorization');
    const path = url.pathname.replace(/^\/client\/v4/, '');
    state.calls.push({ method, path, auth });
    if (state.down === 'network') throw new TypeError('fetch failed');
    if (state.down === 503) return err(503, 10013);
    if (state.down === 1027) return new Response('error code: 1027', { status: 429 });
    const isUpload = /\/workers\/assets\/upload$/.test(path);
    if (auth !== `Bearer ${isUpload ? uploadJwt : token}`) return err(401, 10000);
    const group = path === '/accounts' ? 'accounts' : /\/workers\/subdomain$/.test(path) ? 'subdomain' : /\/storage\/kv\//.test(path) ? 'kv' : 'workers';
    if (state.missing.has(group as never)) return err(403, 10000);

    if (path === '/accounts' && method === 'GET') return ok(state.accounts);
    let m = /^\/accounts\/([^/]+)\/(.*)$/.exec(path);
    if (!m) return err(404, 7003);
    const [, account, rest] = m;
    if (!state.accounts.some((a) => a.id === account)) return err(403, 10000);

    if (rest === 'workers/subdomain') {
      if (method === 'GET') return state.subdomain ? ok({ subdomain: state.subdomain }) : err(404, 10007);
      if (method === 'PUT') { state.subdomain = (JSON.parse(String(init.body)) as { subdomain: string }).subdomain; return ok({ subdomain: state.subdomain }); }
    }
    if (rest === 'storage/kv/namespaces') {
      if (method === 'GET') return ok(state.namespaces);
      if (method === 'POST') {
        const id = `ns${state.namespaces.length + 1}`;
        state.namespaces.push({ id, title: (JSON.parse(String(init.body)) as { title: string }).title });
        return ok({ id });
      }
    }
    if ((m = /^workers\/scripts\/([^/]+)\/settings$/.exec(rest)) && method === 'GET') {
      const s = state.scripts.get(decodeURIComponent(m[1]));
      return s ? ok({ tags: s.tags }) : err(404, 10007);
    }
    if ((m = /^workers\/scripts\/([^/]+)\/assets-upload-session$/.exec(rest)) && method === 'POST') {
      const body = JSON.parse(String(init.body)) as { manifest: Record<string, { hash: string; size: number }> };
      const need: string[] = [];
      for (const [p, { hash }] of Object.entries(body.manifest)) { state.manifest.set(p, hash); if (![...state.assets.keys()].includes(hash)) need.push(hash); }
      return ok({ jwt: need.length ? uploadJwt : doneJwt, buckets: need.length ? [need] : [] });
    }
    if (rest === 'workers/assets/upload' && method === 'POST') {
      const form = init.body as FormData;
      for (const [hash, v] of form.entries()) {
        const blob = v as Blob;
        state.assets.set(hash, { bytes: new Uint8Array(Buffer.from(await blob.text(), 'base64')), type: blob.type });
      }
      return ok({ jwt: doneJwt });
    }
    if ((m = /^workers\/scripts\/([^/]+)$/.exec(rest)) && method === 'PUT') {
      const name = decodeURIComponent(m[1]);
      const form = init.body as FormData;
      const metadata = JSON.parse(await (form.get('metadata') as Blob).text()) as Record<string, unknown> & { bindings?: Array<Record<string, string>>; tags?: string[]; keep_bindings?: string[]; assets?: { jwt?: string } };
      if (metadata.assets?.jwt !== doneJwt) return err(400, 10021);
      const main = String(metadata.main_module);
      const module = await (form.get(main) as Blob).text();
      const prev = state.scripts.get(name);
      const secrets: Record<string, string> = metadata.keep_bindings?.includes('secret_text') && prev ? { ...prev.secrets } : {};
      for (const b of metadata.bindings ?? []) if (b.type === 'secret_text') secrets[b.name] = b.text;
      state.scripts.set(name, { tags: metadata.tags ?? [], metadata, module, secrets });
      return ok({ id: name });
    }
    if ((m = /^workers\/scripts\/([^/]+)\/subdomain$/.exec(rest)) && method === 'POST') { state.workersDev.add(decodeURIComponent(m[1])); return ok({ enabled: true }); }

    if ((m = /^storage\/kv\/namespaces\/([^/]+)\/(.*)$/.exec(rest))) {
      const id = m[1];
      if (!state.namespaces.some((n) => n.id === id)) return err(404, 10013);
      const kv = ns(id);
      const sub = m[2];
      let v: RegExpExecArray | null;
      if ((v = /^values\/(.+)$/.exec(sub))) {
        const key = decodeURIComponent(v[1]);
        if (method === 'PUT') {
          const form = init.body as FormData;
          const value = new Uint8Array(await (form.get('value') as Blob).arrayBuffer());
          const meta = form.get('metadata');
          const ttl = Number(url.searchParams.get('expiration_ttl') ?? '0');
          kv.set(key, { value, ...(typeof meta === 'string' ? { metadata: JSON.parse(meta) as KeyMeta } : {}), ...(ttl ? { expiration: Math.floor(Date.now() / 1000) + ttl } : {}) });
          state.writes += 1;
          return ok(null);
        }
        if (method === 'DELETE') { kv.delete(key); state.deletes += 1; return ok(null); }
      }
      if (sub === 'bulk/delete' && method === 'POST') {
        for (const k of JSON.parse(String(init.body)) as string[]) { kv.delete(k); state.deletes += 1; }
        return ok({ successful_key_count: 1 });
      }
      if (sub === 'keys' && method === 'GET') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const keys = [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, e]) => ({ name, ...(e.metadata ? { metadata: e.metadata } : {}), ...(e.expiration ? { expiration: e.expiration } : {}) }));
        return ok(keys, { cursor: '' });
      }
    }
    return err(404, 7003);
  };

  /** The Worker's bindings over this state. */
  const workerEnv = (nsId?: string, extra: Record<string, unknown> = {}) => {
    const id = nsId ?? state.namespaces[0]?.id ?? 'ns1';
    const kv = ns(id);
    const script = state.scripts.get('dreamcontext-share');
    return {
      KV: {
        async get(key: string, o: { type: 'json' | 'stream' }): Promise<unknown> {
          const e = kv.get(key);
          if (!e) return null;
          if (o.type === 'json') return JSON.parse(Buffer.from(e.value).toString('utf8'));
          return new Blob([Buffer.from(e.value)]).stream();
        },
      },
      ASSETS: {
        async fetch(req: Request): Promise<Response> {
          const p = new URL(req.url).pathname;
          const hash = state.manifest.get(p);
          const a = hash ? state.assets.get(hash) : undefined;
          return a ? new Response(Buffer.from(a.bytes), { status: 200, headers: { 'Content-Type': a.type } }) : new Response('not found', { status: 404 });
        },
      },
      K: script?.secrets.K,
      VERSION: (script?.metadata.bindings as Array<Record<string, string>> | undefined)?.find((b) => b.name === 'VERSION')?.text,
      ...extra,
    };
  };

  return { token, state, fetch: fetchImpl as typeof fetch, workerEnv, kvOf: ns };
}
