/**
 * The edge copy's Worker, as BUILT (scripts/build-edge-copy.mjs), against a fake KV, fake ASSETS
 * and a fake fetch for the probe (plan tahta-uyku-kopya C1-ROUTES, D2-D4, D16, D18, D19, G5-G7;
 * criteria 5 and 7): every route, the cookie and its revocation by the record, the password and
 * its limits, the headers on every answer, the board stream served untouched, and the deployed
 * bundle without any test switch.
 */
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closedPage, COPY_LOGIN_PER_CLIENT_MINUTE, COPY_LOGIN_PER_SHARE_MINUTE, VIEWER_CSP, type EdgeRecord } from '../../src/lib/shares/edge/contract.js';

type Handler = { fetch(req: Request, env: Record<string, unknown>): Promise<Response> };
let worker: Handler;
let prodWorker: Handler;
let prodText: string;

beforeAll(async () => {
  // @ts-expect-error a plain .mjs build script
  const { buildEdgeWorker } = await import('../../scripts/build-edge-copy.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'dc-edge-worker-'));
  const testOut = await buildEdgeWorker({ test: true, outfile: join(dir, 'worker.test.mjs') });
  const prodOut = await buildEdgeWorker({ test: false, outfile: join(dir, 'worker.mjs') });
  worker = (await import(pathToFileURL(testOut).href)).default as Handler;
  prodWorker = (await import(pathToFileURL(prodOut).href)).default as Handler;
  prodText = readFileSync(prodOut, 'utf8');
}, 30_000);

afterEach(() => { vi.unstubAllGlobals(); });

const HOST = 'https://dreamcontext-share.mehmet.workers.dev';
const ORIGIN = 'https://abc-def.trycloudflare.com';
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const sha = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');

interface Fixture { token: string; th: string; cid: string; nonce: string; kv: Map<string, Uint8Array>; env: Record<string, unknown>; board: string; png: Uint8Array }

function fixture(over: Partial<EdgeRecord> & { password?: string } = {}): Fixture {
  const token = randomBytes(32).toString('base64url');
  const th = sha(token);
  const cid = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const kv = new Map<string, Uint8Array>();
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const pngSha = sha(png);
  let pw: EdgeRecord['pw'];
  if (over.password) {
    const salt = randomBytes(16);
    pw = { salt: salt.toString('hex'), iter: 10_000, hash: pbkdf2Sync(over.password, salt, 10_000, 32, 'sha256').toString('hex') };
  }
  const rec: EdgeRecord = { v: 1, inst: 'i1', cid, origin: ORIGIN, probeNonce: nonce, name: 'Plan panosu', savedAt: 1_700_000_000_000, ...(pw ? { pw } : {}), ...over };
  delete (rec as { password?: string }).password;
  // Odd spacing on purpose: the Worker must stream it as stored, never re-serialise.
  const board = '{"v":1,  "name":"Plan panosu","rev":"r1","elements":[{"id":"a","type":"image","fileId":"f1"}],"files":[{"id":"f1","mime":"image/png"}],"savedAt":1}';
  kv.set(`t:${th}`, enc(JSON.stringify(rec)));
  kv.set(`s:${cid}`, enc(board));
  kv.set(`f:${cid}`, enc(JSON.stringify({ f1: { sha256: pngSha, mime: 'image/png' } })));
  kv.set(`i:${pngSha}`, png);
  const env = {
    KV: {
      async get(key: string, o: { type: string }) {
        const v = kv.get(key);
        if (!v) return null;
        return o.type === 'json' ? JSON.parse(new TextDecoder().decode(v)) : new Blob([v]).stream();
      },
    },
    ASSETS: {
      async fetch(req: Request) {
        const p = new URL(req.url).pathname;
        if (p === '/share.html') return new Response('<!doctype html><title>viewer</title>', { headers: { 'Content-Type': 'text/html' } });
        if (p === '/assets/share-1.js') return new Response('console.log(1)', { headers: { 'Content-Type': 'text/javascript' } });
        return new Response('nf', { status: 404 });
      },
    },
    K: randomBytes(32).toString('hex'),
    VERSION: '0.42.0',
  };
  return { token, th, cid, nonce, kv, env, board, png };
}

/** The probe target: answers like a live share, or a dead one. */
function liveOrigin(mode: 'live' | 'wrong-nonce' | 'down' | 'redirect' | 'hang' | 'error', nonce = ''): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('manual');
    expect(String(url)).toMatch(/\/__share\/probe$/);
    if (mode === 'error') throw new TypeError('fetch failed');
    if (mode === 'hang') {
      return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    if (mode === 'down') return new Response('bad gateway', { status: 530 });
    if (mode === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
    return new Response(null, { status: 204, headers: { 'X-Dreamcontext-Share-Probe': mode === 'live' ? nonce : 'nope' } });
  }));
}

const page = { accept: 'text/html' };
const get = (w: Handler, f: Fixture, path: string, headers: Record<string, string> = {}, method = 'GET', body?: BodyInit) =>
  w.fetch(new Request(`${HOST}${path}`, { method, headers: { 'cf-connecting-ip': '203.0.113.7', ...headers }, body }), f.env);

async function copySession(f: Fixture): Promise<string> {
  liveOrigin('down');
  const r = await get(worker, f, `/k/${f.token}`, page);
  expect(r.status).toBe(200);
  const set = r.headers.get('set-cookie') ?? '';
  expect(set).toMatch(/^__Host-dcw=[0-9a-f.]+; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
  return set.split(';')[0];
}

function expectSecureHeaders(r: Response): void {
  expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(['no-referrer', 'same-origin']).toContain(r.headers.get('referrer-policy'));
}

describe('the door GET /k/<token> (C1-ROUTES, D2, D3)', () => {
  it('an unknown or malformed token gets today\'s closed page, 401', async () => {
    const f = fixture();
    for (const t of [randomBytes(32).toString('base64url'), 'bad!token']) {
      const r = await get(worker, f, `/k/${t}`, page);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe(closedPage('en'));
      expectSecureHeaders(r);
    }
  });

  it('a live origin answering the nonce: 302 to the live share', async () => {
    const f = fixture();
    liveOrigin('live', f.nonce);
    const r = await get(worker, f, `/k/${f.token}`, page);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/k/${f.token}`);
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('a wrong nonce, a 530, a redirect, a network error and a hang all serve the copy (bounce + cookie)', async () => {
    for (const mode of ['wrong-nonce', 'down', 'redirect', 'error', 'hang'] as const) {
      const f = fixture();
      liveOrigin(mode, f.nonce);
      const r = await get(worker, f, `/k/${f.token}`, page);
      expect(r.status, mode).toBe(200);
      const text = await r.text();
      expect(text).toContain(`url=/c/${f.cid}/#t=${f.token}`);
      expect(r.headers.get('set-cookie')).toMatch(/^__Host-dcw=/);
    }
  }, 20_000);

  it('never redirects outside trycloudflare (G6), and the deployed bundle ignores the test pattern', async () => {
    const f = fixture({ origin: 'http://127.0.0.1:9999' });
    liveOrigin('live', f.nonce);
    const r = await get(prodWorker, { ...f, env: { ...f.env, TEST_ORIGIN_RE: '.*' } }, `/k/${f.token}`, page);
    expect(r.status).toBe(200);
    expect(r.headers.get('location')).toBeNull();
    expect(prodText).not.toMatch(/TEST_ORIGIN_RE|TEST_NOW/);
    // The test bundle does take it (the verify harness's loopback origin).
    const t = await get(worker, { ...f, env: { ...f.env, TEST_ORIGIN_RE: '^http://127\\.0\\.0\\.1:\\d+$' } }, `/k/${f.token}`, page);
    expect(t.status).toBe(302);
  });
});

describe('the copy /c/<cid>/ (G5, D4, D19)', () => {
  it('serves the viewer, the board stream as stored, a listed image and alive', async () => {
    const f = fixture();
    const cookie = await copySession(f);
    const viewer = await get(worker, f, `/c/${f.cid}/`, { cookie, ...page });
    expect(viewer.status).toBe(200);
    expect(viewer.headers.get('content-security-policy')).toBe(VIEWER_CSP);
    expect(await viewer.text()).toContain('viewer');
    const board = await get(worker, f, `/c/${f.cid}/__share/board`, { cookie });
    expect(board.status).toBe(200);
    expect(board.headers.get('cache-control')).toBe('no-store');
    expect(await board.text()).toBe(f.board);
    const img = await get(worker, f, `/c/${f.cid}/__share/files/f1`, { cookie });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(f.png);
    expect((await get(worker, f, `/c/${f.cid}/__share/files/other`, { cookie })).status).toBe(404);
    liveOrigin('down');
    const alive = await get(worker, f, `/c/${f.cid}/__edge/alive`, { cookie });
    expect(await alive.json()).toEqual({ live: false, savedAt: 1_700_000_000_000 });
    liveOrigin('live', f.nonce);
    expect(await (await get(worker, f, `/c/${f.cid}/__edge/alive`, { cookie })).json()).toEqual({ live: true, savedAt: 1_700_000_000_000 });
  });

  it('every /c/ route 401s without a cookie, with another copy\'s cookie, a forged MAC, or a missing K', async () => {
    const f = fixture();
    const g = fixture();
    const cookie = await copySession(f);
    const other = await copySession(g);
    const forged = cookie.replace(/[0-9a-f]$/, (c) => (c === '0' ? '1' : '0'));
    for (const path of ['/', '__share/board', '__share/files/f1', '__edge/alive']) {
      const p = `/c/${f.cid}/${path === '/' ? '' : path}`;
      expect((await get(worker, f, p)).status, `none ${p}`).toBe(401);
      expect((await get(worker, f, p, { cookie: other })).status, `other ${p}`).toBe(401);
      expect((await get(worker, f, p, { cookie: forged })).status, `forged ${p}`).toBe(401);
      expect((await get(worker, { ...f, env: { ...f.env, K: 'ab' } }, p, { cookie })).status, `short K ${p}`).toBe(401);
    }
  });

  it('a deleted record closes the copy at once, even with the scene still stored (D15, criterion 7)', async () => {
    const f = fixture();
    const cookie = await copySession(f);
    f.kv.delete(`t:${f.th}`);
    for (const path of ['', '__share/board', '__edge/alive']) expect((await get(worker, f, `/c/${f.cid}/${path}`, { cookie })).status).toBe(401);
    expect((await get(worker, f, `/k/${f.token}`, page)).status).toBe(401);
  });

  it('a record naming another cid does not open this one', async () => {
    const f = fixture();
    const cookie = await copySession(f);
    const rec = JSON.parse(new TextDecoder().decode(f.kv.get(`t:${f.th}`)!)) as EdgeRecord;
    f.kv.set(`t:${f.th}`, enc(JSON.stringify({ ...rec, cid: 'f'.repeat(32) })));
    expect((await get(worker, f, `/c/${f.cid}/__share/board`, { cookie })).status).toBe(401);
  });

  it('one browser holds several copies (up to 8 entries)', async () => {
    const f = fixture();
    const cookie = await copySession(f);
    const g = fixture();
    g.env.K = f.env.K;
    liveOrigin('down');
    const r = await get(worker, g, `/k/${g.token}`, { ...page, cookie });
    const both = (r.headers.get('set-cookie') ?? '').split(';')[0];
    expect(both.slice(both.indexOf('=') + 1).split('-')).toHaveLength(2);
    expect((await get(worker, f, `/c/${f.cid}/__share/board`, { cookie: both })).status).toBe(200);
    expect((await get(worker, g, `/c/${g.cid}/__share/board`, { cookie: both })).status).toBe(200);
  });
});

describe('no write path (G7, D16) and the route table', () => {
  it('every other method is 409 mac_offline; every other path 404', async () => {
    const f = fixture();
    const cookie = await copySession(f);
    for (const [method, path] of [['PUT', `/c/${f.cid}/__share/board`], ['POST', `/c/${f.cid}/__share/comments`], ['DELETE', `/k/${f.token}`], ['POST', '/__edge/health'], ['PUT', '/assets/share-1.js']] as const) {
      const r = await get(worker, f, path, { cookie }, method, method === 'DELETE' ? undefined : '{}');
      expect(r.status, `${method} ${path}`).toBe(409);
      expect(await r.json()).toEqual({ error: 'mac_offline' });
    }
    for (const path of ['/', '/__share/board', '/c/nothex/', '/x']) expect((await get(worker, f, path)).status, path).toBe(404);
  });

  it('health reads no cookie and no KV; assets pass through with nosniff', async () => {
    const f = fixture();
    const r = await get(worker, { ...f, env: { ...f.env, KV: null } }, '/__edge/health');
    expect(await r.json()).toEqual({ v: 1, version: '0.42.0' });
    const a = await get(worker, f, '/assets/share-1.js');
    expect(a.status).toBe(200);
    expectSecureHeaders(a);
  });
});

describe('the password on the copy (D18, criterion 7)', () => {
  const form = (password: string) => new URLSearchParams({ password }).toString();
  const formHeaders = { 'content-type': 'application/x-www-form-urlencoded', ...page };

  it('asks for the password, refuses a wrong one, and lets the right one in', async () => {
    const f = fixture({ password: 'uzun-bir-sifre-42' });
    liveOrigin('down');
    const ask = await get(worker, f, `/k/${f.token}`, page);
    expect(ask.status).toBe(200);
    expect(ask.headers.get('set-cookie')).toBeNull();
    expect(ask.headers.get('referrer-policy')).toBe('same-origin');
    expect(await ask.text()).toContain('name="password"');
    const wrong = await get(worker, f, `/k/${f.token}`, formHeaders, 'POST', form('yanlis'));
    expect(await wrong.text()).toContain('Wrong password.');
    expect(wrong.headers.get('set-cookie')).toBeNull();
    const right = await get(worker, f, `/k/${f.token}`, formHeaders, 'POST', form('uzun-bir-sifre-42'));
    expect(right.headers.get('set-cookie')).toMatch(/^__Host-dcw=/);
    expect(await right.text()).toContain(`/c/${f.cid}/#t=`);
  });

  it('a 6th wrong try from one client within a minute is refused, and a 31st from any client on one share', async () => {
    const f = fixture({ password: 'uzun-bir-sifre-42' });
    for (let i = 0; i < COPY_LOGIN_PER_CLIENT_MINUTE; i++) expect((await get(worker, f, `/k/${f.token}`, formHeaders, 'POST', form('x'))).status).toBe(200);
    expect((await get(worker, f, `/k/${f.token}`, formHeaders, 'POST', form('uzun-bir-sifre-42'))).status).toBe(429);
    const g = fixture({ password: 'uzun-bir-sifre-42' });
    let refused = 0;
    for (let i = 0; i < COPY_LOGIN_PER_SHARE_MINUTE + 1; i++) {
      const r = await get(worker, g, `/k/${g.token}`, { ...formHeaders, 'cf-connecting-ip': `198.51.100.${i + 1}` }, 'POST', form('x'));
      if (r.status === 429) refused++;
    }
    expect(refused).toBe(1);
  });

  it('a body over 1 KB and a cross-origin POST are refused', async () => {
    const f = fixture({ password: 'uzun-bir-sifre-42' });
    const big = await get(worker, f, `/k/${f.token}`, formHeaders, 'POST', `password=${'a'.repeat(2000)}`);
    expect(await big.text()).toContain('Wrong password.');
    const cross = await get(worker, f, `/k/${f.token}`, { ...formHeaders, origin: 'https://evil.example' }, 'POST', form('uzun-bir-sifre-42'));
    expect(cross.status).toBe(401);
    expect(cross.headers.get('set-cookie')).toBeNull();
  });
});
