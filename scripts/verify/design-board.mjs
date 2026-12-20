/**
 * A design board in the real app (task whiteboard-tasarim-modu): a copy of a real design board in a
 * scratch vault, opened at 1440 px in light and dark app theme and at 390 px. Checks the Design
 * badge, that cards render in their own theme, that a CLI token edit and a CLI master edit land on
 * the open board within a poll cycle without a page reload, and that a button copy plays hover and
 * press. Console errors and page crashes are findings.
 *   node scripts/verify/design-board.mjs --board <path to board .excalidraw.md> [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const boardFile = resolve(arg('board', ''));
const out = resolve(arg('out', join('tmp', 'design-board')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = basename(boardFile).replace(/\.excalidraw\.md$/, '');

const app = await openApp({ suite: 'design-board' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8',
});
cpSync(dirname(boardFile), join(app.proj, '_dream_context', 'whiteboards', slug), { recursive: true });

const findings = [];
// The scratch vault has no Super first read: that 403 is the harness, not the board (app.mjs knows it
// too). Its console line names no URL, so a 403 line is judged by the response listener instead.
const FIRST_READ = /status of 403/;
const notes = [];
const shots = [];
const shot = async (page, name) => { const f = join(out, `${name}.png`); await page.screenshot({ path: f }); shots.push(f); };

/** Every design card's frame and what it computes. */
const cardFacts = async (page) => {
  const facts = [];
  for (const el of await page.locator('iframe[data-dc-design]').elementHandles()) {
    const frame = await el.contentFrame();
    if (!frame) continue;
    const f = await frame.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const chip = document.querySelector('.ch');
      return {
        scheme: cs.colorScheme, primary: cs.getPropertyValue('--primary').trim(), bg: getComputedStyle(document.body).backgroundColor,
        chipOutline: chip ? getComputedStyle(chip).outlineStyle : null,
      };
    }).catch(() => null);
    if (f) facts.push(f);
  }
  return facts;
};

async function openBoard(browser, { width, height, theme }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await markAnnouncementsSeen(context, app.base);
  // Only the app window: a sandboxed card frame has no localStorage.
  await context.addInitScript((t) => { try { if (window === window.top) localStorage.setItem('dreamcontext-theme', t); } catch { /* a card frame */ } }, theme);
  const page = await context.newPage();
  const where = `${theme}@${width}`;
  page.on('pageerror', (e) => findings.push(`${where} crash: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !FIRST_READ.test(m.text())) findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/super/first-read')) findings.push(`${where} ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await sleep(1500);
  // The #wb= hash names the board; the Whiteboard page opens it (the phone keeps it under More).
  const tab = page.getByText('Whiteboard', { exact: true }).first();
  if (await tab.isVisible().catch(() => false)) await tab.click();
  else {
    await page.getByRole('button', { name: /More/ }).first().click();
    await page.getByText('Whiteboard', { exact: true }).first().click();
  }
  const canvas = page.locator('.excalidraw canvas.static').first();
  if (!(await canvas.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false))) {
    await shot(page, `${theme}-${width}-stuck`);
    throw new Error(`${where}: the board did not open`);
  }
  await sleep(3000);
  return { context, page, where };
}

const fit = async (page) => {
  await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 300 } }).catch(() => {});
  await page.keyboard.press('Shift+1');
  await sleep(4000);
};
/** Zoom in around a point of the screen (ctrl + wheel, as a trackpad pinch). */
const zoomAt = async (page, x, y, steps) => {
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await sleep(120); }
  await sleep(3500);
};

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    const { context, page, where } = await openBoard(browser, { width: 1440, height: 900, theme });
    const badge = await page.getByText(/^(Tasarım|Design)$/).first().isVisible().catch(() => false);
    if (!badge) findings.push(`${where}: no Design badge in the board header`);
    await fit(page);
    await shot(page, `${theme}-1440-overview`);
    // The top of the board: themes, frames and atoms at a readable zoom.
    await zoomAt(page, 650, 230, 6);
    // A card under 360 px on screen draws a still picture (designStill.ts), not a live frame:
    // zoom on until live frames show, since the checks below read the frames' documents.
    for (let i = 0; i < 4 && !(await page.locator('iframe[data-dc-design]').count()); i++) await zoomAt(page, 650, 230, 2);
    notes.push(`${await page.locator('[data-dc-still="drawn"]').count()} design cards drawn as stills at this zoom`);
    await shot(page, `${theme}-1440-top`);
    const facts = await cardFacts(page);
    const schemes = new Set(facts.map((f) => f.scheme));
    notes.push(`${where}: ${facts.length} design cards rendered, colour-schemes ${[...schemes].join(',')}`);
    if (!facts.length) findings.push(`${where}: no design card rendered`);

    if (theme === 'light') {
      // Live edits: no reload (the window marker survives), the cards change within a poll cycle.
      await page.evaluate(() => { window.__designMarker = 1; });
      const before = (await cardFacts(page)).filter((f) => f.scheme.includes('light')).map((f) => f.primary);
      dc(['whiteboard', 'design', 'token', slug, 'primary=#7C3AED']);
      let landed = false;
      for (let i = 0; i < 20 && !landed; i++) { await sleep(1000); landed = (await cardFacts(page)).some((f) => f.primary.toLowerCase() === '#7c3aed'); }
      if (!landed) findings.push('token edit: primary=#7C3AED did not reach the open board in 20 s');
      else notes.push(`token edit landed (light primary before: ${[...new Set(before)].join(',')})`);
      await shot(page, 'light-1440-after-token');
      dc(['whiteboard', 'design', 'token', slug, `primary=${before[0] || '#FF7100'}`]);

      const chipFile = join(out, 'chip-edited.html');
      const html = dc(['whiteboard', 'design', 'show', slug, 'chip', '--raw']).trim();
      if (!html) findings.push('master edit: design show chip --raw gave nothing');
      else {
        writeFileSync(chipFile, `${html}\n<style>.ch{outline:3px solid var(--danger)}</style>\n`);
        dc(['whiteboard', 'design', 'master', slug, 'chip', '--file', chipFile]);
        let hit = false;
        for (let i = 0; i < 20 && !hit; i++) { await sleep(1000); hit = (await cardFacts(page)).some((f) => f.chipOutline === 'solid'); }
        if (!hit) findings.push('master edit: the chip outline did not reach the open board in 20 s');
        else notes.push('master edit landed (chip outline on every chip copy)');
        await shot(page, 'light-1440-after-master');
        writeFileSync(chipFile, `${html}\n`);
        dc(['whiteboard', 'design', 'master', slug, 'chip', '--file', chipFile]);
      }
      const marker = await page.evaluate(() => window.__designMarker);
      if (marker !== 1) findings.push('the page reloaded during the live edits');

      // Hover and press on a live button copy.
      const frames = await page.locator('iframe[data-dc-design]').elementHandles();
      let played = false;
      for (const el of frames) {
        const frame = await el.contentFrame();
        const btn = frame && frame.locator('.tb').first();
        if (!btn || !(await btn.count().catch(() => 0))) continue;
        const inState = await frame.evaluate(() => !!document.querySelector('[data-dc-state]:not([data-dc-state=default])'));
        if (inState) continue;
        const box = await btn.boundingBox().catch(() => null);
        if (!box) continue;
        if (box.y < 120 || box.y > 700 || box.x < 250 || box.x > 1400) continue;
        // Excalidraw hands the pointer to an embed once it is selected and clicked again.
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(500);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(500);
        await page.mouse.move(box.x - 40, box.y - 40);
        await sleep(400);
        const rest = await btn.evaluate((b) => getComputedStyle(b).transform);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await sleep(400);
        const hover = await btn.evaluate((b) => getComputedStyle(b).filter);
        await shot(page, 'light-1440-button-hover');
        await page.mouse.down();
        await sleep(400);
        await shot(page, 'light-1440-button-press');
        const press = await btn.evaluate((b) => getComputedStyle(b).transform);
        await page.mouse.up();
        notes.push(`button copy: rest transform ${rest}, hover filter ${hover}, press transform ${press}`);
        played = hover !== 'none' && press !== rest;
        if (!played) findings.push(`button copy did not play hover and press (hover ${hover}, press ${press})`);
        break;
      }
      if (!played) notes.push('button hover/press: no live button copy reachable under the pointer at this zoom (states sheet shows them frozen)');
    }
    await context.close();
    void where;
  }
  const phone = await openBoard(browser, { width: 390, height: 844, theme: 'light' });
  await fit(phone.page);
  await shot(phone.page, 'light-390');
  await phone.context.close();
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser.close().catch(() => {});
  await app.stop();
}
const after = readFileSync(join(app.proj, '_dream_context', 'whiteboards', slug, `${slug}.excalidraw.md`), 'utf-8').length;
notes.push(`scratch board size after: ${after}`);
for (const f of shots) console.log(`screenshot: ${f}`);
for (const n of notes) console.log(`NOTE: ${n}`);
for (const f of findings) console.log(`FINDING: ${f}`);
console.log(findings.length ? `${findings.length} finding(s)` : 'CLEAN');
process.exit(findings.length ? 1 : 0);
