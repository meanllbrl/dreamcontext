// The phone's server-rendered pages on Mac mode's phone listener: the service worker and its
// offline page, /login's routing, and GET /api/handsfree/phone. The Mac login page itself is
// covered through the real listener in phone-listener-gate.test.ts.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { markPhoneSocket, setMacHostMode } from '../../src/server/phone-origin.js';
import {
  handleHandsfreePhone,
  handlePhonePages,
  phoneManifest,
  pickLang,
  renderOfflinePage,
  resetPhonePagesForTests,
  setMacPhoneSource,
} from '../../src/server/handsfree-login.js';

beforeEach(() => { resetPhonePagesForTests(); });
afterEach(() => { resetPhonePagesForTests(); setMacPhoneSource(null); });

interface Res { res: ServerResponse; status: () => number | null; headers: Record<string, string>; body: () => string }
function mockRes(): Res {
  let status: number | null = null;
  let body = '';
  const headers: Record<string, string> = {};
  const res = {
    setHeader(n: string, v: string) { headers[n.toLowerCase()] = String(v); },
    writeHead(code: number, h?: Record<string, string | number>) {
      status = code;
      for (const [k, v] of Object.entries(h ?? {})) headers[k.toLowerCase()] = String(v);
      return res;
    },
    end(b?: string) { body = b ?? ''; },
  } as unknown as ServerResponse;
  return { res, status: () => status, headers, body: () => body };
}
function phoneSocket(): object {
  const s = { remoteAddress: '127.0.0.1' };
  markPhoneSocket(s);
  return s;
}
function req(method: string, url: string, socket: object, h: Record<string, string> = {}): IncomingMessage {
  return { method, url, headers: { host: 'localhost:4173', ...h }, socket } as unknown as IncomingMessage;
}
function page(url: string, socket: object = phoneSocket(), method = 'GET'): Res & { handled: boolean } {
  const m = mockRes();
  const handled = handlePhonePages(req(method, url, socket), m.res, new URL(url, 'http://localhost'));
  return { ...m, handled };
}

/** Every inline executable script and style is allowed by the CSP hash, and nothing else. The
 *  off page may also reach exactly one origin, the edge (C5). */
function expectCspMatches(html: string, csp: string, edge: string | null = null) {
  const b64 = (s: string) => createHash('sha256').update(s, 'utf8').digest('base64');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  for (const s of scripts) expect(csp).toContain(`'sha256-${b64(s)}'`);
  for (const s of styles) expect(csp).toContain(`'sha256-${b64(s)}'`);
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain(edge ? `connect-src 'self' ${edge};` : "connect-src 'self';");
  expect(csp.replace(edge ?? '\0', '')).not.toMatch(/unsafe-inline|unsafe-eval|https?:/);
}

describe('pickLang', () => {
  it('picks the preferred of en/tr by q, default en', () => {
    expect(pickLang('tr-TR,tr;q=0.9,en;q=0.8')).toBe('tr');
    expect(pickLang('en-US,en;q=0.9,tr;q=0.8')).toBe('en');
    expect(pickLang('de-DE,tr;q=0.7,en;q=0.5')).toBe('tr');
    expect(pickLang('en;q=0.3,tr;q=0.9')).toBe('tr');
    expect(pickLang(undefined)).toBe('en');
    expect(pickLang('fr')).toBe('en');
  });
});

describe('service worker and offline page on the phone listener', () => {
  it('serves the SW as no-cache JavaScript for the whole origin, and the offline page fully inline', () => {
    const sw = page('/handsfree-sw.js');
    expect(sw.status()).toBe(200);
    expect(sw.headers['content-type']).toMatch(/^application\/javascript/);
    expect(sw.headers['cache-control']).toBe('no-cache');
    expect(sw.headers['service-worker-allowed']).toBe('/');
    expect(sw.body()).toContain("addEventListener('fetch'");
    expect(sw.body()).toMatch(/const CACHE = "dc-hf-offline-[0-9a-f]{12}"/);

    const off = page('/handsfree-offline.html');
    expect(off.status()).toBe(200);
    const html = off.body();
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=|<a /);
    expect(html).toContain("fetch('/api/health'");
    expect(html).toContain("cache:'no-store'");
    expect(html).toContain('Reaching your Mac…');
    // telefon-handsfree-ayir D12 (Superseded row "the offline page fully inline"): the off page
    // names what cannot be reached, never "start Hands-free again".
    expect(html).toContain('Your Mac cannot be reached right now');
    expect(html).not.toMatch(/start Hands-free again|Eller serbest'i yeniden başlat/);
    for (const t of ['Mac\'ine şu an ulaşılamıyor', 'Mac uyuyor, internetsiz ya da dreamcontext kapalı.', 'Kapak kapalıyken de bağlı kalsın istersen Mac\'te Eller serbest\'i aç.', 'Mesajsız aç (Uyandır)', 'Mac açılıyor…', 'Mac\'e ulaşılamadı', 'Mac yanıt vermedi',
      'Bağlı cihazın uyuyor: Mac kapalı ya da şarjda değil.', 'Mac açık, ama bu adreste değil', 'Telefonunun saati yanlış']) {
      expect(html).toContain(t);
    }
    expect(html).toContain('X-Dreamcontext-Surface');
    // `button{display:block}` must not beat the hidden attribute: the off page switches its states
    // with `el.hidden`, and without this rule every hidden button (#prog, #wake, #retry) still showed.
    expect(html).toContain('[hidden]{display:none!important}');
    expectCspMatches(html, off.headers['content-security-policy'], 'https://edge.dreamcontext.app');
  });

  it('the off page wakes through the edge with the wake string, keeps the text on the phone and writes no HTML from data', () => {
    const { html } = renderOfflinePage('en');
    const data = JSON.parse(/<script type="application\/json" id="dc-data">([\s\S]*?)<\/script>/.exec(html)![1]);
    expect(data.edge).toBe('https://edge.dreamcontext.app');
    expect(data.slug).toBeNull();
    expect(data.wakePrefix).toBe('dc-wake/v1');
    expect(data.db).toEqual({ name: 'dreamcontext-handsfree', version: 1, store: 'phone', key: 'record' });
    expect(data.max).toBe(4000);
    expect([data.poll, data.resend, data.giveUp]).toEqual([3000, 65000, 180000]);
    const js = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    // The chat title and the text are agent-writable or the owner's: textContent only.
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    // The wake carries exactly C1's five fields, never the text, and no cookie.
    expect(js).toContain("body:JSON.stringify({slug:slug,kid:k.kid,ts:ts,nonce:nonce,sig:b64u(sig)})");
    expect(js).toContain("credentials:'omit'");
    // The slug comes from the page's own dreamcontext.app host.
    expect(js).toContain('dreamcontext\\.app$/');
  });

  it('opening the app wakes the Mac by itself, never a reload (D7, owner 2026-12-03)', () => {
    const { html } = renderOfflinePage('en');
    const data = JSON.parse(/<script type="application\/json" id="dc-data">([\s\S]*?)<\/script>/.exec(html)![1]);
    expect(data.autoGap).toBe(60_000);
    expect(data.wakeFlag).toBe('dc-hf-wake-on-load');
    expect(data.flagMs).toBe(30_000);
    const js = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    // A launch or a link wants a wake; a reload (the page's own after the Mac's auto-close) does not.
    expect(js).toContain("want=nv?nv.type!=='reload'");
    // The app's resume hands the intent over once (read, then removed), only while fresh.
    expect(js).toContain('sessionStorage.removeItem(d.wakeFlag)');
    expect(js).toContain('Date.now()-Number(hk)<d.flagMs');
    // Back on the screen after being hidden is an opening too.
    expect(js).toContain('if(wasHidden){wasHidden=false;want=true;}');
    // Only once the record is read and the probe found the Mac down, at most once a minute, through
    // the same signed wake as the button (doWake), so its states and Uyandır stay. Behaviour:
    // handsfree-offline-autowake.test.ts runs the script.
    expect(js).toMatch(/if\(!loaded\)return;\s*if\(phase==='checking'\|\|phase==='kept'\)setOff\(\);\s*autoWake\(\);/);
    expect(js).toContain("if(!canWake()||phase==='starting'||phase==='waking'||Date.now()-lastAuto<d.autoGap)return;");
    expect(js).toContain('curId=carry?sentHere:null;');
    expect(js).toMatch(/function autoWake\(\)\{[\s\S]*?doWake\(carry\);\s*\}/);
  });

  it('on the permanent address a phone without a key is told how to get one', () => {
    const { html } = renderOfflinePage('tr');
    const data = JSON.parse(/<script type="application\/json" id="dc-data">([\s\S]*?)<\/script>/.exec(html)![1]);
    // telefon-handsfree-ayir D12 (Superseded row "a phone without a key is told how to get one"):
    // the key comes from connecting the phone again on the Mac, not from starting Hands-free.
    expect(data.strings.en.leadNoKey).toMatch(/connect this phone again on the Mac/);
    expect(data.strings.tr.leadNoKey).toMatch(/bu telefonu Mac'te yeniden bağla/);
    expect(data.strings.tr.leadNoKey).not.toMatch(/Eller serbest/);
    const js = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    expect(js).toContain('(slug&&!rec.wakeKey)?s.leadNoKey:s.lead');
  });

  it('the verify seam puts its own edge (and the slug) on the off page', () => {
    const { html, csp } = renderOfflinePage('en', { edge: 'http://127.0.0.1:8787', slug: 'abcdefghij' });
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:8787;");
    expect(html).toContain('"slug":"abcdefghij"');
  });

  it('the SW cache version follows the offline page', () => {
    const v = (body: string) => /dc-hf-offline-([0-9a-f]{12})/.exec(body)?.[1];
    const a = renderOfflinePage('en');
    const sw = page('/handsfree-sw.js').body();
    expect(v(sw)).toBe(createHash('sha256').update(a.html).update('\0').update(a.csp).update('\0').digest('hex').slice(0, 12));
  });

  it('only GET/HEAD', () => {
    expect(page('/handsfree-sw.js', phoneSocket(), 'POST').status()).toBe(405);
  });

  it('are 404 off the phone listener, where /login is left to the SPA', () => {
    for (const p of ['/handsfree-sw.js', '/handsfree-offline.html']) {
      const r = page(p, {});
      expect(r.handled).toBe(true);
      expect(r.status()).toBe(404);
    }
    expect(page('/login', {}).handled).toBe(false);
  });

  it('leave every other path alone', () => {
    expect(page('/').handled).toBe(false);
    expect(page('/assets/x.js').handled).toBe(false);
  });
});

describe('GET /login?t= and the manifest (D6, C5)', () => {
  const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345_-';
  afterEach(() => { setMacHostMode(null); });
  const dataOf = (html: string) => JSON.parse(/<script type="application\/json" id="dc-data">([\s\S]*?)<\/script>/.exec(html)![1]);

  it('never spends the token: the page carries it and no session cookie is set', () => {
    setMacHostMode('quick');
    const r = page(`/login?t=${TOKEN}`);
    expect(r.status()).toBe(200);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(dataOf(r.body())).toMatchObject({ token: TOKEN, fixed: false });
  });

  it('a quick host links the plain manifest; a fixed host links the token manifest and the iOS install tags', () => {
    setMacHostMode('quick');
    expect(page(`/login?t=${TOKEN}`).body()).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    for (const mode of ['lease', 'fixed'] as const) {
      setMacHostMode(mode);
      const html = page(`/login?t=${TOKEN}`).body();
      expect(html).toContain(`<link rel="manifest" href="/manifest.webmanifest?t=${TOKEN}">`);
      expect(html).toContain('apple-touch-icon');
      expect(html).toContain('apple-mobile-web-app-capable');
      expect(dataOf(html).fixed).toBe(true);
      expect(html).toContain('Open in Safari without installing');
    }
  });

  it('the sign-in carries the wake key on a fixed host, kept only once the Mac took it (D7)', () => {
    setMacHostMode('lease');
    const html = page(`/login?t=${TOKEN}`).body();
    expect(dataOf(html).db).toEqual({ name: 'dreamcontext-handsfree', version: 1, store: 'phone', key: 'record' });
    const js = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    // Made only on a fixed host, non-extractable, its public half posted WITH the sign-in.
    expect(js).toContain("if(!d.fixed||!window.crypto||!crypto.subtle||!window.indexedDB)return Promise.resolve(null);");
    expect(js).toContain("generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])");
    expect(js).toContain('if(k)body.wakeKey={kid:k.kid,jwk:k.jwk};');
    // The private half lands in the record only on {ok, wake: true}, before the page moves on.
    expect(js).toContain('(k&&o.body.wake===true?keep(k):Promise.resolve()).then(landed)');
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    setMacHostMode('quick');
    expect(dataOf(page(`/login?t=${TOKEN}`).body()).fixed).toBe(false);
  });

  it('a malformed token is no token', () => {
    setMacHostMode('lease');
    for (const bad of ['short', 'has space in it 1234567', `${'a'.repeat(129)}`, '<script>alert(1)</script>xxxxxxx']) {
      const html = page(`/login?t=${encodeURIComponent(bad)}`).body();
      expect(dataOf(html).token).toBeNull();
      expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    }
  });

  it('the manifest: start_url carries the token only on a fixed host with a well-formed token', () => {
    const start = (url: string) => JSON.parse(page(url).body()).start_url;
    setMacHostMode('lease');
    const r = page(`/manifest.webmanifest?t=${TOKEN}`);
    expect(r.status()).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['content-type']).toMatch(/^application\/manifest\+json/);
    const m = JSON.parse(r.body());
    expect(m.start_url).toBe(`/login?t=${TOKEN}`);
    expect(m).toMatchObject({ id: '/', scope: '/', display: 'standalone' });
    expect(m.icons).toHaveLength(3);
    expect(start('/manifest.webmanifest?t=bad')).toBe('/');
    expect(start('/manifest.webmanifest')).toBe('/');
    setMacHostMode('quick');
    expect(start(`/manifest.webmanifest?t=${TOKEN}`)).toBe('/');
  });

  it('the manifest matches the static file apart from start_url, and off the phone listener it is the static file', () => {
    const file = JSON.parse(readFileSync(join(process.cwd(), 'dashboard/public/manifest.webmanifest'), 'utf8'));
    expect(JSON.parse(phoneManifest(null, false))).toEqual(file);
    expect(page('/manifest.webmanifest', {}).handled).toBe(false);
  });
});

describe('GET /api/handsfree/phone', () => {
  async function phone(socket: object): Promise<Res> {
    const m = mockRes();
    await handleHandsfreePhone(req('GET', '/api/handsfree/phone', socket), m.res);
    return m;
  }

  it('is 404 off the phone listener', async () => {
    expect((await phone({})).status()).toBe(404);
  });

  it('answers the Mac chip (battery, sleep allowed) on a phone socket', async () => {
    setMacPhoneSource(() => ({ mode: 'mac', battery: { percent: 42, charging: false }, sleepAllowed: false }));
    const r = await phone(phoneSocket());
    expect(r.status()).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(r.body())).toEqual({ mode: 'mac', battery: { percent: 42, charging: false }, sleepAllowed: false, fixedHost: false, wake: false });
  });
});
