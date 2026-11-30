/**
 * The Mac's check of a wake frame (D7, `src/lib/handsfree/mac/wake.ts`), against a real WebCrypto
 * P-256 signature made the way the phone's off page makes it (ECDSA SHA-256, IEEE P1363 `r||s`,
 * base64url over C1's wake string).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto, type JsonWebKey } from 'node:crypto';
import { checkWake, verifyWakeSignature, WAKE_NONCES_FILE, WAKE_PAST_S } from '../../src/lib/handsfree/mac/wake.js';
import { wakeString } from '../../src/lib/handsfree/mac/edge-contract.js';
import { macStoreDir } from '../../src/lib/handsfree/mac/identity.js';

const SLUG = 'abcdefghij';
const KID = 'kid-0001-phone';
let home: string;
let keys: CryptoKeyPair;
let jwk: JsonWebKey;

const subtle = webcrypto.subtle;
const nowS = () => Math.floor(Date.now() / 1000);
let n = 0;
const nonce = () => `nonce-${Date.now()}-${n++}-padpadpad`;

async function frame(o: { slug?: string; kid?: string; ts?: number; nonce?: string; key?: CryptoKey } = {}) {
  const f = { slug: o.slug ?? SLUG, kid: o.kid ?? KID, ts: o.ts ?? nowS(), nonce: o.nonce ?? nonce() };
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, o.key ?? keys.privateKey, new TextEncoder().encode(wakeString(f.slug, f.kid, f.ts, f.nonce)));
  return { ...f, sig: Buffer.from(sig).toString('base64url') };
}
const lookup = (kid: string) => (kid === KID ? { jwk, label: 'iPhone' } : null);

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wake-')));
  keys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
  jwk = await subtle.exportKey('jwk', keys.publicKey) as JsonWebKey;
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('checkWake', () => {
  it('accepts a WebCrypto-signed frame from a kept device and names it', async () => {
    const v = checkWake(await frame(), { home, slug: SLUG, lookup });
    expect(v).toMatchObject({ ok: true, label: 'iPhone' });
    // The nonce file is in the 0700 store, 0600.
    expect(statSync(join(macStoreDir(home), WAKE_NONCES_FILE)).mode & 0o777).toBe(0o600);
  });

  it('refuses a replay, also after a restart (the nonce file is on disk)', async () => {
    const f = await frame();
    expect(checkWake(f, { home, slug: SLUG, lookup }).ok).toBe(true);
    expect(checkWake(f, { home, slug: SLUG, lookup })).toEqual({ ok: false, code: 'wake_replay' });
  });

  it('refuses another Mac\'s slug, an unknown kid, a stale or future ts, a bad signature, a bad shape', async () => {
    const at = { home, slug: SLUG, lookup };
    expect(checkWake(await frame({ slug: 'zzzzzzzzzz' }), at)).toEqual({ ok: false, code: 'wake_foreign_slug' });
    expect(checkWake(await frame({ kid: 'kid-unknown-xx' }), at)).toEqual({ ok: false, code: 'wake_unknown_device' });
    expect(checkWake(await frame({ ts: nowS() - WAKE_PAST_S - 5 }), at)).toEqual({ ok: false, code: 'wake_stale' });
    expect(checkWake(await frame({ ts: nowS() + 600 }), at)).toEqual({ ok: false, code: 'wake_stale' });
    const other = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
    expect(checkWake(await frame({ key: other.privateKey }), at)).toEqual({ ok: false, code: 'wake_bad_signature' });
    const good = await frame();
    expect(checkWake({ ...good, ts: String(good.ts) }, at)).toEqual({ ok: false, code: 'wake_bad_frame' });
    expect(checkWake({ ...good, nonce: 'short' }, at)).toEqual({ ok: false, code: 'wake_bad_frame' });
    expect(checkWake(null, at)).toEqual({ ok: false, code: 'wake_bad_frame' });
  });

  it('a refused frame does not burn its nonce', async () => {
    const f = await frame();
    expect(checkWake(f, { home, slug: SLUG, lookup: () => null }).ok).toBe(false);
    expect(checkWake(f, { home, slug: SLUG, lookup }).ok).toBe(true);
  });
});

describe('verifyWakeSignature', () => {
  it('takes only a public P-256 JWK and a 64-byte P1363 signature', async () => {
    const f = await frame();
    const msg = wakeString(f.slug, f.kid, f.ts, f.nonce);
    expect(verifyWakeSignature(jwk, msg, f.sig)).toBe(true);
    expect(verifyWakeSignature({ ...jwk, d: 'x' }, msg, f.sig)).toBe(false);
    expect(verifyWakeSignature({ ...jwk, crv: 'P-384' }, msg, f.sig)).toBe(false);
    expect(verifyWakeSignature(jwk, `${msg}x`, f.sig)).toBe(false);
    expect(verifyWakeSignature(jwk, msg, Buffer.alloc(70).toString('base64url'))).toBe(false);
  });
});
