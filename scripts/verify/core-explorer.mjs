#!/usr/bin/env node
/**
 * Core as one memory explorer, observed (plan core-tek-ekran, criteria 2, 5, 6, 8, 9, 10):
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/core-explorer.mjs
 *
 * Vaults in one scratch HOME:
 *   proj   a COPY of a real brain (DC_CORE_SOURCE, default ~/projects/dreamcontext-brain/_dream_context:
 *          core, knowledge, people, overrides, state), V2 as it is there; the temp HOME holds copies of
 *          that brain's newest chat transcripts and the 29.6 MB one (DC_CORE_BIG) under
 *          .claude/projects/<claudeProjectDirName(copy)>/, and ~/.dreamcontext/me/ so the person gate opens
 *   empty  a fresh brain marked V2 (empty states)
 *   v1     the copy with the V2 mark off (the V1 Core page)
 * Shots at 1280 (DC_VERIFY_DESKTOP) and 390, light and dark: the four prototype matches, then in light
 * a document, a rule with history, a record's Change dialog, a waiting item, search matches, a related
 * open and its Back, the narrow inline reader, the fresh V2 brain and the V1 page. Prints console
 * errors and the timings of `explore` and `chats/:id` (D13) with the transcript it timed, the index
 * payload size and the chat's delivered tokens. Exit 0 = no findings; READ the screenshots yourself.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.DC_VERIFY_DESKTOP ??= '1280x820';
const { openApp } = await import('./lib/app.mjs');

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = process.env.DC_CORE_SOURCE ?? join(homedir(), 'projects', 'dreamcontext-brain', '_dream_context');
const SOURCE_PROJECT = dirname(SOURCE);
const BIG = process.env.DC_CORE_BIG ?? 'da065fa0-36af-4b50-b23c-08ed53246eef';
const realHome = homedir();
const dirName = (p) => p.replace(/[^A-Za-z0-9]/g, '-');

const app = await openApp({ suite: 'core-explorer', ownerKey: true, target: '/?vault=proj&page=core' });
const cliEnv = { PATH: process.env.PATH, HOME: app.home, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_NO_UPDATE_CHECK: '1', npm_config_cache: join(realHome, '.npm') };
const cli = (cwd, ...args) => spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd, env: cliEnv, encoding: 'utf-8' });
const own = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8')).version;
const mark = (brain) => writeFileSync(join(brain, 'core', 'memory.json'), `${JSON.stringify({ version: 2, since: new Date().toISOString(), by: 'verify', requires: own }, null, 2)}\n`);
const copyBrain = (to) => {
  mkdirSync(join(to, '_dream_context'), { recursive: true });
  for (const part of ['core', 'knowledge', 'people', 'overrides', 'state']) {
    if (existsSync(join(SOURCE, part))) spawnSync('cp', ['-R', join(SOURCE, part), join(to, '_dream_context', part)]);
  }
  mkdirSync(join(to, '_dream_context', 'state'), { recursive: true });
};

// proj: the copy, with its own memory mark (a V1 source still gets one).
copyBrain(app.proj);
if (!existsSync(join(app.proj, '_dream_context', 'core', 'memory.json'))) mark(join(app.proj, '_dream_context'));

// The person: ~/.dreamcontext/me/ (who this Mac is), so personGate opens and Preferences show.
const meFrom = join(realHome, '.dreamcontext', 'me');
if (existsSync(meFrom)) spawnSync('cp', ['-R', meFrom, join(app.home, '.dreamcontext', 'me')]);
else app.findings.push('no ~/.dreamcontext/me on this Mac: Preferences cannot show');

// Transcripts: the source brain's newest chats and the big one, under the copy's own folder name.
const srcDir = join(realHome, '.claude', 'projects', dirName(SOURCE_PROJECT));
const projReal = (() => { try { return realpathSync(app.proj); } catch { return app.proj; } })();
const targets = [...new Set([dirName(app.proj), dirName(projReal)])].map((n) => join(app.home, '.claude', 'projects', n));
let newest = [];
try {
  newest = readdirSync(srcDir).filter((f) => f.endsWith('.jsonl'))
    .map((f) => ({ f, t: statSync(join(srcDir, f)).mtimeMs, s: statSync(join(srcDir, f)).size }))
    .filter((x) => x.s > 20_000)
    .sort((a, b) => b.t - a.t).slice(0, 3).map((x) => x.f);
} catch { app.findings.push(`no transcripts at ${srcDir}`); }
const copied = [...new Set([...newest, `${BIG}.jsonl`])].filter((f) => existsSync(join(srcDir, f)));
for (const dir of targets) {
  mkdirSync(dir, { recursive: true });
  // Keep each transcript's time: the chat list ranks by it, so the focused chat stays the newest.
  for (const f of copied) { const from = join(srcDir, f); const to = join(dir, f); copyFileSync(from, to); const st = statSync(from); utimesSync(to, st.atime, st.mtime); }
}
const focusedId = newest[0]?.replace(/\.jsonl$/, '') ?? null;
process.stdout.write(`transcripts: ${copied.join(', ')} (focused ${focusedId})\n`);

// empty: a fresh brain, marked V2. v1: the copy with the mark off.
const seed = join(dirname(app.proj), 'empty');
mkdirSync(seed, { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: seed });
const init = cli(seed, 'init', '--yes', '--name', 'empty-fixture', '--description', 'A fictional project', '--platforms', 'claude');
if (init.status !== 0 || !existsSync(join(seed, '_dream_context', 'core'))) app.findings.push(`init failed: ${(init.stderr || init.stdout).slice(-300)}`);
else mark(join(seed, '_dream_context'));
const v1 = join(dirname(app.proj), 'v1');
mkdirSync(v1, { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: v1 });
copyBrain(v1);
spawnSync('rm', ['-f', join(v1, '_dream_context', 'core', 'memory.json')]);
for (const [name, dir] of [['empty', seed], ['v1', v1]]) {
  const r = cli(dir, 'vaults', 'add', name, dir);
  if (r.status !== 0) app.findings.push(`vaults add ${name} failed: ${(r.stderr || r.stdout).slice(-200)}`);
}

// D13: the routes timed from here (cold first, then warm), the payload, the read load.
const timed = async (path) => {
  const t = performance.now();
  const res = await fetch(`${app.base}/api${path}${path.includes('?') ? '&' : '?'}vault=proj`);
  const text = await res.text();
  return { ms: Math.round(performance.now() - t), status: res.status, bytes: Buffer.byteLength(text), body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const numbers = {};
{
  const cold = await timed('/memory/explore');
  const warm = await timed('/memory/explore');
  numbers.explore = { coldMs: cold.ms, warmMs: warm.ms, kb: Math.round(cold.bytes / 1024), items: cold.body?.items?.length ?? 0, counts: cold.body?.counts, builtMs: warm.body?.builtMs };
  if (cold.status !== 200) app.findings.push(`explore answered ${cold.status}`);
  if (cold.ms > 800) app.findings.push(`explore cold ${cold.ms} ms > 800`);
  if (warm.ms > 150) app.findings.push(`explore warm ${warm.ms} ms > 150`);
  if (cold.bytes > 400 * 1024) app.findings.push(`explore payload ${Math.round(cold.bytes / 1024)} KB > 400`);
  const chats = await timed('/memory/chats');
  numbers.chats = { ms: chats.ms, n: chats.body?.chats?.length ?? 0, current: chats.body?.current ?? null };
  if (!chats.body?.chats?.length) app.findings.push(`no chat listed (${chats.status})`);
  for (const [label, id] of [['big', BIG], ['focused', focusedId]]) {
    if (!id) continue;
    const c = await timed(`/memory/chats/${id}`);
    const w = await timed(`/memory/chats/${id}`);
    const b = c.body;
    numbers[`trace_${label}`] = {
      id, coldMs: c.ms, warmMs: w.ms, foldMs: b?.readMs, status: c.status, turns: b?.turns, tokens: b?.tokens, startTokens: b?.start?.tokens,
      items: b?.items?.length, generic: b?.items?.filter((i) => !i.key).length,
      levels: b?.items?.reduce((m, i) => ({ ...m, [i.level]: (m[i.level] ?? 0) + 1 }), {}),
      sumOk: b ? b.tokens === (b.start?.tokens ?? 0) + b.items.reduce((s, i) => s + i.tokens, 0) : null,
    };
    if (c.status !== 200) app.findings.push(`trace ${label} answered ${c.status}`);
    if (label === 'big' && c.ms > 1500) app.findings.push(`trace of the ${BIG} transcript cold ${c.ms} ms > 1500`);
    if (label === 'big' && w.ms > 50) app.findings.push(`trace of the ${BIG} transcript warm ${w.ms} ms > 50`);
    if (b && numbers[`trace_${label}`].sumOk === false) app.findings.push(`trace ${label}: header total is not start + items`);
  }
  const v1r = await fetch(`${app.base}/api/memory/explore?vault=v1`).then((r) => r.json()).catch(() => null);
  if (v1r?.version !== 1) app.findings.push(`V1 explore answered ${JSON.stringify(v1r).slice(0, 80)}, not {version:1}`);
  process.stdout.write(`NUMBERS ${JSON.stringify(numbers)}\n`);
  writeFileSync(join(app.shots, 'numbers.json'), `${JSON.stringify(numbers, null, 1)}\n`);
}

const theme = (t) => () => `${app.ownerShell}\ntry { localStorage.setItem('dreamcontext-theme', ${JSON.stringify(t)}); localStorage.setItem('dreamcontext-phone-theme', ${JSON.stringify(t)}); } catch {}`;
const land = (v, page) => `/?vault=${v}&page=${page.split('/')[0]}&open=${encodeURIComponent(`dreamcontext://project/${v}/page/${page}`)}`;
const CORE = (v) => land(v, 'core');
const ready = async (page, where) => {
  const ok = await page.getByTestId('core-explorer').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  if (!ok) { app.findings.push(`${where}: the explorer is not on the page`); return false; }
  await page.locator('.cx-row').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => app.findings.push(`${where}: no row`));
  await page.waitForTimeout(800);
  return true;
};
const phone = (w) => w.width <= 740;
const tapFirstChatRow = async (page) => {
  const rows = page.locator('section[aria-label="Used in this chat"] .cx-row');
  const n = await rows.count();
  // The first delivered item (row 0 is the session start), as the prototype's phone shot shows.
  await rows.nth(n > 1 ? 1 : 0).click({ timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(700);
};
const typeFilter = async (page, value) => { await page.getByLabel('Memory type').selectOption(value); await page.waitForTimeout(400); };
const clickRow = async (page, i = 0) => { await page.locator('.cx-row').nth(i).click({ timeout: 10_000 }); await page.waitForTimeout(900); };

try {
  // The four prototype matches: wide shows the first chat row; narrow taps it open.
  for (const t of ['dark', 'light']) {
    await app.look(CORE('proj'), async (page, w) => {
      if (!(await ready(page, `match-${t}@${w.name}`))) return;
      if (phone(w)) await tapFirstChatRow(page);
      const ixs = await page.locator('section[aria-label="Used in this chat"]').count();
      if (!ixs) app.findings.push(`match-${t}@${w.name}: no Used in this chat group`);
    }, { name: `match-${t}`, init: theme(t) });
  }

  // A document opened in full.
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `doc@${w.name}`))) return;
    await typeFilter(page, 'Knowledge');
    await clickRow(page, 0);
    const body = phone(w) ? page.locator('.cx-inline .cx-doc') : page.locator('.cx-reader .cx-doc');
    if (!(await body.first().isVisible().catch(() => false))) app.findings.push(`doc@${w.name}: the document body is not shown`);
  }, { name: 'doc', init: theme('light') });

  // A rule with its history open.
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `rule@${w.name}`))) return;
    await typeFilter(page, 'Preference');
    await clickRow(page, 0);
    const s = page.locator('summary', { hasText: /evolved/ }).first();
    if (await s.isVisible().catch(() => false)) { await s.click(); await page.waitForTimeout(400); }
    else app.findings.push(`rule@${w.name}: no history on the first preference`);
  }, { name: 'rule-history', init: theme('light') });

  // A record's Change dialog.
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `change@${w.name}`))) return;
    await typeFilter(page, 'Fact');
    await clickRow(page, 0);
    await page.getByRole('button', { name: /^Change…$/ }).first().click({ timeout: 10_000 }).catch(() => app.findings.push(`change@${w.name}: no Change… button`));
    await page.getByRole('dialog').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`change@${w.name}: no dialog`));
  }, { name: 'record-change', init: theme('light') });

  // A waiting item (when anything waits).
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `waiting@${w.name}`))) return;
    const rows = page.locator('section[aria-label="Waiting for you"] .cx-row');
    if (await rows.count()) { await rows.first().click(); await page.waitForTimeout(900); }
    else process.stdout.write(`waiting@${w.name}: nothing waits on this copy\n`);
  }, { name: 'waiting', init: theme('light') });

  // Search matches (Turkish folding).
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `search@${w.name}`))) return;
    await page.getByLabel('Search memories').fill('tasarim');
    await page.waitForTimeout(1200);
    const head = await page.locator('.cx-group').first().innerText().catch(() => '');
    if (!/match/.test(head)) app.findings.push(`search@${w.name}: no "matches" header (${head.slice(0, 60)})`);
  }, { name: 'search', init: theme('light') });

  // Related, then Back: the same search, filter and list position come back.
  await app.look(CORE('proj'), async (page, w) => {
    if (!(await ready(page, `related@${w.name}`))) return;
    await typeFilter(page, 'Pattern');
    await page.locator('.cx-list').evaluate((el) => { el.scrollTop = 200; });
    await clickRow(page, 2);
    const before = await page.locator('.cx-list').evaluate((el) => el.scrollTop);
    const route = page.locator('.cx-route').first();
    if (!(await route.isVisible().catch(() => false))) { await route.scrollIntoViewIfNeeded().catch(() => {}); }
    if (!(await route.count())) { app.findings.push(`related@${w.name}: the third pattern has no related memory`); return; }
    await route.click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(app.shots, `related-open-${w.name}.png`) });
    app.taken.push(join(app.shots, `related-open-${w.name}.png`));
    await page.locator('.cx-topline').getByRole('button', { name: 'Back' }).click({ timeout: 10_000 }).catch(() => app.findings.push(`related@${w.name}: no Back`));
    await page.waitForTimeout(900);
    const kind = await page.getByLabel('Memory type').inputValue();
    const after = await page.locator('.cx-list').evaluate((el) => el.scrollTop);
    if (kind !== 'Pattern') app.findings.push(`related@${w.name}: Back lost the type filter (${kind})`);
    if (!phone(w) && Math.abs(after - before) > 4) app.findings.push(`related@${w.name}: Back lost the list position (${before} → ${after})`);
  }, { name: 'related-back', init: theme('light') });

  // The fresh V2 brain and the V1 page.
  await app.look(CORE('empty'), async (page, w) => {
    await page.getByTestId('core-explorer').waitFor({ state: 'visible', timeout: 30_000 }).catch(() => app.findings.push(`empty@${w.name}: no explorer`));
    await page.waitForTimeout(1500);
  }, { name: 'empty', init: theme('light') });
  await app.look(CORE('v1'), async (page, w) => {
    await page.waitForTimeout(2500);
    if (await page.getByTestId('core-explorer').count()) app.findings.push(`v1@${w.name}: the explorer shows on a V1 brain`);
    if (!(await page.locator('.core-list-item').count())) app.findings.push(`v1@${w.name}: the V1 core list is not there`);
  }, { name: 'v1-core', init: theme('light') });

  // Tap targets at 390: every row and link at least 44 px tall.
  await app.look(CORE('proj'), async (page, w) => {
    if (!phone(w) || !(await ready(page, 'targets'))) return;
    await tapFirstChatRow(page);
    const small = await page.evaluate(() => [...document.querySelectorAll('.cx-row, .cx-route, .cx-inline .cx-link, .cx-inline summary, .cx-sel')]
      .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 44).map((el) => `${el.className}:${Math.round(el.getBoundingClientRect().height)}`));
    if (small.length) app.findings.push(`targets@390: under 44 px: ${small.slice(0, 6).join(', ')}`);
  }, { name: 'narrow-inline', init: theme('light') });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
}
process.exit(await app.finish());
