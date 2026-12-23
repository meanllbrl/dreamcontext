#!/usr/bin/env node
/**
 * The phone's Threads tab with a LONG list (0.50.9, the company Mac): rows keep their height and the
 * list scrolls, a scheduled job is no agent, and the strip lists the channels.
 *
 *   npm run build && node scripts/verify/phone-threads-channels.mjs [outDir]
 *
 * The real dashboard server (scratch HOME, no tokens) with Mac mode on the loopback stand-in tunnel,
 * four invented projects, an iPhone at 390x844. First with no channel, then with three; dark and light.
 * HONEST LIMIT: Chromium with touch, not an iPhone (no safe area).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from '@playwright/test';
import { cleanEnv, freePort, reporter, startServer, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-phone-threads-channels-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] ?? join(REPO, 'tmp', 'verify', 'phone-threads-channels'));
const NAMES = ['orchard', 'lighthouse', 'harbor', 'meadow'];
const PROJ = NAMES.map((n) => join(SCRATCH, n));
const { result, ok, summary } = reporter();

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${args.slice(0, 3).join(' ')}: ${r.stderr || r.stdout}`);
};
const seed = (verb) => run(join(REPO, 'node_modules', '.bin', 'vite-node'), [join(REPO, 'scripts', 'verify', 'phone-threads-channels-seed.ts'), verb, ...PROJ], REPO);

let server; let browser;
const errors = [];
try {
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(OUT, { recursive: true });
  for (const [i, p] of PROJ.entries()) {
    mkdirSync(p, { recursive: true });
    run('git', ['init', '-q'], p);
    run(process.execPath, [CLI, 'init', '-y', '--name', NAMES[i], '--description', 'A scratch project'], p);
    run(process.execPath, [CLI, 'vaults', 'add', NAMES[i], p], p);
  }
  seed('posts');
  const port = await freePort();
  server = await startServer({ cli: CLI, cwd: PROJ[0], home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: { DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' } });
  const mac = async (path, body = {}) => (await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await mac('setup');
  await mac('start', { vaults: NAMES });
  browser = await chromium.launch();

  const open = async (theme) => {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: theme });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${theme}: ${String(e).slice(0, 200)}`));
    await page.goto((await mac('qr')).url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await until(page, async () => (await page.getByTestId('pg-tab-threads').count()) > 0);
    const close = page.locator('.announcements-modal-close');
    if (await close.count()) await close.first().click().catch(() => {});
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.getByTestId('pg-tab-threads').click();
    await until(page, async () => (await page.locator('[data-testid^="threads-row-"]').count()) > 0);
    await page.waitForTimeout(700);
    return { ctx, page };
  };
  const chips = (page) => page.locator('[data-testid="threads-list"] .pg-strip [role="tab"]').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  const look = (page) => page.evaluate(() => {
    const list = document.querySelector('[data-testid="threads-list-rows"]');
    const rows = [...list.querySelectorAll('.pg-chat-row-wrap')];
    const heights = () => rows.map((r) => Math.round(r.getBoundingClientRect().height));
    const min = Math.min(...heights());
    rows.forEach((r) => { r.style.flex = '0 1 auto'; });
    const minBefore = Math.min(...heights());
    rows.forEach((r) => { r.style.flex = ''; });
    list.scrollTop = list.scrollHeight;
    const last = rows.at(-1).getBoundingClientRect().bottom;
    const bar = document.querySelector('.pg-tab-bar').getBoundingClientRect().top;
    const out = { n: rows.length, min, minBefore, scrolls: list.scrollHeight > list.clientHeight, last: Math.round(last), bar: Math.round(bar), names: rows.map((r) => r.querySelector('.pg-chat-row-n').innerText), sideways: document.documentElement.scrollWidth - window.innerWidth };
    return out;
  });
  const top = (page) => page.evaluate(() => { document.querySelector('[data-testid="threads-list-rows"]').scrollTop = 0; });
  const shot = (page, n) => page.screenshot({ path: join(OUT, `result-${n}.png`) });

  console.log('\n· no channel yet');
  {
    const { ctx, page } = await open('dark');
    ok('the strip shows All and +', JSON.stringify((await chips(page)).map((c) => c.replace(/ \d+\+?$/, ''))) === '["All"]' && (await page.locator('[data-testid="threads-list"] [data-testid="pg-strip-reorder"]').count()) === 1, JSON.stringify(await chips(page)));
    await shot(page, 4);
    await ctx.close();
  }
  seed('channels');
  for (const theme of ['dark', 'light']) {
    console.log(`\n· three channels, ${theme}`);
    const { ctx, page } = await open(theme);
    await shot(page, theme === 'dark' ? 1 : 2);
    const m = await look(page);
    ok('at least 25 rows', m.n >= 25, m.n);
    ok(`no row is crushed (lowest ${m.min} px; without the fix ${m.minBefore} px)`, m.min >= 76 && m.minBefore < 60);
    ok(`the list scrolls and its last row clears the bar (${m.last} <= ${m.bar})`, m.scrolls && m.last <= m.bar);
    ok('no scheduled job or deleted agent has a row: 26 agents and 4 projects', m.n === 30 && !m.names.some((x) => /Owner:|retired/.test(x)), m.names.join(' | '));
    ok('no sideways scroll', m.sideways <= 0, m.sideways);
    ok('the strip shows the channels, no project', JSON.stringify((await chips(page)).map((c) => c.replace(/ \d+\+?$/, ''))) === JSON.stringify(['All', 'growth', 'design', 'engineering']), JSON.stringify(await chips(page)));
    await top(page);
    await page.getByTestId('pg-chip-growth').click();
    await page.waitForTimeout(500);
    const inGrowth = await page.locator('[data-testid^="threads-row-"]').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
    ok('growth shows only its two agents, their post in it, their project', inGrowth.length === 2 && /Ledger.*lighthouse.*Raise the trial price/.test(inGrowth[0]) && /Scout.*orchard.*Trial price test/.test(inGrowth[1]), inGrowth.join(' | '));
    if (theme === 'dark') await shot(page, 3);
    await page.locator('[data-testid="threads-row-member:scout@orchard"] .pg-chat-row').click();
    await page.waitForTimeout(700);
    ok('a conversation opened from a channel is whole (both posts)', (await page.getByTestId('threads-chat-post').count()) === 2);
    await page.locator('[data-testid="threads-chat"] [data-testid="pg-nav-back"]').click();
    await page.waitForTimeout(500);
    await page.getByTestId('pg-chip-all').click();
    await page.getByTestId('threads-list-search').fill('harbor');
    await page.waitForTimeout(400);
    const found = await page.locator('[data-testid^="threads-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    ok('the search finds a project by its name', found.length >= 6 && found.every((x) => x.endsWith('@harbor')), found.join(' '));
    await page.getByTestId('threads-list-search').fill('');
    if (theme === 'dark') {
      // Meadow's newest post is a scheduled job's: his reply there is handed to meadow's Super.
      await page.locator('[data-testid="threads-row-super@meadow"] .pg-chat-row').click();
      await page.locator('[data-testid="threads-chat-composer"] .chat-cmp-input').fill('Thanks, keep it hourly');
      const sent = page.waitForResponse((r) => r.url().includes('/api/threads/say'), { timeout: 8000 });
      await page.locator('[data-testid="threads-chat-composer"] .chat-cmp-send').click();
      const res = await sent;
      const body = res.request().postDataJSON();
      ok("a reply under a scheduled job's post is handed to the project's Super", res.status() === 202 && body.mentions?.[0]?.target === 'super:meadow', `${res.status()} ${JSON.stringify(body)}`);
      await page.locator('[data-testid="threads-chat"] [data-testid="pg-nav-back"]').click();
      await page.waitForTimeout(500);
    }
    await page.locator('[data-testid="threads-list"] [data-testid="pg-strip-reorder"]').click();
    ok('+ opens Create a channel', await until(page, async () => (await page.getByTestId('threads-create-dialog').count()) === 1, 4000));
    if (theme === 'light') {
      await page.getByTestId('threads-create-name').fill('support');
      await page.waitForTimeout(300);
      ok('its button is above the bar and can be tapped', await page.getByTestId('threads-create-submit').click({ timeout: 4000 }).then(() => true, () => false));
      const err = async () => page.getByTestId('threads-create-error').innerText().catch(() => '');
      const made = await until(page, async () => (await page.getByTestId('pg-chip-support').getAttribute('aria-selected')) === 'true', 6000);
      ok('a new channel gets its chip, selected', made, await err());
    }
    await shot(page, theme === 'dark' ? 5 : 6);
    await ctx.close();
  }
  ok('no page error', errors.length === 0, errors.join('\n'));
} catch (e) {
  ok('the run completed', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
}
console.log(`\n${summary()}\nscreenshots: ${OUT}`);
process.exit(result.fails.length ? 1 : 0);
