/**
 * The OpenRouter routes (plan openrouter-modeller C3, criterion 1 and 8): search, connected list,
 * connect and disconnect; no reply ever holds the key; a model without tools or not on OpenRouter
 * is refused with the reason; only the owner's desktop or an agent of his reaches them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleOpenRouterConnect, handleOpenRouterConnected, handleOpenRouterDisconnect, handleOpenRouterModels } from '../../src/server/routes/openrouter.js';

const D1214 = 'deepseek/deepseek-v4.1-flash-1214';
const KEY = 'sk-or-v1-routes0123456789abcdef';

let home: string;
const saved = { HOME: process.env.HOME, DESKTOP: process.env.DREAMCONTEXT_DESKTOP, KEY: process.env.OPENROUTER_API_KEY };

function seedCatalog(): void {
  const models = [
    { id: D1214, name: 'DeepSeek V4.1 Flash 1214', contextLength: 1048576, priceIn: 0.034, priceOut: 0.6, created: 1797206400, tools: true },
    { id: `${D1214}:batch`, name: 'DeepSeek V4.1 Flash 1214 (batch)', contextLength: 1048576, priceIn: 0.01, priceOut: 0.3, created: 1797206402, tools: true },
    { id: 'deepseek/deepseek-r9-distill-1214', name: 'R9 Distill 1214', contextLength: 65536, priceIn: 0.1, priceOut: 0.2, created: 1797100000, tools: false },
  ];
  // A fresh cache: no request leaves the test.
  writeFileSync(join(home, '.dreamcontext', 'openrouter-catalog.json'), JSON.stringify({ version: 1, fetchedAt: new Date().toISOString(), models }));
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-or-routes-'));
  process.env.HOME = home;
  process.env.DREAMCONTEXT_DESKTOP = '1';
  delete process.env.OPENROUTER_API_KEY;
});
afterAll(() => {
  process.env.HOME = saved.HOME;
  if (saved.DESKTOP === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = saved.DESKTOP;
  if (saved.KEY !== undefined) process.env.OPENROUTER_API_KEY = saved.KEY;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(join(home, '.dreamcontext'), { recursive: true, force: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ openRouterKey: KEY }));
  seedCatalog();
});

interface Reply { status: number; body: Record<string, unknown>; raw: string }

/** A loopback request (the desktop's own), optionally with a JSON body. */
function req(method: string, url: string, body?: unknown): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { method, url, headers: body === undefined ? {} : { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } });
  if (body !== undefined) r.end(JSON.stringify(body)); else r.end();
  return r;
}

async function call(handler: (q: IncomingMessage, s: ServerResponse) => Promise<void>, q: IncomingMessage): Promise<Reply> {
  let status = 0;
  let raw = '';
  const res = {
    req: q, headersSent: false,
    setHeader() { /* */ }, getHeader() { return undefined; },
    writeHead(s: number) { status = s; return res; },
    end(b?: string | Buffer) { raw = b ? String(b) : ''; },
  } as unknown as ServerResponse;
  await handler(q, res);
  return { status, raw, body: raw ? JSON.parse(raw) as Record<string, unknown> : {} };
}

describe('the OpenRouter routes', () => {
  it('search: "deepseek1214" lists the 14 December DeepSeek first, :batch hidden, the tools flag shown', async () => {
    const r = await call(handleOpenRouterModels, req('GET', '/api/openrouter/models?q=deepseek1214'));
    expect(r.status).toBe(200);
    const ids = (r.body.models as Array<{ id: string; tools: boolean; connected: boolean }>).map((m) => m.id);
    expect(ids[0]).toBe(D1214);
    expect(ids).not.toContain(`${D1214}:batch`);
    expect(r.body.available).toBe(true);
    expect(r.raw).not.toContain(KEY);
  });

  it('connect: refused without tools or not on OpenRouter; then connected; the list says key true, never the key', async () => {
    const noTools = await call(handleOpenRouterConnect, req('POST', '/api/openrouter/connected', { id: 'deepseek/deepseek-r9-distill-1214' }));
    expect(noTools.status).toBe(400);
    expect(noTools.body).toEqual({ error: 'no_tools', message: 'R9 Distill 1214 cannot use tools, so it cannot run an agent.' });
    const missing = await call(handleOpenRouterConnect, req('POST', '/api/openrouter/connected', { id: 'nobody/nothing' }));
    expect(missing.body.error).toBe('not_found');
    const bad = await call(handleOpenRouterConnect, req('POST', '/api/openrouter/connected', { id: 'rm -rf /' }));
    expect(bad.body.error).toBe('invalid_id');

    const ok = await call(handleOpenRouterConnect, req('POST', '/api/openrouter/connected', { id: D1214 }));
    expect(ok.status).toBe(200);
    expect((ok.body.model as { id: string }).id).toBe(D1214);
    const list = await call(handleOpenRouterConnected, req('GET', '/api/openrouter/connected'));
    expect(list.body.key).toBe(true);
    expect((list.body.models as Array<{ id: string }>).map((m) => m.id)).toEqual([D1214]);
    for (const r of [ok, list, noTools]) expect(r.raw).not.toContain(KEY);

    const search = await call(handleOpenRouterModels, req('GET', '/api/openrouter/models?q=1214'));
    expect((search.body.models as Array<{ id: string; connected: boolean }>).find((m) => m.id === D1214)?.connected).toBe(true);
  });

  it('disconnect removes it; no key reads key false', async () => {
    await call(handleOpenRouterConnect, req('POST', '/api/openrouter/connected', { id: D1214 }));
    const off = await call(handleOpenRouterDisconnect, req('DELETE', `/api/openrouter/connected?id=${encodeURIComponent(D1214)}`));
    expect(off.body).toMatchObject({ removed: true, models: [] });
    rmSync(join(home, '.dreamcontext', 'voice.json'));
    const list = await call(handleOpenRouterConnected, req('GET', '/api/openrouter/connected'));
    expect(list.body.key).toBe(false);
  });

  it('off the desktop: refused', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '0';
    try {
      const r = await call(handleOpenRouterConnected, req('GET', '/api/openrouter/connected'));
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('desktop_only');
    } finally { process.env.DREAMCONTEXT_DESKTOP = '1'; }
  });
});
