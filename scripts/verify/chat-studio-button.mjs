#!/usr/bin/env node
/**
 * The agent points the owner to a Studio asset, in the real app (task studio-ajan-farkindalik).
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/chat-studio-button.mjs
 *
 * The real server (dist/), the real `/ws/agent-chat`, a real browser; `claude` is a scripted
 * stand-in (no tokens) that answers as studio.md tells an agent to: the asset's name and version,
 * and a `studio` button. A scratch vault holds one Studio video with two renders, registered
 * through the CLI an agent uses. Checks:
 *   1. the reply draws the button (`data-action="studio"`), titled with the asset slug;
 *   2. its click opens Studio on that asset: the asset page, its title, its newest render (r2);
 * Screenshots at 390 and 1440 px (the reply, then the asset page); console errors and failed
 * requests are findings.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const app = await openApp({ suite: 'chat-studio-button', build: true });
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'index.js');
const env = { ...process.env, HOME: app.home, DREAMCONTEXT_DESKTOP: '1' };
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: app.proj, env, encoding: 'utf-8' });

// ── one Studio video, two renders (made locally, nothing paid) ──
const media = join(app.home, 'media');
mkdirSync(media, { recursive: true });
const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';
for (const [n, c] of [[1, '0x1e90ff'], [2, '0x00ffaa']]) {
  spawnSync(FFMPEG, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0a1f5c:s=540x960:d=2', '-vf', `drawbox=x=50:y=300:w=440:h=300:color=${c}@0.9:t=fill`, '-r', '30', '-pix_fmt', 'yuv420p', join(media, `r${n}.mp4`)]);
}
const add = dc('studio', 'add', 'Mavi terminal videosu', '--kind', 'video', '--import', join(media, 'r1.mp4'), '--tags', 'terminal,mavi');
const ver = dc('studio', 'version', 'add', 'mavi-terminal-videosu', join(media, 'r2.mp4'));
if (add.status !== 0 || ver.status !== 0) app.findings.push(`seed: studio add/version failed: ${add.stderr}${ver.stderr}`);

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const F = '\\u0060\\u0060\\u0060';
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    out({ type: 'system', subtype: 'init', session_id: 'verify-studio', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const reply = 'Buldum: Studio\\'da **Mavi terminal videosu**, en yeni hali r2.\\n\\n' + F + 'dream-actions\\n' + JSON.stringify([{ label: 'Studio\\'da aç', action: 'studio', id: 'mavi-terminal-videosu' }]) + '\\n' + F;
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: reply }] }, parent_tool_use_id: null, session_id: 'verify-studio' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-studio' });
  }
});
`;
const bin = join(app.home, '.local', 'bin', 'claude');
writeFileSync(bin, STANDIN);
chmodSync(bin, 0o755);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

await app.look('/?vault=proj', async (page, w) => {
  const vis = (sel) => page.locator(`${sel}:visible`);
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
      if (await page.locator('.agent-surface.expanded').count()) break;
    }
  }
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  if (!(await until(async () => (await vis('.chat-cmp-input').count()) > 0, 20_000))) { app.findings.push(`${w.name}: no composer`); return; }
  await vis('.chat-cmp-input').first().click();
  await vis('.chat-cmp-input').first().fill('geçen haftaki mavi terminal videosu nerede?');
  await page.keyboard.press('Enter');
  const btn = page.locator('.chat-action-btn[data-action="studio"]:visible').first();
  if (!(await until(async () => (await btn.count()) > 0, 20_000))) { app.findings.push(`${w.name}: the reply drew no studio button`); return; }
  if ((await btn.getAttribute('title')) !== 'mavi-terminal-videosu') app.findings.push(`${w.name}: the button's target is ${await btn.getAttribute('title')}`);
  await btn.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(app.shots, `${w.name}-1-reply.png`) });
  await btn.click();
  // At 390 px the asset's title is the picked option of the crumb's <select>, not visible text.
  const titled = () => page.evaluate((name) => document.body.innerText.includes(name)
    || [...document.querySelectorAll('select')].some((s) => s.offsetParent && s.selectedOptions[0]?.textContent?.includes(name)), 'Mavi terminal videosu');
  const opened = await until(async () => (await titled()) && (await page.locator('.agent-surface.expanded').count()) === 0, 15_000);
  if (!opened) app.findings.push(`${w.name}: the click did not land on the asset in Studio`);
  if (!(await until(async () => (await page.getByText(/\br2\b/).locator('visible=true').count()) > 0, 8_000))) app.findings.push(`${w.name}: the asset page does not show its newest render r2`);
  await page.waitForTimeout(800);
}, { name: 'asset' });

process.exit(await app.finish());
