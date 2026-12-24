// An App's own page on its fixed host links the door's web manifest (a user on Android, 2026-12-24:
// Chrome's menu said "This app cannot be installed"; only the install page carried a manifest). Chrome
// reads the FIRST `<link rel="manifest">` of the head, so ours goes in before anything the App wrote.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { registerApp } from '../../src/lib/apps/registry.js';
import { runtimeFor, stopAllRuntimes } from '../../src/lib/apps/supervisor.js';
import { closeAllGateways, configureGateways, gatewayFor, type AppGateway, type GuestContext } from '../../src/server/apps/gateway.js';
import { manifestInjector, manifestLink } from '../../src/server/apps/page-manifest.js';
import { markShareSocket } from '../../src/server/phone-origin.js';
import { MANIFEST_PATH } from '../../src/server/shares/app-door.js';

const LINK = manifestLink(MANIFEST_PATH);

async function through(...chunks: Array<string | Buffer>): Promise<Buffer> {
  const t = manifestInjector(MANIFEST_PATH);
  const out: Buffer[] = [];
  t.on('data', (c: Buffer) => out.push(c));
  const done = new Promise((r) => t.on('end', r));
  for (const c of chunks) t.write(Buffer.from(c as string));
  t.end();
  await done;
  return Buffer.concat(out);
}
const text = async (...c: string[]) => (await through(...c)).toString('utf8');

describe('manifestInjector', () => {
  it('sends the cookies with the manifest and goes in first in the head, before a manifest of the App', async () => {
    expect(LINK).toBe('<link rel="manifest" crossorigin="use-credentials" href="/__share/manifest.webmanifest">');
    expect(await text('<!doctype html><html lang="tr"><head><link rel="manifest" href="/own.json"></head><body>Yük</body></html>'))
      .toBe(`<!doctype html><html lang="tr"><head>${LINK}<link rel="manifest" href="/own.json"></head><body>Yük</body></html>`);
  });

  it('finds the head behind a BOM, comments, attributes holding ">", and across chunks', async () => {
    const before = '\uFEFF<!-- a <head> in a comment -->\n<!DOCTYPE html>\n<html data-x="a>b">\n<head data-y=\'>\'>';
    expect(await text(before + '<title>x</title>')).toBe(`${before}${LINK}<title>x</title>`);
    expect(await text('<!doctype html><html><he', 'ad><title>ç', '</title>')).toBe(`<!doctype html><html><head>${LINK}<title>ç</title>`);
  });

  it('a page with no head tag gets it before its first element, never inside <header>', async () => {
    expect(await text('<!doctype html><title>x</title><h1>y</h1>')).toBe(`<!doctype html>${LINK}<title>x</title><h1>y</h1>`);
    expect(await text('<html><header>x</header></html>')).toBe(`<html>${LINK}<header>x</header></html>`);
    const long = `<!doctype html><p>${'x'.repeat(40_000)}</p>`;
    expect(await text(long.slice(0, 20_000), long.slice(20_000))).toBe(long.replace('<p>', `${LINK}<p>`));
  });

  it('a page with no head tag, sent bit by bit, is not held back', () => {
    const t = manifestInjector(MANIFEST_PATH);
    t.write(Buffer.from('<!doctype html><htm'));
    expect(t.read()).toBeNull();
    t.write(Buffer.from('l><title>x</title>step 1'));
    expect(String(t.read())).toBe(`<!doctype html><html>${LINK}<title>x</title>step 1`);
  });

  it('leaves an empty body and a UTF-16 page alone', async () => {
    expect((await through()).length).toBe(0);
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<html><head></head></html>', 'utf16le')]);
    expect((await through(u16)).equals(u16)).toBe(true);
  });
});

describe('an App page over the gateway', () => {
  const PAGE = `<!doctype html><html><head><title>UA</title></head><body>${'satır '.repeat(400)}</body></html>`;
  const WITH = PAGE.replace('<head>', `<head>${LINK}`);
  const NAV = { accept: 'text/html,*/*', 'sec-fetch-mode': 'navigate' };
  let home: string;
  let gws: { files: AppGateway; backend: AppGateway };
  let front: http.Server;
  const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

  /** One guest request: `on` picks the App, `fixed: false` a quick link instead of the App's fixed host. */
  const get = (on: 'files' | 'backend', path: string, headers: Record<string, string>, o: { fixed?: boolean; method?: string } = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const r = http.request({
        host: '127.0.0.1', port: (front.address() as { port: number }).port, path, method: o.method ?? 'GET',
        headers: { ...headers, 'x-t-app': on, 'x-t-fixed': o.fixed === false ? '0' : '1' }, agent: false,
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      r.on('error', reject);
      r.end();
    });

  it('a phone holding the old copy with its validator gets the new page on a normal open, not a 304', async () => {
    for (const old of [{ 'if-none-match': '"v1"' }, { 'if-modified-since': 'Mon, 01 Jan 2024 00:00:00 GMT' }]) {
      const page = await get('backend', '/tagged', { ...NAV, ...old });
      expect(page.status).toBe(200);
      expect(page.body.toString('utf8')).toBe(WITH);
      expect(page.headers.etag).toBeUndefined();
      expect(page.headers['last-modified']).toBeUndefined();
    }
    // What is not changed keeps its own validator and its 304: a file, and a quick link's page.
    for (const [path, o] of [['/data.json', {}], ['/tagged', { fixed: false }]] as const) {
      expect((await get('backend', path, { ...NAV, 'if-none-match': '"v1"' }, o)).status).toBe(304);
      expect((await get('backend', path, NAV, o)).headers.etag).toBe('"v1"');
    }
  });

  beforeAll(async () => {
    process.env.DREAMCONTEXT_DESKTOP = '1';
    home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-apm-')));
    const project = join(home, 'acme');
    mkdirSync(join(project, '_dream_context'), { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    configureGateways({ home, dashboardPort: 1, router: null, theme: () => 'dark' });
    const make = async (slug: string, backend: string | null) => {
      const root = join(`${project}-apps`, slug);
      mkdirSync(join(root, 'public'), { recursive: true });
      writeFileSync(join(root, 'public', 'index.html'), PAGE);
      writeFileSync(join(root, 'public', 'app.js'), 'var html="<head>";');
      if (backend) writeFileSync(join(root, 'server.mjs'), backend);
      writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug, name: slug, ...(backend ? { backend: { command: 'node server.mjs', health: '/health' } } : {}) }));
      const rt = runtimeFor(registerApp(home, { projectRoot: project, vault: 'acme', slug, name: slug, root }), {
        home, noWatch: true, loginPath: async () => [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
      });
      const gw = await gatewayFor(rt);
      await rt.ensureRunning();
      return gw;
    };
    gws = {
      files: await make('files', null),
      // Encodes its page itself when it may; `/packed` does so whatever it is asked.
      backend: await make('server', `import http from 'node:http'; import { gzipSync } from 'node:zlib';
const PAGE = ${JSON.stringify(PAGE)};
http.createServer((q, s) => {
  if (q.url === '/health') { if (q.headers['x-dc-gateway-secret'] !== process.env.DC_GATEWAY_SECRET) s.statusCode = 401; s.end('ok'); return; }
  if (q.url === '/tagged' || q.url === '/data.json') {
    const own = { etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT' };
    if (q.headers['if-none-match'] === own.etag || q.headers['if-modified-since'] === own['last-modified']) { s.writeHead(304, own); s.end(); return; }
    s.writeHead(200, { ...own, 'content-type': q.url === '/tagged' ? 'text/html' : 'application/json' }); s.end(q.url === '/tagged' ? PAGE : '{}'); return;
  }
  const zip = q.url === '/packed' || /gzip/.test(q.headers['accept-encoding'] ?? '');
  const b = zip ? gzipSync(PAGE) : Buffer.from(PAGE);
  s.writeHead(q.url === '/missing' ? 404 : 200, { 'content-type': 'text/html; charset=utf-8', 'content-length': b.length, ...(zip ? { 'content-encoding': 'gzip' } : {}) });
  s.end(b);
}).listen(Number(process.env.PORT), process.env.HOST);`),
    };
    front = http.createServer((req, res) => {
      const ctx: GuestContext = {
        id: 'k:c', chain: 'c', origin: 'https://a-b.dreamcontext.app', cookiePrefix: '__Host-x', access: 'edit', upstream: new Set(), live: () => true,
        ...(req.headers['x-t-fixed'] === '1' ? { manifestHref: MANIFEST_PATH } : {}),
      };
      void gws[req.headers['x-t-app'] as 'files' | 'backend'].serveGuest(req, res, ctx);
    });
    front.on('connection', (s) => markShareSocket(s));
    await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
  }, 60_000);

  afterAll(async () => {
    stopAllRuntimes();
    await closeAllGateways();
    if (front) await new Promise<void>((r) => front.close(() => r()));
    if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
    rmSync(home, { recursive: true, force: true });
  });

  for (const on of ['files', 'backend'] as const) {
    it(`${on}: the page links the manifest, plain and gzipped, with no stale length`, async () => {
      const plain = await get(on, '/', NAV);
      expect(plain.body.toString('utf8')).toBe(WITH);
      expect(plain.headers['content-length']).toBeUndefined();
      const zipped = await get(on, '/', { ...NAV, 'accept-encoding': 'gzip, br' });
      expect(zipped.headers['content-encoding']).toBe('gzip');
      expect(gunzipSync(zipped.body).toString('utf8')).toBe(WITH);
    });

    it(`${on}: a quick link's page and a script's fetch stay as they were`, async () => {
      expect((await get(on, '/', NAV, { fixed: false })).body.toString('utf8')).toBe(PAGE);
      expect((await get(on, '/', { accept: 'text/html', 'sec-fetch-mode': 'cors' })).body.toString('utf8')).toBe(PAGE);
    });
  }

  it('a file that is not a page, an error answer, a HEAD and a page the backend packed itself stay as they were', async () => {
    expect((await get('files', '/app.js', NAV)).body.toString('utf8')).toBe('var html="<head>";');
    expect((await get('backend', '/missing', NAV)).body.toString('utf8')).toBe(PAGE);
    expect((await get('backend', '/', NAV, { method: 'HEAD' })).headers['content-length']).toBe(String(Buffer.byteLength(PAGE)));
    expect((await get('backend', '/packed', NAV)).body.equals(gzipSync(PAGE))).toBe(true);
  });
});
