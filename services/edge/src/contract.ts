/**
 * dc-edge API v1: the one contract between a Mac (dreamcontext CLI/server), the installed phone
 * app (the offline page's wake) and this Worker.
 *
 * Mirrored for the Mac in `src/lib/handsfree/mac/edge-contract.ts`; a drift test
 * (tests/unit/mac-edge-contract-drift.test.ts) keeps the two equal. Change both or neither.
 */

export const EDGE_API_VERSION = 1;

/** Every error code the edge answers with (the `error` field of a JSON error body). */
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

/** The Mac's ack to a wake frame (and the browser's `result`). `refused:<code>` carries the Mac's own reason. */
export const WAKE_RESULTS = ['starting', 'already_on', 'on_quick'] as const;
export type WakeResult = typeof WAKE_RESULTS[number] | `refused:${string}`;

/** A slug: 10 characters of RFC 4648 base32 lowercase (~50 bits), never reused. */
export const SLUG_RE = /^[a-z2-7]{10}$/;
export const SLUG_LENGTH = 10;

/** The signed headers of every Mac call (C1-SIG). */
export const SIG_HEADERS = { slug: 'x-dc-slug', ts: 'x-dc-ts', nonce: 'x-dc-nonce', sig: 'x-dc-sig', version: 'x-dc-client' } as const;

/** Signed calls and wakes: `ts` (epoch seconds) must be within this of the edge's clock. */
export const SIG_SKEW_S = 120;
/** A nonce is remembered this long (the skew window on both sides, plus margin). */
export const NONCE_TTL_S = 10 * 60;
export const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const KID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Limits (D7, D11). The two record pools (`liveLeasesFull` base records, `appHostsFull` App host
 * records) and the three App host ceilings are the defaults of the edge's `wrangler.toml` vars,
 * which may change them without new code.
 */
export const LIMITS = {
  registerPerIpDay: 3,
  registerGlobalDay: 300,
  leasesPerSlugDay: 60,
  liveLeasesPerNet: 3,
  liveLeasesFull: 150,
  appHostsFull: 40,
  appHostsPerSlug: 10,
  appHostsPerNet: 10,
  hostUpdatesPerSlugDay: 200,
  wakePerIpHour: 30,
  wakePerSlugMinute: 1,
  wakePerSlugDay: 40,
  devicesMaxKeys: 20,
  ackWaitMs: 5000,
} as const;

/**
 * The most App keys one host set may carry (the edge's parse bound, and the ceiling of the
 * `allowance` a Mac accepts). Only an edge that routes (`routes: true`) is asked for more than
 * `appHostsPerSlug`; records stay capped at `appHostsPerSlug`.
 */
export const APP_KEYS_MAX = 100;

/** An App's host key: 8 characters of base32 lowercase, minted once per App on a Mac. */
export const APP_KEY_RE = /^[a-z2-7]{8}$/;

/** The two record pools of the zone (D11): a lease's base `<slug>` record, its `<slug>-<key>` App hosts. */
export const HOST_POOLS = ['base', 'apps'] as const;
export type HostPool = typeof HOST_POOLS[number];

/** The DNS label of an App host: one label, so `*.<zone>` Universal SSL covers it. */
export const appHostLabel = (slug: string, key: string): string => `${slug}-${key}`;

/**
 * `POST /v1/lease` body. `base` defaults to true; `apps` are unique APP_KEY_RE keys, at most
 * `APP_KEYS_MAX` (an edge without routing refuses more than `appHostsPerSlug` with `400`).
 */
export interface LeaseRequest { base?: boolean; apps?: string[] }

/**
 * Zero-record routing (plan app-adres-sicaklik C2), on the grant and every hosts answer of an edge
 * that routes: `routed` = the asked App keys the edge routes WITHOUT a record (live only while the
 * base host is), `allowance` = how many live App addresses this Mac gets (the first `allowance`
 * asked keys; a key past it gets neither a record nor `routed`). An older edge sends neither.
 */
export interface RoutedAnswer { routed?: string[]; allowance?: number }

/**
 * The grant of `POST /v1/lease`. `hostname` is always the base hostname (also when `base` is
 * false); `hosts` lists every hostname now live. A base lease whose App hosts do not fit is still
 * granted, without them (the missing keys are absent from `hosts`).
 */
export interface LeaseGrant extends RoutedAnswer { leaseId: string; hostname: string; hosts: string[]; accountTag: string; tunnelId: string; tunnelSecret: string }

/** `PUT /v1/lease/hosts` body (signed): the edge reconciles the lease to exactly this set. */
export interface LeaseHostsRequest { leaseId: string; base: boolean; apps: string[] }
/** `PUT /v1/lease/hosts` 200 answer. */
export interface LeaseHostsResult extends RoutedAnswer { hosts: string[] }
/** The body of a pool refusal: `503` on `POST /v1/lease` (base pool), `409` on `PUT /v1/lease/hosts` and on an Apps-only `POST /v1/lease`. */
export interface EdgeFullBody { error: 'edge_full'; pool: HostPool }

/** The orphan reaper (D2): a lease tunnel with zero connections on two checks this far apart is deleted. */
export const REAP_ZERO_GAP_S = 14 * 60;

/** The tunnel name of a lease, and the park tunnel's name. */
export const leaseTunnelName = (slug: string, leaseId: string): string => `dc-${slug}-${leaseId}`;
export const PARK_TUNNEL_NAME = 'dc-park';
export const LEASE_TUNNEL_RE = /^dc-([a-z2-7]{10})-([a-z0-9]{16})$/;
export const LEASE_ID_RE = /^[a-z0-9]{16}$/;
/** The comment on every record a lease writes: `dc-lease:<leaseId>`. */
export const LEASE_RECORD_COMMENT_PREFIX = 'dc-lease:';

/** The canonical string a Mac signs (Ed25519 over UTF-8). Register signs with slug `-`. */
export function macSigString(method: string, path: string, slug: string, ts: number | string, nonce: string, bodySha256Hex: string): string {
  return `dc-edge/v1\n${method.toUpperCase()}\n${path}\n${slug}\n${ts}\n${nonce}\n${bodySha256Hex}`;
}

/** The standby socket's hello (Ed25519). */
export function boxHelloString(slug: string, challenge: string, ts: number | string): string {
  return `dc-box/v1\n${slug}\n${challenge}\n${ts}`;
}

/** A phone's wake (P-256 ECDSA SHA-256, IEEE P1363 r||s as WebCrypto makes it). */
export function wakeString(slug: string, kid: string, ts: number | string, nonce: string): string {
  return `dc-wake/v1\n${slug}\n${kid}\n${ts}\n${nonce}`;
}

/** The five fields a wake body carries, and no other. */
export const WAKE_FIELDS = ['slug', 'kid', 'ts', 'nonce', 'sig'] as const;

/** Frames on the standby socket. */
export type BoxServerFrame =
  | { type: 'challenge'; n: string }
  | { type: 'ready' }
  | { type: 'wake'; slug: string; kid: string; ts: number; nonce: string; sig: string };
export type BoxMacFrame =
  | { type: 'hello'; slug: string; ts: number; sig: string }
  | { type: 'ack'; nonce: string; result: string };
