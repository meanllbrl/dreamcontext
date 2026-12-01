#!/usr/bin/env node
/**
 * A member's page carries the Super's panel actions, the globe included, and the globe shows the
 * MEMBER's own browser, live (task uye-kendi-tarayicisi; owner 28 Nov: "team member aslında bir
 * super agent olmalı", "kendi browser'ından habersiz, side panelinde de göremiyorum").
 *
 *   npm run build && node scripts/verify/uye-tarayici-panel.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1, the desktop owner key),
 * real Chromium as the app window, a member made with `dreamcontext agents create`, the member's
 * real browser override and mirror, a real headless Chrome on that override's port. Only `claude`
 * is a stand-in (lib/super-scratch.mjs): asked for a site it calls `browser_navigate` and opens a
 * local fixture page in the browser it was given (no real site, no login).
 *   (1) the member's page shows the globe at the right of the panel's tab row;
 *   (2) the globe opens a Browser tab: the member's browser, idle ("ask it to open a page");
 *   (3) asked for the site, the member's browser goes live in that tab: its page title in the tab,
 *       a picture of the page in the body;
 *   (3b) "Pick element" shows beside Smooth; a pick drops an element chip in the member's composer, the sent bubble shows it;
 *   (4) its ⋯ menu offers Open in Chrome, Copy link, Reload; ✕ closes the tab.
 * Console errors and failed requests are a FAIL. Shots: <outDir>/result-<n>.png at 1800 x 1169, 2x.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, desktopShell, freePort, openMember, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-tarayici-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-kitchen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-tarayici'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'ege';
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
const ASK = "migros.com.tr'ye git, giriş yapılmış mı bak";
const PW = join(REPO, 'node_modules', 'playwright');

// A local stand-in for the site: never the real one, never a login.
const FIXTURE = 'data:text/html;charset=utf-8,' + encodeURIComponent('<title>Migros Sanal Market (örnek sayfa)</title><body style="margin:0;font:22px -apple-system,sans-serif;background:#fff;color:#222"><div style="display:flex;align-items:center;gap:18px;padding:18px 28px;background:#ff8200;color:#fff;font-weight:700;font-size:26px">Migros <span style="font-weight:400;font-size:18px;opacity:.9">Sanal Market · örnek sayfa</span><span style="margin-left:auto;font-size:18px;background:#fff;color:#ff8200;border-radius:8px;padding:8px 14px">Giriş Yap</span></div><div style="padding:28px">Hoş geldin! Oturum açık değil: sağ üstte <b>Giriş Yap</b> duruyor.</div><div style="display:flex;gap:18px;padding:0 28px"><div style="width:200px;height:140px;border-radius:12px;background:linear-gradient(135deg,#ffd29a,#ff8200)"></div><div style="width:200px;height:140px;border-radius:12px;background:linear-gradient(135deg,#c6f0c2,#3a9d3a)"></div><div style="width:200px;height:140px;border-radius:12px;background:linear-gradient(135deg,#d7e5ff,#3d6fd8)"></div></div></body>');

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: `
    // Only his own ask browses (a later server event that quotes the reply must not start a second Chrome).
    if (!text.includes(${JSON.stringify(ASK)}) || globalThis.__ctx) return 'Hey hey, buradayım.';
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const at = argv.indexOf('--mcp-config');
    let c = null;
    for (const file of at < 0 ? [] : argv.slice(at + 1)) {
      if (file.startsWith('--')) break;
      let servers; try { servers = JSON.parse(readFileSync(file, 'utf-8')).mcpServers || {}; } catch { continue; }
      for (const def of Object.values(servers)) {
        const a = def.args || []; const k = a.indexOf('--config'); if (k < 0) continue;
        const cfg = JSON.parse(readFileSync(a[k + 1], 'utf-8'));
        const launch = cfg.browser.launchOptions.args || [];
        const flag = launch.find((x) => x.startsWith('--remote-debugging-port='));
        if (!flag) continue;
        const mark = launch.find((x) => x.startsWith('--dc-spawn='));
        c = { port: Number(flag.split('=')[1]), marker: mark ? mark.split('=')[1] : null, userDataDir: cfg.browser.userDataDir || null };
      }
    }
    report({ kind: 'browser-config', config: c });
    if (!c) return 'NO-BROWSER';
    const id = 'toolu_nav1';
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'mcp__playwright__browser_navigate', input: { url: 'https://www.migros.com.tr/' } }] } });
    const pw = req(${JSON.stringify(PW)}).chromium;
    const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
    const ctx = c.userDataDir
      ? await pw.launchPersistentContext(c.userDataDir, { channel: 'chrome', headless: true, args })
      : await (await pw.launch({ channel: 'chrome', headless: true, args })).newContext();
    globalThis.__ctx = ctx;
    const pg = ctx.pages()[0] || await ctx.newPage();
    await pg.goto(${JSON.stringify(FIXTURE)});
    await sleep(2500);
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'navigated' }] }] } });
    return 'Migros açık, sağda canlı: oturum açık değil, sağ üstte Giriş Yap duruyor. Giriş için bir kart gönderiyorum, sen yaparsın.';
  `,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['ege', dc('agents', 'create', SLUG, '--title', 'Ege', '--prompt', 'Kişisel antrenör: haftalık menü, market sepeti ve antrenman.')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000);
}

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await context.addInitScript(desktopShell(OWNER_KEY));
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent|chat-panel)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  const shot = (n) => page.screenshot({ path: join(OUT, `result-${n}.png`) });
  const calm = async (ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

  ok('setup: main Super handed over', await handOver(page, base));
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  ok('the member page opens', await until(page, async () => (await st.locator('[data-testid="member-panel-head"]').count()) === 1, 20000));
  ok('the member chat is up (a composer)', await until(page, async () => (await st.locator('.chat-cmp-input:visible').count()) > 0, 30000));
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn' && r.role === 'member'), 30000);
  await calm(1200);

  // (1) The globe, at the right of the panel's tab row, as on the main Super's page.
  const globe = st.locator('[data-testid="super-page-tabs-browser"]');
  ok('(1) the member panel shows the globe', await until(page, async () => (await globe.count()) === 1, 15000), `globes ${await globe.count()}`);
  await shot(1);

  // (2) The globe opens the member's Browser tab, idle until it browses.
  await globe.click();
  const tab = st.locator('[data-testid="super-page-tab-browser"]');
  ok('(2) the globe opens a Browser tab', await until(page, async () => (await tab.count()) === 1, 5000));
  const idle = await st.locator('[data-testid="super-page-browser-body"]').innerText().catch(() => '');
  ok('(2) …the member\'s own browser, idle', /opens its browser here|not running yet|Ask it to open/i.test(idle), idle.slice(0, 200));
  await calm(); await shot(2);

  // (3) Asked for the site, the member's browser goes live in that tab.
  const input = await stageComposer(page, `m:${SLUG}`);
  await input.click(); await input.fill(ASK); await page.keyboard.press('Enter');
  const live = await until(page, async () => (await st.locator('[data-testid="super-page-browser-body"] img, [data-testid="super-page-browser-body"] canvas').count()) > 0, 45000);
  ok('(3) the member\'s browser is live in its Browser tab', live, (await st.locator('[data-testid="super-page-browser-body"]').innerText().catch(() => '(none)')).slice(0, 200));
  const name = await tab.innerText().catch(() => '');
  ok('(3) the tab carries the page title', /Migros/.test(name), name);
  const cfg = readNd(REPORTS).find((r) => r.kind === 'browser-config');
  ok('(3) the member spawn carried its own browser (an override port)', !!cfg?.config?.port, JSON.stringify(cfg));
  await until(page, async () => /Giriş Yap duruyor/.test(await st.innerText()), 15000);
  await calm(1500); await shot(3);

  // (3b) Inspect on the member's browser (2026-11-29: "Pick element" was missing on a member's
  // stage): the button shows beside Smooth, a click on the page puts the element chip in the
  // MEMBER's composer, and the sent bubble shows that chip.
  const pickBtn = st.locator('[data-testid="panel-browser-inspect"]:visible');
  ok('(3b) the member\'s toolbar has "Pick element" beside Smooth', await until(page, async () => (await pickBtn.count()) === 1 && !(await pickBtn.isDisabled()), 10000)
    && (await st.locator('[data-testid="panel-browser-fluid"]:visible').count()) === 1, `pick ${await pickBtn.count()}`);
  await pickBtn.click();
  ok('(3b) …pressed, Inspect is on', (await pickBtn.getAttribute('aria-pressed')) === 'true');
  const pic = st.locator('.panel-browser-picture:visible').first();
  const before = await pic.getAttribute('src');
  // The page's CSS viewport follows the tab body (D10), so the drawn picture is ~1:1 with the page:
  // the first coloured box sits 28 px in and ~120-260 px down.
  const bar = await pic.evaluate((img) => {
    const r = img.getBoundingClientRect();
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    const left = r.left + (r.width - w) / 2, top = r.top + (r.height - h) / 2;
    return { x: left + Math.min(128, w * 0.2), y: top + Math.min(200, h * 0.4) };
  });
  await page.mouse.move(bar.x - 30, bar.y + 10);
  await page.mouse.move(bar.x, bar.y, { steps: 4 });
  ok('(3b) hovering outlines an element in the live page (a new frame arrives)', await until(page, async () => (await pic.getAttribute('src')) !== before, 10000));
  await page.waitForTimeout(1200);
  await shot(4);
  const chips = st.locator('mark[data-ref-id]');
  const n0 = await chips.count();
  await page.mouse.down(); await page.mouse.up();
  ok('(3b) a click puts one element chip in the member\'s composer', await until(page, async () => (await chips.count()) === n0 + 1, 15000), await chips.count());
  await page.waitForTimeout(1000);
  await shot(5);
  await page.keyboard.press('Escape');
  ok('(3b) Esc leaves Inspect', await until(page, async () => (await pickBtn.getAttribute('aria-pressed')) === 'false', 5000));
  const composer = await stageComposer(page, `m:${SLUG}`);
  await composer.click(); await page.keyboard.press('End');
  await page.keyboard.type(' bu ne?');
  await page.keyboard.press('Enter');
  ok('(3b) the sent bubble shows the element chip', await until(page, async () => (await st.locator('[data-testid="chat-msg-element"]').count()) > 0, 15000));
  await calm(1500); await shot(6);

  // (4) Its ⋯ menu and ✕.
  await st.locator('[data-testid="super-panel-tab-more"]').click();
  const menu = await page.locator('[data-testid="super-panel-tab-menu"]').innerText().catch(() => '');
  ok('(4) ⋯: Open in Chrome, Copy link, Reload', /Chrome/.test(menu) && /Copy/.test(menu) && /Reload/.test(menu), menu);
  await page.keyboard.press('Escape');
  await st.locator('[data-testid="super-page-tab-browser-close"]').click();
  ok('(4) ✕ closes the Browser tab', await until(page, async () => (await tab.count()) === 0, 8000));

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: OWNER_KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await desk(browser, base); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally {
    srv?.kill();
    spawnSync('pkill', ['-f', SCRATCH]);
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ }
  }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
