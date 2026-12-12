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
import { dcSeeded, dcSourceKey, readWidgetStore, setWidgetConsent } from '../../src/lib/apps/widget/store.js';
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
  });
});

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
    // D3: the most recently active Super's vault (beta) gets Waiting on you (medium) on top and Now (small).
    expect(ids(phone)).toEqual(['beta/waiting/medium', 'beta/now/small']);
    expect(dcSeeded(home)).toBe(true);
    expect((await call(handleWidgetBoardGet, 'desktop')).status).toBe(200);
  });

  it('D3: removing both seeded widgets stays empty on the next open', async () => {
    await call(handleWidgetBoardGet, 'session');
    await call(handleDcToggle, 'session', 'POST', { vault: 'beta', id: 'waiting', on: false });
    const after = await call(handleDcToggle, 'session', 'POST', { vault: 'beta', id: 'now', on: false });
    expect(after.body.items).toEqual([]);
    expect(readWidgetStore(home)[dcSourceKey(beta)]).toBeUndefined();
    expect((await call(handleWidgetBoardGet, 'session')).body.items).toEqual([]);
  });

  it('no seed while no exposed vault has its Super on', async () => {
    superOf.clear();
    expect((await call(handleWidgetBoardGet, 'session')).body.items).toEqual([]);
    expect(dcSeeded(home)).toBe(false);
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
    expect((gallery.body.sources as Array<{ vault: string }>).every((s) => s.vault === 'beta')).toBe(true);
  });

  it('a vault no longer registered drops its dreamcontext widgets', async () => {
    await call(handleWidgetBoardGet, 'session');
    rmSync(join(home, '.dreamcontext', 'vaults.json'));
    addVault('alpha', alpha, home);
    expect((await call(handleWidgetBoardGet, 'session')).body.items).toEqual([]);
  });

  it('two vaults give two dreamcontext groups; Add puts on top; size only to an allowed one; order across sources persists', async () => {
    const g = await call(handleWidgetGalleryGet, 'session');
    const dc = (g.body.sources as Array<{ source: string; vault: string }>).filter((s) => s.source === 'dc').map((s) => s.vault);
    expect(dc).toEqual(['alpha', 'beta']);
    await call(handleWidgetBoardGet, 'session');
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
