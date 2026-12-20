#!/usr/bin/env node
/**
 * insight-widget W2 (IW-AC6..IW-AC9, IW-AC11, IW-AC12): Lab insights as widgets on the phone's
 * Widgets tab at 390 px, dark and light, beside the approved drawing (mockup-3/4/5/7).
 *
 * The Mac is the real dashboard server on a scratch HOME (`DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`)
 * whose project has real script insights (their script counts its runs). The phone signs in
 * through the tunnel listener's QR. UNSTUBBED: the picker (gallery, the project's `GET /api/lab`,
 * `POST /api/widgets/dc`), the board read, a cache rewritten from the CLI reaching the open board,
 * the ↻ running the source once, the tap sheet, the `/yenile` deep link and its one-minute guard,
 * and a cold context (no cookie) landing on the sheet through the sign-in page. STUBBED in the
 * browser after that: a board with every face state, and the sync route's answers (running,
 * updated, failed again, unreachable).
 *
 *   npm run build && node scripts/verify/phone-insight-widgets.mjs
 * Screenshots: tmp/verify/phone-insight-widgets/*.png (+ OUT_DIR copies when set)
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-insights');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const LAB = join(PROJ, '_dream_context', 'lab');
const RUNS = join(SCRATCH, 'wau-runs.log');
const VALUES = join(SCRATCH, 'wau-values.json');
const SHOTS = join(REPO, 'tmp', 'verify', 'phone-insight-widgets');
const CLI = join(REPO, 'dist', 'index.js');
const OUT_DIR = process.env.OUT_DIR || null;
const PHONE_W = Number(process.env.PHONE_W) || 390;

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
const runs = () => (existsSync(RUNS) ? readFileSync(RUNS, 'utf-8').split('\n').filter(Boolean).length : 0);

function insight(slug, { title, category, render, unit, ttl = 1440, script, meaning }) {
  writeFileSync(join(LAB, 'insights', `${slug}.md`), [
    '---',
    `title: '${title}'`,
    'description: null',
    `category: ${category ?? 'null'}`,
    'group: null',
    `render: ${render}`,
    `unit: ${unit ?? 'null'}`,
    'source:',
    '  adapter: script',
    '  script:',
    `    file: scripts/${slug}.mjs`,
    'refresh:',
    `  ttl_minutes: ${ttl}`,
    'tweaks: []',
    'binding: null',
    'credentials_used: []',
    "created_at: '2026-12-12'",
    "updated_at: '2026-12-12'",
    '---',
    '## Meaning',
    '',
    meaning,
    '',
  ].join('\n'));
  writeFileSync(join(LAB, 'scripts', `${slug}.mjs`), script);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write('{}\\n');\n`);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone insight widget check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({
    v: 1, session: '11111111-2222-4333-8444-555555555555', enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: [],
  }));
  for (const d of ['insights', 'scripts']) mkdirSync(join(LAB, d), { recursive: true });
  writeFileSync(VALUES, JSON.stringify([180, 184, 150, 146, 138, 130, 130, 112, 116, 170, 178, 142, 126]));
  // Weekly points from a file this check rewrites; every run appends one line to RUNS.
  insight('haftalik-aktif-ogretmen', {
    title: 'Haftalık Aktif Öğretmen (WAU)', category: 'Growth', render: 'line', unit: 'öğretmen',
    meaning: 'Son 7 günde en az bir ders ya da ödev işlemi yapan öğretmen sayısı. Kuzey yıldızının sağlık göstergesi.',
    script: [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      'export default async function wau() {',
      `  appendFileSync(${JSON.stringify(RUNS)}, 'run\\n');`,
      `  const vs = JSON.parse(readFileSync(${JSON.stringify(VALUES)}, 'utf-8'));`,
      '  const end = Date.UTC(2026, 11, 7);',
      '  const points = vs.map((v, i) => ({ t: new Date(end - (vs.length - 1 - i) * 7 * 86400000).toISOString().slice(0, 10), v }));',
      "  return [{ name: 'wau', points }];",
      '}',
      '',
    ].join('\n'),
  });
  const simple = (name, vs) => [
    `export default async function s() {`,
    '  const end = Date.UTC(2026, 11, 7);',
    `  const vs = ${JSON.stringify(vs)};`,
    '  const points = vs.map((v, i) => ({ t: new Date(end - (vs.length - 1 - i) * 7 * 86400000).toISOString().slice(0, 10), v }));',
    `  return [{ name: '${name}', points }];`,
    '}',
    '',
  ].join('\n');
  insight('haftalik-aktif-ogretmen-yeni', { title: 'Haftalık Aktif Öğretmen (yeni)', category: 'Growth', render: 'line', unit: 'öğretmen', meaning: 'Yeni tanım.', script: simple('w', [400, 420, 485]) });
  insight('aktif-aboneler', { title: 'Aktif Aboneler (Paddle)', category: 'Revenue', render: 'line', unit: null, meaning: 'Aboneler.', script: simple('a', [70, 75, 79]) });
  insight('aktif-kurum', { title: 'Aktif Kurum', category: null, render: 'number', unit: null, meaning: 'Kurumlar.', script: simple('k', [6, 7, 8]) });
  insight('mrr', { title: 'MRR (Paddle)', category: 'Revenue', render: 'line', unit: '$', meaning: 'Aylık gelir.', script: simple('m', [1700, 1790, 1840, 1953]) });
  insight('cac', { title: 'CAC (USD)', category: 'Ads', render: 'number', unit: '$', meaning: 'Edinme maliyeti.', script: simple('c', [41, 39]) });
  const s = cli(['lab', 'sync', '--all', '--force-hard'], PROJ);
  if (s.status !== 0) throw new Error(`lab sync: ${s.stderr || s.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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
const shot = async (page, name, opts = {}) => {
  const p = join(SHOTS, `${name}.png`);
  // Let finite transitions (tab switch, theme) end so the picture is the settled screen.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 1500)),
  ]));
  await page.screenshot({ path: p, ...opts });
  if (OUT_DIR) { mkdirSync(OUT_DIR, { recursive: true }); copyFileSync(p, join(OUT_DIR, `${name}.png`)); }
  return p;
};
/** One face as its own picture: the board scrolls in its own box, so a page shot misses faces below its fold. */
const elShot = async (page, locator, name) => {
  // Centred: the floating tab bar covers the board's bottom edge.
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(250);
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 1500)),
  ]));
  const p = join(SHOTS, `${name}.png`);
  await locator.screenshot({ path: p });
  if (OUT_DIR) { mkdirSync(OUT_DIR, { recursive: true }); copyFileSync(p, join(OUT_DIR, `${name}.png`)); }
  return p;
};
const STATE_NAMES = ['', 'fresh-large', 'fresh-small', 'fresh-small-daily', 'stale', 'failing', 'never', 'manual-small', 'gone', 'hidden'];
const face = (page, n) => page.locator(`[data-testid="pg-wd-lab-${k(n)}"]`);
async function setTheme(page, theme) {
  await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
  await page.waitForTimeout(300);
}

// ─── The stubbed board: every face state (mockup-3, mockup-7) ────────────────────────────
const H = (over = {}) => ({
  render: 'line', title: 'Aktif Öğretmen (WAU)', unit: 'öğretmen', value: 126, prev: 142, granularity: 'weekly',
  points: [180, 184, 150, 146, 138, 130, 130, 112, 116, 170, 178, 142, 126], freshness: 'fresh', failing: false, ageMin: 12,
  manual: false, lastOkAt: new Date(Date.now() - 12 * 60_000).toISOString(), ...over,
});
const labItem = (key, size, h, over = {}) => ({
  source: 'dc', key, vault: 'proj', id: 'insight', title: h?.title ?? '', size, sizes: ['small', 'medium', 'large'], state: 'on',
  doc: null, image: null, fetchedAt: h?.lastOkAt ?? null, error: null, installed: false, every: 15,
  lab: h ? { slug: `s-${key}`, title: h.title, headline: h } : { slug: `s-${key}`, title: 'CAC (USD)', headline: null, gone: true }, ...over,
});
const k = (n) => `a${String(n).padStart(15, '0')}`;
const STATES_BOARD = { homeScreen: { dc: 'ok' }, items: [
  labItem(k(1), 'large', H({ title: 'Haftalık Aktif Öğretmen (WAU)' })),
  labItem(k(2), 'small', H()),
  labItem(k(3), 'small', H({ title: 'Uyku süresi', unit: 'saat', value: 7.6, prev: 6.7, granularity: 'daily', points: [6.5, 7.9, 6.8, 7.4, 6.6, 7.6] })),
  labItem(k(4), 'medium', H({ title: 'Marketing Harcaması', unit: '₺', value: 20924, prev: 19514, points: [15000, 17000, 16000, 19000, 19514, 20924], freshness: 'stale', ageMin: 3 * 1440 })),
  labItem(k(5), 'medium', H({ title: 'MRR (Paddle)', unit: '$', value: 1953, prev: 1840, points: [1600, 1700, 1790, 1840, 1953], freshness: 'stale', failing: true, lastOkAt: '2026-11-28T09:00:00Z' })),
  labItem(k(6), 'medium', H({ title: 'Mutfak bütçesi (haftalık)', value: null, prev: null, points: [], freshness: 'never', ageMin: null, lastOkAt: null })),
  labItem(k(7), 'small', H({ title: 'Kredi kalan', unit: '$', value: 355, prev: null, points: [], manual: true, freshness: 'stale', ageMin: 21 * 1440, lastOkAt: '2026-11-21T09:00:00Z' })),
  labItem(k(8), 'medium', null),
  { ...labItem(k(9), 'medium', null), vault: '', title: '', lab: { hidden: true } },
] };

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  report.check('scratch insights synced from the CLI (the wau script ran once)', runs() === 1, `runs=${runs()}`);
  // Two real unread Threads posts (THE posts writer, as phone-widgets.mjs does): the first board
  // seeds the Threads widget, so the insight lands beside it (insight-widget on cut b).
  const SEED = join(REPO, 'scripts', 'verify', 'phone-widgets-threads-seed.ts');
  for (const [title, text, minAgo, prio] of [['Build yeşil', 'tsc temiz, testler geçti.', 20, false], ['Widget çizimi hazır', 'Üç boyut çizildi, onayını bekliyor.', 10, true]]) {
    const input = { title, text, ...(prio ? { priority: 'priority' } : {}) };
    const r = spawnSync('npx', ['--yes', 'tsx', SEED, join(PROJ, '_dream_context'), '_super', JSON.stringify(input), String(minAgo)], { cwd: REPO, env: { ...process.env, HOME }, encoding: 'utf-8' });
    report.check(`Threads post seeded: ${title}`, r.status === 0, r.stderr || r.stdout);
  }
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const qr = (await mac(port, 'POST', 'qr')).json.url;

  browser = await chromium.launch();
  const phone = { ...devices['iPhone 13'], viewport: { width: PHONE_W, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' };
  const ctx = await browser.newContext(phone);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const syncs = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/lab\/sync$/.test(r.url())) syncs.push(r.postDataJSON()); });

  await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('the phone signed in', await until(async () => page.url().includes('vault='), 25000), page.url());
  await page.waitForTimeout(2000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  report.check('the glass phone face is on', await until(async () => (await page.evaluate(() => document.body.dataset.phoneGlass)) === 'phone', 15000));
  const origin = new URL(page.url()).origin;
  await page.locator('[data-testid="pg-tab-widgets"]').click();
  await until(async () => (await page.locator('[data-testid="pg-wd-board"], [data-testid="pg-wd-empty"]').count()) > 0, 10000);

  // ── IW-AC7: the picker, real server (one project: the project step is skipped)
  await page.locator('[data-testid="pg-wd-add"]').click();
  report.check('Add widget: the Insight row in the dreamcontext group', await until(async () => (await page.locator('[data-testid="pg-wg-row-insight"]').count()) === 1, 8000));
  await shot(page, 'picker-1-gallery-' + PHONE_W + '-dark');
  await page.locator('[data-testid="pg-wi-choose"]').click();
  report.check('one project: straight to its insights (no project step)', await until(async () => (await page.locator('[data-testid="pg-wi-insights"]').count()) === 1, 8000)
    && (await page.locator('[data-testid="pg-wi-projects"]').count()) === 0);
  report.check('the insights list reads the project\'s Lab (6 rows)', await until(async () => (await page.locator('[data-testid^="pg-wi-pick-"]').count()) === 6, 8000));
  await page.locator('[data-testid="pg-wi-search"]').fill('aktif');
  report.check('search "aktif" leaves 4', await until(async () => (await page.locator('[data-testid^="pg-wi-pick-"]').count()) === 4, 4000));
  await shot(page, 'picker-2-search-' + PHONE_W + '-dark');
  await page.locator('[data-testid="pg-wi-pick-haftalik-aktif-ogretmen"] [data-testid="pg-wi-add"]').click();
  report.check('+ Add: the row moves under Added, the sheet stays', await until(async () => (await page.locator('[data-testid="pg-wi-added"] [data-testid="pg-wi-pick-haftalik-aktif-ogretmen"]').count()) === 1, 8000)
    && (await page.locator('[data-testid="pg-wd-gallery"]').count()) === 1);
  await shot(page, 'picker-3-added-' + PHONE_W + '-dark');
  await page.locator('[data-testid="pg-wd-gallery-close"]').click();
  await page.waitForTimeout(700);
  const firstCell = () => page.evaluate(() => {
    const c = document.querySelector('[data-testid="pg-wd-board"] .pg-wd-cell');
    return c ? { id: c.dataset.testid, size: c.dataset.size, text: c.textContent } : null;
  });
  const top = await firstCell();
  report.check('the insight is on top of the board at medium', top?.id === 'pg-wd-dc-insight' && top?.size === 'medium' && /126/.test(top?.text ?? ''), JSON.stringify(top));
  await shot(page, 'board-added-' + PHONE_W + '-dark');
  const KEY = await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"] .pg-wd-lab')?.dataset.testid?.replace('pg-wd-lab-', '') ?? '');
  report.check('the board item carries a 16-hex source key', /^[0-9a-f]{16}$/.test(KEY), KEY);

  // ── Both kinds on one board (cut b): the real Threads widget beside the real insight
  const ids = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="pg-wd-board"] .pg-wd-cell')].map((c) => `${c.dataset.testid}:${c.dataset.size}`));
  report.check('the board holds the insight and the Threads widget (two unread posts)', await until(async () => {
    const l = await ids();
    return l.includes('pg-wd-dc-insight:medium') && l.includes('pg-wd-dc-threads:medium');
  }, 8000) && /2/.test(await page.locator('[data-testid="pg-wd-dc-threads"] .pg-th-badge').first().textContent().catch(() => '')), JSON.stringify(await ids()));
  await page.evaluate(() => document.querySelector('[data-testid="pg-wd-board"]')?.scrollIntoView({ block: 'start' }));
  await shot(page, 'together-medium-' + PHONE_W + '-dark');
  // Small and small: the two kinds share one row, as iOS puts two small widgets side by side.
  const size = (key, id, s) => page.evaluate(async ([k2, i2, s2]) => (await fetch('/api/widgets/size', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: k2, id: i2, size: s2 }) })).status, [key, id, s]);
  const THREADS_KEY = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="pg-wd-dc-threads"]');
    return c?.dataset.wkey?.split(':')[0] ?? '';
  });
  report.check('resize both to small through the real route', (await size(KEY, 'insight', 'small')) === 200 && (await size(THREADS_KEY, 'threads', 'small')) === 200, THREADS_KEY);
  report.check('the board follows: both small, side by side in one row', await until(async () => {
    const boxes = await page.evaluate(() => ['insight', 'threads'].map((id) => {
      const r = document.querySelector(`[data-testid="pg-wd-dc-${id}"]`)?.getBoundingClientRect();
      return r ? { top: Math.round(r.top), left: Math.round(r.left), size: document.querySelector(`[data-testid="pg-wd-dc-${id}"]`).dataset.size } : null;
    }));
    return boxes.every((b) => b && b.size === 'small') && boxes[0].top === boxes[1].top && boxes[0].left !== boxes[1].left;
  }, 10000), JSON.stringify(await ids()));
  await shot(page, 'together-small-' + PHONE_W + '-dark');
  await setTheme(page, 'light');
  await shot(page, 'together-small-' + PHONE_W + '-light');
  await setTheme(page, 'dark');
  // Back to medium for the rest of the run (the steps below expect the insight's medium face).
  report.check('back to medium', (await size(KEY, 'insight', 'medium')) === 200 && (await size(THREADS_KEY, 'threads', 'medium')) === 200);
  await until(async () => (await ids()).includes('pg-wd-dc-insight:medium'), 8000);

  // ── IW-AC8: the cache rewritten from the CLI reaches the open board, no reload, no phone timer
  const navs = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs.push(f.url()); });
  writeFileSync(VALUES, JSON.stringify([180, 184, 150, 146, 138, 130, 130, 112, 116, 170, 178, 142, 131]));
  const before = runs();
  const cs = cli(['lab', 'sync', 'haftalik-aktif-ogretmen', '--force-hard'], PROJ);
  report.check('CLI sync rewrote the cache', cs.status === 0 && runs() === before + 1, cs.stderr || cs.stdout);
  const value = async () => (await page.locator(`[data-testid="pg-wd-lab-${KEY}"] [data-testid="pg-wd-lab-value"]`).textContent().catch(() => '')) ?? '';
  report.check('live: the open board shows 131 after the CLI sync, no reload', await until(async () => (await value()) === '131', 20000) && navs.length === 0, JSON.stringify({ v: await value(), navs }));
  await elShot(page, page.locator(`[data-testid="pg-wd-lab-${KEY}"]`), 'live-131-' + PHONE_W + '-dark');

  // ── IW-AC11 (real): ↻ runs the source once, the line says so, the number comes from the re-read
  writeFileSync(VALUES, JSON.stringify([180, 184, 150, 146, 138, 130, 130, 112, 116, 170, 178, 131, 140]));
  const r0 = runs();
  const s0 = syncs.length;
  await page.locator(`[data-testid="pg-wd-lab-${KEY}"] [data-testid="pg-wd-rf"]`).click();
  report.check('↻: exactly one POST /api/lab/sync {slug, force:"user"}', await until(async () => syncs.length === s0 + 1, 4000)
    && JSON.stringify(syncs[s0]) === JSON.stringify({ slug: 'haftalik-aktif-ogretmen', force: 'user' }), JSON.stringify(syncs.slice(s0)));
  const foot = async () => (await page.locator(`[data-testid="pg-wd-lab-${KEY}"] [data-testid="pg-wd-lab-foot"]`).textContent().catch(() => '')) ?? '';
  report.check('↻: the source ran once and the face says it updated, showing 140', await until(async () => runs() === r0 + 1 && /pdated|güncellendi/.test(await foot()) && (await value()) === '140', 15000), JSON.stringify({ runs: runs() - r0, foot: await foot(), v: await value() }));
  report.check('↻ did not open the sheet or the menu', (await page.locator('[data-testid="pg-wi-sheet"], [data-testid="pg-wd-menu"]').count()) === 0);
  await shot(page, 'refresh-updated-real-' + PHONE_W + '-dark');

  // ── IW-AC9: the tap sheet (mockup-5)
  await page.waitForTimeout(4500);
  await page.locator(`[data-testid="pg-wd-lab-${KEY}"] .pg-wd-lab-title`).click();
  report.check('tap: the sheet opens with the Lab chart and the meaning', await until(async () => (await page.locator('[data-testid="pg-wi-sheet"]').count()) === 1
    && (await page.locator('[data-testid="pg-wi-meaning"]').count()) === 1, 8000));
  await page.waitForTimeout(1200);
  await shot(page, 'sheet-' + PHONE_W + '-dark');
  await setTheme(page, 'light');
  await shot(page, 'sheet-' + PHONE_W + '-light');
  await setTheme(page, 'dark');
  await page.locator('[data-testid="pg-wi-close"]').click();
  await page.waitForTimeout(600);

  // ── IW-AC12: the deep link with /yenile: the sheet, one refresh; again within a minute: none
  const s1 = syncs.length;
  await page.evaluate((h) => { window.location.hash = h; }, `#widgets/insight/${KEY}/yenile`);
  report.check('deep link: the sheet opens and one refresh starts', await until(async () => (await page.locator('[data-testid="pg-wi-sheet"]').count()) === 1 && syncs.length === s1 + 1, 8000)
    && (await page.locator('[data-testid="pg-wi-home-note"]').count()) === 1, JSON.stringify({ syncs: syncs.length - s1 }));
  report.check('deep link: the hash leaves the address', await until(async () => !(await page.evaluate(() => location.hash)), 3000));
  await page.waitForTimeout(1500);
  await shot(page, 'deeplink-sheet-' + PHONE_W + '-dark');
  await page.locator('[data-testid="pg-wi-close"]').click();
  await page.waitForTimeout(600);
  await page.evaluate((h) => { window.location.hash = h; }, `#widgets/insight/${KEY}/yenile`);
  await until(async () => (await page.locator('[data-testid="pg-wi-sheet"]').count()) === 1, 6000);
  await page.waitForTimeout(1500);
  report.check('deep link again within 60 s: the sheet, no second refresh', syncs.length === s1 + 1, JSON.stringify({ syncs: syncs.length - s1 }));
  await page.locator('[data-testid="pg-wi-close"]').click();
  await page.waitForTimeout(600);
  await page.evaluate(() => { window.location.hash = '#widgets/insight/ffffffffffffffff/yenile'; });
  await page.waitForTimeout(1500);
  report.check('deep link with a key not on this board: nothing opens, nothing runs', (await page.locator('[data-testid="pg-wi-sheet"]').count()) === 0 && syncs.length === s1 + 1);

  // ── IW-AC12: cold context (no cookie): sign-in, then the same sheet and exactly one refresh
  {
    const cold = await browser.newContext(phone);
    const cp = await cold.newPage();
    cp.on('pageerror', (e) => errors.push(`cold pageerror: ${String(e).slice(0, 200)}`));
    const coldSyncs = [];
    cp.on('request', (r) => { if (r.method() === 'POST' && /\/api\/lab\/sync$/.test(r.url())) coldSyncs.push(r.postDataJSON()); });
    const bare = await cp.goto(`${origin}/#widgets/insight/${KEY}/yenile`, { waitUntil: 'domcontentloaded' });
    const onLogin = await until(async () => /\/login/.test(cp.url()) || (await cp.locator('#p').count()) === 1, 10000);
    report.check('cold: no session lands on the sign-in page with the hash kept', onLogin && /#widgets\/insight\//.test(cp.url()), JSON.stringify({ url: cp.url(), status: bare?.status() }));
    await cold.close();
    // Signing in: the QR's sign-in page is the same page script (landed()); the link's hash rides it.
    const cold2 = await browser.newContext(phone);
    const cq = await cold2.newPage();
    cq.on('pageerror', (e) => errors.push(`cold pageerror: ${String(e).slice(0, 200)}`));
    const c2 = [];
    cq.on('request', (r) => { if (r.method() === 'POST' && /\/api\/lab\/sync$/.test(r.url())) c2.push(r.postDataJSON()); });
    const qr2 = (await mac(port, 'POST', 'qr')).json.url;
    await cq.goto(`${qr2}#widgets/insight/${KEY}/yenile`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check('cold: after sign-in the same sheet opens and exactly one refresh starts', await until(async () => (await cq.locator('[data-testid="pg-wi-sheet"]').count()) === 1 && c2.length === 1, 30000), JSON.stringify({ url: cq.url(), syncs: c2.length }));
    await cq.waitForTimeout(2000);
    report.check('cold: still exactly one refresh', c2.length === 1, String(c2.length));
    await shot(cq, 'cold-signin-sheet-' + PHONE_W + '-dark');
    await cold2.close();
  }

  // ── IW-AC6: every face state (stubbed board), dark and light (mockup-3)
  await page.route(/\/api\/widgets\/board(\?|$)/, (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STATES_BOARD) }) : route.continue()));
  await page.route(/\/api\/lab\/[^/]+$/, (route) => (route.request().method() === 'GET' && !/\/api\/lab\/sync/.test(route.request().url())
    ? route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' }) : route.continue()));
  await page.waitForTimeout(5300);
  // Cut b keeps a tab's page mounted across switches (no re-read on a switch): a reload reads the
  // stubbed board; the Widgets tab is kept in the session.
  await page.reload({ waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  if (!(await page.locator('[data-testid="pg-wd-board"]').count())) await page.locator('[data-testid="pg-tab-widgets"]').click().catch(() => {});
  report.check('states board drawn', await until(async () => (await page.locator('.pg-wd-lab').count()) === 9, 8000));
  const faces = await page.evaluate(() => [...document.querySelectorAll('.pg-wd-lab')].map((c) => ({
    key: c.dataset.testid.slice(-2), size: c.dataset.size, rf: c.querySelector('.pg-wd-rf')?.dataset.tone ?? null, foot: c.querySelector('.pg-wd-foot')?.textContent ?? '',
  })));
  const f = (n) => faces.find((x) => x.key === String(n).padStart(2, '0'));
  report.check('fresh small: no ↻; fresh medium/large: quiet ↻', f(2)?.rf === null && f(1)?.rf === 'quiet', JSON.stringify([f(1), f(2)]));
  report.check('stale: amber ↻ and an amber "updated 3 d ago"', f(4)?.rf === 'warn' && /3/.test(f(4)?.foot ?? ''), JSON.stringify(f(4)));
  report.check('failing: amber ↻, last data date, no error text', f(5)?.rf === 'warn' && /28/.test(f(5)?.foot ?? ''), JSON.stringify(f(5)));
  report.check('never synced: amber ↻; manual small: quiet ↻', f(6)?.rf === 'warn' && f(7)?.rf === 'quiet', JSON.stringify([f(6), f(7)]));
  report.check('gone and hidden: no ↻', f(8)?.rf === null && f(9)?.rf === null, JSON.stringify([f(8), f(9)]));
  report.check('hidden: no project name on the card', !/\bproj\b/.test((await page.locator(`[data-testid="pg-wd-lab-${k(9)}"]`).textContent()) ?? ''));
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    for (let n = 1; n <= 9; n++) await elShot(page, face(page, n), `states-${n}-${STATE_NAMES[n]}-${PHONE_W}-${theme}`);
  }
  await setTheme(page, 'dark');

  // ── IW-AC11 (stubbed answers, mockup-7): running, updated, failed again, unreachable
  let mode = 'ok';
  await page.route(/\/api\/lab\/sync$/, async (route) => {
    if (mode === 'slow') { await sleep(6000); STATES_BOARD.items[3].lab.headline = { ...STATES_BOARD.items[3].lab.headline, freshness: 'fresh', ageMin: 0 }; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ slug: `s-${k(4)}`, status: 'ok' }], failed: [] }) }); }
    if (mode === 'failed') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ slug: `s-${k(5)}`, status: 'failed', error: 'HTTP 401 Unauthorized secret' }], failed: [{ slug: `s-${k(5)}`, status: 'failed', error: 'HTTP 401 Unauthorized secret' }] }) });
    return route.abort();
  });
  const rf = (n) => page.locator(`[data-testid="pg-wd-lab-${k(n)}"] [data-testid="pg-wd-rf"]`);
  const footOf = async (n) => (await page.locator(`[data-testid="pg-wd-lab-${k(n)}"] .pg-wd-foot`).textContent()) ?? '';
  mode = 'slow';
  await rf(4).click();
  report.check('running: spinner, disabled, "Refreshing…"', await until(async () => (await rf(4).getAttribute('data-state')) === 'running' && (await rf(4).isDisabled()) && /efresh|enileniyor/.test(await footOf(4)), 2000));
  await rf(4).click({ force: true }).catch(() => {});
  await elShot(page, face(page, 4), 'refresh-running-' + PHONE_W + '-dark');
  await setTheme(page, 'light');
  report.check('running: still running for the light picture', (await rf(4).getAttribute('data-state')) === 'running');
  await elShot(page, face(page, 4), 'refresh-running-' + PHONE_W + '-light');
  await setTheme(page, 'dark');
  report.check('updated: the green line', await until(async () => /pdated|güncellendi/.test(await footOf(4)) && (await rf(4).getAttribute('data-state')) === 'ok', 10000), await footOf(4));
  report.check('updated: the re-read board turns the ↻ quiet', await until(async () => (await rf(4).getAttribute('data-tone')) === 'quiet', 8000), String(await rf(4).getAttribute('data-tone')));
  await elShot(page, face(page, 4), 'refresh-updated-' + PHONE_W + '-dark');
  await setTheme(page, 'light');
  await elShot(page, face(page, 4), 'refresh-updated-' + PHONE_W + '-light');
  await setTheme(page, 'dark');
  mode = 'failed';
  await rf(5).click();
  report.check('failed again: the amber line with the last data date, never the error text', await until(async () => /again|Yine/.test(await footOf(5)), 4000)
    && !/401|Unauthorized|secret/.test((await page.locator('[data-testid="pg-wd-board"]').innerHTML())), await footOf(5));
  mode = 'abort';
  await rf(1).click();
  report.check('unreachable: "Can\'t reach the Mac"', await until(async () => /reach|ulaşılamıyor/.test(await footOf(1)), 4000), await footOf(1));
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    await elShot(page, face(page, 5), `refresh-failed-${PHONE_W}-${theme}`);
    await elShot(page, face(page, 1), `refresh-unreachable-${PHONE_W}-${theme}`);
  }
  await setTheme(page, 'dark');

  // ── IW-AC6: Mac asleep (mockup-3): the phone's link check gets no answer; every insight face
  // keeps its value, dims, and its foot reads "Mac asleep".
  const PHONE_LINK = /\/api\/handsfree\/phone(\?|$)/;
  await page.route(PHONE_LINK, (route) => route.abort());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const wau = page.locator(`[data-testid="pg-wd-lab-${k(1)}"]`);
  report.check('asleep: an insight face keeps its value, dims, and reads amber "Can\'t reach the Mac · last HH:MM"', await until(async () => /reach the Mac · last \d{2}:\d{2}/.test((await wau.locator('.pg-wd-foot').textContent()) ?? '')
    && (await wau.locator('.pg-wd-foot').getAttribute('data-tone')) === 'warn'
    && (await wau.getAttribute('data-dim')) === 'true' && /126/.test((await wau.locator('[data-testid="pg-wd-lab-value"]').textContent()) ?? ''), 10000),
  (await wau.textContent())?.slice(0, 160));
  const oldFoot = (await face(page, 5).locator('.pg-wd-foot').textContent()) ?? '';
  report.check('asleep: a face with days-old data still names the last read from the Mac, not its data date', /last \d{2}:\d{2}/.test(oldFoot) && !/28 Nov|Nov 28|28 Kas/.test(oldFoot), oldFoot);
  await elShot(page, face(page, 5), 'asleep-old-data-' + PHONE_W + '-dark');
  await elShot(page, wau, 'asleep-' + PHONE_W + '-dark');
  await setTheme(page, 'light');
  await elShot(page, wau, 'asleep-' + PHONE_W + '-light');
  await setTheme(page, 'dark');
  await page.unroute(PHONE_LINK);

  const real = errors.filter((e) => !/Failed to load resource|ERR_FAILED|net::/.test(e));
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
