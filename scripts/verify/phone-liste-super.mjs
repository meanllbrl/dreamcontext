#!/usr/bin/env node
/**
 * The phone's chat list without the Super's children, Threads in the tab bar, and the installed
 * app's icons (owner 2026-12-08: "bu diğer chat gözükenler super'in sessionları olabilir ki onların
 * gözükmemesi lazım", "Navigasyon barına threads kısmı ekle", "ikonsuz yükleniyor").
 *
 *   npm run build && node scripts/verify/phone-liste-super.mjs [outDir]
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME, a `claude` stand-in) with Mac mode on
 * and `DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1` (the real phone listener, gate and route policy on
 * loopback). The project is handed over to a Super whose record holds a FORMER child the Mac still
 * runs (as "Hands-free uzaktan" did), beside the owner's own running chat. The tab-stack case (a
 * former child in the phone's own tabs, as "Design sekmesi") is proven by
 * tests/unit/phone-super-children.test.ts: a scratch phone has no restored tab stack to hold one.
 *
 * CHECKS (Chromium, iPhone 13 at 390x844, dark and light):
 *   list    the Super row and the owner's running chat are rows; the former child is not
 *   threads no Threads row above the list; a Threads tab in the bar after Chats and Apps
 *   icons   with NO cookie the phone listener answers every manifest icon and the apple-touch-icon
 *           200 image/png at its declared size; the signed-in page links them and each decodes
 *           to its size in the page (what iOS fetches when it adds the app to the Home Screen)
 *   no horizontal overflow, no console error.
 * Screenshots: <outDir>/home-<theme>.png, icon-<theme>.png. Exit 0 iff every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-liste-super');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SPAWNS = join(HOME, 'spawns.log');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify', 'phone-liste-super');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    const message = { role: 'assistant', content: [{ type: 'text', text: 'ok' }] };
    out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const SUPER = crypto.randomUUID();
const FORMER_TAB = crypto.randomUUID();
const FORMER_LIVE = crypto.randomUUID();
const OWNER_LIVE = crypto.randomUUID();
const OWNER_TAB = crypto.randomUUID();
const T = {
  formerTab: 'Design sekmesi: Jakob ikinci tur',
  formerLive: 'Hands-free uzaktan: bilgisayar',
  ownerLive: 'Fiyat sayfası metni',
  ownerTab: 'Sabah notları',
};

function transcript(id, title) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const ts = new Date(Date.now() - 600_000).toISOString();
  const rows = [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: title }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Working on: ${title}` }] } },
  ].map((o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: ts, sessionId: id }));
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OUT]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone list check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  for (const [id, title] of [[SUPER, 'Super'], [FORMER_TAB, T.formerTab], [FORMER_LIVE, T.formerLive], [OWNER_LIVE, T.ownerLive], [OWNER_TAB, T.ownerTab]]) transcript(id, title);
  const state = join(PROJ, '_dream_context', 'state');
  // The Super, handed over; both children ended and pruned into `formerChildren` (the record's
  // shape after a hand-over prunes them, as on the owner's Mac).
  writeFileSync(join(state, '.super-agent.json'), JSON.stringify({
    v: 1, session: SUPER, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {},
    queue: [], notes: [], formerChildren: [FORMER_TAB, FORMER_LIVE],
  }));
  const tab = (sessionId, title, active) => ({ title, kind: 'chat', sessionId, pane: 0, active, window: 'main', size: 1, bypass: false, minimized: false });
  // The Mac's window holds the two running chats.
  writeFileSync(join(state, '.agent-sessions.json'), JSON.stringify({
    sessions: [tab(OWNER_LIVE, T.ownerLive, true), tab(FORMER_LIVE, T.formerLive, false)],
    activePane: 0, chatPermissionMode: 'auto', windows: [{ id: 'main', name: 'Chat', activePane: 0 }], generation: 1,
  }));
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const mac = async (port, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

/** Width and height of a PNG from its IHDR. */
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}`);
  setupScratch();
  const port = await freePort();
  server = await startServer(port);

  // Both running chats run on the Mac (the owner's, and the Super's former child).
  const { WebSocket: NodeWs } = await import('ws');
  for (const id of [OWNER_LIVE, FORMER_LIVE]) {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&resume=${id}`);
    ws.on('error', () => {});
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'user', text: 'go on' }));
    await until(() => spawns().some((s) => s.sid === id), 15000);
    await sleep(600);
    ws.terminate();
  }
  report.check('the Mac runs both chats', spawns().length >= 2, JSON.stringify(spawns()));

  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const phoneOrigin = new URL(started.json.url).origin;

  // ── icons, with no cookie at all (how iOS and a manifest fetch them) ──
  const manifestRes = await fetch(`${phoneOrigin}/manifest.webmanifest`);
  const manifest = await manifestRes.json().catch(() => null);
  report.check('the manifest answers 200 with no cookie', manifestRes.status === 200 && Array.isArray(manifest?.icons), String(manifestRes.status));
  const wanted = [...(manifest?.icons ?? []).map((i) => ({ src: i.src, size: Number(String(i.sizes).split('x')[0]) })), { src: '/icons/apple-touch-icon-180.png', size: 180 }];
  for (const icon of wanted) {
    const r = await fetch(`${phoneOrigin}${icon.src}`);
    const b = Buffer.from(await r.arrayBuffer());
    report.check(`${icon.src}: 200 image/png ${icon.size}x${icon.size} with no cookie`,
      r.status === 200 && /image\/png/.test(r.headers.get('content-type') ?? '') && JSON.stringify(pngSize(b)) === JSON.stringify([icon.size, icon.size]),
      `${r.status} ${r.headers.get('content-type')} ${JSON.stringify(pngSize(b))}`);
  }

  browser = await chromium.launch();
  for (const theme of ['dark', 'light']) {
    // A pairing link signs in once: each look pairs anew.
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    console.log(`\n· ${theme}`);
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: theme });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${theme}: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => errors.push(`${theme} pageerror: ${String(e).slice(0, 200)}`));
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check(`${theme}: signed in`, await until(async () => page.url().includes('vault='), 25000), page.url());
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
    // A tab the phone restored opens over the home: back to the list.
    await until(async () => (await page.getByTestId('pg-home').count()) > 0, 15000);
    const back = page.locator('[data-testid="pg-nav-back"], [aria-label="Back to chats"]');
    if (await back.count()) await back.first().click().catch(() => {});
    const list = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"]');
    report.check(`${theme}: the list shows the Super row and the owner's running chat`,
      await until(async () => (await list.locator('.pg-chat-row', { hasText: T.ownerLive }).count()) === 1 && (await list.locator('.pg-chat-row', { hasText: 'Super Agent' }).count()) === 1, 20000),
      (await list.allTextContents()).join(' | ').slice(0, 400));
    await page.waitForTimeout(1500);
    const text = (await list.allTextContents()).join(' | ');
    report.check(`${theme}: the former child the Mac still runs is no row`, !text.includes(T.formerLive), text.slice(0, 400));
    report.check(`${theme}: no Threads row above the list`, (await page.locator('.pg-threads-entry').count()) === 0);
    const tabs = await page.locator('.pg-tab-bar [role="tab"]').evaluateAll((els) => els.map((e) => e.dataset.testid));
    report.check(`${theme}: the tab bar is Chats, Apps, Threads`, JSON.stringify(tabs) === JSON.stringify(['pg-tab-chats', 'pg-tab-apps', 'pg-tab-threads']), JSON.stringify(tabs));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    report.check(`${theme}: no horizontal overflow`, overflow <= 1, String(overflow));
    await page.screenshot({ path: join(OUT, `home-${theme}.png`) });

    // The icons as the signed-in page links them, decoded in the page.
    const decoded = await page.evaluate(async () => {
      const touch = document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? null;
      const man = document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null;
      const m = man ? await (await fetch(man, { credentials: 'omit' })).json() : { icons: [] };
      const load = (src) => new Promise((r) => { const img = new Image(); img.onload = () => r([img.naturalWidth, img.naturalHeight]); img.onerror = () => r(null); img.src = src; });
      const out = { touch, man, sizes: {} };
      for (const src of [touch, ...m.icons.map((i) => i.src)].filter(Boolean)) out.sizes[src] = await load(src);
      return out;
    });
    report.check(`${theme}: the page links a manifest and the 180 apple-touch-icon`, !!decoded.man && decoded.touch === '/icons/apple-touch-icon-180.png', JSON.stringify(decoded));
    report.check(`${theme}: every linked icon decodes at its size`, Object.entries(decoded.sizes).every(([src, s]) => s && s[0] === s[1] && s[0] === Number(/(\d+)\.png/.exec(src)?.[1])), JSON.stringify(decoded.sizes));
    // A picture of what the Home Screen gets: the three icons drawn from the phone's own address
    // (a blank page, outside the phone pages' CSP).
    page.removeAllListeners('console');
    await page.goto('about:blank');
    await page.setContent(`<body style="margin:0;padding:24px;background:${theme === 'dark' ? '#15171c' : '#f3f3f6'};font:14px -apple-system,system-ui;color:${theme === 'dark' ? '#fff' : '#111'}">
      ${Object.keys(decoded.sizes).map((src) => `<div style="display:flex;align-items:center;gap:16px;margin-bottom:20px"><img src="${phoneOrigin}${src}" style="width:90px;height:90px;border-radius:20px;background:#fff"><span>${src}</span></div>`).join('')}
    </body>`);
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(OUT, `icon-${theme}.png`) });
    await ctx.close();
  }
  report.check('no console error', errors.length === 0, errors.join('\n      '));
} catch (e) {
  report.check('the run completed', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `: ${report.fails.join('; ')}` : ''}`);
console.log(`screenshots: ${OUT}`);
process.exit(report.fails.length ? 1 : 0);
