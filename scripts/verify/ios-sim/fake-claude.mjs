#!/usr/bin/env node
// Stand-in `claude -p --input-format stream-json` for the Simulator harness: every user message
// gets a long Turkish answer streamed in small pieces, and the turn is written to a real
// transcript (~/.claude/projects/<cwd key>/<session>.jsonl) so a reload resumes it.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const idAt = argv.findIndex((a) => a === '--resume' || a === '--session-id');
const SID = idAt >= 0 ? argv[idAt + 1] : randomUUID();
const DIR = join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(DIR, { recursive: true });
const FILE = join(DIR, `${SID}.jsonl`);
const record = (type, message) => appendFileSync(FILE, JSON.stringify({
  type, uuid: randomUUID(), timestamp: new Date().toISOString(), cwd: process.cwd(), sessionId: SID, version: '2.1.220', gitBranch: 'main', message,
}) + '\n');
const ANSWER = [
  'Haklısın, dinliyorum. Şimdiye kadar not aldıklarım:',
  '',
  '1. **Boşluk** hâlâ duruyor.',
  '2. **Gönderdiğin mesaj** yumuşak bir animasyonla yerine gitmiyor.',
  '3. **Gelen cevap akarken** ekran sarsılıyor.',
  '4. **Widget\'lar** yüklenmiyor, görünüşleri de kötü.',
  '',
  'İlk üçü telefon sohbetinin gönderme hissi için açılmış işte zaten vardı ve demek ki çözülmemiş. Sen bitirene kadar bir şey başlatmıyorum. Hepsini aldıktan sonra her birinin ortak kökünü bulup işe koyacağım.',
  '',
  'Kökü de belli: düzeltmeler masaüstü tarayıcıda denendi, iPhone\'da hiç denenmedi. Bu yüzden bu tur her şey Simulator\'da kayıtla doğrulanacak. Bir cümleye ayrıca cevap verebilmelisin.',
  '',
  'Son olarak: klavye kapanışı, mesaj menüsü ve paragraf seçimi aynı listede. Devam et, dinliyorum.',
].join('\n');
let buf = '';
let busy = Promise.resolve();
async function turn(said) {
  record('user', { role: 'user', content: [{ type: 'text', text: said }] });
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  await sleep(900);
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  const words = ANSWER.split(/(?<=\s)/);
  for (let i = 0; i < words.length; i += 2) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + 2).join('') } } });
    await sleep(70);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: ANSWER }] } });
  record('assistant', { role: 'assistant', content: [{ type: 'text', text: ANSWER }] });
  out({ type: 'result', subtype: 'success', is_error: false, result: ANSWER, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: SID });
}
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'));
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type === 'user') { const said = textOf(o.message); busy = busy.then(() => turn(said)); }
  }
});
process.stdin.on('end', () => busy.then(() => process.exit(0)));
