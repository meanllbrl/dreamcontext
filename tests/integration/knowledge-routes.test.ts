/**
 * The Knowledge notebook routes (C3-C7, C10) over a real socket, against a scratch vault, behind
 * the REAL `buildRouter()` and the global cross-site guard. "Claude" writing concurrently is a
 * plain file write, exactly what an agent's Write tool does.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildRouter } from '../../src/server/index.js';
import { handleCors, isCrossSiteWrite, sendError } from '../../src/server/middleware.js';
import { createWhiteboard, mutateWhiteboard, nextIndices } from '../../src/lib/whiteboards/store.js';
import { makeWidgetElement } from '../../src/lib/whiteboards/widgets.js';
import { clearBaseCache } from '../../src/lib/knowledge-write.js';
import { ROUTE_POLICY as MAC_ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

let tmp: string;
let root: string;
let server: Server;
let port: number;

interface Reply { status: number; body: any }

function call(method: string, path: string, body?: unknown, raw?: string): Promise<Reply> {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {},
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let b: unknown = text;
        try { b = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode ?? 0, body: b });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const kfile = (slug: string) => join(root, 'knowledge', `${slug}.md`);
function write(slug: string, text: string): void {
  mkdirSync(join(kfile(slug), '..'), { recursive: true });
  writeFileSync(kfile(slug), text);
}

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-k-api-')));
  root = join(tmp, '_dream_context');
  mkdirSync(join(root, 'knowledge/research'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  const router = buildRouter();
  server = createServer(async (req, res) => {
    try {
      if (handleCors(req, res)) return;
      if (isCrossSiteWrite(req)) { sendError(res, 403, 'forbidden', 'Cross-site request blocked.'); return; }
      const url = new URL(req.url || '/', 'http://localhost');
      const match = router.match(req.method || 'GET', url.pathname);
      if (!match) { sendError(res, 404, 'not_found', `No route: ${req.method} ${url.pathname}`); return; }
      await match.handler(req, res, match.params, root);
    } catch (err) {
      sendError(res, 500, 'internal_error', String(err));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('criterion 5: block merge over HTTP', () => {
  const base = 'P1.\n\nP2.\n\nP3.\n';

  it('different paragraphs merge; the same paragraph is a 409 with both versions; Keep mine after a 2nd write keeps all', async () => {
    write('receipt', `---\nname: Receipt\n---\n${base}`);
    const g = await call('GET', '/api/knowledge/receipt');
    expect(g.status).toBe(200);
    expect(g.body.entry.body).toBe(base);
    const rev0 = g.body.entry.rev;

    // Different paragraphs only: no banner, all edits kept.
    writeFileSync(kfile('receipt'), `---\nname: Receipt\n---\n${base.replace('P3.', 'C3.')}`);
    const ok = await call('PUT', '/api/knowledge/receipt/body', { rev: rev0, baseBody: base, body: base.replace('P1.', 'M1.') });
    expect(ok.status).toBe(200);
    expect(ok.body.merged).toBe(true);
    expect(ok.body.body).toBe('M1.\n\nP2.\n\nC3.\n');

    // Owner edits 1 and 2; Claude writes 2 and 3.
    const s1 = { rev: ok.body.rev, body: ok.body.body };
    writeFileSync(kfile('receipt'), '---\nname: Receipt\n---\nM1.\n\nC2.\n\nC3b.\n');
    const mine = 'M1b.\n\nM2.\n\nC3.\n';
    const c = await call('PUT', '/api/knowledge/receipt/body', { rev: s1.rev, baseBody: s1.body, body: mine });
    expect(c.status).toBe(409);
    expect(c.body.error).toBe('conflict');
    expect(c.body.conflicts).toHaveLength(1);
    expect(readFileSync(kfile('receipt'), 'utf-8')).toContain('C2.');
    const { start, end, mine: m } = c.body.conflicts[0];
    expect(c.body.merged.slice(start, end)).toBe('C2.');

    // A second CLI write (paragraph 3 again) lands between the 409 and the click; cache emptied.
    writeFileSync(kfile('receipt'), '---\nname: Receipt\n---\nM1.\n\nC2.\n\nC3 again.\n');
    clearBaseCache();
    const keep = c.body.merged.slice(0, start) + m + c.body.merged.slice(end);
    const k = await call('PUT', '/api/knowledge/receipt/body', { rev: c.body.rev, baseBody: c.body.theirs, body: keep });
    expect(k.status).toBe(200);
    expect(readFileSync(kfile('receipt'), 'utf-8')).toBe('---\nname: Receipt\n---\nM1b.\n\nM2.\n\nC3 again.\n');
  });

  it('a body over 2 MB is 413 too_large; a diagram page is 409 read_only', async () => {
    write('big', 'x');
    const g = await call('GET', '/api/knowledge/big');
    const r = await call('PUT', '/api/knowledge/big/body', { rev: g.body.entry.rev, body: 'y'.repeat(2 * 1024 * 1024 + 10) });
    expect(r.status).toBe(413);
    expect(r.body.error).toBe('too_large');
    write('diagrams/b/b.excalidraw', '---\nname: b\n---\n# Excalidraw\n');
    const d = await call('GET', '/api/knowledge/diagrams/b/b.excalidraw');
    expect(d.body.entry.readOnly).toBe(true);
    const p = await call('PUT', '/api/knowledge/diagrams/b/b.excalidraw/body', { rev: d.body.entry.rev, body: 'z' });
    expect(p.status).toBe(409);
    expect(p.body.error).toBe('read_only');
    expect((await call('DELETE', '/api/knowledge/diagrams/b/b.excalidraw')).body.error).toBe('read_only');
    expect((await call('POST', '/api/knowledge/diagrams/b/b.excalidraw/move', { folder: 'research' })).body.error).toBe('read_only');
  });
});

describe('C1: the assets route follows the one path rule', () => {
  it('a symlinked page is refused as invalid_path, never followed', async () => {
    const outside = join(tmp, 'outside.excalidraw.md');
    writeFileSync(outside, '---\nname: out\n---\n# Excalidraw\n');
    symlinkSync(outside, kfile('linked.excalidraw'));
    const r = await call('GET', '/api/knowledge-assets/linked.excalidraw');
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_path');
  });
});

describe('criterion 7: create', () => {
  it('names from the title, chosen folder, no new folder; the body word is found by recall', async () => {
    const a = await call('POST', '/api/knowledge', { folder: '', name: 'Pricing notes', body: '' });
    expect(a.status).toBe(201);
    expect(a.body.entry.slug).toBe('pricing-notes');
    const b = await call('POST', '/api/knowledge', { folder: 'research', name: 'A/B test notes', body: '' });
    expect(b.body.entry.slug).toBe('research/a-b-test-notes');
    const n = await call('POST', '/api/knowledge', { folder: 'nonexistent', name: 'x', body: '' });
    expect(n.status).toBe(404);
    expect(existsSync(join(root, 'knowledge/nonexistent'))).toBe(false);
    const f = await call('POST', '/api/knowledge', { folder: 'features', name: 'x', body: '' });
    expect(f.status).toBe(400);
    const q = await call('POST', '/api/knowledge', { folder: '', name: 'Quote "x"\nstatus: shipped', body: 'zanzibarwombat appears here' });
    expect(q.status).toBe(201);
    expect(q.body.entry.status).toBeUndefined();
    const r = await call('GET', '/api/recall?q=zanzibarwombat&mode=bm25');
    expect(r.status).toBe(200);
    expect(r.body.hits.map((h: { slug?: string; path?: string }) => `${h.slug ?? ''} ${h.path ?? ''}`).join(' ')).toContain(q.body.entry.slug);
  });
});

describe('criterion 8: move, trash, restore', () => {
  it('move to a folder rewrites inbound links; features is refused; trash + restore keeps the slug', async () => {
    write('competitors', '---\nname: Competitors\n---\nSee [[mover]].\n');
    write('mover', '---\nname: Mover\n---\nM\n');
    const m = await call('POST', '/api/knowledge/mover/move', { folder: 'research' });
    expect(m.status).toBe(200);
    expect(m.body.slug).toBe('research/mover');
    expect(readFileSync(kfile('competitors'), 'utf-8')).toContain('[[research/mover]]');
    expect((await call('POST', '/api/knowledge/research/mover/move', { folder: 'features' })).status).toBe(400);
    const back = await call('POST', '/api/knowledge/research/mover/move', { folder: '' });
    expect(back.body.slug).toBe('mover');

    const d = await call('DELETE', '/api/knowledge/mover');
    expect(d.status).toBe(200);
    const list = await call('GET', '/api/knowledge/trash');
    expect(list.body.entries[0]).toMatchObject({ id: d.body.id, slug: 'mover', name: 'Mover' });
    const r = await call('POST', `/api/knowledge/trash/${d.body.id}/restore`);
    expect(r.body.slug).toBe('mover');
    expect((await call('POST', '/api/knowledge/trash/..%2F..%2Fx/restore')).status).toBe(400);
  });
});

describe('criterion 9: backlinks', () => {
  it('lists page, feature, task (with status) and board sources', async () => {
    write('pricing', '---\nname: Pricing\n---\nPlans.\n');
    write('receipt-scanner', '---\nname: Receipt scanner\n---\nSee [[pricing|the price]].\n');
    write('features/bank-sync', '---\nname: Bank sync\ntype: feature\n---\nUses [[pricing#plans]].\n');
    writeFileSync(join(root, 'state/fix-faded.md'), '---\nname: Fix faded <img src=x onerror=alert(1)>\nstatus: in_progress\n---\nRef [[pricing]].\n');
    const b1 = createWhiteboard(root, 'Launch plan').slug;
    const b2 = createWhiteboard(root, 'Wiki board').slug;
    const b3 = createWhiteboard(root, 'Path board').slug;
    await mutateWhiteboard(root, b1, (board) => {
      board.elements.push(makeWidgetElement('knowledge', { ref: 'pricing' }, { x: 0, y: 0 }, nextIndices(board.elements, 1)[0]));
    });
    await mutateWhiteboard(root, b2, (board) => {
      board.elements.push(makeWidgetElement('wiki', { title: 'W', sections: [{ id: 's', title: 'S', pages: [{ ref: 'pricing' }] }] }, { x: 0, y: 0 }, nextIndices(board.elements, 1)[0]));
    });
    await mutateWhiteboard(root, b3, (board) => {
      board.elements.push(makeWidgetElement('knowledge', { ref: 'knowledge/pricing.md' }, { x: 0, y: 0 }, nextIndices(board.elements, 1)[0]));
    });
    const r = await call('GET', '/api/knowledge/pricing/backlinks');
    expect(r.status).toBe(200);
    const kinds = r.body.links.map((l: { kind: string; slug: string }) => `${l.kind}:${l.slug}`).sort();
    expect(kinds).toEqual([`board:${b1}`, `board:${b2}`, `board:${b3}`, 'feature:features/bank-sync', 'page:receipt-scanner', 'task:fix-faded'].sort());
    const task = r.body.links.find((l: { kind: string }) => l.kind === 'task');
    expect(task.status).toBe('in_progress');
    expect(task.name).toContain('<img');  // data, rendered as text by the client (C8)
  });
});

describe('criterion 4/C4: PATCH keeps the body bytes', () => {
  it('rename, description and tags go through the gate', async () => {
    write('tagged', '---\nname: T\n---\n\n| a | b |\n|---|---|\n\n```js\nx\n\n\ny\n```\n');
    const before = readFileSync(kfile('tagged'), 'utf-8').split('---\n').slice(2).join('---\n');
    const p = await call('PATCH', '/api/knowledge/tagged', { name: 'New', description: 'One line', tags: ['a', 'b'] });
    expect(p.status).toBe(200);
    expect(p.body.entry.name).toBe('New');
    expect(p.body.entry.tags).toEqual(['a', 'b']);
    const after = readFileSync(kfile('tagged'), 'utf-8');
    expect(after.endsWith(before)).toBe(true);
    expect((await call('PATCH', '/api/knowledge/tagged', { name: 'a\nb' })).status).toBe(400);
    expect((await call('PATCH', '/api/knowledge/tagged', { other: 1 })).status).toBe(400);
  });
});

describe('C7: phone policy', () => {
  it('every new knowledge route has a policy row', () => {
    const rows = buildRouter().list().filter((r) => r.path.startsWith('/api/knowledge'));
    for (const r of rows) expect(MAC_ROUTE_POLICY[`${r.method} ${r.path}`]).toBeDefined();
  });
});
