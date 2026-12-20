#!/usr/bin/env node
/**
 * The learned card in his language, in the real app (Doc 2026-11-25, §4 c).
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/learned-card-tr.mjs
 *
 * A scratch vault holds three Turkish rules: one that replaced an older rule, one that replaced
 * an older rule and was undone, and one he said again (`--same`). A scripted `claude` stand-in
 * answers with their three learned cards. Checks, in light and dark, at 390 and 1440 px:
 *   1. the cards speak Turkish (his words are Turkish) while the rest of the app stays as it is;
 *   2. the replacing rule says "Eskisinin yerine geçti", never "Eskisi saklandı";
 *   3. the undone rule says only "Eskisi geri geldi", never also the replaced line;
 *   4. the rule said again says "Bu kural zaten vardı, sözün eklendi".
 */
import { chmodSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { distIndex } from './lib/measure.mjs';

const REPO = join(import.meta.dirname, '..', '..');
const app = await openApp({ suite: 'learned-card-tr', build: true });
const env = { ...process.env, HOME: app.home, DREAMCONTEXT_LEARN_JUDGE: '0' };
for (const k of Object.keys(env)) if (/^CLAUDE/.test(k)) delete env[k];
const dc = (...args) => {
  const r = spawnSync('node', [distIndex(REPO), ...args], { cwd: app.proj, env, encoding: 'utf-8' });
  const id = /LEARNED (\w{10})/.exec(r.stdout)?.[1] ?? '';
  if (r.status !== 0) app.findings.push(`seed: learn ${args.slice(0, 2).join(' ')} exited ${r.status}: ${(r.stdout + r.stderr).slice(0, 300)}`);
  return id;
};

const old1 = dc('learn', 'Yapılıp yayına gitmemiş iş bırakılmaz: biten her iş canlıya çıkana kadar takip edilir.', '--scope', 'project', '--paths', 'presentation/report', '--quote', 'yapılıp yayına gitmemiş iş bırakma, hepsini canlıya kadar takip et');
const repl = dc('learn', 'Biten her iş canlıya çıkana kadar takip edilir ve her sabah tek satırda bildirilir.', '--scope', 'project', '--replaces', old1, '--quote', 'artık biten işleri her sabah tek satırda bana da bildir');
const old2 = dc('learn', 'Müşteriye giden e-postada fiyat KDV hariç yazılır.', '--scope', 'project', '--paths', 'writing/email', '--quote', 'e-postada fiyatı KDV hariç yaz');
const undone = dc('learn', 'Müşteriye giden e-postada fiyat KDV dahil yazılır.', '--scope', 'project', '--replaces', old2, '--quote', 'e-postada fiyatı artık KDV dahil yaz');
spawnSync('node', [distIndex(REPO), 'learn', 'undo', undone], { cwd: app.proj, env, encoding: 'utf-8' });
const said = dc('learn', 'Gece 22\'den sonra hiçbir müşteriye mesaj atılmaz.', '--scope', 'project', '--paths', 'communication/team', '--quote', 'gece 22\'den sonra kimseye mesaj atma');
// His second word in other words (the same text with no transcript turn reads as a retry of the first call).
dc('learn', 'Saat 22\'den sonra müşteriye yazılmaz.', '--same', said, '--scope', 'project', '--quote', 'yine gece yazdın, 22\'den sonra yazma demiştim');
console.log(`seeded: replaced ${repl} (old ${old1}), undone ${undone} (old ${old2}), said again ${said}`);

const F = '\\u0060\\u0060\\u0060';
const cards = [repl, undone, said].map((id) => `${F}dream-view\\n${JSON.stringify({ type: 'learned', id }).replace(/"/g, '\\"')}\\n${F}`).join('\\n\\n');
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
    out({ type: 'system', subtype: 'init', session_id: 'verify-learned', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const reply = 'Kurallar:\\n\\n' + "${cards}";
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: reply }] }, parent_tool_use_id: null, session_id: 'verify-learned' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-learned' });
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
    await vis('.chat-cmp-input').first().fill('kuralları göster');
    await page.keyboard.press('Enter');
    const where = `${theme}@${w.name}`;
    if (!(await until(async () => (await page.locator('.chat-learnedcard[data-state]').count()) >= 3, 20_000))) { app.findings.push(`${where}: the three learned cards never drew`); return; }
    await page.waitForTimeout(800);
    // His "Tut" on the rule he said again: the card says "already there" only about a rule in force.
    const keep = page.locator('.chat-learnedcard').nth(2).getByRole('button', { name: 'Tut' });
    if (await keep.count()) { await keep.first().click(); await page.waitForTimeout(1500); }
    const text = async (id) => page.locator('.chat-learnedcard').filter({ hasText: '' }).nth(id).innerText();
    const [a, b, c] = [await text(0), await text(1), await text(2)];
    if (!/Eskisinin yerine geçti/.test(a) || /saklandı|kept/i.test(a)) app.findings.push(`${where}: replacing card reads: ${a.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (!/Eskisi geri geldi/.test(b) || /yerine geçti|Replaces|kept/i.test(b)) app.findings.push(`${where}: undone card reads: ${b.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (!/zaten vardı/.test(c)) app.findings.push(`${where}: said-again card reads: ${c.replace(/\n/g, ' / ').slice(0, 240)}`);
    console.log(`${where}\n  [1] ${a.replace(/\n/g, ' / ')}\n  [2] ${b.replace(/\n/g, ' / ')}\n  [3] ${c.replace(/\n/g, ' / ')}`);
    await page.locator('.chat-learnedcard').first().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
  }, { name: `learned-${theme}`, init: () => `try{localStorage.setItem('dreamcontext-theme','${theme}')}catch{}` });
}
process.exit(await app.finish());
