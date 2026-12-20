// telefon-kucuk-paket C5: the phone keeps a whole build and switches only to a complete one.
// The GENERATED service worker runs in a vm sandbox with real Responses; fetch answers by URL.
import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  ASSET_CACHE, PREV_LIST_KEY, SHELL_CACHE, SHELL_KEY, SURFACE_HEADER, serviceWorkerSource, swPhoneList, swPurgeNames,
} from '../../src/server/handsfree-sw.js';

const O = 'https://phone.example.com';

interface Build { entry: string; boot: string[]; parts: Record<string, string[]> }
function build(tag: string, shared: string[] = []): Build {
  return {
    entry: `/assets/index-${tag}00000000.js`,
    boot: [`/assets/index-${tag}00000000.js`, `/assets/phone-${tag}00000000.js`, `/assets/index-${tag}00000000.css`, ...shared],
    parts: { chat: [`/assets/chat-${tag}00000000.js`], shell: [`/assets/shell-${tag}00000000.js`, ...shared] },
  };
}
function html(b: Build, scriptEntry = b.entry): string {
  return `<!doctype html><html><head><script type="module" crossorigin src="${scriptEntry}"></script>`
    + `<script type="application/json" id="dc-phone-assets">${JSON.stringify(b)}</script></head><body></body></html>`;
}
function answer(body: string, url: string, o: { status?: number; ours?: boolean; type?: string } = {}): Response {
  const headers: Record<string, string> = { 'Content-Type': o.type ?? 'text/html; charset=utf-8' };
  if (o.ours !== false) headers[SURFACE_HEADER] = 'mac';
  const r = new Response(body, { status: o.status ?? 200, headers });
  Object.defineProperty(r, 'url', { value: `${O}${url}` });
  return r;
}

type Route = (url: string) => Response | Promise<Response> | 'throw';
/** What a cache keeps: the bytes, as a real Cache does (put reads the body); every match is a
 *  fresh Response. A kept Response object cloned on each match let Node's tee mark it used. */
interface Kept { bytes: ArrayBuffer; status: number; headers: [string, string][]; url: string }
function fresh(k: Kept): Response {
  const r = new Response(k.bytes.slice(0), { status: k.status, headers: k.headers });
  if (k.url) Object.defineProperty(r, 'url', { value: k.url });
  return r;
}
function loadWorker(route: Route) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const fetched: string[] = [];
  const store = new Map<string, Map<string, Kept>>();
  const win = { id: 'w1', url: `${O}/?vault=a`, navigate: async () => win };
  const sandbox = {
    self: {
      addEventListener: (n: string, fn: (e: unknown) => void) => { handlers[n] = fn; },
      skipWaiting: () => undefined,
      clients: { claim: async () => undefined, get: async () => win, matchAll: async () => [win] },
      location: { origin: O },
      registration: { navigationPreload: { enable: async () => undefined } },
    },
    fetch: async (req: string | { url: string }) => {
      const url = typeof req === 'string' ? req : req.url;
      const path = url.startsWith(O) ? url.slice(O.length) : url;
      fetched.push(path);
      const r = await route(path);
      if (r === 'throw') throw new TypeError('network');
      return r;
    },
    caches: {
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const c = store.get(name)!;
        return {
          put: async (k: string, v: Response) => { c.set(k, { bytes: await v.arrayBuffer(), status: v.status, headers: [...v.headers], url: v.url }); },
          match: async (k: string) => { const h = c.get(k); return h ? fresh(h) : undefined; },
          keys: async () => [...c.keys()],
          delete: async (k: string) => c.delete(k),
        };
      },
      match: async (k: string, o?: { cacheName?: string }) => { const h = o?.cacheName ? store.get(o.cacheName)?.get(k) : undefined; return h ? fresh(h) : null; },
      keys: async () => [...store.keys()],
      delete: async (k: string) => store.delete(k),
    },
    Response, Headers, AbortController, setTimeout, clearTimeout, URL, Map, Set, JSON, Promise,
  };
  runInNewContext(serviceWorkerSource('testver'), sandbox);
  return { handlers, fetched, store };
}
type W = ReturnType<typeof loadWorker>;

/** A Mac serving `current()` at `/?vault=a` and every listed file, except those in `broken`. */
function mac(current: () => Build, broken: Set<string> = new Set()): Route {
  return (path) => {
    if (path === '/handsfree-offline.html') return answer('offline', path);
    if (path.startsWith('/?vault=')) return answer(html(current()), path);
    if (path.startsWith('/assets/')) return broken.has(path) ? answer('no', path, { status: 500 }) : answer(`file ${path}`, path, { type: 'text/javascript' });
    return answer('?', path, { status: 404 });
  };
}

async function open(w: W, path: string) {
  let out: Promise<Response> | null = null;
  const behind: Promise<unknown>[] = [];
  const request = { mode: 'navigate', method: 'GET', url: `${O}${path}`, headers: { get: () => 'text/html' } };
  w.handlers.fetch({ request, resultingClientId: 'w1', respondWith: (p: Promise<Response>) => { out = p; }, waitUntil: (p: Promise<unknown>) => { behind.push(p); } });
  const res = out ? await out : null;
  await Promise.all(behind);
  return res;
}
/** The page's own keep (a navigation's check behind the kept shell is throttled to one per 5 s). */
async function keep(w: W) {
  const wait: Promise<unknown>[] = [];
  w.handlers.message({ source: { type: 'window', url: `${O}/?vault=a` }, data: { type: 'dc-keep', url: `${O}/?vault=a` }, ports: [], waitUntil: (p: Promise<unknown>) => { wait.push(p); } });
  await Promise.all(wait);
}
async function keptEntry(w: W): Promise<string | null> {
  const r = w.store.get(SHELL_CACHE)?.get(SHELL_KEY);
  if (!r) return null;
  return swPhoneList(await fresh(r).text())?.entry ?? null;
}
const assets = (w: W) => [...(w.store.get(ASSET_CACHE)?.keys() ?? [])].map((u) => u.slice(O.length));
const filesOf = (b: Build) => swPhoneList(html(b))!.files;

describe('swPhoneList / swPurgeNames', () => {
  it('reads the boot set, then each part in order, each file once', () => {
    const b = build('a', ['/assets/font-a0000000.woff2']);
    expect(filesOf(b)).toEqual([
      '/assets/index-a00000000.js', '/assets/phone-a00000000.js', '/assets/index-a00000000.css', '/assets/font-a0000000.woff2',
      '/assets/chat-a00000000.js', '/assets/shell-a00000000.js',
    ]);
  });
  it('no list = a build before the split; a list that is not this HTML\'s own = nothing', () => {
    expect(swPhoneList('<html><head></head></html>')).toBeUndefined();
    expect(swPhoneList(html(build('a'), '/assets/index-other000.js'))).toBeNull();
    expect(swPhoneList('<script type="application/json" id="dc-phone-assets">{oops</script>')).toBeNull();
  });
  it('purges only what neither kept list holds', () => {
    expect(swPurgeNames(['/x', '/y', '/z'], ['/y'], ['/z'])).toEqual(['/x']);
  });
});

describe('a whole build, and only a whole build (C5)', () => {
  it('the first open keeps the shell only after every listed file is on the phone', async () => {
    const a = build('a');
    const w = loadWorker(mac(() => a));
    await open(w, '/?vault=a');
    expect(await keptEntry(w)).toBe(a.entry);
    expect(assets(w).sort()).toEqual([...filesOf(a)].sort());
  });

  it('a keep of the build already kept fetches no file', async () => {
    const a = build('a');
    const w = loadWorker(mac(() => a));
    await open(w, '/?vault=a');
    w.fetched.length = 0;
    await open(w, '/?vault=a');
    expect(w.fetched.filter((f) => f.startsWith('/assets/'))).toEqual([]);
  });

  it('a new build with a file the Mac cannot give stays the old shell; the next keep completes it', async () => {
    const a = build('a');
    const b = build('b');
    let cur = a;
    const broken = new Set<string>();
    const w = loadWorker(mac(() => cur, broken));
    await open(w, '/?vault=a');
    cur = b;
    broken.add('/assets/shell-b00000000.js');
    await open(w, '/?vault=a'); // the kept A opens; the check behind it meets B
    expect(await keptEntry(w)).toBe(a.entry);
    broken.clear();
    w.fetched.length = 0;
    await keep(w);
    expect(await keptEntry(w)).toBe(b.entry);
    // Only what was missing was asked for.
    expect(w.fetched.filter((f) => f.startsWith('/assets/'))).toEqual(['/assets/shell-b00000000.js']);
    const prev = await fresh(w.store.get(SHELL_CACHE)!.get(PREV_LIST_KEY)!).json();
    expect(prev.entry).toBe(a.entry);
  });

  it('a file that left the cache while the build was kept stops the switch; the next keep completes it', async () => {
    const a = build('a');
    const b = build('b');
    let cur = a;
    let evict = true;
    let w: W;
    const base = mac(() => cur);
    w = loadWorker(async (path) => {
      // The chat part's file arrives last: by then a trim has dropped B's boot entry.
      if (evict && path === '/assets/chat-b00000000.js') {
        await new Promise((r) => setTimeout(r, 20));
        w.store.get(ASSET_CACHE)?.delete(`${O}/assets/index-b00000000.js`);
      }
      return base(path);
    });
    await open(w, '/?vault=a');
    expect(await keptEntry(w)).toBe(a.entry);
    cur = b;
    await keep(w);
    expect(await keptEntry(w)).toBe(a.entry);
    evict = false;
    await keep(w);
    expect(await keptEntry(w)).toBe(b.entry);
  });

  it('a page with no list never replaces a whole kept build', async () => {
    const a = build('a');
    let page = html(a);
    const base = mac(() => a);
    const w = loadWorker((path) => (path.startsWith('/?vault=') ? answer(page, path) : base(path)));
    await open(w, '/?vault=a');
    expect(await keptEntry(w)).toBe(a.entry);
    page = '<!doctype html><html><head><script type="module" src="/assets/index-half0000000.js"></script></head></html>';
    await keep(w);
    expect(await keptEntry(w)).toBe(a.entry);
  });

  it('at a switch the build that falls out of both lists is purged, and only it', async () => {
    const shared = ['/assets/font-s0000000.woff2'];
    const [a, b, c] = [build('a', shared), build('b', shared), build('c', shared)];
    let cur = a;
    const w = loadWorker(mac(() => cur));
    await open(w, '/?vault=a');
    cur = b; await keep(w);
    expect(await keptEntry(w)).toBe(b.entry);
    expect(assets(w)).toEqual(expect.arrayContaining(filesOf(a)));
    cur = c; await keep(w);
    expect(await keptEntry(w)).toBe(c.entry);
    const left = assets(w);
    for (const f of filesOf(a)) expect(left.includes(f), f).toBe(shared.includes(f));
    for (const f of [...filesOf(b), ...filesOf(c)]) expect(left).toContain(f);
  });

  it('a list that is not the HTML\'s own keeps nothing', async () => {
    const a = build('a');
    const w = loadWorker((path) => (path.startsWith('/?vault=') ? answer(html(a, '/assets/index-zzzzzzzz.js'), path) : mac(() => a)(path)));
    await open(w, '/?vault=a');
    expect(w.store.get(SHELL_CACHE)?.get(SHELL_KEY)).toBeUndefined();
  });

  it('only the newest-started build may switch', async () => {
    const a = build('a');
    const b = build('b');
    const c = build('c');
    let cur = a;
    let releaseB: () => void = () => undefined;
    const gateB = new Promise<void>((r) => { releaseB = r; });
    const base = mac(() => cur);
    const w = loadWorker(async (path) => {
      if (path === '/assets/chat-b00000000.js') { await gateB; }
      return base(path);
    });
    await open(w, '/?vault=a');
    cur = b;
    const slow = open(w, '/?vault=a'); // B's prefetch waits on its chat file
    await new Promise((r) => setTimeout(r, 20));
    cur = c;
    // A message keep (not throttled like a navigation's check) starts C, which completes.
    await keep(w);
    expect(await keptEntry(w)).toBe(c.entry);
    releaseB();
    await slow;
    expect(await keptEntry(w)).toBe(c.entry);
  });
});

describe('asset() and the page\'s messages', () => {
  it('a build file the Mac cannot give fails that import, never hangs', async () => {
    const w = loadWorker(() => 'throw');
    let out: Promise<Response> | null = null;
    w.handlers.fetch({ request: { method: 'GET', mode: 'cors', url: `${O}/assets/x-abcdefgh.js` }, respondWith: (p: Promise<Response>) => { out = p; }, waitUntil: () => undefined });
    const res = await out!;
    expect(res.type).toBe('error');
  });

  it('dc-drop-shell forgets the kept shell and answers; a page of another origin is ignored', async () => {
    const a = build('a');
    const w = loadWorker(mac(() => a));
    await open(w, '/?vault=a');
    const run = async (origin: string) => {
      const wait: Promise<unknown>[] = [];
      const said: unknown[] = [];
      w.handlers.message({ source: { type: 'window', url: `${origin}/?vault=a` }, data: { type: 'dc-drop-shell' }, ports: [{ postMessage: (m: unknown) => said.push(m) }], waitUntil: (p: Promise<unknown>) => { wait.push(p); } });
      await Promise.all(wait);
      return said;
    };
    expect(await run('https://evil.example.com')).toEqual([]);
    expect(w.store.get(SHELL_CACHE)!.get(SHELL_KEY)).toBeDefined();
    expect(await run(O)).toEqual(['dropped']);
    expect(w.store.get(SHELL_CACHE)!.get(SHELL_KEY)).toBeUndefined();
  });

  it('dc-keep skips the Mac when this build and landing are already kept', async () => {
    const a = build('a');
    const w = loadWorker(mac(() => a));
    await open(w, '/?vault=a');
    w.fetched.length = 0;
    const wait: Promise<unknown>[] = [];
    w.handlers.message({ source: { type: 'window', url: `${O}/?vault=a` }, data: { type: 'dc-keep', url: `${O}/?vault=a`, entry: a.entry }, ports: [], waitUntil: (p: Promise<unknown>) => { wait.push(p); } });
    await Promise.all(wait);
    expect(w.fetched).toEqual([]);
  });
});
