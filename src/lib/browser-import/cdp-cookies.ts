/**
 * A decrypted Chrome cookie row → CDP `Storage.setCookies` params (plan chrome-cookie-aktar D8).
 *
 * Host-only rows (no leading dot) are set by `url`, domain rows by `domain`; `__Host-` keeps its
 * rule (secure, path `/`, no domain), `__Secure-` stays secure; samesite -1/0/1/2 → unset/None/
 * Lax/Strict (None without Secure is left unset, Chrome would refuse it); Chrome's microseconds
 * since 1601 → Unix seconds; a session cookie gets 7 days (the agent browser closes after idle
 * minutes and would drop it; the site's own server still ends the session when it wants); an
 * expired row maps to nothing.
 */

export interface PlainCookieRow {
  host_key: string;
  name: string;
  value: string;
  path: string;
  expires_utc: number;
  has_expires: number;
  is_secure: number;
  is_httponly: number;
  samesite: number;
}

export interface CdpCookieParam {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: 'None' | 'Lax' | 'Strict';
  expires: number;
}

export const SESSION_DAYS = 7;
const CHROME_EPOCH_OFFSET_S = 11_644_473_600;

/** Chrome's microseconds since 1601-01-01 → Unix seconds (exact for whole seconds). */
export function chromeToUnixSeconds(us: number): number {
  return Math.floor(us / 1_000_000) - CHROME_EPOCH_OFFSET_S;
}

const SAMESITE: Record<number, CdpCookieParam['sameSite'] | undefined> = { 0: 'None', 1: 'Lax', 2: 'Strict' };

export function toCdpCookie(row: PlainCookieRow, nowS: number = Math.floor(Date.now() / 1000)): CdpCookieParam | null {
  const hostOnly = !row.host_key.startsWith('.');
  const host = row.host_key.replace(/^\./, '');
  const isHostPrefix = row.name.startsWith('__Host-');
  const secure = Boolean(row.is_secure) || isHostPrefix || row.name.startsWith('__Secure-');
  const path = isHostPrefix ? '/' : row.path && row.path.startsWith('/') ? row.path : '/';
  const session = !row.has_expires || !row.expires_utc;
  const expires = session ? nowS + SESSION_DAYS * 86_400 : chromeToUnixSeconds(row.expires_utc);
  if (!session && expires <= nowS) return null;
  let sameSite = SAMESITE[row.samesite];
  if (sameSite === 'None' && !secure) sameSite = undefined;
  const base: CdpCookieParam = { name: row.name, value: row.value, path, secure, httpOnly: Boolean(row.is_httponly), expires };
  if (sameSite) base.sameSite = sameSite;
  if (hostOnly || isHostPrefix) base.url = `${secure ? 'https' : 'http'}://${host}${path}`;
  else base.domain = row.host_key;
  return base;
}
