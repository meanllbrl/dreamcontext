#!/usr/bin/env node
// `npm run install:cut` (kesim-geri-donus K4): the ONLY way a local cut becomes the installed
// CLI. It accepts `super returns` only as a receipt of exactly what it asked, and stops (exit 1,
// before any `npm pack` / `npm i`) with the reason named when:
//   1. the worktree is dirty (HEAD is pinned to a sha first);
//   2. the build's stamp is not the pinned commit;
//   3. an installed CLI has no readable stamp and no `--installed-from <npm>=<ref>` names it (D7);
//   4. the report is not the receipt (from, the asked set, one row each, no errors), or an
//      installed build would lose work and the owner gave no `--accept-drop "<why>"`;
//   5. a related test is red: the guards that NAME a file the cut changes since an installed
//      build BY PATH, and the tests that import one (`builder guards --since <installed> --named`);
//      every folder-walking guard too only with `--release "<why>"` (a release, not a job).
//      They run in parts of PART_SIZE files (a long end-to-end file alone), each with its own time
//      limit; a part out of time is said as that, never as red; a part that passed on this commit
//      is not run again.
// Then: the app-open note, `npm pack`, HEAD still pinned, `npm i -g --prefix <its prefix> <tarball>`
// with EVERY npm that had the package (PATH, every nvm node, brew: not Mac-specific), each run
// with ITS OWN node and a clean env (an inherited `npm_config_prefix` from `npm run` made every
// npm resolve to the first one's prefix: 29 Kas c, d, e reached nvm 20 only), the spawn-helper
// chmod, and one proof line per prefix (its installed stamp); a prefix not on the pinned commit
// fails the run. Never `--force`, never a push.
// 6. AT INSTALL TIME (not only at the start), per prefix, under a lock on that prefix: the stamp it
// holds is read again and must be the pinned HEAD or an ancestor of it. Another cut that landed
// meanwhile (20 Dec: ed60177b8 overwrote 6e5e2ed61, both from a7b7c5e80) stops this install with the
// lost commits named; `--accept-drop "<why>"` is the owner's explicit rollback. An unreadable stamp
// warns and goes on.
// 7. After a full install on a Mac, the release checks of this code start in the background
// (scripts/release/checks.mjs): publishing this version later reads their receipt and repeats nothing.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startInBackground } from './release/checks.mjs';
import { staleDist } from './verify/lib/preflight.mjs';

const SHA_RE = /^[0-9a-f]{40,64}$/;
// About 1000 files in ONE 20-minute process never finished on a loaded Mac (2026-12-22), and 100
// did not either at load 90 to 110 (2026-12-26). A part must end well inside its limit, because only
// a passed part is remembered: a stop then costs minutes.
export const PART_SIZE = 25;
export const PART_TIMEOUT_MS = 20 * 60_000;
/** A file that alone runs for minutes (real git, real processes): a part of its own. */
const LONG_FILE_RE = /\.e2e\.test\./;

/** Every file exactly once: parts of PART_SIZE, then each long file alone. */
export function planParts(files) {
  const rest = files.filter((f) => !LONG_FILE_RE.test(f));
  const parts = [];
  for (let i = 0; i < rest.length; i += PART_SIZE) parts.push(rest.slice(i, i + PART_SIZE));
  return [...parts, ...files.filter((f) => LONG_FILE_RE.test(f)).map((f) => [f])];
}

export function parseArgs(argv) {
  const installedFrom = new Map();
  let acceptDrop = null;
  let release = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === '--installed-from' || a.startsWith('--installed-from=')) {
      const v = a.includes('=') && a.startsWith('--installed-from=') ? a.slice('--installed-from='.length) : val();
      const eq = v.lastIndexOf('=');
      if (eq <= 0 || eq === v.length - 1) throw new Error(`--installed-from wants <npm>=<ref>, got "${v}"`);
      installedFrom.set(v.slice(0, eq), v.slice(eq + 1));
    } else if (a === '--accept-drop' || a.startsWith('--accept-drop=')) {
      const v = a.startsWith('--accept-drop=') ? a.slice('--accept-drop='.length) : val();
      if (!v.trim()) throw new Error('--accept-drop needs the owner\'s reason');
      acceptDrop = v.trim();
    } else if (a === '--release' || a.startsWith('--release=')) {
      const v = a.startsWith('--release=') ? a.slice('--release='.length) : val();
      if (!v.trim()) throw new Error('--release needs the release it is for');
      release = v.trim();
    } else throw new Error(`unknown argument ${a}`);
  }
  return { installedFrom, acceptDrop, release };
}

/** Every distinct real `npm` on PATH, plus the npm running this script (`npm_execpath`). */
export function npmCandidates(env = process.env, platform = process.platform, fs = { existsSync, realpathSync }) {
  const names = platform === 'win32' ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm'];
  const seen = new Set();
  const out = [];
  const add = (p) => {
    if (!p || !isAbsolute(p) || !fs.existsSync(p)) return;
    let real;
    try { real = fs.realpathSync(p); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    out.push(p);
  };
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const n of names) { if (fs.existsSync(join(dir, n))) { add(join(dir, n)); break; } }
  }
  // npm_execpath is <prefix>/lib/node_modules/npm/bin/npm-cli.js (Windows: <prefix>/node_modules/…):
  // its npm is <prefix>/bin/npm (Windows: <prefix>/npm.cmd).
  const exec = env.npm_execpath;
  if (exec && /npm-cli\.js$/.test(exec)) {
    const mods = dirname(dirname(dirname(exec)));
    add(resolve(platform === 'win32' ? join(mods, '..', names[0]) : join(mods, '..', '..', 'bin', names[0])));
  }
  return out;
}

/** npms PATH may not list: every nvm node (under $NVM_DIR/versions/node) and the two brew prefixes. */
export function knownNpms(env = process.env, platform = process.platform, fs = { existsSync, readdirSync }) {
  if (platform === 'win32') return [];
  const out = [];
  if (env.NVM_DIR) {
    const base = join(env.NVM_DIR, 'versions', 'node');
    try { for (const v of fs.readdirSync(base)) out.push(join(base, v, 'bin', 'npm')); } catch { /* no nvm */ }
  }
  out.push('/opt/homebrew/bin/npm', '/usr/local/bin/npm');
  return out.filter((p) => fs.existsSync(p));
}

/**
 * The env an npm runs in: none of the npm_config_ / NPM_CONFIG_ vars or PREFIX inherited from the npm that
 * started this script (that is what pinned every child to one prefix), and the npm's own bin dir
 * first on PATH so `#!/usr/bin/env node` is ITS node.
 */
export function cleanNpmEnv(env, npm, platform = process.platform) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^npm_/i.test(k) || /^prefix$/i.test(k)) continue;
    out[k] = v;
  }
  const pathKey = platform === 'win32' ? (Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path') : 'PATH';
  out[pathKey] = [dirname(npm), env[pathKey] ?? env.PATH ?? ''].filter(Boolean).join(delimiter);
  return out;
}

/** A package dir's stamp, refusing a symlinked stamp or a dir that resolves elsewhere (K6). */
export function readStamp(pkgDir) {
  try {
    const file = join(pkgDir, 'dist', 'build-commit.json');
    const st = lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const real = realpathSync(file);
    if (!real.startsWith(realpathSync(pkgDir))) return null;
    const j = JSON.parse(readFileSync(file, 'utf-8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

/**
 * The receipt check (K4 step 4): proceed ONLY if stdout parses, `from.sha` is the pinned sha,
 * `drops.asked` is exactly the asked set, no `drops.errors`, one row per asked entry.
 */
export function checkReceipt(stdout, { pinned, asked }) {
  let r;
  try { r = JSON.parse(stdout); } catch { return { ok: false, reason: 'super returns did not answer JSON' }; }
  if (!r || typeof r !== 'object' || !r.from || !r.drops) return { ok: false, reason: 'super returns answered no report' };
  if (r.from.sha !== pinned) return { ok: false, reason: `the report is of ${String(r.from.sha).slice(0, 12)}, not the pinned ${pinned.slice(0, 12)}` };
  const key = (e) => `${e.npm}\u0000${e.installed ?? e.sha}`;
  const want = new Set(asked.map(key));
  const got = new Set((r.drops.asked ?? []).map(key));
  if (asked.length > 0 && (want.size !== got.size || [...want].some((k) => !got.has(k)))) return { ok: false, reason: 'the report answered another set of installed builds than the one asked' };
  if ((r.drops.errors ?? []).length) return { ok: false, reason: `the drops could not be read: ${r.drops.errors.map((e) => `${e.npm}: ${e.error}`).join('; ')}` };
  if (asked.length > 0) {
    for (const a of asked) {
      const rows = (r.drops.rows ?? []).filter((x) => x.npm === a.npm && x.installed === a.sha);
      if (rows.length !== 1) return { ok: false, reason: `no single drops row for ${a.npm}` };
    }
  }
  return { ok: true, report: r };
}

/**
 * One install at a time per global prefix: an atomic mkdir lock in the home dir (shared by every
 * session of the user, unlike a sandbox's $TMPDIR). A dead owner's lock is stolen by RENAMING it to
 * a unique tomb first (only one thief wins the rename), and the tomb's pid is re-checked: a live one
 * means a fresh lock was taken meanwhile, so it is put back. `unlock` removes only a lock that is
 * still ours.
 */
export async function lockPrefix(prefix, { dir = join(homedir(), '.dreamcontext'), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } }, waitMs = 10 * 60_000, warn = () => {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, `install-cut-${createHash('sha1').update(prefix).digest('hex').slice(0, 12)}.lock`);
  const mine = String(process.pid);
  const start = Date.now();
  let told = false;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), mine);
      return () => {
        try { if (readFileSync(join(lock, 'pid'), 'utf-8') === mine) rmSync(lock, { recursive: true, force: true }); } catch { /* gone or taken over */ }
      };
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
    }
    let pid = NaN;
    try { pid = Number(readFileSync(join(lock, 'pid'), 'utf-8')); } catch { /* being written */ }
    if (Number.isInteger(pid) && pid > 0 && !alive(pid)) {
      const tomb = `${lock}.${process.pid}.${Date.now()}.dead`;
      try { renameSync(lock, tomb); } catch { continue; } // someone else took it: look again
      let held = NaN;
      try { held = Number(readFileSync(join(tomb, 'pid'), 'utf-8')); } catch { /* none */ }
      if (Number.isInteger(held) && held > 0 && alive(held)) { try { renameSync(tomb, lock); } catch { /* lost the race: loop */ } }
      else rmSync(tomb, { recursive: true, force: true });
      continue;
    }
    if (Date.now() - start > waitMs) throw new Error(`another install:cut (pid ${pid}) holds ${prefix} for over ${Math.round(waitMs / 60_000)} min`);
    if (!told) { told = true; warn(`  another install:cut is installing into ${prefix}; waiting for it`); }
    await sleep(2000);
  }
}

const defaultRun = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: o.inherit ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'], cwd: o.cwd, env: o.env, timeout: o.timeout ?? 30 * 60_000, shell: process.platform === 'win32' && /\.cmd$/i.test(cmd) });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error?.message ?? ''), timedOut: r.error?.code === 'ETIMEDOUT', signal: r.signal ?? null };
};

export async function installCut({ cwd = process.cwd(), argv = process.argv.slice(2), env = process.env, run = defaultRun, log = console.log, warn = console.error, npms, lockOpts, startChecks = run === defaultRun && process.platform === 'darwin' ? startInBackground : null } = {}) {
  const stop = (why) => { warn(`install:cut STOPPED: ${why}`); return 1; };
  let args;
  try { args = parseArgs(argv); } catch (err) { return stop(err.message); }
  const git = (a) => run('git', a, { cwd });

  // 1. Pin HEAD; a dirty worktree is refused.
  const head = git(['rev-parse', '--verify', 'HEAD']).stdout.trim();
  if (!SHA_RE.test(head)) return stop('HEAD is not a commit');
  const pinned = head;
  if (git(['status', '--porcelain']).stdout.trim()) return stop('the worktree has uncommitted changes: commit them first (the install must be exactly one commit)');
  log(`install:cut: pinned ${pinned.slice(0, 12)}`);

  // 2. Build; its stamp must be the pinned commit. A clean build of this very commit is already
  // there when the job just built it (`npm run build && npm run install:cut`): building it again
  // cost a 4-file phone fix two more minutes per try on a loaded Mac (2026-12-20).
  // The stamp alone is not proof: `build:cli` copies whatever `dashboard/dist` holds and stamps HEAD,
  // so a UI older than its sources would be installed under this commit (2026-12-23).
  const had = readStamp(cwd);
  const stale = existsSync(join(cwd, 'dashboard', 'index.html')) ? staleDist(cwd) : null;
  if (stale) log(`install:cut: building again: ${stale.why}`);
  if (!stale && had && had.sha === pinned && had.dirty === false) log(`install:cut: dist is already a clean build of ${pinned.slice(0, 12)}; not building it again`);
  else if (run('npm', ['run', 'build'], { cwd, inherit: true }).code !== 0) return stop('npm run build failed');
  const built = readStamp(cwd);
  if (!built || built.sha !== pinned) return stop(`dist/build-commit.json is ${built?.sha ? built.sha.slice(0, 12) : 'missing'}, not the pinned ${pinned.slice(0, 12)}`);

  // 3. Every npm (PATH, nvm, brew), each with its own env and its own global prefix, and the stamp
  // of the dreamcontext each holds. Two npms with one prefix are one target.
  const found = [];
  const seenPrefix = new Map();
  const candidates = npms ?? [...npmCandidates(env), ...knownNpms(env)];
  const seenNpm = new Set();
  for (const npm of candidates) {
    let real = npm;
    try { real = realpathSync(npm); } catch { /* a stub path */ }
    if (seenNpm.has(real)) continue;
    seenNpm.add(real);
    const npmEnv = cleanNpmEnv(env, npm);
    const prefix = run(npm, ['prefix', '-g'], { env: npmEnv }).stdout.trim();
    const root = run(npm, ['root', '-g'], { env: npmEnv }).stdout.trim();
    const pkg = root ? join(root, 'dreamcontext') : '';
    if (!prefix || !pkg) return stop(`${npm} did not answer its global prefix (prefix -g: "${prefix}", root -g: "${root}")`);
    if (seenPrefix.has(prefix)) { log(`  ${npm}: same prefix ${prefix} as ${seenPrefix.get(prefix)}, one install covers it`); continue; }
    seenPrefix.set(prefix, npm);
    if (!existsSync(join(pkg, 'package.json'))) { log(`  ${npm} (${prefix}): dreamcontext not installed, skipped`); continue; }
    const named = args.installedFrom.get(npm);
    let sha = null;
    if (named) {
      const r = git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${named}^{commit}`]).stdout.trim();
      if (!SHA_RE.test(r)) return stop(`--installed-from ${npm}=${named}: not a commit here`);
      sha = r;
    } else {
      const st = readStamp(pkg);
      if (st?.sha && SHA_RE.test(st.sha) && git(['cat-file', '-e', `${st.sha}^{commit}`]).code === 0) {
        sha = st.sha;
        if (st.dirty) warn(`  ${npm}: its installed build was made from a dirty worktree; its uncommitted part is not checked`);
      } else {
        return stop(`${npm} holds a dreamcontext with ${st?.sha ? `stamp ${st.sha.slice(0, 12)}, not a commit of this repo` : 'no build stamp'}: name what it holds with --installed-from ${npm}=<ref>`);
      }
    }
    found.push({ npm, pkg, prefix, env: npmEnv, sha });
    log(`  ${npm} (${prefix}): installed ${sha.slice(0, 12)}`);
  }
  const asked = found.map((f) => ({ npm: f.npm, sha: f.sha }));

  // 4. The receipt.
  const q = ['dist/index.js', 'super', 'returns', '--from', pinned, '--json', ...asked.flatMap((a) => ['--installed-from', `${a.npm}=${a.sha}`])];
  const rr = run(process.execPath, q, { cwd, timeout: 10 * 60_000 });
  const receipt = checkReceipt(rr.stdout, { pinned, asked });
  if (!receipt.ok) return stop(`${receipt.reason}${rr.stderr.trim() ? ` (${rr.stderr.trim().slice(0, 300)})` : ''}`);
  const report = receipt.report;
  if (report.error) warn(`  dev side: ${report.error} (not blocking)`);
  const dropping = (report.drops.rows ?? []).filter((x) => (x.groups ?? []).length > 0);
  if (dropping.length) {
    for (const row of dropping) {
      warn(`  ${row.npm} @ ${String(row.installed).slice(0, 12)} would LOSE:`);
      for (const g of row.groups) { warn(`    ${g.name}`); for (const c of g.commits ?? []) warn(`      ${String(c.sha).slice(0, 9)} ${c.subject}`); }
    }
    if (!args.acceptDrop) return stop('installing this cut would drop the work above from an installed build: bring it into the cut, or the owner says why it may go with --accept-drop "<why>"');
    warn(`  dropped on the owner's word: ${args.acceptDrop}`);
    const stampFile = join(cwd, 'dist', 'build-commit.json');
    const st = JSON.parse(readFileSync(stampFile, 'utf-8'));
    st.acceptedDrops = { why: args.acceptDrop, at: new Date().toISOString(), rows: dropping.map((x) => ({ npm: x.npm, installed: x.installed, groups: x.groups.map((g) => g.name) })) };
    writeFileSync(stampFile, JSON.stringify(st, null, 2) + '\n');
  }

  // 4b. The path guards: tests that read a file this cut changes BY PATH (a briefing, a manifest,
  // a hash table, a CSS file). `vitest related` follows imports only and never picks them, so
  // branches merged green while they were red (18 red files on the installed cut, 2026-12-19).
  // Run over what changed since each installed build, with the CLI just built; red stops here.
  // A job's install runs its RELATED tests only (owner 2026-12-20): the guards that name a file it
  // changed and the tests that import one directly (`builder guards --named`). The folder walkers
  // (44 of a 4-file phone fix's 48) belong to a release: `--release "<why>"` runs them all.
  const guards = new Set();
  if (args.release) log(`install:cut: release (${args.release}): every path guard runs`);
  for (const sha of new Set(found.map((f) => f.sha))) {
    const g = run(process.execPath, ['dist/index.js', 'builder', 'guards', '--since', sha, ...(args.release ? [] : ['--named'])], { cwd, timeout: 5 * 60_000 });
    if (g.code !== 0) return stop(`builder guards --since ${sha.slice(0, 12)} failed${g.stderr.trim() ? ` (${g.stderr.trim().slice(0, 300)})` : ''}`);
    for (const line of g.stdout.split('\n')) if (/\.test\.[cm]?[tj]sx?$/.test(line.trim())) guards.add(line.trim());
  }
  // --passWithNoTests: on Windows every guard may sit on the skip list (tests/windows-skip.ts);
  // nothing to run is not a red.
  if (guards.size > 0) {
    const files = [...guards].sort();
    const parts = planParts(files);
    const total = parts.length;
    log(`install:cut: ${files.length} ${args.release ? 'path guard' : 'related'} test file(s) of what this cut changes; running them in ${total} part(s)`);
    // One empty marker per passed part, named by the commit and the part's file list. In the
    // repo's common git dir: never in the worktree, which must stay clean.
    const common = git(['rev-parse', '--git-common-dir']).stdout.trim();
    const passed = common ? join(resolve(cwd, common), 'dc-install-passed') : null;
    for (let i = 0; i < total; i++) {
      const part = parts[i];
      const name = `part ${i + 1} of ${total} (${part.length} file(s))`;
      const marker = passed && join(passed, createHash('sha1').update([pinned, ...part].join('\n')).digest('hex'));
      if (marker && existsSync(marker)) { log(`install:cut: ${name} already passed on this commit; not run again`); continue; }
      log(`install:cut: ${name}`);
      const t = run('npx', ['vitest', 'run', '--maxWorkers=2', '--passWithNoTests', ...part], { cwd, inherit: true, timeout: PART_TIMEOUT_MS });
      if (t.timedOut) return stop(`${name} ran out of time (${PART_TIMEOUT_MS / 60_000} min). That is not a red test (check the output above for one): run install:cut again, passed parts are not repeated`);
      if (t.signal) return stop(`${name} was killed (${t.signal}) before it finished: run install:cut again, passed parts are not repeated`);
      if (t.code !== 0) return stop(`path guard tests are red in ${name} (above): fix them on a branch, merge, and run install:cut again`);
      // Only a run over exactly the pinned commit counts.
      const still = git(['rev-parse', '--verify', 'HEAD']).stdout.trim() === pinned && !git(['status', '--porcelain']).stdout.trim();
      if (marker && still) {
        try { mkdirSync(passed, { recursive: true }); writeFileSync(marker, ''); } catch { /* no memo: a rerun just repeats this part */ }
      }
    }
  }

  // 5. Install the tarball with each npm that had the package.
  const appOpen = process.platform === 'win32'
    ? /dreamcontext-desktop/i.test(run('tasklist', []).stdout)
    : run('pgrep', ['-f', 'dreamcontext-desktop']).code === 0;
  // Never quit it from here or from the agent that runs this: an agent inside the app would end
  // its own session (incident 2026-11-29). The restart is the owner's.
  if (appOpen) log('install:cut: the app is open; its run cards and terminal keep working. Do NOT quit it yourself (a chat inside the app would end with it): tell the owner the new version starts after he quits the app (Cmd-Q) and reopens it.');
  const pack = run('npm', ['pack', '--silent'], { cwd });
  const tarball = pack.stdout.trim().split('\n').filter(Boolean).pop();
  if (pack.code !== 0 || !tarball) return stop(`npm pack failed: ${pack.stderr.trim().slice(0, 300)}`);
  if (git(['rev-parse', '--verify', 'HEAD']).stdout.trim() !== pinned) return stop('HEAD moved during the build: run install:cut again');
  const tgz = join(cwd, tarball);
  const done = [];
  const missed = [];
  for (const f of found) {
    let unlock;
    try { unlock = await lockPrefix(f.prefix, { ...lockOpts, warn }); } catch (err) { return stop(err.message); }
    try {
    // Re-read what this prefix holds NOW: another cut may have landed since step 3.
    const cur = readStamp(f.pkg)?.sha ?? null;
    if (!cur || !SHA_RE.test(cur)) {
      warn(`  ${f.npm} (${f.prefix}): its installed stamp is unreadable at install time; cannot check what it holds, installing anyway`);
    } else if (cur !== pinned) {
      const unknown = git(['cat-file', '-e', `${cur}^{commit}`]).code !== 0;
      const notAncestor = !unknown && git(['merge-base', '--is-ancestor', cur, pinned]).code !== 0;
      if (unknown || notAncestor) {
        const landed = cur !== f.sha;
        const lost = unknown ? '' : git(['log', '--format=%h %s', '-n', '30', cur, `^${pinned}`]).stdout.trim();
        warn(`  ${f.npm} (${f.prefix}) now holds ${cur.slice(0, 12)}${landed ? ` (it held ${f.sha.slice(0, 12)} when this run started: another install landed meanwhile)` : ''}, ${unknown ? 'which is not a commit of this repo' : `which is NOT an ancestor of ${pinned.slice(0, 12)}. Installing would LOSE`}:`);
        for (const l of lost.split('\n').filter(Boolean)) warn(`      ${l}`);
        // The owner's --accept-drop covered what step 4 showed him: never a build that landed since.
        if (!args.acceptDrop || landed) {
          return stop(`installing ${pinned.slice(0, 12)} into ${f.prefix} would drop ${unknown ? 'an unknown build' : 'the commits above'}. Merge the branch that holds ${cur.slice(0, 12)} into this one (or this one into it), then run install:cut again${args.acceptDrop ? ' (--accept-drop does not cover a build that landed after it was shown)' : '; the owner\'s explicit rollback is --accept-drop "<why>"'}`);
        }
        warn(`  rolled back on the owner's word: ${args.acceptDrop}`);
      }
    }
    const r = run(f.npm, ['i', '-g', '--prefix', f.prefix, tgz], { inherit: true, env: f.env });
    if (r.code !== 0) {
      warn(`install:cut FAILED with ${f.npm}. Now: ${done.map((d) => `${d.npm} holds ${pinned.slice(0, 12)}`).concat(found.filter((x) => x !== f && !done.includes(x)).map((x) => `${x.npm} still holds ${x.sha.slice(0, 12)}`)).concat([`${f.npm} still holds ${f.sha.slice(0, 12)} (or a partial install)`]).join('; ')}`);
      return 1;
    }
    // npm i -g writes node-pty's spawn-helper without its execute bit (build pattern, 2026-11-14).
    try {
      const pre = join(f.pkg, 'node_modules', 'node-pty', 'prebuilds');
      for (const d of readdirSync(pre)) { const h = join(pre, d, 'spawn-helper'); if (existsSync(h)) chmodSync(h, 0o755); }
    } catch { /* no node-pty prebuilds on this platform */ }
    // The proof: what this prefix holds NOW, read from disk, not from npm's exit code.
    const now = readStamp(f.pkg)?.sha ?? null;
    log(`install:cut: proof ${f.prefix}: ${now ? now.slice(0, 12) : 'no stamp'} (${f.pkg}/dist/build-commit.json)`);
    if (now === pinned) done.push(f); else missed.push({ f, now });
    } finally { unlock(); }
  }
  if (missed.length) {
    warn(`install:cut FAILED: ${missed.length} prefix(es) are not on ${pinned.slice(0, 12)}: ${missed.map((m) => `${m.f.prefix} holds ${m.now ? m.now.slice(0, 12) : 'no stamp'}`).join('; ')}`);
    return 1;
  }
  if (!found.length) log('install:cut: no npm on PATH had dreamcontext installed; built and packed only.');
  const awaiting = (report.awaiting ?? []).length;
  log(`install:cut: installed ${pinned.slice(0, 12)} with ${done.length} npm(s); stamp ${JSON.stringify(readStamp(cwd))}`);
  log(`install:cut: ${awaiting} branch(es) of this cut are not back in dev yet${awaiting ? ': `dreamcontext super returns` lists them' : ''}.`);
  if (startChecks && done.length) {
    // The install stands whatever happens here: a release without a receipt is refused, never broken.
    try { log(`install:cut: the release checks of this code run in the background (log ${startChecks(cwd)}); publishing it later repeats none of them.`); } catch (err) { warn(`install:cut: the release checks did not start (${err.message}); before a publish: npm run release:checks`); }
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installCut().then((code) => { process.exitCode = code; });
}
