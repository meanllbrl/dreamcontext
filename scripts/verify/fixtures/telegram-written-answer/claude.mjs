#!/usr/bin/env node
/**
 * Stand-in for `claude` in the fake HOME of scripts/verify/written-answer-telegram.mjs: a minimal
 * stream-json Super. A turn naming GO-ASK runs `dreamcontext super ask`; a turn carrying a
 * `<super-ask-still-open items=...>` block reads his words against it: ABOUT-ELSE runs
 * `queue keep`, anything else `queue answer <item> "<his words>"`. Everything it did is appended to
 * $HOME/.verify/turns.ndjson, and each turn is answered in one text line (it reaches Telegram).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const V = path.join(process.env.HOME || '', '.verify');
const CLI = process.env.WA_CLI;
const argv = process.argv.slice(2);
fs.mkdirSync(V, { recursive: true });
if (argv[0] === '--version' || argv[0] === '-v') { process.stdout.write('2.1.300 (Claude Code)\n'); process.exit(0); }
if (argv[0] === 'auth') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' })); process.exit(0); }
if (!argv.includes('--input-format')) process.exit(0);

const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const session = at('--resume') || at('--session-id') || 'verify';
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const log = (o) => fs.appendFileSync(path.join(V, 'turns.ndjson'), `${JSON.stringify({ at: Date.now(), ...o })}\n`);
const cli = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  return { args: args.join(' '), status: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim().slice(0, 400) };
};
out({ type: 'system', subtype: 'init', session_id: session, tools: [], mcp_servers: [], model: 'fake', permissionMode: at('--permission-mode') || 'default' });
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n') : '');
let chain = Promise.resolve();
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const full = textOf(o.message?.content).replace(/[-][0-9a-z]{6}[-]/g, '');
    const said = full.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('<')) || '';
    chain = chain.then(() => {
      let reply = 'ok';
      const did = [];
      const still = full.match(/<super-ask-still-open items=([^ >]+)/);
      if (said.startsWith('[super')) reply = 'ok';
      else if (said.includes('GO-ASK')) { did.push(cli('super', 'ask', 'Ship the login fix now?', '--options', 'Ship it|Wait')); reply = 'Ship the login fix now?'; }
      else if (still) {
        const keep = /ABOUT-ELSE/.test(said);
        for (const item of still[1].split(',')) did.push(keep ? cli('super', 'queue', 'keep', item) : cli('super', 'queue', 'answer', item, said));
        reply = keep ? 'It is sunny. Your question stays open.' : 'Got it, closed your question.';
      }
      log({ session, said, via: /via="telegram"/.test(full) ? 'telegram' : 'other', stillOpen: !!still, did });
      out({ type: 'assistant', parent_tool_use_id: null, session_id: session, message: { id: `m${Date.now()}`, role: 'assistant', content: [{ type: 'text', text: reply }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: session, duration_ms: 5, num_turns: 1 });
    });
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
