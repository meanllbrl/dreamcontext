/**
 * Zero-record App routing (plan app-adres-sicaklik, C1/C2): an App host `<slug>-<key>.<zone>` that
 * the edge ROUTES needs no DNS record of its own. The Worker forwards its request untouched with
 * `cf.resolveOverride = "<slug>.<zone>"`, so Cloudflare sends it to the Mac's lease tunnel (the
 * base record's target) with the original Host; the Mac's App host listener gates it as before.
 *
 * Pure: no D1, no logging, no Cookie read. `isRouted` and `appAllowance` are the ONE source of
 * "is this key routed" and "how many live App addresses a Mac gets".
 */
import { APP_KEYS_MAX, APP_KEY_RE, SLUG_RE } from './contract.js';
import type { Env } from './env.js';

/** A `<slug>-<key>` label, split; null for anything else. */
export function splitAppLabel(label: string): { slug: string; key: string } | null {
  const m = /^([a-z2-7]{10})-([a-z2-7]{8})$/.exec(label);
  if (!m || !SLUG_RE.test(m[1]) || !APP_KEY_RE.test(m[2])) return null;
  return { slug: m[1], key: m[2] };
}

/**
 * Does the edge route this App host label without a record? `ROUTE_KEYS`: unset or empty = none,
 * `*` = every well-formed `<slug>-<key>`, else a comma or space separated list of exact labels.
 */
export function isRouted(label: string, env: Pick<Env, 'ROUTE_KEYS'>): boolean {
  if (!splitAppLabel(label)) return false;
  const raw = (env.ROUTE_KEYS ?? '').trim();
  if (!raw) return false;
  if (raw === '*') return true;
  return raw.split(/[\s,]+/).includes(label);
}

/** D12's value today (owner, 2026-12-13: "mac başına 25 adres"): 25 live App addresses per Mac. Edge-only: the Mac reads it from the answer. */
export const DEFAULT_APP_ALLOWANCE = 25;

/**
 * D12: how many live App addresses this Mac gets. The one place a later plan or subscription check
 * goes. `APP_ALLOWANCE` unset = 25; a set value that is not an integer in `0..APP_KEYS_MAX` is a
 * deploy mistake and throws (the request answers 500).
 */
export function appAllowance(_slug: string, env: Pick<Env, 'APP_ALLOWANCE'>): number {
  const raw = env.APP_ALLOWANCE;
  if (raw === undefined || raw === '') return DEFAULT_APP_ALLOWANCE;
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw) || Number(raw) > APP_KEYS_MAX) {
    throw new Error('edge config: APP_ALLOWANCE must be an integer in 0..APP_KEYS_MAX');
  }
  return Number(raw);
}

/**
 * The Worker's path for every host that is not the apex or `edge.<zone>` (C1): a routed
 * `<slug>-<key>.<zone>` goes to its own slug's base name (S2: never another slug's); anything else
 * goes to its origin untouched. The request is passed as is: Cookie and Authorization unread, body
 * streamed, nothing logged.
 */
export function routeHost(req: Request, env: Pick<Env, 'ZONE_NAME' | 'ROUTE_KEYS'>, fetcher: typeof fetch = fetch): Promise<Response> {
  const host = new URL(req.url).hostname.toLowerCase();
  const suffix = `.${env.ZONE_NAME}`;
  const label = host.endsWith(suffix) ? host.slice(0, -suffix.length) : '';
  const app = label && !label.includes('.') ? splitAppLabel(label) : null;
  if (app && isRouted(label, env)) {
    return fetcher(req, { cf: { resolveOverride: `${app.slug}${suffix}` } } as RequestInit);
  }
  return fetcher(req);
}
