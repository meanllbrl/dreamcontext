/**
 * The hands-free phone's upload caps (task hands-free-phone-shows-every-picture…, D5).
 *
 * `POST /api/agent/drop` takes a photo or file from the phone over a public tunnel, so it gets caps
 * of its own, kept per DEVICE (`deviceIdHash`) rather than per socket — a phone that reconnects
 * does not start a fresh allowance:
 *   • a photo of at most {@link PHONE_MAX_PHOTO_BYTES} (the phone re-encodes to a 2560 px JPEG,
 *     typically 0.4-1.5 MB, so this is room, not a target); any other file of ANY size (owner,
 *     2026-12-06), sent in parts of one request each (agent-drop.ts);
 *   • two requests in flight and thirty a minute per device (the client waits and retries a 429);
 *   • at most {@link PHONE_DROPS_MAX_BYTES} of phone uploads in one project's drop folder (pruned
 *     after a week), and never past the Mac's free-disk floor.
 * The gate is taken BEFORE the body is read, so a burst is refused without buffering it.
 */

import { VoiceGate, type GateVerdict } from '../../voice/limits.js';

export const PHONE_MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/** The project's ceiling of phone uploads waiting in the drop folder: room for several long videos. */
export const PHONE_DROPS_MAX_BYTES = 20 * 1024 * 1024 * 1024;
export const PHONE_PHOTO_LIMITS = { concurrency: 2, perWindow: 30, windowMs: 60_000 } as const;
/** The file-name prefix every phone photo carries in the drop folder (counted by the cap). */
export const PHONE_PHOTO_PREFIX = 'phone-';

const MAX_DEVICES = 64;
const gates = new Map<string, VoiceGate>();

/** Take a slot for `device`. On `'ok'` the caller MUST call {@link releasePhonePhoto}. */
export function acquirePhonePhoto(device: string, now: number = Date.now()): GateVerdict {
  let gate = gates.get(device);
  if (!gate) {
    // Bounded: drop the oldest device's gate (an idle one; a busy one is at most two uploads).
    if (gates.size >= MAX_DEVICES) gates.delete(gates.keys().next().value as string);
    gate = new VoiceGate({ ...PHONE_PHOTO_LIMITS });
    gates.set(device, gate);
  }
  return gate.acquire(now);
}

export function releasePhonePhoto(device: string): void {
  gates.get(device)?.release();
}

/** Tests only. */
export function resetPhonePhotoGates(): void {
  gates.clear();
}
