#!/usr/bin/env node
/**
 * The approval card names where a routine's result goes (the hashed `reply` and `post`).
 *
 *   npm run build:cli && dreamcontext builder heavy -- node scripts/verify/onay-post.mjs
 *
 * The real server (dist/), a real browser, the real CLI; `claude` is a scripted stand-in (no
 * tokens) whose reply carries the routine's `automation` card. The routine `nw-digest` is set up
 * from inside an agent session (CLAUDECODE=1), so it waits for the owner, then its file is given
 * `reply: telegram` and a `post:` list (a Telegram group and a Slack channel). Checks, at 390 and
 * 1440 px, light and dark:
 *   C1  the chat card has the "Results go to" row naming the Mac, Telegram, the group and the
 *       channel by kind and id (no live names in a scratch vault), never the raw key;
 *   no console errors, no failed requests (the harness collects them).
 */
import { chmodSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { cleanEnv } from './lib/super-scratch.mjs';

const SLUG = 'nw-digest';
const app = await openApp({ suite: 'onay-post', build: true });
const CLI = join(process.cwd(), 'dist', 'index.js');
const dc = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: app.proj, env: cleanEnv(app.home, extra), encoding: 'utf-8' });

const made = dc(['automations', 'create', SLUG, '--title', 'Northwind daily digest', '--days', 'daily', '--at', '18:00', '--new-member'], { CLAUDECODE: '1' });
if (made.status !== 0) { app.findings.push(`setup failed: ${(made.stderr || made.stdout).slice(0, 300)}`); process.exit(await app.finish()); }
const dir = join(app.proj, '_dream_context', 'automations');
const file = readdirSync(dir).map((f) => join(dir, f)).find((f) => f.endsWith(`${SLUG}.md`));
if (!file) { app.findings.push('setup: no manifest file'); process.exit(await app.finish()); }
const text = readFileSync(file, 'utf-8');
writeFileSync(file, text.replace(/^(title: .*)$/m, '$1\nreply: telegram\npost:\n  - tg-group:-1001234567890\n  - slack:C0123456789'));
const shown = dc(['automations', 'show', SLUG, '--json']);
if (!shown.stdout.includes('tg-group:-1001234567890')) app.findings.push(`setup: the post field did not land: ${shown.stdout.slice(0, 300)}`);

const F = '\\u0060\\u0060\\u0060';
const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    out({ type: 'system', subtype: 'init', session_id: 'verify-onay-post', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const card = '${F}dream-view\\n' + JSON.stringify({ type: 'automation', slug: '${SLUG}' }) + '\\n${F}';
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'The digest is set up.\\n\\n' + card }] }, parent_tool_use_id: null, session_id: 'verify-onay-post' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-onay-post' });
  }
});
`;
const bin = join(app.home, '.local', 'bin', 'claude');
writeFileSync(bin, STANDIN);
chmodSync(bin, 0o755);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

for (const theme of ['light', 'dark']) {
  await app.look('/?vault=proj', async (page, w) => {
    const vis = (sel) => page.locator(`${sel}:visible`);
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
    if (!(await page.locator('.agent-surface.expanded').count())) {
      for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
        if (await page.locator('.agent-surface.expanded').count()) break;
      }
    }
    if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    if (!(await until(async () => (await vis('.chat-cmp-input').count()) > 0, 20_000))) { app.findings.push(`${theme}@${w.name}: no composer`); return; }
    await vis('.chat-cmp-input').first().click();
    await vis('.chat-cmp-input').first().fill('Set up the daily digest');
    await page.keyboard.press('Enter');
    const card = page.locator('.chat-autocard[data-view-kind="automation"]').last();
    const goes = card.locator('[data-autocard-goes]');
    if (!(await until(async () => (await goes.count()) > 0, 20_000))) { app.findings.push(`${theme}@${w.name}: the card has no "Results go to" row`); return; }
    const row = await goes.innerText();
    for (const want of ['the Mac', 'your Telegram', 'Telegram group -1001234567890', 'Slack channel C0123456789']) {
      if (!row.includes(want)) app.findings.push(`${theme}@${w.name}: the row lacks "${want}": ${row}`);
    }
    if (/tg-group:|slack:/.test(row)) app.findings.push(`${theme}@${w.name}: the row shows a raw key: ${row}`);
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await card.screenshot({ path: join(app.shots, `card-${theme}-${w.name}.png`) });
  }, { name: `chat-${theme}`, init: () => `try { localStorage.setItem('dreamcontext-theme', '${theme}'); } catch {}` });
}

process.exit(await app.finish());
