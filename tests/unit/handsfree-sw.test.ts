// The hands-free service worker (Mac mode): the pure decision function, the interception rule,
// and the GENERATED script itself, run in a vm sandbox with a scripted fetch and cache.
import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  ASSET_CACHE,
  ASSET_CACHE_MAX,
  ATTEMPT_TIMEOUTS_MS,
  PHOTO_CACHE,
  OFFLINE_PATH,
  SURFACE_HEADER,
  serviceWorkerSource,
  swCachesAsset,
  swCachesPhoto,
  swDecide,
  swIntercepts,
  swLandingUrl,
  type SwVerdict,
} from '../../src/server/handsfree-sw.js';

const MAX = ATTEMPT_TIMEOUTS_MS.length;

describe('swDecide (status x header x attempt)', () => {
  const statuses: Array<number | null> = [null, 200, 204, 301, 302, 400, 401, 403, 404, 423, 429, 500, 502, 503, 504, 530];
  const asleep = new Set<number | null>([null, 404, 502, 503, 504, 530]);

  it('a response WITH our header passes, whatever its status', () => {
    for (const s of statuses) {
      if (s === null) continue;
      for (let a = 1; a <= MAX; a++) expect(swDecide({ attempt: a, maxAttempts: MAX, status: s, hasSurfaceHeader: true }), `${s}@${a}`).toBe('pass');
    }
  });

  it('only 404/502/503/504/530 or a network error WITHOUT our header retries, then goes offline', () => {
    for (const s of statuses) {
      for (let a = 1; a <= MAX; a++) {
        const want: SwVerdict = !asleep.has(s) ? 'pass' : a < MAX ? 'retry' : 'offline';
        expect(swDecide({ attempt: a, maxAttempts: MAX, status: s, hasSurfaceHeader: false }), `${s}@${a}`).toBe(want);
      }
    }
  });

  it('a foreign 200 and an opaque redirect pass through', () => {
    expect(swDecide({ attempt: 1, maxAttempts: MAX, status: 200, hasSurfaceHeader: false })).toBe('pass');
    expect(swDecide({ attempt: MAX, maxAttempts: MAX, status: 0, hasSurfaceHeader: false })).toBe('pass'); // opaque redirect
  });

  it('retries twice before the offline page (a dropped request must not show it)', () => {
    expect(MAX).toBe(3);
  });
});

describe('swIntercepts', () => {
  const o = 'https://phone.example.com';
  it('takes only same-origin top-level navigations', () => {
    expect(swIntercepts('navigate', `${o}/`, o)).toBe(true);
    expect(swIntercepts('navigate', `${o}/agents?x=1`, o)).toBe(true);
    expect(swIntercepts('cors', `${o}/`, o)).toBe(false);
    expect(swIntercepts('no-cors', `${o}/assets/index.js`, o)).toBe(false);
    expect(swIntercepts('navigate', 'https://elsewhere.example/', o)).toBe(false);
  });
  it('never /api, the WS or its own files', () => {
    for (const p of ['/api', '/api/health', '/api/agent/chat', '/handsfree-sw.js', '/handsfree-offline.html', '/manifest.webmanifest']) {
      expect(swIntercepts('navigate', `${o}${p}`, o), p).toBe(false);
    }
  });
});

// ─── The generated script, run for real ─────────────────────────────────────

interface FakeRes { status: number; ok: boolean; type: string; headers: { get(n: string): string | null }; tag: string; clone(): FakeRes }
function res(status: number, ours: boolean, tag = ''): FakeRes {
  const h: Record<string, string> = ours ? { [SURFACE_HEADER.toLowerCase()]: 'mac' } : {};
  const r: FakeRes = { status, ok: status >= 200 && status < 300, type: 'basic', headers: { get: (n) => h[n.toLowerCase()] ?? null }, tag, clone: () => ({ ...r, tag: `${tag}#copy` }) };
  return r;
}

function loadWorker(script: Array<FakeRes | 'throw'>) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const calls: Array<{ url: string; init: { headers: Record<string, string>; redirect: string; cache: string; credentials: string } }> = [];
  const store = new Map<string, Map<string, FakeRes>>();
  let i = 0;
  const offlineRes = res(200, true, 'offline-page');
  const preload = { on: 0 };
  const sandbox = {
    self: {
      addEventListener: (n: string, fn: (e: unknown) => void) => { handlers[n] = fn; },
      skipWaiting: () => undefined,
      clients: { claim: async () => undefined },
      location: { origin: 'https://phone.example.com' },
      registration: { navigationPreload: { enable: async () => { preload.on++; } } },
    },
    fetch: async (req: string | { url: string }, init: never) => {
      const url = typeof req === 'string' ? req : req.url;
      calls.push({ url, init });
      if (url === OFFLINE_PATH) return offlineRes;
      const next = script[Math.min(i++, script.length - 1)];
      if (next === 'throw') throw new TypeError('network');
      return next;
    },
    caches: {
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const c = store.get(name)!;
        return {
          put: async (k: string, v: FakeRes) => { c.set(k, v); },
          match: async (k: string) => c.get(k) ?? undefined,
          keys: async () => [...c.keys()],
          delete: async (k: string) => c.delete(k),
        };
      },
      match: async (k: string, o?: { cacheName?: string }) => (o?.cacheName ? store.get(o.cacheName)?.get(k) : undefined) ?? null,
      keys: async () => [...store.keys()],
      delete: async (k: string) => store.delete(k),
    },
    Response: { error: () => res(0, false, 'error') },
    AbortController,
    setTimeout,
    clearTimeout,
    URL,
  };
  runInNewContext(serviceWorkerSource('testver'), sandbox);
  return { handlers, calls, store, preload };
}

async function install(w: ReturnType<typeof loadWorker>) {
  let p: Promise<unknown> = Promise.resolve();
  w.handlers.install({ waitUntil: (x: Promise<unknown>) => { p = x; } });
  await p;
}

async function navigate(w: ReturnType<typeof loadWorker>, path = '/', mode = 'navigate', method = 'GET', preloadResponse?: Promise<FakeRes | undefined>): Promise<FakeRes | null> {
  let out: Promise<FakeRes> | null = null;
  const request = { mode, method, url: `https://phone.example.com${path}`, headers: { get: (n: string) => (n.toLowerCase() === 'accept' ? 'text/html' : null) } };
  w.handlers.fetch({ request, preloadResponse, respondWith: (p: Promise<FakeRes>) => { out = p; } });
  return out ? await out : null;
}

describe('the generated service worker', () => {
  it('caches only the offline page at install, under a versioned name', async () => {
    const w = loadWorker([res(200, true)]);
    await install(w);
    expect([...w.store.keys()]).toEqual(['dc-hf-offline-testver']);
    expect([...w.store.get('dc-hf-offline-testver')!.keys()]).toEqual([OFFLINE_PATH]);
  });

  it('deletes older caches on activate', async () => {
    const w = loadWorker([res(200, true)]);
    w.store.set('dc-hf-offline-old', new Map());
    await install(w);
    let p: Promise<unknown> = Promise.resolve();
    w.handlers.activate({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect([...w.store.keys()]).toEqual(['dc-hf-offline-testver']);
  });

  it('re-issues a navigation with no-store, manual redirects and the page\'s Accept', async () => {
    const w = loadWorker([res(200, true, 'app')]);
    const r = await navigate(w);
    expect(r?.tag).toBe('app');
    const call = w.calls.at(-1)!;
    expect(call.init.headers.Accept).toBe('text/html');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.cache).toBe('no-store');
    expect(call.init.credentials).toBe('include');
  });

  it('passes our own 503 untouched', async () => {
    const w = loadWorker([res(503, true, 'ours')]);
    await install(w);
    expect((await navigate(w))?.tag).toBe('ours');
  });

  it('passes a non-asleep foreign answer through', async () => {
    const w = loadWorker([res(200, false, 'foreign')]);
    await install(w);
    expect((await navigate(w))?.tag).toBe('foreign');
  });

  it('a transient failure followed by our answer never shows the offline page', async () => {
    const w = loadWorker(['throw', res(504, false), res(200, true, 'app')]);
    await install(w);
    const before = w.calls.length;
    expect((await navigate(w))?.tag).toBe('app');
    expect(w.calls.length - before).toBe(3);
  });

  it('shows the cached offline page only after every attempt saw 404/530 or a network error', async () => {
    const w = loadWorker([res(404, false), 'throw', res(530, false)]);
    await install(w);
    const before = w.calls.length;
    expect((await navigate(w))?.tag).toBe('offline-page');
    expect(w.calls.length - before).toBe(3);
  });

  it('the installed app\'s launch URL /login?t= ends on the off page while the Mac is off, and on the Mac\'s own page when it answers', async () => {
    expect(swIntercepts('navigate', 'https://phone.example.com/login?t=abc', 'https://phone.example.com')).toBe(true);
    const off = loadWorker([res(530, false), res(530, false), res(530, false)]);
    await install(off);
    expect((await navigate(off, '/login?t=abcdefghijklmnop'))?.tag).toBe('offline-page');
    const on = loadWorker([res(200, true, 'login-page')]);
    await install(on);
    expect((await navigate(on, '/login?t=abcdefghijklmnop'))?.tag).toBe('login-page');
  });

  it('the navigation preload is the first try: our answer is used with no fetch of its own (F1)', async () => {
    const w = loadWorker([res(200, true, 'fetched')]);
    await install(w);
    const before = w.calls.length;
    expect((await navigate(w, '/', 'navigate', 'GET', Promise.resolve(res(200, true, 'preloaded'))))?.tag).toBe('preloaded');
    expect(w.calls.length - before).toBe(0);
  });

  it('a preload that fails or sees the edge is judged like any first try: retried, then the offline page', async () => {
    const ok = loadWorker([res(200, true, 'app')]);
    await install(ok);
    let before = ok.calls.length;
    expect((await navigate(ok, '/', 'navigate', 'GET', Promise.reject(new TypeError('network'))))?.tag).toBe('app');
    expect(ok.calls.length - before).toBe(1);
    const off = loadWorker([res(530, false), res(530, false)]);
    await install(off);
    before = off.calls.length;
    expect((await navigate(off, '/', 'navigate', 'GET', Promise.resolve(res(530, false))))?.tag).toBe('offline-page');
    expect(off.calls.length - before).toBe(2);
  });

  it('a preload the browser never made (resolves undefined) is no try: one fetch, no retry wait (r1 frontend)', async () => {
    const w = loadWorker([res(200, true, 'fetched')]);
    await install(w);
    const before = w.calls.length;
    const t0 = Date.now();
    expect((await navigate(w, '/', 'navigate', 'GET', Promise.resolve(undefined)))?.tag).toBe('fetched');
    expect(w.calls.length - before).toBe(1);
    expect(Date.now() - t0).toBeLessThan(300);
  });

  it('turns the navigation preload on at activate, where the browser has it', async () => {
    const w = loadWorker([res(200, true)]);
    await install(w);
    let p: Promise<unknown> = Promise.resolve();
    w.handlers.activate({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect(w.preload.on).toBe(1);
  });

  it('never touches /api or a non-navigation', async () => {
    const w = loadWorker([res(404, false)]);
    expect(await navigate(w, '/api/health')).toBeNull();
    expect(await navigate(w, '/assets/x.js', 'no-cors')).toBeNull();
    expect(w.calls.length).toBe(0);
  });
});

// ─── Hashed build files, cache-first (telefon-premium-cita C2) ─────────────────

describe('swCachesAsset', () => {
  const o = 'https://phone.example.com';
  it('takes only same-origin GETs of content-hashed build files', () => {
    for (const p of ['/assets/index-C8HHgT57.js', '/assets/AiTeamPage-BnqLMoYD.css', '/assets/inter-latin-Ab_c-123.woff2', '/assets/logo-DXVWqjIc.svg']) {
      expect(swCachesAsset('GET', `${o}${p}`, o), p).toBe(true);
    }
    for (const p of ['/assets/x.js', '/assets/index.js', '/assets/clip-C8HHgT57.mp4', '/assets/a-C8HHgT57.js?v=1', '/assets/sub/a-C8HHgT57.js', '/', '/login?t=abc', '/api/health', '/handsfree-sw.js', '/splash/a.png']) {
      expect(swCachesAsset('GET', `${o}${p}`, o), p).toBe(false);
    }
    expect(swCachesAsset('POST', `${o}/assets/index-C8HHgT57.js`, o)).toBe(false);
    expect(swCachesAsset('GET', 'https://elsewhere.example/assets/index-C8HHgT57.js', o)).toBe(false);
  });
});

describe('the generated service worker: build files', () => {
  const A = '/assets/index-C8HHgT57.js';
  const full = `https://phone.example.com${A}`;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('fetches a miss once, keeps the Mac\'s own 200 and serves the re-open from the cache', async () => {
    const w = loadWorker([res(200, true, 'build')]);
    expect((await navigate(w, A, 'no-cors'))?.tag).toBe('build');
    await flush();
    expect(w.store.get(ASSET_CACHE)?.get(full)?.tag).toBe('build#copy');
    const before = w.calls.length;
    expect((await navigate(w, A, 'no-cors'))?.tag).toBe('build#copy');
    expect(w.calls.length).toBe(before);
  });

  it('never keeps a tunnel edge\'s answer or an error', async () => {
    for (const r of [res(200, false, 'edge'), res(404, true), res(530, false)]) {
      const w = loadWorker([r]);
      expect((await navigate(w, A, 'no-cors'))?.tag).toBe(r.tag);
      await flush();
      expect(w.store.get(ASSET_CACHE)?.size ?? 0).toBe(0);
    }
  });

  it('a network failure on a miss is the page\'s own failure (no offline page for a script)', async () => {
    // A network error for that one file (Response.error(), telefon-kucuk-paket C5: never a hang),
    // never the offline page.
    const w = loadWorker(['throw']);
    // (this harness's Response.error() is a status-0 answer)
    const r = (await navigate(w, A, 'no-cors')) as { ok: boolean; status: number };
    expect(r.status).toBe(0);
    expect(r.ok).toBe(false);
  });

  it('survives activate (only older offline caches go) and trims its oldest entries', async () => {
    const w = loadWorker([res(200, true)]);
    await install(w);
    const assets = new Map<string, FakeRes>();
    for (let i = 0; i < ASSET_CACHE_MAX + 3; i++) assets.set(`https://phone.example.com/assets/f${i}-AAAAAAAA.js`, res(200, true));
    w.store.set(ASSET_CACHE, assets);
    w.store.set('dc-hf-offline-old', new Map());
    let p: Promise<unknown> = Promise.resolve();
    w.handlers.activate({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect([...w.store.keys()].sort()).toEqual([ASSET_CACHE, 'dc-hf-offline-testver'].sort());
    await navigate(w, A, 'no-cors');
    await flush(); await flush();
    expect(assets.size).toBe(ASSET_CACHE_MAX);
    expect(assets.has('https://phone.example.com/assets/f0-AAAAAAAA.js')).toBe(false);
    expect(assets.has(full)).toBe(true);
  });

  it('navigations stay network-first even when a build file is cached', async () => {
    const w = loadWorker([res(200, true, 'build'), res(200, true, 'page')]);
    await navigate(w, A, 'no-cors');
    expect((await navigate(w, '/'))?.tag).toBe('page');
  });
});

// ─── Member photos, cache-first by file version ─────────────────────────────────

describe('the generated service worker: member photos', () => {
  const P = '/api/agents/rota/photo?vault=proj&v=a-1&thumb=256';
  const full = `https://phone.example.com${P}`;
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const photoRes = (cache: string, ours = true, status = 200): FakeRes => {
    const r = res(status, ours, 'photo');
    const base = r.headers.get;
    r.headers.get = (n) => (n.toLowerCase() === 'cache-control' ? cache : base(n));
    return r;
  };

  it('takes only same-origin GETs of an address that names a version', () => {
    const o = 'https://phone.example.com';
    expect(swCachesPhoto('GET', full, o)).toBe(true);
    expect(swCachesPhoto('GET', `${o}/api/automations/daily/photo?v=1`, o)).toBe(true);
    expect(swCachesPhoto('GET', `${o}/api/agents/rota/photo?vault=proj`, o)).toBe(false);
    expect(swCachesPhoto('GET', `${o}/api/agents/rota?v=1`, o)).toBe(false);
    expect(swCachesPhoto('POST', full, o)).toBe(false);
    expect(swCachesPhoto('GET', full, 'https://elsewhere.example')).toBe(false);
  });

  it('asks once, then draws the kept one with no request', async () => {
    const w = loadWorker([photoRes('private, max-age=31536000, immutable')]);
    expect((await navigate(w, P, 'no-cors'))?.tag).toBe('photo');
    await flush();
    const before = w.calls.length;
    expect((await navigate(w, P, 'no-cors'))?.tag).toBe('photo#copy');
    expect(w.calls.length).toBe(before);
  });

  it('never keeps an unversioned answer, a 404 or a tunnel edge\'s answer', async () => {
    const keep = 'private, max-age=31536000, immutable';
    for (const r of [photoRes('private, no-cache'), photoRes(keep, true, 404), photoRes(keep, false)]) {
      const w = loadWorker([r]);
      await navigate(w, P, 'no-cors');
      await flush();
      expect(w.store.get(PHOTO_CACHE)?.size ?? 0).toBe(0);
    }
  });
});

// ─── Push and the tap (AC9) ─────────────────────────────────────────────────

function loadPushWorker(windows: Array<{ url: string; focused: boolean; navigatedTo: string | null; land?: (msg: unknown, port: MessagePort) => void }>) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const shown: Array<{ title: string; opts: { body: string; tag: string; data: { url: string } } }> = [];
  const opened: string[] = [];
  const clients = windows.map((w) => ({
    url: w.url,
    focus: async () => { w.focused = true; },
    navigate: async (u: string) => { w.navigatedTo = u; },
    ...(w.land ? { postMessage: (msg: unknown, ports: MessagePort[]) => w.land!(msg, ports[0]) } : {}),
  }));
  const sandbox = {
    self: {
      addEventListener: (n: string, fn: (e: unknown) => void) => { handlers[n] = fn; },
      skipWaiting: () => undefined,
      location: { origin: 'https://phone.example.com' },
      registration: { showNotification: async (title: string, opts: never) => { shown.push({ title, opts }); } },
      clients: { claim: async () => undefined, matchAll: async () => clients, openWindow: async (u: string) => { opened.push(u); } },
    },
    fetch: async () => { throw new Error('no network here'); },
    caches: { open: async () => ({ put: async () => {} }), match: async () => null, keys: async () => [], delete: async () => true },
    Response: { error: () => null }, AbortController, setTimeout, clearTimeout, URL, MessageChannel,
  };
  runInNewContext(serviceWorkerSource('testver'), sandbox);
  return { handlers, shown, opened };
}

async function fire(h: (e: unknown) => void, event: Record<string, unknown>): Promise<void> {
  let p: Promise<unknown> = Promise.resolve();
  h({ ...event, waitUntil: (x: Promise<unknown>) => { p = x; } });
  await p;
}

describe('push and notificationclick (AC9)', () => {
  const LINK = '/?vault=proj&open=dreamcontext%3A%2F%2Fproject%2Fproj%2Fsession%2F11111111-2222-4333-8444-555555555555';

  it('a push is always shown, with the title, the body, a per-chat tag and the link in data', async () => {
    const w = loadPushWorker([]);
    await fire(w.handlers.push, { data: { json: () => ({ kind: 'question', title: 'Claude is asking', body: 'Which file?', conversationId: 'c1', url: LINK }) } });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0].title).toBe('Claude is asking');
    expect(w.shown[0].opts.body).toBe('Which file?');
    expect(w.shown[0].opts.tag).toBe('c1:question');
    expect(w.shown[0].opts.data.url).toBe(LINK);
    // Even an unreadable push shows something (iOS revokes a silent subscription).
    await fire(w.handlers.push, { data: { json: () => { throw new Error('bad'); } } });
    expect(w.shown).toHaveLength(2);
    expect(w.shown[1].opts.data.url).toBe('/');
  });

  it('a tap focuses an open app window and sends it to the chat; with none open it opens one there', async () => {
    const win = { url: 'https://phone.example.com/?vault=proj', focused: false, navigatedTo: null as string | null };
    const w = loadPushWorker([win]);
    let closed = false;
    await fire(w.handlers.notificationclick, { notification: { data: { url: LINK }, close: () => { closed = true; } } });
    expect(closed).toBe(true);
    expect(win.focused).toBe(true);
    expect(win.navigatedTo).toBe(LINK);
    expect(w.opened).toEqual([]);
    const cold = loadPushWorker([]);
    await fire(cold.handlers.notificationclick, { notification: { data: { url: LINK }, close: () => {} } });
    expect(cold.opened).toEqual([LINK]);
  });

  // Owner 2026-12-11: "bu bildirimlere tıkladığında ... duplicate session açıyor". The open app
  // lands the tap in place (no reload), as a tap on its row: the worker only asks it.
  it('an open app that takes the tap lands it in place: no reload, no new window', async () => {
    let got: unknown = null;
    const win = { url: 'https://phone.example.com/?vault=proj', focused: false, navigatedTo: null as string | null,
      land: (msg: unknown, port: MessagePort) => { got = msg; port.postMessage({ landed: true }); } };
    const w = loadPushWorker([win]);
    await fire(w.handlers.push, { data: { json: () => ({ kind: 'question', title: 'Super', body: 'Which?', conversationId: 'c1', url: LINK }) } });
    await fire(w.handlers.notificationclick, { notification: { data: w.shown[0].opts.data, close: () => {} } });
    expect(got).toEqual({ type: 'dc-land', url: LINK, kind: 'question' });
    expect(win.focused).toBe(true);
    expect(win.navigatedTo).toBeNull();
    expect(w.opened).toEqual([]);
  });

  it('an open app that never answers is sent there by navigation after the wait', async () => {
    const win = { url: 'https://phone.example.com/?vault=proj', focused: false, navigatedTo: null as string | null, land: () => { /* an old page: no listener */ } };
    const w = loadPushWorker([win]);
    await fire(w.handlers.notificationclick, { notification: { data: { url: LINK }, close: () => {} } });
    expect(win.navigatedTo).toBe(LINK);
  });

  it('a Threads notice opens its post, and two posts are two notices', async () => {
    const w = loadPushWorker([]);
    const post = (id: string) => `/?vault=proj#threads/post/${encodeURIComponent(`proj:scout:${id}`)}`;
    for (const id of ['a', 'b', 'b']) {
      await fire(w.handlers.push, { data: { json: () => ({ kind: 'thread', vault: 'proj', title: 'Scout', body: 'Needs you in Threads', url: post(id) }) } });
    }
    expect(w.shown.map((s) => (s.opts.data as { url: string }).url)).toEqual([post('a'), post('b'), post('b')]);
    expect(new Set(w.shown.map((s) => s.opts.tag)).size).toBe(2);
  });

  it('a tap only ever lands on this origin', () => {
    const o = 'https://phone.example.com';
    expect(swLandingUrl(LINK, o)).toBe(LINK);
    for (const bad of ['https://evil.example/x', '//evil.example/x', 'javascript:alert(1)', 42, null, '', '/.//evil.example', '/..//evil.example', '/a/..//evil.example/x', '/./\\evil.example']) expect(swLandingUrl(bad, o), String(bad)).toBe('/');
  });
});
