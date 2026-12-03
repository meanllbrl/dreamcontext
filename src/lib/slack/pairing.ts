/**
 * Pairing the owner's own Slack user (slack-izin-profili S2, D3), as strong as Telegram's.
 *
 * The Mac mints a single-use code of 128 bits (base32, 26 characters, 10 minutes) and a pairing id
 * only the Mac holds. A DM `bagla <code>` from a user of the app's workspace with fewer than
 * SLACK_PAIRING_MAX_WRONG wrong tries makes a PENDING pairing; only the owner's confirm on the Mac
 * (owner key, the shown user matching) stores `ownerUserId`. Five wrong codes lock that sender for
 * the TTL; a locked sender's right code fails too. A new mint voids the previous pairing. In memory
 * only: a restart voids it (he mints again with one tap).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { SLACK_PAIRING_CODE_RE, SLACK_PAIRING_ID_RE, SLACK_PAIRING_MAX_WRONG, SLACK_PAIRING_TTL_MS } from './contract.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 128 random bits as 26 base32 characters. */
export function mintSlackCode(): string {
  const bytes = randomBytes(17);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 26) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out.slice(0, 26);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface SlackPending { userId: string; team: string; label: string }

export interface SlackPairingLive {
  pairingId: string;
  code: string;
  expiresAt: number;
  pending: SlackPending | null;
}

export type SlackDmOutcome =
  | { result: 'ignored' }
  | { result: 'locked' }
  | { result: 'wrong'; left: number }
  | { result: 'pending'; pending: SlackPending };

export class SlackPairing {
  private live: SlackPairingLive | null = null;
  private wrong = new Map<string, { count: number; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  mint(): { pairingId: string; code: string; expiresAt: number } {
    this.live = { pairingId: randomBytes(16).toString('base64url'), code: mintSlackCode(), expiresAt: this.now() + SLACK_PAIRING_TTL_MS, pending: null };
    return { pairingId: this.live.pairingId, code: this.live.code, expiresAt: this.live.expiresAt };
  }

  current(): SlackPairingLive | null {
    if (this.live && this.now() > this.live.expiresAt) this.live = null;
    return this.live;
  }

  /** A DM's code from `user` of workspace `team`; `appTeam` is the app's own workspace. */
  onCode(user: string, team: string, appTeam: string, code: string, label: string): SlackDmOutcome {
    if (team !== appTeam) return { result: 'ignored' };
    const t = this.now();
    const w = this.wrong.get(user);
    if (w && w.count >= SLACK_PAIRING_MAX_WRONG && t < w.until) return { result: 'locked' };
    if (w && t >= w.until) this.wrong.delete(user);
    const live = this.current();
    if (!live || live.pending) return { result: 'ignored' };
    if (!SLACK_PAIRING_CODE_RE.test(code) || !safeEqual(code, live.code)) {
      const cur = this.wrong.get(user) ?? { count: 0, until: t + SLACK_PAIRING_TTL_MS };
      cur.count += 1;
      cur.until = t + SLACK_PAIRING_TTL_MS;
      this.wrong.set(user, cur);
      return cur.count >= SLACK_PAIRING_MAX_WRONG ? { result: 'locked' } : { result: 'wrong', left: SLACK_PAIRING_MAX_WRONG - cur.count };
    }
    // Single use: the code is spent.
    live.code = `used:${randomBytes(8).toString('hex')}`;
    live.pending = { userId: user, team, label };
    return { result: 'pending', pending: live.pending };
  }

  /** What the Mac shows ("Bu sen misin: <ad>"); null when wrong, expired or nobody answered yet. */
  preview(pairingId: string): SlackPending | null {
    const live = this.current();
    if (!live || !SLACK_PAIRING_ID_RE.test(pairingId) || !safeEqual(pairingId, live.pairingId)) return null;
    return live.pending;
  }

  /** The owner's confirm: only when the user he was shown is still the pending one. Consumes it. */
  confirm(pairingId: string, userId: string): { result: 'ok'; pending: SlackPending } | { result: 'gone' | 'mismatch' } {
    const p = this.preview(pairingId);
    if (!p) return { result: 'gone' };
    if (p.userId !== userId) return { result: 'mismatch' };
    this.live = null;
    return { result: 'ok', pending: p };
  }

  void(): void { this.live = null; }
}
