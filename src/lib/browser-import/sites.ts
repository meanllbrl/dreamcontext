/**
 * The sites of a source profile, by host name only (plan chrome-cookie-aktar D2, D9, G3).
 *
 * The picker needs which sites have a cookie on disk, how many and when last used. It never
 * needs a value, so no value column is ever selected: the query is a fixed string over host
 * names and timestamps. The `Cookies` file is copied with its journal siblings into a private
 * 0700 folder (never a lock on the owner's live Chrome) and read with macOS's own
 * `/usr/bin/sqlite3 -safe -json`, the same reader the shell uses; the folder is removed on every
 * path. (The server's Node may lack `node:sqlite`; the system binary has no such gap.)
 */

import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SQLITE = '/usr/bin/sqlite3';
/** Fixed: host names and times only. No site name, no value column, nothing from input. */
export const SITES_SQL = 'select host_key, has_expires, expires_utc, last_access_utc, top_frame_site_key from cookies';
const OUTPUT_CAP = 64 * 1024 * 1024;
const FILE_CAP = 64 * 1024 * 1024;
/** Chrome's clock: microseconds since 1601-01-01. */
const CHROME_EPOCH_OFFSET_S = 11_644_473_600;

/** Public suffixes with a second level that a name is registered under (D9, no new dependency). */
const MULTI_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.tr', 'net.tr', 'org.tr', 'gen.tr', 'web.tr', 'edu.tr', 'gov.tr',
  'com.au', 'net.au', 'org.au', 'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'co.za', 'com.br', 'com.mx', 'com.ar', 'co.in',
  'co.kr', 'com.cn', 'com.hk', 'com.sg', 'com.tw',
  'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com',
  'herokuapp.com', 'appspot.com', 'azurewebsites.net', 'cloudfront.net', 'fly.dev', 'onrender.com', 'railway.app',
  'myshopify.com', 'blogspot.com', 'supabase.co', 'ngrok.io', 'ngrok-free.app',
]);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The site a host belongs to: its registrable domain; an IP, `localhost` or a bare name stays. */
export function siteOfHost(rawHost: string): string {
  const host = rawHost.replace(/^\./, '').toLowerCase();
  if (IPV4.test(host) || host.includes(':') || host.startsWith('[')) return host;
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  return MULTI_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

/** A host is the site or under it; a look-alike (`notstripe.com`) is not. */
export function hostUnderSite(rawHost: string, site: string): boolean {
  const host = rawHost.replace(/^\./, '').toLowerCase();
  return host === site || host.endsWith(`.${site}`);
}

/** A site name the owner may tick: lower-case labels of a-z, 0-9 and '-', no leading dot. */
export function isValidSite(site: unknown): site is string {
  return typeof site === 'string'
    && site.length > 0 && site.length <= 253
    && site.split('.').every((l) => l.length > 0 && l.length <= 63 && /^[a-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-'));
}

export interface SiteSummary {
  site: string;
  cookies: number;
  /** Unix ms of the newest access to any of its cookies. */
  lastUsed: number;
}

interface HostRow {
  host_key?: unknown;
  has_expires?: unknown;
  expires_utc?: unknown;
  last_access_utc?: unknown;
  top_frame_site_key?: unknown;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) || 0 : 0);

/** Group rows by site: counts and last use, partitioned and expired rows left out (the shell skips them too). */
export function groupSites(rows: HostRow[], nowMs: number = Date.now()): SiteSummary[] {
  const nowChrome = (nowMs / 1000 + CHROME_EPOCH_OFFSET_S) * 1e6;
  const by = new Map<string, SiteSummary>();
  for (const r of rows) {
    const host = typeof r.host_key === 'string' ? r.host_key : '';
    if (!host) continue;
    if (typeof r.top_frame_site_key === 'string' && r.top_frame_site_key) continue;
    if (num(r.has_expires) && num(r.expires_utc) && num(r.expires_utc) < nowChrome) continue;
    const site = siteOfHost(host);
    if (!site) continue;
    const last = num(r.last_access_utc) ? Math.round(num(r.last_access_utc) / 1000 - CHROME_EPOCH_OFFSET_S * 1000) : 0;
    const cur = by.get(site) ?? { site, cookies: 0, lastUsed: 0 };
    cur.cookies += 1;
    cur.lastUsed = Math.max(cur.lastUsed, last);
    by.set(site, cur);
  }
  return [...by.values()].sort((a, b) => b.lastUsed - a.lastUsed || a.site.localeCompare(b.site));
}

function isRealFile(p: string): boolean {
  try { const st = lstatSync(p); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
}

function runSqlite(db: string, sql: string, sqlite: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    execFile(sqlite, ['-safe', '-json', db, sql], { maxBuffer: OUTPUT_CAP, timeout: 20_000, env: { PATH: '/usr/bin:/bin' } }, (err, stdout) => {
      if (err) return reject(new Error('read_failed'));
      const text = String(stdout).trim();
      if (!text) return resolve([]);
      try {
        const v = JSON.parse(text) as unknown;
        return Array.isArray(v) ? resolve(v) : reject(new Error('read_failed'));
      } catch { return reject(new Error('read_failed')); }
    });
  });
}

export type SitesResult = { ok: true; sites: SiteSummary[] } | { ok: false; reason: 'read_failed' };

/**
 * List the sites of a checked `Cookies` file (`cookiesFile` in sources.ts). The private copy
 * folder is gone after success and after any error.
 */
export async function listSites(file: string, opts: { tmpRoot?: string; sqlite?: string; now?: number } = {}): Promise<SitesResult> {
  if (!isRealFile(file)) return { ok: false, reason: 'read_failed' };
  let dir: string | null = null;
  try {
    if (lstatSync(file).size > FILE_CAP) return { ok: false, reason: 'read_failed' };
    dir = mkdtempSync(join(opts.tmpRoot ?? tmpdir(), 'dc-browser-sites-'));
    chmodSync(dir, 0o700);
    const copy = join(dir, 'Cookies');
    copyFileSync(file, copy);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      if (isRealFile(file + suffix)) copyFileSync(file + suffix, copy + suffix);
    }
    const rows = await runSqlite(copy, SITES_SQL, opts.sqlite ?? SQLITE);
    return { ok: true, sites: groupSites(rows as HostRow[], opts.now) };
  } catch {
    return { ok: false, reason: 'read_failed' };
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The one formatter for anything this feature says in a log line, an error or an answer: site
 * names and counts only. A cookie value or a key has no parameter to arrive through (G3).
 */
export function importSummary(parts: ReadonlyArray<{ site: string; count: number }>): string {
  return parts.map((p) => `${isValidSite(p.site) ? p.site : '?'} (${Math.max(0, Math.floor(p.count))})`).join(', ');
}
