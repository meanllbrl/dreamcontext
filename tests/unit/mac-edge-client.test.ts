/**
 * The Mac's dc-edge client (C1, `edge-client.ts`) against a stubbed fetch: every call but health is
 * signed with the identity over C1-SIG (verifiable with the registered pub), errors come back as
 * the edge's own code, answers of the wrong shape are refused, and the edge seam is honoured only
 * in a scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { EdgeClient, EdgeError, edgeOrigin } from '../../src/lib/handsfree/mac/edge-client.js';
import { EDGE_ORIGIN, macSigString, SIG_HEADERS } from '../../src/lib/handsfree/mac/edge-contract.js';
import { ensureIdentity, type MacIdentity } from '../../src/lib/handsfree/mac/identity.js';

let home: string;
let id: MacIdentity;
interface Call { url: string; method: string; headers: Record<string, string>; body: string }
let calls: Call[];
let answer: (c: Call) => Response;

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub: typeof fetch = async (input, init) => {
  const c: Call = { url: String(input), method: init?.method ?? 'GET', headers: { ...(init?.headers as Record<string, string> ?? {}) }, body: String(init?.body ?? '') };
  calls.push(c);
  return answer(c);
};
const client = () => new EdgeClient({ origin: 'https://edge.test', fetchImpl: stub, nowS: () => 1_800_000_000, version: '9.9.9' });

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-edgecl-')));
  id = ensureIdentity(home);
  calls = [];
  answer = () => json(204, null);
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function expectSigned(c: Call, slug: string, path: string) {
  expect(c.headers[SIG_HEADERS.slug]).toBe(slug);
  expect(c.headers[SIG_HEADERS.ts]).toBe('1800000000');
  expect(c.headers[SIG_HEADERS.version]).toBe('9.9.9');
  expect(c.headers[SIG_HEADERS.nonce]).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  const msg = macSigString(c.method, path, slug, 1_800_000_000, c.headers[SIG_HEADERS.nonce], createHash('sha256').update(c.body).digest('hex'));
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id.pub }, format: 'jwk' });
  expect(verify(null, Buffer.from(msg), pub, Buffer.from(c.headers[SIG_HEADERS.sig], 'base64url'))).toBe(true);
}

describe('EdgeClient', () => {
  it('health is true only for {ok:true, v:1}', async () => {
    answer = () => json(200, { ok: true, v: 1 });
    expect(await client().health()).toBe(true);
    answer = () => json(200, { ok: true, v: 2 });
    expect(await client().health()).toBe(false);
    answer = () => json(503, { ok: true, v: 1 });
    expect(await client().health()).toBe(false);
    answer = () => { throw new Error('offline'); };
    expect(await client().health()).toBe(false);
    expect(calls[0].headers[SIG_HEADERS.sig]).toBeUndefined();
  });

  it('servesAppHosts is true only when health says hosts: true (the pre-App-hosts edge answers without it)', async () => {
    answer = () => json(200, { ok: true, v: 1 });
    expect(await client().servesAppHosts()).toBe(false);
    answer = () => json(200, { ok: true, v: 1, hosts: true });
    expect(await client().servesAppHosts()).toBe(true);
    answer = () => json(503, { ok: true, v: 1, hosts: true });
    expect(await client().servesAppHosts()).toBe(false);
    answer = () => { throw new Error('offline'); };
    expect(await client().servesAppHosts()).toBe(false);
  });

  it('register signs with slug "-" and sends the pub; a malformed answer is refused', async () => {
    answer = () => json(201, { slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app' });
    expect(await client().register(id)).toEqual({ slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app' });
    expectSigned(calls[0], '-', '/v1/register');
    expect(JSON.parse(calls[0].body)).toEqual({ pub: id.pub, client: { version: '9.9.9' } });
    answer = () => json(201, { slug: 'abcdefghij', hostname: 'evil.example.com' });
    await expect(client().register(id)).rejects.toBeInstanceOf(EdgeError);
  });

  it('lease returns the grant only when every field has its shape and the host is the slug\'s', async () => {
    const grant = { leaseId: 'a1b2c3d4e5f6a7b8', hostname: 'abcdefghij.dreamcontext.app', accountTag: 'acct', tunnelId: '11111111-2222-3333-4444-555555555555', tunnelSecret: 's3cr3t' };
    answer = () => json(200, grant);
    expect(await client().lease(id, 'abcdefghij')).toEqual(grant);
    expectSigned(calls[0], 'abcdefghij', '/v1/lease');
    for (const bad of [{ ...grant, leaseId: 'X' }, { ...grant, tunnelId: 'nope' }, { ...grant, hostname: 'other.dreamcontext.app' }, { ...grant, tunnelSecret: 5 }]) {
      answer = () => json(200, bad);
      await expect(client().lease(id, 'abcdefghij')).rejects.toMatchObject({ code: 'bad_request', status: 502 });
    }
  });

  it('an edge error keeps its code, status and retryAfter; a network error is edge_unreachable (status 0)', async () => {
    answer = () => json(429, { error: 'rate_limited', retryAfter: 42 });
    await expect(client().lease(id, 'abcdefghij')).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfter: 42 });
    answer = () => json(503, { error: 'edge_full' });
    await expect(client().lease(id, 'abcdefghij')).rejects.toMatchObject({ code: 'edge_full', status: 503 });
    answer = () => json(500, { error: 'something new' });
    await expect(client().lease(id, 'abcdefghij')).rejects.toMatchObject({ code: 'bad_request', status: 500 });
    answer = () => { throw new Error('offline'); };
    await expect(client().lease(id, 'abcdefghij')).rejects.toMatchObject({ code: 'edge_unreachable', status: 0 });
  });

  it('unlease, devices and release are signed DELETE/POST with their bodies', async () => {
    await client().unlease(id, 'abcdefghij', 'a1b2c3d4e5f6a7b8');
    await client().publishDevices(id, 'abcdefghij', 7, [{ kid: 'kid-0001-phone', jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } }]);
    await client().release(id, 'abcdefghij');
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['DELETE /v1/lease', 'POST /v1/devices', 'POST /v1/release']);
    expectSigned(calls[0], 'abcdefghij', '/v1/lease');
    expect(JSON.parse(calls[0].body)).toEqual({ leaseId: 'a1b2c3d4e5f6a7b8' });
    expect(JSON.parse(calls[1].body)).toMatchObject({ v: 7, keys: [{ kid: 'kid-0001-phone' }] });
    expectSigned(calls[2], 'abcdefghij', '/v1/release');
  });

  it('the box URL is the ws form of the origin', () => {
    expect(client().boxUrl('abcdefghij')).toBe('wss://edge.test/v1/box?slug=abcdefghij');
  });
});

describe('edgeOrigin (the verify seam)', () => {
  it('is the real edge unless HOME is a scratch folder and the URL is a loopback http one', () => {
    expect(edgeOrigin({}, home)).toBe(EDGE_ORIGIN);
    expect(edgeOrigin({ DREAMCONTEXT_EDGE_URL: 'http://127.0.0.1:8787' }, home)).toBe('http://127.0.0.1:8787');
    // The developer's real home (the run itself has a scratch HOME, tests/setup/run-tmp.ts).
    expect(edgeOrigin({ DREAMCONTEXT_EDGE_URL: 'http://127.0.0.1:8787' }, process.env.DREAMCONTEXT_TEST_REAL_HOME ?? homedir())).toBe(EDGE_ORIGIN);
    expect(edgeOrigin({ DREAMCONTEXT_EDGE_URL: 'https://evil.example.com' }, home)).toBe(EDGE_ORIGIN);
    expect(edgeOrigin({ DREAMCONTEXT_EDGE_URL: 'not a url' }, home)).toBe(EDGE_ORIGIN);
  });
});
