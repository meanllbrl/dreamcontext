/**
 * `dreamcontext present` (task normal-sohbet-super-in-sag-panelini-paylasir, plan D3): one command
 * for a normal chat and a Super chat. A normal chat posts to `/api/panel/v/present`; the server's
 * 409 `super_chat` runs the Super's own `super open <kind> … --present` instead.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { present, superKindOf, superOpenCalls } from '../../src/cli/commands/present.js';

describe('superOpenCalls — the Super\'s open per kind', () => {
  it('maps each ref to the Super kind it opens as', () => {
    expect(superKindOf('docs/a.png')).toBe('image');
    expect(superKindOf('docs/a.pdf')).toBe('pdf');
    expect(superKindOf('docs/a.mp4')).toBe('video');
    expect(superKindOf('docs/flow.excalidraw.md')).toBe('board');
    expect(superKindOf('docs/page.html')).toBe('web');
    expect(superKindOf('https://example.com')).toBe('web');
  });

  it('pictures present together; a page opens; titles stay with their files', () => {
    expect(superOpenCalls({ refs: ['a.png', 'b.png'], title: 'Variants', titles: ['A', 'B'] }))
      .toEqual([{ kind: 'image', refs: ['a.png', 'b.png'], present: true, group: 'Variants', titles: ['A', 'B'] }]);
    expect(superOpenCalls({ refs: ['docs/page.html'] })).toEqual([{ kind: 'web', ref: 'docs/page.html' }]);
    expect(superOpenCalls({ refs: ['a.png', 'docs/page.html'], titles: ['A', 'Page'] }))
      .toEqual([{ kind: 'image', ref: 'a.png', present: true, title: 'A' }, { kind: 'web', ref: 'docs/page.html', title: 'Page' }]);
  });
});

describe('present() routes by the server\'s answer', () => {
  let server: Server;
  let url = '';
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  let superChat = false;

  beforeAll(async () => {
    server = createServer((rq, rs) => {
      let data = '';
      rq.on('data', (c) => { data += c; });
      rq.on('end', () => {
        const body = data ? JSON.parse(data) as Record<string, unknown> : {};
        seen.push({ path: rq.url ?? '', body });
        rs.setHeader('content-type', 'application/json');
        if (rq.url === '/api/panel/v/present' && superChat) { rs.statusCode = 409; rs.end(JSON.stringify({ ok: false, error: 'super_chat' })); return; }
        rs.end(JSON.stringify({ ok: true, result: { at: rq.url } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const env = () => ({ DREAMCONTEXT_WINDOW_URL: url, DREAMCONTEXT_WINDOW_TOKEN: 'a'.repeat(48) }) as NodeJS.ProcessEnv;

  it('a normal chat: one call to the panel route', async () => {
    seen.length = 0;
    superChat = false;
    const r = await present({ refs: ['docs/page.html'], layout: 'spotlight' }, env());
    expect(r.status).toBe(200);
    expect(seen).toEqual([{ path: '/api/panel/v/present', body: { refs: ['docs/page.html'], layout: 'spotlight' } }]);
  });

  it('a Super chat: the 409 runs super open per kind', async () => {
    seen.length = 0;
    superChat = true;
    const r = await present({ refs: ['a.png', 'b.png', 'docs/page.html'] }, env());
    expect(r.status).toBe(200);
    expect(seen.map((s) => s.path)).toEqual(['/api/panel/v/present', '/api/super/v/open', '/api/super/v/open', '/api/super/v/open']);
    // The page is looked at before the pictures open: a refusal never leaves half a set.
    expect(seen[1].body).toEqual({ kind: 'web', refs: ['docs/page.html'], checkOnly: true });
    expect(seen[2].body).toEqual({ kind: 'image', refs: ['a.png', 'b.png'], present: true });
    expect(seen[3].body).toEqual({ kind: 'web', ref: 'docs/page.html' });

    seen.length = 0;
    await present({ refs: ['a.png', 'docs/page.html'], asIs: true }, env());
    expect(seen.slice(1).map((s) => s.body)).toEqual([{ kind: 'image', ref: 'a.png', present: true }, { kind: 'web', ref: 'docs/page.html', asIs: true }]);
  });

  it('outside a chat: refused without a call', async () => {
    seen.length = 0;
    const r = await present({ refs: ['a.png'] }, {} as NodeJS.ProcessEnv);
    expect(r.status).toBe(401);
    expect(seen).toHaveLength(0);
  });
});
