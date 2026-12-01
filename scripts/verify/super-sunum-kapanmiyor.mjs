#!/usr/bin/env node
/**
 * verify:super-sunum-kapanmiyor — a presentation tab on the Super page closes, whatever path
 * (owner 2026-11-29, screen recording: "bu sunum ekranında kapanmama durumu olabiliyor": the tab
 * "Kurulum videosu: eski / yeni" carried the waiting dot, its × went to Today but the tab stayed,
 * a click opened it again, the next × the same).
 *
 * The REAL dashboard (this worktree's `dist/`) in Chromium, a stand-in `claude` as the Super, a
 * scratch HOME; a fictional shop. The Super presents three pictures, then a fourth while the first
 * set is on screen (it waits in the queue: the recording's state). Then each close path, each from
 * a fresh state:
 *  P1  × on the waiting tab: the tab leaves and stays gone, the record's queue loses it;
 *  P2  click the waiting tab (it opens), then × on it: the tab leaves and never returns;
 *  P3  × on the presentation on screen: the waiting one opens, its × closes it too;
 *  P4  ⌘W on the shown tab, Esc on the stage;
 *  P5  the Super presents the same picture again after his close: the server keeps it closed;
 *  each state shot in dark and light, phone width once; zero page errors and console errors.
 *
 *   dreamcontext builder heavy -- node scripts/verify/super-sunum-kapanmiyor.mjs [outDir]
 *
 * Output: tmp/super/sunum-kapanmiyor/<SHOT_TAG or pid>/ (or outDir).
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, readNd, superStandin, toMainStage, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const SCRATCH = join(tmpdir(), `dc-verify-sunum-kapanmiyor-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'dukkan';
const PROJ = join(SCRATCH, VAULT);
const REPORTS = join(SCRATCH, 'reports.ndjson');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super', 'sunum-kapanmiyor', process.env.SHOT_TAG || String(process.pid)));
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

/** A solid-colour PNG (w x h), no dependency. */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// The Super's turns: SET-A presents three pictures, SET-B one more (it waits behind A), AGAIN-B
// presents B again (the Super repeating itself after his close).
const MAIN = `
  const t = text.trim();
  const id = (r) => { try { return JSON.parse(r.out.slice(r.out.indexOf('{'))).container.id; } catch { return ''; } };
  if (/^SET-A/.test(t)) {
    const r = cli('super', 'open', 'image', 'pics/odeme-once.png', 'pics/odeme-sonra.png', 'pics/tahta.png', '--titles', 'Grup ödemesi: önce|Grup ödemesi: sonra|Tahta: ders detayı', '--present');
    report({ kind: 'set-a', out: r.out.slice(0, 600) });
    return 'Grup ödemesi sahnede.';
  }
  if (/^SET-B/.test(t)) {
    const r = cli('super', 'open', 'image', 'video/kurulum.png', '--title', 'Kurulum videosu: eski / yeni', '--present', '--no-group');
    report({ kind: 'set-b', out: r.out.slice(0, 600) });
    return 'Kurulum sırada.';
  }
  if (/^AGAIN-B/.test(t)) {
    const r = cli('super', 'open', 'image', 'video/kurulum.png', '--title', 'Kurulum videosu: eski / yeni', '--present', '--no-group');
    report({ kind: 'again-b', out: r.out.slice(0, 600) });
    return 'Kurulum yine.';
  }
  return 'Tamam.';
`;

let pass = 0;
const fails = [];
const ok = (label, cond, detail) => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ''}`); }
  return !!cond;
};

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'pics'), join(PROJ, 'video'), OUT]) mkdirSync(d, { recursive: true });
  const pics = { 'odeme-once': [199, 210, 230], 'odeme-sonra': [255, 184, 140], tahta: [127, 224, 192], kurulum: [255, 120, 60] };
  for (const [name, rgb] of Object.entries(pics)) writeFileSync(join(PROJ, name === 'kurulum' ? 'video' : 'pics', `${name}.png`), png(640, 420, rgb));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...cleanEnv(HOME), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
  srv.stdin.write(`${KEY}\n`);
  for (const end = Date.now() + 60_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('dashboard server did not come up');
}

const record = () => JSON.parse(readFileSync(RECORD, 'utf-8'));
const waiting = () => (record().presentQueue?.items ?? []).map((i) => i.cards.length);

let n = 0;
async function shot(page, label) {
  n += 1;
  const name = `${String(n).padStart(2, '0')}-${label}`;
  await page.mouse.move(5, 5);
  for (const scheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(OUT, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  console.log(`  shot ${name}`);
}

async function say(page, text) {
  const box = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
  await box.fill(text);
  await page.keyboard.press('Enter');
}

/** The tab row as he sees it: name, waiting dot, selected. */
const row = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid="super-page-tab"]')]
  .filter((el) => el.getBoundingClientRect().width > 0)
  .map((el) => ({ name: el.querySelector('.super-page-tab-name')?.textContent ?? '', queued: el.dataset.queued === 'true', dot: !!el.querySelector('[data-testid="super-page-tab-dot"]'), sel: el.getAttribute('aria-selected') === 'true' })));
const tabFor = (page, re) => page.locator('[data-testid="super-page-tab"]:visible').filter({ hasText: re }).first();
const closeFor = (page, re) => page.locator('.super-page-tabwrap').filter({ has: page.locator('[data-testid="super-page-tab"]', { hasText: re }) }).locator('[data-testid="super-page-tab-close"]').first();
const KUR = /Kurulum/;
const GRUP = /Grup ödemesi|Tahta/;
const noTab = async (page, re) => !(await row(page)).some((t) => re.test(t.name));
const describe = async (page) => JSON.stringify({ row: await row(page), view: record().view, queue: record().presentQueue });

/** A fresh state: nothing presented, then A on screen and B waiting. */
async function fresh(page, label) {
  await page.evaluate(async () => fetch('/api/super/layout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view: { mode: 'float' }, queue: undefined }) }));
  const q = record().presentQueue?.items ?? [];
  if (q.length) await page.evaluate(async (item) => fetch('/api/super/layout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queue: { op: 'clear', item } }) }), q[0].id);
  const before = readNd(REPORTS).filter((r) => r.kind === 'set-b').length;
  await say(page, 'SET-A');
  await until(page, async () => record().view.mode === 'present' && (record().view.cards ?? []).length === 3, 30000);
  await page.waitForTimeout(800);
  await say(page, 'SET-B');
  const queued = await until(page, async () => readNd(REPORTS).filter((r) => r.kind === 'set-b').length > before && waiting().length === 2, 30000);
  ok(`${label}: A on screen, B waits (the recording's state)`, queued, JSON.stringify(record().presentQueue));
  await until(page, async () => (await row(page)).some((t) => KUR.test(t.name) && t.dot), 10000);
  await page.waitForTimeout(600);
}

async function main() {
  if (!existsSync(CLI)) { console.log('HARNESS: no dist/ (build first: dreamcontext builder heavy -- npm run build)'); process.exit(78); }
  setup();
  const port = await freePort();
  const srv = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  const errors = [];
  const pw = await import('playwright');
  const browser = await pw.chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`crash: ${String(e.message).slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Content Security Policy|favicon|ERR_BLOCKED|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text().slice(0, 200)); });
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('the Super page opens', await toMainStage(page));
    await until(page, async () => (await page.locator('[data-testid="super-page-tabs"]').count()) === 1, 20000);

    console.log('\n── P1 × on the waiting tab');
    await fresh(page, 'P1');
    await shot(page, 'p1-once');
    await closeFor(page, KUR).click();
    ok('P1: the waiting tab leaves', await until(page, () => noTab(page, KUR), 5000), await describe(page));
    await page.waitForTimeout(2500);
    ok('P1: it stays gone, the queue lost it, A is still on screen', await noTab(page, KUR) && waiting().length === 1 && (record().view.cards ?? []).length === 3, await describe(page));
    await shot(page, 'p1-sonra');

    console.log('\n── P2 click the waiting tab, then ×');
    await fresh(page, 'P2');
    await tabFor(page, KUR).click();
    ok('P2: the click opens it on screen (no waiting dot)', await until(page, async () => { const t = (await row(page)).find((x) => KUR.test(x.name)); return !!t && t.sel && !t.dot && (record().view.cards ?? []).length === 1; }, 8000), await describe(page));
    await shot(page, 'p2-acik');
    await closeFor(page, KUR).click();
    ok('P2: × takes the tab away', await until(page, () => noTab(page, KUR), 5000), await describe(page));
    await page.waitForTimeout(2500);
    ok('P2: it never comes back and the record does not show it', await noTab(page, KUR) && !(record().presentQueue?.items ?? []).some((i) => i.cards.length === 1) && !((record().view.cards ?? []).length === 1), await describe(page));
    await shot(page, 'p2-sonra');

    console.log('\n── P3 × on the shown A: B opens, then its ×');
    await fresh(page, 'P3');
    await closeFor(page, GRUP).click();
    ok('P3: closing A shows B', await until(page, async () => { const t = (await row(page)).find((x) => KUR.test(x.name)); return !!t && t.sel && !t.dot; }, 8000), await describe(page));
    await closeFor(page, KUR).click();
    await page.waitForTimeout(2500);
    ok('P3: B closes and stays closed, nothing waits', await noTab(page, KUR) && waiting().length === 0 && record().view.mode !== 'present', await describe(page));
    await shot(page, 'p3-sonra');

    console.log('\n── P4 ⌘W on the shown tab, Esc on the stage');
    await fresh(page, 'P4');
    await tabFor(page, KUR).click();
    await until(page, async () => (record().view.cards ?? []).length === 1, 8000);
    await page.locator('[data-testid="super-page-panel"]').click({ position: { x: 40, y: 200 } }).catch(() => {});
    await page.keyboard.press('Meta+w');
    await page.waitForTimeout(2000);
    ok('P4: ⌘W closes the shown tab', await noTab(page, KUR), await describe(page));
    await tabFor(page, GRUP).click().catch(() => {});
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(2000);
    ok('P4: Esc leaves the presentation on the record', record().view.mode !== 'present', await describe(page));
    await shot(page, 'p4-sonra');

    console.log('\n── P5 the Super presents B again after his close');
    await fresh(page, 'P5');
    await closeFor(page, KUR).click();
    await until(page, () => noTab(page, KUR), 5000);
    await page.waitForTimeout(1500);
    const before = readNd(REPORTS).filter((r) => r.kind === 'again-b').length;
    await say(page, 'AGAIN-B');
    await until(page, async () => readNd(REPORTS).filter((r) => r.kind === 'again-b').length > before, 30000);
    await page.waitForTimeout(2500);
    console.log('  after AGAIN-B:', await describe(page));
    await shot(page, 'p5-yeniden');

    console.log('\n── phone width');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1200);
    await shot(page, 'telefon');
    ok('no page or console errors', errors.length === 0, errors.slice(0, 6).join('\n'));
    await context.close();
  } catch (e) {
    fails.push(`crashed: ${e?.stack || e}`);
    console.log(`  ✗ crashed: ${e?.stack || e}`);
  } finally {
    await browser.close().catch(() => {});
    try { process.kill(-srv.pid, 'SIGTERM'); } catch { /* gone */ }
  }
  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${OUT}`);
  process.exit(fails.length === 0 ? 0 : 1);
}

await main();
