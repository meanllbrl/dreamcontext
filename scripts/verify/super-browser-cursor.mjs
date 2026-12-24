#!/usr/bin/env node
/**
 * verify:super-browser-cursor — the Super Agent's card for a CHILD's live browser (plan
 * tarayici-anlasilir B): who uses it, what it does now (the action line), the page fitted to the
 * card with the agent's cursor on it (arrow + name, element outline, click ring; caret and
 * "Claude yazıyor…" while it types) and the last steps, newest first.
 *
 * Built from super-jarvis.mjs (the real server from dist/, a scratch HOME, a stand-in `claude`,
 * main Super delegates a child that browses) and chat-browser-live.mjs (the child stand-in drives a
 * REAL headless Chrome on the CDP port the server put in its --mcp-config, the way @playwright/mcp
 * would: its clicks are Input.dispatchMouseEvent, its typing Input.insertText, so the page's
 * TRUSTED pointerdown/input reach the mirror's pointer listener and the real mirror sends real
 * frames and real `browser_pointer` metas).
 *
 * The child emits real `assistant` tool_use frames (browser_navigate, browser_snapshot,
 * browser_click {element, ref}, browser_type {element, text}) and performs each on the Chrome,
 * one step per signal file from this harness, so every screenshot is taken while its state shows.
 *
 * Shots (dark), into the plan folder (argv[2] overrides):
 *   result-b.png         1440x900, right after the click (cursor + ring + outline + "Tıklıyor")
 *   result-b-typing.png  1440x900, right after the typing (caret + "Claude yazıyor…" + "Yazıyor")
 *   result-b-phone.png   390x844, the card large, right after a click
 *
 * The UI is shown in Turkish: the dashboard has no locale switch of its own (I18nProvider starts
 * at 'en' and nothing calls setLocale), so this harness rewrites that one initial value in the
 * served bundle, in the test browser only.
 *
 *   dreamcontext builder heavy -- npm run build
 *   dreamcontext builder heavy --because "…" -- node scripts/verify/super-browser-cursor.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTheme, cleanEnv, freePort, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-super-browser-cursor-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-app';
const PROJ = join(SCRATCH, VAULT);
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SIG = join(SCRATCH, 'signals');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const OUT = resolve(process.argv[2] || '/Users/mehmetnuraydin/projects/dreamcontext-brain/_dream_context/tmp/super/tarayici-anlasilir');
const DEBUG = join(REPO, 'tmp', 'verify-super-browser-cursor');
const PW_PATH = join(REPO, 'node_modules', 'playwright', 'index.mjs');
const { ok, result, summary } = reporter();

// ─── the mockups page the child browses ─────────────────────────────────────────────────
const MINI = (title, lines) => `<div class="mini"><div class="mini-head"><span class="av">••</span><div><b>Meta · The UA Manager</b><small>Sen **Meta**'sın, Acme'nin UA Manager'ı…</small><small>★ 1.0 · Opus · medium</small></div><span class="tg"></span></div>
<div class="tabs"><u>Overview</u><span>Tasks</span><span>Routines 4</span><span>Profile</span></div>${lines.map((l) => `<div class="row">${l}</div>`).join('')}</div>`;
const SITE_HTML = `<!doctype html><html lang="tr"><meta charset="utf-8"><title>Üye paneli maketleri</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #14151b; color: #e8e8ee; font: 13px/1.4 -apple-system, system-ui, sans-serif; }
  header { display: flex; align-items: baseline; gap: 10px; padding: 18px 28px; border-bottom: 1px solid #262833; }
  header h1 { margin: 0; font-size: 17px; } header span { color: #8b8d9b; font-size: 12px; }
  .cols { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; padding: 22px 28px 0; }
  .col { border: 1px solid #262833; border-radius: 10px; padding: 14px; background: #181a21; display: flex; flex-direction: column; gap: 8px; }
  .col h2 { margin: 0; font-size: 14px; } .col p { margin: 0 0 6px; color: #8b8d9b; font-size: 12px; }
  .mini { border: 1px solid #262833; border-radius: 8px; padding: 10px; height: 300px; overflow: hidden; font-size: 10.5px; color: #c9cad3; }
  .mini-head { display: flex; gap: 8px; align-items: flex-start; padding-bottom: 8px; border-bottom: 1px solid #262833; }
  .mini-head small { display: block; color: #8b8d9b; } .mini-head div { flex: 1; }
  .av { width: 26px; height: 26px; border-radius: 50%; background: #7c6cf0; display: grid; place-items: center; color: #fff; }
  .tg { width: 22px; height: 12px; border-radius: 6px; background: #7c6cf0; }
  .tabs { display: flex; gap: 12px; padding: 8px 0; border-bottom: 1px solid #262833; } .tabs u { text-decoration-color: #7c6cf0; }
  .row { padding: 7px 0; border-bottom: 1px solid #20222b; }
  .pick { align-self: flex-start; height: 32px; padding: 0 14px; border-radius: 7px; border: 1px solid #333645; background: #22242e; color: #fff; font-weight: 600; font-size: 12px; cursor: pointer; }
  .note { display: flex; gap: 12px; padding: 22px 28px; }
  .note input { flex: 1; height: 40px; padding: 0 14px; border-radius: 8px; border: 1px solid #333645; background: #181a21; color: #fff; font-size: 13px; }
  .note button { height: 40px; padding: 0 20px; border: 0; border-radius: 8px; background: #5b4fd6; color: #fff; font-weight: 600; }
</style>
<header><h1>Üye paneli maketleri</h1><span>Profil sekmesi · 3 yön</span></header>
<div class="cols">
  <section class="col"><h2>A · Tek sütun</h2><p>Talimat, model ve hesap alt alta.</p>
    ${MINI('A', ['Working 1', 'Kampanya teşhisi + infografik + A/B ve hook sonucu', 'Up next 1', 'Recent jobs', 'tilkiogr_6 günlük inceleme ★★★★★'])}
    <button class="pick" id="pick-a">A yönünü seç</button></section>
  <section class="col"><h2>B · Başlıklı bölümler</h2><p>Her bölüm kendi başlığı ve düzenleme düğmesiyle.</p>
    ${MINI('B', ['Working 1', 'Kampanya teşhisi + infografik + A/B ve hook sonucu', 'Up next 1', 'Recent jobs', 'tilkiogr_6 günlük inceleme ★★★★★'])}
    <button class="pick" id="pick-b">B yönünü seç</button></section>
  <section class="col"><h2>C · Sekmeli ayar</h2><p>Ayarlar sekmelere bölünmüş.</p>
    ${MINI('C', ['Up next 1', 'Recent jobs', 'Hook denemesi günlük kontrol · Rate', 'tilkiogr_6 akşam alarm kontrolü · Rate', 'What Meta follows · Goal CAC 29.82 USD → 20 USD'])}
    <button class="pick" id="pick-c">C yönünü seç</button></section>
</div>
<form class="note" onsubmit="return false"><input id="note" placeholder="Bir not bırak…" autocomplete="off"><button id="send" type="button">Gönder</button></form>
</html>`;

function startSite() {
  return new Promise((r) => {
    const srv = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(SITE_HTML);
    });
    srv.listen(0, '127.0.0.1', () => r(srv));
  });
}

// ─── the stand-in bodies ────────────────────────────────────────────────────────────────
const MAIN = `
  const t = text.trim();
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (/GO-DELEGATE BROWSE/.test(t) && !seen.includes('"kind":"delegate","status":0')) {
    const r = cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'BROWSE: Üye paneli maketlerine bak, B yönünü seç ve bir not bırak.', '--brief', 'Profil sekmesi maketleri');
    report({ kind: 'delegate', status: r.status, out: r.out.slice(0, 600) });
    return 'Tarayıcı işini bir alt ajana verdim.';
  }
  if (/GO-PRESENT-BROWSER/.test(t)) {
    let rec = {}; try { rec = JSON.parse(readFileSync(${JSON.stringify(RECORD)}, 'utf-8')); } catch {}
    const c = (rec.containers || []).find((x) => x.kind === 'browser');
    const r = c ? cli('super', 'present', c.id) : { status: -1, out: 'no browser card' };
    report({ kind: 'present', status: r.status, out: r.out.slice(0, 600) });
    return 'Tarayıcıyı gösterdim.';
  }
  return 'Tamam.';
`;

const CHILD = `
  if (!/BROWSE/.test(text)) return 'Tamam.';
  const fs = await import('node:fs');
  const SIG = ${JSON.stringify(SIG)};
  const waitSig = async (name, ms = 300000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fs.existsSync(SIG + '/' + name)) return true; await sleep(100); } return false; };
  // The browser, read the way @playwright/mcp would: the --config its server definition names.
  let port = 0, marker = null, udd = null;
  const at = argv.indexOf('--mcp-config');
  for (const f of at < 0 ? [] : argv.slice(at + 1)) {
    let servers; try { servers = JSON.parse(fs.readFileSync(f, 'utf-8')).mcpServers || {}; } catch { continue; }
    for (const def of Object.values(servers)) {
      const a = def.args || []; const c = a.indexOf('--config'); if (c < 0) continue;
      let cfg; try { cfg = JSON.parse(fs.readFileSync(a[c + 1], 'utf-8')); } catch { continue; }
      const la = (cfg.browser && cfg.browser.launchOptions && cfg.browser.launchOptions.args) || [];
      const fl = la.find((x) => x.startsWith('--remote-debugging-port=')); if (!fl) continue;
      port = Number(fl.split('=')[1]);
      const mk = la.find((x) => x.startsWith('--dc-spawn=')); marker = mk ? mk.split('=')[1] : null;
      udd = cfg.browser.userDataDir || null;
    }
    if (port) break;
  }
  report({ kind: 'browser-config', port, marker, udd });
  if (!port) return 'no browser config';
  const { chromium } = await import(${JSON.stringify(PW_PATH)});
  const site = fs.readFileSync(${JSON.stringify(join(SCRATCH, 'site-url'))}, 'utf-8').trim();
  let seq = 0, ctx = null, page = null;
  const tool = async (name, input, run) => {
    const id = 'toolu_bc_' + (++seq) + '_' + process.pid;
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
    let r = 'ok'; try { r = await run(); } catch (e) { r = 'error ' + e; report({ kind: 'tool-error', name, err: String(e) }); }
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: String(r) }] }] } });
    report({ kind: 'tool', name, r: String(r).slice(0, 200) });
  };
  await tool('mcp__playwright__browser_navigate', { url: site }, async () => {
    const args = ['--remote-debugging-port=' + port, ...(marker ? ['--dc-spawn=' + marker] : [])];
    const o = { channel: 'chrome', headless: true, args, viewport: { width: 1280, height: 800 } };
    ctx = udd ? await chromium.launchPersistentContext(udd, o) : await (await chromium.launch(o)).newContext({ viewport: { width: 1280, height: 800 } });
    page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(site);
    await sleep(2500);
    report({ kind: 'page-size', size: await page.evaluate(() => ({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight })) });
    report({ kind: 'rects', rects: await page.evaluate(() => Object.fromEntries(['pick-b', 'note'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, [r.left, r.top, r.width, r.height]]; }))) });
    return 'navigated';
  });
  await sleep(1200);
  await tool('mcp__playwright__browser_snapshot', {}, async () => { await sleep(1500); return '- button "B yönünü seç" [ref=e12]'; });
  report({ kind: 'ready' });
  const click = async (sel, element, ref) => {
    await tool('mcp__playwright__browser_click', { element, ref }, async () => { await sleep(350); await page.click(sel); await sleep(1500); return 'clicked'; });
  };
  if (await waitSig('click1')) { await click('#pick-b', 'B yönünü seç düğmesi', 'e12'); report({ kind: 'clicked1' }); }
  if (await waitSig('focus')) { await click('#note', 'Not alanı', 'e31'); report({ kind: 'focused' }); }
  if (await waitSig('type')) {
    await tool('mcp__playwright__browser_type', { element: 'Not alanı', ref: 'e31', text: 'Model seçici en üstte dursun' }, async () => {
      await sleep(350);
      await page.locator('#note').pressSequentially('Model seçici en üstte dursun', { delay: 45 });
      await sleep(3500); // @playwright/mcp answers with a fresh snapshot: the step stays in flight a moment
      return 'typed';
    });
    report({ kind: 'typed' });
  }
  if (await waitSig('click2')) { await click('#pick-b', 'B yönünü seç düğmesi', 'e12'); report({ kind: 'clicked2' }); }
  await waitSig('done', 120000);
  try { await ctx.close(); } catch {}
  return 'Bitti.';
`;

// ─── harness ────────────────────────────────────────────────────────────────────────────
const env = () => cleanEnv(HOME);
const reports = () => readNd(REPORTS);
const record = () => { try { return JSON.parse(readFileSync(RECORD, 'utf-8')); } catch { return { containers: [] }; } };
const signal = (name) => writeFileSync(join(SIG, name), String(Date.now()));

function setup(siteUrl) {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), SIG, OUT, DEBUG]) mkdirSync(d, { recursive: true });
  writeFileSync(join(SCRATCH, 'site-url'), siteUrl);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  // The project declares a (headed) Playwright MCP: each chat's spawn re-declares it headless on a CDP port.
  writeFileSync(join(PROJ, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest'] } } }));
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

/** Turkish: the provider's initial locale ('en') becomes 'tr' in the served bundle (test browser only). */
async function turkish(context, base) {
  let rewrote = 0;
  await context.route(`${base}/assets/**/*.js`, async (route) => {
    const resp = await route.fetch();
    let body = await resp.text();
    // `function X({children:e}){const[n,s]=g.useState("en"),r=g.useMemo(()=>({locale:n,setLocale:s,…`
    const re = /(=[\w$]+\.useState\()"en"(\)\s*,\s*[\w$]+\s*=\s*[\w$]+\.useMemo\(\(\)\s*=>\s*\(\{\s*locale:)/;
    if (re.test(body)) { body = body.replace(re, '$1"tr"$2'); rewrote++; }
    await route.fulfill({ response: resp, body, headers: { ...resp.headers(), 'content-length': String(Buffer.byteLength(body)) } });
  });
  return () => rewrote;
}

const cursor = (page) => page.locator('[data-testid="super-browser-cursor"]:visible');
const large = (page) => page.locator('[data-testid="super-browser-large"]:visible').first();
const actText = async (page) => ((await page.locator('[data-testid="super-browser-act"]:visible').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();

async function say(page, text) {
  const s = page.locator('[data-testid="super-surface"]:visible').first();
  const centre = s.locator('[data-super-slot="centre"] .chat-cmp-input');
  const input = (await centre.count()) ? centre.first() : s.locator('.chat-cmp-input, textarea').first();
  await input.click();
  await input.fill(text);
  await page.keyboard.press('Enter');
}

async function dumpStage(page, label) {
  const info = await page.evaluate(() => ({
    containers: [...document.querySelectorAll('[data-testid="super-container"]')].map((e) => `${e.getAttribute('data-kind')}@${e.getAttribute('data-where')}`),
    tabs: [...document.querySelectorAll('[role="tab"]')].map((e) => `${(e.textContent || '').trim().slice(0, 40)}${e.getAttribute('aria-selected') === 'true' ? '*' : ''}`),
    large: document.querySelectorAll('[data-testid="super-browser-large"]').length,
    tile: document.querySelectorAll('[data-testid="super-browser-tile"]').length,
    empty: document.querySelectorAll('[data-testid="super-browser-empty"]').length,
  }));
  console.log(`  · ${label}: ${JSON.stringify(info)}`);
  return info;
}

/** The browser card large: its tab in the right panel, else a click on the card, else the Super presents it. */
async function openLarge(page) {
  if (await large(page).count()) return 'already';
  const tab = page.locator('[role="tab"]').filter({ hasText: /tarayıcı|browser/i }).first();
  if (await tab.count()) { await tab.click().catch(() => {}); if (await until(page, async () => (await large(page).count()) > 0, 4000)) return 'tab'; }
  const card = page.locator('[data-testid="super-container"][data-kind="browser"]:visible').first();
  if (await card.count()) {
    await card.click({ position: { x: 40, y: 40 } }).catch(() => {});
    if (await until(page, async () => (await large(page).count()) > 0, 5000)) return 'card-click';
    await card.dblclick({ position: { x: 40, y: 40 } }).catch(() => {});
    if (await until(page, async () => (await large(page).count()) > 0, 5000)) return 'card-dblclick';
  }
  const tab2 = page.locator('[role="tab"]').filter({ hasText: /tarayıcı|browser/i }).first();
  if (await tab2.count()) { await tab2.click().catch(() => {}); if (await until(page, async () => (await large(page).count()) > 0, 4000)) return 'tab-after-click'; }
  await say(page, 'GO-PRESENT-BROWSER');
  await until(page, async () => reports().some((r) => r.kind === 'present'), 30000);
  if (await until(page, async () => (await large(page).count()) > 0, 8000)) return 'present';
  const tab3 = page.locator('[role="tab"]').filter({ hasText: /tarayıcı|browser/i }).first();
  if (await tab3.count()) { await tab3.click().catch(() => {}); if (await until(page, async () => (await large(page).count()) > 0, 4000)) return 'tab-after-present'; }
  return null;
}

/** A shot taken the moment the cursor of `kind` is on the card (the ring lasts 700 ms). */
async function shootOn(page, kind, sig, file, doneKind, atShot = null) {
  const before = reports().length;
  const waiter = page.waitForSelector(`[data-testid="super-browser-cursor"][data-kind="${kind}"]`, { state: 'visible', timeout: 30000, polling: 'mutation' }).then(() => true, () => false);
  signal(sig);
  // A click: the ring is on for 700 ms after the pointer lands; a few ms of lag is fine.
  const seen = await waiter;
  if (kind === 'type') await page.waitForTimeout(2000); // the whole text typed, the caret at its end
  else await page.waitForTimeout(120);
  await page.screenshot({ path: file, animations: 'allow' });
  // What the shot shows is read at the shot, not after the step ends (the outline lasts 3.5 s).
  if (atShot) await atShot();
  await until(page, async () => reports().slice(before).some((r) => r.kind === doneKind), 20000);
  return seen;
}

async function main() {
  let server = null;
  let site = null;
  const errorsAll = [];
  try {
    if (!existsSync(CLI)) throw new Error('dist/index.js is missing: build first');
    site = await startSite();
    const siteUrl = `http://127.0.0.1:${site.address().port}/uye-paneli`;
    setup(siteUrl);
    const port = await freePort();
    // The idle clock that sends a browser card to Others: long, so it stays while we shoot.
    server = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: { DREAMCONTEXT_SUPER_BROWSER_IDLE_MS: '600000' } });
    const base = `http://127.0.0.1:${port}`;
    const { chromium } = await import(PW_PATH);
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'tr-TR' });
    const rewrites = await turkish(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'dashboard');

    console.log('\n── main Super, Turkish, dark');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('the main Super stage opens', await toMainStage(page));
    ok('the UI is put in Turkish (the provider\'s initial locale rewritten in the served bundle)', rewrites() === 1, String(rewrites()));

    console.log('\n── a delegated child opens its browser');
    await say(page, 'GO-DELEGATE BROWSE');
    ok('the Super delegated the browsing child', await until(page, async () => reports().some((r) => r.kind === 'delegate' && r.status === 0), 60000), JSON.stringify(reports().filter((r) => r.kind === 'delegate')));
    ok('the child found its CDP port in --mcp-config', await until(page, async () => reports().some((r) => r.kind === 'browser-config' && r.port > 0), 60000), JSON.stringify(reports().filter((r) => r.kind === 'browser-config')));
    ok('the child navigated and read the page', await until(page, async () => reports().some((r) => r.kind === 'ready'), 60000), JSON.stringify(reports().filter((r) => /tool/.test(r.kind))));
    if (!reports().some((r) => r.kind === 'ready')) throw new Error('the child never browsed: nothing to shoot');
    ok('a browser card is in the record (by:auto)', await until(page, async () => record().containers.some((c) => c.kind === 'browser'), 20000), JSON.stringify(record().containers));
    await page.waitForTimeout(1500);
    await dumpStage(page, 'before opening large');
    const how = await openLarge(page);
    console.log(`  · opened large via: ${how}`);
    await dumpStage(page, 'after opening large');
    ok('the browser card shows large (super-browser-large)', !!how && (await large(page).count()) > 0);
    ok('…with a live frame drawn', await until(page, async () => (await page.locator('[data-testid="super-browser-large"] canvas.bcard-picture[data-frame]').count()) > 0, 20000));
    const tabName = await page.locator('[role="tab"]').filter({ hasText: /tarayıcı|browser/i }).first().innerText().catch(() => '');
    ok('the tab is named "Claude · tarayıcı"', /Claude · tarayıcı/.test(tabName), tabName);
    const using = await page.locator('[data-testid="super-browser-using"]:visible').first().innerText().catch(() => '');
    ok('the head says "Claude tarayıcıyı kullanıyor"', using.trim() === 'Claude tarayıcıyı kullanıyor', using);
    const job = await page.locator('.bcard-job:visible').first().innerText().catch(() => '');
    console.log(`  · job line: ${JSON.stringify(job)}`);
    const take = await page.locator('[data-testid="super-browser-take"]:visible').first().innerText().catch(() => '');
    ok('the take-over button says "Devral"', /Devral/.test(take), take);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: join(DEBUG, 'before-click.png') });

    console.log('\n── the click (1440x900)');
    const clickSeen = await shootOn(page, 'click', 'click1', join(OUT, 'result-b.png'), 'clicked1');
    ok('the agent cursor appears on the click', clickSeen);
    const live = await page.locator('[data-testid="super-browser-live"]:visible').first().innerText().catch(() => '');
    ok('the live chip says "Canlı" right after the agent\'s click', /Canlı/.test(live), live);
    const act1 = await actText(page);
    ok('the action line says Tıklıyor “B yönünü seç düğmesi”', /Tıklıyor/.test(act1) && /B yönünü seç düğmesi/.test(act1), act1);
    const geo = await page.evaluate(() => {
      const fit = document.querySelector('[data-testid="super-browser-large"] .bcard-fit')?.getBoundingClientRect();
      const arrow = document.querySelector('[data-testid="super-browser-cursor"] .bcard-agent-arrow')?.getBoundingClientRect();
      const box = document.querySelector('[data-testid="super-browser-cursor"] .bcard-agent-box')?.getBoundingClientRect();
      const ring = document.querySelector('[data-testid="super-browser-cursor"] .bcard-agent-ring');
      const tag = document.querySelector('[data-testid="super-browser-cursor"] .bcard-agent-tag')?.textContent;
      const svg = document.querySelector('[data-testid="super-browser-cursor"] .bcard-agent-arrow svg');
      const sr = svg?.getBoundingClientRect();
      const cs = svg ? getComputedStyle(svg) : null;
      const img = document.querySelector('[data-testid="super-browser-large"] canvas.bcard-picture');
      return { svg: sr && { rect: [sr.left, sr.top, sr.width, sr.height].map(Math.round), display: cs.display, vis: cs.visibility, op: cs.opacity, fill: getComputedStyle(svg.querySelector('path')).fill }, natural: img && (img.dataset.page ?? '').split('x').map(Number), fit: fit && [fit.left, fit.top, fit.width, fit.height].map(Math.round), arrow: arrow && [arrow.left, arrow.top].map(Math.round), box: box && [box.left, box.top, box.width, box.height].map(Math.round), ring: !!ring, tag };
    });
    console.log(`  · cursor geometry: ${JSON.stringify(geo)}`);
    console.log(`  · page size (child): ${JSON.stringify(reports().find((r) => r.kind === 'page-size')?.size)}`);
    // Where the button really is on the page vs where the card put the outline (page px).
    const btn = await page.evaluate(() => null);
    void btn;
    // Where the B button is drawn in the picture: the frame shows the page from its top at 1:1 CSS px
    // (natural size = the screencast's device size), scaled to the fitted box.
    const rb = reports().find((r) => r.kind === 'rects')?.rects?.['pick-b'];
    if (geo.fit && geo.arrow && geo.natural && rb) {
      const sx = geo.fit[2] / geo.natural[0];
      const sy = geo.fit[3] / geo.natural[1];
      const want = [geo.fit[0] + (rb[0] + rb[2] / 2) * sx, geo.fit[1] + (rb[1] + rb[3] / 2) * sy];
      const wantBox = [geo.fit[0] + rb[0] * sx, geo.fit[1] + rb[1] * sy, rb[2] * sx, rb[3] * sy].map(Math.round);
      const dx = Math.abs(geo.arrow[0] - want[0]);
      const dy = Math.abs(geo.arrow[1] - want[1]);
      console.log(`  · B button drawn at ${JSON.stringify(wantBox)} (card px); outline at ${JSON.stringify(geo.box)}; arrow tip ${JSON.stringify(geo.arrow)}`);
      ok('…the arrow lands on the B button as the picture draws it (within the button)', dx <= wantBox[2] / 2 && dy <= wantBox[3] / 2, JSON.stringify({ want: want.map(Math.round), arrow: geo.arrow, dx: Math.round(dx), dy: Math.round(dy) }));
      ok('…the outline sits on the button as drawn (±3 px)', !!geo.box && geo.box.every((v, i) => Math.abs(v - wantBox[i]) <= 3), JSON.stringify({ wantBox, box: geo.box }));
    }
    ok('…the arrow is drawn (its svg has a size)', !!geo.svg && geo.svg.rect[2] > 0 && geo.svg.rect[3] > 0, JSON.stringify(geo.svg));
    ok('…with the element outline and the "Claude" tag', !!geo.box && /Claude/.test(geo.tag || ''), JSON.stringify(geo));

    console.log('\n── the field, then the typing (1440x900)');
    signal('focus');
    await until(page, async () => reports().some((r) => r.kind === 'focused'), 20000);
    await page.waitForTimeout(1500);
    let typingTag = '';
    let caretCount = 0;
    const typeSeen = await shootOn(page, 'type', 'type', join(OUT, 'result-b-typing.png'), 'typed', async () => {
      typingTag = await page.locator('[data-testid="super-browser-cursor"] .bcard-agent-tag.is-typing').first().innerText().catch(() => '');
      caretCount = await page.locator('[data-testid="super-browser-cursor"] .bcard-agent-caret').count();
    });
    ok('the cursor turns into a caret while it types', typeSeen);
    const act2 = await actText(page);
    // Owner 2026-11-28 ("metni hiç gösterme"): the line names the field, never the typed text.
    ok('the action line says Yazıyor “Not alanı” and never the typed text', /Yazıyor/.test(act2) && /Not alanı/.test(act2) && !/Model seçici/.test(act2), act2);
    ok('…with the "Claude yazıyor…" tag over the field', /Claude yazıyor/.test(typingTag), typingTag);
    ok('…and a caret', caretCount === 1, String(caretCount));
    const steps = await page.locator('[data-testid="super-browser-steps"] li:visible').allInnerTexts().catch(() => []);
    console.log(`  · steps: ${JSON.stringify(steps.map((s) => s.replace(/\s+/g, ' ')))}`);
    ok('the steps list has at least 3 rows, newest first', steps.length >= 3 && /Yazıyor|Yazdı/.test(steps[0] ?? ''), JSON.stringify(steps));

    console.log('\n── phone (390x844), the card large, after a click');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1500);
    await dumpStage(page, 'phone before');
    if (!(await page.locator('[data-testid="super-surface"]:visible').count())) {
      for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
      const back = await toMainStage(page);
      console.log(`  · phone: back on the main stage: ${back}`);
      await page.waitForTimeout(1200);
      await dumpStage(page, 'phone on stage');
    }
    if (!(await large(page).count())) {
      const sw = page.locator('[data-testid="super-page-switch-today"]:visible');
      if (await sw.count()) { await sw.first().click().catch(() => {}); await page.waitForTimeout(800); }
    }
    if (!(await large(page).count())) {
      const how2 = await openLarge(page);
      console.log(`  · phone: opened large via ${how2}`);
    }
    if (!(await large(page).count())) {
      await page.screenshot({ path: join(DEBUG, 'phone-debug.png') });
      const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-testid]')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('data-testid')))].slice(0, 120));
      console.log(`  · phone testids: ${JSON.stringify(ids)}`);
    }
    ok('phone: the card shows large', (await large(page).count()) > 0);
    const phoneSeen = await shootOn(page, 'click', 'click2', join(OUT, 'result-b-phone.png'), 'clicked2');
    ok('phone: the cursor appears on the click', phoneSeen);
    const act3 = await actText(page);
    ok('phone: the action line says Tıklıyor', /Tıklıyor/.test(act3), act3);
    const fitsPhone = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="super-browser-large"]');
      const fit = el?.querySelector('.bcard-fit')?.getBoundingClientRect();
      return fit ? { left: Math.round(fit.left), right: Math.round(fit.right), vw: innerWidth } : null;
    });
    ok('phone: the page picture fits the screen width', !!fitsPhone && fitsPhone.left >= 0 && fitsPhone.right <= fitsPhone.vw, JSON.stringify(fitsPhone));
    signal('done');
    await page.waitForTimeout(500);

    errorsAll.push(...watch.errors);
    ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
    if (watch.failed.length) console.log(`  · failed requests: ${watch.failed.slice(0, 6).join(' | ')}`);
    await context.close();
    await browser.close();
  } catch (err) {
    result.fails.push(`crashed: ${err?.stack || err}`);
    console.error(err);
  } finally {
    try { signal('done'); } catch { /* scratch gone */ }
    server?.kill();
    site?.close();
  }
  console.log(`\n  shots: ${join(OUT, 'result-b.png')}, ${join(OUT, 'result-b-typing.png')}, ${join(OUT, 'result-b-phone.png')}`);
  console.log(`  scratch: ${SCRATCH}`);
  console.log(`\n${result.fails.length ? 'FAIL' : 'PASS'}: ${summary()}`);
  process.exit(result.fails.length ? 1 : 0);
}

main();
