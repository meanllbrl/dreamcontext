/** Test helpers: a Mac identity (Ed25519), signed calls (C1-SIG), a phone wake key (P-256). */
import { SELF, env } from 'cloudflare:test';
import { boxHelloString, macSigString, wakeString } from '../src/contract.js';
import { bytesToB64url, sha256Hex } from '../src/crypto.js';

const enc = new TextEncoder();
let ipSeq = 0;
let nonceSeq = 0;

/** A fresh client IP per call site (rate windows key on it). */
export const freshIp = (): string => `198.${51 + (Math.floor(++ipSeq / 250) % 100)}.${ipSeq % 250}.${(ipSeq * 7) % 250}`;
export const nonce = (): string => `n${Date.now().toString(36)}${(++nonceSeq).toString(36).padStart(12, '0')}`;
export const nowS = (): number => Math.floor(Date.now() / 1000);

export interface Mac { pub: string; priv: CryptoKey; slug?: string; ip: string }

export async function newMac(ip = freshIp()): Promise<Mac> {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey) as ArrayBuffer);
  return { pub: bytesToB64url(raw), priv: kp.privateKey, ip };
}

export async function signEd(priv: CryptoKey, msg: string): Promise<string> {
  return bytesToB64url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, priv, enc.encode(msg))));
}

export interface SignOpts { ts?: number; nonce?: string; slug?: string; version?: string; ip?: string; tamper?: boolean }

export async function signedCall(mac: Mac, method: string, path: string, body: unknown, o: SignOpts = {}): Promise<Response> {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const slug = o.slug ?? mac.slug ?? '-';
  const ts = o.ts ?? nowS();
  const n = o.nonce ?? nonce();
  const sig = await signEd(mac.priv, macSigString(method, path, slug, ts, n, await sha256Hex(o.tamper ? `${raw} ` : raw)));
  return SELF.fetch(`https://edge.dreamcontext.app${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json', 'cf-connecting-ip': o.ip ?? mac.ip,
      'x-dc-slug': slug, 'x-dc-ts': String(ts), 'x-dc-nonce': n, 'x-dc-sig': sig, 'x-dc-client': o.version ?? '0.42.0',
    },
    ...(raw ? { body: raw } : {}),
  });
}

export async function register(mac: Mac, o: SignOpts = {}): Promise<Response> {
  return signedCall(mac, 'POST', '/v1/register', { pub: mac.pub, client: { version: o.version ?? '0.42.0' } }, { ...o, slug: '-' });
}

/** A registered Mac (slug set). */
export async function registeredMac(ip?: string): Promise<Mac> {
  const mac = await newMac(ip);
  const r = await register(mac);
  if (r.status !== 201) throw new Error(`register ${r.status} ${await r.text()}`);
  mac.slug = (await r.json<{ slug: string }>()).slug;
  return mac;
}

export interface FakeState {
  tunnels: Array<{ id: string; name: string; secret: string; config_src: string; connections: unknown[]; deleted: boolean }>;
  records: Array<{ id: string; type: string; name: string; content: string; proxied: boolean; comment: string }>;
  calls: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
  callCount: number;
  cacheRules: Array<Record<string, unknown>> | null;
}

export async function cfState(): Promise<FakeState> {
  return (await fetch('https://fake-cf.test/__state')).json<FakeState>();
}

export async function cfControl(path: '__fail' | '__connect' | '__seed' | '__drop', body: Record<string, unknown>): Promise<void> {
  await fetch(`https://fake-cf.test/${path}`, { method: 'POST', body: JSON.stringify(body) });
}

export interface Phone { kid: string; jwk: JsonWebKey; priv: CryptoKey }

export async function newPhone(kid = `kid${nonce()}`.slice(0, 40)): Promise<Phone> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey) as JsonWebKey;
  return { kid, jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, priv: kp.privateKey };
}

export async function publishPhones(mac: Mac, phones: Phone[], v = 1): Promise<Response> {
  return signedCall(mac, 'POST', '/v1/devices', { v, keys: phones.map((p) => ({ kid: p.kid, jwk: p.jwk })) });
}

export interface WakeOpts { ts?: number; nonce?: string; origin?: string | null; ip?: string; extra?: Record<string, unknown>; badSig?: boolean }

export async function wakeBody(slug: string, phone: Phone, o: WakeOpts = {}): Promise<Record<string, unknown>> {
  const ts = o.ts ?? nowS();
  const n = o.nonce ?? nonce();
  const sigBytes = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, phone.priv, enc.encode(wakeString(slug, phone.kid, ts, n))));
  if (o.badSig) sigBytes[3] ^= 0xff;
  return { slug, kid: phone.kid, ts, nonce: n, sig: bytesToB64url(sigBytes), ...(o.extra ?? {}) };
}

export async function wake(slug: string, phone: Phone, o: WakeOpts = {}): Promise<Response> {
  const origin = o.origin === undefined ? `https://${slug}.dreamcontext.app` : o.origin;
  return SELF.fetch('https://edge.dreamcontext.app/v1/wake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': o.ip ?? freshIp(), ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(await wakeBody(slug, phone, o)),
  });
}

/** Open the Mac's standby socket and pass the signed hello. Resolves once `ready` arrives. */
export async function openBox(mac: Mac, onWake?: (frame: Record<string, unknown>, ws: WebSocket) => void): Promise<WebSocket> {
  const res = await SELF.fetch(`https://edge.dreamcontext.app/v1/box?slug=${mac.slug}`, { headers: { Upgrade: 'websocket' } });
  const ws = res.webSocket;
  if (!ws) throw new Error(`no socket: ${res.status}`);
  ws.accept();
  return new Promise((resolve, reject) => {
    ws.addEventListener('message', async (ev) => {
      const f = JSON.parse(ev.data as string) as Record<string, unknown>;
      if (f.type === 'challenge') {
        const ts = nowS();
        ws.send(JSON.stringify({ type: 'hello', slug: mac.slug, ts, sig: await signEd(mac.priv, boxHelloString(mac.slug!, f.n as string, ts)) }));
      } else if (f.type === 'ready') resolve(ws);
      else if (f.type === 'wake') onWake?.(f, ws);
    });
    ws.addEventListener('close', () => reject(new Error('closed before ready')));
  });
}

export async function stats(key = env.STATS_KEY): Promise<Response> {
  return SELF.fetch('https://edge.dreamcontext.app/v1/admin/stats', { headers: { Authorization: `Bearer ${key}` } });
}

export async function ban(slug: string, key = env.ADMIN_KEY): Promise<Response> {
  return SELF.fetch('https://edge.dreamcontext.app/v1/admin/ban', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ slug }) });
}

/** Seed a rate window directly (a day's budget already spent). */
export async function seedRate(k: string, w: string, n: number): Promise<void> {
  await env.DB.prepare('INSERT INTO rates (k, w, n, expires_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (k, w) DO UPDATE SET n = ?3').bind(k, w, n, nowS() + 86400).run();
}

export const today = (): string => new Date().toISOString().slice(0, 10);
