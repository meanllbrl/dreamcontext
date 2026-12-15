// telefon-handsfree-ayir: the doors once the phone link no longer needs a run.
// G6 / criterion 16: a session (non-kept) device exists only during a run; the one predicate is
// `isValidDevice` with the injected `runHeld()`, reached by the HTTP gate and the chat upgrade.
// D8 / criterion 8: only an authenticated phone request or socket touches the awake hold.
// C1 / criterion 14: `session.ts` never starts the listener, the tunnel or the keeper's reason.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DEVICE_COOKIE, HandsfreeAuth, hashPassphrase, setMacHandsfreeAuthForTests, setMacRunHeld, sha256Hex,
  type ScryptVerifier,
} from '../../src/server/handsfree-auth.js';
import { macPhoneGate, macUpgradeRefusal } from '../../src/server/middleware.js';
import { markPhoneSocket, setMacPublicOrigin } from '../../src/server/phone-origin.js';
import { setPhoneActivitySink } from '../../src/server/phone-activity.js';

const PASS = 'abacus zoom yodel t-shirt zebra kettle';
const ORIGIN = 'https://abcdefghij.dreamcontext.app';
let dir: string;
let verifier: ScryptVerifier;
let auth: HandsfreeAuth;
let verify: ReturnType<typeof vi.fn>;
let runHeld = false;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hf-gates-'));
  verifier ??= await hashPassphrase(PASS);
  verify = vi.fn(async (p: string) => p === PASS);
  auth = new HandsfreeAuth({ dir, verify: verify as never, sleep: async () => {} });
  setMacHandsfreeAuthForTests(auth);
  runHeld = false;
  setMacRunHeld(() => runHeld);
  setMacPublicOrigin(ORIGIN);
});
afterEach(() => {
  setMacRunHeld(null);
  setMacHandsfreeAuthForTests(null);
  setPhoneActivitySink(null);
  setMacPublicOrigin(null);
  rmSync(dir, { recursive: true, force: true });
});

function phoneReq(path: string, o: { id?: string; method?: string; headers?: Record<string, string> } = {}): IncomingMessage {
  const socket = { remoteAddress: '127.0.0.1' };
  markPhoneSocket(socket);
  return {
    method: o.method ?? 'GET', url: path, socket,
    headers: { host: 'abcdefghij.dreamcontext.app', accept: 'application/json', 'sec-fetch-site': 'same-origin', ...(o.id ? { cookie: `${DEVICE_COOKIE}=${o.id}` } : {}), ...(o.headers ?? {}) },
  } as unknown as IncomingMessage;
}

function gate(req: IncomingMessage): { passed: boolean; status: number } {
  let status = 200;
  const res = { headersSent: false, setHeader() {}, writeHead(c: number) { status = c; return res; }, end() {} } as unknown as ServerResponse;
  const passed = macPhoneGate(req, res, (method, path) => ({ method, path }) as never);
  return { passed, status };
}

describe('G6: a session device exists only during a run (criterion 16)', () => {
  it('a passphrase that is not the owner\'s own: 403 mac_not_on before any scrypt verify, counted like a wrong one', async () => {
    auth.store.setPassphrase(verifier, { ownerMinted: false });
    const failures = vi.spyOn(auth.limiter, 'recordFailure');
    const r = await auth.attemptLogin(PASS, 'client-1', 'iPhone');
    expect(r).toMatchObject({ ok: false, status: 403, error: 'mac_not_on' });
    expect(verify).not.toHaveBeenCalled();
    expect(failures).toHaveBeenCalledWith('client-1');
    runHeld = true;
    expect(await auth.attemptLogin(PASS, 'client-1', 'iPhone')).toMatchObject({ ok: true });
  });

  // End review r1 security Minor (session-device-outlives-run): the run ending during the scrypt
  // wait leaves no session device behind.
  it('a run that ends during the scrypt verify: 403 mac_not_on and no device is made', async () => {
    auth.store.setPassphrase(verifier, { ownerMinted: false });
    runHeld = true;
    verify.mockImplementationOnce(async (p: string) => { runHeld = false; return p === PASS; });
    const r = await auth.attemptLogin(PASS, 'client-1', 'iPhone');
    expect(r).toMatchObject({ ok: false, status: 403, error: 'mac_not_on' });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(auth.store.listDevices()).toHaveLength(0);
  });

  it('the owner\'s own passphrase pairs a kept device with no run', async () => {
    auth.store.setPassphrase(verifier, { ownerMinted: true });
    const r = await auth.attemptLogin(PASS, 'client-1', 'iPhone');
    expect(r.ok).toBe(true);
    expect(auth.store.listDevices().map((d) => d.kept)).toEqual([true]);
  });

  it('a CLI QR token is refused with no run and NOT consumed; the owner\'s QR works with no run', () => {
    auth.store.setPassphrase(verifier);
    const cli = auth.issueLoginToken();
    expect(auth.loginWithToken(cli, 'client-1', 'iPhone')).toMatchObject({ ok: false, status: 403, error: 'mac_not_on' });
    expect(auth.hasLiveLoginToken()).toBe(true);
    runHeld = true;
    expect(auth.loginWithToken(cli, 'client-1', 'iPhone')).toMatchObject({ ok: true });
    runHeld = false;
    const owner = auth.issueLoginToken({ ownerMinted: true });
    expect(auth.loginWithToken(owner, 'client-2', 'iPhone')).toMatchObject({ ok: true });
    expect(auth.store.listDevices().find((d) => d.label === 'iPhone' && d.kept)).toBeTruthy();
  });

  it('a session-device cookie: 401 on a phone route and on the chat upgrade with no run; a kept one passes; with a run both pass', () => {
    auth.store.setPassphrase(verifier);
    const session = auth.store.createDevice('Safari');
    const kept = auth.store.createDevice('iPhone', { kept: true });
    const ws = (id: string) => phoneReq('/api/agent/chat', { id, headers: { origin: ORIGIN } });
    expect(gate(phoneReq('/api/handsfree/phone', { id: session }))).toEqual({ passed: false, status: 401 });
    expect(macUpgradeRefusal(ws(session))).toBe(401);
    expect(gate(phoneReq('/api/handsfree/phone', { id: kept })).passed).toBe(true);
    expect(macUpgradeRefusal(ws(kept))).toBeNull();
    runHeld = true;
    expect(gate(phoneReq('/api/handsfree/phone', { id: session })).passed).toBe(true);
    expect(macUpgradeRefusal(ws(session))).toBeNull();
  });

  it('the public set answers with no session and no run (G1): health, login, the service worker, the manifest, the off page', () => {
    for (const p of ['/api/health', '/login', '/handsfree-sw.js', '/handsfree-offline.html']) {
      expect(gate(phoneReq(p)).passed, p).toBe(true);
    }
    expect(gate(phoneReq('/api/handsfree/phone'))).toEqual({ passed: false, status: 401 });
  });
});

describe('D8: only an authenticated phone request or socket touches (criterion 8)', () => {
  it('the gate and the upgrade note a kept device after its session check; public and refused requests never', () => {
    const touched: string[] = [];
    setPhoneActivitySink((h) => touched.push(h));
    auth.store.setPassphrase(verifier);
    const kept = auth.store.createDevice('iPhone', { kept: true });
    const session = auth.store.createDevice('Safari');
    for (const p of ['/api/health', '/login', '/handsfree-sw.js', '/handsfree-offline.html']) gate(phoneReq(p, { id: kept }));
    expect(touched).toEqual([]);
    gate(phoneReq('/api/handsfree/phone'));
    gate(phoneReq('/api/handsfree/phone', { id: session }));
    expect(macUpgradeRefusal(phoneReq('/api/agent/chat', { id: session, headers: { origin: ORIGIN } }))).toBe(401);
    expect(touched).toEqual([]);
    gate(phoneReq('/api/handsfree/phone', { id: kept }));
    expect(macUpgradeRefusal(phoneReq('/api/agent/chat', { id: kept, headers: { origin: ORIGIN } }))).toBeNull();
    expect(touched).toEqual([sha256Hex(kept), sha256Hex(kept)]);
  });
});

describe('C1: one place starts the phone half (criterion 14)', () => {
  it('session.ts calls neither startListener, runTunnel nor the keeper\'s want/drop', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'lib', 'handsfree', 'mac', 'session.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/startListener\(/);
    expect(src).not.toMatch(/runTunnel\(/);
    expect(src).not.toMatch(/leaseKeeper\(\)\s*\.\s*(want|drop)\(/);
    const link = readFileSync(join(__dirname, '..', '..', 'src', 'lib', 'handsfree', 'mac', 'phone-link.ts'), 'utf8');
    expect(link).toMatch(/startListener\(/);
  });
});
