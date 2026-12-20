#!/usr/bin/env node
/**
 * The board's Comment tool is one of Excalidraw's tools (owner, 3 Dec, board pwa-02-all-chats):
 *  - normal: the select tool lit, the Comment tool not;
 *  - Comment on (its button or C): it alone is lit (no Excalidraw tool beside it), one hint only;
 *  - one press on the button: tool AND Comments panel; the next press: both off (5 Dec);
 *  - every tool shortcut and every tool button closes it and moves to that tool;
 *  - Esc closes it and the select tool comes back; C opens and closes it.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-comment-tool.mjs [outDir]
 *
 * Real dashboard (Vite dev) on a scratch HOME and vault; 1440x900, dark and light.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const REPO = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'wb-comment-tool'));
mkdirSync(OUT, { recursive: true });

const app = await openApp({ suite: 'wb-comment-tool' });
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k))), HOME: app.home, PATH: `${join(app.home, '.local', 'bin')}:${process.env.PATH}` };
const CLI = join(REPO, 'src', 'cli', 'index.ts');
const dc = (args) => {
  const r = spawnSync('npx', ['--yes', 'tsx', CLI, ...args], { cwd: app.proj, env, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`seed: dreamcontext ${args.slice(0, 3).join(' ')}: ${(r.stderr || r.stdout).slice(-240)}`);
  return r.stdout;
};

dc(['whiteboard', 'create', 'All chats']);
const spec = join(app.proj, 'spec.json');
writeFileSync(spec, JSON.stringify({ elements: [{ type: 'row', gap: 60, items: ['Inbox', 'Thread', 'Reply'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 220, h: 110 })) }] }));
dc(['whiteboard', 'draw', 'all-chats', '--spec', spec]);

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
};

/** What is lit: Excalidraw's checked tool, the Comment tool, the capture, the hints shown. */
const state = (page) => page.evaluate(() => {
  const checked = [...document.querySelectorAll('.excalidraw .App-toolbar input[type="radio"]:checked')].map((i) => i.getAttribute('data-testid') ?? i.getAttribute('aria-label'));
  const tool = document.querySelector('[data-testid="wb-comment-tool"]');
  return {
    checked,
    comment: tool?.getAttribute('aria-pressed') === 'true',
    capture: !!document.querySelector('[data-testid="wb-comment-capture"]'),
    hints: [...document.querySelectorAll('.excalidraw .HintViewer, .wbc-hint')].map((h) => h.textContent?.trim()).filter(Boolean),
  };
});

const browser = await chromium.launch();
let shot = 0;
for (const theme of ['dark', 'light']) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  // Failed loads are judged by their response (the Super's first-read 403 is expected with no Super).
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('response', (r) => { const u = r.url().replace(app.base, ''); if (r.status() >= 400 && !(r.status() === 403 && /^\/api\/super\/first-read/.test(u))) errors.push(`HTTP ${r.status()} ${u}`); });
  await page.goto(`${app.base}/?vault=proj#whiteboard=all-chats`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('ns-titlebar').waitFor({ timeout: 60_000 });
  await page.getByTestId('ns-tab-whiteboards').click().catch(() => {});
  await page.waitForSelector('.excalidraw', { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const row = page.locator('.wbx-row', { hasText: 'All chats' }).first();
  if (await row.count()) { await row.click().catch(() => {}); await page.waitForTimeout(1500); }
  await page.getByTestId('wb-comment-tool').waitFor({ timeout: 20_000 });
  // The first press, on a board that has a comment (owner, 5 Dec): one press = tool AND panel.
  if (theme === 'dark') {
    const made = await page.request.post(`${app.base}/api/whiteboards/all-chats/comments`, { headers: { 'X-Dreamcontext-Vault': 'proj' }, data: { text: 'Is this inbox right?', x: 100, y: 100 } });
    check('seed: a comment posted', made.ok(), String(made.status()));
  }
  await page.getByTestId('wb-comment-count').waitFor({ timeout: 20_000 });
  const panel = page.getByTestId('wb-comments-panel');
  const press = async () => { await page.getByTestId('wb-comment-tool').click(); await page.waitForTimeout(400); return { ...(await state(page)), panel: await panel.isVisible() }; };
  let p = await press();
  check(`${theme} first press: tool on AND panel open`, p.comment && p.panel, JSON.stringify(p));
  await page.screenshot({ path: join(OUT, `first-press-${theme}.png`) });
  p = await press();
  check(`${theme} second press: tool off AND panel closed`, !p.comment && !p.panel, JSON.stringify(p));
  p = await press();
  check(`${theme} third press: both on again`, p.comment && p.panel, JSON.stringify(p));
  await panel.locator('.wbc-panel-head .wbc-icon-btn').click();
  await page.waitForTimeout(300);
  p = await press();
  check(`${theme} panel closed by X, one press: panel back, tool on`, p.comment && p.panel, JSON.stringify(p));
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  p = await press();
  check(`${theme} left by another tool, one press: tool on AND panel open`, p.comment && p.panel, JSON.stringify(p));
  await page.keyboard.press('Escape');
  await page.keyboard.press('v');
  await page.waitForTimeout(300);
  // Focus on the board, on an empty spot (the select tool).
  await page.mouse.click(700, 760);
  await page.waitForTimeout(300);

  let s = await state(page);
  check(`${theme} normal: the select tool lit, Comment not`, s.checked.join() === 'toolbar-selection' && !s.comment && !s.capture, JSON.stringify(s));
  await page.screenshot({ path: join(OUT, `result-${++shot}.png`) });

  await page.getByTestId('wb-comment-tool').click();
  await page.waitForTimeout(300);
  s = await state(page);
  check(`${theme} Comment button: only Comment lit`, s.comment && s.capture && s.checked.length === 0, JSON.stringify(s));
  check(`${theme} Comment button: one hint, the comment one`, s.hints.length === 1 && /comment/i.test(s.hints[0] ?? ''), JSON.stringify(s.hints));
  await page.screenshot({ path: join(OUT, `result-${++shot}.png`) });

  // Off again (Esc) before the shortcut rounds, each of which opens it with C.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  // Each tool shortcut closes the Comment tool and lands on that tool.
  const keys = { v: 'toolbar-selection', r: 'toolbar-rectangle', d: 'toolbar-diamond', o: 'toolbar-ellipse', a: 'toolbar-arrow', l: 'toolbar-line', p: 'toolbar-freedraw', t: 'toolbar-text', e: 'toolbar-eraser', h: 'toolbar-hand', 1: 'toolbar-selection', 2: 'toolbar-rectangle', 4: 'toolbar-ellipse' };
  for (const [key, want] of Object.entries(keys)) {
    await page.keyboard.press('c');
    await page.waitForTimeout(150);
    const on = await state(page);
    await page.keyboard.press(String(key));
    await page.waitForTimeout(200);
    s = await state(page);
    check(`${theme} C then ${key}: Comment off, ${want} lit`, on.comment && on.checked.length === 0 && !s.comment && !s.capture && s.checked.join() === want, JSON.stringify({ on, s }));
    // A text tool waits for a click; go back to the select tool before the next round.
    await page.keyboard.press('v');
    await page.waitForTimeout(100);
  }

  // Each tool button closes it too.
  for (const want of ['toolbar-rectangle', 'toolbar-ellipse', 'toolbar-hand', 'toolbar-selection']) {
    await page.getByTestId('wb-comment-tool').click();
    await page.waitForTimeout(150);
    await page.locator(`.excalidraw .App-toolbar [data-testid="${want}"]`).first().click({ force: true });
    await page.waitForTimeout(200);
    s = await state(page);
    check(`${theme} Comment then the ${want} button: Comment off, it lit`, !s.comment && !s.capture && s.checked.join() === want, JSON.stringify(s));
  }

  // Esc closes it and the tool that was on before comes back (the rectangle here).
  await page.keyboard.press('r');
  await page.keyboard.press('c');
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  s = await state(page);
  check(`${theme} Esc: Comment off, the tool before (rectangle) back`, !s.comment && !s.capture && s.checked.join() === 'toolbar-rectangle', JSON.stringify(s));

  // C opens and C closes; the select tool comes back.
  await page.keyboard.press('v');
  await page.keyboard.press('c');
  await page.waitForTimeout(150);
  const on = await state(page);
  await page.keyboard.press('c');
  await page.waitForTimeout(200);
  s = await state(page);
  check(`${theme} C twice: on, then off with the select tool back`, on.comment && on.checked.length === 0 && !s.comment && s.checked.join() === 'toolbar-selection', JSON.stringify({ on, s }));

  // A click on the board still leaves a comment box (the tool works).
  await page.keyboard.press('c');
  await page.waitForTimeout(150);
  await page.mouse.click(700, 600);
  await page.waitForTimeout(400);
  check(`${theme} a click on the board opens the write box`, await page.getByTestId('wb-comment-draft').isVisible().catch(() => false));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  s = await state(page);
  check(`${theme} Esc twice: box gone, tool off, select back`, !s.comment && s.checked.join() === 'toolbar-selection', JSON.stringify(s));

  check(`${theme} console clean`, errors.length === 0, errors.join(' | '));
  await context.close();
}
await browser.close();
for (const f of app.findings) { failed += 1; console.log(`FAIL  ${f}`); }
await app.stop?.();
console.log(failed ? `\n${failed} failed` : '\nall green');
console.log(`shots: ${OUT}`);
process.exit(failed ? 1 : 0);
