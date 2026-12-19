/**
 * A fake Cloudflare API (tunnels, DNS records with the batch call, the cache-rules entrypoint),
 * run in Node as Miniflare's outbound service, so every `fetch` the Worker makes to
 * `https://fake-cf.test` lands here. Tests read and steer it through `/__state`, `/__reset`,
 * `/__fail`, `/__connect`, `/__seed` and `/__drop` (delete a record behind the edge's back).
 *
 * `callCount` counts every API call (control paths excluded): the subrequest budget tests (C1)
 * assert on it. The batch call is one transaction, like Cloudflare's: a delete of an unknown id
 * or a post onto a taken name fails the whole batch and changes nothing.
 *
 * Also exported as a plain handler for the setup-script tests and the local verify edge.
 */
export const FAKE_CF_HOST = 'fake-cf.test';

interface Tunnel { id: string; name: string; secret: string; config_src: string; connections: Array<{ id: string }>; deleted: boolean; created_at: string }
interface Rec { id: string; type: string; name: string; content: string; proxied: boolean; comment: string; created_on?: string }
interface CacheRule { ref?: string; description?: string; expression: string; action: string; action_parameters?: unknown }

export interface FakeCfState {
  tunnels: Tunnel[];
  records: Rec[];
  cacheRules: CacheRule[] | null;
  calls: Array<{ method: string; path: string; body?: unknown }>;
  callCount: number;
  failures: Array<{ op: string; status: number }>;
}

let state: FakeCfState = fresh();
let seq = 0;

function fresh(): FakeCfState { return { tunnels: [], records: [], cacheRules: null, calls: [], callCount: 0, failures: [] }; }

const startsWith = (v: string, p: string | null): boolean => p === null || v.startsWith(p);

const uuid = (): string => {
  seq++;
  const hex = seq.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
};

function ok(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, errors: [], result }), { status, headers: { 'Content-Type': 'application/json' } });
}
function err(status: number): Response {
  return new Response(JSON.stringify({ success: false, errors: [{ code: status, message: 'fake failure' }], result: null }), { status, headers: { 'Content-Type': 'application/json' } });
}

function takeFailure(op: string): number | null {
  const i = state.failures.findIndex((f) => f.op === op);
  if (i < 0) return null;
  const [f] = state.failures.splice(i, 1);
  return f.status;
}

export async function fakeCf(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // A user-content host the Worker passed on (route.ts): the origin, echoing what reached it.
  if (url.hostname.endsWith('.dreamcontext.app')) {
    return new Response(JSON.stringify({ origin: url.hostname, path: url.pathname, cookie: req.headers.get('cookie'), authorization: req.headers.get('authorization') }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-fake-origin': '1' } });
  }
  if (url.hostname !== FAKE_CF_HOST) return new Response('fake-cf: unexpected outbound host', { status: 599 });
  const p = url.pathname;
  const m = req.method;
  const text = m === 'GET' || m === 'HEAD' ? '' : await req.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }

  // ─── Control ───
  if (p === '/__reset') { state = fresh(); return ok(true); }
  if (p === '/__state') return new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } });
  if (p === '/__fail') { state.failures.push({ op: String(body.op), status: Number(body.status) }); return ok(true); }
  if (p === '/__connect') {
    const t = state.tunnels.find((x) => x.id === body.id || x.name === body.name);
    if (t) t.connections = Array.from({ length: Number(body.n ?? 1) }, (_, i) => ({ id: `c${i}` }));
    return ok(!!t);
  }
  if (p === '/__seed') {
    if (body.kind === 'tunnel') state.tunnels.push({ id: uuid(), name: String(body.name), secret: 'seeded', config_src: 'local', connections: [], deleted: false, created_at: typeof body.created_at === 'string' ? body.created_at : new Date().toISOString() });
    if (body.kind === 'record') state.records.push({ id: uuid(), type: 'CNAME', name: String(body.name), content: String(body.content ?? 'x'), proxied: true, comment: typeof body.comment === 'string' ? body.comment : 'seeded', ...(typeof body.created_on === 'string' ? { created_on: body.created_on } : {}) });
    return ok(true);
  }
  if (p === '/__drop') {
    state.records = state.records.filter((r) => r.name !== body.name);
    return ok(true);
  }

  state.calls.push({ method: m, path: p, ...(text ? { body } : {}) });
  state.callCount++;
  if (req.headers.get('Authorization') !== 'Bearer test-token') return err(403);

  let mm: RegExpExecArray | null;
  if (m === 'POST' && /^\/client\/v4\/accounts\/[^/]+\/cfd_tunnel$/.test(p)) {
    const f = takeFailure('tunnel_create'); if (f) return err(f);
    const t: Tunnel = { id: uuid(), name: String(body.name), secret: String(body.tunnel_secret), config_src: String(body.config_src), connections: [], deleted: false, created_at: new Date().toISOString() };
    state.tunnels.push(t);
    return ok({ id: t.id, name: t.name });
  }
  if (m === 'GET' && /^\/client\/v4\/accounts\/[^/]+\/cfd_tunnel$/.test(p)) {
    const f = takeFailure('tunnel_list'); if (f) return err(f);
    const page = Number(url.searchParams.get('page') ?? '1');
    const live = state.tunnels.filter((t) => !t.deleted).slice((page - 1) * 100, page * 100);
    return ok(live.map((t) => ({ id: t.id, name: t.name, status: t.connections.length ? 'healthy' : 'inactive', connections: t.connections, created_at: t.created_at })));
  }
  if (m === 'DELETE' && (mm = /^\/client\/v4\/accounts\/[^/]+\/cfd_tunnel\/([^/]+)\/connections$/.exec(p))) {
    const t = state.tunnels.find((x) => x.id === mm![1] && !x.deleted);
    if (!t) return err(404);
    t.connections = [];
    return ok(null);
  }
  if (m === 'DELETE' && (mm = /^\/client\/v4\/accounts\/[^/]+\/cfd_tunnel\/([^/]+)$/.exec(p))) {
    const f = takeFailure('tunnel_delete'); if (f) return err(f);
    const t = state.tunnels.find((x) => x.id === mm![1] && !x.deleted);
    if (!t) return err(404);
    if (t.connections.length) return err(400);
    t.deleted = true;
    return ok({ id: t.id });
  }
  if (m === 'GET' && /^\/client\/v4\/zones\/[^/]+\/dns_records$/.test(p)) {
    const f = takeFailure('dns_list'); if (f) return err(f);
    const q = url.searchParams;
    const name = q.get('name');
    return ok(state.records.filter((r) => (!name || r.name === name)
      && startsWith(r.name, q.get('name.startswith')) && startsWith(r.comment, q.get('comment.startswith'))));
  }
  if (m === 'POST' && /^\/client\/v4\/zones\/[^/]+\/dns_records\/batch$/.test(p)) {
    const deletes = Array.isArray(body.deletes) ? body.deletes as Array<{ id?: unknown }> : [];
    const posts = Array.isArray(body.posts) ? body.posts as Array<Record<string, unknown>> : [];
    const f = takeFailure('dns_batch') ?? (posts.length ? takeFailure('dns_create') : null) ?? (deletes.length ? takeFailure('dns_delete') : null);
    if (f) return err(f);
    // One transaction: deletes, then posts; any bad item fails all of it.
    const left = [...state.records];
    const gone: Rec[] = [];
    for (const d of deletes) {
      const i = left.findIndex((r) => r.id === d.id);
      if (i < 0) return err(404);
      gone.push(...left.splice(i, 1));
    }
    const made: Rec[] = [];
    for (const b of posts) {
      if (left.some((r) => r.name === b.name)) return err(400);
      const r: Rec = { id: uuid(), type: String(b.type), name: String(b.name), content: String(b.content), proxied: b.proxied === true, comment: String(b.comment ?? '') };
      left.push(r);
      made.push(r);
    }
    state.records = left;
    return ok({ deletes: gone, patches: [], puts: [], posts: made });
  }
  if (/^\/client\/v4\/zones\/[^/]+\/rulesets\/phases\/http_request_cache_settings\/entrypoint$/.test(p)) {
    if (m === 'GET') return state.cacheRules === null ? err(404) : ok({ id: 'cache-entry', phase: 'http_request_cache_settings', rules: state.cacheRules });
    if (m === 'PUT') {
      const f = takeFailure('cache_rules'); if (f) return err(f);
      state.cacheRules = Array.isArray(body.rules) ? body.rules as CacheRule[] : [];
      return ok({ id: 'cache-entry', phase: 'http_request_cache_settings', rules: state.cacheRules });
    }
  }
  if (m === 'POST' && /^\/client\/v4\/zones\/[^/]+\/dns_records$/.test(p)) {
    const f = takeFailure('dns_create'); if (f) return err(f);
    if (state.records.some((r) => r.name === body.name)) return err(400);
    const r: Rec = { id: uuid(), type: String(body.type), name: String(body.name), content: String(body.content), proxied: body.proxied === true, comment: String(body.comment ?? '') };
    state.records.push(r);
    return ok({ id: r.id });
  }
  if (m === 'DELETE' && (mm = /^\/client\/v4\/zones\/[^/]+\/dns_records\/([^/]+)$/.exec(p))) {
    const f = takeFailure('dns_delete'); if (f) return err(f);
    const i = state.records.findIndex((r) => r.id === mm![1]);
    if (i < 0) return err(404);
    state.records.splice(i, 1);
    return ok({ id: mm[1] });
  }
  return err(404);
}
