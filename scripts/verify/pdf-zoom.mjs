#!/usr/bin/env node
/**
 * A PDF on the Mac: under the title bar, and it zooms (owner 2026-12-23).
 *
 *   npm run build && node scripts/verify/pdf-zoom.mjs --out <dir>
 *
 * The real server on a scratch HOME, a Threads post with a 40-page PDF (all invented), opened in
 * Playwright's WebKit at 1280x800, dark and light. Checks: the header starts below the bar; a pinch
 * (WebKit's gesture events), Cmd + wheel, Cmd + / - / 0 and the buttons zoom the pages around the
 * point and never the app; the zoomed page is drawn sharp; few canvases; find, select, copy, links;
 * Esc; and the same PDF in a board's page panel. `--serve` leaves the server up and prints its url to look at it in a real
 * WKWebView. `--cli <dist/index.js>` + `--shots before` only takes the pictures of another build.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, reporter, startServer, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const CLI = resolve(arg('--cli', join(REPO, 'dist', 'index.js')));
const OUT = resolve(arg('--out', join(REPO, 'tmp', 'verify', 'pdf-zoom')));
const BEFORE = arg('--shots', '') === 'before';
const SERVE = process.argv.includes('--serve');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-pdf-zoom-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'harbor');
const KEY = 'verifyOwnerKey_pdfZoom_0123456789abcdefghijklmno';
const env = () => cleanEnv(HOME);
const { ok, summary, result } = reporter();

const PAGES = 40;
async function fixtures(browser) {
  const p = await browser.newPage();
  const card = (n, v, c) => `<div style="border-left:10px solid #17a34a;border-radius:18px;background:#fff;padding:20px 26px;margin:14px 0"><b style="font-size:22px">${n}</b><div style="font-size:46px;font-weight:800">${v}</div><span style="color:#17a34a;font-weight:700">▲ ${c}</span></div>`;
  const body = Array.from({ length: PAGES }, (_, i) => `<section style="break-after:page;height:1040px;box-sizing:border-box;padding:34px;background:#f3f0ea;font:15px Helvetica">
    <h1 style="font-size:36px;margin:0 0 6px">Erişim ve büyüme</h1><p>Harbor günlük raporu, sayfa ${i + 1}. <a href="https://example.com/">Kaynak</a></p>
    ${card('Web → uygulama', 299 + i, '%66')}${card('Yeni kullanıcı', 1430 + i, '%28')}
    <p>The quick brown fox jumps over the lazy dog. ${i === 24 ? 'Lighthouse keeper note.' : ''}</p></section>`).join('');
  await p.setContent(`<body style="margin:0;-webkit-print-color-adjust:exact">${body}</body>`);
  await p.pdf({ path: join(SCRATCH, 'report.pdf'), width: '794px', height: '1040px', printBackground: true });
  await p.setContent('<div style="width:400px;height:240px;background:linear-gradient(#2a7de1,#17a34a)"></div>');
  await p.locator('div').screenshot({ path: join(SCRATCH, 'chart.png') });
  await p.close();
}

/** The native buttons a WKWebView window floats over the page: drawn here, so a picture shows them. */
const LIGHTS = `addEventListener('DOMContentLoaded', () => { const d = document.createElement('div'); d.id = 'mac-lights'; d.style.cssText = 'position:fixed;left:13px;top:14px;z-index:99999;display:flex;gap:8px;pointer-events:none'; for (const c of ['#ff5f57','#febc2e','#28c840']) { const s = document.createElement('i'); s.style.cssText = 'width:12px;height:12px;border-radius:50%;background:' + c; d.append(s); } document.body.append(d); });`;

/** The post's PDF: the chat's chip on the Mac, a cell of its picture group on the phone. */
const pdfFile = (page) => page.locator('[data-testid="answer-file"]:visible:has-text("status-1400.pdf"), .pg-present-preview-cell:visible:has(img[src*="status-1400.pdf"])').first();

async function openPdf(page) {
  const row = page.locator('[data-testid="drawer-threads"]:visible').first();
  await until(page, async () => (await row.count()) > 0, 10000);
  await row.click();
  const file = pdfFile(page);
  if (!(await until(page, async () => (await file.count()) > 0, 5000))) await page.getByText('14:00 status report').first().click();
  await until(page, async () => (await file.count()) > 0, 8000);
  await file.click();
  await page.locator('.pdf-viewer').waitFor({ timeout: 8000 });
}

const state = (page) => page.evaluate(() => {
  const s = document.querySelector('.pdf-pages-scroll');
  const pg = document.querySelector('.pdf-page');
  const live = (sel) => [...document.querySelectorAll(sel)].filter((c) => c.width > 0);
  return {
    level: document.querySelector('.pdf-bar .viewer-tool--level')?.textContent, w: Math.round(pg.getBoundingClientRect().width), top: s.scrollTop, left: s.scrollLeft,
    canvases: live('.pdf-page-canvas').length, mpx: live('.pdf-page canvas').reduce((n, c) => n + c.width * c.height, 0) / 1e6, pages: document.querySelectorAll('.pdf-page').length,
    appZoom: getComputedStyle(document.documentElement).getPropertyValue('--zoom') || '1', vv: window.visualViewport?.scale ?? 1,
  };
});
/** Which page, and where on it, lies under a point of the window. */
const under = (page, x, y) => page.evaluate(([x, y]) => {
  for (const el of document.querySelectorAll('.pdf-page')) { const r = el.getBoundingClientRect(); if (y >= r.top && y <= r.bottom) return { page: Number(el.dataset.page), fx: (x - r.left) / r.width, fy: (y - r.top) / r.height }; }
  return null;
}, [x, y]);
const near = (a, b, tol = 0.006) => !!a && !!b && a.page === b.page && Math.abs(a.fx - b.fx) < tol && Math.abs(a.fy - b.fy) < tol;
const pinch = (page, x, y, to) => page.evaluate(async ([x, y, to]) => {
  const el = document.elementFromPoint(x, y);
  const send = (t, scale) => el.dispatchEvent(Object.assign(new Event(t, { bubbles: true, cancelable: true }), { scale, clientX: x, clientY: y }));
  send('gesturestart', 1);
  for (let i = 1; i <= 8; i++) { send('gesturechange', 1 + ((to - 1) * i) / 8); await new Promise((r) => requestAnimationFrame(r)); }
  const mid = document.querySelector('.pdf-page').getBoundingClientRect().width;
  send('gestureend', to);
  return Math.round(mid);
}, [x, y, to]);

async function walk(page) {
  const box = await page.locator('.pdf-viewer').boundingBox();
  const bar = await page.evaluate(() => (document.querySelector('.ns-titlebar, .window-chrome-bar')?.getBoundingClientRect().bottom ?? 0));
  ok('the viewer starts right under the title bar', bar > 0 && Math.abs(box.y - bar) < 1.5, `${box.y} vs ${bar}`);
  ok('the first page is drawn', await until(page, async () => (await page.locator('.pdf-page[data-drawn]').count()) > 0, 15000));
  const s0 = await state(page);
  ok(`it opens at 100% (${s0.w}px wide)`, s0.level === '100%' && Math.abs(s0.w - 794) <= 3, JSON.stringify(s0));

  // Deep in the document, off centre: the point under the pointer stays.
  await page.evaluate(() => { const s = document.querySelector('.pdf-pages-scroll'); s.scrollTop = document.querySelectorAll('.pdf-page')[20].offsetTop + 100; });
  await page.waitForTimeout(500);
  const [x, y] = [520, 380];
  const a = await under(page, x, y);
  const mid = await pinch(page, x, y, 2);
  const s1 = await until(page, async () => (await state(page)).level === '200%', 3000).then(() => state(page));
  ok('a pinch zooms the pages while it moves, and stays', Math.abs(mid - s0.w * 2) < 4 && s1.level === '200%', JSON.stringify({ mid, s1 }));
  ok('…around the pointer', near(a, await under(page, x, y)), JSON.stringify([a, await under(page, x, y)]));
  await page.mouse.move(x, y);
  await page.keyboard.down('Meta');
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -15);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(500);
  const s2 = await state(page);
  ok('Cmd + wheel zooms on, around the pointer', s2.w > s1.w * 1.5 && near(a, await under(page, x, y)), JSON.stringify([s2, a, await under(page, x, y)]));
  ok('neither zoomed the app', s2.vv === 1 && s2.appZoom === s0.appZoom, JSON.stringify(s2));
  const sharp = await until(page, async () => page.evaluate(() => {
    const c = [...document.querySelectorAll('.pdf-page-detail')].find((d) => d.width > 0);
    return !!c && c.width / c.getBoundingClientRect().width >= devicePixelRatio * 0.98;
  }), 6000);
  ok('the part on screen is drawn at the screen\'s full sharpness', sharp);
  ok(`a long PDF stays light: ${s2.canvases} of ${s2.pages} pages hold a canvas (${s2.mpx.toFixed(0)} Mpx)`, s2.canvases <= 6 && s2.mpx < 60);
  await page.mouse.move(5, 5);

  await page.keyboard.press('Meta+0');
  await page.waitForTimeout(300);
  const k0 = (await state(page)).level;
  await page.keyboard.press('Meta+Equal');
  await page.waitForTimeout(300);
  const k1 = (await state(page)).level;
  await page.keyboard.press('Meta+Minus');
  await page.keyboard.press('Meta+Minus');
  await page.waitForTimeout(400);
  const k2 = (await state(page)).level;
  ok('Cmd 0, Cmd +, Cmd -', k0 === '100%' && k1 === '125%' && ['75%', '90%'].includes(k2), [k0, k1, k2].join(' '));
  await page.getByLabel('Zoom in').click();
  await page.waitForTimeout(300);
  ok('the + button zooms', parseInt((await state(page)).level, 10) > parseInt(k2, 10));
  await page.keyboard.press('Meta+0');

  // Find: a word on page 25, from page 21; a phrase across the whole document.
  await page.keyboard.press('Meta+f');
  await page.getByLabel('Find in PDF').fill('lighthouse KEEPER');
  ok('find reaches a page that is not drawn yet, and marks the word', await until(page, async () => page.evaluate(() => {
    const m = document.querySelector('.pdf-mark[data-active]'); const r = m?.getBoundingClientRect();
    return !!r && Number(m.closest('.pdf-page').dataset.page) === 24 && r.top > 60 && r.bottom < innerHeight && r.width > 60;
  }), 8000));
  const markOnWord = await page.evaluate(() => {
    const m = document.querySelector('.pdf-mark[data-active]').getBoundingClientRect();
    const t = [...document.querySelectorAll('.pdf-page[data-page="24"] .pdf-text span')].find((s) => s.textContent.includes('Lighthouse')).getBoundingClientRect();
    return m.left >= t.left - 1 && m.right <= t.right + 1 && Math.abs(m.top - t.top) < 6;
  });
  ok('…on the word itself', markOnWord);
  ok('…and that page is drawn', await until(page, async () => (await page.locator('.pdf-page[data-page="24"][data-drawn]').count()) === 1, 8000));
  await page.waitForTimeout(400); // it fades in
  await page.screenshot({ path: join(OUT, 'after-find.png') });
  await page.keyboard.press('Escape');
  ok('Esc closes find first, not the PDF', (await page.locator('.pdf-find').count()) === 0 && (await page.locator('.pdf-viewer').count()) === 1);

  // The words lie exactly over their picture: a drag selects them.
  const line = page.locator('.pdf-page[data-page="24"] .pdf-text span').filter({ hasText: 'The quick brown fox' }).first();
  const lb = await line.boundingBox();
  await page.mouse.move(lb.x + 2, lb.y + lb.height / 2);
  await page.mouse.down();
  await page.mouse.move(lb.x + lb.width - 2, lb.y + lb.height / 2, { steps: 6 });
  await page.mouse.up();
  const picked = await page.evaluate(() => String(getSelection()));
  await page.mouse.move(lb.x + 2, lb.y + lb.height / 2);
  await page.mouse.down();
  const guarded = await page.evaluate(() => !!document.querySelector('.pdf-page[data-page="24"] .pdf-text[data-selecting]'));
  await page.mouse.up();
  ok('a selection is held to its page while the mouse is down', guarded);
  ok('a drag selects the text', /quick brown fox jumps/.test(picked), picked);
  await page.keyboard.press('Meta+a');
  // Copied at once, before the far pages are read: what lands on the clipboard is still all of it.
  const all = await page.evaluate(async () => {
    let written = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async ([item]) => { written = await (await item.getType('text/plain')).text(); } } });
    const dt = new DataTransfer(); const e = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
    let heard = false;
    document.addEventListener('copy', () => { heard = true; }, { once: true });
    document.querySelector('.pdf-text').dispatchEvent(e);
    for (let i = 0; i < 80 && !written && !dt.getData('text/plain'); i++) await new Promise((r) => setTimeout(r, 100));
    const t = written || dt.getData('text/plain');
    return { whole: t.includes('sayfa 1.') && t.includes('sayfa 40.'), heard };
  });
  ok('select all, copy: the whole document\'s text, and no board hears the copy', all.whole && !all.heard, JSON.stringify(all));
  ok('the document\'s links are there', await page.locator('.pdf-link[href="https://example.com/"]').count().then((n) => n > 0));
  await page.keyboard.press('Escape');
  ok('Esc closes the PDF', await until(page, async () => (await page.locator('.pdf-viewer').count()) === 0, 3000));
}

/** The same reader inside a board's page panel: it zooms there, and the board under it does not move. */
async function walkBoard(page) {
  await page.getByRole('button', { name: 'Whiteboard', exact: true }).or(page.getByRole('tab', { name: 'Whiteboard', exact: true })).or(page.getByRole('link', { name: 'Whiteboard', exact: true })).first().click();
  const card = page.locator('.wb-widget').filter({ hasText: 'Pricing sheet' }).first();
  await card.waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  const c = await card.boundingBox(); // the canvas lies over it: a real mouse press, not a click on the card
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  const reader = page.locator('.wb-page-panel .pdf-viewer--embedded');
  ok('board panel: the PDF is drawn', await until(page, async () => (await reader.locator('.pdf-page[data-drawn]').count()) > 0, 15000));
  await page.waitForTimeout(800);
  const boardW = () => page.evaluate(() => document.querySelector('.wb-widget').getBoundingClientRect().width);
  const pageW = () => page.evaluate(() => document.querySelector('.wb-page-panel .pdf-page').getBoundingClientRect().width);
  const [b0, w0, r] = [await boardW(), await pageW(), await page.locator('.wb-page-panel .pdf-pages-scroll').boundingBox()];
  const [x, y] = [r.x + r.width / 3, r.y + 90];
  await pinch(page, x, y, 2);
  await page.waitForTimeout(500);
  const w1 = await pageW();
  await page.mouse.move(x, y);
  await page.keyboard.down('Meta');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -15);
  await page.keyboard.up('Meta');
  await page.waitForTimeout(500);
  const w2 = await pageW();
  ok('board panel: a pinch and Cmd + wheel zoom the PDF', w1 > w0 * 1.9 && w2 > w1 * 1.2, [w0, w1, w2].join(' '));
  ok('…and the board stays as it was', Math.abs((await boardW()) - b0) < 0.5, `${b0} ${await boardW()}`);
  await page.screenshot({ path: join(OUT, 'after-board-panel.png') });
  await page.keyboard.press('Meta+f');
  await page.getByLabel('Find in PDF').fill('fox');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  ok('board panel: Esc closes find first, the panel stays', (await page.locator('.pdf-find').count()) === 0 && (await reader.count()) === 1);
}

/** The reader on a touch phone: whole pages at the width, fingers zoom, none of the Mac's bar. */
async function walkTouch(browser, base) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await ctx.addInitScript(desktopShell(KEY));
  await markAnnouncementsSeen(ctx, base);
  const page = await ctx.newPage();
  await page.goto(`${base}/?vault=harbor`, { waitUntil: 'domcontentloaded' });
  await openPdf(page);
  const drawn = await until(page, async () => (await page.locator('.pdf-page[data-drawn]').count()) > 0, 15000);
  const s = await page.evaluate(() => ({ desk: !!document.querySelector('.pdf-pages[data-desk]'), bar: document.querySelectorAll('.pdf-bar, .pdf-text').length, page: document.querySelector('.pdf-page').getBoundingClientRect().width, view: document.querySelector('.pdf-pages-scroll').clientWidth }));
  ok('touch: the pages fill the width, with no bar and no text layer', drawn && !s.desk && s.bar === 0 && Math.abs(s.view - 16 - s.page) < 2, JSON.stringify(s));
  await page.screenshot({ path: join(OUT, 'after-touch.png') });
  await ctx.close();
}

async function main() {
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, chatView: true, screenMigrated: true, superAgent: true, lightMode: 'off' }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'harbor', PROJ], { cwd: PROJ, env: env(), encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(add.stderr || add.stdout);
  const pw = await import('playwright');
  const maker = await pw.chromium.launch();
  await fixtures(maker);
  await maker.close();
  execFileSync('npx', ['--yes', 'tsx', join(REPO, 'scripts', 'verify', 'threads-dosya-ac-seed.ts'), PROJ, join(SCRATCH, 'report.pdf'), join(SCRATCH, 'chart.png')], { env: env(), cwd: REPO });
  if (!BEFORE) {
    const dc = (...a) => { const r = spawnSync(process.execPath, [CLI, 'whiteboard', ...a], { cwd: PROJ, env: env(), encoding: 'utf-8' }); if (r.status !== 0) throw new Error(r.stderr || r.stdout); };
    copyFileSync(join(SCRATCH, 'report.pdf'), join(PROJ, 'pricing.pdf'));
    dc('create', 'Desk');
    dc('add', 'desk', 'knowledge', '--ref', 'pricing.pdf', '--title', 'Pricing sheet');
  }
  const port = await freePort();
  const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
  const base = `http://127.0.0.1:${port}`;
  const stop = () => { srv.kill(); rmSync(SCRATCH, { recursive: true, force: true }); };
  if (SERVE) {
    console.log(`serving ${base}/?vault=harbor key=${KEY}`);
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { stop(); process.exit(0); });
    await new Promise(() => {});
  }
  const browser = await pw.webkit.launch();
  try {
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: theme });
      await ctx.addInitScript(desktopShell(KEY));
      await ctx.addInitScript(LIGHTS);
      if (BEFORE) await ctx.addInitScript("addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--window-top', '0px'))");
      await markAnnouncementsSeen(ctx, base);
      const page = await ctx.newPage();
      await page.goto(`${base}/?vault=harbor`, { waitUntil: 'domcontentloaded' });
      await applyTheme(page, theme);
      await openPdf(page);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(OUT, `${BEFORE ? 'before' : 'after'}-${theme}.png`) });
      if (BEFORE) { await ctx.close(); continue; }
      if (theme === 'light') await walk(page);
      else {
        await pinch(page, 300, 260, 2);
        await page.waitForTimeout(1500);
        await page.screenshot({ path: join(OUT, 'after-dark-zoom.png') });
      }
      if (theme === 'light') {
        await openPdf(page).catch(async () => { await pdfFile(page).click(); });
        await until(page, async () => (await page.locator('.pdf-page[data-drawn]').count()) > 0, 8000);
        await pinch(page, 300, 260, 2);
        await page.waitForTimeout(1500);
        await page.screenshot({ path: join(OUT, 'after-light-zoom.png') });
        await page.keyboard.press('Escape');
        await page.goto(`${base}/?vault=harbor#wb=desk`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await walkBoard(page).catch(async (e) => { await page.screenshot({ path: join(OUT, 'board-failed.png') }); ok('board panel: the walk ran', false, e.message); });
        await walkTouch(browser, base).catch((e) => ok('touch: the walk ran', false, e.message));
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    stop();
  }
  if (!BEFORE) console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
