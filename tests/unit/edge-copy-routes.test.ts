/**
 * The edge copy's owner routes (plan tahta-uyku-kopya C1-WIRE, D10, D22, G2; criteria 3, 14):
 * the status read never carries the token, the account id or the namespace id; connect is the
 * owner's own page only, at most 2 KB, a malformed token refused before any call; disconnect is
 * refused while a copy is open; the phone's route policy, an app's gateway and the main
 * listener's Cloudflare backstop refuse all three.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { handleEdgeConnect, handleEdgeDisconnect, handleEdgeStatus, setEdgeCopiesForTests } from '../../src/server/routes/shares-edge.js';
import { EdgeCopies } from '../../src/lib/shares/edge/publish.js';
import { CONNECT_BODY_MAX_BYTES } from '../../src/lib/shares/edge/contract.js';
import type { EdgeCredentials } from '../../src/lib/shares/edge/credentials.js';
import { ROUTE_POLICY, classifyMacRoute } from '../../src/lib/handsfree/mac/route-policy.js';
import { deniedForEveryone } from '../../src/lib/apps/page-routes.js';
import { buildRouter, mainLaptopGate } from '../../src/server/index.js';
import { closeAllShares } from '../../src/server/shares/registry.js';
import { fakeWorld } from './share-fixture.js';

const KEY = 'e7'.repeat(32);
const PORT = 4173;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const OWNER_CLICK = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY };
const CLI = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' };
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

const CREDS: EdgeCredentials = {
  v: 1, token: 'cf-secret-token-0123456789abcdefghijklmnopqrstuv', accountId: 'acc-secret-1f2e3d',
  accountName: 'Mehmet test', subdomain: 'mehmet', namespaceId: 'ns-secret-9a8b7c', connectedAt: 1_700_000_000_000,
};

interface Out { status: number; body: Record<string, unknown>; raw: string }

function fakeReq(method: string, headers: Record<string, string>, body?: string, remote = '127.0.0.1'): IncomingMessage {
  const r = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage;
  Object.assign(r, { method, url: '/api/shares/edge', headers: { ...headers }, socket: { remoteAddress: remote } });
  return r;
}

function fakeRes(): { res: ServerResponse; done: Promise<Out>; headers: Record<string, string> } {
  let resolve!: (o: Out) => void;
  const done = new Promise<Out>((r) => { resolve = r; });
  let status = 200;
  const headers: Record<string, string> = {};
  const res = {
    headersSent: false,
    setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
    writeHead: (s: number, h?: Record<string, string>) => { status = s; Object.assign(headers, h ?? {}); return res; },
    end: (chunk?: string) => { const raw = String(chunk ?? ''); let body = {}; try { body = JSON.parse(raw); } catch { /* none */ } resolve({ status, body, raw }); },
  } as unknown as ServerResponse;
  return { res, done, headers };
}

async function call(h: (req: IncomingMessage, res: ServerResponse) => Promise<void>, method: string, headers: Record<string, string>, body?: string, remote?: string): Promise<Out & { headers: Record<string, string> }> {
  const { res, done, headers: out } = fakeRes();
  await h(fakeReq(method, headers, body, remote), res);
  return { ...(await done), headers: out };
}

let healthCalls: number;
function keeper(creds: EdgeCredentials | null, open = 0): EdgeCopies {
  const k = new EdgeCopies({
    credentials: () => creds,
    health: async () => { healthCalls++; return { status: 200, text: '{"v":1}' }; },
    ensureWorker: async () => 'current',
    startTimer: () => () => {},
    log: () => {},
  });
  if (open) k.openCount = () => open;
  return k;
}

beforeAll(() => { process.env.DREAMCONTEXT_DESKTOP = '1'; setOwnerKey(KEY); });
afterAll(() => { if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop; });
beforeEach(() => { fakeWorld(); healthCalls = 0; });
afterEach(async () => { setEdgeCopiesForTests(null); await closeAllShares('shutdown'); });

describe('GET /api/shares/edge (C1-WIRE, G2)', () => {
  it('connected: account name and address, never the token, account id or namespace id', async () => {
    setEdgeCopiesForTests(keeper(CREDS));
    const r = await call(handleEdgeStatus, 'GET', CLI);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({ connected: true, account: { name: 'Mehmet test' }, address: 'https://dreamcontext-share.mehmet.workers.dev' });
    for (const secret of [CREDS.token, CREDS.accountId, CREDS.namespaceId]) expect(r.raw).not.toContain(secret);
    expect(r.body).not.toHaveProperty('token');
    expect(healthCalls).toBe(1);
  });

  it('not connected: connected false, no account, no address', async () => {
    setEdgeCopiesForTests(keeper(null));
    const r = await call(handleEdgeStatus, 'GET', CLI);
    expect(r.status).toBe(200);
    expect(r.body.connected).toBe(false);
    expect(r.body).not.toHaveProperty('account');
    expect(r.body).not.toHaveProperty('address');
    expect(healthCalls).toBe(0);
  });

  it('refuses a caller off this Mac and a foreign Host header', async () => {
    setEdgeCopiesForTests(keeper(CREDS));
    expect((await call(handleEdgeStatus, 'GET', CLI, undefined, '192.168.1.20')).status).toBe(403);
    expect((await call(handleEdgeStatus, 'GET', { host: 'evil.example' })).status).toBe(403);
  });
});

describe('POST /api/shares/edge/connect (D10, G2)', () => {
  it('refuses an agent\'s curl and a page without the owner key: 403 owner_page_only', async () => {
    setEdgeCopiesForTests(keeper(null));
    const without = { ...OWNER_CLICK } as Record<string, string>;
    delete without[OWNER_KEY_HEADER];
    for (const h of [CLI, without, { ...OWNER_CLICK, 'sec-fetch-site': 'cross-site' }, { ...OWNER_CLICK, origin: 'http://127.0.0.1:5173' }]) {
      const r = await call(handleEdgeConnect, 'POST', h, JSON.stringify({ token: CREDS.token }));
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('owner_page_only');
    }
  });

  it('a body over 2 KB, a missing or malformed token: 400 token_format, nothing called', async () => {
    setEdgeCopiesForTests(keeper(null));
    const big = JSON.stringify({ token: 'a'.repeat(CONNECT_BODY_MAX_BYTES + 10) });
    for (const body of [big, '{not json', JSON.stringify({}), JSON.stringify({ token: 42 }), JSON.stringify({ token: 'short' })]) {
      const r = await call(handleEdgeConnect, 'POST', OWNER_CLICK, body);
      expect(r.status, body.slice(0, 20)).toBe(400);
      expect(r.body.error).toBe('token_format');
      expect(r.raw).not.toContain('aaaaaaaaaa');
    }
  });
});

describe('POST /api/shares/edge/disconnect (D22)', () => {
  it('409 open_copies while a copy is open here, before any Cloudflare call', async () => {
    setEdgeCopiesForTests(keeper(CREDS, 1));
    const r = await call(handleEdgeDisconnect, 'POST', CLI);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('open_copies');
  });

  it('with no connection it answers the plain not-connected status', async () => {
    setEdgeCopiesForTests(keeper(null));
    const r = await call(handleEdgeDisconnect, 'POST', CLI);
    expect(r.status).toBe(200);
    expect(r.body.connected).toBe(false);
  });
});

describe('the edge routes are unreachable off this Mac (criterion 14)', () => {
  const ROUTES: Array<[string, string]> = [['GET', '/api/shares/edge'], ['POST', '/api/shares/edge/connect'], ['POST', '/api/shares/edge/disconnect']];

  it('the phone listener: deny rows, classified unavailable through the real router', () => {
    const router = buildRouter();
    const match = (m: string, p: string) => router.match(m, p);
    for (const [m, p] of ROUTES) {
      expect(ROUTE_POLICY[`${m} ${p}`]?.allow, `${m} ${p}`).toBe(false);
      expect(router.match(m, p)?.path, `${m} ${p}`).toBe(p);
      expect(classifyMacRoute(m, p, match), `${m} ${p}`).toBe('unavailable');
    }
  });

  it('an app\'s gateway refuses every one for everyone', () => {
    for (const [, p] of ROUTES) expect(deniedForEveryone(p), p).toBe(true);
  });

  it('the main listener refuses a request carrying a Cloudflare header before any route', () => {
    for (const h of ['cf-ray', 'cf-connecting-ip', 'cf-warp-tag-id']) {
      for (const [m, p] of ROUTES) {
        const { res, headers } = fakeRes();
        let status = 0;
        (res as unknown as { writeHead: (s: number) => unknown }).writeHead = (s: number) => { status = s; return res; };
        const req = fakeReq(m, { ...OWNER_CLICK, [h]: '1' });
        Object.assign(req, { url: p });
        expect(mainLaptopGate(req, res, null), `${h} ${m} ${p}`).toBe(false);
        expect(status || Number(headers[':status'] ?? 403)).toBe(403);
      }
    }
  });
});
