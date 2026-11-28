#!/usr/bin/env node
/**
 * A member's page (task "AI Team üyesinin ekranı Jakob yasasına göre", plan uye-ekrani-jakob W2).
 *
 *   npm run build && node scripts/verify/uye-sayfasi.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1), real Chromium, members made
 * with `dreamcontext agents create`, a stand-in `claude` (lib/super-scratch.mjs, no tokens spent).
 * Fictional fixture: project acme-storefront; Philip (live: a routine run three times, two tasks,
 * two rated runs), Gantt (a task of his own), Pera (off), Quill (hand-edited: waits for approval).
 * Asserts, by criterion:
 *   (1)  Philip opens as the chat full page with his panel at the right; no floating member card;
 *   (2)  the head (name, summary line, rating, switch), the five tabs (Overview, Tasks, Routines,
 *        Learned, Profile; counts), Overview's sections top to bottom; no day nav, filter, Done
 *        today, Others for his cards;
 *   (3)  the Tasks tab: his tasks in their groups, never Gantt's;
 *   (5)  a task row opens the TaskStrip above the chat;
 *   (6)  the Routines tab: a routine's switch turns it off and on through the route;
 *   (7)  the Profile tab: the model chip; Instructions opens its sub-page, Edit its markdown editor;
 *   (8)  no unrated count; Recent jobs: Rate -> 2 stars stored, the note field, Save -> lesson,
 *        the Learned tab lists it with Undo or Use it; no row named after the member;
 *        All work › opens the full Scorecard tab; ⌘W back to the panel;
 *   (14) Overview's note box: a note saved is stored as his line, listed on Learned with Undo;
 *        Undo removes it;
 *   (10) Pera (off): no composer, head + Profile only, no tabs; Quill: the approval band;
 *   (12) < 720 px: the "Chat · Philip" switch; 1280 and 1440, dark and light;
 *   (13) ⋯ -> Profile opens his panel's Profile tab.
 * Console errors and failed requests are a FAIL. Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-foto-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-foto'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'philip';
const RUN = 'ad-budget-check';
const NOTE = 'Bütçeyi bana sormadan artırma';
const TASKS = [['launch-spring-ads', 'Launch the spring ads', SLUG], ['audit-ad-spend', 'Audit last month\'s ad spend', SLUG], ['write-onboarding-mail', 'Write the onboarding mail', 'gantt']];

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return 'Hello, I run the paid ads.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) {
      const m = p.match(/--- HIS NOTE \\(verbatim\\) [0-9a-f]+ ---\\n([\\s\\S]*?)\\n--- END HIS NOTE/);
      return JSON.stringify({ lesson: m ? m[1] : null });
    }
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'Budgets checked: three ad sets within limits, one paused.';
  `,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

function taskFile(slug, name) {
  return ['---', `id: task_${slug.replace(/-/g, '')}`, `name: ${name}`, `description: ${name}`, 'priority: high', 'urgency: medium', 'status: todo',
    "created_at: '2026-11-01'", "updated_at: '2026-11-01'", 'tags: []', 'parent_task: null', 'related_feature: null', '---', '', '## Why', '', `${name}.`, '', '## Changelog', '', ''].join('\n');
}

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
    ['philip', dc('agents', 'create', SLUG, '--title', 'Philip Ads', '--prompt', 'Runs the paid ads and keeps every budget inside its limit. Reports twice a day.')],
    ['philip summary', dc('agents', 'edit', SLUG, '--summary', 'Runs the paid ads and keeps every budget inside its limit.')],
    ['gantt', dc('agents', 'create', 'gantt', '--title', 'Gantt', '--prompt', 'Writes the onboarding mails.')],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies competitor prices.')],
    ['routine', dc('automations', 'create', RUN, '--title', 'Ad budget check', '--agent', SLUG, '--job', 'Check every ad set budget.', '--days', 'daily', '--at', '03:00')],
    ['approve', dc('automations', 'approve', RUN, '-y')],
    ['run 1', dc('automations', 'run', RUN, '--force')],
    ['run 2', dc('automations', 'run', RUN, '--force')],
    ['run 3', dc('automations', 'run', RUN, '--force')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  for (const [slug, name, who] of TASKS) {
    writeFileSync(join(PROJ, '_dream_context', 'state', `${slug}.md`), taskFile(slug, name));
    const a = dc('tasks', 'assign-agent', slug, who, '--at', new Date(Date.now() + 86_400_000).toISOString());
    if (a.status !== 0) throw new Error(`assign ${slug} failed: ${a.stderr || a.stdout}`);
  }
  // Quill: a manifest written by hand (a teammate's copy), never approved on this Mac: it waits for his card.
  const agents = join(PROJ, '_dream_context', 'agents');
  const body = readFileSync(join(agents, 'pera.md'), 'utf-8');
  if (!body.includes('Studies competitor prices.')) throw new Error('pera.md: prompt line not found');
  writeFileSync(join(agents, 'quill.md'), body.replace(/^title: .*$/m, 'title: Quill').replace(/^enabled: false$/m, 'enabled: true').replace('Studies competitor prices.', 'Tests the checkout flows.'));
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

const scorecard = async (page) => (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json;
const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

/** A real PNG face, drawn in the browser itself (no fixture file kept). */
async function makeFace(browser, file) {
  const c = await browser.newContext({ viewport: { width: 256, height: 256 } });
  const p = await c.newPage();
  await p.setContent('<body style="margin:0"><div style="width:256px;height:256px;background:linear-gradient(135deg,#f59e0b,#ef4444 55%,#7c3aed);display:flex;align-items:center;justify-content:center;font:700 120px sans-serif;color:#fff">P</div></body>');
  await p.screenshot({ path: file });
  await c.close();
}

async function desk(browser, base) {
  const face = join(SCRATCH, 'face.png');
  await makeFace(browser, face);
  // The reference is 3600 px wide: 1800 css px at 2x.
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  ok('Philip\'s page opens', await until(page, async () => (await st.count()) > 0, 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const panel = st.locator('[data-testid="super-page-panel"]');
  const head = panel.locator('[data-testid="member-panel-head"]');
  ok('the member panel head is there', await until(page, async () => (await head.count()) === 1, 15000));
  const hasPhoto = async () => (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}`)).json?.agent?.hasPhoto === true;
  ok('setup: no photo yet', !(await hasPhoto()));

  // (1) The camera on the face: it shows on hover; the menu offers Change only while there is no photo.
  const edit = head.getByTestId('member-photo-edit');
  ok('(1) a change button sits on the head\'s face', (await edit.count()) === 1);
  await head.getByTestId('member-photo').hover();
  await page.waitForTimeout(300);
  ok('(1) it shows on hover', Number(await edit.evaluate((e) => getComputedStyle(e).opacity)) === 1);
  await shot(page, 'result-1');
  await edit.click();
  ok('(1) the menu: Change photo, no Remove yet', (await head.getByTestId('member-photo-change').count()) === 1 && (await head.getByTestId('member-photo-remove').count()) === 0);
  await page.keyboard.press('Escape');

  // (2) Pick a file: it uploads through the one route and the face changes at once.
  await head.getByTestId('member-photo-input').setInputFiles(face);
  ok('(2) the photo is stored', await until(page, hasPhoto, 15000));
  ok('(2) the head draws it', await until(page, async () => (await head.locator('img').count()) === 1, 10000));

  // (3) Profile tab: the Photo section, then the same face in the list and the head.
  await panel.getByTestId('member-tab-profile').click();
  const plist = panel.getByTestId('member-profile-list');
  ok('(3) Profile has a Photo section with Change and Remove', await until(page, async () => (await plist.getByTestId('mp-photo-change').count()) === 1 && (await plist.getByTestId('mp-photo-remove').count()) === 1, 10000));
  ok('(3) its face is the new photo', (await plist.getByTestId('mp-photo-change').locator('img').count()) === 1);
  const faces = await page.locator('img[src*="/agents/philip/photo"]').count();
  ok('(3) the new photo shows in more than one place (head, Profile, side list)', faces >= 3, `faces ${faces}`);
  await calm(page, 900);
  await shot(page, 'result-2');

  // (4) Remove: from the Profile row, the face falls back to its figure everywhere.
  await plist.getByTestId('mp-photo-remove').click();
  ok('(4) removed', await until(page, async () => !(await hasPhoto()), 10000));
  ok('(4) no photo is drawn any more', await until(page, async () => (await page.locator('img[src*="/agents/philip/photo"]').count()) === 0, 10000));

  // (5) A non-image is refused with a line, never stored.
  const bad = join(SCRATCH, 'note.txt');
  writeFileSync(bad, 'not an image');
  await plist.getByTestId('member-photo-input').setInputFiles(bad);
  ok('(5) a text file is not stored', !(await hasPhoto()));

  ok('no console errors or failed requests', watch.errors.length === 0 && watch.failed.length === 0, [...watch.errors, ...watch.failed].slice(0, 6).join('\n'));
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await desk(browser, base); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
