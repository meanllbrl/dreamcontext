#!/usr/bin/env node
/**
 * The release checks: what a version must pass before it is published, run when it is INSTALLED.
 *
 *   npm run release:checks                 run what this code has not passed yet, here and now
 *   npm run release:checks -- --status     what this code has passed (exit 0 = everything)
 *
 * `npm run install:cut` starts them in the background after the install. Until 2026-12-25 they ran
 * when the owner said "publish": 0.50.22 had been on his Mac for hours, and still 45 minutes of
 * checks stood between his word and the first push. Now publish.mjs reads this receipt.
 *
 * The receipt is `<git common dir>/dc-release-checks/<code hash>.json` (lib.mjs): it stands for
 * exactly this code, and a step it holds as passed is never run again for it. The steps:
 *   typecheck, typecheck-dashboard
 *   tests       the test files changed since the last stable release, and those that read a changed source;
 *               a red file is run once more alone, and the receipt names it
 *   rust        the desktop shell's tests; a version bump alone reuses the last green run
 *   rehearsal   a project made by the last stable release opens in this build (upgrade-rehearsal.mjs)
 *   load        the load measurement, only when the load gate has no receipt for this load surface;
 *               it waits for a calm Mac, since a busy one makes its rows wrong
 * The memory exam is paid and never started here; publish.mjs checks its gate.
 *
 * Every step stands in the machine's heavy line (`builder heavy`), so the checks never stack on
 * other work. One set runs at a time per repo: a newer install stops the older one's checks. The
 * checkout must stay on this code while they run; if it moves they stop and say so.
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, rmSync, statfsSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT_REL as LOAD_RECEIPT, checkLoadGate } from '../check-load-gate.mjs';
import { loadHash } from '../load-gate-hash.mjs';
import { staleDist } from '../verify/lib/preflight.mjs';
import { REPO_SLUG, STEPS, VERSION_RE, changedFiles, codeHash, git, missingSteps, readJson, readReceipt, receiptPath, rustHash, storeDir, writeJson } from './lib.mjs';

/** Test files per run: a run that dies loses only its part. */
export const TEST_PART = 80;
/** When the load measurement's rows can be trusted (measured 2026-12-22). */
export const CALM = Object.freeze({ load: 10, swap: 0.85, freeGb: 12 });
const CALM_WAIT_MS = 12 * 60 * 60_000;
/** `builder heavy --wait`: the check still runs, ask again. */
const STILL_RUNNING = 75;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

/** Why the Mac is too busy to measure, or null. */
export function notCalm({ load, swap, freeGb }) {
  if (load > CALM.load) return `load ${load.toFixed(0)} is over ${CALM.load}`;
  if (swap !== null && swap >= CALM.swap) return `swap is ${Math.round(swap * 100)}% full`;
  if (freeGb < CALM.freeGb) return `${Math.floor(freeGb)} GB of disk is free, it needs ${CALM.freeGb}`;
  return null;
}

function machine(root) {
  const m = /total = ([\d.]+)M\s+used = ([\d.]+)M/.exec(spawnSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf-8' }).stdout ?? '');
  const disk = statfsSync(root);
  return { load: loadavg()[0], swap: m && Number(m[1]) > 0 ? Number(m[2]) / Number(m[1]) : null, freeGb: (disk.bavail * disk.bsize) / 1e9 };
}

/** The test files a release runs: every one changed since the last stable release and still there. */
export function touchedTests(root, since) {
  return git(root, ['diff', '--name-only', '--diff-filter=d', since, 'HEAD', '--', 'tests']).split('\n').filter((f) => /\.test\.[cm]?[tj]sx?$/.test(f)).sort();
}

/**
 * The list a release runs: the changed tests, and with them the tests that read a changed source
 * (`builder guards --named`), so a small release that changed no test still runs some. Only while
 * both fit in two parts: for a release as large as 0.50.22 they are 1,299 files, over half the
 * suite, and there the 228 changed tests are the list, as before.
 */
export const testList = (changed, readers) => {
  const both = [...new Set([...changed, ...readers])].sort();
  return both.length <= 2 * TEST_PART ? both : changed;
};

/** The tests that read a source changed since `since`; null when the list could not be made. */
function readersOf(root, since) {
  const r = spawnSync(process.execPath, [join(root, 'dist', 'index.js'), 'builder', 'guards', '--named', '--since', since], { cwd: root, encoding: 'utf-8' });
  return r.status === 0 ? r.stdout.split('\n').filter((f) => /^tests\/.*\.test\.[cm]?[tj]sx?$/.test(f)) : null;
}

/** The red files of a vitest JSON report, repo-relative; null when the report cannot be read. */
export function redFiles(report, root) {
  if (!report || !Array.isArray(report.testResults)) return null;
  return report.testResults.filter((t) => t.status !== 'passed').map((t) => String(t.name).replace(`${root}/`, '')).sort();
}

/** The published stable release: what users have, and what every check compares against. */
export function latestStable() {
  const r = spawnSync('gh', ['api', `repos/${REPO_SLUG}/releases/latest`, '--jq', '.tag_name'], { encoding: 'utf-8' });
  const tag = (r.stdout ?? '').trim();
  return r.status === 0 && VERSION_RE.test(tag.replace(/^v/, '')) ? tag : null;
}

/** Start the checks of this checkout as their own process. Returns the log it writes. */
export function startInBackground(root) {
  const store = storeDir(root);
  mkdirSync(store, { recursive: true });
  const log = join(store, `${codeHash(root).slice(0, 12)}.log`);
  const fd = openSync(log, 'a');
  try {
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--root', root], { cwd: root, detached: true, stdio: ['ignore', fd, fd] }).unref();
  } finally { closeSync(fd); }
  return log;
}

/** One command through the heavy line, followed to its end. `job.id` is the one running now, for a stop. */
async function heavy({ root, env, why, job }, cmd) {
  const cli = (args) => new Promise((res) => {
    const c = spawn(process.execPath, [join(root, 'dist', 'index.js'), 'builder', 'heavy', ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d; });
    c.on('error', (e) => res({ code: 1, out: String(e.message) }));
    c.on('close', (code) => res({ code: code ?? 1, out }));
  });
  const started = await cli(['--detach', '--because', why, '--max-wait', '14400', '--', ...cmd]);
  const id = /detached as (h[0-9a-z]+)/.exec(started.out)?.[1];
  if (!id) return { code: started.code || 1, out: started.out };
  job.id = id;
  for (;;) {
    const r = await cli(['--wait', id]);
    if (r.code !== STILL_RUNNING) { job.id = null; return r; }
  }
}

const lastLines = (out, n = 6) => out.trim().split('\n').slice(-n).join(' | ').slice(0, 600);

/**
 * Take the one place of this repo: a set of checks for older code is stopped, the newest install is
 * the one that can be published. False when this very code is being checked already.
 */
async function takePlace(lock, mine, say) {
  const other = readJson(lock);
  const running = other && other.pid !== process.pid && alive(other.pid)
    && /release\/checks\.mjs/.test(spawnSync('ps', ['-o', 'command=', '-p', String(other.pid)], { encoding: 'utf-8' }).stdout ?? '');
  if (running && other.codeHash === mine.codeHash) { say(`already running for this code (pid ${other.pid})`); return false; }
  if (running) {
    say(`stopping the checks of ${other.version} (pid ${other.pid}): ${mine.version} was installed after it`);
    try { process.kill(other.pid, 'SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 60 && alive(other.pid); i += 1) await sleep(500);
  }
  writeJson(lock, mine);
  return true;
}

/** Run what is missing. Returns the exit code: 0 everything passed, 1 something is red or stopped. */
export async function runChecks({ root, log = console.log }) {
  const say = (m) => log(`${new Date().toISOString()} ${m}`);
  const store = storeDir(root);
  const hash = codeHash(root);
  const { version } = readJson(join(root, 'package.json'));
  const dirty = changedFiles(root);
  if (dirty.length) { say(`STOP: uncommitted changes (${dirty.slice(0, 3).join(', ')}): a receipt stands for committed code`); return 1; }

  const lock = join(store, 'running.json');
  if (!(await takePlace(lock, { pid: process.pid, codeHash: hash, version }, say))) return 1;
  // The checks must not read the chat or agent this was started from.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_|ANTHROPIC_|npm_)/.test(k)));
  const job = { id: null };
  const line = { root, env, job, why: `release checks of ${version}` };
  const stopped = () => {
    if (job.id) spawnSync(process.execPath, [join(root, 'dist', 'index.js'), 'builder', 'heavy', '--cancel', job.id], { cwd: root, env, timeout: 20_000 });
    process.exit(1);
  };
  process.on('SIGTERM', stopped);
  process.on('SIGINT', stopped);

  try {
    const since = latestStable();
    if (!since) { say('STOP: GitHub did not name the last stable release (is gh signed in, is the network up?)'); return 1; }
    try { git(root, ['rev-parse', '--verify', '--quiet', `${since}^{commit}`]); } catch { say(`STOP: ${since} is not in this clone: fetch the tags`); return 1; }
    const steps = { ...(readReceipt(store, hash)?.steps ?? {}) };
    // The tests and the rehearsal are measured against that release: a newer one asks them again.
    if (readReceipt(store, hash)?.since !== since) { delete steps.tests; delete steps.rehearsal; }
    const receipt = { v: 1, codeHash: hash, version, commit: git(root, ['rev-parse', 'HEAD']), since, steps };
    const save = () => writeJson(receiptPath(store, hash), receipt);
    save();

    if (staleDist(root)) {
      say('building: dist is older than the sources');
      const b = await heavy(line, ['npm', 'run', 'build']);
      if (b.code !== 0) { say(`STOP: the build failed: ${lastLines(b.out)}`); return 1; }
    }

    const plain = async (...cmd) => {
      const r = await heavy(line, cmd);
      return r.code === 0 ? { ok: true } : { ok: false, why: `exit ${r.code}: ${lastLines(r.out)}` };
    };

    const tests = async () => {
      const readers = readersOf(root, since);
      if (!readers) return { ok: false, why: 'the list of tests that read the changed sources could not be made (builder guards)' };
      const files = testList(touchedTests(root, since), readers);
      say(`  ${files.length} test files`);
      const passedAlone = [];
      const report = join(store, `tests-${process.pid}.json`);
      for (let i = 0; i < files.length; i += TEST_PART) {
        rmSync(report, { force: true });
        const r = await heavy(line, ['npx', 'vitest', 'run', '--maxWorkers=2', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, ...files.slice(i, i + TEST_PART)]);
        if (r.code === 0) continue;
        const red = redFiles(readJson(report), root);
        rmSync(report, { force: true });
        // No report, or a red run that names no file: there is nothing to run alone, the part is red.
        if (!red?.length) return { ok: false, why: `exit ${r.code}: ${lastLines(r.out)}` };
        say(`  red, once more alone: ${red.join(', ')}`);
        const again = await heavy(line, ['npx', 'vitest', 'run', '--maxWorkers=1', ...red]);
        if (again.code !== 0) return { ok: false, why: `red twice, among ${red.join(', ')}: ${lastLines(again.out)}` };
        passedAlone.push(...red);
      }
      rmSync(report, { force: true });
      return { ok: true, files: files.length, ...(passedAlone.length ? { passedAlone } : {}) };
    };

    const rust = async () => {
      const key = join(store, `rust-${rustHash(root, version)}.json`);
      if (existsSync(key)) return { ok: true, reused: `the run of ${readJson(key)?.version}` };
      const r = await plain('cargo', 'test', '--manifest-path', 'desktop/src-tauri/Cargo.toml');
      if (r.ok) writeJson(key, { version });
      return r;
    };

    const load = async () => {
      const gate = async () => (await checkLoadGate({ repoRoot: root, log: () => {}, env: {}, interactive: false })).code === 0;
      if (await gate()) return { ok: true, reused: 'the committed receipt' };
      const kept = join(store, `load-${loadHash(root)}.json`);
      if (existsSync(kept)) return { ok: true, reused: 'a measurement of the same load surface' };
      const until = Date.now() + CALM_WAIT_MS;
      for (let told = false, busy; (busy = notCalm(machine(root))); await sleep(60_000)) {
        if (Date.now() > until) return { ok: false, why: `the Mac was never calm enough to measure (${busy})` };
        if (!told) say(`  the load measurement waits for a calm Mac: ${busy}`);
        told = true;
        steps.load = { ok: false, why: `waits for a calm Mac: ${busy}` };
        save();
      }
      const r = await plain('npm', 'run', 'verify:refetch-load');
      const good = r.ok && await gate();
      if (good) copyFileSync(join(root, LOAD_RECEIPT), kept);
      // The measurement writes the tracked receipt. publish.mjs commits the kept copy; this checkout stays clean.
      git(root, ['checkout', '--', LOAD_RECEIPT]);
      return good ? { ok: true } : { ok: false, why: r.why ?? 'the measurement ended with no valid receipt' };
    };

    const run = {
      typecheck: () => plain('npx', 'tsc', '--noEmit', '-p', '.'),
      'typecheck-dashboard': () => plain('npx', 'tsc', '-b', 'dashboard'),
      tests,
      rust,
      rehearsal: () => plain('node', 'scripts/verify/upgrade-rehearsal.mjs', '--from', since),
      load,
    };
    for (const step of STEPS) {
      if (steps[step]?.ok === true) { say(`${step}: already passed on this code`); continue; }
      say(`${step}: running`);
      const t0 = Date.now();
      const r = await run[step]();
      if (codeHash(root) !== hash || changedFiles(root).length) { say(`STOP: the checkout moved to other code during ${step}; it is not recorded`); return 1; }
      steps[step] = { ...r, minutes: Math.round((Date.now() - t0) / 6000) / 10, at: new Date().toISOString() };
      save();
      say(`${step}: ${r.ok ? 'passed' : `RED: ${r.why}`} (${steps[step].minutes} min)`);
    }
    const left = missingSteps(receipt);
    say(left.length ? `NOT ready to publish: ${left.map((m) => m.step).join(', ')}` : `ready to publish: every release check passed on ${version}`);
    return left.length ? 1 : 0;
  } finally {
    if (readJson(lock)?.pid === process.pid) rmSync(lock, { force: true });
  }
}

export function status(root, log = console.log) {
  const r = readReceipt(storeDir(root), codeHash(root));
  const left = missingSteps(r);
  for (const s of STEPS) {
    const m = left.find((x) => x.step === s);
    log(m ? `✗ ${s}: ${m.why}` : `✓ ${s} (${r.steps[s].minutes} min, ${r.steps[s].at})`);
  }
  return left.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = resolve(at >= 0 && args[at + 1] ? args[at + 1] : join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  process.exitCode = args.includes('--status') ? status(root) : await runChecks({ root });
}
