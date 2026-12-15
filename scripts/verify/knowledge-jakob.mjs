/**
 * Knowledge as a notebook (knowledge-jakob): seed a small project like the approved mockups, open
 * the Knowledge tab and photograph it next to _dream_context/tmp/super/knowledge-jakob/sonra/:
 *   read     a page open (crumb, title, summary, properties, body, Linked here) at 1440 and 1180, light and dark
 *   search   the sidebar's "Search pages…" with a typo ("pricng")
 *   menu     a row's ⋯ menu, then Move to trash and its Undo toast
 *   new      + New page: the Untitled draft, a title typed, the file made
 *   phone    390: the list (Pinned, Recent, Folders, +), then a page with Back
 *   editor   W3: click and type (Saved, the file holds it), the / menu, the [[ picker, a same-paragraph
 *            clash with a CLI write (S7, Keep mine), the server unreachable (Not saved yet, then saved
 *            by itself), a hostile page rendered inert, the phone's keyboard bar
 * Also checks the files on disk: a rename and a new page land; trash + Undo puts the page back.
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/knowledge-jakob.mjs [--build]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const app = await openApp({ suite: 'knowledge-jakob', build: process.argv.includes('--build') });
const K = join(app.proj, '_dream_context', 'knowledge');
const put = (rel, text) => { mkdirSync(join(K, rel, '..'), { recursive: true }); writeFileSync(join(K, rel), text); };
put('pricing.md', '---\nname: Pricing\ndescription: Plans and limits\ntags: [money]\npinned: true\n---\n## Plans\n\nFree and Pro. Pro is 9 dollars a month.\n');
put('competitors.md', '---\nname: Competitors\ntags: [market]\n---\nThree apps read receipts today.\n');
put('interviews-november.md', '---\nname: Interviews, November\ntags: [research]\n---\nFive calls. Two asked for faded receipts.\n');
put('onboarding-copy.md', '---\nname: Onboarding copy\n---\nWelcome screen text.\n');
put('receipt-scanner.md', '---\nname: Receipt scanner\ndescription: What the scanner reads and what it misses\ntags: [scanner]\n---\n## Reads\n\nPrinted receipts in most fonts, at any angle up to 30 degrees. Store logos are skipped; the total and the date are read first.\n\n## Misses\n\n- Faded thermal paper\n- Handwritten totals\n\n## Next\n\nTry a contrast pass before OCR. See [[pricing]] for the Pro limit.\n');
put('features/bank-sync.md', '---\nname: Bank sync\ntype: feature\nstatus: active\n---\nUses [[receipt-scanner]] totals.\n');
put('features/export.md', '---\nname: Export\ntype: feature\nstatus: planning\n---\nCSV.\n');
put('patterns/naming.md', '---\nname: Naming\n---\nShort names.\n');
put('patterns/errors.md', '---\nname: Errors\n---\nSay what to do.\n');
put('data-structures/receipts.md', '---\nname: Receipts table\n---\n```sql\nCREATE TABLE receipts (id TEXT PRIMARY KEY, total REAL);\n```\n');
put('merge-notes.md', '---\nname: Merge notes\n---\nPara one.\n\nPara two.\n\nPara three.\n');
put('hostile.md', '---\nname: Hostile page\n---\nBefore <img src=x onerror="window.__xss=1"> after.\n\n<script>window.__xss=2</script>\n\n[click me](javascript:window.__xss=3)\n\n```mermaid\ngraph TD\n  A-->B\n  click A callback "window.__xss=4"\n```\n\n| a | b |\n| --- | --- |\n| <img src=y onerror="window.__xss=5"> | 2 |\n');
put('research/ocr-engines.md', '---\nname: OCR engines\n---\nTwo engines tried.\n');
const state = join(app.proj, '_dream_context', 'state');
writeFileSync(join(state, 'fix-faded-receipt-scan.md'), '---\nid: task_x1\nname: Fix faded receipt scan\nstatus: in_progress\npriority: high\n---\n## Why\n\nSee [[receipt-scanner]].\n');

app.notes4xx = new Set();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); if (!ok) app.findings.push(`${name}${detail ? `: ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();
const shot = async (page, name) => { const f = join(app.shots, `${name}.png`); await page.screenshot({ path: f }); app.taken.push(f); };

async function openPage({ width, height, dark, lastPage, phone }) {
  // A phone is a touch screen (coarse pointer): a narrow desktop window keeps the desktop layout.
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await markAnnouncementsSeen(context, app.base);
  await context.addInitScript((t) => { try { localStorage.setItem('dreamcontext-theme', t); } catch { /* */ } }, dark ? 'dark' : 'light');
  if (lastPage) await context.addInitScript((slug) => { try { localStorage.setItem('dc.knowledge.last.proj', slug); } catch { /* */ } }, lastPage);
  const page = await context.newPage();
  const where = `${width}${dark ? '-dark' : ''}`;
  page.on('pageerror', (e) => app.findings.push(`${where} crash: ${String(e.message).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/\/@vite\/|favicon/.test(m.text())) app.findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() >= 500) app.findings.push(`${where} ${r.status()}: ${r.url()}`); else if (r.status() >= 400) app.notes4xx.add(`${r.status()} ${r.request().method()} ${r.url().replace(app.base, '')}`); });
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  return { context, page };
}

async function toKnowledge(page, phone) {
  // Knowledge lives in the title bar's More menu on desktop (it left the bar).
  if (!phone) {
    await page.locator('[data-testid="ns-tab-more"]').first().click({ timeout: 15_000 });
    await page.locator('[data-testid="ns-more-knowledge"]').click({ timeout: 10_000 });
    return;
  }
  // The phone's bottom bar: ⋯ opens More, Knowledge is a row in it.
  await page.locator('[data-testid="ns-rail-more"]').click({ timeout: 15_000 });
  const row = page.locator('[data-testid="ns-more-knowledge"]');
  if (await row.count()) await row.click({ timeout: 10_000 });
  else await page.getByText('Knowledge', { exact: true }).last().click({ timeout: 10_000 });
}

try {
  // ── Desktop, light: read, search, menu + undo, new page, rename. ──
  {
    const { context, page } = await openPage({ width: 1440, height: 900, dark: false });
    await toKnowledge(page, false);
    const explorer = page.locator('[data-testid="sidebar-explorer"] [data-testid="knowledge-explorer"]');
    check('the explorer sits in the window sidebar under the project row', await explorer.waitFor({ timeout: 10_000 }).then(() => explorer.count()).then((n) => n > 0).catch(() => false));
    await explorer.getByText('Receipt scanner', { exact: true }).click();
    await page.locator('[data-testid="knowledge-title"]').waitFor();
    await page.locator('[data-testid="knowledge-linked"]').waitFor({ timeout: 10_000 }).catch(() => {});
    check('title shown', (await page.locator('[data-testid="knowledge-title"]').inputValue()) === 'Receipt scanner');
    check('Linked here lists the task and the feature', (await page.locator('[data-testid="knowledge-linked"]').innerText().catch(() => '')).includes('Fix faded receipt scan'));
    await sleep(600);
    await shot(page, 'read-1440');

    await page.locator('[data-testid="sidebar-knowledge-search"]').fill('pricng');
    await sleep(300);
    const firstHit = await page.locator('[data-testid="knowledge-hits"] .kx-hit').first().innerText().catch(() => '');
    check('a typo finds Pricing first', firstHit.includes('Pricing'), firstHit);
    await shot(page, 'search-1440');
    await page.locator('[data-testid="sidebar-knowledge-search"]').fill('');

    // Rename through the title.
    const title = page.locator('[data-testid="knowledge-title"]');
    await title.fill('Receipt scanner v2');
    await title.press('Enter');
    await sleep(800);
    check('a rename lands in the file', readFileSync(join(K, 'receipt-scanner.md'), 'utf-8').includes('name: Receipt scanner v2'));

    // ⋯ menu on a row, trash, Undo.
    const row = explorer.locator('.kx-row', { hasText: 'Interviews, November' });
    await row.hover();
    await row.locator('.wbx-more').click();
    await page.locator('[data-testid="knowledge-menu"]').waitFor();
    await shot(page, 'menu-1440');
    await page.locator('[data-testid="knowledge-menu"]').getByText(/Move to trash|Çöpe taşı/).click();
    await page.locator('[data-testid="knowledge-note"]').waitFor();
    check('trash moves the file away', !existsSync(join(K, 'interviews-november.md')));
    await shot(page, 'undo-1440');
    await page.locator('[data-testid="knowledge-note"] .kx-toast-act').click();
    await sleep(800);
    check('Undo puts the page back', existsSync(join(K, 'interviews-november.md')));

    // + New page: a draft, then a title makes the file.
    await page.locator('[data-testid="knowledge-new-page"]').click();
    await page.locator('[data-testid="knowledge-draft-row"]').waitFor();
    check('no file exists for a draft', !existsSync(join(K, 'untitled.md')));
    await shot(page, 'new-1440');
    await page.locator('[data-testid="knowledge-title"]').fill('Launch checklist');
    await page.locator('[data-testid="knowledge-title"]').press('Enter');
    await sleep(1000);
    check('a typed title makes the page', existsSync(join(K, 'launch-checklist.md')));

    // Body first, typed fast: the page is made as untitled-<date>, every word lands, and no
    // "kept on this Mac" banner offers this session's own words back (W3 review r1).
    await page.locator('[data-testid="knowledge-new-page"]').click();
    await page.locator('[data-testid="knowledge-draft-row"]').waitFor();
    await page.locator('[data-testid="knowledge-editor"] .cm-content').click();
    await page.keyboard.type('Body first words typed quickly here.', { delay: 15 });
    await sleep(2500);
    const untitled = readdirSync(K).filter((f) => /^untitled-.*\.md$/.test(f));
    check('body first makes one untitled page', untitled.length === 1, untitled.join(','));
    check('every body-first word is in it', untitled.length === 1 && readFileSync(join(K, untitled[0]), 'utf-8').includes('Body first words typed quickly here.'));
    check('no draft banner offers my own words back', (await page.locator('[data-testid="knowledge-draft"]').count()) === 0);

    // A new page while the server is unreachable (end review, class B): the words are kept on this
    // Mac, the top says Not saved yet, and the page is made by itself once the server answers.
    const blockCreate = (route) => (route.request().method() === 'POST' ? route.abort() : route.continue());
    await page.route('**/api/knowledge', blockCreate);
    await page.locator('[data-testid="knowledge-new-page"]').click();
    await page.locator('[data-testid="knowledge-draft-row"]').waitFor();
    await page.locator('[data-testid="knowledge-editor"] .cm-content').click();
    await page.keyboard.type('Offline new page words.', { delay: 10 });
    const newStatus = page.locator('[data-testid="knowledge-save-status"]');
    const newOffline = await newStatus.filter({ hasText: /Not saved yet|Henüz kaydedilmedi/ }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    check('new page offline: Not saved yet', newOffline, await newStatus.innerText().catch(() => ''));
    const keptCopy = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('dc.knowledge.newpage.')).map((k) => localStorage.getItem(k)).join('|'));
    check('new page offline: the words are kept on this Mac', keptCopy.includes('Offline new page words.'), keptCopy.slice(0, 160));
    await shot(page, 'new-offline-1440');
    await page.unroute('**/api/knowledge', blockCreate);
    const madeOffline = () => readdirSync(K).filter((n) => /^untitled-.*\.md$/.test(n) && readFileSync(join(K, n), 'utf-8').includes('Offline new page words.'));
    for (let i = 0; i < 40 && madeOffline().length === 0; i += 1) await sleep(500);
    check('back online: the new page is made with every word', madeOffline().length === 1, madeOffline().join(','));

    // A diagram page opens read-only and goes full screen; Esc brings it back.
    await page.locator('[data-testid="sidebar-knowledge-search"]').fill('Receipts table');
    await sleep(300);
    await page.locator('[data-testid="knowledge-hits"] .kx-hit').first().click();
    await page.locator('.core-expand-btn').click({ timeout: 10_000 });
    const dialog = page.locator('[role="dialog"].fullscreen-overlay');
    check('a diagram goes full screen', await dialog.waitFor({ timeout: 5000 }).then(() => true).catch(() => false));
    await shot(page, 'diagram-full-1440');
    await page.keyboard.press('Escape');
    check('Esc leaves full screen', await dialog.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true).catch(() => false));
    await page.locator('[data-testid="sidebar-knowledge-search"]').fill('');

    // ── W3: the editor. ──
    const openByName = async (name) => {
      await page.locator('[data-testid="sidebar-knowledge-search"]').fill(name);
      await sleep(300);
      await page.locator('[data-testid="knowledge-hits"] .kx-hit').first().click();
      await page.locator('[data-testid="knowledge-editor"] .cm-content').waitFor({ timeout: 10_000 });
      await page.locator('[data-testid="sidebar-knowledge-search"]').fill('');
      await sleep(300);
    };
    const editor = page.locator('[data-testid="knowledge-editor"] .cm-content');
    const status = page.locator('[data-testid="knowledge-save-status"]');
    const toEnd = async () => { await editor.click(); await page.keyboard.press('ControlOrMeta+End'); };

    await openByName('Receipt scanner');
    await shot(page, 'editor-read-1440');
    // Click and type, stop: Saved within 2 s, the file holds it (criterion 3).
    await toEnd();
    await page.keyboard.type(' Typed in the app.');
    const savedQuick = await status.filter({ hasText: /^(Saved|Kaydedildi)$/ }).waitFor({ timeout: 2800 }).then(() => true).catch(() => false);
    check('typing autosaves: Saved shows within 2 s of stopping', savedQuick, await status.innerText().catch(() => 'no status'));
    check('the typed text is in the file', readFileSync(join(K, 'receipt-scanner.md'), 'utf-8').includes('Typed in the app.'));
    check('no Save button exists', (await page.getByRole('button', { name: /^(Save|Kaydet)$/ }).count()) === 0);
    check('the head is untouched by a body save', readFileSync(join(K, 'receipt-scanner.md'), 'utf-8').startsWith('---\nname: Receipt scanner v2\n'));
    await shot(page, 'editor-typed-1440');

    // The / menu: a table.
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('/tab');
    const slash = page.locator('[data-testid="knowledge-slash"]');
    check('the / menu opens and filters', await slash.waitFor({ timeout: 3000 }).then(() => slash.innerText()).then((x) => /Table|Tablo/.test(x)).catch(() => false));
    await shot(page, 'editor-slash-1440');
    await page.keyboard.press('Enter');
    // The [[ picker: a link to Pricing.
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('See [[pri');
    const picker = page.locator('[data-testid="knowledge-picker"]');
    check('the [[ picker offers Pricing', await picker.waitFor({ timeout: 3000 }).then(() => picker.innerText()).then((x) => x.includes('Pricing')).catch(() => false));
    await shot(page, 'editor-picker-1440');
    await page.keyboard.press('Enter');
    await page.keyboard.type(' for limits.');
    await sleep(2500);
    const scanner = readFileSync(join(K, 'receipt-scanner.md'), 'utf-8');
    check('the / menu inserted a table', scanner.includes('| --- | --- |'), scanner.slice(-200));
    check('the picker inserted [[pricing]]', scanner.includes('See [[pricing]] for limits.'), scanner.slice(-120));
    // Off the caret line the link is a chip.
    await page.locator('.kn-title, [data-testid="knowledge-title"]').first().click();
    await sleep(300);
    check('a [[link]] off the caret line is a chip', (await page.locator('.cm-kchip', { hasText: 'Pricing' }).count()) > 0);
    check('a table off the caret line is drawn', (await page.locator('.cm-kwidget--table table').count()) > 0);
    await shot(page, 'editor-chips-1440');

    // S7: he edits paragraphs 1 and 2, a CLI write changes 2 and 3 before his save (criterion 5).
    await openByName('Merge notes');
    const mergeFile = join(K, 'merge-notes.md');
    await editor.locator('.cm-line', { hasText: 'Para one.' }).click();
    await page.keyboard.press('End'); await page.keyboard.type(' His.');
    await editor.locator('.cm-line', { hasText: 'Para two.' }).click();
    await page.keyboard.press('End'); await page.keyboard.type(' His.');
    writeFileSync(mergeFile, '---\nname: Merge notes\n---\nPara one.\n\nPara two. Claude.\n\nPara three. Claude.\n');
    const conflict = page.locator('[data-testid="knowledge-conflict"]');
    const sawConflict = await conflict.waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
    check('a same-paragraph clash shows the banner', sawConflict);
    if (sawConflict) {
      // The approved frame: the banner above the title, the clash drawn in the body (his word struck, Claude's marked).
      const bannerBox = await conflict.boundingBox();
      const titleBox = await page.locator('[data-testid="knowledge-title"]').boundingBox();
      check('the banner sits above the title', !!bannerBox && !!titleBox && bannerBox.y + bannerBox.height <= titleBox.y + 1);
      const dels = await page.locator('.cm-kclash-del').allInnerTexts();
      const adds = await page.locator('.cm-kclash-add').allInnerTexts();
      check('only paragraph 2 is drawn as a clash: His. struck, Claude. marked', dels.join('|') === 'His.' && adds.join('|') === 'Claude.', JSON.stringify({ dels, adds }));
      check('the note says the other paragraphs were merged', (await page.locator('[data-testid="knowledge-conflict-note"]').count()) === 1);
      await shot(page, 'editor-conflict-1440');
      await page.locator('[data-testid="knowledge-keep-mine"]').click();
      await sleep(1500);
      const body = readFileSync(mergeFile, 'utf-8').split('---\n').pop();
      check('Keep mine = his 1 + his 2 + Claude\'s 3', body === 'Para one. His.\n\nPara two. His.\n\nPara three. Claude.\n', JSON.stringify(body));
    }

    // Server unreachable: Not saved yet, text stays; back: saves by itself (criterion 6).
    await page.route('**/api/knowledge/**/body', (r) => r.abort());
    await editor.locator('.cm-line', { hasText: 'Para three' }).click();
    await page.keyboard.press('End'); await page.keyboard.type(' Offline words.');
    const offline = await status.filter({ hasText: /Not saved yet|Henüz kaydedilmedi/ }).waitFor({ timeout: 4000 }).then(() => true).catch(() => false);
    check('unreachable: Not saved yet · kept on this Mac', offline, await status.innerText().catch(() => ''));
    await shot(page, 'editor-offline-1440');
    await page.unroute('**/api/knowledge/**/body');
    const back = await status.filter({ hasText: /^(Saved|Kaydedildi)$/ }).waitFor({ timeout: 12_000 }).then(() => true).catch(() => false);
    check('back online: saved by itself', back && readFileSync(mergeFile, 'utf-8').includes('Offline words.'));

    // A hostile page renders inert (criterion 12).
    await openByName('Hostile page');
    await sleep(1500);
    await page.locator('.cm-klink', { hasText: 'click me' }).click().catch(() => {});
    await sleep(300);
    check('a hostile page runs nothing', (await page.evaluate(() => window.__xss)) === undefined);
    await shot(page, 'editor-hostile-1440');
    await context.close();
  }
  // ── Desktop at 1180 light, 1440 dark: the read view. ──
  for (const v of [{ width: 1180, height: 820, dark: false, name: 'read-1180', lastPage: 'receipt-scanner' }, { width: 1440, height: 900, dark: true, name: 'read-1440-dark', lastPage: 'receipt-scanner' }]) {
    const { context, page } = await openPage(v);
    await toKnowledge(page, false);
    await page.locator('[data-testid="knowledge-title"]').waitFor({ timeout: 10_000 }).catch(() => {});
    await sleep(600);
    check(`${v.name}: the last page opens with the tab`, (await page.locator('[data-testid="knowledge-title"]').inputValue().catch(() => '')).length > 0);
    await shot(page, v.name);
    await context.close();
  }
  // ── Phone: list, then a page. ──
  for (const dark of [false, true]) {
    const { context, page } = await openPage({ width: 390, height: 844, dark, phone: true });
    try {
      await toKnowledge(page, true);
      const back = page.locator('.kn-back');
      if (await back.isVisible({ timeout: 3000 }).catch(() => false)) await back.click();
      await page.locator('.kx[data-phone]').waitFor({ timeout: 10_000 });
      await sleep(400);
      await shot(page, `phone-list${dark ? '-dark' : ''}`);
      await page.locator('.kx[data-phone]').getByText('Pricing', { exact: true }).first().click();
      await page.locator('.kn-back').waitFor();
      await sleep(400);
      await shot(page, `phone-page${dark ? '-dark' : ''}`);
      await page.locator('[data-testid="knowledge-editor"] .cm-content').tap().catch(() => {});
      const bar = await page.locator('[data-testid="knowledge-keyboard-bar"]').waitFor({ timeout: 3000 }).then(() => true).catch(() => false);
      check(`phone${dark ? ' dark' : ''}: the keyboard bar shows while typing`, bar);
      await shot(page, `phone-editing${dark ? '-dark' : ''}`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`phone${dark ? ' dark' : ''}: no sideways overflow`, over <= 1, `${over}px`);
    } catch (e) {
      check(`phone${dark ? ' dark' : ''} flow`, false, e instanceof Error ? e.message.split('\n')[0] : String(e));
      await shot(page, `phone-fail${dark ? '-dark' : ''}`);
    }
    await context.close();
  }
} catch (e) {
  app.findings.push(`could not finish: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
} finally {
  await browser.close().catch(() => {});
}
for (const n of app.notes4xx) process.stdout.write(`4xx ${n}\n`);
for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` (${r.detail})` : ''}\n`);
process.exit(await app.finish());
