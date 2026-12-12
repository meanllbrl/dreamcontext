/**
 * G6 (widget-ekleme-2): dreamcontext's widgets on the Mac's phone host for the Scriptable copy.
 * One identical 404 for a wrong key, an unknown id, a removed widget, an unexposed vault, a
 * temporary host, a missing client IP and any method but GET; 429 after the fail window; no
 * cookie read or set; `summary.json` = the first on widget; the one-time install page (one use, the key
 * rotates, en/tr); a key of vault A never answers vault B; the quick listener never answers a
 * dc source key.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { addVault, listVaults } from '../../src/lib/vaults.js';
import { dcSourceKey, placeDcWidget, readWidgetStore, setDcKey, unplaceDcWidget } from '../../src/lib/apps/widget/store.js';
import { phoneWidgetRows, setBoardDepsForTests } from '../../src/server/apps/widget-board.js';
import { phoneGate } from '../../src/server/middleware.js';
import { emptySuperState } from '../../src/lib/super/types.js';

let home: string;
let alpha: string;
let beta: string;
let exposed: Set<string>;
let fixed: boolean;
let clock: number;

const KEY_A = 'A'.repeat(43);
const KEY_B = 'B'.repeat(43);

function vault(name: string): string {
  const p = join(home, 'projects', name);
  mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
  addVault(name, p, home);
  return p;
}

interface Out { status: number; body: Record<string, unknown>; text: string; headers: Record<string, unknown> }

async function hit(path: string, o: { key?: string; method?: string; ip?: string | null; lang?: string } = {}): Promise<Out> {
  const q = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const headers: Record<string, string> = { host: 'phone.example.dreamcontext.app' };
  if (o.key) headers.authorization = `Bearer ${o.key}`;
  if (o.ip !== null) headers['cf-connecting-ip'] = o.ip ?? '203.0.113.7';
  if (o.lang) headers['accept-language'] = o.lang;
  Object.assign(q, { method: o.method ?? 'GET', url: path, headers, socket: {} });
  (q as PassThrough).end();
  let resolve!: (x: Out) => void;
  const done = new Promise<Out>((r) => { resolve = r; });
  const h: Record<string, unknown> = {};
  const r = {
    statusCode: 200, headersSent: false,
    setHeader: (k: string, v: unknown) => { h[k.toLowerCase()] = v; },
    getHeader: (k: string) => h[k.toLowerCase()],
    writeHead(status: number, more?: Record<string, unknown>) { this.statusCode = status; for (const [k, v] of Object.entries(more ?? {})) h[k.toLowerCase()] = v; return this; },
    end(text?: string) { const t = String(text ?? ''); let b: Record<string, unknown> = {}; try { b = JSON.parse(t); } catch { /* html */ } resolve({ status: this.statusCode, body: b, text: t, headers: h }); },
    destroy() {},
  } as unknown as ServerResponse;
  const pathname = path.split('?')[0];
  expect(phoneWidgetRows(q, r, pathname)).toBe(true);
  return done;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-g6-'));
  alpha = vault('alpha');
  beta = vault('beta');
  exposed = new Set(['alpha', 'beta']);
  fixed = true;
  clock = Date.parse('2026-12-12T12:00:00Z');
  setBoardDepsForTests({
    home: () => home,
    apps: () => [],
    vaults: () => listVaults(home),
    exposed: (n) => exposed.has(n),
    fixedHost: () => fixed,
    phoneOrigin: () => 'https://phone.example.dreamcontext.app',
    readSuper: async () => ({ ...emptySuperState(), session: 'S', enabled: true, pad: [{ id: 'n1', section: 'now', text: 'Fixing the paywall', at: clock }, { id: 'n2', section: 'waiting', text: 'Pick a design', at: clock }] }) as never,
    superMtime: () => 1,
    now: () => clock,
  });
  placeDcWidget(home, alpha, 'waiting', 'medium');
  placeDcWidget(home, alpha, 'now', 'small');
  setDcKey(home, alpha, KEY_A);
  placeDcWidget(home, beta, 'waiting', 'medium');
  setDcKey(home, beta, KEY_B);
});

afterEach(() => {
  setBoardDepsForTests(null);
  rmSync(home, { recursive: true, force: true });
});

const NOT_FOUND = { status: 404, text: JSON.stringify({ error: 'not_found' }) };
const same = (o: Out) => ({ status: o.status, text: o.text });

describe('G6: dreamcontext widgets on the phone host', () => {
  it('the right key reads its own vault; summary.json is waiting; no cookie set', async () => {
    const w = await hit('/__widget/waiting.json', { key: KEY_A });
    expect(w.status).toBe(200);
    expect(w.body).toMatchObject({ v: 1, widget: { id: 'waiting', title: 'Waiting on you' }, doc: { big: { value: '1' } } });
    expect(w.headers['set-cookie']).toBeUndefined();
    expect((await hit('/__widget/summary.json', { key: KEY_A })).body).toMatchObject({ widget: { id: 'waiting' } });
    expect((await hit('/__widget/now.json', { key: KEY_A })).body).toMatchObject({ widget: { id: 'now' }, doc: { rows: [{ label: 'Fixing the paywall' }] } });
  });

  it('one identical 404: wrong key, unknown id, removed widget, unexposed vault, temporary host, no client IP, a POST', async () => {
    expect(same(await hit('/__widget/waiting.json', { key: 'Z'.repeat(43) }))).toEqual(NOT_FOUND);
    expect(same(await hit('/__widget/kalori.json', { key: KEY_A }))).toEqual(NOT_FOUND);
    expect(same(await hit('/__widget/img/0123456789abcdef.jpg', { key: KEY_A }))).toEqual(NOT_FOUND);
    // vault B's key never reads A's Now (B has no Now on).
    expect(same(await hit('/__widget/now.json', { key: KEY_B }))).toEqual(NOT_FOUND);
    expect(same(await hit('/__widget/waiting.json', { key: KEY_A, ip: null }))).toEqual(NOT_FOUND);
    expect(same(await hit('/__widget/waiting.json', { key: KEY_A, method: 'POST' }))).toEqual(NOT_FOUND);
    fixed = false;
    expect(same(await hit('/__widget/waiting.json', { key: KEY_A }))).toEqual(NOT_FOUND);
    fixed = true;
    exposed = new Set(['beta']);
    expect(same(await hit('/__widget/waiting.json', { key: KEY_A }))).toEqual(NOT_FOUND);
    expect((await hit('/__widget/waiting.json', { key: KEY_B })).status).toBe(200);
    exposed = new Set(['alpha', 'beta']);
    unplaceDcWidget(home, alpha, 'now');
    expect(same(await hit('/__widget/now.json', { key: KEY_A }))).toEqual(NOT_FOUND);
    // The last one removed drops the entry and its key.
    unplaceDcWidget(home, alpha, 'waiting');
    expect(readWidgetStore(home)[dcSourceKey(alpha)]).toBeUndefined();
    expect(same(await hit('/__widget/waiting.json', { key: KEY_A }))).toEqual(NOT_FOUND);
  });

  it('429 after the fail window fills, for that IP only', async () => {
    for (let i = 0; i < 30; i++) await hit('/__widget/waiting.json', { key: 'Z'.repeat(43), ip: '198.51.100.1' });
    expect((await hit('/__widget/waiting.json', { key: KEY_A, ip: '198.51.100.1' })).status).toBe(429);
    expect((await hit('/__widget/waiting.json', { key: KEY_A, ip: '198.51.100.2' })).status).toBe(200);
    clock += 11 * 60_000;
    expect((await hit('/__widget/waiting.json', { key: KEY_A, ip: '198.51.100.1' })).status).toBe(200);
  });

  it('the install page: one use, the key rotates, tr by Accept-Language, CSP with frame-ancestors none', async () => {
    const { handleDcInstall } = await import('../../src/server/apps/widget-board.js');
    // Minted through the route's own ticket map: a kept phone is simulated by the desktop owner path below.
    const ticket = await mintFor('alpha', handleDcInstall);
    const page = await hit(`/__widget/install?t=${ticket}`, { lang: 'tr-TR,tr;q=0.9' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('iPhone ana ekranına');
    expect(String(page.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(page.headers['referrer-policy']).toBe('strict-origin');
    // The old key stops; the new one is in the page.
    expect((await hit('/__widget/waiting.json', { key: KEY_A })).status).toBe(404);
    const key = /"key":"([A-Za-z0-9_-]{20,128})"/.exec(page.text.replace(/&quot;/g, '"'))?.[1];
    expect(key).toBeTruthy();
    expect((await hit('/__widget/waiting.json', { key: key! })).status).toBe(200);
    expect((await hit(`/__widget/install?t=${ticket}`)).status).toBe(410);
    expect((await hit('/__widget/install?t=' + '0'.repeat(32))).status).toBe(410);
  });

  it('summary.json answers the first widget that is on: Now when only Now is on', async () => {
    unplaceDcWidget(home, alpha, 'waiting');
    setDcKey(home, alpha, KEY_A);
    const s = await hit('/__widget/summary.json', { key: KEY_A });
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ widget: { id: 'now' }, doc: { rows: [{ label: 'Fixing the paywall' }] } });
  });

  it('the install page of a pressed widget draws that widget by default and names it; an off one is refused', async () => {
    const { handleDcInstall } = await import('../../src/server/apps/widget-board.js');
    const page = await hit(`/__widget/install?t=${await mintFor('alpha', handleDcInstall, 'now')}`);
    expect(page.status).toBe(200);
    const text = page.text.replace(/&quot;/g, '"');
    expect(text).toContain('"url0":"https://phone.example.dreamcontext.app/__widget/now.json"');
    expect(text).toContain('<h1>Put “Now” on your iPhone Home Screen</h1>');
    // The other widget is offered by Parameter; the pressed one is the default, not listed.
    expect(text).toContain('data-id="waiting"');
    expect(text).not.toContain('data-id="now"');
    // No id: the summary address, as before.
    const plain = (await hit(`/__widget/install?t=${await mintFor('alpha', handleDcInstall)}`)).text.replace(/&quot;/g, '"');
    expect(plain).toContain('"url0":"https://phone.example.dreamcontext.app/__widget/summary.json"');
    // Beta has no Now on: asking for its copy is refused, no ticket.
    await expect(mintFor('beta', handleDcInstall, 'now')).rejects.toThrow();
  });

  it('a Super that cannot be read answers no doc, so the phone keeps its last copy (never a false zero)', async () => {
    setBoardDepsForTests({
      home: () => home, apps: () => [], vaults: () => listVaults(home), exposed: (n) => exposed.has(n),
      fixedHost: () => true, phoneOrigin: () => 'https://phone.example.dreamcontext.app',
      readSuper: async () => { throw new Error('locked'); }, superMtime: () => 1, now: () => clock,
    });
    const r = await hit('/__widget/waiting.json', { key: KEY_A });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ v: 1, widget: { id: 'waiting' }, doc: null, error: { code: 'read_failed' } });
  });

  it('the phone gate answers /__widget before its session and origin checks, and nothing else under it', async () => {
    const q = Object.assign(new PassThrough(), { method: 'POST', url: '/__widget/waiting.json', headers: { host: 'phone.example.dreamcontext.app', 'cf-connecting-ip': '203.0.113.7' }, socket: {} }) as unknown as IncomingMessage;
    let status = 0;
    const r = { setHeader() {}, writeHead(s: number) { status = s; return this; }, end() {}, headersSent: false } as unknown as ServerResponse;
    const ctx = { headers: {}, classify: () => { throw new Error('classified'); }, originAllowed: () => false, onPublic: () => {}, landing: () => false, widgetRows: phoneWidgetRows };
    expect(phoneGate(q, r, ctx as never)).toBe(false);
    await new Promise((x) => setTimeout(x, 10));
    expect(status).toBe(404);
  });
});

/** A ticket for `vault`, minted as the owner's kept phone would (the G1 gate itself is pinned in apps-widget-board.test.ts). */
async function mintFor(vaultName: string, h: (q: IncomingMessage, s: ServerResponse) => Promise<void>, id?: string): Promise<string> {
  const { HandsfreeAuth, DEVICE_COOKIE, setMacHandsfreeAuthForTests } = await import('../../src/server/handsfree-auth.js');
  const { markPhoneSocket } = await import('../../src/server/phone-origin.js');
  mkdirSync(join(home, 'mac'), { recursive: true });
  const auth = new HandsfreeAuth({ dir: join(home, 'mac') });
  setMacHandsfreeAuthForTests(auth);
  try {
    const socket = {};
    markPhoneSocket(socket);
    const q = Object.assign(new PassThrough(), { method: 'POST', url: '/api/widgets/dc/install', headers: { host: 'phone.example.dreamcontext.app', cookie: `${DEVICE_COOKIE}=${auth.store.createDevice('iPhone', { kept: true })}` }, socket }) as unknown as IncomingMessage & PassThrough;
    (q as PassThrough).end(JSON.stringify({ vault: vaultName, id }));
    let text = '';
    const r = { statusCode: 200, setHeader() {}, writeHead(s: number) { this.statusCode = s; return this; }, end(t: string) { text = t; } } as unknown as ServerResponse;
    await h(q, r);
    const url = JSON.parse(text).url as string;
    return new URL(url).searchParams.get('t')!;
  } finally {
    setMacHandsfreeAuthForTests(null);
  }
}
