#!/usr/bin/env node
/**
 * A stand-in `claude` for the board chat's browser check (scripts/verify/wb-board-chat.mjs), two
 * roles in one file:
 *   - a quick edit (`--json-schema` in argv): its `-p` message is appended to
 *     $HOME/quick-messages.ndjson (so the check can read the thread the server sent), then
 *     fake-claude-quick.mjs answers it, unchanged;
 *   - a chat (stream-json on stdin, the Super or a child): the scripted stand-in of
 *     super-dock.mjs / whiteboard-super-field.mjs, recording every user frame it receives in
 *     $HOME/frames.ndjson and its reports in $HOME/reports.ndjson. "SUPER-WORK" keeps the Super's
 *     turn going 9 s (its purple dot stays on the board meanwhile).
 * Deterministic, no network, no tokens. HOME is the check's fake HOME.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME ?? '/tmp';
const argv = process.argv.slice(2);

if (argv.includes('--json-schema')) {
  const msg = argv[argv.indexOf('-p') + 1] ?? '';
  appendFileSync(join(HOME, 'quick-messages.ndjson'), `${JSON.stringify({ t: Date.now(), msg })}\n`);
  await import('./fake-claude-quick.mjs');
} else {
  const CLI = join(HERE, '..', '..', '..', 'dist', 'index.js');
  const FRAMES = join(HOME, 'frames.ndjson');
  const REPORTS = join(HOME, 'reports.ndjson');
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
  let brief = '';
  try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch { /* none */ }
  const role = /(^|\n)# Mode: Super Agent\s*\n/.test(brief) ? 'super' : 'child';
  const sid = `verify-board-chat-${process.pid}`;
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
    let json = null; try { json = JSON.parse(r.stdout || r.stderr); } catch { /* not json */ }
    return { status: r.status, json };
  };
  const report = (o) => appendFileSync(REPORTS, `${JSON.stringify({ role, pid: process.pid, t: Date.now(), ...o })}\n`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const superTurn = async (text) => {
    if (text.startsWith('[super handover]')) { report({ kind: 'handover', children: Object.keys(cli('super', 'state').json?.children ?? {}) }); return 'arranged'; }
    if (text.startsWith('[super event')) return 'noted';
    if (text.includes('SUPER-WORK')) { report({ kind: 'board', text }); await sleep(9000); return 'Done on the board.'; }
    report({ kind: 'owner', text });
    return 'ok';
  };
  let running = false;
  let chain = Promise.resolve();
  const turn = async (blocks) => {
    out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
    let said = 'ok';
    try { said = role === 'super' ? await superTurn(blocks[0] ?? '') : 'ok'; } catch (e) { said = `error ${e}`; }
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
    report({ kind: 'turn-end', said });
  };
  let buf = '';
  process.stdin.on('data', (c) => {
    buf += c.toString('utf-8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
      if (o.type !== 'user') continue;
      const content = (o.message && o.message.content) || [];
      const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
      if (!blocks.length) continue;
      appendFileSync(FRAMES, `${JSON.stringify({ role, pid: process.pid, t: Date.now(), blocks, folded: running })}\n`);
      if (running) continue;
      running = true;
      chain = chain.then(() => turn(blocks)).finally(() => { running = false; });
    }
  });
  process.stdin.on('end', () => chain.then(() => process.exit(0)));
}
