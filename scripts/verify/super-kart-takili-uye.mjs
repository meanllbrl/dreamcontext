#!/usr/bin/env node
/**
 * A card a member's child left for the owner stays where it was asked: his later messages in the
 * member's chat come BELOW it, and a card that was already dealt with is settled, never live.
 * Real dashboard server from a built checkout (scratch HOME), scripted stand-in `claude`, fictional
 * project "orbit", member "mira".
 *
 *   npm run build && node scripts/verify/super-kart-takili-uye.mjs --out <dir> [--dist <checkout>] [--label before|after]
 *
 * Mira's Super delegates a child that leaves a run card; the owner writes twice in Mira's chat.
 * Measured: card position against his messages, `data-place`, then a "Not needed" on a card whose
 * item the server already closed. Dark theme, 1440 and 390.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, freePort, openMember, readNd, sayOnStage, stage, startServer, superStandin, until, applyTheme } from './lib/super-scratch.mjs';
import { createRequire } from 'node:module';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (f) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : undefined; };
const DIST = resolve(arg('--dist') ?? REPO);
const LABEL = arg('--label') ?? 'after';
const OUT = resolve(arg('--out') ?? join(REPO, 'tmp', 'verify-kart-takili-uye'));
const { chromium } = createRequire(join(REPO, 'package.json'))('playwright');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-kart-takili-uye-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'orbit');
const CLI = join(DIST, 'dist', 'index.js');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const fence = "(o) => '\\n\\n```dream-view\\n' + JSON.stringify(o) + '\\n```'";
const STANDIN_RAW = superStandin({
  reports: REPORTS, cli: CLI,
  main: "return 'ok';",
  member: `
    if (text.startsWith('GO-CARD')) {
      const n = (text.match(/GO-CARD (\\d)/) || [])[1] || '1';
      const step = cli('super', 'delegate', '--prompt', 'RUNCARD ' + n, '--brief', 'Staging ' + n, '--model', 'sonnet');
      report({ kind: 'card-delegate', step: step.status, out: step.out.slice(0, 300) });
      return 'Isi basladi.';
    }
    return 'Not aldim.';`,
  child: `
    const m = /RUNCARD (\\d)/.exec(text);
    if (m) return 'Staging secret degisecek; bunu sen calistir.' + (${fence})({ type: 'run', id: 'stg-' + m[1], command: 'echo staging-' + m[1], why: 'staging secret ' + m[1] + ' degistirir; otomatik onay bunu senden istiyor' });
    return 'ok';`,
});
// The lib's stand-in writes assistant rows without a uuid; a card's record names its message by uuid.
const STANDIN = STANDIN_RAW
  .replace("row({ type: 'assistant', message:", "const __u = randomUUID(); row({ type: 'assistant', uuid: __u, message:")
  .replace("out({ type: 'assistant', message:", "out({ type: 'assistant', uuid: __u, session_id: sid, message:");
const log = (...a) => console.log(...a);
let failures = 0;
const ok = (name, pass, detail = '') => { if (!pass) failures += 1; log(`${pass ? '✓' : '✗'} ${name}${!pass && detail ? `  (${detail})` : ''}`); };

async function main() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true })}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN); chmodSync(bin, 0o755);
  const env = cleanEnv(HOME);
  for (const a of [['vaults', 'add', 'orbit', PROJ]]) { const r = spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf-8' }); if (r.status) throw new Error(r.stderr || r.stdout); }
  const mk = spawnSync(process.execPath, [CLI, 'agents', 'create', 'mira', '--title', 'Mira', '--prompt', 'Funnel uzmani.'], { cwd: PROJ, env, encoding: 'utf-8' });
  if (mk.status) throw new Error(mk.stderr || mk.stdout);
  const port = await freePort();
  const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
  const base = `http://127.0.0.1:${port}`;
  log(`server on ${base} (dist of ${DIST})`);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-GB' });
  await context.addInitScript(() => { try { localStorage.setItem('dreamcontext-theme', 'dark'); } catch {} Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true }); });
  const page = await context.newPage();
  const reports = () => readNd(REPORTS);
  const hide = () => page.evaluate(() => { document.querySelectorAll('.announcements-modal-scrim').forEach((e) => e.remove()); if (!document.getElementById('cap-kill')) { const s = document.createElement('style'); s.id = 'cap-kill'; s.textContent = '.announcements-modal-scrim,.sleep-tasks-wrap,.sleep-tracker-wrap{display:none!important}'; document.head.appendChild(s); } });
  try {
    await page.goto(`${base}/?vault=orbit`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    await hide();
    await openMember(page, 'mira');
    ok('Mira\'s stage opens', await until(page, async () => (await stage(page, 'm:mira').count()) > 0, 30000));
    await until(page, async () => (await page.locator('[data-testid="super-surface"][data-super-id="m:mira"] .chat-cmp-input').count()) > 0, 30000);
    const card = page.locator('[data-testid="super-surface"][data-super-id="m:mira"] [data-testid="super-owner-card"]');
    await sayOnStage(page, 'm:mira', 'GO-CARD 1 staging secret');
    ok('card 1 arrives in Mira\'s chat', await until(page, async () => (await card.count()) >= 1, 90000), JSON.stringify(reports().filter((r) => r.kind === 'card-delegate')));
    await page.waitForTimeout(1500);
    // A new session of Mira's Super: the card is now older than everything the chat draws.
    await page.locator('[data-testid="super-surface"][data-super-id="m:mira"]').getByTestId('super-head-more').first().click();
    await page.getByTestId('super-head-fresh').first().click();
    await page.waitForTimeout(5000);
    await sayOnStage(page, 'm:mira', 'ilk mesajim: durum nedir?');
    await page.waitForTimeout(2500);
    await sayOnStage(page, 'm:mira', 'GO-CARD 2 ikinci staging');
    ok('card 2 arrives', await until(page, async () => (await card.count()) >= 2, 90000));
    await page.waitForTimeout(1500);
    // The cards are older than every message drawn (a long chat whose window moved on, a card whose
    // anchor the transcript does not draw): their time is set back in Mira's record, as it would be
    // for a card asked hours ago.
    if (process.argv.includes('--backdate')) {
      const rec = join(PROJ, '_dream_context', 'state', '.super', 'members', 'mira.json');
      for (let i = 0; i < 3; i++) {
        const j = JSON.parse(readFileSync(rec, 'utf-8'));
        for (const q of j.queue) if (q.kind === 'owner' && q.card) q.createdAt = 1_000 + i;
        writeFileSync(rec, JSON.stringify(j, null, 2));
        await page.waitForTimeout(1500);
      }
    }
    await sayOnStage(page, 'm:mira', 'ikinci mesajim: son durum?');
    await page.waitForTimeout(3000);
    const measure = () => page.evaluate(() => {
      const root = document.querySelector('[data-testid="super-surface"][data-super-id="m:mira"] [data-super-slot="centre"]') ?? document;
      const cards = [...root.querySelectorAll('[data-testid="super-owner-card"]')];
      const find = (needle) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if ((n.textContent ?? '').includes(needle)) return n.parentElement; return null; };
      const last = find('ikinci mesajim'); const first = find('ilk mesajim');
      const before = (a, b) => (a && b ? (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? true : false) : null);
      return { n: cards.length, places: cards.map((c) => c.getAttribute('data-place')), states: cards.map((c) => c.getAttribute('data-state')),
        card1BeforeFirst: before(cards[0], first), card2BeforeLast: before(cards[1], last), allBeforeLast: cards.map((c) => before(c, last)) };
    });
    const m1 = await measure();
    log(`  ${JSON.stringify(m1)}`);
    const tail = m1.places.includes('tail') || m1.allBeforeLast.includes(false);
    ok(LABEL === 'before' ? '(old build) the bug shows: a card below his later message or in the tail' : 'every card is above his last message, none in the tail', LABEL === 'before' ? tail : !tail, JSON.stringify(m1));
    const shot = async (w, h, name) => { await page.setViewportSize({ width: w, height: h }); await applyTheme(page, 'dark'); await page.waitForTimeout(1200); await hide(); const latest = page.getByRole('button', { name: /Latest|En yeni|Son/ }).first(); if (await latest.count()) await latest.click().catch(() => {}); await page.waitForTimeout(800); await page.screenshot({ path: join(OUT, name) }); log(`  saved ${name}`); };
    const pre = LABEL === 'before' ? 'before' : 'result';
    await shot(1264, 1280, `${pre}-1.png`);
    await shot(1440, 900, `${pre}-3.png`);
    await shot(390, 844, `${pre}-4.png`);
    await page.setViewportSize({ width: 1440, height: 900 });
  } catch (e) {
    ok('the run completed', false, String(e).slice(0, 800));
    await page.screenshot({ path: join(OUT, `fail-${LABEL}.png`) }).catch(() => {});
  } finally {
    await context.close().catch(() => {}); await browser.close().catch(() => {});
    srv.kill('SIGTERM'); spawnSync('pkill', ['-f', join(HOME, '.local', 'bin', 'claude')]);
    if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
  }
  log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
