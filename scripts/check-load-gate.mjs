#!/usr/bin/env node
/**
 * The release check of the load gate (plan yeniden-indirme-kok C8): the app must not go back to
 * re-downloading what it already holds.
 *
 *   node scripts/check-load-gate.mjs [--root <repo>]
 *
 * Passes (exit 0) only when eval/load-gate/RECEIPT.json exists, validates (closed keys, numbers
 * only: no path, project name or text fits), says `verdict: "pass"`, and its `loadHash` equals
 * loadHash(<root>) of the WORKING TREE (scripts/load-gate-hash.mjs). Anything else exits 1 and
 * prints the command that writes a new receipt.
 *
 * The one way past it is the owner's waiver, DREAMCONTEXT_LOAD_GATE_WAIVER, under the memory
 * gate's own rules (sanitizeWaiver, isGenuineCi, a typed `yes` in an interactive terminal).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { loadHash } from './load-gate-hash.mjs';
import { isGenuineCi, sanitizeWaiver } from './check-memory-gate.mjs';

export const RECEIPT_REL = join('eval', 'load-gate', 'RECEIPT.json');
export const RECEIPT_KEYS = Object.freeze(['loadHash', 'verdict', 'measuredAt', 'numbers']);
export const GATE_COMMAND = 'npm run verify:refetch-load';
export const WAIVER_ENV = 'DREAMCONTEXT_LOAD_GATE_WAIVER';

/**
 * A full measuring run records at least this many checks (49 in the full `before` run of
 * 2026-12-10; `after` adds the event-loop rows). Fewer means sections were skipped.
 */
export const REQUIRED_CHECKS = 45;

/** The measuring script's sections; a receipt needs every one. */
export const RECEIPT_SECTIONS = Object.freeze(['idle', 'covered', 'open', 'live', 'phone']);

/**
 * Why a measuring run cannot write a receipt, or null when it can: every section, the default
 * 60 s idle, the repo's own build (no DC_VERIFY_DIST), and no built output older than its sources
 * (`stale` = scripts/verify/lib/preflight.mjs staleDist(repo): Vite's own dashboard/dist is
 * checked, not only dist/index.js, since build:cli re-copies an old dashboard with a fresh mtime).
 */
export function receiptBlocker({ sections, idleS, distOverride, stale }) {
  const missing = RECEIPT_SECTIONS.filter((s) => !sections.has(s));
  if (missing.length) return `sections ${missing.join(',')} did not run`;
  if (idleS !== 60) return `IDLE_S=${idleS} is not 60`;
  if (distOverride) return 'DC_VERIFY_DIST points at another build';
  if (stale) return `${stale.why}: run ${stale.build} first`;
  return null;
}

const HEX64 = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** A number's name: lower-case words, digits, dots and dashes (no free text). */
const NUMBER_NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every problem of a parsed receipt; [] when it is valid. */
export function validateLoadReceipt(x) {
  const p = [];
  if (!isObj(x)) return ['not an object'];
  for (const k of Object.keys(x)) if (!RECEIPT_KEYS.includes(k)) p.push(`unknown key ${JSON.stringify(k).slice(0, 40)}`);
  for (const k of RECEIPT_KEYS) if (!(k in x)) p.push(`missing ${k}`);
  if (typeof x.loadHash !== 'string' || !HEX64.test(x.loadHash)) p.push('loadHash (64 hex)');
  if (x.verdict !== 'pass' && x.verdict !== 'fail') p.push('verdict');
  if (typeof x.measuredAt !== 'string' || !ISO.test(x.measuredAt)) p.push('measuredAt (ISO date)');
  if (!isObj(x.numbers)) p.push('numbers');
  else {
    for (const [k, v] of Object.entries(x.numbers)) {
      if (!NUMBER_NAME.test(k)) p.push(`numbers: bad name ${JSON.stringify(k).slice(0, 40)}`);
      if (typeof v !== 'number' || !Number.isFinite(v)) p.push(`numbers.${k.slice(0, 40)}`);
    }
  }
  return p;
}

const RED = (s) => `\x1b[31m${s}\x1b[0m`;

export async function checkLoadGate(o = {}) {
  const root = resolve(o.repoRoot ?? process.cwd());
  const env = o.env ?? process.env;
  const log = o.log ?? ((s) => console.log(s));
  const lines = [];
  const say = (s) => { lines.push(s); log(s); };
  const problems = [];

  let receipt = null;
  const path = join(root, RECEIPT_REL);
  if (!existsSync(path)) problems.push(`no receipt at ${RECEIPT_REL}`);
  else {
    let parsed;
    try { parsed = JSON.parse(readFileSync(path, 'utf-8')); } catch { problems.push(`${RECEIPT_REL} is not JSON`); }
    if (parsed !== undefined) {
      const bad = validateLoadReceipt(parsed);
      if (bad.length) problems.push(`${RECEIPT_REL} is not a valid receipt: ${bad.slice(0, 8).join('; ')}`);
      else receipt = parsed;
    }
  }
  let hash = null;
  try { hash = (o.hash ?? loadHash)(root); } catch (e) { problems.push(`cannot compute the load hash: ${e instanceof Error ? e.message.split('\n')[0] : e}`); }
  if (receipt) {
    if (receipt.verdict !== 'pass') problems.push(`the receipt's verdict is ${receipt.verdict}`);
    if (receipt.numbers['run.full'] !== 1) problems.push('the receipt is not from a full run (every section, 60 s idle, a fresh build of this tree)');
    const total = receipt.numbers['checks.total'];
    if (typeof total !== 'number' || total < REQUIRED_CHECKS) problems.push(`the receipt ran ${total ?? 0} checks, a full run has at least ${REQUIRED_CHECKS}`);
    if (receipt.numbers['checks.failed'] !== 0) problems.push('the receipt records failed checks');
    if (hash !== null && receipt.loadHash !== hash) problems.push(`the receipt is for load hash ${receipt.loadHash}, this working tree's is ${hash}: the load surface changed since it was measured`);
  }

  if (problems.length === 0) {
    say(`load gate: pass (load hash ${hash}, measured ${receipt.measuredAt})`);
    return { code: 0, lines, waived: false };
  }
  say('load gate: FAIL');
  for (const p of problems) say(`  - ${p}`);
  say(`  Measure this tree: ${GATE_COMMAND}`);
  say(`  It writes a new ${RECEIPT_REL} when the thresholds hold; commit that file with the change.`);

  const waiver = sanitizeWaiver(env[WAIVER_ENV]);
  if (!waiver) return { code: 1, lines, waived: false };
  say(RED(`LOAD GATE WAIVED by the owner's words: "${waiver}"`));
  if (isGenuineCi(env, root)) {
    say('::warning::The load gate was waived for this run (the waiver text is in the log above).');
    return { code: 0, lines, waived: true };
  }
  const interactive = o.interactive ?? process.stdin.isTTY === true;
  if (!interactive) {
    say('  A waiver needs a typed confirmation in an interactive terminal; there is none here. Refused.');
    return { code: 1, lines, waived: false };
  }
  const ok = await (o.confirm ?? askTerminal)('Type yes to release without a passing load receipt: ');
  if (!ok) { say('  Not confirmed. Refused.'); return { code: 1, lines, waived: false }; }
  say('  Confirmed in the terminal: released under the waiver.');
  return { code: 0, lines, waived: true };
}

function askTerminal(question) {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(RED(question), (a) => { rl.close(); res(a.trim().toLowerCase() === 'yes'); });
    rl.on('close', () => res(false));
  });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const repoRoot = at >= 0 && args[at + 1] ? args[at + 1] : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  checkLoadGate({ repoRoot })
    .then((r) => { process.exitCode = r.code; })
    .catch((e) => { console.error(`load gate: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; });
}
