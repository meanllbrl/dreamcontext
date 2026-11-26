#!/usr/bin/env node
// The public slice's `claude` (plan hafiza-en-iyi D11, C8): installed first on PATH as an extensionless
// `claude` by hook-env.ts installBin, so every model call a measured hook makes lands here. It never
// reaches a network or a model. It answers the recall judge from the case's fixture and records each
// call as a ShimRecord line (scripts/memory-eval/bench/schema.ts), so the test can read what the
// judge was shown.
//
// Environment, set by the test through hookEnv's `extra` (none is a DREAMCONTEXT_ variable, so the
// product's judge env, which drops those, still passes them on):
//   MEMORY_GATE_STUB_LOG    the JSONL file one record per call is appended to (required: no log, exit 3)
//   MEMORY_GATE_STUB_PICK   a JSON array of brain-relative paths the judge picks as must (level 2);
//                           unset or [] = the judge answers an empty object (nothing needed)
//   MEMORY_GATE_STUB_FAIL   '1' = the call fails this once (an error result, a cause that is not a
//                           lasting one), so the hook sees a judge that decided nothing
//
// Any call that is not a judge call (no `<candidate>` in its prompt) is recorded and answered with an
// empty result, so a build that calls the model for something else is still counted.

import { appendFileSync } from 'node:fs';

const t0 = Date.now();
const argv = process.argv.slice(2);
const log = process.env.MEMORY_GATE_STUB_LOG;
if (!log) {
  process.stderr.write('memory-gate stub: MEMORY_GATE_STUB_LOG is not set\n');
  process.exit(3);
}

const CONTAINMENT = ['--strict-mcp-config', '--no-session-persistence', '--setting-sources', '--settings', '--tools'];

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) { resolve(''); return; }
    let s = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (c) => { s += c; });
    process.stdin.on('end', () => resolve(s));
    process.stdin.on('error', () => resolve(s));
  });
}

let pick = [];
try {
  const v = JSON.parse(process.env.MEMORY_GATE_STUB_PICK || '[]');
  if (Array.isArray(v)) pick = v.filter((x) => typeof x === 'string');
} catch { /* a bad fixture picks nothing */ }

const prompt = await readStdin();

const picks = {};
const reasons = [];
for (const m of prompt.matchAll(/<candidate id="(c\d+)">\npath: ([^\n]+)\n/g)) {
  if (pick.includes(m[2].trim())) {
    picks[m[1]] = 2;
    reasons.push(`${m[1]}: the turn is about this file.`);
  }
}
const result = [...reasons, JSON.stringify(picks)].join('\n');

const record = {
  at: new Date().toISOString(),
  argv,
  prompt,
  usd: 0,
  inputTokens: 0,
  outputTokens: 0,
  ms: Date.now() - t0,
  outcome: process.env.MEMORY_GATE_STUB_FAIL === '1' ? 'failed' : 'answered',
  containment: argv.filter((a) => CONTAINMENT.includes(a)),
};
appendFileSync(log, `${JSON.stringify(record)}\n`);

if (process.env.MEMORY_GATE_STUB_FAIL === '1') {
  process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'internal error', total_cost_usd: 0 })}\n`);
} else {
  process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0 })}\n`);
}
