#!/usr/bin/env node
/**
 * The rule card and the change card in the real app (plan kural-oneri-kok W2, AC-B1 B2 B4).
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/learned-change-card.mjs
 *
 * A scratch vault holds two Turkish project rules: one waiting for his word (proposed) and one an
 * agent improved with `learn edit` (its receipt names the change's eid). A scripted `claude`
 * stand-in answers with both cards. Checks, in light and dark, at 390 and 1440 px (DC_VERIFY_DESKTOP
 * for the reference width):
 *   1. the rule card leads with the whole rule text, no cut headline; scope and "Önerildi" on top;
 *      his words folded under "Senin sözün"; Tut and Bırak;
 *   2. the change card says "Güncellendi", draws − old / + new with the changed words marked, the
 *      "Neden:" line, his words folded, and Geri al;
 * then, once: Geri al on the change card puts back that edit only (the card says it was undone and
 * the rule stays in force).
 */
import { chmodSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { distIndex } from './lib/measure.mjs';

const REPO = join(import.meta.dirname, '..', '..');
const app = await openApp({ suite: 'learned-change-card', build: true });
// His own shell, built from scratch: a session's DREAMCONTEXT_* / agent vars would make the seed an agent.
const env = { PATH: process.env.PATH, HOME: app.home, DREAMCONTEXT_LEARN_JUDGE: '0' };
const run = (...args) => spawnSync('node', [distIndex(REPO), ...args], { cwd: app.proj, env, encoding: 'utf-8' });
const dc = (...args) => {
  const r = run(...args);
  if (r.status !== 0) app.findings.push(`seed: learn ${args.slice(0, 2).join(' ')} exited ${r.status}: ${(r.stdout + r.stderr).slice(0, 300)}`);
  return r.stdout;
};

const WAIT_TEXT = 'Hocaya giden taslakta sonraya bırakan söz olmaz: önce bakılır, cevap taslağa yazılır.';
const waitId = /LEARNED (\w{10})/.exec(dc('learn', WAIT_TEXT, '--scope', 'project', '--paths', 'writing/email', '--quote', 'hayır hocaya şuna bakıp yazayım deme zaten önce bak sonra draft ver'))?.[1] ?? '';
// His shell with no conversation turn: the rule waits for his Tut (proposed), as the card needs.

const OLD = 'Soru kartları azalsın: ajan karar verebildiği yerde soru kartı açmaz, kararı verir ve söyler.';
const NEW = 'Soru kartları azalsın: ajan karar verebildiği yerde soru kartı açmaz, kararı verir ve söyler; kart yalnız işi gerçekten durduran karar için.';
const ruleId = /LEARNED (\w{10})/.exec(dc('learn', OLD, '--scope', 'project', '--paths', 'communication/question', '--quote', 'soru kartları azalsın, karar verebildiğin yerde sen ver'))?.[1] ?? '';
// His shell with no conversation turn stores a rule waiting for his Tut; this one is in force.
dc('learn', 'keep', ruleId);
const base = /^\s+base (\w{12})/m.exec(dc('learn', 'show', ruleId))?.[1] ?? '';
const edited = dc('learn', 'edit', ruleId, '--text', NEW, '--headline', 'Soru kartı yalnız işi durduran kararda', '--base', base,
  '--quote', 'kart sadece işi gerçekten durduran kararda gelsin', '--why', 'sözün bu kurala bir sınır ekledi, yeni kural açılmadı');
const eid = /LEARNED \w{10} edited \w+ (\w{12})/.exec(edited)?.[1] ?? '';
if (!waitId || !ruleId || !eid) app.findings.push(`seed: ids wait=${waitId} rule=${ruleId} eid=${eid}: ${edited.slice(0, 300)}`);
console.log(`seeded: proposed ${waitId}, edited ${ruleId} change ${eid}`);

const F = '\\u0060\\u0060\\u0060';
const block = (o) => `${F}dream-view\\n${JSON.stringify(o).replace(/"/g, '\\"')}\\n${F}`;
const cards = [block({ type: 'learned', id: waitId }), block({ type: 'learned', id: ruleId, eid })].join('\\n\\n');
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
    out({ type: 'system', subtype: 'init', session_id: 'verify-change', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const reply = 'Kurallar:\\n\\n' + "${cards}";
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: reply }] }, parent_tool_use_id: null, session_id: 'verify-change' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-change' });
  }
});
`;
const bin = join(app.home, '.local', 'bin', 'claude');
writeFileSync(bin, STANDIN);
chmodSync(bin, 0o755);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

/** Open the chat, ask, wait for both cards; false when they never drew. */
async function openCards(page, where) {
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
  if (!(await until(async () => (await vis('.chat-cmp-input').count()) > 0, 20_000))) { app.findings.push(`${where}: no composer`); return false; }
  await vis('.chat-cmp-input').first().fill('kuralları göster');
  await page.keyboard.press('Enter');
  if (!(await until(async () => (await page.locator('.chat-learnedcard[data-state]').count()) >= 2, 20_000))) { app.findings.push(`${where}: the two learned cards never drew`); return false; }
  await page.waitForTimeout(800);
  return true;
}

for (const theme of ['light', 'dark']) {
  await app.look('/?vault=proj', async (page, w) => {
    const where = `${theme}@${w.name}`;
    if (!(await openCards(page, where))) return;
    const rule = page.locator('.chat-learnedcard').nth(0);
    const change = page.locator('.chat-learnedcard').nth(1);
    const a = await rule.innerText();
    const b = await change.innerText();
    if (!(await rule.locator('.chat-learnedcard-rule').innerText()).includes(WAIT_TEXT)) app.findings.push(`${where}: rule card does not lead with the whole rule: ${a.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (!/Önerildi/.test(a) || !/Bu projenin kuralı/.test(a) || !/Senin sözün/.test(a) || !/Tut/.test(a) || !/Bırak/.test(a)) app.findings.push(`${where}: rule card reads: ${a.replace(/\n/g, ' / ').slice(0, 240)}`);
    if (await rule.locator('details[open]').count()) app.findings.push(`${where}: his words are not folded`);
    if (!/Güncellendi/.test(b) || !/Neden: sözün bu kurala/.test(b) || !/Geri al/.test(b)) app.findings.push(`${where}: change card reads: ${b.replace(/\n/g, ' / ').slice(0, 240)}`);
    if ((await change.locator('.chat-learnedcard-diffrow').count()) !== 2) app.findings.push(`${where}: change card has no old/new rows`);
    const marked = await change.locator('[data-side="to"] .chat-learnedcard-mark').allInnerTexts();
    if (!marked.join(' ').includes('kart yalnız işi gerçekten durduran karar için.')) app.findings.push(`${where}: the added words are not marked: ${marked.join(' | ')}`);
    // His words open on a tap.
    await rule.locator('summary').click();
    await page.waitForTimeout(200);
    if (!(await rule.locator('details[open] .chat-learnedcard-quote').count())) app.findings.push(`${where}: his words do not open`);
    console.log(`${where}\n  [rule] ${a.replace(/\n/g, ' / ')}\n  [change] ${b.replace(/\n/g, ' / ')}`);
    await rule.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
  }, { name: `learned-change-${theme}`, init: () => `try{localStorage.setItem('dreamcontext-theme','${theme}')}catch{}` });
}

// Geri al once: that edit only goes back; the rule stays in force.
let reverted = false;
await app.look('/?vault=proj', async (page, w) => {
  if (reverted) return;
  const where = `revert@${w.name}`;
  if (!(await openCards(page, where))) return;
  const change = page.locator('.chat-learnedcard').nth(1);
  await change.getByRole('button', { name: 'Geri al' }).click();
  if (!(await until(async () => /geri alındı/i.test(await change.innerText()), 10_000))) { app.findings.push(`${where}: Geri al did not answer: ${(await change.innerText()).replace(/\n/g, ' / ')}`); return; }
  reverted = true;
  const shown = JSON.parse(run('learn', 'show', ruleId, '--json').stdout || '{}');
  const rule = shown.rule ?? shown;
  if (rule.status !== 'active' || rule.text !== OLD) app.findings.push(`${where}: after Geri al the rule is ${rule.status} "${rule.text}"`);
  console.log(`${where}: ${(await change.innerText()).replace(/\n/g, ' / ')}`);
}, { name: 'learned-change-revert', init: () => `try{localStorage.setItem('dreamcontext-theme','light')}catch{}` });
process.exit(await app.finish());
