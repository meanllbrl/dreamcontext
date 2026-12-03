import { patchPhoneRecord, readPhoneRecord } from './phoneRecord';

/**
 * The phone's wake key (D7): a KEPT device on an address that never changes holds a P-256 ECDSA
 * key made with WebCrypto (the private half non-extractable, kept in IndexedDB on this origin);
 * the Mac holds its public half, set ONCE per device (`409 wake_key_set` after), so a copied
 * cookie can never install its own key. The off page signs its wake with it.
 *
 * The sign-in page makes the key and the Mac sets it in the same request that pairs the device
 * (handsfree-login.ts, handsfree-auth.ts). This is the app's fallback, once per load: a device
 * paired before that (or whose sign-in answer was lost) makes or posts its key here, from the
 * device session. `serverHas` is the Mac's own word (`GET /api/handsfree/phone`'s `wake`): a key
 * this phone already holds but the Mac never got is posted again (its public half is always
 * exportable); null (an older server) keeps the old rule, a held key is left alone.
 */

export type WakeKeyOutcome = 'ready' | 'made' | 'sent' | 'not_kept' | 'repair' | 'unsupported' | 'failed';

function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** At most one attempt per page load: a session device answers 403 every time. */
let attempt: Promise<WakeKeyOutcome> | null = null;

export function ensureWakeKey(serverHas: boolean | null = null): Promise<WakeKeyOutcome> {
  attempt ??= makeWakeKey(serverHas);
  return attempt;
}

/** Tests only: forget this load's attempt. */
export function resetWakeKeyForTests(): void {
  attempt = null;
}

async function postKey(kid: string, publicKey: CryptoKey): Promise<'ok' | 'not_kept' | 'repair' | 'failed'> {
  const full = await crypto.subtle.exportKey('jwk', publicKey);
  const res = await fetch('/api/handsfree/device-key', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kid, jwk: { kty: 'EC', crv: 'P-256', x: full.x, y: full.y } }),
  });
  if (res.status === 403) return 'not_kept';
  // The server holds a key this phone no longer has (its storage was cleared): pair again.
  if (res.status === 409) return 'repair';
  return res.ok ? 'ok' : 'failed';
}

async function makeWakeKey(serverHas: boolean | null): Promise<WakeKeyOutcome> {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof indexedDB === 'undefined') return 'unsupported';
  try {
    const rec = await readPhoneRecord();
    if (rec.wakeKey) {
      if (serverHas !== false) return 'ready';
      const pair = rec.wakeKey.key as CryptoKeyPair;
      if (!pair.publicKey) return 'failed';
      const r = await postKey(rec.wakeKey.kid, pair.publicKey);
      return r === 'ok' ? 'sent' : r;
    }
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const kid = b64u(crypto.getRandomValues(new Uint8Array(16)));
    const r = await postKey(kid, pair.publicKey);
    if (r !== 'ok') return r;
    return (await patchPhoneRecord((cur) => ({ ...cur, wakeKey: { kid, key: pair } }))) ? 'made' : 'failed';
  } catch {
    return 'failed';
  }
}
