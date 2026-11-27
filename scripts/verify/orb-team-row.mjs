#!/usr/bin/env node
/**
 * AC1 (task: yükleniyor animasyonu orb), the AI Team conversation: its working row (TeamConversation
 * WorkingRow, Chat's WorkingIndicator) wears the searching orb. That conversation is reachable only
 * in an app's embedded team screen (pages/AiTeamPage.tsx, view `team`; the embedded chat is the
 * real Chat), so this opens the REAL embed gateway like
 * apps-embed.mjs, sends one message to a member whose stand-in `claude` stays at work 40 s, and at
 * 390 and 1440 px, light and dark, checks the orb is drawn, the row grew at most 4 px for it, the
 * orb sits on the label's middle line and wears the theme's ink. Screenshots go to VERIFY_SHOTS
 * (default tmp/verify/orb-team). Needs a build.
 *
 *   dreamcontext builder heavy -- node scripts/verify/orb-team-row.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.env.VERIFY_SHOTS || join(REPO, 'tmp', 'verify', 'orb-team');
mkdirSync(SHOTS, { recursive: true });
// A member at work: the stand-in answers nothing for 40 s, so the working row stays up.
const standin = join(tmpdir(), `dc-orb-team-claude-${process.pid}`);
writeFileSync(standin, '#!/bin/sh\nsleep 40\nexit 0\n');
chmodSync(standin, 0o755);

const app = await openApp({ suite: 'orb-team-row', build: true, desktop: true, claude: standin });
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const cli = (...args) => {
  const r = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), ...args], { cwd: app.proj, env: { ...hostEnv, HOME: app.home }, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`dreamcontext ${args.join(' ')} failed: ${(r.stdout + r.stderr).slice(-300)}`);
};
async function windowUrl() {
  const file = JSON.parse(readFileSync(join(app.home, '.dreamcontext', 'desktop-server.json'), 'utf-8'));
  const r = await fetch(`${app.base}/api/apps/launch-window`, {
    method: 'POST',
    headers: { authorization: `Bearer ${file.launchToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectRoot: realpathSync(app.proj), slug: 'demo' }),
  });
  if (!r.ok) throw new Error(`launch-window ${r.status}: ${await r.text()}`);
  return (await r.json()).url;
}
async function frameOf(page, path) {
  await page.evaluate((src) => {
    document.body.innerHTML = '';
    document.body.style.margin = '0';
    const f = document.createElement('iframe');
    f.src = src;
    f.style.cssText = 'border:0;width:100vw;height:100vh;display:block';
    document.body.append(f);
  }, path);
  await page.waitForTimeout(2500);
  return page.frames().find((f) => f !== page.mainFrame());
}

let checks = 0;
const ok = (where, label, cond, detail) => {
  checks += 1;
  if (cond) console.log(`  ✓ ${where}: ${label}`);
  else { app.findings.push(`${where}: ${label}${detail ? ` ${detail}` : ''}`); console.log(`  ✗ ${where}: ${label}${detail ? `\n      ${detail}` : ''}`); }
};

try {
  cli('apps', 'new', 'demo', '--name', 'Demo Ads');
  cli('agents', 'create', 'ua', '--title', 'UA Manager', '--prompt', 'Run the ads.');
  for (const theme of ['light', 'dark']) {
    await app.look('/?vault=proj', async (page, w) => {
      const where = `${theme}-${w.width}`;
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(await windowUrl(), { waitUntil: 'domcontentloaded' });
      const f = await frameOf(page, '/__dc/embed/team');
      if (!f) { ok(where, 'the embedded chat has a frame', false); return; }
      // The frame follows the owner's theme; set it the way the app does, so both inks are seen.
      await f.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      // A phone draws the member list first; the conversation is one tap away.
      if (w.width < 600) await f.getByText('UA Manager').first().click({ timeout: 5_000 }).catch(() => {});
      const box = f.locator('.aiteam-convo textarea, .aiteam-convo [contenteditable="true"]').first();
      await box.fill('how are the ads doing');
      await box.press('Enter');
      const seen = await f.locator('.aiteam-working .dc-orb-strip--searching').first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
      ok(where, 'the working row shows the searching orb', seen);
      if (!seen) return;
      await page.waitForTimeout(1200);
      const m = await f.evaluate(() => {
        const row = document.querySelector('.aiteam-working');
        const pill = row?.querySelector('.chat-working');
        const orb = row?.querySelector('.dc-orb');
        const strip = row?.querySelector('.dc-orb-strip');
        if (!row || !pill || !orb || !strip) return null;
        const h = pill.getBoundingClientRect().height;
        orb.style.display = 'none';
        const bare = pill.getBoundingClientRect().height;
        orb.style.display = '';
        const bg = getComputedStyle(strip).backgroundImage;
        const o = orb.getBoundingClientRect();
        const text = [...pill.querySelectorAll('span, b, strong')].find((e) => !e.closest('.dc-orb') && e.textContent.trim() && e.getBoundingClientRect().height > 0);
        const tr = text?.getBoundingClientRect();
        return { h, bare, ink: /-dark[.-]/.test(bg) ? 'dark' : /-light[.-]/.test(bg) ? 'light' : bg, label: pill.textContent.slice(0, 60),
          orbMid: Math.round(o.top + o.height / 2), textMid: tr ? Math.round(tr.top + tr.height / 2) : null };
      });
      ok(where, 'the pill grows by at most 4 px for the orb', m && m.h - m.bare <= 4, JSON.stringify(m));
      ok(where, "the orb sits on the label's middle line (within 2 px)", m && m.textMid !== null && Math.abs(m.orbMid - m.textMid) <= 2, JSON.stringify(m));
      ok(where, `the orb uses the ${theme} ink`, m && m.ink === theme, JSON.stringify(m));
      await page.screenshot({ path: join(SHOTS, `orb-team-${where}.png`) });
      await f.locator('.aiteam-working').first().screenshot({ path: join(SHOTS, `orb-team-${where}-zoom.png`) }).catch(() => {});
    }, { name: `orb-team-${theme}` });
  }
  // /api/super/first-read is owner-key only: a plain browser gets 403 from the Super stage's probe. Not the orb's.
  app.findings.splice(0, app.findings.length, ...app.findings.filter((x) => !/ 403: \/api\/super\/first-read$/.test(x) && !/ console: Failed to load resource: the server responded with a status of 403 \(Forbidden\)$/.test(x)));
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
console.log(`orb-team-row: ${checks} checks, shots in ${SHOTS}`);
process.exit(await app.finish());
