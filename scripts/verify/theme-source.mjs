/**
 * Real-app proof for a design board's theme source (tema-kaynagi): in a scratch vault, "UI UX"
 * holds the brand theme and "Calendar" (its own preset theme, a button master and light/dark
 * instances) takes its themes from it with `design theme-source`. Screenshots at the reference
 * width (1800 css px at 2x) and a phone width, then a live token change on UI UX must redraw
 * Calendar's open cards with no reload. Console errors and failed requests are findings.
 *   node scripts/verify/theme-source.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'theme-source')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'theme-source' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
});
const file = (name, text) => { const p = join(app.proj, name); writeFileSync(p, text); return p; };

const findings = [];
const notes = [];
const shots = [];
const FIRST_READ = /status of 403/;
const shot = async (page, name) => { const f = join(out, `${name}.png`); await page.screenshot({ path: f }); shots.push(f); };

// The boards, through the CLI the owner's agents use.
dc(['whiteboard', 'create', 'UI UX', '--design']);
dc(['whiteboard', 'design', 'init', 'ui-ux', '--preset', 'none']);
dc(['whiteboard', 'design', 'token', 'ui-ux', 'primary=#FF7100', 'primary-press=#E66500', 'on-primary=#FFFFFF']);
dc(['whiteboard', 'design', 'token', 'ui-ux', '--theme', 'dark', 'primary=#FF8533']);
// A palette taller than a theme card (long oklch values wrap their labels): the source card must still show it whole.
dc(['whiteboard', 'design', 'token', 'ui-ux', ...Array.from({ length: 40 }, (_, i) => `brand-${String(i).padStart(2, '0')}=oklch(0.${50 + i} 0.18 ${i * 9} / 0.9)`)]);
dc(['whiteboard', 'create', 'Calendar', '--design']);
dc(['whiteboard', 'design', 'init', 'calendar', '--preset', 'none']);
const BUTTON = '<script type="application/json" data-dc-master>{"level":"atom","size":[220,64],"props":{"label":"Ders ekle"}}</script>'
  + '<style>.b{display:flex;align-items:center;justify-content:center;height:100%;background:var(--primary);color:var(--on-primary);border-radius:var(--radius-m);font:var(--text-label)}</style><button class="b">{{label}}</button>';
dc(['whiteboard', 'design', 'master', 'calendar', 'button', '--file', file('button.html', BUTTON)]);
dc(['whiteboard', 'design', 'use', 'calendar', 'button', '--theme', 'light,dark', '--tag', 'atoms']);
notes.push(dc(['whiteboard', 'design', 'theme-source', 'calendar', '--from', 'ui-ux', '--dry-run']).trim().split('\n').join(' | '));
notes.push(dc(['whiteboard', 'design', 'theme-source', 'calendar', '--from', 'ui-ux']).trim().split('\n')[0]);
notes.push(dc(['whiteboard', 'design', 'users', 'ui-ux']).trim().split('\n').join(' | '));

async function openBoard(browser, { slug, width, height, scale }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const where = `${slug}@${width}`;
  page.on('pageerror', (e) => findings.push(`${where} crash: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !FIRST_READ.test(m.text())) findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/super/first-read')) findings.push(`${where} ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await sleep(1500);
  const tab = page.getByText('Whiteboard', { exact: true }).first();
  if (await tab.isVisible().catch(() => false)) await tab.click();
  else {
    await page.getByRole('button', { name: /More/ }).first().click();
    await page.getByText('Whiteboard', { exact: true }).first().click();
  }
  const canvas = page.locator('.excalidraw canvas.static').first();
  if (!(await canvas.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false))) throw new Error(`${where}: the board did not open`);
  await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 300 } }).catch(() => {});
  await page.keyboard.press('Shift+1');
  await sleep(5000);
  return { context, page };
}
/** The `--primary` every design frame on the page computes. */
const primaries = async (page) => {
  const out = [];
  for (const el of await page.locator('iframe[data-dc-design]').elementHandles()) {
    const frame = await el.contentFrame();
    if (frame) out.push(await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()).catch(() => '?'));
  }
  return out;
};

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const desk = await openBoard(browser, { slug: 'calendar', width: 1800, height: 1169, scale: 2 });
  const before = await primaries(desk.page);
  notes.push(`calendar frames --primary: ${before.join(', ')}`);
  if (!before.some((v) => /#ff7100/i.test(v)) || !before.some((v) => /#ff8533/i.test(v))) findings.push(`calendar does not draw UI UX's light and dark primaries: ${before.join(', ')}`);
  const box = await desk.page.locator('[data-testid=wb-design-lib-link]').first().innerText().catch(() => '');
  notes.push(`source card header link: ${box.trim() || '(none)'}`);
  if (!box) findings.push('no source card header naming UI UX');
  await shot(desk.page, 'result-1');
  // A token change on UI UX reaches the open Calendar within the poll, no reload.
  dc(['whiteboard', 'design', 'token', 'ui-ux', 'primary=#0A84FF']);
  const t0 = Date.now();
  let after = [];
  while (Date.now() - t0 < 25_000) { after = await primaries(desk.page); if (after.some((v) => /#0a84ff/i.test(v))) break; await sleep(500); }
  if (!after.some((v) => /#0a84ff/i.test(v))) findings.push(`a UI UX token change did not reach the open Calendar: ${after.join(', ')}`);
  else notes.push(`live token change landed in ${Date.now() - t0} ms: ${after.join(', ')}`);
  await sleep(1500);
  await shot(desk.page, 'result-2');
  // A close-up of the source card: every theme of UI UX must show whole, none cut off.
  const srcCard = desk.page.locator('[data-testid=wb-design-lib-link]').first().locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " wb-widget ")][1]');
  const srcBox = await srcCard.boundingBox().catch(() => null);
  if (!srcBox) findings.push('no source card to zoom into');
  else {
    await desk.page.mouse.click(srcBox.x + srcBox.width / 2, srcBox.y + 12);
    await sleep(400);
    await desk.page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const host = document.querySelector('.excalidraw-container') ?? document.querySelector('.excalidraw');
      if (host instanceof HTMLElement) host.focus();
    });
    await desk.page.keyboard.press('Shift+2');
    await sleep(3500);
    await desk.page.keyboard.press('Escape');
    await sleep(500);
    await shot(desk.page, 'source-card');
    // Nothing of the source card's page may fall below its frame (the composer can cover the card's foot in the shot).
    const frameEl = await srcCard.locator('iframe[data-dc-design]').first().elementHandle();
    const frame = frameEl && await frameEl.contentFrame();
    const fit = frame && await frame.evaluate(() => {
      const cols = [...document.querySelectorAll('.ts > div')];
      return { view: innerHeight, page: document.documentElement.scrollHeight, cols: cols.length, lowest: Math.max(...cols.map((c) => Math.max(...[...c.querySelectorAll('*')].map((n) => n.getBoundingClientRect().bottom)))) };
    }).catch(() => null);
    notes.push(`source card frame: ${JSON.stringify(fit)}`);
    if (!fit || fit.cols < 2) findings.push(`the source card does not show both themes: ${JSON.stringify(fit)}`);
    else if (fit.page > fit.view + 1 || fit.lowest > fit.view + 1) findings.push(`the source card cuts its themes off: ${JSON.stringify(fit)}`);
  }
  await desk.context.close();
  const phone = await openBoard(browser, { slug: 'calendar', width: 390, height: 844, scale: 3 });
  await shot(phone.page, 'result-phone');
  await phone.context.close();
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser.close().catch(() => {});
  await app.stop();
}
for (const f of shots) console.log(`screenshot: ${f}`);
for (const n of notes) console.log(`NOTE: ${n}`);
for (const f of findings) console.log(`FINDING: ${f}`);
console.log(findings.length ? `${findings.length} finding(s)` : 'CLEAN');
process.exit(findings.length ? 1 : 0);
