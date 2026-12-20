#!/usr/bin/env node
/**
 * The learned card of a rule on the person layer, in the real app (plan kural-yeri, AC E: the card
 * label "Your preference, in this project").
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/learned-card-person.mjs
 *
 * A scratch vault holds two rules learned with `--scope person` (his preference, this project only):
 * one in English, one in Turkish, and one project rule beside them. A scripted `claude` stand-in
 * answers with their three learned cards. Checks, in light and dark, at 390 and 1440 px:
 *   1. the English person rule reads "Your preference, in this project";
 *   2. the Turkish person rule reads "Sizin tercihiniz, bu projede";
 *   3. the project rule still reads "This project's rule", never the person label.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { distIndex } from './lib/measure.mjs';

const REPO = join(import.meta.dirname, '..', '..');
const app = await openApp({ suite: 'learned-card-person', build: true });
// His own shell, built from scratch: a session's DREAMCONTEXT_* / agent vars would make the seed an agent.
const env = { PATH: process.env.PATH, HOME: app.home, DREAMCONTEXT_LEARN_JUDGE: '0' };
// The person layer opens only for a roster person whose email this machine names (the person gate).
mkdirSync(join(app.proj, '_dream_context', 'people'), { recursive: true });
writeFileSync(join(app.proj, '_dream_context', 'people', 'people.json'), JSON.stringify({
  version: 1, people: { 'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' } },
}));
mkdirSync(join(app.home, '.dreamcontext', 'me'), { recursive: true, mode: 0o700 });
writeFileSync(join(app.home, '.dreamcontext', 'me', 'me.json'), `${JSON.stringify({ emails: ['ayla@orchard.test'] }, null, 2)}\n`, { mode: 0o600 });
const dc = (...args) => {
  const r = spawnSync('node', [distIndex(REPO), ...args], { cwd: app.proj, env, encoding: 'utf-8' });
  const id = /LEARNED (\w{10})/.exec(r.stdout)?.[1] ?? '';
  if (r.status !== 0 || !id) app.findings.push(`seed: learn ${args.slice(0, 3).join(' ')} exited ${r.status}: ${(r.stdout + r.stderr).slice(0, 300)}`);
  return id;
};

const en = dc('learn', 'Show design proposals as pictures, never as a written description.', '--scope', 'person', '--paths', 'design/ui', '--quote', 'show me design ideas as pictures, do not describe them');
const tr = dc('learn', 'Cevaplar kısa olur, önce sonuç söylenir.', '--scope', 'person', '--paths', 'communication/owner', '--quote', 'kısa yaz, önce sonucu söyle');
const proj = dc('learn', 'Every release note names the version first.', '--scope', 'project', '--paths', 'writing/docs', '--quote', 'release notes start with the version');
console.log(`seeded: person en ${en}, person tr ${tr}, project ${proj}`);

const F = '\\u0060\\u0060\\u0060';
const cards = [en, tr, proj].map((id) => `${F}dream-view\\n${JSON.stringify({ type: 'learned', id }).replace(/"/g, '\\"')}\\n${F}`).join('\\n\\n');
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
    out({ type: 'system', subtype: 'init', session_id: 'verify-learned-person', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const reply = 'Rules:\\n\\n' + "${cards}";
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: reply }] }, parent_tool_use_id: null, session_id: 'verify-learned-person' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-learned-person' });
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
    if (!(await until(async () => (await vis('.chat-cmp-input').count()) > 0, 20_000))) { app.findings.push(`${theme}@${w.name}: no composer`); return; }
    await vis('.chat-cmp-input').first().fill('show the rules');
    await page.keyboard.press('Enter');
    const where = `${theme}@${w.name}`;
    if (!(await until(async () => (await page.locator('.chat-learnedcard[data-state]').count()) >= 3, 20_000))) { app.findings.push(`${where}: the three learned cards never drew`); return; }
    await page.waitForTimeout(800);
    const text = async (i) => page.locator('.chat-learnedcard').nth(i).innerText();
    const [a, b, c] = [await text(0), await text(1), await text(2)];
    if (!/Your preference, in this project/.test(a)) app.findings.push(`${where}: English person card reads: ${a.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (!/Sizin tercihiniz, bu projede/.test(b)) app.findings.push(`${where}: Turkish person card reads: ${b.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (!/This project's rule/.test(c) || /Your preference/.test(c)) app.findings.push(`${where}: project card reads: ${c.replace(/\n/g, ' / ').slice(0, 240)}`);
    console.log(`${where}\n  [1] ${a.replace(/\n/g, ' / ')}\n  [2] ${b.replace(/\n/g, ' / ')}\n  [3] ${c.replace(/\n/g, ' / ')}`);
    await page.locator('.chat-learnedcard').first().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
  }, { name: `learned-person-${theme}`, init: () => `try{localStorage.setItem('dreamcontext-theme','${theme}')}catch{}` });
}
process.exit(await app.finish());
