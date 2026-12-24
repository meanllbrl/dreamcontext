/**
 * The share-edge store (plan tahta-uyku-kopya D12, G1; criterion 3): 0600 files in a 0700
 * folder, a symlinked folder or file refused, the install id kept, the public view without the
 * token, and the write budget counted per UTC day (D8).
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  deleteCredentials, EdgeStoreError, installId, publicCredentials, readCredentials, shareEdgeDir, writeCredentials, type EdgeCredentials,
} from '../../src/lib/shares/edge/credentials.js';
import { inBudgetMode, takeWrites, usageToday, utcDay } from '../../src/lib/shares/edge/usage.js';

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-edge-cred-'))); });

const creds: EdgeCredentials = { v: 1, token: 'cf_secret_token_value_0123456789', accountId: 'acc1', accountName: 'Mehmet', subdomain: 'mehmet', namespaceId: 'ns1', connectedAt: 5 };

describe('the store', () => {
  it('writes 0600 in 0700 and reads it back', () => {
    writeCredentials(creds, home);
    expect(statSync(shareEdgeDir(home)).mode & 0o777).toBe(0o700);
    expect(statSync(join(shareEdgeDir(home), 'credentials.json')).mode & 0o777).toBe(0o600);
    expect(readCredentials(home)).toEqual(creds);
    deleteCredentials(home);
    expect(readCredentials(home)).toBeNull();
  });

  it('a loose folder is tightened', () => {
    mkdirSync(shareEdgeDir(home), { recursive: true, mode: 0o755 });
    chmodSync(shareEdgeDir(home), 0o755);
    writeCredentials(creds, home);
    expect(statSync(shareEdgeDir(home)).mode & 0o777).toBe(0o700);
  });

  it('a symlinked folder is refused, for reads and writes', () => {
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(home, '.dreamcontext'));
    symlinkSync(elsewhere, shareEdgeDir(home));
    expect(() => writeCredentials(creds, home)).toThrow(EdgeStoreError);
    expect(() => readCredentials(home)).toThrow(EdgeStoreError);
  });

  it('a symlinked file is refused', () => {
    writeCredentials(creds, home);
    const target = join(home, 'leak.json');
    writeFileSync(target, JSON.stringify(creds));
    const p = join(shareEdgeDir(home), 'credentials.json');
    deleteCredentials(home);
    symlinkSync(target, p);
    expect(() => readCredentials(home)).toThrow(EdgeStoreError);
    expect(() => writeCredentials(creds, home)).toThrow(EdgeStoreError);
  });

  it('a file off its shape reads as no connection', () => {
    writeCredentials(creds, home);
    writeFileSync(join(shareEdgeDir(home), 'credentials.json'), '{"v":1,"token":""}', { mode: 0o600 });
    expect(readCredentials(home)).toBeNull();
  });

  it('the token is never on disk as text: a wide read of the folder finds only ciphertext', () => {
    writeCredentials(creds, home);
    installId(home);
    takeWrites(1, 'record', home, 0);
    for (const name of readdirSync(shareEdgeDir(home))) {
      const bytes = readFileSync(join(shareEdgeDir(home), name));
      expect(bytes.includes(Buffer.from(creds.token))).toBe(false);
      expect(bytes.toString('latin1')).not.toContain(creds.token);
    }
    if (process.platform !== 'win32') expect(statSync(join(shareEdgeDir(home), 'seal.key')).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    // Two writes seal with fresh ivs, and each still reads back.
    const first = readFileSync(join(shareEdgeDir(home), 'credentials.json'), 'utf8');
    writeCredentials(creds, home);
    expect(readFileSync(join(shareEdgeDir(home), 'credentials.json'), 'utf8')).not.toBe(first);
    expect(readCredentials(home)).toEqual(creds);
  });

  it('a lost or wrong seal key reads as no connection', () => {
    writeCredentials(creds, home);
    writeFileSync(join(shareEdgeDir(home), 'seal.key'), Buffer.alloc(32, 7), { mode: 0o600 });
    expect(readCredentials(home)).toBeNull();
    unlinkSync(join(shareEdgeDir(home), 'seal.key'));
    expect(readCredentials(home)).toBeNull();
  });

  it('the install id is minted once and kept after a disconnect', () => {
    const a = installId(home);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    writeCredentials(creds, home);
    deleteCredentials(home);
    expect(installId(home)).toBe(a);
  });

  it('the public view carries the account name and address, never the token or ids', () => {
    const v = publicCredentials(creds);
    expect(v).toEqual({ account: { name: 'Mehmet' }, address: 'https://dreamcontext-share.mehmet.workers.dev' });
    expect(JSON.stringify(v)).not.toMatch(/cf_secret|acc1|ns1/);
  });
});

describe('the write budget (D8)', () => {
  const day = Date.UTC(2026, 10, 27, 12);

  it('counts per UTC day, stops scenes at 900 and records at 1000', () => {
    expect(takeWrites(799, 'record', home, day).ok).toBe(true);
    expect(inBudgetMode(usageToday(home, day))).toBe(false);
    expect(takeWrites(1, 'scene', home, day).usage.writes).toBe(800);
    expect(inBudgetMode(usageToday(home, day))).toBe(true);
    expect(takeWrites(100, 'scene', home, day).ok).toBe(true);
    expect(takeWrites(1, 'scene', home, day).ok).toBe(false);
    expect(takeWrites(100, 'record', home, day).ok).toBe(true);
    expect(takeWrites(1, 'record', home, day).ok).toBe(false);
    // 00:00 UTC resets.
    const next = Date.UTC(2026, 10, 28, 0, 0, 1);
    expect(usageToday(home, next)).toEqual({ day: utcDay(next), writes: 0 });
    if (process.platform !== 'win32') expect(statSync(join(shareEdgeDir(home), 'usage.json')).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(JSON.parse(readFileSync(join(shareEdgeDir(home), 'usage.json'), 'utf8')).writes).toBe(1000);
  });
});
