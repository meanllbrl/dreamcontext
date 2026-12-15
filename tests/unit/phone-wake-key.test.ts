// The app's half of the wake key (D7) and its resume rule: a key this phone holds but the Mac never
// got is posted once (the owner's iPhone, 2026-12-03, was left paired with no key on the Mac); a
// key the Mac has is never posted again; the app that comes back to a gone Mac hands over to the
// off page, which wakes it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { webcrypto } from 'node:crypto';

let record: Record<string, unknown> = { v: 1 };
vi.mock('../../dashboard/src/components/handsfree/phone/phoneRecord.js', () => ({
  readPhoneRecord: async () => record,
  patchPhoneRecord: async (fn: (r: Record<string, unknown>) => Record<string, unknown>) => { record = fn(record); return true; },
}));
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ isMacPhoneSurface: () => true }));

const { ensureWakeKey, resetWakeKeyForTests } = await import('../../dashboard/src/components/handsfree/phone/wakeKey.js');
const { resumeFoundMacGone } = await import('../../dashboard/src/components/handsfree/phone/phoneState.js');

let calls: Array<{ url: string; body: { kid: string; jwk: Record<string, string> } }> = [];
let answer = 200;

beforeEach(() => {
  record = { v: 1 };
  calls = [];
  answer = 200;
  resetWakeKeyForTests();
  vi.stubGlobal('indexedDB', {});
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response('{}', { status: answer });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

async function heldKey(kid: string): Promise<CryptoKeyPair> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
  record = { v: 1, wakeKey: { kid, key: pair } };
  return pair;
}

describe('ensureWakeKey', () => {
  it('no key: makes one, posts its public half, keeps it only after the Mac took it', async () => {
    expect(await ensureWakeKey(false)).toBe('made');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/handsfree/device-key');
    expect(calls[0].body.jwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(calls[0].body.jwk).not.toHaveProperty('d');
    expect((record.wakeKey as { kid: string }).kid).toBe(calls[0].body.kid);
  });

  it('no key and the Mac refuses (409): nothing kept, the phone must pair again', async () => {
    answer = 409;
    expect(await ensureWakeKey(false)).toBe('repair');
    expect(record.wakeKey).toBeUndefined();
  });

  it('a key the Mac never got is posted once, under its own kid', async () => {
    const pair = await heldKey('held-kid-aaaaaaa');
    expect(await ensureWakeKey(false)).toBe('sent');
    expect(calls).toHaveLength(1);
    const pub = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
    expect(calls[0].body).toEqual({ kid: 'held-kid-aaaaaaa', jwk: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } });
    // Once per load.
    expect(await ensureWakeKey(false)).toBe('sent');
    expect(calls).toHaveLength(1);
  });

  it('a key the Mac has, or an older server that does not say (null): nothing is posted', async () => {
    await heldKey('held-kid-bbbbbbb');
    expect(await ensureWakeKey(true)).toBe('ready');
    resetWakeKeyForTests();
    expect(await ensureWakeKey(null)).toBe('ready');
    expect(calls).toHaveLength(0);
  });
});

describe('resumeFoundMacGone', () => {
  const state = (fixedHost: boolean) => ({ battery: { percent: 50, charging: true }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null, fixedHost, wake: true });
  it('only a Mac the tunnel answered for, on an address that never changes, with nothing unsent', () => {
    expect(resumeFoundMacGone({ state: state(true), reachable: false }, true, false)).toBe(true);
    expect(resumeFoundMacGone({ state: state(true), reachable: true }, false, false)).toBe(false);
    expect(resumeFoundMacGone({ state: state(false), reachable: false }, true, false)).toBe(false);
    expect(resumeFoundMacGone({ state: null, reachable: false }, true, false)).toBe(false);
  });
  it('no answer at all is the phone\'s own network, never the Mac: no reload', () => {
    expect(resumeFoundMacGone({ state: state(true), reachable: false }, false, false)).toBe(false);
  });
  it('words written and not sent keep the page: a reload would lose them', () => {
    expect(resumeFoundMacGone({ state: state(true), reachable: false }, true, true)).toBe(false);
  });
});

describe('hasUnsentText', () => {
  it('a draft written this run, or a queued message, counts; a cleared draft does not', async () => {
    const { hasUnsentText, registerUnsentSource } = await import('../../dashboard/src/lib/unsentText.js');
    const { persistDraft } = await import('../../dashboard/src/components/sleepy/chat/composerDrafts.js');
    expect(hasUnsentText()).toBe(false);
    persistDraft('proj', '11111111-2222-3333-4444-555555555555', { text: 'yarım', attachments: [], quote: null });
    expect(hasUnsentText()).toBe(true);
    persistDraft('proj', '11111111-2222-3333-4444-555555555555', { text: '', attachments: [], quote: null });
    expect(hasUnsentText()).toBe(false);
    let queued = 1;
    const off = registerUnsentSource(() => queued > 0);
    expect(hasUnsentText()).toBe(true);
    queued = 0;
    expect(hasUnsentText()).toBe(false);
    queued = 1;
    off();
    expect(hasUnsentText()).toBe(false);
  });
});
