/**
 * V1 parity harness (plan hafiza-v2-ayar, criterion 1): on brains with no V2 mark, the new build
 * behaves exactly like 8a99127b4 (the memory-free cut, 0.50.5).
 *
 *   HOME=<fake home under the temp dir> PARITY_REAL_HOME=$HOME_REAL \
 *     node scripts/verify/memory-v1-parity.mts            (through `dreamcontext builder heavy --`)
 *
 * Inputs (env): PARITY_REAL_HOME (required: where the real brains are read from, never written),
 * PARITY_NEW_CLI (default dist/index.js of this repo: build first), PARITY_OLD_CLI (a built
 * 8a99127b4 dist/index.js; when unset the harness builds one in $PARITY_DIR/base with this repo's
 * node_modules), PARITY_DC_BRAIN (default ~/projects/dreamcontext-brain), PARITY_SECOND_BRAIN (required,
 * the other brain to compare), PARITY_DIR (default $TMPDIR/hafiza-v2-ayar/parity).
 *
 * Every fixture is a local `git clone --shared` (hooks off, remote removed: nothing can be pushed).
 * Each command runs on an old-CLI copy and a new-CLI copy of the same fixture, in the same order;
 * outputs are compared after normalising times, durations and the copy's own path, then the two
 * copies' file trees are compared. Exit 0 = every check equal, 1 = a difference (printed).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = process.env;
const REAL_HOME = env.PARITY_REAL_HOME ?? '';
const HOME = homedir();
const TMP = tmpdir().replace(/\/$/, '');
if (!REAL_HOME || HOME === REAL_HOME || !(HOME.startsWith(TMP) || HOME.startsWith('/tmp/') || HOME.startsWith('/private/'))) {
  console.error('Run with HOME set to a fresh fake home under the temp dir and PARITY_REAL_HOME set to the real one.');
  process.exit(2);
}
const BASE_REF = '8a99127b4';
const DIR = env.PARITY_DIR ?? join(TMP, 'hafiza-v2-ayar', 'parity');
const NEW_CLI = env.PARITY_NEW_CLI ?? join(REPO, 'dist', 'index.js');
const DC = env.PARITY_DC_BRAIN ?? join(REAL_HOME, 'projects', 'dreamcontext-brain');
const SECOND = env.PARITY_SECOND_BRAIN ?? (() => { throw new Error('PARITY_SECOND_BRAIN: the second brain to compare'); })();
mkdirSync(DIR, { recursive: true });

const out: string[] = [];
const say = (s = ''): void => { out.push(s); console.log(s); };
const fails: string[] = [];
const check = (ok: boolean, what: string, detail?: string): void => {
  if (!ok) fails.push(what);
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok && detail) say(detail.split('\n').slice(0, 40).map((l) => `    ${l}`).join('\n'));
};

// ─── The old CLI ──────────────────────────────────────────────────────────────

function oldCli(): string {
  if (env.PARITY_OLD_CLI) return env.PARITY_OLD_CLI;
  const base = join(DIR, 'base');
  const cli = join(base, 'dist', 'index.js');
  if (existsSync(cli)) return cli;
  rmSync(base, { recursive: true, force: true });
  execFileSync('git', ['-C', REPO, 'worktree', 'add', '--detach', base, BASE_REF], { stdio: 'ignore' });
  symlinkSync(join(REPO, 'node_modules'), join(base, 'node_modules'));
  execFileSync(join(REPO, 'node_modules', '.bin', 'tsup'), [], { cwd: base, stdio: 'inherit', env: { ...env, DREAMCONTEXT_SKIP_DASHBOARD: '1' } });
  return cli;
}

const OLD_CLI = oldCli();
if (!existsSync(NEW_CLI)) { console.error(`No new build at ${NEW_CLI}: build first.`); process.exit(3); }
say(`old: ${OLD_CLI}\nnew: ${NEW_CLI}`);

// ─── Fixtures ───────────────────────────────────────────────────────────────

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=parity', '-c', 'user.email=parity@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });

function cloneBrain(name: string, repo: string): string {
  const dir = join(DIR, name);
  rmSync(dir, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--shared', repo, dir], { stdio: 'ignore' });
  git(dir, 'remote', 'remove', 'origin');
  // V1: no mark, whatever the source brain holds.
  rmSync(join(dir, '_dream_context', 'core', 'memory.json'), { force: true });
  return dir;
}

// Each CLI gets its own home under the fake one: per-session markers (the once-a-session
// authorization line), global installs and caches live there, and a shared home would let the
// side that runs first change what the other prints.
const HOME_OLD = join(HOME, 'old');
const HOME_NEW = join(HOME, 'new');
for (const h of [HOME_OLD, HOME_NEW]) { rmSync(h, { recursive: true, force: true }); mkdirSync(h, { recursive: true }); }
const homeOf = (cli: string): string => (cli === OLD_CLI ? HOME_OLD : HOME_NEW);

const cliEnv = (home: string): NodeJS.ProcessEnv => ({
  ...env,
  HOME: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  DREAMCONTEXT_RECALL_MODE: 'raw',
  DREAMCONTEXT_BRAIN_SYNC: '0',
  DREAMCONTEXT_NO_UPDATE_CHECK: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
});

function run(cli: string, cwd: string, args: string[], input?: string): string {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, env: cliEnv(homeOf(cli)), input, encoding: 'utf-8', timeout: 120_000 });
  return `exit ${r.status}\n--- stdout\n${r.stdout ?? ''}\n--- stderr\n${r.stderr ?? ''}`;
}

/** Times, durations, pids, run ids, each side's home and the copy's own path vary between two honest runs. */
function normalise(text: string, dirs: string[]): string {
  let t = text;
  for (const d of dirs) t = t.split(d).join('<FIX>');
  for (const h of [HOME_OLD, HOME_NEW]) t = t.split(h).join('<HOME>');
  return t
    .replace(/\bsleep-\d{8}-[a-z0-9]{6}\b/g, '<RUN>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?/g, '<ISO>')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, '<HH:MM>')
    .replace(/\b\d+(\.\d+)?\s?(ms|s|sec|seconds|min|minutes)\b/g, '<DUR>')
    .replace(/\bpid[ =:]\s*\d+/gi, 'pid <N>')
    .replace(/\b\d+[smhd] ago\b/g, '<AGO>')
    // A non-memory fix on both versions: `automations create` requires --title, so the snapshot's
    // empty-automations hint names it (+18 chars, which also moves the snapshot's own size line).
    .replace('`dreamcontext automations create <slug> --agent <member>`', '`dreamcontext automations create <slug> --title "<title>" --agent <member>`')
    .replace(/the snapshot is [\d,]+ chars/g, 'the snapshot is <N> chars')
    .replace(/[\d,]+ chars are never-evict/g, '<N> chars are never-evict')
    .replace(/_[\d,]+ more chars did not fit/g, '_<N> more chars did not fit');
}

const VOLATILE = [
  /^\.git\//, /(^|\/)state\/\.locks\//, /(^|\/)state\/\.hook-/, /(^|\/)state\/\.recall-/, /\.log$/, /(^|\/)\.cache\//,
  /(^|\/)state\/\.session-/, /(^|\/)state\/\.usage/, /(^|\/)state\/\.served/, /(^|\/)state\/\.timing/,
  // The recall corpus cache: git-ignored, its shard names carry a build fingerprint and a time.
  /(^|\/)\.recall-cache\//,
  // Pattern shim stamps: a hash of the copy's own path.
  /(^|\/)state\/\.patterns-shims\.json$/,
];

/**
 * A text file's content as compared: two honest runs differ in times, run ids, nonces and mtime
 * signatures. `pendingMigrationNoticesAt`/`ShownAt` are declared class (c) in file-classes.md
 * (sleep-consolidation.ts, migrate-and-stamp.ts: a fix for both versions), so they are left out.
 */
function comparable(rel: string, buf: Buffer, root: string): Buffer | string {
  if (!/\.(json|jsonl|md)$/.test(rel)) return buf;
  return normalise(buf.toString('utf-8'), [root])
    .replace(/(":\s?)1\d{12}(\.\d+)?\b/g, '$1<EPOCH_MS>')
    .replace(/"nonce": ?"[0-9a-f]+"/g, '"nonce":"<N>"')
    .replace(/"sig": ?"\d+:[\d.]+"/g, '"sig":"<SIG>"')
    .replace(/"run": ?"[a-z0-9]{8}-[0-9a-f]{6}"/g, '"run":"<RUN>"')
    .replace(/,?\n?\s*"pendingMigrationNotices(Shown)?At": ?"<ISO>"/g, '');
}

function tree(root: string): Map<string, string> {
  const m = new Map<string, string>();
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      const rel = relative(root, p);
      if (VOLATILE.some((re) => re.test(rel + (lstatSync(p).isDirectory() ? '/' : '')))) continue;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) m.set(rel, 'link');
      else if (st.isDirectory()) walk(p);
      else if (st.isFile()) m.set(rel, createHash('sha256').update(comparable(rel, readFileSync(p), root)).digest('hex'));
    }
  };
  walk(root);
  return m;
}

function treeDiff(a: Map<string, string>, b: Map<string, string>): string[] {
  const d: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) d.push(`${b.has(k) ? '~' : '-'} ${k}`);
  for (const k of b.keys()) if (!a.has(k)) d.push(`+ ${k}`);
  return d.sort();
}

// ─── Criterion 1: commands on two brains ───────────────────────────────────

const PROMPT = 'How do we ship a release and what must the agent never do before the owner says yes?';
const hookInput = (cwd: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ session_id: 'parity-session', cwd, transcript_path: join(cwd, 'parity.jsonl'), ...extra });

const COMMANDS: Array<{ name: string; args: string[]; input?: (cwd: string) => string }> = [
  { name: 'snapshot', args: ['snapshot'] },
  { name: 'SessionStart hook', args: ['hook', 'session-start'], input: (c) => hookInput(c, { hook_event_name: 'SessionStart', source: 'startup' }) },
  { name: 'UserPromptSubmit hook (recall raw)', args: ['hook', 'user-prompt-submit'], input: (c) => hookInput(c, { hook_event_name: 'UserPromptSubmit', prompt: PROMPT }) },
  { name: 'Stop hook', args: ['hook', 'stop'], input: (c) => hookInput(c, { hook_event_name: 'Stop' }) },
  { name: 'sleep status', args: ['sleep', 'status'] },
  { name: 'sleep auto status', args: ['sleep', 'auto', 'status'] },
  { name: 'learn list', args: ['learn', 'list'] },
  { name: 'guide engineering/release', args: ['guide', 'engineering/release'] },
  { name: 'memory recall', args: ['memory', 'recall', 'release', 'owner', '--plain'] },
  { name: 'config round-trip', args: ['config', 'get', 'sleep'] },
  { name: 'sleep start (packet head)', args: ['sleep', 'start'] },
  { name: 'sleep done (seeded cycle)', args: ['sleep', 'done', 'parity cycle: nothing consolidated'] },
];

function brainParity(label: string, repo: string): void {
  if (!existsSync(join(repo, '_dream_context'))) { say(`SKIP ${label}: no brain at ${repo}`); return; }
  const a = cloneBrain(`${label}-old`, repo);
  const b = cloneBrain(`${label}-new`, repo);
  const recordsBefore = existsSync(join(b, '_dream_context', 'core', 'records.jsonl'));
  for (const c of COMMANDS) {
    const oa = normalise(run(OLD_CLI, a, c.args, c.input?.(a)), [a]);
    const ob = normalise(run(NEW_CLI, b, c.args, c.input?.(b)), [b]);
    const head = c.name.startsWith('sleep start') ? (s: string) => s.split('\n').slice(0, 40).join('\n') : (s: string) => s;
    check(head(oa) === head(ob), `${label}: ${c.name} output equals ${BASE_REF}`, firstDiff(head(oa), head(ob)));
  }
  const d = treeDiff(tree(a), tree(b));
  check(d.length === 0, `${label}: the brain's files after every command equal ${BASE_REF}'s`, d.join('\n'));
  check(!existsSync(join(b, '_dream_context', 'core', 'memory.json')), `${label}: no V1 command creates core/memory.json`);
  if (!recordsBefore) check(!existsSync(join(b, '_dream_context', 'core', 'records.jsonl')), `${label}: no V1 command creates core/records.jsonl`);
}

function firstDiff(a: string, b: string): string {
  const x = a.split('\n'); const y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return `line ${i + 1}\n  old: ${x[i] ?? '<none>'}\n  new: ${y[i] ?? '<none>'}`;
  }
  return '';
}

// ─── Criterion 1: init and install ─────────────────────────────────────────

function emptyProject(name: string): string {
  const dir = join(DIR, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  return dir;
}

const INIT_ARGS = ['init', '--yes', '--name', 'parity-fixture', '--description', 'A fictional project', '--platforms', 'claude'];

const INSTALL_ARGS = [['install-skill', '--platforms', 'claude'], ['install-instructions', '--platforms', 'claude', '--mode', 'append']];
// Stamped with the time of the run (updated_at / updatedAt), never content.
const STAMPED = /state\/\.(install-manifest|config|platforms)\.json$/;

/** init + the per-project install (skills, agents, hooks, CLAUDE.md block) by one CLI. */
function initAndInstall(cli: string, dir: string): string {
  let o = normalise(run(cli, dir, INIT_ARGS), [dir]);
  for (const args of INSTALL_ARGS) o += normalise(run(cli, dir, args), [dir]);
  return o;
}

const sessionStart = (cli: string, dir: string): void => {
  for (let i = 0; i < 2; i++) run(cli, dir, ['hook', 'session-start'], hookInput(dir, { hook_event_name: 'SessionStart', source: 'startup' }));
};

function installParity(): void {
  const a = emptyProject('install-old');
  const b = emptyProject('install-new');
  const oa = initAndInstall(OLD_CLI, a); const ob = initAndInstall(NEW_CLI, b);
  check(oa === ob, 'init + install-skill + install-instructions output equals', firstDiff(oa, ob));
  check(existsSync(join(b, '.claude', 'agents', 'sleep-state.md')), 'the fresh V1 install carries the four sleep specialists');
  const d = treeDiff(tree(a), tree(b)).filter((l) => !STAMPED.test(l));
  check(d.length === 0, `init scaffold and fresh V1 install (skills, agents, AGENTS.md, CLAUDE.md block) equal ${BASE_REF}'s`, d.join('\n'));

  // A project installed by the old CLI: two SessionStarts of the new CLI write under .claude/
  // exactly what two of the old CLI's write (both regenerate the pattern commands).
  const co = emptyProject('installed-by-old-o');
  const cn = emptyProject('installed-by-old-n');
  for (const c of [co, cn]) initAndInstall(OLD_CLI, c);
  sessionStart(OLD_CLI, co); sessionStart(NEW_CLI, cn);
  const ds = treeDiff(tree(join(co, '.claude')), tree(join(cn, '.claude'))).filter((l) => !/install-manifest/.test(l));
  check(ds.length === 0, `an ${BASE_REF}-installed project: two new SessionStarts write under .claude/ what two old ones write`, ds.join('\n'));

  // ...and after a 0.50.5 update.
  for (const c of [co, cn]) run(OLD_CLI, c, ['update', '--yes']);
  sessionStart(OLD_CLI, co); sessionStart(NEW_CLI, cn);
  const du = treeDiff(tree(join(co, '.claude')), tree(join(cn, '.claude'))).filter((l) => !/install-manifest/.test(l));
  check(du.length === 0, 'after a 0.50.5 update: two new SessionStarts write under .claude/ what two old ones write', du.join('\n'));

  // A V1 repair over a V2-shaped project restores HEAD's file set and removes sleep-coordinator.
  const v = emptyProject('v2-shaped');
  initAndInstall(OLD_CLI, v);
  sessionStart(OLD_CLI, v);
  const good = tree(join(v, '.claude'));
  const agents = join(v, '.claude', 'agents');
  for (const s of ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']) rmSync(join(agents, `${s}.md`), { force: true });
  copyFileSync(join(REPO, 'agents', 'sleep-coordinator.md'), join(agents, 'sleep-coordinator.md'));
  appendFileSync(join(v, '.claude', 'skills', 'dreamcontext', 'SKILL.md'), '\n<!-- dreamcontext-memory: v2 -->\n');
  run(NEW_CLI, v, ['hook', 'session-start'], hookInput(v, { hook_event_name: 'SessionStart', source: 'startup' }));
  const repaired = treeDiff(good, tree(join(v, '.claude'))).filter((l) => !/install-manifest/.test(l));
  check(repaired.length === 0, 'a V1 repair over a V2-shaped project restores the four sleep agents and removes sleep-coordinator', repaired.join('\n'));
}

// ─── Run ────────────────────────────────────────────────────────────────────

brainParity('dc', DC);
brainParity('second', SECOND);
installParity();

say('');
say(fails.length === 0 ? 'ALL PASS' : `${fails.length} FAIL`);
writeFileSync(join(DIR, 'parity-report.txt'), `${out.join('\n')}\n`);
process.exit(fails.length === 0 ? 0 : 1);
