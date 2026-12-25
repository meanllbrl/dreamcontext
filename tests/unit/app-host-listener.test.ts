// app-sabit-pwa C4 (the App host listener and its one gate) and the widget rows (W-ROWS, W-HOST):
// G-HOST, G-REQ (the whole cross-site rule), Z1 and Z4 admission, G-RES (G2, G8, Z2's COOP drop),
// G1, sessionState's three answers and cutInvalid. Every outside dependency is a fake.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { createAppHostListener, type AppHostListener } from '../../src/server/shares/app-host-listener.js';
import { APP_DOOR_WORDS } from '../../src/server/shares/app-door.js';

const OFF_TEXT = APP_DOOR_WORDS.tr.offTitle;
import { guestUpstreamHeaders, type GuestContext } from '../../src/server/apps/gateway.js';

const SLUG = 'abcdefghij';
const host = (key: string) => `${SLUG}-${key}.dreamcontext.app`;

interface World {
  home: string; now: number; store: AppHostStore; live: Set<string>; stopped: Set<string>; exposed: Set<string>; kept: Set<string>;
  served: Array<{ hash: string; path: string; ctx: GuestContext; headers: http.IncomingHttpHeaders }>;
  upgrades: Array<{ hash: string; ctx: GuestContext; sock: Duplex }>;
  widget: Array<{ hash: string; ticket?: string; id?: string | null; img?: string }>;
  touched: string[];
  appHeaders: Record<string, string | string[]>;
  listener: AppHostListener;
}

let w: World;

beforeEach(async () => {
  const home = mkdtempSync(join(tmpdir(), 'dc-ahl-'));
  const partial = { home, now: Date.UTC(2026, 11, 3, 12), live: new Set<string>(), stopped: new Set<string>(), exposed: new Set<string>(), kept: new Set<string>(), served: [], upgrades: [], widget: [], touched: [], appHeaders: {} } as unknown as World;
  w = partial;
  w.store = new AppHostStore({ home: () => home, now: () => w.now });
  w.listener = createAppHostListener({
    store: w.store,
    liveHosts: () => w.live,
    macSlug: () => SLUG,
    probeNonce: () => 'nonce-1',
    stoppedByOwner: (h) => w.stopped.has(h),
    appExposed: (h) => w.exposed.has(h),
    deviceKept: (d) => w.kept.has(d),
    touchDevice: (d) => { w.touched.push(d); },
    appName: () => 'Yük İzleme',
    logoPath: () => null,
    defaultIcon: () => Buffer.from('PNG'),
    widgetSummary: (hash, req, res, id) => {
      w.widget.push(id ? { hash, id } : { hash });
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' });
      res.end(JSON.stringify({ v: 1, error: w.stopped.has(hash) ? { code: 'app_stopped' } : undefined }));
    },
    widgetImage: (hash, img, req, res) => {
      w.widget.push({ hash, img });
      req.resume();
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Set-Cookie': 'x=1', 'Cache-Control': 'public, max-age=3600' });
      res.end('JPEG');
    },
    widgetInstallPage: (hash, ticket, req, res) => {
      w.widget.push({ hash, ticket });
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<p>widget</p>');
    },
    serveGuest: async (hash, req, res, ctx) => {
      w.served.push({ hash, path: req.url ?? '', ctx, headers: req.headers });
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/html', ...w.appHeaders });
      res.end('APP');
    },
    upgradeGuest: (hash, _req, sock, _head, ctx) => {
      w.upgrades.push({ hash, ctx, sock });
      sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    },
    now: () => w.now,
    log: () => {},
  });
  await w.listener.start();
});

afterEach(async () => {
  await w.listener.close();
  rmSync(w.home, { recursive: true, force: true });
});

interface Res { status: number; headers: http.IncomingHttpHeaders; raw: string[]; text: string }
function send(opts: { host: string; path: string; method?: string; headers?: Record<string, string>; cf?: boolean; body?: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: opts.host, 'accept-language': 'tr-TR', ...(opts.cf === false ? {} : { 'cf-connecting-ip': '203.0.113.7' }), ...(opts.headers ?? {}) };
    const r = http.request({ host: '127.0.0.1', port: w.listener.port, method: opts.method ?? 'GET', path: opts.path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, raw: res.rawHeaders, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(opts.body);
  });
}

const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
const navFrom = (site: string) => ({ ...NAV, 'sec-fetch-site': site });
const FETCH = (site = 'same-origin') => ({ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'sec-fetch-site': site });
const cspLines = (r: Res) => r.raw.flatMap((v, i) => (i % 2 === 0 && v.toLowerCase() === 'content-security-policy' ? [r.raw[i + 1]] : []));

/** An App live on its host with an open share and one guest session; returns the cookie. */
function liveApp(hash = 'app1', access: 'view' | 'edit' = 'edit') {
  const key = w.store.ensureKey(hash);
  w.live.add(host(key));
  const share = w.store.openShare(key, { access, ai: false }).share!;
  const guest = w.store.mintSession(key, { kind: 'guest', label: 'iPhone · ilk 3 Ara' });
  return { key, h: host(key), origin: `https://${host(key)}`, token: share.token, cookie: `__Host-dcs=${guest.value}`, guest };
}

function ownerOf(key: string, hash: string, device = 'dev1') {
  w.kept.add(device);
  w.exposed.add(hash);
  const o = w.store.mintSession(key, { kind: 'owner', deviceId: device, label: 'iPhone · ilk 3 Ara' });
  return { cookie: `__Host-dcs=${o.value}`, session: o.session };
}

describe('G-HOST', () => {
  it('needs cf-connecting-ip and a live Host; a navigation gets the off page, a door navigation 303 /__share/off', async () => {
    const a = liveApp();
    expect((await send({ host: a.h, path: '/', cf: false, headers: { cookie: a.cookie } })).status).toBe(421);
    const other = await send({ host: host('zzzzzzzz'), path: '/', headers: NAV });
    expect(other.status).toBe(421);
    expect(other.text).toContain(OFF_TEXT);
    expect(other.headers['cache-control']).toBe('no-store');
    expect(cspLines(other)).toContain("frame-ancestors 'self'");
    const door = await send({ host: host('zzzzzzzz'), path: `/k/${a.token}`, headers: NAV });
    expect(door.status).toBe(303);
    expect(door.headers.location).toBe('/__share/off');
    expect(door.headers['referrer-policy']).toBe('no-referrer');
    expect((await send({ host: host('zzzzzzzz'), path: '/data', headers: FETCH() })).status).toBe(421);
    expect(w.served).toEqual([]);
  });

  it('answers the probe with the keeper nonce', async () => {
    const a = liveApp();
    const r = await send({ host: a.h, path: '/__share/probe' });
    expect(r.status).toBe(204);
    expect(r.headers['x-dc-share-probe'] ?? Object.values(r.headers).join()).toContain('nonce-1');
  });
});

describe('G1: an App host serves only its own App', () => {
  it('dashboard, hands-free and another App\'s paths without a session get the closed page; nothing reaches a gateway', async () => {
    const a = liveApp();
    const b = liveApp('app2');
    for (const p of ['/api/vaults', '/api/handsfree/status', '/__dc/api/tasks', '/assets/index.js']) {
      const r = await send({ host: a.h, path: p, headers: navFrom('cross-site') });
      expect(r.status).toBe(401);
      expect(r.text).toContain('Bu paylaşım kapandı');
      expect((await send({ host: a.h, path: p, headers: FETCH() })).status).toBe(401);
    }
    // App B's cookie is not App A's session.
    expect((await send({ host: a.h, path: '/', headers: { ...navFrom('cross-site'), cookie: b.cookie } })).status).toBe(401);
    expect(w.served).toEqual([]);
    const ok = await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } });
    expect(ok.status).toBe(200);
    expect(w.served.map((s) => s.hash)).toEqual(['app1']);
  });
});

describe('G2: no other origin can act as, read or frame an App', () => {
  it('a backend echoing the Origin with credentials, fetched from App B: 403 and no Access-Control-Allow-* ever leaves', async () => {
    const a = liveApp();
    const b = liveApp('app2');
    w.appHeaders = { 'Access-Control-Allow-Origin': b.origin, 'Access-Control-Allow-Credentials': 'true' };
    const cross = await send({ host: a.h, path: '/api/me', headers: { ...FETCH('same-site'), origin: b.origin, cookie: a.cookie } });
    expect(cross.status).toBe(403);
    expect(Object.keys(cross.headers).filter((k) => k.startsWith('access-control-'))).toEqual([]);
    const same = await send({ host: a.h, path: '/api/me', headers: { ...FETCH(), origin: a.origin, cookie: a.cookie } });
    expect(same.status).toBe(200);
    expect(Object.keys(same.headers).filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });

  it('refuses a same-site script/img request with no Origin, a cross-site form POST navigation and Origin: null', async () => {
    const a = liveApp();
    expect((await send({ host: a.h, path: '/app.js', headers: { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script', 'sec-fetch-site': 'same-site', cookie: a.cookie } })).status).toBe(403);
    expect((await send({ host: a.h, path: '/save', method: 'POST', headers: { ...navFrom('cross-site'), origin: 'https://evil.example', cookie: a.cookie }, body: 'x=1' })).status).toBe(403);
    expect((await send({ host: a.h, path: '/save', method: 'POST', headers: { origin: 'null', cookie: a.cookie }, body: 'x=1' })).status).toBe(403);
    expect(w.served).toEqual([]);
  });

  it('admits a cross-site top-level GET navigation with the cookie', async () => {
    const a = liveApp();
    const r = await send({ host: a.h, path: '/', headers: { ...navFrom('cross-site'), cookie: a.cookie } });
    expect(r.status).toBe(200);
    expect(r.text).toBe('APP');
  });

  it('every answer carries frame-ancestors \'self\' beside the App\'s own CSP, untouched', async () => {
    const a = liveApp();
    w.appHeaders = { 'Content-Security-Policy': "default-src 'self'; script-src 'self'" };
    const r = await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } });
    expect(cspLines(r)).toEqual(["default-src 'self'; script-src 'self'", "frame-ancestors 'self'"]);
  });

  it('refuses an upgrade carrying another App\'s Origin', async () => {
    const a = liveApp();
    const b = liveApp('app2');
    const line = await rawUpgrade(a.h, { origin: b.origin, cookie: a.cookie });
    expect(line).toMatch(/^HTTP\/1\.1 403/);
    expect(w.upgrades).toEqual([]);
  });
});

describe('Z1, Z4 and the App answer\'s COOP', () => {
  it('a fetch or an iframe to a door path is 403 and mints nothing', async () => {
    const a = liveApp();
    const before = JSON.stringify(w.store.read(a.key));
    for (const p of [`/k/${a.token}`, '/__share/install', `/__share/open-once?link=https://${a.h}/k/${a.token}`, '/__share/login']) {
      expect((await send({ host: a.h, path: p, headers: { ...FETCH(), cookie: a.cookie } })).status).toBe(403);
      expect((await send({ host: a.h, path: p, headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin', cookie: a.cookie } })).status).toBe(403);
    }
    expect(JSON.stringify(w.store.read(a.key))).toBe(before);
  });

  it('a navigation our service worker forwards (mode navigate, dest empty: measured in Chromium and WebKit) reaches the door', async () => {
    const a = liveApp();
    const fwd = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin' };
    const link = await send({ host: a.h, path: `/k/${a.token}`, headers: fwd });
    expect(link.status).not.toBe(403);
    // The installed App's ticket POST, forwarded the same way, is the door's to judge (no ticket here: open-once).
    const post = await send({ host: a.h, path: '/__share/install', method: 'POST', headers: { ...fwd, origin: a.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'i=nosuchticket&s=1' });
    expect(post.status).toBe(303);
    expect(post.headers.location).toBe('/__share/open-once');
    // Still no door for a fetch(), nor for a frame the browser loads itself (a worker-forwarded frame
    // navigation arrives as dest empty and is let through: see isNavigation for why that holds no secret).
    expect((await send({ host: a.h, path: `/k/${a.token}`, headers: { ...FETCH() } })).status).toBe(403);
    expect((await send({ host: a.h, path: `/k/${a.token}`, headers: { ...fwd, 'sec-fetch-dest': 'iframe' } })).status).toBe(403);
  });

  it('refuses every service-worker script but ours', async () => {
    const a = liveApp();
    const sw = { 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'serviceworker', 'sec-fetch-site': 'same-origin', 'service-worker': 'script' };
    expect((await send({ host: a.h, path: '/sw.js', headers: { ...sw, cookie: a.cookie } })).status).toBe(403);
    const ours = await send({ host: a.h, path: '/__share/sw.js', headers: sw });
    expect(ours.status).toBe(200);
    expect(ours.headers['service-worker-allowed']).toBe('/');
    expect(ours.headers['cache-control']).toBe('no-cache, private');
  });

  it('drops an App answer\'s Cross-Origin-Opener-Policy', async () => {
    const a = liveApp();
    w.appHeaders = { 'Cross-Origin-Opener-Policy': 'same-origin' };
    const r = await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } });
    expect(r.headers['cross-origin-opener-policy']).toBeUndefined();
  });

  it('OPTIONS answers 204 with no CORS header', async () => {
    const a = liveApp();
    const r = await send({ host: a.h, path: '/x', method: 'OPTIONS', headers: { ...FETCH(), origin: a.origin } });
    expect(r.status).toBe(204);
    expect(Object.keys(r.headers).filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });
});

describe('G8: Cloudflare stores nothing from an App host', () => {
  it('forces private, no-store and drops CDN headers; an App\'s own private stays without public or s-maxage', async () => {
    const a = liveApp();
    const cases: Array<[Record<string, string>, string]> = [
      [{ 'Content-Type': 'application/pdf' }, 'private, no-store'],
      [{ 'Cache-Control': 'public, max-age=3600' }, 'private, no-store'],
      [{ 'CDN-Cache-Control': 'max-age=3600', 'Cloudflare-CDN-Cache-Control': 'max-age=60' }, 'private, no-store'],
      [{ 'Cache-Control': 'public, private, max-age=60, s-maxage=600' }, 'private, max-age=60'],
    ];
    for (const [headers, want] of cases) {
      w.appHeaders = headers;
      const r = await send({ host: a.h, path: '/doc.pdf', headers: { ...NAV, cookie: a.cookie } });
      expect(r.headers['cache-control']).toBe(want);
      expect(r.headers['cdn-cache-control']).toBeUndefined();
      expect(r.headers['cloudflare-cdn-cache-control']).toBeUndefined();
    }
  });
});

describe('sessionState: valid, paused, unknown', () => {
  it('guest: valid → paused at a close (off page / 403) → valid at reopen → unknown when revoked', async () => {
    const a = liveApp();
    expect(w.listener.sessionState(a.key, a.guest.session.idSha256)).toBe('valid');
    w.store.closeShare(a.key);
    expect(w.listener.sessionState(a.key, a.guest.session.idSha256)).toBe('paused');
    const off = await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } });
    expect(off.text).toContain(OFF_TEXT);
    expect((await send({ host: a.h, path: '/data', headers: { ...FETCH(), cookie: a.cookie } })).status).toBe(403);
    w.store.openShare(a.key, { access: 'edit', ai: false });
    expect((await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } })).text).toBe('APP');
    w.store.revokeChain(a.key, a.guest.session.chain);
    expect(w.listener.sessionState(a.key, a.guest.session.idSha256)).toBe('unknown');
    const gone = await send({ host: a.h, path: '/', headers: { ...navFrom('cross-site'), cookie: a.cookie } });
    expect(gone.text).toContain('Bu paylaşım kapandı');
    // A home-screen launch (Sec-Fetch-Site: none) gets the open-once page instead.
    expect((await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } })).text).toContain('Bu cihazda bu app henüz açılmadı');
    // The same launch forwarded by our service worker (mode navigate, dest empty, site same-origin): open-once too.
    const fwd = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin', cookie: a.cookie };
    expect((await send({ host: a.h, path: '/', headers: fwd })).text).toContain('Bu cihazda bu app henüz açılmadı');
    // A fetch (not a navigation) of a gone session stays refused.
    expect((await send({ host: a.h, path: '/', headers: { ...FETCH(), cookie: a.cookie } })).status).toBe(401);
  });

  it('owner: paused when the project is not exposed or the App is stopped, unknown when the device is not kept; touches the device', async () => {
    const a = liveApp();
    const o = ownerOf(a.key, 'app1');
    expect((await send({ host: a.h, path: '/', headers: { ...NAV, cookie: o.cookie } })).text).toBe('APP');
    expect(w.touched).toEqual(['dev1']);
    expect(w.served[0].ctx.access).toBe('edit');
    expect(w.served[0].ctx.cookiePrefix).toMatch(/^__Host-[a-z2-7]{10}\.$/);
    // Every page of the App links the door's manifest: a phone can install it from the page itself.
    expect(w.served[0].ctx.manifestHref).toBe('/__share/manifest.webmanifest');
    w.exposed.clear();
    expect(w.listener.sessionState(a.key, o.session.idSha256)).toBe('paused');
    w.exposed.add('app1');
    w.stopped.add('app1');
    expect(w.listener.sessionState(a.key, o.session.idSha256)).toBe('paused');
    w.stopped.clear();
    w.kept.clear();
    expect(w.listener.sessionState(a.key, o.session.idSha256)).toBe('unknown');
    expect(w.listener.sessionState(a.key, null)).toBe('unknown');
  });

  it('a guest is paused while the owner stopped the App', () => {
    const a = liveApp();
    w.stopped.add('app1');
    expect(w.listener.sessionState(a.key, a.guest.session.idSha256)).toBe('paused');
  });
});

function rawUpgrade(h: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(w.listener.port, '127.0.0.1');
    let got = '';
    s.on('data', (d) => { got += d.toString(); if (got.includes('\r\n\r\n')) resolve(got); });
    s.on('close', () => resolve(got));
    s.on('error', reject);
    const lines = ['GET /ws HTTP/1.1', `Host: ${h}`, 'cf-connecting-ip: 203.0.113.7', 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    s.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

function openSocket(h: string, headers: Record<string, string>): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(w.listener.port, '127.0.0.1');
    s.once('data', (d) => { if (d.toString().startsWith('HTTP/1.1 101')) resolve(s); else reject(new Error(d.toString())); });
    s.on('error', reject);
    const lines = ['GET /ws HTTP/1.1', `Host: ${h}`, 'cf-connecting-ip: 203.0.113.7', 'Upgrade: websocket', 'Connection: Upgrade'];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    s.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

const closed = (s: net.Socket) => new Promise<boolean>((r) => { if (s.destroyed) r(true); s.once('close', () => r(true)); setTimeout(() => r(false), 1000); });

describe('cutInvalid', () => {
  it('a close cuts the guest\'s WebSocket within 1 s while the owner\'s stays', async () => {
    const a = liveApp();
    const o = ownerOf(a.key, 'app1');
    const g = await openSocket(a.h, { origin: a.origin, cookie: a.cookie });
    const os = await openSocket(a.h, { origin: a.origin, cookie: o.cookie });
    w.store.closeShare(a.key);
    expect(w.listener.cutInvalid(a.key)).toBeGreaterThan(0);
    expect(await closed(g)).toBe(true);
    expect(os.destroyed).toBe(false);
    w.kept.clear();
    w.listener.cutInvalid(a.key);
    expect(await closed(os)).toBe(true);
  });

  it('an upgrade of a paused or unknown session never reaches the gateway', async () => {
    const a = liveApp();
    w.store.closeShare(a.key);
    expect(await rawUpgrade(a.h, { origin: a.origin, cookie: a.cookie })).toMatch(/^HTTP\/1\.1 403/);
    expect(await rawUpgrade(a.h, { origin: a.origin })).toMatch(/^HTTP\/1\.1 401/);
    expect(w.upgrades).toEqual([]);
  });
});

describe('W-ROWS and W-HOST (the widget on the App host)', () => {
  it('the summary is reached with no session cookie, never reaches the gateway and sets no cookie', async () => {
    const a = liveApp();
    const r = await send({ host: a.h, path: '/__widget/summary.json', headers: { authorization: 'Bearer k' } });
    expect(r.status).toBe(200);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(w.widget).toEqual([{ hash: 'app1' }]);
    expect(w.served).toEqual([]);
  });

  it('a cross-site browser fetch of the summary is 403', async () => {
    const a = liveApp();
    expect((await send({ host: a.h, path: '/__widget/summary.json', headers: { ...FETCH('same-site'), authorization: 'Bearer k' } })).status).toBe(403);
    expect(w.widget).toEqual([]);
  });

  it('a widget-only (stopped) host serves the summary with app_stopped, the off page at /, 303 /__share/off at /k/', async () => {
    const a = liveApp();
    w.stopped.add('app1');
    const r = await send({ host: a.h, path: '/__widget/summary.json', headers: { authorization: 'Bearer k' } });
    expect(JSON.parse(r.text).error.code).toBe('app_stopped');
    const root = await send({ host: a.h, path: '/', headers: { ...NAV, cookie: a.cookie } });
    expect(root.status).toBe(421);
    expect(root.text).toContain(OFF_TEXT);
    const k = await send({ host: a.h, path: `/k/${a.token}`, headers: NAV });
    expect(k.status).toBe(303);
    expect(k.headers.location).toBe('/__share/off');
    expect(w.served).toEqual([]);
  });

  it('widget-coklu-gorsel D2: /__widget/<id>.json and /__widget/img/<sha16>.jpg reach the service with no cookie, no-store; anything else under /__widget/ is 404', async () => {
    const a = liveApp();
    const one = await send({ host: a.h, path: '/__widget/kilo.json', headers: { authorization: 'Bearer k' } });
    expect(one.status).toBe(200);
    expect(one.headers['set-cookie']).toBeUndefined();
    const img = await send({ host: a.h, path: '/__widget/img/0123456789abcdef.jpg', headers: { authorization: 'Bearer k' } });
    expect(img.status).toBe(200);
    expect(img.headers['set-cookie']).toBeUndefined();
    expect(img.headers['cache-control']).toBe('no-store');
    expect(w.widget).toEqual([{ hash: 'app1', id: 'kilo' }, { hash: 'app1', img: '0123456789abcdef.jpg' }]);
    for (const path of ['/__widget/Kilo.json', '/__widget/../x.json', '/__widget/img/x.jpg', '/__widget/img/0123456789abcdef.png', '/__widget/a/b.json', '/__widget/install.json']) {
      expect((await send({ host: a.h, path, headers: { authorization: 'Bearer k' } })).status).toBe(404);
    }
    expect(w.widget).toHaveLength(2);
    expect(w.served).toEqual([]);
  });

  it('/__widget/install is a door document: a fetch is 403, a navigation reaches the page with Z2 headers', async () => {
    const a = liveApp();
    const t = 'a'.repeat(32);
    expect((await send({ host: a.h, path: `/__widget/install?t=${t}`, headers: FETCH() })).status).toBe(403);
    const r = await send({ host: a.h, path: `/__widget/install?t=${t}`, headers: NAV });
    expect(r.status).toBe(200);
    expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(r.headers['referrer-policy']).toBe('strict-origin');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(w.widget).toEqual([{ hash: 'app1', ticket: t }]);
  });
});

describe('Z5: the upstream never sees the door', () => {
  it('drops a Referer whose path is a door path, keeps an App one', () => {
    const origin = 'https://abcdefghij-abcdefgh.dreamcontext.app';
    const base = { origin, cookiePrefix: '__Host-x.' };
    expect(guestUpstreamHeaders({ referer: `${origin}/k/${'a'.repeat(43)}` }, base, 4000, 's').referer).toBeUndefined();
    expect(guestUpstreamHeaders({ referer: `${origin}/__share/install?i=x` }, base, 4000, 's').referer).toBeUndefined();
    expect(guestUpstreamHeaders({ referer: `${origin}/page` }, base, 4000, 's').referer).toBe('http://127.0.0.1:4000/page');
  });
});
