// Mac mode's panel routes (AC14 sign-in notification + devices, AC15 mutual exclusion, AC16 no
// credential ever returned, AC2 passphrase shown once) behind the laptop gate.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const posted: Array<[string, string]> = [];
vi.mock('../../src/lib/automations/notifier.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/automations/notifier.js')>()),
  notifyViaBundle: (title: string, body: string) => { posted.push([title, body]); return true; },
}));

const { handsfreeMacRoutes, setMacSessionForTests, macSession } = await import('../../src/server/routes/handsfree-mac.js');
const { MacSession } = await import('../../src/lib/handsfree/mac/session.js');
const { HandsfreeAuth, ensureMacHandsfreeDir, generatePassphrase, hashPassphrase, notifyMacSignIn, setMacHandsfreeAuthForTests } = await import('../../src/server/handsfree-auth.js');
const { markPhoneSocket } = await import('../../src/server/phone-origin.js');
const { addVault, listVaults } = await import('../../src/lib/vaults.js');
const { OWNER_KEY_HEADER, setOwnerKey } = await import('../../src/server/owner-key.js');

let home: string;
let auth: InstanceType<typeof HandsfreeAuth>;
const saved: Record<string, string | undefined> = {};

function req(method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; socket?: object } = {}): IncomingMessage {
  const r = new EventEmitter() as IncomingMessage & EventEmitter;
  Object.assign(r, { method, url: path, headers: { host: '127.0.0.1:41000', ...(o.headers ?? {}) }, socket: o.socket ?? { remoteAddress: '127.0.0.1' } });
  setImmediate(() => { if (o.body !== undefined) r.emit('data', Buffer.from(JSON.stringify(o.body))); r.emit('end'); });
  return r;
}

function res(): { r: ServerResponse; done: Promise<{ status: number; body: Record<string, unknown>; raw: string }> } {
  let resolve!: (v: { status: number; body: Record<string, unknown>; raw: string }) => void;
  const done = new Promise<{ status: number; body: Record<string, unknown>; raw: string }>((r) => { resolve = r; });
  let status = 200;
  const r = {
    setHeader() {},
    writeHead(code: number) { status = code; return r; },
    end(b?: string) { resolve({ status, body: b ? JSON.parse(b) : {}, raw: b ?? '' }); },
  } as unknown as ServerResponse;
  return { r, done };
}

async function call(h: (q: IncomingMessage, s: ServerResponse) => Promise<void>, q: IncomingMessage) {
  const { r, done } = res();
  await h(q, r);
  return done;
}

function fakeSession() {
  return new MacSession({
    home, serverPid: process.pid, platform: 'darwin',
    auth: () => auth as never,
    hashPassphrase: (p) => hashPassphrase(p), generatePassphrase: () => generatePassphrase(),
    startListener: async () => ({ port: 40001 }), stopListener: async () => {},
    setPublicOrigin: () => {}, setProbeNonce: () => {}, setPhoneSource: () => {}, releasePhoneSessions: () => 0,
    notify: () => {},
    powerRun: async (file, args) => ({ code: 0, stdout: args.join(' ') === '-g custom' ? 'Battery Power:\n lowpowermode 0\nAC Power:\n lowpowermode 0\n' : '', stderr: '' }),
    ensureBinary: async () => '/x/cloudflared-1',
    makeSupervisor: (_o, e) => ({ pid: 1, url: 'https://a-b.trycloudflare.com', start: async () => { e.onUrl('https://a-b.trycloudflare.com', false); return { child: new EventEmitter() as never, url: 'https://a-b.trycloudflare.com', mode: 'quick' as const }; }, stop: async () => {} }),
    probe: async () => true,
    sudoersInstalled: () => true, installSudoers: async () => 'ok',
    readThermal: async () => 'nominal',   // never slow the machine's real processes
    listProjects: () => listVaults().map((v) => v.name),   // the route module's own D18 source
  });
}

beforeEach(() => {
  for (const k of ['DREAMCONTEXT_DESKTOP', 'HOME']) saved[k] = process.env[k];
  process.env.DREAMCONTEXT_DESKTOP = '1';
  home = mkdtempSync(join(tmpdir(), 'mac-routes-'));
  process.env.HOME = home;
  auth = new HandsfreeAuth({ dir: ensureMacHandsfreeDir(home) });
  setMacHandsfreeAuthForTests(auth);
  mkdirSync(join(home, 'proj', '_dream_context'), { recursive: true });
  addVault('proj', join(home, 'proj'));
  setMacSessionForTests(fakeSession());
  posted.length = 0;
});
afterEach(async () => {
  await macSession().stop();
  setMacSessionForTests(null);
  setMacHandsfreeAuthForTests(null);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

describe('the laptop gate', () => {
  it('a phone socket, a forwarded request, a foreign Origin and a non-loopback Host are refused', async () => {
    const phone = { remoteAddress: '127.0.0.1' };
    markPhoneSocket(phone);
    expect((await call(handsfreeMacRoutes.status, req('GET', '/api/handsfree/mac/status', { socket: phone }))).status).toBe(403);
    expect((await call(handsfreeMacRoutes.status, req('GET', '/api/handsfree/mac/status', { headers: { 'x-forwarded-for': '1.2.3.4' } }))).status).toBe(403);
    expect((await call(handsfreeMacRoutes.start, req('POST', '/api/handsfree/mac/start', { headers: { origin: 'https://evil.example' } }))).status).toBe(403);
    expect((await call(handsfreeMacRoutes.status, req('GET', '/api/handsfree/mac/status', { headers: { host: 'evil.example' } }))).status).toBe(403);
    expect((await call(handsfreeMacRoutes.status, req('GET', '/api/handsfree/mac/status'))).status).toBe(200);
  });
});

describe('setup, start and secrets', () => {
  it('setup shows the passphrase once; a second setup does not', async () => {
    const first = await call(handsfreeMacRoutes.setup, req('POST', '/api/handsfree/mac/setup', { body: {} }));
    expect(first.status).toBe(200);
    expect(String(first.body.passphrase)).toMatch(/^\S+( \S+){5}$/);
    const again = await call(handsfreeMacRoutes.setup, req('POST', '/api/handsfree/mac/setup', { body: {} }));
    expect(again.body.passphrase).toBeNull();
  });

  it('AC16: no route ever returns the tunnel credentials (the fixed address set up, Mac mode on)', async () => {
    const macDir = join(home, '.dreamcontext', 'handsfree-mac');
    writeFileSync(join(macDir, 'tunnel.json'), JSON.stringify({ AccountTag: 'acc', TunnelSecret: 'SUPER-SECRET-TUNNEL', TunnelID: '6f1c2e9a-a001-4a5b-8c9d-0123456789ab' }), { mode: 0o600 });
    writeFileSync(join(macDir, 'fixed.json'), JSON.stringify({ hostname: 'phone.example.com', tunnelId: '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', name: 'dreamcontext-hf' }), { mode: 0o600 });
    await call(handsfreeMacRoutes.setup, req('POST', '/api/handsfree/mac/setup', { body: {} }));
    const raws: string[] = [];
    raws.push((await call(handsfreeMacRoutes.status, req('GET', '/x'))).raw);
    raws.push((await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'] } }))).raw);
    raws.push((await call(handsfreeMacRoutes.devices, req('GET', '/x'))).raw);
    raws.push((await call(handsfreeMacRoutes.qr, req('POST', '/x'))).raw);
    for (const r of raws) {
      expect(r).not.toContain('SUPER-SECRET-TUNNEL');
      expect(r).not.toContain('TunnelSecret');
    }
    const status = JSON.parse(raws[0]);
    expect(status.fixedHostname).toBe('phone.example.com');
  });

  it('D18: start without { vaults } (or an empty list) opens every registered project; an unknown narrowing is 400 mac_unknown_project', async () => {
    await call(handsfreeMacRoutes.setup, req('POST', '/x', { body: {} }));
    const unknown = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj', 'nope'] } }));
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('mac_unknown_project');
    expect(macSession().isOn()).toBe(false);
    const all = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: [] } }));
    expect(all.status).toBe(200);
    expect(all.body.exposedVaults).toEqual(['proj']);
    await call(handsfreeMacRoutes.stop, req('POST', '/x', { body: {} }));
    const omitted = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: {} }));
    expect(omitted.status).toBe(200);
    expect(omitted.body.exposedVaults).toEqual(['proj']);
    await call(handsfreeMacRoutes.stop, req('POST', '/x', { body: {} }));
    const ok = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'] } }));
    expect(ok.body.exposedVaults).toEqual(['proj']);
  });

  it('bag mode: start takes bagMode (a non-boolean is 400 invalid_bag_mode), status reports it, omitted = the last choice', async () => {
    await call(handsfreeMacRoutes.setup, req('POST', '/x', { body: {} }));
    expect((await call(handsfreeMacRoutes.status, req('GET', '/x'))).body.bagMode).toBe(true);   // never chosen
    const bad = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'], bagMode: 'yes' } }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_bag_mode');
    expect(macSession().isOn()).toBe(false);
    const off = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'], bagMode: false } }));
    expect(off.status).toBe(200);
    expect(off.body.bagMode).toBe(false);
    await call(handsfreeMacRoutes.stop, req('POST', '/x'));
    expect((await call(handsfreeMacRoutes.status, req('GET', '/x'))).body).toMatchObject({ phase: 'off', bagMode: false });
    const again = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'] } }));
    expect(again.body).toMatchObject({ phase: 'on', bagMode: false });
  });

  it('prefs: the bag switch saves bagMode alone (a non-boolean is 400 invalid_bag_mode); the phone never reaches it', async () => {
    await call(handsfreeMacRoutes.setup, req('POST', '/x', { body: {} }));
    for (const body of [{}, { bagMode: 'false' }, { bagMode: 1 }, { bagMode: null }]) {
      const bad = await call(handsfreeMacRoutes.prefs, req('POST', '/x', { body }));
      expect(bad.status).toBe(400);
      expect(bad.body.error).toBe('invalid_bag_mode');
    }
    expect((await call(handsfreeMacRoutes.status, req('GET', '/x'))).body.bagMode).toBe(true);
    const off = await call(handsfreeMacRoutes.prefs, req('POST', '/x', { body: { bagMode: false } }));
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ phase: 'off', bagMode: false });
    expect(macSession().isOn()).toBe(false);   // saving a choice never starts a run
    const { routePolicyFor } = await import('../../src/lib/handsfree/mac/route-policy.js');
    expect(routePolicyFor('POST', '/api/handsfree/mac/prefs')?.allow).toBe(false);
    const phone = { remoteAddress: '127.0.0.1' };
    markPhoneSocket(phone);
    const viaPhone = await call(handsfreeMacRoutes.prefs, req('POST', '/x', { body: { bagMode: true }, socket: phone }));
    expect(viaPhone.status).toBe(403);
    expect((await call(handsfreeMacRoutes.status, req('GET', '/x'))).body.bagMode).toBe(false);
  });

  it('start → on with the URL; the QR route mints a one-time link', async () => {
    await call(handsfreeMacRoutes.setup, req('POST', '/x', { body: {} }));
    const s = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { vaults: ['proj'] } }));
    expect(s.body).toMatchObject({ phase: 'on', url: 'https://a-b.trycloudflare.com' });
    expect(String((await call(handsfreeMacRoutes.qr, req('POST', '/x'))).body.url)).toMatch(/^https:\/\/a-b\.trycloudflare\.com\/login\?t=/);
  });
});

describe('AC14: sign-in notification and the device list', () => {
  it('every new phone sign-in posts a macOS notification; the devices route lists them; revoke-all clears', async () => {
    setMacSessionForTests(null);
    macSession(); // the real session registers the sign-in listener
    notifyMacSignIn('iPhone · Safari');
    expect(posted.some(([t, b]) => /phone signed in/.test(t) && b.includes('iPhone · Safari'))).toBe(true);
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    auth.store.createDevice('iPhone · Safari');
    const list = await call(handsfreeMacRoutes.devices, req('GET', '/x'));
    expect((list.body.devices as Array<{ label: string }>).map((d) => d.label)).toEqual(['iPhone · Safari']);
    const rv = await call(handsfreeMacRoutes.revokeAll, req('POST', '/x'));
    expect(rv.body.revoked).toBe(1);
    expect(((await call(handsfreeMacRoutes.devices, req('GET', '/x'))).body.devices as unknown[]).length).toBe(0);
  });
});

describe('D16: what only the owner\'s own tap on the Mac page may do (AC4)', () => {
  const KEY = 'owner-key-for-this-test-0123456789abcdef';
  const PAGE = { origin: 'http://127.0.0.1:41000', 'sec-fetch-site': 'same-origin' };
  afterEach(() => { setOwnerKey(null); });

  it('taking and releasing the address: a local curl, a forged Origin without the key, both 403 owner_page_only', async () => {
    setOwnerKey(KEY);
    for (const route of [handsfreeMacRoutes.register, handsfreeMacRoutes.release]) {
      const curl = await call(route, req('POST', '/x', { body: {} }));
      expect(curl.status).toBe(403);
      expect(curl.body.error).toBe('owner_page_only');
      const forged = await call(route, req('POST', '/x', { body: {}, headers: PAGE }));
      expect(forged.status).toBe(403);
      expect(forged.body.error).toBe('owner_page_only');
      const wrongKey = await call(route, req('POST', '/x', { body: {}, headers: { ...PAGE, [OWNER_KEY_HEADER]: 'not-the-key' } }));
      expect(wrongKey.body.error).toBe('owner_page_only');
    }
  });

  // telefon-handsfree-ayir D10 (Superseded row "a pairing run is only the owner's…"): pairing is
  // its own route; without the owner act it is 403 owner_page_only and no run starts either way.
  it('pairing is only the owner\'s: /pair and /pair/cancel without the key are 403 owner_page_only; neither ever opens a run', async () => {
    await call(handsfreeMacRoutes.setup, req('POST', '/x', { body: {} }));
    setOwnerKey(KEY);
    const pair = vi.spyOn(macSession(), 'pair').mockResolvedValue({ url: 'https://abcdefghij.dreamcontext.app/login?t=tok', passphrase: null, addressNote: false });
    const cancel = vi.spyOn(macSession(), 'cancelPair').mockResolvedValue();
    for (const route of [handsfreeMacRoutes.pair, handsfreeMacRoutes.pairCancel]) {
      for (const headers of [{}, PAGE, { ...PAGE, [OWNER_KEY_HEADER]: 'not-the-key' }]) {
        const r = await call(route, req('POST', '/x', { body: {}, headers }));
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('owner_page_only');
      }
    }
    expect(pair).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    // A start with the old `pairing` flag is just the owner's hands-free: no pairing window.
    const legacy = await call(handsfreeMacRoutes.start, req('POST', '/x', { body: { pairing: true } }));
    expect(legacy.body.openedBy ?? 'mac').toBe('mac');
    await call(handsfreeMacRoutes.stop, req('POST', '/x', { body: {} }));
    const owner = await call(handsfreeMacRoutes.pair, req('POST', '/x', { body: {}, headers: { ...PAGE, [OWNER_KEY_HEADER]: KEY } }));
    expect(owner.status).toBe(200);
    expect(owner.body).toMatchObject({ url: 'https://abcdefghij.dreamcontext.app/login?t=tok', qrUrl: 'https://abcdefghij.dreamcontext.app/login?t=tok', passphrase: null, addressNote: false, phase: 'off' });
    expect(macSession().isOn()).toBe(false);
    expect((await call(handsfreeMacRoutes.pairCancel, req('POST', '/x', { body: {}, headers: { ...PAGE, [OWNER_KEY_HEADER]: KEY } }))).status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

const { handsfreeAppOpenRoute, configurePhoneAppOpen } = await import('../../src/server/routes/handsfree-mac.js');
const { DEVICE_COOKIE, sha256Hex } = await import('../../src/server/handsfree-auth.js');

describe('Telefonda aç: POST /api/handsfree/apps/:hash/open (app-sabit-pwa C5)', () => {
  const open = async (id: string | null, hash: string, socket: object) => {
    const { r, done } = res();
    // A real request has resume() (the route drains the empty body); the fake gets a no-op one.
    const q = Object.assign(req('POST', `/api/handsfree/apps/${hash}/open`, { socket, headers: id ? { cookie: `${DEVICE_COOKIE}=${id}` } : {} }), { resume: () => undefined });
    await handsfreeAppOpenRoute(q as never, r, { hash });
    return done;
  };
  afterEach(() => { configurePhoneAppOpen(null); });

  it('a kept device gets the install URL; a session device is 403 not_kept; no device, a desktop socket or a bad hash is 404', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    const phone = { remoteAddress: '127.0.0.1' };
    markPhoneSocket(phone);
    const kept = auth.store.createDevice('iPhone', { kept: true });
    const plain = auth.store.createDevice('Safari');
    const asked: Array<[string, string]> = [];
    configurePhoneAppOpen(async (hash, device) => {
      asked.push([hash, device]);
      return hash === 'stopped'
        ? { ok: false, status: 409, code: 'app_stopped', message: 'stopped' }
        : { ok: true, url: 'https://demo-mac-abcdefghij.dreamcontext.app/__share/install?i=t' };
    });
    const ok = await open(kept, 'apphash1', phone);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ url: 'https://demo-mac-abcdefghij.dreamcontext.app/__share/install?i=t' });
    expect(asked).toEqual([['apphash1', sha256Hex(kept)]]);
    expect((await open(kept, 'stopped', phone))).toMatchObject({ status: 409, body: { error: 'app_stopped' } });
    expect((await open(plain, 'apphash1', phone)).status).toBe(403);
    expect((await open(null, 'apphash1', phone)).status).toBe(404);
    expect((await open(kept, 'apphash1', { remoteAddress: '127.0.0.1' })).status).toBe(404);
    expect((await open(kept, 'bad hash!', phone)).status).toBe(404);
    configurePhoneAppOpen(null);
    expect((await open(kept, 'apphash1', phone)).status).toBe(404);
    expect(asked).toHaveLength(2);
  });
});
