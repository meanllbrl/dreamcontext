// A 390 px WebKit run of an App's phone install through its fixed host (owner 2026-12-10: the
// home-screen icon is the App's own, and the icon opens the App with no link, every time).
// Opt-in only (it drives a browser and writes screenshots):
//   DC_WEBKIT_VERIFY=<out dir> npx vitest run tests/unit/pwa-home-launch.webkit.test.ts
// Safari opens the share link and lands on the install page; then a context with fresh storage
// (what an iOS home-screen web app gets) opens the manifest's start_url three days later.

import { describe, it, expect } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webkit, type BrowserContext } from 'playwright';
import { appIconSource } from '../../src/lib/apps/icon-source.js';
import { writeDefaultIcon } from '../../src/lib/apps/icon.js';
import { MANIFEST_FILE } from '../../src/lib/apps/manifest.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { createAppHostListener } from '../../src/server/shares/app-host-listener.js';

const OUT = process.env.DC_WEBKIT_VERIFY;
const SLUG = 'abcdefghij';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DAY = 24 * 60 * 60_000;

describe.runIf(!!OUT)('WebKit 390: an installed App opens with its own icon and no link', () => {
  it('runs', async () => {
    mkdirSync(OUT!, { recursive: true });
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-pwa-home-')));
    const root = join(home, 'app');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, MANIFEST_FILE), JSON.stringify({ slug: 'yuk-izleme', name: 'Yük İzleme', icon: 'icon.png' }));
    writeDefaultIcon(root, 'yuk-izleme', 'Yük İzleme');
    let now = Date.UTC(2026, 11, 10, 12);
    const store = new AppHostStore({ home: () => home, now: () => now });
    const listener = createAppHostListener({
      store,
      liveHosts: () => new Set(store.list().map((r) => `${SLUG}-${r.key}.dreamcontext.app`)),
      macSlug: () => SLUG, probeNonce: () => 'n', stoppedByOwner: () => false, appExposed: () => true,
      deviceKept: () => true, touchDevice: () => {},
      appName: () => 'Yük İzleme',
      logoPath: () => appIconSource(home, { configId: '0123456789abcdef', root }),
      defaultIcon: () => null,
      widgetSummary: (_h, req, res) => { req.resume(); res.writeHead(404); res.end(); },
      widgetImage: (_h, _n, req, res) => { req.resume(); res.writeHead(404); res.end(); },
      widgetInstallPage: (_h, _t, req, res) => { req.resume(); res.writeHead(410); res.end(); },
      serveGuest: async (_h, req, res) => {
        req.resume();
        const html = '<!doctype html><meta name="viewport" content="width=device-width"><body style="font:17px -apple-system;padding:40px 24px">'
          + '<h1>Yük İzleme</h1><p>App açıldı: link sorulmadı.</p></body>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      },
      upgradeGuest: (_h, _r, sock) => { sock.destroy(); },
      now: () => now, log: () => {},
    });
    await listener.start();
    const key = store.ensureKey('app1');
    const token = store.openShare(key, { access: 'edit', ai: false }).share!.token;
    const host = `${SLUG}-${key}.dreamcontext.app`;
    // The browser names it under .test: .app is HSTS-preloaded, so no test certificate is accepted there.
    const pub = host.replace(/\.app$/, '.test');

    // The Cloudflare edge in front of the listener: real TLS for the App's host (a self-signed
    // certificate, reached through a CONNECT proxy), the client address header added.
    const certDir = mkdtempSync(join(tmpdir(), 'dc-pwa-cert-'));
    execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem'), '-subj', `/CN=${pub}`, '-addext', `subjectAltName=DNS:${pub}`, '-days', '1'], { stdio: 'ignore' });
    const edge = https.createServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => {
      const up = http.request({ host: '127.0.0.1', port: listener.port, method: req.method, path: req.url, headers: { ...req.headers, host, ...(req.headers.origin ? { origin: `https://${host}` } : {}), 'cf-connecting-ip': '203.0.113.7' }, agent: false }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on('error', () => { res.writeHead(502); res.end(); });
      req.pipe(up);
    });
    await new Promise<void>((r) => edge.listen(0, '127.0.0.1', () => r()));
    const edgePort = (edge.address() as net.AddressInfo).port;
    const proxy = http.createServer((_q, s) => { s.writeHead(403); s.end(); });
    proxy.on('connect', (req: http.IncomingMessage, sock: net.Socket, head: Buffer) => {
      if (!String(req.url).startsWith(`${pub}:`)) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      const up = net.connect(edgePort, '127.0.0.1', () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        up.write(head);
        up.pipe(sock);
        sock.pipe(up);
      });
      up.on('error', () => sock.destroy());
      sock.on('error', () => up.destroy());
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
    const proxyPort = (proxy.address() as net.AddressInfo).port;
    /** What the phone's own fetch of a manifest or an icon gets (no cookie: iOS fetches them apart from the page). */
    const edgeGet = (path: string, dest: 'manifest' | 'image'): Promise<{ status: number; body: Buffer }> => new Promise((resolve, reject) => {
      const headers = { host, 'cf-connecting-ip': '203.0.113.7', 'user-agent': IPHONE, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': dest === 'image' ? 'no-cors' : 'cors', 'sec-fetch-dest': dest };
      const x = http.request({ host: '127.0.0.1', port: listener.port, path, headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      });
      x.on('error', reject);
      x.end();
    });
    const ctxOf = async (): Promise<BrowserContext> => browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, userAgent: IPHONE, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true,
    });

    const browser = await webkit.launch({ proxy: { server: `http://127.0.0.1:${proxyPort}` } });
    const log: string[] = [];
    try {
      // 1. Safari: the share link, then the install page (its head and its icon).
      const safari = await ctxOf();
      const p = await safari.newPage();
      await p.goto(`https://${pub}/k/${token}`);
      await p.waitForURL(/\/__share\/install/);
      const head = await p.evaluate(() => [...document.head.querySelectorAll('link[rel],meta[name^="apple"]')].map((e) => e.outerHTML));
      log.push(`install page: ${p.url().replace(/i=[^&]+/, 'i=<ticket>')}`, ...head);
      await p.screenshot({ path: join(OUT!, 'result-1.png') });
      const manifestHref = await p.evaluate(() => (document.querySelector('link[rel=manifest]') as HTMLLinkElement).href);
      const manifest = JSON.parse((await edgeGet(new URL(manifestHref).pathname + new URL(manifestHref).search, 'manifest')).body.toString('utf8'));
      log.push(`manifest: name=${manifest.name} start_url=${String(manifest.start_url).replace(/h=.*/, 'h=<home token>')}`);
      expect(head.filter((h) => h.includes('apple-touch-icon'))).toHaveLength(1);

      // 2. The icon the home screen takes, at 180, and the manifest's own icon URL.
      const icon = await safari.newPage();
      const iconHref = await p.evaluate(() => (document.querySelector('link[rel=apple-touch-icon]') as HTMLLinkElement).href);
      // The bytes the phone fetches for that URL (as iOS does: no page script, the ticket in the URL).
      const png = (await edgeGet(new URL(iconHref).pathname + new URL(iconHref).search, 'image')).body;
      await icon.setContent(`<body style="margin:0;background:#e9e9ee;display:grid;place-items:center;height:100vh;font:15px -apple-system">`
        + `<div style="text-align:center"><img id="i" src="data:image/png;base64,${png.toString('base64')}" style="width:180px;height:180px;border-radius:40px;display:block;margin:0 auto 14px">`
        + `<b>${manifest.name}</b><br><small id="d"></small></div></body>`);
      const dims = await icon.evaluate(async () => {
        const img = document.getElementById('i') as HTMLImageElement; await img.decode(); return `${img.naturalWidth}x${img.naturalHeight}`;
      });
      await icon.evaluate((d) => { document.getElementById('d')!.textContent = `apple-touch-icon ${d} PNG`; }, dims);
      await icon.screenshot({ path: join(OUT!, 'result-2.png') });
      log.push(`apple-touch-icon resolves to a ${dims} PNG of the App`);
      expect(dims).toBe('180x180');

      // 3. Three days later, the home-screen launch: fresh storage, the manifest's start_url.
      now += 3 * DAY;
      const homeScreen = await ctxOf();
      const hp = await homeScreen.newPage();
      await hp.goto(`https://${pub}${manifest.start_url}`);
      await hp.waitForURL(`https://${pub}/`);
      await hp.waitForSelector('text=App açıldı');
      await hp.screenshot({ path: join(OUT!, 'result-3.png') });
      log.push(`home-screen launch (fresh storage, +3 days): landed on ${hp.url()} with the App, no link asked`);
      // 4. A second launch in the same jar: straight in.
      await hp.goto(`https://${pub}${manifest.start_url}`);
      await hp.waitForURL(`https://${pub}/`);
      log.push('second launch: straight in');

      // 5. The fallback page, now Turkish only (a device that never opened the App).
      const stranger = await ctxOf();
      const sp = await stranger.newPage();
      await sp.goto(`https://${pub}/`);
      await sp.screenshot({ path: join(OUT!, 'result-4.png') });
      const text = await sp.evaluate(() => document.body.innerText);
      log.push(`never-opened device sees: ${text.replace(/\s+/g, ' ').trim()}`);
      expect(text).not.toMatch(/Paste the link|has not been opened/);
    } finally {
      writeFileSync(join(OUT!, 'result-log.txt'), log.join('\n') + '\n');
      await browser.close();
      await listener.close();
      edge.close(); proxy.close();
      rmSync(certDir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 120_000);
});
