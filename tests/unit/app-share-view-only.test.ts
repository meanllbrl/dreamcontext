// An app live link's two levels (app-link-salt-okur), proven on a real "notes" app with its own
// save button and a relay that makes the backend use its own DC_TOKEN. Kullanabilir (the default
// for a new link, owner 2026-11-26: "bu ok"): the guest uses the app as the owner does, saves and
// brain writes through the app included. Yalnız görüntüleme (when the owner picks it): the gateway
// refuses a guest's every non-GET/HEAD request before any route, and a guest WebSocket carries only
// control frames toward the backend; reads still work, and the owner's own window still writes.
// In both, the agent doors stay shut while AI is off (the gate that predates this branch).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { registerApp, type AppRecord } from '../../src/lib/apps/registry.js';
import { runtimeFor, stopAllRuntimes, type AppRuntime } from '../../src/lib/apps/supervisor.js';
import { closeAllGateways, configureGateways, gatewayFor, GUEST_METHODS, type AppGateway } from '../../src/server/apps/gateway.js';
import { guestFrameFilter } from '../../src/server/apps/guest-ws-filter.js';
import { setAppsHomeForTests } from '../../src/server/routes/apps.js';
import { closeShare, configureSharesForTests, openShare, setShareAccess, type Share } from '../../src/server/shares/registry.js';
import { fakeWorld, openAndWait, sessionCookie, upgradeViaTunnel, viaTunnel, waitFor } from './share-fixture.js';

const FIXTURE = join(__dirname, '..', 'fixtures', 'apps', 'notes-backend');
const PATH = [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin'].join(delimiter);
const cleanup: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); cleanup.push(d); return d; };
let home: string; let project: string; let dash: http.Server; let rec: AppRecord; let rt: AppRuntime; let gw: AppGateway;
const dashSeen: string[] = [];

/** A client (masked) WebSocket frame. */
function frame(opcode: number, payload: Buffer | string, fin = true): Buffer {
  const body = Buffer.from(payload);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const b0 = (fin ? 0x80 : 0) | opcode;
  let head: Buffer;
  if (body.length < 126) head = Buffer.from([b0, 0x80 | body.length]);
  else if (body.length < 65536) { head = Buffer.alloc(4); head[0] = b0; head[1] = 0x80 | 126; head.writeUInt16BE(body.length, 2); }
  else { head = Buffer.alloc(10); head[0] = b0; head[1] = 0x80 | 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(body.length, 6); }
  return Buffer.concat([head, mask, Buffer.from(body.map((x, i) => x ^ mask[i % 4]))]);
}

function runFilter(chunks: Buffer[]): Promise<{ out: Buffer; error: Error | null }> {
  return new Promise((resolve) => {
    const f = guestFrameFilter();
    const got: Buffer[] = [];
    f.on('data', (c: Buffer) => got.push(c));
    f.on('error', (e) => resolve({ out: Buffer.concat(got), error: e }));
    f.on('end', () => resolve({ out: Buffer.concat(got), error: null }));
    for (const c of chunks) f.write(c);
    f.end();
  });
}

const bytewise = (b: Buffer) => [...b].map((x) => Buffer.from([x]));
const collect = (sock: net.Socket, ms: number) => new Promise<Buffer>((resolve) => {
  const got: Buffer[] = [];
  const on = (d: Buffer) => got.push(d);
  sock.on('data', on);
  setTimeout(() => { sock.off('data', on); resolve(Buffer.concat(got)); }, ms);
});

/** The owner's window session (the one-time /__dc/enter code), as the app window gets it. */
async function ownerCookie(): Promise<string> {
  const code = gw.mintEnterCode();
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: gw.port, path: `/__dc/enter?code=${code}`, headers: { host: `127.0.0.1:${gw.port}` }, agent: false }, resolve);
    r.on('error', reject); r.end();
  });
  res.resume();
  return String(([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]).split(';')[0];
}

function ownerReq(method: string, path: string, cookie: string, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: gw.port, method, path, agent: false, headers: { host: `127.0.0.1:${gw.port}`, cookie, origin: gw.origin, 'content-type': 'application/json' } }, (res) => {
      const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(c).toString() }));
    });
    r.on('error', reject); r.end(body);
  });
}

function ownerUpgrade(cookie: string): Promise<{ status: number; sock: net.Socket }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(gw.port, '127.0.0.1');
    sock.once('connect', () => sock.write(`GET /ws HTTP/1.1\r\nhost: 127.0.0.1:${gw.port}\r\ncookie: ${cookie}\r\norigin: ${gw.origin}\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n`));
    let buf = '';
    const on = (d: Buffer) => { buf += d.toString(); const m = /^HTTP\/1\.1 (\d{3})/.exec(buf); if (m && buf.includes('\r\n\r\n')) { sock.off('data', on); resolve({ status: Number(m[1]), sock }); } };
    sock.on('data', on);
    sock.once('error', reject);
  });
}

beforeAll(async () => {
  process.env.DREAMCONTEXT_DESKTOP = '1';
  home = tmp('dc-avo-home-');
  project = join(realpathSync(tmp('dc-avo-proj-')), 'acme');
  mkdirSync(join(project, '_dream_context'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  setAppsHomeForTests(home);
  fakeWorld();
  dash = http.createServer((q, s) => { dashSeen.push(`${q.method} ${q.url}`); q.resume(); s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"ok":true}'); });
  await new Promise<void>((r) => dash.listen(0, '127.0.0.1', () => r()));
  const { buildRouter } = await import('../../src/server/index.js');
  configureGateways({ home, dashboardPort: (dash.address() as { port: number }).port, router: buildRouter() as never, theme: () => 'dark' });
  const root = join(`${project}-apps`, 'notes');
  mkdirSync(dirname(root), { recursive: true });
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug: 'notes', name: 'Notes', backend: { command: 'node server.mjs', health: '/health' } }));
  rec = registerApp(home, { projectRoot: project, vault: 'acme', slug: 'notes', name: 'Notes', root });
  rt = runtimeFor(rec, { home, loginPath: async () => PATH, noWatch: true });
  gw = await gatewayFor(rt);
  await rt.ensureRunning();
}, 60_000);

afterAll(async () => {
  stopAllRuntimes(); await closeAllGateways(); await new Promise<void>((r) => dash.close(() => r()));
  configureSharesForTests(null);
  for (const d of cleanup) rmSync(d, { recursive: true, force: true });
});

describe('the guest WebSocket filter', () => {
  const ping = frame(0x9, 'p');
  const pong = frame(0xa, '');
  const close = frame(0x8, Buffer.from([0x03, 0xe8]));

  it('passes close, ping and pong; drops text, binary and continuations whole, even split byte by byte', async () => {
    const stream = Buffer.concat([
      frame(0x1, 'save this'), ping, frame(0x2, Buffer.alloc(300, 7)), frame(0x1, 'part one', false), pong, frame(0x0, 'part two', true),
      frame(0x2, Buffer.alloc(70_000, 1)), close,
    ]);
    const want = Buffer.concat([ping, pong, close]);
    expect((await runFilter([stream])).out.equals(want)).toBe(true);
    expect((await runFilter(bytewise(stream))).out.equals(want)).toBe(true);
  });

  it('errors on a malformed control frame (over 125 bytes, fragmented, reserved opcode) and on a length past 2^53', async () => {
    const big = frame(0x9, Buffer.alloc(126));
    expect((await runFilter([big])).error?.message).toBe('guest_ws_protocol');
    expect((await runFilter([frame(0x9, 'x', false)])).error?.message).toBe('guest_ws_protocol');
    expect((await runFilter([frame(0xb, 'x')])).error?.message).toBe('guest_ws_protocol');
    const huge = Buffer.from([0x82, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);
    expect((await runFilter([huge])).error?.message).toBe('guest_ws_protocol');
  });
});

describe('an app live link at Yalnız görüntüleme (proven on an app with its own save button)', () => {
  let share: Share;
  let cookie: string;
  const notesFile = () => join(rt.dataDir(), 'notes.json');

  it('the guest cannot save, cannot make the backend write the brain, through any method or path', async () => {
    share = await openAndWait(() => openShare({ kind: 'app', vault: 'acme', slug: 'notes', access: 'view' }).share);
    expect(share.access).toBe('view');
    cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`));
    const seen = dashSeen.length;
    const json = { cookie, origin: share.origin!, 'content-type': 'application/json' };
    const save = await viaTunnel(share, 'POST', '/save', json, '{"text":"written by a guest"}');
    expect(save.status).toBe(403);
    expect(JSON.parse(save.body)).toMatchObject({ error: 'view_only' });
    expect(existsSync(notesFile())).toBe(false);
    const task = await viaTunnel(share, 'POST', '/relay', json, '{"path":"/__dc/api/tasks","body":{"name":"Guest task"}}');
    expect(JSON.parse(task.body).error).toBe('view_only');
    for (const m of ['PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND']) {
      const r = await viaTunnel(share, m, '/save', json, '{}');
      expect(r.status, m).toBe(403);
      expect(JSON.parse(r.body).error, m).toBe('view_only');
    }
    for (const p of ['/__dc/data/write', '/__dc/config', '/__dc/api/tasks']) {
      expect(JSON.parse((await viaTunnel(share, 'POST', p, json, '{}')).body).error, p).toBe('view_only');
    }
    // A form post from a page reads a plain page, never JSON.
    const page = await viaTunnel(share, 'POST', '/save', { ...json, accept: 'text/html', 'accept-language': 'tr-TR' }, '{}');
    expect(page.status).toBe(403);
    expect(page.body).toContain('Yalnız görüntüleme');
    expect(dashSeen.length).toBe(seen);
    expect([...GUEST_METHODS].sort()).toEqual(['GET', 'HEAD']);
  }, 30_000);

  it('the owner\'s own window still saves while the link is open, and the guest reads it', async () => {
    const owner = await ownerCookie();
    const r = await ownerReq('POST', '/save', owner, '{"text":"written by the owner"}');
    expect(r.status).toBe(200);
    expect(JSON.parse(readFileSync(notesFile(), 'utf-8'))).toEqual({ text: 'written by the owner' });

    const pageGet = await viaTunnel(share, 'GET', '/', { cookie, accept: 'text/html', 'accept-language': 'tr-TR' });
    expect(pageGet.status).toBe(200);
    expect(pageGet.body).toContain('notes app');
    expect((await viaTunnel(share, 'HEAD', '/', { cookie })).status).toBe(200);
    const notes = await viaTunnel(share, 'GET', '/notes', { cookie });
    expect(notes.status).toBe(200);
    expect(JSON.parse(JSON.parse(notes.body).text)).toEqual({ text: 'written by the owner' });
    // The backend can tell a guest (unforgeable: the gateway sets it, a guest's own x-dc-* is dropped).
    expect(JSON.parse((await viaTunnel(share, 'GET', '/whoami', { cookie, 'x-dc-guest': '0' })).body).guest).toBe('1');
  }, 30_000);

  it('a guest WebSocket receives, sends only control frames; the owner\'s WebSocket is untouched', async () => {
    const { status, sock } = await upgradeViaTunnel(share, '/ws', { cookie });
    expect(status).toBe(101);
    const ping = frame(0x9, 'hi');
    const got = collect(sock, 400);
    sock.write(Buffer.concat([frame(0x1, '{"save":"guest"}'), ping, frame(0x2, Buffer.alloc(200, 9))]));
    // The notes backend echoes every byte it receives: only the ping came through.
    expect((await got).equals(ping)).toBe(true);
    sock.destroy();

    const other = await upgradeViaTunnel(share, '/ws', { cookie, upgrade: 'h2c' });
    expect(other.status).toBe(400);
    other.sock.destroy();

    const owner = await ownerUpgrade(await ownerCookie());
    expect(owner.status).toBe(101);
    const text = frame(0x1, 'owner text');
    const back = collect(owner.sock, 300);
    owner.sock.write(text);
    expect((await back).equals(text)).toBe(true);
    owner.sock.destroy();

    // Agent doors through the backend stay shut at Yalnız görüntüleme, even driven by a GET.
    const ask = JSON.parse((await viaTunnel(share, 'GET', '/relay?path=/__dc/ask', { cookie })).body);
    expect(ask.status).toBe(409);
    expect(JSON.parse(ask.body).error).toBe('shared_live');
    await closeShare(share.id, 'removed');
  }, 30_000);
});

describe('an app live link at Kullanabilir (the default): the guest uses the app, saves included', () => {
  let share: Share;
  let cookie: string;
  const notesFile = () => join(rt.dataDir(), 'notes.json');

  it('a new link opens at Kullanabilir; the guest saves, and reads it back', async () => {
    share = await openAndWait(() => openShare({ kind: 'app', vault: 'acme', slug: 'notes' }).share);
    expect(share.access).toBe('edit');
    cookie = sessionCookie(await viaTunnel(share, 'GET', `/k/${share.token}`));
    const json = { cookie, origin: share.origin!, 'content-type': 'application/json' };
    const save = await viaTunnel(share, 'POST', '/save', json, '{"text":"written by a guest"}');
    expect(save.status).toBe(200);
    expect(JSON.parse(readFileSync(notesFile(), 'utf-8'))).toEqual({ text: 'written by a guest' });
    const notes = await viaTunnel(share, 'GET', '/notes', { cookie });
    expect(JSON.parse(JSON.parse(notes.body).text)).toEqual({ text: 'written by a guest' });
  }, 30_000);

  it('the agent doors through the backend stay shut while AI is off', async () => {
    const json = { cookie, origin: share.origin!, 'content-type': 'application/json' };
    for (const path of ['/__dc/ask', '/__dc/team/say']) {
      const r = JSON.parse((await viaTunnel(share, 'POST', '/relay', json, JSON.stringify({ path, body: {} }))).body);
      expect(r.status, path).toBe(409);
      expect(JSON.parse(r.body).error, path).toBe('shared_live');
    }
  }, 30_000);

  it('a guest WebSocket is two-way; a level change either way cuts guest sockets at once', async () => {
    const { status, sock } = await upgradeViaTunnel(share, '/ws', { cookie });
    expect(status).toBe(101);
    const text = frame(0x1, '{"save":"guest"}');
    const back = collect(sock, 300);
    sock.write(text);
    expect((await back).equals(text)).toBe(true);
    let closed = false;
    sock.once('close', () => { closed = true; });
    setShareAccess(share.id, 'view');
    await waitFor(() => closed, 1000, 'guest socket cut');
    const save = await viaTunnel(share, 'POST', '/save', { cookie, origin: share.origin!, 'content-type': 'application/json' }, '{"text":"after"}');
    expect(JSON.parse(save.body).error).toBe('view_only');
    expect(JSON.parse(readFileSync(notesFile(), 'utf-8'))).toEqual({ text: 'written by a guest' });

    // Raised back to Kullanabilir: the filtered socket is cut too, so the page reconnects two-way.
    const viewer = await upgradeViaTunnel(share, '/ws', { cookie });
    expect(viewer.status).toBe(101);
    let viewerClosed = false;
    viewer.sock.once('close', () => { viewerClosed = true; });
    setShareAccess(share.id, 'edit');
    await waitFor(() => viewerClosed, 1000, 'filtered socket cut on raise');
    await closeShare(share.id, 'removed');
  }, 30_000);
});
