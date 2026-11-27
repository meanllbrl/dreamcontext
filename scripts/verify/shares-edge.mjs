#!/usr/bin/env node
/**
 * The board link's sleep copy (tahta-uyku-kopya, approved drawing frames 1-4), as the owner and
 * the guest see it, at 390 and 1440 px, light and dark.
 *
 * OWNER (frames 1-3): the board's Live link sheet on the Vite dev server, `/api/shares/edge` and
 * `/api/shares` answered per state (the connect's own logic is unit-tested on a fake Cloudflare):
 * not connected, the steps, a refused key, connected, the switch on, the open link's copy line,
 * the daily limit spent, a copy waiting to be deleted; and the open asks for the copy only when
 * connected and switched on.
 *
 * GUEST (frame 4): ./lib/edge-harness.ts deploys the REAL viewer build into a fake Cloudflare,
 * publishes a REAL board through the copy keeper, and serves the test build of the Worker on
 * localhost. The browser opens /k/<token> with the board's origin live (redirect to it),
 * stopped, hung (the 3 s probe) and answering 530 (cloudflared gone): the copy in view mode, the
 * chip, no token left in the address; the password door; and the copy going back to live by
 * itself once the origin answers again.
 *
 *   npm run build:dashboard   (once: the guest viewer is the build's share.html)
 *   dreamcontext builder heavy -- node scripts/verify/shares-edge.mjs [--owner-only]
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
if (!existsSync(join(REPO, 'dashboard', 'dist', 'share.html'))) {
  console.log('HARNESS: no dashboard/dist/share.html; build it first: dreamcontext builder heavy -- npm run build:dashboard');
  process.exit(78);
}
const app = await openApp({ suite: 'shares-edge' });
const TSX = ['npx', ['--yes', 'tsx']];
const dc = (...args) => spawnSync(TSX[0], [...TSX[1], join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8' });

// ─── OWNER: frames 1-3 ──────────────────────────────────────────────────────────────────────
const DESKTOP_FLAG = `window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const theme = (t) => () => `localStorage.setItem('dreamcontext-theme', '${t}');${DESKTOP_FLAG}`;
const DAY = new Date().toISOString().slice(0, 10);
const OFF = { connected: false, protected: true, usage: { writes: 0, day: DAY }, pendingRevokes: [] };
const ON = { connected: true, protected: true, account: { name: 'Mehmet' }, address: 'https://dreamcontext-share.dc-k3m9qa.workers.dev', version: '0.41.24', usage: { writes: 42, day: DAY }, pendingRevokes: [] };
const savedAt = Date.now() - 3 * 60_000;
const boardRow = (over) => ({
  id: 'sh_board', kind: 'board', vault: 'proj', slug: 'control-panel', name: 'Control Panel', state: 'open', stage: null, people: 1,
  password: false, ai: false, access: 'view', guests: [], openedAt: new Date(Date.now() - 4 * 60_000).toISOString(), ...over,
});
const REVEAL = { link: 'https://dreamcontext-share.dc-k3m9qa.workers.dev/k/6f1c2a9e0b7d4e3f8a5c1b2d9e0f7a6c', password: null };

/** Answers the sheet's routes for one state; returns the POST /api/shares bodies it saw. */
async function fix(page, { edge, rows = [], connect = null }) {
  const opened = [];
  let status = edge;
  await page.route(/\/api\/shares\/edge(\?.*)?$/, (route) => route.fulfill({ json: status }));
  await page.route(/\/api\/shares\/edge\/connect(\?.*)?$/, (route) => {
    if (connect?.error) return route.fulfill({ status: 400, json: { error: connect.error } });
    status = connect?.status ?? ON;
    return route.fulfill({ json: status });
  });
  await page.route(/\/api\/shares(\?.*)?$/, (route) => {
    if (route.request().method() === 'POST') {
      opened.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...boardRow({ state: 'starting', stage: 'copy', people: 0 }), existing: false } });
    }
    return route.fulfill({ json: { shares: rows } });
  });
  await page.route('**/api/shares/*/reveal', (route) => route.fulfill({ json: REVEAL }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  return opened;
}

async function openBoardSheet(page) {
  // The shell's top bar names its pages in text at every width (2026-11 shell).
  await page.getByText('Whiteboard', { exact: true }).first().click({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  await page.locator('[data-testid="live-share-board"]').first().click({ timeout: 15_000 });
  await page.waitForTimeout(1000);
}

const seen = async (page, sel) => page.locator(sel).first().waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false);
const step = (where, fn) => async (page, w) => { try { await fn(page, w, `${where}@${w.name}`); } catch (err) { app.findings.push(`${where}@${w.name}: ${err instanceof Error ? err.message.split('\n')[0] : err}`); } };
const must = (ok, what) => { if (!ok) app.findings.push(what); };

const OWNER = {
  'f1-off': { edge: OFF, act: async (page, where) => must(await seen(page, '[data-testid="edge-row"][data-state="off"]'), `${where}: no Connect row`) },
  'f2-steps': {
    edge: OFF,
    act: async (page, where) => {
      await page.locator('[data-testid="edge-connect-open"]').click();
      must(await seen(page, '#live-edge-key[type="password"]'), `${where}: no password-type key field`);
      must(await seen(page, 'text=Create a key on Cloudflare'), `${where}: no step 1`);
    },
  },
  'f2-refused': {
    edge: OFF, connect: { error: 'token_scope' },
    act: async (page, where) => {
      await page.locator('[data-testid="edge-connect-open"]').click();
      await page.locator('#live-edge-key').fill('cf_wrong_scope_0123456789abcdefABCDEF0123');
      await page.locator('[data-testid="edge-connect"]').click();
      must(await seen(page, '[data-testid="edge-error"]'), `${where}: a refused key shows no line`);
    },
  },
  'f2-connected': {
    edge: OFF,
    act: async (page, where) => {
      await page.locator('[data-testid="edge-connect-open"]').click();
      await page.locator('#live-edge-key').fill('cf_good_key_0123456789abcdefABCDEF012345');
      await page.locator('[data-testid="edge-connect"]').click();
      must(await seen(page, '[data-testid="edge-account"]'), `${where}: no account line after connecting`);
      const html = await page.content();
      must(!html.includes('cf_good_key_'), `${where}: the key is still on the page after connecting`);
    },
  },
  'f2-on-open': {
    edge: ON, opens: true,
    act: async (page, where, opened) => {
      must(await seen(page, '[data-testid="edge-row"][data-state="connected"]'), `${where}: no connected row`);
      await page.getByRole('button', { name: 'Open link' }).first().click({ timeout: 10_000 });
      await page.waitForTimeout(800);
      must(opened.length === 1 && opened[0].copy === true, `${where}: the open did not ask for the copy: ${JSON.stringify(opened)}`);
    },
  },
  'f1-off-open': {
    edge: OFF, opens: true,
    act: async (page, where, opened) => {
      await page.getByRole('button', { name: 'Open link' }).first().click({ timeout: 10_000 });
      await page.waitForTimeout(800);
      must(opened.length === 1 && opened[0].copy === false, `${where}: a share without a connection asked for a copy: ${JSON.stringify(opened)}`);
    },
  },
  'f3-ok': { edge: ON, rows: [boardRow({ copy: { on: true, state: 'ok', savedAt } })], act: async (page, where) => must(await seen(page, '[data-testid="edge-open"][data-state="ok"]'), `${where}: no copy line on the open link`) },
  'f3-limit': { edge: { ...ON, lastError: 'edge_exhausted' }, rows: [boardRow({ copy: { on: true, state: 'fallback', error: 'edge_exhausted' } })], act: async (page, where) => must(await seen(page, '[data-testid="edge-open"][data-state="fallback"]'), `${where}: no fallback line`) },
  'f2-pending': { edge: { ...ON, pendingRevokes: [{ board: 'Control Panel', since: Date.now() - 60_000 }] }, act: async (page, where) => must(await seen(page, '[data-testid="edge-pending"]'), `${where}: no pending-delete line`) },
};

try {
  for (const t of ['light', 'dark']) {
    for (const [name, s] of Object.entries(OWNER)) {
      await app.look('/?vault=proj', step(`${name}-${t}`, async (page, w, where) => {
        const opened = await fix(page, s);
        await openBoardSheet(page);
        await s.act(page, where, opened);
        await page.waitForTimeout(400);
      }), { name: `owner-${name}-${t}`, init: theme(t) });
    }
  }
} catch (err) {
  app.findings.push(`owner: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
}

// ─── GUEST: frame 4 through the Worker ───────────────────────────────────────────────────────
// `--owner-only`: just the owner's frames (a quick rerun while building them).
if (process.argv.includes('--owner-only')) process.exit(await app.finish());
const made = dc('whiteboard', 'create', 'Lansman akışı', '--json');
const slug = (() => { try { return JSON.parse(made.stdout.slice(made.stdout.indexOf('{'))).slug; } catch { return 'lansman-akisi'; } })();
must(dc('whiteboard', 'add', slug, 'note', '--title', 'Reklam', '--text', 'Reklam metni hazır').status === 0, 'guest: board note not added');
const picture = join(app.proj, 'pic.png');
copyFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png'), picture);
must(dc('whiteboard', 'add', slug, 'image', '--file', picture).status === 0, 'guest: board picture not added');

const ready = join(app.shots, 'edge-ready.json');
rmSync(ready, { force: true });
const harness = spawn(TSX[0], [...TSX[1], join(REPO, 'scripts', 'verify', 'lib', 'edge-harness.ts')], {
  cwd: REPO, env: { ...process.env, HOME: app.home, EDGE_CTX: join(app.proj, '_dream_context'), EDGE_SLUG: slug, EDGE_OUT: ready }, stdio: ['ignore', 'inherit', 'inherit'], detached: true,
});
const stopHarness = () => { try { process.kill(-harness.pid, 'SIGTERM'); } catch { /* gone */ } };
process.once('exit', stopHarness);
for (let i = 0; i < 240 && !existsSync(ready) && harness.exitCode == null; i++) await new Promise((r) => setTimeout(r, 500));
if (!existsSync(ready)) {
  app.findings.push(`guest: the edge harness never came up (exit ${harness.exitCode})`);
} else {
  const h = JSON.parse(readFileSync(ready, 'utf8'));
  const setMode = (m) => fetch(`${h.ctl}/mode?m=${m}`).then((r) => r.text());
  const browser = await chromium.launch();
  const WIDTHS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }];
  const shots = join(app.shots, 'guest');
  mkdirSync(shots, { recursive: true });
  /** A fresh guest tab; every console error and failed request is a finding (the copy's CSP included). */
  async function guest(w, scheme, where) {
    const context = await browser.newContext({ viewport: { width: w.width, height: w.height }, colorScheme: scheme });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') app.findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => app.findings.push(`${where} crash: ${String(e.message).slice(0, 200)}`));
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) app.findings.push(`${where} ${r.status()}: ${new URL(r.url()).pathname}`); });
    return { context, page };
  }
  const onCopy = async (page) => page.waitForURL(/\/c\/[0-9a-f]{32}\/$/, { timeout: 10_000 }).then(() => true, () => false);
  const chip = async (page) => page.getByText(/son hâl/i).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
  try {
    console.log(`guest: ${h.assets} viewer files deployed (${h.deployed})`);
    // Live: the door hands the guest to the Mac.
    await setMode('live');
    {
      const w = WIDTHS[1];
      const { context, page } = await guest(w, 'light', 'guest-live');
      await page.goto(`${h.worker}/k/${h.open.token}`, { waitUntil: 'domcontentloaded' });
      must(page.url().startsWith(h.origin) && await seen(page, '[data-live]'), `guest-live: the door did not hand the guest to the live origin (at ${page.url()})`);
      await context.close();
    }
    // The Mac gone three ways: the copy each time, the hung one within the 3 s probe.
    for (const m of ['down', 'hang', '530']) {
      await setMode(m);
      const w = WIDTHS[1];
      const { context, page } = await guest(w, 'light', `guest-${m}`);
      const t0 = Date.now();
      await page.goto(`${h.worker}/k/${h.open.token}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      must(await onCopy(page), `guest-${m}: not on the copy (at ${page.url()})`);
      const took = Date.now() - t0;
      if (m === 'hang') must(took < 6_000, `guest-hang: the copy took ${took} ms behind a hung origin`);
      must(await chip(page), `guest-${m}: no "son hâl" chip`);
      must(!page.url().includes('#t='), `guest-${m}: the token stayed in the address`);
      console.log(`guest-${m}: copy in ${took} ms`);
      await context.close();
    }
    // Frame 4, both widths and schemes.
    await setMode('down');
    for (const scheme of ['light', 'dark']) {
      for (const w of WIDTHS) {
        const where = `guest-copy-${scheme}@${w.name}`;
        const { context, page } = await guest(w, scheme, where);
        await page.goto(`${h.worker}/k/${h.open.token}`, { waitUntil: 'domcontentloaded' });
        must(await onCopy(page) && await chip(page), `${where}: the copy did not draw`);
        await page.waitForTimeout(2500);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 1) app.findings.push(`${where} overflows sideways by ${over}px`);
        const file = join(shots, `frame4-${scheme}-${w.name}.png`);
        await page.screenshot({ path: file });
        app.taken.push(file);
        await context.close();
      }
    }
    // The password door: a wrong password says so, the right one opens the copy.
    {
      const w = WIDTHS[0];
      const { context, page } = await guest(w, 'light', 'guest-password');
      await page.goto(`${h.worker}/k/${h.locked.token}`, { waitUntil: 'domcontentloaded' });
      must(await seen(page, 'input[name="password"]'), 'guest-password: no password door');
      let file = join(shots, 'door-password-phone.png');
      await page.screenshot({ path: file }); app.taken.push(file);
      await page.fill('input[name="password"]', 'yanlis-sifre');
      await page.click('button[type="submit"]');
      must(await seen(page, 'text=Şifre yanlış.'), 'guest-password: a wrong password says nothing');
      await page.fill('input[name="password"]', h.locked.password);
      await page.click('button[type="submit"]');
      must(await onCopy(page) && await chip(page), 'guest-password: the right password did not open the copy');
      file = join(shots, 'door-password-open-phone.png');
      await page.screenshot({ path: file }); app.taken.push(file);
      await context.close();
    }
    // Back to live by itself: the copy's alive poll (30 s) sends the guest through the door to the Mac.
    {
      const w = WIDTHS[1];
      const { context, page } = await guest(w, 'light', 'guest-wake');
      await page.goto(`${h.worker}/k/${h.open.token}`, { waitUntil: 'domcontentloaded' });
      must(await onCopy(page) && await chip(page), 'guest-wake: the copy did not draw');
      await setMode('live');
      const t0 = Date.now();
      const back = await page.waitForURL((u) => u.toString().startsWith(h.origin), { timeout: 45_000 }).then(() => true, () => false);
      must(back, 'guest-wake: the copy did not go back to live within 45 s of the Mac answering');
      if (back) console.log(`guest-wake: back to live in ${Date.now() - t0} ms`);
      await context.close();
    }
  } catch (err) {
    app.findings.push(`guest: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
  } finally {
    await browser.close().catch(() => {});
  }
}
stopHarness();
process.exit(await app.finish());
