#!/usr/bin/env node
/**
 * Today row ↩, observed (task super-ekrani-jakob…, plan today-satir-tek-is AC2, AC4, AC5, AC7;
 * owner 27 Nov, direction A): every Today row's first line shows ↩ in the time's place on hover; ↩
 * puts the row in the message box as a chip at the caret and changes nothing else; the row's other
 * actions (⋯, Later, Steps) sit on its grey line, or in an empty band under a title with no grey
 * line: hover never covers, narrows or moves the title, never changes the row's height. Pressing a
 * row does one thing: a line filters the chat (no detail), a job opens its live chat; ⋯ opens the
 * detail. Line, job, line, each with words, go out as ONE message with three About heads.
 *
 *   npm run build && node scripts/verify/today-row-ask.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super and its children.
 * Today's panel at 300 px. Screenshots 1440 light + dark and touch: result-<n>.png. Observed: lines
 * (Waiting, Later, wrapping, one-line, his own with Remove), the owed row, a loose job, equal title
 * widths, touch (hover: none required; no Not needed beside ↩). NOT observed, unit-pinned only (the
 * plan's AC list says so, "Narrowed by the lead"): a member's job, a job waiting on him, the
 * multi-agent head, a Waiting question with Later, approval rows, the closed chat, wide and full.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, reporter, startServer, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-today-row-ask-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'today-row-ask'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const { ok, summary } = reporter();

const WAIT = 'Fiyat testi için ülke seçimi: hangi ülkelerle başlayalım?';
const LONG = 'Funnel Masası v3 skor açılışı ve favoriler Rakip uygulamasıyla ortak tabloda gösterilir';
const SHORT = 'CSV dışa aktarma';
const PARK = 'Sözleşme taslağını oku ve not düş';
const MINE = 'Sunum slaytlarını gözden geçir';
const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  report({ kind: 'msg', text });
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt, note) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, ...(note ? ['--note', note] : []));
  d('Fatura PDF alt bilgisi', null);
  // The delegate writes its Now line (n1, for = the job): mark it done so the job is LOOSE and its ↩ gives
  // its chat card (D5), the middle head of the three-chip message.
  cli('super', 'note', 'done', 'n1');
  cli('super', 'note', 'add', 'waiting', ${JSON.stringify(WAIT)});
  cli('super', 'note', 'add', 'waiting', ${JSON.stringify(PARK)});
  cli('super', 'note', 'add', 'now', ${JSON.stringify(LONG)});
  cli('super', 'note', 'add', 'now', ${JSON.stringify(SHORT)});
  report({ kind: 'seed' });
  return 'Seeded.';
`;
const CHILD = `
  const id = 'toolu_' + Math.random().toString(36).slice(2);
  await sleep(500);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Running a command… npm test 41/58' } }] } });
  return null;
`;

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
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

let n = 0;
async function shot(page, label) {
  n += 1;
  await page.screenshot({ path: join(OUT, `result-${n}.png`) });
  console.log(`  shot result-${n}.png ${label}`);
}

const col = (page) => page.locator('.today-col').first();
const lineRow = (page, text) => col(page).locator('[data-testid="super-agenda-row"]').filter({ hasText: text }).first();
const jobRow = (page, text) => col(page).locator('[data-testid="today-job"]').filter({ hasText: text }).first();

/** The row's title, height and every hover button's rect, read in one pass. */
async function rects(row) {
  return row.evaluate((el) => {
    const r = (n) => { if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
    const shown = (n) => n && n.getBoundingClientRect().width > 0 && Number(getComputedStyle(n.closest('.today-strip') ?? n).opacity) > 0.5;
    const btns = [...el.querySelectorAll(':scope > .today-gut button, :scope > .today-work-top > .today-gut button')].filter(shown).map((b) => ({ id: b.dataset.testid, ...r(b) }));
    return { row: r(el), title: r(el.querySelector('.super-agenda-name, .today-name')), gut: r(el.querySelector('.today-gut')), btns };
  });
}
const cross = (a, b) => a && b && a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
const same = (a, b) => a && b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;

async function measure(page, label, row, wantBtns) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(250);
  const rest = await rects(row);
  await row.hover();
  await page.waitForTimeout(250);
  const hov = await rects(row);
  ok(`${label}: the title and the row do not move or resize on hover`, same(rest.title, hov.title) && Math.abs(rest.row.h - hov.row.h) < 0.5, JSON.stringify({ rest, hov }));
  ok(`${label}: the gutter is at least 32 px`, rest.gut && rest.gut.w >= 31.5, JSON.stringify(rest.gut));
  ok(`${label}: hover shows ${wantBtns.join(', ')}`, wantBtns.every((id) => hov.btns.some((b) => b.id === id)), JSON.stringify(hov.btns.map((b) => b.id)));
  ok(`${label}: no hover button covers the title`, hov.btns.every((b) => !cross(b, hov.title)), JSON.stringify(hov));
  ok(`${label}: no two hover buttons overlap`, hov.btns.every((a, i) => hov.btns.every((b, j) => i === j || !cross(a, b))), JSON.stringify(hov.btns));
  console.log(`    ${label}: row ${Math.round(hov.row.h)} px, title ${Math.round(hov.title.w)}x${Math.round(hov.title.h)}, buttons ${hov.btns.map((b) => b.id).join(' ')}`);
  return hov;
}

const sentTexts = () => readNd(REPORTS).filter((r) => r.kind === 'msg').map((r) => r.text);

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => { try { localStorage.setItem('dc.super.panelW.today', '300'); } catch {} });
    await context.addInitScript(desktopShell(KEY));
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'today-row-ask');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'light');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
    await composer.fill('SEED');
    await page.keyboard.press('Enter');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000));
    ok('the Today column is drawn', await until(page, async () => (await page.locator('.today-col').count()) > 0, 30000));
    await until(page, async () => (await col(page).locator('[data-testid="today-job"]').count()) >= 1, 45000);
    // Open the collapsed sections so every seeded row is on screen.
    for (const sec of await col(page).locator('.today-sec[data-closed="true"] > .today-sec-h').all()) await sec.click().catch(() => {});
    await page.waitForTimeout(1500);
    const cw = (await col(page).boundingBox())?.width ?? 0;
    ok('Today\'s panel is about 300 px', cw > 250 && cw <= 320, String(cw));

    // AC2: the frame, measured. A title's width is the same on every line row whatever its actions
    // (none take width): compared across timed rows with 2 and 3 actions.
    const titles = [];
    titles.push((await measure(page, 'a Waiting line', lineRow(page, 'Fiyat testi'), ['super-agenda-about', 'today-later', 'super-agenda-row-more'])).title.w);
    titles.push((await measure(page, 'a long wrapping line, no grey line', lineRow(page, 'Funnel Masası'), ['super-agenda-about', 'super-agenda-row-more'])).title.w);
    titles.push((await measure(page, 'a one-line line', lineRow(page, SHORT), ['super-agenda-about', 'super-agenda-row-more'])).title.w);
    await measure(page, 'a Working job', jobRow(page, 'Fatura'), ['today-job-ask']);
    // The owed row (his SEED message the stand-in never answered): ↩ and Not needed.
    titles.push((await measure(page, 'an owed row', lineRow(page, 'SEED'), ['super-agenda-about', 'super-agenda-owed-drop'])).title.w);
    // AC1, AC7: a Waiting line parked in Later keeps ↩ and ⋯; ⋯ opens ITS detail.
    await lineRow(page, PARK).hover();
    await lineRow(page, PARK).getByTestId('today-later').click();
    await page.locator('[data-testid="today-later-morning"]').click();
    await page.waitForTimeout(600);
    for (const sec of await col(page).locator('.today-sec[data-closed="true"] > .today-sec-h').all()) await sec.click().catch(() => {});
    ok('a line parked in Later shows in Later', await until(page, async () => (await col(page).locator('[data-section="later"] [data-testid="super-agenda-row"]').filter({ hasText: PARK }).count()) >= 1, 5000));
    // A Later line has no time, so its gutter is the 32px minimum (a time can be wider): it is not
    // compared; the rows above all show a time and differ only by their actions.
    await measure(page, 'a Later line', lineRow(page, PARK), ['today-bring-back', 'super-agenda-about', 'super-agenda-row-more']);
    ok('every timed line title has the same width whatever its actions', titles.every((w) => Math.abs(w - titles[0]) < 0.5), JSON.stringify(titles));
    const detail = () => page.locator('[data-testid="super-agenda-detail"], [data-testid="super-agenda-detail-float"], .today-detail');
    await lineRow(page, PARK).hover();
    await lineRow(page, PARK).getByTestId('super-agenda-row-more').click();
    ok('⋯ on a Later line opens that line\'s detail', await until(page, async () => (await detail().filter({ hasText: PARK.slice(0, 20) }).count()) >= 1, 3000));
    await lineRow(page, PARK).getByTestId('super-agenda-row-more').click();
    await page.waitForTimeout(300);
    // AC1: his own line reaches Remove through ⋯ (Later is only offered on what waits on him).
    await page.locator('[data-testid="super-agenda-plus"]').click();
    await until(page, async () => (await col(page).locator('[data-testid="today-addline"]').count()) === 1, 3000);
    await page.keyboard.type(MINE);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    ok('his own line is added', await until(page, async () => (await lineRow(page, MINE).count()) === 1, 8000));
    await lineRow(page, MINE).hover();
    await lineRow(page, MINE).getByTestId('super-agenda-row-more').click();
    ok('⋯ on his own line opens its detail with Remove', await until(page, async () => (await detail().filter({ hasText: MINE }).getByTestId('super-agenda-remove').count()) >= 1, 3000));
    await lineRow(page, MINE).getByTestId('super-agenda-row-more').click();
    await page.waitForTimeout(300);
    await lineRow(page, 'Funnel Masası').hover();
    await page.waitForTimeout(250);
    await shot(page, '1440 light, hover on a long line, panel 300');

    // Keyboard reaches ↩.
    await page.mouse.move(2, 2);
    await lineRow(page, SHORT).locator('.super-agenda-row-btn').focus();
    await page.keyboard.press('Tab');
    ok('Tab from a line\'s press lands on its ↩', await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'super-agenda-about'));

    // AC1: press = one job.
    await lineRow(page, SHORT).locator('.super-agenda-row-btn').click();
    await page.waitForTimeout(600);
    ok('pressing a line filters the chat', (await page.getByTestId('super-thread-chip').count()) >= 1 || (await lineRow(page, SHORT).getAttribute('data-thread')) === 'on');
    ok('pressing a line opens no detail', (await page.locator('[data-testid="super-agenda-detail"], [data-testid="super-agenda-detail-float"], .today-detail').count()) === 0);
    await lineRow(page, SHORT).locator('.super-agenda-row-btn').click();
    await page.waitForTimeout(400);
    await lineRow(page, SHORT).hover();
    await lineRow(page, SHORT).getByTestId('super-agenda-row-more').click();
    ok('⋯ opens the line\'s detail', await until(page, async () => (await page.locator('[data-testid="super-agenda-detail"], [data-testid="super-agenda-detail-float"], .today-detail').count()) >= 1, 3000));
    await shot(page, '1440 light, ⋯ opened the detail');
    await lineRow(page, SHORT).getByTestId('super-agenda-row-more').click();
    await page.waitForTimeout(400);

    // AC3-5: ↩ line, job, line, each with words, one message.
    const scrollBefore = await col(page).evaluate((el) => (el.closest('.agenda-scroll, .today-scroll') ?? el).scrollTop);
    await lineRow(page, SHORT).hover();
    await lineRow(page, SHORT).getByTestId('super-agenda-about').click();
    await page.waitForTimeout(300);
    ok('after ↩ the focus is in the message box', await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'));
    ok('after ↩ the panel still shows Today and the chat is not filtered', (await page.locator('.today-col').count()) > 0 && (await page.getByTestId('super-thread-chip').count()) === 0);
    ok('after ↩ the list did not scroll', (await col(page).evaluate((el) => (el.closest('.agenda-scroll, .today-scroll') ?? el).scrollTop)) === scrollBefore);
    await page.keyboard.type(' bunu bugün bitirelim');
    await jobRow(page, 'Fatura').hover();
    await jobRow(page, 'Fatura').getByTestId('today-job-ask').click();
    await page.waitForTimeout(300);
    await page.keyboard.type(' alt bilgi ne durumda');
    await lineRow(page, 'Fiyat testi').hover();
    await lineRow(page, 'Fiyat testi').getByTestId('super-agenda-about').click();
    await page.waitForTimeout(300);
    await page.keyboard.type(' Türkiye ve Almanya');
    await shot(page, '1440 light, three chips in the message box');
    await lineRow(page, SHORT).hover();
    await lineRow(page, SHORT).getByTestId('super-agenda-about').click();
    await page.waitForTimeout(300);
    ok('↩ on the same line again adds no chip', (await composer.inputValue()).split('CSV dışa aktarma').length - 1 <= 1, await composer.inputValue());
    const before = sentTexts().length;
    await composer.focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    ok('the message went out', await until(page, async () => sentTexts().length > before, 30000));
    const sent = sentTexts().at(-1) ?? '';
    const heads = [...sent.matchAll(/\[About ([a-z ]+?)(?: |\])/g)].map((m) => m[1]);
    ok('one message with three About heads, the middle one a card', heads.length === 3 && /card/.test(heads[1]) && !/card/.test(heads[0]) && !/card/.test(heads[2]), JSON.stringify({ heads, sent: sent.slice(0, 900) }));
    ok('his words follow each head', /bunu bugün bitirelim/.test(sent) && /alt bilgi ne durumda/.test(sent) && /Türkiye ve Almanya/.test(sent));
    await page.waitForTimeout(1500);
    await shot(page, '1440 light, the sent message');

    // Dark.
    await applyTheme(page, 'dark');
    await page.waitForTimeout(600);
    await lineRow(page, 'Fiyat testi').hover();
    await page.waitForTimeout(300);
    await shot(page, '1440 dark, hover on a Waiting line');

    // AC1 for a job: the press opens its live chat, nothing filters.
    await page.mouse.move(2, 2);
    await jobRow(page, 'Fatura').locator('.today-job-btn').click();
    await page.waitForTimeout(1200);
    ok('pressing a job filters nothing', (await page.getByTestId('super-thread-chip').count()) === 0);
    ok('pressing a job opens its live chat in the panel', (await page.locator('.today-col').count()) === 0 || (await page.locator('[data-testid^="super-page-tab"][aria-selected="true"]').filter({ hasNotText: /Today|Bugün/ }).count()) >= 1);
    await shot(page, '1440 dark, a job pressed');

    // Touch: ↩ and the strip are always drawn, the time gives its place to ↩.
    const touch = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true, isMobile: false });
    await touch.addInitScript(() => { try { localStorage.setItem('dc.super.panelW.today', '300'); } catch {} });
    await touch.addInitScript(desktopShell(KEY));
    await markAnnouncementsSeen(touch, base);
    const tp = await touch.newPage();
    const tw = watchPage(tp, 'touch');
    await tp.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(tp, 'light');
    await tp.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await tp.keyboard.press('Escape'); await tp.waitForTimeout(100); }
    await toMainStage(tp);
    await until(tp, async () => (await tp.locator('.today-col [data-testid="super-agenda-row"]').count()) > 0, 30000);
    for (const sec of await tp.locator('.today-col .today-sec[data-closed="true"] > .today-sec-h').all()) await sec.click().catch(() => {});
    await tp.waitForTimeout(600);
    const hoverNone = await tp.evaluate(() => matchMedia('(hover: none)').matches);
    ok('touch: the page reports hover: none', hoverNone);
    if (hoverNone) {
      const tr = await rects(lineRow(tp, 'Fiyat testi'));
      ok('touch: ↩ and ⋯ are drawn without hover', tr.btns.some((b) => b.id === 'super-agenda-about') && tr.btns.some((b) => b.id === 'super-agenda-row-more'), JSON.stringify(tr.btns));
      ok('touch: no button covers the title', tr.btns.every((b) => !cross(b, tr.title)), JSON.stringify(tr));
      const ow = await rects(lineRow(tp, 'SEED'));
      ok('touch: the owed row offers no Not needed next to ↩', ow.btns.some((b) => b.id === 'super-agenda-about') && !ow.btns.some((b) => b.id === 'super-agenda-owed-drop'), JSON.stringify(ow.btns));
      await tp.screenshot({ path: join(OUT, `result-${++n}.png`) });
      console.log(`  shot result-${n}.png touch`);
    }
    ok('touch: no console errors', tw.errors.length === 0, tw.errors.join('\n'));
    await touch.close();

    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  { const s = summary(); console.log(`\n${s}`); process.exit(/ 0 failed$/.test(s) ? 0 : 1); }
}
main();
