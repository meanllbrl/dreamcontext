/**
 * The Mac's identity and address store (C3, `src/lib/handsfree/mac/identity.ts`): a 0700 folder,
 * 0600 files written atomically, symlinks refused, an Ed25519 key that signs C1's strings.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import {
  deleteEdgeRecord, deleteIdentity, EDGE_FILE, ensureIdentity, IDENTITY_FILE, IdentityUnreadableError, macStoreDir, readEdgeRecord,
  readIdentity, readStoreJson, storeFileExists, writeEdgeRecord, writeStoreJson,
} from '../../src/lib/handsfree/mac/identity.js';

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-ident-'))); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('identity.json', () => {
  it('is made once, 0600 in a 0700 folder, and signs Ed25519 verifiable with its pub', () => {
    expect(readIdentity(home)).toBeNull();
    const id = ensureIdentity(home);
    expect(ensureIdentity(home).pub).toBe(id.pub);
    expect(statSync(macStoreDir(home)).mode & 0o777).toBe(0o700);
    expect(statSync(join(macStoreDir(home), IDENTITY_FILE)).mode & 0o777).toBe(0o600);
    const sig = id.sign('dc-edge/v1\nPOST\n/v1/lease\nabcdefghij\n1\nn\nx');
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id.pub }, format: 'jwk' });
    expect(verify(null, Buffer.from('dc-edge/v1\nPOST\n/v1/lease\nabcdefghij\n1\nn\nx'), pub, Buffer.from(sig, 'base64url'))).toBe(true);
    // No temp file is left behind.
    expect(readdirSync(macStoreDir(home)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a tampered file (pub not matching priv) is no identity', () => {
    ensureIdentity(home);
    const f = readStoreJson<{ v: 1; pub: string; priv: string }>(home, IDENTITY_FILE)!;
    writeStoreJson(home, IDENTITY_FILE, { ...f, pub: ensureIdentity(realpathSync(mkdtempSync(join(tmpdir(), 'dc-ident2-')))).pub });
    expect(readIdentity(home)).toBeNull();
  });

  it('an existing key that reads as nothing is never replaced (the key IS the address)', () => {
    ensureIdentity(home);
    const p = join(macStoreDir(home), IDENTITY_FILE);
    // A tampered or torn file: readIdentity says null, but a new key would mean a new address.
    writeFileSync(p, '{"v":1,"pub":"x","priv":"y"}');
    expect(readIdentity(home)).toBeNull();
    expect(storeFileExists(home, IDENTITY_FILE)).toBe(true);
    expect(() => ensureIdentity(home)).toThrow(IdentityUnreadableError);
    expect(readFileSync(p, 'utf8')).toBe('{"v":1,"pub":"x","priv":"y"}');
    expect(readdirSync(macStoreDir(home)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      rmSync(p);
      const id = ensureIdentity(home);
      chmodSync(p, 0o000);
      try { expect(() => ensureIdentity(home)).toThrow(IdentityUnreadableError); } finally { chmodSync(p, 0o600); }
      expect(readIdentity(home)?.pub).toBe(id.pub);
    }
  });

  it('deleteIdentity removes only the identity', () => {
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    deleteIdentity(home);
    expect(readIdentity(home)).toBeNull();
    expect(readEdgeRecord(home)?.slug).toBe('abcdefghij');
  });
});

describe('the store refuses symlinks', () => {
  it('a symlinked file is not read and not written over', () => {
    mkdirSync(macStoreDir(home), { recursive: true, mode: 0o700 });
    const outside = join(home, 'outside.json');
    writeFileSync(outside, JSON.stringify({ v: 1, slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app', registeredAt: 'x' }));
    symlinkSync(outside, join(macStoreDir(home), EDGE_FILE));
    expect(readEdgeRecord(home)).toBeNull();
    expect(() => writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app')).toThrow();
  });

  it('a symlinked store folder is refused', () => {
    mkdirSync(join(home, 'real'), { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    symlinkSync(join(home, 'real'), macStoreDir(home));
    expect(() => ensureIdentity(home)).toThrow();
  });

  it('a store file name that escapes is refused', () => {
    expect(readStoreJson(home, '../x.json')).toBeNull();
    expect(() => writeStoreJson(home, '../x.json', {})).toThrow();
  });
});

describe('edge.json', () => {
  it('reads only a well-formed record whose hostname is the slug under a zone', () => {
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    expect(readEdgeRecord(home)).toMatchObject({ v: 1, slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app' });
    for (const bad of [
      { v: 1, slug: 'ABCDEFGHIJ', hostname: 'ABCDEFGHIJ.dreamcontext.app', registeredAt: 'x' },
      { v: 1, slug: 'abcdefghij', hostname: 'evil.example.com', registeredAt: 'x' },
      { v: 1, slug: 'abcdefghij', hostname: 'abcdefghij.', registeredAt: 'x' },
      { v: 2, slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app', registeredAt: 'x' },
    ]) {
      writeStoreJson(home, EDGE_FILE, bad);
      expect(readEdgeRecord(home), JSON.stringify(bad)).toBeNull();
    }
    deleteEdgeRecord(home);
    expect(readEdgeRecord(home)).toBeNull();
  });
});
