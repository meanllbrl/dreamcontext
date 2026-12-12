// telefon-premium-cita W5: the phone opens from the kept app shell and asks the Mac behind it.
// Super's conditions (12 Dec): an unreachable Mac still shows the offline page, a new build
// reaches the phone on the next open (never a stuck old app), the launch URL and sign-in work.
// The GENERATED service worker runs in a vm sandbox with real Responses and a scripted fetch.
import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  LANDING_KEY,
  OFFLINE_PATH,
  SHELL_CACHE,
  SHELL_KEY,
  SURFACE_HEADER,
  serviceWorkerSource,
  swLandingOf,
  swShellRoute,
} from '../../src/server/handsfree-sw.js';

const O = 'https://phone.example.com';

type Step = Response | 'throw' | 'hang';
function page(body: string, url: string, opts: { status?: number; ours?: boolean; html?: boolean } = {}): Response {
  const headers: Record<string, string> = {};
  if (opts.ours !== false) headers[SURFACE_HEADER] = 'mac';
  if (opts.html !== false) headers['Content-Type'] = 'text/html; charset=utf-8';
  const r = new Response(body, { status: opts.status ?? 200, headers });
  Object.defineProperty(r, 'url', { value: `${O}${url}` });
  return r;
}

function loadWorker(script: Step[]) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const calls: Array<{ url: string; redirect?: string }> = [];
  const store = new Map<string, Map<string, Response>>();
  const navigations: string[] = [];
  const win = { id: 'w1', url: `${O}/?vault=a`, navigate: async (u: string) => { navigations.push(u); return win; } };
  let i = 0;
  const sandbox = {
    self: {
      addEventListener: (n: string, fn: (e: unknown) => void) => { handlers[n] = fn; },
      skipWaiting: () => undefined,
      clients: { claim: async () => undefined, get: async (id: string) => (id === 'w1' ? win : undefined), matchAll: async () => [win] },
      location: { origin: O },
      registration: { navigationPreload: { enable: async () => undefined } },
    },
    fetch: async (req: string | { url: string }, init?: { redirect?: string }) => {
      const url = typeof req === 'string' ? req : req.url;
      calls.push({ url, redirect: init?.redirect });
      if (url === OFFLINE_PATH) return page('offline-page', OFFLINE_PATH);
      const next = script[Math.min(i++, script.length - 1)];
      if (next === 'throw') throw new TypeError('network');
      if (next === 'hang') return new Promise(() => undefined);
      const copy = next.clone();
      Object.defineProperty(copy, 'url', { value: next.url });
      return copy;
    },
    caches: {
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const c = store.get(name)!;
        return {
          put: async (k: string, v: Response) => { c.set(k, v); },
          match: async (k: string) => c.get(k)?.clone() ?? undefined,
          keys: async () => [...c.keys()],
          delete: async (k: string) => c.delete(k),
        };
      },
      match: async (k: string, o?: { cacheName?: string }) => (o?.cacheName ? store.get(o.cacheName)?.get(k)?.clone() : undefined) ?? null,
      keys: async () => [...store.keys()],
      delete: async (k: string) => store.delete(k),
    },
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    URL,
  };
  runInNewContext(serviceWorkerSource('testver'), sandbox);
  return { handlers, calls, store, navigations, setScript: (s: Step[]) => { script = s; i = 0; } };
}
type W = ReturnType<typeof loadWorker>;

async function install(w: W) {
  let p: Promise<unknown> = Promise.resolve();
  w.handlers.install({ waitUntil: (x: Promise<unknown>) => { p = x; } });
  await p;
}

/** One navigation: its answer, and a promise for the work it left behind (the check). */
async function open(w: W, path: string, method = 'GET') {
  let out: Promise<Response> | null = null;
  const behind: Promise<unknown>[] = [];
  const request = { mode: 'navigate', method, url: `${O}${path}`, headers: { get: (n: string) => (n.toLowerCase() === 'accept' ? 'text/html' : null) } };
  w.handlers.fetch({ request, resultingClientId: 'w1', respondWith: (p: Promise<Response>) => { out = p; }, waitUntil: (p: Promise<unknown>) => { behind.push(p); } });
  const answer = out ? await out : null;
  return { answer, settled: () => Promise.all(behind) };
}

async function keptBody(w: W): Promise<string | null> {
  const r = w.store.get(SHELL_CACHE)?.get(SHELL_KEY);
  return r ? await r.clone().text() : null;
}

async function warm(w: W) {
  // First open: no kept shell, the Mac's own app page is kept on the way through.
  w.setScript([page('app-v1', '/?vault=a')]);
  const first = await open(w, '/?vault=a');
  await first.settled();
  return first;
}

describe('swShellRoute / swLandingOf', () => {
  it('only / and /login open from the kept shell; a vault is the shell itself', () => {
    expect(swShellRoute(`${O}/`, O)).toBe('landing');
    expect(swShellRoute(`${O}/login?t=abc`, O)).toBe('landing');
    expect(swShellRoute(`${O}/?vault=a&chat=x`, O)).toBe('shell');
    expect(swShellRoute(`${O}/settings`, O)).toBeNull();
    // `/` with another query keeps it: the Mac's own redirect carries it, the kept landing would not.
    expect(swShellRoute(`${O}/?haptik=1`, O)).toBeNull();
    expect(swShellRoute(`${O}/handsfree-offline.html`, O)).toBeNull();
    expect(swShellRoute('https://other.example.com/', O)).toBeNull();
  });
  it('the landing keeps only the vault', () => {
    expect(swLandingOf(`${O}/?vault=my%20p&chat=x`, O)).toBe('/?vault=my%20p');
    expect(swLandingOf(`${O}/login`, O)).toBeNull();
    expect(swLandingOf(`${O}/`, O)).toBeNull();
  });
});

describe('the kept app shell (W5)', () => {
  it('the first open goes to the Mac and keeps its app page and landing', async () => {
    const w = loadWorker([]);
    await install(w);
    const first = await warm(w);
    expect(await first.answer!.text()).toBe('app-v1');
    expect(await keptBody(w)).toBe('app-v1');
    expect(await w.store.get(SHELL_CACHE)!.get(LANDING_KEY)!.clone().text()).toBe('/?vault=a');
  });

  it('the kept page drops the tunnel\'s transfer headers (its body is kept decoded)', async () => {
    const w = loadWorker([]);
    await install(w);
    const r = page('app-v1', '/?vault=a');
    r.headers.set('Content-Encoding', 'gzip');
    r.headers.set('Content-Length', '12');
    w.setScript([r]);
    const first = await open(w, '/?vault=a');
    await first.settled();
    const kept = w.store.get(SHELL_CACHE)!.get(SHELL_KEY)!;
    expect(kept.headers.get('Content-Encoding')).toBeNull();
    expect(kept.headers.get('Content-Length')).toBeNull();
    expect(kept.headers.get('Content-Type')).toContain('text/html');
  });

  it('a re-open answers at once from the kept shell while the Mac is still being asked (a hanging tunnel does not hold it)', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    w.setScript(['hang']);
    const t0 = Date.now();
    const land = await open(w, '/');
    expect(land.answer!.status).toBe(302);
    expect(land.answer!.headers.get('Location')).toBe(`${O}/?vault=a`);
    const shell = await open(w, '/?vault=a');
    expect(await shell.answer!.text()).toBe('app-v1');
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it('a new build reaches the phone on the next open: the check keeps the Mac\'s newer page', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    w.setScript([page('app-v2', '/?vault=a')]);
    const reopen = await open(w, '/?vault=a');
    expect(await reopen.answer!.text()).toBe('app-v1');
    await reopen.settled();
    expect(await keptBody(w)).toBe('app-v2');
    const next = await open(w, '/?vault=a');
    expect(await next.answer!.text()).toBe('app-v2');
    expect(w.navigations).toEqual([]);
  });

  it('the check follows redirects (the landing can move) and keeps the new landing', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    w.setScript([page('app-v1', '/?vault=b')]);
    const land = await open(w, '/');
    await land.settled();
    expect(w.calls.at(-1)?.redirect).toBe('follow');
    expect(await w.store.get(SHELL_CACHE)!.get(LANDING_KEY)!.clone().text()).toBe('/?vault=b');
  });

  it('an unreachable Mac: the open page is sent to the offline page, once, and the next open is the app again', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    w.setScript([page('edge', '/', { status: 530, ours: false })]);
    const reopen = await open(w, '/?vault=a');
    expect(await reopen.answer!.text()).toBe('app-v1');
    await reopen.settled();
    expect(w.navigations).toEqual([`${O}/?vault=a`]);
    const sent = await open(w, '/?vault=a');
    expect(await sent.answer!.text()).toBe('offline-page');
    // The offline page reloads only once the Mac answers: that reload opens the app.
    w.setScript([page('app-v1', '/?vault=a')]);
    const back = await open(w, '/?vault=a');
    expect(await back.answer!.text()).toBe('app-v1');
  }, 10000);

  it('the launch URL with a session the Mac no longer accepts goes back to the Mac\'s sign-in, token in hand', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    w.setScript([page('sign-in', '/login?t=abcdefghijklmnop')]);
    const launch = await open(w, '/login?t=abcdefghijklmnop');
    expect(launch.answer!.status).toBe(302);
    await launch.settled();
    expect(w.store.has(SHELL_CACHE)).toBe(false);
    expect(w.navigations).toEqual([`${O}/login?t=abcdefghijklmnop`]);
    // Without a kept shell the launch is the network's again: the sign-in page spends the token.
    w.setScript([page('sign-in', '/login?t=abcdefghijklmnop')]);
    const again = await open(w, '/login?t=abcdefghijklmnop');
    expect(await again.answer!.text()).toBe('sign-in');
  });

  it('never keeps a tunnel edge\'s page, a non-HTML answer or a POST, and other paths stay network-first', async () => {
    const w = loadWorker([page('edge', '/?vault=a', { ours: false })]);
    await install(w);
    await (await open(w, '/?vault=a')).settled();
    expect(await keptBody(w)).toBeNull();
    w.setScript([page('{}', '/?vault=a', { html: false })]);
    await (await open(w, '/?vault=a')).settled();
    expect(await keptBody(w)).toBeNull();
    await warm(w);
    w.setScript([page('posted', '/login')]);
    expect(await (await open(w, '/login', 'POST')).answer!.text()).toBe('posted');
    w.setScript([page('settings', '/settings')]);
    expect(await (await open(w, '/settings')).answer!.text()).toBe('settings');
  });

  it('the kept shell survives a new worker\'s activate', async () => {
    const w = loadWorker([]);
    await install(w);
    await warm(w);
    let p: Promise<unknown> = Promise.resolve();
    w.handlers.activate({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect(await keptBody(w)).toBe('app-v1');
  });
});
