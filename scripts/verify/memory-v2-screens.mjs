#!/usr/bin/env node
/**
 * The V2 memory screens, observed (plan hafiza-v2-arayuz, criteria 1, 2, 6):
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/memory-v2-screens.mjs
 *
 * Three vaults in one scratch HOME: `proj` = a copy of a real brain's core, knowledge, people and
 * overrides (DC_V2_SOURCE, default ~/projects/dreamcontext-brain/_dream_context) with the V2 mark
 * and a few records written through `memory write`; `empty` = a fresh brain with the V2 mark (empty
 * states); `v1` = the same copy with no mark (the V1 Core page). At 390 and 1440 px, light and dark:
 * Core › What the agent reads (Core card open), Records + drawer, Change dialog, Rules, a Knowledge
 * page's reach line; (390 px is a narrow Mac window: on the glass phone the chat covers every page). Exit 0 = no console errors,
 * failed requests or overflow; READ the screenshots yourself.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = process.env.DC_V2_SOURCE ?? join(homedir(), 'projects', 'dreamcontext-brain', '_dream_context');
const app = await openApp({ suite: 'memory-v2-screens', ownerKey: true, target: '/?vault=proj&page=core' });
const cliEnv = { PATH: process.env.PATH, HOME: app.home, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_NO_UPDATE_CHECK: '1', npm_config_cache: join(process.env.HOME ?? '', '.npm') };
const cli = (cwd, ...args) => spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd, env: cliEnv, encoding: 'utf-8' });
const own = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8')).version;
const mark = (brain) => writeFileSync(join(brain, 'core', 'memory.json'), `${JSON.stringify({ version: 2, since: new Date().toISOString(), by: 'verify', requires: own }, null, 2)}\n`);
const copyBrain = (to) => {
  mkdirSync(join(to, '_dream_context'), { recursive: true });
  for (const part of ['core', 'knowledge', 'people', 'overrides']) {
    if (existsSync(join(SOURCE, part))) spawnSync('cp', ['-R', join(SOURCE, part), join(to, '_dream_context', part)]);
  }
  mkdirSync(join(to, '_dream_context', 'state'), { recursive: true });
};

// proj: the copy, marked V2, with records written the way agents write them.
copyBrain(app.proj);
mark(join(app.proj, '_dream_context'));
const write = (...args) => {
  const r = cli(app.proj, 'memory', 'write', ...args, '--json');
  if (r.status !== 0) { app.findings.push(`memory write failed: ${(r.stderr || r.stdout).slice(-300)}`); return null; }
  try { return JSON.parse(r.stdout).id ?? JSON.parse(r.stdout).record?.id ?? null; } catch { return null; }
};
const first = write('The desktop app freezes its dist at build time: rebuild before a local cut', '--kind', 'fact', '--paths', 'engineering/release');
write('Memory V2 ships off; the Settings card turns it on, one way', '--kind', 'decision');
write('Snapshot budget is 4500 tokens', '--kind', 'value');
const old = write('Recall keeps at most 3 files', '--kind', 'value');
if (old) write('Recall keeps every relevant file, no count cap', '--kind', 'value', '--supersedes', old, '--because', 'the owner rejected count caps');
if (!first) app.findings.push('no record id came back from memory write');

// empty: a fresh brain, marked V2. v1: the copy with no mark.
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
for (const [name, dir] of [['empty', seed], ['v1', v1]]) {
  const r = cli(dir, 'vaults', 'add', name, dir);
  if (r.status !== 0) app.findings.push(`vaults add ${name} failed: ${(r.stderr || r.stdout).slice(-200)}`);
}

const theme = (t) => () => `${app.ownerShell}\ntry { localStorage.setItem('dreamcontext-theme', ${JSON.stringify(t)}); localStorage.setItem('dreamcontext-phone-theme', ${JSON.stringify(t)}); } catch {}`;
const seen = async (page, where, locator, what) => {
  const ok = await locator.first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
  if (!ok) app.findings.push(`${where}: ${what} is not on the page`);
  return ok;
};
const land = (v, page) => `/?vault=${v}&page=${page.split("/")[0]}&open=${encodeURIComponent(`dreamcontext://project/${v}/page/${page}`)}`;
const CORE = (v) => land(v, "core");
const openPane = async (page, w, kind, label) => {
  await page.getByTestId(`core-entry-${kind}`).click({ timeout: 20_000 });
};

try {
  for (const t of ['light', 'dark']) {
    // Core › What the agent reads (desktop default; phone: the home list, then the view).
    await app.look(CORE('proj'), async (page, w) => {
      if (await seen(page, `start-${t}@${w.name}`, page.getByTestId('memory-start-budget'), 'the budget bar')) {
        await page.getByTestId('memory-start-core').scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(600);
      }
    }, { name: `start-${t}`, init: theme(t) });

    // Records, then one record (drawer on desktop, full screen on the phone).
    await app.look(CORE('proj'), async (page, w) => {
      await openPane(page, w, 'records', 'Records');
      await seen(page, `records-${t}@${w.name}`, page.getByTestId('memory-records'), 'the records list');
      await page.getByTestId('memory-records').scrollIntoViewIfNeeded().catch(() => {});
      const shot = join(app.shots, `records-list-${t}-${w.name}.png`);
      await page.waitForTimeout(600);
      await page.screenshot({ path: shot });
      app.taken.push(shot);
      const row = page.locator('.mv-tr:not(.mv-tr--hd), .mv-pcard');
      const rows = await row.count();
      const hit = await row.filter({ hasText: 'no count cap' }).first().click({ timeout: 10_000 }).then(() => true, () => row.first().click({ timeout: 5_000 }).then(() => true, () => false));
      if (!hit) app.findings.push(`record-${t}@${w.name}: no record row could be clicked (${rows} rows; ${await page.getByTestId('memory-records').innerText().then((s) => s.slice(0, 200).replace(/\n/g, ' | '), () => '?')})`);
      await seen(page, `record-${t}@${w.name}`, page.getByTestId('memory-record'), 'the record');
      await page.waitForTimeout(600);
    }, { name: `record-${t}`, init: theme(t) });

    // Change dialog.
    await app.look(CORE('proj'), async (page, w) => {
      await openPane(page, w, 'records', 'Records');
      const row = page.locator('.mv-tr:not(.mv-tr--hd), .mv-pcard');
      await row.filter({ hasText: 'freezes its dist' }).first().click({ timeout: 10_000 }).catch(() => row.first().click());
      await page.getByRole('button', { name: /Change/ }).first().click({ timeout: 10_000 });
      await seen(page, `change-${t}@${w.name}`, page.getByRole('dialog'), 'the Change dialog');
      await page.waitForTimeout(500);
    }, { name: `change-${t}`, init: theme(t) });

    // Rules.
    await app.look(CORE('proj'), async (page, w) => {
      await openPane(page, w, 'rules', 'Rules');
      await seen(page, `rules-${t}@${w.name}`, page.getByTestId('memory-rules'), 'the rules list');
      await page.waitForTimeout(600);
    }, { name: `rules-${t}`, init: theme(t) });

    // A knowledge file's reach line.
    await app.look(land("proj", "knowledge/business-model-direction"), async (page, w) => {
      if (!(await page.getByTestId('knowledge-reach').first().isVisible().catch(() => false))) {
        await page.getByText('business-model-direction', { exact: false }).first().click({ timeout: 10_000 }).catch(() => {});
      }
      await seen(page, `knowledge-${t}@${w.name}`, page.getByTestId('knowledge-reach'), 'the reach line');
      await page.waitForTimeout(600);
    }, { name: `knowledge-${t}`, init: theme(t) });
  }

  // Empty states on a fresh V2 brain (light), and the V1 Core page (no memory entries).
  for (const [kind, label] of [['start', 'What the agent reads'], ['records', 'Records'], ['rules', 'Rules']]) {
    await app.look(CORE('empty'), async (page, w) => {
      await openPane(page, w, kind, label);
      await page.waitForTimeout(1200);
    }, { name: `empty-${kind}`, init: theme('light') });
  }
  await app.look(CORE('v1'), async (page, w) => {
    await page.waitForTimeout(2500);
    if (await page.getByTestId('core-entry-start').count() > 0 || await page.getByTestId('core-phone-home').count() > 0) app.findings.push(`v1@${w.name}: V2 entries show on a V1 brain`);
  }, { name: 'v1-core', init: theme('light') });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
}
process.exit(await app.finish());
