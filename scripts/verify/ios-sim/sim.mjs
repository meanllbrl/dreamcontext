/**
 * iOS Simulator harness pieces (telefon-premium-cita R4): the booted iPhone, its Safari, idb
 * touches, screen recordings, and a measuring proxy that puts a tiny eval bridge into every page
 * it serves, so a script on the Mac can read the REAL iOS WebKit page (never desktop Chromium).
 *
 * The proxy sits between a Cloudflare quick tunnel of its own and the Mac-mode phone listener, so
 * the Simulator loads every byte over the same path the owner's phone does
 * (Simulator -> Cloudflare edge -> cloudflared on this Mac -> proxy -> phone listener). It only
 * adds: the bridge <script> at the top of each HTML page (the page's CSP header is dropped for
 * that), and Host/Origin rewritten to the listener's own tunnel host so its checks still hold.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The Simulator to drive: $SIM_UDID, else the booted device named $SIM_NAME (default "iPhone 17"). */
export function pickDevice() {
  if (process.env.SIM_UDID) return process.env.SIM_UDID;
  const want = process.env.SIM_NAME || 'iPhone 17';
  const j = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { encoding: 'utf-8' }));
  const all = Object.values(j.devices).flat().filter((d) => d.state === 'Booted');
  const hit = all.find((d) => d.name === want) ?? null;
  if (!hit) throw new Error(`no booted Simulator named "${want}" (booted: ${all.map((d) => d.name).join(', ') || 'none'}); boot one or set SIM_UDID`);
  return hit.udid;
}

export function simctl(...args) {
  return spawnSync('xcrun', ['simctl', ...args], { encoding: 'utf-8' });
}

/** idb ui <args> on the device (points, as the screen is laid out). */
/** idb's per-device companion (its socket under /tmp/idb): started detached when it is missing
 *  (another session's `idb kill` takes every companion down). */
export function ensureCompanion(udid) {
  const sock = `/tmp/idb/${udid}_companion.sock`;
  if (existsSync(sock)) return;
  const bin = spawnSync('which', ['idb_companion'], { encoding: 'utf-8' }).stdout.trim() || '/opt/homebrew/bin/idb_companion';
  const c = spawn(bin, ['--udid', udid, '--grpc-domain-sock', sock, '--only', 'simulator'], { detached: true, stdio: 'ignore' });
  c.unref();
  for (let i = 0; i < 40 && !existsSync(sock); i++) spawnSync('sleep', ['0.25']);
}

export function idb(udid, ...args) {
  // Other sessions drive other Simulators with idb too; a companion that went away comes back on
  // the next call, so a lost-companion error is retried (twice, 2 s apart) before it counts.
  for (let i = 0; ; i++) {
    const r = spawnSync('idb', ['ui', ...args.map(String), '--udid', udid], { encoding: 'utf-8' });
    if (r.status === 0) return;
    const err = r.stderr || r.stdout;
    if (i >= 2 || !/companion/i.test(err)) throw new Error(`idb ui ${args.join(' ')}: ${err}`);
    spawnSync('sleep', ['2']);
    ensureCompanion(udid);
  }
}

export const tap = (udid, x, y) => idb(udid, 'tap', Math.round(x), Math.round(y));
export const press = (udid, x, y, secs = 0.7) => idb(udid, 'tap', '--duration', secs, Math.round(x), Math.round(y));
export const swipe = (udid, x1, y1, x2, y2, secs = 0.25) => idb(udid, 'swipe', '--duration', secs, Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2));
export const typeText = (udid, text) => idb(udid, 'text', text);

export function openUrl(udid, url) {
  const r = simctl('openurl', udid, url);
  if (r.status !== 0) throw new Error(`openurl: ${r.stderr}`);
}

export function quitSafari(udid) { simctl('terminate', udid, 'com.apple.mobilesafari'); }

/** Start a screen recording; `stop()` ends it and resolves once the file is written. */
export async function record(udid, file) {
  const child = spawn('xcrun', ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', file], { stdio: 'ignore' });
  await sleep(1500); // recordVideo writes a frame only on change; give it its first frame
  return {
    file,
    stop: () => new Promise((r) => { child.once('exit', () => r(file)); child.kill('SIGINT'); setTimeout(() => r(file), 5000); }),
  };
}

export function screenshot(udid, file) { simctl('io', udid, 'screenshot', file); return file; }

// ---------------------------------------------------------------------------------------------
// The page-side bridge. Runs first in <head>: records load marks with no round trip (the cold
// open must not wait for the Mac to ask), then polls /__sim/cmd and runs what the Mac sends.

const BRIDGE = String.raw`(function(){
  if (window.__simBridge) return; window.__simBridge = 1;
  var T0 = performance.timeOrigin || Date.now();
  var marks = window.__simMarks = { t0: T0, url: location.href, shell: null, list: null, emptyList: [], emptyChat: [], rows: 0 };
  var now = function(){ return Math.round(performance.now()); };
  var vis = function(el){ if (!el) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
  var EMPTY_LIST = /No chats yet|Henüz sohbet yok/i, EMPTY_CHAT = /Say something to start|Bir şey söyle/i;
  var scan = function(){
    var t = now();
    if (marks.shell === null && document.querySelector('[data-testid="pg-home"]')) marks.shell = t;
    var rows = document.querySelectorAll('[data-testid="pg-list"] .pg-chat-row').length;
    if (rows && marks.list === null) marks.list = t;
    marks.rows = rows;
    var body = document.body ? document.body.innerText || '' : '';
    if (EMPTY_LIST.test(body) && marks.emptyList.length < 50) marks.emptyList.push(t);
    if (EMPTY_CHAT.test(body) && marks.emptyChat.length < 50) marks.emptyChat.push(t);
  };
  var start = function(){ new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); scan(); };
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
  addEventListener('error', function(e){ (marks.errors = marks.errors || []).push(String(e.message).slice(0, 200)); });
  // Long tasks (C6, INFO): [start, duration] where the engine reports them (WebKit may not).
  try { new PerformanceObserver(function(l){ l.getEntries().forEach(function(e){ (marks.longTasks = marks.longTasks || []).push([Math.round(e.startTime), Math.round(e.duration)]); }); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  async function tick(){
    try {
      var r = await fetch('/__sim/cmd', { cache: 'no-store' }); var cmds = await r.json();
      // Each command runs on its own (a long trace never holds up a quick read sent after it).
      cmds.forEach(function(c){
        (async function(){ var out;
          try { var v = await (0, eval)('(async()=>{' + c.code + '})()'); out = JSON.stringify(v === undefined ? null : v); } catch (e) { out = JSON.stringify({ __throw: String(e && e.stack || e).slice(0, 600) }); }
          try { await fetch('/__sim/res?id=' + c.id, { method: 'POST', body: String(out) }); } catch (e) {}
        })();
      });
    } catch (e) {}
    setTimeout(tick, 120);
  }
  tick();
})();`;

function decode(buf, enc) {
  if (enc === 'br') return zlib.brotliDecompressSync(buf);
  if (enc === 'gzip') return zlib.gunzipSync(buf);
  if (enc === 'deflate') return zlib.inflateSync(buf);
  return buf;
}

/**
 * The measuring proxy. `upstream` = the phone listener's port on 127.0.0.1; `upstreamHost` =
 * the Host the listener expects (its own tunnel's hostname), or null to pass Host through.
 * `bareEdge` (SIM_BARE_EDGE=1): a way in that drops ETag and If-None-Match, as the owner's fixed
 * address appears to (29 Dec). Returns { port, eval(code, ms), close() }.
 */
export function startBridgeProxy({ upstream, upstreamHost = null, bareEdge = process.env.SIM_BARE_EDGE === '1' }) {
  let queue = []; let seq = 0; let down = false;
  const hits = [];
  const waiters = new Map();
  const fixHeaders = (h) => {
    const out = { ...h };
    if (upstreamHost) {
      out.host = upstreamHost;
      if (out.origin) out.origin = `https://${upstreamHost}`;
      if (out.referer) out.referer = out.referer.replace(/^https?:\/\/[^/]+/, `https://${upstreamHost}`);
    }
    return out;
  };
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__sim/cmd') {
      const out = queue; queue = [];
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(out));
      return;
    }
    if (url.pathname === '/__sim/res') {
      let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
        const w = waiters.get(Number(url.searchParams.get('id')));
        if (w) { waiters.delete(Number(url.searchParams.get('id'))); w(b); }
        res.end('ok');
      });
      return;
    }
    // `setDown(true)`: the Mac is unreachable, as the tunnel's edge answers then (530, none of
    // our headers). The bridge's own paths above keep working.
    if (down) {
      hits.push({ at: Date.now(), path: String(req.url).split('?')[0], status: 530, bytes: 0, down: true });
      res.writeHead(530, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('origin unreachable');
      return;
    }
    const headers = fixHeaders(req.headers);
    if (bareEdge) delete headers['if-none-match'];
    const wantsHtml = /text\/html/.test(String(req.headers.accept || ''));
    const up = http.request({ host: '127.0.0.1', port: upstream, method: req.method, path: req.url, headers }, (ur) => {
      if (bareEdge) delete ur.headers.etag;
      const type = String(ur.headers['content-type'] || '');
      // What really reached the Mac (a cache hit on the phone never shows up here).
      let bytes = 0; ur.on('data', (c) => { bytes += c.length; });
      ur.on('end', () => { hits.push({ at: Date.now(), path: String(req.url).split('?')[0], status: ur.statusCode, bytes }); if (hits.length > 5000) hits.shift(); });
      if (!(wantsHtml && /text\/html/.test(type))) { res.writeHead(ur.statusCode ?? 502, ur.headers); ur.pipe(res); return; }
      const chunks = []; ur.on('data', (c) => chunks.push(c)); ur.on('end', () => {
        let html;
        try { html = decode(Buffer.concat(chunks), ur.headers['content-encoding']).toString('utf-8'); } catch { html = Buffer.concat(chunks).toString('utf-8'); }
        html = html.includes('<head>') ? html.replace('<head>', `<head><script>${BRIDGE}</script>`) : `<script>${BRIDGE}</script>${html}`;
        const h = { ...ur.headers };
        delete h['content-encoding']; delete h['content-length']; delete h['content-security-policy']; delete h['transfer-encoding'];
        res.writeHead(ur.statusCode ?? 200, h);
        res.end(html);
      });
    });
    up.on('error', (e) => { res.writeHead(502); res.end(String(e)); });
    req.pipe(up);
  });
  // WebSockets: replay the upgrade head to the listener with the same Host/Origin fix, then pipe.
  srv.on('upgrade', (req, client, head) => {
    if (down) { client.destroy(); return; }
    const h = fixHeaders(req.headers);
    const up = net.connect(upstream, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(h).map(([k, v]) => `${k}: ${v}`), '', ''];
      up.write(lines.join('\r\n'));
      if (head?.length) up.write(head);
      client.pipe(up); up.pipe(client);
    });
    up.on('error', () => client.destroy()); client.on('error', () => up.destroy());
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    port: srv.address().port,
    /** Requests that reached the Mac since `t` (ms epoch), the bridge's own polls left out. */
    hitsSince(t) { return hits.filter((h) => h.at >= t && !h.path.startsWith('/__sim/')); },
    /** Run `code` (an async function body; `return` a JSON-able value) in the page. */
    eval(code, ms = 20000) {
      const id = ++seq;
      queue.push({ id, code });
      return new Promise((done, fail) => {
        const t = setTimeout(() => { waiters.delete(id); queue = queue.filter((q) => q.id !== id); fail(new Error('bridge: page did not answer (is the page open?)')); }, ms);
        waiters.set(id, (v) => {
          clearTimeout(t);
          let o; try { o = JSON.parse(v); } catch { o = v; }
          if (o && typeof o === 'object' && o.__throw) fail(new Error(`page threw: ${o.__throw}`)); else done(o);
        });
      });
    },
    /** Make the Mac unreachable (true) or reachable again (false). */
    setDown(v) { down = !!v; },
    close() { srv.close(); },
  })));
}

/** A quick tunnel of our own to `port` with the cloudflared the server already fetched. */
export function startQuickTunnel(bin, port, env) {
  const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], env });
  return new Promise((resolve, reject) => {
    let buf = ''; let done = false;
    const t = setTimeout(() => { child.kill(); reject(new Error(`quick tunnel: not registered in 45 s (its address was ${/trycloudflare\.com +\|/.test(buf) ? '' : 'never '}printed): ${buf.slice(-1500)}`)); }, 45_000);
    // Keep draining both pipes for the tunnel's whole life (a full pipe would stall cloudflared);
    // resolve once the URL is printed AND a connection to the edge is registered.
    const on = (c) => {
      if (done) return;
      buf += c.toString();
      const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && /Registered tunnel connection/.test(buf)) { done = true; clearTimeout(t); resolve({ url: m[0], child }); }
    };
    child.stdout.on('data', on); child.stderr.on('data', on);
    child.on('exit', (c) => { clearTimeout(t); if (!done) reject(new Error(`quick tunnel exited ${c}: ${buf.slice(-300)}`)); });
  });
}

/** A fresh quick-tunnel name: wait before the first query (a public resolver that sees the name
 *  before it exists caches the NXDOMAIN for a while), then ask several resolvers in turn. */
async function publicDns(host) {
  await sleep(10000);
  const servers = ['1.1.1.1', '8.8.8.8', '1.0.0.1', '8.8.4.4', '9.9.9.9'];
  let i = 0;
  return until(() => new Promise((ok) => {
    const r = new dns.Resolver({ timeout: 2000, tries: 1 });
    r.setServers([servers[i++ % servers.length]]);
    r.resolve4(host, (e, a) => ok(!e && a.length > 0));
  }), 150000, 2500);
}

/** Our own tunnel to the measuring proxy on `port`, returned once the Simulator can load it. */
export async function openOwnTunnel(bin, port, home) {
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home };
  // A busy Mac or edge can miss the first one: once more, then it is a real failure.
  const tunnel = await startQuickTunnel(bin, port, env).catch((e) => { console.log(`· ${e.message}\n· once more`); return startQuickTunnel(bin, port, env); });
  console.log(`· own tunnel ${tunnel.url}`);
  try {
    const host = new URL(tunnel.url).hostname;
    // Never ask this Mac's resolver before the name exists: macOS caches the NXDOMAIN and the
    // Simulator (which shares it) would then fail. Public resolvers first, then the system one.
    if (!(await publicDns(host))) throw new Error('the tunnel name never resolved on 1.1.1.1');
    await sleep(3000);
    if (!(await until(() => new Promise((r) => dns.lookup(host, (e) => r(!e))), 30000, 2000))) throw new Error(`this Mac cannot resolve ${tunnel.url} (cached NXDOMAIN?): sudo dscacheutil -flushcache, or run again`);
    // The edge can answer 404 for a few seconds after the name resolves: wait for our proxy.
    if (!(await until(async () => (await fetch(`${tunnel.url}/__sim/cmd`)).ok, 60000, 1500))) throw new Error(`${tunnel.url} never reached the proxy (edge 404)`);
  } catch (e) { tunnel.child.kill(); throw e; }
  return tunnel;
}

/** The Mac-mode tunnel's cloudflared (a child of the server): its binary and its target port. */
export function serverTunnel(serverPid) {
  const ps = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf-8' }).split('\n');
  const kids = new Set([String(serverPid)]);
  for (let i = 0; i < 4; i++) for (const l of ps) { const [pid, ppid] = l.trim().split(/\s+/); if (kids.has(ppid)) kids.add(pid); }
  for (const l of ps) {
    const [pid, , ...cmd] = l.trim().split(/\s+/);
    const c = cmd.join(' ');
    const m = c.match(/^(\S*cloudflared[-.0-9]*)\s.*--url http:\/\/127\.0\.0\.1:(\d+)/);
    if (m && kids.has(pid)) return { bin: m[1], port: Number(m[2]) };
  }
  // The server may detach cloudflared (its own process group): fall back to any matching binary.
  for (const l of ps) {
    const m = l.trim().match(/^\d+\s+\d+\s+(\S*cloudflared[-.0-9]*)\s.*--url http:\/\/127\.0\.0\.1:(\d+)/);
    if (m && existsSync(m[1])) return { bin: m[1], port: Number(m[2]), guessed: true };
  }
  return null;
}

/** Wait until `fn()` (async) is truthy, polling every `every` ms; returns its value or null. */
export async function until(fn, ms = 20000, every = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch { /* page navigating */ }
    await sleep(every);
  }
  return null;
}

export const readFile = (p) => readFileSync(p, 'utf-8');
