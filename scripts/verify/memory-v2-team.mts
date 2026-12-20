/**
 * Two-clone team scenario (plan hafiza-v2-ayar, criteria 4 and 5): one teammate moves a synced
 * brain to V2; teammates on older CLIs and on the new CLI keep working on clones of it.
 *
 *   dreamcontext builder heavy -- env HOME=<fake home under /tmp> TEAM_OLD5=<0.50.5 dist> \
 *     TEAM_OLD2=<0.50.2 dist> node_modules/.bin/vite-node scripts/verify/memory-v2-team.mts
 *
 * vite-node runs the activation from source (activation is Settings-only, no CLI turns it on);
 * every CLI step runs a built dist in its own fake HOME. Both layouts run: `in-tree` and
 * `full-repo` (brainRepo.mode), each seeded by the 0.50.5 CLI with `.claude/` committed, through a
 * local bare origin (nothing leaves the machine; DREAMCONTEXT_BRAIN_SYNC=0).
 *
 * Criterion 4 (old teammate, 0.50.5 and 0.50.2): the snapshot shows the requires line verbatim;
 * learn, memory recall and a whole sleep start -> sleep done cycle run without error, and the four
 * specialists' agent files are present.
 * Criterion 5 (new teammate): the new CLI on a synced V2 clone leaves the local half V2-complete,
 * a second SessionStart writes nothing under .claude/, its snapshot carries no dc:requires text;
 * after a 0.50.5 teammate's update pushes V1 texts, one SessionStart repairs again and a second
 * writes nothing; the 0.50.5 teammate's rule is listed by `memory index --untagged`.
 * Exit 0 = every check passes, 1 = a failure (printed).
 */
// The migration registry first: importing the activation alone hits an import cycle (TDZ).
import '../../src/migrations/index.js';
import { activateMemoryV2 } from '../../src/lib/memory-v2-activate.js';
import { localHalfState } from '../../src/lib/memory-local-half.js';
import { REQUIRES_LINE, REQUIRES_OPEN } from '../../src/lib/requires-notice.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = process.env;
const HOME = homedir();
const TMP = tmpdir().replace(/\/$/, '');
if (!(HOME.startsWith(TMP) || HOME.startsWith('/tmp/') || HOME.startsWith('/private/'))) {
  console.error('Run with HOME set to a fake home under the temp dir.');
  process.exit(2);
}
const NEW = env.TEAM_NEW ?? join(REPO, 'dist', 'index.js');
const OLD5 = env.TEAM_OLD5 ?? '';
const OLD2 = env.TEAM_OLD2 ?? '';
for (const [n, p] of [['new', NEW], ['0.50.5', OLD5], ['0.50.2', OLD2]]) {
  if (!p || !existsSync(p)) { console.error(`No ${n} dist at '${p}' (TEAM_NEW / TEAM_OLD5 / TEAM_OLD2).`); process.exit(3); }
}
const DIR = env.TEAM_DIR ?? join(TMP, 'hafiza-v2-ayar', 'team');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

const out: string[] = [];
const say = (s = ''): void => { out.push(s); console.log(s); };
const fails: string[] = [];
const check = (ok: boolean, what: string, detail?: string): void => {
  if (!ok) fails.push(what);
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok && detail) say(detail.split('\n').slice(0, 30).map((l) => `    ${l}`).join('\n'));
};

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=team', '-c', 'user.email=team@example.invalid', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });

function homeFor(actor: string): string {
  const h = join(HOME, actor);
  mkdirSync(h, { recursive: true });
  return h;
}

interface Run { status: number | null; stdout: string; stderr: string }
function run(cli: string, home: string, cwd: string, args: string[], input?: string): Run {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    input,
    encoding: 'utf-8',
    timeout: 180_000,
    // A teammate's own shell: none of this session's agent, app or Super variables.
    env: {
      PATH: env.PATH,
      TMPDIR: env.TMPDIR,
      LANG: env.LANG ?? 'en_US.UTF-8',
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      DREAMCONTEXT_BRAIN_SYNC: '0',
      DREAMCONTEXT_NO_UPDATE_CHECK: '1',
      DREAMCONTEXT_VERSION_CHECK: '0',
      DREAMCONTEXT_RECALL_MODE: 'raw',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const show = (r: Run): string => `exit ${r.status}\n${r.stdout.slice(-1500)}\n--- stderr\n${r.stderr.slice(-1500)}`;

const sessionStart = (cli: string, home: string, dir: string): Run => run(cli, home, dir, ['hook', 'session-start'], JSON.stringify({
  session_id: `team-${createHash('sha1').update(dir + Math.random()).digest('hex').slice(0, 8)}`,
  cwd: dir,
  transcript_path: join(dir, 'team.jsonl'),
  hook_event_name: 'SessionStart',
  source: 'startup',
}));

/** `.claude/` as path -> content hash (the install manifest is stamped with a time). */
function claudeTree(root: string): Map<string, string> {
  const m = new Map<string, string>();
  const base = join(root, '.claude');
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) m.set(relative(base, p), createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(base);
  return m;
}
function treeDiff(a: Map<string, string>, b: Map<string, string>): string[] {
  const d: string[] = [];
  for (const [k, v] of a) if (b.get(k) !== v) d.push(`${b.has(k) ? '~' : '-'} ${k}`);
  for (const k of b.keys()) if (!a.has(k)) d.push(`+ ${k}`);
  return d.sort();
}

const SPECIALISTS = ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn'];
const SEED_RULE = 'Release notes name every user-visible change in plain words';
const B5_RULE = 'Every migration keeps a backup the owner can restore with one command';

function setLayout(project: string, mode: 'in-tree' | 'full-repo'): void {
  const p = join(project, '_dream_context', 'state', '.config.json');
  const cfg = existsSync(p) ? JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown> : {};
  const prev = (cfg.brainRepo && typeof cfg.brainRepo === 'object') ? cfg.brainRepo as Record<string, unknown> : {};
  cfg.brainRepo = { ...prev, mode };
  writeFileSync(p, `${JSON.stringify(cfg, null, 2)}\n`);
}

const commitAll = (dir: string, msg: string): void => {
  git(dir, 'add', '-A');
  try { git(dir, 'commit', '-q', '-m', msg); } catch { /* nothing to commit */ }
};

function clone(origin: string, name: string): string {
  const dir = join(DIR, name);
  execFileSync('git', ['clone', '-q', origin, dir], { stdio: 'ignore' });
  return dir;
}

function oldTeammate(label: string, cli: string, origin: string, actor: string): void {
  const home = homeFor(actor);
  const dir = clone(origin, actor);
  const snap = run(cli, home, dir, ['snapshot']);
  check(snap.status === 0 && snap.stdout.includes(REQUIRES_LINE), `${label}: snapshot shows the requires line verbatim`, show(snap));
  const ll = run(cli, home, dir, ['learn', 'list']);
  check(ll.status === 0 && ll.stdout.includes(SEED_RULE.slice(0, 40)), `${label}: learn list runs and lists the seeded rule`, show(ll));
  const rc = run(cli, home, dir, ['memory', 'recall', 'release', 'notes', '--plain']);
  check(rc.status === 0, `${label}: memory recall runs`, show(rc));
  const st = run(cli, home, dir, ['sleep', 'start']);
  const packetDir = join(dir, '_dream_context', 'tmp', 'sleep');
  let packet = '';
  try { for (const n of readdirSync(packetDir)) if (n.endsWith('.md')) packet += readFileSync(join(packetDir, n), 'utf-8'); } catch { /* none */ }
  const named = SPECIALISTS.filter((s) => (st.stdout + packet).includes(s));
  check(st.status === 0, `${label}: sleep start runs`, show(st));
  check(named.length === SPECIALISTS.length, `${label}: sleep start names the four specialists (${named.length}/4)`, show(st));
  const present = SPECIALISTS.filter((s) => existsSync(join(dir, '.claude', 'agents', `${s}.md`)));
  check(present.length === SPECIALISTS.length, `${label}: the four specialists' agent files are present (${present.length}/4)`);
  const dn = run(cli, home, dir, ['sleep', 'done', 'team scenario: nothing consolidated']);
  check(dn.status === 0, `${label}: sleep done runs`, show(dn));
}

function complete(dir: string): boolean {
  const s = localHalfState(dir);
  return s.skill && s.coordinator && s.v2Marker;
}

async function scenario(mode: 'in-tree' | 'full-repo'): Promise<void> {
  say(`\n== layout ${mode} ==`);
  const root = join(DIR, mode);
  mkdirSync(root, { recursive: true });
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { stdio: 'ignore' });

  // Seed: a project made and installed by 0.50.5, .claude committed.
  const seedHome = homeFor(`${mode}-seed`);
  const seed = join(root, 'seed');
  mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  for (const args of [
    ['init', '--yes', '--name', 'team-fixture', '--description', 'A fictional team project', '--platforms', 'claude'],
    ['install-skill', '--platforms', 'claude'],
    ['install-instructions', '--platforms', 'claude', '--mode', 'append'],
    ['learn', SEED_RULE, '--scope', 'project', '--paths', 'writing/docs', '--quote', SEED_RULE],
  ]) {
    const r = run(OLD5, seedHome, seed, args);
    if (r.status !== 0) { check(false, `${mode}: seed ${args[0]} by 0.50.5`, show(r)); return; }
  }
  setLayout(seed, mode);
  commitAll(seed, 'seed by 0.50.5');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');

  // A (new CLI) moves the brain to V2 and pushes.
  const hA = homeFor(`${mode}/A`);
  const A = clone(origin, `${mode}/A`);
  const res = await activateMemoryV2(join(A, '_dream_context'), { by: 'person:fixture-owner', home: hA });
  check(res.ok, `${mode}: A moves the brain to V2`, JSON.stringify(res));
  check(existsSync(join(A, '_dream_context', 'core', 'memory.json')), `${mode}: A has the V2 mark`);
  check(complete(A), `${mode}: A's local half is V2-complete after the press`, JSON.stringify(localHalfState(A)));
  commitAll(A, 'memory v2');
  git(A, 'push', '-q', 'origin', 'main');

  // Criterion 4: old teammates on 0.50.5 and 0.50.2.
  oldTeammate(`${mode} 0.50.5`, OLD5, origin, `${mode}/B5`);
  oldTeammate(`${mode} 0.50.2`, OLD2, origin, `${mode}/B2`);

  // Criterion 5: a new teammate.
  const hC = homeFor(`${mode}/C`);
  const C = clone(origin, `${mode}/C`);
  const c1 = sessionStart(NEW, hC, C);
  check(c1.status === 0 && complete(C), `${mode} new: SessionStart 1 leaves the local half V2-complete`, `${show(c1)}\n${JSON.stringify(localHalfState(C))}`);
  const before = claudeTree(C);
  const c2 = sessionStart(NEW, hC, C);
  const d2 = treeDiff(before, claudeTree(C)).filter((l) => !/install-manifest/.test(l));
  check(c2.status === 0 && d2.length === 0, `${mode} new: SessionStart 2 writes nothing under .claude/`, d2.join('\n'));
  const cs = run(NEW, hC, C, ['snapshot']);
  check(cs.status === 0 && !cs.stdout.includes(REQUIRES_OPEN) && !cs.stdout.includes('dc:requires'), `${mode} new: snapshot carries no dc:requires text`, show(cs));
  say(`    (new snapshot shows the requires line: ${cs.stdout.includes(REQUIRES_LINE) ? 'yes' : 'no'})`);

  // An old-shape rule (0.50.2: no event path) is learned on the V2 brain and pushed; then the
  // 0.50.5 teammate pulls it, takes a 0.50.5 update (V1 texts into .claude/) and pushes.
  const hB2 = homeFor(`${mode}/B2`);
  const B2 = join(DIR, `${mode}/B2`);
  const lr = run(OLD2, hB2, B2, ['learn', B5_RULE, '--scope', 'project', '--quote', B5_RULE]);
  check(lr.status === 0, `${mode} 0.50.2: learns an old-shape rule (no event path) on the V2 brain`, show(lr));
  // With no rule judge here the rule is only proposed; the owner keeps it (a rule in force).
  const store = JSON.parse(readFileSync(join(B2, '_dream_context', 'core', 'RULES.json'), 'utf-8')) as { rules: Array<{ id: string; events: Array<{ text?: string }> }> };
  const ruleId = store.rules.find((r) => r.events.some((e) => e.text === B5_RULE))?.id ?? '';
  const kp = run(OLD2, hB2, B2, ['learn', 'keep', ruleId]);
  check(ruleId !== '' && kp.status === 0, `${mode} 0.50.2: keeps it (${ruleId})`, show(kp));
  commitAll(B2, 'B2 rule');
  try { git(B2, 'pull', '-q', '--no-rebase', '-X', 'theirs', 'origin', 'main'); } catch (e) { check(false, `${mode} B2 pull`, String(e)); }
  git(B2, 'push', '-q', 'origin', 'main');
  const hB5 = homeFor(`${mode}/B5`);
  const B5 = join(DIR, `${mode}/B5`);
  commitAll(B5, 'B5 local');
  try { git(B5, 'pull', '-q', '--no-rebase', '-X', 'theirs', 'origin', 'main'); } catch (e) { check(false, `${mode} B5 pull before update`, String(e)); }
  const up = run(OLD5, hB5, B5, ['update', '--yes']);
  check(up.status === 0, `${mode} 0.50.5: update --yes runs`, show(up));
  say(`    (after the 0.50.5 update B5's install: ${JSON.stringify(localHalfState(B5))})`);
  commitAll(B5, '0.50.5 update');
  try { git(B5, 'pull', '-q', '--no-rebase', '-X', 'theirs', 'origin', 'main'); } catch (e) { check(false, `${mode} B5 pull`, String(e)); }
  git(B5, 'push', '-q', 'origin', 'main');

  // A pulls the V1 texts back in: one SessionStart repairs, a second writes nothing.
  commitAll(A, 'A local');
  try { git(A, 'pull', '-q', '--no-rebase', '-X', 'theirs', 'origin', 'main'); } catch (e) { check(false, `${mode} A pull`, String(e)); }
  const pulled = localHalfState(A);
  say(`    (A after the pull: ${JSON.stringify(pulled)})`);
  const a1 = sessionStart(NEW, hA, A);
  check(a1.status === 0 && complete(A), `${mode} new: after a 0.50.5 update, SessionStart 1 repairs the local half`, `${show(a1)}\n${JSON.stringify(localHalfState(A))}`);
  const aBefore = claudeTree(A);
  const a2 = sessionStart(NEW, hA, A);
  const da = treeDiff(aBefore, claudeTree(A)).filter((l) => !/install-manifest/.test(l));
  check(a2.status === 0 && da.length === 0, `${mode} new: SessionStart 2 after the repair writes nothing under .claude/`, da.join('\n'));
  const ix = run(NEW, hA, A, ['memory', 'index', '--untagged', '--json']);
  check(ix.status === 0 && ix.stdout.includes(B5_RULE.slice(0, 40)), `${mode} new: memory index --untagged lists the old-shape rule for the next V2 sleep`, show(ix));
}

for (const mode of ['in-tree', 'full-repo'] as const) await scenario(mode);

say('');
say(fails.length === 0 ? 'ALL PASS' : `${fails.length} FAIL`);
writeFileSync(join(DIR, 'team-report.txt'), `${out.join('\n')}\n`);
process.exit(fails.length === 0 ? 0 : 1);
