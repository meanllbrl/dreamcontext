import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cookiesFile, listSources, plainDirName } from '../../src/lib/browser-import/sources.js';
import { SITES_SQL, groupSites, hostUnderSite, importSummary, isValidSite, listSites, siteOfHost } from '../../src/lib/browser-import/sites.js';
import { chromeToUnixSeconds, toCdpCookie, SESSION_DAYS } from '../../src/lib/browser-import/cdp-cookies.js';
import { IMPORTS_FILE, forgetImport, readImports, recordImports } from '../../src/lib/browser-import/imports-record.js';

const isMac = process.platform === 'darwin' && existsSync('/usr/bin/sqlite3');
const CHROME_OFFSET_S = 11_644_473_600;
const toChrome = (unixS: number) => (unixS + CHROME_OFFSET_S) * 1_000_000;

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-bi-lib-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const support = () => join(home, 'Library', 'Application Support');

function chromeData(profiles: Record<string, { name: string; user_name?: string }>, lastUsed?: string): string {
  const data = join(support(), 'Google', 'Chrome');
  mkdirSync(data, { recursive: true });
  for (const dir of Object.keys(profiles)) mkdirSync(join(data, dir), { recursive: true });
  writeFileSync(join(data, 'Local State'), JSON.stringify({ profile: { info_cache: profiles, last_used: lastUsed } }));
  return data;
}

/** A synthetic Cookies DB: host names, times and a value column the reader must never select. */
function cookiesDb(path: string, rows: Array<{ host: string; last?: number; expires?: number; partitioned?: boolean }>): void {
  const now = Math.floor(Date.now() / 1000);
  let sql = 'create table meta(key text primary key, value text); insert into meta values(\'version\',\'24\');'
    + 'create table cookies(host_key text, top_frame_site_key text, name text, value text, encrypted_value blob, path text, expires_utc integer, has_expires integer, last_access_utc integer);';
  for (const r of rows) {
    sql += `insert into cookies values('${r.host}','${r.partitioned ? 'https://x.com' : ''}','n','SECRET-PLAIN',X'76313000','/',${r.expires ?? toChrome(now + 86400)},1,${toChrome(r.last ?? now)});`;
  }
  execFileSync('/usr/bin/sqlite3', [path, sql]);
}

describe('sources (criterion 1)', () => {
  it('lists the installed browser with its profiles, names and accounts', () => {
    chromeData({ Default: { name: 'Kişisel' }, 'Profile 1': { name: 'Work', user_name: 'a@b.co' }, 'Profile 2': { name: 'Test' } }, 'Profile 1');
    const sources = listSources(home, 'darwin');
    expect(sources.map((s) => s.id)).toEqual(['chrome']);
    expect(sources[0].profiles).toHaveLength(3);
    expect(sources[0].profiles.find((p) => p.dir === 'Profile 1')).toEqual({ dir: 'Profile 1', name: 'Work', account: 'a@b.co' });
    expect(sources[0].lastUsed).toBe('Profile 1');
    expect(listSources(home, 'linux')).toEqual([]);
  });

  it('a symlinked data folder, profile folder or Cookies file is refused', () => {
    const real = join(home, 'elsewhere');
    mkdirSync(join(real, 'Default'), { recursive: true });
    writeFileSync(join(real, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'x' } } } }));
    mkdirSync(join(support(), 'Google'), { recursive: true });
    symlinkSync(real, join(support(), 'Google', 'Chrome'));
    expect(listSources(home, 'darwin')).toEqual([]);
    expect(cookiesFile('chrome', 'Default', home)).toEqual({ ok: false, reason: 'not_installed' });
    rmSync(join(support(), 'Google', 'Chrome'));

    const data = chromeData({ Default: { name: 'a' }, Linked: { name: 'b' }, Other: { name: 'c' } });
    writeFileSync(join(data, 'Default', 'Cookies'), 'x');
    rmSync(join(data, 'Linked'), { recursive: true });
    symlinkSync(join(data, 'Default'), join(data, 'Linked'));
    expect(cookiesFile('chrome', 'Linked', home)).toEqual({ ok: false, reason: 'unknown_profile' });
    symlinkSync(join(data, 'Default', 'Cookies'), join(data, 'Other', 'Cookies'));
    expect(cookiesFile('chrome', 'Other', home).ok).toBe(false);
    expect(cookiesFile('chrome', 'Default', home)).toEqual({ ok: true, file: join(data, 'Default', 'Cookies') });
  });

  it('a profile not in info_cache, with / or .., or an unknown source is refused', () => {
    const data = chromeData({ Default: { name: 'a' } });
    mkdirSync(join(data, 'Profile 9'));
    expect(cookiesFile('chrome', 'Profile 9', home)).toEqual({ ok: false, reason: 'unknown_profile' });
    for (const bad of ['../Default', 'Default/..', '..', '', '.x']) {
      expect(cookiesFile('chrome', bad, home)).toEqual({ ok: false, reason: 'unknown_profile' });
    }
    expect(cookiesFile('safari', 'Default', home)).toEqual({ ok: false, reason: 'unknown_source' });
    expect(cookiesFile('brave', 'Default', home)).toEqual({ ok: false, reason: 'not_installed' });
    expect(plainDirName('Profile 1')).toBe(true);
  });

  it('prefers Network/Cookies when Chrome keeps it there', () => {
    const data = chromeData({ Default: { name: 'a' } });
    mkdirSync(join(data, 'Default', 'Network'));
    writeFileSync(join(data, 'Default', 'Network', 'Cookies'), 'x');
    writeFileSync(join(data, 'Default', 'Cookies'), 'old');
    expect(cookiesFile('chrome', 'Default', home)).toEqual({ ok: true, file: join(data, 'Default', 'Network', 'Cookies') });
  });
});

describe.skipIf(!isMac)('sites (criterion 2)', () => {
  it('lists sites by host name only, grouped, with counts and last use; never a value', async () => {
    const data = chromeData({ Default: { name: 'a' } });
    const db = join(data, 'Default', 'Cookies');
    const now = Math.floor(Date.now() / 1000);
    cookiesDb(db, [
      { host: '.stripe.com', last: now - 10 },
      { host: 'dashboard.stripe.com', last: now - 5 },
      { host: '.notstripe.com', last: now - 100 },
      { host: '.old.com', expires: toChrome(now - 60) },
      { host: '.part.com', partitioned: true },
    ]);
    const tmpRoot = mkdtempSync(join(tmpdir(), 'dc-bi-tmp-'));
    const r = await listSites(db, { tmpRoot });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sites.map((s) => [s.site, s.cookies])).toEqual([['stripe.com', 2], ['notstripe.com', 1]]);
    expect(Math.abs(r.sites[0].lastUsed - (now - 5) * 1000)).toBeLessThan(1000);
    expect(JSON.stringify(r)).not.toContain('SECRET-PLAIN');
    expect(SITES_SQL).not.toMatch(/\bvalue\b|encrypted_value/);
    expect(readdirSync(tmpRoot)).toEqual([]);
    rmSync(tmpRoot, { recursive: true });
  });

  it('the temp copy is gone after an error too, and a broken file is read_failed', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'dc-bi-tmp-'));
    const bad = join(home, 'Cookies');
    writeFileSync(bad, 'not a database');
    expect(await listSites(bad, { tmpRoot })).toEqual({ ok: false, reason: 'read_failed' });
    expect(await listSites(join(home, 'nope'), { tmpRoot })).toEqual({ ok: false, reason: 'read_failed' });
    expect(await listSites(bad, { tmpRoot, sqlite: '/nonexistent/sqlite3' })).toEqual({ ok: false, reason: 'read_failed' });
    expect(readdirSync(tmpRoot)).toEqual([]);
    rmSync(tmpRoot, { recursive: true });
  });
});

describe('a site covers its subdomains, never a look-alike', () => {
  it('hostUnderSite', () => {
    expect(hostUnderSite('.stripe.com', 'stripe.com')).toBe(true);
    expect(hostUnderSite('a.b.stripe.com', 'stripe.com')).toBe(true);
    expect(hostUnderSite('notstripe.com', 'stripe.com')).toBe(false);
    expect(hostUnderSite('stripe.com.evil.io', 'stripe.com')).toBe(false);
  });
  it('groupSites leaves out partitioned and expired rows', () => {
    const now = Date.now();
    const s = groupSites([
      { host_key: '.a.com', has_expires: 1, expires_utc: toChrome(now / 1000 + 100), last_access_utc: toChrome(now / 1000) },
      { host_key: '.a.com', has_expires: 1, expires_utc: toChrome(now / 1000 - 100) },
      { host_key: '.b.com', top_frame_site_key: 'https://x.com' },
    ], now);
    expect(s.map((x) => x.site)).toEqual(['a.com']);
  });
});

describe('mapping (criterion 3)', () => {
  const now = 1_800_000_000;
  const row = { host_key: 'dashboard.stripe.com', name: 'sid', value: 'v', path: '/x', expires_utc: toChrome(now + 3600), has_expires: 1, is_secure: 1, is_httponly: 1, samesite: 1 };
  it('host-only → url, domain → domain', () => {
    expect(toCdpCookie(row, now)).toEqual({ name: 'sid', value: 'v', url: 'https://dashboard.stripe.com/x', path: '/x', secure: true, httpOnly: true, sameSite: 'Lax', expires: now + 3600 });
    const d = toCdpCookie({ ...row, host_key: '.stripe.com' }, now)!;
    expect(d.domain).toBe('.stripe.com');
    expect(d.url).toBeUndefined();
  });
  it('__Host- is secure, path /, no domain', () => {
    const c = toCdpCookie({ ...row, host_key: '.stripe.com', name: '__Host-x', is_secure: 0, path: '/deep' }, now)!;
    expect(c).toMatchObject({ secure: true, path: '/', url: 'https://stripe.com/' });
    expect(c.domain).toBeUndefined();
    expect(toCdpCookie({ ...row, name: '__Secure-y', is_secure: 0 }, now)!.secure).toBe(true);
  });
  it('samesite mapping, None needs Secure', () => {
    expect(toCdpCookie({ ...row, samesite: -1 }, now)!.sameSite).toBeUndefined();
    expect(toCdpCookie({ ...row, samesite: 0 }, now)!.sameSite).toBe('None');
    expect(toCdpCookie({ ...row, samesite: 2 }, now)!.sameSite).toBe('Strict');
    expect(toCdpCookie({ ...row, samesite: 0, is_secure: 0 }, now)!.sameSite).toBeUndefined();
  });
  it('session → +7 days; expired → nothing; epoch exact', () => {
    expect(toCdpCookie({ ...row, has_expires: 0, expires_utc: 0 }, now)!.expires).toBe(now + SESSION_DAYS * 86400);
    expect(toCdpCookie({ ...row, expires_utc: toChrome(now - 1) }, now)).toBeNull();
    expect(chromeToUnixSeconds(13_000_000_000_000_000)).toBe(13_000_000_000 - CHROME_OFFSET_S);
    expect(chromeToUnixSeconds(toChrome(1_700_000_000))).toBe(1_700_000_000);
  });
});

describe('grouping (criterion 4)', () => {
  it('registrable domains with the built-in suffix list', () => {
    expect(siteOfHost('a.b.stripe.com')).toBe('stripe.com');
    expect(siteOfHost('.stripe.com')).toBe('stripe.com');
    expect(siteOfHost('x.co.uk')).toBe('x.co.uk');
    expect(siteOfHost('www.x.co.uk')).toBe('x.co.uk');
    expect(siteOfHost('me.github.io')).toBe('me.github.io');
    expect(siteOfHost('shop.com.tr')).toBe('shop.com.tr');
    expect(siteOfHost('127.0.0.1')).toBe('127.0.0.1');
    expect(siteOfHost('localhost')).toBe('localhost');
  });
  it('site names and the one formatter', () => {
    expect(isValidSite('stripe.com')).toBe(true);
    expect(isValidSite('.stripe.com')).toBe(false);
    expect(isValidSite('Stripe.com')).toBe(false);
    expect(importSummary([{ site: 'stripe.com', count: 14 }, { site: 'bad value=1', count: 1 }])).toBe('stripe.com (14), ? (1)');
  });
});

describe('import record (D10)', () => {
  it('records without values, replaces by site, forgets, refuses a symlink', () => {
    const prof = join(home, 'prof');
    mkdirSync(prof);
    expect(recordImports(prof, [{ site: 'stripe.com', from: 'Chrome · Work', at: '2026-12-02T10:00:00Z', count: 14 }])).toBe(true);
    expect(recordImports(prof, [{ site: 'stripe.com', from: 'Chrome · Work', at: '2026-12-03T10:00:00Z', count: 12 }, { site: 'github.com', from: 'Chrome · Work', at: '2026-12-03T10:00:00Z', count: 3 }])).toBe(true);
    expect(readImports(prof).map((e) => [e.site, e.count])).toEqual([['stripe.com', 12], ['github.com', 3]]);
    expect(lstatSync(join(prof, IMPORTS_FILE)).mode & 0o777).toBe(0o600);
    expect(forgetImport(prof, 'stripe.com')).toBe(true);
    expect(readImports(prof).map((e) => e.site)).toEqual(['github.com']);
    const other = join(home, 'other.json');
    writeFileSync(other, '[]');
    rmSync(join(prof, IMPORTS_FILE));
    symlinkSync(other, join(prof, IMPORTS_FILE));
    expect(recordImports(prof, [{ site: 'a.com', from: 'x', at: 'y', count: 1 }])).toBe(false);
    expect(readImports(prof)).toEqual([]);
  });
});
