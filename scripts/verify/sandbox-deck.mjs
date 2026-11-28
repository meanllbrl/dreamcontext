#!/usr/bin/env node
/**
 * A slide deck in a project page steps in the app (owner video, 2026-11-28: in the side panel,
 * "Önceki / Sonraki" moved the counter 5/7 → 3/7 while the same slides stayed on screen).
 *
 *   npm run build && node scripts/verify/sandbox-deck.mjs
 *   VERIFY_DECK=<an .html deck> node scripts/verify/sandbox-deck.mjs   # a real deck instead of the fixture
 *
 * WHAT IT DRIVES: the real dashboard server on a scratch HOME, the real dashboard in Chromium,
 * and a stand-in `claude` that, as the Super Agent, runs `super open web <deck>` (no tokens). The
 * page is drawn by the same reader (`DocumentReader`, sandboxed srcdoc) the side panel uses.
 *
 * THE FIXTURE is the shape of the owner's deck with fictional content: a PASTED copy of the kit
 * carrying the old fullscreen rule (`html[data-dc-mode="full"] .dc-slide { display: flex }`),
 * `data-dc-mode="full"` on its root, `.dc-slide:not(.on) { display: none }`, a step function
 * that ends in `history.replaceState(null, '', '#n')`, arrow keys, and an `<a href="#4">` whose
 * `hashchange` opens slide 4.
 *
 * WHAT IT PROVES, in Chromium and WebKit (the desktop app's engine): one slide on screen at the start; Next shows slide 2 alone and the counter
 * says 2; ArrowRight shows slide 3; the `#4` link shows slide 4 and the frame is not torn
 * away; Previous goes back; no page error. Screenshots (before and after Next):
 * $VERIFY_OUT/result-1.png, result-2.png (webkit-result-*.png for WebKit). Exit 0 iff all pass.
 */
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, freePort, readJson, reporter, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-sandbox-deck-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'pocket-ledger');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = process.env.VERIFY_OUT || join(REPO, 'tmp', 'sandbox-deck');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const DECK = process.env.VERIFY_DECK || '';
const PAGE = '_dream_context/tmp/kit/deck.html';

const MAIN = `
  if (text.startsWith('[super handover]')) { report({ kind: 'verb', steps: [cli('super', 'open', 'web', ${JSON.stringify(PAGE)})] }); return 'arranged'; }
  return 'ok';`;

/** The kit as an older release shipped it: its fullscreen slide rule set `display: flex` at 0,2,1. */
function oldKitCopy() {
  const kit = readFileSync(join(REPO, 'dashboard/src/components/sleepy/chat/chat-html-kit.css'), 'utf-8');
  return kit.replace(':where(html[data-dc-mode="full"]) .dc-slide {', 'html[data-dc-mode="full"] .dc-slide {');
}

const slide = (n, title) => `<section class="dc-slide"><span class="dc-label">Pocket Ledger · ${n} / 5</span><h1 class="dc-h1" id="h${n}">${title}</h1><p class="dc-p">Slide ${n} of the quarterly review.</p>${n === 1 ? '<p class="dc-p"><a id="jump" href="#4">Jump to the budget slide</a></p>' : ''}</section>`;

const FIXTURE = `<!doctype html><html lang="en" data-dc-mode="full"><head><meta charset="utf-8"><title>Quarter review</title>
<style>@layer fallback { :root { --chat-text: 15px; } }
${oldKitCopy()}
.dc-slide:not(.on) { display: none; }
.nav { position: fixed; left: 0; right: 0; bottom: 0; display: flex; justify-content: center; gap: 14px; padding: 10px; background: var(--color-bg); border-top: 1px solid var(--color-border); }
</style></head><body><main class="deck"><div class="dc-slides">
${slide(1, 'Receipts doubled this quarter')}
${slide(2, 'Where the receipts came from')}
${slide(3, 'What the scanner missed')}
${slide(4, 'Budget for next quarter')}
${slide(5, 'What we ask you to decide')}
</div></main>
<nav class="nav"><button class="dc-btn geri">‹ Previous</button><span class="say"></span><button class="dc-btn ileri">Next ›</button></nav>
<script>(() => {
  const s = [...document.querySelectorAll('.dc-slide')];
  const say = document.querySelector('.nav .say');
  let i = Math.min(s.length - 1, Math.max(0, (parseInt(location.hash.slice(1), 10) || 1) - 1));
  const show = (n) => { i = Math.min(s.length - 1, Math.max(0, n)); s.forEach((el, k) => el.classList.toggle('on', k === i)); say.textContent = (i + 1) + ' / ' + s.length; history.replaceState(null, '', '#' + (i + 1)); window.scrollTo(0, 0); };
  document.addEventListener('keydown', (e) => {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); show(i + 1); }
    if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); show(i - 1); }
  });
  window.addEventListener('hashchange', () => show((parseInt(location.hash.slice(1), 10) || 1) - 1));
  document.querySelector('.nav .geri').onclick = () => show(i - 1);
  document.querySelector('.nav .ileri').onclick = () => show(i + 1);
  show(i);
})();</script></body></html>`;

const { result, ok, summary } = reporter();
const env = () => cleanEnv(HOME);

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, '_dream_context', 'tmp', 'kit'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'classic' }));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off',
    superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'pocket-ledger', PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
  if (DECK) copyFileSync(DECK, join(PROJ, PAGE));
  else writeFileSync(join(PROJ, PAGE), FIXTURE);
}

const idOf = (ref) => readJson(join(PROJ, '_dream_context', 'state', '.super-agent.json'), { containers: [] }).containers.find((c) => c.ref === ref)?.id;
const card = (page, id) => page.locator(`[data-testid="super-container"][data-container-id="${id}"]`);
const settle = (page) => until(page, async () => (await page.locator('[data-super-motion="running"]').count()) === 0, 8000).then(() => page.waitForTimeout(900));

async function openStage(page, base) {
  await page.goto(`${base}/?vault=pocket-ledger`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  ok('a chat opens', await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0));
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  ok('the stage shows', await until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0));
}

/** Which slides are on screen, and what the counter says. */
const readDeck = (frame) => frame.evaluate(() => ({
  shown: [...document.querySelectorAll('.dc-slide')].map((s, k) => (getComputedStyle(s).display !== 'none' ? k + 1 : 0)).filter(Boolean),
  say: (document.querySelector('.nav .say, .say, [class*="say"]')?.textContent || '').trim(),
  url: location.href,
}));

let server = null;
let browser = null;
let lastPage = null;
try {
  const pw = await import('@playwright/test');
  const port = await freePort();
  setupScratch();
  server = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
  const base = `http://127.0.0.1:${port}`;
  // Both engines: WebKit is the desktop app's, and it alone fires a frame `load` on a fragment change.
  for (const engine of ['chromium', 'webkit']) {
  const P = engine === 'chromium' ? '' : `${engine}-`;
  browser = await pw[engine].launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  lastPage = page;
  const watch = watchPage(page, 'stage', { expected: [/Content Security Policy/] });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  console.log(`\n── ${engine}: the deck opens as a page (${DECK || 'fixture'})`);
  await openStage(page, base);
  ok('the page is on the stage', await until(page, async () => !!idOf(PAGE), 60000));
  await settle(page);
  const id = idOf(PAGE);
  ok('…in its sandboxed frame', await until(page, async () => (await card(page, id).locator('iframe.doc-reader-html-frame').count()) > 0, 20000));
  const iframe = card(page, id).locator('iframe.doc-reader-html-frame').first();
  ok('the sandbox grant is unchanged (allow-scripts only, allow="")', (await iframe.getAttribute('sandbox')) === 'allow-scripts' && (await iframe.getAttribute('allow')) === '');
  const frame = await (await iframe.elementHandle({ timeout: 20000 })).contentFrame();
  const csp = await frame.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  ok("the frame's CSP is unchanged (default-src 'none', no host)", csp.includes("default-src 'none'") && !/https?:|'self'|blob:/.test(csp), csp);
  await page.waitForTimeout(800);

  const d0 = await readDeck(frame);
  console.log(`  · start ${JSON.stringify(d0)}`);
  ok('one slide on screen at the start', d0.shown.length === 1 && d0.shown[0] === 1, JSON.stringify(d0));
  await card(page, id).screenshot({ path: join(OUT, `${P}result-1.png`) });

  await frame.locator('.nav .ileri, button:has-text("Sonraki"), button:has-text("Next")').first().click();
  await page.waitForTimeout(400);
  const d1 = await readDeck(frame);
  console.log(`  · after Next ${JSON.stringify(d1)}`);
  ok('Next shows slide 2 alone and the counter says 2', d1.shown.join() === '2' && d1.say.startsWith('2'), JSON.stringify(d1));
  await card(page, id).screenshot({ path: join(OUT, `${P}result-2.png`) });

  await frame.locator('body').press('ArrowRight');
  await page.waitForTimeout(400);
  const d2 = await readDeck(frame);
  ok('ArrowRight shows slide 3', d2.shown.join() === '3', JSON.stringify(d2));

  await frame.locator('.nav .geri, button:has-text("Önceki"), button:has-text("Previous")').first().click();
  await page.waitForTimeout(400);
  const d3 = await readDeck(frame);
  ok('Previous goes back to slide 2', d3.shown.join() === '2', JSON.stringify(d3));

  if (!DECK) {
    await frame.locator('.nav .geri').click();
    await page.waitForTimeout(300);
    const backStack = await page.evaluate(() => history.length);
    await frame.locator('#jump').click();
    await page.waitForTimeout(600);
    const torn = await card(page, id).getByText(/tried to open another web page/).count();
    ok('the #4 link stays in the page (the frame is not torn away)', torn === 0 && (await card(page, id).locator('iframe.doc-reader-html-frame').count()) > 0);
    ok('…and adds nothing to the app Back history (Back never lands on the frame)', (await page.evaluate(() => history.length)) === backStack);
    const f2 = await (await card(page, id).locator('iframe.doc-reader-html-frame').first().elementHandle()).contentFrame();
    const d4 = await readDeck(f2);
    ok('…and opens slide 4', d4.shown.join() === '4' && d4.url.endsWith('#4'), JSON.stringify(d4));
    await card(page, id).screenshot({ path: join(OUT, `${P}result-3-link.png`) });
  }

  ok('no page error (history.replaceState no longer throws)', pageErrors.length === 0, pageErrors.slice(0, 3).join('\n'));
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 5).join('\n'));
  await context.close();
  await browser.close();
  browser = null;
  }
} catch (e) {
  result.fails.push(`crashed: ${e?.stack || e}`);
  if (lastPage) await lastPage.screenshot({ path: join(OUT, 'crash.png') }).catch(() => {});
  console.log(`  ✗ crashed: ${e?.stack || e}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
}
console.log(`\n${summary()}. Screenshots: ${OUT}`);
process.exit(result.fails.length === 0 ? 0 : 1);
