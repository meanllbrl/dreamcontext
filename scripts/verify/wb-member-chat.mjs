#!/usr/bin/env node
/**
 * Talking to an AI Team member from the board box (owner 29 Nov: "whiteboard'da team üyeleri ile
 * de konuşabilsek güzel olur", plan tahta-uye-sohbet):
 *  - the members sit behind ONE "AI Team" row (owner 3 Dec): a second step in the same menu, with
 *    a back row and arrow keys; a subtitle is the member's role, never its prompt;
 *  - the box's mode menu lists, after Quick edit and Ask Super, an AI Team section: a ready member
 *    (Nova) to pick, an off one (Kip) shown as off;
 *  - picking Nova puts its name on the trigger and survives a reload;
 *  - a send goes into Nova's OWN chat as ONE message carrying the board's page line, the box
 *    empties, and the right-hand window opens on Nova (its name in the head, a "◆ Super" switch);
 *  - a face mark sits at the spot while Nova works on that message, and goes after;
 *  - "◆ Super" gives main back; an Ask Super send lands in main's chat;
 *  - a board in its own window shows the AI Team line disabled.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-member-chat.mjs [outDir] [--before]
 *
 * `--before`: only the board box's open mode menu (before-1.png, before-2.png at 390), no assertions.
 * Real dashboard server from dist (scratch HOME), stand-in `claude` (main Super + member Super),
 * real members made with `dreamcontext agents create`. Shots at 1440x900 and 390x844, light and
 * dark, plus result-<n>.png at 792 px for the owner's reference width. Fictional names throughout.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, pageFetch, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-wb-member-chat-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const args = process.argv.slice(2);
const BEFORE = args.includes('--before');
const OUT = resolve(args.find((a) => !a.startsWith('--')) || join(REPO, 'tmp', 'verify', 'wb-member-chat'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SLUG = 'ilk-kullanici-deneyimi';
const SPEC = JSON.stringify({ elements: [{ type: 'row', gap: 60, items: ['Karşılama', 'İlk ders', 'Ödeme'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 220, h: 110 })) }] });

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `if (text.startsWith('[super')) return 'noted'; return 'Tamam.';`,
  // Nova holds a NOVA-HOLD turn for 7 s (the face mark shows while it works), answers the rest.
  member: `if (text.includes('NOVA-HOLD')) { await sleep(7000); return 'Hizaladım.'; } return 'Bakıyorum.';`,
});

const dc = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: env(), encoding: 'utf-8' });
const reports = () => readNd(REPORTS);
// The owner's turns only: a `[super owed]` / `[super events]` nudge from the server quotes his words
// back and is not a second write.
const memberTurns = (marker) => reports().filter((r) => r.kind === 'member-turn' && r.slug === 'nova' && !String(r.text).startsWith('[super') && String(r.text).includes(marker));

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'spec.json'), SPEC);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['agent nova', dc('agents', 'create', 'nova', '--title', 'Nova · Tasarımcı', '--prompt', "Sen **Nova**'sun: tahtaları düzenli tutar, kutuları hizalar.")],
    ['agent kip', dc('agents', 'create', 'kip', '--title', 'Kip', '--prompt', 'Haftalık raporu yazar.')],
    ['board', dc('whiteboard', 'create', 'İlk kullanıcı deneyimi', '--json')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  const draw = dc('whiteboard', 'draw', SLUG, '--spec', join(PROJ, 'spec.json'), '--at', '0,0');
  if (draw.status !== 0) throw new Error(`draw failed: ${draw.stderr || draw.stdout}`);
}

const presentUrl = (base) => `${base}/?present=${encodeURIComponent(JSON.stringify({ name: 'İlk kullanıcı deneyimi', slides: [{ id: 'c1', title: 'İlk kullanıcı deneyimi', label: 'İlk kullanıcı deneyimi', path: `_dream_context/whiteboards/${SLUG}/${SLUG}.excalidraw.md` }], pair: false, at: 0 }))}&vault=${VAULT}`;

const FIELD = '[data-testid="board-composer"]';
async function openModes(page) {
  if ((await page.locator('[data-testid="board-mode-team"]').count()) > 0) return true;
  if ((await page.locator('[data-testid="board-mode-back"]').count()) > 0) { await page.locator('[data-testid="board-mode-back"]').click(); return true; }
  await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().click();
  return until(page, async () => (await page.locator('[data-testid="board-mode-team"]').count()) > 0, 8000);
}
/** The menu on its AI Team step. */
async function openMenu(page) {
  if ((await page.locator('[data-testid="board-mode-members"]').count()) > 0) return true;
  await openModes(page);
  await page.locator('[data-testid="board-mode-team"]').click();
  return until(page, async () => (await page.locator('[data-testid="board-mode-members"]').count()) > 0, 8000);
}
const closeMenu = (page) => page.keyboard.press('Escape').catch(() => {});

/** Opens THIS board (the vault also has a seeded empty one): its URL hash, then a reload, which
 *  also reads the roster fresh after a raw API write (Kip turned off outside the UI). */
async function toBoard(page) {
  await page.evaluate((slug) => { window.location.hash = `#wb=${slug}`; }, SLUG);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  await page.getByTestId('ns-tab-whiteboards').first().click({ timeout: 10000 }).catch(() => {});
  const titled = async () => (await page.locator('.wbp-shell-main').innerText().catch(() => '')).includes('İlk kullanıcı deneyimi');
  const loaded = async () => (await page.locator(`${FIELD}`).count()) > 0 && (await page.locator('.wbp-shell-main .excalidraw').count()) > 0 && await titled();
  if (!(await until(page, loaded, 6000))) await page.locator('.wbx .wbx-row-open', { hasText: 'İlk kullanıcı' }).first().click().catch(() => {});
  return until(page, loaded, 20000);
}

async function shot(page, name, w, h, theme, prepare) {
  await page.setViewportSize({ width: w, height: h });
  await applyTheme(page, theme);
  await page.waitForTimeout(500);
  if (prepare) await prepare();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, name) });
  console.log(`  shot ${name}`);
}

async function main() {
  let srv = null;
  let browser = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(desktopShell(KEY));
    const page = await context.newPage();
    const watch = watchPage(page, 'main');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'light');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    ok('the stand-in Super is running', await until(page, async () => reports().some((r) => r.kind === 'spawn' && r.role === 'super'), 60000));
    const off = await pageFetch(page, VAULT, 'POST', '/agents/kip/enabled', { enabled: false });
    ok('setup: Kip turned off', off.status === 200, JSON.stringify(off));
    ok('the Whiteboard page opened the board', await toBoard(page));

    if (BEFORE) {
      await shot(page, 'before-1.png', 792, 900, 'light', () => openMenu(page));
      await shot(page, 'before-2.png', 390, 844, 'light', () => openMenu(page));
      return;
    }

    // 1. One AI Team row; the members behind it.
    ok('the menu has one AI Team row and lists no member yet', await openModes(page) && (await page.locator('[data-testid^="board-mode-member-"]').count()) === 0);
    ok('the row counts the members', await until(page, async () => (await page.locator('[data-testid="board-mode-team"]').innerText()).includes('2 members'), 15000));
    const nova = page.locator('[data-testid="board-mode-member-nova"]');
    const kip = page.locator('[data-testid="board-mode-member-kip"]');
    const order = await page.locator('.bsf-modemenu [data-testid]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    ok('the row comes after Quick edit and Ask Super', order.indexOf('board-mode-quick') < order.indexOf('board-mode-super') && order.indexOf('board-mode-super') < order.indexOf('board-mode-team'), JSON.stringify(order));
    for (const w of [1440, 390]) {
      const h = w === 390 ? 844 : 900;
      await closeMenu(page);
      await shot(page, `00-closed-${w}-dark.png`, w, h, 'dark');
      await shot(page, `01-modes-${w}-dark.png`, w, h, 'dark', () => openModes(page));
      await shot(page, `01-team-${w}-dark.png`, w, h, 'dark', () => openMenu(page));
      await shot(page, `01-team-${w}-light.png`, w, h, 'light', () => openMenu(page));
    }
    await shot(page, 'result-1.png', 854, 900, 'dark', () => openModes(page));
    await shot(page, 'result-2.png', 854, 900, 'dark', () => openMenu(page));
    await page.setViewportSize({ width: 1440, height: 900 });
    await applyTheme(page, 'light');
    ok('Nova is listed ready', await until(page, async () => (await nova.getAttribute('data-state')) === 'ready', 15000));
    ok('Kip is listed off', (await kip.getAttribute('data-state')) === 'off');
    const novaText = await nova.innerText();
    ok('Nova reads as name and role, never its prompt', novaText.includes('Tasarımcı') && !novaText.includes('·') && !novaText.includes('**') && !novaText.includes('Sen '), novaText);

    // Keyboard: arrows walk, Right opens the step, Left and Escape come back, Escape closes.
    await closeMenu(page);
    await closeMenu(page);
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '');
    await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('End');
    ok('keyboard: End reaches the AI Team row', (await focused()) === 'board-mode-team', await focused());
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    ok('keyboard: Right opens the members on a member', (await focused()).startsWith('board-mode-member-'), await focused());
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(200);
    ok('keyboard: Left comes back to the AI Team row', (await focused()) === 'board-mode-team', await focused());
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    ok('keyboard: Escape steps back first', (await focused()) === 'board-mode-team', await focused());
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    ok('keyboard: Escape then closes onto the trigger', (await page.locator('.bsf-modemenu').count()) === 0 && (await focused()) === 'board-mode-trigger', await focused());

    ok('the menu stays inside the window at 390', await (async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openMenu(page);
      const b = await page.locator('.bsf-modemenu').boundingBox();
      await page.setViewportSize({ width: 1440, height: 900 });
      return !!b && b.x >= 0 && b.x + b.width <= 390;
    })());
    {
      await page.setViewportSize({ width: 390, height: 844 });
      await openMenu(page);
      const pill = page.locator('[data-testid="super-dock-pill"]');
      const hidden = !(await pill.isVisible().catch(() => false));
      // Close it the way he does on a phone: tap the trigger again.
      await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().click();
      const closed = await until(page, async () => (await page.locator('[data-testid="board-mode-members"]').count()) === 0, 5000);
      const back = await until(page, async () => pill.isVisible().catch(() => false), 5000);
      const flag = await page.evaluate(() => document.documentElement.dataset.boardMenu ?? null);
      await page.setViewportSize({ width: 1440, height: 900 });
      ok('the Super pill steps aside while the menu is open at 390, and comes back', hidden && closed && back, JSON.stringify({ hidden, closed, back, flag, pills: await pill.count() }));
    }

    // 2. Pick Nova: its name on the trigger, the pick survives a reload.
    await openMenu(page);
    await nova.click();
    ok('the trigger shows Nova', await until(page, async () => (await page.locator('[data-testid="board-mode-member-name"]').innerText()).includes('Nova'), 5000));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await toBoard(page);
    ok('the pick survives a reload', await until(page, async () => (await page.locator('[data-testid="board-mode-member-name"]').innerText().catch(() => '')).includes('Nova'), 20000));

    // 3. A send: ONE message into Nova's own chat with the page line; the box empties; the window opens on Nova.
    const input = page.locator(`${FIELD} textarea`).first();
    await input.click();
    await input.fill('NOVA-HOLD kartları yatay hizala');
    await page.keyboard.press('Enter');
    ok('Nova got the words in its own chat', await until(page, async () => memberTurns('NOVA-HOLD').length > 0, 60000), JSON.stringify(reports().filter((r) => r.kind === 'spawn' || r.kind === 'member-turn').slice(-6)));
    ok('the message carries the board\'s page line', memberTurns('NOVA-HOLD').some((r) => /\[On page whiteboards board=ilk-kullanici-deneyimi/.test(String(r.text))), String(memberTurns('NOVA-HOLD')[0]?.text ?? '').slice(0, 400));
    ok('the box emptied', (await input.inputValue()) === '');
    ok('the window opened on Nova', await until(page, async () => (await page.locator('[data-testid="super-dock-member"][data-slug="nova"]').count()) > 0, 20000));
    ok('its head has the ◆ Super switch', (await page.locator('[data-testid="super-dock-switch"]').count()) === 1);

    // 4. The face mark while Nova works, gone after.
    ok('the face mark shows at the spot while Nova works', await until(page, async () => (await page.locator('[data-testid="board-member-mark"][data-member="nova"]').count()) > 0, 10000));
    await shot(page, 'result-window.png', 792, 900, 'light');
    for (const [w, h] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) await shot(page, `02-window-${w}-${theme}.png`, w, h, theme);
    await page.setViewportSize({ width: 1440, height: 900 });
    await applyTheme(page, 'light');
    ok('the face mark goes after Nova is done', await until(page, async () => (await page.locator('[data-testid="board-member-mark"]').count()) === 0, 30000));
    await page.waitForTimeout(3000);
    ok('exactly ONE message went to Nova', memberTurns('NOVA-HOLD').length === 1, String(memberTurns('NOVA-HOLD').length));

    // 5. A second send to the now-open chat: accepted, one write (end review r2).
    await input.click();
    await input.fill('NOVA-TWO bir not daha');
    await page.keyboard.press('Enter');
    ok('a second send to the open chat lands once', await until(page, async () => memberTurns('NOVA-TWO').length === 1, 30000));
    await page.waitForTimeout(2000);
    ok('and is never refused or doubled', memberTurns('NOVA-TWO').length === 1 && (await input.inputValue()) === '' && (await page.locator(`${FIELD} .bsf-note--bad`).count()) === 0);

    // 6. "◆ Super" gives main back; Ask Super lands in main's chat.
    await page.locator('[data-testid="super-dock-switch"]').click();
    ok('the switch shows main again', await until(page, async () => (await page.locator('[data-testid="super-dock-member"]').count()) === 0, 10000));
    await openModes(page);
    ok('the AI Team row names the picked member', (await page.locator('[data-testid="board-mode-team"]').innerText()).includes('Nova'));
    await page.locator('[data-testid="board-mode-super"]').click();
    await input.click();
    await input.fill('ANA-SUPER tahtaya başlık ekle');
    await page.keyboard.press('Enter');
    ok('Ask Super lands in main\'s chat', await until(page, async () => reports().some((r) => r.kind === 'super-turn' && String(r.text).includes('ANA-SUPER')), 30000));
    ok('and never in Nova\'s', memberTurns('ANA-SUPER').length === 0);

    // 7. The board in its own window: the AI Team line disabled.
    const win = await context.newPage();
    const watchWin = watchPage(win, 'window');
    await win.goto(presentUrl(base), { waitUntil: 'domcontentloaded' });
    await applyTheme(win, 'light');
    ok('the own window mounts the board box', await until(win, async () => (await win.locator(FIELD).count()) > 0, 30000));
    await win.waitForTimeout(2500);
    ok('its AI Team line is the disabled one', await until(win, async () => { await openMenu(win); return (await win.locator('[data-testid="board-mode-members-off"]').count()) === 1; }, 15000));
    ok('it lists no member as ready', (await win.locator('[data-testid^="board-mode-member-"][data-state="ready"]').count()) === 0);
    await win.screenshot({ path: join(OUT, '03-own-window-1440-light.png') });
    console.log('  shot 03-own-window-1440-light.png');

    // 8. A project with no member: the row stays and leads to adding one.
    await page.route(/\/api\/agents(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: [] }) }));
    await toBoard(page);
    await openModes(page);
    ok('empty roster: the AI Team row stays', await until(page, async () => (await page.locator('[data-testid="board-mode-team"]').innerText().catch(() => '')).includes('No members yet'), 15000), await page.locator('[data-testid="board-mode-team"]').innerText().catch(() => ''));
    await page.locator('[data-testid="board-mode-team"]').click();
    await shot(page, '04-empty-1440-dark.png', 1440, 900, 'dark');
    ok('empty roster: it offers to add a member', (await page.locator('[data-testid="board-mode-add-member"]').count()) === 1);

    const problems = [...watch.errors, ...watch.failed, ...watchWin.errors, ...watchWin.failed];
    ok('no console errors or failed requests', problems.length === 0, problems.join('\n'));
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
  }
  if (!BEFORE) { const line = summary(); console.log(line); if (!/ 0 failed/.test(line)) process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });
