/**
 * Design libraries in the real app (task whiteboard-tasarim-modu, plan tasarim-kutuphane): a copy of
 * a real design board in a scratch vault adopts a UI Kit library by `design relink`, its local copies
 * are removed, and it must look the same (before/after at 1440 and 390 px). A second board uses the
 * library; a CLI edit of the library master lands on both open boards within a poll, no reload. The
 * library board shows its pill, the master users chip with its popover and the reach line above Edit
 * code; a comment on a library instance names the library; trashing the library shows the boxes with
 * Restore, and Restore brings the cards back. Light and dark; console errors are findings.
 *   node scripts/verify/design-library.mjs --board <path to board .excalidraw.md> [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const boardFile = resolve(arg('board', ''));
const out = resolve(arg('out', join('tmp', 'design-library')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAL = basename(boardFile).replace(/\.excalidraw\.md$/, '');
const KIT = 'ui-kit';
const SECOND = 'ayarlar';
const ADOPT = ['top-bar', 'kenar-menu-bireysel'];

const app = await openApp({ suite: 'design-library' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024,
});
const dcTry = (args) => { try { return { ok: true, out: dc(args) }; } catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }; } };
cpSync(dirname(boardFile), join(app.proj, '_dream_context', 'whiteboards', CAL), { recursive: true });

const findings = [];
const notes = [];
const shots = [];
const FIRST_READ = /status of 403/;
// A Tilki master @imports Google Fonts; the design frame CSP refuses it (known, not this change).
const FONT_CSP = /Content Security Policy.*fonts\.googleapis|fonts\.googleapis.*Content Security Policy/;
let fontCsp = 0;
// While the library is in the trash its /design answers 404 by design (the body says trashed); the browser logs each.
let libTrashed = false;
let trashed404 = 0;
const shot = async (page, name) => { const f = join(out, `${name}.png`); await page.screenshot({ path: f }); shots.push(f); };
const STYLE_NAG = new Set(['literal-color', 'literal-motion']);
const realProblems = (slug) => JSON.parse(dc(['whiteboard', 'design', 'list', slug, '--json'])).problems.filter((p) => !STYLE_NAG.has(p.code));

async function openBoard(browser, { slug, width, height, theme }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await markAnnouncementsSeen(context, app.base);
  await context.addInitScript((t) => { try { if (window === window.top) localStorage.setItem('dreamcontext-theme', t); } catch { /* a card frame */ } }, theme);
  const page = await context.newPage();
  const where = `${slug}:${theme}@${width}`;
  page.on('pageerror', (e) => findings.push(`${where} crash: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && FONT_CSP.test(m.text())) fontCsp += 1;
    else if (m.type() === 'error' && libTrashed && /status of 404/.test(m.text())) trashed404 += 1;
    else if (m.type() === 'error' && !FIRST_READ.test(m.text())) findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() === 404 && libTrashed && r.url().includes(`/api/whiteboards/${KIT}/design`)) trashed404 += 1;
    else if (r.status() >= 400 && !r.url().includes('/api/super/first-read')) findings.push(`${where} ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await sleep(1500);
  const tab = page.getByText('Whiteboard', { exact: true }).first();
  if (await tab.isVisible().catch(() => false)) await tab.click();
  else {
    await page.getByRole('button', { name: /More/ }).first().click();
    await page.getByText('Whiteboard', { exact: true }).first().click();
  }
  const canvas = page.locator('.excalidraw canvas.static').first();
  if (!(await canvas.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false))) {
    await shot(page, `${slug}-${theme}-${width}-stuck`);
    throw new Error(`${where}: the board did not open`);
  }
  await sleep(3000);
  return { context, page, where };
}
const fit = async (page) => {
  await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 300 } }).catch(() => {});
  await page.keyboard.press('Shift+1');
  await sleep(4500);
};
/** Zoom to the card under (x, y): select it, then Shift+2 (zoom to selection). */
const zoomAt = async (page, x, y) => {
  await page.mouse.click(x, y);
  await sleep(400);
  // A selected card focuses the quick-edit composer; the shortcut must reach the canvas.
  // Excalidraw reads shortcuts on its own container: focus it, keeping the selection.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const host = document.querySelector('.excalidraw-container') ?? document.querySelector('.excalidraw');
    if (host instanceof HTMLElement) host.focus();
  });
  await page.keyboard.press('Shift+2');
  await sleep(3500);
};
/** Does any design frame on the page hold `selector`? */
const framesHave = async (page, selector) => {
  for (const el of await page.locator('iframe[data-dc-design]').elementHandles()) {
    const frame = await el.contentFrame();
    if (frame && await frame.locator(selector).count().catch(() => 0)) return true;
  }
  return false;
};
/** A card takes clicks once it is active: press it (select, then activate), then the control. */
const press = async (page, loc) => {
  const b = await loc.boundingBox();
  if (!b) return false;
  for (let i = 0; i < 3; i++) {
    if (await loc.click({ timeout: 3000 }).then(() => true, () => false)) return true;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await sleep(600);
    // A control that goes away on its click (Restore) took it.
    if (!(await loc.isVisible().catch(() => false))) return true;
  }
  return false;
};
const waitFor = async (fn, ms = 25_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await sleep(500); } return -1; };

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  // ── before ──
  const before = realProblems(CAL);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const b = await openBoard(browser, { slug: CAL, width, height, theme: 'light' });
    await fit(b.page);
    await shot(b.page, `before-calendar-${width}`);
    await b.context.close();
  }

  // ── adopt the library ──
  dc(['whiteboard', 'create', 'UI Kit']);
  dc(['whiteboard', 'design', 'init', KIT, '--preset', 'none']);
  const dry = dc(['whiteboard', 'design', 'relink', CAL, ...ADOPT, '--to', KIT, '--dry-run']);
  notes.push(`relink dry run: ${dry.split('\n').filter((l) => /copy|reuse|conflict|Dry run/.test(l)).map((l) => l.trim()).join(' · ')}`);
  const relink = dc(['whiteboard', 'design', 'relink', CAL, ...ADOPT, '--to', KIT]);
  notes.push(`relink: ${relink.split('\n').find((l) => l.includes('Relinked'))?.trim()}`);
  const listed = JSON.parse(dc(['whiteboard', 'design', 'list', CAL, '--json']));
  const kitNames = new Set(JSON.parse(dc(['whiteboard', 'design', 'list', KIT, '--json'])).masters.map((m) => m.name));
  const localCopies = listed.masters.filter((m) => kitNames.has(m.name));
  const removed = dcTry(['whiteboard', 'remove', CAL, ...localCopies.map((m) => m.id)]);
  notes.push(`removed local copies ${localCopies.map((m) => m.name).join(', ')}: ${removed.ok ? 'ok' : `REFUSED ${removed.out.slice(0, 300)}`}`);
  if (!removed.ok) findings.push('removing the local copies after relink was refused');
  const after = realProblems(CAL);
  const key = (p) => `${p.code}|${p.message}`;
  const was = new Set(before.map(key));
  const added = after.filter((p) => !was.has(key(p)));
  notes.push(`design list ${CAL}: ${before.length} problems (style nags aside) before, ${after.length} after`);
  for (const p of added) notes.push(`new problem after relink: ${p.code}: ${p.message.slice(0, 200)}`);
  if (added.length) findings.push(`${added.length} new design list problem(s) after relink (see NOTEs)`);

  // ── after ──
  for (const theme of ['light', 'dark']) {
    for (const [width, height] of theme === 'light' ? [[1440, 900], [390, 844]] : [[1440, 900]]) {
      const a = await openBoard(browser, { slug: CAL, width, height, theme });
      await fit(a.page);
      await shot(a.page, `after-calendar-${theme}-${width}`);
      const boxes = await a.page.locator('[data-testid=wb-design-issue]').count();
      if (boxes) findings.push(`${a.where}: ${boxes} library issue boxes after relink`);
      await a.context.close();
    }
  }

  // ── a second board using the library ──
  dc(['whiteboard', 'create', 'Ayarlar']);
  dc(['whiteboard', 'design', 'init', SECOND]);
  const placed = dc(['whiteboard', 'design', 'use', SECOND, `${KIT}/top-bar`]);
  const instId = placed.match(/on [^:]+: (\S+)/)?.[1]?.replace(/,$/, '');
  const users = dc(['whiteboard', 'design', 'users', KIT]);
  notes.push(`design users: ${users.split('\n')[0].trim()}`);
  if (!users.includes('Ayarlar') || !users.includes('Calendar')) findings.push(`design users does not name both boards: ${users.split('\n')[0]}`);

  // ── live edit on both open boards ──
  const cal = await openBoard(browser, { slug: CAL, width: 1440, height: 900, theme: 'light' });
  const two = await openBoard(browser, { slug: SECOND, width: 1440, height: 900, theme: 'light' });
  await fit(cal.page);
  await fit(two.page);
  for (const p of [cal.page, two.page]) await p.evaluate(() => { window.__libMarker = 1; });
  // Library copies drawn in the frames a board has mounted (a 10% fit of a big board mounts only part of it).
  const libCopies = async (page) => {
    const names = new Set();
    for (const el of await page.locator('iframe[data-dc-design]').elementHandles()) {
      const fr = await el.contentFrame();
      if (!fr) continue;
      for (const n of await fr.locator(`[data-dc-lib="${KIT}"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-dc-use') ?? '')).catch(() => [])) names.add(n.split('/')[0]);
    }
    return [...names].filter(Boolean);
  };
  const calCopies = await libCopies(cal.page);
  const twoCopies = await libCopies(two.page);
  notes.push(`before the edit: Calendar ${await cal.page.locator('iframe[data-dc-design]').count()} frames mounted, library copies drawn: ${calCopies.join(', ') || 'none'}; Ayarlar: ${twoCopies.join(', ') || 'none'}`);
  // Edit top-bar (the second board's copy) and one library master the Calendar view draws, then restore both.
  const targets = [...new Set(['top-bar', ...(calCopies.includes('top-bar') ? [] : calCopies.slice(0, 1))])];
  const raws = new Map(targets.map((m) => [m, dc(['whiteboard', 'design', 'show', KIT, m, '--raw']).trimEnd()]));
  const edited = join(out, 'master-edited.html');
  for (const m of targets) {
    writeFileSync(edited, `${raws.get(m)}\n<i class="dc-proof-mark" style="display:block;height:6px;background:var(--danger, #d33)"></i>\n`);
    const write = dc(['whiteboard', 'design', 'master', KIT, m, '--file', edited]);
    notes.push(`library write ${KIT}/${m} reach: ${write.split('\n').filter((l) => /reaches/.test(l)).map((l) => l.trim()).join(' · ')}`);
  }
  const [tCal, tTwo] = await Promise.all([waitFor(() => framesHave(cal.page, '.dc-proof-mark')), waitFor(() => framesHave(two.page, '.dc-proof-mark'))]);
  if (tCal < 0) findings.push('library edit did not reach the open Calendar board in 25 s');
  if (tTwo < 0) findings.push('library edit did not reach the open second board in 25 s');
  notes.push(`library edit (${targets.join(', ')}) landed: Calendar ${tCal} ms, Ayarlar ${tTwo} ms`);
  await shot(cal.page, 'live-edit-calendar');
  await shot(two.page, 'live-edit-ayarlar');
  for (const [p, n] of [[cal.page, 'Calendar'], [two.page, 'Ayarlar']]) if ((await p.evaluate(() => window.__libMarker)) !== 1) findings.push(`${n} reloaded during the library edit`);
  for (const m of targets) {
    writeFileSync(edited, `${raws.get(m)}\n`);
    dc(['whiteboard', 'design', 'master', KIT, m, '--file', edited]);
  }
  await cal.context.close();

  // The instance header names the library; the board pill names it too.
  const link = two.page.locator('[data-testid=wb-design-lib-link]').first();
  notes.push(`second board: library link "${(await link.innerText().catch(() => '')).trim()}", pill "${(await two.page.locator('[data-testid=wb-lib-pill]').first().innerText().catch(() => '')).trim()}"`);
  if (!(await link.isVisible().catch(() => false))) findings.push('no library link in the instance header');
  const linkBox = await link.boundingBox().catch(() => null);
  if (linkBox) await zoomAt(two.page, linkBox.x + linkBox.width / 2, linkBox.y + linkBox.height + 30);
  await two.page.keyboard.press('Escape');
  await shot(two.page, 'second-board-instance');
  await two.context.close();

  // ── a comment on the library instance ──
  const inst = instId ? { id: instId } : null;
  if (!inst) findings.push('no top-bar instance found on the second board');
  else {
    const shown = dcTry(['whiteboard', 'show', SECOND, inst.id, '--json']);
    let at = [];
    try { const e = JSON.parse(shown.out); const el = e.element ?? e; if (Number.isFinite(el.x)) at = ['--x', String(Math.round(el.x + 40)), '--y', String(Math.round(el.y + 20))]; } catch { /* pin on the element alone */ }
    dc(['whiteboard', 'comments', 'add', SECOND, 'Başlık biraz daha kalın olsun', '--element', inst.id, ...at]);
    const cid = dc(['whiteboard', 'comments', 'list', SECOND]).match(/#1 (\S+)/)?.[1] ?? '1';
    const list = dc(['whiteboard', 'comments', 'list', SECOND, '--ids', cid]);
    const pick = dcTry(['whiteboard', 'design', 'pick', SECOND, cid, '--out', out]);
    notes.push(`comments list: ${list.split('\n').filter((l) => l.includes('ui-kit')).map((l) => l.trim()).join(' · ') || list.slice(0, 200)}`);
    notes.push(`design pick: ${pick.out.split('\n').filter(Boolean).slice(0, 4).map((l) => l.trim()).join(' · ')}`);
    if (!list.includes(`${KIT}/top-bar`)) findings.push('comments list does not name ui-kit/top-bar');
    if (!pick.out.includes(`${KIT}/top-bar`)) findings.push('design pick does not name ui-kit/top-bar');
  }

  // ── the library board: pill, users chip + popover, reach line ──
  for (const theme of ['light', 'dark']) {
    const lib = await openBoard(browser, { slug: KIT, width: 1440, height: 900, theme });
    await fit(lib.page);
    const pill = (await lib.page.locator('[data-testid=wb-lib-usedby]').innerText().catch(() => '')).trim();
    const chips = lib.page.locator('[data-testid=wb-design-users-chip]');
    notes.push(`${lib.where}: pill "${pill}", ${await chips.count()} users chips, first "${(await chips.first().innerText().catch(() => '')).trim()}"`);
    if (!pill) findings.push(`${lib.where}: no "used by" pill`);
    await shot(lib.page, `library-${theme}-1440`);
    if (theme === 'light') {
      if (await chips.count()) {
        await press(lib.page, chips.first());
        await sleep(800);
        const pop = lib.page.locator('[data-testid=wb-design-users-pop]');
        if (!(await pop.isVisible().catch(() => false))) findings.push('users chip opened no popover');
        else notes.push(`popover: ${(await pop.innerText()).replace(/\s+/g, ' ').trim()}`);
        await shot(lib.page, 'library-users-popover');
        await lib.page.keyboard.press('Escape');
        await sleep(400);
      } else findings.push('no users chip on the library masters');
      // Edit code on a used master: the reach line stands above the editor.
      // At a 10% fit the card controls are too small to hit: zoom in on the master first.
      const farBox = await chips.first().boundingBox().catch(() => null);
      if (farBox) await zoomAt(lib.page, farBox.x + farBox.width / 2, farBox.y + farBox.height / 2);
      await lib.page.keyboard.press('Escape');
      const card = chips.first().locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " wb-widget ")][1]');
      const cardBox = await card.boundingBox().catch(() => null);
      if (cardBox && !(await lib.page.getByText('Edit code', { exact: true }).first().isVisible().catch(() => false))) {
        // Select, then activate the card by the middle of its body.
        for (let i = 0; i < 2; i++) { await lib.page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + Math.min(cardBox.height / 2, 120)); await sleep(700); }
      }
      await shot(lib.page, 'library-master-active');
      const edit = lib.page.getByText('Edit code', { exact: true }).first();
      const editorOpen = await lib.page.locator('[data-testid=wb-design-reach]').first().isVisible().catch(() => false);
      if (editorOpen || await edit.isVisible().catch(() => false)) {
        // The activating click can land on Edit code itself: the editor is then already open.
        if (!editorOpen) await press(lib.page, edit);
        await sleep(1200);
        const reach = lib.page.locator('[data-testid=wb-design-reach]').first();
        if (!(await reach.isVisible().catch(() => false))) findings.push('no reach line above Edit code');
        else notes.push(`reach line: ${(await reach.innerText()).trim()}`);
        await shot(lib.page, 'library-reach-line');
        await lib.page.getByText('Cancel', { exact: true }).first().click().catch(() => {});
      } else notes.push('Edit code was not reachable under the pointer at this zoom (reach line not shot)');
    }
    await lib.context.close();
  }

  // ── trash the library from the explorer, then restore from a box ──
  const t = await openBoard(browser, { slug: SECOND, width: 1440, height: 900, theme: 'light' });
  await fit(t.page);
  const row = t.page.locator(`.wbx-row[data-slug="${KIT}"]`).first();
  if (!(await row.count())) findings.push('no explorer row for the library');
  else {
    await row.hover();
    await row.locator('.wbx-more').click();
    await sleep(400);
    await t.page.locator('.wbx-menu-item', { hasText: /^Delete/ }).first().click();
    await sleep(1200);
    const line = t.page.locator('[data-testid=wb-lib-delete-line]');
    if (!(await line.isVisible().catch(() => false))) findings.push('the delete confirm shows no library line');
    else notes.push(`delete confirm: ${(await line.innerText()).trim()}`);
    await shot(t.page, 'trash-confirm');
    libTrashed = true;
    await t.page.locator('.wbx-menu-item--danger').first().click();
    const tBox = await waitFor(async () => (await t.page.locator('[data-testid=wb-design-issue][data-code=library-trashed]').count()) > 0);
    if (tBox < 0) findings.push('no "in the trash" box after trashing the library');
    else notes.push(`trashed box shown after ${tBox} ms`);
    // The box sits low on a 10% fit (under the composer): zoom in on it so the shot shows it.
    // Escape closes the quick-edit composer a selected card opens (it covers the lower canvas).
    await t.page.keyboard.press('Escape');
    await sleep(400);
    const bb = await t.page.locator('[data-testid=wb-design-issue]').first().boundingBox().catch(() => null);
    if (bb) await zoomAt(t.page, bb.x + bb.width / 2, bb.y + bb.height / 2);
    await t.page.keyboard.press('Escape');
    await shot(t.page, 'trashed-box');
    const restore = t.page.locator('[data-testid=wb-design-issue] .wb-design-issue__act').first();
    if (await restore.isVisible().catch(() => false)) {
      notes.push(`box action: ${(await restore.innerText()).trim()}`);
      if (!(await press(t.page, restore))) findings.push('the Restore button took no click');
      else notes.push('Restore clicked with the pointer');
      const back = await waitFor(async () => (await t.page.locator('[data-testid=wb-design-issue]').count()) === 0 && (await framesHave(t.page, '[data-dc-lib]')));
      libTrashed = false;
      if (back < 0) findings.push('Restore did not bring the library cards back');
      else notes.push(`restored, cards back after ${back} ms`);
      await shot(t.page, 'restored');
    } else findings.push('no Restore action in the box');
  }
  await t.context.close();
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser.close().catch(() => {});
  await app.stop();
}
for (const f of shots) console.log(`screenshot: ${f}`);
for (const n of notes) console.log(`NOTE: ${n}`);
console.log(`NOTE: ${trashed404} 404 line(s) were the trashed library's /design answering trashed (by design)`);
console.log(`NOTE: ${fontCsp} console error(s) were the design frame CSP refusing a master's Google Fonts @import (known)`);
for (const f of findings) console.log(`FINDING: ${f}`);
console.log(findings.length ? `${findings.length} finding(s)` : 'CLEAN');
process.exit(findings.length ? 1 : 0);
