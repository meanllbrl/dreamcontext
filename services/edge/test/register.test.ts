import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { SLUG_RE } from '../src/contract.js';
import { setSlugSource } from '../src/slug.js';
import { freshIp, newMac, nonce, nowS, register, registeredMac, seedRate, signedCall, today } from './helpers.js';

afterEach(() => setSlugSource(null));

describe('health and apex', () => {
  it('answers health unsigned', async () => {
    const r = await SELF.fetch('https://edge.dreamcontext.app/v1/health');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, v: 1, hosts: true, routes: true });
  });

  it('serves the static apex page with the abuse address and no script', async () => {
    const r = await SELF.fetch('https://dreamcontext.app/');
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('abuse@dreamcontext.app');
    expect(html).not.toContain('<script');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('unknown route is 404 not_found', async () => {
    const r = await SELF.fetch('https://edge.dreamcontext.app/v1/nope');
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found' });
  });
});

describe('register (AC1, AC11)', () => {
  it('issues a 10-character slug bound to the key, and a repeat returns the same slug', async () => {
    const mac = await newMac();
    const a = await register(mac);
    expect(a.status).toBe(201);
    const { slug, hostname } = await a.json<{ slug: string; hostname: string }>();
    expect(slug).toMatch(SLUG_RE);
    expect(hostname).toBe(`${slug}.dreamcontext.app`);
    const b = await register(mac);
    expect(b.status).toBe(201);
    expect((await b.json<{ slug: string }>()).slug).toBe(slug);
  });

  it('a repeated register of the same key does not count toward the per-IP limit', async () => {
    const ip = freshIp();
    const mac = await newMac(ip);
    for (let i = 0; i < 5; i++) expect((await register(mac)).status).toBe(201);
    const other = await newMac(ip);
    expect((await register(other)).status).toBe(201);
  });

  it('the 4th registration from one IP in a day is 429', async () => {
    const ip = freshIp();
    for (let i = 0; i < 3; i++) expect((await register(await newMac(ip))).status).toBe(201);
    const r = await register(await newMac(ip));
    expect(r.status).toBe(429);
    const b = await r.json<{ error: string; retryAfter: number }>();
    expect(b.error).toBe('rate_limited');
    expect(b.retryAfter).toBeGreaterThan(0);
  });

  it('a replayed register (same nonce) inside the window is refused', async () => {
    const mac = await newMac();
    const n = nonce();
    expect((await register(mac, { nonce: n })).status).toBe(201);
    const r = await register(await newMac(mac.ip), { nonce: n });
    // A different key with the same nonce is still a replay: one nonce table for every signed call.
    expect(r.status).toBe(409);
    expect((await r.json<{ error: string }>()).error).toBe('replay');
  });

  it('refuses a bad signature, a stale timestamp and an old client', async () => {
    const mac = await newMac();
    const bad = await register(mac, { tamper: true });
    expect(bad.status).toBe(401);
    expect((await bad.json<{ error: string }>()).error).toBe('bad_signature');
    const stale = await register(mac, { ts: nowS() - 600 });
    expect(stale.status).toBe(400);
    expect((await stale.json<{ error: string }>()).error).toBe('clock_skew');
    const old = await register(mac, { version: '0.40.9' });
    expect(old.status).toBe(426);
    expect((await old.json<{ error: string }>()).error).toBe('client_too_old');
  });

  it('a signature made for another key never registers', async () => {
    const mac = await newMac();
    const other = await newMac(mac.ip);
    const r = await signedCall(other, 'POST', '/v1/register', { pub: mac.pub, client: { version: '0.42.0' } }, { slug: '-' });
    expect(r.status).toBe(401);
  });

  it('the global breaker answers edge_closed at 300 a day', async () => {
    await seedRate('register:global', today(), 300);
    try {
      const r = await register(await newMac());
      expect(r.status).toBe(503);
      expect((await r.json<{ error: string }>()).error).toBe('edge_closed');
    } finally {
      await seedRate('register:global', today(), 0);
    }
  });
});

describe('release and tombstones (AC18)', () => {
  it('a released slug is never issued again, and the released key cannot register', async () => {
    const mac = await registeredMac();
    const slug = mac.slug!;
    expect((await signedCall(mac, 'POST', '/v1/release', {})).status).toBe(204);
    const row = await env.DB.prepare('SELECT status FROM macs WHERE slug = ?1').bind(slug).first<{ status: string }>();
    expect(row?.status).toBe('released');
    // Force the generator to offer the tombstoned slug first: the edge must skip it.
    const offered = [slug, 'zzzzzzzzz2'];
    setSlugSource(() => offered.shift() ?? 'yyyyyyyyy2');
    const next = await register(await newMac());
    expect(next.status).toBe(201);
    expect((await next.json<{ slug: string }>()).slug).toBe('zzzzzzzzz2');
    // The released key is done: a register with it is refused, and signed calls see no active slug.
    expect((await register(mac)).status).toBe(400);
    expect((await signedCall(mac, 'POST', '/v1/lease', {})).status).toBe(404);
  });
});
