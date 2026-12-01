#!/usr/bin/env node
/**
 * The incident line beside his words (plan puan-olay-satiri, owner 29 Nov: "olayın detaylarını
 * vermen lazım yorumunda").
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/scorecard-incident.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1), main Super handed over, a
 * member Conor rated 1 star in general for the dreamcontext.ai site: his words, the lesson drafted
 * from them, and the incident line Conor wrote when it recorded the rating (the job, what happened,
 * what it did not do). Seeded through `agents rate` from a member chat session, so the CLI's gates
 * (his words resolved to his turn, --incident and --job required) run for real. Asserts:
 *   (1) the member's Learned tab: the lesson, "You said" with his words verbatim, and the line
 *       "What happened, written by Conor:" naming the job; his words never carry the incident text;
 *   (2) the full Scorecard's General row: his note, "From your words", and the same incident line;
 *   (3) without --incident the rating is refused (rate_needs_incident), nothing stored.
 * Console errors and failed requests are a FAIL. Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-scorecard-incident-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-site';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'scorecard-incident'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'conor';
const SAID = 'Kendine 1 yıldız verir misin bu süreç için? bu fikir güçlü de senden neden bu tip öneriler gelmedi? kendini eleştir';
const NOTE = 'bu fikir güçlü de senden neden bu tip öneriler gelmedi? kendini eleştir';
const JOB = 'dreamcontext.ai sitesi';
const INCIDENT = 'Sahip sitenin ana mesajı için güçlü bir fikir getirdi; Conor metni brief\'e göre yazdı ama bu tür bir öneriyi kendisi getirmedi.';
const LESSON = 'Kendini eleştir: bu tür fikirleri neden sen de önermedin?';
const SESSION = 'verify-conor-chat-0001';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return 'Merhaba, site metnini yazıyorum.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) return JSON.stringify({ lesson: ${JSON.stringify(LESSON)} });
    return 'ok';
  `,
});

const env = () => cleanEnv(HOME);
const PATHS = () => `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}`;
const dc = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: PATHS(), ...extra }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['conor', dc(['agents', 'create', SLUG, '--title', 'Conor', '--prompt', 'Writes how the product is described: the site, posts and promo videos.'])],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

/** His words in the owner-words ledger (the line the server writes for each of his turns), said to
 *  Conor in its own chat: the session the rating runs in. */
function sayToConor() {
  const at = new Date(Date.now() - 60_000).toISOString();
  const dir = join(HOME, '.dreamcontext', 'owner-words');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const line = { at, turn: `t${Date.now().toString(36)}verify0001`, vault: realpathSync(PROJ), surface: 'member', via: 'composer', keys: [SESSION], session: SESSION, own: SAID };
  writeFileSync(join(dir, `${at.slice(0, 7)}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  return { status: 0, stdout: '', stderr: '' };
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000);
}

const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

async function shots(page, name, widths) {
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const theme of ['light', 'dark']) {
      await applyTheme(page, theme);
      await calm(page, 700);
      await shot(page, `${name}-${w}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'light');
}

function rateAsConor(withIncident) {
  const chatEnv = { CLAUDE_CODE_SESSION_ID: SESSION, DREAMCONTEXT_AGENT_CHAT: SLUG };
  const args = ['agents', 'rate', SLUG, '--general', '--stars', '1', '--quote', SAID, '--note', NOTE, '--json'];
  return dc(withIncident ? [...args, '--incident', INCIDENT, '--job', JOB] : args, chatEnv);
}

async function main() {
  setup();
  const said = sayToConor();
  ok('setup: his words to Conor are in the owner-words ledger', said.status === 0, (said.stderr || said.stdout).slice(0, 300));
  // (3) His note with no incident: refused, nothing stored.
  const bare = rateAsConor(false);
  ok('(3) a note with no incident is refused (rate_needs_incident)', bare.status !== 0 && /rate_needs_incident/.test(bare.stderr + bare.stdout), (bare.stderr + bare.stdout).slice(0, 300));
  const rated = rateAsConor(true);
  ok('setup: Conor records the rating with its incident line', rated.status === 0, (rated.stderr + rated.stdout).slice(0, 400));
  let runKey = '';
  try { runKey = JSON.parse(rated.stdout).runKey; } catch { /* reported above */ }
  // The lesson draft runs detached: wait for it through the card.
  const port = await freePort();
  const server = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
  const base = `http://127.0.0.1:${port}`;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    const card = async () => (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json;
    const lessonIn = await until(page, async () => ((await card())?.card?.lessons ?? []).some((l) => l.status === 'active'), 60000);
    const c = await card();
    const r = c?.card?.ratings?.[runKey];
    ok('setup: the lesson is written', lessonIn, JSON.stringify(c?.card?.lessons ?? []).slice(0, 300));
    ok('the rating keeps his words verbatim and the incident apart', r?.note === NOTE && r?.quote === SAID && r?.incident?.text === INCIDENT && r?.incident?.byName === 'Conor' && JSON.stringify(r?.incident?.jobs) === JSON.stringify([JOB]) && !r.note.includes(INCIDENT), JSON.stringify(r).slice(0, 500));
    ok('the lesson carries the incident of its words', (c?.card?.lessons ?? []).some((l) => l.incident?.text === INCIDENT), JSON.stringify(c?.card?.lessons).slice(0, 400));

    ok('setup: main Super handed over', await handOver(page, base));
    await openMember(page, SLUG);
    const st = stage(page, `m:${SLUG}`);
    const panel = st.locator('[data-testid="super-page-panel"]');
    await until(page, async () => (await panel.locator('[data-testid="member-panel-head"]').count()) === 1, 30000);
    for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }

    // (1) The Learned tab.
    await panel.getByTestId('member-tab-learned').click();
    const row = panel.locator('[data-testid="ml-row"][data-kind="lesson"]').first();
    const shown = await until(page, async () => (await row.count()) === 1, 15000);
    const text = shown ? await row.innerText() : '';
    const words = shown ? await row.getByTestId('ml-lesson-words').innerText().catch(() => '') : '';
    const inc = shown ? await row.getByTestId('sc-incident').innerText().catch(() => '') : '';
    ok('(1) Learned: the lesson row shows', shown, (await panel.innerText().catch(() => '')).slice(0, 300));
    ok('(1) …his words verbatim under "You said"', words.includes(NOTE) && !words.includes(INCIDENT), words);
    ok('(1) …the incident line labelled as Conor\'s, naming the job', /What happened, written by Conor:/.test(inc) && inc.includes(JOB) && inc.includes(INCIDENT), inc);
    ok('(1) …the lesson text itself', text.includes(LESSON), text.slice(0, 300));
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await shots(page, '01-learned-tab', [1440, 1280]);
    await row.screenshot({ path: join(OUT, '01-learned-row-1440-light.png') }).catch(() => {});

    // (2) The full Scorecard: the General row.
    await panel.getByTestId('member-tab-overview').click().catch(() => {});
    const all = panel.getByTestId('sc-all-work');
    if (await until(page, async () => (await all.count()) > 0, 10000)) await all.click();
    const full = page.locator('[data-testid="sc-full"]:visible');
    await until(page, async () => (await full.count()) > 0, 15000);
    const gen = full.locator('[data-testid="sc-incident"]').first();
    const genText = await until(page, async () => (await gen.count()) > 0, 10000) ? await gen.innerText() : '';
    ok('(2) Scorecard: the General row shows the incident line', /What happened, written by Conor:/.test(genText) && genText.includes(JOB), genText || (await full.innerText().catch(() => '')).slice(0, 400));
    ok('(2) …beside "From your words"', (await full.getByTestId('sc-quote').count()) >= 1);
    await gen.scrollIntoViewIfNeeded().catch(() => {});
    await shots(page, '02-scorecard-general', [1440]);

    // Phone width: the same lines, nothing cut.
    await page.setViewportSize({ width: 390, height: 844 });
    await calm(page, 900);
    await shot(page, '03-scorecard-390-light');
    ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
    ok('no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  } finally {
    await browser.close().catch(() => {});
    server.kill();
  }
}

main().catch((e) => {
  ok('ran to the end', false, e?.stack ?? e);
  try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
}).finally(() => {
  try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
});
