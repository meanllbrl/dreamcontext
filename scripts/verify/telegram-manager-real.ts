#!/usr/bin/env -S npx tsx
/**
 * The Telegram guide end to end against the REAL server (telegram-rehber criterion 4; first
 * written for the 2026-11-08 manager fix):
 *
 *   dreamcontext builder heavy -- npx tsx scripts/verify/telegram-manager-real.ts [outDir]
 *
 *  - the real dashboard server runs pinned to a scratch project "orbit" with ONE member
 *    ("pusula"), desktop on, a scratch HOME; its Telegram hub talks to an in-process fake Bot API
 *    (tests/helpers/fake-telegram.ts);
 *  - the REAL TelegramBindSheet (the member's "Telegram'a bağla") and TelegramSettings run on Vite
 *    (the telegram harness, `real=1`), /api proxied to that server;
 *  - `confirm_telegram_binding` and `start_telegram_creation` go to stand-ins for the Rust
 *    commands that do what telegram_confirm.rs does (preview, then the owner-keyed POST). The
 *    native confirm's stand-in presses "Bağla" only for the owner (@owner): for anyone else it
 *    answers "Vazgeç", as the owner would.
 * Flow, at 390 and 1440 px, light and dark, a screenshot per step:
 *   1 create → 2 mode (two frames) → 3 paste (auto-submit, mode read OFF) → 4 Start →
 *   a STRANGER's /start → confirm draws "@yabanci" → Vazgeç → "Bu ben değilim" → paste again →
 *   4 → the owner's /start → confirm "@owner" → Bağla → mode wait (mode off) → the mode turns on
 *   in BotFather → 5 (by itself) → Telegram'da oluştur → the managed_bot update, the new bot's
 *   first send refused (400) → 6 "BAŞLAT bekleniyor" → the owner's /start in the new bot → done
 *   (the intro line). Then Settings: "Hazır".
 * Fails on any console error, failed request, sideways overflow or failed check.
 * HONEST LIMIT: Chromium, not the app's WKWebView; the native NSAlert is the stand-in.
 */
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer as netServer } from 'node:net';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.argv[2] || join(REPO, 'tmp', 'verify-telegram-manager-real');
/** Optional: also copy every shot here as result-<n>-<name>.png (the brain's review folder). */
const COPY = process.argv[3] || '';
mkdirSync(OUT, { recursive: true });
if (COPY) mkdirSync(COPY, { recursive: true });

// Before any server module reads them: a scratch home, the desktop server's switches.
const scratch = mkdtempSync(join(tmpdir(), 'dc-tg-guide-real-'));
const home = join(scratch, 'home');
mkdirSync(join(home, '.dreamcontext'), { recursive: true });
const contextRoot = join(scratch, 'orbit', '_dream_context');
mkdirSync(join(contextRoot, 'agents'), { recursive: true });
mkdirSync(join(contextRoot, 'automations'), { recursive: true });
writeFileSync(join(contextRoot, 'agents', 'pusula.md'), '---\ntitle: Pusula\n---\n## Prompt\n\nYou keep the weekly plan.\n');
// Playwright finds its browsers under the REAL home; only the server gets the scratch one.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(process.env.HOME ?? '', 'Library', 'Caches', 'ms-playwright');
process.env.HOME = home;
process.env.DREAMCONTEXT_DESKTOP = '1';

const freePort = (): Promise<number> => new Promise((done, fail) => {
  const srv = netServer();
  srv.once('error', fail);
  srv.listen(0, '127.0.0.1', () => { const a = srv.address(); srv.close(() => done(typeof a === 'object' && a ? a.port : 0)); });
});
const step = (m: string) => process.stderr.write(`[tg-guide-real] ${m}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const { FakeTelegram, textUpdate } = await import('../../tests/helpers/fake-telegram.js');
const { startTelegramHub, stopTelegramHub } = await import('../../src/server/telegram/start.js');
const { startDashboardServer } = await import('../../src/server/index.js');
const { setOwnerKey } = await import('../../src/server/owner-key.js');

const MANAGER = '900001:MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM';
const OWNER = 777;
const STRANGER = 4242;
const KEY = 'k'.repeat(64);
const tg = new FakeTelegram();
tg.addBot(MANAGER, 'orbit_manager_bot');
step('hub');
await startTelegramHub({ home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: () => sleep(50) });
const apiPort = await freePort();
step('server');
void startDashboardServer({ port: apiPort, contextRoot, open: false });
for (let i = 0; ; i++) {
  try { if ((await fetch(`http://127.0.0.1:${apiPort}/api/health`)).status < 500) break; } catch { /* not up yet */ }
  if (i > 100) throw new Error('the server did not answer');
  await sleep(200);
}
setOwnerKey(KEY);
const api = `http://127.0.0.1:${apiPort}`;

/** What telegram_confirm.rs sends: Host/Origin of the server, same-origin, no vault header. */
const rustHeaders = { Origin: api, 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json' };
const previews: { status: number; preview: Record<string, unknown> }[] = [];
async function rustConfirm(pairingId: string): Promise<unknown> {
  const pre = await fetch(`${api}/api/telegram-pairing/${pairingId}`, { headers: rustHeaders });
  const preview = await pre.json();
  previews.push({ status: pre.status, preview });
  if (pre.status !== 200) throw new Error(`preview ${pre.status}`);
  // The owner reads the name on the native sheet: "Bağla" only for himself.
  if (preview.userLabel !== '@owner') return { ok: false, cancelled: true };
  const res = await fetch(`${api}/api/telegram-pairing/${pairingId}/confirm`, {
    method: 'POST', headers: { ...rustHeaders, 'Content-Type': 'application/json', 'X-Dreamcontext-Owner-Key': KEY },
    body: JSON.stringify({ botId: preview.botId, userId: preview.userId }),
  });
  if (res.status !== 200) throw new Error(`confirm ${res.status}`);
  return { ok: true };
}
async function rustCreation(creationId: string): Promise<unknown> {
  const res = await fetch(`${api}/api/telegram-creation/${creationId}/start`, {
    method: 'POST', headers: { ...rustHeaders, 'Content-Type': 'application/json', 'X-Dreamcontext-Owner-Key': KEY }, body: '{}',
  });
  const json = await res.json();
  if (res.status !== 200) throw new Error(`creation ${res.status}`);
  return { ok: true, link: json.link, projectName: json.projectName };
}

// Vite: the telegram harness, /api proxied to the real server.
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'telegram');
const fromDash = (p: string) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const vitePort = await freePort();
const vite = await createServer({
  configFile: false, root: HARNESS, logLevel: 'error', plugins: [react()],
  define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
  resolve: {
    alias: [
      { find: /^react$/, replacement: join(DASH, 'node_modules', 'react') },
      { find: /^react\/(.*)$/, replacement: join(DASH, 'node_modules', 'react', '$1') },
      { find: /^react-dom$/, replacement: join(DASH, 'node_modules', 'react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: join(DASH, 'node_modules', 'react-dom', '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(DASH, 'node_modules', '@tanstack', 'react-query') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: vitePort, strictPort: true, host: '127.0.0.1', fs: { allow: [REPO] }, proxy: { '/api': { target: api, changeOrigin: false } } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
step('vite');
await vite.listen();
step('browser');
const base = vite.resolvedUrls.local[0];

const { chromium } = await import('playwright');
const browser = await chromium.launch();
const findings: string[] = [];
const checks: { name: string; pass: boolean }[] = [];
const shots: string[] = [];
let shotN = 0;
const ok = (name: string, pass: boolean, detail = '') => { checks.push({ name, pass }); if (!pass) findings.push(`check failed: ${name} ${detail}`); };
const startPayload = (deepLink: string) => new URL(deepLink).searchParams.get('start');
const memberRow = async () => ((await (await fetch(`${api}/api/telegram`, { headers: rustHeaders })).json()).rows as { target: string; state: string; awaitingStart?: boolean }[]).find((r) => r.target === 'pusula');

let run = 0;
try {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1440]) {
      run += 1;
      const tag = `${width}-${theme}`;
      // Each run: a fresh manager pairing with the mode OFF, and a new bot id for the member.
      tg.canManage.set(MANAGER, false);
      const botId = 600 + run;
      const newToken = `${botId}:NEWTOKENNEWTOKENNEWTOKENNEWTOKEN12`;
      tg.addBot(newToken, `pusula_k${run}q_bot`);

      const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      const errors: string[] = [];
      const deepLinks: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
      page.on('pageerror', (e) => errors.push(`crash: ${String(e).slice(0, 200)}`));
      page.on('response', (r) => {
        if (r.url().includes('/api/') && r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
        if (r.url().endsWith('/api/telegram-manager/bind') && r.status() === 200) void r.json().then((j) => { deepLinks.push(j.deepLink); });
      });
      await page.exposeFunction('__rustConfirm', rustConfirm);
      await page.exposeFunction('__rustCreation', rustCreation);
      const shot = async (name: string) => {
        await sleep(250);
        const f = join(OUT, `${name}-${tag}.png`);
        await page.screenshot({ path: f, fullPage: true });
        shots.push(f);
        shotN += 1;
        if (COPY) copyFileSync(f, join(COPY, `result-${String(shotN).padStart(2, '0')}-${name}-${tag}.png`));
        const px = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (px > 1) findings.push(`${name}-${tag}: overflows sideways by ${px}px`);
      };
      const atStep = async (s: string, timeout = 15_000) => {
        await page.locator(`[data-testid="tg-guide"][data-step="${s}"]`).waitFor({ timeout });
      };
      // The bind answer is read off the response asynchronously: wait for it before using its link.
      const waitLink = async (before: number) => {
        for (let i = 0; i < 100 && deepLinks.length <= before; i++) await sleep(100);
        if (deepLinks.length <= before) throw new Error('no deep link from /api/telegram-manager/bind');
      };
      const primaries = async () => page.locator('[data-testid="tg-guide"] .tg-btn--primary').count();
      const invoked = async () => page.evaluate(() => (window as unknown as { __invoked: { cmd: string; args: unknown }[] }).__invoked);

      step(`run ${tag}: Settings before setup`);
      await page.goto(`${base}?view=settings-real&real=1&vault=&theme=${theme}&lang=tr`, { timeout: 180_000 });
      await atStep('create', 30_000);
      await shot('settings-1-create');

      step(`run ${tag}: the member's sheet`);
      await page.goto(`${base}?view=sheet-real-member&real=1&vault=&theme=${theme}&lang=tr`, { timeout: 180_000 });
      await atStep('create', 30_000);
      ok(`${tag}: no Settings detour in the member's sheet`, (await page.getByTestId('tg-open-settings').count()) === 0);
      ok(`${tag}: step 1 has one primary button`, (await primaries()) === 1);
      await shot('1-create');
      await page.getByTestId('tg-guide-next').click();
      await atStep('mode');
      ok(`${tag}: step 2 draws two frames`, (await page.locator('.tg-art-phone--small').count()) === 2);
      await shot('2-mode');
      await page.getByTestId('tg-guide-next').click();
      await atStep('paste');
      await shot('3-paste');
      const linksBefore = deepLinks.length;
      await page.locator('.masked-secret-input').fill(MANAGER);
      await atStep('start');
      await waitLink(linksBefore);
      await page.getByText('Bot Management Mode henüz kapalı').first().waitFor({ timeout: 5_000 });
      await sleep(2_500); // a few polls with no /start yet: never a confirm before it
      ok(`${tag}: no confirm before /start`, !(await invoked()).some((c) => c.cmd === 'confirm_telegram_binding'));
      await shot('4-start');

      // A stranger opened the link first.
      const first = deepLinks[deepLinks.length - 1];
      tg.push(MANAGER, textUpdate(STRANGER, `/start ${startPayload(first)}`, { from: { id: STRANGER, is_bot: false, username: 'yabanci' } }));
      await atStep('confirm');
      await page.getByTestId('tg-ask-again').waitFor({ timeout: 10_000 });
      ok(`${tag}: the confirm step names the stranger`, (await page.getByTestId('tg-confirm').innerText()).includes('@yabanci'));
      await shot('5a-confirm-stranger');
      await page.getByTestId('tg-not-me').click();
      await atStep('paste');
      await page.getByText('O eşleştirme bırakıldı').first().waitFor({ timeout: 5_000 });
      await shot('5b-not-me');
      const strangerPairing = ((await invoked()).find((c) => c.cmd === 'confirm_telegram_binding')?.args as { pairingId: string }).pairingId;
      const linksBeforeSecond = deepLinks.length;
      await page.locator('.masked-secret-input').fill(MANAGER);
      await atStep('start');
      await waitLink(linksBeforeSecond);
      const second = deepLinks[deepLinks.length - 1];
      ok(`${tag}: a new link after "Bu ben değilim"`, second !== first);
      const gone = await fetch(`${api}/api/telegram-pairing/${strangerPairing}`, { headers: rustHeaders });
      ok(`${tag}: the stranger's pairing is void on the server`, gone.status !== 200, String(gone.status));

      // The owner presses Start: the confirm names him, the stand-in presses Bağla.
      tg.push(MANAGER, textUpdate(OWNER, `/start ${startPayload(second)}`));
      await atStep('modeWait', 20_000);
      const confirms = (await invoked()).filter((c) => c.cmd === 'confirm_telegram_binding');
      ok(`${tag}: one confirm per pairing, pairingId only`, confirms.length === 2 && confirms.every((c) => Object.keys(c.args as object).join() === 'pairingId'), JSON.stringify(confirms));
      ok(`${tag}: never re-asked for the stranger's pairing`, confirms.filter((c) => (c.args as { pairingId: string }).pairingId === strangerPairing).length === 1);
      ok(`${tag}: the Rust preview named the owner last`, previews[previews.length - 1]?.preview.userLabel === '@owner');
      await shot('6-mode-wait');

      // He turns the mode on in BotFather's app: the screen moves on by itself.
      tg.canManage.set(MANAGER, true);
      await atStep('newbot', 20_000);
      ok(`${tag}: step 5 has one primary button`, (await primaries()) === 1);
      // The primary keeps its fill under the pointer (it went grey under white text before).
      const createBtn = page.getByTestId('tg-create');
      await page.mouse.move(0, 0);
      const restBg = await createBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
      await createBtn.hover();
      const hoverBg = await createBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
      ok(`${tag}: the primary keeps its fill on hover`, restBg === hoverBg, `${restBg} -> ${hoverBg}`);
      await shot('7-newbot');
      tg.failNextSend.add(newToken);
      await page.getByTestId('tg-create').click();
      await atStep('creating');
      await shot('8-creating');
      tg.push(MANAGER, { managed_bot: { bot: { id: botId, is_bot: true, username: `pusula_k${run}q_bot` }, user: { id: OWNER } } });
      await atStep('newbotStart', 20_000);
      ok(`${tag}: the row says awaiting Start`, (await memberRow())?.awaitingStart === true);
      ok(`${tag}: never "Bot sana ilk mesajını attı" before Start`, !(await page.locator('body').innerText()).includes('ilk mesajını attı'));
      await shot('9-newbot-start');
      tg.push(newToken, textUpdate(OWNER, '/start dc'));
      await atStep('done', 20_000);
      ok(`${tag}: the intro landed`, tg.delivered.some((t) => t === 'Ben Pusula (orbit projesi). Buradan yazabilirsin.'), JSON.stringify(tg.delivered.slice(-3)));
      await shot('10-done');

      step(`run ${tag}: Settings after setup`);
      await page.goto(`${base}?view=settings-real&real=1&vault=&theme=${theme}&lang=tr`, { timeout: 180_000 });
      await page.getByText('Hazır').first().waitFor({ timeout: 15_000 });
      await shot('settings-2-ready');

      for (const e of errors) findings.push(`${tag} console/request: ${e}`);
      await ctx.close();
      // Reset for the next run: the member's bot and the manager, as the page would remove them.
      await fetch(`${api}/api/telegram/pusula`, { method: 'DELETE', headers: rustHeaders });
      await fetch(`${api}/api/telegram-manager`, { method: 'DELETE', headers: { ...rustHeaders, 'X-Dreamcontext-Owner-Key': KEY } });
      await sleep(300);
    }
  }
} catch (e) {
  findings.push(`flow stopped: ${String(e).slice(0, 400)}`);
} finally {
  await browser.close();
  await vite.close();
  stopTelegramHub();
}

writeFileSync(join(OUT, 'report.json'), `${JSON.stringify({ findings, checks, shots: shots.map((s) => basename(s)), previews }, null, 1)}\n`);
for (const c of checks) process.stdout.write(`${c.pass ? 'PASS' : 'FAIL'}: ${c.name}\n`);
for (const f of findings) process.stdout.write(`FINDING: ${f}\n`);
process.stdout.write(`${shots.length} screenshots in ${OUT}\n${findings.length === 0 ? 'CLEAN' : `${findings.length} finding(s)`}\n`);
process.exit(findings.length === 0 ? 0 : 1);
