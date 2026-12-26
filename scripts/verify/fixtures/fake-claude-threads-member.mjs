#!/usr/bin/env node
/**
 * A stand-in `claude` for scripts/verify/threads-channel-member.mjs: a member's own Super chat that
 * answers every thread job it is given through the real CLI (`threads reply`), so the whole path is
 * the product's own but the model. Deterministic, no network, no tokens. Each frame it receives is
 * kept in $HOME/frames.ndjson.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HOME = process.env.HOME ?? '/tmp';
const keep = (o) => appendFileSync(join(HOME, 'frames.ndjson'), `${JSON.stringify({ pid: process.pid, ...o })}\n`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sid = process.argv[process.argv.indexOf('--session-id') + 1] ?? `verify-member-${process.pid}`;
let n = 0;

function turn(text) {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-6', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
  const ref = /proj:(?:_owner|trinity):\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(text)?.[0];
  if (ref) {
    n += 1;
    const said = /slow/.test(text) && !/The owner \(|Trinity[^\n]*\): /.test(text)
      ? 'The bar redraws on every scroll. **I can fix it today**, about an hour of work.'
      : 'On it. I start with the redraw, then the tablet, as we said above.';
    const r = spawnSync('npx', ['tsx', join(REPO, 'src', 'cli', 'index.ts'), 'threads', 'reply', ref, said], { env: process.env, encoding: 'utf-8', timeout: 90_000 });
    keep({ replied: ref, status: r.status, out: `${r.stdout}${r.stderr}`.slice(0, 600) });
  }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Answered in the thread.' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Answered in the thread.', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
}

let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = o.message?.content ?? [];
    const text = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    keep({ text });
    turn(text);
  }
});
process.stdin.on('end', () => process.exit(0));
