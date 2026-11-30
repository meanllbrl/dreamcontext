#!/usr/bin/env node
/**
 * The echo adapter's chat process (plan gemini-esitlik C3 observation 2, W4 pin P4): it speaks the
 * chat's stream-json exactly like `dreamcontext t3-chat` does. User frames come in on stdin, one JSON
 * object per line; each is answered with a `system/init`, an `assistant` frame echoing its text and
 * a `result` frame (subtype success) on stdout. It runs no tool and reads no file.
 *
 *   node chat.mjs --policy <SurfacePolicy JSON> [--resume <session id>]
 *
 * The policy is core's, handed in by the adapter's `startChat`; it is only reported back (its
 * surface and run kind in the init frame), never widened or recomputed here.
 */
import { randomUUID } from 'node:crypto';

const at = (flag) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] ?? '' : ''; };
let policy = null;
try { policy = JSON.parse(at('--policy')); } catch { policy = null; }
const sessionId = at('--resume') || `echo-chat-${randomUUID()}`;
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

/** The text of a user frame: a string, or the text blocks of its content. */
function textOf(frame) {
  const c = frame?.message?.content ?? frame?.content ?? frame?.text ?? '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  return '';
}

let buf = '';
let turns = 0;
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let frame;
    try { frame = JSON.parse(line); } catch { continue; }
    if (frame?.type !== 'user') continue;
    turns += 1;
    const said = `Echo: ${textOf(frame)}`;
    out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'echo-big', cwd: process.cwd(), permissionMode: 'default', slash_commands: [], dc_policy: policy ? { surface: policy.surface, run: policy.run } : null });
    out({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', model: 'echo-big', content: [{ type: 'text', text: said }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, session_id: sessionId, num_turns: turns, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 } });
  }
});
process.stdin.on('end', () => process.exit(0));
