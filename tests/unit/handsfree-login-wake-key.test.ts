// The wake key rides the sign-in (D7, owner 2026-12-03 "app açılınca Mac kendiliğinden açılsın"):
// the phone's first real try showed a kept, paired iPhone the Mac could not be woken by, because
// its key was only ever posted later from the app, after a pairing run had already closed. These
// pin the one-step rule: the Mac sets the key on the device the sign-in creates, only as the
// device-key route would (kept, fixed address, once), and a refused key never refuses the sign-in.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { webcrypto } from 'node:crypto';
import {
  DEVICE_COOKIE,
  HandsfreeAuth,
  handleHandsfreeLogin,
  hashPassphrase,
  setMacHandsfreeAuthForTests,
  sha256Hex,
  type ScryptVerifier,
} from '../../src/server/handsfree-auth.js';
import { markPhoneSocket, setMacHostMode } from '../../src/server/phone-origin.js';
import { handleHandsfreePhone, setMacPhoneSource } from '../../src/server/handsfree-login.js';

let dir: string;
let auth: HandsfreeAuth;
let verifier: ScryptVerifier;
const PASS = 'abacus zoom yodel t-shirt zebra kettle';

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hf-wake-key-'));
  verifier ??= await hashPassphrase(PASS);
  auth = new HandsfreeAuth({ dir, sleep: async () => {} });
  auth.store.setPassphrase(verifier);
  setMacHandsfreeAuthForTests(auth);
  setMacHostMode('lease');
});

afterEach(() => {
  setMacHandsfreeAuthForTests(null);
  setMacHostMode(null);
  setMacPhoneSource(null);
  rmSync(dir, { recursive: true, force: true });
});

function phoneSocket(): object {
  const s = { remoteAddress: '127.0.0.1' };
  markPhoneSocket(s);
  return s;
}

function post(body: unknown, socket: object = phoneSocket()): IncomingMessage {
  const r = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage & { socket: object };
  Object.assign(r, { method: 'POST', url: '/api/handsfree/login', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Safari/604.1' }, socket });
  return r;
}

interface Res { res: ServerResponse; status: () => number; headers: Record<string, string>; json: () => Record<string, unknown> }
function mockRes(): Res {
  let status = 0;
  let body = '';
  const headers: Record<string, string> = {};
  const res = {
    headersSent: false,
    setHeader(n: string, v: string) { headers[n.toLowerCase()] = String(v); },
    getHeader(n: string) { return headers[n.toLowerCase()]; },
    writeHead(code: number, h?: Record<string, string | number>) {
      status = code;
      for (const [k, v] of Object.entries(h ?? {})) headers[k.toLowerCase()] = String(v);
      return res;
    },
    end(b?: string) { body = b ?? ''; },
  } as unknown as ServerResponse;
  return { res, status: () => status, headers, json: () => JSON.parse(body || '{}') };
}

async function publicJwk(): Promise<{ kty: string; crv: string; x: string; y: string }> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const j = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y! };
}

function deviceHash(r: Res): string {
  const m = new RegExp(`${DEVICE_COOKIE}=([^;]+)`).exec(r.headers['set-cookie'] ?? '');
  expect(m, 'a device cookie was set').not.toBeNull();
  return sha256Hex(m![1]);
}

async function signIn(body: Record<string, unknown>, socket?: object): Promise<Res> {
  const m = mockRes();
  await handleHandsfreeLogin(post(body, socket), m.res);
  return m;
}

describe('POST /api/handsfree/login carries the wake key (D7)', () => {
  it('a QR sign-in on the permanent address sets the key on the kept device it creates, in the same step', async () => {
    const token = auth.issueLoginToken({ ownerMinted: true });
    const jwk = await publicJwk();
    const r = await signIn({ token, wakeKey: { kid: 'kid-one-aaaaaaaa', jwk } });
    expect(r.status()).toBe(200);
    expect(r.json()).toEqual({ ok: true, wake: true });
    const h = deviceHash(r);
    expect(auth.store.hasWakeKey(h)).toBe(true);
    expect(auth.store.wakeKeyByKid('kid-one-aaaaaaaa')?.jwk).toEqual(jwk);
    expect(auth.store.listDevices()[0]).toMatchObject({ kept: true, wake: true });
  });

  it('a passphrase sign-in (owner-minted passphrase) sets it too', async () => {
    auth.store.setPassphrase(verifier, { ownerMinted: true });
    expect(auth.store.passphraseOwnerMinted).toBe(true);
    const r = await signIn({ passphrase: PASS, wakeKey: { kid: 'kid-pass-aaaaaaa', jwk: await publicJwk() } });
    expect(r.status()).toBe(200);
    expect(r.json()).toEqual({ ok: true, wake: true });
    expect(auth.store.hasWakeKey(deviceHash(r))).toBe(true);
  });

  it('a session device (token not owner-minted) signs in, keyless: the Mac says wake false', async () => {
    const token = auth.issueLoginToken({ ownerMinted: false });
    const r = await signIn({ token, wakeKey: { kid: 'kid-sess-aaaaaaa', jwk: await publicJwk() } });
    expect(r.status()).toBe(200);
    expect(r.json()).toEqual({ ok: true, wake: false });
    expect(auth.store.hasWakeKey(deviceHash(r))).toBe(false);
    expect(auth.store.wakeKeys()).toEqual([]);
  });

  it('on a changing (quick) address no key is set, the sign-in still pairs', async () => {
    setMacHostMode('quick');
    const token = auth.issueLoginToken({ ownerMinted: true });
    const r = await signIn({ token, wakeKey: { kid: 'kid-quick-aaaaaa', jwk: await publicJwk() } });
    expect(r.json()).toEqual({ ok: true, wake: false });
    expect(auth.store.hasWakeKey(deviceHash(r))).toBe(false);
  });

  it('a malformed key, a private key or a kid another device holds never refuses the sign-in and sets nothing', async () => {
    const jwk = await publicJwk();
    const first = await signIn({ token: auth.issueLoginToken({ ownerMinted: true }), wakeKey: { kid: 'kid-taken-aaaaaa', jwk } });
    expect(first.json().wake).toBe(true);
    for (const wakeKey of [
      { kid: 'kid-taken-aaaaaa', jwk: await publicJwk() },
      { kid: 'kid-priv-aaaaaaa', jwk: { ...jwk, d: 'AAAA' } },
      { kid: 'x', jwk },
      'not an object',
    ]) {
      const r = await signIn({ token: auth.issueLoginToken({ ownerMinted: true }), wakeKey });
      expect(r.status(), JSON.stringify(wakeKey)).toBe(200);
      expect(r.json().wake).toBe(false);
      expect(auth.store.hasWakeKey(deviceHash(r))).toBe(false);
    }
  });

  it('a refused sign-in sets no key anywhere', async () => {
    auth.issueLoginToken({ ownerMinted: true });
    const r = await signIn({ token: 'A'.repeat(43), wakeKey: { kid: 'kid-bad-aaaaaaaa', jwk: await publicJwk() } });
    expect(r.status()).toBe(401);
    expect(auth.store.wakeKeys()).toEqual([]);
  });

  it('off the phone listener the body\'s key is never read', async () => {
    const r = await signIn({ token: auth.issueLoginToken({ ownerMinted: true }), wakeKey: { kid: 'kid-desk-aaaaaaa', jwk: await publicJwk() } }, {});
    expect(r.status()).toBe(404);
    expect(auth.store.wakeKeys()).toEqual([]);
  });
});

describe('GET /api/handsfree/phone says whether the Mac holds THIS device\'s key', () => {
  async function phone(cookie: string | null): Promise<Record<string, unknown>> {
    const m = mockRes();
    const req = { method: 'GET', url: '/api/handsfree/phone', headers: cookie ? { cookie: `${DEVICE_COOKIE}=${cookie}` } : {}, socket: phoneSocket() } as unknown as IncomingMessage;
    await handleHandsfreePhone(req, m.res);
    return m.json();
  }

  it('true for the keyed device, false for a keyless one', async () => {
    const keyed = auth.store.createDevice('iPhone · Safari', { kept: true });
    const keyless = auth.store.createDevice('iPhone · Safari', { kept: true });
    expect(auth.store.setWakeKey(sha256Hex(keyed), { kid: 'kid-phone-aaaaaa', jwk: await publicJwk() })).toBe('ok');
    expect((await phone(keyed)).wake).toBe(true);
    expect((await phone(keyless)).wake).toBe(false);
    expect((await phone(null)).wake).toBe(false);
  });
});
