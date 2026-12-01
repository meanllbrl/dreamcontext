/** Small crypto helpers on WebCrypto (workerd). Nothing here logs. */

const enc = new TextEncoder();

export function b64urlToBytes(s: string): Uint8Array | null {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  try {
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

export function bytesToB64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToB64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data);
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** `n` characters of lowercase base32, uniformly random. */
export function randomBase32(n: number): string {
  const b = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += B32[b[i] & 31];
  return s;
}

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
export function randomId(n = 16): string {
  // 36 does not divide 256: reject the top of the range so every character is equally likely.
  let s = '';
  while (s.length < n) {
    for (const x of randomBytes(n * 2)) {
      if (x < 252 && s.length < n) s += ALNUM[x % 36];
    }
  }
  return s;
}

/** Ed25519 over UTF-8 `msg`, `pub` the raw 32-byte key in base64url, `sig` base64url. */
export async function verifyEd25519(pubB64url: string, msg: string, sigB64url: string): Promise<boolean> {
  const pub = b64urlToBytes(pubB64url);
  const sig = b64urlToBytes(sigB64url);
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, enc.encode(msg));
  } catch { return false; }
}

export interface P256Jwk { kty: 'EC'; crv: 'P-256'; x: string; y: string }

export function isP256PublicJwk(v: unknown): v is P256Jwk {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const j = v as Record<string, unknown>;
  const keys = Object.keys(j).filter((k) => !['ext', 'key_ops', 'alg'].includes(k));
  if (keys.some((k) => !['kty', 'crv', 'x', 'y'].includes(k))) return false; // never a `d`
  const x = typeof j.x === 'string' ? b64urlToBytes(j.x) : null;
  const y = typeof j.y === 'string' ? b64urlToBytes(j.y) : null;
  return j.kty === 'EC' && j.crv === 'P-256' && !!x && x.length === 32 && !!y && y.length === 32;
}

/** ECDSA P-256 SHA-256 with the 64-byte r||s signature WebCrypto makes. */
export async function verifyP256(jwk: P256Jwk, msg: string, sigB64url: string): Promise<boolean> {
  const sig = b64urlToBytes(sigB64url);
  if (!sig || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, enc.encode(msg));
  } catch { return false; }
}

/** Constant-time compare of two strings (for the admin keys). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
