#!/usr/bin/env node
/**
 * izin-varsayilan observed check (criterion 15), at 390 px and the desktop width, light and dark:
 *
 *   cards     a request card and a first-time card whose yes covers the job, a draft inside a running
 *             job, the draft of a job that went with no card, a request of somebody with Work on Ask me
 *   settings  the Slack team's start off and on, a follower's row closed and open, rows of their own
 *             with "Use team setting", and a Mac with no Slack workspace
 *   phone     the request card's Telegram text and buttons, in a drawn bubble
 *
 *   DC_VERIFY_DSF=2 dreamcontext builder heavy -- node scripts/verify/izin-varsayilan.mjs
 *
 * What the routes answer is made by the product's own code (izin-varsayilan-data.ts).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const run = spawnSync('npx', ['--yes', 'tsx', fileURLToPath(new URL('./izin-varsayilan-data.ts', import.meta.url))], { encoding: 'utf-8' });
if (run.status !== 0) { console.error(run.stderr); process.exit(78); }
const DATA = JSON.parse(run.stdout);

const SHELL = "Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => Promise.reject(new Error('no shell')) }, configurable: true });";
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const EMPTY = { people: [], team: null, tools: [], tamper: false };
const TEAM = 'acc-team-project';
const person = (user) => `acc-person-slack:T0ACME:${user}`;

const app = await openApp({ suite: 'izin-varsayilan', build: true, target: '/?vault=proj' });
const find = (text) => { app.findings.push(text); };
const themed = (theme) => () => `${SHELL}\ntry { localStorage.setItem('dreamcontext-theme', '${theme}'); localStorage.setItem('dreamcontext-phone-theme', '${theme}'); } catch {}`;
const has = async (where, scope, texts, want = true) => {
  for (const t of texts) {
    const seen = await scope.getByText(t, { exact: false }).first().isVisible().catch(() => false);
    if (seen !== want) find(`${where}: "${t}" ${want ? 'is not' : 'should not be'} on screen`);
  }
};
/** Shot in a taller window, so nothing of it is behind a scroll. */
const crop = async (loc, name) => {
  const page = loc.page();
  const size = page.viewportSize();
  await page.setViewportSize({ width: size.width, height: 2600 });
  await page.waitForTimeout(400);
  const over = await loc.evaluate((el) => el.scrollWidth - el.clientWidth).catch(() => 0);
  if (over > 1) find(`${name}: ${over}px wider than its box`);
  const file = join(app.shots, `${name}.png`);
  await loc.screenshot({ path: file });
  app.taken.push(file);
  await page.setViewportSize(size);
};

/** The People & permissions page with this list. */
const settings = (list, name, theme, look) => app.look('/?vault=proj&page=settings', async (page, w) => {
  const where = `${name}-${theme}@${w.name}`;
  await page.route(/\/api\/(?:[^/]+\/)?access(\?|$)/, (r) => (r.request().method() !== 'GET' ? r.continue()
    : r.fulfill(json(new URL(r.request().url()).searchParams.get('scope') === 'global' ? EMPTY : list))));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const got = page.getByRole('button', { name: 'Got it' });
  if (await got.isVisible().catch(() => false)) await got.click();
  const win = page.getByTestId('settings-window');
  await win.waitFor({ state: 'visible', timeout: 15_000 });
  await win.getByRole('button', { name: 'People & permissions', exact: true }).first().click({ timeout: 10_000 }).catch(() => find(`${where}: no People & permissions entry`));
  await win.getByTestId('acc-page').waitFor({ state: 'visible', timeout: 15_000 }).catch(() => find(`${where}: no page`));
  await look(win, where, w);
}, { name: `${name}-${theme}`, init: themed(theme) });

try {
  for (const theme of ['light', 'dark']) {
    await app.look('/?vault=proj', async (page, w) => {
      const where = `cards-${theme}@${w.name}`;
      await page.route(/\/api\/(?:[^/]+\/)?access\/cards(\?|$)/, (r) => (r.request().method() === 'GET' ? r.fulfill(json({ cards: DATA.cards })) : r.continue()));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      if (w.width < 600) {
        const menu = page.getByRole('button', { name: /sidebar|menu|projects/i }).first();
        if (await menu.isVisible().catch(() => false)) await menu.click().catch(() => {});
        else await page.mouse.click(98, 20);
        await page.waitForTimeout(600);
      }
      await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click({ timeout: 5_000 }).catch(() => {});
      const card = async (id, texts, not = []) => {
        const c = page.getByTestId(`acc-card-${id}`).first();
        await c.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => find(`${where}: no card ${id}`));
        await c.scrollIntoViewIfNeeded().catch(() => {});
        await has(where, c, texts);
        await has(where, c, not, false);
        await crop(c, `${id}-${theme}-${w.name}`);
      };
      await card('cRequest', ['Approve', 'What Kerem adds about this job in the thread goes on without asking you; revenue and spend still ask.', 'Always do Work & status']);
      await card('cFirst', ['Just this job', 'revenue and spend still ask.', "I'll write it", "Don't answer"], ['Just this question']);
      await card('cSpend', ['Later answers in this job may include spend.']);
      await card('cRest', ['The rest of this job goes on without asking you; revenue and spend still ask.']);
      await card('cFatih', ['revenue, spend and work still ask.']);
    }, { name: `cards-${theme}`, init: themed(theme) });

    await settings(DATA.off, 'team-off', theme, async (win, where, w) => {
      const team = win.getByTestId(TEAM);
      await has(where, team, ['Everyone in your Slack team', 'Off', 'New teammates are asked about first.']);
      await crop(team, `team-off-closed-${theme}-${w.name}`);
      await team.getByRole('button').first().click();
      await has(where, team, ['Everything about the work', 'Data & analytics']);
    });
    await settings(DATA.on, 'team-on', theme, async (win, where, w) => {
      const team = win.getByTestId(TEAM);
      const open = async (row) => { if (!await row.getByText('Data & analytics').first().isVisible().catch(() => false)) await row.getByRole('button').first().click(); };
      const on = async (row, id, state) => { if (await row.getByTestId(`acc-domain-${id}-${state}`).getAttribute('aria-checked').catch(() => null) !== 'true') find(`${where}: ${id} is not shown as ${state}`); };
      const ece = win.getByTestId(person('U0ECE'));
      await has(where, ece, ['Follows your Slack team']);
      await has(where, ece, ['Data & analytics'], false);
      await open(team);
      for (const [id, state] of [['data', 'grant'], ['work', 'grant'], ['data.revenue', 'ask'], ['files', 'ask']]) await on(team, id, state);
      await has(where, team, ['On', 'Full members only', 'What you choose for one person wins over this.', 'The usual ways to spend, publish or delete still ask']);
      await crop(win.getByTestId('acc-page'), `page-on-${theme}-${w.name}`);
      await open(ece);
      await has(where, ece, ['from your Slack team']);
      await on(ece, 'data', 'grant');
      await crop(ece, `follower-open-${theme}-${w.name}`);
      const selin = win.getByTestId(person('U0SELIN'));
      await open(selin);
      await on(selin, 'data.revenue', 'grant');
      if (await selin.getByText('Use team setting').count() !== 1) find(`${where}: Selin has ${await selin.getByText('Use team setting').count()} "Use team setting"`);
      await crop(selin, `selin-${theme}-${w.name}`);
      const fatih = win.getByTestId(person('U0FATIH'));
      await open(fatih);
      await on(fatih, 'work', 'ask');
      await crop(fatih, `fatih-${theme}-${w.name}`);
    });
  }
  await settings(DATA.never, 'team-never', 'light', async (win, where, w) => {
    const team = win.getByTestId(TEAM);
    await has(where, team, ['Only refuses', 'Nobody is given anything.']);
    await crop(team, `team-never-${w.name}`);
  });
  for (const theme of ['light', 'dark']) await settings(DATA.none, 'no-slack', theme, async (win, where, w) => {
    if (await win.getByTestId(TEAM).count()) find(`${where}: the team row on a Mac with no Slack workspace`);
    await has(where, win, ['Ece Can', 'Data & analytics']);
    await crop(win.getByTestId('acc-page'), `no-slack-page-${theme}-${w.name}`);
  });
  await app.look('/?vault=proj', async (page, w) => {
    if (w.width > 600) return;
    const tg = await page.context().newPage();
    const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const bubble = (p) => `<div class="p"><div class="m">${p.html.replace(/\n?(<blockquote>)/, '$1').replace(/(<\/blockquote>)\n/, '$1')}</div>${p.rows.map((r) => `<div class="r">${r.map((b) => `<div>${esc(b)}</div>`).join('')}</div>`).join('')}</div>`;
    await tg.setContent(`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:16px;background:#fff;font:14px/1.38 -apple-system,system-ui,sans-serif;color:#292d34}
      .p{background:#dfe7ee;border-radius:24px;padding:12px 10px 16px;margin-bottom:12px}.m{background:#fff;border-radius:14px;padding:8px 11px;white-space:pre-line}blockquote{border-left:3px solid #2a7fd4;background:#eef5fb;border-radius:0 6px 6px 0;padding:2px 8px;margin:0;white-space:pre-wrap}
      .r{display:flex;gap:4px;margin-top:4px}.r div{flex:1;background:rgba(255,255,255,.8);color:#2a7fd4;border-radius:9px;padding:8px 4px;text-align:center;font-weight:500}</style><main>${DATA.phone.map(bubble).join('')}</main>`);
    await crop(tg.locator('main'), 'phone-copy');
  }, { name: 'phone' });
} catch (err) {
  find(`could not finish: ${err instanceof Error ? err.message : err}`);
}
process.exit(await app.finish());
