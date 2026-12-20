/**
 * The phone's Widgets board routes (widget-ekleme-2 C2, C3, C6, D3): G0 on every route (the Mac's
 * page or the owner's phone session; a share socket never, and no seed on a refused read), G1 on
 * installs (kept phone; a session phone 403 not_kept, a local agent 403 owner_page_only), G2/C6
 * (an unexposed project's App and dreamcontext widgets are absent and refused), two vaults give
 * two dreamcontext groups, the server's own contextRoot is never needed, no key in any JSON.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { addVault, listVaults } from '../../src/lib/vaults.js';
import type { AppRecord } from '../../src/lib/apps/registry.js';
import { dcSeeded, dcSourceKey, readWidgetStore, setWidgetConsent, threadsSeeded, THREADS_SOURCE } from '../../src/lib/apps/widget/store.js';
import { DEVICE_COOKIE, HandsfreeAuth, setMacHandsfreeAuthForTests } from '../../src/server/handsfree-auth.js';
import { markPhoneSocket, markShareSocket } from '../../src/server/phone-origin.js';
import { appWidgets, declStates } from '../../src/server/apps/widget-service.js';
import {
  handleWidgetBoardGet, handleWidgetBoardOrder, handleWidgetBoardSize, handleDcInstall, handleDcToggle, handleWidgetGalleryGet, setBoardDepsForTests,
} from '../../src/server/apps/widget-board.js';
import { emptySuperState } from '../../src/lib/super/types.js';

let home: string;
let exposed: Set<string>;
let fixed: boolean;
let superOf: Map<string, { session: string | null; enabled: boolean }>;
let apps: AppRecord[];
let auth: HandsfreeAuth;
let keptCookie: string;
let sessionCookie: string;

const prevDesktop = process.env.DREAMCONTEXT_DESKTOP;
beforeAll(() => { process.env.DREAMCONTEXT_DESKTOP = '1'; });
afterAll(() => { if (prevDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = prevDesktop; });

function vault(name: string): string {
  const p = join(home, 'projects', name);
  mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
  addVault(name, p, home);
  return p;
}

function app(name: string, vaultPath: string, hash: string): AppRecord {
  const root = join(vaultPath, 'apps', name.toLowerCase());
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({
    slug: name.toLowerCase(), name, backend: { command: 'node s.mjs', health: '/health' },
    actions: [{ id: 'kal', title: 'Kalori', method: 'GET', path: '/api/kal', does: 'Kalori.' }],
    widgets: [{ id: 'kalori', title: 'Kalori', tool: 'kal', sizes: ['small', 'medium'] }],
  }));
  return { slug: name.toLowerCase(), vault: '', projectRoot: vaultPath, root, hash, name, createdAt: '2026-12-12' } as AppRecord;
}

type Who = 'desktop' | 'agent' | 'kept' | 'session' | 'share' | 'cross';

function req(who: Who, method: string, body?: unknown): IncomingMessage {
  const s = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const socket: Record<string, unknown> = { remoteAddress: '127.0.0.1' };
  const headers: Record<string, string> = { host: '127.0.0.1:4173' };
  if (who === 'kept' || who === 'session') {
    markPhoneSocket(socket);
    headers.host = 'phone.example.dreamcontext.app';
    headers.cookie = who === 'kept' ? keptCookie : sessionCookie;
  }
  if (who === 'share') markShareSocket(socket);
  if (who === 'cross') { headers.origin = 'https://evil.example'; headers['sec-fetch-site'] = 'cross-site'; }
  Object.assign(s, { method, url: '/api/widgets/board', headers, socket });
  (s as PassThrough).end(body === undefined ? undefined : JSON.stringify(body));
  return s;
}

interface Out { status: number; body: Record<string, unknown>; text: string }
function res(): ServerResponse & { done: Promise<Out> } {
  let resolve!: (o: Out) => void;
  const done = new Promise<Out>((r) => { resolve = r; });
  const headers: Record<string, unknown> = {};
  const r = {
    statusCode: 200, headersSent: false,
    setHeader: (k: string, v: unknown) => { headers[k.toLowerCase()] = v; },
    getHeader: (k: string) => headers[k.toLowerCase()],
    writeHead(status: number, h?: Record<string, unknown>) { this.statusCode = status; Object.assign(headers, h ?? {}); return this; },
    end(text?: string) { this.headersSent = true; const t = String(text ?? ''); let b: Record<string, unknown> = {}; try { b = JSON.parse(t); } catch { /* html */ } resolve({ status: this.statusCode, body: b, text: t }); },
    done,
  };
  return r as unknown as ServerResponse & { done: Promise<Out> };
}

async function call(h: (q: IncomingMessage, s: ServerResponse) => Promise<void>, who: Who, method = 'GET', body?: unknown): Promise<Out> {
  const r = res();
  await h(req(who, method, body), r);
  return r.done;
}

let alpha: string;
let beta: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-board-'));
  alpha = vault('alpha');
  beta = vault('beta');
  exposed = new Set(['alpha', 'beta']);
  fixed = true;
  superOf = new Map([[join(alpha, '_dream_context'), { session: 'S1', enabled: true }], [join(beta, '_dream_context'), { session: 'S2', enabled: true }]]);
  apps = [app('Kal', alpha, 'aaaaaaaaaaaaaaaa'), app('Wallet', beta, 'bbbbbbbbbbbbbbbb')];
  mkdirSync(join(home, 'mac'), { recursive: true });
  auth = new HandsfreeAuth({ dir: join(home, 'mac') });
  keptCookie = `${DEVICE_COOKIE}=${auth.store.createDevice('iPhone · Safari', { kept: true })}`;
  sessionCookie = `${DEVICE_COOKIE}=${auth.store.createDevice('iPhone · Safari')}`;
  setMacHandsfreeAuthForTests(auth);
  setBoardDepsForTests({
    home: () => home,
    apps: () => apps,
    vaults: () => listVaults(home),
    exposed: (n) => exposed.has(n),
    fixedHost: () => fixed,
    phoneOrigin: () => 'https://phone.example.dreamcontext.app',
    readSuper: async (cr) => ({ ...emptySuperState(), ...(superOf.get(cr) ?? { session: null, enabled: false }) }) as never,
    superMtime: (cr) => (cr.includes('beta') ? 2 : 1),
    appFace: () => ({ fetchedAt: null, doc: null, error: null, image: null }),
    agentRows: async (vs) => { threadScans.push(vs.map((v) => v.name)); return []; },
    faceImage: async () => null,
  });
  threadScans = [];
});

/** Each agents read's projects: every registered one on the Mac, the exposed ones on the phone. */
let threadScans: string[][];

afterEach(() => {
  setBoardDepsForTests(null);
  setMacHandsfreeAuthForTests(null);
  rmSync(home, { recursive: true, force: true });
});

const ids = (o: Out) => (o.body.items as Array<{ key: string; id: string; vault: string; size: string }>).map((i) => `${i.vault}/${i.id}/${i.size}`);

describe('the Widgets board (widget-ekleme-2)', () => {
  it('G0: a share socket and a cross-site page get 403 and the board is not seeded; the Mac and the phone get it', async () => {
    expect((await call(handleWidgetBoardGet, 'share')).status).toBe(403);
    expect((await call(handleWidgetBoardOrder, 'cross', 'POST', { items: [] })).status).toBe(403);
    expect(dcSeeded(home)).toBe(false);
    const phone = await call(handleWidgetBoardGet, 'session');
    expect(phone.status).toBe(200);
    // D3: the most recently active Super's vault (beta) gets Waiting on you (medium) and Now (small);
    // threads-widget D8: Threads (medium) lands on top of them.
    expect(ids(phone)).toEqual(['/threads/medium', 'beta/waiting/medium', 'beta/now/small']);
    expect(dcSeeded(home)).toBe(true);
    expect(threadsSeeded(home)).toBe(true);
    expect((await call(handleWidgetBoardGet, 'desktop')).status).toBe(200);
  });

  it('D3: removing every seeded widget stays empty on the next open', async () => {
    await call(handleWidgetBoardGet, 'session');
    await call(handleDcToggle, 'session', 'POST', { vault: 'beta', id: 'waiting', on: false });
    await call(handleDcToggle, 'session', 'POST', { vault: 'beta', id: 'now', on: false });
    const after = await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: false });
    expect(after.body.items).toEqual([]);
    expect(readWidgetStore(home)[dcSourceKey(beta)]).toBeUndefined();
    expect(readWidgetStore(home)[THREADS_SOURCE]).toBeUndefined();
    expect((await call(handleWidgetBoardGet, 'session')).body.items).toEqual([]);
  });

  it('no dc seed while no exposed vault has its Super on; Threads still seeds once', async () => {
    superOf.clear();
    expect(ids(await call(handleWidgetBoardGet, 'session'))).toEqual(['/threads/medium']);
    expect(dcSeeded(home)).toBe(false);
  });

  it('no Threads seed and no Threads item while the caller sees no project', async () => {
    exposed = new Set();
    expect((await call(handleWidgetBoardGet, 'session')).body.items).toEqual([]);
    expect(threadsSeeded(home)).toBe(false);
    expect(threadScans).toEqual([]);
  });

  it('threads-sohbet-listesi C1: the item carries the agents of the caller\'s projects; the phone reads exposed projects only', async () => {
    const phone = await call(handleWidgetBoardGet, 'session');
    const item = (phone.body.items as Array<Record<string, unknown>>)[0];
    expect(item).toMatchObject({ source: 'dc', key: THREADS_SOURCE, scope: 'threads', id: 'threads', sizes: ['small', 'medium', 'large'], count: 0, error: null });
    expect(item.agents).toEqual({ faces: [], more: 0 });
    expect(threadScans).toEqual([['alpha', 'beta']]);
    exposed = new Set(['beta']);
    threadScans = [];
    await call(handleWidgetBoardGet, 'session');
    expect(threadScans).toEqual([['beta']]);
    threadScans = [];
    await call(handleWidgetBoardGet, 'desktop');
    expect(threadScans).toEqual([['alpha', 'beta']]);
  });

  it('threads-widget T3: a failed Threads read keeps the widget with an error, never a false "all read"', async () => {
    setBoardDepsForTests({
      home: () => home, apps: () => apps, vaults: () => listVaults(home), exposed: (n) => exposed.has(n), fixedHost: () => fixed,
      phoneOrigin: () => 'https://phone.example.dreamcontext.app',
      readSuper: async () => ({ ...emptySuperState(), session: null, enabled: false }) as never, superMtime: () => 1,
      appFace: () => ({ fetchedAt: null, doc: null, error: null, image: null }),
      agentRows: async () => { throw new Error('boom'); },
    });
    const item = (await call(handleWidgetBoardGet, 'session')).body.items as Array<Record<string, unknown>>;
    expect(item[0]).toMatchObject({ scope: 'threads', agents: null, error: { code: 'read_failed' } });
  });

  it('threads-widget T3/D9: gallery sends Threads once, first, static; /dc {scope} adds and removes; sizes and order work on it', async () => {
    const g = await call(handleWidgetGalleryGet, 'session');
    const sources = g.body.sources as Array<{ source: string; scope?: string; vault: string; widgets: Array<{ id: string; added: boolean }> }>;
    expect(sources[0]).toMatchObject({ source: 'dc', scope: 'threads', key: THREADS_SOURCE, vault: '' });
    expect(sources.filter((s) => s.scope === 'threads')).toHaveLength(1);
    expect(sources[0].widgets[0]).toMatchObject({ id: 'threads', added: false });
    // The gallery never scans Threads.
    expect(threadScans).toEqual([]);
    const on = await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: true, size: 'large' });
    expect(ids(on)[0]).toBe('/threads/large');
    expect(((await call(handleWidgetGalleryGet, 'session')).body.sources as typeof sources)[0].widgets[0].added).toBe(true);
    expect(ids(await call(handleWidgetBoardSize, 'session', 'POST', { key: THREADS_SOURCE, id: 'threads', size: 'small' }))[0]).toBe('/threads/small');
    expect((await call(handleDcToggle, 'session', 'POST', { scope: 'nope', on: true })).status).toBe(400);
    expect((await call(handleDcToggle, 'session', 'POST', { scope: 'threads' })).status).toBe(400);
    const off = await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: false });
    expect(ids(off).some((x) => x.startsWith('/threads'))).toBe(false);
    exposed = new Set();
    expect((await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: true })).body.error).toBe('no_project');
  });

  it('threads-widget T3: /dc/install {scope:threads} needs the widget on, a kept phone and the fixed host (409 on a temporary one)', async () => {
    expect((await call(handleDcInstall, 'kept', 'POST', { scope: 'threads' })).body.error).toBe('widget_off');
    await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: true });
    expect((await call(handleDcInstall, 'session', 'POST', { scope: 'threads' })).body.error).toBe('not_kept');
    fixed = false;
    const temp = await call(handleDcInstall, 'kept', 'POST', { scope: 'threads' });
    expect([temp.status, temp.body.error]).toEqual([409, 'no_fixed_host']);
    fixed = true;
    const ok = await call(handleDcInstall, 'kept', 'POST', { scope: 'threads' });
    expect(ok.status).toBe(200);
    expect(String(ok.body.url)).toMatch(/^https:\/\/phone\.example\.dreamcontext\.app\/__widget\/install\?t=[0-9a-f]{32}$/);
    expect((await call(handleDcInstall, 'kept', 'POST', { scope: 'other' })).status).toBe(400);
  });

  it('C6 + G2: an unexposed project\'s widgets are absent on the phone, still on the Mac; writes and installs refused', async () => {
    await call(handleWidgetBoardGet, 'desktop');
    const a = appWidgets(apps[0], undefined)!;
    setWidgetConsent(home, apps[0].hash, a.widgets[0].ds, declStates(a), new Date(), { sizes: ['small', 'medium'] });
    await call(handleDcToggle, 'desktop', 'POST', { vault: 'alpha', id: 'now', on: true });
    exposed = new Set(['beta']);
    const phone = await call(handleWidgetBoardGet, 'session');
    expect(ids(phone).some((x) => x.startsWith('alpha/'))).toBe(false);
    expect(ids(await call(handleWidgetBoardGet, 'desktop')).filter((x) => x.startsWith('alpha/'))).toEqual(['alpha/now/small', 'alpha/kalori/small']);
    expect((await call(handleDcToggle, 'session', 'POST', { vault: 'alpha', id: 'waiting', on: true })).status).toBe(403);
    expect((await call(handleWidgetBoardSize, 'session', 'POST', { key: apps[0].hash, id: 'kalori', size: 'medium' })).status).toBe(403);
    expect((await call(handleWidgetBoardOrder, 'session', 'POST', { items: [{ key: apps[0].hash, id: 'kalori' }] })).status).toBe(403);
    expect((await call(handleDcInstall, 'kept', 'POST', { vault: 'alpha' })).status).toBe(403);
    const gallery = await call(handleWidgetGalleryGet, 'session');
    expect((gallery.body.sources as Array<{ vault: string; scope?: string }>).every((s) => s.vault === 'beta' || s.scope === 'threads')).toBe(true);
  });

  it('a vault no longer registered drops its dreamcontext widgets', async () => {
    await call(handleWidgetBoardGet, 'session');
    rmSync(join(home, '.dreamcontext', 'vaults.json'));
    addVault('alpha', alpha, home);
    expect(ids(await call(handleWidgetBoardGet, 'session'))).toEqual(['/threads/medium']);
  });

  it('two vaults give two dreamcontext groups; Add puts on top; size only to an allowed one; order across sources persists', async () => {
    const g = await call(handleWidgetGalleryGet, 'session');
    const dc = (g.body.sources as Array<{ source: string; vault: string; scope?: string }>).filter((s) => s.source === 'dc' && !s.scope).map((s) => s.vault);
    expect(dc).toEqual(['alpha', 'beta']);
    await call(handleWidgetBoardGet, 'session');
    await call(handleDcToggle, 'session', 'POST', { scope: 'threads', on: false });
    const added = await call(handleDcToggle, 'session', 'POST', { vault: 'alpha', id: 'now', on: true });
    expect(ids(added)[0]).toBe('alpha/now/small');
    expect((await call(handleWidgetBoardSize, 'session', 'POST', { key: dcSourceKey(alpha), id: 'now', size: 'large' })).status).toBe(400);
    expect(ids(await call(handleWidgetBoardSize, 'session', 'POST', { key: dcSourceKey(alpha), id: 'now', size: 'medium' }))[0]).toBe('alpha/now/medium');
    const order = [{ key: dcSourceKey(beta), id: 'now' }, { key: dcSourceKey(alpha), id: 'now' }, { key: dcSourceKey(beta), id: 'waiting' }];
    const moved = await call(handleWidgetBoardOrder, 'session', 'POST', { items: order });
    expect(ids(moved)).toEqual(['beta/now/small', 'alpha/now/medium', 'beta/waiting/medium']);
    // Another device reads the same order (it lives in the store).
    expect(ids(await call(handleWidgetBoardGet, 'desktop'))).toEqual(['beta/now/small', 'alpha/now/medium', 'beta/waiting/medium']);
    // A partial reorder leaves the others in their slots.
    const partial = await call(handleWidgetBoardOrder, 'session', 'POST', { items: [{ key: dcSourceKey(beta), id: 'waiting' }, { key: dcSourceKey(beta), id: 'now' }] });
    expect(ids(partial)).toEqual(['beta/waiting/medium', 'alpha/now/medium', 'beta/now/small']);
  });

  it('G1: a dreamcontext install needs a kept phone and the fixed host; its answer is the only JSON with a key-bearing URL', async () => {
    await call(handleWidgetBoardGet, 'session');
    expect((await call(handleDcInstall, 'session', 'POST', { vault: 'beta' })).body.error).toBe('not_kept');
    expect((await call(handleDcInstall, 'agent', 'POST', { vault: 'beta' })).body.error).toBe('owner_page_only');
    fixed = false;
    const temp = await call(handleDcInstall, 'kept', 'POST', { vault: 'beta' });
    expect([temp.status, temp.body.error]).toEqual([409, 'no_fixed_host']);
    expect((await call(handleWidgetBoardGet, 'session')).body.homeScreen).toEqual({ dc: 'no_fixed_host' });
    fixed = true;
    const ok = await call(handleDcInstall, 'kept', 'POST', { vault: 'beta' });
    expect(ok.status).toBe(200);
    expect(String(ok.body.url)).toMatch(/^https:\/\/phone\.example\.dreamcontext\.app\/__widget\/install\?t=[0-9a-f]{32}$/);
    for (const h of [handleWidgetBoardGet, handleWidgetGalleryGet]) {
      const t = (await call(h, 'session')).text;
      expect(t).not.toMatch(/__widget\/install|keySha256|Bearer/);
    }
  });

  it('App consent from the phone: a session phone 403 not_kept; the board never runs an App tool', async () => {
    const { handleWidgetConsent } = await import('../../src/server/routes/apps-widget.js');
    const r = res();
    const q = req('session', 'POST', { id: 'kalori', declSha: 'x' });
    await handleWidgetConsent(q, r, { slug: 'kal' }, join(alpha, '_dream_context'));
    expect((await r.done).body.error).toBe('not_kept');
  });
});

describe('an App widget sent to the phone before the board (owner 2026-12-12: Halo Lamba, Wallet)', () => {
  /** The old single `widget` (`main`), sent with the pre-board store shape: on + since, no map. */
  function legacyApp(hash: string): AppRecord {
    const root = join(alpha, 'apps', 'halo');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({
      slug: 'halo', name: 'Halo', backend: { command: 'node s.mjs', health: '/health' },
      actions: [{ id: 'widget', title: 'W', method: 'GET', path: '/api/widget', does: 'W.' }],
      widget: { tool: 'widget', every: 15 },
    }));
    mkdirSync(join(home, '.dreamcontext', 'widgets'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, '.dreamcontext', 'widgets', 'apps.json'), JSON.stringify({ [hash]: { on: true, since: '2026-12-03T20:29:42.662Z' } }), { mode: 0o600 });
    return { slug: 'halo', vault: '', projectRoot: alpha, root, hash, name: 'Halo', createdAt: '2026-12-03' } as AppRecord;
  }

  it('is on the board, and the gallery calls it added only then', async () => {
    apps = [legacyApp('cccccccccccccccc')];
    expect(readWidgetStore(home).cccccccccccccccc.widgets).toBeUndefined();
    const g = await call(handleWidgetGalleryGet, 'session');
    const src = (g.body.sources as Array<{ key: string; widgets: Array<{ id: string; added: boolean }> }>).find((s) => s.key === 'cccccccccccccccc');
    expect(src?.widgets).toEqual([expect.objectContaining({ id: 'main', added: true })]);
    // The map is written out once, with the consent it had: the board now draws it.
    expect(readWidgetStore(home).cccccccccccccccc.widgets?.main).toEqual(expect.objectContaining({ on: true, consentAt: '2026-12-03T20:29:42.662Z' }));
    const b = await call(handleWidgetBoardGet, 'session');
    expect((b.body.items as Array<{ key: string; id: string }>).some((i) => i.key === 'cccccccccccccccc' && i.id === 'main')).toBe(true);
  });

  it('a refused or cross-site read writes nothing', async () => {
    apps = [legacyApp('cccccccccccccccc')];
    expect((await call(handleWidgetGalleryGet, 'share')).status).toBe(403);
    expect(readWidgetStore(home).cccccccccccccccc.widgets).toBeUndefined();
  });

  it('a Home Screen copy installed before the tap link is marked old, and so is any copy before v5 (its tap asks for the password); v5 is not', async () => {
    apps = [legacyApp('cccccccccccccccc')];
    const file = join(home, '.dreamcontext', 'widgets', 'apps.json');
    const at = (scriptV: number) => writeFileSync(file, JSON.stringify({ cccccccccccccccc: { on: true, since: '2026-12-03T20:29:42.662Z', keySha256: 'a'.repeat(64), scriptV } }), { mode: 0o600 });
    const old = async () => ((await call(handleWidgetBoardGet, 'session')).body.items as Array<{ key: string; oldCopy?: boolean }>).find((i) => i.key === 'cccccccccccccccc')?.oldCopy;
    at(2);
    expect(await old()).toBe(true);
    at(4);
    expect(await old()).toBe(true);
    at(5);
    expect(await old()).toBe(false);
  });
});
