/**
 * The widget service (telefon-widget r2, D2-D5) with a fake tunnel: holds, refresh, the closed
 * listener (probe, keyed summary, one-time install page), off, the owner's Stop.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { AppRecord } from '../../src/lib/apps/registry.js';
import { readWidgetStore, setWidgetOff, setWidgetOn, widgetStorePath } from '../../src/lib/apps/widget/store.js';
import { forgetWidget, mintInstallLink, setWidgetAddress, widgetInstallPage, widgetSummary, startWidgetService, stopWidgetService, syncWidgets, widgetStateForTests, widgetStatus, refreshWidgetNow, type WidgetDeps, type ToolAnswer, type ToolFailure } from '../../src/server/apps/widget-service.js';

const HOST = 'abc-def.trycloudflare.com';
let home: string;
let rec: AppRecord;
let answer: ToolAnswer | ToolFailure;
let calls: string[];
let holds: number;
let holdCalls: number;
let runtime: object;
let tunnelFails: number;
let children: Array<EventEmitter & { killed?: boolean }>;

function fakeChild(): ChildProcess {
  const c = new EventEmitter() as EventEmitter & { killed?: boolean; kill: () => boolean; pid?: number };
  c.kill = () => { c.killed = true; setImmediate(() => c.emit('exit', 0)); return true; };
  children.push(c);
  return c as unknown as ChildProcess;
}

function deps(): WidgetDeps {
  return {
    home: () => home,
    apps: () => [rec],
    runTool: async (r, tool) => { calls.push(`${r.slug}/${tool}`); return answer; },
    hold: () => { holds++; holdCalls++; return () => { holds--; }; },
    holder: () => runtime,
    ensureBinary: async () => '/bin/false',
    startTunnel: async () => {
      if (tunnelFails > 0) { tunnelFails--; throw new Error('cloudflared exited early'); }
      return { child: fakeChild(), url: `https://${HOST}`, mode: 'quick' };
    },
    probe: async () => true,
    watchdog: () => null,
    now: () => Date.now(),
    log: () => {},
  };
}

async function until(fn: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(fn()).toBe(true);
}

function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const port = widgetStateForTests()!.listener!.port;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host: HOST, 'cf-connecting-ip': '203.0.113.9', ...headers } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-widget-'));
  const root = join(home, 'app');
  mkdirSync(root);
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({
    slug: 'halo', name: 'Halo Lamba', backend: { command: 'node s.mjs', health: '/health' },
    actions: [{ id: 'widget', title: 'Widget', method: 'GET', path: '/api/widget', does: 'Widget doc.' }],
    widget: { tool: 'widget', every: 15 },
  }));
  rec = { slug: 'halo', vault: 'v', projectRoot: home, root, hash: '0123456789abcdef', name: 'Halo Lamba', createdAt: '2026-12-02' };
  answer = { ok: true, status: 200, text: JSON.stringify({ big: { value: '07:30', label: 'Sonraki alarm' }, rows: [{ label: 'Işık', value: 'Kapalı' }], raw: 'never forwarded' }) };
  calls = [];
  holds = 0;
  holdCalls = 0;
  runtime = {};
  tunnelFails = 0;
  children = [];
});

afterEach(async () => {
  setWidgetAddress(null);
  await stopWidgetService();
  rmSync(home, { recursive: true, force: true });
});

describe('widget service', () => {
  it('off: no hold, no tunnel, nothing listens', async () => {
    startWidgetService({ deps: deps() });
    await syncWidgets();
    expect(holds).toBe(0);
    expect(widgetStateForTests()!.listener).toBeNull();
    expect(widgetStatus(rec)).toMatchObject({ declared: true, on: false, address: { state: 'off', url: null, temporary: true } });
  });

  it('on: the App is held awake, refreshed, and its address comes up; the store is 0600', async () => {
    setWidgetOn(home, rec.hash);
    expect(statSync(widgetStorePath(home)).mode & 0o777).toBe(0o600);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).doc !== null);
    expect(holds).toBe(1);
    expect(calls).toEqual(['halo/widget']);
    expect(widgetStatus(rec)).toMatchObject({ on: true, installed: false, address: { url: `https://${HOST}` }, doc: { v: 1, big: { value: '07:30', label: 'Sonraki alarm' } } });
  });

  it('the listener: probe, a 404 for anything unkeyed, the one-time install page, then the keyed summary', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).doc !== null);
    const s = widgetStateForTests()!;
    expect((await get('/w/probe')).headers['x-dc-widget-probe']).toBe(s.tunnel!.nonce);
    expect((await get(`/w/${rec.hash}.json`)).status).toBe(404);
    expect((await get(`/w/${rec.hash}.json`, { authorization: `Bearer ${'x'.repeat(43)}` })).status).toBe(404);
    expect((await get('/api/apps')).status).toBe(404);
    // No Cloudflare header, or another host: refused before any route.
    expect((await get('/w/probe', { 'cf-connecting-ip': '' })).status).toBe(400);
    expect((await get('/w/probe', { host: 'evil.example' })).status).toBe(421);

    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    const path = new URL(link.url).pathname;
    const page = await get(path);
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['cache-control']).toBe('no-store');
    const key = /&quot;key&quot;:&quot;([A-Za-z0-9_-]+)&quot;/.exec(page.body)?.[1];
    expect(key).toBeTruthy();
    expect(page.body).toContain('DC Halo Lamba');
    // Single use.
    expect((await get(path)).status).toBe(404);
    expect(widgetStatus(rec).installed).toBe(true);

    const ok = await get(`/w/${rec.hash}.json`, { authorization: `Bearer ${key}` });
    expect(ok.status).toBe(200);
    const body = JSON.parse(ok.body);
    expect(body).toMatchObject({ v: 1, app: { name: 'Halo Lamba' }, every: 15, doc: { v: 1, big: { value: '07:30' }, rows: [{ label: 'Işık', value: 'Kapalı' }] } });
    expect(ok.body).not.toContain('never forwarded');

    // Off: the same 404 as a stranger, the hold released, the address down.
    setWidgetOff(home, rec.hash);
    expect(readWidgetStore(home)[rec.hash]).toBeUndefined();
    const port = s.listener!.port;
    await syncWidgets();
    expect(holds).toBe(0);
    expect(widgetStateForTests()!.listener).toBeNull();
    expect(children.every((c) => c.killed)).toBe(true);
    await expect(new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, path: '/w/probe', headers: { host: HOST, 'cf-connecting-ip': '1.1.1.1' } }, resolve);
      r.on('error', reject); r.end();
    })).rejects.toThrow();
  });

  it('a bad answer keeps the last doc and says it could not read', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).doc !== null);
    answer = { ok: true, status: 200, text: JSON.stringify({ big: { value: 'x'.repeat(40) } }) };
    await refreshWidgetNow(rec.hash);
    expect(widgetStatus(rec)).toMatchObject({ doc: { big: { value: '07:30' } }, error: { code: 'widget_bad_shape:big.value', text: 'Okunamadı' } });
  });

  it("the owner's Stop wins: no hold, no call, the phone reads Durduruldu", async () => {
    rec = { ...rec, stoppedByOwner: true };
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).error !== null);
    expect(holds).toBe(0);
    expect(calls).toEqual([]);
    expect(widgetStatus(rec).error).toEqual({ code: 'app_stopped', text: 'Durduruldu' });
  });

  it('the hold follows Stop, Start and a new runtime of the App', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => holds === 1);
    rec = { ...rec, stoppedByOwner: true };
    await syncWidgets();
    expect(holds).toBe(0);
    rec = { ...rec, stoppedByOwner: false };
    await syncWidgets();
    expect(holds).toBe(1);
    // Forgotten and restored: the old hold sat on a runtime that is gone, the new one is held.
    runtime = {};
    await syncWidgets();
    expect(holds).toBe(1);
    expect(holdCalls).toBe(3);
  });

  it('a failed address is tried again instead of staying down', async () => {
    tunnelFails = 1;
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'error');
    // The sheet's refresh (and the minute pass, after its backoff) starts it again.
    await refreshWidgetNow(rec.hash);
    await until(() => widgetStatus(rec).address.state === 'on');
  });

  it('a minted QR is pending until a phone opens it; the phone never gets a doc-less summary over nothing', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).doc !== null);
    expect(widgetStatus(rec).installPending).toBe(false);
    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    expect(widgetStatus(rec).installPending).toBe(true);
    await get(new URL(link.url).pathname);
    expect(widgetStatus(rec).installPending).toBe(false);
  });

  it('forgetting a widget waits for a read already running, and nothing reads it after', async () => {
    setWidgetOn(home, rec.hash);
    let release!: () => void;
    const d = deps();
    d.runTool = async (r, tool) => { calls.push(`${r.slug}/${tool}`); await new Promise<void>((res) => { release = res; }); return answer; };
    startWidgetService({ deps: d });
    await until(() => calls.length === 1);
    let done = false;
    const gone = forgetWidget(rec.hash, home).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    release();
    await gone;
    expect(holds).toBe(0);
    await refreshWidgetNow(rec.hash);
    expect(calls).toEqual(['halo/widget']);
  });

  it('an App that leaves the Mac takes its widget and key with it', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => holds === 1 && widgetStatus(rec).address.state === 'on');
    await forgetWidget(rec.hash, home);
    expect(readWidgetStore(home)[rec.hash]).toBeUndefined();
    expect(holds).toBe(0);
    expect(widgetStateForTests()!.listener).toBeNull();
  });

  it('too many failures from one address are slowed down', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on');
    for (let i = 0; i < 30; i++) await get('/nope');
    const slow = await get(`/w/${rec.hash}.json`);
    expect(slow.status).toBe(429);
    expect(slow.headers['retry-after']).toBe('600');
  });
});

// ─── W-ADDR, W-ROWS: the widget on the App's permanent host (app-sabit-pwa) ──────────────

const FIXED = 'demo-mac-abcdefghij.dreamcontext.app';

/** A request to the App host rows as the App host listener hands it over (its own server here). */
async function onFixedHost(handle: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const server = http.createServer((req, res) => { void handle(req, res); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'GET', agent: false, headers: { host: FIXED, 'cf-connecting-ip': '203.0.113.9', ...headers } }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe('the widget on the permanent host (W-ADDR, W-ROWS)', () => {
  it('a live permanent host: no quick tunnel, temporary false, the QR and the summary are on that host', async () => {
    const changed: string[][] = [];
    setWidgetAddress({ liveHost: () => FIXED, widgetsChanged: (h) => { changed.push([...h]); }, prepare: async () => FIXED });
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).doc !== null);
    await syncWidgets();
    expect(children).toHaveLength(0);
    expect(widgetStateForTests()!.listener).toBeNull();
    expect(changed.some((h) => h.includes(rec.hash))).toBe(true);
    expect(widgetStatus(rec).address).toEqual({ state: 'on', url: `https://${FIXED}`, temporary: false });

    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    const url = new URL(link.url);
    expect(url.host).toBe(FIXED);
    expect(url.pathname).toBe('/__widget/install');
    const ticket = url.searchParams.get('t')!;
    const page = await onFixedHost((q, r) => widgetInstallPage(rec.hash, ticket, q, r));
    expect(page.status).toBe(200);
    expect(page.headers['referrer-policy']).toBe('strict-origin');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.body).toContain(`https://${FIXED}/__widget/summary.json`);
    const key = /&quot;key&quot;:&quot;([A-Za-z0-9_-]+)&quot;/.exec(page.body)?.[1];
    expect(key).toBeTruthy();
    // Single use.
    expect((await onFixedHost((q, r) => widgetInstallPage(rec.hash, ticket, q, r))).status).toBe(410);

    const sum = await onFixedHost((q, r) => widgetSummary(rec.hash, q, r), { authorization: `Bearer ${key}` });
    expect(sum.status).toBe(200);
    expect(JSON.parse(sum.body)).toMatchObject({ v: 1, app: { name: 'Halo Lamba' }, doc: { big: { value: '07:30' } } });
    expect(sum.headers['set-cookie']).toBeUndefined();
    expect((await onFixedHost((q, r) => widgetSummary(rec.hash, q, r))).status).toBe(404);
  });

  it('no live permanent host: the quick tunnel carries it (temporary), and a quick ticket never opens on the App host', async () => {
    let live: string | null = null;
    setWidgetAddress({ liveHost: () => live, widgetsChanged: () => {}, prepare: async () => null });
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on');
    expect(children).toHaveLength(1);
    expect(widgetStatus(rec).address).toMatchObject({ url: `https://${HOST}`, temporary: true });
    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    expect(new URL(link.url).host).toBe(HOST);
    const ticket = new URL(link.url).pathname.split('/').pop()!;
    live = FIXED;
    expect((await onFixedHost((q, r) => widgetInstallPage(rec.hash, ticket, q, r))).status).toBe(410);
    // The host came up: the next QR is on it.
    const next = mintInstallLink(rec.hash);
    if ('error' in next) throw new Error(next.error);
    expect(new URL(next.url).host).toBe(FIXED);
  });

  it('an App whose widget is off answers 404 and the gone page on its host', async () => {
    setWidgetAddress({ liveHost: () => FIXED, widgetsChanged: () => {}, prepare: async () => FIXED });
    startWidgetService({ deps: deps() });
    await syncWidgets();
    expect(mintInstallLink(rec.hash)).toEqual({ error: 'widget_off' });
    expect((await onFixedHost((q, r) => widgetSummary(rec.hash, q, r), { authorization: `Bearer ${'x'.repeat(43)}` })).status).toBe(404);
    expect((await onFixedHost((q, r) => widgetInstallPage(rec.hash, 'ab'.repeat(16), q, r))).status).toBe(410);
  });
});
