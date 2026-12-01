/**
 * G2: every Mac-originated call is signed (Ed25519, C1-SIG), fresh (±120 s) and unique (one
 * nonce table for every signed call, register included).
 */
import { NONCE_RE, SIG_HEADERS, SIG_SKEW_S, SLUG_RE, macSigString } from './contract.js';
import { sha256Hex, verifyEd25519 } from './crypto.js';
import { nowS, takeNonce } from './db.js';
import type { Env } from './env.js';

export type MacCallVerdict =
  | { ok: true; slug: string; pub: string; status: string; clientVersion: string }
  | { ok: false; status: number; error: 'bad_request' | 'bad_signature' | 'clock_skew' | 'replay' | 'unknown_slug' };

/**
 * Verify a signed Mac call. `register` passes the body's `pub` (the call is verified against
 * the key it registers, slug `-`); every other call looks the slug's key up.
 */
export async function verifyMacCall(env: Env, req: Request, path: string, rawBody: string, register?: { pub: string }): Promise<MacCallVerdict> {
  const slug = req.headers.get(SIG_HEADERS.slug) ?? '';
  const tsRaw = req.headers.get(SIG_HEADERS.ts) ?? '';
  const nonce = req.headers.get(SIG_HEADERS.nonce) ?? '';
  const sig = req.headers.get(SIG_HEADERS.sig) ?? '';
  const clientVersion = (req.headers.get(SIG_HEADERS.version) ?? '').slice(0, 32);
  if (!/^\d{1,12}$/.test(tsRaw) || !NONCE_RE.test(nonce) || !sig || sig.length > 128) return { ok: false, status: 400, error: 'bad_request' };
  if (register ? slug !== '-' : !SLUG_RE.test(slug)) return { ok: false, status: 400, error: 'bad_request' };
  let pub: string;
  let status = 'active';
  if (register) {
    pub = register.pub;
  } else {
    const row = await env.DB.prepare('SELECT pub, status FROM macs WHERE slug = ?1').bind(slug).first<{ pub: string; status: string }>();
    if (!row) return { ok: false, status: 404, error: 'unknown_slug' };
    pub = row.pub;
    status = row.status;
  }
  const msg = macSigString(req.method, path, slug, tsRaw, nonce, await sha256Hex(rawBody));
  if (!(await verifyEd25519(pub, msg, sig))) return { ok: false, status: 401, error: 'bad_signature' };
  if (Math.abs(nowS() - Number(tsRaw)) > SIG_SKEW_S) return { ok: false, status: 400, error: 'clock_skew' };
  if (!(await takeNonce(env, `m:${nonce}`))) return { ok: false, status: 409, error: 'replay' };
  return { ok: true, slug, pub, status, clientVersion };
}

/** `a` < `b` for dotted numeric versions (`0.42.0` < `0.42.1`); a malformed `a` is old. */
export function versionBelow(a: string, b: string): boolean {
  const pa = a.split('-')[0].split('.').map((x) => Number(x));
  const pb = b.split('-')[0].split('.').map((x) => Number(x));
  if (pa.length < 3 || pa.some((x) => !Number.isInteger(x) || x < 0)) return true;
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  }
  return false;
}
