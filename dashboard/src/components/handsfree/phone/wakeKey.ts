import { patchPhoneRecord, readPhoneRecord } from './phoneRecord';

/**
 * The phone's wake key (D7): on the first load after pairing, a KEPT device on an address that
 * never changes makes a P-256 ECDSA key with WebCrypto (the private half non-extractable, kept in
 * IndexedDB on this origin) and posts the public half once with its device session. The server
 * sets it once (`409 wake_key_set` after), so a copied cookie can never install its own key.
 * The off page signs its wake with it.
 */

export type WakeKeyOutcome = 'ready' | 'made' | 'not_kept' | 'repair' | 'unsupported' | 'failed';

function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** At most one attempt per page load: a session device answers 403 every time. */
let attempt: Promise<WakeKeyOutcome> | null = null;

export function ensureWakeKey(): Promise<WakeKeyOutcome> {
  attempt ??= makeWakeKey();
  return attempt;
}

async function makeWakeKey(): Promise<WakeKeyOutcome> {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof indexedDB === 'undefined') return 'unsupported';
  const rec = await readPhoneRecord();
  if (rec.wakeKey) return 'ready';
  try {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const full = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const kid = b64u(crypto.getRandomValues(new Uint8Array(16)));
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
    if (!res.ok) return 'failed';
    return (await patchPhoneRecord((r) => ({ ...r, wakeKey: { kid, key: pair } }))) ? 'made' : 'failed';
  } catch {
    return 'failed';
  }
}
