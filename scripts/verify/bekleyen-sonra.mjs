#!/usr/bin/env node
/**
 * Today: Later and readable Working rows (task super-ekrani-jakob..., run bekleyen-sonra).
 *  - a Waiting on you row offers Later on hover; the menu puts it in a closed "Later" section
 *    with "back <time>", Waiting on you loses it, "Moved to Later · Undo" shows;
 *  - "Bring back now" on the Later row returns it to Waiting on you;
 *  - a Working row with a long title wraps (no ellipsis), its job's to-do list draws
 *    "Step n of m" and its line is the step in hand, never "Running a command";
 *  - section order Waiting -> Working -> ... -> Done today -> From earlier days.
 *
 *   npm run build && node scripts/verify/bekleyen-sonra.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super and its children.
 * Screenshots 1440 dark+light, 390 dark+light: result-<n>.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-bekleyen-sonra-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super-prompts', 'bekleyen-sonra'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
// The page plays the Mac app's shell (its owner key): Later, like adding a line, is the shell's
// alone (a browser dashboard holds no owner key), as in super-agenda-gunluk.mjs.
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const LONG = 'Ödeme ekranında kupon alanı, kupon doğrulama ve indirimli toplamın fişte doğru gösterilmesi';
const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt, note) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, ...(note ? ['--note', note] : []));
  report({ kind: 'seed', r: [d('Kupon', ${JSON.stringify(LONG)}), d('Fatura PDF alt bilgisi', null)].map((x) => x.out.slice(0, 200)) });
  cli('super', 'note', 'add', 'waiting', 'Fiş para birimi: eski fişler hangi para birimiyle gösterilsin?');
  cli('super', 'note', 'add', 'waiting', 'Bülten metnini onayla');
  cli('super', 'note', 'add', 'now', 'CSV dışa aktarma');
  cli('super', 'note', 'add', 'done', 'Bütçe uyarı metinleri');
  return 'Seeded.';
`;
// A child with a to-do list (2 of 4 done, the third in hand), then a generic command: its line
// must stay the step in hand.
const CHILD = `
  const id = () => 'toolu_' + Math.random().toString(36).slice(2);
  await sleep(400);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: id(), name: 'TodoWrite', input: { todos: [
    { content: 'Kupon alanını ekle', status: 'completed', activeForm: 'Kupon alanını ekliyor' },
    { content: 'Kuponu doğrula', status: 'completed', activeForm: 'Kuponu doğruluyor' },
    { content: 'İndirimli toplamı fişe yaz', status: 'in_progress', activeForm: 'İndirimli toplamı fişe yazıyor' },
    { content: 'Testleri çalıştır', status: 'pending', activeForm: 'Testleri çalıştırıyor' },
  ] } }] } });
  await sleep(300);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: id(), name: 'Bash', input: { command: 'ls' } }] } });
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

async function shot(page, n, label) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `result-${n}.png`) });
  console.log(`  shot result-${n}.png ${label}`);
}

const sectionOrder = (col) => col.evaluate((el) => [...el.querySelectorAll('[data-section]')].map((x) => x.getAttribute('data-section')));

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer(port);
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    const watch = watchPage(page, 'later');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
    await composer.fill('SEED');
    await page.keyboard.press('Enter');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000), JSON.stringify(readNd(REPORTS)));
    ok('the Today column is drawn', await until(page, async () => (await page.locator('.today-col').count()) > 0, 30000));
    const col = page.locator('.today-col');
    await until(page, async () => (await col.locator('[data-testid="today-job"], [data-testid="today-work"]').count()) >= 2, 45000);
    await until(page, async () => /Step|Adım/.test(await col.innerText()), 30000);
    await page.waitForTimeout(1500);

    // Working: readable rows.
    const work = await col.locator('[data-testid="today-job"], [data-testid="today-work"]').allInnerTexts();
    console.log('  working rows:', JSON.stringify(work));
    const kupon = work.find((r) => r.includes('kupon')) ?? '';
    ok('the long title is whole (no cut)', kupon.includes('doğru gösterilmesi'), kupon);
    ok('"Step 3 of 4" is drawn', /Step 3 of 4|Adım 3\/4/.test(kupon), kupon);
    ok('the line is the step in hand, never "Running a command"', kupon.includes('İndirimli toplamı') && !/Running a command|Komut çalıştırılıyor/.test(kupon), kupon);
    ok('no ellipsis on the names', await col.evaluate((el) => [...el.querySelectorAll('.today-name, .today-agent-name')].every((n) => getComputedStyle(n).textOverflow !== 'ellipsis')));

    // Later: hover a Waiting row, press Later, pick Tomorrow morning.
    const wait = col.locator('[data-section="waiting"]');
    const row = wait.locator('[data-row]').filter({ hasText: 'Bülten' }).first();
    await row.hover();
    const laterBtn = row.locator('[data-testid="today-later"]');
    ok('a Waiting row offers Later on hover', await until(page, async () => (await laterBtn.count()) === 1, 5000));
    await laterBtn.click();
    const menu = page.locator('[data-testid="today-later-menu"]');
    ok('the Later menu opens', await until(page, async () => (await menu.count()) === 1, 3000));
    await shot(page, 1, '1440 dark: Later menu open');
    await page.locator('[data-testid="today-later-morning"]').click();
    const laterSec = col.locator('[data-section="later"]');
    ok('the row leaves Waiting on you', await until(page, async () => (await wait.locator('[data-row]').filter({ hasText: 'Bülten' }).count()) === 0, 8000));
    ok('a Later section appears, closed', await until(page, async () => (await laterSec.count()) === 1, 8000) && (await laterSec.getAttribute('data-closed')) === 'true');
    ok('"Moved to Later · Undo" shows once the server answered', await until(page, async () => (await col.locator('[data-testid="today-undo"][data-kind="later"]').count()) === 1, 8000));
    ok('the Later head says when the next comes back', (await col.locator('[data-testid="today-later-next"]').count()) === 1);
    const order = await sectionOrder(col);
    console.log('  sections:', JSON.stringify(order));
    const idx = (k) => order.indexOf(k);
    ok('order: Waiting before Working before Later before Done', idx('waiting') < idx('working') && idx('working') < idx('later') && idx('later') < idx('done'), JSON.stringify(order));
    await shot(page, 2, '1440 dark: row moved to Later');
    // Open Later: the row says when it is back; Bring back now returns it.
    await laterSec.locator('.today-sec-h').click();
    await page.waitForTimeout(400);
    const lrow = laterSec.locator('[data-row]').filter({ hasText: 'Bülten' }).first();
    ok('the Later row says "back <time>"', /back|dönüş|geri/i.test(await lrow.innerText()), await lrow.innerText());
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, 3, '1440 light: Later open');
    await applyTheme(page, 'dark');
    await lrow.hover();
    const back = lrow.locator('[data-testid="today-bring-back"]');
    ok('Bring back now on the Later row', await until(page, async () => (await back.count()) === 1, 3000));
    await back.click();
    ok('the row is back in Waiting on you', await until(page, async () => (await wait.locator('[data-row]').filter({ hasText: 'Bülten' }).count()) === 1, 8000));

    // Put it off again for the phone shots: the phone leaves Later out.
    await wait.locator('[data-row]').filter({ hasText: 'Bülten' }).first().hover();
    await wait.locator('[data-row]').filter({ hasText: 'Bülten' }).first().locator('[data-testid="today-later"]').click();
    await page.locator('[data-testid="today-later-morning"]').click();
    await until(page, async () => (await laterSec.count()) === 1, 8000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1000);
    const sw = page.locator('.super-page-switch button').filter({ hasText: /Today|Bugün/ });
    if (await sw.count()) await sw.first().click();
    await page.waitForTimeout(800);
    await shot(page, 4, '390 dark');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, 5, '390 light');
    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the server may still be writing */ } }
  console.log(`\nscreenshots: ${OUT}`);
  { const s = summary(); console.log(`\n${s}`); process.exit(/ 0 failed$/.test(s) ? 0 : 1); };
}
main();
