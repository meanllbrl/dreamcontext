#!/usr/bin/env node
/**
 * widget-ekleme-2 (R2-AC1, AC3, AC4, AC5, AC6, AC8, AC9, AC10, AC13): the phone's Widgets tab at 390 px,
 * dark and light, beside the approved drawing (state/assets/<task>/widget-ekleme-r2.html).
 *
 * The Mac is the real dashboard server on a scratch HOME (`DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`);
 * the phone signs in through the tunnel listener's QR. The first board read is the real server's
 * (the scratch project has a Super record that is on, so it seeds Waiting on you and Now); after
 * it the board, the gallery and the App routes are stubbed in the browser with the owner's own
 * kind of data (a scratch HOME has no live Super and no Apps); the tab, the faces, the menu, the
 * drag and every request the phone sends are real.
 * The server side of each route is pinned by tests/unit/apps-widget-{board,dc,dc-host}.test.ts.
 *
 * threads-sohbet-listesi (AC5): the real first board also seeds the Agents widget (medium, on top)
 * over two real posts in the scratch project: the project's Super is a real face with its name,
 * never an empty circle, and a tap opens its chat (#chat/proj/super) with no interim screen.
 * Stubbed Agents boards then draw medium (9 agents: 7 faces + "+2") / small (3 faces + "+2") / no
 * agents at 390 dark and light, each face with its name, red counts and an orange "!" for waiting;
 * Mac asleep dims the card; Add widget shows it as its first row; and a cold phone (no cookie)
 * opening /#threads/post/<ref> signs in and lands on that post.
 *
 *   npm run build && node scripts/verify/phone-widgets.mjs
 * Screenshots: tmp/verify/phone-widgets/*.png (+ OUT_DIR copies when set)
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-widgets');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify', 'phone-widgets');
const CLI = join(REPO, 'dist', 'index.js');
const OUT_DIR = process.env.OUT_DIR || null;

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
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone Widgets check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  // The project's Super, handed over and on (the record's shape as on the owner's Mac): the real
  // server seeds the first board from it (R2-AC1).
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({
    v: 1, session: '11111111-2222-4333-8444-555555555555', enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {},
    queue: [], notes: [],
  }));
  mkdirSync(join(PROJ, '_dream_context', 'state', 'assets'), { recursive: true });
  copyFileSync(join(REPO, 'dashboard', 'public', 'logo.png'), join(PROJ, '_dream_context', 'state', 'assets', 'shot.png'));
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

// ─── The owner's kind of board (the approved drawing's screen 1) ─────────────────────────
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const DC_KEY = 'dddddddddddddddd';
const EGE = 'eeeeeeeeeeeeeeee';
const WALLET = 'ffffffffffffffff';
const dc = (id, over = {}) => ({
  source: 'dc', key: DC_KEY, vault: 'proj', id, title: id === 'waiting' ? 'Waiting on you' : 'Now',
  size: id === 'waiting' ? 'medium' : 'small', sizes: id === 'waiting' ? ['small', 'medium', 'large'] : ['small', 'medium'],
  state: 'on', doc: null, image: null, fetchedAt: ago(0), error: null,
  rows: id === 'waiting' ? ['Widget çizimine onay', '0.50.3 için npm login', 'Telegram sesli yanıt: evet mi?'] : ['Kaydırma premium', 'Bildirim sesi', 'Ajanda sırası', 'Widget yapımı'],
  count: id === 'waiting' ? 3 : 4, installed: false, every: 15, ...over,
});
const appItem = (key, slug, name, id, title, doc, over = {}) => ({
  source: 'app', key, vault: 'proj', app: { hash: key, slug, name, vault: 'proj', installed: false, scriptV: null },
  id, title, size: 'small', sizes: ['small', 'medium'], state: 'on', doc, image: null, fetchedAt: ago(3), error: null,
  installed: false, every: 15, ...over,
});
const SERI = appItem(EGE, 'ege', 'Ege', 'seri', 'Seri', { big: { value: '12', label: 'gün üst üste' }, blocks: [{ type: 'dots', items: [1, 1, 0, 1, 1, 1].map((on) => ({ on: !!on, tone: 'warn' })) }] });
const TOPLAM = appItem(WALLET, 'wallet', 'Wallet', 'toplam', 'Toplam', { big: { value: '412.300', sub: '+1,2% bugün', tone: undefined } }, { fetchedAt: ago(8) });
const KALORI = appItem(EGE, 'ege', 'Ege', 'kalori', 'Kalori', { blocks: [{ type: 'ring', value: 1450, max: 2200, unit: 'kcal', tone: 'accent' }] });
let BOARD = { items: [dc('waiting'), dc('now'), SERI, TOPLAM], homeScreen: { dc: 'ok' } };
// The agents widget's stub faces (threads-sohbet-listesi mockup-1/-2): one face per agent, its name
// under it, a red count of unread replies or an orange "!" when it waits on him; a tap opens its chat.
const TH_KEY = 'cccccccccccccccc';
const NAMES = ['proj', 'Atlas', 'Doc', 'Conor', 'Mira', 'Kaan', 'Lale', 'Deniz', 'Ece'];
const agFace = (i, over = {}) => ({
  id: i === 0 ? 'super@proj' : `member:${NAMES[i].toLowerCase()}@proj`, kind: i === 0 ? 'super' : 'member', vault: 'proj',
  slug: i === 0 ? '_super' : NAMES[i].toLowerCase(), name: NAMES[i], n: [0, 1, 2, 0, 5, 0, 120, 0, 1][i], asking: i === 0,
  look: { initials: NAMES[i].slice(0, 2).toUpperCase(), tone: i }, open: i === 0 ? '#chat/proj/super' : `#chat/proj/member/${NAMES[i].toLowerCase()}`,
  ...over,
});
const agModel = (faces, more = 0) => ({ faces, more });
const threadsItem = (key, size, model, over = {}) => ({
  source: 'dc', key, vault: '', scope: 'threads', id: 'threads', title: 'Agents', size, sizes: ['small', 'medium', 'large'],
  state: 'on', doc: null, image: null, fetchedAt: ago(1), error: null, installed: false, every: 15, count: model.faces.reduce((a, f) => a + f.n, 0), agents: model, ...over,
});
const GALLERY = () => ({
  sources: [
    { source: 'dc', scope: 'threads', key: TH_KEY, name: 'dreamcontext', vault: '', widgets: [
      { id: 'threads', title: 'Threads', line: '', sizes: ['small', 'medium', 'large'], every: 15, added: BOARD.items.some((i) => i.scope === 'threads') },
    ] },
    { source: 'dc', key: DC_KEY, name: 'dreamcontext', vault: 'proj', widgets: [
      { id: 'waiting', title: 'Waiting on you', line: '', sizes: ['small', 'medium', 'large'], every: 15, added: BOARD.items.some((i) => i.source === 'dc' && i.id === 'waiting'), count: 3, rows: [] },
      { id: 'now', title: 'Now', line: '', sizes: ['small', 'medium'], every: 15, added: BOARD.items.some((i) => i.source === 'dc' && i.id === 'now'), count: 4, rows: [] },
    ] },
    { source: 'app', key: EGE, name: 'Ege', vault: 'proj', slug: 'ege', running: true, widgets: [
      { id: 'kalori', title: 'Kalori', line: '', sizes: ['small', 'medium'], every: 15, added: BOARD.items.some((i) => i.id === 'kalori'), state: 'off' },
      { id: 'seri', title: 'Seri', line: '', sizes: ['small', 'medium'], every: 15, added: true, state: 'on' },
    ] },
    { source: 'app', key: WALLET, name: 'Wallet', vault: 'proj', slug: 'wallet', running: true, widgets: [
      { id: 'toplam', title: 'Toplam', line: '', sizes: ['small', 'medium'], every: 15, added: true, state: 'on' },
    ] },
  ],
});

let server = null;
let browser = null;
const errors = [];
const posts = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const CR = join(PROJ, '_dream_context');
  const SEED = join(REPO, 'scripts', 'verify', 'phone-widgets-threads-seed.ts');
  // THE posts writer (appendPostEntry) through a tsx helper: the built CLI is one bundle.
  const post = (author, input, minAgo) => {
    const r = spawnSync('npx', ['--yes', 'tsx', SEED, CR, author, JSON.stringify(input), String(minAgo)], { cwd: REPO, env: { ...process.env, HOME }, encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(`seed post: ${r.stderr || r.stdout}`);
    return { runId: r.stdout.trim() };
  };
  // The face's chip is its author's NEWEST unread post's attachment: the newest carries the picture.
  const older = post('_super', { title: 'Build yeşil', text: 'tsc temiz, testler geçti.' }, 20);
  const newest = post('_super', { title: 'Widget çizimi hazır', text: 'Üç boyut çizildi, **onayını** bekliyor.', priority: 'priority', files: ['state/assets/shot.png'] }, 10);
  const refOf = (author, e) => `proj:${author}:${e.runId}`;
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

  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  // R2-AC1: the first open reads the real server (its seed); every later step reads the stub.
  let realBoard = true;
  let boardReads = 0;
  await page.route(/\/api\/widgets\/board(\?|$)/, async (route) => {
    const req = route.request();
    if (realBoard && req.method() === 'GET') return route.continue();
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push({ path: '/widgets/board', body });
      const byKey = new Map(BOARD.items.map((i) => [`${i.key}:${i.id}`, i]));
      BOARD = { ...BOARD, items: body.items.map((n) => byKey.get(`${n.key}:${n.id}`)).filter(Boolean) };
    }
    if (req.method() === 'GET') boardReads++;
    return json(route, BOARD);
  });
  await page.route(/\/api\/widgets\/gallery(\?|$)/, (route) => json(route, GALLERY()));
  await page.route(/\/api\/widgets\/size$/, (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: '/widgets/size', body });
    BOARD = { ...BOARD, items: BOARD.items.map((i) => (i.key === body.key && i.id === body.id ? { ...i, size: body.size } : i)) };
    return json(route, BOARD);
  });
  await page.route(/\/api\/widgets\/dc$/, (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: '/widgets/dc', body });
    if (body.scope === 'threads') {
      BOARD = body.on
        ? { ...BOARD, items: [threadsItem(TH_KEY, 'medium', agModel([0, 1, 2, 3].map((i) => agFace(i)))), ...BOARD.items] }
        : { ...BOARD, items: BOARD.items.filter((i) => i.scope !== 'threads') };
      return json(route, BOARD);
    }
    BOARD = body.on ? { ...BOARD, items: [dc(body.id), ...BOARD.items] } : { ...BOARD, items: BOARD.items.filter((i) => !(i.source === 'dc' && i.id === body.id)) };
    return json(route, BOARD);
  });
  await page.route(/\/api\/widgets\/dc\/install$/, (route) => {
    posts.push({ path: '/widgets/dc/install', body: route.request().postDataJSON() });
    return json(route, { error: 'no_fixed_host', message: "Needs your Mac's fixed address. It is on a temporary one now." }, 409);
  });
  await page.route(/\/api\/apps\/[^/]+\/widget\/preview$/, (route) => {
    posts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return json(route, { doc: KALORI.doc, warnings: [], declSha: 'sha-kalori', image: null });
  });
  await page.route(/\/api\/apps\/[^/]+\/widget\/consent$/, (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: new URL(route.request().url()).pathname, body });
    BOARD = { ...BOARD, items: [KALORI, ...BOARD.items] };
    return json(route, { on: true });
  });
  await page.route(/\/api\/apps\/[^/]+\/widget$/, (route) => {
    const body = route.request().postDataJSON();
    posts.push({ path: new URL(route.request().url()).pathname, body });
    BOARD = { ...BOARD, items: BOARD.items.filter((i) => !(i.source === 'app' && i.id === body.id)) };
    return json(route, { on: false });
  });

  await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('the phone signed in', await until(async () => page.url().includes('vault='), 25000), page.url());
  await page.waitForTimeout(2000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  report.check('the glass phone face is on', await until(async () => (await page.evaluate(() => document.body.dataset.phoneGlass)) === 'phone', 15000));

  // ── R2-AC1: the tab bar and the board
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.pg-tab-bar [role="tab"]')].map((b) => b.dataset.testid));
  report.check('tab bar: Chats · Widgets · Apps · Threads', JSON.stringify(tabs.filter((x) => x !== 'pg-tab-threads')) === JSON.stringify(['pg-tab-chats', 'pg-tab-widgets', 'pg-tab-apps']), JSON.stringify(tabs));
  await page.locator('[data-testid="pg-tab-widgets"]').click();
  // First open, real server: the project's Super is on, so the board seeds Waiting on you (medium) on top and Now (small).
  report.check('first open (real server): three widgets drawn', await until(async () => (await page.locator('[data-testid="pg-wd-board"] .pg-wd-cell').count()) === 3, 10000));
  const first = await page.evaluate(() => [...document.querySelectorAll('[data-testid="pg-wd-board"] .pg-wd-cell')].map((c) => ({ id: c.dataset.testid, scope: c.dataset.scope, size: c.dataset.size, w: Math.round(c.getBoundingClientRect().width) })));
  report.check('first open: Threads (medium) on top, then Waiting on you (medium, full width), then Now (small)', first[0]?.scope === 'threads' && first[0]?.size === 'medium' && first[1]?.id === 'pg-wd-dc-waiting' && first[1]?.size === 'medium' && first[1]?.w > 330 && first[2]?.id === 'pg-wd-dc-now' && first[2]?.size === 'small', JSON.stringify(first));
  await shot(page, 'widgets-first-open-390-dark');

  // ── threads-sohbet-listesi AC5 on the real server: the agents widget draws the project's Super
  // as a real face with its name, never an empty circle; a tap opens the Super's chat directly.
  const TH_CELL = '[data-testid="pg-wd-board"] .pg-wd-cell[data-scope="threads"]';
  const superFace = `${TH_CELL} [data-thcell="face"][data-thopen="#chat/proj/super"]`;
  report.check('real Agents: the project Super is a face with its name under it', await until(async () => (await page.locator(superFace).count()) === 1, 10000)
    && /proj/.test((await page.locator(`${superFace} .pg-th-name`).textContent().catch(() => '')) ?? ''));
  report.check('real Agents: no empty circle', (await page.locator(`${TH_CELL} .pg-th-empty`).count()) === 0);
  const superPic = await page.locator(`${superFace} .pg-th-av`).boundingBox().catch(() => null);
  report.check('real Agents: the Super\'s picture is a whole round face (44 px or more)', !!superPic && superPic.width >= 44 && Math.abs(superPic.width - superPic.height) <= 1, JSON.stringify(superPic));
  await shot(page, 'agents-real-390-dark');
  const hashes = [];
  await page.exposeFunction('__noteHash', (h) => hashes.push(h)).catch(() => {});
  // The app takes the link and clears the address at once: note the hash the change carried.
  await page.evaluate(() => window.addEventListener('hashchange', (e) => window.__noteHash?.(new URL(e.newURL).hash)));
  await page.locator(superFace).click();
  report.check('AC5: a face tap asks for the Super\'s chat (#chat/proj/super), no interim screen', await until(async () => hashes.includes('#chat/proj/super'), 6000), JSON.stringify(hashes));
  report.check('AC5: the Super\'s chat opens (its header names the project, the tab bar is gone)', await until(async () => (await page.locator('[data-testid="pg-nav-back"]:visible').count()) > 0
    && !(await page.locator('[data-testid="pg-tab-widgets"]').isVisible().catch(() => false)), 10000));
  await shot(page, 'agents-tap-chat-390-dark');
  const closeThreads = async () => {
    for (let i = 0; i < 3 && !(await page.locator('[data-testid="pg-tab-widgets"]').isVisible().catch(() => false)); i++) {
      await page.locator('[data-testid="pg-nav-back"]:visible').first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(600);
    }
    await page.locator('[data-testid="pg-tab-widgets"]').click().catch(() => {});
    await until(async () => (await page.locator('[data-testid="pg-tab-widgets"]').getAttribute('aria-selected').catch(() => null)) === 'true', 6000);
  };
  await closeThreads();
  // From here the board is the owner's kind of board (stubbed); wait out the read's 5 s staleTime.
  realBoard = false;
  await page.waitForTimeout(5300);
  await page.locator('[data-testid="pg-tab-chats"]').click();
  await page.locator('[data-testid="pg-tab-widgets"]').click();
  report.check('the Widgets board draws', await until(async () => (await page.locator('[data-testid="pg-wd-board"] .pg-wd-cell').count()) === 4, 10000));
  const facts = () => page.evaluate(() => {
    const cell = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top), text: el.textContent }; };
    return {
      title: document.querySelector('.pg-wd-h1')?.textContent ?? null,
      plus: !!document.querySelector('[data-testid="pg-wd-add"]'),
      strip: !!document.querySelector('.pg-app-header .pg-strip, .pg-app-header [role="tablist"][aria-label]'),
      waiting: cell('[data-testid="pg-wd-dc-waiting"]'),
      now: cell('[data-testid="pg-wd-dc-now"]'),
      seri: cell('[data-testid="pg-wd-app-seri"]'),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      clipped: [...document.querySelectorAll('.pg-wd-rows li')].filter((li) => li.getBoundingClientRect().right > window.innerWidth).length,
      card: getComputedStyle(document.querySelector('.pg-wd-card')).borderRadius,
      // A card shows where it ends against the page: its fill or its edge differs from the page.
      edge: (() => {
        const c = getComputedStyle(document.querySelector('.pg-wd-card'));
        const page = getComputedStyle(document.body).backgroundColor;
        return { fill: c.backgroundColor, border: `${c.borderTopWidth} ${c.borderTopColor}`, page, ok: c.backgroundColor !== page || (parseFloat(c.borderTopWidth) > 0 && c.borderTopColor !== page) };
      })(),
    };
  });
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    const f = await facts();
    report.check(`${theme}: header reads Widgets with + and no search`, f.title === 'Widgets' && f.plus, JSON.stringify({ title: f.title, plus: f.plus }));
    report.check(`${theme}: Waiting on you is medium (full width) with 3 and its 3 rows`, !!f.waiting && f.waiting.w > 330 && /3/.test(f.waiting.text) && /Widget çizimine onay/.test(f.waiting.text) && /Telegram/.test(f.waiting.text), JSON.stringify(f.waiting));
    report.check(`${theme}: Now and Seri are small, side by side`, !!f.now && !!f.seri && Math.abs(f.now.y - f.seri.y) <= 1 && f.now.w < 200 && Math.abs(f.now.w - f.now.h) <= 2, JSON.stringify([f.now, f.seri]));
    report.check(`${theme}: nothing runs off the screen`, !f.overflow && f.clipped === 0, JSON.stringify({ overflow: f.overflow, clipped: f.clipped }));
    report.check(`${theme}: cards are styled`, f.card !== '0px', f.card);
    report.check(`${theme}: a card's edge shows against the page`, f.edge.ok, JSON.stringify(f.edge));
    await shot(page, `widgets-390-${theme}`);
  }
  await setTheme(page, 'dark');

  // ── R2-AC3: + opens Add widget; Add an App widget = preview + consent with its declSha, on top
  await page.locator('[data-testid="pg-wd-add"]').click();
  report.check('+ opens Add widget', await until(async () => (await page.locator('[data-testid="pg-wd-gallery"]').count()) === 1, 5000));
  await until(async () => (await page.locator('[data-testid="pg-wg-group-dc"]').count()) === 1, 5000);
  const groups = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="pg-wg-group-"]')].map((g) => g.dataset.testid));
  // Owner 2026-12-12 "App'ler üstte": each App first, then ONE dreamcontext group.
  report.check('each App first, then one dreamcontext group', groups.at(-1) === 'pg-wg-group-dc' && groups.slice(0, -1).length > 0 && groups.slice(0, -1).every((g) => g === 'pg-wg-group-app'), JSON.stringify(groups));
  report.check('added rows read Added; Kalori offers Add', await page.locator('[data-testid="pg-wg-row-dc-waiting"] [data-testid="pg-wg-added"]').count() === 1 && await page.locator('[data-testid="pg-wg-row-app-kalori"] [data-testid="pg-wg-add"]').count() === 1);
  await page.waitForTimeout(800);
  await shot(page, 'widgets-gallery-390-dark');
  await page.locator('[data-testid="pg-wg-row-app-kalori"] [data-testid="pg-wg-add"]').click();
  report.check('Add sent the consent with the preview\'s declSha', await until(async () => posts.some((p) => p.path.endsWith('/widget/consent') && p.body.declSha === 'sha-kalori' && p.body.id === 'kalori'), 5000), JSON.stringify(posts.slice(-3)));
  report.check('the row turns Added, the sheet stays open', await until(async () => (await page.locator('[data-testid="pg-wg-row-app-kalori"] [data-testid="pg-wg-added"]').count()) === 1, 5000));
  await page.locator('[data-testid="pg-wd-gallery-close"]').click();
  report.check('Kalori is on top of the board, no reload', await until(async () => (await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"] .pg-wd-cell')?.dataset.testid)) === 'pg-wd-app-kalori', 6000));

  // ── R2-AC4: the long press menu (sizes, Home Screen, Remove) and a size change
  // The phone's own input: touch pointer events on the widget (as phone-sohbet-eylem.mjs presses a
  // message), held `ms`, moved in frames, released on the same widget.
  const touch = (sel, type, x, y) => page.evaluate(({ sel, type, x, y }) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: x ?? r.left + r.width / 2, clientY: y ?? r.top + r.height / 2 }));
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, { sel, type, x, y });
  const hold = async (sel, ms = 650) => {
    const at = await touch(sel, 'pointerdown');
    await page.waitForTimeout(ms);
    return at;
  };
  const lift = (sel, at) => touch(sel, 'pointerup', at?.x, at?.y);
  // A menu action (a size, Escape) never leaves the home: the board and the tab bar are still on
  // screen (Escape once reached the shell and closed the whole floating home).
  const onBoard = (label) => page.evaluate(() => {
    const vis = (sel) => { const el = document.querySelector(sel); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    return { board: vis('[data-testid="pg-wd-board"]'), tabs: vis('[data-testid="pg-tab-chats"]') };
  }).then((v) => report.check(`${label}: still on the Widgets board`, v.board && v.tabs, JSON.stringify(v)));
  const w0 = await hold('[data-testid="pg-wd-dc-waiting"]');
  report.check('a long press opens the menu', await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 1, 3000));
  await lift('[data-testid="pg-wd-dc-waiting"]', w0);
  const sizes = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="pg-wd-size-"]')].map((b) => b.textContent));
  report.check('the menu offers only the allowed sizes (Small, Medium, Large)', sizes.length === 3, JSON.stringify(sizes));
  report.check('the menu has Put on iPhone Home Screen and Remove', await page.locator('[data-testid="pg-wd-home"]').count() === 1 && await page.locator('[data-testid="pg-wd-remove"]').count() === 1);
  await page.waitForTimeout(400);
  await shot(page, 'widgets-menu-390-dark');
  await page.locator('[data-testid="pg-wd-size-large"]').click();
  report.check('Large is saved on the Mac', await until(async () => posts.some((p) => p.path === '/widgets/size' && p.body.size === 'large' && p.body.id === 'waiting'), 4000));
  report.check('the board shows it large', await until(async () => (await page.evaluate(() => document.querySelector('[data-testid="pg-wd-dc-waiting"]')?.dataset.size)) === 'large', 4000));
  await onBoard('after Large');
  await page.keyboard.press('Escape');
  await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 0, 3000);
  await page.waitForTimeout(500);
  await onBoard('after the menu closes');

  // ── The hold answers at once and the dim closes (owner 2026-12-20 "uzun basma çok geç tepki verdi;
  // boşluğa tıkladığım zaman fokus kapanmadı"): the widget sinks under the finger during the hold,
  // the menu is up by ~WIDGET_HOLD_MS (400), and a real tap beside the menu, between it and the
  // widget, or on the lifted copy lands on the dim and closes it.
  {
    const W = '[data-testid="pg-wd-dc-waiting"]';
    const t0 = Date.now();
    const at = await touch(W, 'pointerdown');
    await page.waitForTimeout(300);
    const sink = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return { pressing: el?.hasAttribute('data-pressing') ?? false, t: el ? getComputedStyle(el).transform : '' };
    }, W);
    const scale = /matrix\(([^,]+)/.exec(sink.t)?.[1];
    report.check('the hold shows under the finger before the lift (the widget sinks)', sink.pressing && scale !== undefined && Number(scale) < 0.99, JSON.stringify(sink));
    report.check('the menu is up within 600 ms of the press', await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 1, 600), `${Date.now() - t0} ms`);
    await lift(W, at);
    await page.waitForTimeout(450);
    const hits = await page.evaluate(() => {
      const menu = document.querySelector('.pg-wd-menu')?.getBoundingClientRect();
      const copy = document.querySelector('.pg-wd-lifted')?.getBoundingClientRect();
      if (!menu || !copy) return null;
      const at = (x, y) => { const el = document.elementFromPoint(x, y); return el?.getAttribute('data-testid') ?? el?.className ?? null; };
      const right = Math.min(window.innerWidth - 4, menu.right + (window.innerWidth - menu.right) / 2);
      return {
        beside: menu.right < window.innerWidth - 8 ? at(right, menu.top + menu.height / 2) : 'pg-wd-scrim',
        gap: at(menu.left + 20, (copy.bottom + menu.top) / 2),
        copy: at(copy.left + copy.width / 2, copy.top + copy.height / 2),
        menu: at(menu.left + menu.width / 2, menu.top + 8),
        tapAt: { x: menu.right < window.innerWidth - 8 ? right : copy.left + copy.width / 2, y: menu.right < window.innerWidth - 8 ? menu.top + menu.height / 2 : copy.top + copy.height / 2 },
      };
    });
    report.check('beside the menu, in the gap and on the lifted copy a tap lands on the dim; the menu still takes its own taps',
      !!hits && hits.beside === 'pg-wd-scrim' && hits.gap === 'pg-wd-scrim' && hits.copy === 'pg-wd-scrim' && hits.menu !== 'pg-wd-scrim', JSON.stringify(hits));
    const sizes = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const copy = document.querySelector('.pg-wd-lifted');
      return el && copy ? { cell: [el.offsetWidth, el.offsetHeight], copy: [copy.offsetWidth, copy.offsetHeight] } : null;
    }, W);
    report.check('the lifted copy has the widget\'s own size (not the sunk one)', !!sizes && Math.abs(sizes.copy[0] - sizes.cell[0]) <= 1 && Math.abs(sizes.copy[1] - sizes.cell[1]) <= 1, JSON.stringify(sizes));
    if (hits) await page.mouse.click(hits.tapAt.x, hits.tapAt.y);
    // A second tap while it closes reaches nothing in the menu (the [data-out] lock).
    const closing = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="pg-wd-remove"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { out: document.querySelector('[data-testid="pg-wd-menu"]')?.hasAttribute('data-out') ?? false, onRemove: !!hit && b.contains(hit) };
    });
    report.check('while the menu closes its rows take no tap', !closing || (closing.out && !closing.onRemove), JSON.stringify(closing));
    report.check('one tap on the dim closes the focus and the menu', await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 0, 1500));
    await page.waitForTimeout(400);
    await onBoard('after the tap on the dim');
  }

  // ── R2-AC4: the menu keeps its own width on a small widget: Waiting at Small (three sizes) and a
  // small widget in the right column; every size button is whole and the menu stays on screen.
  const menuFits = () => page.evaluate(() => {
    const m = document.querySelector('.pg-wd-menu')?.getBoundingClientRect();
    if (!m) return { ok: false, why: 'no menu' };
    const segs = [...document.querySelectorAll('[data-testid^="pg-wd-size-"]')].map((b) => ({ r: b.getBoundingClientRect(), clip: b.scrollWidth > b.clientWidth + 1 }));
    const ok = m.left >= 0 && m.right <= window.innerWidth && segs.every((s) => s.r.width > 0 && s.r.right <= m.right + 0.5 && !s.clip);
    return { ok, menu: [Math.round(m.left), Math.round(m.right)], vw: window.innerWidth, segs: segs.map((s) => [Math.round(s.r.left), Math.round(s.r.right), s.clip]) };
  });
  const openMenu = async (sel) => {
    const at = await hold(sel);
    await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 1, 3000);
    await lift(sel, at);
    await page.waitForTimeout(400);
  };
  const closeMenuNow = async () => {
    await page.keyboard.press('Escape');
    await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 0, 3000);
    await page.waitForTimeout(500);
  };
  await openMenu('[data-testid="pg-wd-dc-waiting"]');
  await onBoard('menu on Large Waiting');
  await page.locator('[data-testid="pg-wd-size-small"]').click();
  await until(async () => (await page.evaluate(() => document.querySelector('[data-testid="pg-wd-dc-waiting"]')?.dataset.size)) === 'small', 4000);
  await onBoard('after Small');
  await closeMenuNow();
  await onBoard('after Small, the menu closed');
  await openMenu('[data-testid="pg-wd-dc-waiting"]');
  const fitWaiting = await menuFits();
  report.check('Waiting at Small: the menu shows all three sizes whole, on screen', fitWaiting.ok, JSON.stringify(fitWaiting));
  await shot(page, 'widgets-menu-small-390-dark');
  await closeMenuNow();
  const rightSmall = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('[data-testid="pg-wd-board"] .pg-wd-cell[data-size="small"]')];
    const c = cells.sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0];
    return c && c.getBoundingClientRect().left > window.innerWidth / 2 ? c.dataset.testid : null;
  });
  report.check('a small widget sits in the right column', !!rightSmall, String(rightSmall));
  if (rightSmall) {
    await openMenu(`[data-testid="${rightSmall}"]`);
    const fitRight = await menuFits();
    report.check('right-column small widget: the menu stays inside the screen', fitRight.ok, JSON.stringify(fitRight));
    await shot(page, 'widgets-menu-right-390-dark');
    // Put on iPhone Home Screen names the pressed widget (its copy draws that one by default).
    const pressedId = rightSmall.replace(/^pg-wd-dc-/, '');
    if (rightSmall.startsWith('pg-wd-dc-')) {
      await page.locator('[data-testid="pg-wd-home"]').click();
      report.check('Home Screen asks for the pressed widget', await until(async () => posts.some((p) => p.path === '/widgets/dc/install' && p.body.id === pressedId), 4000), JSON.stringify(posts.filter((p) => p.path === '/widgets/dc/install').slice(-1)));
    }
    await closeMenuNow();
  }

  // ── R2-AC4: keep holding and drag Now onto the first widget: the order is saved
  const target = await page.locator('[data-testid="pg-wd-board"] .pg-wd-cell').first().boundingBox();
  const NOW = '[data-testid="pg-wd-dc-now"]';
  const b = await hold(NOW);
  const tx = target.x + target.width / 2;
  const ty = target.y + target.height / 2;
  for (let i = 1; i <= 12; i++) {
    await touch(NOW, 'pointermove', b.x + (tx - b.x) * (i / 12), b.y + (ty - b.y) * (i / 12));
    await page.waitForTimeout(30);
  }
  await lift(NOW, { x: tx, y: ty });
  report.check('drag: the new order is posted with Now first', await until(async () => posts.some((p) => p.path === '/widgets/board' && p.body.items[0]?.id === 'now'), 4000), JSON.stringify(posts.filter((p) => p.path === '/widgets/board').slice(-1)));
  report.check('drag: Now is first on the board', await until(async () => (await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"] .pg-wd-cell')?.dataset.testid)) === 'pg-wd-dc-now', 4000));
  await page.waitForTimeout(300);
  await shot(page, 'widgets-after-drag-390-dark');

  // ── R2-AC6: on a temporary address the Home Screen row for dreamcontext's widget is dimmed with its reason
  // The stubbed board changes behind the app's back (no change hub on a stub): the board read is
  // fresh for 5 s (the query client's staleTime), so wait it out, then come back to the tab.
  // The Widgets tab stays built, so a tab switch alone reads nothing: move the project's Super
  // record (the `supers` change kind R2-AC9 proves), the hub tells the phone, the board is read.
  const SUPER_REC = join(PROJ, '_dream_context', 'state', '.super-agent.json');
  let touches = 0;
  const reloadBoard = async () => {
    await page.waitForTimeout(5300);
    const before = boardReads;
    writeFileSync(SUPER_REC, JSON.stringify({
      v: 1, session: '11111111-2222-4333-8444-555555555555', enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {},
      queue: [], notes: [], verifyTouch: ++touches,
    }));
    await page.locator('[data-testid="pg-tab-chats"]').click();
    await page.locator('[data-testid="pg-tab-widgets"]').click();
    await until(async () => boardReads > before, 10000);
    await page.waitForTimeout(500);
  };
  BOARD = { ...BOARD, homeScreen: { dc: 'no_fixed_host' } };
  await reloadBoard();
  await page.waitForTimeout(800);
  const w1 = await hold('[data-testid="pg-wd-dc-waiting"]');
  await lift('[data-testid="pg-wd-dc-waiting"]', w1);
  await until(async () => (await page.locator('[data-testid="pg-wd-menu"]').count()) === 1, 3000);
  const home = await page.evaluate(() => { const r = document.querySelector('[data-testid="pg-wd-home"]'); return r ? { disabled: r.disabled, text: r.textContent } : null; });
  report.check('temporary address: the Home Screen row is dimmed with its reason', !!home && home.disabled && /fixed address/.test(home.text), JSON.stringify(home));
  await shot(page, 'widgets-menu-temporary-390-dark');

  // ── R2-AC5: Remove drops the widget (a widget not on the Home Screen: no confirm)
  await page.locator('[data-testid="pg-wd-remove"]').click();
  report.check('Remove sent off for dreamcontext\'s widget', await until(async () => posts.some((p) => p.path === '/widgets/dc' && p.body.on === false && p.body.id === 'waiting'), 4000));
  report.check('it is gone from the board', await until(async () => (await page.locator('[data-testid="pg-wd-dc-waiting"]').count()) === 0, 4000));

  // ── R2-AC5: a widget that is on the iPhone Home Screen asks once before Remove; nothing is sent until yes
  BOARD = { ...BOARD, homeScreen: { dc: 'ok' }, items: BOARD.items.map((i) => (i.source === 'dc' && i.id === 'now' ? { ...i, installed: true } : i)) };
  await reloadBoard();
  await page.waitForTimeout(800);
  const sentBefore = posts.filter((p) => p.path === '/widgets/dc' && p.body.on === false && p.body.id === 'now').length;
  await openMenu('[data-testid="pg-wd-dc-now"]');
  await page.locator('[data-testid="pg-wd-remove"]').click();
  report.check('on the Home Screen: Remove asks once first', await until(async () => (await page.locator('[data-testid="pg-wd-remove-yes"]').count()) === 1, 3000));
  report.check('nothing is removed before yes', posts.filter((p) => p.path === '/widgets/dc' && p.body.on === false && p.body.id === 'now').length === sentBefore && (await page.locator('[data-testid="pg-wd-dc-now"]').count()) === 1);
  await shot(page, 'widgets-remove-confirm-390-dark');
  await page.locator('[data-testid="pg-wd-remove-yes"]').click();
  report.check('yes removes it', await until(async () => posts.some((p) => p.path === '/widgets/dc' && p.body.on === false && p.body.id === 'now'), 4000) && await until(async () => (await page.locator('[data-testid="pg-wd-dc-now"]').count()) === 0, 4000));

  // ── R2-AC8: the states
  BOARD = {
    homeScreen: { dc: 'ok' },
    items: [
      dc('now', { state: 'super_off' }),
      { ...KALORI, state: 'changed', doc: null },
      appItem(WALLET, 'halo', 'Halo Lamba', 'alarm', 'Halo Lamba', null, { state: 'stopped' }),
      { ...SERI, error: { code: 'tool_failed', text: 'down' } },
    ],
  };
  await reloadBoard();
  await until(async () => (await page.locator('[data-state="super_off"]').count()) === 1, 6000);
  const states = await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"]')?.textContent ?? '');
  report.check('states: Super is off, Needs your OK, App stopped, Couldn\'t refresh', /Super is off/.test(states) && /Needs your OK/.test(states) && /App stopped/.test(states) && /Couldn't refresh/.test(states), states.slice(0, 300));
  await shot(page, 'widgets-states-390-dark');
  await setTheme(page, 'light');
  await shot(page, 'widgets-states-390-light');
  await setTheme(page, 'dark');
  BOARD = { homeScreen: { dc: 'ok' }, items: [] };
  await reloadBoard();
  report.check('empty: No widgets · Tap + to add one', await until(async () => (await page.locator('[data-testid="pg-wd-empty"]').count()) === 1, 6000));
  await shot(page, 'widgets-empty-390-dark');

  // ── threads-sohbet-listesi AC5: the agents faces per size beside mockup-1/-2: medium 8 slots
  // (9 agents: 7 faces + "+2"), small 4 slots (5 agents: 3 faces + "+2"), none: one quiet line.
  // Each face its picture and its name under it; red count = unread, orange "!" = waiting on him.
  const nine = NAMES.map((_, i) => agFace(i));
  BOARD = {
    homeScreen: { dc: 'ok' },
    items: [
      threadsItem('c1c1c1c1c1c1c1c1', 'medium', agModel(nine)),
      threadsItem('c2c2c2c2c2c2c2c2', 'small', agModel(nine.slice(0, 5))),
      threadsItem('c3c3c3c3c3c3c3c3', 'small', agModel([])),
    ],
  };
  await reloadBoard();
  await until(async () => (await page.locator('.pg-wd-cell[data-scope="threads"]').count()) === 3, 6000);
  await page.waitForTimeout(800);
  const agFacts = () => page.evaluate(() => {
    const cells = [...document.querySelectorAll('.pg-wd-cell[data-scope="threads"]')];
    return {
      cells: cells.map((c) => ({
        size: c.dataset.size,
        faces: c.querySelectorAll('[data-thcell="face"]').length,
        names: [...c.querySelectorAll('[data-thcell="face"] .pg-th-name')].map((n) => n.textContent),
        plus: c.querySelector('[data-thcell="plus"]')?.textContent ?? null,
        none: !!c.querySelector('[data-testid="pg-th-none"]'),
        w: Math.round(c.getBoundingClientRect().width),
        h: Math.round(c.querySelector('.pg-wd-card').getBoundingClientRect().height),
        // Every face and name sits inside its card (the grid fits the family box).
        spill: (() => { const cb = c.querySelector('.pg-wd-card').getBoundingClientRect(); return [...c.querySelectorAll('.pg-th-face')].filter((f) => { const r = f.getBoundingClientRect(); return r.bottom > cb.bottom + 0.5 || r.right > cb.right + 0.5; }).length; })(),
      })),
      badges: [...document.querySelectorAll('.pg-wd-cell[data-scope="threads"]')][0]?.querySelectorAll('.pg-th-badge').length ?? 0,
      asking: [...document.querySelectorAll('.pg-wd-cell[data-scope="threads"]')][0]?.querySelectorAll('.pg-th-badge[data-asking]').length ?? 0,
      big: [...document.querySelectorAll('.pg-th-badge')].some((b) => b.textContent === '99+'),
      // "Waiting on you" is orange (the drawing): the badge paints the app's warning colour.
      askOrange: (() => { const b = document.querySelector('.pg-th-badge[data-asking]'); if (!b) return false; const probe = document.createElement('i'); probe.style.color = 'var(--color-warning)'; b.parentElement.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(b).backgroundColor === want; })(),
      pics: [...document.querySelectorAll('.pg-wd-cell[data-scope="threads"] .pg-th-av')].length,
      // Every picture is a whole round face as drawn (44 px or more, square), never a sliver.
      picSizes: [...document.querySelectorAll('.pg-wd-cell[data-scope="threads"] .pg-th-av')].map((a) => { const r = a.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
      caption: [...document.querySelectorAll('.pg-wd-caption')].map((c) => c.textContent),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      badgeOut: [...document.querySelectorAll('.pg-th-badge')].filter((b) => b.getBoundingClientRect().right > window.innerWidth).length,
    };
  });
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    const f = await agFacts();
    report.check(`${theme} Agents: medium 7 faces + "+2", small 3 faces + "+2", none says No agents yet`, f.cells[0]?.faces === 7 && f.cells[0]?.plus === '+2' && f.cells[1]?.faces === 3 && f.cells[1]?.plus === '+2' && f.cells[2]?.none && f.cells[2]?.faces === 0, JSON.stringify(f.cells));
    report.check(`${theme} Agents: a name under every face, a picture for every face`, f.cells[0]?.names.join() === NAMES.slice(0, 7).join() && f.pics === 10 && f.picSizes.every(([w, h]) => w >= 44 && Math.abs(w - h) <= 1), JSON.stringify({ names: f.cells[0]?.names, pics: f.pics, picSizes: f.picSizes }));
    report.check(`${theme} Agents: red counts and one orange "!" (99+ cap), caption Agents under each card`, f.badges === 5 && f.asking === 1 && f.askOrange && f.big && f.caption.filter((c) => c === 'Agents').length === 3, JSON.stringify({ badges: f.badges, asking: f.asking, askOrange: f.askOrange, big: f.big, caption: f.caption }));
    report.check(`${theme} Agents: medium full width, small square, every face inside its card, nothing runs off`, f.cells[0]?.w > 330 && Math.abs((f.cells[1]?.w ?? 0) - (f.cells[1]?.h ?? 0)) <= 3 && f.cells.every((c) => c.spill === 0) && !f.overflow && f.badgeOut === 0, JSON.stringify({ cells: f.cells.map(({ size, w, h, spill }) => ({ size, w, h, spill })), overflow: f.overflow }));
    await shot(page, `agents-faces-390-${theme}`);
  }
  await setTheme(page, 'dark');

  // ── R2-AC9: an open board takes a new Waiting item with no reload and no phone timer: the
  // project's Super record moves (the `supers` change kind), the hub tells the phone, the board
  // is read again.
  BOARD = { homeScreen: { dc: 'ok' }, items: [dc('waiting'), dc('now'), TOPLAM, threadsItem(TH_KEY, 'medium', agModel(nine.slice(0, 4)))] };
  await reloadBoard();
  await until(async () => (await page.locator('[data-testid="pg-wd-dc-waiting"]').count()) === 1, 6000);
  const navs = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs.push(f.url()); });
  BOARD = { ...BOARD, items: BOARD.items.map((i) => (i.source === 'dc' && i.id === 'waiting' ? { ...i, rows: ['TestFlight onayı', ...i.rows], count: 4 } : i)) };
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), `${JSON.stringify({ verifyTouch: Date.now() })}\n`);
  const waitingText = async () => (await page.locator('[data-testid="pg-wd-dc-waiting"]').textContent()) ?? '';
  report.check('live: a new Waiting item shows on the open board after the Super record moves, no reload', await until(async () => /TestFlight onayı/.test(await waitingText()), 15000) && navs.length === 0, JSON.stringify({ text: (await waitingText()).slice(0, 120), navs }));
  await shot(page, 'widgets-live-390-dark');

  // ── R2-AC8: Mac asleep: the phone's link check gets no answer; the board keeps its widgets and
  // says the Mac is asleep and since when.
  const PHONE_LINK = /\/api\/handsfree\/phone(\?|$)/;
  await page.route(PHONE_LINK, (route) => route.abort());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const boardText = async () => (await page.locator('[data-testid="pg-wd-board"]').textContent()) ?? '';
  report.check('asleep: the board keeps its widgets and reads "Mac asleep"', await until(async () => /Mac asleep/.test(await boardText()), 10000) && /Waiting on you/.test(await boardText()), (await boardText()).slice(0, 200));
  report.check('asleep: the Threads card is dimmed and says Mac asleep', (await page.locator('.pg-th-card[data-dim="true"]').count()) === 1 && /Mac asleep/.test((await page.locator('.pg-th-card').textContent()) ?? ''));
  const footFit = await page.evaluate(() => [...document.querySelectorAll('.pg-th-card')].map((c) => {
    const f = c.querySelector('.pg-wd-foot');
    if (!f) return 'no foot';
    const cb = c.getBoundingClientRect(); const fb = f.getBoundingClientRect();
    return fb.bottom <= cb.bottom - 4 && f.scrollHeight <= f.clientHeight + 1 ? 'ok' : `clipped ${Math.round(fb.bottom)} > ${Math.round(cb.bottom)}`;
  }));
  report.check('asleep: the Threads foot sits whole inside its card, nothing clipped', footFit.length > 0 && footFit.every((r) => r === 'ok'), footFit.join(', '));
  await shot(page, 'widgets-asleep-390-dark');
  await page.locator('.pg-wd-cell[data-scope="threads"]').scrollIntoViewIfNeeded().catch(() => {});
  await shot(page, 'threads-asleep-390-dark');
  await setTheme(page, 'light');
  await shot(page, 'threads-asleep-390-light');
  await setTheme(page, 'dark');
  await page.unroute(PHONE_LINK);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await until(async () => !/Mac asleep/.test(await boardText()), 10000);

  // ── R2-AC8: a cold open draws the kept board at once, before the Mac answers; with none kept, the skeleton.
  const BOARD_READ = /\/api\/widgets\/board(\?|$)/;
  let slowAnswered = 0;
  const slowBoard = async (route) => { await sleep(4000); slowAnswered++; return json(route, BOARD); };
  await page.route(BOARD_READ, slowBoard);
  const toWidgets = async () => {
    await page.waitForSelector('[data-testid="pg-tab-widgets"]', { timeout: 20000 });
    if ((await page.locator('[data-testid="pg-tab-widgets"]').getAttribute('aria-selected')) !== 'true') await page.locator('[data-testid="pg-tab-widgets"]').click();
  };
  await page.reload({ waitUntil: 'domcontentloaded' });
  await toWidgets();
  report.check('cold open: the kept board shows before the Mac answers', await until(async () => (await page.locator('[data-testid="pg-wd-dc-waiting"]').count()) === 1, 2500) && slowAnswered === 0);
  // The shot is taken while the slow board read (4 s) is still out: what shows is the kept board.
  await shot(page, 'widgets-kept-390-dark');
  report.check('cold open: the shot was taken before the Mac answered', slowAnswered === 0);
  await page.evaluate(() => localStorage.removeItem('dc-phone-last:widgets:board'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await toWidgets();
  report.check('cold open with nothing kept: the skeleton, never the empty board', await until(async () => (await page.locator('.pg-wd-skel').count()) === 3, 2500) && (await page.locator('[data-testid="pg-wd-empty"]').count()) === 0);
  await shot(page, 'widgets-skeleton-390-dark');
  await page.unroute(BOARD_READ, slowBoard);
  await until(async () => (await page.locator('[data-testid="pg-wd-dc-waiting"]').count()) === 1, 8000);

  // ── R2-AC13: an App widget's tap opens its App. Waiting on you / Now open the project's Super
  // chat on its Agenda: that needs a live Super, which this scratch HOME has none of; the request
  // hand-over is pinned by tests/unit/phone-widgets.test.ts and the sheet by phone-super-doors.mjs.
  // ── TW-AC5: Add widget shows Threads as the first row of the dreamcontext group; Add posts its scope.
  BOARD = { ...BOARD, items: BOARD.items.filter((i) => i.scope !== 'threads') };
  await reloadBoard();
  await page.locator('[data-testid="pg-wd-add"]').click();
  await until(async () => (await page.locator('[data-testid="pg-wg-row-dc-threads"]').count()) === 1, 6000);
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="pg-wg-group-dc"] .pg-wg-row')].map((r) => r.dataset.testid));
  report.check('Add widget: Threads is the first row of the dreamcontext group', rows[0] === 'pg-wg-row-dc-threads' && rows.includes('pg-wg-row-dc-waiting'), JSON.stringify(rows));
  await shot(page, 'threads-gallery-390-dark');
  await page.locator('[data-testid="pg-wg-row-dc-threads"] [data-testid="pg-wg-add"]').click();
  report.check('Add Threads posts {scope: threads, on: true}', await until(async () => posts.some((p) => p.path === '/widgets/dc' && p.body.scope === 'threads' && p.body.on === true), 4000), JSON.stringify(posts.filter((p) => p.path === '/widgets/dc').slice(-1)));
  report.check('Threads turns Added and lands on top of the board', await until(async () => (await page.locator('[data-testid="pg-wg-row-dc-threads"] [data-testid="pg-wg-added"]').count()) === 1, 4000)
    && await until(async () => (await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"] .pg-wd-cell')?.dataset.scope)) === 'threads', 4000));
  await page.locator('[data-testid="pg-wd-gallery-close"]').click().catch(() => {});
  await until(async () => (await page.locator('[data-testid="pg-wd-gallery"]').count()) === 0, 4000);

  // ── TW-AC9 cold context: a Home Screen tap opens Safari at /#threads/post/<ref> with no session;
  // the sign-in keeps the target and the phone lands on that post.
  {
    const target = `#threads/post/${encodeURIComponent(refOf('_super', older))}`;
    const origin = new URL(qr).origin;
    const cold = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' });
    const cp = await cold.newPage();
    cp.on('console', (m) => { if (m.type() === 'error') errors.push(`cold: ${m.text().slice(0, 200)}`); });
    cp.on('pageerror', (e) => errors.push(`cold pageerror: ${String(e).slice(0, 200)}`));
    await cp.goto(`${origin}/${target}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check('cold: no session lands on the sign-in page with the target kept', await until(async () => /\/login/.test(cp.url()) && (await cp.evaluate(() => location.hash)) === target, 10000), cp.url());
    await cp.screenshot({ path: join(SHOTS, 'threads-cold-login-390-dark.png') });
    const qr2 = (await mac(port, 'POST', 'qr')).json.url;
    await cp.goto(`${qr2}${target}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const cpanel = cp.locator('[data-testid="threads-thread-panel"]');
    report.check('cold: after sign-in the phone lands on that post', await until(async () => (await cpanel.count()) === 1 && /Build yeşil/.test((await cpanel.textContent()) ?? ''), 30000), cp.url());
    await cp.screenshot({ path: join(SHOTS, 'threads-cold-post-390-dark.png') });
    report.check('cold: the address no longer carries the target', !(await cp.evaluate(() => location.hash)).startsWith('#threads'), cp.url());
    await cold.close();
  }

  // The scratch HOME's Super session is a fake (the stand-in claude prints `{}`): the Super chat the
  // agents face opened tries to reattach to it and its socket refuses. Every other error counts.
  const real = errors.filter((e) => !/Failed to load resource/.test(e) && !/WebSocket connection to '[^']*\/api\/agent\/chat\?vault=proj[^']*' failed/.test(e));
  // Last: an App widget's tap leaves the page for the App (its install page on the App host).
  await page.route(/\/api\/handsfree\/apps\/[^/]+\/open$/, (route) => {
    posts.push({ path: new URL(route.request().url()).pathname, body: null });
    return json(route, { url: `http://127.0.0.1:${port}/__share/install?verify=1` });
  });
  await page.route(/\/__share\/install\?verify=1$/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Wallet</title><p>the App</p>' }));
  await page.locator('[data-testid="pg-wd-app-toplam"]').click();
  report.check('tap an App widget: its App opens', await until(async () => page.url().includes('/__share/install'), 15000) && posts.some((p) => p.path === `/api/handsfree/apps/${WALLET}/open`), JSON.stringify({ url: page.url(), opens: posts.filter((p) => /\/open$/.test(p.path)) }));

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
