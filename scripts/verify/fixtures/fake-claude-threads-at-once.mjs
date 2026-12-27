#!/usr/bin/env node
/**
 * A stand-in `claude` for scripts/verify/threads-answers-at-once.mjs: a member's Super chat whose turn
 * takes a while, as a real one does. A message that asks something is answered under the post through
 * the real CLI, by its own job id; any other is work it "gives a child", so the turn ends unanswered.
 * Deterministic, no network, no tokens. Each frame it receives is kept in $HOME/frames.ndjson.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HOME = process.env.HOME ?? '/tmp';
const TURN_MS = 9_000;
const keep = (o) => appendFileSync(join(HOME, 'frames.ndjson'), `${JSON.stringify({ pid: process.pid, ...o })}\n`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sid = process.argv[process.argv.indexOf('--session-id') + 1] ?? `verify-at-once-${process.pid}`;

async function turn(text) {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-6', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
  const job = /event=thread-job ref=(\S+) handoff=(\S+)/.exec(text);
  if (job) {
    await new Promise((r) => setTimeout(r, TURN_MS));
    if (/<owner-relay[^>]*>[\s\S]*\?[\s\S]*<\/owner-relay>/.test(text)) {
      const r = spawnSync('npx', ['tsx', join(REPO, 'src', 'cli', 'index.ts'), 'threads', 'reply', job[1], '--job', job[2], 'Yes, the tablet gets the same fix. Both jobs still run.'], { env: process.env, encoding: 'utf-8', timeout: 90_000 });
      keep({ replied: job[2], status: r.status, out: `${r.stdout}${r.stderr}`.slice(0, 600) });
    }
  }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done with this turn.' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Done with this turn.', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
}

let buf = '';
let line = Promise.resolve();
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const raw = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(raw); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = o.message?.content ?? [];
    const text = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    keep({ text });
    line = line.then(() => turn(text));
  }
});
process.stdin.on('end', () => process.exit(0));
