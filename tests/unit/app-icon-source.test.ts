// The phone's home-screen icon of an App is the App's own icon (owner 2026-12-10: "PWA'ların
// logolarının pwa logosu olarak gözükmemesi"): one source (`appIconSource`) for the dashboard and the
// App's fixed link, the owner's logo first, else the icon its manifest names; the door serves it as a
// real 180x180 PNG behind the single apple-touch-icon of the install page.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appIconSource } from '../../src/lib/apps/icon-source.js';
import { appLogoDir } from '../../src/lib/apps/app-logo.js';
import { writeDefaultIcon } from '../../src/lib/apps/icon.js';
import { pngSize } from '../../src/lib/apps/png.js';
import { MANIFEST_FILE } from '../../src/lib/apps/manifest.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { createAppHostListener, type AppHostListener } from '../../src/server/shares/app-host-listener.js';

const CONFIG_ID = '0123456789abcdef';
const SLUG = 'abcdefghij';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let home: string;
let root: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-iconsrc-')));
  root = join(home, 'app');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, MANIFEST_FILE), JSON.stringify({ slug: 'yuk-izleme', name: 'Yük İzleme', icon: 'icon.png' }));
  writeDefaultIcon(root, 'yuk-izleme', 'Yük İzleme');
});

afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('appIconSource', () => {
  it('is the manifest icon when the owner set no logo', () => {
    expect(appIconSource(home, { configId: CONFIG_ID, root })).toBe(join(root, 'icon.png'));
  });

  it('is the owner logo when there is one; `own` skips it', () => {
    mkdirSync(appLogoDir(home), { recursive: true });
    const logo = join(appLogoDir(home), `${CONFIG_ID}.png`);
    writeFileSync(logo, readFileSync(join(root, 'icon.png')));
    expect(appIconSource(home, { configId: CONFIG_ID, root })).toBe(logo);
    expect(appIconSource(home, { configId: CONFIG_ID, root }, { own: true })).toBe(join(root, 'icon.png'));
  });

  it('is null with no manifest icon and no logo', () => {
    writeFileSync(join(root, MANIFEST_FILE), JSON.stringify({ slug: 'yuk-izleme', name: 'Yük İzleme' }));
    expect(appIconSource(home, { configId: CONFIG_ID, root })).toBeNull();
  });
});

describe.runIf(process.platform === 'darwin' && existsSync('/usr/bin/sips'))('the phone install of an App shows its own icon', () => {
  let listener: AppHostListener;
  let store: AppHostStore;
  const DEFAULT = Buffer.from('DREAMCONTEXT-DEFAULT');

  beforeEach(async () => {
    store = new AppHostStore({ home: () => home, now: () => Date.UTC(2026, 11, 10, 12) });
    listener = createAppHostListener({
      store,
      liveHosts: () => new Set(store.list().map((r) => `${SLUG}-${r.key}.dreamcontext.app`)),
      macSlug: () => SLUG,
      probeNonce: () => 'n',
      stoppedByOwner: () => false,
      appExposed: () => false,
      deviceKept: () => false,
      touchDevice: () => {},
      appName: () => 'Yük İzleme',
      // As the server wires it (src/server/index.ts): the real resolver and the real `sips` resize.
      logoPath: () => appIconSource(home, { configId: CONFIG_ID, root }),
      defaultIcon: () => DEFAULT,
      widgetSummary: (_h, req, res) => { req.resume(); res.writeHead(404); res.end(); },
      widgetImage: (_h, _n, req, res) => { req.resume(); res.writeHead(404); res.end(); },
      widgetInstallPage: (_h, _t, req, res) => { req.resume(); res.writeHead(410); res.end(); },
      serveGuest: async (_h, req, res) => { req.resume(); res.writeHead(200); res.end('APP'); },
      upgradeGuest: (_h, _r, sock) => { sock.destroy(); },
      now: () => Date.UTC(2026, 11, 10, 12),
      log: () => {},
    });
    await listener.start();
  });

  afterEach(async () => { await listener.close(); });

  function get(host: string, path: string, headers: Record<string, string>): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: listener.port, path, agent: false, headers: { host, 'cf-connecting-ip': '203.0.113.7', 'user-agent': IPHONE, ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      r.on('error', reject);
      r.end();
    });
  }

  it('one apple-touch-icon, resolving to the App\'s own 180x180 PNG; the manifest names the App', async () => {
    const key = store.ensureKey('app1');
    const token = store.openShare(key, { access: 'edit', ai: false }).share!.token;
    const host = `${SLUG}-${key}.dreamcontext.app`;
    const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    const visit = await get(host, `/k/${token}`, { ...nav, 'sec-fetch-site': 'cross-site' });
    const ticket = /[?&]i=([A-Za-z0-9_-]{43})/.exec(visit.headers.location ?? '')![1];
    const page = (await get(host, `/__share/install?i=${ticket}`, { ...nav, 'sec-fetch-site': 'none' })).body.toString('utf8');
    const tags = page.match(/<link rel="apple-touch-icon"[^>]*>/g) ?? [];
    expect(tags).toEqual([`<link rel="apple-touch-icon" href="/__share/icon-180.png?i=${ticket}">`]);
    const icon = await get(host, `/__share/icon-180.png?i=${ticket}`, { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image', 'sec-fetch-site': 'same-origin' });
    expect(icon.status).toBe(200);
    expect(icon.headers['content-type']).toBe('image/png');
    expect(icon.body.equals(DEFAULT)).toBe(false);
    expect(pngSize(icon.body)).toEqual({ width: 180, height: 180 });
    const m = JSON.parse((await get(host, `/__share/manifest.webmanifest?i=${ticket}`, { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'manifest', 'sec-fetch-site': 'same-origin' })).body.toString('utf8'));
    expect(m.name).toBe('Yük İzleme');
    const srcs: string[] = m.icons.map((i: { src: string }) => i.src);
    expect(srcs.map((s) => s.replace(/\?h=.*/, ''))).toEqual(['/__share/icon-192.png', '/__share/icon-512.png']);
    // The installed App's own icon URL (home token, no cookie, no ticket) is the App's PNG too.
    const i192 = await get(host, srcs[0], { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image', 'sec-fetch-site': 'same-origin' });
    expect(pngSize(i192.body)).toEqual({ width: 192, height: 192 });
  });
});
