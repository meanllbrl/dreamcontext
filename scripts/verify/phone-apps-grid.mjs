#!/usr/bin/env node
/**
 * telefon-uyandirma-hiz W3, the owner's "uygulamalar ikonu ile gözükmüyor" (7 Dec): the phone's Apps
 * tab at 390 px, dark and light. Each tile shows the App's real icon (an <img> that loaded, not the
 * initials), the name on one line and the state on one line, and the tiles of a row line up.
 *
 * The Mac is the real dashboard server on a scratch HOME (`DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`);
 * the phone signs in through the tunnel listener's QR. The App list and the icon bytes are stubbed in
 * the browser (no real Apps on a scratch HOME); the tile CSS, the icon URL and the layout are real.
 *
 *   npm run build && node scripts/verify/phone-apps-grid.mjs
 * Screenshots: tmp/verify/phone-apps-grid/*.png (+ OUT_DIR copies when set)
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-apps-grid');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify', 'phone-apps-grid');
const CLI = join(REPO, 'dist', 'index.js');
const OUT_DIR = process.env.OUT_DIR || null;
const ICON = readFileSync(join(REPO, 'dashboard', 'public', 'logo.png'));

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write('{}\\n');\n`);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone Apps grid check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', () => {});
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
async function mac(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const shot = async (page, name) => {
  const p = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: p });
  if (OUT_DIR) { mkdirSync(OUT_DIR, { recursive: true }); copyFileSync(p, join(OUT_DIR, `${name}.png`)); }
  return p;
};
async function setTheme(page, theme) {
  await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
  await page.waitForTimeout(300);
}

// The owner's own list (his screenshot): long names, several projects, one running, one with no icon.
const APP = (n, name, projectName, state = 'stopped', hasIcon = true) => ({
  slug: `app-${n}`, hash: String(n).repeat(16).slice(0, 16), name, vault: 'proj', projectName, state, windows: 0, hasIcon,
  phone: { canOpen: true },
});
const APPS = [
  APP(1, 'Yük İzleme', 'dreamcontext'), APP(2, 'Tilki Admin', 'Tilki'), APP(3, 'Marketing Intelligence', 'Tilki'),
  APP(4, 'Funnel Masası', 'dreamcontext'), APP(5, 'Günlük', 'Second-brain'), APP(6, 'Borç Takibi', 'Second-brain'),
  APP(7, 'Personal Wallet', 'Kader-finance', 'running'), APP(8, 'Halo Lamba', 'Second-brain', 'running', false),
];

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const qr = (await mac(port, 'POST', 'qr')).json.url;

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));

  const iconAsks = [];
  await page.route(/\/api\/apps(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ apps: APPS, macOnly: true }) }));
  await page.route(/\/api\/apps\/[^/]+\/icon/, (route) => { iconAsks.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', body: ICON }); });

  await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('the phone signed in', await until(async () => page.url().includes('vault='), 25000), page.url());
  await page.waitForTimeout(2000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  report.check('the glass phone face is on', await until(async () => (await page.evaluate(() => document.body.dataset.phoneGlass)) === 'phone', 15000));

  await page.locator('[data-testid="pg-tab-apps"]').tap();
  report.check('the Apps tab lists every App', await until(async () => (await page.locator('.pg-apps .app-tile').count()) === APPS.length, 10000));
  await until(async () => page.evaluate(() => [...document.querySelectorAll('.pg-apps .app-ic__mask img')].every((i) => i.complete && i.naturalWidth > 0)), 8000);

  const facts = () => page.evaluate(() => {
    const tiles = [...document.querySelectorAll('.pg-apps .app-tile')];
    return tiles.map((t) => {
      const name = t.querySelector('.app-tile__name');
      const sub = t.querySelector('.app-tile__sub');
      const img = t.querySelector('.app-ic__mask img');
      const lh = (el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
      const r = t.getBoundingClientRect();
      return {
        name: name.textContent, top: Math.round(r.top), height: Math.round(r.height), width: Math.round(r.width),
        nameOneLine: name.getBoundingClientRect().height <= lh(name) * 1.5,
        subOneLine: sub.getBoundingClientRect().height <= lh(sub) * 1.5,
        icon: !!img && img.naturalWidth > 0, mono: !!t.querySelector('.app-ic__mono'),
        styled: getComputedStyle(t).borderRadius !== '0px' && getComputedStyle(t).display === 'flex',
      };
    });
  });

  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    await page.evaluate(() => window.scrollTo(0, 0));
    const f = await facts();
    report.check(`${theme}: every tile is styled (radius, flex column)`, f.every((x) => x.styled), JSON.stringify(f.filter((x) => !x.styled).map((x) => x.name)));
    report.check(`${theme}: an App with an icon draws its real icon (loaded <img>)`, f.filter((x) => x.name !== 'Halo Lamba').every((x) => x.icon), JSON.stringify(f.filter((x) => !x.icon).map((x) => x.name)));
    report.check(`${theme}: an App without an icon keeps the initials`, f.find((x) => x.name === 'Halo Lamba')?.mono === true);
    report.check(`${theme}: every name is one line`, f.every((x) => x.nameOneLine), JSON.stringify(f.filter((x) => !x.nameOneLine).map((x) => x.name)));
    report.check(`${theme}: every state line is one line`, f.every((x) => x.subOneLine), JSON.stringify(f.filter((x) => !x.subOneLine).map((x) => x.name)));
    const rows = new Map();
    for (const x of f) rows.set(x.top, [...(rows.get(x.top) ?? []), x.height]);
    report.check(`${theme}: two tiles a row, each row the same height`, [...rows.values()].every((h) => h.length <= 2 && Math.max(...h) - Math.min(...h) <= 1), JSON.stringify([...rows.entries()]));
    await shot(page, `apps-grid-390-${theme}`);
  }
  report.check('the phone asked the icon route for each App with an icon', new Set(iconAsks.map((u) => new URL(u).pathname)).size === APPS.length - 1, String(iconAsks.length));

  const real = errors.filter((e) => !/Failed to load resource/.test(e));
  report.check('no console errors', real.length === 0, real.join(' | '));
} catch (e) {
  report.fails.push(`crashed: ${e?.stack ?? e}`);
  console.error(e);
} finally {
  await browser?.close().catch(() => {});
  server?.kill('SIGTERM');
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (report.fails.length) console.log(report.fails.map((f) => `  - ${f}`).join('\n'));
process.exit(report.fails.length ? 1 : 0);
