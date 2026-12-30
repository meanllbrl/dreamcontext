#!/usr/bin/env node
/**
 * Every outward step of a stable release, in one command. The owner's word starts it, never an agent's.
 *
 *   node <checkout>/scripts/release/publish.mjs <version> [--dir <folder>] [--dry-run]
 *
 * Run from a checkout on branch release/<version>. It sends nothing unless ALL hold:
 *   - the branch is release/<version>, nothing is uncommitted, and all five version surfaces say it;
 *   - every release check passed on exactly this code (checks.mjs, started by install:cut), against
 *     the release that is stable today;
 *   - the memory gate and the load gate pass, or the owner waived that gate for THIS version;
 *   - every merged pull request carries its migration decision;
 *   - merged into main, it is still the code that was checked.
 * Then: push the branch, merge it into main and beta, tag main's merge commit, start desktop-release.
 * Safe to run again after a stop: a step that is done is skipped, a build that runs is not started twice.
 *
 * --dir     optional files about this release: pr-body.md (without it the body is written from
 *           CHANGELOG.md), memory-waiver.txt, load-waiver.txt (his own words, naming the version)
 * --dry-run every refusal is checked, every outward command is printed, nothing is sent or committed
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT_REL as LOAD_RECEIPT, checkLoadGate } from '../check-load-gate.mjs';
import { checkMemoryGate } from '../check-memory-gate.mjs';
import { loadHash } from '../load-gate-hash.mjs';
import { REPO_SLUG, VERSION_RE, codeHash, git, missingSteps, readReceipt, storeDir, wrongSurfaces } from './lib.mjs';

const WORKFLOW = 'desktop-release.yml';
export class Stop extends Error {}
const stop = (why) => { throw new Stop(why); };

export function parseArgs(argv) {
  const o = { version: null, dir: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--dir' && argv[i + 1]) { i += 1; o.dir = argv[i]; }
    else if (!o.version && VERSION_RE.test(argv[i])) o.version = argv[i];
    else stop(`cannot read ${argv[i]}`);
  }
  return o.version ? o : stop('usage: publish.mjs <version> [--dir <folder>] [--dry-run]');
}

function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The CHANGELOG sections after `since` up to `version`: what a stable user gets. */
export function changelogSince(text, since, version) {
  return text.split(/^(?=## \[)/m).filter((s) => {
    const v = /^## \[(\d+\.\d+\.\d+)\]/.exec(s)?.[1];
    return v && newer(v, since) && !newer(v, version);
  }).join('').trim();
}

export function prBody({ version, changelog, receipt }) {
  const { since, steps } = receipt;
  const alone = steps.tests.passedAlone ? ` (${steps.tests.passedAlone.join(', ')} passed when run again alone)` : '';
  const load = steps.load?.ok ? 'the load measurement' : 'no load measurement (waived)';
  return [
    `## ${version} stable`,
    `Everything since ${since}.`,
    changelog,
    `Release checks on this code: both type checks, ${steps.tests.files} test files chosen by what changed since ${since}${alone}, the Rust tests, a project made by ${since} opened in this build, ${load}. No full suite here: CI runs it on the tag after the build.`,
    'Migration: none - a release pull request; each feature carried its own decision',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
  ].join('\n\n') + '\n';
}

const defaultRun = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf-8', maxBuffer: 1 << 26 });
  return { code: r.status ?? 1, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr || r.error?.message || '').trim() };
};

export async function publish({ root, version, dir = null, dryRun = false, run = defaultRun, log = console.log }) {
  const B = `release/${version}`;
  const T = `v${version}`;
  /** A read, done in a dry run too. A failed one stops: an unread answer is never a "no". */
  const read = (cmd, ...args) => {
    const r = run(cmd, args, root);
    return r.code === 0 ? r.stdout : stop(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout).slice(0, 600)}`);
  };
  /** Anything that changes something, here or on GitHub. */
  const act = (cmd, ...args) => {
    log(`${dryRun ? 'would run' : 'run'}: ${[cmd, ...args].map((a) => (/\s/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ').slice(0, 300)}`);
    return dryRun ? '' : read(cmd, ...args);
  };

  // ── refusals: nothing has left this Mac yet
  const branch = git(root, ['branch', '--show-current']);
  if (branch !== B) stop(`this checkout is on ${branch || 'no branch'}, not ${B}`);
  if (git(root, ['status', '--porcelain', '--untracked-files=no'])) stop('uncommitted changes');
  const wrong = wrongSurfaces(root, version);
  if (wrong.length) stop(`not every version surface is ${version}: ${wrong.join('; ')}`);

  const waiver = (gate) => {
    const file = dir && join(dir, `${gate}-waiver.txt`);
    const words = file && existsSync(file) ? readFileSync(file, 'utf-8').trim() : '';
    if (words && !words.includes(version)) stop(`${gate}-waiver.txt does not name ${version}: a waiver is for one version`);
    return words;
  };
  const waivers = { memory: waiver('memory'), load: waiver('load') };

  const store = storeDir(root);
  const hash = codeHash(root);
  const receipt = readReceipt(store, hash);
  const left = missingSteps(receipt).filter((m) => !(m.step === 'load' && waivers.load));
  if (left.length) stop(`the release checks have not all passed on this code (npm run release:checks):\n${left.map((m) => `  - ${m.step}: ${m.why}`).join('\n')}`);
  const stable = read('gh', 'api', `repos/${REPO_SLUG}/releases/latest`, '--jq', '.tag_name');
  if (stable !== T && receipt.since !== stable) stop(`the checks compared with ${receipt.since}, but ${stable} is stable now: npm run release:checks again`);

  const quiet = { repoRoot: root, env: {}, interactive: false, log: () => {} };
  const memory = await checkMemoryGate(quiet);
  let load = await checkLoadGate(quiet);
  const kept = join(store, `load-${loadHash(root)}.json`);
  // The load was measured after the install: its receipt joins the release as a record, on the same code.
  const adopt = load.code !== 0 && existsSync(kept);
  if (adopt) {
    copyFileSync(kept, join(root, LOAD_RECEIPT));
    load = await checkLoadGate(quiet);
    git(root, ['checkout', '--', LOAD_RECEIPT]);
  }
  for (const [name, r] of Object.entries({ memory, load })) if (r.code !== 0 && !waivers[name]) stop(`the ${name} gate fails and there is no ${version} waiver:\n${r.lines.join('\n')}`);
  read(process.execPath, join(root, 'scripts', 'check-migration-decision.mjs'), '--release');

  const push = git(root, ['remote', '-v']).split('\n').map((l) => l.split(/\s+/)).find(([, url, kind]) => kind === '(push)' && new RegExp(`[/:]${REPO_SLUG}(?:\\.git)?$`).test(url ?? ''));
  const remote = push?.[0] ?? stop(`no git remote pushes to ${REPO_SLUG}`);
  // Work that is on main and not in the release would ride along unchecked.
  read('git', 'fetch', '--quiet', remote, 'refs/heads/main');
  const onMain = git(root, ['rev-parse', 'FETCH_HEAD']);
  const merged = run('git', ['merge-tree', '--write-tree', onMain, 'HEAD'], root);
  if (merged.code !== 0) stop(`${B} does not merge into main cleanly`);
  if (codeHash(root, merged.stdout.split('\n')[0]) !== hash) stop(`merged into main this is not the code that was checked: main holds work ${B} does not. Bring main into it, install that and let its checks run`);

  if (adopt && load.code === 0) {
    if (!dryRun) copyFileSync(kept, join(root, LOAD_RECEIPT));
    act('git', 'commit', '--quiet', '-m', `chore(load-gate): receipt for ${version}`, '--', LOAD_RECEIPT);
  }
  const head = git(root, ['rev-parse', 'HEAD']);
  log(`${version}: every check passed on this code; sending ${head.slice(0, 12)}`);

  // ── 1. the release branch
  act('git', 'push', remote, `refs/heads/${B}`);

  // ── 2. one pull request into main and one into beta, both merged
  const prs = (base) => JSON.parse(read('gh', 'pr', 'list', '-R', REPO_SLUG, '--head', B, '--base', base, '--state', 'all', '--json', 'number,state,mergeCommit') || '[]');
  const tmp = mkdtempSync(join(tmpdir(), 'dc-release-'));
  try {
    let body = dir ? join(dir, 'pr-body.md') : '';
    if (!body || !existsSync(body)) {
      body = join(tmp, 'pr-body.md');
      writeFileSync(body, prBody({ version, receipt, changelog: changelogSince(readFileSync(join(root, 'CHANGELOG.md'), 'utf-8'), receipt.since.slice(1), version) }));
    }
    for (const base of ['main', 'beta']) {
      let list = prs(base);
      if (list.some((p) => p.state === 'MERGED')) { log(`already merged into ${base}`); continue; }
      if (!list.some((p) => p.state === 'OPEN')) {
        act('gh', 'pr', 'create', '-R', REPO_SLUG, '--base', base, '--head', B, '--title', `release: ${version} into ${base}`, '--body-file', body);
        list = dryRun ? [{ number: 0, state: 'OPEN' }] : prs(base);
      }
      const open = list.find((p) => p.state === 'OPEN') ?? stop(`no open pull request into ${base}`);
      act('gh', 'pr', 'merge', String(open.number), '-R', REPO_SLUG, '--merge', '--match-head-commit', head);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  if (dryRun) { log(`would tag main's merge commit ${T}, push the tag and start ${WORKFLOW}`); return 0; }

  // ── 3. the tag, on main's merge commit
  const merge = prs('main').find((p) => p.state === 'MERGED')?.mergeCommit?.oid ?? stop('no merge commit on main');
  act('git', 'fetch', '--quiet', remote, 'refs/heads/main');
  if (codeHash(root, merge) !== hash) stop(`main's merge commit ${merge.slice(0, 12)} is not the code that was checked: main moved meanwhile. Nothing is tagged`);
  if (run('git', ['rev-parse', '-q', '--verify', `refs/tags/${T}`], root).code !== 0) act('git', 'tag', '-a', T, merge, '-m', `dreamcontext ${version}`);
  if (git(root, ['rev-parse', `${T}^{commit}`]) !== merge) stop(`${T} points elsewhere`);
  act('git', 'push', remote, `refs/tags/${T}`);

  // ── 4. the stable build. An empty waiver is the workflow's default: the gate's receipt must pass there too.
  const runs = JSON.parse(read('gh', 'run', 'list', '-R', REPO_SLUG, '--workflow', WORKFLOW, '--branch', T, '--json', 'databaseId,status,conclusion') || '[]');
  const going = runs.find((r) => r.status !== 'completed' || r.conclusion === 'success');
  if (going) { log(`the build of ${T} is already there: run ${going.databaseId} (${going.status})`); return 0; }
  act('gh', 'workflow', 'run', WORKFLOW, '-R', REPO_SLUG, '--ref', T, '-f', `tag=${T}`, '-f', 'channel=stable', '-f', `load_gate_waiver=${waivers.load}`, '-f', `memory_gate_waiver=${waivers.memory}`);
  log(`sent. The build: gh run list -R ${REPO_SLUG} --workflow ${WORKFLOW} --branch ${T}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await publish({ root: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), ...parseArgs(process.argv.slice(2)) });
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    console.error(`STOP: ${e.message}`);
    process.exitCode = 1;
  }
}
