#!/usr/bin/env node
/**
 * The Super stage's Images panel (owner 2026-11-29: "the images part loads very slowly
 * sometimes"): four 3600 px screenshots presented as a filmstrip, measured.
 *
 *   node scripts/verify/stage-images-speed.mjs --repo <checkout or install with dist> --out <dir> --tag before|after [--cpu 4]
 *
 * Real dashboard server on a scratch HOME (DREAMCONTEXT_DESKTOP=1), a fictional project, a
 * stand-in `claude` (no tokens). For each run: the time from the stage showing to the main
 * picture and every filmstrip slot drawn, the bytes and requests of `/api/agent/file`, and the
 * same again after the owner moves through the strip and flips Single / Side by side (remounts),
 * then after a reload. `--cpu N` slows the page N times (a busy Mac). Screenshots TAG-*.png and
 * TAG-report.json into OUT.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const REPO = resolve(arg('repo', '.'));
const OUT = resolve(arg('out', 'tmp/develop/gorsel-yavas'));
const TAG = arg('tag', 'after');
const CPU = Number(arg('cpu', '1'));
const PORT = Number(arg('port', TAG === 'before' ? 45871 : 45872));
const CLI = join(REPO, 'dist', 'index.js');
const SCRATCH = join(tmpdir(), `dc-stage-images-${TAG}-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'orbit');
const report = { tag: TAG, cpu: CPU, repo: REPO, files: {}, runs: [], console: [] };
mkdirSync(OUT, { recursive: true });

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
out({ type: 'system', subtype: 'init', session_id: 'v-' + process.pid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

/** A screenshot-like PNG: flat panels, text-like stripes and some noise, so it compresses the way
 *  a real 3600 px app screenshot does (a few megabytes). */
function screenshotPng(w, h, seed) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  let x32 = seed * 2654435761 >>> 0;
  const rnd = () => { x32 ^= x32 << 13; x32 >>>= 0; x32 ^= x32 >>> 17; x32 ^= x32 << 5; x32 >>>= 0; return x32 & 0xff; };
  const hue = [[124, 92, 255], [32, 160, 120], [230, 120, 40], [40, 120, 220]][seed % 4];
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    const band = Math.floor(y / 90);
    const text = band % 3 !== 0 && (y % 90) > 20 && (y % 90) < 60;
    for (let x = 0; x < w; x++) {
      const o = 1 + x * 3;
      let r = 250, g = 250, b = 252;
      if (x < 420) { r = 244; g = 244; b = 247; }
      if (y < 120) { r = hue[0]; g = hue[1]; b = hue[2]; }
      if (text && x > 480 && x < w - 200 && ((x >> 3) + band) % 7 !== 0) { const v = 40 + (rnd() & 0x3f); r = v; g = v; b = v + 10; }
      if (band % 5 === 4 && x > 900 && x < 2600) { r = (x + y + seed * 40) & 0xff; g = (x * 2 - y) & 0xff; b = rnd(); }
      row[o] = r; row[o + 1] = g; row[o + 2] = b;
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('DREAMCONTEXT_'))), HOME, DREAMCONTEXT_DESKTOP: '1' });
const dc = (cwd, ...a) => spawnSync(process.execPath, [CLI, ...a], { cwd, env: env(), encoding: 'utf-8' });
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const PICS = ['navigasyon-once', 'navigasyon-sonra', 'takvim-once', 'takvim-sonra'];
const TITLES = ['Navigasyon önce', 'Navigasyon sonra', 'Takvim önce', 'Takvim sonra'];

function seed() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['orbit'], projectOrder: ['orbit'], lastVault: 'orbit' }));
  dc(PROJ, 'vaults', 'add', 'orbit', PROJ);
  mkdirSync(join(PROJ, 'tmp', 'shots'), { recursive: true });
  PICS.forEach((k, i) => {
    const p = join(PROJ, 'tmp', 'shots', `${k}.png`);
    writeFileSync(p, screenshotPng(3600, 2338, i + 1));
    report.files[k] = statSync(p).size;
  });
  writeFileSync(RECORD, JSON.stringify({
    v: 1, session: randomUUID(), enabled: true,
    containers: PICS.map((k, i) => ({ id: `img${i}`, kind: 'image', ref: `tmp/shots/${k}.png`, shape: 'landscape', aspect: 3600 / 2338, place: 'float', by: 'super', title: TITLES[i] })),
    groups: [{ id: 'grp-images', name: 'Images', cards: PICS.map((_, i) => `img${i}`), place: 'float' }],
    view: { mode: 'present', cards: PICS.map((_, i) => `img${i}`), layout: 'filmstrip', layoutBy: 'super' },
    children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [],
  }));
}

async function server() {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(PORT)], { cwd: PROJ, env: { ...env(), PATH }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) return srv; } catch { /* up soon */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('server did not come up');
}

const wait = (p, ms) => p.waitForTimeout(ms);

/** Every `/agent/file` exchange the page makes, with its status and the bytes it carried. */
function tapFiles(p) {
  const log = [];
  p.on('response', async (r) => {
    if (!r.url().includes('/api/agent/file')) return;
    const u = new URL(r.url());
    let bytes = 0;
    try { bytes = r.status() === 200 ? (await r.body()).length : 0; } catch { bytes = Number(r.headers()['content-length'] ?? 0); }
    log.push({ at: Date.now(), status: r.status(), fromCache: r.fromServiceWorker?.() ?? false, path: u.searchParams.get('path'), thumb: u.searchParams.get('thumb'), bytes, cc: r.headers()['cache-control'] });
  });
  return log;
}

const sum = (rows) => ({ requests: rows.length, ok200: rows.filter((r) => r.status === 200).length, not304: rows.filter((r) => r.status === 304).length, mb: +(rows.reduce((a, r) => a + r.bytes, 0) / 1e6).toFixed(2) });

/** Milliseconds until the presented picture and every slot of the strip have pixels. */
async function untilDrawn(p, t0, ms = 30000) {
  const end = Date.now() + ms;
  let first = null;
  while (Date.now() < end) {
    const s = await p.evaluate(() => {
      const imgs = [...document.querySelectorAll('[data-testid="super-container"] img')].filter((i) => i.getBoundingClientRect().width > 0);
      const drawn = imgs.filter((i) => i.complete && i.naturalWidth > 0);
      return { total: imgs.length, drawn: drawn.length };
    }).catch(() => ({ total: 0, drawn: 0 }));
    if (s.drawn > 0 && first === null) first = Date.now() - t0;
    if (s.total >= 4 && s.drawn === s.total) return { first, all: Date.now() - t0, imgs: s.total };
    await wait(p, 40);
  }
  return { first, all: null, imgs: null };
}

async function run(browser, label) {
  const ctx = await browser.newContext({ viewport: { width: Number(arg('width', '1800')), height: Number(arg('height', '1169')) }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) report.console.push(m.text().slice(0, 200)); });
  p.on('pageerror', (e) => report.console.push(String(e).slice(0, 200)));
  await p.route('**/api/onboarding/readiness**', async (r) => { try { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ json: { ...j, ready: true } }); } catch { /* closed */ } });
  if (CPU > 1) { const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU }); }
  const files = tapFiles(p);
  const out = { label };

  await p.goto(`http://127.0.0.1:${PORT}/?vault=orbit`);
  const g = p.getByRole('button', { name: 'Got it' });
  await p.locator('[data-testid="super-centre"]:visible').first().waitFor({ timeout: 30000 });
  const t0 = Date.now();
  if (await g.isVisible().catch(() => false)) await g.click();
  // The moment the owner looks: 400 ms after the stage shows.
  await wait(p, 400);
  await p.screenshot({ path: join(OUT, `${TAG}-${label}-400ms.png`) });
  out.open = await untilDrawn(p, t0);
  await wait(p, 300);
  out.openFiles = sum(files.splice(0));
  await p.screenshot({ path: join(OUT, `${TAG}-${label}-drawn.png`) });

  // Move through the strip and flip the layout: every remount of a picture.
  const t1 = Date.now();
  for (let i = 0; i < 3; i++) { await p.keyboard.press('ArrowRight'); await wait(p, 350); }
  for (const name of ['Side by side', 'Single']) {
    const b = p.getByRole('button', { name, exact: false }).first();
    if (await b.isVisible().catch(() => false)) { await b.click(); await wait(p, 900); }
  }
  out.moved = await untilDrawn(p, t1);
  await wait(p, 300);
  out.moveFiles = sum(files.splice(0));

  // Back to the page later (a tab switch, a relaunch of the view).
  await p.reload();
  await p.locator('[data-testid="super-centre"]:visible').first().waitFor({ timeout: 30000 });
  const t2 = Date.now();
  out.reload = await untilDrawn(p, t2);
  await wait(p, 300);
  out.reloadFiles = sum(files.splice(0));
  out.sample = files.slice(0, 2);
  await ctx.close();
  report.runs.push(out);
  console.log(JSON.stringify(out));
}

seed();
console.log(`files: ${JSON.stringify(report.files)}`);
const srv = await server();
const browser = await chromium.launch();
try {
  await run(browser, 'cold');
  await run(browser, 'warm');
} finally {
  await browser.close();
  srv.kill();
  spawnSync('pkill', ['-f', SCRATCH]);
}
writeFileSync(join(OUT, `${TAG}-report.json`), JSON.stringify(report, null, 2));
console.log(`console errors: ${report.console.length ? report.console.join('\n') : 'none'}`);
if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
process.exit(0);
