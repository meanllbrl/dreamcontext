#!/usr/bin/env node
/**
 * "Sesli konuş" typed in a chat makes the next replies arrive as voice and play by themselves,
 * until he asks for text (owner 2026-12-13: "ben yazsam da sen sesli konuş diyorsam sesli
 * konuşacaksın"). The real dashboard server, the real `/ws/agent-chat` route and the React chat
 * in Chromium, at 390 and 1440 px.
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/chat-voice-reply.mjs
 *
 * `claude` is a scripted stand-in (no tokens) that obeys the Spoken replies rule:
 *   - "sesli konuş"  -> `{"type":"voice","on":true}` view, then a `dream-voice` block, then text
 *   - any message    -> says REMINDED when the server's `<voice-replies>` block rode his message
 *                       (and answers with a voice block), NOREMIND when it did not
 *   - "yazıyla"      -> `{"type":"voice","on":false}` and plain text
 * Checks: the first answer's voice plays BY ITSELF (POST /api/agent/voice/summary with no tap,
 * stubbed: no voice key in the scratch HOME); the server reminds the agent on his next message;
 * after "yazıyla" there is no reminder and nothing plays; the switch line shows on, then off;
 * replayed cards in a second window never play by themselves.
 * Env: VOICE_SHOTS=<dir> writes a screenshot after the first spoken answer per width.
 */
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';

const app = await openApp({ suite: 'chat-voice-reply', build: true });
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
    const content = (o.message && o.message.content) || [];
    const all = (Array.isArray(content) ? content : [{ type: 'text', text: String(content) }]).filter((b) => b && b.type === 'text').map((b) => b.text).join('\\n');
    const his = (Array.isArray(content) ? content : [])[0]?.text || all;
    out({ type: 'system', subtype: 'init', session_id: 'verify-voice-reply', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
    const reminded = all.includes('<voice-replies>') ? 'REMINDED' : 'NOREMIND';
    const tag = (his.match(/#(\\w+)/) || [])[1] || 'x';
    let reply;
    if (/sesli konuş/i.test(his)) {
      reply = F + 'dream-view\\n{"type":"voice","on":true}\\n' + F + '\\n' + F + 'dream-voice Tamam\\nTamam, bundan sonra sana sesli cevap veriyorum. Yazıyla istersen söylemen yeterli.\\n' + F + '\\n\\nSesli yanıt açıldı ' + tag + ' ' + reminded + '.';
    } else if (/yazıyla/i.test(his)) {
      reply = F + 'dream-view\\n{"type":"voice","on":false}\\n' + F + '\\n\\nYazıyla devam ' + tag + ' ' + reminded + '.';
    } else if (reminded === 'REMINDED') {
      reply = F + 'dream-voice Durum\\nHer şey yolunda, testler yeşil.\\n' + F + '\\n\\nCevap ' + tag + ' ' + reminded + '.';
    } else {
      reply = 'Cevap ' + tag + ' ' + reminded + '.';
    }
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: reply }] }, parent_tool_use_id: null, session_id: 'verify-voice-reply' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-voice-reply' });
  }
});
`;
const bin = join(app.home, '.local', 'bin', 'claude');
writeFileSync(bin, STANDIN);
chmodSync(bin, 0o755);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
const OUT = process.env.VOICE_SHOTS || app.shots;

/** A short silent WAV: the stubbed speech (the scratch HOME has no voice key). */
function wav() {
  const n = 2400;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}

await app.look('/?vault=proj', async (page, w) => {
  let asked = 0;
  await page.route('**/api/agent/voice/summary/*/audio', (r) => { asked++; return r.fulfill({ status: 200, contentType: 'audio/wav', body: wav() }); });
  await page.route('**/api/agent/voice/summary', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: String(asked).padStart(32, '0'), ms: 100 }) }));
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
  await page.waitForTimeout(1500);
  // A replayed past (the second width may open the same chat) never plays by itself.
  if (asked !== 0) app.findings.push(`${w.name}: ${asked} replayed voice card(s) played by themselves on open`);

  const send = async (text, expect) => {
    await vis('.chat-cmp-input').first().click();
    await vis('.chat-cmp-input').first().fill(text);
    await page.keyboard.press('Enter');
    const ok = await until(async () => (await page.getByText(expect, { exact: false }).count()) > 0, 20_000);
    if (!ok) app.findings.push(`${w.name}: no answer containing "${expect}"`);
    await page.waitForTimeout(1500);
  };
  const t = w.name;

  // 1. He types it: the first answer's voice plays with no tap.
  await send(`Ben yazsam da sesli konuş #${t}1`, `Sesli yanıt açıldı ${t}1`);
  if (asked < 1) app.findings.push(`${w.name}: the first spoken answer did not play by itself`);
  const switchOn = await page.locator('[data-testid="chat-voice-switch"][data-on="true"]').count();
  if (switchOn < 1) app.findings.push(`${w.name}: no "spoken replies on" line`);
  await page.getByText(`Sesli yanıt açıldı ${t}1`, { exact: false }).first().scrollIntoViewIfNeeded().catch(() => {});
  await page.screenshot({ path: join(OUT, `voice-reply-on-${w.name}.png`) });

  // 2. His next typed message: the server reminds the agent, and that voice plays too.
  const before2 = asked;
  await send(`Nasıl gidiyor #${t}2`, `Cevap ${t}2`);
  if (!(await page.getByText(`Cevap ${t}2 REMINDED`, { exact: false }).count())) app.findings.push(`${w.name}: the server did not remind the agent on his next message`);
  if (asked <= before2) app.findings.push(`${w.name}: the second spoken answer did not play by itself`);

  // 3. "yazıyla": off. 4. The next message: no reminder, nothing plays.
  await send(`Artık yazıyla devam et #${t}3`, `Yazıyla devam ${t}3`);
  const before4 = asked;
  await send(`Son soru #${t}4`, `Cevap ${t}4`);
  if (!(await page.getByText(`Cevap ${t}4 NOREMIND`, { exact: false }).count())) app.findings.push(`${w.name}: the reminder kept riding after "yazıyla"`);
  if (asked !== before4) app.findings.push(`${w.name}: something played after "yazıyla"`);
  const switchOff = await page.locator('[data-testid="chat-voice-switch"][data-on="false"]').count();
  if (switchOff < 1) app.findings.push(`${w.name}: no "spoken replies off" line`);
  const over = await page.evaluate(() => [...document.querySelectorAll('.chat-voice, .chat-voice-switch')].some((e) => e.scrollWidth > e.clientWidth + 1));
  if (over) app.findings.push(`${w.name}: a voice card or line scrolls sideways`);
  await page.getByText(`Sesli yanıt açıldı ${t}1`, { exact: false }).first().scrollIntoViewIfNeeded().catch(() => {});
}, { name: 'voice-reply' });
process.exit(await app.finish());
