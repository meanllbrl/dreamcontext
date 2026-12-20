#!/usr/bin/env node
/**
 * The release check of the memory gate (plan hafiza-en-iyi C8, SG8 mirror, criteria 14-15).
 *
 *   node scripts/check-memory-gate.mjs [--root <repo>]
 *
 * Passes (exit 0) only when ALL hold:
 *   1. eval/memory-gate/RECEIPT.json exists and validates: the closed key set of schema.ts's
 *      PublicReceipt, every string pinned to its pattern (64 hex, 40 hex, ISO date, semver), the fixed
 *      kind names, shares in [0, 1] or null. Nothing else fits, so no vault name, path or text can.
 *   2. its verdict is `pass`;
 *   3. its memoryHash equals memoryHash(<root>) of the WORKING TREE (scripts/memory-gate-hash.mjs, the one
 *      place the hash is computed): an uncommitted or untracked edit to a memory file fails here;
 *   4. on a machine that holds the exam's store (~/.dreamcontext/eval-frozen/bench-202611), the private
 *      receipt receipts/<memoryHash>.json exists there and its sha256 equals the receipt's `digest`.
 * It reads no tag and no history, so a shallow checkout gives the same answer as a full one.
 *
 * Anything else exits 1 and prints what differs and the command that writes a new receipt.
 *
 * The one way past it is a waiver: DREAMCONTEXT_MEMORY_GATE_WAIVER holding the owner's own words. It is
 * printed as a red line. Locally it also needs a typed `yes` in an interactive terminal (prepublishOnly
 * runs in his own terminal, since `npm publish` is his step); with no terminal it is refused. In a
 * genuine GitHub workflow run (isGenuineCi: GITHUB_ACTIONS=true plus the runner's GITHUB_RUN_ID,
 * GITHUB_WORKFLOW and RUNNER_OS; under prepublishOnly only if a workflow here runs `npm publish`) it
 * arrives from a dispatch input mapped through `env:` and is accepted as given, printed in the log.
 * A waiver needs his word (eval/memory-gate/README.md).
 *
 * Exports (for tests/unit/memory-gate-check.test.ts): the mirrored key sets and patterns,
 * validateReceipt, sanitizeWaiver, isGenuineCi, workflowsPublishToNpm, checkMemoryGate. Plain node, no
 * dependencies.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { memoryHash } from './memory-gate-hash.mjs';

// ─── the mirror of schema.ts (a drift test keeps these equal) ───────────────

export const RECEIPT_KEYS = Object.freeze(['memoryHash', 'commit', 'verdict', 'at', 'setSha', 'reference', 'digest', 'kinds', 'spendUsd']);
export const RECEIPT_REFERENCE_KEYS = Object.freeze(['version', 'entrySha']);
export const RECEIPT_KIND_KEYS = Object.freeze(['cases', 'mustArrive', 'skillNamed', 'zeroRecall', 'precision']);
export const KIND_NAMES = Object.freeze([
  'all',
  'agenda', 'quote', 'card', 'task-ref', 'picture', 'voice', 'telegram', 'short', 'entity',
  'skill', 'rule', 'long-session', 'peer', 'tr', 'tr-ascii', 'en', 'silence', 'machine', 'agent-search',
  'owner', 'super', 'member', 'child', 'dispatch',
  'claude', 'codex',
]);
export const PATTERNS = Object.freeze({
  hex64: /^[0-9a-f]{64}$/,
  hex40: /^[0-9a-f]{40}$/,
  iso: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/,
  semver: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
});

export const RECEIPT_REL = join('eval', 'memory-gate', 'RECEIPT.json');
export const STORE_EPOCH = 'bench-202611';
export const GATE_COMMAND = 'dreamcontext builder heavy --detach -- npx vite-node --script scripts/memory-eval/bench/gate.ts --candidate . --confirm';
export const WAIVER_ENV = 'DREAMCONTEXT_MEMORY_GATE_WAIVER';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const share = (v) => v === null || (isNum(v) && v >= 0 && v <= 1);
/** A key named in a message: quoted and cut, so a planted key cannot flood or style the output. */
const named = (k) => JSON.stringify(String(k)).slice(0, 40);

function closedKeys(o, keys, where, p) {
  for (const k of Object.keys(o)) if (!keys.includes(k)) p.push(`${where}: unknown key ${named(k)}`);
  for (const k of keys) if (!(k in o)) p.push(`${where}: missing ${k}`);
}

/** Every problem of a parsed receipt (SG8); [] when it is valid. The same rules as schema.ts validatePublicReceipt. */
export function validateReceipt(x) {
  const p = [];
  if (!isObj(x)) return ['not an object'];
  closedKeys(x, RECEIPT_KEYS, 'receipt', p);
  if (!isStr(x.memoryHash) || !PATTERNS.hex64.test(x.memoryHash)) p.push('memoryHash (64 hex)');
  if (!isStr(x.commit) || !PATTERNS.hex40.test(x.commit)) p.push('commit (40 hex)');
  if (x.verdict !== 'pass' && x.verdict !== 'fail') p.push('verdict');
  if (!isStr(x.at) || !PATTERNS.iso.test(x.at)) p.push('at (ISO date)');
  if (!isStr(x.setSha) || !PATTERNS.hex64.test(x.setSha)) p.push('setSha (64 hex)');
  if (!isStr(x.digest) || !PATTERNS.hex64.test(x.digest)) p.push('digest (64 hex)');
  if (!isNum(x.spendUsd) || x.spendUsd < 0) p.push('spendUsd');
  const r = x.reference;
  if (!isObj(r)) p.push('reference');
  else {
    closedKeys(r, RECEIPT_REFERENCE_KEYS, 'reference', p);
    if (!isStr(r.version) || !PATTERNS.semver.test(r.version)) p.push('reference.version (semver)');
    if (!isStr(r.entrySha) || !PATTERNS.hex64.test(r.entrySha)) p.push('reference.entrySha (64 hex)');
  }
  const k = x.kinds;
  if (!isObj(k)) p.push('kinds');
  else {
    for (const [name, v] of Object.entries(k)) {
      if (!KIND_NAMES.includes(name)) { p.push(`kinds: unknown kind ${named(name)}`); continue; }
      if (!isObj(v)) { p.push(`kinds.${name}`); continue; }
      closedKeys(v, RECEIPT_KIND_KEYS, `kinds.${name}`, p);
      if (!Number.isInteger(v.cases) || v.cases < 0) p.push(`kinds.${name}.cases`);
      for (const m of ['mustArrive', 'skillNamed', 'zeroRecall', 'precision']) if (!share(v[m])) p.push(`kinds.${name}.${m}`);
    }
  }
  return p;
}

/**
 * The waiver as one printable line: control characters (ANSI escapes, newlines) become spaces and it is
 * cut at 300 characters, so it can neither restyle the terminal nor start a workflow command (`::…`) on
 * a line of its own.
 */
export function sanitizeWaiver(raw) {
  const flat = String(raw ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
}

const RED = (s) => `\x1b[31m${s}\x1b[0m`;

/** A workflow of this repo that runs `npm publish` (only then can prepublishOnly run inside CI at all). */
export function workflowsPublishToNpm(root) {
  const dir = join(root, '.github', 'workflows');
  let names = [];
  try { names = readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)); } catch { return false; }
  return names.some((n) => {
    try { return /\bnpm\s+publish\b/.test(readFileSync(join(dir, n), 'utf-8')); } catch { return false; }
  });
}

/**
 * THE one test for a non-interactive waiver: honoured only inside a genuine GitHub Actions run.
 * GITHUB_ACTIONS alone is one variable anyone can set in a shell, so the runner's own run id,
 * workflow name and runner OS must be there too. And under npm's prepublishOnly, which on this
 * repo only ever runs in the owner's terminal, it is never honoured unless some workflow here
 * really runs `npm publish`. Every non-interactive branch of the waiver goes through this.
 */
export function isGenuineCi(env, root) {
  const has = (k) => typeof env[k] === 'string' && env[k].trim() !== '';
  if (env.GITHUB_ACTIONS !== 'true' || !has('GITHUB_RUN_ID') || !has('GITHUB_WORKFLOW') || !has('RUNNER_OS')) return false;
  if (env.npm_lifecycle_event === 'prepublishOnly' && !workflowsPublishToNpm(root)) return false;
  return true;
}

/** The store's root, as lib.realHome finds it (MEMORY_EVAL_HOME moves it, for tests). */
export const storeDirOf = (env, home) => join(home ?? env.MEMORY_EVAL_HOME ?? homedir(), '.dreamcontext', 'eval-frozen', STORE_EPOCH);

/**
 * The check. `confirm(question)` asks the terminal and resolves true only on a typed yes; `interactive`
 * says whether a terminal is there. Returns the exit code and the lines it printed (also printed through
 * `log`).
 */
export async function checkMemoryGate(o = {}) {
  const root = resolve(o.repoRoot ?? process.cwd());
  const env = o.env ?? process.env;
  const log = o.log ?? ((s) => console.log(s));
  const lines = [];
  const say = (s) => { lines.push(s); log(s); };
  const problems = [];

  let receipt = null;
  const receiptPath = join(root, RECEIPT_REL);
  if (!existsSync(receiptPath)) problems.push(`no receipt at ${RECEIPT_REL}`);
  else {
    let parsed;
    try { parsed = JSON.parse(readFileSync(receiptPath, 'utf-8')); } catch { parsed = undefined; problems.push(`${RECEIPT_REL} is not JSON`); }
    if (parsed !== undefined) {
      const bad = validateReceipt(parsed);
      if (bad.length) problems.push(`${RECEIPT_REL} is not a valid receipt: ${bad.slice(0, 8).join('; ')}${bad.length > 8 ? `; and ${bad.length - 8} more` : ''}`);
      else receipt = parsed;
    }
  }

  let hash = null;
  try { hash = (o.hash ?? memoryHash)(root); } catch (e) { problems.push(`cannot compute the memory hash of ${root}: ${e instanceof Error ? e.message.split('\n')[0] : e}`); }

  if (receipt) {
    if (receipt.verdict !== 'pass') problems.push(`the receipt's verdict is ${receipt.verdict}: the gate did not pass for memory hash ${receipt.memoryHash}`);
    if (hash !== null && receipt.memoryHash !== hash) {
      problems.push(`the receipt is for memory hash ${receipt.memoryHash}, this working tree's memory hash is ${hash}: a memory file changed since the gate ran (committed or not)`);
    }
    const store = storeDirOf(env, o.home);
    if (existsSync(store)) {
      const priv = join(store, 'receipts', `${receipt.memoryHash}.json`);
      if (!existsSync(priv)) problems.push(`this machine holds the exam's store but no private receipt receipts/${receipt.memoryHash}.json`);
      else {
        const digest = createHash('sha256').update(readFileSync(priv)).digest('hex');
        if (digest !== receipt.digest) problems.push(`the private receipt's sha256 is ${digest}, the public receipt's digest is ${receipt.digest}`);
      }
    }
  }

  if (problems.length === 0) {
    say(`memory gate: pass (memory hash ${hash}, receipt of commit ${receipt.commit.slice(0, 12)}, measured against ${receipt.reference.version})`);
    return { code: 0, lines, waived: false };
  }

  say('memory gate: FAIL');
  for (const p of problems) say(`  - ${p}`);
  say(`  Run the gate on the Mac that holds the exam (paid, about an hour; follow it with builder heavy --wait <id>): ${GATE_COMMAND}`);
  say(`  It writes a new ${RECEIPT_REL} for this tree's memory code; commit that file with the change.`);

  const waiver = sanitizeWaiver(env[WAIVER_ENV]);
  if (!waiver) return { code: 1, lines, waived: false };

  say(RED(`MEMORY GATE WAIVED by the owner's words: "${waiver}"`));
  if (isGenuineCi(env, root)) {
    say('::warning::The memory gate was waived for this run (the waiver text is in the log above).');
    return { code: 0, lines, waived: true };
  }
  const interactive = o.interactive ?? process.stdin.isTTY === true;
  if (!interactive) {
    say(`  A waiver needs a typed confirmation in an interactive terminal; there is none here. Refused.`);
    return { code: 1, lines, waived: false };
  }
  const ok = await (o.confirm ?? askTerminal)('Type yes to release memory code without a passing receipt: ');
  if (!ok) {
    say('  Not confirmed. Refused.');
    return { code: 1, lines, waived: false };
  }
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
  checkMemoryGate({ repoRoot })
    .then((r) => { process.exitCode = r.code; })
    .catch((e) => { console.error(`memory gate: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; });
}
