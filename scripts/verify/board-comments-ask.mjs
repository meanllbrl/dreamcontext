#!/usr/bin/env node
/**
 * Board comments go to an agent in one press (owner 29 Nov, plan tahta-yorum-ajana):
 *  - the owner's Comments panel shows "Send N to <target> ▾" for the open comments no agent has
 *    answered; its menu lists the Super and the AI Team (Nova);
 *  - while the Super works on a turn from the box the button says "<name> is busy";
 *  - a press sends ONE message with the [Board comments ...] tag, the chat window does not open,
 *    the box's draft is untouched, the button says "<name> is answering N" and still does after a
 *    reload, and the same comments never go twice;
 *  - each reply the agent writes with the CLI shows under its comment within ~2 s, its pin turns
 *    green, no comment is resolved, and the button ends at "All N answered";
 *  - the same with an AI Team member (Nova) picked in the menu: the window does not open on Nova.
 *
 *   dreamcontext builder heavy -- node scripts/verify/board-comments-ask.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` (main Super + member Super)
 * that answers each comment through `dreamcontext whiteboard comments reply`. Shots at 1440x900 and
 * 390x844, light and dark. The live-link guest page has no button: a unit test pins that gate (G2),
 * a tunnel is not run here. Fictional names throughout.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, pageFetch, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-board-comments-ask-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const args = process.argv.slice(2);
const OUT = resolve(args.find((a) => !a.startsWith('--')) || join(REPO, 'tmp', 'verify', 'board-comments-ask'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SLUG = 'ilk-kullanici-deneyimi';
const SPEC = JSON.stringify({ elements: [{ type: 'row', gap: 60, items: ['Karşılama', 'İlk ders', 'Ödeme'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 220, h: 110 })) }] });

// The agent half: on a [Board comments ...] turn, wait (the button must say "answering" through a
// reload), then reply to each id through the real CLI, reporting the moment each reply is written.
const ANSWER = (name, hold) => `
  if (text.startsWith('[super')) return 'noted';
  if (text.includes('BUSY-HOLD')) { await sleep(9000); return 'Tamam.'; }
  const m = text.match(/\\[Board comments board=([a-z0-9-]+) ids=([a-z0-9,]+)/);
  if (!m) return 'Tamam.';
  await sleep(${hold});
  for (const id of m[2].split(',')) {
    const r = cli('whiteboard', 'comments', 'reply', m[1], id, '--as', ${JSON.stringify(name)}, 'Cevap: ' + id + ' için kartı güncelledim.');
    report({ kind: 'replied', who: ${JSON.stringify(name)}, id, status: r.status, out: r.out.slice(0, 300) });
    await sleep(600);
  }
  return 'Hepsini cevapladım.';`;

const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: ANSWER('Claude', 22000), member: ANSWER('Nova', 22000) });

const dc = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: env(), encoding: 'utf-8' });
const reports = () => readNd(REPORTS);
const tagTurns = (kind) => reports().filter((r) => r.kind === kind && !String(r.text).startsWith('[super') && String(r.text).includes('[Board comments board='));
const replied = (who) => reports().filter((r) => r.kind === 'replied' && r.who === who);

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
    ['agent nova', dc('agents', 'create', 'nova', '--title', 'Nova', '--prompt', 'Tahtaları düzenli tutar, kutuları hizalar.')],
    ['board', dc('whiteboard', 'create', 'İlk kullanıcı deneyimi', '--json')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  const draw = dc('whiteboard', 'draw', SLUG, '--spec', join(PROJ, 'spec.json'), '--at', '0,0');
  if (draw.status !== 0) throw new Error(`draw failed: ${draw.stderr || draw.stdout}`);
}

const FIELD = '[data-testid="board-composer"]';
const ASK = '[data-testid="wb-comments-ask"]';
const askState = (page) => page.locator(ASK).first().getAttribute('data-state').catch(() => null);
const askText = (page) => page.locator(ASK).first().innerText().catch(() => '');

async function toBoard(page) {
  await page.evaluate((slug) => { window.location.hash = `#wb=${slug}`; }, SLUG);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  await page.getByTestId('ns-tab-whiteboards').first().click({ timeout: 10000 }).catch(() => {});
  const titled = async () => (await page.locator('.wbp-shell-main').innerText().catch(() => '')).includes('İlk kullanıcı deneyimi');
  const loaded = async () => (await page.locator(FIELD).count()) > 0 && (await page.locator('.wbp-shell-main .excalidraw').count()) > 0 && await titled();
  if (!(await until(page, loaded, 6000))) await page.locator('.wbx .wbx-row-open', { hasText: 'İlk kullanıcı' }).first().click().catch(() => {});
  return until(page, loaded, 20000);
}

/** The owner's Comments list: the tool on a desktop, the badge on a phone. */
async function openPanel(page) {
  const has = async () => (await page.locator('[data-testid="wb-comments-panel"]').count()) > 0 && (await page.locator(ASK).count()) > 0;
  if (await has()) return true;
  const phone = (page.viewportSize()?.width ?? 1440) < 700;
  if (phone) await page.getByTestId('wb-comment-badge').first().click({ timeout: 5000 }).catch(() => {});
  else await page.getByTestId('wb-comment-tool').first().click({ timeout: 5000 }).catch(() => {});
  if (await until(page, has, 5000)) return true;
  await page.getByTestId(phone ? 'wb-comment-tool' : 'wb-comment-badge').first().click({ timeout: 3000 }).catch(() => {});
  return until(page, has, 5000);
}
const openMenu = async (page) => {
  await openPanel(page);
  if ((await page.locator('[data-testid="wb-comments-target-menu"]').count()) > 0) return true;
  await page.getByTestId('wb-comments-target').first().click();
  return until(page, async () => (await page.locator('[data-testid="wb-comments-target-menu"]').count()) > 0, 5000);
};

async function shot(page, name, w, h, theme, prepare) {
  await page.setViewportSize({ width: w, height: h });
  await applyTheme(page, theme);
  await page.waitForTimeout(500);
  await openPanel(page);
  if (prepare) await prepare();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, name) });
  console.log(`  shot ${name}`);
}
async function shots(page, step, prepare) {
  for (const [w, h] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) await shot(page, `${step}-${w}-${theme}.png`, w, h, theme, prepare);
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'light');
  await page.keyboard.press('Escape').catch(() => {});
  await openPanel(page);
}

const addOwner = (page, text, x, y) => pageFetch(page, VAULT, 'POST', `/whiteboards/${SLUG}/comments`, { text, x, y });
const listAll = (page) => pageFetch(page, VAULT, 'GET', `/whiteboards/${SLUG}/comments`);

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
    ok('the Whiteboard page opened the board', await toBoard(page));

    // 0. Three owner comments, one per card.
    for (const [i, text] of ['Karşılama metni çok uzun, kısaltalım mı?', 'İlk ders kartına süre ekle.', 'Ödeme adımında fiyat görünmüyor.'].entries()) {
      const r = await addOwner(page, text, 40 + i * 280, 40);
      ok(`setup: owner comment ${i + 1}`, r.status === 201 && r.json?.comment?.by === 'owner', JSON.stringify(r));
    }

    // 1. The button and its menu.
    ok('the three pins arrive with the 2 s poll', await until(page, async () => (await page.locator('[data-testid="wb-comment-pin"]').count()) === 3, 15000));
    ok('the owner panel shows the ask bar', await openPanel(page));
    ok('it is ready: "Send 3 to Super"', await until(page, async () => (await askState(page)) === 'ready' && /Send 3 to Super/.test(await askText(page)), 15000), await askText(page));
    ok('its menu lists the Super and Nova ready', await (async () => {
      await openMenu(page);
      return until(page, async () => (await page.getByTestId('wb-comments-target-super').count()) === 1 && (await page.getByTestId('wb-comments-target-nova').getAttribute('data-state').catch(() => null)) === 'ready', 15000);
    })());
    await shots(page, '01-button', () => openMenu(page));

    // 2. Busy: the Super is on a turn from the box.
    const input = page.locator(`${FIELD} textarea`).first();
    await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().click();
    await page.locator('[data-testid="board-mode-super"]').click();
    await input.click();
    await input.fill('BUSY-HOLD başlığı büyüt');
    await page.keyboard.press('Enter');
    await openPanel(page);
    ok('while the Super works on a box turn the button says busy', await until(page, async () => (await askState(page)) === 'busy' && /Super is busy/.test(await askText(page)), 20000), `${await askState(page)} ${await askText(page)}`);
    ok('and its send is disabled', await page.getByTestId('wb-comments-send').isDisabled().catch(() => false));
    ok('ready again when the turn is done', await until(page, async () => (await askState(page)) === 'ready', 30000), `${await askState(page)}`);

    // 3. Send to the Super: no window, the draft untouched, one tagged message, answering through a reload.
    // The box's own send opened the chat window (its behaviour); the owner tucks it away first.
    const dockOpen = async () => (await page.locator('[data-testid="super-dock"]').first().getAttribute('data-open').catch(() => null)) === 'true';
    if (await dockOpen()) await page.getByTestId('super-dock-minimize').first().click({ timeout: 5000 }).catch(() => {});
    ok('setup: the chat window is tucked away', await until(page, async () => !(await dockOpen()), 5000));
    await input.click();
    await input.fill('TASLAK sonra yazacağım');
    const dockBefore = await dockOpen();
    const modeBefore = await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().innerText().catch(() => '');
    await openPanel(page);
    await page.getByTestId('wb-comments-send').click();
    ok('the button turns to "Super is answering 3"', await until(page, async () => (await askState(page)) === 'working' && /Super is answering 3/.test(await askText(page)), 10000), await askText(page));
    ok('ONE tagged message reached the Super', await until(page, async () => tagTurns('super-turn').length === 1, 20000), JSON.stringify(reports().slice(-4)));
    const msg = String(tagTurns('super-turn')[0]?.text ?? '');
    ok('it carries the ids and the read line, not the comment text', /\[Board comments board=ilk-kullanici-deneyimi ids=(c[0-9a-z]+,){2}c[0-9a-z]+ · read: dreamcontext whiteboard comments list ilk-kullanici-deneyimi --ids /.test(msg) && !msg.includes('Karşılama metni'), msg.slice(0, 400));
    await page.waitForTimeout(1500);
    ok('the chat window did not open', !dockBefore && !(await dockOpen()), String(dockBefore));
    ok('the box draft and mode are untouched', (await input.inputValue()) === 'TASLAK sonra yazacağım' && (await page.locator(`${FIELD} [data-testid="board-mode-trigger"]`).first().innerText().catch(() => '')) === modeBefore);
    await shots(page, '02-sending');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await toBoard(page);
    await openPanel(page);
    ok('after a reload it still says answering', await until(page, async () => (await askState(page)) === 'working' && /Super is answering/.test(await askText(page)), 15000), `${await askState(page)} ${await askText(page)}`);
    await shots(page, "02b-after-reload");

    // 4. Replies under each comment within ~2 s, green pins, nothing resolved, all answered.
    const lags = [];
    for (let k = 1; k <= 3; k++) {
      await until(page, async () => replied('Claude').length >= k, 60000);
      const at = replied('Claude')[k - 1]?.t ?? Date.now();
      await until(page, async () => (await page.getByTestId('wb-comment-answered').count()) >= k, 10000);
      lags.push(Date.now() - at);
    }
    ok('every CLI reply wrote', replied('Claude').length === 3 && replied('Claude').every((r) => r.status === 0), JSON.stringify(replied('Claude')));
    console.log(`  reply-to-panel lags ms: ${JSON.stringify(lags)}`);
    ok('each reply showed in the panel within ~2 s', lags.every((l) => l <= 2600), JSON.stringify(lags));
    ok('the three pins are green', await until(page, async () => (await page.locator('[data-testid="wb-comment-pin"][data-answered]').count()) === 3, 10000));
    ok('a reply preview sits under each comment', (await page.getByTestId('wb-comment-reply-preview').count()) === 3);
    ok('the button ends at "All 3 answered"', await until(page, async () => (await askState(page)) === 'all-answered' && /All 3 answered/.test(await askText(page)), 15000), `${await askState(page)} ${await askText(page)}`);
    const all = await listAll(page);
    ok('no comment was resolved', Array.isArray(all.json?.comments) && all.json.comments.length === 3 && all.json.comments.every((c) => !c.resolvedAt), JSON.stringify(all.json?.comments?.map((c) => c.resolvedAt)));
    await page.waitForTimeout(4000);
    ok('the same comments never went twice', tagTurns('super-turn').length === 1, String(tagTurns('super-turn').length));
    await shots(page, '03-answers');

    // 5. A member: Nova, picked in the menu; the window does not open on Nova.
    const r4 = await addOwner(page, 'Ödeme kartının rengi diğerleriyle uyumsuz.', 600, 220);
    ok('setup: a fourth owner comment', r4.status === 201);
    ok('ready: "Send 1 to Super"', await until(page, async () => (await askState(page)) === 'ready' && /Send 1 to Super/.test(await askText(page)), 15000), await askText(page));
    await openMenu(page);
    await page.getByTestId('wb-comments-target-nova').click();
    ok('the pick names Nova on the button', await until(page, async () => /Send 1 to Nova/.test(await askText(page)), 5000), await askText(page));
    await page.getByTestId('wb-comments-send').click();
    ok('"Nova is answering 1"', await until(page, async () => (await askState(page)) === 'working' && /Nova is answering 1/.test(await askText(page)), 10000), await askText(page));
    ok('ONE tagged message reached Nova', await until(page, async () => tagTurns('member-turn').filter((r) => r.slug === 'nova').length === 1, 30000));
    ok('the window did not open on Nova', (await page.locator('[data-testid="super-dock-member"]').count()) === 0);
    await shots(page, "04-member-sending");
    await page.reload({ waitUntil: 'domcontentloaded' });
    await toBoard(page);
    await openPanel(page);
    ok('after a reload Nova is still answering', await until(page, async () => (await askState(page)) === 'working' && /Nova is answering/.test(await askText(page)), 15000), `${await askState(page)} ${await askText(page)}`);
    await shots(page, "04b-member-after-reload");
    ok('Nova replied through the CLI', await until(page, async () => replied('Nova').length === 1 && replied('Nova')[0].status === 0, 60000), JSON.stringify(replied('Nova')));
    ok('the button ends at "All 4 answered"', await until(page, async () => (await askState(page)) === 'all-answered' && /All 4 answered/.test(await askText(page)), 15000), `${await askState(page)} ${await askText(page)}`);
    await shots(page, "05-member-answered");
    ok('Nova\'s reply carries its name', /Nova replied/.test(await page.locator('[data-testid="wb-comments-panel"]').first().innerText().catch(() => '')));
    await page.waitForTimeout(3000);
    ok('Nova got it once, the Super not again', tagTurns('member-turn').length === 1 && tagTurns('super-turn').length === 1);

    const problems = [...watch.errors, ...watch.failed];
    ok('no console errors or failed requests', problems.length === 0, problems.join('\n'));
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
  }
  const line = summary();
  console.log(line);
  if (!/ 0 failed/.test(line)) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
