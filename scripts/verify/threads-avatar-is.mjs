#!/usr/bin/env node
/**
 * Threads faces, readable run posts, the owner's name and where his words went (branch
 * super/threads-avatar-is), observed.
 *
 *   npm run build && node scripts/verify/threads-avatar-is.mjs [--out <dir>]   (default tmp/verify/threads-avatar-is)
 *
 * The real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1, the owner key on
 * stdin) and the real dashboard as the desktop app's window. Invented projects `orchard` (cwd) and
 * `lighthouse`; invented members `scout` (with a photo) and `scribe` (its figure only); orchard
 * carries `assets/logo.png`; the owner's git name is "Deniz Kaya".
 *
 *   A1 seed     channels, the faz1 posts (scripts/verify/threads-faz1-seed.ts), a member post by
 *               scribe, an UNTITLED multi-line run post whose body holds a dream-view run card, and a
 *               plain owner reply (no @) under that run post through POST /api/threads/say
 *   A2 feed     1440 dark + light: the Super wears orchard's logo, members wear Team faces, the run
 *               card reads as words (no raw JSON), the run post's first line shows once
 *   A3 thread   the run post's thread: his line is signed "Deniz Kaya", the "went" line under it
 *   A4 picker   @ in the thread Composer: one-line rows with faces (dark + light)
 *   A7 channel  his own message in #growth: @Scout picked from the box gets a queued job (202),
 *               the message is signed "Deniz Kaya" with its went line; an untagged one reaches no one
 *   A5 phone    390 x 844 desktop window, dark + light: feed, the channel box with @ open, thread
 *   A6 clean    no console errors, no failed requests
 *
 * Shots: result-1-feed-dark.png … result-15-phone-channel-box-dark.png. Exit 0 only when every step passed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTheme, cleanEnv, desktopShell, freePort, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-threads-avatar-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const LIGHTHOUSE = join(SCRATCH, 'lighthouse');
const CLI = join(REPO, 'dist', 'index.js');
const SEED = join(REPO, 'scripts', 'verify', 'threads-faz1-seed.ts');
const KEY = 'verifyOwnerKey_threadsAvatar_0123456789abcdefghij';
const OWNER = 'Deniz Kaya';
const RUN_FIRST = 'Nightly digest: 12 signups, 2 refunds';
const RUN_BODY = [
  RUN_FIRST,
  '- 12 new signups overnight',
  '- 2 refunds, both annual',
  '',
  '```dream-view',
  '{"type":"run","id":"fb-login","command":"firebase login","why":"it opens a browser and waits for you to sign in"}',
  '```',
].join('\n');
const SUPER_TITLE = 'Release 0.9 is out: offline sync and faster search';
const outArg = process.argv.indexOf('--out');
const OUT = resolve(outArg >= 0 && process.argv[outArg + 1] ? process.argv[outArg + 1] : join(REPO, 'tmp', 'verify', 'threads-avatar-is'));
const env = (extra = {}) => cleanEnv(HOME, extra);
const dc = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: env(), encoding: 'utf-8' });

const steps = [];
let current = null;
const check = (label, cond, detail) => {
  const pass = !!cond;
  if (current) current.checks.push({ label, pass });
  console.log(`  ${pass ? '✓' : '✗'} ${label}${!pass && detail !== undefined && detail !== '' ? `\n      ${String(detail).slice(0, 900)}` : ''}`);
  return pass;
};
async function step(name, fn) {
  current = { name, checks: [], error: null };
  steps.push(current);
  console.log(`\n── ${name}`);
  try { await fn(); } catch (e) { current.error = String(e?.stack ?? e).slice(0, 900); console.log(`  ✗ threw: ${current.error}`); }
  const pass = !current.error && current.checks.every((c) => c.pass);
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
  current = null;
}
const shots = [];
async function shot(page, file, label) {
  const path = join(OUT, file);
  await page.screenshot({ path });
  shots.push(path);
  console.log(`  shot ${path}  (${label})`);
}

const ownerFetch = (page, method, path, body) => page.evaluate(async ([m, p, b, k]) => {
  const r = await fetch(`/api${p}`, {
    method: m,
    headers: { 'X-Dreamcontext-Owner-Key': k, 'X-Dreamcontext-Vault': 'orchard', ...(b ? { 'Content-Type': 'application/json' } : {}) },
    body: b ? JSON.stringify(b) : undefined,
  });
  let json = null; try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
}, [method, path, body ?? null, KEY]);

const seed = (verb, ...args) => JSON.parse(execFileSync('npx', ['--yes', 'tsx', SEED, verb, ...args], { env: env(), cwd: REPO, encoding: 'utf-8' }).trim().split('\n').pop());

function emptySuper(session) {
  return { v: 1, session, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] };
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(ORCHARD, '_dream_context', 'state'), join(ORCHARD, '_dream_context', 'assets'), join(LIGHTHOUSE, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  for (const p of [ORCHARD, LIGHTHOUSE]) {
    spawnSync('git', ['-C', p, 'init', '-q'], { encoding: 'utf-8' });
    spawnSync('git', ['-C', p, 'config', 'user.name', OWNER], { encoding: 'utf-8' });
  }
  copyFileSync(join(REPO, 'dashboard', 'public', 'logo.png'), join(ORCHARD, '_dream_context', 'assets', 'logo.png'));
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI }));
  chmodSync(bin, 0o755);
  for (const [what, r] of [
    ['vaults add orchard', dc(ORCHARD, 'vaults', 'add', 'orchard', ORCHARD)],
    ['vaults add lighthouse', dc(LIGHTHOUSE, 'vaults', 'add', 'lighthouse', LIGHTHOUSE)],
    ['agents create scout', dc(ORCHARD, 'agents', 'create', 'scout', '--title', 'Scout', '--prompt', 'Reads the onboarding funnel and names where people drop off.')],
    ['agents edit scout --photo', dc(ORCHARD, 'agents', 'edit', 'scout', '--photo', join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png'))],
    ['agents create scribe', dc(ORCHARD, 'agents', 'create', 'scribe', '--title', 'Scribe', '--prompt', 'Writes the weekly notes from the brain.')],
  ]) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  writeFileSync(join(LIGHTHOUSE, '_dream_context', 'state', '.super-agent.json'), `${JSON.stringify(emptySuper('00000000-0000-4000-8000-000000000001'), null, 2)}\n`);
}

async function dismissPopups(page) {
  for (let i = 0; i < 3; i++) {
    const x = page.locator('.announcements-modal-close:visible');
    if (!(await x.count())) break;
    await x.first().click().catch(() => {});
    await page.waitForTimeout(300);
  }
}

async function openThreadsWindow(page) {
  const row = page.locator('[data-testid="drawer-threads"]:visible').first();
  if (!(await row.count())) {
    await page.locator('[data-testid="ns-drawer-toggle"]:visible').first().click().catch(() => {});
    await until(page, async () => (await row.count()) > 0, 8000);
  }
  await row.click();
  return until(page, async () => page.locator('[data-testid="threads-window"]:visible').count().then((n) => n > 0), 15000);
}

const postCard = (page, text) => page.locator('[data-testid="threads-feed"] [data-testid="threads-post"]').filter({ hasText: text }).first();

async function main() {
  let srv = null;
  let browser = null;
  const watches = [];
  let runRef = null;
  try {
    setupScratch();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: ORCHARD, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await context.addInitScript(desktopShell(KEY));
    const page = await context.newPage();
    watches.push(watchPage(page, 'desktop'));
    await page.goto(`${base}/?vault=orchard`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await dismissPopups(page);

    await step('A1 seed: channels, posts, an untitled run post with a run card, a plain owner reply', async () => {
      for (const [name, purpose] of [['engineering', 'Code, releases, bugs, infrastructure'], ['design', 'Screens, flows and the design system'], ['growth', 'Signups, pricing, funnels and campaigns']]) {
        const r = await ownerFetch(page, 'POST', '/threads/channels', { op: 'create', name, purpose });
        check(`channel "${name}" created`, r.status === 200, JSON.stringify(r));
      }
      const refs = seed('posts', ORCHARD, LIGHTHOUSE);
      check('faz1 posts seeded', refs && typeof refs.superPost === 'string', JSON.stringify(refs));
      const mk = dc(ORCHARD, 'automations', 'create', 'nightly-digest', '--title', 'Nightly digest', '--mode', 'call', '--new-member');
      check('automation nightly-digest created', mk.status === 0, mk.stderr || mk.stdout);
      const runAt = new Date(Date.now() - 10 * 60_000).toISOString();
      const ps = dc(ORCHARD, 'automations', 'post', '--run', runAt, '--channel', 'growth', '--', 'nightly-digest', RUN_BODY);
      check('untitled run post written through `automations post`', ps.status === 0, ps.stderr || ps.stdout);
      check('the run\'s session is bound on this machine', seed('bind', 'nightly-digest', runAt)?.bound === true);
      const feed = await ownerFetch(page, 'GET', '/threads');
      const run = (feed.json?.posts ?? []).find((p) => p.title === RUN_FIRST || (p.body ?? '').startsWith(RUN_FIRST));
      runRef = run?.ref ?? null;
      check('the run post is in the feed, its first line as its title', run?.title === RUN_FIRST && !(run?.body ?? '').includes(RUN_FIRST), JSON.stringify(run).slice(0, 600));
      check('the feed names the owner', feed.json?.ownerName === OWNER || (feed.json?.posts ?? []).some((p) => p.ownerName === OWNER), JSON.stringify(Object.keys(feed.json ?? {})));
      const authors = (feed.json?.posts ?? []).map((p) => p.author);
      check('the Super author carries orchard\'s logo stamp', authors.some((a) => a?.kind === 'super' && a?.project === 'orchard' && typeof a?.logo === 'number') || authors.some((a) => typeof a?.logo === 'number'), JSON.stringify(authors).slice(0, 600));
      check('scout carries its photo stamp', authors.some((a) => a?.photo?.slug === 'scout'), JSON.stringify(authors).slice(0, 600));
      if (runRef) {
        const say = await ownerFetch(page, 'POST', '/threads/say', { ref: runRef, text: 'Why were both refunds annual plans?' });
        check('a plain owner reply under the run post is accepted', say.status >= 200 && say.status < 300, JSON.stringify(say));
      }
    });

    await step('A2 the feed at 1440: faces, the run card as words, one first line', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);
      await dismissPopups(page);
      check('the Threads window opens', await openThreadsWindow(page));
      check('the run post shows', await until(page, async () => (await postCard(page, RUN_FIRST).count()) === 1, 15000));
      const runText = await postCard(page, RUN_FIRST).innerText();
      check('its first line shows once', runText.split(RUN_FIRST).length - 1 === 1, runText);
      check('no raw dream-view JSON in the feed', !/\{"type":"run"/.test(await page.locator('[data-testid="threads-feed"]').innerText()));
      check('the run card reads as words (its command)', /firebase login/.test(runText), runText);
      check('the Super post wears the project logo', (await postCard(page, SUPER_TITLE).locator('[data-testid="threads-face-logo"] img').count()) === 1);
      check('member posts wear Team faces', (await page.locator('[data-testid="threads-feed"] .th-av--face').count()) >= 2);
      await applyTheme(page, 'dark'); await page.waitForTimeout(500);
      await shot(page, 'result-1-feed-dark.png', 'feed, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(500);
      await shot(page, 'result-2-feed-light.png', 'feed, light');
    });

    await step('A3 the run post\'s thread: his name, where his words went', async () => {
      await postCard(page, RUN_FIRST).locator('[data-testid="threads-post-title"]').click();
      const panel = page.locator('[data-testid="threads-thread-panel"]');
      check('the thread opens with his reply', await until(page, async () => /both refunds annual/.test(await panel.innerText().catch(() => '')), 10000));
      check(`his line is signed "${OWNER}"`, (await panel.innerText()).includes(OWNER), await panel.innerText());
      check('the went line shows under his words', await until(page, async () => (await panel.locator('[data-testid="threads-owner-went"]').count()) >= 1, 10000));
      await applyTheme(page, 'dark'); await page.waitForTimeout(500);
      await shot(page, 'result-3-thread-dark.png', 'run thread, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(500);
      await shot(page, 'result-4-thread-light.png', 'run thread, light');
    });

    await step('A4 the @ picker: one line per target, with faces', async () => {
      await page.locator('[data-testid="threads-thread-close"]').click().catch(() => {});
      await postCard(page, SUPER_TITLE).locator('[data-testid="threads-post-title"]').click();
      const input = page.locator('[data-testid="threads-composer"] .chat-cmp-input').first();
      await input.click();
      await page.keyboard.type('@');
      const rows = page.locator('[data-testid="threads-mention-row"]');
      check('the picker lists targets', await until(page, async () => (await rows.count()) >= 2, 10000), await page.locator('.chat-cmp-mention').innerText().catch(() => '(no picker)'));
      check('every row carries a face', (await page.locator('[data-testid="threads-mention-face"]').count()) === (await rows.count()));
      await applyTheme(page, 'dark'); await page.waitForTimeout(400);
      await shot(page, 'result-5-picker-dark.png', '@ picker, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(400);
      await shot(page, 'result-6-picker-light.png', '@ picker, light');
      await page.keyboard.press('Escape');
      await input.fill('').catch(() => {});
    });

    await step('A7 his own message in #growth: @Scout gets a job, an untagged one reaches no one', async () => {
      await page.locator('[data-testid="threads-thread-close"]').click().catch(() => {});
      await page.locator('[data-testid="threads-channel-growth"]').first().click();
      const box = page.locator('[data-testid="threads-channel-composer"]');
      check('the channel shows its own message box', await until(page, async () => (await box.count()) === 1, 10000));
      const input = box.locator('.chat-cmp-input').first();
      await input.click();
      await page.keyboard.type('@Sco');
      const scoutRow = page.locator('[data-testid="threads-mention-row"]').filter({ hasText: 'Scout' }).first();
      check('its @ picker narrows to Scout', await until(page, async () => (await scoutRow.count()) === 1, 10000));
      await applyTheme(page, 'dark'); await page.waitForTimeout(400);
      await shot(page, 'result-11-channel-box-dark.png', 'channel box, @ open, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(400);
      await shot(page, 'result-12-channel-box-light.png', 'channel box, @ open, light');
      await scoutRow.click();
      await page.keyboard.type(' why were both refunds annual plans?');
      const sent = page.waitForResponse((r) => r.url().includes('/api/threads/say') && r.request().method() === 'POST', { timeout: 15000 });
      await page.keyboard.press('Enter');
      const res = await sent.catch(() => null);
      const body = res ? await res.json().catch(() => null) : null;
      check('Send answers 202 with Scout\'s hand-off queued', res?.status() === 202 && (body?.handoffs ?? []).some((h) => /scout/.test(h.target) && h.state === 'queued'), JSON.stringify({ status: res?.status(), body }));
      const mine = postCard(page, 'both refunds annual plans');
      check('his message lands in #growth', await until(page, async () => (await mine.count()) === 1, 10000));
      const mineText = await mine.innerText().catch(() => '');
      check(`it is signed "${OWNER}"`, mineText.includes(OWNER), mineText);
      check('its line says where it went', await until(page, async () => (await mine.locator('[data-testid="threads-owner-sent"]').count()) >= 1, 10000));
      await input.click();
      await page.keyboard.type('Weekly numbers look fine to me');
      const sent2 = page.waitForResponse((r) => r.url().includes('/api/threads/say') && r.request().method() === 'POST', { timeout: 15000 });
      await page.keyboard.press('Enter');
      const res2 = await sent2.catch(() => null);
      check('an untagged message is accepted', (res2?.status() ?? 0) >= 200 && (res2?.status() ?? 0) < 300, String(res2?.status()));
      const plain = postCard(page, 'Weekly numbers look fine');
      check('it shows "This reached no one"', await until(page, async () => /reached no one/.test(await plain.innerText().catch(() => '')), 10000), await plain.innerText().catch(() => ''));
      await applyTheme(page, 'dark'); await page.waitForTimeout(400);
      await shot(page, 'result-13-channel-sent-dark.png', 'his messages in #growth, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(400);
      await shot(page, 'result-14-channel-sent-light.png', 'his messages in #growth, light');
    });

    await step('A5 at 390: feed and thread, dark and light', async () => {
      await page.locator('[data-testid="threads-thread-close"]').click().catch(() => {});
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(800);
      await page.locator('[data-testid="threads-channel-all"]').first().click().catch(() => {});
      check('the feed shows at 390', await until(page, async () => (await postCard(page, RUN_FIRST).count()) === 1, 10000));
      await applyTheme(page, 'dark'); await page.waitForTimeout(500);
      await shot(page, 'result-7-phone-feed-dark.png', '390 feed, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(500);
      await shot(page, 'result-8-phone-feed-light.png', '390 feed, light');
      const box = page.locator('[data-testid="threads-channel-composer"] .chat-cmp-input').first();
      if (await box.count()) {
        await box.fill('').catch(() => {});
        await box.click();
        await page.keyboard.type('@');
        await page.waitForTimeout(600);
        await applyTheme(page, 'dark'); await page.waitForTimeout(300);
        await shot(page, 'result-15-phone-channel-box-dark.png', '390 channel box, @ open, dark');
        await page.keyboard.press('Escape');
        await box.fill('').catch(() => {});
      }
      await postCard(page, RUN_FIRST).locator('[data-testid="threads-post-title"]').click();
      const panel = page.locator('[data-testid="threads-thread-panel"]');
      check('the thread opens at 390', await until(page, async () => (await panel.locator('[data-testid="threads-owner-went"]').count()) >= 1, 10000));
      await applyTheme(page, 'dark'); await page.waitForTimeout(500);
      await shot(page, 'result-9-phone-thread-dark.png', '390 thread, dark');
      await applyTheme(page, 'light'); await page.waitForTimeout(500);
      await shot(page, 'result-10-phone-thread-light.png', '390 thread, light');
    });

    await step('A6 no console errors and no failed requests', async () => {
      for (const w of watches) {
        check(`no console errors (${w.errors.length})`, w.errors.length === 0, w.errors.slice(0, 6).join('\n      '));
        check(`no failed requests (${w.failed.length})`, w.failed.length === 0, w.failed.slice(0, 6).join('\n      '));
      }
    });
  } catch (e) {
    steps.push({ name: 'setup', checks: [], error: String(e?.stack ?? e) });
    console.log(`\nFAIL setup: ${String(e?.stack ?? e).slice(0, 1200)}`);
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
    spawnSync('pkill', ['-f', SCRATCH]);
  }
  console.log('\n── summary');
  for (const s of steps) console.log(`${!s.error && s.checks.every((c) => c.pass) ? 'PASS' : 'FAIL'} ${s.name}`);
  console.log('\nscreenshots:');
  for (const p of shots) console.log(`  ${p}`);
  const failed = steps.filter((s) => s.error || s.checks.some((c) => !c.pass));
  console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
  if (process.env.KEEP_SCRATCH) console.log(`scratch kept: ${SCRATCH}`); else rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(failed.length || steps.length === 0 ? 1 : 0);
}

main();
