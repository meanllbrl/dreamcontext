#!/usr/bin/env node
/**
 * The Super screen's "Waiting for you" band, compact (owner 2026-12-18, option A; task
 * ai-team-onaylari-super-ekraninda-istenir-kart-ve-waiting-on-you-satiri, plan onay-paneli).
 *
 *   npm run build && node scripts/verify/onay-paneli.mjs          (OUT=<dir> for the shots)
 *   COPIES_FROM=<a brain's automations folder>                     (its super-is-* copies; default: three synthetic ones)
 *
 * The real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1), the real dashboard,
 * the real CLI; `claude` is the scripted stand-in (lib/super-scratch.mjs, no tokens). Waiting: two
 * members a teammate edited, two routines a teammate edited, and three super-is-* copies of one
 * job with no own name (the shape this owner's brain has) = five rows.
 *
 *   P1  ONE line over the chat: "5 waiting for your approval", the kinds, every copy key on it.
 *   P2  Review opens the dialog: 5 items grouped, the copies ONE item; the copies' Review reads each
 *       copy fresh, draws the one text once in the plain view (Job; raw lines folded), Approve on.
 *   P3  Esc or a click outside closes it and decides nothing. 390: a sheet from the bottom, the
 *       list, then the item alone, back to the list.
 *   P4  the Super's first schedule turn carries the once-told tidy note; the stand-in names the
 *       copies (`super schedule change <id> --name`) and the item shows the short name, still one.
 *   P5  four decided in the dialog, each moving on to the next -> 1 left; one Approve on the copies
 *       approves all three and closes the dialog; the band goes.
 *   No console errors, no failed requests.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyTheme, cleanEnv, freePort, readNd, reporter, stage, stageComposer, startServer, superStandin, toMainStage, until, watchPage,
} from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-onay-paneli-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'acme-app');
const CLI = process.env.CLI || join(REPO, 'dist', 'index.js');
const OUT = process.env.OUT || join(REPO, 'tmp', 'verify', 'onay-paneli');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SHORT = 'Gece kontrolü';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `
    if (text.startsWith('[super handover]')) { report({ kind: 'handover' }); return 'arranged'; }
    const m = /no short name[^:]*:\\s*([^.]+)\\./.exec(text);
    if (m) {
      const ids = m[1].split(',').map((s) => s.trim()).filter(Boolean);
      const steps = ids.map((id) => cli('super', 'schedule', 'change', id, '--name', ${JSON.stringify(SHORT)}));
      report({ kind: 'tidied', ids, steps: steps.map((s) => ({ args: s.args, status: s.status, out: s.out.slice(0, 300) })), text: text.slice(0, 3000) });
      return 'named';
    }
    if (text.startsWith('[super')) { report({ kind: 'events', text: text.slice(0, 4000) }); return 'noted'; }
    if (text.includes('GO-SCHEDULE')) {
      const r = cli('super', 'schedule', 'add', '--job', 'Saati söyle.', '--name', 'Kısa kontrol', '--in', '1', '--reply', 'mac');
      report({ kind: 'scheduled', status: r.status, out: r.out.slice(0, 600) });
      return 'scheduled';
    }
    return 'ok';`,
});

const reports = () => readNd(REPORTS);
const env = (extra = {}) => cleanEnv(HOME, extra);
const dc = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(extra), encoding: 'utf-8' });
const { ok, result, summary } = reporter();

/** Three super-is-* copies of one job: this owner's brain's (owner line dropped: on his Mac they are his), or synthetic ones of the same shape. */
function copies() {
  const from = process.env.COPIES_FROM;
  if (from) {
    return readdirSync(from).filter((f) => /^super-is-.*\.md$/.test(f))
      .map((f) => [f, readFileSync(join(from, f), 'utf-8').replace(/^owner: .*\n/m, '')]);
  }
  const job = 'Gece kontrolü: kapanan işleri yeniden aç, biten işleri kapat, sabah her şey bitmiş olsun';
  return ['02:45', '04:30', '06:15'].map((at, i) => [`super-is-${at.replace(':', '')}-${'abc'[i]}1b2c3.md`, [
    '---', `title: '${job.slice(0, 59)}…'`, 'mode: sched', 'enabled: true', 'schedule:', '  days: daily', `  at: '${at}'`,
    'timeout_minutes: 15', 'shared: false', 'notify: true', "review: 'off'", 'target: super', 'reply: mac', '---', '## Prompt', '', job, '',
  ].join('\n')]);
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, '_dream_context', 'automations'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env: env(), encoding: 'utf-8' })],
    ['scout', dc(['agents', 'create', 'scout', '--title', 'Scout', '--prompt', 'Reads the product funnel and names what moved.'])],
    ['gantt', dc(['agents', 'create', 'gantt', '--title', 'Gantt', '--prompt', 'Keeps the project plan right.'])],
    ['routine 1', dc(['automations', 'create', 'sabah-ozeti', '--title', 'Sabah özeti', '--agent', 'gantt', '--job', 'Write the plan for today to your thread.', '--days', 'daily', '--at', '09:00'], { CLAUDECODE: '1' })],
    ['routine 2', dc(['automations', 'create', 'haftalik-rapor', '--title', 'Haftalık rapor', '--agent', 'scout', '--job', 'Write what moved this week to your thread.', '--days', 'mon', '--at', '10:00'], { CLAUDECODE: '1' })],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  // Teammate edits: each waits for the owner again.
  appendFileSync(join(PROJ, '_dream_context', 'agents', 'scout.md'), 'It also checks the pricing page.\n');
  appendFileSync(join(PROJ, '_dream_context', 'agents', 'gantt.md'), 'It also keeps the sprint dates.\n');
  for (const [slug, from, to] of [['sabah-ozeti', 'for today to your thread.', 'for today to your thread, with the risks.'], ['haftalik-rapor', 'this week to your thread.', 'this week to your thread, in three lines.']]) {
    const p = join(PROJ, '_dream_context', 'automations', `${slug}.md`);
    const txt = readFileSync(p, 'utf-8');
    if (!txt.includes(from)) throw new Error(`${slug}: the job text moved`);
    writeFileSync(p, txt.replace(from, to));
  }
  const cs = copies();
  if (cs.length !== 3) throw new Error(`expected three super-is copies, got ${cs.length}`);
  for (const [f, body] of cs) writeFileSync(join(PROJ, '_dream_context', 'automations', f), body);
  return cs.map(([f]) => f.replace(/\.md$/, ''));
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=acme-app`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => reports().some((r) => r.kind === 'spawn' && r.role === 'child'), 20000);
  await toMainStage(page);
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => reports().some((r) => r.kind === 'handover'), 90000);
}

async function say(page, text) {
  const input = await stageComposer(page, 'main');
  await input.click();
  await input.fill(text);
  await page.keyboard.press('Enter');
}

const shot = (page, name) => page.screenshot({ path: join(OUT, `after-${name}.png`) });
let BASE = '';
const api = async (path) => (await fetch(`${BASE}/api${path}`, { headers: { 'X-Dreamcontext-Vault': 'acme-app' } })).json();
const routine = async (slug) => (await api('/automations')).automations?.find((a) => a.slug === slug) ?? null;

async function main() {
  const copySlugs = setup();
  const port = await freePort();
  const server = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
  BASE = `http://127.0.0.1:${port}`;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const watch = watchPage(page, 'main');
    ok('handed over to the Super Agent', await handOver(page, BASE));
    await until(page, async () => (await stage(page, 'main').count()) > 0, 15000);

    const band = page.locator('[data-testid="super-approvals"]');
    const count = band.locator('[data-testid="super-approvals-count"]');
    const dialog = page.locator('[data-testid="super-waiting-dialog"]');
    const items = dialog.locator('.super-wd-item');
    const item = (key) => dialog.locator(`.super-wd-item[data-super-approval~="${key}"]`);
    const detail = dialog.locator('[data-testid="super-waiting-detail"]');
    const approve = detail.locator('[data-testid="super-approval-approve"]');
    const copyKey = `routine:${copySlugs[0]}`;
    const openDialog = async () => {
      if (!(await dialog.count())) await band.locator('[data-testid="super-approvals-open"]').click();
      return until(page, async () => (await dialog.count()) === 1, 5000);
    };
    const closeDialog = async () => {
      await page.keyboard.press('Escape');
      return until(page, async () => (await dialog.count()) === 0, 3000);
    };
    const pickItem = async (key) => {
      await item(key).click();
      return until(page, async () => (await item(key).getAttribute('aria-selected')) === 'true' && approve.isEnabled().catch(() => false), 15000);
    };

    // P1: ONE line over the chat
    ok('P1 the bar says 5 waiting', await until(page, async () => /^5 waiting/.test(await count.innerText().catch(() => '')), 30000), await count.innerText().catch(() => 'no bar'));
    {
      const b = await band.boundingBox();
      ok('P1 the bar is one line high', !!b && b.height <= 50, JSON.stringify(b));
    }
    ok('P1 the bar names what kinds wait', /2 AI Team members · 3 routines/.test(await band.innerText()), await band.innerText());
    {
      const keys = (await band.getAttribute('data-super-approval')) ?? '';
      ok('P1 the bar answers to every copy\'s key', copySlugs.every((s) => keys.split(' ').includes(`routine:${s}`)), keys);
    }
    ok('P1 no warning fill, no check icon', (await band.locator('.acc-warn, svg.check').count()) === 0);
    for (const theme of ['dark', 'light']) { await applyTheme(page, theme); await page.waitForTimeout(300); await shot(page, `1280-${theme}-bar`); }

    // P2: the dialog
    await applyTheme(page, 'dark');
    ok('P2 Review opens the dialog', await openDialog());
    ok('P2 5 items in it', (await items.count()) === 5, String(await items.count()));
    ok('P2 the list is grouped AI Team, Routines', /AI Team[\s\S]*Routines/i.test(await dialog.locator('.super-wd-list').innerText()));
    const copyText = await item(copyKey).innerText().catch(() => '');
    ok('P2 the three copies are ONE item saying 3 copies and every time', /3 copies, .*02:45.*04:30.*06:15/.test(copyText), copyText);
    ok('P2 a wide window chooses the first item at once', (await dialog.locator('.super-wd-item[aria-selected="true"]').count()) === 1);
    ok('P2 Approve comes on once every copy is read fresh', await pickItem(copyKey));
    ok('P2 one text drawn for three identical copies', (await detail.locator('[data-testid="super-approval-version"]').count()) === 1, String(await detail.locator('[data-testid="super-approval-version"]').count()));
    ok('P2 the only filled button is Approve', (await dialog.locator('.agent-btn--primary').count()) === 1);
    {
      const sum = detail.locator('[data-testid="super-review-summary"]');
      ok('P2 the plain view shows the Job', (await sum.count()) === 1 && /Job/.test(await sum.innerText()), await sum.innerText().catch(() => ''));
      ok('P2 no raw field line is visible before Details opens', !(await detail.locator('details.super-wait-details pre').isVisible()) && !/outputInstructions|model:/.test(await sum.innerText()));
      const a = await approve.boundingBox();
      ok('P2 Approve is in view', !!a && a.y + a.height <= 820, JSON.stringify(a));
    }
    await page.waitForTimeout(300);
    for (const theme of ['dark', 'light']) { await applyTheme(page, theme); await page.waitForTimeout(300); await shot(page, `1280-${theme}-dialog`); }
    await applyTheme(page, 'dark');

    // P3: closing never decides
    ok('P3 Esc closes the dialog', await closeDialog());
    ok('P3 still 5 waiting after Esc', /^5 waiting/.test(await count.innerText()));
    await openDialog();
    await page.mouse.click(8, 8);
    ok('P3 a click outside closes it', await until(page, async () => (await dialog.count()) === 0, 3000));

    // The phone: a sheet from the bottom, the list, then the item.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(800);
    await shot(page, '390-dark-bar');
    ok('390 the bar stays one line', ((await band.boundingBox())?.height ?? 99) <= 50, JSON.stringify(await band.boundingBox()));
    await openDialog();
    await page.waitForTimeout(400);
    ok('390 the sheet starts on the list', (await dialog.getAttribute('data-step')) === 'list' && (await dialog.locator('.super-wd-list').isVisible()) && !(await detail.isVisible()));
    {
      const d = await dialog.boundingBox();
      ok('390 the sheet sits on the bottom edge, full width', !!d && Math.abs(d.y + d.height - 844) <= 2 && d.width >= 388, JSON.stringify(d));
    }
    await shot(page, '390-dark-list');
    ok('390 choosing an item shows it alone', await pickItem(copyKey) && (await dialog.getAttribute('data-step')) === 'detail' && !(await dialog.locator('.super-wd-list').isVisible()));
    await page.waitForTimeout(300);
    await shot(page, '390-dark-detail');
    ok('390 no sideways overflow', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
    await dialog.locator('[data-testid="super-waiting-back"]').click();
    ok('390 back returns to the list', await until(page, async () => (await dialog.getAttribute('data-step')) === 'list', 3000));
    await closeDialog();
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForTimeout(600);

    // P4
    await say(page, 'GO-SCHEDULE');
    ok('P4 the Super set a one-off schedule', await until(page, async () => reports().some((r) => r.kind === 'scheduled'), 30000));
    const sched = reports().find((r) => r.kind === 'scheduled');
    ok('P4 schedule add went through', sched?.status === 0, JSON.stringify(sched));
    // On a Mac the automations clock fires the job (launchd runs `automations tick`); here the check runs it.
    let lastTick = 0;
    ok('P4 its first schedule turn carried the tidy note and it named the copies', await until(page, async () => {
      if (Date.now() - lastTick > 15000) { lastTick = Date.now(); dc(['automations', 'tick']); }
      return reports().some((r) => r.kind === 'tidied');
    }, 200000),
      JSON.stringify(reports().filter((r) => r.kind === 'events').map((r) => r.text.slice(0, 400))));
    const tidied = reports().find((r) => r.kind === 'tidied');
    ok('P4 the note named exactly the three copies', JSON.stringify([...(tidied?.ids ?? [])].sort()) === JSON.stringify([...copySlugs].sort()), JSON.stringify(tidied?.ids));
    ok('P4 each rename went through on a waiting routine', tidied?.steps?.every((s) => s.status === 0), JSON.stringify(tidied?.steps));
    await openDialog();
    ok('P4 the item shows the short name, still one item', await until(page, async () => (await item(copyKey).locator('.super-wd-item-name').innerText().catch(() => '')) === SHORT && (await items.count()) === 5, 20000),
      await item(copyKey).innerText().catch(() => ''));
    ok('P4 still waiting (a name never approves)', (await Promise.all(copySlugs.map(routine))).every((r) => r?.approved === false));
    await page.waitForTimeout(400);
    await shot(page, '1280-dark-named');

    // P5
    const decide = async (key, how) => {
      if (!(await pickItem(key))) return false;
      await detail.locator(`[data-testid="super-approval-${how}"]`).click();
      return until(page, async () => (await item(key).count()) === 0, 15000);
    };
    // Scout keeps working on its approved version while the edit waits: no Decline there (owner 2026-11-08).
    ok('P5 a member that keeps working has no Decline', await pickItem('agent:scout') && (await detail.locator('[data-testid="super-approval-decline"]').count()) === 0);
    ok('P5 Approve scout', await decide('agent:scout', 'approve'));
    {
      const chosen = await dialog.locator('.super-wd-item[aria-selected="true"]').getAttribute('data-super-approval').catch(() => null);
      ok('P5 after a decision the next item opens', !!chosen && !chosen.includes('agent:scout'), String(chosen));
    }
    ok('P5 Approve gantt', await decide('agent:gantt', 'approve'));
    ok('P5 Approve sabah-ozeti', await decide('routine:sabah-ozeti', 'approve'));
    ok('P5 Approve haftalik-rapor', await decide('routine:haftalik-rapor', 'approve'));
    ok('P5 1 item left', await until(page, async () => /^1 waiting/.test(await count.innerText().catch(() => '')) && (await items.count()) === 1, 15000), await count.innerText().catch(() => ''));
    await closeDialog();
    await page.waitForTimeout(4500); // the last toast fades
    await shot(page, '1280-dark-1');
    await applyTheme(page, 'light');
    await shot(page, '1280-light-1');
    await applyTheme(page, 'dark');
    await openDialog();
    ok('P5 one Approve approves all three copies', await decide(copyKey, 'approve'));
    ok('P5 the last decision closes the dialog', await until(page, async () => (await dialog.count()) === 0, 15000));
    ok('P5 every copy approved on this Mac', await until(page, async () => (await Promise.all(copySlugs.map(routine))).every((r) => r?.approved === true), 15000),
      JSON.stringify(await Promise.all(copySlugs.map(async (s) => [s, (await routine(s))?.approved]))));
    ok('P5 the band goes once nothing waits', await until(page, async () => (await band.count()) === 0, 15000));

    ok('no console errors or failed requests', watch.errors.length === 0 && watch.failed.length === 0, [...watch.errors, ...watch.failed].join('\n'));
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    if (!process.env.KEEP) rmSync(SCRATCH, { recursive: true, force: true });
  }
}

main().then(() => {
  console.log(`\n${summary()}`);
  console.log(`shots: ${OUT}`);
  process.exit(result.fails.length === 0 ? 0 : 1);
}).catch((e) => { console.error(e); process.exit(2); });
