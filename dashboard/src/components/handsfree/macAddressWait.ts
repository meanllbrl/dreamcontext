import type { MacAddressReason } from './macContract';

/** Why the permanent address did not open that no retry of the Mac fixes (session.ts
 *  NO_LEASE_RETRY, the same two): waiting for it would never end. Each maps to the one line the
 *  panel shows instead. `lease_budget` is NOT here: the edge's every `rate_limited` maps to it,
 *  most of them clear within minutes, and the Mac retries it. */
export const STUCK_LINES: Partial<Record<MacAddressReason, string>> = {
  banned: 'handsfree.mac.stuck.banned',
  client_too_old: 'handsfree.mac.stuck.client_too_old',
};

export function isStuckReason(r: MacAddressReason | null | undefined): r is MacAddressReason {
  return !!r && !!STUCK_LINES[r];
}

/** The pairing QR waits for the permanent address only when the Mac has one, the run is on a
 *  temporary address, and the Mac is still trying to get it back (7 Dec: a phone linked on a
 *  temporary address is stranded once the permanent one returns). */
export function waitsForPermanent(o: { hasPermanent: boolean; mode: string | null | undefined; reason: MacAddressReason | null | undefined }): boolean {
  return o.hasPermanent && o.mode === 'quick' && !!o.reason && !isStuckReason(o.reason);
}
