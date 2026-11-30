/**
 * The Mac's copy of the dc-edge API v1 contract (`services/edge/src/contract.ts`, which is never
 * shipped). tests/unit/mac-edge-contract-drift.test.ts keeps the two equal: change both or neither.
 */

export const EDGE_API_VERSION = 1;

/** The edge's origin. The verify seam (scratch HOME only) points it at a local edge. */
export const EDGE_ORIGIN = 'https://edge.dreamcontext.app';
export const EDGE_ZONE = 'dreamcontext.app';

export const EDGE_ERROR_CODES = [
  'bad_request',
  'not_found',
  'unauthorized',
  'bad_signature',
  'replay',
  'clock_skew',
  'unknown_slug',
  'rate_limited',
  'edge_closed',
  'edge_full',
  'banned',
  'client_too_old',
  'not_paired',
  'mac_offline',
  'no_ack',
  'cf_error',
] as const;
export type EdgeErrorCode = typeof EDGE_ERROR_CODES[number];

export const WAKE_RESULTS = ['starting', 'already_on', 'on_quick'] as const;
export type WakeResult = typeof WAKE_RESULTS[number] | `refused:${string}`;

export const SLUG_RE = /^[a-z2-7]{10}$/;
export const SLUG_LENGTH = 10;

export const SIG_HEADERS = { slug: 'x-dc-slug', ts: 'x-dc-ts', nonce: 'x-dc-nonce', sig: 'x-dc-sig', version: 'x-dc-client' } as const;

export const SIG_SKEW_S = 120;
export const NONCE_TTL_S = 10 * 60;
export const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const KID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export const LIMITS = {
  registerPerIpDay: 3,
  registerGlobalDay: 300,
  leasesPerSlugDay: 60,
  liveLeasesPerNet: 3,
  liveLeasesFull: 180,
  wakePerIpHour: 30,
  wakePerSlugMinute: 1,
  wakePerSlugDay: 40,
  devicesMaxKeys: 20,
  ackWaitMs: 5000,
} as const;

export const LEASE_ID_RE = /^[a-z0-9]{16}$/;

export function macSigString(method: string, path: string, slug: string, ts: number | string, nonce: string, bodySha256Hex: string): string {
  return `dc-edge/v1\n${method.toUpperCase()}\n${path}\n${slug}\n${ts}\n${nonce}\n${bodySha256Hex}`;
}

export function boxHelloString(slug: string, challenge: string, ts: number | string): string {
  return `dc-box/v1\n${slug}\n${challenge}\n${ts}`;
}

export function wakeString(slug: string, kid: string, ts: number | string, nonce: string): string {
  return `dc-wake/v1\n${slug}\n${kid}\n${ts}\n${nonce}`;
}

export const WAKE_FIELDS = ['slug', 'kid', 'ts', 'nonce', 'sig'] as const;

export type BoxServerFrame =
  | { type: 'challenge'; n: string }
  | { type: 'ready' }
  | { type: 'wake'; slug: string; kid: string; ts: number; nonce: string; sig: string };
export type BoxMacFrame =
  | { type: 'hello'; slug: string; ts: number; sig: string }
  | { type: 'ack'; nonce: string; result: string };
