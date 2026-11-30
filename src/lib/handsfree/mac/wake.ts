/**
 * The Mac's check of a wake frame (D7, G3). The edge checked it too, but the Mac never trusts
 * the edge: a frame is acted on only when, in this order,
 *
 *   1. its shape is right (kid and nonce lengths, `ts` an integer, a signature string);
 *   2. its slug is THIS Mac's slug;
 *   3. its kid belongs to an unexpired KEPT device in this Mac's own store;
 *   4. `ts` is inside [now − 16 min, now + 120 s];
 *   5. its nonce was never seen (`wake-nonces.json`, on disk, 0600, pruned past 17 min, so a
 *      replay after a Mac restart is still refused);
 *   6. the P-256 signature over C1's wake string verifies (WebCrypto's IEEE P1363 `r||s`).
 *
 * Only then is the nonce recorded. The frame carries no message text (G13).
 */
import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from 'node:crypto';
import { KID_RE, NONCE_RE, SLUG_RE, wakeString } from './edge-contract.js';
import { readStoreJson, writeStoreJson } from './identity.js';

export const WAKE_NONCES_FILE = 'wake-nonces.json';
export const WAKE_PAST_S = 16 * 60;
export const WAKE_FUTURE_S = 120;
export const WAKE_NONCE_KEEP_S = 17 * 60;
const MAX_NONCES = 2000;

export const WAKE_REFUSALS = [
  'wake_bad_frame',
  'wake_foreign_slug',
  'wake_unknown_device',
  'wake_stale',
  'wake_replay',
  'wake_bad_signature',
  /** Hands-free is not set up on this Mac (the PWA says "Mac'te hands-free'yi bir kez kur"). */
  'wake_not_setup',
] as const;
export type WakeRefusal = typeof WAKE_REFUSALS[number];

export interface WakeFrame { slug: string; kid: string; ts: number; nonce: string; sig: string }

/** The wake key of an unexpired kept device, by kid; null for anything else. */
export type WakeKeyLookup = (kid: string) => { jwk: JsonWebKey; label: string } | null;

export type WakeVerdict = { ok: true; frame: WakeFrame; label: string } | { ok: false; code: WakeRefusal };

interface NonceFile { v: 1; seen: Record<string, number> }

function readNonces(home: string, nowS: number): Record<string, number> {
  const f = readStoreJson<NonceFile>(home, WAKE_NONCES_FILE);
  const seen: Record<string, number> = {};
  if (f && f.v === 1 && f.seen && typeof f.seen === 'object') {
    for (const [n, t] of Object.entries(f.seen)) if (typeof t === 'number' && t > nowS - WAKE_NONCE_KEEP_S) seen[n] = t;
  }
  return seen;
}

function shapeOf(v: unknown): WakeFrame | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (typeof f.slug !== 'string' || typeof f.kid !== 'string' || typeof f.nonce !== 'string' || typeof f.sig !== 'string') return null;
  if (!Number.isInteger(f.ts) || !KID_RE.test(f.kid) || !NONCE_RE.test(f.nonce) || f.sig.length > 256 || !/^[A-Za-z0-9_-]+$/.test(f.sig)) return null;
  return { slug: f.slug, kid: f.kid, ts: f.ts as number, nonce: f.nonce, sig: f.sig };
}

/** P-256 ECDSA SHA-256 over UTF-8, the signature as WebCrypto makes it (P1363, base64url). */
export function verifyWakeSignature(jwk: JsonWebKey, message: string, sigB64url: string): boolean {
  try {
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || 'd' in jwk) return false;
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    const sig = Buffer.from(sigB64url, 'base64url');
    if (sig.length !== 64) return false;
    return cryptoVerify('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch { return false; }
}

export function checkWake(raw: unknown, o: { home: string; slug: string; lookup: WakeKeyLookup; nowS?: number }): WakeVerdict {
  const now = o.nowS ?? Math.floor(Date.now() / 1000);
  const frame = shapeOf(raw);
  if (!frame) return { ok: false, code: 'wake_bad_frame' };
  if (!SLUG_RE.test(o.slug) || frame.slug !== o.slug) return { ok: false, code: 'wake_foreign_slug' };
  const key = o.lookup(frame.kid);
  if (!key) return { ok: false, code: 'wake_unknown_device' };
  if (frame.ts < now - WAKE_PAST_S || frame.ts > now + WAKE_FUTURE_S) return { ok: false, code: 'wake_stale' };
  const seen = readNonces(o.home, now);
  if (Object.prototype.hasOwnProperty.call(seen, frame.nonce)) return { ok: false, code: 'wake_replay' };
  if (!verifyWakeSignature(key.jwk, wakeString(frame.slug, frame.kid, frame.ts, frame.nonce), frame.sig)) return { ok: false, code: 'wake_bad_signature' };
  seen[frame.nonce] = frame.ts;
  const entries = Object.entries(seen).sort((a, b) => a[1] - b[1]).slice(-MAX_NONCES);
  try { writeStoreJson(o.home, WAKE_NONCES_FILE, { v: 1, seen: Object.fromEntries(entries) } satisfies NonceFile); }
  catch { return { ok: false, code: 'wake_replay' }; /* an unrecorded nonce could be replayed: refuse */ }
  return { ok: true, frame, label: key.label };
}
