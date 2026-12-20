/**
 * Slack's request signature (slack-uye-botlari C3 I1): HMAC-SHA256 over `v0:<ts>:<raw body>` with
 * the app's signing secret, compared in constant time; a timestamp more than 300 s from now is
 * refused (a replayed request), whatever its signature.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** How far a request's timestamp may be from now. */
export const SLACK_SIGNATURE_SKEW_S = 300;

/** The `v0=<hex>` signature Slack sends for this body (tests and the fake Slack sign with it). */
export function signSlack(secret: string, ts: string, body: string | Buffer): string {
  const h = createHmac('sha256', secret);
  h.update(`v0:${ts}:`);
  h.update(body);
  return `v0=${h.digest('hex')}`;
}

export type SignatureCheck = { ok: true } | { ok: false; why: 'missing' | 'stale' | 'bad' };

/** True only for a fresh request signed with this secret. */
export function verifySlackSignature(secret: string, ts: string | undefined, signature: string | undefined, body: Buffer, nowMs: number = Date.now()): SignatureCheck {
  if (!secret || typeof ts !== 'string' || typeof signature !== 'string') return { ok: false, why: 'missing' };
  if (!/^\d{9,11}$/.test(ts)) return { ok: false, why: 'bad' };
  if (Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > SLACK_SIGNATURE_SKEW_S) return { ok: false, why: 'stale' };
  if (!/^v0=[a-f0-9]{64}$/.test(signature)) return { ok: false, why: 'bad' };
  const want = Buffer.from(signSlack(secret, ts, body));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got) ? { ok: true } : { ok: false, why: 'bad' };
}
