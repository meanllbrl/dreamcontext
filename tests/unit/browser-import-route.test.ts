/**
 * The browser import routes (plan chrome-cookie-aktar C2, criteria 5-8): owner page only before
 * the body is read (G1), only the named sites' rows (G4), no value in any answer, error, log line
 * or file outside the target profile (G3), and writes only into a live browser on its identity's
 * kept profile (D7, G6).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { chatBrowserWho, registerChatBrowser, resetChatPanelsForTests } from '../../src/server/chat-panel.js';
import { MIRROR_COMMANDS, userDataDirOf, type BrowserMirror } from '../../src/server/browser-mirror.js';

const panel = vi.hoisted(() => ({ opened: [] as boolean[], mirror: null as unknown, live: false }));
vi.mock('../../src/server/panel-browser.js', async (orig) => {
  const real = await orig<typeof import('../../src/server/panel-browser.js')>();
  return {
    ...real,
    panelState: () => (panel.live ? 'live' : 'idle'),
    panelImportMirror: async (_root: string, open: boolean) => {
      panel.opened.push(open);
      if (open) panel.live = true;
      return panel.live && panel.mirror ? { ok: true, mirror: panel.mirror } : { ok: false, reason: 'not_live' };
    },
  };
});
const browsersHome = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../src/lib/browser-profiles.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/browser-profiles.js')>();
  return { ...real, existingProfile: () => browsersHome.dir || null };
});

const routes = await import('../../src/server/routes/browser-import.js');

const KEY = 'k'.repeat(64);
const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const CANARY = 'CANARY-c00k1e-VALUE-7f3a';

type Res = ServerResponse & { status: number; json: Record<string, unknown>; raw: string };

function req(o: { body?: unknown; raw?: string; url?: string; method?: string; headers?: Record<string, string>; never?: boolean }): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { ...(o.headers ?? {}) }, socket: { remoteAddress: '127.0.0.1' }, method: o.method ?? 'POST', url: o.url ?? '/' });
  if (!o.never) setImmediate(() => { (r as unknown as PassThrough).end(o.raw ?? (o.body === undefined ? '' : JSON.stringify(o.body))); });
  return r;
}

function res(): Res {
  const out = { status: 0, json: {}, raw: '' } as Res;
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.raw = b ?? ''; out.json = b ? JSON.parse(b) : {}; };
  return out;
}

const owner = { ...PAGE, [OWNER_KEY_HEADER]: KEY };

function fakeMirror(profile: string, o: { url?: string; write?: boolean; live?: boolean } = {}): BrowserMirror & { set: unknown[]; commands: string[] } {
  const m = {
    set: [] as unknown[],
    commands: [] as string[],
    shownPage: () => (o.live === false ? null : { url: o.url ?? 'https://dashboard.stripe.com/login', title: 'Stripe' }),
    attachNow: async () => o.live !== false,
    tabs: () => [{ id: 't1', url: o.url ?? 'https://dashboard.stripe.com/login', title: 'Stripe' }],
    shownTab: () => 't1',
    command: async (method: string) => { m.commands.push(method); return {}; },
    importCookies: async (c: unknown[]) => { if (o.write === false) return false; m.set.push(...c); return true; },
    expireSiteCookies: async () => 3,
    userDataDir: () => profile,
  };
  return m as unknown as BrowserMirror & { set: unknown[]; commands: string[] };
}

const row = (host: string, value = CANARY, over: Record<string, unknown> = {}) => ({
  host_key: host, name: 'sid', value, path: '/', expires_utc: (Math.floor(Date.now() / 1000) + 3600 + 11_644_473_600) * 1e6, has_expires: 1, is_secure: 1, is_httponly: 1, samesite: 1, ...over,
});

let dir: string;
let ctx: string;
let profile: string;
const logs: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bi-route-'));
  ctx = join(dir, 'Orbit', '_dream_context');
  mkdirSync(ctx, { recursive: true });
  profile = join(dir, 'browsers', 'project');
  mkdirSync(profile, { recursive: true });
  browsersHome.dir = profile;
  panel.opened = [];
  panel.live = false;
  panel.mirror = null;
  setOwnerKey(KEY);
  resetChatPanelsForTests();
  logs.length = 0;
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
  }
});
afterEach(() => {
  setOwnerKey(null);
  resetChatPanelsForTests();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function filesOutsideProfileHold(text: string): boolean {
  const walk = (d: string): boolean => readdirSync(d).some((n) => {
    const p = join(d, n);
    if (p === profile) return false;
    return statSync(p).isDirectory() ? walk(p) : readFileSync(p, 'utf-8').includes(text);
  });
  return walk(dir);
}

async function importAs(body: unknown, headers: Record<string, string> = owner, raw?: string): Promise<Res> {
  const out = res();
  await routes.handleBrowserImportImport(req({ body, raw, headers }), out, {}, ctx);
  return out;
}

const chatTarget = { kind: 'chat', chat: 'chat-a' };
const from = { source: 'chrome', profile: 'Profile 1' };

describe('G1: owner page only, refused before the body is read (criterion 6)', () => {
  const handlers: Array<[string, (rq: IncomingMessage, rs: ServerResponse, p: Record<string, string>, c: string) => Promise<void>, string]> = [
    ['sources', (rq, rs) => routes.handleBrowserImportSources(rq, rs), 'GET'],
    ['state', routes.handleBrowserImportState, 'GET'],
    ['sites', routes.handleBrowserImportSites, 'POST'],
    ['import', routes.handleBrowserImportImport, 'POST'],
    ['remove', routes.handleBrowserImportRemove, 'POST'],
  ];
  for (const [name, h, method] of handlers) {
    it(`${name}: no key, a wrong key, forged page headers without the key → 403`, async () => {
      for (const headers of [{}, { ...PAGE, [OWNER_KEY_HEADER]: 'x'.repeat(64) }, PAGE]) {
        const out = res();
        // A body that never ends: the answer comes anyway, so it was never awaited.
        await h(req({ method, headers, never: true, url: '/?target=super' }), out, {}, ctx);
        expect(out.status).toBe(403);
        expect(out.json.reason).toBe('owner_page_only');
      }
    });
  }
  it('a GET as the real page sends it (no Origin on a same-origin GET) passes with the key, never without it', async () => {
    const read = { host: '127.0.0.1:4173', 'sec-fetch-site': 'same-origin' };
    const pass = res();
    await routes.handleBrowserImportSources(req({ method: 'GET', headers: { ...read, [OWNER_KEY_HEADER]: KEY } }), pass);
    expect(pass.status).toBe(200);
    const st = res();
    await routes.handleBrowserImportState(req({ method: 'GET', url: '/?target=super', headers: { ...read, [OWNER_KEY_HEADER]: KEY } }), st, {}, ctx);
    expect(st.json.ok).toBe(true);
    for (const headers of [read, { ...read, 'sec-fetch-site': 'cross-site', [OWNER_KEY_HEADER]: KEY }, { [OWNER_KEY_HEADER]: KEY, host: '127.0.0.1:4173' }, { ...read, origin: 'http://evil.test', [OWNER_KEY_HEADER]: KEY }]) {
      const out = res();
      await routes.handleBrowserImportSources(req({ method: 'GET', headers }), out);
      expect(out.status).toBe(403);
    }
    // A POST without its Origin stays refused, key or not.
    const post = res();
    await routes.handleBrowserImportSites(req({ method: 'POST', headers: { ...read, 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY }, never: true }), post, {}, ctx);
    expect(post.status).toBe(403);
  });

  it('passes with the owner key', async () => {
    const out = res();
    await routes.handleBrowserImportSources(req({ method: 'GET', headers: owner }), out);
    expect(out.status).toBe(200);
    expect(out.json.ok).toBe(true);
  });
});

describe('/import: only the named sites, no value anywhere but the target (criteria 5, 7)', () => {
  it('writes into the chat browser on its kept profile, reloads the shown tab, records without values', async () => {
    const m = fakeMirror(profile);
    registerChatBrowser('chat-a', m, () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    const out = await importAs({ target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com'), row('dashboard.stripe.com')], skipped: 2 });
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ ok: true, imported: [{ site: 'stripe.com', count: 2 }], skipped: 2, reloaded: true });
    expect(m.set).toHaveLength(2);
    expect(m.commands).toContain('Page.reload');
    expect(out.raw).not.toContain(CANARY);
    expect(logs.join('\n')).not.toContain(CANARY);
    expect(filesOutsideProfileHold(CANARY)).toBe(false);
    const record = readFileSync(join(profile, '.dreamcontext-imports.json'), 'utf-8');
    expect(record).toContain('stripe.com');
    expect(record).not.toContain(CANARY);
  });

  it('a cookie outside the named sites refuses the whole request', async () => {
    const m = fakeMirror(profile);
    registerChatBrowser('chat-a', m, () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    const out = await importAs({ target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com'), row('.notstripe.com')], skipped: 0 });
    expect(out.json).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(m.set).toHaveLength(0);
    expect(out.raw).not.toContain(CANARY);
  });

  it('a write failure, a malformed body and an oversized body leak nothing', async () => {
    const m = fakeMirror(profile, { write: false });
    registerChatBrowser('chat-a', m, () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    const failed = await importAs({ target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com')], skipped: 0 });
    expect(failed.json).toMatchObject({ ok: false, reason: 'write_failed' });
    const malformed = await importAs(undefined, owner, `{"target":{"kind":"chat","chat":"chat-a"},"cookies":[{"value":"${CANARY}"`);
    expect(malformed.json.reason).toBe('write_failed');
    const big = await importAs(undefined, owner, JSON.stringify({ target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com', CANARY + 'x'.repeat(routes.IMPORT_BODY_MAX))] }));
    expect(big.status).toBe(413);
    for (const o of [failed, malformed, big]) expect(o.raw).not.toContain(CANARY);
    expect(logs.join('\n')).not.toContain(CANARY);
    expect(filesOutsideProfileHold(CANARY)).toBe(false);
  });

  it('no sites → no_sites; only expired rows → site_not_signed_in', async () => {
    registerChatBrowser('chat-a', fakeMirror(profile), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    expect((await importAs({ target: chatTarget, sites: [], from, cookies: [], skipped: 0 })).json.reason).toBe('no_sites');
    const expired = row('.stripe.com', CANARY, { expires_utc: 13_000_000_000_000_000 });
    expect((await importAs({ target: chatTarget, sites: ['stripe.com'], from, cookies: [expired], skipped: 0 })).json.reason).toBe('site_not_signed_in');
  });

  it('a chat with no browser, or one that idle-closed → not_live; not on its kept profile → temp_browser', async () => {
    const body = { target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com')], skipped: 0 };
    expect((await importAs(body)).json.reason).toBe('not_live');
    const un = registerChatBrowser('chat-a', fakeMirror(profile, { live: false }), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    expect((await importAs(body)).json.reason).toBe('not_live');
    un();
    const un2 = registerChatBrowser('chat-a', fakeMirror(profile), () => false, { identity: { kind: 'project' }, mode: 'shared', profile: null });
    expect((await importAs(body)).json.reason).toBe('temp_browser');
    un2();
    // Registered as on the profile, but the attached Chrome runs another user-data-dir.
    registerChatBrowser('chat-a', fakeMirror(join(dir, 'elsewhere')), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    expect((await importAs(body)).json.reason).toBe('temp_browser');
    // No `who` at all (an older registration): not importable.
    resetChatPanelsForTests();
    registerChatBrowser('chat-a', fakeMirror(profile), () => false);
    expect((await importAs(body)).json.reason).toBe('temp_browser');
  });

  it('a super target with its panel closed is opened first, then written', async () => {
    const m = fakeMirror(profile);
    panel.mirror = m;
    const out = await importAs({ target: { kind: 'super' }, sites: ['stripe.com'], from, cookies: [row('.stripe.com')], skipped: 0 });
    expect(panel.opened[0]).toBe(true);
    expect(out.json.ok).toBe(true);
    expect(m.set).toHaveLength(1);
  });
});

describe('/remove and /state', () => {
  it('remove expires the site in the browser and forgets the record', async () => {
    registerChatBrowser('chat-a', fakeMirror(profile), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    await importAs({ target: chatTarget, sites: ['stripe.com'], from, cookies: [row('.stripe.com')], skipped: 0 });
    const out = res();
    await routes.handleBrowserImportRemove(req({ body: { target: chatTarget, site: 'stripe.com' }, headers: owner }), out, {}, ctx);
    expect(out.json).toMatchObject({ ok: true, removed: 3 });
    expect(readFileSync(join(profile, '.dreamcontext-imports.json'), 'utf-8')).not.toContain('stripe.com');
  });

  it('state names whose browser and whether it is live', async () => {
    const closed = res();
    await routes.handleBrowserImportState(req({ method: 'GET', url: '/?chat=chat-a', headers: owner }), closed, {}, ctx);
    expect(closed.json).toMatchObject({ ok: true, live: false });
    registerChatBrowser('chat-a', fakeMirror(profile), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    const live = res();
    await routes.handleBrowserImportState(req({ method: 'GET', url: '/?chat=chat-a', headers: owner }), live, {}, ctx);
    expect(live.json).toMatchObject({ ok: true, live: true, mode: 'profile', identity: { kind: 'project' } });
    const sup = res();
    await routes.handleBrowserImportState(req({ method: 'GET', url: '/?target=super', headers: owner }), sup, {}, ctx);
    expect(sup.json).toMatchObject({ ok: true, live: false, identity: { kind: 'super' } });
  });
});

describe('mirror and registry (criterion 8)', () => {
  it('MIRROR_COMMANDS has no Storage method: no owner op route can send one', () => {
    expect([...MIRROR_COMMANDS].filter((m) => m.startsWith('Storage.') || m.startsWith('Network.'))).toEqual([]);
  });
  it('registerChatBrowser keeps who; unregister clears it', () => {
    const un = registerChatBrowser('chat-z', fakeMirror(profile), () => false, { identity: { kind: 'project' }, mode: 'profile', profile });
    expect(chatBrowserWho('chat-z')).toEqual({ registered: true, who: { identity: { kind: 'project' }, mode: 'profile', profile } });
    un();
    expect(chatBrowserWho('chat-z')).toEqual({ registered: false, who: null });
  });
});

describe("the attached Chrome's profile folder (G6)", () => {
  it('reads --user-data-dir from the command line, quoted or not, a space inside the path kept', () => {
    expect(userDataDirOf('/Applications/Chrome --headless=new --user-data-dir=/Users/a/.dreamcontext/browsers/projects/k/project --remote-debugging-port=9222')).toBe('/Users/a/.dreamcontext/browsers/projects/k/project');
    expect(userDataDirOf('chrome --user-data-dir="/Users/a/My Profiles/p" --dc-spawn=x')).toBe('/Users/a/My Profiles/p');
    expect(userDataDirOf('chrome --user-data-dir=/Users/a/My Profiles/p')).toBe('/Users/a/My Profiles/p');
  });
  it('no flag, an empty one or no command line: none (so the import refuses, never guesses)', () => {
    expect(userDataDirOf('chrome --headless=new')).toBeNull();
    expect(userDataDirOf('chrome --user-data-dir= --x')).toBeNull();
    expect(userDataDirOf(null)).toBeNull();
    expect(userDataDirOf(42)).toBeNull();
  });
});
