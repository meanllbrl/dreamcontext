/**
 * The board chats routes (task tahtada-ajanla-calisma, C5) over a real socket, on the REAL
 * `buildRouter()`: GET/PUT/DELETE, 410 after a close, 413 over the bound, two clients on different
 * cards never overwrite each other, a PUT retried after a lost answer is harmless.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildRouter } from '../../src/server/index.js';
import { handleCors, isCrossSiteWrite, sendError } from '../../src/server/middleware.js';
import { createWhiteboard, whiteboardsDir } from '../../src/lib/whiteboards/store.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

let tmp: string;
let root: string;
let server: Server;
let port: number;
let board: string;

function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {},
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const card = (id: string, title = 'A chat', state = 'done', job?: string) => ({
  id, board, anchor: { x: 0, y: 0 }, area: null, title, open: true, model: { tool: 'claude', model: '' },
  turns: [{ id: `${id}t`, ask: 'draw a box', state, ids: [], startedAt: 1, ...(job ? { job } : {}) }],
});

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-board-chats-api-')));
  root = join(tmp, 'p', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  board = createWhiteboard(root, 'Calendar').slug;
  const router = buildRouter();
  server = createServer(async (req, res) => {
    try {
      if (handleCors(req, res)) return;
      if (isCrossSiteWrite(req)) { sendError(res, 403, 'forbidden', 'Cross-site request blocked.'); return; }
      const url = new URL(req.url || '/', 'http://localhost');
      const match = router.match(req.method || 'GET', url.pathname);
      if (!match) { sendError(res, 404, 'not_found', 'No route'); return; }
      await match.handler(req, res, match.params, root);
    } catch (err) {
      if (!res.headersSent) sendError(res, 500, 'internal', (err as Error).message);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('board chats routes (C5)', () => {
  it('starts empty, then PUT and GET round-trip one whole card', async () => {
    expect((await call('GET', '/api/board-chats')).body).toEqual({ cards: [], tombstones: [] });
    const put = await call('PUT', '/api/board-chats/c1', { card: card('c1') });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ ok: true, dropped: [] });
    const got = await call('GET', '/api/board-chats');
    expect(got.body.cards).toEqual([card('c1')]);
  });

  it('two clients writing different cards never overwrite each other', async () => {
    await Promise.all([call('PUT', '/api/board-chats/x1', { card: card('x1', 'one') }), call('PUT', '/api/board-chats/x2', { card: card('x2', 'two') })]);
    const ids = (await call('GET', '/api/board-chats')).body.cards.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['x1', 'x2']));
  });

  it('a PUT retried after a lost answer leaves the same card', async () => {
    await call('PUT', '/api/board-chats/r1', { card: card('r1', 'retry') });
    await call('PUT', '/api/board-chats/r1', { card: card('r1', 'retry') });
    const cards = (await call('GET', '/api/board-chats')).body.cards.filter((c: { id: string }) => c.id === 'r1');
    expect(cards).toEqual([card('r1', 'retry')]);
  });

  it('DELETE closes for good: a late PUT is 410; DELETE of an absent id succeeds', async () => {
    await call('PUT', '/api/board-chats/d1', { card: card('d1') });
    expect((await call('DELETE', '/api/board-chats/d1')).status).toBe(200);
    const late = await call('PUT', '/api/board-chats/d1', { card: card('d1') });
    expect(late.status).toBe(410);
    expect(late.body.error).toBe('closed');
    expect((await call('DELETE', '/api/board-chats/nothing-here')).status).toBe(200);
    expect((await call('GET', '/api/board-chats')).body.tombstones).toContain('d1');
  });

  it('413 over the card bound, 400 for a malformed body', async () => {
    const big = card('b1');
    big.turns = Array.from({ length: 40 }, (_, i) => ({ ...big.turns[0], id: `t${i}`, reply: 'z'.repeat(1900) }));
    expect((await call('PUT', '/api/board-chats/b1', { card: big })).status).toBe(413);
    expect((await call('PUT', '/api/board-chats/b2', { card: { id: 'b2' } })).status).toBe(400);
    expect((await call('PUT', '/api/board-chats/b3', { nothing: true })).status).toBe(400);
  });

  it('a stored running turn whose job this server does not have reads unknown', async () => {
    await call('PUT', '/api/board-chats/u1', { card: card('u1', 'run', 'running', 'job123') });
    const c = (await call('GET', '/api/board-chats')).body.cards.find((x: { id: string }) => x.id === 'u1');
    expect(c.turns[0].state).toBe('unknown');
  });

  // Review r1: a listing that comes back empty (a read error answers []) never prunes every card.
  it('an empty board listing keeps the cards', async () => {
    await call('PUT', '/api/board-chats/e1', { card: card('e1', 'kept') });
    const dir = whiteboardsDir(root);
    renameSync(dir, `${dir}.away`);
    try {
      const put = await call('PUT', '/api/board-chats/e2', { card: card('e2', 'second') });
      expect(put.status).toBe(200);
      expect(put.body.dropped).toEqual([]);
      const ids = (await call('GET', '/api/board-chats')).body.cards.map((c: { id: string }) => c.id);
      expect(ids).toEqual(expect.arrayContaining(['e1', 'e2']));
    } finally {
      renameSync(`${dir}.away`, dir);
    }
  });

  it('every board-chats route has a phone row', () => {
    for (const k of ['GET /api/board-chats', 'PUT /api/board-chats/:id', 'DELETE /api/board-chats/:id']) expect(ROUTE_POLICY[k]).toBeDefined();
  });
});
