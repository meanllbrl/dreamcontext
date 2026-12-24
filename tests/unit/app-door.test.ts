// app-sabit-pwa C6 (the door on an App's fixed host), D8, D16, D19 Z2/Z3, G3 and G5: no re-ask and
// no new chain on a Lax cookie, the four install branches, the three mint sites and no other, two
// live tickets per chain, relaunch 303 /, paused never shown as lost, door headers, the password
// round-trip at /k/<token>, open-once, the manifest and icons, the worker, and the one inline
// script that strips only at an exit. Driven through the real listener with fake deps.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import vm from 'node:vm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppHostStore, shareVerifier } from '../../src/server/shares/app-hosts.js';
import { createAppHostListener, type AppHostListener } from '../../src/server/shares/app-host-listener.js';
import { APP_DOOR_WORDS, DOOR_SCRIPT, SW_SCRIPTS } from '../../src/server/shares/app-door.js';
import { encodePng } from '../../src/lib/apps/png.js';

const SLUG = 'abcdefghij';
const OFF_TEXT = APP_DOOR_WORDS.tr.offTitle;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const INSTAGRAM = `${IPHONE} Instagram 300.0`;

let home: string;
let now: number;
let store: AppHostStore;
let listener: AppHostListener;
let kept: Set<string>;
let exposed: Set<string>;
let stopped: Set<string>;
let served: string[];
let resized: Array<{ src: string; size: number }>;
let logo: string | null;
/** A real picture for the resize to answer with (null: the `LOGO<size>` stand-in). */
let picture: ((size: number) => Buffer) | null;
/** The default icon: one buffer for every App, as in the server. */
let fallback: Buffer;

beforeEach(async () => {
  picture = null;
  fallback = Buffer.from('DEFAULT');
  home = mkdtempSync(join(tmpdir(), 'dc-door-'));
  now = Date.UTC(2026, 11, 3, 12);
  kept = new Set();
  exposed = new Set();
  stopped = new Set();
  served = [];
  resized = [];
  logo = null;
  store = new AppHostStore({ home: () => home, now: () => now });
  listener = createAppHostListener({
    store,
    liveHosts: () => new Set(store.list().map((r) => `${SLUG}-${r.key}.dreamcontext.app`)),
    macSlug: () => SLUG,
    probeNonce: () => 'n',
    stoppedByOwner: (h) => stopped.has(h),
    appExposed: (h) => exposed.has(h),
    deviceKept: (d) => kept.has(d),
    touchDevice: () => {},
    appName: () => 'Yük İzleme',
    logoPath: () => logo,
    defaultIcon: () => fallback,
    resize: async (src, size) => { resized.push({ src, size }); return picture ? picture(size) : Buffer.from(`LOGO${size}`); },
    widgetSummary: (_h, req, res) => { req.resume(); res.writeHead(404); res.end(); },
    widgetImage: (_h, _n, req, res) => { req.resume(); res.writeHead(404); res.end(); },
    widgetInstallPage: (_h, _t, req, res) => { req.resume(); res.writeHead(410); res.end(); },
    serveGuest: async (_h, req, res) => { served.push(req.url ?? ''); req.resume(); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('APP'); },
    upgradeGuest: (_h, _r, sock) => { sock.destroy(); },
    now: () => now,
    log: () => {},
  });
  await listener.start();
});

afterEach(async () => {
  await listener.close();
  rmSync(home, { recursive: true, force: true });
});

interface Res { status: number; headers: http.IncomingHttpHeaders; text: string; cookies: string[] }
interface App { key: string; h: string; origin: string; token: string }

function app(hash = 'app1'): App {
  const key = store.ensureKey(hash);
  const token = store.openShare(key, { access: 'edit', ai: false }).share!.token;
  return { key, h: `${SLUG}-${key}.dreamcontext.app`, origin: `https://${SLUG}-${key}.dreamcontext.app`, token };
}

const NAV = (site = 'none') => ({ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': site });

function send(a: App, path: string, o: { method?: string; ua?: string; cookie?: string; site?: string; headers?: Record<string, string>; body?: string; ip?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      host: a.h, 'accept-language': 'tr-TR', 'cf-connecting-ip': o.ip ?? '203.0.113.7', 'user-agent': o.ua ?? DESKTOP, ...NAV(o.site ?? 'none'),
      ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded', origin: a.origin } : {}), ...(o.headers ?? {}),
    };
    const r = http.request({ host: '127.0.0.1', port: listener.port, method: o.method ?? 'GET', path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'),
        cookies: ([] as string[]).concat(res.headers['set-cookie'] ?? []),
      }));
    });
    r.on('error', reject);
    r.end(o.body);
  });
}

const cookieFrom = (r: Res, name = '__Host-dcs'): string => {
  const line = r.cookies.find((c) => c.startsWith(`${name}=`));
  if (!line) throw new Error(`no ${name} cookie`);
  return line.split(';')[0];
};
const ticketOf = (loc: string | undefined): string => /[?&]i=([A-Za-z0-9_-]{43})/.exec(loc ?? '')![1];
const tickets = (a: App) => store.read(a.key)!.tickets.length;
const sessions = (a: App) => store.read(a.key)!.sessions;

/** A guest who opened the link on an iPhone (rule a): their Safari cookie and the install ticket. */
async function guestOnPhone(a: App) {
  const r = await send(a, `/k/${a.token}`, { ua: IPHONE, site: 'cross-site' });
  expect(r.status).toBe(303);
  return { cookie: cookieFrom(r), ticket: ticketOf(r.headers.location), res: r };
}

/** The owner's "Telefonda aç": an owner-open ticket of a kept device on an exposed App. */
function ownerOpen(a: App, hash = 'app1', device = 'dev1'): string {
  kept.add(device);
  exposed.add(hash);
  return store.mintOwnerOpen(a.key, device);
}

describe('D16: coming back through the link never re-asks', () => {
  it('a desktop visit bounces to / with a SameSite=Lax host-only cookie; a cross-site return makes no new session or chain', async () => {
    const a = app();
    const first = await send(a, `/k/${a.token}`, { site: 'cross-site' });
    expect(first.status).toBe(303);
    expect(first.headers.location).toBe('/');
    const line = first.cookies.find((c) => c.startsWith('__Host-dcs='))!;
    expect(line).toMatch(/; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+$/);
    expect(line).not.toMatch(/Domain/i);
    const cookie = cookieFrom(first);
    expect(tickets(a)).toBe(0);
    const again = await send(a, `/k/${a.token}`, { site: 'cross-site', cookie });
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe('/');
    expect(again.cookies).toEqual([]);
    expect(sessions(a)).toHaveLength(1);
    expect((await send(a, '/', { site: 'cross-site', cookie })).text).toBe('APP');
  });

  it('a mobile guest gets rule (a) then rule (b): a fresh ticket of the SAME chain, never a new session', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    expect(g.res.headers.location).toMatch(/^\/__share\/install\?i=/);
    const chain = sessions(a)[0].chain;
    const back = await send(a, `/k/${a.token}`, { ua: IPHONE, site: 'cross-site', cookie: g.cookie });
    expect(back.headers.location).toMatch(/^\/__share\/install\?i=/);
    expect(back.cookies).toEqual([]);
    expect(sessions(a)).toHaveLength(1);
    expect(store.read(a.key)!.tickets.map((t) => t.chain)).toEqual([chain, chain]);
  });

  it('an owner session at /k/ bounces to / and mints nothing', async () => {
    const a = app();
    ownerOpen(a);
    const o = store.mintSession(a.key, { kind: 'owner', deviceId: 'dev1', label: 'x' });
    const before = tickets(a);
    const r = await send(a, `/k/${a.token}`, { ua: IPHONE, cookie: `__Host-dcs=${o.value}` });
    expect(r.headers.location).toBe('/');
    expect(tickets(a)).toBe(before);
  });
});

describe('the four install branches', () => {
  it('1. an owner-open ticket: a page that posts it at once; the POST makes an owner session and an owner install ticket (rule c)', async () => {
    const a = app();
    const t = ownerOpen(a);
    const page = await send(a, `/__share/install?i=${t}`, { ua: IPHONE });
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-mode="auto"');
    expect(page.text).toContain('data-auto');
    expect(store.peekTicket(a.key, t)).not.toBeNull();
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${t}&s=0` });
    expect(post.status).toBe(303);
    const next = ticketOf(post.headers.location);
    expect(store.peekTicket(a.key, t)).toBeNull();
    const nt = store.peekTicket(a.key, next)!;
    expect(nt).toMatchObject({ kind: 'owner', purpose: 'install', deviceId: 'dev1' });
    const owner = sessions(a).find((s) => s.kind === 'owner')!;
    expect(owner.chain).toBe(nt.chain);
    expect(owner.deviceId).toBe('dev1');
  });

  it('an owner-open ticket of a device that is no longer kept opens nothing', async () => {
    const a = app();
    const t = ownerOpen(a);
    kept.clear();
    const r = await send(a, `/__share/install?i=${t}`, { ua: IPHONE });
    expect(r.headers.location).toBe('/__share/open-once');
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${t}` });
    expect(post.headers.location).toBe('/__share/open-once');
    expect(sessions(a)).toEqual([]);
  });

  it('2. an install ticket and no session: the install page; the standalone POST makes a sibling session in that jar', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const page = await send(a, `/__share/install?i=${g.ticket}`, { ua: IPHONE });
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-mode="install-post"');
    expect(page.text).toContain(`<link rel="manifest" href="/__share/manifest.webmanifest?i=${g.ticket}">`);
    expect(page.text).toContain(`apple-touch-icon" href="/__share/icon-180.png?i=${g.ticket}"`);
    expect(page.text).toContain('Önce ana ekrana ekle');
    expect(page.text).toContain('Bu sayfanın adresini kimseyle paylaşma');
    expect(page.text).toContain("Ana ekrana ekle görünmüyorsa: Safari'de aç");
    expect(page.text).not.toMatch(/<a\s/);
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}&s=1` });
    expect(post.headers.location).toBe('/');
    const sib = cookieFrom(post);
    expect(sib).not.toBe(g.cookie);
    const all = sessions(a);
    expect(all).toHaveLength(2);
    expect(new Set(all.map((s) => s.chain)).size).toBe(1);
    expect(all.find((s) => s.installed)).toBeTruthy();
    expect((await send(a, '/', { cookie: sib })).text).toBe('APP');
  });

  it('3. an install ticket with a valid session: the install page without a posting form', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const page = await send(a, `/__share/install?i=${g.ticket}`, { ua: IPHONE, cookie: g.cookie });
    expect(page.text).toContain('data-mode="install-session"');
    expect(page.text).toContain('id="use"');
    expect(page.text).not.toContain('name="i"');
    expect(store.peekTicket(a.key, g.ticket)).not.toBeNull();
  });

  it('4. anything else: a session → 303 /, paused → 303 /__share/off, none → 303 /__share/open-once; nothing minted', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}&s=1` });
    const before = tickets(a);
    // Every later launch: the saved start_url with a used ticket and a session in the jar.
    const relaunch = await send(a, `/__share/install?i=${g.ticket}`, { ua: IPHONE, cookie: g.cookie });
    expect(relaunch.status).toBe(303);
    expect(relaunch.headers.location).toBe('/');
    expect(relaunch.headers['referrer-policy']).toBe('no-referrer');
    expect((await send(a, '/__share/install', { cookie: g.cookie, site: 'same-origin' })).headers.location).toBe('/');
    expect((await send(a, '/__share/install', { site: 'same-origin' })).headers.location).toBe('/__share/open-once');
    store.closeShare(a.key);
    expect((await send(a, `/__share/install?i=${g.ticket}`, { cookie: g.cookie })).headers.location).toBe('/__share/off');
    expect(tickets(a)).toBe(before);
  });

  it('an owner session\'s same-origin navigation of /__share/install is 303 / with no ?i= and no ticket', async () => {
    const a = app();
    ownerOpen(a);
    const o = store.mintSession(a.key, { kind: 'owner', deviceId: 'dev1', label: 'x' });
    const before = tickets(a);
    const r = await send(a, '/__share/install', { site: 'same-origin', cookie: `__Host-dcs=${o.value}` });
    expect(r.headers.location).toBe('/');
    expect(tickets(a)).toBe(before);
  });
});

describe('the three mint sites and no other', () => {
  it('no GET of a page, the manifest, an icon, the worker, open-once or the token-free pages mints a ticket or a session', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const before = JSON.stringify(store.read(a.key)!.tickets);
    const nSessions = sessions(a).length;
    for (const p of [`/__share/install?i=${g.ticket}`, `/__share/manifest.webmanifest?i=${g.ticket}`, `/__share/icon-192.png?i=${g.ticket}`, '/__share/sw.js', '/__share/open-once', '/__share/off', '/__share/closed', '/__share/busy', '/']) {
      await send(a, p, { ua: IPHONE, cookie: g.cookie, site: 'same-origin' });
    }
    expect(JSON.stringify(store.read(a.key)!.tickets)).toBe(before);
    expect(sessions(a)).toHaveLength(nSessions);
  });

  it('a third ticket on one chain drops the oldest and the second stays usable', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    now += 1;
    const t2 = ticketOf((await send(a, `/k/${a.token}`, { ua: IPHONE, cookie: g.cookie })).headers.location);
    now += 1;
    await send(a, `/k/${a.token}`, { ua: IPHONE, cookie: g.cookie });
    expect(store.peekTicket(a.key, g.ticket)).toBeNull();
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${t2}&s=1` });
    expect(post.headers.location).toBe('/');
  });

  it('a used ticket posted again lands on open-once', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}` });
    const again = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}` });
    expect(again.headers.location).toBe('/__share/open-once');
  });

  it('junk install POSTs (no live ticket) from many addresses never spend the App\'s mint slots (G7): a real visit still gets in', async () => {
    const a = app();
    for (let n = 0; n < 4; n++) {
      for (let i = 0; i < 30; i++) {
        const r = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: 'i=junk', ip: `198.51.100.${n + 1}` });
        expect(r.headers.location).toBe('/__share/open-once');
      }
    }
    // 120 junk POSTs > MINT_PER_SHARE_MINUTE (60): the App's slots are still there.
    const g = await guestOnPhone(a);
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}&s=1` });
    expect(post.headers.location).toBe('/');
  });
});

describe('one link, every device (2026-12-08: phone in, tablet got the closed page)', () => {
  it('a phone and then a tablet (Safari\'s desktop User-Agent), two cookie jars, both get in; the token is chat-safe', async () => {
    const a = app();
    expect(a.token).toMatch(/^[A-Za-z0-9]{43}$/);
    const phone = await guestOnPhone(a);
    const use = await send(a, `/__share/install?i=${phone.ticket}`, { ua: IPHONE, site: 'same-origin', cookie: phone.cookie });
    expect(use.status).toBe(200);
    expect((await send(a, '/', { ua: IPHONE, site: 'same-origin', cookie: phone.cookie })).text).toBe('APP');
    // The tablet: another address, no cookie, the same link, after the phone.
    const tab = await send(a, `/k/${a.token}`, { ua: DESKTOP, site: 'cross-site', ip: '198.51.100.9' });
    expect(tab.status).toBe(303);
    expect(tab.headers.location).toBe('/');
    const tabCookie = cookieFrom(tab);
    expect(tabCookie).not.toBe(phone.cookie);
    expect((await send(a, '/', { ua: DESKTOP, site: 'cross-site', cookie: tabCookie, ip: '198.51.100.9' })).text).toBe('APP');
    // And the phone is still in.
    expect((await send(a, '/', { ua: IPHONE, site: 'same-origin', cookie: phone.cookie })).text).toBe('APP');
    expect(sessions(a).filter((s) => s.kind === 'guest')).toHaveLength(2);
  });

  it('closing the link closes it on both devices; a third device sees the closed page', async () => {
    const a = app();
    const phone = await guestOnPhone(a);
    const tab = cookieFrom(await send(a, `/k/${a.token}`, { site: 'cross-site', ip: '198.51.100.9' }));
    store.closeShare(a.key);
    for (const cookie of [phone.cookie, tab]) {
      const r = await send(a, '/', { site: 'same-origin', cookie });
      expect(r.text).not.toBe('APP');
      expect(r.text).toContain(OFF_TEXT);
    }
    const third = await send(a, `/k/${a.token}`, { site: 'cross-site', ip: '192.0.2.4' });
    expect(third.headers.location).toBe('/__share/closed');
    expect(served).toEqual([]);
  });

  it('with a password both devices still need it, each on its own', async () => {
    const a = app();
    store.updateShare(a.key, { passwordVerifier: await shareVerifier('a long secret pw') });
    for (const ip of ['203.0.113.7', '198.51.100.9']) {
      const page = await send(a, `/k/${a.token}`, { site: 'cross-site', ip });
      expect(page.status).toBe(200);
      expect(page.text).toContain('Şifre');
      expect(page.cookies.some((c) => c.startsWith('__Host-dcs='))).toBe(false);
      const ticket = cookieFrom(page, '__Host-dct');
      const ok = await send(a, '/__share/login', { method: 'POST', site: 'same-origin', cookie: ticket, body: 'p=a+long+secret+pw', ip });
      expect(ok.status).toBe(303);
      expect((await send(a, '/', { site: 'same-origin', cookie: cookieFrom(ok), ip })).text).toBe('APP');
    }
  });
});

describe('G3: a paused session is never shown as lost', () => {
  it('closed share: the installed guest sees the off page, reopen opens the App; a revoked chain sees open-once', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${g.ticket}&s=1` });
    const installed = cookieFrom(post);
    store.closeShare(a.key);
    const launch = await send(a, `/__share/install?i=${g.ticket}`, { cookie: installed });
    expect(launch.headers.location).toBe('/__share/off');
    const off = await send(a, '/', { cookie: installed });
    expect(off.text).toContain(OFF_TEXT);
    expect(off.text).not.toContain('henüz açılmadı');
    store.openShare(a.key, { access: 'edit', ai: false });
    expect((await send(a, `/__share/install?i=${g.ticket}`, { cookie: installed })).headers.location).toBe('/');
    expect((await send(a, '/', { cookie: installed })).text).toBe('APP');
    store.revokeChain(a.key, sessions(a)[0].chain);
    expect((await send(a, `/__share/install?i=${g.ticket}`, { cookie: installed })).headers.location).toBe('/__share/open-once');
  });

  it('owner Stop with a share open: the owner\'s navigation gets the off page', async () => {
    const a = app();
    ownerOpen(a);
    const o = store.mintSession(a.key, { kind: 'owner', deviceId: 'dev1', label: 'x' });
    expect((await send(a, '/', { cookie: `__Host-dcs=${o.value}` })).text).toBe('APP');
    stopped.add('app1');
    const r = await send(a, '/', { cookie: `__Host-dcs=${o.value}` });
    expect(r.text).toContain(OFF_TEXT);
  });
});

describe('/k/<token>: Z3 and the password', () => {
  it('closed, unknown, renewed-away, paused and busy all 303 to a token-free page (one shape, no oracle)', async () => {
    const a = app();
    const unknown = await send(a, `/k/${'A'.repeat(43)}`);
    expect(unknown.status).toBe(303);
    expect(unknown.headers.location).toBe('/__share/closed');
    const g = await guestOnPhone(a);
    store.closeShare(a.key);
    expect((await send(a, `/k/${a.token}`)).headers.location).toBe('/__share/closed');
    expect((await send(a, `/k/${a.token}`, { cookie: g.cookie })).headers.location).toBe('/__share/off');
    store.openShare(a.key, { access: 'edit', ai: false });
    const old = a.token;
    store.renew(a.key);
    expect((await send(a, `/k/${old}`)).headers.location).toBe('/__share/closed');
    const fresh = store.read(a.key)!.share!.token;
    let busy: Res | null = null;
    for (let i = 0; i < 40 && !busy; i++) {
      const r = await send(a, `/k/${fresh}`, { ip: '198.51.100.9' });
      if (r.headers.location === '/__share/busy') busy = r;
    }
    expect(busy?.status).toBe(303);
    expect(busy?.headers['referrer-policy']).toBe('no-referrer');
  });

  it('a wrong password answers 303 /k/<token> and the page shows its error from the ticket; the right one bounces', async () => {
    const a = app();
    store.updateShare(a.key, { passwordVerifier: await shareVerifier('doğru şifre 123') });
    const page = await send(a, `/k/${a.token}`, { site: 'cross-site' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-mode="password"');
    expect(page.text).toContain('data-strip="/__share/login"');
    const dct = cookieFrom(page, '__Host-dct');
    const wrong = await send(a, '/__share/login', { method: 'POST', site: 'same-origin', cookie: dct, body: 'p=yanlis' });
    expect(wrong.status).toBe(303);
    expect(wrong.headers.location).toBe(`/k/${a.token}`);
    expect(wrong.headers['referrer-policy']).toBe('no-referrer');
    const shown = await send(a, `/k/${a.token}`, { cookie: dct });
    expect(shown.text).toContain('Şifre yanlış.');
    expect(shown.cookies).toEqual([]);
    const right = await send(a, '/__share/login', { method: 'POST', site: 'same-origin', cookie: dct, body: `p=${encodeURIComponent('doğru şifre 123')}` });
    expect(right.status).toBe(303);
    expect(right.headers.location).toBe('/');
    expect(right.cookies.some((c) => c.startsWith('__Host-dct=;'))).toBe(true);
    expect((await send(a, '/', { cookie: cookieFrom(right) })).text).toBe('APP');
  });
});

describe('the door in a phone that is not Turkish', () => {
  it('password, its error (worded by the request that shows it), install and closed pages are English', async () => {
    const a = app();
    store.updateShare(a.key, { passwordVerifier: await shareVerifier('a long secret pw') });
    const en = { 'accept-language': 'en-US,en;q=0.9,tr;q=0.8' };
    const page = await send(a, `/k/${a.token}`, { site: 'cross-site', headers: en });
    expect(page.text).toContain('<html lang="en">');
    expect(page.text).toContain('This app was shared with you.');
    const dct = cookieFrom(page, '__Host-dct');
    await send(a, '/__share/login', { method: 'POST', site: 'same-origin', cookie: dct, body: 'p=no', headers: en });
    const shown = await send(a, `/k/${a.token}`, { cookie: dct, headers: en });
    expect(shown.text).toContain('Wrong password.');
    const g = store.mintSession(a.key, { kind: 'guest', label: 'x' });
    const t = store.mintTicket(a.key, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    const install = await send(a, `/__share/install?i=${t}`, { ua: INSTAGRAM, headers: en });
    expect(install.text).toContain('Add it to your Home Screen first');
    const closed = await send(a, '/__share/closed', { headers: en });
    expect(closed.text).toContain('This share is closed');
    for (const r of [page, shown, install, closed]) {
      expect(r.text.replace('Yük İzleme', '').replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, '').replaceAll('Yük İzleme', '')).not.toMatch(/[çğışöüÇĞİŞÖÜ]/);
    }
  });
});

describe('Z2: door headers', () => {
  it('every door document has COOP same-origin, frame-ancestors \'none\' and strict-origin; every door 303 no-referrer', async () => {
    const a = app();
    store.updateShare(a.key, { passwordVerifier: await shareVerifier('doğru şifre 123') });
    const g = store.mintSession(a.key, { kind: 'guest', label: 'x' });
    const t = store.mintTicket(a.key, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    const docs = [`/k/${a.token}`, `/__share/install?i=${t}`, '/__share/open-once', '/__share/off', '/__share/closed', '/__share/busy'];
    for (const p of docs) {
      const r = await send(a, p, { ua: IPHONE });
      expect(r.status, p).not.toBe(303);
      expect(r.headers['cross-origin-opener-policy'], p).toBe('same-origin');
      expect(String(r.headers['content-security-policy']), p).toContain("frame-ancestors 'none'");
      expect(r.headers['referrer-policy'], p).toBe('strict-origin');
      expect(r.text, p).toContain('<meta name="referrer" content="strict-origin">');
      expect(r.text).not.toContain('no-referrer');
      expect(r.headers['cache-control']).toBe('no-store');
    }
    const bounce = await send(a, '/__share/install', { cookie: `__Host-dcs=${g.value}`, site: 'same-origin' });
    expect(bounce.headers['referrer-policy']).toBe('no-referrer');
  });
});

const MANIFEST = { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'manifest', 'sec-fetch-site': 'same-origin' };
const homeOf = (m: { start_url: string }): string => /[?&]h=([^&]+)$/.exec(m.start_url)![1];
const DAY = 24 * 60 * 60_000;

/** The installed App's start_url, as the manifest of the install page names it. */
async function startUrl(a: App, ticket: string): Promise<string> {
  return JSON.parse((await send(a, `/__share/manifest.webmanifest?i=${ticket}`, { headers: MANIFEST })).text).start_url;
}

/** A home-screen launch in a jar of its own (no cookie): GET the start_url, then the auto POST. */
async function launch(a: App, start: string, cookie?: string) {
  const get = await send(a, start, { ua: IPHONE, cookie });
  const h = /name="h" value="([^"]+)"/.exec(get.text)?.[1];
  const post = h ? await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `h=${encodeURIComponent(h)}&s=1` }) : null;
  return { get, post };
}

describe('the home-screen launch (owner 2026-12-10: no link to paste, every time)', () => {
  it('a guest\'s installed App opens straight in a fresh jar, days after the install ticket is gone', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const start = await startUrl(a, g.ticket);
    now += 3 * DAY; // the guest install ticket (a day) is long gone
    const { get, post } = await launch(a, start);
    expect(get.status).toBe(200);
    expect(get.text).toContain('data-mode="auto"');
    expect(get.text).not.toContain('Bağlantı');
    expect(post!.status).toBe(303);
    expect(post!.headers.location).toBe('/');
    const cookie = cookieFrom(post!);
    const ss = sessions(a);
    expect(ss).toHaveLength(2);
    expect(new Set(ss.map((s) => s.chain)).size).toBe(1);
    expect(ss.some((s) => s.installed)).toBe(true);
    // Next launch, the jar kept its cookie: straight to the App.
    const again = await send(a, start, { ua: IPHONE, cookie });
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe('/');
    expect((await send(a, '/', { ua: IPHONE, cookie })).text).toBe('APP');
  });

  it('the owner\'s installed App opens straight in after the hour-long install ticket, while the device is kept', async () => {
    const a = app();
    const t = ownerOpen(a);
    const post = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `i=${t}&s=0` });
    const start = await startUrl(a, ticketOf(post.headers.location));
    now += 2 * DAY;
    const ok = await launch(a, start);
    expect(ok.post!.headers.location).toBe('/');
    expect(sessions(a).every((s) => s.kind === 'owner' && s.deviceId === 'dev1')).toBe(true);
    kept.delete('dev1');
    const gone = await launch(a, start);
    expect(gone.get.headers.location).toBe('/__share/open-once');
    expect(gone.post).toBeNull();
  });

  it('a renewed link, a removed device chain or a forged token gets no session', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const start = await startUrl(a, g.ticket);
    const h = /h=(.+)$/.exec(start)![1];
    const forged = `${h.slice(0, -2)}${h.endsWith('AA') ? 'BB' : 'AA'}`;
    expect((await send(a, `/__share/install?h=${forged}`, { ua: IPHONE })).headers.location).toBe('/__share/open-once');
    const bad = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'same-origin', body: `h=${forged}&s=1` });
    expect(bad.headers.location).toBe('/__share/open-once');
    store.revokeChain(a.key, sessions(a)[0].chain);
    expect((await launch(a, start)).get.headers.location).toBe('/__share/open-once');
    const b = app('app2');
    const g2 = await guestOnPhone(b);
    const start2 = await startUrl(b, g2.ticket);
    store.renew(b.key);
    expect((await launch(b, start2)).get.headers.location).toBe('/__share/open-once');
  });

  it('a POST of a home token from another origin is refused', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const h = /h=(.+)$/.exec(await startUrl(a, g.ticket))![1];
    const r = await send(a, '/__share/install', { method: 'POST', ua: IPHONE, site: 'cross-site', body: `h=${h}&s=1`, headers: { origin: 'https://evil.example' } });
    expect(r.headers.location).not.toBe('/');
    expect(r.cookies).toEqual([]);
    expect(sessions(a)).toHaveLength(1);
  });
});

describe('manifest, icons, worker and open-once', () => {
  it('a live ticket or a session gets the App\'s manifest whose URLs carry the chain\'s home token; none gets the generic one', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const m = JSON.parse((await send(a, `/__share/manifest.webmanifest?i=${g.ticket}`, { headers: MANIFEST })).text);
    const h = homeOf(m);
    expect(h.startsWith(`${sessions(a)[0].chain}.`)).toBe(true);
    expect(m).toMatchObject({ id: '/', name: 'Yük İzleme', start_url: `/__share/install?h=${h}`, scope: '/', display: 'standalone' });
    expect(m.icons.every((i: { src: string }) => i.src.endsWith(`?h=${h}`))).toBe(true);
    // The same chain's token from the session alone, and stable.
    expect(homeOf(JSON.parse((await send(a, '/__share/manifest.webmanifest', { cookie: g.cookie, headers: MANIFEST })).text))).toBe(h);
    const generic = JSON.parse((await send(a, '/__share/manifest.webmanifest', { headers: MANIFEST })).text);
    expect(generic).toMatchObject({ name: 'dreamcontext', start_url: '/' });
  });

  it('an icon is the App\'s logo with or without a session (iOS fetches it cookie-free), the dreamcontext icon when it has none', async () => {
    const a = app();
    logo = '/fake/logo.png';
    const g = await guestOnPhone(a);
    const img = { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image', 'sec-fetch-site': 'same-origin' };
    expect((await send(a, `/__share/icon-180.png?i=${g.ticket}`, { headers: img })).text).toBe('LOGO180');
    expect((await send(a, '/__share/icon-512.png', { cookie: g.cookie, headers: img })).text).toBe('LOGO512');
    expect((await send(a, '/__share/icon-192.png', { headers: img })).text).toBe('LOGO192');
    expect(resized).toEqual([{ src: '/fake/logo.png', size: 180 }, { src: '/fake/logo.png', size: 512 }, { src: '/fake/logo.png', size: 192 }]);
    logo = null;
    expect((await send(a, '/__share/icon-192.png', { headers: img })).text).toBe('DEFAULT');
  });

  it('a see-through logo is cut for iOS from its 512 resize; Android\'s 192 is served as it is', async () => {
    const a = app();
    logo = '/fake/logo.png';
    picture = (n) => {
      const data = Buffer.alloc(n * n * 4);
      for (let y = Math.floor(n / 8); y < n - n / 8; y++) for (let x = Math.floor(n / 8); x < n - n / 8; x++) data.set([10, 120, 200, 255], (y * n + x) * 4);
      return encodePng({ width: n, height: n, data });
    };
    for (const p of ['/__share/icon-180.png', '/apple-touch-icon.png', '/__share/icon-192.png']) expect((await send(a, p)).status).toBe(200);
    expect(resized.map((r) => r.size)).toEqual([180, 512, 192]);
  });

  it('a failed 180 resize never puts one App\'s logo into the default icon every other App shows', async () => {
    const a = app();
    const b = app('app2');
    const tile = (n: number, rgb: number[]): Buffer => {
      const data = Buffer.alloc(n * n * 4);
      for (let y = 2; y < n - 2; y++) for (let x = 2; x < n - 2; x++) data.set([...rgb, 255], (y * n + x) * 4);
      return encodePng({ width: n, height: n, data });
    };
    fallback = tile(64, [10, 120, 200]);
    picture = (n) => { if (n === 180) throw new Error('sips timed out'); return tile(64, [255, 0, 0]); };
    logo = '/fake/logo.png';
    await send(a, '/__share/icon-180.png');
    logo = null;
    const r = await send(b, '/__share/icon-180.png');
    expect(r.text).toBe((await send(a, '/__share/icon-180.png')).text);
    expect(resized.map((x) => x.size)).toEqual([180]);
  });

  it('the host-root apple-touch-icon is the App\'s 180 logo from the door, with or without a session, and never reaches the App', async () => {
    const a = app();
    logo = '/fake/logo.png';
    const g = await guestOnPhone(a);
    // iOS asks for these when the page it adds (the App's own page) has no apple-touch-icon tag.
    // iOS 26 tries the sized names first (measured in the Simulator), then the plain one.
    for (const p of ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/apple-touch-icon-120x120-precomposed.png', '/apple-touch-icon-180x180.png']) {
      for (const o of [{}, { cookie: g.cookie }, { headers: { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image', 'sec-fetch-site': 'same-origin' } }]) {
        const r = await send(a, p, o);
        expect(r.status).toBe(200);
        expect(r.headers['content-type']).toBe('image/png');
        expect(r.text).toBe('LOGO180');
        expect(r.cookies).toEqual([]);
      }
    }
    expect(served).toEqual([]);
    expect(sessions(a)).toHaveLength(1);
    // Twelve cookie-free fetches, one resize: an open icon never becomes a burst of sips processes.
    expect(resized).toEqual([{ src: '/fake/logo.png', size: 180 }]);
    // Any other root path is still the App's (with a session) and nothing without one.
    expect((await send(a, '/apple-touch-icon.png.bak', { cookie: g.cookie })).text).toBe('APP');
    expect((await send(a, '/apple-touch-icon-x.png')).headers['content-type']).not.toBe('image/png');
  });

  it('the worker keeps nothing in Cache Storage, has no message handler or clients call, and redirects failed door navigations', () => {
    expect(SW_SCRIPTS.tr).not.toContain('caches.');
    expect(SW_SCRIPTS.tr).not.toContain("'message'");
    expect(SW_SCRIPTS.tr).not.toContain('clients');
    expect(SW_SCRIPTS.tr).toContain("Response.redirect(new URL('/__share/off'");
    expect(SW_SCRIPTS.tr).toContain(OFF_TEXT);
    expect(SW_SCRIPTS.tr).toContain('Yeniden dene');
  });

  it('open-once: a pasted link of this host is handled as that /k/ visit; anything else gets the same page', async () => {
    const a = app();
    const ok = await send(a, `/__share/open-once?link=${encodeURIComponent(`https://${a.h}/k/${a.token}`)}`);
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe('/');
    const other = await send(a, `/__share/open-once?link=${encodeURIComponent(`https://evil.example/k/${a.token}`)}`);
    expect(other.status).toBe(200);
    expect(other.text).toContain('Bu cihazda bu app henüz açılmadı');
  });

  it('an in-app User-Agent gets the "Safari\'de aç" line first on the install page', async () => {
    const a = app();
    const g = await guestOnPhone(a);
    const page = await send(a, `/__share/install?i=${g.ticket}`, { ua: INSTAGRAM });
    const lead = page.text.indexOf("Safari'de aç");
    expect(lead).toBeGreaterThan(-1);
    expect(lead).toBeLessThan(page.text.indexOf('<h1>'));
  });

  it('an in-app User-Agent gets its hand-off line first on the password page; Safari itself gets none', async () => {
    const a = app();
    store.updateShare(a.key, { passwordVerifier: await shareVerifier('doğru şifre 123') });
    const ios = await send(a, `/k/${a.token}`, { ua: INSTAGRAM });
    expect(ios.text).toContain('data-mode="password"');
    expect(ios.text.indexOf("Safari'de aç")).toBeGreaterThan(-1);
    expect(ios.text.indexOf("Safari'de aç")).toBeLessThan(ios.text.indexOf('<h1>'));
    const android = await send(a, `/k/${a.token}`, { ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 Instagram 300.0' });
    expect(android.text.indexOf("Chrome'da aç")).toBeGreaterThan(-1);
    expect(android.text.indexOf("Chrome'da aç")).toBeLessThan(android.text.indexOf('<h1>'));
    const safari = await send(a, `/k/${a.token}`, { ua: IPHONE });
    expect(safari.text).toContain('data-mode="password"');
    expect(safari.text).not.toContain('class="lead"');
  });
});

// ─── the one inline script (Z3): strips only at an exit ──────────────────────

interface ScriptRun { calls: string[]; submit: () => void; click: () => void; fire: (ev: string, e?: unknown) => void; flush: () => Promise<void> }

function runScript(mode: string, o: { ua?: string; standalone?: boolean; autoForm?: boolean } = {}): ScriptRun {
  const calls: string[] = [];
  const handlers: Record<string, Array<() => void>> = {};
  const sField = { value: '' };
  const form = {
    addEventListener: (ev: string, fn: () => void) => { (handlers[`form:${ev}`] ??= []).push(fn); },
    querySelector: () => sField,
    submit: () => calls.push(`submit:s=${sField.value}`),
  };
  const use = { addEventListener: (ev: string, fn: () => void) => { (handlers[`use:${ev}`] ??= []).push(fn); } };
  const sw = { register: () => { calls.push('register'); return Promise.resolve(); }, ready: Promise.resolve() };
  const ctx: Record<string, unknown> = {
    document: {
      body: { getAttribute: (n: string) => (n === 'data-mode' ? mode : n === 'data-strip' ? '/__share/stripped' : null) },
      querySelectorAll: (sel: string) => (sel === 'form' ? [form] : []),
      querySelector: (sel: string) => (sel === 'form[data-auto]' && o.autoForm !== false ? form : null),
      getElementById: (id: string) => (id === 'use' ? use : null),
    },
    history: { replaceState: (_s: unknown, _t: string, url: string) => calls.push(`strip:${url}`) },
    location: { pathname: '/__share/install', search: '?i=TICKET', replace: (u: string) => calls.push(`replace:${u}`) },
    navigator: { userAgent: o.ua ?? IPHONE, standalone: o.standalone === true, platform: 'iPhone', maxTouchPoints: 5, serviceWorker: sw },
    matchMedia: () => ({ matches: o.standalone === true }),
    addEventListener: (ev: string, fn: (e?: unknown) => void) => { (handlers[`window:${ev}`] ??= []).push(fn as () => void); },
  };
  ctx.window = ctx;
  vm.runInNewContext(DOOR_SCRIPT, ctx);
  return {
    calls,
    submit: () => { for (const fn of handlers['form:submit'] ?? []) fn(); calls.push('native-submit'); },
    click: () => { for (const fn of handlers['use:click'] ?? []) fn(); },
    fire: (ev: string, e?: unknown) => { for (const fn of handlers[`window:${ev}`] ?? []) (fn as (x?: unknown) => void)(e); },
    flush: async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); },
  };
}

describe('Z3: the door script never strips on load, and strips before every exit', () => {
  for (const ua of [IPHONE, DESKTOP, INSTAGRAM]) {
    it(`password, open-once and the Safari install pages keep their URL on load (${ua.slice(13, 40)})`, async () => {
      for (const mode of ['password', 'open-once', 'install-post', 'install-session', '']) {
        const run = runScript(mode, { ua });
        await run.flush();
        expect(run.calls.filter((c) => c.startsWith('strip') || c.startsWith('replace') || c.startsWith('submit')), mode).toEqual([]);
      }
    });
  }

  it('a form submit strips before it leaves', () => {
    const run = runScript('password');
    run.submit();
    expect(run.calls).toEqual(['strip:/__share/stripped', 'native-submit']);
  });

  it('the owner-open auto-submit strips first, then posts', () => {
    const run = runScript('auto');
    expect(run.calls).toEqual(['strip:/__share/stripped', 'submit:s=0']);
  });

  it('branch 2 in standalone waits for the worker, then strips and posts with s=1', async () => {
    const run = runScript('install-post', { standalone: true });
    expect(run.calls).toEqual(['register']);
    await run.flush();
    expect(run.calls).toEqual(['register', 'strip:/__share/stripped', 'submit:s=1']);
  });

  it('branch 3: "Şimdi kullan" and a standalone launch strip, then replace to /', () => {
    const run = runScript('install-session');
    run.click();
    expect(run.calls).toEqual(['register', 'strip:/__share/stripped', 'replace:/']);
    const sa = runScript('install-session', { standalone: true });
    expect(sa.calls).toEqual(['register', 'strip:/__share/stripped', 'replace:/']);
  });

  it('leaving any other way (address bar, bookmark, Back) strips too; a back/forward-cache restore puts the URL back', () => {
    for (const mode of ['password', 'install-post', 'install-session', 'open-once']) {
      for (const ev of ['beforeunload', 'pagehide']) {
        const run = runScript(mode);
        run.calls.length = 0;
        run.fire(ev);
        expect(run.calls, `${mode} ${ev}`).toEqual(['strip:/__share/stripped']);
      }
      const back = runScript(mode);
      back.calls.length = 0;
      back.fire('pageshow', { persisted: false });
      expect(back.calls, `${mode} first show`).toEqual([]);
      back.fire('pageshow', { persisted: true });
      expect(back.calls, `${mode} restore`).toEqual(['strip:/__share/install?i=TICKET']);
    }
  });
});
