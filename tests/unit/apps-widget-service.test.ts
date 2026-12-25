/**
 * The widget service (telefon-widget r2, D2-D5) with a fake tunnel: holds, refresh, the closed
 * listener (probe, keyed summary, one-time install page), off, the owner's Stop.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChildProcess } from 'node:child_process';
import type { AppRecord } from '../../src/lib/apps/registry.js';
import { readWidgetStore, setOneWidgetOff, setWidgetConsent, setWidgetOff, widgetImgDir, widgetStorePath } from '../../src/lib/apps/widget/store.js';
import { existsSync } from 'node:fs';
import { appWidgets, declStates, previewWidget, widgetImage, forgetWidget, mintInstallLink, setWidgetAddress, widgetInstallPage, widgetSummary, startWidgetService, stopWidgetService, syncWidgets, widgetStateForTests, widgetStatus, refreshWidgetNow, type WidgetDeps, type ToolAnswer, type ToolFailure } from '../../src/server/apps/widget-service.js';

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

/**
 * A widget turned on by the code before multi-widget (AC2): `{on, since}`, no `widgets` map. The
 * legacy arm of `servable` serves its `main` with no owner action.
 */
function setWidgetOn(h: string, hash: string): void {
  mkdirSync(dirname(widgetStorePath(h)), { recursive: true, mode: 0o700 });
  const prev = (() => { try { return readWidgetStore(h); } catch { return {}; } })();
  writeFileSync(widgetStorePath(h), JSON.stringify({ ...prev, [hash]: { on: true, since: '2026-12-02T10:00:00.000Z' } }), { mode: 0o600 });
}

function deps(): WidgetDeps {
  return {
    home: () => home,
    apps: () => [rec],
    runTool: async (r, tool) => { calls.push(`${r.slug}/${tool}`); return answer; },
    fetchImage: async () => ({ ok: false, code: 'not_an_image' }),
    storeImage: async () => ({ ok: false, code: 'not_an_image' }),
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
    // A long field is cut now (widget-coklu-gorsel D8); only a non-doc answer is refused.
    answer = { ok: true, status: 200, text: '<html>oops' };
    await refreshWidgetNow(rec.hash);
    expect(widgetStatus(rec)).toMatchObject({ doc: { big: { value: '07:30' } }, error: { code: 'widget_bad_shape:json', text: 'Okunamadı' } });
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

    // The pressed widget: its copy draws that one by default; a widget that is not on gets no ticket.
    expect(mintInstallLink(rec.hash, 'nope')).toEqual({ error: 'widget_off' });
    const pressed = mintInstallLink(rec.hash, 'main');
    if ('error' in pressed) throw new Error(pressed.error);
    const pp = await onFixedHost((q, r) => widgetInstallPage(rec.hash, new URL(pressed.url).searchParams.get('t')!, q, r));
    expect(pp.status).toBe(200);
    expect(pp.body).toContain(`https://${FIXED}/__widget/main.json`);
    expect(pp.body).not.toContain(`https://${FIXED}/__widget/summary.json`);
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

// ─── widget-coklu-gorsel: several widgets per App, consent, images (AC2, AC4, AC7) ─────────

/** An App with three widgets on one tool, told apart by `gorunum` (Ege's shape, D17). */
function multiApp(extra: Record<string, unknown> = {}): void {
  writeFileSync(join(rec.root, 'dreamcontext-app.json'), JSON.stringify({
    slug: 'halo', name: 'Ege', backend: { command: 'node s.mjs', health: '/health' },
    actions: [{ id: 'widget', title: 'Widget', method: 'GET', path: '/widget', does: 'Widget doc.', params: { gorunum: { type: 'enum', choices: ['bugun', 'kilo', 'mutfak'] } } }],
    widgets: [
      { id: 'bugun', title: 'Bugün <b>', tool: 'widget', params: { gorunum: 'bugun' }, sizes: ['medium', 'large'] },
      { id: 'kilo', title: 'Kilo', tool: 'widget', params: { gorunum: 'kilo' }, every: 30 },
      { id: 'mutfak', title: 'Mutfak', tool: 'widget', params: { gorunum: 'mutfak' }, sizes: ['small'] },
    ],
    ...extra,
  }));
}

function consent(...ids: string[]): void {
  for (const id of ids) {
    const a = appWidgets(rec, readWidgetStore(home)[rec.hash])!;
    setWidgetConsent(home, rec.hash, a.widgets.find((w) => w.decl.id === id)!.ds, declStates(a));
  }
}

/** Each gorunum answers its own doc; the call log keeps the params. */
function multiDeps(): WidgetDeps {
  const d = deps();
  d.runTool = async (r, tool, params) => {
    calls.push(`${r.slug}/${tool}?${new URLSearchParams(Object.entries(params ?? {}).map(([k, v]) => [k, String(v)])).toString()}`);
    const g = String(params?.gorunum ?? '');
    return { ok: true, status: 200, text: JSON.stringify({ title: g, big: { value: g.toUpperCase() } }) };
  };
  return d;
}

async function installKey(): Promise<string> {
  const link = mintInstallLink(rec.hash);
  if ('error' in link) throw new Error(link.error);
  const page = await get(new URL(link.url).pathname);
  expect(page.status).toBe(200);
  return /&quot;key&quot;:&quot;([A-Za-z0-9_-]+)&quot;/.exec(page.body)![1];
}

describe('several widgets per App (widget-coklu-gorsel)', () => {
  it('AC2: an entry written before multi-widget serves the same doc on summary.json and /w/<appKey>.json, no owner action', async () => {
    setWidgetOn(home, rec.hash);
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).doc !== null);
    const key = await installKey();
    const quick = JSON.parse((await get(`/w/${rec.hash}.json`, { authorization: `Bearer ${key}` })).body);
    const one = JSON.parse((await get(`/w/${rec.hash}/main.json`, { authorization: `Bearer ${key}` })).body);
    expect(quick.doc).toEqual({ v: 1, big: { value: '07:30', label: 'Sonraki alarm' }, rows: [{ label: 'Işık', value: 'Kapalı' }] });
    expect(one.doc).toEqual(quick.doc);
    expect(quick.widget).toEqual({ id: 'main', title: 'Halo Lamba', sizes: ['small', 'medium', 'large'], every: 15 });
    // The store still has no map: nothing was migrated behind the owner's back.
    expect(Object.prototype.hasOwnProperty.call(readWidgetStore(home)[rec.hash], 'widgets')).toBe(false);
  });

  it('AC4: one key, different docs per id; wrong key, unknown id and off answer the identical 404; summary.json is the first on widget', async () => {
    multiApp();
    consent('kilo', 'mutfak');
    startWidgetService({ deps: multiDeps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).widgets.filter((w) => w.doc).length === 2);
    expect(calls.sort()).toEqual(['halo/widget?gorunum=kilo', 'halo/widget?gorunum=mutfak']);
    const key = await installKey();
    const auth = { authorization: `Bearer ${key}` };
    const kilo = JSON.parse((await get(`/w/${rec.hash}/kilo.json`, auth)).body);
    const mutfak = JSON.parse((await get(`/w/${rec.hash}/mutfak.json`, auth)).body);
    expect(kilo).toMatchObject({ v: 1, app: { name: 'Ege' }, widget: { id: 'kilo', title: 'Kilo', every: 30 }, every: 30, doc: { big: { value: 'KILO' } } });
    expect(mutfak).toMatchObject({ widget: { id: 'mutfak', sizes: ['small'] }, doc: { big: { value: 'MUTFAK' } } });
    expect(JSON.parse((await get(`/w/${rec.hash}.json`, auth)).body).widget.id).toBe('kilo');

    const wrongKey = await get(`/w/${rec.hash}/kilo.json`, { authorization: `Bearer ${'x'.repeat(43)}` });
    const unknown = await get(`/w/${rec.hash}/nope.json`, auth);
    const off = await get(`/w/${rec.hash}/bugun.json`, auth);
    const traversal = await get(`/w/${rec.hash}/..%2Fx.json`, auth);
    for (const r of [wrongKey, unknown, off, traversal]) {
      expect(r.status).toBe(404);
      expect(r.body).toBe(wrongKey.body);
    }
    expect(off.headers['cache-control']).toBe('no-store');
  });

  it('a changed declaration answers consent_needed only with a valid key; summary.json falls to it when nothing else is on', async () => {
    multiApp();
    consent('kilo');
    startWidgetService({ deps: multiDeps() });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).widgets.some((w) => w.doc));
    const key = await installKey();
    // The App changes kilo's params: the owner's consent was for the old one.
    multiApp({ widgets: [{ id: 'kilo', title: 'Kilo', tool: 'widget', params: { gorunum: 'mutfak' } }] });
    await syncWidgets();
    expect(widgetStatus(rec).widgets[0].state).toBe('changed');
    const ok = await get(`/w/${rec.hash}/kilo.json`, { authorization: `Bearer ${key}` });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ v: 1, doc: null, error: { code: 'consent_needed', text: 'Waiting for approval on the Mac' } });
    const turkish = await get(`/w/${rec.hash}/kilo.json`, { authorization: `Bearer ${key}`, 'accept-language': 'tr-TR' });
    expect(JSON.parse(turkish.body).error.text).toBe("Mac'te onay bekliyor");
    expect(JSON.parse((await get(`/w/${rec.hash}.json`, { authorization: `Bearer ${key}` })).body).error.code).toBe('consent_needed');
    expect((await get(`/w/${rec.hash}/kilo.json`, { authorization: `Bearer ${'y'.repeat(43)}` })).status).toBe(404);
    // No doc of the changed widget is served from memory either.
    expect(widgetStateForTests()!.summaries.has(`${rec.hash}:kilo`)).toBe(false);
  });

  it('one widget off keeps the key and the others; the install page lists only on widgets, escaped, with a copy button each', async () => {
    multiApp();
    consent('bugun', 'kilo');
    startWidgetService({ deps: multiDeps() });
    await until(() => widgetStatus(rec).address.state === 'on');
    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    const page = await get(new URL(link.url).pathname);
    // widget-ekleme-2 D6: three steps, the Parameter list when more than one widget is on (en by default).
    expect(page.body).toContain('Put “Ege” on your iPhone Home Screen');
    expect(page.body).toContain('Copy script');
    expect(page.body).toContain('Bugün &lt;b&gt;');
    expect(page.body).not.toContain('Bugün <b>');
    expect(page.body).toContain('<code>kilo</code>');
    expect(page.body).not.toContain('<code>mutfak</code>');
    expect(page.body.match(/class="cp"/g)).toHaveLength(2);
    expect(readWidgetStore(home)[rec.hash]).toMatchObject({ scriptV: 2 }); // a temporary address: no tap link, so the copy counts as old (review r2)
    expect(widgetStatus(rec)).toMatchObject({ scriptV: 2, needsReinstall: false });

    setOneWidgetOff(home, rec.hash, 'bugun', declStates(appWidgets(rec, readWidgetStore(home)[rec.hash])));
    expect(readWidgetStore(home)[rec.hash].keySha256).toBeTruthy();
    expect(widgetStatus(rec).widgets.map((w) => w.state)).toEqual(['off', 'on', 'off']);
  });

  it('D14: a phone with the v1 script is told to reinstall only when the App has several widgets or blocks', async () => {
    setWidgetOn(home, rec.hash);
    const raw = readWidgetStore(home);
    writeFileSync(widgetStorePath(home), JSON.stringify({ [rec.hash]: { ...raw[rec.hash], keySha256: 'a'.repeat(64) } }), { mode: 0o600 });
    startWidgetService({ deps: deps() });
    await until(() => widgetStatus(rec).doc !== null);
    expect(widgetStatus(rec)).toMatchObject({ scriptV: 1, needsReinstall: false });
    answer = { ok: true, status: 200, text: JSON.stringify({ blocks: [{ type: 'ring', value: 3, max: 5, label: 'Su' }] }) };
    await refreshWidgetNow(rec.hash);
    expect(widgetStatus(rec)).toMatchObject({ scriptV: 1, needsReinstall: true });
  });
});

describe('widget images (AC7, D13, G4)', () => {
  const NAME = '0123456789abcdef.jpg';

  function imageDeps(stored: string[]): WidgetDeps {
    const d = multiDeps();
    d.runTool = async (_r, _t, params) => ({ ok: true, status: 200, text: JSON.stringify({ title: String(params?.gorunum), blocks: [{ type: 'ring', value: 1, max: 2 }, { type: 'image', url: '/foto/x.jpg', alt: 'Tarif' }] }) });
    d.fetchImage = async (_r, path) => { stored.push(path); return { ok: true, bytes: Buffer.from('png'), type: 'image/png' }; };
    d.storeImage = async (h) => { mkdirSync(widgetImgDir(h), { recursive: true }); writeFileSync(join(widgetImgDir(h), NAME), 'JPEGDATA'); return { ok: true, src: NAME, bytes: 8 }; };
    return d;
  }

  it('an image is served only with the key, only while a servable widget names it, no-store; a small-only widget fetches none', async () => {
    multiApp();
    consent('bugun', 'mutfak');
    const fetched: string[] = [];
    startWidgetService({ deps: imageDeps(fetched) });
    await until(() => widgetStatus(rec).address.state === 'on' && widgetStatus(rec).widgets.filter((w) => w.doc).length === 2);
    // mutfak is small only: no fetch, a warning instead.
    expect(fetched).toEqual(['/foto/x.jpg']);
    const mutfak = widgetStatus(rec).widgets.find((w) => w.id === 'mutfak')!;
    expect(mutfak.warnings).toEqual([{ field: 'blocks[1]', problem: 'image: this widget is small only; dropped' }]);
    const bugun = widgetStatus(rec).widgets.find((w) => w.id === 'bugun')!;
    expect(bugun.doc!.blocks).toContainEqual({ type: 'image', src: NAME, alt: 'Tarif' });
    expect(JSON.stringify(bugun.doc)).not.toContain('/foto/x.jpg');

    const key = await installKey();
    const img = await get(`/w/${rec.hash}/img/${NAME}`, { authorization: `Bearer ${key}` });
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.headers['cache-control']).toBe('no-store');
    expect(img.body).toBe('JPEGDATA');
    expect((await get(`/w/${rec.hash}/img/${NAME}`)).status).toBe(404);
    expect((await get(`/w/${rec.hash}/img/ffffffffffffffff.jpg`, { authorization: `Bearer ${key}` })).status).toBe(404);
    expect((await get(`/w/${rec.hash}/img/..%2Fapps.json`, { authorization: `Bearer ${key}` })).status).toBe(404);
    // The widget that names it goes off: the file is no longer served.
    setOneWidgetOff(home, rec.hash, 'bugun', declStates(appWidgets(rec, readWidgetStore(home)[rec.hash])));
    await syncWidgets();
    expect((await get(`/w/${rec.hash}/img/${NAME}`, { authorization: `Bearer ${key}` })).status).toBe(404);
  });

  it('a failed image is dropped with a warning and the rest of the doc still draws', async () => {
    multiApp();
    consent('bugun');
    const d = imageDeps([]);
    d.fetchImage = async () => ({ ok: false, code: 'not_a_read' });
    startWidgetService({ deps: d });
    await until(() => widgetStatus(rec).widgets[0].doc !== null);
    const w = widgetStatus(rec).widgets[0];
    expect(w.doc!.blocks).toEqual([{ type: 'ring', value: 1, max: 2 }]);
    expect(w.warnings).toEqual([{ field: 'blocks[1].url', problem: 'image: not_a_read; dropped' }]);
  });

  it('a restart deletes no image before every on widget was read once', async () => {
    multiApp();
    consent('bugun', 'kilo');
    mkdirSync(widgetImgDir(home), { recursive: true });
    const stale = join(widgetImgDir(home), 'ffffffffffffffff.jpg');
    writeFileSync(stale, 'old');
    let release!: () => void;
    const d = imageDeps([]);
    const first = d.runTool;
    d.runTool = async (r, t, params) => {
      if (params?.gorunum === 'kilo') await new Promise<void>((res) => { release = res; });
      return first(r, t, params);
    };
    startWidgetService({ deps: d });
    await until(() => widgetStatus(rec).widgets[0].doc !== null && typeof release === 'function');
    expect(existsSync(stale)).toBe(true);
    release();
    await until(() => !existsSync(stale));
    expect(existsSync(join(widgetImgDir(home), NAME))).toBe(true);
  });

  it('the sheet preview reads once, whatever the state, and returns the declSha and the image as a data URL', async () => {
    multiApp();
    startWidgetService({ deps: imageDeps([]) });
    const p = await previewWidget(rec, 'bugun');
    if (!p.ok) throw new Error(p.code);
    expect(p.declSha).toBe(appWidgets(rec, undefined)!.widgets[0].ds.declSha);
    expect(p.image).toBe(`data:image/jpeg;base64,${Buffer.from('JPEGDATA').toString('base64')}`);
    expect(widgetStateForTests()!.summaries.size).toBe(0);
    expect(await previewWidget(rec, 'nope')).toMatchObject({ ok: false, code: 'unknown_widget' });
  });

  it('the permanent host: /__widget/<id>.json and /__widget/img/<name> carry the same checks', async () => {
    setWidgetAddress({ liveHost: () => FIXED, widgetsChanged: () => {}, prepare: async () => FIXED });
    multiApp();
    consent('bugun');
    startWidgetService({ deps: imageDeps([]) });
    await until(() => widgetStatus(rec).widgets[0].doc !== null);
    const link = mintInstallLink(rec.hash);
    if ('error' in link) throw new Error(link.error);
    const page = await onFixedHost((q, r) => widgetInstallPage(rec.hash, new URL(link.url).searchParams.get('t')!, q, r));
    const key = /&quot;key&quot;:&quot;([A-Za-z0-9_-]+)&quot;/.exec(page.body)![1];
    expect(page.body).toContain(`https://${FIXED}/__widget/`);
    const auth = { authorization: `Bearer ${key}` };
    expect(JSON.parse((await onFixedHost((q, r) => widgetSummary(rec.hash, q, r, 'bugun'), auth)).body).widget.id).toBe('bugun');
    expect((await onFixedHost((q, r) => widgetSummary(rec.hash, q, r, 'kilo'), auth)).status).toBe(404);
    const img = await onFixedHost((q, r) => widgetImage(rec.hash, NAME, q, r), auth);
    expect(img.status).toBe(200);
    expect(img.headers['cache-control']).toBe('no-store');
    expect((await onFixedHost((q, r) => widgetImage(rec.hash, NAME, q, r))).status).toBe(404);
  });
});
