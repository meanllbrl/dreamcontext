// The phone installs Mac mode as an app (AC10) and can zoom (AC17): the manifest, index.html,
// the icons, and which notification step the drawer offers.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ensurePush, needsHandover, pushAskVisible, pushOptInState, PUSH_ASK_LATER_MS, type PushEnv } from '../../dashboard/src/components/handsfree/phone/PushOptIn.js';

const DASH = join(__dirname, '..', '..', 'dashboard');

/** PNG width and height from the IHDR chunk. */
function pngSize(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('the manifest and index.html (AC10)', () => {
  const manifest = JSON.parse(readFileSync(join(DASH, 'public', 'manifest.webmanifest'), 'utf8')) as {
    id: string; start_url: string; scope: string; display: string; description: string;
    icons: Array<{ src: string; sizes: string; type: string }>;
  };

  it('is standalone, has an id, starts at / and names no cloud machine', () => {
    expect(manifest.display).toBe('standalone');
    expect(manifest.id).toBe('/');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.description).not.toMatch(/cloud/i);
  });

  it('carries real 192 and 512 PNG icons', () => {
    for (const size of [192, 512]) {
      const icon = manifest.icons.find((i) => i.sizes === `${size}x${size}`);
      expect(icon, String(size)).toBeDefined();
      expect(icon!.type).toBe('image/png');
      expect(pngSize(join(DASH, 'public', icon!.src))).toEqual([size, size]);
    }
  });

  it('index.html links the manifest, a 180 apple-touch-icon and the status-bar style', () => {
    const html = readFileSync(join(DASH, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toMatch(/<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon-180.png" \/>/);
    expect(pngSize(join(DASH, 'public', 'icons', 'apple-touch-icon-180.png'))).toEqual([180, 180]);
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
    expect(existsSync(join(DASH, 'public', 'icons', 'icon-192.png'))).toBe(true);
  });
});

describe('pinch zoom is not blocked (AC17)', () => {
  it('the viewport meta allows scaling', () => {
    const html = readFileSync(join(DASH, 'index.html'), 'utf8');
    const meta = /<meta name="viewport" content="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(meta).toContain('width=device-width');
    expect(meta).not.toMatch(/maximum-scale\s*=\s*1(\.0)?\b|user-scalable\s*=\s*(no|0)/i);
  });
});

describe('the drawer\'s notification step (AC10)', () => {
  const base: PushEnv = { phone: true, ios: true, hostname: 'phone.example.com', standalone: true, pushSupported: true, permission: 'default', subscribed: false };

  it('Safari tab: add to Home Screen; installed: the button; on; blocked', () => {
    expect(pushOptInState({ ...base, standalone: false })).toBe('install');
    expect(pushOptInState(base)).toBe('off');
    expect(pushOptInState({ ...base, permission: 'granted', subscribed: true })).toBe('on');
    expect(pushOptInState({ ...base, permission: 'granted', subscribed: false })).toBe('off');
    expect(pushOptInState({ ...base, permission: 'denied' })).toBe('blocked');
  });

  it('an iPhone on a quick tunnel address is told it needs a fixed address (no button), even installed', () => {
    expect(pushOptInState({ ...base, hostname: 'quiet-lake-1234.trycloudflare.com' })).toBe('quick');
    expect(pushOptInState({ ...base, hostname: 'quiet-lake-1234.trycloudflare.com', standalone: false })).toBe('quick');
  });

  // The owner, 2026-10-17, on Android Chrome over a quick tunnel: no notification ever came.
  it('Android (or any non-iPhone) gets the button from a plain tab, on a quick address too', () => {
    const android = { ...base, ios: false, standalone: false, hostname: 'quiet-lake-1234.trycloudflare.com' };
    expect(pushOptInState(android)).toBe('off');
    expect(pushOptInState({ ...android, permission: 'granted', subscribed: true })).toBe('on');
    expect(pushOptInState({ ...android, permission: 'denied' })).toBe('blocked');
    expect(pushOptInState({ ...android, hostname: 'hf.example.com' })).toBe('off');
    // No web push in this browser at all (an in-app browser): nothing, not the iPhone's advice.
    expect(pushOptInState({ ...android, pushSupported: false })).toBe('hidden');
    expect(pushOptInState({ ...android, pushSupported: false, hostname: 'hf.example.com' })).toBe('hidden');
  });

  it('nothing off the phone, and nothing for a browser without web push', () => {
    expect(pushOptInState({ ...base, phone: false })).toBe('hidden');
    expect(pushOptInState({ ...base, pushSupported: false })).toBe('hidden');
  });
});

// The Mac drops a device's subscription on Return, logout, a revoke, an expired session and a new
// sign-in (a new device id), and a new VAPID pair kills the old one: "on" must mean the Mac holds
// THIS device's current copy. Owner 2026-12-12: a Super question found no device to push to.
describe('ensurePush: on every open the app makes sure the Mac holds its subscription, silently', () => {
  const KEY = Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i));
  const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
  const OLD = Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : 200 - i));
  const tag = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

  function stand(opts: { permission?: string; sub?: Uint8Array | null; putStatus?: number; statusCode?: number; macEndpoint?: string | null; subscribeThrows?: boolean }) {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mk = (key: Uint8Array, name: string) => {
      const endpoint = `https://web.push.apple.com/${name}`;
      return {
        endpoint,
        options: { applicationServerKey: key.buffer.slice(0) },
        unsubscribe: vi.fn(async () => { current = null; return true; }),
        toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      };
    };
    let current: ReturnType<typeof mk> | null = opts.sub ? mk(opts.sub, opts.sub === OLD ? 'old' : 'cur') : null;
    const subscribe = vi.fn(async (o: { applicationServerKey: Uint8Array }) => {
      if (opts.subscribeThrows) throw new Error('NotAllowedError');
      current = mk(new Uint8Array(o.applicationServerKey), 'new');
      return current;
    });
    const reg = { pushManager: { getSubscription: async () => current, subscribe } };
    vi.stubGlobal('window', { PushManager: {}, Notification: {} });
    vi.stubGlobal('Notification', { permission: opts.permission ?? 'granted' });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => reg } });
    const macEndpoint = opts.macEndpoint === undefined ? null : opts.macEndpoint;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body });
      if (method === 'GET') {
        return { ok: (opts.statusCode ?? 200) === 200, json: async () => ({ publicKey: b64u(KEY), subscribed: macEndpoint !== null, endpointTag: macEndpoint ? tag(macEndpoint) : null }) };
      }
      return { ok: (opts.putStatus ?? 200) === 200 };
    }));
    return { calls, subscribe, sub: () => current };
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it('the Mac lost it (a new sign-in): hands the same subscription over, no prompt, no new subscription', async () => {
    const s = stand({ sub: KEY, macEndpoint: null });
    expect(await ensurePush()).toBe(true);
    const put = s.calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/handsfree/push/subscription');
    expect(JSON.parse(put!.body!).endpoint).toBe('https://web.push.apple.com/cur');
    expect(s.subscribe).not.toHaveBeenCalled();
  });

  it('the Mac already holds this very subscription: one GET, nothing sent', async () => {
    const s = stand({ sub: KEY, macEndpoint: 'https://web.push.apple.com/cur' });
    expect(await ensurePush()).toBe(true);
    expect(s.calls.map((c) => c.method)).toEqual(['GET']);
    // The endpoint (a bearer capability) never rides in the ask's URL.
    expect(s.calls[0].url).toBe('/api/handsfree/push/subscription');
  });

  it('the Mac holds ANOTHER subscription for this phone (an old install): the current one replaces it', async () => {
    const s = stand({ sub: KEY, macEndpoint: 'https://web.push.apple.com/stale' });
    expect(await ensurePush()).toBe(true);
    expect(JSON.parse(s.calls.find((c) => c.method === 'PUT')!.body!).endpoint).toBe('https://web.push.apple.com/cur');
  });

  it('permission stands but iOS dropped the browser subscription: it subscribes again silently and hands it over', async () => {
    const s = stand({ sub: null, macEndpoint: null });
    expect(await ensurePush()).toBe(true);
    expect(s.subscribe).toHaveBeenCalledTimes(1);
    expect(JSON.parse(s.calls.find((c) => c.method === 'PUT')!.body!).endpoint).toBe('https://web.push.apple.com/new');
  });

  it('a subscription made for an older key is replaced, and the NEW one goes to the Mac', async () => {
    const s = stand({ sub: OLD, macEndpoint: 'https://web.push.apple.com/old' });
    expect(await ensurePush()).toBe(true);
    expect(s.subscribe).toHaveBeenCalledTimes(1);
    expect(Array.from(new Uint8Array(s.subscribe.mock.calls[0][0].applicationServerKey))).toEqual(Array.from(KEY));
    expect(JSON.parse(s.calls.find((c) => c.method === 'PUT')!.body!).endpoint).toBe('https://web.push.apple.com/new');
  });

  it('the Mac refusing the copy, not answering, or the browser refusing to subscribe says off (the row offers the button)', async () => {
    stand({ sub: KEY, putStatus: 500 });
    expect(await ensurePush()).toBe(false);
    vi.unstubAllGlobals();
    stand({ sub: KEY, statusCode: 404 });
    expect(await ensurePush()).toBe(false);
    vi.unstubAllGlobals();
    stand({ sub: null, subscribeThrows: true });
    expect(await ensurePush()).toBe(false);
  });

  it('without the permission it never asks anything (only a tap may raise the prompt)', async () => {
    const s = stand({ sub: KEY, permission: 'default' });
    expect(await ensurePush()).toBe(false);
    expect(s.calls).toEqual([]);
    expect(s.subscribe).not.toHaveBeenCalled();
  });
});

describe('needsHandover and the one-tap card', () => {
  it('hands over when the Mac has none, another one, or the local tag is unknown', () => {
    expect(needsHandover({ subscribed: false, endpointTag: null }, 'abc')).toBe(true);
    expect(needsHandover({ subscribed: true, endpointTag: 'abc' }, 'abd')).toBe(true);
    expect(needsHandover({ subscribed: true, endpointTag: 'abc' }, null)).toBe(true);
    expect(needsHandover({ subscribed: true, endpointTag: 'abc' }, 'abc')).toBe(false);
  });

  it('the card shows only after the first check, while off and never asked, and not right after Not now', () => {
    const base = { state: 'off' as const, askable: true, checked: true, laterAt: null, now: 1_000_000_000 };
    expect(pushAskVisible(base)).toBe(true);
    expect(pushAskVisible({ ...base, checked: false })).toBe(false);
    expect(pushAskVisible({ ...base, state: 'on' })).toBe(false);
    expect(pushAskVisible({ ...base, state: 'blocked', askable: false })).toBe(false);
    // Permission granted but the Mac could not take it: the keeper retries, no prompt card.
    expect(pushAskVisible({ ...base, askable: false })).toBe(false);
    expect(pushAskVisible({ ...base, state: 'quick' })).toBe(false);
    expect(pushAskVisible({ ...base, laterAt: base.now - 1000 })).toBe(false);
    expect(pushAskVisible({ ...base, laterAt: base.now - PUSH_ASK_LATER_MS })).toBe(true);
  });
});
