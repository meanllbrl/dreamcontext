import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { boxHelloString } from '../src/contract.js';
import { freshIp, newPhone, nowS, openBox, publishPhones, registeredMac, seedRate, signEd, signedCall, today, wake, wakeBody } from './helpers.js';

async function pairedMac() {
  const mac = await registeredMac();
  const phone = await newPhone();
  expect((await publishPhones(mac, [phone])).status).toBe(204);
  return { mac, phone, slug: mac.slug! };
}

const err = async (r: Response): Promise<string> => (await r.json<{ error: string }>()).error;

describe('devices (C1)', () => {
  it('refuses a private JWK, a 21st key, a duplicate kid and a bad kid', async () => {
    const mac = await registeredMac();
    const p = await newPhone();
    const withD = await signedCall(mac, 'POST', '/v1/devices', { v: 1, keys: [{ kid: p.kid, jwk: { ...p.jwk, d: 'secret' } }] });
    expect(withD.status).toBe(400);
    const many = await Promise.all(Array.from({ length: 21 }, () => newPhone()));
    expect((await publishPhones(mac, many)).status).toBe(400);
    const dup = await signedCall(mac, 'POST', '/v1/devices', { v: 1, keys: [{ kid: p.kid, jwk: p.jwk }, { kid: p.kid, jwk: p.jwk }] });
    expect(dup.status).toBe(400);
    const badKid = await signedCall(mac, 'POST', '/v1/devices', { v: 1, keys: [{ kid: 'x', jwk: p.jwk }] });
    expect(badKid.status).toBe(400);
    expect((await publishPhones(mac, [p])).status).toBe(204);
  });
});

describe('wake refusals at the edge (AC8)', () => {
  it('unknown kid is 403 not_paired', async () => {
    const { slug } = await pairedMac();
    const r = await wake(slug, await newPhone());
    expect(r.status).toBe(403);
    expect(await err(r)).toBe('not_paired');
  });

  it('bad signature, stale ts and replay are refused', async () => {
    const { slug, phone } = await pairedMac();
    expect(await err(await wake(slug, phone, { badSig: true }))).toBe('bad_signature');
    const stale = await wake(slug, phone, { ts: nowS() - 121 - 5 });
    expect(stale.status).toBe(400);
    expect(await err(stale)).toBe('clock_skew');
    const n = `replay${Date.now()}abcdefgh`;
    const first = await wake(slug, phone, { nonce: n });
    expect(first.status).toBe(409); // mac_offline: no standby socket, but the nonce is spent
    expect(await err(first)).toBe('mac_offline');
    const again = await wake(slug, phone, { nonce: n });
    expect(again.status).toBe(409);
    expect(await err(again)).toBe('replay');
  });

  it('a body with any field beyond the five is refused, and so is a missing one', async () => {
    const { slug, phone } = await pairedMac();
    const extra = await wake(slug, phone, { extra: { text: 'hello' } });
    expect(extra.status).toBe(400);
    const body = await wakeBody(slug, phone);
    delete (body as Record<string, unknown>).nonce;
    const missing = await SELF.fetch('https://edge.dreamcontext.app/v1/wake', { method: 'POST', headers: { 'cf-connecting-ip': freshIp() }, body: JSON.stringify(body) });
    expect(missing.status).toBe(400);
  });

  it('a second verified wake inside a minute is 429; strangers never spend the slug budget', async () => {
    const { slug, phone } = await pairedMac();
    const stranger = await newPhone();
    for (let i = 0; i < 5; i++) await wake(slug, stranger);
    for (let i = 0; i < 3; i++) await wake(slug, phone, { badSig: true });
    const one = await wake(slug, phone);
    expect(await err(one)).toBe('mac_offline');
    const two = await wake(slug, phone);
    expect(two.status).toBe(429);
    expect(await err(two)).toBe('rate_limited');
  });

  it('the 41st verified wake of a day is 429', async () => {
    const { slug, phone } = await pairedMac();
    await seedRate(`wake-day:${slug}`, today(), 40);
    const r = await wake(slug, phone);
    expect(r.status).toBe(429);
  });

  it('the 31st call in an hour from one IP is 429, whatever it carries', async () => {
    const { slug } = await pairedMac();
    const ip = freshIp();
    const nobody = await newPhone();
    for (let i = 0; i < 30; i++) expect((await wake(slug, nobody, { ip })).status).toBe(403);
    const r = await wake(slug, nobody, { ip });
    expect(r.status).toBe(429);
  });

  it('CORS: preflight only from a slug address; the answer is readable only by the slug itself', async () => {
    const { slug, phone } = await pairedMac();
    const pre = (origin: string) => SELF.fetch('https://edge.dreamcontext.app/v1/wake', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
    expect((await pre('https://evil.example')).status).toBe(403);
    expect((await pre('https://dreamcontext.app')).status).toBe(403);
    const ok = await pre(`https://${slug}.dreamcontext.app`);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(`https://${slug}.dreamcontext.app`);
    const other = await wake(slug, phone, { origin: 'https://abcdefghij.dreamcontext.app' });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    await seedRate(`wake-slug:${slug}`, String(Math.floor(nowS() / 60)), 0);
    const own = await wake(slug, phone);
    expect(own.headers.get('access-control-allow-origin')).toBe(`https://${slug}.dreamcontext.app`);
  });

  it('never stores the wake body or IP in D1', async () => {
    const { slug, phone } = await pairedMac();
    const ip = '192.0.2.77';
    await wake(slug, phone, { ip });
    const dump = JSON.stringify([
      (await env.DB.prepare('SELECT * FROM rates').all()).results,
      (await env.DB.prepare('SELECT * FROM nonces').all()).results,
      (await env.DB.prepare('SELECT * FROM counters').all()).results,
    ]);
    expect(dump).not.toContain(ip);
  });
});

describe('the standby socket (C1 box, T17) and the relay', () => {
  it('relays a verified wake to the Mac and returns its ack', async () => {
    const { mac, slug, phone } = await pairedMac();
    const seen: Array<Record<string, unknown>> = [];
    await openBox(mac, (f, ws) => { seen.push(f); ws.send(JSON.stringify({ type: 'ack', nonce: f.nonce, result: 'starting' })); });
    const r = await wake(slug, phone);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ result: 'starting' });
    expect(seen).toHaveLength(1);
    expect(Object.keys(seen[0]).sort()).toEqual(['kid', 'nonce', 'sig', 'slug', 'ts', 'type']);
    expect(seen[0].slug).toBe(slug);
  });

  it('no ack within 5 s is 504 no_ack', async () => {
    const { mac, slug, phone } = await pairedMac();
    await openBox(mac, () => { /* never acks */ });
    const r = await wake(slug, phone);
    expect(r.status).toBe(504);
    expect(await err(r)).toBe('no_ack');
  });

  it('a hello signed by another key is closed and never receives wakes', async () => {
    const { mac, slug, phone } = await pairedMac();
    const impostor = await registeredMac();
    const res = await SELF.fetch(`https://edge.dreamcontext.app/v1/box?slug=${slug}`, { headers: { Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const closed = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
    ws.addEventListener('message', async (ev) => {
      const f = JSON.parse(ev.data as string) as { type: string; n: string };
      if (f.type === 'challenge') {
        const ts = nowS();
        ws.send(JSON.stringify({ type: 'hello', slug, ts, sig: await signEd(impostor.priv, boxHelloString(slug, f.n, ts)) }));
      }
    });
    expect(await closed).toBe(4401);
    expect(await err(await wake(slug, phone))).toBe('mac_offline');
    void mac;
  });

  it('the newest verified socket replaces the old one', async () => {
    const { mac, slug, phone } = await pairedMac();
    const old: string[] = [];
    const first = await openBox(mac, (f) => old.push(f.nonce as string));
    const firstClosed = new Promise<number>((resolve) => first.addEventListener('close', (e) => resolve(e.code)));
    await openBox(mac, (f, ws) => ws.send(JSON.stringify({ type: 'ack', nonce: f.nonce, result: 'already_on' })));
    expect(await firstClosed).toBe(4409);
    const r = await wake(slug, phone);
    expect(await r.json()).toEqual({ result: 'already_on' });
    expect(old).toHaveLength(0);
  });

  it('refuses a socket for an unknown slug and a non-upgrade request', async () => {
    expect((await SELF.fetch('https://edge.dreamcontext.app/v1/box?slug=zzzzzzzzzz', { headers: { Upgrade: 'websocket' } })).status).toBe(404);
    const { slug } = await pairedMac();
    expect((await SELF.fetch(`https://edge.dreamcontext.app/v1/box?slug=${slug}`)).status).toBe(426);
  });
});
