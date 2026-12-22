#!/usr/bin/env node
/**
 * Memory version card and requires bar, observed (plan hafiza-v2-ayar, criteria 6-7):
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/memory-v2-card.mjs
 *
 * On a scratch V1 brain (fake HOME): Settings › Memory › Memory search at 390 and 1440 px, light
 * and dark: the V1 face, the confirmation, the owner's press (Moving… then V2 with Open chat), the
 * chat the move opens by itself in the main window; then the mark asks for a newer version: the
 * bar in the main window, and Update opens Settings › General › Software update.
 * Exit 0 = no console errors, failed requests or overflow; READ the screenshots yourself.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'memory-v2-card', ownerKey: true });
const cliEnv = { PATH: process.env.PATH, HOME: app.home, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_NO_UPDATE_CHECK: '1' };
const cli = (cwd, ...args) => spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd, env: { ...cliEnv, npm_config_cache: join(process.env.HOME ?? '', '.npm') }, encoding: 'utf-8' });

// A real V1 brain in the scratch project: openApp leaves only state/, and init refuses a folder
// that has _dream_context/, so init runs beside it and its brain is copied in (state kept).
const seed = join(dirname(app.proj), 'seed');
mkdirSync(seed, { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: seed });
const init = cli(seed, 'init', '--yes', '--name', 'card-fixture', '--description', 'A fictional project', '--platforms', 'claude');
if (init.status !== 0 || !existsSync(join(seed, '_dream_context', 'core'))) app.findings.push(`init failed: ${(init.stderr || init.stdout).slice(-300)}`);
spawnSync('cp', ['-Rn', `${join(seed, '_dream_context')}/`, join(app.proj, '_dream_context')]);
cli(app.proj, 'install-skill', '--platforms', 'claude');
if (!existsSync(join(app.proj, '_dream_context', 'core'))) app.findings.push('the scratch project has no brain core');

const SETTINGS = '/?vault=proj&page=settings';
const theme = (t) => () => `${app.ownerShell}\ntry { localStorage.setItem('dreamcontext-theme', ${JSON.stringify(t)}); localStorage.setItem('dreamcontext-phone-theme', ${JSON.stringify(t)}); } catch {}`;
const openMemory = async (page) => {
  await page.getByText('Memory search', { exact: true }).first().click({ timeout: 15_000 });
  await page.getByTestId('memory-version-card').or(page.getByText('Memory version')).first().waitFor({ timeout: 15_000 });
};
const expect = async (page, where, locator, what) => {
  const ok = await locator.first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
  if (!ok) app.findings.push(`${where}: ${what} is not on the page`);
};

try {
  for (const t of ['light', 'dark']) {
    await app.look(SETTINGS, async (page, w) => {
      await openMemory(page);
      await expect(page, `v1-${t}@${w.name}`, page.getByTestId('memory-version-move'), 'Move to V2');
    }, { name: `v1-${t}`, init: theme(t) });
    await app.look(SETTINGS, async (page, w) => {
      await openMemory(page);
      await page.getByTestId('memory-version-move').click();
      await expect(page, `confirm-${t}@${w.name}`, page.getByTestId('memory-version-confirm-move'), 'the confirmation');
    }, { name: `confirm-${t}`, init: theme(t) });
  }

  // The owner's press (first width presses; the second finds V2 already).
  await app.look(SETTINGS, async (page, w) => {
    await openMemory(page);
    const move = page.getByTestId('memory-version-move');
    if (await move.isVisible().catch(() => false)) {
      await move.click();
      await page.getByTestId('memory-version-confirm-move').click();
      // Moving…: shot the moment it shows (the move itself is quick).
      const moving = await page.getByText('Moving', { exact: false }).first().waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false);
      if (moving) {
        const file = join(app.shots, `moving-light-${w.name}.png`);
        await page.screenshot({ path: file });
        app.taken.push(file);
      } else app.findings.push(`moving@${w.name}: Moving… never showed after the press`);
    }
    await expect(page, `moved@${w.name}`, page.getByTestId('memory-version-open-chat').or(page.getByText('V2', { exact: true })), 'the V2 face');
    await page.waitForTimeout(1500);
  }, { name: 'moved-light', init: theme('light') });
  await app.look(SETTINGS, async (page) => { await openMemory(page); }, { name: 'moved-dark', init: theme('dark') });

  // The chat the move opened by itself, in the main window.
  await app.look('/?vault=proj', async (page) => { await page.waitForTimeout(3000); }, { name: 'main-after-move', init: theme('light') });

  // A V2 mark this app satisfies (requires = the app's own version): no bar, both widths and themes.
  const markPath = join(app.proj, '_dream_context', 'core', 'memory.json');
  const mark = JSON.parse(readFileSync(markPath, 'utf-8'));
  const own = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8')).version;
  writeFileSync(markPath, `${JSON.stringify({ ...mark, requires: own }, null, 2)}\n`);
  for (const t of ['light', 'dark']) {
    await app.look('/?vault=proj', async (page, w) => {
      await page.getByText('Chat', { exact: true }).first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      if (await page.getByTestId('requires-update-bar').count() > 0) app.findings.push(`nobar-${t}@${w.name}: the bar shows for a mark requiring ${own} on ${own}`);
    }, { name: `nobar-${t}`, init: theme(t) });
  }

  // The mark asks for a newer version than this app: the bar, and Update.
  writeFileSync(markPath, `${JSON.stringify({ ...mark, requires: '9.9.9' }, null, 2)}\n`);
  for (const t of ['light', 'dark']) {
    await app.look('/?vault=proj', async (page, w) => {
      await expect(page, `bar-${t}@${w.name}`, page.getByTestId('requires-update-bar'), 'the requires bar');
    }, { name: `bar-${t}`, init: theme(t) });
  }
  await app.look('/?vault=proj', async (page, w) => {
    await page.getByTestId('requires-update-go').first().click({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    await expect(page, `update@${w.name}`, page.getByText('Software update'), 'Settings › General › Software update');
  }, { name: 'bar-update', init: theme('light') });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
}
process.exit(await app.finish());
