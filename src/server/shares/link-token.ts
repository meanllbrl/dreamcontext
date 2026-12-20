/**
 * The secret of a live link's URL (`/k/<token>`), for an App (quick or permanent) and a board.
 *
 * A link travels through chat apps, and they rewrite what they think is formatting: WhatsApp reads
 * `_text_` as italics and drops the underscores, and linkifiers end a URL before a trailing `-` or
 * `_`. A base64url token (`_` and `-` in its alphabet) then reaches one device whole and another
 * one cut, and the door answers the cut one "Bu paylaşım kapandı" (2026-12-08: the phone opened
 * the game, the tablet got the closed page). So a link token uses letters and digits only:
 * 43 base62 characters, 256 bits (43 * log2(62) = 256.03), drawn without modulo bias.
 *
 * Session cookies and door tickets never leave the browser's own jar and keep base64url.
 */
import { randomBytes } from 'node:crypto';

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const LINK_TOKEN_LENGTH = 43;
/** A token this module mints. A door still accepts the older base64url form (a link already handed out stays). */
export const LINK_TOKEN_RE = /^[A-Za-z0-9]{43}$/;

export function linkToken(rand: (n: number) => Buffer = randomBytes): string {
  let out = '';
  while (out.length < LINK_TOKEN_LENGTH) {
    for (const b of rand(64)) {
      // 248 = 4 * 62: a byte at or above it is dropped, so every character is equally likely.
      if (b < 248) out += BASE62[b % 62];
      if (out.length === LINK_TOKEN_LENGTH) break;
    }
  }
  return out;
}
